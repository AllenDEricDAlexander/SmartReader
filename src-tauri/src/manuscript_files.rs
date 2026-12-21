use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, Metadata, Permissions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

const MAX_FILES: usize = 2_000;
const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 32;
const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_BOOK_BYTES: usize = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_EXPORT_BYTES: usize = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 32 * 1024;

// Keep concurrent manuscript commands from observing a partially committed batch.
static BOOK_IO: Mutex<()> = Mutex::new(());
static EXPORT_DESTINATION: Mutex<Option<PathBuf>> = Mutex::new(None);

#[derive(Debug, thiserror::Error)]
pub enum BookError {
    #[error("书稿路径无效或包含符号链接：{0}")]
    InvalidPath(String),
    #[error("不支持的书稿文件：{0}")]
    UnsupportedFile(String),
    #[error("{0} 已在外部修改、删除或创建，请重新打开书稿后再保存。")]
    Conflict(String),
    #[error("{0} 已存在，请选择新名称。")]
    Exists(String),
    #[error("{0} 不是有效的 UTF-8 书稿文件。")]
    InvalidUtf8(String),
    #[error("{0}")]
    InvalidInput(&'static str),
    #[error("书稿读取或保存失败（{path}）：{source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("{failure}；回退未全部完成：{detail}")]
    Rollback {
        failure: Box<BookError>,
        detail: String,
    },
    #[error("{failure}；原书稿备份保留于 {path}")]
    Recovery {
        failure: Box<BookError>,
        path: PathBuf,
    },
    #[error("导出路径未授权，请重新选择导出位置。")]
    ExportNotSelected,
    #[error("本地书稿操作异常，请重试：{0}")]
    Task(String),
}

impl Serialize for BookError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

type BookResult<T> = Result<T, BookError>;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct BookFile {
    path: String,
    text: String,
    revision: String,
}

#[derive(Debug, Serialize)]
pub struct BookSnapshot {
    root: String,
    entry: Option<String>,
    files: Vec<BookFile>,
}

#[derive(Debug, Deserialize)]
pub struct BookWrite {
    path: String,
    text: String,
    revision: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BookFormat {
    Gitbook,
    Mdbook,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Html,
    Pdf,
}

impl ExportFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Html => "html",
            Self::Pdf => "pdf",
        }
    }
}

fn io_error(path: &Path, source: io::Error) -> BookError {
    BookError::Io {
        path: path.to_owned(),
        source,
    }
}

fn path_string(path: &Path) -> BookResult<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| BookError::InvalidPath(path.display().to_string()))
}

fn invalid_path(path: &Path) -> BookError {
    BookError::InvalidPath(path.display().to_string())
}

fn is_link(metadata: &Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    // A Windows junction is a reparse point and may leave the selected tree.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

fn metadata(path: &Path) -> BookResult<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if is_link(&metadata) => Err(invalid_path(path)),
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_error(path, error)),
    }
}

fn existing_metadata(path: &Path) -> BookResult<Metadata> {
    metadata(path)?.ok_or_else(|| io_error(path, io::ErrorKind::NotFound.into()))
}

fn canonical_path(path: &Path) -> BookResult<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(invalid_path(path));
    }
    existing_metadata(path)?;
    fs::canonicalize(path).map_err(|error| io_error(path, error))
}

fn book_root(path: &Path) -> BookResult<PathBuf> {
    let root = canonical_path(path)?;
    if !existing_metadata(&root)?.is_dir() {
        return Err(invalid_path(path));
    }
    Ok(root)
}

fn valid_segment(value: &str) -> bool {
    if value.is_empty()
        || matches!(value, "." | "..")
        || value.ends_with(['.', ' '])
        || value.chars().any(|ch| {
            ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return false;
    }
    // Portable path names prevent NTFS device/alternate-stream aliases.
    let stem = value
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    !(matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(*prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        }))
}

fn ignored_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git" | ".hg" | ".svn" | "node_modules" | "target" | "_book"
    )
}

fn relative_parts(path: &str) -> BookResult<Vec<&str>> {
    let segments: Vec<_> = path.split('/').collect();
    if path.len() > 4096
        || segments.len() > MAX_DEPTH + 1
        || segments
            .iter()
            .any(|part| !valid_segment(part) || ignored_directory(part))
    {
        return Err(BookError::InvalidPath(path.to_owned()));
    }
    Ok(segments)
}

// Check every existing component before any filesystem access; never follow a
// project-local symlink, including an ancestor of a newly created file.
fn resolve_inside(root: &Path, relative: &str) -> BookResult<PathBuf> {
    let segments = relative_parts(relative)?;
    if book_root(root)? != root {
        return Err(invalid_path(root));
    }
    let mut path = root.to_owned();
    for (index, segment) in segments.iter().enumerate() {
        path.push(segment);
        if let Some(metadata) = metadata(&path)? {
            if index + 1 < segments.len() && !metadata.is_dir() {
                return Err(invalid_path(&path));
            }
            let canonical = fs::canonicalize(&path).map_err(|error| io_error(&path, error))?;
            if !canonical.starts_with(root) {
                return Err(invalid_path(&path));
            }
        }
    }
    Ok(path)
}

fn relative_string(root: &Path, path: &Path) -> BookResult<String> {
    let relative = path.strip_prefix(root).map_err(|_| invalid_path(path))?;
    let parts = relative
        .components()
        .map(|part| part.as_os_str().to_str().ok_or_else(|| invalid_path(path)))
        .collect::<BookResult<Vec<_>>>()?;
    let relative = parts.join("/");
    relative_parts(&relative)?;
    Ok(relative)
}

fn is_book_marker(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            matches!(
                name.to_ascii_lowercase().as_str(),
                "summary.md" | "book.toml" | ".gitbook.yaml" | ".gitbook.yml"
            )
        })
}

fn is_book_file(path: &Path) -> bool {
    is_book_marker(path)
        || path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
            })
}

fn read_limited(path: &Path, limit: usize, error: &'static str) -> BookResult<Vec<u8>> {
    let metadata = existing_metadata(path)?;
    if !metadata.is_file() {
        return Err(invalid_path(path));
    }
    if metadata.len() > limit as u64 {
        return Err(BookError::InvalidInput(error));
    }
    let file = File::open(path).map_err(|error| io_error(path, error))?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| io_error(path, error))?;
    if bytes.len() > limit {
        return Err(BookError::InvalidInput(error));
    }
    Ok(bytes)
}

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn load_book_file(root: &Path, relative: &str) -> BookResult<BookFile> {
    let path = resolve_inside(root, relative)?;
    let bytes = read_limited(&path, MAX_TEXT_BYTES, "单个书稿文件不能超过 4 MiB。")?;
    let revision = revision(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| BookError::InvalidUtf8(relative.to_owned()))?;
    Ok(BookFile {
        path: relative.to_owned(),
        text,
        revision,
    })
}

fn scan_book(root: &Path) -> BookResult<Vec<BookFile>> {
    let mut pending = vec![(root.to_owned(), 0usize)];
    let mut files = Vec::new();
    let mut total = 0usize;
    let mut entries = 0usize;
    while let Some((directory, depth)) = pending.pop() {
        // A directory may have been replaced after it was enumerated.
        if directory != root {
            resolve_inside(root, &relative_string(root, &directory)?)?;
        }
        for entry in fs::read_dir(&directory).map_err(|error| io_error(&directory, error))? {
            let entry = entry.map_err(|error| io_error(&directory, error))?;
            entries += 1;
            if entries > MAX_ENTRIES {
                return Err(BookError::InvalidInput(
                    "书稿目录超过 50,000 项，请选择更小的目录。",
                ));
            }
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).map_err(|error| io_error(&path, error))?;
            if is_link(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                if entry.file_name().to_str().is_some_and(ignored_directory) {
                    continue;
                }
                if depth >= MAX_DEPTH {
                    return Err(BookError::InvalidInput("书稿目录最多支持 32 层。"));
                }
                pending.push((path, depth + 1));
            } else if metadata.is_file() && is_book_file(&path) {
                if files.len() >= MAX_FILES {
                    return Err(BookError::InvalidInput("书稿最多支持 2,000 个文件。"));
                }
                let file = load_book_file(root, &relative_string(root, &path)?)?;
                total += file.text.len();
                if total > MAX_BOOK_BYTES {
                    return Err(BookError::InvalidInput("书稿文本总大小不能超过 32 MiB。"));
                }
                files.push(file);
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(files)
}

/// Selecting a mdBook source SUMMARY.md should open the book, including the
/// configuration at the project root. Consider only the immediate parent of
/// its source directory and expand only when a valid config names that source.
fn mdbook_summary_root(source_dir: &Path) -> Option<PathBuf> {
    let parent = source_dir.parent()?;
    let config = parent.join("book.toml");
    // An unrelated, malformed, missing, or linked config does not authorize
    // traversing a larger directory; the selected SUMMARY remains independent.
    let bytes = read_limited(&config, MAX_TEXT_BYTES, "book.toml 不能超过 4 MiB。").ok()?;
    let text = std::str::from_utf8(&bytes).ok()?;
    let parsed: toml::Table = toml::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let source = match parsed.get("book") {
        Some(book) => match book.as_table()?.get("src") {
            Some(source) => source.as_str()?,
            None => "src",
        },
        None => "src",
    };
    if source.starts_with('/') || source.contains('\\') {
        return None;
    }
    let mut segments = source
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".");
    let directory = segments.next()?;
    if segments.next().is_some() || !valid_segment(directory) || ignored_directory(directory) {
        return None;
    }
    // Resolve the configured directory as the filesystem does on both
    // case-sensitive and case-insensitive volumes, without following symlinks.
    let configured = resolve_inside(parent, directory).ok()?;
    if canonical_path(&configured).ok()?.as_path() == source_dir {
        Some(parent.to_owned())
    } else {
        None
    }
}

fn open_book(path: &Path) -> BookResult<BookSnapshot> {
    let path = canonical_path(path)?;
    let metadata = existing_metadata(&path)?;
    let (root, entry) = if metadata.is_dir() {
        (path, None)
    } else if metadata.is_file() && is_book_file(&path) {
        let mut root = path.parent().ok_or_else(|| invalid_path(&path))?.to_owned();
        if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("SUMMARY.md"))
        {
            if let Some(project_root) = mdbook_summary_root(&root) {
                root = project_root;
            }
        }
        let entry = if is_book_marker(&path) {
            None
        } else {
            Some(relative_string(&root, &path)?)
        };
        (root, entry)
    } else {
        return Err(BookError::UnsupportedFile(path.display().to_string()));
    };
    let files = match &entry {
        Some(entry) => vec![load_book_file(&root, entry)?],
        None => scan_book(&root)?,
    };
    Ok(BookSnapshot {
        root: path_string(&root)?,
        entry,
        files,
    })
}

fn new_text(path: &str, text: String) -> BookWrite {
    BookWrite {
        path: path.to_owned(),
        text,
        revision: None,
    }
}

fn create_book(parent: &Path, name: &str, format: BookFormat) -> BookResult<BookSnapshot> {
    if !valid_segment(name) || ignored_directory(name) || name.trim().is_empty() || name.len() > 240
    {
        return Err(BookError::InvalidInput("请输入合法书名（目录名称）。"));
    }
    let parent = book_root(parent)?;
    let root = resolve_inside(&parent, name)?;
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            return Err(BookError::Exists(name.to_owned()))
        }
        Err(error) => return Err(io_error(&root, error)),
    }
    let root = book_root(&root)?;
    let title = name.replace('[', "\\[").replace(']', "\\]");
    let summary = format!("# Summary\n\n- [{title}](README.md)\n");
    let readme = format!("# {name}\n\n");
    let changes = match format {
        BookFormat::Gitbook => vec![
            new_text("README.md", readme),
            new_text("SUMMARY.md", summary),
        ],
        BookFormat::Mdbook => vec![
            new_text(
                "book.toml",
                format!("[book]\ntitle = \"{name}\"\nsrc = \"src\"\n"),
            ),
            new_text("src/README.md", readme),
            new_text("src/SUMMARY.md", summary),
        ],
    };
    match save_book(&root, changes) {
        Ok(files) => Ok(BookSnapshot {
            root: path_string(&root)?,
            entry: None,
            files,
        }),
        Err(error) => {
            // Remove only the empty directory created by us; do not remove any
            // unrelated file a concurrent external process may have added.
            let _ = fs::remove_dir(&root);
            Err(error)
        }
    }
}

struct ExistingFile {
    bytes: Vec<u8>,
    permissions: Permissions,
}

fn check_revision(
    path: &Path,
    expected: Option<&str>,
    relative: &str,
) -> BookResult<Option<ExistingFile>> {
    match (metadata(path)?, expected) {
        (None, None) => Ok(None),
        (Some(metadata), Some(expected)) if metadata.is_file() => {
            let bytes = read_limited(path, MAX_TEXT_BYTES, "单个书稿文件不能超过 4 MiB。")?;
            if revision(&bytes) != expected {
                return Err(BookError::Conflict(relative.to_owned()));
            }
            Ok(Some(ExistingFile {
                bytes,
                permissions: metadata.permissions(),
            }))
        }
        _ => Err(BookError::Conflict(relative.to_owned())),
    }
}

fn ensure_parent_directories(
    root: &Path,
    relative: &str,
    created: &mut Vec<PathBuf>,
) -> BookResult<()> {
    let segments = relative_parts(relative)?;
    let mut path = root.to_owned();
    for segment in &segments[..segments.len() - 1] {
        path.push(segment);
        match metadata(&path)? {
            Some(metadata) if metadata.is_dir() => {}
            Some(_) => return Err(invalid_path(&path)),
            None => match fs::create_dir(&path) {
                Ok(()) => created.push(path.clone()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    if !existing_metadata(&path)?.is_dir() {
                        return Err(invalid_path(&path));
                    }
                }
                Err(error) => return Err(io_error(&path, error)),
            },
        }
    }
    Ok(())
}

fn stage(
    path: &Path,
    bytes: &[u8],
    permissions: Option<&Permissions>,
) -> BookResult<NamedTempFile> {
    let parent = path.parent().ok_or_else(|| invalid_path(path))?;
    let mut file = tempfile::Builder::new()
        .prefix(".smartreader-")
        .tempfile_in(parent)
        .map_err(|error| io_error(path, error))?;
    file.write_all(bytes)
        .map_err(|error| io_error(path, error))?;
    if let Some(permissions) = permissions {
        file.as_file()
            .set_permissions(permissions.clone())
            .map_err(|error| io_error(path, error))?;
    }
    file.as_file()
        .sync_all()
        .map_err(|error| io_error(path, error))?;
    Ok(file)
}

fn persist(file: NamedTempFile, target: &Path, overwrite: bool) -> BookResult<()> {
    let result = if overwrite {
        file.persist(target)
    } else {
        file.persist_noclobber(target)
    };
    result.map(|_| ()).map_err(|error| {
        if error.error.kind() == io::ErrorKind::AlreadyExists {
            BookError::Exists(target.display().to_string())
        } else {
            io_error(target, error.error)
        }
    })
}

struct PreparedWrite {
    expected: Option<String>,
    result: BookFile,
    staged: NamedTempFile,
    backup: Option<NamedTempFile>,
}

struct CommittedWrite {
    result: BookFile,
    backup: Option<NamedTempFile>,
}

impl PreparedWrite {
    fn commit(self, root: &Path) -> BookResult<CommittedWrite> {
        let path = resolve_inside(root, &self.result.path)?;
        // Recheck after staging to avoid overwriting edits made during staging.
        check_revision(&path, self.expected.as_deref(), &self.result.path)?;
        persist(self.staged, &path, self.expected.is_some())?;
        Ok(CommittedWrite {
            result: self.result,
            backup: self.backup,
        })
    }
}

impl CommittedWrite {
    fn rollback(mut self, root: &Path) -> BookResult<()> {
        let checked = (|| {
            let path = resolve_inside(root, &self.result.path)?;
            // Never undo an edit another process submitted after our commit.
            check_revision(&path, Some(&self.result.revision), &self.result.path)?;
            Ok(path)
        })();
        let path = match checked {
            Ok(path) => path,
            Err(error) => return Err(self.preserve_backup(error)),
        };
        if let Some(backup) = self.backup.take() {
            match backup.persist(&path) {
                Ok(_) => Ok(()),
                Err(error) => {
                    self.backup = Some(error.file);
                    Err(self.preserve_backup(io_error(&path, error.error)))
                }
            }
        } else {
            fs::remove_file(&path).map_err(|error| io_error(&path, error))
        }
    }

    fn preserve_backup(self, failure: BookError) -> BookError {
        match self.backup {
            Some(backup) => match backup.keep() {
                Ok((_, path)) => BookError::Recovery {
                    failure: Box::new(failure),
                    path,
                },
                Err(error) => BookError::Rollback {
                    failure: Box::new(failure),
                    detail: format!("原书稿备份保留失败：{}", error.error),
                },
            },
            None => failure,
        }
    }
}

fn commit_prepared(root: &Path, prepared: Vec<PreparedWrite>) -> BookResult<Vec<BookFile>> {
    let mut committed: Vec<CommittedWrite> = Vec::with_capacity(prepared.len());
    for write in prepared {
        match write.commit(root) {
            Ok(write) => committed.push(write),
            Err(failure) => {
                let details: Vec<_> = committed
                    .into_iter()
                    .rev()
                    .filter_map(|write| write.rollback(root).err().map(|error| error.to_string()))
                    .collect();
                return if details.is_empty() {
                    Err(failure)
                } else {
                    Err(BookError::Rollback {
                        failure: Box::new(failure),
                        detail: details.join("；"),
                    })
                };
            }
        }
    }
    Ok(committed.into_iter().map(|write| write.result).collect())
}

fn save_book(root: &Path, changes: Vec<BookWrite>) -> BookResult<Vec<BookFile>> {
    let root = book_root(root)?;
    if changes.len() > MAX_FILES {
        return Err(BookError::InvalidInput("一次最多保存 2,000 个书稿文件。"));
    }
    let mut total = 0usize;
    let mut backup_total = 0usize;
    let mut unique = HashSet::new();
    let mut validated = Vec::with_capacity(changes.len());
    // Preflight every path and revision before creating any directory or file.
    for change in changes {
        let target = resolve_inside(&root, &change.path)?;
        if !is_book_file(&target) {
            return Err(BookError::UnsupportedFile(change.path));
        }
        if !unique.insert(change.path.to_lowercase()) {
            return Err(BookError::InvalidInput("一次保存不能包含重复的书稿路径。"));
        }
        if change.text.len() > MAX_TEXT_BYTES {
            return Err(BookError::InvalidInput("单个书稿文件不能超过 4 MiB。"));
        }
        total += change.text.len();
        if total > MAX_BOOK_BYTES {
            return Err(BookError::InvalidInput(
                "一次保存的书稿文本总大小不能超过 32 MiB。",
            ));
        }
        let existing = check_revision(&target, change.revision.as_deref(), &change.path)?;
        if let Some(existing) = &existing {
            if existing.permissions.readonly() {
                return Err(io_error(&target, io::ErrorKind::PermissionDenied.into()));
            }
            backup_total += existing.bytes.len();
            if backup_total > MAX_BOOK_BYTES {
                return Err(BookError::InvalidInput(
                    "一次保存的原书稿文本总大小不能超过 32 MiB。",
                ));
            }
        }
        validated.push((change, existing));
    }
    let mut created = Vec::new();
    let result = (|| {
        let mut prepared = Vec::with_capacity(validated.len());
        for (change, existing) in validated {
            let path = resolve_inside(&root, &change.path)?;
            ensure_parent_directories(&root, &change.path, &mut created)?;
            let staged = stage(
                &path,
                change.text.as_bytes(),
                existing.as_ref().map(|file| &file.permissions),
            )?;
            let backup = existing
                .map(|file| stage(&path, &file.bytes, Some(&file.permissions)))
                .transpose()?;
            prepared.push(PreparedWrite {
                expected: change.revision,
                result: BookFile {
                    path: change.path,
                    revision: revision(change.text.as_bytes()),
                    text: change.text,
                },
                staged,
                backup,
            });
        }
        commit_prepared(&root, prepared)
    })();
    if result.is_err() {
        // Staged files have dropped. Remove only directories we created and only
        // if they are still empty. External additions are never removed.
        for directory in created.into_iter().rev() {
            let _ = fs::remove_dir(directory);
        }
    }
    result
}

fn image_mime(path: &Path) -> BookResult<&'static str> {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" | "apng" => Ok("image/png"),
        "jpg" | "jpeg" | "jfif" => Ok("image/jpeg"),
        "webp" => Ok("image/webp"),
        "gif" => Ok("image/gif"),
        "svg" => Ok("image/svg+xml"),
        "avif" => Ok("image/avif"),
        "bmp" => Ok("image/bmp"),
        "ico" => Ok("image/x-icon"),
        _ => Err(BookError::UnsupportedFile(path.display().to_string())),
    }
}

fn read_asset(root: &Path, relative: &str) -> BookResult<String> {
    let root = book_root(root)?;
    let path = resolve_inside(&root, relative)?;
    let mime = image_mime(&path)?;
    let bytes = read_limited(&path, MAX_IMAGE_BYTES, "单张书稿图片不能超过 20 MiB。")?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn add_image(root: &Path, relative: &str, bytes: &[u8]) -> BookResult<()> {
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(BookError::InvalidInput(
            "单张书稿图片必须非空且不超过 20 MiB。",
        ));
    }
    let root = book_root(root)?;
    let path = resolve_inside(&root, relative)?;
    image_mime(&path)?;
    if metadata(&path)?.is_some() {
        return Err(BookError::Exists(relative.to_owned()));
    }
    let mut created = Vec::new();
    let result = (|| {
        ensure_parent_directories(&root, relative, &mut created)?;
        let file = stage(&path, bytes, None)?;
        resolve_inside(&root, relative)?;
        persist(file, &path, false)
    })();
    if result.is_err() {
        for directory in created.into_iter().rev() {
            let _ = fs::remove_dir(directory);
        }
    }
    result
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BinaryManifest {
    path: String,
    root: Option<String>,
}

fn parse_packet(bytes: &[u8], limit: usize) -> BookResult<(BinaryManifest, &[u8])> {
    let invalid = || BookError::InvalidInput("书稿文件数据格式无效。");
    let header: [u8; 4] = bytes
        .get(..4)
        .ok_or_else(invalid)?
        .try_into()
        .map_err(|_| invalid())?;
    let manifest_size = u32::from_be_bytes(header) as usize;
    if manifest_size > MAX_MANIFEST_BYTES {
        return Err(invalid());
    }
    let data_offset = 4 + manifest_size;
    let manifest = bytes.get(4..data_offset).ok_or_else(invalid)?;
    let data = bytes.get(data_offset..).ok_or_else(invalid)?;
    if data.is_empty() || data.len() > limit {
        return Err(BookError::InvalidInput("书稿文件为空或超过大小限制。"));
    }
    let manifest = serde_json::from_slice(manifest).map_err(|_| invalid())?;
    Ok((manifest, data))
}

fn request_bytes<'a>(
    body: &'a tauri::ipc::InvokeBody,
    limit: usize,
) -> BookResult<(BinaryManifest, &'a [u8])> {
    let tauri::ipc::InvokeBody::Raw(bytes) = body else {
        return Err(BookError::InvalidInput("书稿文件需要二进制数据。"));
    };
    parse_packet(bytes, limit)
}

fn export_path(path: &Path) -> BookResult<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(invalid_path(path));
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| valid_segment(name))
        .ok_or_else(|| invalid_path(path))?;
    let parent = book_root(path.parent().ok_or_else(|| invalid_path(path))?)?;
    let target = parent.join(name);
    if metadata(&target)?.is_some() {
        return Err(BookError::Exists(target.display().to_string()));
    }
    Ok(target)
}

fn suggested_export_name(name: &str, format: ExportFormat) -> String {
    let extension = format.extension();
    let suffix = format!(".{extension}");
    let stem = name.strip_suffix(&suffix).unwrap_or(name);
    let cleaned: String = stem
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                ' '
            } else {
                ch
            }
        })
        .take(80)
        .collect();
    let stem = cleaned.trim().trim_end_matches('.').trim_end();
    let stem = if valid_segment(stem) { stem } else { "书稿" };
    format!("{stem}{suffix}")
}

fn write_export(path: &Path, bytes: &[u8], selection: &Mutex<Option<PathBuf>>) -> BookResult<()> {
    {
        let mut chosen = selection
            .lock()
            .map_err(|error| BookError::Task(error.to_string()))?;
        if chosen.as_deref() != Some(path) {
            return Err(BookError::ExportNotSelected);
        }
        chosen.take();
    }
    let target = export_path(path)?;
    if target != path {
        return Err(invalid_path(path));
    }
    let file = stage(&target, bytes, None)?;
    if export_path(path)? != target {
        return Err(invalid_path(path));
    }
    persist(file, &target, false)
}

async fn book_operation<T: Send + 'static>(
    operation: impl FnOnce() -> BookResult<T> + Send + 'static,
) -> BookResult<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BOOK_IO
            .lock()
            .map_err(|error| BookError::Task(error.to_string()))?;
        operation()
    })
    .await
    .map_err(|error| BookError::Task(error.to_string()))?
}

#[tauri::command]
pub async fn open_manuscript(path: String) -> BookResult<BookSnapshot> {
    book_operation(move || open_book(Path::new(&path))).await
}

#[tauri::command]
pub async fn create_manuscript(
    parent: String,
    name: String,
    format: BookFormat,
) -> BookResult<BookSnapshot> {
    book_operation(move || create_book(Path::new(&parent), &name, format)).await
}

#[tauri::command]
pub async fn save_manuscript(root: String, changes: Vec<BookWrite>) -> BookResult<Vec<BookFile>> {
    book_operation(move || save_book(Path::new(&root), changes)).await
}

#[tauri::command]
pub async fn read_manuscript_asset(root: String, path: String) -> BookResult<String> {
    book_operation(move || read_asset(Path::new(&root), &path)).await
}

#[tauri::command]
pub async fn add_manuscript_image(request: tauri::ipc::Request<'_>) -> BookResult<()> {
    let (manifest, bytes) = request_bytes(request.body(), MAX_IMAGE_BYTES)?;
    let root = manifest
        .root
        .ok_or(BookError::InvalidInput("缺少书稿根目录。"))?;
    let bytes = bytes.to_vec();
    book_operation(move || add_image(Path::new(&root), &manifest.path, &bytes)).await
}

#[tauri::command]
pub async fn choose_manuscript_export(
    window: tauri::Window,
    name: String,
    format: ExportFormat,
) -> BookResult<Option<String>> {
    *EXPORT_DESTINATION
        .lock()
        .map_err(|error| BookError::Task(error.to_string()))? = None;
    let (send, receive) = tokio::sync::oneshot::channel();
    let dialog = window
        .dialog()
        .file()
        .set_title("导出书稿")
        .set_file_name(suggested_export_name(&name, format))
        .add_filter(
            format.extension().to_ascii_uppercase(),
            &[format.extension()],
        );
    #[cfg(any(windows, target_os = "macos"))]
    let dialog = dialog.set_parent(&window);
    dialog.save_file(move |path| {
        let _ = send.send(path);
    });
    let Some(path) = receive
        .await
        .map_err(|error| BookError::Task(error.to_string()))?
    else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|error| BookError::Task(error.to_string()))?;
    let path = book_operation(move || export_path(&path)).await?;
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(format.extension()))
    {
        return Err(BookError::InvalidInput("导出文件扩展名与所选格式不一致。"));
    }
    let result = path_string(&path)?;
    *EXPORT_DESTINATION
        .lock()
        .map_err(|error| BookError::Task(error.to_string()))? = Some(path);
    Ok(Some(result))
}

#[tauri::command]
pub async fn write_manuscript_export(request: tauri::ipc::Request<'_>) -> BookResult<()> {
    let (manifest, bytes) = request_bytes(request.body(), MAX_EXPORT_BYTES)?;
    if manifest.root.is_some() {
        return Err(BookError::InvalidInput("导出路径无效。"));
    }
    let bytes = bytes.to_vec();
    book_operation(move || write_export(Path::new(&manifest.path), &bytes, &EXPORT_DESTINATION))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_a_single_markdown_losslessly_or_scans_a_project() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join("chapters")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("README.md"), "\u{feff}# 书稿\r\n\r\n文本  \r\n").unwrap();
        fs::write(root.join("SUMMARY.md"), "# Summary").unwrap();
        fs::write(root.join("chapters/第二章.markdown"), "# 第二章").unwrap();
        fs::write(root.join(".gitbook.yml"), "root: ./").unwrap();
        fs::write(root.join("空格 中文.MD"), "# 正文").unwrap();
        fs::write(root.join(".隐藏.markdown"), "# 隐藏").unwrap();
        fs::write(root.join(".git/private.md"), "ignored").unwrap();
        fs::write(root.join("node_modules/ignored.md"), "ignored").unwrap();
        fs::write(root.join("unrelated.toml"), "ignored").unwrap();
        let single = open_book(&root.join("README.md")).unwrap();
        assert_eq!(single.entry.as_deref(), Some("README.md"));
        assert_eq!(single.files.len(), 1);
        assert_eq!(single.files[0].text, "\u{feff}# 书稿\r\n\r\n文本  \r\n");
        assert_eq!(
            single.files[0].revision,
            revision(single.files[0].text.as_bytes())
        );
        let book = open_book(&root.join("SUMMARY.md")).unwrap();
        assert_eq!(book.entry, None);
        assert_eq!(
            book.files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                ".gitbook.yml",
                ".隐藏.markdown",
                "README.md",
                "SUMMARY.md",
                "chapters/第二章.markdown",
                "空格 中文.MD"
            ]
        );
        assert_eq!(
            open_book(&root.join(".gitbook.yml")).unwrap().files,
            book.files
        );
    }

    #[test]
    fn selecting_mdbook_summary_expands_only_to_a_confirmed_project_root() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src/SUMMARY.md"), "# Summary").unwrap();
        fs::write(root.join("src/README.md"), "source").unwrap();
        fs::write(root.join("notes.md"), "root-level notes").unwrap();
        let config = root.join("book.toml");
        for contents in [
            "[book]\ntitle = 'A default source'\n",
            "[output.html]\n",
            "\u{feff}[book]\n# explicit src\nsrc = './src/'\n",
        ] {
            fs::write(&config, contents).unwrap();
            let snapshot = open_book(&root.join("src/SUMMARY.md")).unwrap();
            assert_eq!(
                snapshot.root,
                path_string(&book_root(root).unwrap()).unwrap()
            );
            assert_eq!(snapshot.entry, None);
            assert!(snapshot.files.iter().any(|file| file.path == "book.toml"));
            assert!(snapshot
                .files
                .iter()
                .any(|file| file.path == "src/README.md"));
        }
        // A distinct book configured for a custom source directory.
        fs::create_dir(root.join("源码 文档")).unwrap();
        fs::write(root.join("源码 文档/SUMMARY.md"), "# Custom").unwrap();
        fs::write(&config, "book.src = '源码 文档'\n").unwrap();
        let custom = open_book(&root.join("源码 文档/SUMMARY.md")).unwrap();
        assert_eq!(custom.root, path_string(&book_root(root).unwrap()).unwrap());
        assert!(custom
            .files
            .iter()
            .any(|file| file.path == "源码 文档/SUMMARY.md"));
        // src/SUMMARY.md is now unrelated to the parent's project.
        let standalone = open_book(&root.join("src/SUMMARY.md")).unwrap();
        assert_eq!(
            standalone.root,
            path_string(&book_root(&root.join("src")).unwrap()).unwrap()
        );
        assert!(!standalone
            .files
            .iter()
            .any(|file| file.path == "book.toml" || file.path == "notes.md"));
        // Invalid config, non-string src, and nested or parent-relative source
        // cannot establish that this SUMMARY belongs to the parent.
        for contents in [
            "[book",
            "[book]\nsrc = true",
            "[book]\nsrc = '../src'",
            "[book]\nsrc = 'nested/src'",
        ] {
            fs::write(&config, contents).unwrap();
            let standalone = open_book(&root.join("src/SUMMARY.md")).unwrap();
            assert_eq!(
                standalone.root,
                path_string(&book_root(&root.join("src")).unwrap()).unwrap()
            );
        }
        let single = open_book(&root.join("src/README.md")).unwrap();
        assert_eq!(single.entry.as_deref(), Some("README.md"));
        assert_eq!(single.files.len(), 1);
    }

    #[test]
    fn creates_standard_gitbook_and_mdbook_without_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let gitbook = create_book(directory.path(), "我的书", BookFormat::Gitbook).unwrap();
        assert_eq!(gitbook.files.len(), 2);
        let root = Path::new(&gitbook.root);
        assert_eq!(
            fs::read_to_string(root.join("README.md")).unwrap(),
            "# 我的书\n\n"
        );
        assert!(matches!(
            create_book(directory.path(), "我的书", BookFormat::Mdbook),
            Err(BookError::Exists(_))
        ));
        let mdbook = create_book(directory.path(), "技术指南", BookFormat::Mdbook).unwrap();
        let root = Path::new(&mdbook.root);
        assert!(fs::read_to_string(root.join("book.toml"))
            .unwrap()
            .contains("title = \"技术指南\""));
        assert!(root.join("src/SUMMARY.md").is_file());
        assert!(root.join("src/README.md").is_file());
        assert_eq!(
            open_book(&root.join("book.toml")).unwrap().files,
            mdbook.files
        );
    }

    #[test]
    fn saves_revision_checked_batch_and_rejects_external_changes() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::write(root.join("SUMMARY.md"), "original").unwrap();
        let initial = open_book(root).unwrap();
        let expected = initial.files[0].revision.clone();
        let saved = save_book(
            root,
            vec![
                BookWrite {
                    path: "SUMMARY.md".into(),
                    text: "updated".into(),
                    revision: Some(expected.clone()),
                },
                new_text("nested/chapter.md", "chapter".into()),
            ],
        )
        .unwrap();
        assert_ne!(saved[0].revision, expected);
        assert_eq!(
            fs::read_to_string(root.join("nested/chapter.md")).unwrap(),
            "chapter"
        );
        let failure = save_book(
            root,
            vec![
                new_text("new/first.md", "would be written".into()),
                BookWrite {
                    path: "SUMMARY.md".into(),
                    text: "stale".into(),
                    revision: Some(expected),
                },
            ],
        );
        assert!(matches!(failure, Err(BookError::Conflict(_))));
        assert!(!root.join("new").exists());
        assert_eq!(
            fs::read_to_string(root.join("SUMMARY.md")).unwrap(),
            "updated"
        );
        assert!(matches!(
            save_book(root, vec![new_text("SUMMARY.md", "can't overwrite".into())]),
            Err(BookError::Conflict(_))
        ));
    }

    #[test]
    fn rolls_back_committed_replacement_and_creation_when_later_commit_conflicts() {
        let directory = tempfile::tempdir().unwrap();
        let root = book_root(directory.path()).unwrap();
        fs::write(root.join("old.md"), b"original").unwrap();
        let prepare = |path: &str,
                       text: &str,
                       expected: Option<String>,
                       backup: Option<NamedTempFile>| PreparedWrite {
            expected,
            result: BookFile {
                path: path.to_owned(),
                revision: revision(text.as_bytes()),
                text: text.to_owned(),
            },
            staged: stage(&root.join(path), text.as_bytes(), None).unwrap(),
            backup,
        };
        let changes = vec![
            prepare(
                "old.md",
                "new",
                Some(revision(b"original")),
                Some(stage(&root.join("old.md"), b"original", None).unwrap()),
            ),
            prepare("new.md", "created", None, None),
            prepare("conflict.md", "attempt", None, None),
        ];
        // A competing edit after preflight and staging causes the third commit to fail.
        fs::write(root.join("conflict.md"), "external").unwrap();
        assert!(matches!(
            commit_prepared(&root, changes),
            Err(BookError::Conflict(_))
        ));
        assert_eq!(fs::read(root.join("old.md")).unwrap(), b"original");
        assert!(!root.join("new.md").exists());
        assert_eq!(fs::read(root.join("conflict.md")).unwrap(), b"external");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    }

    #[test]
    fn preserves_original_backup_if_an_external_edit_prevents_rollback() {
        let directory = tempfile::tempdir().unwrap();
        let root = book_root(directory.path()).unwrap();
        let path = root.join("chapter.md");
        fs::write(&path, b"committed").unwrap();
        let write = CommittedWrite {
            result: BookFile {
                path: "chapter.md".to_owned(),
                text: "committed".to_owned(),
                revision: revision(b"committed"),
            },
            backup: Some(stage(&path, b"original", None).unwrap()),
        };
        fs::write(&path, b"external").unwrap();
        let Err(BookError::Recovery { path: backup, .. }) = write.rollback(&root) else {
            panic!("expected manual recovery path");
        };
        assert_eq!(fs::read(path).unwrap(), b"external");
        assert_eq!(fs::read(backup).unwrap(), b"original");
    }

    #[test]
    fn rejects_relative_escape_unsupported_files_and_invalid_utf8() {
        let directory = tempfile::tempdir().unwrap();
        for path in [
            "../escape.md",
            "/absolute.md",
            "x/../escape.md",
            "x\\escape.md",
            "C:escape.md",
            "a//b.md",
            ".git/config.md",
            "CON.md",
            "a.md:stream",
        ] {
            assert!(
                matches!(
                    save_book(directory.path(), vec![new_text(path, "bad".into())]),
                    Err(BookError::InvalidPath(_))
                ),
                "{path}"
            );
        }
        assert!(matches!(
            save_book(directory.path(), vec![new_text("script.js", "bad".into())]),
            Err(BookError::UnsupportedFile(_))
        ));
        fs::write(directory.path().join("invalid.md"), [255]).unwrap();
        assert!(matches!(
            open_book(directory.path()),
            Err(BookError::InvalidUtf8(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinks_for_scans_reads_or_writes() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        fs::write(external.path().join("outside.md"), "outside").unwrap();
        fs::write(external.path().join("outside.svg"), "<svg/>").unwrap();
        symlink(external.path(), directory.path().join("linked")).unwrap();
        symlink(
            external.path().join("outside.md"),
            directory.path().join("alias.md"),
        )
        .unwrap();
        assert!(open_book(directory.path()).unwrap().files.is_empty());
        assert!(matches!(
            open_book(&directory.path().join("alias.md")),
            Err(BookError::InvalidPath(_))
        ));
        assert!(matches!(
            save_book(
                directory.path(),
                vec![new_text("linked/new.md", "bad".into())]
            ),
            Err(BookError::InvalidPath(_))
        ));
        assert!(matches!(
            read_asset(directory.path(), "linked/outside.svg"),
            Err(BookError::InvalidPath(_))
        ));
        assert!(!external.path().join("new.md").exists());
    }

    #[test]
    fn preserves_images_and_refuses_duplicate_asset_or_export_paths() {
        let directory = tempfile::tempdir().unwrap();
        let path = ".gitbook/assets/插图.svg";
        let data = b"<svg xmlns='http://www.w3.org/2000/svg'/>";
        add_image(directory.path(), path, data).unwrap();
        assert_eq!(
            read_asset(directory.path(), path).unwrap(),
            format!("data:image/svg+xml;base64,{}", STANDARD.encode(data))
        );
        assert!(matches!(
            add_image(directory.path(), path, b"duplicate"),
            Err(BookError::Exists(_))
        ));
        assert_eq!(fs::read(directory.path().join(path)).unwrap(), data);
        let output = export_path(&directory.path().join("书稿.html")).unwrap();
        let selection = Mutex::new(None);
        assert!(matches!(
            write_export(&output, b"test", &selection),
            Err(BookError::ExportNotSelected)
        ));
        *selection.lock().unwrap() = Some(output.clone());
        write_export(&output, "<html>书稿</html>".as_bytes(), &selection).unwrap();
        assert!(matches!(
            write_export(&output, b"again", &selection),
            Err(BookError::ExportNotSelected)
        ));
        assert!(matches!(export_path(&output), Err(BookError::Exists(_))));
        assert_eq!(fs::read_to_string(output).unwrap(), "<html>书稿</html>");
    }

    #[test]
    fn validates_binary_packet_and_size_limits() {
        let manifest =
            serde_json::to_vec(&serde_json::json!({"root": "/tmp/书稿", "path": "图片.png"}))
                .unwrap();
        let mut packet = (manifest.len() as u32).to_be_bytes().to_vec();
        packet.extend_from_slice(&manifest);
        packet.extend_from_slice(&[0, 255, 1]);
        let (manifest, bytes) = parse_packet(&packet, 3).unwrap();
        assert_eq!(manifest.root.as_deref(), Some("/tmp/书稿"));
        assert_eq!(manifest.path, "图片.png");
        assert_eq!(bytes, [0, 255, 1]);
        assert!(parse_packet(&packet, 2).is_err());
        assert!(parse_packet(&[0, 0, 0, 20], 3).is_err());
        let directory = tempfile::tempdir().unwrap();
        let oversized = File::create(directory.path().join("large.md")).unwrap();
        oversized.set_len(MAX_TEXT_BYTES as u64 + 1).unwrap();
        assert!(matches!(
            open_book(directory.path()),
            Err(BookError::InvalidInput(_))
        ));
    }
}
