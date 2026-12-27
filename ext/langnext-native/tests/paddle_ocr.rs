use std::path::Path;
#[cfg(any(windows, target_os = "macos"))]
use std::path::PathBuf;

#[cfg(any(windows, target_os = "macos"))]
use langnext_native::paddle_ocr::{PaddleOcrError, PaddleOcrRuntime};
use langnext_native::{
    model_files::{MAX_CHUNK_BYTES, ModelAssetSpec},
    paddle_ocr::{installer, pinned_model_assets},
};
use sha2::{Digest, Sha256};
use tempfile::TempDir;

#[cfg(any(windows, target_os = "macos"))]
fn fixture_path(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/paddle-ocr")
        .join(name)
}

#[cfg(any(windows, target_os = "macos"))]
fn read_fixture(name: &str) -> Vec<u8> {
    let path = fixture_path(name);
    std::fs::read(&path).unwrap_or_else(|error| {
        panic!("Failed to read fixture {}: {error}", path.display());
    })
}

#[cfg(any(windows, target_os = "macos"))]
fn real_model_dir() -> PathBuf {
    let raw = std::env::var("LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR").unwrap_or_else(|_| {
        panic!("Set LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR to a directory containing the verified PP-OCRv6 Small assets before running paddle_ocr_real")
    });
    PathBuf::from(raw)
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
#[ignore = "requires manually supplied PP-OCRv6 Small model files via LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR"]
fn paddle_ocr_real() {
    let model_dir = real_model_dir();
    let mut runtime = PaddleOcrRuntime::open(&model_dir)
        .unwrap_or_else(|error| panic!("Failed to open PaddleOCR runtime: {error:?}"));

    let multiline = read_fixture("multiline-en-zh-ja.png");
    let lines = runtime
        .recognize_lines(&multiline)
        .expect("multiline recognition");
    assert_eq!(lines.len(), 3);
    assert!(lines.windows(2).all(|pair| pair[0].top < pair[1].top));
    let (width, height) = image::load_from_memory(&multiline)
        .map(|im| (im.width(), im.height()))
        .unwrap();
    for line in &lines {
        assert!(line.width > 0 && line.height > 0);
        assert!(line.left + line.width <= width && line.top + line.height <= height);
    }
    let recognized = lines
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let en = recognized.find("Hello world from Langnext");
    let zh = recognized.find("本地文字识别测试");
    let ja = recognized.find("日本語の認識テスト");
    assert!(en.is_some(), "missing English line in: {recognized:?}");
    assert!(
        zh.is_some(),
        "missing Simplified Chinese line in: {recognized:?}"
    );
    assert!(ja.is_some(), "missing Japanese line in: {recognized:?}");
    assert!(
        en.unwrap() < zh.unwrap() && zh.unwrap() < ja.unwrap(),
        "unexpected reading order in: {recognized:?}"
    );

    let traditional = read_fixture("traditional-zh.png");
    let traditional_text = runtime
        .recognize_png(&traditional)
        .expect("traditional Chinese recognition should succeed")
        .expect("traditional Chinese fixture should produce text");
    assert!(
        traditional_text.contains("繁體中文文字辨識"),
        "expected Traditional Chinese text, got: {traditional_text:?}"
    );

    let single = read_fixture("single-line-en.png");
    let single_text = runtime
        .recognize_png(&single)
        .expect("single-line recognition should succeed")
        .expect("single-line fixture should produce text");
    assert!(
        single_text.contains("Quick translate desktop capture"),
        "expected single-line text, got: {single_text:?}"
    );

    let blank = read_fixture("blank.png");
    assert_eq!(runtime.recognize_png(&blank), Ok(None));

    assert_eq!(
        runtime.recognize_png(b"not a png"),
        Err(PaddleOcrError::InvalidImage)
    );
    assert_eq!(
        runtime.recognize_png(&multiline[..16]),
        Err(PaddleOcrError::InvalidImage)
    );
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn stage_and_publish(
    root: &Path,
    specs: &[ModelAssetSpec],
    payloads: &[&[u8]],
) -> Result<(), String> {
    for (index, payload) in payloads.iter().enumerate() {
        installer::append_chunk(root, specs, index as u32, 0, payload)?;
        installer::finish_asset(root, specs, index as u32)?;
    }
    installer::publish_staged(root, specs)
}

#[test]
fn paddle_ocr_install_manifest_and_staged_lifecycle() {
    let pinned = pinned_model_assets();
    assert_eq!(pinned.len(), 3);
    let total_bytes: u64 = pinned.iter().map(|asset| u64::from(asset.bytes)).sum();
    assert_eq!(total_bytes, 31_114_837);
    assert_eq!(pinned[0].file, "pp-ocrv6_small_det.onnx");
    assert_eq!(pinned[1].file, "pp-ocrv6_small_rec.onnx");
    assert_eq!(pinned[2].file, "ppocrv6_dict.txt");

    let app_data = Path::new("app-data");
    assert_eq!(
        installer::published_dir(&installer::root_dir(app_data)),
        app_data
            .join("models")
            .join("paddle-ocr")
            .join(installer::MODEL_REVISION)
    );

    let one = b"detector-payload-v1";
    let two = b"recognizer-payload-v1";
    let three = b"dictionary-payload-v1";
    let one_sha = Box::leak(sha256_hex(one).into_boxed_str());
    let two_sha = Box::leak(sha256_hex(two).into_boxed_str());
    let three_sha = Box::leak(sha256_hex(three).into_boxed_str());

    let specs = [
        ModelAssetSpec {
            file: "det.onnx",
            bytes: one.len() as u32,
            sha256: one_sha,
            url: "https://example.test/det.onnx",
        },
        ModelAssetSpec {
            file: "rec.onnx",
            bytes: two.len() as u32,
            sha256: two_sha,
            url: "https://example.test/rec.onnx",
        },
        ModelAssetSpec {
            file: "dict.txt",
            bytes: three.len() as u32,
            sha256: three_sha,
            url: "https://example.test/dict.txt",
        },
    ];

    let temp = TempDir::new().expect("tempdir");
    let root = temp.path();

    assert!(!installer::ready(root, &specs));

    // Partial install in published directory must report not ready even if two files match.
    let published = installer::published_dir(root);
    std::fs::create_dir_all(&published).unwrap();
    std::fs::write(published.join("det.onnx"), one).unwrap();
    std::fs::write(published.join("rec.onnx"), two).unwrap();
    assert!(!installer::ready(root, &specs));

    // Wrong digest on the last file leaves installed state false.
    std::fs::write(published.join("dict.txt"), b"dictionary-CORRUPT-v1").unwrap();
    assert!(!installer::ready(root, &specs));
    std::fs::remove_dir_all(&published).unwrap();

    // Staging boundary checks.
    assert!(installer::append_chunk(root, &specs, 99, 0, one).is_err());
    assert!(installer::append_chunk(root, &specs, 0, 0, &[]).is_err());
    let too_big = vec![0u8; MAX_CHUNK_BYTES + 1];
    assert!(installer::append_chunk(root, &specs, 0, 0, &too_big).is_err());
    assert!(installer::append_chunk(root, &specs, 0, 2, one).is_err());

    // Staging before publish must not mark installed ready.
    installer::append_chunk(root, &specs, 0, 0, &one[..8]).unwrap();
    installer::append_chunk(root, &specs, 0, 8, &one[8..]).unwrap();
    installer::finish_asset(root, &specs, 0).unwrap();
    assert!(!installer::ready(root, &specs));

    // Bad SHA-256 in finish fails without publishing.
    installer::append_chunk(root, &specs, 1, 0, b"recognizer-CORRUPT-v1").unwrap();
    assert!(installer::finish_asset(root, &specs, 1).is_err());
    assert!(installer::publish_staged(root, &specs).is_err());
    assert!(!installer::ready(root, &specs));
    installer::clean_staging(root);

    // Valid full staged install publishes atomically and passes offline digest checks.
    stage_and_publish(root, &specs, &[one, two, three]).unwrap();
    assert!(installer::ready(root, &specs));
    assert_eq!(std::fs::read(published.join("det.onnx")).unwrap(), one);
    assert_eq!(std::fs::read(published.join("rec.onnx")).unwrap(), two);
    assert_eq!(std::fs::read(published.join("dict.txt")).unwrap(), three);
    assert!(!installer::staging_dir(root).exists());

    // Failed or cancelled repair preserves the previously installed valid files.
    installer::append_chunk(root, &specs, 0, 0, b"detector-CORRUPT-v1").unwrap();
    assert!(installer::finish_asset(root, &specs, 0).is_err());
    assert!(installer::publish_staged(root, &specs).is_err());
    installer::clean_staging(root);
    assert!(installer::ready(root, &specs));
    assert_eq!(std::fs::read(published.join("det.onnx")).unwrap(), one);

    // Post-install byte corruption is detected immediately.
    let mut corrupted = one.to_vec();
    corrupted[0] ^= 0xFF;
    std::fs::write(published.join("det.onnx"), corrupted).unwrap();
    assert!(!installer::ready(root, &specs));

    // Removing the download deletes the published revision and staging leftovers; repeating it is safe.
    installer::append_chunk(root, &specs, 0, 0, &one[..4]).unwrap();
    assert!(installer::staging_dir(root).exists());
    installer::remove_installed(root).unwrap();
    assert!(!installer::ready(root, &specs));
    assert!(!published.exists());
    assert!(!installer::staging_dir(root).exists());
    installer::remove_installed(root).unwrap();
}
