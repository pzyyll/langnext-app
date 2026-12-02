use std::{
    borrow::Cow,
    collections::HashMap,
    fs::File,
    io::{Cursor, ErrorKind, Read, Seek, SeekFrom},
    ops::Deref,
    path::{Path, PathBuf},
};

use adler2::adler32_slice;
use byteorder::{BigEndian, ByteOrder, LittleEndian, ReadBytesExt};
use encoding_rs::{DecoderResult, Encoding, UTF_16BE, UTF_16LE, UTF_8};
use flate2::read::ZlibDecoder;
use rust_lzo::LZOContext;
use xxhash_rust::xxh64::xxh64;

use crate::error::{Error, Result};
use crate::limits::Limits;
use crate::pure_salsa20::Salsa20;
use crate::ripemd128::ripemd128;

/// Record index entries beyond this count cannot describe a real dictionary.
const MAX_RECORD_BLOCKS: usize = 1_000_000;

enum NumberFormat {
    BI,
    BQ,
    BH,
    BB,
}

impl NumberFormat {
    fn read<R: Read>(&self, r: &mut R) -> std::result::Result<u64, std::io::Error> {
        match self {
            NumberFormat::BI => Ok(r.read_u32::<BigEndian>()?.into()),
            NumberFormat::BQ => Ok(r.read_u64::<BigEndian>()?),
            NumberFormat::BH => Ok(r.read_u16::<BigEndian>()?.into()),
            NumberFormat::BB => Ok(r.read_u8()?.into()),
        }
    }
}

fn unescape_entities(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut index = 0;
    while index < text.len() {
        let rest = &text[index..];
        let replacement = if rest.starts_with(b"&lt;") {
            Some((b'<', 4))
        } else if rest.starts_with(b"&gt;") {
            Some((b'>', 4))
        } else if rest.starts_with(b"&quot;") {
            Some((b'"', 6))
        } else if rest.starts_with(b"&amp;") {
            Some((b'&', 5))
        } else {
            None
        };
        match replacement {
            Some((byte, consumed)) => {
                out.push(byte);
                index += consumed;
            }
            None => {
                out.push(text[index]);
                index += 1;
            }
        }
    }
    out
}

fn parse_header_attributes(header_text: &[u8]) -> HashMap<Vec<u8>, Vec<u8>> {
    let mut attributes = HashMap::new();
    let mut index = 0;
    while index < header_text.len() {
        if !is_header_name_byte(header_text[index]) {
            index += 1;
            continue;
        }
        let name_start = index;
        while index < header_text.len() && is_header_name_byte(header_text[index]) {
            index += 1;
        }
        if header_text.get(index) != Some(&b'=') || header_text.get(index + 1) != Some(&b'"') {
            continue;
        }
        let name = &header_text[name_start..index];
        index += 2;
        let value_start = index;
        while index < header_text.len() && header_text[index] != b'"' {
            index += 1;
        }
        if index >= header_text.len() {
            break;
        }
        attributes.insert(
            name.to_vec(),
            unescape_entities(&header_text[value_start..index]),
        );
        index += 1;
    }
    attributes
}

fn is_header_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn split_lines(mut data: &[u8]) -> impl Iterator<Item = &[u8]> {
    std::iter::from_fn(move || {
        if data.is_empty() {
            return None;
        }
        if let Some(i) = data.iter().position(|&byte| matches!(byte, b'\r' | b'\n')) {
            let line = &data[..i];
            let newline_len = if data[i..].starts_with(b"\r\n") { 2 } else { 1 };
            data = &data[i + newline_len..];
            Some(line)
        } else {
            Some(std::mem::take(&mut data))
        }
    })
}

fn utf16_with_bom(data: &[u8]) -> (&'static Encoding, &[u8]) {
    if let Some(rest) = data.strip_prefix(b"\xff\xfe") {
        (UTF_16LE, rest)
    } else if let Some(rest) = data.strip_prefix(b"\xfe\xff") {
        (UTF_16BE, rest)
    } else if cfg!(target_endian = "little") {
        (UTF_16LE, data)
    } else {
        (UTF_16BE, data)
    }
}

fn normalized_encoding_label(encoding: &str) -> Cow<'_, str> {
    if matches!(encoding, "UTF-8" | "UTF-16") {
        Cow::Borrowed(encoding)
    } else {
        Cow::Owned(encoding.to_ascii_uppercase().replace('_', "-"))
    }
}

fn encoding_is_supported(encoding: &str) -> bool {
    let label = normalized_encoding_label(encoding);
    matches!(
        label.as_ref(),
        "UTF-8"
            | "UTF8"
            | "U8"
            | "CP65001"
            | "UTF-8-SIG"
            | "UTF-16"
            | "UTF16"
            | "UTF-16-LE"
            | "UTF-16LE"
            | "UTF-16-BE"
            | "UTF-16BE"
            | "ASCII"
            | "US-ASCII"
            | "US"
            | "646"
            | "ANSI-X3.4-1968"
            | "LATIN-1"
            | "LATIN1"
            | "ISO-8859-1"
            | "ISO8859-1"
            | "CP819"
            | "IBM819"
            | "L1"
    ) || Encoding::for_label(label.as_bytes()).is_some()
}

fn decode_text<'a>(data: &'a [u8], encoding: &str) -> Result<Cow<'a, str>> {
    let label = normalized_encoding_label(encoding);
    let (codec, mut rest) = match label.as_ref() {
        "UTF-8" | "UTF8" | "U8" | "CP65001" => (UTF_8, data),
        "UTF-8-SIG" => (UTF_8, data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data)),
        "UTF-16" | "UTF16" => utf16_with_bom(data),
        "UTF-16-LE" | "UTF-16LE" => (UTF_16LE, data),
        "UTF-16-BE" | "UTF-16BE" => (UTF_16BE, data),
        "ASCII" | "US-ASCII" | "US" | "646" | "ANSI-X3.4-1968" => {
            return Ok(Cow::Owned(
                data.iter()
                    .copied()
                    .filter(u8::is_ascii)
                    .map(char::from)
                    .collect(),
            ));
        }
        "LATIN-1" | "LATIN1" | "ISO-8859-1" | "ISO8859-1" | "CP819" | "IBM819" | "L1" => {
            return Ok(Cow::Owned(data.iter().copied().map(char::from).collect()));
        }
        label => (
            Encoding::for_label(label.as_bytes()).ok_or_else(|| {
                Error::unsupported(format!("unsupported text encoding: {encoding}"))
            })?,
            data,
        ),
    };
    if let Some(decoded) = codec.decode_without_bom_handling_and_without_replacement(rest) {
        return Ok(decoded);
    }

    let mut decoder = codec.new_decoder_without_bom_handling();
    let mut decoded = String::with_capacity(
        decoder
            .max_utf8_buffer_length_without_replacement(rest.len())
            .ok_or_else(|| Error::format("decoded text exceeds the platform address space"))?,
    );
    loop {
        let (status, consumed) =
            decoder.decode_to_string_without_replacement(rest, &mut decoded, true);
        rest = rest
            .get(consumed..)
            .ok_or_else(|| Error::format("invalid text encoding"))?;
        match status {
            DecoderResult::InputEmpty => return Ok(Cow::Owned(decoded)),
            DecoderResult::Malformed(..) if consumed == 0 => {
                return Err(Error::format("invalid text encoding"));
            }
            DecoderResult::Malformed(..) => {}
            DecoderResult::OutputFull => decoded.reserve(rest.len().saturating_mul(4).max(4)),
        }
    }
}

fn decrypt_regcode_by_userid(reg_code: &[u8], userid: &[u8]) -> Vec<u8> {
    let userid_digest = ripemd128(userid);
    let mut s20 = Salsa20::new(Some(&userid_digest), Some(&[0; 8]), 8);
    s20.encrypt_bytes(reg_code)
}

fn encrypt_uuid64(uuid: &[u8]) -> Vec<u8> {
    let (first, second) = uuid.split_at(uuid.len().div_ceil(2));
    [
        xxh64(first, 0).to_be_bytes(),
        xxh64(second, 0).to_be_bytes(),
    ]
    .concat()
}

fn fast_decrypt(data: &[u8], key: &[u8]) -> Vec<u8> {
    // XOR decryption
    let mut b = data.to_vec();
    if key.is_empty() {
        return b;
    }
    let mut previous = 0x36;

    for i in 0..b.len() {
        let t = (b[i] >> 4 | b[i] << 4) & 0xff;
        let t = t ^ previous ^ (i as u8 & 0xff) ^ key[i % key.len()];
        previous = b[i];
        b[i] = t;
    }

    b
}

fn salsa_decrypt(data: &[u8], encrypt_key: &[u8]) -> Vec<u8> {
    // salsa20 (8 rounds) decryption
    let mut s20 = Salsa20::new(Some(encrypt_key), Some(&[0; 8]), 8);
    s20.encrypt_bytes(data)
}

fn lzo_decompress(input: &[u8], len: u64, limit: u64) -> Result<Vec<u8>> {
    if len > limit {
        return Err(Error::limit("LZO output block is too large"));
    }
    let len = usize::try_from(len)
        .map_err(|_| Error::limit("LZO output block exceeds the address space"))?;
    let mut dst = vec![0u8; len];
    let (dst, err) = LZOContext::decompress_to_slice(input, &mut dst);
    if err != rust_lzo::LZOError::OK {
        return Err(Error::format(format!(
            "LZO decompression failed: {}",
            err as i32
        )));
    }
    Ok(dst.to_vec())
}

fn zlib_decompress(data: &[u8], limit: u64) -> Result<Vec<u8>> {
    // `take` stops the decoder after one byte beyond the limit, so a small
    // input cannot expand into an unbounded allocation.
    let mut decoder = ZlibDecoder::new(data).take(limit.saturating_add(1));
    let mut decompressed = Vec::new();
    decoder.read_to_end(&mut decompressed)?;
    if decompressed.len() as u64 > limit {
        return Err(Error::limit("zlib output block is too large"));
    }
    Ok(decompressed)
}

fn to_usize(size: u64) -> Result<usize> {
    usize::try_from(size).map_err(|_| Error::limit("MDict block exceeds the address space"))
}

/// A UTF-8 key and its record. Resource records keep their original bytes.
pub type Item = (Vec<u8>, Vec<u8>);

/// Registration code and UTF-8 user ID.
pub type Passcode<'a> = (&'a [u8], &'a [u8]);

#[derive(Clone, Copy, PartialEq, Eq)]
enum FileKind {
    Dictionary,
    Resource,
}

impl FileKind {
    fn from_path(path: &Path) -> Result<Self> {
        match path.extension() {
            Some(ext) if ext.eq_ignore_ascii_case("mdx") => Ok(Self::Dictionary),
            Some(ext) if ext.eq_ignore_ascii_case("mdd") => Ok(Self::Resource),
            _ => Err(Error::unsupported("unknown file type")),
        }
    }
}

/// An MDX dictionary or MDD resource file.
pub struct MDict {
    fname: PathBuf,
    kind: FileKind,
    encoding: String,
    encrypted_key: Option<Vec<u8>>,
    encrypt: i32,
    header: HashMap<String, String>,
    header_bytes: HashMap<Vec<u8>, Vec<u8>>,
    substyle: bool,
    stylesheet: HashMap<Vec<u8>, (Vec<u8>, Vec<u8>)>,
    key_list: Option<Vec<(u64, Vec<u8>)>>,
    cached_record_blocks: Option<Vec<RecordBlock>>,
    version: f64,
    key_block_offset: u64,
    number_format: NumberFormat,
    record_block_offset: u64,
    record_index_offset: u64,
    key_data_offset: u64,
    key_index_offset: u64,
    num_entries: u64,
    limits: Limits,
}

/// The file range and cumulative decoded end of one record block.
struct RecordBlock {
    data_offset: u64,
    compressed_size: u64,
    decompressed_size: u64,
    stream_end: u64,
}

/// An iterator over keys in dictionary order.
pub struct Keys<'a>(std::slice::Iter<'a, (u64, Vec<u8>)>);

impl Iterator for Keys<'_> {
    type Item = Vec<u8>;

    fn next(&mut self) -> Option<Self::Item> {
        self.0.next().map(|(_, key)| key.clone())
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        self.0.size_hint()
    }
}

impl ExactSizeIterator for Keys<'_> {}

impl<'a> IntoIterator for &'a MDict {
    type Item = Vec<u8>;
    type IntoIter = Keys<'a>;

    fn into_iter(self) -> Self::IntoIter {
        self.keys()
    }
}

macro_rules! typed_dictionary {
    ($name:ident, $description:literal) => {
        #[doc = $description]
        pub struct $name(MDict);

        impl Deref for $name {
            type Target = MDict;

            fn deref(&self) -> &MDict {
                &self.0
            }
        }

        impl<'a> IntoIterator for &'a $name {
            type Item = Vec<u8>;
            type IntoIter = Keys<'a>;

            fn into_iter(self) -> Self::IntoIter {
                self.keys()
            }
        }
    };
}

// The two file kinds share the parser but differ in how records are decoded.
typed_dictionary!(Mdx, "An MDX dictionary with text records.");
typed_dictionary!(Mdd, "An MDD archive with binary resource records.");

impl Mdx {
    /// Opens an MDX file, or reports why it cannot be opened.
    pub fn try_new(
        path: impl AsRef<Path>,
        encoding: Option<&str>,
        substyle: bool,
        passcode: Option<Passcode<'_>>,
    ) -> Result<Self> {
        Self::try_new_with_encoding(
            path.as_ref(),
            encoding,
            substyle,
            passcode,
            Limits::default(),
        )
    }

    /// Opens an MDX file with host limits.
    pub fn try_new_with_limits(
        path: impl AsRef<Path>,
        encoding: Option<&str>,
        substyle: bool,
        passcode: Option<Passcode<'_>>,
        limits: Limits,
    ) -> Result<Self> {
        Self::try_new_with_encoding(path.as_ref(), encoding, substyle, passcode, limits)
    }

    /// Opens an MDX file for reads by record offset, without decoding its keys.
    /// Uses the file's encoding and applies its stylesheet markers.
    pub fn try_new_for_records_with_limits(path: &Path, limits: Limits) -> Result<Self> {
        Ok(Self(MDict::open_records_as(
            path,
            FileKind::Dictionary,
            limits,
        )?))
    }

    fn try_new_with_encoding(
        path: &Path,
        encoding: Option<&str>,
        substyle: bool,
        passcode: Option<Passcode<'_>>,
        limits: Limits,
    ) -> Result<Self> {
        Ok(Self(MDict::open_as(
            path,
            FileKind::Dictionary,
            encoding,
            passcode,
            substyle,
            limits,
        )?))
    }
}

impl Mdd {
    /// Opens an MDD file, or reports why it cannot be opened.
    pub fn try_new(path: impl AsRef<Path>, passcode: Option<Passcode<'_>>) -> Result<Self> {
        Self::try_new_with_limits(path, passcode, Limits::default())
    }

    /// Opens an MDD file with host limits.
    pub fn try_new_with_limits(
        path: impl AsRef<Path>,
        passcode: Option<Passcode<'_>>,
        limits: Limits,
    ) -> Result<Self> {
        Ok(Self(MDict::open_as(
            path.as_ref(),
            FileKind::Resource,
            None,
            passcode,
            false,
            limits,
        )?))
    }
}

pub use Mdd as MDD;
pub use Mdx as MDX;

impl MDict {
    /// Opens an MDX or MDD file based on its extension, or reports why it
    /// cannot be opened.
    pub fn try_new(
        fname: impl AsRef<Path>,
        encoding: Option<&str>,
        passcode: Option<Passcode<'_>>,
        substyle: Option<bool>,
    ) -> Result<Self> {
        Self::try_new_with_limits(
            fname.as_ref(),
            encoding,
            passcode,
            substyle.unwrap_or(false),
            Limits::default(),
        )
    }

    /// Opens an MDX or MDD file with host limits.
    pub fn try_new_with_limits(
        fname: &Path,
        encoding: Option<&str>,
        passcode: Option<Passcode<'_>>,
        substyle: bool,
        limits: Limits,
    ) -> Result<Self> {
        let kind = FileKind::from_path(fname)?;
        Self::open_as(fname, kind, encoding, passcode, substyle, limits)
    }

    /// Opens an MDX or MDD file for reads by record offset, using its extension.
    pub fn try_new_for_records_with_limits(path: &Path, limits: Limits) -> Result<Self> {
        Self::open_records_as(path, FileKind::from_path(path)?, limits)
    }

    fn open_as(
        path: &Path,
        kind: FileKind,
        encoding: Option<&str>,
        passcode: Option<Passcode<'_>>,
        substyle: bool,
        limits: Limits,
    ) -> Result<Self> {
        let mut mdict = Self::open_header(path, kind, encoding, passcode, substyle, limits)?;
        mdict.key_list = Some(mdict.read_keys()?);
        Ok(mdict)
    }

    fn open_records_as(path: &Path, kind: FileKind, limits: Limits) -> Result<Self> {
        let mut mdict = Self::open_header(path, kind, None, None, true, limits)?;
        let mut f = File::open(path)?;
        let blocks = if mdict.version >= 3.0 {
            let section_end = mdict.read_sections_v3(&mut f)?;
            mdict.record_blocks_v3(&mut f, Some(section_end))?
        } else {
            let (_, info_size, key_size) = mdict.read_key_header_v1v2(&mut f)?;
            mdict.record_block_offset = f
                .stream_position()?
                .checked_add(info_size)
                .and_then(|offset| offset.checked_add(key_size))
                .ok_or_else(|| Error::format("key section offset overflow"))?;
            if mdict.record_block_offset > f.metadata()?.len() {
                return Err(Error::format("key section is truncated"));
            }
            mdict.record_blocks_v1v2(&mut f)?
        };
        mdict.cached_record_blocks = Some(blocks);
        Ok(mdict)
    }

    fn open_header(
        path: &Path,
        kind: FileKind,
        encoding: Option<&str>,
        passcode: Option<Passcode<'_>>,
        substyle: bool,
        limits: Limits,
    ) -> Result<Self> {
        let metadata = std::fs::metadata(path)?;
        if !metadata.is_file() {
            return Err(Error::format("path is not a file"));
        }
        if metadata.len() > limits.max_file_bytes {
            return Err(Error::limit("file is too large"));
        }
        let mut mdict = Self {
            fname: path.to_path_buf(),
            kind,
            encoding: match kind {
                FileKind::Dictionary => encoding.unwrap_or("").to_uppercase(),
                FileKind::Resource => "UTF-16".to_owned(),
            },
            encrypted_key: None,
            encrypt: 0,
            header: HashMap::new(),
            header_bytes: HashMap::new(),
            substyle,
            stylesheet: HashMap::new(),
            key_list: None,
            cached_record_blocks: None,
            version: 0.0,
            key_block_offset: 0,
            number_format: NumberFormat::BQ,
            record_block_offset: 0,
            record_index_offset: 0,
            key_data_offset: 0,
            key_index_offset: 0,
            num_entries: 0,
            limits,
        };
        mdict.init_header(passcode)?;
        Ok(mdict)
    }

    /// Returns the dictionary entry count, or zero in v3 record-only mode.
    pub fn len(&self) -> u64 {
        self.num_entries
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns whether this reader loaded a key index, including an empty index.
    pub fn has_key_index(&self) -> bool {
        self.key_list.is_some()
    }

    fn key_entries(&self) -> &[(u64, Vec<u8>)] {
        self.key_list.as_deref().unwrap_or_default()
    }

    /// Approximate memory held by the decoded key index.
    pub fn index_bytes(&self) -> u64 {
        self.key_entries()
            .iter()
            .map(|(_, key)| key.len() as u64 + 16)
            .sum()
    }

    pub fn keys(&self) -> Keys<'_> {
        Keys(self.key_entries().iter())
    }

    /// Borrows key bytes and record spans in dictionary order, including duplicates.
    /// Offsets refer to the decoded record stream. The last span has no end.
    /// A record-only reader yields no spans.
    pub fn key_spans(&self) -> impl Iterator<Item = (&[u8], u64, Option<u64>)> {
        let entries = self.key_entries();
        entries
            .iter()
            .enumerate()
            .map(move |(index, (start, key))| {
                let end = entries.get(index + 1).map(|(offset, _)| *offset);
                (key.as_slice(), *start, end)
            })
    }

    /// Looks up one entry by its exact key.
    ///
    /// Keys are matched as UTF-8 bytes, so the key must use the same form the
    /// dictionary stores. An MDD resource keeps the backslash-separated path
    /// written in the archive. The search scans the key list, so it takes time
    /// proportional to the number of entries.
    pub fn lookup(&self, key: &str) -> Result<Option<Item>> {
        self.lookup_bytes(key.as_bytes())
    }

    /// Returns true when the exact key is present, without reading its record.
    ///
    /// The search scans the key list, as [`MDict::lookup`] does.
    pub fn contains_key(&self, key: &str) -> bool {
        self.key_entries()
            .iter()
            .any(|(_, entry)| entry.as_slice() == key.as_bytes())
    }

    /// Looks up one entry by its raw key bytes.
    ///
    /// The key is compared byte for byte with the decoded keys. See
    /// [`MDict::lookup`] for the cost of a lookup.
    pub fn lookup_bytes(&self, key: &[u8]) -> Result<Option<Item>> {
        let entries = self.key_entries();
        let Some(index) = entries
            .iter()
            .position(|(_, entry)| entry.as_slice() == key)
        else {
            return Ok(None);
        };
        let start = entries[index].0;
        let end = entries.get(index + 1).map(|(offset, _)| *offset);
        Ok(Some((key.to_vec(), self.record_at(start, end)?)))
    }

    /// Returns every decoded-stream span stored under the exact key, in
    /// dictionary order. A key that appears more than once yields one span each.
    pub fn spans_for_key(&self, key: &[u8]) -> Vec<(u64, Option<u64>)> {
        let entries = self.key_entries();
        entries
            .iter()
            .enumerate()
            .filter(|(_, (_, entry))| entry.as_slice() == key)
            .map(|(index, (start, _))| {
                let end = entries.get(index + 1).map(|(offset, _)| *offset);
                (*start, end)
            })
            .collect()
    }

    /// Returns every record stored under the exact key, in dictionary order.
    ///
    /// A reader without a key index returns an empty list. Duplicate keys keep
    /// the record order the file stores.
    pub fn records_for_key(&self, key: &[u8]) -> Result<Vec<(u64, Vec<u8>)>> {
        self.spans_for_key(key)
            .into_iter()
            .map(|(start, end)| Ok((start, self.record_at(start, end)?)))
            .collect()
    }

    /// Looks up every entry stored under the exact key, in dictionary order.
    pub fn lookup_all(&self, key: &str) -> Result<Vec<Item>> {
        self.lookup_all_bytes(key.as_bytes())
    }

    /// Looks up every entry stored under the raw key bytes.
    pub fn lookup_all_bytes(&self, key: &[u8]) -> Result<Vec<Item>> {
        let mut items = Vec::new();
        for (_, record) in self.records_for_key(key)? {
            items.push((key.to_vec(), record));
        }
        Ok(items)
    }

    /// Reads a record by its decoded-stream offsets, using the reader's limits.
    /// A missing end reads through the end of the containing block, as for the last record.
    pub fn record_at(&self, start: u64, end: Option<u64>) -> Result<Vec<u8>> {
        self.record_range(start, end.unwrap_or(u64::MAX))
    }

    /// Decodes the record between `start` and `end`.
    fn record_range(&self, start: u64, end: u64) -> Result<Vec<u8>> {
        if end != u64::MAX && end < start {
            return Err(Error::format("record range is reversed"));
        }
        let uncached_blocks;
        let blocks = match &self.cached_record_blocks {
            Some(blocks) => blocks,
            None => {
                uncached_blocks = self.record_blocks()?;
                &uncached_blocks
            }
        };
        let index = blocks.partition_point(|block| block.stream_end <= start);
        let block = blocks
            .get(index)
            .ok_or_else(|| Error::format("record offset is outside the record blocks"))?;
        let stream_end = block.stream_end;
        let stream_start = stream_end - block.decompressed_size;
        let record_end = if end == u64::MAX { stream_end } else { end };
        if record_end > stream_end {
            return Err(Error::format("record spans record blocks"));
        }
        if record_end - start > self.limits.max_record_bytes {
            return Err(Error::limit("record is too large"));
        }
        let data = self.read_record_block(block)?;
        let slice_start = record_slice_index(start, stream_start, stream_end)?;
        let slice_end = record_slice_index(record_end, stream_start, stream_end)?;
        let record = data
            .get(slice_start..slice_end)
            .ok_or_else(|| Error::format("record range is outside the decoded record block"))?;
        self.treat_record_data(record)
    }

    fn read_record_block(&self, block: &RecordBlock) -> Result<Vec<u8>> {
        if block.compressed_size > self.limits.max_compressed_block_bytes {
            return Err(Error::limit("compressed block is too large"));
        }
        if block.decompressed_size > self.limits.max_decompressed_block_bytes {
            return Err(Error::limit("decompressed block is too large"));
        }
        let mut f = File::open(&self.fname)?;
        let file_len = f.metadata()?.len();
        let end = block
            .data_offset
            .checked_add(block.compressed_size)
            .ok_or_else(|| Error::format("record block offset overflow"))?;
        if end > file_len {
            return Err(Error::format("record block is truncated"));
        }
        f.seek(SeekFrom::Start(block.data_offset))?;
        let mut compressed = vec![0; to_usize(block.compressed_size)?];
        f.read_exact(&mut compressed)?;
        self.decode_block(&compressed, block.decompressed_size)
    }

    fn record_blocks(&self) -> Result<Vec<RecordBlock>> {
        let mut f = File::open(&self.fname)?;
        if self.version >= 3.0 {
            self.record_blocks_v3(&mut f, None)
        } else {
            self.record_blocks_v1v2(&mut f)
        }
    }

    fn record_blocks_v1v2(&self, f: &mut File) -> Result<Vec<RecordBlock>> {
        let file_len = f.metadata()?.len();
        f.seek(SeekFrom::Start(self.record_block_offset))?;
        let num_blocks = self.read_number(f)?;
        let num_entries = self.read_number(f)?;
        if num_entries != self.num_entries {
            return Err(Error::format("record count does not match the key count"));
        }
        let _record_block_info_size = self.read_number(f)?;
        let _record_block_size = self.read_number(f)?;

        let count =
            usize::try_from(num_blocks).map_err(|_| Error::format("too many record blocks"))?;
        if count > MAX_RECORD_BLOCKS {
            return Err(Error::format("too many record blocks"));
        }
        let mut sizes = Vec::with_capacity(count);
        for _ in 0..count {
            let compressed_size = self.read_number(f)?;
            let decompressed_size = self.read_number(f)?;
            if compressed_size > self.limits.max_compressed_block_bytes {
                return Err(Error::limit("compressed block is too large"));
            }
            if decompressed_size > self.limits.max_decompressed_block_bytes {
                return Err(Error::limit("decompressed block is too large"));
            }
            sizes.push((compressed_size, decompressed_size));
        }

        let mut data_offset = f.stream_position()?;
        let mut stream_end = 0u64;
        let mut blocks = Vec::with_capacity(count);
        for (compressed_size, decompressed_size) in sizes {
            let end = data_offset
                .checked_add(compressed_size)
                .ok_or_else(|| Error::format("record block offset overflow"))?;
            if end > file_len {
                return Err(Error::format("record block is truncated"));
            }
            stream_end = stream_end
                .checked_add(decompressed_size)
                .ok_or_else(|| Error::format("record block offset overflow"))?;
            blocks.push(RecordBlock {
                data_offset,
                compressed_size,
                decompressed_size,
                stream_end,
            });
            data_offset = end;
        }
        Ok(blocks)
    }

    fn record_blocks_v3(&self, f: &mut File, section_end: Option<u64>) -> Result<Vec<RecordBlock>> {
        let file_len = f.metadata()?.len();
        let section_end = section_end.unwrap_or(u64::MAX);
        f.seek(SeekFrom::Start(self.record_block_offset))?;
        let num_blocks = self.read_u32(f)?;
        let _num_bytes = self.read_number(f)?;
        let mut block_offset = f.stream_position()?;
        if block_offset > section_end {
            return Err(Error::format("record block is truncated"));
        }
        let count =
            usize::try_from(num_blocks).map_err(|_| Error::format("too many record blocks"))?;
        if count > MAX_RECORD_BLOCKS {
            return Err(Error::format("too many record blocks"));
        }
        let mut blocks = Vec::with_capacity(count);
        let mut stream_end = 0u64;
        for _ in 0..count {
            // Each block starts with two 32-bit sizes inside the record section.
            let data_offset = block_offset
                .checked_add(8)
                .ok_or_else(|| Error::format("record block offset overflow"))?;
            if data_offset > section_end {
                return Err(Error::format("record block is truncated"));
            }
            let decompressed_size = u64::from(self.read_u32(f)?);
            let compressed_size = u64::from(self.read_u32(f)?);
            if compressed_size > self.limits.max_compressed_block_bytes {
                return Err(Error::limit("compressed block is too large"));
            }
            if decompressed_size > self.limits.max_decompressed_block_bytes {
                return Err(Error::limit("decompressed block is too large"));
            }
            let end = data_offset
                .checked_add(compressed_size)
                .ok_or_else(|| Error::format("record block offset overflow"))?;
            if end > section_end.min(file_len) {
                return Err(Error::format("record block is truncated"));
            }
            stream_end = stream_end
                .checked_add(decompressed_size)
                .ok_or_else(|| Error::format("record block offset overflow"))?;
            blocks.push(RecordBlock {
                data_offset,
                compressed_size,
                decompressed_size,
                stream_end,
            });
            f.seek(SeekFrom::Start(end))?;
            block_offset = end;
        }
        Ok(blocks)
    }

    /// Returns the header fields as text. Use `header_bytes` for exact values.
    pub fn header(&self) -> &HashMap<String, String> {
        &self.header
    }

    /// Returns the header fields with entities expanded and byte values preserved.
    pub fn header_bytes(&self) -> &HashMap<Vec<u8>, Vec<u8>> {
        &self.header_bytes
    }

    /// Returns the stylesheet lines without their line endings.
    pub fn stylesheet_lines(&self) -> impl Iterator<Item = &[u8]> {
        let style = self
            .header_bytes
            .get(b"StyleSheet".as_slice())
            .map_or(&[][..], Vec::as_slice);
        split_lines(style)
    }

    fn init_header(&mut self, passcode: Option<Passcode<'_>>) -> Result<()> {
        self.header_bytes = self.read_header()?;
        self.header = self
            .header_bytes
            .iter()
            .map(|(key, value)| {
                (
                    String::from_utf8_lossy(key).into_owned(),
                    String::from_utf8_lossy(value).into_owned(),
                )
            })
            .collect();

        // Decrypt the encrypted key from the registration code or UUID.
        if let Some((regcode, userid)) = passcode {
            self.encrypted_key = Some(decrypt_regcode_by_userid(regcode, userid));
        } else if self.version >= 3.0 {
            if let Some(uuid) = self.header_bytes.get(b"UUID".as_slice()) {
                if !uuid.is_empty() {
                    self.encrypted_key = Some(encrypt_uuid64(uuid));
                }
            }
        }

        Ok(())
    }

    fn read_header(&mut self) -> Result<HashMap<Vec<u8>, Vec<u8>>> {
        let mut f = File::open(&self.fname)?;
        let header_size = u64::from(f.read_u32::<BigEndian>()?);
        if header_size > self.limits.max_header_bytes {
            return Err(Error::limit("header is too large"));
        }
        let mut header_bytes = vec![0u8; to_usize(header_size)?];
        f.read_exact(&mut header_bytes)?;

        let adler32 = f.read_u32::<LittleEndian>()?;
        if adler32 != adler32_slice(&header_bytes) {
            return Err(Error::format("header checksum mismatch"));
        }
        self.key_block_offset = f.stream_position()?;

        let header_text = if let Some(raw) = header_bytes.strip_suffix(b"\0\0") {
            let (encoding, raw) = utf16_with_bom(raw);
            encoding
                .decode_without_bom_handling_and_without_replacement(raw)
                .ok_or_else(|| Error::format("invalid UTF-16 header"))?
                .into_owned()
                .into_bytes()
        } else {
            header_bytes.pop();
            header_bytes
        };

        let header = parse_header_attributes(&header_text);
        let field = |name: &[u8]| header.get(name).map(Vec::as_slice);

        if self.encoding.is_empty() {
            let encoding = field(b"Encoding").unwrap_or(b"utf-8");
            self.encoding = match encoding {
                b"GBK" | b"GB2312" => "GB18030".to_owned(),
                _ => std::str::from_utf8(encoding)
                    .map_err(|_| Error::format("invalid encoding label"))?
                    .to_owned(),
            };
        }

        self.encrypt = match field(b"Encrypted") {
            None | Some(b"No") => 0,
            Some(b"Yes") => 1,
            Some(number) => std::str::from_utf8(number)
                .ok()
                .and_then(|text| text.trim().parse().ok())
                .ok_or_else(|| Error::format("invalid encryption flag"))?,
        };

        if let Some(style) = field(b"StyleSheet") {
            let mut lines = split_lines(style);
            while let Some(key) = lines.next() {
                let start = lines
                    .next()
                    .ok_or_else(|| Error::format("incomplete stylesheet entry"))?;
                let end = lines
                    .next()
                    .ok_or_else(|| Error::format("incomplete stylesheet entry"))?;
                self.stylesheet
                    .insert(key.to_vec(), (start.to_vec(), end.to_vec()));
            }
        }

        let version = field(b"GeneratedByEngineVersion")
            .ok_or_else(|| Error::missing("GeneratedByEngineVersion"))?;
        self.version = std::str::from_utf8(version)
            .map_err(|_| Error::format("invalid engine version"))?
            .trim()
            .parse()
            .map_err(|_| Error::format("invalid engine version"))?;
        self.number_format = if self.version < 2.0 {
            NumberFormat::BI
        } else {
            NumberFormat::BQ
        };
        if self.version >= 3.0 {
            self.encoding = "UTF-8".to_owned();
        }
        if !encoding_is_supported(&self.encoding) {
            return Err(Error::unsupported("unsupported text encoding"));
        }
        Ok(header)
    }

    fn read_keys(&mut self) -> Result<Vec<(u64, Vec<u8>)>> {
        if self.version >= 3.0 {
            self.read_keys_v3()
        } else {
            self.read_keys_v1v2()
        }
    }

    fn read_number<R: Read>(&self, f: &mut R) -> std::io::Result<u64> {
        self.number_format.read(f)
    }

    fn read_u32<R: Read>(&self, f: &mut R) -> std::io::Result<u32> {
        f.read_u32::<BigEndian>()
    }

    fn read_sections_v3(&mut self, f: &mut File) -> Result<u64> {
        let file_len = f.metadata()?.len();
        f.seek(SeekFrom::Start(self.key_block_offset))?;
        let mut record_section_end = 0;

        loop {
            let block_type = self.read_u32(f)?;
            let block_size = self.read_number(f)?;
            let block_offset = f.stream_position()?;
            let block_end = block_offset
                .checked_add(block_size)
                .ok_or_else(|| Error::format("key section offset overflow"))?;
            if block_end > file_len {
                return Err(Error::format("key section block is truncated"));
            }

            match block_type {
                0x0100_0000 => {
                    self.record_block_offset = block_offset;
                    record_section_end = block_end;
                }
                0x0200_0000 => self.record_index_offset = block_offset,
                0x0300_0000 => self.key_data_offset = block_offset,
                0x0400_0000 => self.key_index_offset = block_offset,
                _ => {
                    return Err(Error::format(format!(
                        "unknown key section block type: 0x{block_type:08x}"
                    )));
                }
            }
            if matches!(block_type, 0x0200_0000 | 0x0300_0000 | 0x0400_0000)
                && block_size > self.limits.max_key_index_bytes
            {
                return Err(Error::limit("key section is too large"));
            }

            f.seek(SeekFrom::Start(block_end))?;
            let mut probe = [0u8; 4];
            match f.read_exact(&mut probe) {
                Ok(()) => {
                    f.seek(SeekFrom::Current(-4))?;
                }
                Err(error) if error.kind() == ErrorKind::UnexpectedEof => break,
                Err(error) => return Err(error.into()),
            }
        }

        if self.key_data_offset == 0
            || self.record_block_offset == 0
            || self.record_index_offset == 0
        {
            return Err(Error::format("missing key section"));
        }
        Ok(record_section_end)
    }

    fn read_keys_v3(&mut self) -> Result<Vec<(u64, Vec<u8>)>> {
        let mut f = File::open(&self.fname)?;
        self.read_sections_v3(&mut f)?;
        f.seek(SeekFrom::Start(self.key_data_offset))?;
        let num = self.read_u32(&mut f)?;
        if u64::from(num) > self.limits.max_entries {
            return Err(Error::limit("too many key blocks"));
        }
        let _ = self.read_number(&mut f)?;

        let mut key_list = Vec::new();
        let mut key_bytes = 0u64;
        for _ in 0..num {
            let decompressed_size = u64::from(self.read_u32(&mut f)?);
            let compressed_size = u64::from(self.read_u32(&mut f)?);
            if compressed_size > self.limits.max_compressed_block_bytes {
                return Err(Error::limit("compressed block is too large"));
            }
            if decompressed_size > self.limits.max_decompressed_block_bytes {
                return Err(Error::limit("decompressed block is too large"));
            }
            let mut block_data = vec![0; to_usize(compressed_size)?];
            f.read_exact(&mut block_data)?;

            let decompressed_block_data = self.decode_block(&block_data, decompressed_size)?;
            let keys = self.split_key_block(decompressed_block_data.as_slice())?;
            key_bytes = accumulate_key_bytes(key_bytes, &keys, self.limits.max_key_index_bytes)?;
            if key_list.len() as u64 + keys.len() as u64 > self.limits.max_entries {
                return Err(Error::limit("too many entries"));
            }
            key_list.extend(keys);
        }

        self.num_entries = key_list.len() as u64;
        Ok(key_list)
    }

    fn read_key_header_v1v2(&mut self, f: &mut File) -> Result<(u64, u64, u64)> {
        if (self.encrypt & 0x01) != 0 && self.encrypted_key.is_none() {
            return Err(Error::unsupported(
                "encrypted dictionary requires a registration code",
            ));
        }
        f.seek(SeekFrom::Start(self.key_block_offset))?;

        let num_bytes = if self.version >= 2.0 { 8 * 5 } else { 4 * 4 };
        let mut block = vec![0u8; num_bytes];
        f.read_exact(&mut block)?;

        if (self.encrypt & 0x01) != 0 {
            if let Some(ref ek) = self.encrypted_key {
                block = salsa_decrypt(&block, ek);
            }
        }
        let mut sf = Cursor::new(&block);
        let num_key_blocks = self.read_number(&mut sf)?;
        self.num_entries = self.read_number(&mut sf)?;
        if self.version >= 2.0 {
            // Skip the decompressed size of the key block info section.
            self.read_number(&mut sf)?;
        }
        let key_block_info_size = self.read_number(&mut sf)?;
        let key_block_size = self.read_number(&mut sf)?;

        if self.num_entries > self.limits.max_entries {
            return Err(Error::limit("too many entries"));
        }
        if num_key_blocks > self.limits.max_entries {
            return Err(Error::limit("too many key blocks"));
        }
        if key_block_info_size > self.limits.max_key_index_bytes {
            return Err(Error::limit("key index is too large"));
        }
        if key_block_size > self.limits.max_key_index_bytes {
            return Err(Error::limit("key index is too large"));
        }
        if self.version >= 2.0 {
            let adler32 = f.read_u32::<BigEndian>()?;
            if adler32 != adler32_slice(&block) {
                return Err(Error::format("key section checksum mismatch"));
            }
        }
        Ok((num_key_blocks, key_block_info_size, key_block_size))
    }

    fn read_keys_v1v2(&mut self) -> Result<Vec<(u64, Vec<u8>)>> {
        let mut f = File::open(&self.fname)?;
        let (num_key_blocks, key_block_info_size, key_block_size) =
            self.read_key_header_v1v2(&mut f)?;
        let mut key_block_info = vec![0u8; to_usize(key_block_info_size)?];
        f.read_exact(&mut key_block_info)?;
        let key_block_info_list = self.decode_key_block_info(&key_block_info)?;
        if num_key_blocks != key_block_info_list.len() as u64 {
            return Err(Error::format("key block count mismatch"));
        }

        let mut key_block_compressed = vec![0u8; to_usize(key_block_size)?];
        f.read_exact(&mut key_block_compressed)?;
        let key_list = self.decode_key_block(&key_block_compressed, &key_block_info_list)?;
        if key_list.len() as u64 != self.num_entries {
            return Err(Error::format("key count does not match the key section"));
        }
        self.record_block_offset = f.stream_position()?;
        Ok(key_list)
    }

    fn decode_key_block(
        &self,
        key_block_compressed: &[u8],
        key_block_info_list: &[(u64, u64)],
    ) -> Result<Vec<(u64, Vec<u8>)>> {
        let mut key_list = Vec::new();
        let mut key_bytes = 0u64;
        let mut rest = key_block_compressed;
        for &(compressed_size, decompressed_size) in key_block_info_list {
            if compressed_size > self.limits.max_compressed_block_bytes {
                return Err(Error::limit("compressed block is too large"));
            }
            if decompressed_size > self.limits.max_decompressed_block_bytes {
                return Err(Error::limit("decompressed block is too large"));
            }
            let compressed_size = to_usize(compressed_size)?;
            let compressed = rest
                .get(..compressed_size)
                .ok_or_else(|| Error::limit("key block is truncated"))?;
            rest = &rest[compressed_size..];
            let key_block = self.decode_block(compressed, decompressed_size)?;
            let keys = self.split_key_block(&key_block)?;
            key_bytes = accumulate_key_bytes(key_bytes, &keys, self.limits.max_key_index_bytes)?;
            if key_list.len() as u64 + keys.len() as u64 > self.limits.max_entries {
                return Err(Error::limit("too many entries"));
            }
            key_list.extend(keys);
        }
        if !rest.is_empty() {
            return Err(Error::format(
                "key block sizes do not match the key section",
            ));
        }
        Ok(key_list)
    }

    fn treat_record_data(&self, data: &[u8]) -> Result<Vec<u8>> {
        if self.kind == FileKind::Resource {
            if data.len() as u64 > self.limits.max_record_bytes {
                return Err(Error::limit("resource is too large"));
            }
            return Ok(data.to_vec());
        }

        let decoded = decode_text(data, &self.encoding)?;
        let text = decoded.trim_matches('\0').as_bytes();
        let result = if self.substyle && !self.stylesheet.is_empty() {
            self.substitute_stylesheet(text)
        } else {
            text.to_vec()
        };
        if result.len() as u64 > self.limits.max_record_bytes {
            return Err(Error::limit("decoded record is too large"));
        }
        Ok(result)
    }

    fn substitute_stylesheet(&self, text: &[u8]) -> Vec<u8> {
        let markers = style_markers(text);
        let mut styled = Vec::with_capacity(text.len());
        let mut end = 0;
        for (index, &(start, marker_end)) in markers.iter().enumerate() {
            let content_end = markers.get(index + 1).map_or(text.len(), |next| next.0);
            styled.extend_from_slice(&text[end..start]);
            let tag_start = start + 1;
            let tag_end = marker_end - 1;
            match text
                .get(tag_start..tag_end)
                .and_then(|tag| self.stylesheet.get(tag))
            {
                Some((start_tag, end_tag)) => {
                    styled.extend_from_slice(start_tag);
                    styled.extend_from_slice(&text[marker_end..content_end]);
                    styled.extend_from_slice(end_tag);
                }
                None => styled.extend_from_slice(&text[start..content_end]),
            }
            end = content_end;
        }
        styled.extend_from_slice(&text[end..]);
        styled
    }

    fn decode_key_block_info(&self, key_block_info: &[u8]) -> Result<Vec<(u64, u64)>> {
        let mut block_info = key_block_info.to_vec();
        if self.version >= 2.0 {
            if block_info.len() < 8 {
                return Err(Error::format("key block info is too short"));
            }
            if !block_info.starts_with(b"\x02\x00\x00\x00") {
                return Err(Error::format("invalid key block info marker"));
            }
            if self.encrypt & 0x02 != 0 {
                let mut key = block_info[4..8].to_vec();
                key.extend_from_slice(&[0x95, 0x36, 0x00, 0x00]);
                key = ripemd128(&key);
                let mut new_block_info = block_info[..8].to_vec();
                new_block_info.extend(fast_decrypt(&block_info[8..], &key));
                block_info = new_block_info;
            }
            let adler2 = BigEndian::read_u32(&block_info[4..8]);
            block_info = zlib_decompress(&block_info[8..], self.limits.max_key_index_bytes)?;
            if adler2 != adler32_slice(&block_info) {
                return Err(Error::format("key block info checksum mismatch"));
            }
        }

        let (byte_format, text_term) = if self.version >= 2.0 {
            (NumberFormat::BH, 1)
        } else {
            (NumberFormat::BB, 0)
        };

        let mut key_block_info_list = Vec::new();
        let mut cursor = Cursor::new(&block_info);

        while cursor.position() < block_info.len() as u64 {
            if key_block_info_list.len() as u64 > self.limits.max_entries {
                return Err(Error::limit("too many key blocks"));
            }
            key_block_info_list.push(self.get_key_compressed_size(
                &byte_format,
                text_term,
                &mut cursor,
            )?);
        }

        Ok(key_block_info_list)
    }

    fn get_key_compressed_size<R: Read + Seek>(
        &self,
        byte_format: &NumberFormat,
        text_term: i64,
        cursor: &mut R,
    ) -> Result<(u64, u64)> {
        // Number of entries in the current key block.
        self.number_format.read(cursor)?;

        let text_head_size = byte_format.read(cursor)? as i64;
        self.skip_key_text(cursor, text_head_size + text_term)?;
        let text_tail_size = byte_format.read(cursor)? as i64;
        self.skip_key_text(cursor, text_tail_size + text_term)?;
        let block_compressed_size = self.number_format.read(cursor)?;
        let block_decompressed_size = self.number_format.read(cursor)?;
        Ok((block_compressed_size, block_decompressed_size))
    }

    fn skip_key_text<R: Seek>(&self, cursor: &mut R, chars: i64) -> Result<()> {
        let step = if self.encoding == "UTF-16" {
            chars.checked_mul(2)
        } else {
            Some(chars)
        }
        .ok_or_else(|| Error::format("key block size overflow"))?;
        cursor.seek(SeekFrom::Current(step))?;
        Ok(())
    }

    fn split_key_block(&self, mut key_block: &[u8]) -> Result<Vec<(u64, Vec<u8>)>> {
        let mut keys = Vec::new();
        let width = if self.encoding == "UTF-16" { 2 } else { 1 };
        while !key_block.is_empty() {
            let key_id = self.number_format.read(&mut key_block)?;
            let key_end = key_block
                .chunks_exact(width)
                .position(|chunk| chunk == &b"\0\0"[..width])
                .ok_or_else(|| Error::format("missing key terminator"))?
                * width;
            let decoded = decode_text(&key_block[..key_end], &self.encoding)?;
            let key = decoded.trim_matches(|c| matches!(c, '\t'..='\r' | ' '));
            keys.push((key_id, key.as_bytes().to_vec()));
            key_block = key_block
                .get(key_end + width..)
                .ok_or_else(|| Error::format("key block is truncated"))?;
        }
        Ok(keys)
    }

    fn decode_block(&self, block_data: &[u8], decompressed_size: u64) -> Result<Vec<u8>> {
        if block_data.len() < 8 {
            return Err(Error::format("block is too short"));
        }
        if block_data.len() as u64 > self.limits.max_compressed_block_bytes.saturating_add(8) {
            return Err(Error::limit("compressed block is too large"));
        }
        let mut cursor = Cursor::new(block_data);

        let info = cursor.read_i32::<LittleEndian>()?;
        let compression_method = info & 0xf;
        let encryption_method = (info >> 4) & 0xf;
        let encryption_size = ((info >> 8) & 0xff) as usize;

        let adler32 = cursor.read_u32::<BigEndian>()?;
        let encrypted_key = match &self.encrypted_key {
            Some(key) => key.clone(),
            None => ripemd128(&block_data[4..8]),
        };

        let data = &block_data[8..];
        let encryption_size = encryption_size.min(data.len());

        let decrypted_block = match encryption_method {
            0 => data.to_vec(),
            1 => {
                let mut block = fast_decrypt(&data[..encryption_size], &encrypted_key);
                block.extend_from_slice(&data[encryption_size..]);
                block
            }
            2 => {
                let mut block = salsa_decrypt(&data[..encryption_size], &encrypted_key);
                block.extend_from_slice(&data[encryption_size..]);
                block
            }
            _ => {
                return Err(Error::unsupported(format!(
                    "encryption method {encryption_method}"
                )));
            }
        };

        if self.version >= 3.0 && adler32 != adler32_slice(&decrypted_block) {
            return Err(Error::format("record block checksum mismatch"));
        }

        let decompressed_block = match compression_method {
            0 => {
                if decrypted_block.len() as u64 > self.limits.max_decompressed_block_bytes {
                    return Err(Error::limit("decompressed block is too large"));
                }
                decrypted_block
            }
            1 => lzo_decompress(
                &decrypted_block,
                decompressed_size,
                self.limits.max_decompressed_block_bytes,
            )?,
            2 => zlib_decompress(&decrypted_block, self.limits.max_decompressed_block_bytes)?,
            _ => {
                return Err(Error::unsupported(format!(
                    "compression method {compression_method}"
                )));
            }
        };
        if decompressed_block.len() as u64 > self.limits.max_decompressed_block_bytes {
            return Err(Error::limit("decompressed block is too large"));
        }

        if self.version < 3.0 && adler32 != adler32_slice(&decompressed_block) {
            return Err(Error::format("record block checksum mismatch"));
        }

        Ok(decompressed_block)
    }
}

/// Finds backtick-delimited numeric style markers such as \`12\`.
fn style_markers(text: &[u8]) -> Vec<(usize, usize)> {
    let mut markers = Vec::new();
    let mut index = 0;
    while index < text.len() {
        if text[index] != b'\x60' {
            index += 1;
            continue;
        }
        let start = index;
        index += 1;
        let digits_start = index;
        while index < text.len() && text[index].is_ascii_digit() {
            index += 1;
        }
        if index > digits_start && text.get(index) == Some(&b'\x60') {
            index += 1;
            markers.push((start, index));
        }
    }
    markers
}

fn record_slice_index(position: u64, offset: u64, block_end: u64) -> Result<usize> {
    // A negative Python slice index counts from the end of the block.
    let index = if position < offset {
        (block_end - offset).saturating_sub(offset - position)
    } else {
        position.min(block_end) - offset
    };
    usize::try_from(index).map_err(|_| Error::limit("record offset exceeds the address space"))
}

fn accumulate_key_bytes(mut total: u64, keys: &[(u64, Vec<u8>)], limit: u64) -> Result<u64> {
    for (_, key) in keys {
        total = total
            .checked_add(key.len() as u64)
            .ok_or_else(|| Error::limit("key index is too large"))?;
        if total > limit {
            return Err(Error::limit("key index is too large"));
        }
    }
    Ok(total)
}
