//! Locates the ONNX Runtime shared library on hosts without dynamic linking.
//!
//! `ort`'s prebuilt binaries cover Windows and Apple Silicon macOS, which link the
//! runtime at build time. Intel Macs load it instead: the packaged app carries a
//! signed copy beside its executable, and a local install serves development runs.

/// Loads ONNX Runtime once, from the first candidate that exists.
///
/// Returns `false` when no shared library is present, so the model features report
/// themselves unavailable instead of failing at inference time.
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
pub fn load() -> bool {
    use std::sync::OnceLock;

    static LOADED: OnceLock<bool> = OnceLock::new();

    *LOADED.get_or_init(|| {
        let Some(path) = candidate_paths().into_iter().find(|path| path.is_file()) else {
            log::warn!("No ONNX Runtime library found; local inference stays unavailable.");
            return false;
        };
        // Keep the builder out of scope: the call itself loads the library, and the
        // first `ort::init()` from a model crate creates the one environment afterwards.
        match ort::init_from(&path) {
            Ok(_) => {
                log::info!("Loaded ONNX Runtime from {}", path.display());
                true
            }
            Err(error) => {
                log::warn!(
                    "Could not load ONNX Runtime from {}: {error}",
                    path.display()
                );
                false
            }
        }
    })
}

/// Every place the runtime may live, in preference order.
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
fn candidate_paths() -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();
    if let Ok(explicit) = std::env::var("ORT_DYLIB_PATH")
        && !explicit.is_empty()
    {
        paths.push(std::path::PathBuf::from(explicit));
    }
    if let Ok(executable) = std::env::current_exe()
        && let Some(directory) = executable.parent()
    {
        paths.push(directory.join("libonnxruntime.dylib"));
        paths.push(directory.join("../Frameworks/libonnxruntime.dylib"));
    }
    paths.push(std::path::PathBuf::from(
        "/usr/local/lib/libonnxruntime.dylib",
    ));
    paths.push(std::path::PathBuf::from(
        "/opt/homebrew/lib/libonnxruntime.dylib",
    ));
    paths
}

/// Windows and Apple Silicon macOS link ONNX Runtime at build time.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub fn load() -> bool {
    true
}
