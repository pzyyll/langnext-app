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
        match platform_open_folder(&folder) {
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
    match platform_open_folder(&folder) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("Could not open the folder `{}`: {error}", folder.display());
            false
        }
    }
}

#[cfg(windows)]
fn platform_open_folder(folder: &std::path::Path) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{HSTRING, PCWSTR, w};

    // SAFETY: plain call with NUL-terminated strings that stay alive during it.
    let instance = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(folder.as_os_str()),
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
fn platform_open_folder(folder: &std::path::Path) -> Result<(), String> {
    // Finder opens the folder through LaunchServices, which needs no window state of its own.
    let status = std::process::Command::new("open")
        .arg(folder)
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("`open` exited with {status}"))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_open_folder(_folder: &std::path::Path) -> Result<(), String> {
    Err("Only Windows and macOS open a folder in the file manager.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::open_existing_folder;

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
}
