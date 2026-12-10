//! Folders the interface opens in the system file manager.

use nsh_core::prelude::*;

/// Native actions on the files the app keeps.
#[module]
pub struct AppPathsNative;

#[module]
impl AppPathsNative {
    /// Opens the folder holding the app's log files in the system's file manager.
    ///
    /// # Rust
    ///
    /// Takes the folder of the file the app's logger writes (`log_file`), making it when the
    /// logger has written nothing there yet. Resolves false when the app writes no log file or
    /// the file manager could not open the folder.
    pub fn open_logs_folder() -> bool {
        let Some(folder) = logs_folder() else {
            log::warn!("There is no logs folder to open: the app writes no log file.");
            return false;
        };
        if let Err(error) = std::fs::create_dir_all(&folder) {
            log::warn!(
                "Could not make the logs folder `{}`: {error}",
                folder.display()
            );
            return false;
        }
        match platform_open_path(&folder) {
            Ok(()) => true,
            Err(error) => {
                log::warn!(
                    "Could not open the logs folder `{}`: {error}",
                    folder.display()
                );
                false
            }
        }
    }

    /// Opens an existing folder in the system's file manager.
    ///
    /// # Rust
    ///
    /// Takes the folder path. Resolves false when the path is empty, is not a folder, or the
    /// file manager could not open it. Does not create the folder.
    pub fn open_folder(path: String) -> bool {
        open_existing_folder(&path)
    }

    /// Opens an existing supported document file in the system's default application.
    ///
    /// # Rust
    ///
    /// Accepts existing regular files with `.pdf`, `.docx`, `.pptx`, `.txt`, or `.md` extensions only.
    /// Resolves false when missing, unsupported, a folder, or the platform cannot open it.
    pub fn open_file(path: String) -> bool {
        open_existing_document_file(&path)
    }
}

fn logs_folder() -> Option<std::path::PathBuf> {
    log_file().and_then(|file| file.parent().map(std::path::Path::to_path_buf))
}

fn open_existing_folder(path: &str) -> bool {
    let folder = std::path::PathBuf::from(path.trim());
    if folder.as_os_str().is_empty() || !folder.is_dir() {
        log::warn!("There is no folder to open at `{}`.", folder.display());
        return false;
    }
    match platform_open_path(&folder) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("Could not open the folder `{}`: {error}", folder.display());
            false
        }
    }
}

fn is_openable_document_extension(path: &std::path::Path) -> bool {
    let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf" | "docx" | "pptx" | "txt" | "md"
    )
}

fn is_markdown_path(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn open_existing_document_file(path: &str) -> bool {
    let file = std::path::PathBuf::from(path.trim());
    if file.as_os_str().is_empty() || !file.is_file() || !is_openable_document_extension(&file) {
        log::warn!("There is no supported document file to open.");
        return false;
    }
    let opened = if is_markdown_path(&file) {
        platform_open_text_path(&file)
    } else {
        platform_open_path(&file)
    };
    match opened {
        Ok(()) => true,
        Err(error) => {
            log::warn!("Could not open the document file: {error}");
            false
        }
    }
}

#[cfg(windows)]
fn platform_open_text_path(target: &std::path::Path) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{HSTRING, PCWSTR, w};

    // Notepad avoids a broken Markdown association that could execute the file as code.
    let parameters = format!("\"{}\"", target.display());
    // SAFETY: plain call with NUL-terminated strings that stay alive during it.
    let instance = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from("notepad.exe"),
            &HSTRING::from(parameters),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if instance.0 as isize > 32 {
        Ok(())
    } else {
        Err(windows::core::Error::from_thread().to_string())
    }
}

#[cfg(target_os = "macos")]
fn platform_open_text_path(target: &std::path::Path) -> Result<(), String> {
    let status = std::process::Command::new("open")
        .arg("-t")
        .arg(target)
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open -t exited with {status}"))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_open_text_path(_target: &std::path::Path) -> Result<(), String> {
    Err("Only Windows and macOS open paths in the system shell.".to_owned())
}

#[cfg(windows)]
fn platform_open_path(target: &std::path::Path) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{HSTRING, PCWSTR, w};

    // SAFETY: plain call with NUL-terminated strings that stay alive during it.
    let instance = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(target.as_os_str()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    // Above 32 is success; the rest are error codes.
    if instance.0 as isize > 32 {
        Ok(())
    } else {
        Err(windows::core::Error::from_thread().to_string())
    }
}

#[cfg(target_os = "macos")]
fn platform_open_path(target: &std::path::Path) -> Result<(), String> {
    // LaunchServices opens the folder in Finder or the file in its default viewer.
    let status = std::process::Command::new("open")
        .arg(target)
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("`open` exited with {status}"))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_open_path(_target: &std::path::Path) -> Result<(), String> {
    Err("Only Windows and macOS open paths in the system shell.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::{
        is_markdown_path, is_openable_document_extension, open_existing_document_file,
        open_existing_folder,
    };
    use std::path::Path;

    #[test]
    fn a_missing_or_non_folder_path_does_not_open() {
        assert!(!open_existing_folder(""));
        assert!(!open_existing_folder("   "));
        let missing = std::env::temp_dir().join("langnext-missing-dictionary-folder");
        let _ = std::fs::remove_dir_all(&missing);
        assert!(!open_existing_folder(&missing.to_string_lossy()));

        let file = std::env::temp_dir().join("langnext-not-a-dictionary-folder.txt");
        std::fs::write(&file, b"x").unwrap();
        assert!(!open_existing_folder(&file.to_string_lossy()));
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn document_open_file_rejects_missing_folders_and_unsupported_extensions() {
        assert!(!open_existing_document_file(""));
        assert!(!open_existing_document_file("   "));
        assert!(!open_existing_document_file(
            &std::env::temp_dir().to_string_lossy()
        ));

        let exe = std::env::temp_dir().join("langnext-disallowed-test.exe");
        std::fs::write(&exe, b"mz").unwrap();
        assert!(!open_existing_document_file(&exe.to_string_lossy()));
        let _ = std::fs::remove_file(&exe);

        assert!(is_openable_document_extension(Path::new("report.pdf")));
        assert!(is_openable_document_extension(Path::new("guide.DOCX")));
        assert!(is_openable_document_extension(Path::new("deck.pptx")));
        assert!(is_openable_document_extension(Path::new("notes.txt")));
        assert!(is_openable_document_extension(Path::new("Home.zh.md")));
        assert!(is_markdown_path(Path::new("Home.zh.md")));
        assert!(is_markdown_path(Path::new("README.MD")));
        assert!(!is_markdown_path(Path::new("notes.txt")));
        assert!(!is_openable_document_extension(Path::new("legacy.doc")));
        assert!(!is_openable_document_extension(Path::new("script.ps1")));
    }
}
