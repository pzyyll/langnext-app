//! Windows CPU local OCR backed by `oar-ocr` and PP-OCRv6 Small.

#[cfg(any(windows, target_os = "macos"))]
use std::io::Cursor;

#[cfg(any(windows, target_os = "macos"))]
use image::{DynamicImage, ImageDecoder, Limits, Rgb, RgbImage, codecs::png::PngDecoder};
use nsh_core::prelude::*;

use crate::model_files::ModelAssetSpec;

#[cfg(any(windows, target_os = "macos"))]
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
#[cfg(any(windows, target_os = "macos"))]
const MAX_PNG_BYTES: usize = 3 * 1024 * 1024;
#[cfg(any(windows, target_os = "macos"))]
const MAX_IMAGE_EDGE: u32 = 8192;
#[cfg(any(windows, target_os = "macos"))]
const MAX_IMAGE_PIXELS: u64 = 4096 * 4096;
#[cfg(any(windows, target_os = "macos"))]
const MAX_DECODE_ALLOC_BYTES: u64 = 64 * 1024 * 1024;
const INSTALL_ERROR: &str = "Could not install the PaddleOCR model.";

const DET_FILE: &str = "pp-ocrv6_small_det.onnx";
const REC_FILE: &str = "pp-ocrv6_small_rec.onnx";
const DICT_FILE: &str = "ppocrv6_dict.txt";

const ASSETS: &[ModelAssetSpec] = &[
    ModelAssetSpec {
        file: DET_FILE,
        bytes: 9_880_512,
        sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
        url: "https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/pp-ocrv6_small_det.onnx",
    },
    ModelAssetSpec {
        file: REC_FILE,
        bytes: 21_159_378,
        sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
        url: "https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/pp-ocrv6_small_rec.onnx",
    },
    ModelAssetSpec {
        file: DICT_FILE,
        bytes: 74_947,
        sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
        url: "https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/ppocrv6_dict.txt",
    },
];

/// Pinned PP-OCRv6 Small assets in installation order.
pub fn pinned_model_assets() -> &'static [ModelAssetSpec] {
    ASSETS
}

/// Outcome of one local PaddleOCR recognition attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PaddleOcrStatus {
    /// Recognition completed and produced trimmed text lines.
    Recognized,
    /// Recognition completed without detecting any text.
    NoText,
    /// Required model files are missing, incomplete, or corrupt.
    Unavailable,
    /// Local PaddleOCR is unsupported on this operating system.
    Unsupported,
    /// Input bytes were not a valid PNG within size limits.
    InvalidImage,
    /// Another local OCR recognition job is already active.
    Busy,
    /// Native model initialization or inference failed.
    Failed,
}

/// Structured result returned across the NSH native bridge.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PaddleOcrResult {
    /// Outcome status of the request.
    pub status: PaddleOcrStatus,
    /// Recognized text lines joined with `\n`, present only for `Recognized`.
    pub text: Option<String>,
    /// Positioned text in the submitted PNG's pixel coordinates.
    pub lines: Option<Vec<PaddleOcrLine>>,
}

impl PaddleOcrResult {
    fn empty(status: PaddleOcrStatus) -> Self {
        Self {
            status,
            text: None,
            lines: None,
        }
    }
}

/// Axis-aligned bounds of a recognized text region.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PaddleOcrLine {
    pub text: String,
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

/// One pinned file in the PP-OCRv6 Small model bundle.
#[derive(Debug, Clone, JsObject)]
pub struct PaddleOcrModelAsset {
    /// File index used by the native installer.
    pub id: u32,
    /// Exact number of bytes in the file.
    pub bytes: u32,
    /// Expected lowercase hex SHA-256 digest.
    pub sha256: String,
    /// Official HTTPS release download URL.
    pub url: String,
}

/// Error returned by the core local PaddleOCR runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaddleOcrError {
    /// Local PaddleOCR is unsupported on this platform.
    Unsupported,
    /// One or more required model files are missing or failed verification.
    MissingModel,
    /// Input PNG bytes failed validation or memory bounds.
    InvalidImage,
    /// Another recognition call is currently running.
    Busy,
    /// Model loading or inference failed.
    InferenceFailed,
}

#[cfg(any(windows, target_os = "macos"))]
fn model_root() -> Result<std::path::PathBuf, String> {
    // Native module calls can run before the reactive runtime is entered, where
    // only the engine-level data directory is available; the prelude's ambient
    // `data_dir()` panics there.
    nsh_core::data_dir()
        .map(|directory| installer::root_dir(&directory))
        .ok_or_else(|| "The app data directory is unavailable.".into())
}

#[cfg(any(windows, target_os = "macos"))]
async fn paddle_worker<T: Send + 'static>(
    operation: impl FnOnce(&std::path::Path) -> T + Send + 'static,
) -> Result<T, String> {
    let root = model_root()?;
    blocking(move || operation(&root))
        .await
        .map_err(|_| INSTALL_ERROR.into())
}

/// Native module for local PaddleOCR model management and inference.
#[module]
pub struct PaddleOcrNative;

#[module]
impl PaddleOcrNative {
    /// Whether the host can load ONNX Runtime, so local OCR can run at all.
    pub fn runtime_available() -> bool {
        crate::onnx_runtime::load()
    }

    /// Lists the Windows offline PP-OCRv6 Small model files without making network requests.
    pub fn model_assets() -> Vec<PaddleOcrModelAsset> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            ASSETS
                .iter()
                .enumerate()
                .map(|(id, asset)| PaddleOcrModelAsset {
                    id: id as u32,
                    bytes: asset.bytes,
                    sha256: asset.sha256.into(),
                    url: asset.url.into(),
                })
                .collect()
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        Vec::new()
    }

    /// Checks offline whether verified PP-OCRv6 Small model files exist in the app data directory.
    pub async fn model_ready() -> bool {
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(|root| installer::ready(root, ASSETS))
                .await
                .unwrap_or(false)
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        false
    }

    /// Appends one chunk of a downloaded model asset into staging.
    pub async fn append_model_chunk(id: u32, offset: u32, chunk: Vec<u8>) -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(move |root| installer::append_chunk(root, ASSETS, id, offset, &chunk))
                .await?
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (id, offset, chunk);
            Err(INSTALL_ERROR.into())
        }
    }

    /// Verifies the SHA-256 digest of a staged asset and promotes it within staging.
    pub async fn finish_model_asset(id: u32) -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(move |root| installer::finish_asset(root, ASSETS, id)).await?
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = id;
            Err(INSTALL_ERROR.into())
        }
    }

    /// Atomically publishes a complete verified staging directory for recognition.
    pub async fn publish_model_download() -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(|root| {
                platform::clear_cached_runtime();
                installer::publish_staged(root, ASSETS)
            })
            .await?
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        Err(INSTALL_ERROR.into())
    }

    /// Deletes unfinished staging files without touching an already verified installation.
    pub async fn clean_model_download() {
        #[cfg(any(windows, target_os = "macos"))]
        {
            let _ = paddle_worker(installer::clean_staging).await;
        }
    }

    /// Releases the local runtime and removes the downloaded PP-OCRv6 Small model files.
    pub async fn remove_model() -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(|root| {
                platform::clear_cached_runtime();
                installer::remove_installed(root)
            })
            .await?
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        Ok(())
    }

    /// Opens the folder holding the downloaded PP-OCRv6 Small model in the system file manager.
    pub fn open_model_folder() -> bool {
        #[cfg(any(windows, target_os = "macos"))]
        {
            let Ok(root) = model_root() else {
                log::warn!("There is no data folder for the PaddleOCR model.");
                return false;
            };
            crate::app_paths::open_existing_folder_path(&installer::published_dir(&root))
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        false
    }

    /// Recognizes text from a PNG screenshot using the installed local model.
    pub async fn recognize(png: Vec<u8>) -> PaddleOcrResult {
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = png;
            PaddleOcrResult::empty(PaddleOcrStatus::Unsupported)
        }
        #[cfg(any(windows, target_os = "macos"))]
        {
            paddle_worker(move |root| platform::recognize_in_root(root, &png))
                .await
                .unwrap_or(PaddleOcrResult::empty(PaddleOcrStatus::Failed))
        }
    }
}

/// Staged local installation helpers parameterized over root directory and manifest.
pub mod installer {
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    use super::INSTALL_ERROR;
    use crate::model_files::{self, ModelAssetSpec};

    /// Revision directory under `models/paddle-ocr/`.
    pub const MODEL_REVISION: &str = "pp-ocrv6-small-v1";

    /// Root directory under the app data directory holding the model revisions.
    pub fn root_dir(data_dir: &Path) -> PathBuf {
        data_dir.join("models").join("paddle-ocr")
    }

    pub fn published_dir(root: &Path) -> PathBuf {
        root.join(MODEL_REVISION)
    }

    pub fn staging_dir(root: &Path) -> PathBuf {
        root.join(".staging")
    }

    fn backup_dir(root: &Path) -> PathBuf {
        root.join(".backup")
    }

    pub fn ready(root: &Path, assets: &[ModelAssetSpec]) -> bool {
        model_files::all_verified(&published_dir(root), assets)
    }

    pub fn append_chunk(
        root: &Path,
        assets: &[ModelAssetSpec],
        id: u32,
        offset: u32,
        chunk: &[u8],
    ) -> Result<(), String> {
        let asset = assets.get(id as usize).ok_or(INSTALL_ERROR)?;
        model_files::append_chunk(&staging_dir(root), asset, offset, chunk, INSTALL_ERROR)
    }

    pub fn finish_asset(root: &Path, assets: &[ModelAssetSpec], id: u32) -> Result<(), String> {
        let asset = assets.get(id as usize).ok_or(INSTALL_ERROR)?;
        model_files::finish_asset(&staging_dir(root), asset, INSTALL_ERROR)
    }

    /// Atomically publishes a complete verified staging directory without harming existing files on failure.
    pub fn publish_staged(root: &Path, assets: &[ModelAssetSpec]) -> Result<(), String> {
        let staging = staging_dir(root);
        if !model_files::all_verified(&staging, assets) {
            return Err(INSTALL_ERROR.into());
        }

        let published = published_dir(root);
        let backup = backup_dir(root);
        if backup.exists() {
            let _ = fs::remove_dir_all(&backup);
        }

        let had_existing = published.exists();
        if had_existing && fs::rename(&published, &backup).is_err() {
            return Err(INSTALL_ERROR.into());
        }

        if let Err(error) = fs::rename(&staging, &published) {
            log::warn!("Could not publish PaddleOCR model directory: {error}");
            if had_existing {
                let _ = fs::rename(&backup, &published);
            }
            return Err(INSTALL_ERROR.into());
        }

        if had_existing && backup.exists() {
            let _ = fs::remove_dir_all(&backup);
        }
        Ok(())
    }

    /// Removes temporary staging artifacts while leaving any published install untouched.
    pub fn clean_staging(root: &Path) {
        let staging = staging_dir(root);
        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
    }

    /// Deletes the published revision and any staged leftovers; a missing install is already removed.
    pub fn remove_installed(root: &Path) -> Result<(), String> {
        let published = published_dir(root);
        match fs::remove_dir_all(&published) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => {
                log::warn!("Could not remove PaddleOCR model directory: {error}");
                return Err("Could not remove the PaddleOCR model.".into());
            }
        }
        clean_staging(root);
        Ok(())
    }
}

/// Decodes a PNG image within strict byte, dimension, pixel-count, and memory bounds,
/// compositing any alpha channel over opaque white.
#[cfg(any(windows, target_os = "macos"))]
fn decode_png_rgb(png: &[u8]) -> Result<RgbImage, PaddleOcrError> {
    if png.len() < PNG_SIGNATURE.len()
        || png.len() > MAX_PNG_BYTES
        || !png.starts_with(PNG_SIGNATURE)
    {
        return Err(PaddleOcrError::InvalidImage);
    }

    let mut decoder =
        PngDecoder::new(Cursor::new(png)).map_err(|_| PaddleOcrError::InvalidImage)?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_EDGE);
    limits.max_image_height = Some(MAX_IMAGE_EDGE);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    decoder
        .set_limits(limits)
        .map_err(|_| PaddleOcrError::InvalidImage)?;

    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
        return Err(PaddleOcrError::InvalidImage);
    }

    let decoded = DynamicImage::from_decoder(decoder).map_err(|_| PaddleOcrError::InvalidImage)?;
    if !decoded.color().has_alpha() {
        return Ok(decoded.into_rgb8());
    }

    let rgba = decoded.into_rgba8();
    let blend = |channel: u8, alpha: u8| -> u8 {
        ((u16::from(channel) * u16::from(alpha) + 255 * (255 - u16::from(alpha)) + 127) / 255) as u8
    };
    Ok(RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        Rgb([blend(r, a), blend(g, a), blend(b, a)])
    }))
}

#[cfg(any(windows, target_os = "macos"))]
fn join_recognized_lines<'a>(lines: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let mut joined = String::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !joined.is_empty() {
            joined.push('\n');
        }
        joined.push_str(trimmed);
    }
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

#[cfg(any(windows, target_os = "macos"))]
mod platform {
    use std::{
        path::{Path, PathBuf},
        sync::{Mutex, TryLockError},
    };

    use fastembed::InitOptionsUserDefined;
    use oar_ocr::{
        core::{
            config::{OrtExecutionProvider, OrtSessionConfig},
            inference::initialize_ort_environment,
        },
        domain::tasks::TextDetectionConfig,
        oarocr::{OAROCR, OAROCRBuilder},
        processors::LimitType,
    };

    use super::{
        ASSETS, DET_FILE, DICT_FILE, PaddleOcrError, PaddleOcrLine, PaddleOcrResult,
        PaddleOcrStatus, REC_FILE, decode_png_rgb, installer, join_recognized_lines,
    };

    static RUNTIME_SLOT: Mutex<Option<(PathBuf, PaddleOcrRuntime)>> = Mutex::new(None);

    fn inference_threads() -> usize {
        std::thread::available_parallelism()
            .map(|count| count.get().clamp(1, 4))
            .unwrap_or(2)
    }

    pub(crate) fn clear_cached_runtime() {
        match RUNTIME_SLOT.lock() {
            Ok(mut guard) => *guard = None,
            Err(poisoned) => *poisoned.into_inner() = None,
        }
    }

    pub(crate) fn with_shared_ort_environment(
        options: InitOptionsUserDefined,
    ) -> InitOptionsUserDefined {
        if !crate::onnx_runtime::load() {
            return options;
        }
        match initialize_ort_environment() {
            Ok(env) => options.with_environment(env),
            Err(error) => {
                log::warn!("Could not share ONNX Runtime environment: {error}");
                options
            }
        }
    }

    /// Reusable Windows CPU PP-OCRv6 Small inference engine.
    pub struct PaddleOcrRuntime {
        engine: OAROCR,
    }

    impl PaddleOcrRuntime {
        pub fn open(directory: &Path) -> Result<Self, PaddleOcrError> {
            let det = directory.join(DET_FILE);
            let rec = directory.join(REC_FILE);
            let dict = directory.join(DICT_FILE);
            if !det.is_file() || !rec.is_file() || !dict.is_file() {
                return Err(PaddleOcrError::MissingModel);
            }

            if !crate::onnx_runtime::load() {
                return Err(PaddleOcrError::InferenceFailed);
            }

            if let Err(error) = initialize_ort_environment() {
                log::warn!("Could not initialize shared ONNX Runtime environment: {error}");
                return Err(PaddleOcrError::InferenceFailed);
            }

            // Explicit paths do not trigger `pp_ocrv6`'s preset detection config automatically.
            let detection = TextDetectionConfig {
                score_threshold: 0.2,
                box_threshold: 0.45,
                unclip_ratio: 1.4,
                max_candidates: 3000,
                limit_side_len: Some(960),
                limit_type: Some(LimitType::Max),
                max_side_len: Some(4000),
            };
            let session = OrtSessionConfig::new()
                .with_execution_providers(vec![OrtExecutionProvider::CPU])
                .with_intra_threads(inference_threads());

            let engine = OAROCRBuilder::new(det, rec, dict)
                .ort_session(session)
                .text_detection_config(detection)
                .build()
                .map_err(|error| {
                    log::warn!("Could not initialize PaddleOCR engine: {error}");
                    PaddleOcrError::InferenceFailed
                })?;

            Ok(Self { engine })
        }

        /// Recognizes trimmed text lines in geometric reading order from encoded PNG bytes.
        pub fn recognize_png(&mut self, png: &[u8]) -> Result<Option<String>, PaddleOcrError> {
            let lines = self.recognize_lines(png)?;
            Ok(join_recognized_lines(
                lines.iter().map(|line| line.text.as_str()),
            ))
        }

        pub fn recognize_lines(
            &mut self,
            png: &[u8],
        ) -> Result<Vec<PaddleOcrLine>, PaddleOcrError> {
            let rgb = decode_png_rgb(png)?;
            let (width, height) = rgb.dimensions();
            let mut results = self.engine.predict(vec![rgb]).map_err(|error| {
                log::warn!("PaddleOCR inference failed: {error}");
                PaddleOcrError::InferenceFailed
            })?;
            let Some(page) = results.pop() else {
                return Ok(Vec::new());
            };
            Ok(page
                .text_regions
                .iter()
                .filter_map(|region| {
                    let text = region.text.as_deref()?.trim();
                    if text.is_empty() {
                        return None;
                    }
                    let (x0, y0, x1, y1) = region.bounding_box.aabb();
                    let left = x0.floor() as u32;
                    let top = y0.floor() as u32;
                    let right = (x1.ceil() as u32).min(width);
                    let bottom = (y1.ceil() as u32).min(height);
                    (left < right && top < bottom).then(|| PaddleOcrLine {
                        text: text.to_owned(),
                        left,
                        top,
                        width: right - left,
                        height: bottom - top,
                    })
                })
                .collect())
        }
    }

    pub(crate) fn recognize_in_root(root: &Path, png: &[u8]) -> PaddleOcrResult {
        let mut guard = match RUNTIME_SLOT.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::WouldBlock) => {
                return PaddleOcrResult::empty(PaddleOcrStatus::Busy);
            }
            Err(TryLockError::Poisoned(poisoned)) => {
                let mut inner = poisoned.into_inner();
                *inner = None;
                inner
            }
        };

        if !installer::ready(root, ASSETS) {
            *guard = None;
            return PaddleOcrResult::empty(PaddleOcrStatus::Unavailable);
        }

        let published = installer::published_dir(root);
        let reload = guard
            .as_ref()
            .is_none_or(|(cached_dir, _)| cached_dir != &published);
        if reload {
            *guard = None;
            match PaddleOcrRuntime::open(&published) {
                Ok(runtime) => *guard = Some((published.clone(), runtime)),
                Err(PaddleOcrError::MissingModel) => {
                    return PaddleOcrResult::empty(PaddleOcrStatus::Unavailable);
                }
                Err(_) => {
                    return PaddleOcrResult::empty(PaddleOcrStatus::Failed);
                }
            }
        }

        let Some((_, runtime)) = guard.as_mut() else {
            return PaddleOcrResult::empty(PaddleOcrStatus::Failed);
        };

        match runtime.recognize_lines(png) {
            Ok(lines) if !lines.is_empty() => PaddleOcrResult {
                status: PaddleOcrStatus::Recognized,
                text: join_recognized_lines(lines.iter().map(|line| line.text.as_str())),
                lines: Some(lines),
            },
            Ok(_) => PaddleOcrResult::empty(PaddleOcrStatus::NoText),
            Err(PaddleOcrError::InvalidImage) => {
                PaddleOcrResult::empty(PaddleOcrStatus::InvalidImage)
            }
            Err(PaddleOcrError::MissingModel) => {
                *guard = None;
                PaddleOcrResult::empty(PaddleOcrStatus::Unavailable)
            }
            Err(PaddleOcrError::Unsupported) => {
                PaddleOcrResult::empty(PaddleOcrStatus::Unsupported)
            }
            Err(PaddleOcrError::Busy) => PaddleOcrResult::empty(PaddleOcrStatus::Busy),
            Err(PaddleOcrError::InferenceFailed) => PaddleOcrResult::empty(PaddleOcrStatus::Failed),
        }
    }

    #[cfg(test)]
    pub(crate) fn is_runtime_cached_for(root: &Path) -> bool {
        let published = installer::published_dir(root);
        let guard = match RUNTIME_SLOT.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard
            .as_ref()
            .is_some_and(|(cached_dir, _)| cached_dir == &published)
    }

    #[cfg(test)]
    pub(crate) fn runtime_slot_lock_for_test()
    -> std::sync::MutexGuard<'static, Option<(PathBuf, PaddleOcrRuntime)>> {
        match RUNTIME_SLOT.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use std::path::Path;

    use super::PaddleOcrError;

    /// Unsupported placeholder runtime on non-Windows hosts.
    pub struct PaddleOcrRuntime;

    impl PaddleOcrRuntime {
        pub fn open(_directory: &Path) -> Result<Self, PaddleOcrError> {
            Err(PaddleOcrError::Unsupported)
        }

        pub fn recognize_png(&mut self, _png: &[u8]) -> Result<Option<String>, PaddleOcrError> {
            Err(PaddleOcrError::Unsupported)
        }
    }
}

pub use platform::PaddleOcrRuntime;

#[cfg(any(windows, target_os = "macos"))]
pub(crate) use platform::with_shared_ort_environment;

#[cfg(all(test, any(windows, target_os = "macos")))]
mod tests {
    use std::io::Cursor;

    use image::{ImageFormat, Rgba, RgbaImage};

    use super::{MAX_PNG_BYTES, PaddleOcrError, decode_png_rgb, join_recognized_lines};

    fn encode_rgba_png(image: &RgbaImage) -> Vec<u8> {
        let mut out = Vec::new();
        image
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .expect("encode test png");
        out
    }

    #[test]
    fn decode_png_rejects_malformed_truncated_and_oversized_inputs() {
        assert_eq!(decode_png_rgb(b""), Err(PaddleOcrError::InvalidImage));
        assert_eq!(
            decode_png_rgb(b"not-a-png"),
            Err(PaddleOcrError::InvalidImage)
        );

        let sample = encode_rgba_png(&RgbaImage::from_pixel(4, 4, Rgba([0, 0, 0, 255])));
        assert_eq!(
            decode_png_rgb(&sample[..16]),
            Err(PaddleOcrError::InvalidImage)
        );

        let oversized = vec![b'\x89'; MAX_PNG_BYTES + 1];
        assert_eq!(
            decode_png_rgb(&oversized),
            Err(PaddleOcrError::InvalidImage)
        );
    }

    #[test]
    fn decode_png_composites_transparency_onto_white() {
        let mut rgba = RgbaImage::from_pixel(2, 1, Rgba([0, 0, 0, 0]));
        rgba.put_pixel(1, 0, Rgba([10, 20, 30, 255]));
        let png = encode_rgba_png(&rgba);

        let rgb = decode_png_rgb(&png).expect("valid png");
        assert_eq!(rgb.get_pixel(0, 0).0, [255, 255, 255]);
        assert_eq!(rgb.get_pixel(1, 0).0, [10, 20, 30]);
    }

    #[test]
    fn join_recognized_lines_trims_and_skips_empty() {
        assert_eq!(join_recognized_lines(["   ", "\t\n"]), None);
        assert_eq!(
            join_recognized_lines(["  Hello ", "", " 世界 \r"]),
            Some("Hello\n世界".to_string())
        );
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn shared_ort_environment_can_be_initialized_repeatedly() {
        let first =
            oar_ocr::core::inference::initialize_ort_environment().expect("first shared ORT init");
        let second =
            oar_ocr::core::inference::initialize_ort_environment().expect("second shared ORT init");
        let _ = super::with_shared_ort_environment(fastembed::InitOptionsUserDefined::default());
        drop((first, second));
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn recognize_in_root_reports_unavailable_and_busy_without_auto_downloading() {
        let temp = tempfile::tempdir().expect("tempdir");
        let sample = encode_rgba_png(&RgbaImage::from_pixel(8, 8, Rgba([255, 255, 255, 255])));

        assert_eq!(
            super::platform::recognize_in_root(temp.path(), &sample),
            super::PaddleOcrResult {
                status: super::PaddleOcrStatus::Unavailable,
                text: None,
                lines: None,
            }
        );
        assert!(!super::platform::is_runtime_cached_for(temp.path()));

        let busy_result = std::thread::scope(|scope| {
            let _held = super::platform::runtime_slot_lock_for_test();
            scope
                .spawn(|| super::platform::recognize_in_root(temp.path(), &sample))
                .join()
                .expect("worker thread")
        });
        assert_eq!(
            busy_result,
            super::PaddleOcrResult {
                status: super::PaddleOcrStatus::Busy,
                text: None,
                lines: None,
            }
        );
    }
}
