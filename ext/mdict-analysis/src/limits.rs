//! Allocation limits applied while opening and reading an MDict file.

/// Maximum bytes one reader may allocate for each part of an MDict file.
///
/// The values are supplied by the host, so a host limit and the reader limit
/// cannot drift apart. Every field bounds an allocation or a decoded record
/// before that allocation happens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Largest header text block.
    pub max_header_bytes: u64,
    /// Largest decompressed key index, including key text.
    pub max_key_index_bytes: u64,
    /// Largest stored (compressed or encrypted) block.
    pub max_compressed_block_bytes: u64,
    /// Largest decompressed block.
    pub max_decompressed_block_bytes: u64,
    /// Largest decoded record or resource.
    pub max_record_bytes: u64,
    /// Largest number of keys in one file.
    pub max_entries: u64,
    /// Largest file accepted before any block is read.
    pub max_file_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_header_bytes: 16 * 1024 * 1024,
            max_key_index_bytes: 64 * 1024 * 1024,
            max_compressed_block_bytes: 32 * 1024 * 1024,
            max_decompressed_block_bytes: 64 * 1024 * 1024,
            max_record_bytes: 8 * 1024 * 1024,
            max_entries: 2_000_000,
            max_file_bytes: 2 * 1024 * 1024 * 1024,
        }
    }
}
