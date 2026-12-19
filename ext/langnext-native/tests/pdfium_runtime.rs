use std::io::Write;
use std::path::Path;

use flate2::Compression;
use flate2::write::GzEncoder;
use langnext_native::model_files::ModelAssetSpec;
use langnext_native::pdfium_runtime::{
    PdfiumReleaseSpec, PdfiumRuntimeNative, installer, pinned_release, runtime_supported,
};
use nsh_core::{ApproxTextEngine, Core, Points, Size};
use sha2::{Digest, Sha256};
use tempfile::TempDir;

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

enum ArchiveEntry<'a> {
    File(&'a str, &'a [u8]),
    Symlink(&'a str, &'a str),
}

fn gzip_tar(entries: &[ArchiveEntry<'_>]) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    for entry in entries {
        match entry {
            ArchiveEntry::File(path, data) => {
                let mut header = tar::Header::new_gnu();
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                builder.append_data(&mut header, path, *data).unwrap();
            }
            ArchiveEntry::Symlink(path, target) => {
                let mut header = tar::Header::new_gnu();
                header.set_entry_type(tar::EntryType::Symlink);
                header.set_size(0);
                header.set_mode(0o777);
                header.set_cksum();
                builder.append_link(&mut header, path, target).unwrap();
            }
        }
    }
    let tar_bytes = builder.into_inner().unwrap();
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&tar_bytes).unwrap();
    encoder.finish().unwrap()
}

fn leak(value: String) -> &'static str {
    Box::leak(value.into_boxed_str())
}

fn test_spec(
    revision: &str,
    library_member: &str,
    library_file: &str,
    library_bytes: &[u8],
    archive: &[u8],
    archive_sha: &str,
) -> PdfiumReleaseSpec {
    PdfiumReleaseSpec {
        revision: leak(revision.to_owned()),
        archive: ModelAssetSpec {
            file: leak(format!("{revision}.tgz")),
            bytes: archive.len() as u32,
            sha256: leak(archive_sha.to_owned()),
            url: "https://example.test/runtime.tgz",
        },
        library_member: leak(library_member.to_owned()),
        library_file: leak(library_file.to_owned()),
        library_bytes: library_bytes.len() as u32,
        library_sha256: leak(sha256_hex(library_bytes)),
    }
}

#[test]
fn pdfium_runtime_manifest_is_pinned_for_supported_hosts_and_offline() {
    let spec = pinned_release();
    match spec {
        Some(spec) => {
            assert!(runtime_supported());
            assert!(!spec.revision.is_empty());
            assert!(spec.archive.bytes >= 1);
            assert_eq!(spec.archive.sha256.len(), 64);
            assert_eq!(spec.library_sha256.len(), 64);
            assert!(
                spec.archive
                    .url
                    .starts_with("https://github.com/bblanchon/pdfium-binaries/")
            );
            assert!(spec.archive.url.contains("chromium/8206"));
            let assets = PdfiumRuntimeNative::model_assets();
            assert_eq!(assets.len(), 1);
            assert_eq!(assets[0].id, 0);
            assert_eq!(assets[0].bytes, spec.archive.bytes);
            assert_eq!(assets[0].sha256, spec.archive.sha256);
            assert_eq!(assets[0].url, spec.archive.url);
        }
        None => {
            assert!(!runtime_supported());
            assert!(PdfiumRuntimeNative::model_assets().is_empty());
        }
    }

    let temp = TempDir::new().unwrap();
    let missing = installer::status(temp.path(), &pinned_or_test_spec());
    assert_eq!(missing, installer::LocalStatus::Missing);
    assert!(!installer::ready(temp.path(), &pinned_or_test_spec()));
}

fn pinned_or_test_spec() -> PdfiumReleaseSpec {
    if let Some(spec) = pinned_release() {
        return spec;
    }
    let library = b"test-library";
    let archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", library)]);
    let sha = sha256_hex(&archive);
    test_spec(
        "chromium-8206",
        "bin/pdfium.dll",
        "pdfium.dll",
        library,
        &archive,
        &sha,
    )
}

#[test]
fn pdfium_installer_verifies_archive_chunks_and_cleans_partial_staging() {
    let temp = TempDir::new().unwrap();
    let root = temp.path();
    let library = b"verified-library-bytes";
    let archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", library)]);
    let archive_sha = sha256_hex(&archive);
    let spec = test_spec(
        "rev-archive",
        "bin/pdfium.dll",
        "pdfium.dll",
        library,
        &archive,
        &archive_sha,
    );
    assert!(!installer::ready(root, &spec));

    // A changed byte must fail archive verification even when length matches.
    let mut damaged = archive.clone();
    let last = damaged.len() - 1;
    damaged[last] ^= 0x55;
    installer::append_chunk(root, &spec, 0, 0, &damaged[..32]).unwrap();
    installer::append_chunk(root, &spec, 0, 32, &damaged[32..]).unwrap();
    assert!(installer::finish_asset(root, &spec, 0).is_err());
    assert!(!installer::ready(root, &spec));
    installer::clean_staging(root);
    assert!(!installer::staging_dir(root).exists());

    // A valid archive staged in chunks publishes only after verification.
    let split = archive.len() / 2;
    installer::append_chunk(root, &spec, 0, 0, &archive[..split]).unwrap();
    installer::append_chunk(root, &spec, 0, split as u32, &archive[split..]).unwrap();
    installer::finish_asset(root, &spec, 0).unwrap();
    assert!(!installer::ready(root, &spec));
    installer::publish(root, &spec).unwrap();
    assert_eq!(
        installer::status(root, &spec),
        installer::LocalStatus::Ready
    );
    assert_eq!(
        std::fs::read(installer::library_path(root, &spec)).unwrap(),
        library
    );
    assert!(installer::library_path(root, &spec).starts_with(root.join("rev-archive")));
}

#[test]
fn pdfium_installer_rejects_substituted_library_and_links_and_keeps_existing_runtime() {
    let temp = TempDir::new().unwrap();
    let root = temp.path();
    let good_library = b"good-pdfium-library";
    let good_archive = gzip_tar(&[
        ArchiveEntry::File("bin/pdfium.dll", good_library),
        ArchiveEntry::File("licenses/pdfium.txt", b"license"),
    ]);
    let good_sha = sha256_hex(&good_archive);
    let good_spec = test_spec(
        "rev-good",
        "bin/pdfium.dll",
        "pdfium.dll",
        good_library,
        &good_archive,
        &good_sha,
    );
    installer::append_chunk(root, &good_spec, 0, 0, &good_archive).unwrap();
    installer::finish_asset(root, &good_spec, 0).unwrap();
    installer::publish(root, &good_spec).unwrap();
    let good_path = installer::library_path(root, &good_spec);
    assert_eq!(std::fs::read(&good_path).unwrap(), good_library);

    // Valid archive digest but wrong independent library digest.
    let evil_library = b"substituted-library!";
    let evil_archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", evil_library)]);
    let evil_sha = sha256_hex(&evil_archive);
    let mut bad_library_spec = test_spec(
        "rev-substituted",
        "bin/pdfium.dll",
        "pdfium.dll",
        good_library,
        &evil_archive,
        &evil_sha,
    );
    bad_library_spec.library_bytes = evil_library.len() as u32;
    installer::append_chunk(root, &bad_library_spec, 0, 0, &evil_archive).unwrap();
    installer::finish_asset(root, &bad_library_spec, 0).unwrap();
    assert!(installer::publish(root, &bad_library_spec).is_err());
    assert!(!installer::revision_dir(root, &bad_library_spec).exists());

    // A symlink at the expected library path is not a library candidate.
    let link_archive = gzip_tar(&[
        ArchiveEntry::Symlink("bin/pdfium.dll", "/etc/passwd"),
        ArchiveEntry::File("bin/other.dll", good_library),
    ]);
    let link_sha = sha256_hex(&link_archive);
    let link_spec = test_spec(
        "rev-link",
        "bin/pdfium.dll",
        "pdfium.dll",
        good_library,
        &link_archive,
        &link_sha,
    );
    installer::append_chunk(root, &link_spec, 0, 0, &link_archive).unwrap();
    installer::finish_asset(root, &link_spec, 0).unwrap();
    assert!(installer::publish(root, &link_spec).is_err());

    // An unexpected path with the same filename is rejected, not searched.
    let wrong_path_archive = gzip_tar(&[ArchiveEntry::File("other/pdfium.dll", good_library)]);
    let wrong_path_sha = sha256_hex(&wrong_path_archive);
    let wrong_path_spec = test_spec(
        "rev-wrong-path",
        "bin/pdfium.dll",
        "pdfium.dll",
        good_library,
        &wrong_path_archive,
        &wrong_path_sha,
    );
    installer::append_chunk(root, &wrong_path_spec, 0, 0, &wrong_path_archive).unwrap();
    installer::finish_asset(root, &wrong_path_spec, 0).unwrap();
    assert!(installer::publish(root, &wrong_path_spec).is_err());

    // The existing verified runtime is untouched by every failure.
    assert_eq!(
        installer::status(root, &good_spec),
        installer::LocalStatus::Ready
    );
    assert_eq!(std::fs::read(&good_path).unwrap(), good_library);
}

#[test]
fn pdfium_installer_upgrades_by_revision_and_cleans_obsolete_on_startup() {
    let temp = TempDir::new().unwrap();
    let root = temp.path();
    let first_library = b"first-revision-library";
    let first_archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", first_library)]);
    let first_sha = sha256_hex(&first_archive);
    let first_spec = test_spec(
        "chromium-8100",
        "bin/pdfium.dll",
        "pdfium.dll",
        first_library,
        &first_archive,
        &first_sha,
    );
    installer::append_chunk(root, &first_spec, 0, 0, &first_archive).unwrap();
    installer::finish_asset(root, &first_spec, 0).unwrap();
    installer::publish(root, &first_spec).unwrap();
    let first_path = installer::library_path(root, &first_spec);
    assert_eq!(std::fs::read(&first_path).unwrap(), first_library);

    let second_library = b"second-revision-library";
    let second_archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", second_library)]);
    let second_sha = sha256_hex(&second_archive);
    let second_spec = test_spec(
        "chromium-8206",
        "bin/pdfium.dll",
        "pdfium.dll",
        second_library,
        &second_archive,
        &second_sha,
    );
    installer::append_chunk(root, &second_spec, 0, 0, &second_archive).unwrap();
    installer::finish_asset(root, &second_spec, 0).unwrap();
    installer::publish(root, &second_spec).unwrap();

    let second_path = installer::library_path(root, &second_spec);
    assert_ne!(first_path, second_path);
    assert_eq!(std::fs::read(&first_path).unwrap(), first_library);
    assert_eq!(std::fs::read(&second_path).unwrap(), second_library);
    assert!(first_path.starts_with(root.join("chromium-8100")));
    assert!(second_path.starts_with(root.join("chromium-8206")));

    installer::cleanup_obsolete(root, "chromium-8206");
    assert!(!Path::new(&root.join("chromium-8100")).exists());
    assert!(second_path.exists());
    assert_eq!(
        installer::status(root, &second_spec),
        installer::LocalStatus::Ready
    );
}

#[test]
fn pdfium_native_startup_cleans_obsolete_revision_and_keeps_verified_current_and_staging() {
    let temp = TempDir::new().unwrap();
    let data_root = temp.path();
    let runtime_root = data_root.join("runtime").join("pdfium");
    std::fs::create_dir_all(&runtime_root).unwrap();

    let obsolete_library = b"obsolete-revision-library";
    let obsolete_archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", obsolete_library)]);
    let obsolete_sha = sha256_hex(&obsolete_archive);
    let obsolete_spec = test_spec(
        "chromium-8100",
        "bin/pdfium.dll",
        "pdfium.dll",
        obsolete_library,
        &obsolete_archive,
        &obsolete_sha,
    );
    installer::append_chunk(&runtime_root, &obsolete_spec, 0, 0, &obsolete_archive).unwrap();
    installer::finish_asset(&runtime_root, &obsolete_spec, 0).unwrap();
    installer::publish(&runtime_root, &obsolete_spec).unwrap();
    let obsolete_dir = installer::revision_dir(&runtime_root, &obsolete_spec);
    assert!(obsolete_dir.exists());

    let current_library = b"verified-current-revision-library";
    let current_archive = gzip_tar(&[ArchiveEntry::File("bin/pdfium.dll", current_library)]);
    let current_sha = sha256_hex(&current_archive);
    let current_spec = test_spec(
        langnext_native::pdfium_runtime::PDFIUM_REVISION,
        "bin/pdfium.dll",
        "pdfium.dll",
        current_library,
        &current_archive,
        &current_sha,
    );
    installer::append_chunk(&runtime_root, &current_spec, 0, 0, &current_archive).unwrap();
    installer::finish_asset(&runtime_root, &current_spec, 0).unwrap();
    installer::publish(&runtime_root, &current_spec).unwrap();
    let current_path = installer::library_path(&runtime_root, &current_spec);
    assert_eq!(
        installer::status(&runtime_root, &current_spec),
        installer::LocalStatus::Ready
    );
    assert_eq!(std::fs::read(&current_path).unwrap(), current_library);

    let staging = installer::staging_dir(&runtime_root);
    std::fs::create_dir_all(&staging).unwrap();
    let staged = staging.join("chromium-8206.tgz.part");
    std::fs::write(&staged, b"partial-download").unwrap();

    let unrelated_file = data_root.join("settings.json");
    std::fs::write(&unrelated_file, b"{\"theme\":\"dark\"}").unwrap();
    let unrelated_runtime_file = data_root
        .join("runtime")
        .join("other-model")
        .join("weights.bin");
    std::fs::create_dir_all(unrelated_runtime_file.parent().unwrap()).unwrap();
    std::fs::write(&unrelated_runtime_file, b"unrelated-model").unwrap();

    PdfiumRuntimeNative::set_test_data_root(data_root.to_string_lossy().into_owned());
    let mut core = Core::new(ApproxTextEngine, Size::new(Points(800.0), Points(600.0)));
    core.set_components(langnext_native::registry());

    assert!(
        !obsolete_dir.exists(),
        "native startup should remove obsolete PDFium revisions"
    );
    assert_eq!(std::fs::read(&current_path).unwrap(), current_library);
    assert_eq!(
        installer::status(&runtime_root, &current_spec),
        installer::LocalStatus::Ready
    );
    assert!(staging.exists());
    assert_eq!(std::fs::read(&staged).unwrap(), b"partial-download");
    assert_eq!(
        std::fs::read(&unrelated_file).unwrap(),
        b"{\"theme\":\"dark\"}"
    );
    assert_eq!(
        std::fs::read(&unrelated_runtime_file).unwrap(),
        b"unrelated-model"
    );
}
