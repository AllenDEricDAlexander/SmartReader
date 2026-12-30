use super::{DroppedPdfPaths, FileCommandError};
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

pub(super) fn reveal_desktop_file(path: String) -> Result<(), FileCommandError> {
    let mut command = reveal_file_command(Path::new(&path))?;
    #[cfg(target_os = "windows")]
    {
        // Explorer may keep running after opening its window.
        command
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| FileCommandError::Reveal(error.to_string()))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let output = command
            .output()
            .map_err(|error| FileCommandError::Reveal(error.to_string()))?;
        if output.status.success() {
            Ok(())
        } else {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(FileCommandError::Reveal(if detail.is_empty() {
                output.status.to_string()
            } else {
                detail
            }))
        }
    }
}

pub(super) fn reveal_file_command(path: &Path) -> Result<Command, FileCommandError> {
    if !path.is_absolute() {
        return Err(FileCommandError::InvalidRevealPath);
    }
    let metadata = fs::metadata(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => FileCommandError::Missing,
        _ => FileCommandError::Io(error),
    })?;
    if !metadata.is_file() {
        return Err(FileCommandError::NotAFile);
    }

    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("/usr/bin/open");
        command.arg("-R").arg(path);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("explorer.exe");
        command.arg("/select,").arg(path);
        command
    };
    #[cfg(target_os = "linux")]
    let mut command = file_manager_show_items_command(path)?;
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    return Err(FileCommandError::Reveal("当前系统不支持文件定位".into()));

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        command.stdin(Stdio::null());
        Ok(command)
    }
}

#[cfg(any(target_os = "linux", test))]
pub(super) fn file_manager_show_items_command(path: &Path) -> Result<Command, FileCommandError> {
    let uri =
        reqwest::Url::from_file_path(path).map_err(|_| FileCommandError::InvalidRevealPath)?;
    let items = serde_json::to_string(&[uri.as_str()])
        .map_err(|error| FileCommandError::Reveal(error.to_string()))?;
    let mut command = Command::new("gdbus");
    command.args([
        "call",
        "--session",
        "--timeout",
        "5",
        "--dest",
        "org.freedesktop.FileManager1",
        "--object-path",
        "/org/freedesktop/FileManager1",
        "--method",
        "org.freedesktop.FileManager1.ShowItems",
        &items,
        "''",
    ]);
    Ok(command)
}

pub(super) fn list_desktop_pdfs(directory: String) -> Result<Vec<String>, FileCommandError> {
    let root = fs::canonicalize(directory)?;
    if !root.is_dir() {
        return Err(FileCommandError::NotADirectory);
    }
    let mut pending = vec![(root, 0usize)];
    let mut files = Vec::new();
    while let Some((directory, depth)) = pending.pop() {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let file_type = entry.file_type()?;
            // Do not follow links outside the selected tree or recurse through cycles.
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if depth >= 20 {
                    return Err(FileCommandError::FolderLimit);
                }
                pending.push((entry.path(), depth + 1));
            } else if file_type.is_file()
                && entry
                    .path()
                    .extension()
                    .and_then(|value| value.to_str())
                    .is_some_and(|value| value.eq_ignore_ascii_case("pdf"))
            {
                files.push(entry.path().to_string_lossy().into_owned());
                if files.len() > 2000 {
                    return Err(FileCommandError::FolderLimit);
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

pub(super) fn resolve_dropped_pdf_paths(
    paths: Vec<String>,
) -> Result<DroppedPdfPaths, FileCommandError> {
    let mut pdf_paths = std::collections::BTreeSet::new();
    let mut has_directories = false;
    for path in paths {
        let path = fs::canonicalize(path)?;
        if path.is_dir() {
            has_directories = true;
            pdf_paths.extend(list_desktop_pdfs(path.to_string_lossy().into_owned())?);
        } else if path.is_file()
            && path
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case("pdf"))
        {
            pdf_paths.insert(path.to_string_lossy().into_owned());
        }
        if pdf_paths.len() > 2000 {
            return Err(FileCommandError::FolderLimit);
        }
    }
    Ok(DroppedPdfPaths {
        pdf_paths: pdf_paths.into_iter().collect(),
        has_directories,
    })
}
