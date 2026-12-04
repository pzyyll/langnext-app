//! Shared verified model asset staging and SHA-256 verification helpers.

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use sha2::{Digest, Sha256};

/// Maximum bytes accepted per native chunk transfer (1 MiB).
pub const MAX_CHUNK_BYTES: usize = 1024 * 1024;
const HASH_BUFFER_BYTES: usize = 64 * 1024;

/// Static manifest entry describing one downloadable model asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelAssetSpec {
    /// Target filename relative to the model directory.
    pub file: &'static str,
    /// Exact byte length of the asset.
    pub bytes: u32,
    /// Expected lowercase hex SHA-256 digest.
    pub sha256: &'static str,
    /// Official HTTPS download URL.
    pub url: &'static str,
}

fn partial_path(directory: &Path, asset: &ModelAssetSpec) -> PathBuf {
    directory.join(format!("{}.part", asset.file))
}

/// Checks whether every asset in `assets` exists with the expected byte count under `directory`.
pub fn all_sizes_match(directory: &Path, assets: &[ModelAssetSpec]) -> bool {
    assets.iter().all(|asset| {
        fs::metadata(directory.join(asset.file))
            .is_ok_and(|file| file.is_file() && file.len() == u64::from(asset.bytes))
    })
}

/// Checks whether a single file on disk matches its expected byte length and SHA-256 digest.
pub fn verify_file(path: &Path, asset: &ModelAssetSpec) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let Ok(metadata) = file.metadata() else {
        return false;
    };
    if !metadata.is_file() || metadata.len() != u64::from(asset.bytes) {
        return false;
    }

    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_BUFFER_BYTES];
    let mut read_total = 0u64;
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                read_total += read as u64;
                hasher.update(&buffer[..read]);
            }
            Err(_) => return false,
        }
    }
    if read_total != u64::from(asset.bytes) {
        return false;
    }

    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    hex.eq_ignore_ascii_case(asset.sha256)
}

/// Checks whether every asset in `assets` is present and SHA-256 verified under `directory`.
pub fn all_verified(directory: &Path, assets: &[ModelAssetSpec]) -> bool {
    assets
        .iter()
        .all(|asset| verify_file(&directory.join(asset.file), asset))
}

/// Appends one bounded chunk into `<directory>/<asset.file>.part` at `offset`.
pub fn append_chunk(
    directory: &Path,
    asset: &ModelAssetSpec,
    offset: u32,
    chunk: &[u8],
    error_message: &'static str,
) -> Result<(), String> {
    if chunk.is_empty()
        || chunk.len() > MAX_CHUNK_BYTES
        || u64::from(offset) + chunk.len() as u64 > u64::from(asset.bytes)
    {
        return Err(error_message.into());
    }
    fs::create_dir_all(directory).map_err(|_| error_message)?;
    let path = partial_path(directory, asset);
    let mut file = OpenOptions::new()
        .create(offset == 0)
        .truncate(offset == 0)
        .append(offset != 0)
        .write(true)
        .open(path)
        .map_err(|_| error_message)?;
    if file.metadata().map_err(|_| error_message)?.len() != u64::from(offset) {
        return Err(error_message.into());
    }
    file.write_all(chunk).map_err(|_| error_message)?;
    file.flush().map_err(|_| error_message.into())
}

/// Verifies `<directory>/<asset.file>.part` and renames it into `<directory>/<asset.file>`.
pub fn finish_asset(
    directory: &Path,
    asset: &ModelAssetSpec,
    error_message: &'static str,
) -> Result<(), String> {
    let path = partial_path(directory, asset);
    if !verify_file(&path, asset) {
        return Err(error_message.into());
    }
    let destination = directory.join(asset.file);
    if destination.exists() {
        let _ = fs::remove_file(&destination);
    }
    fs::rename(path, destination).map_err(|_| error_message.into())
}

/// Removes temporary `.part` files inside `directory`.
pub fn cleanup_partials(directory: &Path, assets: &[ModelAssetSpec]) {
    for asset in assets {
        let _ = fs::remove_file(partial_path(directory, asset));
    }
}
