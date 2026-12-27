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
        match platform_open_folder_path(&folder) {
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
    open_existing_folder_path(std::path::Path::new(path.trim()))
}

pub(crate) fn open_existing_folder_path(folder: &std::path::Path) -> bool {
    if folder.as_os_str().is_empty() || !folder.is_dir() {
        log::warn!("There is no folder to open at `{}`.", folder.display());
        return false;
    }
    match platform_open_folder_path(folder) {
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
        "pdf" | "docx" | "xlsx" | "pptx" | "txt" | "md"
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
        platform_open_markdown_path(&file)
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
fn platform_open_markdown_path(target: &std::path::Path) -> Result<(), String> {
    match platform_open_default_with_exit_check(target) {
        Ok(()) => Ok(()),
        Err(error) => {
            log::warn!("Markdown default application failed: {error}; using a text editor.");
            platform_open_text_path(target)
        }
    }
}

#[cfg(target_os = "macos")]
fn platform_open_markdown_path(target: &std::path::Path) -> Result<(), String> {
    match platform_open_path(target) {
        Ok(()) => Ok(()),
        Err(error) => {
            log::warn!("Markdown default application failed: {error}; using a text editor.");
            platform_open_text_path(target)
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_open_markdown_path(target: &std::path::Path) -> Result<(), String> {
    platform_open_path(target)
}

#[cfg(windows)]
fn platform_open_default_with_exit_check(target: &std::path::Path) -> Result<(), String> {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{HSTRING, PCWSTR, w};

    let file = HSTRING::from(target.as_os_str());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("open"),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: info and file stay alive for the call and the returned process handle.
    unsafe { ShellExecuteExW(&mut info) }.map_err(|error| error.to_string())?;
    if info.hProcess.is_invalid() {
        return Ok(());
    }
    // A broken Markdown association can start a script host that exits at once with an error.
    let wait = unsafe { WaitForSingleObject(info.hProcess, 1_000) };
    let result = if wait == WAIT_TIMEOUT {
        Ok(())
    } else if wait == WAIT_OBJECT_0 {
        let mut code = 0_u32;
        match unsafe { GetExitCodeProcess(info.hProcess, &mut code) } {
            Ok(()) if code == 0 => Ok(()),
            Ok(()) => Err(format!("default application exited with code {code}")),
            Err(error) => Err(error.to_string()),
        }
    } else {
        Err(format!("default application wait failed ({})", wait.0))
    };
    let _ = unsafe { CloseHandle(info.hProcess) };
    result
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
fn platform_open_folder_path(folder: &std::path::Path) -> Result<(), String> {
    // Explorer opens the folder directly without the COM requirements of ShellExecuteW.
    match std::process::Command::new("explorer.exe")
        .arg(folder)
        .spawn()
    {
        Ok(_) => Ok(()),
        Err(error) => {
            log::warn!(
                "Could not start Explorer for `{}`: {error}; falling back to the shell.",
                folder.display()
            );
            platform_open_path(folder)
        }
    }
}

#[cfg(target_os = "macos")]
fn platform_open_folder_path(folder: &std::path::Path) -> Result<(), String> {
    platform_open_path(folder)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_open_folder_path(_folder: &std::path::Path) -> Result<(), String> {
    Err("Only Windows and macOS open folders in the system shell.".to_owned())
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
        assert!(is_openable_document_extension(Path::new(
            "Budget_2026.xlsx"
        )));
        assert!(is_openable_document_extension(Path::new(
            "BUDGET_2026.XLSX"
        )));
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
