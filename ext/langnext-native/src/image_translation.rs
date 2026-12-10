//! Bounded image import and translated-text composition.
//!
//! One import decodes a still PNG, JPEG, or WebP, normalizes its orientation
//! once, and re-encodes the PNG recognition reads. Composition paints each
//! translated line over its own axis-aligned rectangle and encodes the result in
//! the source format. The source file is never modified, and image bytes, paths,
//! and recognized text never enter a log line.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Cursor;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use cosmic_text::{Attrs, Buffer, FontSystem, Metrics, Shaping, SwashCache, SwashContent};
use image::RgbaImage;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat as CodecFormat, ImageReader, Limits, Rgba};
use nsh_core::prelude::*;

use crate::document_files::{DocumentReadStatus, read_limited_bytes};

/// Largest compressed image this app reads: one still file per run.
pub const IMAGE_INPUT_LIMIT_BYTES: u64 = 10_000_000;

/// Largest decoded pixel count one import may allocate.
pub const IMAGE_MAX_PIXELS: u64 = 16_000_000;

/// Largest single side a decoder may report before the pixel budget is checked.
const MAX_DECODE_SIDE: u32 = 16_384;

/// Hard ceiling for one decoder allocation, in bytes.
const MAX_DECODE_ALLOC: u64 = 96 * 1024 * 1024;

/// Smallest type size a region may be reduced to before composition fails.
const MIN_FONT_SIZE: f32 = 7.0;

/// Largest type size painted into one region, so a tall box stays readable.
const MAX_FONT_SIZE: f32 = 96.0;

/// Line height as a multiple of the type size: tight enough for a menu line.
const LINE_HEIGHT_SCALE: f32 = 1.18;

/// RGB/A distance above which a pixel counts as source text rather than background.
const INK_DISTANCE: u32 = 24;

/// Contrast a painted color needs with the background it replaces.
const MIN_INK_CONTRAST: u32 = 48;

/// JPEG quality for a re-encoded result: high enough to keep glyph edges crisp.
const JPEG_QUALITY: u8 = 92;

const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/// The source container of one imported image; composition encodes the same one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ImageFormat {
    Png,
    Jpeg,
    Webp,
}

/// What one import reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ImageInputStatus {
    /// Decoded; `format`, `width`, `height`, and `png` are set.
    Ok,
    /// No bytes at all.
    Empty,
    /// Over the compressed-byte limit, or over the decoded-pixel budget.
    TooLarge,
    /// Not a PNG, JPEG, or WebP.
    Unsupported,
    /// A WebP whose animation would make the frame ambiguous.
    Animated,
    /// The bytes claim a supported format but do not decode.
    Corrupt,
    /// Anything else, such as an encoder failure.
    Failed,
}

/// One validated image, oriented as displayed, plus the working PNG for OCR.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ImageInputResult {
    pub status: ImageInputStatus,
    pub format: Option<ImageFormat>,
    /// Width as displayed, after the EXIF orientation is applied.
    pub width: Option<u32>,
    /// Height as displayed, after the EXIF orientation is applied.
    pub height: Option<u32>,
    /// The oriented image re-encoded as PNG for recognition.
    pub png: Option<Vec<u8>>,
}

/// One translated line placed in the oriented image.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ComposeRegion {
    /// The recognition region id the text belongs to.
    pub id: String,
    /// The translated line, painted as given.
    pub text: String,
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

/// One composition: the untouched source bytes and every translated region.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ComposeRequest {
    pub bytes: Vec<u8>,
    pub regions: Vec<ComposeRegion>,
}

/// What one composition reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ComposeStatus {
    Ok,
    /// The source did not decode, or a region is missing or out of bounds.
    InvalidInput,
    /// The source is not a format composition can encode again.
    Unsupported,
    /// A region cannot hold its translation legibly at the smallest type size.
    Unfittable,
    /// Encoding the result failed.
    Failed,
}

/// The encoded comparison image.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ComposeResult {
    pub status: ComposeStatus,
    /// The encoded image in the source format; absent unless `status` is `Ok`.
    pub bytes: Option<Vec<u8>>,
    pub width: u32,
    pub height: u32,
}

/// Native image import and translated-text composition.
#[module]
pub struct ImageTranslationNative;

#[module]
impl ImageTranslationNative {
    /// Reads one local image up to `limit` bytes, or a status when it cannot.
    pub fn read_file(path: String, limit: u64) -> ImageFileReadResult {
        read_image_file(Path::new(&path), limit)
    }

    /// Decodes one still PNG, JPEG, or WebP up to `limit` bytes and returns its working PNG.
    pub fn analyze(bytes: Vec<u8>, limit: u64) -> ImageInputResult {
        analyze_image(&bytes, limit)
    }

    /// Paints `request.regions` over the source image and encodes the result in its format.
    pub fn compose(request: ComposeRequest) -> ComposeResult {
        compose_image(&request)
    }
}

/// What one bounded local read reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ImageFileReadStatus {
    Read,
    Empty,
    TooLarge,
    /// Not a PNG, JPEG, or WebP by its name.
    Unsupported,
    Directory,
    Failed,
}

/// One local image's bytes, or why they were not read.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ImageFileReadResult {
    pub status: ImageFileReadStatus,
    pub bytes: Option<Vec<u8>>,
    /// The file name alone; a dropped directory never reports its path.
    pub name: Option<String>,
}

fn no_input(status: ImageInputStatus) -> ImageInputResult {
    ImageInputResult {
        status,
        format: None,
        width: None,
        height: None,
        png: None,
    }
}

fn failed_image_read() -> ImageFileReadResult {
    ImageFileReadResult {
        status: ImageFileReadStatus::Failed,
        bytes: None,
        name: None,
    }
}

fn named_image_read(status: ImageFileReadStatus, name: String) -> ImageFileReadResult {
    ImageFileReadResult {
        status,
        bytes: None,
        name: Some(name),
    }
}

fn image_extension(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
}

/// Reads one local PNG, JPEG, or WebP. The result names the file, never its folder.
pub fn read_image_file(path: &Path, limit: u64) -> ImageFileReadResult {
    if path.as_os_str().is_empty() {
        return failed_image_read();
    }
    let Some(name) = path
        .file_name()
        .and_then(|value| value.to_str())
        .map(str::to_owned)
    else {
        return failed_image_read();
    };
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(_) => {
            log::warn!("Could not read the image.");
            return failed_image_read();
        }
    };
    if meta.is_dir() {
        return named_image_read(ImageFileReadStatus::Directory, name);
    }
    if !image_extension(&name) || !meta.is_file() {
        return named_image_read(ImageFileReadStatus::Unsupported, name);
    }
    if meta.len() == 0 {
        return named_image_read(ImageFileReadStatus::Empty, name);
    }
    if meta.len() > limit {
        return named_image_read(ImageFileReadStatus::TooLarge, name);
    }
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => {
            log::warn!("Could not read the image.");
            return failed_image_read();
        }
    };
    match read_limited_bytes(&mut file, limit) {
        Ok(bytes) => ImageFileReadResult {
            status: ImageFileReadStatus::Read,
            bytes: Some(bytes),
            name: Some(name),
        },
        Err(status) => named_image_read(
            match status {
                DocumentReadStatus::Empty => ImageFileReadStatus::Empty,
                DocumentReadStatus::TooLarge => ImageFileReadStatus::TooLarge,
                DocumentReadStatus::Unsupported => ImageFileReadStatus::Unsupported,
                DocumentReadStatus::Directory => ImageFileReadStatus::Directory,
                DocumentReadStatus::Failed => ImageFileReadStatus::Failed,
                DocumentReadStatus::Read => ImageFileReadStatus::Read,
            },
            name,
        ),
    }
}

/// Sniffs the container from magic bytes: a name or media type never decides.
pub fn sniff_format(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.len() >= PNG_SIGNATURE.len() && bytes[..PNG_SIGNATURE.len()] == PNG_SIGNATURE {
        return Some(ImageFormat::Png);
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return Some(ImageFormat::Jpeg);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(ImageFormat::Webp);
    }
    None
}

/// Whether a WebP container declares an animation, whose frame would be ambiguous.
pub fn webp_is_animated(bytes: &[u8]) -> bool {
    if sniff_format(bytes) != Some(ImageFormat::Webp) {
        return false;
    }
    let mut offset = 12_usize;
    while offset + 8 <= bytes.len() {
        let chunk = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        if chunk == b"ANIM" {
            return true;
        }
        if chunk == b"VP8X" && offset + 9 <= bytes.len() && bytes[offset + 8] & 0x02 != 0 {
            return true;
        }
        let advance = match size.checked_add(8 + (size & 1)) {
            Some(advance) => advance,
            None => return false,
        };
        match offset.checked_add(advance) {
            Some(next) if next > offset => offset = next,
            _ => return false,
        }
    }
    false
}

fn codec_format(format: ImageFormat) -> CodecFormat {
    match format {
        ImageFormat::Png => CodecFormat::Png,
        ImageFormat::Jpeg => CodecFormat::Jpeg,
        ImageFormat::Webp => CodecFormat::WebP,
    }
}

fn pixel_budget(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_DECODE_SIDE
        && height <= MAX_DECODE_SIDE
        && u64::from(width) * u64::from(height) <= IMAGE_MAX_PIXELS
}

fn be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn le_u16(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(2)?)?;
    Some(u32::from(u16::from_le_bytes([slice[0], slice[1]])))
}

fn le_u24(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(3)?)?;
    Some(u32::from(slice[0]) | (u32::from(slice[1]) << 8) | (u32::from(slice[2]) << 16))
}

/// Reads the declared size before any decoder allocates, when the header carries it.
fn declared_dimensions(bytes: &[u8], format: ImageFormat) -> Option<(u32, u32)> {
    match format {
        ImageFormat::Png => {
            if bytes.get(12..16)? != b"IHDR" {
                return None;
            }
            Some((be_u32(bytes, 16)?, be_u32(bytes, 20)?))
        }
        ImageFormat::Jpeg => {
            // Walk the marker segments to the frame header, which carries the size.
            let mut offset = 2_usize;
            while offset + 4 <= bytes.len() {
                if bytes[offset] != 0xff {
                    return None;
                }
                let marker = bytes[offset + 1];
                if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                    offset += 2;
                    continue;
                }
                let length = usize::from(u16::from_be_bytes([
                    *bytes.get(offset + 2)?,
                    *bytes.get(offset + 3)?,
                ]));
                if length < 2 {
                    return None;
                }
                let is_frame = matches!(
                    marker,
                    0xc0 | 0xc1
                        | 0xc2
                        | 0xc3
                        | 0xc5
                        | 0xc6
                        | 0xc7
                        | 0xc9
                        | 0xca
                        | 0xcb
                        | 0xcd
                        | 0xce
                        | 0xcf
                );
                if is_frame {
                    let height = u32::from(u16::from_be_bytes([
                        *bytes.get(offset + 5)?,
                        *bytes.get(offset + 6)?,
                    ]));
                    let width = u32::from(u16::from_be_bytes([
                        *bytes.get(offset + 7)?,
                        *bytes.get(offset + 8)?,
                    ]));
                    return Some((width, height));
                }
                offset = offset.checked_add(2 + length)?;
            }
            None
        }
        ImageFormat::Webp => {
            let mut offset = 12_usize;
            while offset + 8 <= bytes.len() {
                let chunk = &bytes[offset..offset + 4];
                let size = u32::from_le_bytes([
                    bytes[offset + 4],
                    bytes[offset + 5],
                    bytes[offset + 6],
                    bytes[offset + 7],
                ]) as usize;
                let data = offset + 8;
                if chunk == b"VP8X" {
                    let width = le_u24(bytes, data + 4)? + 1;
                    let height = le_u24(bytes, data + 7)? + 1;
                    return Some((width, height));
                }
                if chunk == b"VP8L" && size >= 5 {
                    let bits = bytes.get(data..data + 5)?;
                    let width = 1 + (u32::from(bits[1]) | ((u32::from(bits[2]) & 0x3f) << 8));
                    let height = 1
                        + ((u32::from(bits[2]) >> 6)
                            | (u32::from(bits[3]) << 2)
                            | ((u32::from(bits[4]) & 0x0f) << 10));
                    return Some((width, height));
                }
                if chunk == b"VP8 " && size >= 10 {
                    let width = le_u16(bytes, data + 6)? & 0x3fff;
                    let height = le_u16(bytes, data + 8)? & 0x3fff;
                    return Some((width, height));
                }
                let advance = size.checked_add(8 + (size & 1))?;
                offset = offset.checked_add(advance)?;
            }
            None
        }
    }
}

/// Decodes one image with bounded allocation and returns it oriented as displayed.
fn decode_oriented(bytes: &[u8]) -> Result<(DynamicImage, ImageFormat), ImageInputStatus> {
    let format = sniff_format(bytes).ok_or(ImageInputStatus::Unsupported)?;
    if format == ImageFormat::Webp && webp_is_animated(bytes) {
        return Err(ImageInputStatus::Animated);
    }
    // Bound decoded pixels before a decoder allocates, using the header's own size.
    if let Some((width, height)) = declared_dimensions(bytes, format)
        && !pixel_budget(width, height)
    {
        return Err(ImageInputStatus::TooLarge);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_SIDE);
    limits.max_image_height = Some(MAX_DECODE_SIDE);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);

    let mut reader = ImageReader::new(Cursor::new(bytes));
    reader.set_format(codec_format(format));
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| ImageInputStatus::Corrupt)?;
    let (width, height) = decoder.dimensions();
    if !pixel_budget(width, height) {
        return Err(ImageInputStatus::TooLarge);
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| ImageInputStatus::Corrupt)?;
    image.apply_orientation(orientation);
    Ok((image, format))
}

fn encode_png(image: &DynamicImage) -> Option<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, CodecFormat::Png).ok()?;
    Some(output.into_inner())
}

/// Decodes one still image and returns its working PNG, without writing anything.
pub fn analyze_image(bytes: &[u8], limit: u64) -> ImageInputResult {
    if bytes.is_empty() {
        return no_input(ImageInputStatus::Empty);
    }
    if bytes.len() as u64 > limit {
        return no_input(ImageInputStatus::TooLarge);
    }
    let (image, format) = match decode_oriented(bytes) {
        Ok(decoded) => decoded,
        Err(status) => return no_input(status),
    };
    let png = match encode_png(&image) {
        Some(png) => png,
        None => return no_input(ImageInputStatus::Failed),
    };
    ImageInputResult {
        status: ImageInputStatus::Ok,
        format: Some(format),
        width: Some(image.width()),
        height: Some(image.height()),
        png: Some(png),
    }
}

/// The font system composition shares; loading system fonts happens once.
fn font_system() -> &'static Mutex<FontSystem> {
    static FONTS: OnceLock<Mutex<FontSystem>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut system = FontSystem::new();
        // The crate defaults to families only Linux installs; prefer the UI font
        // this platform actually carries, and let per-glyph fallback cover the rest.
        let preferred = [
            "Microsoft YaHei UI",
            "Microsoft YaHei",
            "Segoe UI",
            "PingFang SC",
            "Helvetica Neue",
            "Noto Sans CJK SC",
            "Source Han Sans SC",
            "Noto Sans",
            "Arial",
            "DejaVu Sans",
        ];
        let installed: Vec<String> = system
            .db()
            .faces()
            .filter_map(|face| face.families.first().map(|(name, _)| name.clone()))
            .collect();
        if let Some(found) = preferred
            .iter()
            .find(|name| installed.iter().any(|face| face.eq_ignore_ascii_case(name)))
        {
            system.db_mut().set_sans_serif_family(*found);
        }
        Mutex::new(system)
    })
}

/// One axis-aligned rectangle in the oriented image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Rect {
    left: u32,
    top: u32,
    width: u32,
    height: u32,
}

impl Rect {
    fn inside(self, image: &RgbaImage) -> bool {
        self.width > 0
            && self.height > 0
            && self.left.saturating_add(self.width) <= image.width()
            && self.top.saturating_add(self.height) <= image.height()
    }

    fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left as i32
            && y >= self.top as i32
            && x < (self.left + self.width) as i32
            && y < (self.top + self.height) as i32
    }
}

/// A color bucket key: 4 bits per RGB channel, so anti-aliasing collects together.
fn bucket_of(pixel: Rgba<u8>) -> u32 {
    ((u32::from(pixel[0]) >> 4) << 8)
        | ((u32::from(pixel[1]) >> 4) << 4)
        | (u32::from(pixel[2]) >> 4)
}

#[derive(Default)]
struct ColorTally {
    count: u64,
    sums: [u64; 4],
}

impl ColorTally {
    fn add(&mut self, pixel: Rgba<u8>) {
        self.count += 1;
        for (sum, channel) in self.sums.iter_mut().zip(pixel.0.iter()) {
            *sum += u64::from(*channel);
        }
    }

    fn average(&self) -> Rgba<u8> {
        let count = self.count.max(1);
        Rgba([
            (self.sums[0] / count) as u8,
            (self.sums[1] / count) as u8,
            (self.sums[2] / count) as u8,
            (self.sums[3] / count) as u8,
        ])
    }
}

fn channel_distance(left: Rgba<u8>, right: Rgba<u8>) -> u32 {
    left.0
        .iter()
        .zip(right.0.iter())
        .map(|(a, b)| u32::from(a.abs_diff(*b)))
        .max()
        .unwrap_or(0)
}

/// The most frequent bucket of `tally`, with its count.
fn dominant(tally: &HashMap<u32, ColorTally>) -> Option<(u32, u64)> {
    tally
        .iter()
        .map(|(bucket, entry)| (*bucket, entry.count))
        .max_by_key(|(_, count)| *count)
}

/// How a region looks: the color under its text and the color of the text itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RegionInk {
    background: Rgba<u8>,
    ink: Rgba<u8>,
    /// Where the source text starts inside the region, when it has visible pixels.
    ink_box: Option<(u32, u32, u32, u32)>,
}

/// Estimates the background and the text color from the region and the ring around it.
fn estimate_region(canvas: &RgbaImage, rect: Rect) -> RegionInk {
    let mut inside: HashMap<u32, ColorTally> = HashMap::new();
    let mut ink_min = (u32::MAX, u32::MAX);
    let mut ink_max = (0_u32, 0_u32);
    for y in rect.top..rect.top + rect.height {
        for x in rect.left..rect.left + rect.width {
            let pixel = *canvas.get_pixel(x, y);
            inside.entry(bucket_of(pixel)).or_default().add(pixel);
        }
    }

    // The background comes from the pixels around the line: a line whose text covers
    // its whole rectangle would otherwise report its own glyph color as background.
    let mut ring: HashMap<u32, ColorTally> = HashMap::new();
    let left = rect.left.saturating_sub(2);
    let top = rect.top.saturating_sub(2);
    let right = (rect.left + rect.width + 2).min(canvas.width());
    let bottom = (rect.top + rect.height + 2).min(canvas.height());
    for y in top..bottom {
        for x in left..right {
            if rect.contains(x as i32, y as i32) {
                continue;
            }
            let pixel = *canvas.get_pixel(x, y);
            ring.entry(bucket_of(pixel)).or_default().add(pixel);
        }
    }
    let mut background =
        dominant(&ring).and_then(|(bucket, _)| ring.get(&bucket).map(ColorTally::average));
    if background.is_none() {
        // A region covering the whole image has no ring; its majority color is the next best.
        background =
            dominant(&inside).and_then(|(bucket, _)| inside.get(&bucket).map(ColorTally::average));
    }
    let background = background.unwrap_or(Rgba([255, 255, 255, 255]));

    let mut ink: Option<(Rgba<u8>, u64)> = None;
    for entry in inside.values() {
        let average = entry.average();
        if channel_distance(average, background) < MIN_INK_CONTRAST {
            continue;
        }
        let better = match ink {
            Some((_, count)) => entry.count > count,
            None => true,
        };
        if better {
            ink = Some((average, entry.count));
        }
    }
    let ink_color = ink.map(|(color, _)| color).unwrap_or_else(|| {
        // No contrast to measure: keep black on a light background and white on dark.
        let luminance = 299 * u32::from(background[0])
            + 587 * u32::from(background[1])
            + 114 * u32::from(background[2]);
        if luminance >= 128_000 {
            Rgba([0, 0, 0, 255])
        } else {
            Rgba([255, 255, 255, 255])
        }
    });

    for y in rect.top..rect.top + rect.height {
        for x in rect.left..rect.left + rect.width {
            if channel_distance(*canvas.get_pixel(x, y), background) > INK_DISTANCE {
                ink_min = (ink_min.0.min(x), ink_min.1.min(y));
                ink_max = (ink_max.0.max(x), ink_max.1.max(y));
            }
        }
    }
    let ink_box = (ink_min.0 <= ink_max.0 && ink_min.1 <= ink_max.1).then(|| {
        (
            ink_min.0 - rect.left,
            ink_min.1 - rect.top,
            ink_max.0 - ink_min.0 + 1,
            ink_max.1 - ink_min.1 + 1,
        )
    });

    RegionInk {
        background,
        ink: ink_color,
        ink_box,
    }
}

/// Shapes `text` at the largest type size that fits the box, wrapping at its width.
fn fit_text(fonts: &mut FontSystem, text: &str, width: f32, height: f32) -> Option<f32> {
    if width < 1.0 || height < 1.0 {
        return None;
    }
    let mut size = (height * 0.94).min(width).min(MAX_FONT_SIZE);
    while size >= MIN_FONT_SIZE {
        let mut buffer = Buffer::new(fonts, Metrics::new(size, size * LINE_HEIGHT_SCALE));
        buffer.set_size(Some(width), None);
        buffer.set_text(text, &Attrs::new(), Shaping::Advanced, None);
        buffer.shape_until_scroll(fonts, false);
        let mut lines = 0_u32;
        let mut widest = 0.0_f32;
        let mut tallest = 0.0_f32;
        for run in buffer.layout_runs() {
            lines += 1;
            widest = widest.max(run.line_w);
            tallest = tallest.max(run.line_top + run.line_height);
        }
        if lines > 0 && widest <= width + 0.5 && tallest <= height + 0.5 {
            return Some(size);
        }
        size = (size * 0.9).floor();
    }
    None
}

fn blend_pixel(canvas: &mut RgbaImage, rect: Rect, x: i32, y: i32, source: Rgba<u8>) {
    if !rect.contains(x, y) {
        return;
    }
    let (x, y) = (x as u32, y as u32);
    let destination = *canvas.get_pixel(x, y);
    let source_alpha = f32::from(source[3]) / 255.0;
    if source_alpha <= 0.0 {
        return;
    }
    let destination_alpha = f32::from(destination[3]) / 255.0;
    let out_alpha = source_alpha + destination_alpha * (1.0 - source_alpha);
    if out_alpha <= 0.0 {
        return;
    }
    let mut out = [0_u8; 4];
    for channel in 0..3 {
        let value = (f32::from(source[channel]) * source_alpha
            + f32::from(destination[channel]) * destination_alpha * (1.0 - source_alpha))
            / out_alpha;
        out[channel] = value.round().clamp(0.0, 255.0) as u8;
    }
    out[3] = (out_alpha * 255.0).round().clamp(0.0, 255.0) as u8;
    canvas.put_pixel(x, y, Rgba(out));
}

/// Paints the shaped block with its top-left at `origin`, clipped to the region.
#[allow(clippy::too_many_arguments)]
fn paint_text(
    fonts: &mut FontSystem,
    swash: &mut SwashCache,
    canvas: &mut RgbaImage,
    rect: Rect,
    text: &str,
    width: f32,
    size: f32,
    origin: (f32, f32),
    ink: Rgba<u8>,
) -> bool {
    let mut buffer = Buffer::new(fonts, Metrics::new(size, size * LINE_HEIGHT_SCALE));
    buffer.set_size(Some(width), None);
    buffer.set_text(text, &Attrs::new(), Shaping::Advanced, None);
    buffer.shape_until_scroll(fonts, false);
    let mut painted = false;
    for run in buffer.layout_runs() {
        for glyph in run.glyphs.iter() {
            let physical = glyph.physical((origin.0, origin.1 + run.line_y), 1.0);
            let Some(image) = swash.get_image(fonts, physical.cache_key).clone() else {
                continue;
            };
            let left = physical.x + image.placement.left;
            let top = physical.y - image.placement.top;
            match image.content {
                SwashContent::Mask => {
                    let mut index = 0_usize;
                    for row in 0..image.placement.height as i32 {
                        for column in 0..image.placement.width as i32 {
                            let coverage = image.data[index];
                            index += 1;
                            if coverage == 0 {
                                continue;
                            }
                            let alpha = ((u32::from(coverage) * u32::from(ink[3])) / 255) as u8;
                            if alpha == 0 {
                                continue;
                            }
                            painted = true;
                            blend_pixel(
                                canvas,
                                rect,
                                left + column,
                                top + row,
                                Rgba([ink[0], ink[1], ink[2], alpha]),
                            );
                        }
                    }
                }
                SwashContent::Color => {
                    let mut index = 0_usize;
                    for row in 0..image.placement.height as i32 {
                        for column in 0..image.placement.width as i32 {
                            let source = Rgba([
                                image.data[index],
                                image.data[index + 1],
                                image.data[index + 2],
                                image.data[index + 3],
                            ]);
                            index += 4;
                            if source[3] == 0 {
                                continue;
                            }
                            painted = true;
                            blend_pixel(canvas, rect, left + column, top + row, source);
                        }
                    }
                }
                SwashContent::SubpixelMask => {}
            }
        }
    }
    painted
}

/// Paints one region over the canvas, or reports that it cannot hold its text.
fn paint_region(
    fonts: &mut FontSystem,
    swash: &mut SwashCache,
    canvas: &mut RgbaImage,
    region: &ComposeRegion,
) -> Result<(), ComposeStatus> {
    let rect = Rect {
        left: region.left,
        top: region.top,
        width: region.width,
        height: region.height,
    };
    if !rect.inside(canvas) {
        return Err(ComposeStatus::InvalidInput);
    }
    let text = region.text.trim();
    if text.is_empty() {
        return Ok(());
    }
    let ink = estimate_region(canvas, rect);

    // The source line's own left edge and vertical center place the translation;
    // when the region leaves no room there, the whole box is used.
    let (start_x, start_y) = match ink.ink_box {
        Some((left, top, _, height)) => (left as f32, top as f32 + height as f32 / 2.0),
        None => (0.0, rect.height as f32 / 2.0),
    };
    let candidates = [start_x.min(rect.width as f32 * 0.4), 0.0];
    let mut chosen = None;
    for offset in candidates {
        let available = rect.width as f32 - offset;
        if let Some(size) = fit_text(fonts, text, available, rect.height as f32) {
            let mut buffer = Buffer::new(fonts, Metrics::new(size, size * LINE_HEIGHT_SCALE));
            buffer.set_size(Some(available), None);
            buffer.set_text(text, &Attrs::new(), Shaping::Advanced, None);
            buffer.shape_until_scroll(fonts, false);
            let tallest = buffer
                .layout_runs()
                .map(|run| run.line_top + run.line_height)
                .fold(0.0_f32, f32::max);
            chosen = Some((offset, size, tallest));
            break;
        }
    }
    let Some((offset, size, tallest)) = chosen else {
        return Err(ComposeStatus::Unfittable);
    };

    // Replace the source text with its own background before painting over it.
    for y in rect.top..rect.top + rect.height {
        for x in rect.left..rect.left + rect.width {
            canvas.put_pixel(x, y, ink.background);
        }
    }

    let top = (start_y - tallest / 2.0).clamp(0.0, (rect.height as f32 - tallest).max(0.0));
    // Glyphs are placed in canvas coordinates; `top` is local to the region.
    let painted = paint_text(
        fonts,
        swash,
        canvas,
        rect,
        text,
        rect.width as f32 - offset,
        size,
        (rect.left as f32 + offset, rect.top as f32 + top),
        ink.ink,
    );
    if painted {
        Ok(())
    } else {
        // A translation no installed font can show is a composition failure too.
        Err(ComposeStatus::Unfittable)
    }
}

fn flatten_alpha(image: &RgbaImage) -> RgbaImage {
    // JPEG has no alpha: composite the masked result over white instead of dropping it.
    let mut flattened = RgbaImage::new(image.width(), image.height());
    for (x, y, pixel) in image.enumerate_pixels() {
        let alpha = f32::from(pixel[3]) / 255.0;
        flattened.put_pixel(
            x,
            y,
            Rgba([
                (f32::from(pixel[0]) * alpha + 255.0 * (1.0 - alpha)).round() as u8,
                (f32::from(pixel[1]) * alpha + 255.0 * (1.0 - alpha)).round() as u8,
                (f32::from(pixel[2]) * alpha + 255.0 * (1.0 - alpha)).round() as u8,
                255,
            ]),
        );
    }
    flattened
}

/// Encodes the canvas in the source format.
fn encode_result(canvas: &RgbaImage, format: ImageFormat) -> Option<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    match format {
        ImageFormat::Png => {
            DynamicImage::ImageRgba8(canvas.clone())
                .write_to(&mut output, CodecFormat::Png)
                .ok()?;
        }
        ImageFormat::Jpeg => {
            let flattened = flatten_alpha(canvas);
            JpegEncoder::new_with_quality(&mut output, JPEG_QUALITY)
                .encode_image(&DynamicImage::ImageRgba8(flattened))
                .ok()?;
        }
        ImageFormat::Webp => {
            WebPEncoder::new_lossless(&mut output)
                .encode(
                    canvas.as_raw(),
                    canvas.width(),
                    canvas.height(),
                    image::ExtendedColorType::Rgba8,
                )
                .ok()?;
        }
    }
    Some(output.into_inner())
}

/// Paints every region over the source image and encodes the comparison.
pub fn compose_image(request: &ComposeRequest) -> ComposeResult {
    let (image, format) = match decode_oriented(&request.bytes) {
        Ok((image, format)) => (image, format),
        Err(ImageInputStatus::Unsupported) => {
            return failed_composition(ComposeStatus::Unsupported, 0, 0);
        }
        Err(_) => return failed_composition(ComposeStatus::InvalidInput, 0, 0),
    };
    let mut canvas = image.to_rgba8();
    let (width, height) = (canvas.width(), canvas.height());
    if request
        .regions
        .iter()
        .all(|region| region.text.trim().is_empty())
    {
        return failed_composition(ComposeStatus::InvalidInput, width, height);
    }

    let mut swash = SwashCache::new();
    let fonts = font_system();
    let result = {
        let mut fonts = match fonts.lock() {
            Ok(fonts) => fonts,
            Err(poisoned) => poisoned.into_inner(),
        };
        request
            .regions
            .iter()
            .try_for_each(|region| paint_region(&mut fonts, &mut swash, &mut canvas, region))
    };
    if let Err(status) = result {
        return failed_composition(status, width, height);
    }

    let Some(bytes) = encode_result(&canvas, format) else {
        return failed_composition(ComposeStatus::Failed, width, height);
    };
    ComposeResult {
        status: ComposeStatus::Ok,
        bytes: Some(bytes),
        width,
        height,
    }
}

fn failed_composition(status: ComposeStatus, width: u32, height: u32) -> ComposeResult {
    ComposeResult {
        status,
        bytes: None,
        width,
        height,
    }
}
