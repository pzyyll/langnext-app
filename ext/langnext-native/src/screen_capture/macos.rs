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

    let mut rgb = Vec::with_capacity((pixel_width as usize) * (pixel_height as usize) * 3);
    for row in 0..pixel_height as usize {
        let start = row * row_bytes;
        for column in 0..pixel_width as usize {
            let offset = start + column * 4;
            let pixel = bytes.get(offset..offset + 4)?;
            rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
        }
    }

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
