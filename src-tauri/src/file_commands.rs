use serde::Serialize;

mod desktop_io;
mod pdf_io;

#[cfg(test)]
use desktop_io::{
    file_manager_show_items_command, list_desktop_pdfs, resolve_dropped_pdf_paths,
    reveal_file_command,
};
#[cfg(test)]
use pdf_io::validate_pdf_header;
#[cfg(test)]
use std::{fs, path::Path};

#[cfg(test)]
mod io_tests;

#[derive(Debug, thiserror::Error)]
pub enum FileCommandError {
    #[error("file does not exist")]
    Missing,
    #[error("path is not a file")]
    NotAFile,
    #[error("file is not a PDF")]
    InvalidPdf,
    #[error("PDF file exceeds the 128 MiB limit")]
    TooLarge,
    #[error("desktop file operation could not complete")]
    Task,
    #[error("path is not a directory")]
    NotADirectory,
    #[error("folder import supports at most 2000 PDFs and 20 directory levels")]
    FolderLimit,
    #[error("文件路径无效，无法定位文件")]
    InvalidRevealPath,
    #[error("无法在文件管理器中定位文件：{0}")]
    Reveal(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl serde::Serialize for FileCommandError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

/// Everything about a local PDF except its contents.
///
/// Kept separate from the bytes on purpose: serde encodes `Vec<u8>` as a JSON
/// array of numbers, so returning the two together turned a 50 MB document into
/// a ~150 MB JSON string that the webview then parsed into a 50-million element
/// array before a single page could render.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPdfMetadata {
    pub path: String,
    pub name: String,
    pub file_size: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedPdfFile {
    pub cache_path: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedPdfPaths {
    pub pdf_paths: Vec<String>,
    pub has_directories: bool,
}

/// Tauri adapters schedule blocking filesystem work off the webview thread.
pub mod commands {
    use super::{
        desktop_io, pdf_io, CachedPdfFile, DesktopPdfMetadata, DroppedPdfPaths, FileCommandError,
    };

    pub(super) async fn file_operation<T: Send + 'static>(
        operation: impl FnOnce() -> Result<T, FileCommandError> + Send + 'static,
    ) -> Result<T, FileCommandError> {
        tauri::async_runtime::spawn_blocking(operation)
            .await
            .map_err(|_| FileCommandError::Task)?
    }

    #[tauri::command]
    pub async fn stat_desktop_pdf(path: String) -> Result<DesktopPdfMetadata, FileCommandError> {
        file_operation(move || pdf_io::stat_desktop_pdf(path)).await
    }

    #[tauri::command]
    pub async fn read_desktop_pdf_bytes(
        path: String,
    ) -> Result<tauri::ipc::Response, FileCommandError> {
        let bytes = file_operation(move || pdf_io::read_desktop_pdf_bytes(path)).await?;
        Ok(tauri::ipc::Response::new(bytes))
    }

    #[tauri::command]
    pub async fn read_cached_pdf(cache_path: String) -> Result<CachedPdfFile, FileCommandError> {
        file_operation(move || pdf_io::read_cached_pdf(cache_path)).await
    }

    #[tauri::command]
    pub async fn list_desktop_pdfs(directory: String) -> Result<Vec<String>, FileCommandError> {
        file_operation(move || desktop_io::list_desktop_pdfs(directory)).await
    }

    #[tauri::command]
    pub async fn resolve_dropped_pdf_paths(
        paths: Vec<String>,
    ) -> Result<DroppedPdfPaths, FileCommandError> {
        file_operation(move || desktop_io::resolve_dropped_pdf_paths(paths)).await
    }

    #[tauri::command]
    pub async fn reveal_desktop_file(path: String) -> Result<(), FileCommandError> {
        file_operation(move || desktop_io::reveal_desktop_file(path)).await
    }
}

pub fn validate_pdf_bytes(bytes: &[u8]) -> Result<(), FileCommandError> {
    if bytes.starts_with(b"%PDF-") {
        Ok(())
    } else {
        Err(FileCommandError::InvalidPdf)
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn cache_file_name(document_key: &str) -> String {
    let mut name = String::new();

    for byte in document_key.as_bytes() {
        name.push_str(&format!("{byte:02x}"));
    }

    format!("{name}.pdf")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_validates_paths_without_launching_a_file_manager() {
        let directory =
            std::env::temp_dir().join(format!("smartreader-reveal-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("create fixture");
        assert!(matches!(
            reveal_file_command(Path::new("relative.pdf")),
            Err(FileCommandError::InvalidRevealPath)
        ));
        assert!(matches!(
            reveal_file_command(&directory),
            Err(FileCommandError::NotAFile)
        ));
        assert!(matches!(
            reveal_file_command(&directory.join("missing.pdf")),
            Err(FileCommandError::Missing)
        ));
        let path = directory.join("研究 notes, % #1.pdf");
        fs::write(&path, b"%PDF-1.7").expect("write fixture");
        let command = reveal_file_command(&path).expect("build command");
        #[cfg(target_os = "macos")]
        {
            assert_eq!(command.get_program(), "/usr/bin/open");
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                vec![std::ffi::OsStr::new("-R"), path.as_os_str()]
            );
        }
        #[cfg(target_os = "windows")]
        {
            assert_eq!(command.get_program(), "explorer.exe");
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                vec![std::ffi::OsStr::new("/select,"), path.as_os_str()]
            );
        }
        #[cfg(target_os = "linux")]
        assert_eq!(command.get_program(), "gdbus");
        fs::remove_dir_all(&directory).expect("remove fixture");
    }

    #[test]
    fn linux_file_manager_receives_a_single_encoded_uri_with_selection_semantics() {
        let path = std::env::temp_dir().join("研究 O'Reilly, % #1.pdf");
        let command = file_manager_show_items_command(&path).expect("build D-Bus command");
        let args = command
            .get_args()
            .map(|value| value.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(args.contains(&"org.freedesktop.FileManager1.ShowItems"));
        let items: Vec<String> = serde_json::from_str(args[10]).expect("URI array");
        assert_eq!(items.len(), 1);
        assert!(items[0].contains("%20"));
        assert!(items[0].contains("%23"));
        assert!(items[0].contains("%25"));
        assert_eq!(
            reqwest::Url::parse(&items[0])
                .unwrap()
                .to_file_path()
                .unwrap(),
            path
        );
        assert_eq!(args.last(), Some(&"''"));
    }

    #[test]
    fn resolves_dropped_folders_and_files_without_duplicates() {
        let dir = std::env::temp_dir().join(format!("smartreader-drop-{}", std::process::id()));
        fs::create_dir_all(dir.join("nested")).expect("create folder");
        fs::write(dir.join("a.PDF"), b"%PDF-1.7").expect("write pdf");
        fs::write(dir.join("nested/b.pdf"), b"%PDF-1.7").expect("write nested pdf");
        fs::write(dir.join("notes.txt"), b"notes").expect("write text");
        let paths = vec![
            dir.to_string_lossy().into_owned(),
            dir.join("a.PDF").to_string_lossy().into_owned(),
        ];
        let result = resolve_dropped_pdf_paths(paths).expect("resolve mixed drop");
        assert!(result.has_directories);
        assert_eq!(result.pdf_paths.len(), 2);
        let single =
            resolve_dropped_pdf_paths(vec![dir.join("a.PDF").to_string_lossy().into_owned()])
                .expect("resolve single pdf");
        assert!(!single.has_directories);
        assert_eq!(single.pdf_paths.len(), 1);
        fs::remove_dir_all(dir).expect("remove fixture");
    }

    #[test]
    fn distinguishes_empty_dropped_folders_from_unsupported_files() {
        let dir =
            std::env::temp_dir().join(format!("smartreader-empty-drop-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("create folder");
        fs::write(dir.join("notes.txt"), b"notes").expect("write text");
        let folder = resolve_dropped_pdf_paths(vec![dir.to_string_lossy().into_owned()])
            .expect("resolve folder");
        assert!(folder.has_directories);
        assert!(folder.pdf_paths.is_empty());
        let file =
            resolve_dropped_pdf_paths(vec![dir.join("notes.txt").to_string_lossy().into_owned()])
                .expect("resolve text");
        assert!(!file.has_directories);
        assert!(file.pdf_paths.is_empty());
        fs::remove_dir_all(dir).expect("remove fixture");
    }

    #[test]
    fn lists_nested_pdfs_without_following_links() {
        let dir = std::env::temp_dir().join(format!("smartreader-folder-{}", std::process::id()));
        fs::create_dir_all(dir.join("nested")).expect("create folder");
        fs::write(dir.join("a.PDF"), b"%PDF-1.7").expect("write pdf");
        fs::write(dir.join("notes.txt"), b"notes").expect("write text");
        fs::write(dir.join("nested/b.pdf"), b"%PDF-1.7").expect("write nested pdf");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&dir, dir.join("nested/loop")).expect("create link");
        let paths = list_desktop_pdfs(dir.to_string_lossy().into_owned()).expect("enumerate");
        assert_eq!(paths.len(), 2);
        assert!(paths[0].ends_with("a.PDF"));
        assert!(Path::new(&paths[1]).ends_with(Path::new("nested").join("b.pdf")));
        fs::remove_dir_all(dir).expect("remove fixture");
    }

    #[test]
    fn accepts_pdf_header() {
        assert!(validate_pdf_bytes(b"%PDF-1.7\nbody").is_ok());
    }

    #[test]
    fn rejects_non_pdf_header() {
        let error = validate_pdf_bytes(b"not a pdf").expect_err("invalid");
        assert!(matches!(error, FileCommandError::InvalidPdf));
    }

    #[test]
    fn header_validation_reads_only_the_magic_number() {
        let dir = std::env::temp_dir().join("smartreader-header-test");
        fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("book.pdf");
        fs::write(&file, b"%PDF-1.7\nplenty more content").expect("write");

        assert!(validate_pdf_header(&file).is_ok());

        fs::write(&file, b"nope").expect("write");
        assert!(matches!(
            validate_pdf_header(&file).expect_err("invalid"),
            FileCommandError::InvalidPdf
        ));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cache_file_name_is_stable() {
        let name = cache_file_name("desktop:/tmp/book.pdf");
        assert!(name.ends_with(".pdf"));
        assert!(name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.'));
    }
}
