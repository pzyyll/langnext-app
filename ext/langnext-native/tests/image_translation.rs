use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::{DynamicImage, ImageEncoder, ImageFormat as CodecFormat, Rgba, RgbaImage};
use langnext_native::image_translation::{
    ComposeRegion, ComposeRequest, ComposeStatus, ImageFormat, ImageInputStatus, analyze_image,
    compose_image,
};

const LIGHT: [u8; 4] = [244, 244, 246, 255];
const SOURCE_TEXT: [u8; 4] = [24, 24, 28, 255];

fn canvas(width: u32, height: u32) -> RgbaImage {
    RgbaImage::from_pixel(width, height, Rgba(LIGHT))
}

fn fill(image: &mut RgbaImage, left: u32, top: u32, width: u32, height: u32, color: [u8; 4]) {
    for y in top..top + height {
        for x in left..left + width {
            image.put_pixel(x, y, Rgba(color));
        }
    }
}

fn encode(image: &RgbaImage, format: ImageFormat) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    match format {
        ImageFormat::Png => {
            DynamicImage::ImageRgba8(image.clone())
                .write_to(&mut output, CodecFormat::Png)
                .unwrap();
        }
        ImageFormat::Jpeg => {
            JpegEncoder::new_with_quality(&mut output, 95)
                .encode_image(&DynamicImage::ImageRgba8(image.clone()))
                .unwrap();
        }
        ImageFormat::Webp => {
            WebPEncoder::new_lossless(&mut output)
                .encode(
                    image.as_raw(),
                    image.width(),
                    image.height(),
                    image::ExtendedColorType::Rgba8,
                )
                .unwrap();
        }
    }
    output.into_inner()
}

fn decode(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes).unwrap().to_rgba8()
}

fn distance(left: Rgba<u8>, right: Rgba<u8>) -> u32 {
    left.0
        .iter()
        .zip(right.0.iter())
        .map(|(a, b)| u32::from(a.abs_diff(*b)))
        .max()
        .unwrap_or(0)
}

/// The share of a rectangle that is not the canvas background.
fn painted_fraction(image: &RgbaImage, region: &ComposeRegion) -> f64 {
    let mut painted = 0_u64;
    for y in region.top..region.top + region.height {
        for x in region.left..region.left + region.width {
            if distance(*image.get_pixel(x, y), Rgba(LIGHT)) > 40 {
                painted += 1;
            }
        }
    }
    painted as f64 / f64::from(region.width * region.height)
}

fn outside_regions_unchanged(
    source: &RgbaImage,
    result: &RgbaImage,
    regions: &[ComposeRegion],
) -> bool {
    for (x, y, pixel) in source.enumerate_pixels() {
        let covered = regions.iter().any(|region| {
            x >= region.left
                && y >= region.top
                && x < region.left + region.width
                && y < region.top + region.height
        });
        if covered {
            continue;
        }
        if distance(*pixel, *result.get_pixel(x, y)) > 0 {
            return false;
        }
    }
    true
}

fn two_line_source() -> (RgbaImage, Vec<ComposeRegion>) {
    let mut image = canvas(160, 72);
    fill(&mut image, 8, 10, 60, 14, SOURCE_TEXT);
    fill(&mut image, 8, 40, 100, 14, SOURCE_TEXT);
    let regions = vec![
        ComposeRegion {
            id: "0".into(),
            text: "Settings".into(),
            left: 8,
            top: 10,
            width: 60,
            height: 14,
        },
        ComposeRegion {
            id: "1".into(),
            text: "Preferences".into(),
            left: 8,
            top: 40,
            width: 100,
            height: 14,
        },
    ];
    (image, regions)
}

#[test]
fn imports_png_jpeg_and_webp_as_one_oriented_working_png() {
    let source = canvas(40, 24);
    let png = analyze_image(&encode(&source, ImageFormat::Png), 10_000_000);
    assert_eq!(png.status, ImageInputStatus::Ok);
    assert_eq!(png.format, Some(ImageFormat::Png));
    assert_eq!((png.width, png.height), (Some(40), Some(24)));
    assert_eq!(
        &png.png.unwrap()[..8],
        &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    );

    let webp = analyze_image(&encode(&source, ImageFormat::Webp), 10_000_000);
    assert_eq!(webp.status, ImageInputStatus::Ok);
    assert_eq!(webp.format, Some(ImageFormat::Webp));
    assert_eq!((webp.width, webp.height), (Some(40), Some(24)));

    let jpeg = analyze_image(&encode(&source, ImageFormat::Jpeg), 10_000_000);
    assert_eq!(jpeg.status, ImageInputStatus::Ok);
    assert_eq!(jpeg.format, Some(ImageFormat::Jpeg));

    // The working PNG is oriented: a rotated source reports swapped dimensions.
    let portrait = rotated_jpeg(40, 24);
    let oriented = analyze_image(&portrait, 10_000_000);
    assert_eq!(oriented.status, ImageInputStatus::Ok);
    assert_eq!((oriented.width, oriented.height), (Some(24), Some(40)));
    let working = decode(&oriented.png.unwrap());
    assert_eq!(working.dimensions(), (24, 40));
}

/// A JPEG carrying EXIF orientation 6, which displays rotated 90° clockwise.
fn rotated_jpeg(width: u32, height: u32) -> Vec<u8> {
    let source = canvas(width, height);
    let mut output = Cursor::new(Vec::new());
    let mut encoder = JpegEncoder::new_with_quality(&mut output, 95);
    encoder.set_exif_metadata(tiff_orientation(6)).unwrap();
    encoder
        .encode_image(&DynamicImage::ImageRgba8(source))
        .unwrap();
    output.into_inner()
}

fn tiff_orientation(orientation: u16) -> Vec<u8> {
    let mut tiff = Vec::new();
    tiff.extend_from_slice(b"II");
    tiff.extend_from_slice(&42_u16.to_le_bytes());
    tiff.extend_from_slice(&8_u32.to_le_bytes());
    tiff.extend_from_slice(&1_u16.to_le_bytes());
    tiff.extend_from_slice(&0x0112_u16.to_le_bytes());
    tiff.extend_from_slice(&3_u16.to_le_bytes());
    tiff.extend_from_slice(&1_u32.to_le_bytes());
    tiff.extend_from_slice(&orientation.to_le_bytes());
    tiff.extend_from_slice(&0_u16.to_le_bytes());
    tiff.extend_from_slice(&0_u32.to_le_bytes());
    tiff
}

#[test]
fn rejects_empty_oversized_unsupported_animated_and_corrupt_input() {
    assert_eq!(
        analyze_image(&[], 10_000_000).status,
        ImageInputStatus::Empty
    );
    let png = encode(&canvas(8, 8), ImageFormat::Png);
    assert_eq!(analyze_image(&png, 4).status, ImageInputStatus::TooLarge);
    assert_eq!(
        analyze_image(b"<svg/>", 10_000_000).status,
        ImageInputStatus::Unsupported
    );
    assert_eq!(
        analyze_image(&animated_webp(), 10_000_000).status,
        ImageInputStatus::Animated
    );
    // A declared format whose stream does not decode never reaches recognition.
    let mut truncated = png[..40].to_vec();
    truncated[0] = 0x89;
    assert_eq!(
        analyze_image(&truncated, 10_000_000).status,
        ImageInputStatus::Corrupt
    );
    // A PNG header alone is enough to read the size before any allocation.
    assert_eq!(
        analyze_image(&huge_png_header(4200, 4000), 10_000_000).status,
        ImageInputStatus::TooLarge
    );
}

fn animated_webp() -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&26_u32.to_le_bytes());
    bytes.extend_from_slice(b"WEBP");
    bytes.extend_from_slice(b"VP8X");
    bytes.extend_from_slice(&10_u32.to_le_bytes());
    bytes.extend_from_slice(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    bytes.extend_from_slice(b"ANIM");
    bytes.extend_from_slice(&0_u32.to_le_bytes());
    bytes
}

fn huge_png_header(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    let mut header = Vec::new();
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]);
    bytes.extend_from_slice(&(header.len() as u32).to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&header);
    let crc = crc32(&bytes[12..]);
    bytes.extend_from_slice(&crc.to_be_bytes());
    bytes.extend_from_slice(&0_u32.to_be_bytes());
    bytes.extend_from_slice(b"IEND");
    bytes.extend_from_slice(&crc32(b"IEND").to_be_bytes());
    bytes
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            let mask = if crc & 1 == 1 { 0xedb8_8320 } else { 0 };
            crc = (crc >> 1) ^ mask;
        }
    }
    crc ^ 0xffff_ffff
}

#[test]
fn composes_each_translation_into_its_own_region_without_touching_the_rest() {
    let (source, regions) = two_line_source();
    let bytes = encode(&source, ImageFormat::Png);
    let result = compose_image(&ComposeRequest {
        bytes: bytes.clone(),
        regions: regions.clone(),
    });
    assert_eq!(result.status, ComposeStatus::Ok);
    assert_eq!((result.width, result.height), (160, 72));
    let composed = decode(result.bytes.as_ref().unwrap());
    assert_eq!(composed.dimensions(), (160, 72));
    assert!(outside_regions_unchanged(&source, &composed, &regions));
    for region in &regions {
        let painted = painted_fraction(&composed, region);
        assert!(
            painted > 0.02,
            "region {} kept no glyphs: {painted}",
            region.id
        );
        // The solid source bar is gone: glyphs never cover the whole rectangle.
        assert!(
            painted < 0.9,
            "region {} kept the source bar: {painted}",
            region.id
        );
    }
}

#[test]
fn composes_png_jpeg_and_webp_and_keeps_the_source_bytes() {
    let (source, regions) = two_line_source();
    for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::Webp] {
        let bytes = encode(&source, format);
        let untouched = bytes.clone();
        let result = compose_image(&ComposeRequest {
            bytes: bytes.clone(),
            regions: regions.clone(),
        });
        assert_eq!(result.status, ComposeStatus::Ok, "{format:?}");
        let output = result.bytes.unwrap();
        match format {
            ImageFormat::Png => assert_eq!(&output[..4], &[0x89, 0x50, 0x4e, 0x47]),
            ImageFormat::Jpeg => assert_eq!(&output[..3], &[0xff, 0xd8, 0xff]),
            ImageFormat::Webp => {
                assert_eq!(&output[..4], b"RIFF");
                assert_eq!(&output[8..12], b"WEBP");
            }
        }
        let decoded = decode(&output);
        assert_eq!(decoded.dimensions(), (160, 72));
        for region in &regions {
            assert!(painted_fraction(&decoded, region) > 0.02, "{format:?}");
        }
        assert_eq!(bytes, untouched, "the source buffer is never rewritten");
        // Outside the masks only encoding loss may differ; a solid field stays solid.
        let corner = decoded.get_pixel(159, 71);
        assert!(distance(*corner, Rgba(LIGHT)) < 8, "{format:?}");
    }
}

#[test]
fn composes_a_long_chinese_translation_at_a_readable_size() {
    let mut source = canvas(200, 60);
    fill(&mut source, 10, 20, 120, 16, SOURCE_TEXT);
    let region = ComposeRegion {
        id: "0".into(),
        text: "偏好设置与语言选项".into(),
        left: 10,
        top: 20,
        width: 120,
        height: 16,
    };
    let result = compose_image(&ComposeRequest {
        bytes: encode(&source, ImageFormat::Png),
        regions: vec![region.clone()],
    });
    assert_eq!(result.status, ComposeStatus::Ok);
    let composed = decode(result.bytes.as_ref().unwrap());
    assert!(painted_fraction(&composed, &region) > 0.05);
}

#[test]
fn keeps_transparency_outside_the_mask() {
    let mut source = RgbaImage::from_pixel(60, 30, Rgba([0, 0, 0, 0]));
    fill(&mut source, 6, 8, 40, 14, [255, 255, 255, 255]);
    let region = ComposeRegion {
        id: "0".into(),
        text: "Ok".into(),
        left: 6,
        top: 8,
        width: 40,
        height: 14,
    };
    let result = compose_image(&ComposeRequest {
        bytes: encode(&source, ImageFormat::Png),
        regions: vec![region],
    });
    assert_eq!(result.status, ComposeStatus::Ok);
    let composed = decode(result.bytes.as_ref().unwrap());
    assert_eq!(composed.get_pixel(0, 0)[3], 0);
    assert_eq!(composed.get_pixel(59, 29)[3], 0);
}

#[test]
fn reports_a_region_that_cannot_hold_its_translation() {
    let mut source = canvas(80, 40);
    fill(&mut source, 4, 4, 6, 5, SOURCE_TEXT);
    let result = compose_image(&ComposeRequest {
        bytes: encode(&source, ImageFormat::Png),
        regions: vec![ComposeRegion {
            id: "0".into(),
            text: "a translation no tiny box can hold legibly".into(),
            left: 4,
            top: 4,
            width: 6,
            height: 5,
        }],
    });
    assert_eq!(result.status, ComposeStatus::Unfittable);
    assert!(result.bytes.is_none());

    let out_of_bounds = compose_image(&ComposeRequest {
        bytes: encode(&source, ImageFormat::Png),
        regions: vec![ComposeRegion {
            id: "1".into(),
            text: "Outside".into(),
            left: 70,
            top: 30,
            width: 40,
            height: 20,
        }],
    });
    assert_eq!(out_of_bounds.status, ComposeStatus::InvalidInput);
}

#[test]
fn refuses_an_unsupported_source_container() {
    let result = compose_image(&ComposeRequest {
        bytes: b"<svg/>".to_vec(),
        regions: vec![ComposeRegion {
            id: "0".into(),
            text: "x".into(),
            left: 0,
            top: 0,
            width: 4,
            height: 4,
        }],
    });
    assert_eq!(result.status, ComposeStatus::Unsupported);
}

/// Writes a synthetic menu and its translation beside the test binary for a manual look.
/// Byte assertions cannot establish that the painted text is legible.
#[test]
#[ignore = "writes preview images for a manual look at composition quality"]
fn writes_a_menu_comparison_preview() {
    let lines = [
        ("0", "File", 28, 24, 90, 22),
        ("1", "Edit", 28, 62, 90, 22),
        ("2", "Preferences", 28, 100, 160, 22),
        ("3", "View", 28, 138, 90, 22),
    ];
    let blank = RgbaImage::from_pixel(420, 190, Rgba([250, 250, 252, 255]));
    let english: Vec<ComposeRegion> = lines
        .iter()
        .map(|(id, text, left, top, width, height)| ComposeRegion {
            id: (*id).into(),
            text: (*text).into(),
            left: *left,
            top: *top,
            width: *width,
            height: *height,
        })
        .collect();
    let source = compose_image(&ComposeRequest {
        bytes: encode(&blank, ImageFormat::Png),
        regions: english.clone(),
    });
    assert_eq!(source.status, ComposeStatus::Ok);

    let translated = ["文件", "编辑", "偏好设置与语言选项", "查看"];
    let regions: Vec<ComposeRegion> = english
        .iter()
        .zip(translated)
        .map(|(region, text)| ComposeRegion {
            text: text.into(),
            ..region.clone()
        })
        .collect();
    let result = compose_image(&ComposeRequest {
        bytes: source.bytes.clone().unwrap(),
        regions,
    });
    assert_eq!(result.status, ComposeStatus::Ok);

    let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/preview");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("menu-source.png"), source.bytes.unwrap()).unwrap();
    std::fs::write(directory.join("menu-result.png"), result.bytes.unwrap()).unwrap();
}
