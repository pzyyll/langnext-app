//! Native dialogs and bounded no-overwrite file access for configuration transfer.
//!
//! Paths never leave the picker operation, and no plaintext is written to a temporary file
//! for encrypted export: the caller supplies the final bytes (plain JSON or sealed text).

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;

use crate::configuration_crypto::{FILE_ENCODED_LIMIT, FILE_PLAINTEXT_LIMIT};
use crate::document_files::{DocumentReadStatus, read_limited_bytes};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ConfigurationFileReadStatus {
    Read,
    Cancelled,
    Empty,
    TooLarge,
    Unsupported,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ConfigurationFileReadResult {
    pub status: ConfigurationFileReadStatus,
    pub name: Option<String>,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ConfigurationFileSaveStatus {
    Saved,
    Cancelled,
    Exists,
    TooLarge,
    Unsupported,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ConfigurationFileSaveResult {
    pub status: ConfigurationFileSaveStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SaveKind {
    Json,
    Langnext,
    History,
}

impl SaveKind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "json" => Some(Self::Json),
            "langnext" => Some(Self::Langnext),
            "history" => Some(Self::History),
            _ => None,
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Json => ".json",
            Self::Langnext => ".langnext",
            Self::History => ".langnext-history",
        }
    }

    fn limit(self) -> usize {
        match self {
            Self::Json => FILE_PLAINTEXT_LIMIT,
            Self::Langnext | Self::History => FILE_ENCODED_LIMIT,
        }
    }
}

/// Native OS dialogs and bounded transfer-file operations.
#[module]
pub struct ConfigurationFilesNative;

#[module]
impl ConfigurationFilesNative {
    /// Picks one configuration file (`.json` or `.langnext`) and returns bounded bytes only.
    pub async fn pick_configuration_file(kind: String) -> ConfigurationFileReadResult {
        if kind != "configuration" && kind != "history" {
            return failed_read();
        }
        #[cfg(any(windows, target_os = "macos"))]
        let chosen = {
            let dialog = if kind == "history" {
                rfd::AsyncFileDialog::new()
                    .add_filter("Quick Translate history", &["langnext-history"])
            } else {
                rfd::AsyncFileDialog::new()
                    .add_filter("Langnext configuration", &["json", "langnext"])
            };
            dialog
                .pick_file()
                .await
                .map(|handle| handle.path().to_path_buf())
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        let chosen: Option<PathBuf> = {
            let _ = kind;
            return unsupported_read();
        };
        let Some(path) = chosen else {
            return cancelled_read();
        };
        read_selected_configuration(&path, &kind)
    }

    /// Shows the matching save dialog and publishes complete bytes without overwriting an existing file.
    pub async fn save_configuration_file(
        kind: String,
        suggested_name: String,
        bytes: Vec<u8>,
    ) -> ConfigurationFileSaveResult {
        let Some(save_kind) = SaveKind::parse(&kind) else {
            return save_result(ConfigurationFileSaveStatus::Unsupported);
        };
        if bytes.len() > save_kind.limit() {
            return save_result(ConfigurationFileSaveStatus::TooLarge);
        }
        #[cfg(any(windows, target_os = "macos"))]
        let chosen = {
            let dialog = match save_kind {
                SaveKind::Json => rfd::AsyncFileDialog::new().add_filter("JSON", &["json"]),
                SaveKind::Langnext => {
                    rfd::AsyncFileDialog::new().add_filter("Langnext configuration", &["langnext"])
                }
                SaveKind::History => rfd::AsyncFileDialog::new()
                    .add_filter("Quick Translate history", &["langnext-history"]),
            };
            dialog
                .set_file_name(&suggested_name)
                .save_file()
                .await
                .map(|handle| handle.path().to_path_buf())
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        let chosen: Option<PathBuf> = {
            let _ = (save_kind, suggested_name);
            return save_result(ConfigurationFileSaveStatus::Unsupported);
        };
        let Some(path) = chosen else {
            return save_result(ConfigurationFileSaveStatus::Cancelled);
        };
        let path = with_required_extension(path, save_kind.extension());
        save_result(write_new_configuration_file(
            &path,
            &bytes,
            save_kind.limit(),
        ))
    }
}

fn failed_read() -> ConfigurationFileReadResult {
    ConfigurationFileReadResult {
        status: ConfigurationFileReadStatus::Failed,
        name: None,
        bytes: None,
    }
}

fn cancelled_read() -> ConfigurationFileReadResult {
    ConfigurationFileReadResult {
        status: ConfigurationFileReadStatus::Cancelled,
        name: None,
        bytes: None,
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn unsupported_read() -> ConfigurationFileReadResult {
    ConfigurationFileReadResult {
        status: ConfigurationFileReadStatus::Unsupported,
        name: None,
        bytes: None,
    }
}

fn named_read(status: ConfigurationFileReadStatus, name: String) -> ConfigurationFileReadResult {
    ConfigurationFileReadResult {
        status,
        name: Some(name),
        bytes: None,
    }
}

fn save_result(status: ConfigurationFileSaveStatus) -> ConfigurationFileSaveResult {
    ConfigurationFileSaveResult { status }
}

fn allowed_pick_name(name: &str, kind: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if kind == "history" {
        lower.ends_with(".langnext-history")
    } else {
        lower.ends_with(".json") || lower.ends_with(".langnext")
    }
}

fn read_selected_configuration(path: &Path, kind: &str) -> ConfigurationFileReadResult {
    let Some(name) = path
        .file_name()
        .and_then(|value| value.to_str())
        .map(str::to_owned)
    else {
        return failed_read();
    };
    if !allowed_pick_name(&name, kind) {
        return named_read(ConfigurationFileReadStatus::Unsupported, name);
    }
    let limit = if name.to_ascii_lowercase().ends_with(".json") {
        FILE_PLAINTEXT_LIMIT
    } else {
        FILE_ENCODED_LIMIT
    };
    read_configuration_file(path, &name, limit)
}

fn read_configuration_file(path: &Path, name: &str, limit: usize) -> ConfigurationFileReadResult {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(_) => return failed_read(),
    };
    if meta.is_dir() {
        return named_read(ConfigurationFileReadStatus::Unsupported, name.to_owned());
    }
    if meta.len() > limit as u64 {
        return named_read(ConfigurationFileReadStatus::TooLarge, name.to_owned());
    }
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => return failed_read(),
    };
    match read_limited_bytes(&mut file, limit as u64) {
        Ok(bytes) => ConfigurationFileReadResult {
            status: ConfigurationFileReadStatus::Read,
            name: Some(name.to_owned()),
            bytes: Some(bytes),
        },
        Err(DocumentReadStatus::TooLarge) => {
            named_read(ConfigurationFileReadStatus::TooLarge, name.to_owned())
        }
        Err(DocumentReadStatus::Empty) => {
            named_read(ConfigurationFileReadStatus::Empty, name.to_owned())
        }
        Err(_) => failed_read(),
    }
}

fn with_required_extension(mut path: PathBuf, extension: &str) -> PathBuf {
    let has_extension = path
        .file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().ends_with(extension));
    if !has_extension {
        let mut os = path.into_os_string();
        os.push(extension);
        path = PathBuf::from(os);
    }
    path
}

struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn publish_complete(temp: &Path, destination: &Path) -> Result<(), ConfigurationFileSaveStatus> {
    if destination.exists() {
        return Err(ConfigurationFileSaveStatus::Exists);
    }
    #[cfg(windows)]
    {
        fs::rename(temp, destination).map_err(|_| {
            if destination.exists() {
                ConfigurationFileSaveStatus::Exists
            } else {
                ConfigurationFileSaveStatus::Failed
            }
        })
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(temp, destination).map_err(|_| {
            if destination.exists() {
                ConfigurationFileSaveStatus::Exists
            } else {
                ConfigurationFileSaveStatus::Failed
            }
        })?;
        Ok(())
    }
}

/// Publishes complete bytes only when `path` does not exist. Partial files are removed on return.
pub fn write_new_configuration_file(
    path: &Path,
    bytes: &[u8],
    limit: usize,
) -> ConfigurationFileSaveStatus {
    if bytes.len() > limit {
        return ConfigurationFileSaveStatus::TooLarge;
    }
    if path.as_os_str().is_empty() || path.exists() {
        return if path.as_os_str().is_empty() {
            ConfigurationFileSaveStatus::Failed
        } else {
            ConfigurationFileSaveStatus::Exists
        };
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        return ConfigurationFileSaveStatus::Failed;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = TempFile(parent.join(format!(".{}.{nanos}.partial", std::process::id())));
    let written = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp.0)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if written.is_err() {
        return ConfigurationFileSaveStatus::Failed;
    }
    match publish_complete(&temp.0, path) {
        Ok(()) => ConfigurationFileSaveStatus::Saved,
        Err(status) => status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn publishes_complete_bytes_and_never_overwrites_or_leaves_temp_files() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("config.json");
        assert_eq!(
            write_new_configuration_file(&path, b"{\"saved\":1}", FILE_PLAINTEXT_LIMIT),
            ConfigurationFileSaveStatus::Saved
        );
        assert_eq!(fs::read(&path).unwrap(), b"{\"saved\":1}");
        assert_eq!(
            write_new_configuration_file(&path, b"replacement", FILE_PLAINTEXT_LIMIT),
            ConfigurationFileSaveStatus::Exists
        );
        assert_eq!(fs::read(&path).unwrap(), b"{\"saved\":1}");
        let names: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["config.json"]);
    }

    #[test]
    fn enforces_kind_limits_before_writing() {
        let dir = tempdir().unwrap();
        let json_over = dir.path().join("over.json");
        assert_eq!(
            write_new_configuration_file(
                &json_over,
                &vec![b'a'; FILE_PLAINTEXT_LIMIT + 1],
                FILE_PLAINTEXT_LIMIT,
            ),
            ConfigurationFileSaveStatus::TooLarge
        );
        assert!(!json_over.exists());
        let json_exact = dir.path().join("exact.json");
        assert_eq!(
            write_new_configuration_file(
                &json_exact,
                &vec![b'a'; FILE_PLAINTEXT_LIMIT],
                FILE_PLAINTEXT_LIMIT
            ),
            ConfigurationFileSaveStatus::Saved
        );
        let sealed_over = dir.path().join("over.langnext");
        assert_eq!(
            write_new_configuration_file(
                &sealed_over,
                &vec![b'a'; FILE_ENCODED_LIMIT + 1],
                FILE_ENCODED_LIMIT,
            ),
            ConfigurationFileSaveStatus::TooLarge
        );
        assert!(!sealed_over.exists());
    }

    #[test]
    fn reads_selected_files_with_extension_and_size_checks() {
        let dir = tempdir().unwrap();
        let json = dir.path().join("config.json");
        fs::write(&json, b"{\"ok\":true}").unwrap();
        let read = read_selected_configuration(&json, "configuration");
        assert_eq!(read.status, ConfigurationFileReadStatus::Read);
        assert_eq!(read.name.as_deref(), Some("config.json"));
        assert_eq!(read.bytes.as_deref(), Some(b"{\"ok\":true}".as_slice()));

        let wrong = dir.path().join("notes.txt");
        fs::write(&wrong, b"{}").unwrap();
        assert_eq!(
            read_selected_configuration(&wrong, "configuration").status,
            ConfigurationFileReadStatus::Unsupported
        );

        let big_json = dir.path().join("big.json");
        fs::write(&big_json, vec![b'a'; FILE_PLAINTEXT_LIMIT + 1]).unwrap();
        assert_eq!(
            read_selected_configuration(&big_json, "configuration").status,
            ConfigurationFileReadStatus::TooLarge
        );

        let history = dir.path().join("history.langnext-history");
        fs::write(&history, b"sealed history").unwrap();
        assert_eq!(
            read_selected_configuration(&history, "history").status,
            ConfigurationFileReadStatus::Read
        );
        assert_eq!(
            read_selected_configuration(&history, "configuration").status,
            ConfigurationFileReadStatus::Unsupported
        );
        assert_eq!(
            read_selected_configuration(&dir.path().join("missing.json"), "configuration").status,
            ConfigurationFileReadStatus::Failed
        );
    }

    #[test]
    fn save_adds_the_required_extension_when_missing() {
        assert_eq!(
            with_required_extension(PathBuf::from("draft"), ".langnext"),
            PathBuf::from("draft.langnext")
        );
        assert_eq!(
            with_required_extension(PathBuf::from("draft.LANGNEXT"), ".langnext"),
            PathBuf::from("draft.LANGNEXT")
        );
    }
}
