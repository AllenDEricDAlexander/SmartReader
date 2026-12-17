use crate::{sql, sql_params};
use rbatis::{Executor, RBatis};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

struct Entry {
    id: i64,
    source: PathBuf,
}

struct Copy {
    id: i64,
    target: PathBuf,
    source: Option<CacheSource>,
    digest: [u8; 32],
    size: i64,
}

struct CacheSource {
    path: PathBuf,
    identity: FileIdentity,
}

#[derive(PartialEq, Eq)]
struct FileIdentity {
    #[cfg(unix)]
    filesystem: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(unix)]
    modified: std::time::SystemTime,
}

#[derive(Default)]
pub(super) struct CacheTransfer {
    copies: Vec<Copy>,
    created_files: Vec<PathBuf>,
    created_dir: Option<PathBuf>,
}

impl CacheTransfer {
    /// Call only after the new database location has been committed.
    pub(super) fn commit(mut self, remove_old: bool) -> bool {
        self.created_files.clear();
        self.created_dir = None;
        if !remove_old {
            return false;
        }
        let mut clean = true;
        for copy in &self.copies {
            clean &= remove_source(copy).is_ok();
        }
        clean
    }
}

impl Drop for CacheTransfer {
    fn drop(&mut self) {
        for file in &self.created_files {
            let _ = fs::remove_file(file);
        }
        if let Some(dir) = &self.created_dir {
            let _ = fs::remove_dir(dir);
        }
    }
}

pub(super) async fn migrate_cache(
    rb: &RBatis,
    target_dir: &Path,
    source_dir: &Path,
) -> Result<CacheTransfer, String> {
    let entries = sql::rows(
        rb,
        "SELECT id, CAST(cache_path AS BLOB) FROM cache_entries ORDER BY id",
        vec![],
    )
    .await
    .and_then(|rows| {
        rows.into_iter()
            .map(|row| {
                Ok(Entry {
                    id: row.get(0)?,
                    source: PathBuf::from(row.get::<String>(1)?),
                })
            })
            .collect::<Result<Vec<_>, _>>()
    })
    .map_err(|_| "无法读取缓存索引。".to_string())?;
    if entries.is_empty() {
        return Ok(CacheTransfer::default());
    }

    let originals = sql::rows(
        rb,
        "SELECT CAST(source_path AS BLOB) FROM cache_entries
         UNION SELECT CAST(path AS BLOB) FROM documents WHERE path IS NOT NULL
         UNION SELECT CAST(json_extract(paper.value, '$.paper.sourcePath') AS BLOB)
           FROM research_library_state, json_each(research_library_state.data_json, '$.papers') AS paper
          WHERE json_type(paper.value, '$.paper.sourcePath') = 'text'",
        vec![],
    )
    .await
    .and_then(|rows| {
        rows.into_iter()
            .map(|row| row.get::<String>(0).map(PathBuf::from))
            .collect::<Result<Vec<_>, _>>()
    })
    .map_err(|_| "无法核对原始文献路径。".to_string())?;

    let target_dir = target_dir.to_path_buf();
    let source_dir = source_dir.to_path_buf();
    let transfer =
        tokio::task::spawn_blocking(move || prepare(entries, originals, &target_dir, &source_dir))
            .await
            .map_err(|_| "磁盘缓存复制任务中断。".to_string())??;
    let tx = sql::begin(rb)
        .await
        .map_err(|_| "无法开始更新缓存索引。".to_string())?;
    let result = async {
        for copy in &transfer.copies {
            let path = copy
                .target
                .to_str()
                .ok_or_else(|| rbatis::Error::from("磁盘缓存目标路径不是有效的 UTF-8"))?;
            let updated = tx
                .exec(
                    "UPDATE cache_entries SET cache_path = ?1, file_size = ?2 WHERE id = ?3",
                    sql_params![path, copy.size, copy.id],
                )
                .await?;
            if updated.rows_affected != 1 {
                return Err(rbatis::Error::from("缓存索引已变更"));
            }
        }
        Ok::<_, rbatis::Error>(())
    }
    .await;
    sql::finish(&tx, result)
        .await
        .map_err(|_| "无法更新新数据库的缓存路径。".to_string())?;
    Ok(transfer)
}

fn prepare(
    entries: Vec<Entry>,
    originals: Vec<PathBuf>,
    target_dir: &Path,
    source_dir: &Path,
) -> Result<CacheTransfer, String> {
    let mut transfer = CacheTransfer::default();
    let target_dir = open_target_dir(target_dir, &mut transfer)
        .map_err(|error| format!("无法使用目标缓存目录（{error}）。"))?;

    // Only a real directory directly inside the old storage location can own
    // old cache files. Path aliases and external paths may still be copied.
    let old_parent = source_dir.canonicalize().ok();
    let owned_dirs = ["SmartReaderCache", "cache"]
        .into_iter()
        .filter_map(|name| {
            let dir = old_parent.as_ref()?.join(name);
            fs::symlink_metadata(&dir)
                .ok()
                .filter(|metadata| metadata.is_dir())
                .map(|_| dir)
        })
        .collect::<Vec<_>>();
    let mut protected = HashSet::new();
    for path in originals {
        if let Ok(canonical) = path.canonicalize() {
            protected.insert(canonical);
        }
        protected.insert(path);
    }

    for entry in entries {
        let planned = copy_entry(entry, &target_dir, &owned_dirs, &protected, &mut transfer)?;
        transfer.copies.push(planned);
    }
    #[cfg(unix)]
    File::open(&target_dir)
        .and_then(|dir| dir.sync_all())
        .map_err(|error| format!("无法保存新缓存目录（{error}）。"))?;
    Ok(transfer)
}

fn open_target_dir(path: &Path, transfer: &mut CacheTransfer) -> io::Result<PathBuf> {
    let mut directory = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    match directory.create(path) {
        Ok(()) => {
            transfer.created_dir = Some(path.to_path_buf());
            Ok(path.to_path_buf())
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if !fs::symlink_metadata(path)?.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "目标缓存路径被其他文件占用",
                ));
            }
            if fs::read_dir(path)?.next().is_none() {
                return Ok(path.to_path_buf());
            }
            // A previous migration or a user file may still occupy the
            // destination. Use a fresh child directory without touching it.
            let child = tempfile::Builder::new()
                .prefix("migration-")
                .tempdir_in(path)?
                .keep();
            transfer.created_dir = Some(child.clone());
            Ok(child)
        }
        Err(error) => Err(error),
    }
}

fn copy_entry(
    entry: Entry,
    target_dir: &Path,
    owned_dirs: &[PathBuf],
    protected: &HashSet<PathBuf>,
    transfer: &mut CacheTransfer,
) -> Result<Copy, String> {
    let source = entry.source;
    let target = target_dir.join(format!("{}.pdf", entry.id));
    let source_meta = fs::metadata(&source)
        .map_err(|error| format!("无法读取缓存记录 {}（{error}）。", entry.id))?;
    if !source.is_absolute() || !source_meta.is_file() {
        return Err(format!("缓存记录 {} 的路径不是常规文件。", entry.id));
    }
    let mut input = File::open(&source)
        .map_err(|error| format!("无法打开缓存记录 {}（{error}）。", entry.id))?;
    let opened_file = input
        .metadata()
        .map_err(|error| format!("无法读取缓存记录 {}（{error}）。", entry.id))?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options
        .open(&target)
        .map_err(|error| format!("无法创建缓存副本 {}（{error}）。", entry.id))?;
    transfer.created_files.push(target.clone());
    let (digest, size) = copy_digest(&mut input, &mut output)
        .and_then(|result| {
            output.sync_all()?;
            Ok(result)
        })
        .map_err(|error| format!("无法复制缓存记录 {}（{error}）。", entry.id))?;
    drop(output);
    let copied_file = input
        .metadata()
        .map_err(|error| format!("无法读取缓存记录 {}（{error}）。", entry.id))?;
    if opened_file.modified().ok() != copied_file.modified().ok()
        || opened_file.len() != size
        || copied_file.len() != size
        || file_digest(&target).ok() != Some(digest)
    {
        return Err(format!(
            "缓存记录 {} 的文件在复制期间变化或校验失败。",
            entry.id
        ));
    }

    let canonical = source.canonicalize().ok().and_then(|path| {
        if owned_dirs.iter().any(|dir| path.starts_with(dir))
            && !protected.contains(&source)
            && !protected.contains(&path)
        {
            let identity = remove_identity(&source)?;
            if cache_identity(&copied_file)? == identity {
                return Some(CacheSource { path, identity });
            }
        }
        None
    });
    Ok(Copy {
        id: entry.id,
        source: canonical,
        target,
        digest,
        size: i64::try_from(size).map_err(|_| "缓存文件过大。".to_string())?,
    })
}

fn copy_digest(input: &mut File, output: &mut impl Write) -> io::Result<([u8; 32], u64)> {
    let mut buffer = [0u8; 64 * 1024];
    let mut hash = Sha256::new();
    let mut size = 0;
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            return Ok((hash.finalize().into(), size));
        }
        let bytes = &buffer[..count];
        output.write_all(bytes)?;
        hash.update(bytes);
        size += count as u64;
    }
}

fn file_digest(path: &Path) -> io::Result<[u8; 32]> {
    copy_digest(&mut File::open(path)?, &mut io::sink()).map(|(digest, _)| digest)
}

fn cache_identity(metadata: &fs::Metadata) -> Option<FileIdentity> {
    // On Unix we can establish that this path is a regular file with no hard
    // links. Leave the old copy where this ownership check is unavailable.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if !metadata.is_file() || metadata.nlink() != 1 {
            return None;
        }
        Some(FileIdentity {
            filesystem: metadata.dev(),
            inode: metadata.ino(),
            modified: metadata.modified().ok()?,
        })
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

fn remove_identity(path: &Path) -> Option<FileIdentity> {
    cache_identity(&fs::symlink_metadata(path).ok()?)
}

fn remove_source(copy: &Copy) -> io::Result<()> {
    let retained = || io::Error::new(io::ErrorKind::PermissionDenied, "已保留原位置的缓存文件");
    let CacheSource { path, identity } = copy.source.as_ref().ok_or_else(retained)?;
    match path.canonicalize() {
        Ok(current) if current == *path => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Ok(_) | Err(_) => return Err(retained()),
    }
    if remove_identity(path).as_ref() != Some(identity)
        || file_digest(&copy.target)? != copy.digest
        || remove_identity(path).as_ref() != Some(identity)
    {
        return Err(retained());
    }
    fs::remove_file(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn candidate() -> RBatis {
        let rb = crate::db::open_memory().await;
        crate::db::apply_migrations(&rb).await.unwrap();
        rb
    }

    async fn add_entry(rb: &RBatis, id: i64, original: &Path, cache: &Path) {
        rb.exec(
            "INSERT INTO cache_entries
             (id, document_key, source_path, cache_path, file_size, created_at, last_used_at)
             VALUES (?1, ?2, ?3, ?4, 0, '', '')",
            sql_params![
                id,
                id.to_string(),
                original.to_str().unwrap(),
                cache.to_str().unwrap()
            ],
        )
        .await
        .unwrap();
    }

    async fn cached_path(rb: &RBatis, id: i64) -> PathBuf {
        let value: String = sql::scalar(
            rb,
            "SELECT CAST(cache_path AS BLOB) FROM cache_entries WHERE id = ?1",
            sql_params![id],
        )
        .await
        .unwrap();
        PathBuf::from(value)
    }

    #[tokio::test]
    async fn copies_verified_bytes_and_rewrites_only_candidate() {
        let scratch = tempfile::tempdir().unwrap();
        let old = scratch.path().join("old");
        let old_cache = old.join("cache");
        fs::create_dir_all(&old_cache).unwrap();
        let target = scratch.path().join("new-cache");
        let source = old_cache.join("读.pdf");
        let original = old.join("original.pdf");
        fs::write(&source, b"verified cached PDF").unwrap();
        fs::write(&original, b"original PDF").unwrap();
        let rb = candidate().await;
        add_entry(&rb, 1, &original, &source).await;

        let transfer = migrate_cache(&rb, &target, &old).await.unwrap();
        assert!(source.exists());
        let new_cache = target.join("1.pdf");
        assert_eq!(cached_path(&rb, 1).await, new_cache);
        assert_eq!(fs::read(&new_cache).unwrap(), b"verified cached PDF");
        assert_eq!(transfer.commit(true), cfg!(unix));
        assert_eq!(fs::read(&original).unwrap(), b"original PDF");
        assert_eq!(source.exists(), !cfg!(unix));
        assert!(new_cache.exists());
    }

    #[tokio::test]
    async fn copy_failure_leaves_source_and_candidate_paths_unchanged() {
        let scratch = tempfile::tempdir().unwrap();
        let old = scratch.path().join("old");
        let old_cache = old.join("cache");
        fs::create_dir_all(&old_cache).unwrap();
        let target = scratch.path().join("new-cache");
        fs::create_dir(&target).unwrap();
        let source = old_cache.join("read.pdf");
        let original = old.join("original.pdf");
        fs::write(&source, b"cache bytes").unwrap();
        let rb = candidate().await;
        add_entry(&rb, 1, &original, &source).await;
        add_entry(&rb, 2, &original, &old_cache.join("missing.pdf")).await;

        assert!(migrate_cache(&rb, &target, &old).await.is_err());
        assert_eq!(fs::read(&source).unwrap(), b"cache bytes");
        assert_eq!(cached_path(&rb, 1).await, source);
        assert!(fs::read_dir(target).unwrap().next().is_none());
    }

    #[tokio::test]
    async fn dropping_uncommitted_transfer_removes_only_created_destinations() {
        let scratch = tempfile::tempdir().unwrap();
        let old_cache = scratch.path().join("cache");
        fs::create_dir(&old_cache).unwrap();
        let target = scratch.path().join("new-cache");
        let source = old_cache.join("read.pdf");
        fs::write(&source, b"cache bytes").unwrap();
        let rb = candidate().await;
        add_entry(&rb, 1, &scratch.path().join("original.pdf"), &source).await;

        let transfer = migrate_cache(&rb, &target, scratch.path()).await.unwrap();
        let user_file = target.join("keep.txt");
        fs::write(&user_file, b"keep this").unwrap();
        drop(transfer);

        assert!(source.exists());
        assert!(!target.join("1.pdf").exists());
        assert_eq!(fs::read(user_file).unwrap(), b"keep this");
    }

    #[tokio::test]
    async fn nonempty_target_uses_fresh_child_without_overwriting() {
        let scratch = tempfile::tempdir().unwrap();
        let old_cache = scratch.path().join("cache");
        let target = scratch.path().join("new-cache");
        fs::create_dir(&old_cache).unwrap();
        fs::create_dir(&target).unwrap();
        let source = old_cache.join("cached.pdf");
        let target_user_file = target.join("1.pdf");
        fs::write(&source, b"cache data").unwrap();
        fs::write(&target_user_file, b"user data").unwrap();
        let rb = candidate().await;
        add_entry(&rb, 1, &scratch.path().join("original.pdf"), &source).await;

        let transfer = migrate_cache(&rb, &target, scratch.path()).await.unwrap();
        let moved = cached_path(&rb, 1).await;
        assert_eq!(moved.parent().unwrap().parent(), Some(target.as_path()));
        assert_eq!(fs::read(&moved).unwrap(), b"cache data");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&moved).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        drop(transfer);
        assert_eq!(fs::read(target_user_file).unwrap(), b"user data");
        assert!(!moved.parent().unwrap().exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn protects_original_documents_external_cache_and_file_aliases() {
        let scratch = tempfile::tempdir().unwrap();
        let old_cache = scratch.path().join("cache");
        fs::create_dir(&old_cache).unwrap();
        let target = scratch.path().join("new-cache");
        let external = scratch.path().join("external.pdf");
        let source_path = old_cache.join("source-path.pdf");
        let document_path = old_cache.join("document-path.pdf");
        let library_path = old_cache.join("library-path.pdf");
        let original = scratch.path().join("original.pdf");
        for path in [
            &external,
            &source_path,
            &document_path,
            &library_path,
            &original,
        ] {
            fs::write(path, b"protected PDF").unwrap();
        }
        let symlink = old_cache.join("symlink.pdf");
        std::os::unix::fs::symlink(&original, &symlink).unwrap();
        let hardlink = old_cache.join("hardlink.pdf");
        fs::hard_link(&original, &hardlink).unwrap();

        let rb = candidate().await;
        rb.exec(
            "INSERT INTO documents (document_key, path, display_name, last_opened_at) VALUES ('doc', ?1, 'test', '2026-01-01')",
            sql_params![document_path.to_str().unwrap()],
        )
        .await
        .unwrap();
        let data = serde_json::json!({
            "papers": [{"kind": "plain", "paper": {"sourcePath": library_path.to_str().unwrap()}}]
        })
        .to_string();
        rb.exec(
            "UPDATE research_library_state SET data_json = ?1",
            sql_params![data],
        )
        .await
        .unwrap();

        let sources = [
            external,
            source_path.clone(),
            document_path,
            library_path,
            symlink,
            hardlink,
        ];
        for (index, path) in sources.iter().enumerate() {
            add_entry(&rb, index as i64 + 1, &source_path, path).await;
        }

        let transfer = migrate_cache(&rb, &target, scratch.path()).await.unwrap();
        assert!(!transfer.commit(true));
        assert!(original.exists());
        for (index, path) in sources.iter().enumerate() {
            assert_eq!(fs::read(path).unwrap(), b"protected PDF");
            assert_eq!(
                fs::read(target.join(format!("{}.pdf", index + 1))).unwrap(),
                b"protected PDF"
            );
        }
    }
}
