use super::{validate_pdf_bytes, CachedPdfFile, DesktopPdfMetadata, FileCommandError};
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::Path;
use time::OffsetDateTime;

pub(super) const MAX_PDF_BYTES: u64 = 128 * 1024 * 1024;

fn open_pdf(path: &Path) -> Result<(File, Metadata), FileCommandError> {
    let metadata = fs::metadata(path).map_err(file_error)?;
    validate_metadata(&metadata)?;
    let file = File::open(path).map_err(file_error)?;
    let metadata = file.metadata()?;
    validate_metadata(&metadata)?;
    Ok((file, metadata))
}

fn file_error(error: io::Error) -> FileCommandError {
    match error.kind() {
        io::ErrorKind::NotFound => FileCommandError::Missing,
        _ => FileCommandError::Io(error),
    }
}

fn validate_metadata(metadata: &Metadata) -> Result<(), FileCommandError> {
    if !metadata.is_file() {
        return Err(FileCommandError::NotAFile);
    }
    if metadata.len() > MAX_PDF_BYTES {
        return Err(FileCommandError::TooLarge);
    }
    Ok(())
}

fn validate_header(mut reader: impl Read) -> Result<(), FileCommandError> {
    let mut header = [0u8; 5];
    reader.read_exact(&mut header).map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            FileCommandError::InvalidPdf
        } else {
            FileCommandError::Io(error)
        }
    })?;
    validate_pdf_bytes(&header)
}

#[cfg(test)]
pub(super) fn validate_pdf_header(path: &Path) -> Result<(), FileCommandError> {
    let (file, _) = open_pdf(path)?;
    validate_header(file)
}

pub(super) fn stat_desktop_pdf(path: String) -> Result<DesktopPdfMetadata, FileCommandError> {
    let path_ref = Path::new(&path);
    let (file, metadata) = open_pdf(path_ref)?;
    validate_header(file)?;
    let modified_at = metadata.modified().ok().and_then(|modified| {
        OffsetDateTime::from(modified)
            .format(&time::format_description::well_known::Rfc3339)
            .ok()
    });
    Ok(DesktopPdfMetadata {
        path: path_ref.to_string_lossy().into_owned(),
        name: path_ref
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Untitled.pdf")
            .to_string(),
        file_size: metadata.len(),
        modified_at,
    })
}

/// The extra byte detects growth after stat without ever reading an unbounded file.
pub(super) fn read_bounded(reader: impl Read, limit: u64) -> Result<Vec<u8>, FileCommandError> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(FileCommandError::TooLarge);
    }
    Ok(bytes)
}

pub(super) fn read_desktop_pdf_bytes(path: String) -> Result<Vec<u8>, FileCommandError> {
    let (file, _) = open_pdf(Path::new(&path))?;
    // Validate the bytes already read, rather than reopening the PDF for its header.
    let bytes = read_bounded(file, MAX_PDF_BYTES)?;
    validate_pdf_bytes(&bytes)?;
    Ok(bytes)
}

pub(super) fn read_cached_pdf(cache_path: String) -> Result<CachedPdfFile, FileCommandError> {
    let bytes = read_desktop_pdf_bytes(cache_path.clone())?;
    Ok(CachedPdfFile { cache_path, bytes })
}
