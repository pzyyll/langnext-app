//! On-demand PDFium runtime staging, verification, publication and local status.

use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
#[cfg(debug_assertions)]
use std::sync::{Mutex, OnceLock};

use flate2::read::GzDecoder;
use nsh_core::prelude::*;
use sha2::{Digest, Sha256};

use crate::model_files::{self, ModelAssetSpec};

/// Stable directory name for the pinned upstream `chromium/8206` release.
pub const PDFIUM_REVISION: &str = "chromium-8206";
const INSTALL_ERROR: &str = "The PDFium runtime could not be installed.";

/// One PDFium release: the archive to download and the independent library to publish.
#[derive(Debug, Clone, Copy)]
pub struct PdfiumReleaseSpec {
    pub revision: &'static str,
    pub archive: ModelAssetSpec,
    pub library_member: &'static str,
    pub library_file: &'static str,
    pub library_bytes: u32,
    pub library_sha256: &'static str,
}

impl PdfiumReleaseSpec {
    pub fn library_asset(&self) -> ModelAssetSpec {
        ModelAssetSpec {
            file: self.library_file,
            bytes: self.library_bytes,
            sha256: self.library_sha256,
            url: self.archive.url,
        }
    }
}

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub const fn pinned_release() -> Option<PdfiumReleaseSpec> {
    Some(PdfiumReleaseSpec {
        revision: PDFIUM_REVISION,
        archive: ModelAssetSpec {
            file: "pdfium-win-x64.tgz",
            bytes: 4_136_978,
            sha256: "6b24b1d1247e2471ef90042546ec8500bffc3d6948b03c367bc148e87dd45489",
            url: "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-win-x64.tgz",
        },
        library_member: "bin/pdfium.dll",
        library_file: "pdfium.dll",
        library_bytes: 8_073_216,
        library_sha256: "6cf559f7cfc9b780802a2416494b3b3043f67be8e09b08037a3b35e6a7002f8b",
    })
}

#[cfg(all(target_os = "windows", target_arch = "aarch64"))]
pub const fn pinned_release() -> Option<PdfiumReleaseSpec> {
    Some(PdfiumReleaseSpec {
        revision: PDFIUM_REVISION,
        archive: ModelAssetSpec {
            file: "pdfium-win-arm64.tgz",
            bytes: 3_810_357,
            sha256: "3cc5480ae11832940b54d974b7f1030fb42503361ae8d9ffd235673d3c6cf93d",
            url: "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-win-arm64.tgz",
        },
        library_member: "bin/pdfium.dll",
        library_file: "pdfium.dll",
        library_bytes: 7_262_720,
        library_sha256: "66e7b4887dcb934286fc559c12c87bc8fb59afc48a3eb5db6a1bad44be48939e",
    })
}

#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
pub const fn pinned_release() -> Option<PdfiumReleaseSpec> {
    Some(PdfiumReleaseSpec {
        revision: PDFIUM_REVISION,
        archive: ModelAssetSpec {
            file: "pdfium-mac-x64.tgz",
            bytes: 4_035_519,
            sha256: "db2e919b147fb3135ee7a8c4ee6266facf0639c29c15f4b057b13d57a0101122",
            url: "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-mac-x64.tgz",
        },
        library_member: "lib/libpdfium.dylib",
        library_file: "libpdfium.dylib",
        library_bytes: 8_574_768,
        library_sha256: "6c4bc7ab5d0fff37c861e1088c22ed61a74f2c4ac6d290ce78789c4a26bc24f5",
    })
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub const fn pinned_release() -> Option<PdfiumReleaseSpec> {
    Some(PdfiumReleaseSpec {
        revision: PDFIUM_REVISION,
        archive: ModelAssetSpec {
            file: "pdfium-mac-arm64.tgz",
            bytes: 3_795_861,
            sha256: "ff8b91a67548f723170700a4b6ca68d4facf40c12996b503f33b7a8b440fbc45",
            url: "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-mac-arm64.tgz",
        },
        library_member: "lib/libpdfium.dylib",
        library_file: "libpdfium.dylib",
        library_bytes: 8_094_448,
        library_sha256: "ab4c61ce931c799d9c53e88ab950c5f324f731a89abb6f65aa38493c56e54447",
    })
}

#[cfg(not(any(
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64")
)))]
pub const fn pinned_release() -> Option<PdfiumReleaseSpec> {
    None
}

/// Whether the host platform and architecture have a pinned PDFium release.
pub fn runtime_supported() -> bool {
    pinned_release().is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PdfiumLoadStatus {
    Unsupported,
    Missing,
    Invalid,
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PdfiumModelAsset {
    pub id: u32,
    pub bytes: u32,
    pub sha256: String,
    pub url: String,
}

/// Native PDFium runtime discovery, staging and publication.
#[module]
pub struct PdfiumRuntimeNative;

#[module]
impl PdfiumRuntimeNative {
    /// Whether this host has a pinned PDFium runtime.
    pub fn runtime_supported() -> bool {
        runtime_supported()
    }

    /// Lists the pinned runtime archive without making network requests.
    pub fn model_assets() -> Vec<PdfiumModelAsset> {
        let Some(spec) = pinned_release() else {
            return Vec::new();
        };
        let archive = spec.archive;
        vec![PdfiumModelAsset {
            id: 0,
            bytes: archive.bytes,
            sha256: archive.sha256.to_owned(),
            url: archive.url.to_owned(),
        }]
    }

    /// Checks only local files for a verified published runtime.
    pub fn model_ready() -> bool {
        runtime_root()
            .is_some_and(|root| pinned_release().is_some_and(|spec| installer::ready(&root, &spec)))
    }

    /// Reports local runtime availability without loading a library from the search path.
    pub fn load_status() -> PdfiumLoadStatus {
        if !runtime_supported() {
            return PdfiumLoadStatus::Unsupported;
        }
        let Some(root) = runtime_root() else {
            return PdfiumLoadStatus::Missing;
        };
        let Some(spec) = pinned_release() else {
            return PdfiumLoadStatus::Unsupported;
        };
        match installer::status(&root, &spec) {
            installer::LocalStatus::Ready => PdfiumLoadStatus::Ready,
            installer::LocalStatus::Invalid => PdfiumLoadStatus::Invalid,
            installer::LocalStatus::Missing => PdfiumLoadStatus::Missing,
        }
    }

    /// Appends one bounded chunk of the pinned `.tgz` archive into staging.
    pub fn append_model_chunk(id: u32, offset: u32, chunk: Vec<u8>) -> Result<(), String> {
        let root = runtime_root().ok_or(INSTALL_ERROR)?;
        let spec = pinned_release().ok_or(INSTALL_ERROR)?;
        installer::append_chunk(&root, &spec, id, offset, &chunk)
    }

    /// Verifies archive length and SHA-256 before staging it as complete.
    pub fn finish_model_asset(id: u32) -> Result<(), String> {
        let root = runtime_root().ok_or(INSTALL_ERROR)?;
        let spec = pinned_release().ok_or(INSTALL_ERROR)?;
        installer::finish_asset(&root, &spec, id)
    }

    /// Extracts only the verified regular library file and publishes the pinned revision.
    pub fn publish_model_download() -> Result<(), String> {
        let root = runtime_root().ok_or(INSTALL_ERROR)?;
        let spec = pinned_release().ok_or(INSTALL_ERROR)?;
        installer::publish(&root, &spec)
    }

    /// Removes interrupted download files without touching a published runtime.
    pub fn clean_model_download() {
        if let Some(root) = runtime_root() {
            installer::clean_staging(&root);
        }
    }

    /// Removes obsolete runtime revisions on startup, preserving the active revision.
    pub fn cleanup_obsolete_versions() {
        if let Some(root) = runtime_root() {
            installer::cleanup_obsolete(&root, PDFIUM_REVISION);
        }
    }

    /// Debug-build test seam: selects an isolated data directory root for runtime tests.
    #[cfg(debug_assertions)]
    pub fn set_test_data_root(root: String) {
        set_test_data_root(root);
    }
}

#[cfg(debug_assertions)]
static TEST_DATA_ROOT: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn runtime_root() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    {
        let guard = TEST_DATA_ROOT
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(root) = guard.as_ref() {
            return Some(root.join("runtime").join("pdfium"));
        }
    }
    nsh_core::data_dir().map(|directory| directory.join("runtime").join("pdfium"))
}

/// Debug-build test seam that points native PDFium lookup at an isolated data directory.
#[cfg(debug_assertions)]
pub fn set_test_data_root(root: String) {
    let guard = TEST_DATA_ROOT.get_or_init(|| Mutex::new(None));
    *guard
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(PathBuf::from(root));
}

pub(crate) fn installed_root() -> Option<PathBuf> {
    runtime_root()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn normalize_member(path: &Path) -> Option<String> {
    if path.is_absolute() {
        return None;
    }
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// Staging and publication helpers parameterized over a root directory and release spec.
pub mod installer {
    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum LocalStatus {
        Missing,
        Invalid,
        Ready,
    }

    pub fn staging_dir(root: &Path) -> PathBuf {
        root.join(".staging")
    }

    pub fn revision_dir(root: &Path, spec: &PdfiumReleaseSpec) -> PathBuf {
        root.join(spec.revision)
    }

    pub fn library_path(root: &Path, spec: &PdfiumReleaseSpec) -> PathBuf {
        revision_dir(root, spec).join(spec.library_file)
    }

    fn verify_library(path: &Path, spec: &PdfiumReleaseSpec) -> bool {
        let asset = spec.library_asset();
        model_files::verify_file(path, &asset)
    }

    pub fn status(root: &Path, spec: &PdfiumReleaseSpec) -> LocalStatus {
        let path = library_path(root, spec);
        if !path.exists() {
            return LocalStatus::Missing;
        }
        if verify_library(&path, spec) {
            LocalStatus::Ready
        } else {
            LocalStatus::Invalid
        }
    }

    pub fn ready(root: &Path, spec: &PdfiumReleaseSpec) -> bool {
        status(root, spec) == LocalStatus::Ready
    }

    pub fn append_chunk(
        root: &Path,
        spec: &PdfiumReleaseSpec,
        id: u32,
        offset: u32,
        chunk: &[u8],
    ) -> Result<(), String> {
        if id != 0 {
            return Err(INSTALL_ERROR.into());
        }
        model_files::append_chunk(
            &staging_dir(root),
            &spec.archive,
            offset,
            chunk,
            INSTALL_ERROR,
        )
    }

    pub fn finish_asset(root: &Path, spec: &PdfiumReleaseSpec, id: u32) -> Result<(), String> {
        if id != 0 {
            return Err(INSTALL_ERROR.into());
        }
        model_files::finish_asset(&staging_dir(root), &spec.archive, INSTALL_ERROR)
    }

    pub fn clean_staging(root: &Path) {
        let staging = staging_dir(root);
        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
    }

    fn extract_library(archive_path: &Path, spec: &PdfiumReleaseSpec) -> Result<Vec<u8>, String> {
        let file = File::open(archive_path).map_err(|_| INSTALL_ERROR)?;
        let decoder = GzDecoder::new(BufReader::new(file));
        let mut archive = tar::Archive::new(decoder);
        let entries = archive.entries().map_err(|_| INSTALL_ERROR)?;
        for entry in entries {
            let entry = entry.map_err(|_| INSTALL_ERROR)?;
            let path = entry.path().map_err(|_| INSTALL_ERROR)?;
            let Some(member) = normalize_member(&path) else {
                continue;
            };
            let file_name_matches = Path::new(&member)
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name == spec.library_file);
            if member == spec.library_member {
                if !entry.header().entry_type().is_file() {
                    return Err("The PDFium archive library entry is not a regular file.".into());
                }
                if entry.size() != u64::from(spec.library_bytes) {
                    return Err("The PDFium library size does not match the pinned release.".into());
                }
                let mut bytes = Vec::with_capacity(spec.library_bytes as usize);
                entry
                    .take(u64::from(spec.library_bytes) + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| INSTALL_ERROR)?;
                if bytes.len() != spec.library_bytes as usize
                    || !sha256_hex(&bytes).eq_ignore_ascii_case(spec.library_sha256)
                {
                    return Err("The PDFium library failed SHA-256 verification.".into());
                }
                return Ok(bytes);
            }
            if file_name_matches {
                return Err(
                    "The PDFium archive contains the library at an unexpected path.".into(),
                );
            }
        }
        Err("The PDFium archive did not contain the expected library.".into())
    }

    /// Extracts, verifies and publishes the expected library under its revision directory.
    ///
    /// Existing verified revisions are kept intact, including a loaded library file.
    pub fn publish(root: &Path, spec: &PdfiumReleaseSpec) -> Result<(), String> {
        let archive_path = staging_dir(root).join(spec.archive.file);
        if !model_files::verify_file(&archive_path, &spec.archive) {
            return Err(INSTALL_ERROR.into());
        }
        let bytes = extract_library(&archive_path, spec)?;
        let destination = library_path(root, spec);
        if verify_library(&destination, spec) {
            let _ = fs::remove_file(&archive_path);
            return Ok(());
        }
        let directory = revision_dir(root, spec);
        fs::create_dir_all(&directory).map_err(|_| INSTALL_ERROR)?;
        let temp = directory.join(format!(".{}.{}.tmp", spec.library_file, std::process::id()));
        fs::write(&temp, &bytes).map_err(|_| INSTALL_ERROR)?;
        if !verify_library(&temp, spec) {
            let _ = fs::remove_file(&temp);
            return Err(INSTALL_ERROR.into());
        }
        if destination.exists() {
            let _ = fs::remove_file(&destination);
        }
        if fs::rename(&temp, &destination).is_err() {
            let _ = fs::remove_file(&temp);
            return Err(INSTALL_ERROR.into());
        }
        let _ = fs::remove_file(&archive_path);
        if let Some(staging) = destination
            .parent()
            .and_then(|dir| dir.parent())
            .map(|parent| parent.join(".staging"))
            && staging.exists()
            && fs::read_dir(&staging)
                .map(|mut entries| entries.next().is_none())
                .unwrap_or(false)
        {
            let _ = fs::remove_dir(&staging);
        }
        Ok(())
    }

    /// Removes other revision directories on startup; keeps the active revision and staging.
    pub fn cleanup_obsolete(root: &Path, keep_revision: &str) {
        let Ok(entries) = fs::read_dir(root) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name == keep_revision || name == ".staging" {
                continue;
            }
            if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}
