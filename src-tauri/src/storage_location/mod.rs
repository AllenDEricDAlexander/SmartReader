//! Keep the small location pointer at the original app-data path, even on external disks.
mod cache_files;

use crate::{db, knowledge_vectors::IndexCache, sql};
use rbatis::RBatis;
use rusqlite::{Connection, OpenFlags, MAIN_DB};
use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tauri::State;
use tempfile::{NamedTempFile, TempPath};
use tokio::sync::{Mutex, RwLock};

const POINTER: &str = "storage-location.json";
const CACHE: &str = "SmartReaderCache";
const ACCESS: &str = "无法访问存储目录，请检查路径和读写权限。";
const COPY: &str = "无法复制数据库，请检查磁盘空间和读写权限。";
const VERIFY: &str = "新数据库未通过校验，仍使用原存储位置。";
const BUSY: &str = "数据库正在使用中，请稍后重试。";

pub struct DatabaseState {
    pub(crate) active: RwLock<ActiveDatabase>,
    default_dir: PathBuf,
    migration: Mutex<()>,
}

pub(crate) struct ActiveDatabase {
    pub(crate) rb: RBatis,
    pub(crate) indexes: Mutex<IndexCache>,
    directory: PathBuf,
    identity: DatabaseIdentity,
    cleanup_pending: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLocation {
    directory: PathBuf,
    default_directory: PathBuf,
    database_bytes: i64,
    file_count: i64,
    cache_bytes: i64,
    is_default: bool,
    cleanup_pending: bool,
}

#[tauri::command]
pub async fn storage_location(state: State<'_, DatabaseState>) -> Result<StorageLocation, String> {
    let current = state.active.read().await;
    current.location(&state.default_dir).await
}

#[tauri::command]
pub async fn move_storage(
    state: State<'_, DatabaseState>,
    directory: PathBuf,
) -> Result<StorageLocation, String> {
    state.relocate(directory).await
}

impl ActiveDatabase {
    async fn location(&self, default: &Path) -> Result<StorageLocation, String> {
        let conn = self.rb.acquire().await.map_err(|_| BUSY)?;
        let stats = db::load_cache_stats_tx(&conn)
            .await
            .map_err(|_| "无法读取缓存用量。")?;
        let size = sql::scalar(
            &conn,
            "SELECT page_count * page_size FROM pragma_page_count, pragma_page_size",
            vec![],
        )
        .await
        .map_err(|_| "无法读取数据库大小。")?;
        Ok(StorageLocation {
            directory: self.directory.clone(),
            default_directory: default.to_path_buf(),
            database_bytes: size,
            file_count: stats.file_count,
            cache_bytes: stats.used_bytes,
            is_default: self.directory == default,
            cleanup_pending: self.cleanup_pending,
        })
    }
}

impl DatabaseState {
    pub async fn open(default: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&default).map_err(|_| ACCESS)?;
        let default_dir = default.canonicalize().map_err(|_| ACCESS)?;
        let configured =
            match fs::read(default_dir.join(POINTER)) {
                Ok(bytes) => Some(serde_json::from_slice::<PathBuf>(&bytes).map_err(|_| {
                    "存储路径配置损坏，请检查应用数据目录中的 storage-location.json。"
                })?),
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(_) => return Err(ACCESS.into()),
            };
        let directory = configured.as_ref().unwrap_or(&default_dir).clone();
        let path = db::default_database_path(directory.clone());
        let unavailable = || {
            format!(
                "无法打开本地数据库 {}。请重新连接磁盘或恢复文件和权限后再启动。",
                path.display()
            )
        };
        // Only an initial, unconfigured launch is allowed to create a library.
        let rb = if configured.is_some() {
            if !directory.is_absolute() || !is_database_file(&path) {
                return Err(unavailable());
            }
            let rb = db::connect_database(&path, false)
                .await
                .map_err(|_| unavailable())?;
            sql::scalar::<i64>(&rb, "SELECT COUNT(*) FROM schema_migrations", vec![])
                .await
                .map_err(|_| unavailable())?;
            db::apply_migrations(&rb).await.map_err(|_| unavailable())?;
            rb
        } else {
            db::open_database(&path).await.map_err(|_| unavailable())?
        };
        Ok(Self {
            active: RwLock::new(ActiveDatabase {
                rb,
                indexes: Mutex::default(),
                identity: database_identity(&path).map_err(|_| unavailable())?,
                directory,
                cleanup_pending: false,
            }),
            default_dir,
            migration: Mutex::new(()),
        })
    }

    async fn relocate(&self, selected: PathBuf) -> Result<StorageLocation, String> {
        let _migration = self
            .migration
            .try_lock()
            .map_err(|_| "已有迁移任务正在进行。")?;
        if !selected.is_absolute() || !selected.is_dir() {
            return Err(ACCESS.into());
        }
        let directory = selected.canonicalize().map_err(|_| ACCESS)?;
        if directory.to_str().is_none() {
            return Err("请选择路径为有效文本的文件夹。".into());
        }

        // All database commands hold a read guard through their last await. Queued
        // writes therefore run against the new pool, never a detached old pool.
        let mut current = self.active.write().await;
        if same_file::is_same_file(&current.directory, &directory).map_err(|_| ACCESS)? {
            return current.location(&self.default_dir).await;
        }
        let source = db::default_database_path(current.directory.clone());
        let target = db::default_database_path(directory.clone());
        if !is_database_file(&source)
            || database_identity(&source).map_err(|_| ACCESS)? != current.identity
        {
            return Err(ACCESS.into());
        }
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut filename = target.as_os_str().to_owned();
            filename.push(suffix);
            match fs::symlink_metadata(filename) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                _ => return Err("目标文件夹已有数据库或日志文件，请选择其他文件夹。".into()),
            }
        }
        // Reserve the source writer while SQLite copies a consistent, WAL-aware snapshot.
        let locked = sql::begin(&current.rb).await.map_err(|_| BUSY)?;
        let old = source.clone();
        let destination = target.clone();
        let mut staged = tokio::task::spawn_blocking(move || backup(&old, &destination))
            .await
            .map_err(|_| COPY)??;
        let rb = db::connect_database(&target, false)
            .await
            .map_err(|_| VERIFY)?;
        let next = ActiveDatabase {
            rb,
            indexes: Mutex::default(),
            identity: database_identity(&target).map_err(|_| VERIFY)?,
            directory,
            cleanup_pending: false,
        };
        let prepared = async {
            // A FULL checkpoint flushes index changes as well as the original backup.
            next.rb
                .exec("PRAGMA synchronous=FULL", vec![])
                .await
                .map_err(|_| VERIFY)?;
            let cache = cache_files::migrate_cache(
                &next.rb,
                &next.directory.join(CACHE),
                &current.directory,
            )
            .await?;
            verify(&next.rb).await?;
            let location = next.location(&self.default_dir).await?;
            if database_identity(&target).map_err(|_| VERIFY)? != next.identity {
                // A replacement is not our file to clean up.
                staged.disable_cleanup(true);
                return Err(VERIFY.into());
            }

            sync_directory(&next.directory).map_err(|_| COPY)?;
            persist_location(&self.default_dir, &next.directory)?;
            Ok::<_, String>((cache, location))
        }
        .await;
        let (cache, mut location) = match prepared {
            Ok(result) => result,
            Err(error) => {
                close_database(next.rb).await;
                return Err(error);
            }
        };
        // No suspension or fallible operations between publishing the pointer,
        // retaining the new files and swapping the active database.
        staged.disable_cleanup(true);
        let previous = std::mem::replace(&mut *current, next);
        // If directory durability cannot be confirmed, retain both old copies.
        let durable = sync_directory(&self.default_dir).is_ok();
        let clean_cache = tokio::task::spawn_blocking(move || cache.commit(durable));
        let released = locked.rollback().await.is_ok();
        drop(locked);
        let closed = close_database(previous.rb).await;
        let clean_db = durable
            && released
            && closed
            && is_database_file(&source)
            && database_identity(&source).is_ok_and(|file| file == previous.identity)
            && fs::remove_file(source).is_ok();
        let cache_cleaned = clean_cache.await.unwrap_or(false);
        current.cleanup_pending = !clean_db || !cache_cleaned;
        location.cleanup_pending = current.cleanup_pending;
        Ok(location)
    }
}

// Do not open and close another SQLite file descriptor just to compare
// identities on Unix: close(2) can release this process's advisory locks.
#[cfg(unix)]
type DatabaseIdentity = (u64, u64);
#[cfg(unix)]
fn database_identity(path: &Path) -> io::Result<DatabaseIdentity> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.symlink_metadata()?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
type DatabaseIdentity = same_file::Handle;
#[cfg(not(unix))]
fn database_identity(path: &Path) -> io::Result<DatabaseIdentity> {
    same_file::Handle::from_path(path)
}

fn is_database_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

fn backup(source: &Path, target: &Path) -> Result<TempPath, String> {
    let tmp = NamedTempFile::new_in(target.parent().ok_or(ACCESS)?).map_err(|_| COPY)?;
    let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| ACCESS)?;
    db.backup(MAIN_DB, tmp.path(), None).map_err(|_| COPY)?;
    tmp.as_file().sync_all().map_err(|_| COPY)?;
    tmp.into_temp_path()
        .persist_noclobber(target)
        .map_err(|_| COPY)?;
    TempPath::try_from_path(target).map_err(|_| COPY.into())
}

async fn verify(rb: &RBatis) -> Result<(), String> {
    let conn = rb.acquire().await.map_err(|_| VERIFY)?;
    let busy: i64 = sql::scalar(&conn, "PRAGMA wal_checkpoint(TRUNCATE)", vec![])
        .await
        .map_err(|_| VERIFY)?;
    let integrity: String = sql::scalar(&conn, "PRAGMA integrity_check", vec![])
        .await
        .map_err(|_| VERIFY)?;
    if busy != 0 || integrity != "ok" {
        return Err(VERIFY.into());
    }
    Ok(())
}

async fn close_database(rb: RBatis) -> bool {
    // The pool has exactly one connection. Wait for its SQLite worker to stop
    // before attempting to unlink the old database, including on Windows.
    let Ok(conn) = rb.acquire().await else {
        return false;
    };
    // Let SQLite consolidate and retire its own WAL/SHM files. Never
    // unlink sidecars ourselves: another reader might still need them.
    let exclusive = sql::scalar::<String>(&conn, "PRAGMA journal_mode=DELETE", vec![])
        .await
        .is_ok_and(|mode| mode == "delete");
    let Some(mut conn) = conn.take_connection() else {
        return false;
    };
    conn.close().await.is_ok() && exclusive
}

fn sync_directory(_directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(_directory)?.sync_all()?;
    Ok(())
}

fn persist_location(default: &Path, directory: &Path) -> Result<(), String> {
    let mut file = NamedTempFile::new_in(default).map_err(|_| ACCESS)?;
    serde_json::to_writer(file.as_file_mut(), directory).map_err(|_| ACCESS)?;
    file.as_file().sync_all().map_err(|_| ACCESS)?;
    file.persist(default.join(POINTER))
        .map_err(|_| "无法保存存储位置，仍使用原路径。")?;
    Ok(())
}

#[cfg(test)]
mod tests;
