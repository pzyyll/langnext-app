//! Converts additional dictionary image formats to passive, bounded PNG images.

use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, ImageFormat, Limits, codecs::tiff::TiffDecoder};
use resvg::{tiny_skia, usvg};

use super::{MAX_ASSET_BYTES, MAX_RESOURCE_BYTES};

const MAX_RASTER_SIDE: u32 = 4096;
const MAX_RASTER_PIXELS: u32 = 4 * 1024 * 1024;
const MAX_TIFF_DECODER_BYTES: u64 = 32 * 1024 * 1024;
const MAX_SVG_DEPTH: u32 = 64;
const MAX_SVG_NODES: u32 = 8192;

fn bounded_dimensions(width: u32, height: u32) -> bool {
    (1..=MAX_RASTER_SIDE).contains(&width)
        && (1..=MAX_RASTER_SIDE).contains(&height)
        && width * height <= MAX_RASTER_PIXELS
}

pub(super) fn extra_image_png(key: &str, bytes: &[u8]) -> Option<Vec<u8>> {
    let (_, extension) = key.rsplit_once('.')?;
    let png = if extension.eq_ignore_ascii_case("svg") {
        rasterize_svg(bytes)
    } else if extension.eq_ignore_ascii_case("tif") || extension.eq_ignore_ascii_case("tiff") {
        decode_tiff(bytes)
    } else {
        None
    }?;
    (png.len() as u64 <= MAX_RESOURCE_BYTES).then_some(png)
}

fn rasterize_svg(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() as u64 > MAX_ASSET_BYTES {
        return None;
    }
    let svg = std::str::from_utf8(bytes).ok()?;
    let document = roxmltree::Document::parse_with_options(
        svg,
        roxmltree::ParsingOptions {
            nodes_limit: MAX_SVG_NODES,
            ..roxmltree::ParsingOptions::default()
        },
    )
    .ok()?;
    let tree = usvg::Tree::from_xmltree(
        &document,
        &usvg::Options {
            max_depth: MAX_SVG_DEPTH,
            image_href_resolver: usvg::ImageHrefResolver {
                resolve_data: Box::new(|_, _, _| None),
                resolve_string: Box::new(|_, _| None),
            },
            ..usvg::Options::default()
        },
    )
    .ok()?;
    let size = tree.size().to_int_size();
    if !bounded_dimensions(size.width(), size.height()) {
        return None;
    }
    let mut pixels = tiny_skia::Pixmap::new(size.width(), size.height())?;
    resvg::render(
        &tree,
        tiny_skia::Transform::identity(),
        &mut pixels.as_mut(),
    );
    pixels.encode_png().ok()
}

fn decode_tiff(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = TiffDecoder::new(Cursor::new(bytes)).ok()?;
    let (width, height) = decoder.dimensions();
    if !bounded_dimensions(width, height) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_RASTER_SIDE);
    limits.max_image_height = Some(MAX_RASTER_SIDE);
    limits.max_alloc = Some(MAX_TIFF_DECODER_BYTES);
    decoder.set_limits(limits).ok()?;
    let image = DynamicImage::from_decoder(decoder).ok()?;
    let mut png = Cursor::new(Vec::new());
    image.write_to(&mut png, ImageFormat::Png).ok()?;
    Some(png.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_pixel(image: &[u8], width: u32, height: u32, expected: [u8; 4]) {
        let bitmap = image::load_from_memory_with_format(image, ImageFormat::Png)
            .expect("decoded PNG")
            .to_rgba8();
        assert_eq!(bitmap.dimensions(), (width, height));
        assert_eq!(bitmap.get_pixel(width / 2, height / 2).0, expected);
    }

    #[test]
    fn svg_converts_to_passive_png_with_its_visible_color() {
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32">
          <rect id="shape" width="64" height="32" fill="#126ce4"/>
          <script>document.getElementById('shape').setAttribute('fill', 'red');</script>
        </svg>"##;
        let png = extra_image_png("format.svg", svg).expect("source SVG rasterized");
        check_pixel(&png, 64, 32, [18, 108, 228, 255]);
    }

    #[test]
    fn svg_beyond_the_document_image_limit_is_omitted() {
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="8000">
          <rect width="8000" height="8000"/>
        </svg>"#;
        assert!(extra_image_png("too-large.svg", svg).is_none());
    }

    #[test]
    fn tiff_converts_to_png_with_its_original_pixels() {
        let tiff = include_bytes!("../../tests/fixtures/mdict/inline-tiff.tiff");
        let png = extra_image_png("image.tiff", tiff).expect("source TIFF decoded");
        check_pixel(&png, 48, 24, [222, 75, 34, 255]);
    }
}
