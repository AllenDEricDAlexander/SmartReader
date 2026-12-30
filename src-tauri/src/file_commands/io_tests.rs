use super::{commands, desktop_io, pdf_io, FileCommandError};
use std::cell::Cell;
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write};
use std::rc::Rc;

#[test]
fn pdf_operations_report_missing_paths_and_reject_directories() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let missing = dir
        .path()
        .join("missing.pdf")
        .to_string_lossy()
        .into_owned();
    assert!(matches!(
        pdf_io::stat_desktop_pdf(missing.clone()),
        Err(FileCommandError::Missing)
    ));
    assert!(matches!(
        pdf_io::read_desktop_pdf_bytes(missing.clone()),
        Err(FileCommandError::Missing)
    ));
    assert!(matches!(
        pdf_io::read_cached_pdf(missing),
        Err(FileCommandError::Missing)
    ));
    let directory = dir.path().to_string_lossy().into_owned();
    assert!(matches!(
        pdf_io::stat_desktop_pdf(directory.clone()),
        Err(FileCommandError::NotAFile)
    ));
    assert!(matches!(
        pdf_io::read_desktop_pdf_bytes(directory),
        Err(FileCommandError::NotAFile)
    ));
}

#[test]
fn stat_and_both_read_paths_reject_invalid_or_truncated_headers() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let path = dir.path().join("invalid.pdf");
    for contents in [b"".as_slice(), b"%PDF", b"plain text"] {
        fs::write(&path, contents).expect("fixture PDF");
        let path = path.to_string_lossy().into_owned();
        assert!(matches!(
            pdf_io::stat_desktop_pdf(path.clone()),
            Err(FileCommandError::InvalidPdf)
        ));
        assert!(matches!(
            pdf_io::read_desktop_pdf_bytes(path.clone()),
            Err(FileCommandError::InvalidPdf)
        ));
        assert!(matches!(
            pdf_io::read_cached_pdf(path),
            Err(FileCommandError::InvalidPdf)
        ));
    }
}

#[test]
fn metadata_limit_is_checked_before_any_full_read_for_native_and_cached_pdfs() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let path = dir.path().join("large.pdf");
    let mut file = File::create(&path).expect("fixture file");
    file.write_all(b"%PDF-1.7").expect("PDF header");
    file.set_len(pdf_io::MAX_PDF_BYTES + 1)
        .expect("sparse oversize fixture");
    let path = path.to_string_lossy().into_owned();
    assert!(matches!(
        pdf_io::stat_desktop_pdf(path.clone()),
        Err(FileCommandError::TooLarge)
    ));
    assert!(matches!(
        pdf_io::read_desktop_pdf_bytes(path.clone()),
        Err(FileCommandError::TooLarge)
    ));
    assert!(matches!(
        pdf_io::read_cached_pdf(path.clone()),
        Err(FileCommandError::TooLarge)
    ));
    file.set_len(pdf_io::MAX_PDF_BYTES)
        .expect("exact limit fixture");
    assert_eq!(
        pdf_io::stat_desktop_pdf(path)
            .expect("limit is inclusive")
            .file_size,
        pdf_io::MAX_PDF_BYTES
    );
}

struct CountedReader {
    bytes: Cursor<Vec<u8>>,
    read: Rc<Cell<usize>>,
}

impl Read for CountedReader {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        let count = self.bytes.read(output)?;
        self.read.set(self.read.get() + count);
        Ok(count)
    }
}

#[test]
fn actual_read_is_bounded_even_when_the_file_grows_after_metadata() {
    let count = Rc::new(Cell::new(0));
    let reader = CountedReader {
        bytes: Cursor::new(vec![42; 100]),
        read: count.clone(),
    };
    assert!(matches!(
        pdf_io::read_bounded(reader, 8),
        Err(FileCommandError::TooLarge)
    ));
    assert_eq!(
        count.get(),
        9,
        "only the limit and one sentinel byte are read"
    );
    assert_eq!(
        pdf_io::read_bounded(Cursor::new(b"%PDF-123"), 8).expect("exact bound"),
        b"%PDF-123"
    );
    assert!(pdf_io::read_bounded(Cursor::new([]), 0)
        .expect("empty bound")
        .is_empty());
}

#[test]
fn native_and_cached_reads_preserve_identity_bytes_and_the_original_file() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let path = dir.path().join("研究 notes #1.pdf");
    let contents = b"%PDF-1.7\noriginal body";
    fs::write(&path, contents).expect("fixture PDF");
    let path = path.to_string_lossy().into_owned();
    let stat = pdf_io::stat_desktop_pdf(path.clone()).expect("metadata");
    assert_eq!(stat.path, path);
    assert_eq!(stat.name, "研究 notes #1.pdf");
    assert_eq!(stat.file_size, contents.len() as u64);
    assert_eq!(
        pdf_io::read_desktop_pdf_bytes(path.clone()).unwrap(),
        contents
    );
    let cached = pdf_io::read_cached_pdf(path.clone()).expect("cached PDF");
    assert_eq!(cached.cache_path, path);
    assert_eq!(cached.bytes, contents);
    assert_eq!(fs::read(path).expect("unchanged original"), contents);
}

#[test]
fn directory_scans_keep_the_depth_boundary_and_reject_non_directories() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let file = dir.path().join("book.pdf");
    fs::write(&file, b"%PDF-1.7").expect("fixture PDF");
    assert!(matches!(
        desktop_io::list_desktop_pdfs(file.to_string_lossy().into_owned()),
        Err(FileCommandError::NotADirectory)
    ));
    let mut nested = dir.path().to_path_buf();
    for _ in 0..21 {
        nested = nested.join("nested");
    }
    fs::create_dir_all(nested).expect("nested fixture");
    assert!(matches!(
        desktop_io::list_desktop_pdfs(dir.path().to_string_lossy().into_owned()),
        Err(FileCommandError::FolderLimit)
    ));
}

#[tokio::test]
async fn blocking_operations_run_on_a_different_thread_from_the_request() {
    let request_thread = std::thread::current().id();
    let io_thread = commands::file_operation(|| Ok(std::thread::current().id()))
        .await
        .expect("blocking operation");
    assert_ne!(request_thread, io_thread);
}

#[tokio::test]
async fn async_adapters_preserve_metadata_cached_reads_and_path_resolution_contracts() {
    let dir = tempfile::tempdir().expect("fixture directory");
    let path = dir.path().join("book.pdf");
    fs::write(&path, b"%PDF-1.7").expect("fixture PDF");
    let path = path.to_string_lossy().into_owned();
    let stat = commands::stat_desktop_pdf(path.clone())
        .await
        .expect("stat command");
    assert_eq!(stat.path, path);
    assert_eq!(stat.file_size, 8);
    commands::read_desktop_pdf_bytes(path.clone())
        .await
        .expect("binary command");
    let cached = commands::read_cached_pdf(path.clone())
        .await
        .expect("cache command");
    assert_eq!(cached.bytes, b"%PDF-1.7");
    assert_eq!(cached.cache_path, path);
    let listed = commands::list_desktop_pdfs(dir.path().to_string_lossy().into_owned())
        .await
        .expect("list command");
    assert_eq!(listed.len(), 1);
    let dropped = commands::resolve_dropped_pdf_paths(vec![path])
        .await
        .expect("drop command");
    assert_eq!(dropped.pdf_paths, listed);
    assert!(!dropped.has_directories);
}
