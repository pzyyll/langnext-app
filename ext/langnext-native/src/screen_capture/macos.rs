//! macOS screen capture: one rectangle of the screen, encoded as a PNG.
//!
//! `CGWindowListCreateImage` is deprecated in favour of ScreenCaptureKit, which answers
//! asynchronously through its own stream objects. The one-shot call stays until a capture
//! session can be built on the newer API; it needs the same Screen Recording grant.
#![allow(deprecated)]

use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGDataProvider, CGImage, CGPreflightScreenCaptureAccess, CGWindowImageOption,
    CGWindowListCreateImage, CGWindowListOption,
};

/// Byte budget for one capture, matching the Windows snapshot allowance.
const MAX_CAPTURE_BYTES: usize = 3 * 1024 * 1024;

/// Captures `rect`, in screen points, as an encoded PNG.
///
/// `CGWindowListCreateImage` is deprecated in favour of ScreenCaptureKit, which answers
/// asynchronously through its own stream objects. The one-shot call stays until a capture
/// session can be built on the newer API; it needs the same Screen Recording grant.
///
/// The window server hands 32-bit BGRA with a row stride of its own, so the pixels are packed
/// into the RGB triples every other capture path produces.
#[allow(deprecated)]
pub(super) fn capture_png(x: f64, y: f64, width: f64, height: f64) -> Option<Vec<u8>> {
    if !(width >= 1.0 && height >= 1.0) {
        return None;
    }
    // Without the Screen Recording grant the window server answers a black picture rather
    // than an error, so the capture refuses instead of sending it to OCR.
    if !CGPreflightScreenCaptureAccess() {
        log::warn!("Screen Recording is not allowed for this app.");
        return None;
    }
    let bounds = CGRect {
        origin: CGPoint { x, y },
        size: CGSize { width, height },
    };
    let image = CGWindowListCreateImage(
        bounds,
        CGWindowListOption::OptionOnScreenOnly,
        0,
        CGWindowImageOption::BestResolution,
    )?;

    let pixel_width = CGImage::width(Some(&image)) as u32;
    let pixel_height = CGImage::height(Some(&image)) as u32;
    if pixel_width == 0 || pixel_height == 0 {
        return None;
    }
    let row_bytes = CGImage::bytes_per_row(Some(&image));
    let provider = CGImage::data_provider(Some(&image))?;
    // SAFETY: the provider belongs to the image, which outlives the call.
    let data = CGDataProvider::data(Some(&provider))?;
    let bytes = data.to_vec();

    let rgb = pack_bgra_rows(&bytes, row_bytes, pixel_width, pixel_height)?;

    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, pixel_width, pixel_height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&rgb).ok()?;
    }
    (png.len() <= MAX_CAPTURE_BYTES).then_some(png)
}

/// Packs the window server's 32-bit BGRA rows into the RGB triples the upload takes.
///
/// The row stride comes from the image, not from its width: a Retina snapshot pads rows and
/// a row can carry more bytes than its pixels use.
fn pack_bgra_rows(bytes: &[u8], row_bytes: usize, width: u32, height: u32) -> Option<Vec<u8>> {
    let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
    for row in 0..height as usize {
        let start = row * row_bytes;
        for column in 0..width as usize {
            let offset = start + column * 4;
            let pixel = bytes.get(offset..offset + 4)?;
            rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
        }
    }
    Some(rgb)
}

#[cfg(test)]
mod tests {
    /// One row of `width` BGRA pixels, padded to `row_bytes`.
    fn row(pixels: &[[u8; 4]], row_bytes: usize) -> Vec<u8> {
        let mut bytes: Vec<u8> = pixels.iter().flatten().copied().collect();
        bytes.resize(row_bytes, 0);
        bytes
    }

    #[test]
    fn bgra_rows_become_rgb_in_order() {
        // Two pixels: (B=30, G=20, R=10) and (B=60, G=50, R=40).
        let bytes = row(&[[30, 20, 10, 255], [60, 50, 40, 255]], 8);
        assert_eq!(
            super::pack_bgra_rows(&bytes, 8, 2, 1),
            Some(vec![10, 20, 30, 40, 50, 60])
        );
    }

    #[test]
    fn a_padded_retina_row_keeps_its_pixels_apart() {
        // The second row starts after the padding, not after the two pixels.
        let mut bytes = row(&[[1, 2, 3, 255], [4, 5, 6, 255]], 16);
        bytes.extend(row(&[[7, 8, 9, 255], [10, 11, 12, 255]], 16));
        assert_eq!(
            super::pack_bgra_rows(&bytes, 16, 2, 2),
            Some(vec![3, 2, 1, 6, 5, 4, 9, 8, 7, 12, 11, 10])
        );
    }

    #[test]
    fn a_row_that_ends_short_is_refused() {
        let bytes = row(&[[1, 2, 3, 255], [4, 5, 6, 255]], 8);
        // The image claims a third pixel that the buffer does not carry.
        assert_eq!(super::pack_bgra_rows(&bytes, 8, 3, 1), None);
        // A row stride shorter than one row of pixels runs off the pixels it names.
        assert_eq!(super::pack_bgra_rows(&bytes, 4, 4, 1), None);
    }
}
