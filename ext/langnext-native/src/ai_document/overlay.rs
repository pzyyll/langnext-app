//! PDF inspection, rendering (through PDFium) and page overlay composition.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use pdfium_render::prelude::{PdfRenderConfig, Pdfium};
use skrifa::prelude::{FontRef, MetadataProvider, Size};
use subsetter::{GlyphRemapper, subset};

use super::fonts;
use super::{
    AiDocumentFormat, AiExportResult, AiExtractRequest, AiExtractResult, AiExtractSlice,
    AiExtractStatus, AiInspectResult, AiInspectStatus, AiPageInfo, AiPdfImagePlacement,
    AiPdfOverlayRequest, AiPdfOverlayResult, AiPdfRect, AiPdfRenderResult, AiSourceOpenStatus,
};
use crate::pdfium_runtime;

const MAX_PDF_BYTES: usize = 100_000_000;
const MAX_PDF_CONTENT_BYTES: usize = 20_000_000;
const MAX_RENDER_SIDE: u32 = 20_000;
const MAX_RENDER_PIXELS: u64 = 80_000_000;
const DEFAULT_RENDER_DPI: u32 = 144;

#[derive(Debug)]
pub(crate) struct PdfDocument {
    bytes: Vec<u8>,
}

impl PdfDocument {
    pub(crate) fn open(bytes: &[u8]) -> Result<Self, AiSourceOpenStatus> {
        validate_pdf(bytes).map_err(|_| AiSourceOpenStatus::Invalid)?;
        Ok(Self {
            bytes: bytes.to_vec(),
        })
    }

    pub(crate) fn inspect(&self) -> AiInspectResult {
        let Ok(document) = Document::load_mem(&self.bytes) else {
            return pdf_stale_inspect();
        };
        let mut pages = Vec::new();
        let mut image_count = 0_usize;
        for (number, page_id) in document.get_pages() {
            let Some((width, height)) = page_size(&document, page_id) else {
                continue;
            };
            pages.push(AiPageInfo {
                index: number,
                width,
                height,
            });
            image_count += document
                .get_page_images(page_id)
                .map(|images| images.len())
                .unwrap_or(0);
        }
        let nodes = pdf_nodes(&self.bytes).unwrap_or_default();
        let mut language_sample = String::new();
        for node in &nodes {
            if language_sample.chars().count() >= 1_000 {
                break;
            }
            if !language_sample.is_empty() {
                language_sample.push(' ');
            }
            for ch in node.text.chars() {
                if language_sample.chars().count() >= 1_000 {
                    break;
                }
                language_sample.push(ch);
            }
        }
        AiInspectResult {
            status: AiInspectStatus::Ok,
            format: Some(AiDocumentFormat::Pdf),
            line_count: pages.len() as u32,
            language_sample,
            summary: format!(
                "PDF document with {} pages and {} images.",
                pages.len(),
                image_count
            ),
            outline: Vec::new(),
            protected_spans: Vec::new(),
            parts: Vec::new(),
            sheets: Vec::new(),
            slides: Vec::new(),
            pages,
            images: Vec::new(),
            media_count: image_count as u32,
        }
    }

    pub(crate) fn extract(&self, request: &AiExtractRequest) -> AiExtractResult {
        let Ok(nodes) = pdf_nodes(&self.bytes) else {
            return AiExtractResult {
                status: AiExtractStatus::Failed,
                slices: Vec::new(),
            };
        };
        let page_filter = request
            .part
            .as_deref()
            .and_then(|part| part.strip_prefix("page:"))
            .and_then(|value| value.parse::<u32>().ok());
        let filtered: Vec<&PdfNode> = nodes
            .iter()
            .filter(|node| page_filter.is_none_or(|page| node.page == page))
            .collect();
        let total = filtered.len();
        if total == 0 {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        }
        let requested = request.block_range.unwrap_or(super::AiLineRange {
            start: 1,
            end: total.min(200) as u32,
        });
        if requested.start == 0
            || requested.end < requested.start
            || requested.start as usize > total
            || (requested.end - requested.start + 1) as usize > 2_000
        {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        }
        let requested_end = (requested.end as usize).min(total);
        let end = requested_end.min(requested.start as usize + 199);
        let mut slices = Vec::new();
        for index in (requested.start as usize)..=end {
            let node = filtered[index - 1];
            slices.push(AiExtractSlice {
                node_id: node.node_id.clone(),
                text: node.text.clone(),
                line_start: node.page,
                line_end: node.page,
                has_more: end < total,
                next_line: (end < total).then_some(end as u32 + 1),
                next_line_offset: None,
                part: Some(format!("page:{}", node.page)),
                kind: Some(node.kind.clone()),
                cell: None,
                has_formula: None,
                shared_string_index: None,
                font_size: node.font_size,
                width: Some(node.bbox[2]),
                height: Some(node.bbox[3]),
                page: Some(node.page),
                bbox: Some(node.bbox.clone()),
                color: node.color.clone(),
                image_id: node.image_id.clone(),
            });
        }
        AiExtractResult {
            status: AiExtractStatus::Ok,
            slices,
        }
    }

    pub(crate) fn export_output(&self, format: AiDocumentFormat, bytes: &[u8]) -> AiExportResult {
        if format != AiDocumentFormat::Pdf {
            return pdf_export_error("The output format does not match the source.");
        }
        match validate_pdf(bytes) {
            Ok(()) => AiExportResult {
                ok: true,
                byte_length: Some(bytes.len() as u64),
                bytes: Some(bytes.to_vec()),
                error: None,
            },
            Err(error) => pdf_export_error(&error),
        }
    }

    pub(crate) fn render_page(
        &self,
        page: u32,
        crop: Option<AiPdfRect>,
        dpi: u32,
    ) -> AiPdfRenderResult {
        render_pdf_bytes(&self.bytes, page, crop, dpi)
    }
}

fn pdf_export_error(message: &str) -> AiExportResult {
    AiExportResult {
        ok: false,
        bytes: None,
        byte_length: None,
        error: Some(message.to_owned()),
    }
}

fn pdf_stale_inspect() -> AiInspectResult {
    AiInspectResult {
        status: AiInspectStatus::Stale,
        format: None,
        line_count: 0,
        language_sample: String::new(),
        summary: String::new(),
        outline: Vec::new(),
        protected_spans: Vec::new(),
        parts: Vec::new(),
        sheets: Vec::new(),
        slides: Vec::new(),
        pages: Vec::new(),
        images: Vec::new(),
        media_count: 0,
    }
}

pub(crate) fn render_error(message: &str) -> AiPdfRenderResult {
    AiPdfRenderResult {
        ok: false,
        width: 0,
        height: 0,
        png: None,
        error: Some(message.to_owned()),
    }
}

#[derive(Debug)]
struct PdfNode {
    node_id: String,
    page: u32,
    kind: String,
    text: String,
    bbox: Vec<f64>,
    font_size: Option<f64>,
    color: Option<String>,
    image_id: Option<String>,
}

fn number(object: &Object) -> Option<f64> {
    match object {
        Object::Integer(value) => Some(*value as f64),
        Object::Real(value) => Some(f64::from(*value)),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy)]
struct PageGeometry {
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
}

/// Public page coordinates are points from the page's bottom-left corner.
fn page_geometry(document: &Document, page_id: ObjectId) -> Option<PageGeometry> {
    let dict = document.get_object(page_id).ok()?.as_dict().ok()?;
    let media = dict.get(b"MediaBox").ok()?;
    let media = match media {
        Object::Array(values) => values,
        Object::Reference(id) => document.get_object(*id).ok()?.as_array().ok()?,
        _ => return None,
    };
    if media.len() != 4 {
        return None;
    }
    let x0 = number(&media[0])?;
    let y0 = number(&media[1])?;
    let x1 = number(&media[2])?;
    let y1 = number(&media[3])?;
    let left = x0.min(x1);
    let bottom = y0.min(y1);
    let width = (x1 - x0).abs();
    let height = (y1 - y0).abs();
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(PageGeometry {
        origin_x: left,
        origin_y: bottom,
        width,
        height,
    })
}

fn page_size(document: &Document, page_id: ObjectId) -> Option<(f64, f64)> {
    page_geometry(document, page_id).map(|geometry| (geometry.width, geometry.height))
}

pub(crate) fn validate_pdf(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_PDF_BYTES {
        return Err("The PDF has an unsupported size.".to_owned());
    }
    let document = Document::load_mem(bytes).map_err(|_| "The PDF cannot be parsed.".to_owned())?;
    let pages = document.get_pages();
    if pages.is_empty() {
        return Err("The PDF has no pages.".to_owned());
    }
    for page_id in pages.values() {
        let page = document
            .get_object(*page_id)
            .map_err(|_| "The PDF page reference is invalid.".to_owned())?
            .as_dict()
            .map_err(|_| "The PDF page reference is invalid.".to_owned())?;
        if page.get(b"Type").and_then(|object| object.as_name()).ok() != Some(b"Page") {
            return Err("The PDF page reference is invalid.".to_owned());
        }
        if page_size(&document, *page_id).is_none() {
            return Err("The PDF page has no valid media box.".to_owned());
        }
        let fonts = document
            .get_page_fonts(*page_id)
            .map_err(|_| "The PDF page has invalid font resources.".to_owned())?;
        for (_, font) in fonts {
            let _ = font;
        }
        let resources = page.get(b"Resources");
        let resources_dict = match resources {
            Ok(Object::Dictionary(dict)) => Some(dict.clone()),
            Ok(Object::Reference(id)) => document
                .get_object(*id)
                .ok()
                .and_then(|object| object.as_dict().ok())
                .cloned(),
            _ => None,
        };
        if let Some(resources) = resources_dict
            && let Ok(Object::Dictionary(font_dict)) = resources.get(b"Font")
        {
            for value in font_dict.iter().map(|(_, value)| value) {
                if let Object::Reference(id) = value
                    && !document.objects.contains_key(id)
                {
                    return Err("The PDF references a missing font.".to_owned());
                }
            }
        }
        let _content = document
            .get_page_content_with_limit(*page_id, MAX_PDF_CONTENT_BYTES)
            .map_err(|_| "The PDF page content cannot be read.".to_owned())?;
    }
    Ok(())
}

fn pdfium_text_nodes(pdfium: &Pdfium, bytes: Vec<u8>) -> Result<Vec<PdfNode>, String> {
    let layout = Document::load_mem(&bytes).map_err(|_| "The PDF cannot be parsed.".to_owned())?;
    let document = pdfium
        .load_pdf_from_byte_vec(bytes, None)
        .map_err(|_| "The PDF could not be opened by PDFium.".to_owned())?;
    let page_count = document.pages().len();
    let mut nodes = Vec::new();
    for page_index in 0..page_count {
        let page_number = (page_index + 1) as u32;
        let page_id = *layout
            .get_pages()
            .get(&page_number)
            .ok_or_else(|| "The requested page is out of range.".to_owned())?;
        let geometry = page_geometry(&layout, page_id)
            .ok_or_else(|| "The PDF page has no valid media box.".to_owned())?;
        let pdf_page = document
            .pages()
            .get(page_index)
            .map_err(|_| "The requested page is out of range.".to_owned())?;
        let text = pdf_page
            .text()
            .map_err(|_| "The PDF text could not be read by PDFium.".to_owned())?;
        let metrics: Vec<PdfGlyphMetric> = text
            .chars()
            .iter()
            .filter_map(|character| {
                let tight = character.tight_bounds().ok()?;
                let color = character.fill_color().ok().map(|color| {
                    format!(
                        "#{:02x}{:02x}{:02x}",
                        color.red(),
                        color.green(),
                        color.blue()
                    )
                });
                let left = f64::from(tight.left().value) - geometry.origin_x;
                let bottom = f64::from(tight.bottom().value) - geometry.origin_y;
                let right = f64::from(tight.right().value) - geometry.origin_x;
                let top = f64::from(tight.top().value) - geometry.origin_y;
                Some(PdfGlyphMetric {
                    center_x: (left + right) / 2.0,
                    center_y: (bottom + top) / 2.0,
                    tight: [left, bottom, right, top],
                    font_size: Some(f64::from(character.scaled_font_size().value)),
                    color,
                })
            })
            .collect();
        let segments = text.segments();
        let mut text_index = 0_u32;
        for segment in segments.iter() {
            let content = segment.text();
            if content.trim().is_empty() {
                continue;
            }
            let bounds = segment.bounds();
            let segment_left = f64::from(bounds.left().value) - geometry.origin_x;
            let segment_bottom = f64::from(bounds.bottom().value) - geometry.origin_y;
            let segment_right = f64::from(bounds.right().value) - geometry.origin_x;
            let segment_top = f64::from(bounds.top().value) - geometry.origin_y;
            let mut union: Option<[f64; 4]> = None;
            let mut font_size = None;
            let mut color = None;
            for metric in &metrics {
                let center_x = metric.center_x;
                let center_y = metric.center_y;
                if center_x + 0.5 >= segment_left
                    && center_x - 0.5 <= segment_right
                    && center_y + 0.5 >= segment_bottom
                    && center_y - 0.5 <= segment_top
                {
                    union = Some(match union {
                        Some([left, bottom, right, top]) => [
                            left.min(metric.tight[0]),
                            bottom.min(metric.tight[1]),
                            right.max(metric.tight[2]),
                            top.max(metric.tight[3]),
                        ],
                        None => metric.tight,
                    });
                    if font_size.is_none() {
                        font_size = metric.font_size;
                        color = metric.color.clone();
                    }
                }
            }
            let [left, bottom, right, top] =
                union.unwrap_or([segment_left, segment_bottom, segment_right, segment_top]);
            text_index += 1;
            nodes.push(PdfNode {
                node_id: format!("pdf:page{}:text{}", page_number, text_index),
                page: page_number,
                kind: "pdf-text".to_owned(),
                text: content,
                bbox: vec![left, bottom, right - left, top - bottom],
                font_size,
                color,
                image_id: None,
            });
        }
    }
    Ok(nodes)
}

struct PdfGlyphMetric {
    center_x: f64,
    center_y: f64,
    tight: [f64; 4],
    font_size: Option<f64>,
    color: Option<String>,
}

fn pdf_image_nodes(bytes: &[u8]) -> Result<Vec<PdfNode>, String> {
    let document = Document::load_mem(bytes).map_err(|_| "The PDF cannot be parsed.".to_owned())?;
    let mut nodes = Vec::new();
    for (page_number, page_id) in document.get_pages() {
        let (origin_x, origin_y) = page_geometry(&document, page_id)
            .map(|geometry| (geometry.origin_x, geometry.origin_y))
            .unwrap_or((0.0, 0.0));
        let content_bytes = document
            .get_page_content_with_limit(page_id, MAX_PDF_CONTENT_BYTES)
            .map_err(|_| "The PDF page content cannot be read.".to_owned())?;
        let Ok(content) = Content::decode(&content_bytes) else {
            continue;
        };
        let mut ctm = [1.0_f64, 0.0, 0.0, 1.0, 0.0, 0.0];
        let mut ctm_stack: Vec<[f64; 6]> = Vec::new();
        let mut image_index = 0_u32;
        for operation in content.operations {
            match operation.operator.as_str() {
                "q" => ctm_stack.push(ctm),
                "Q" => {
                    if let Some(previous) = ctm_stack.pop() {
                        ctm = previous;
                    }
                }
                "cm" => {
                    if operation.operands.len() >= 6 {
                        let Some(values) = operation
                            .operands
                            .iter()
                            .take(6)
                            .map(number)
                            .collect::<Option<Vec<f64>>>()
                        else {
                            continue;
                        };
                        let [a, b, c, d, e, f] = [
                            values[0], values[1], values[2], values[3], values[4], values[5],
                        ];
                        let [ca, cb, cc, cd, ce, cf] = ctm;
                        ctm = [
                            ca * a + cb * c,
                            ca * b + cb * d,
                            cc * a + cd * c,
                            cc * b + cd * d,
                            ce * a + cf * c + e,
                            ce * b + cf * d + f,
                        ];
                    }
                }
                "Do" => {
                    let Some(Object::Name(name)) = operation.operands.first() else {
                        continue;
                    };
                    let name = String::from_utf8_lossy(name).into_owned();
                    image_index += 1;
                    nodes.push(PdfNode {
                        node_id: format!("pdf:page{}:image{}", page_number, image_index),
                        page: page_number,
                        kind: "pdf-image".to_owned(),
                        text: String::new(),
                        bbox: vec![
                            ctm[4] - origin_x,
                            ctm[5] - origin_y,
                            ctm[0].abs(),
                            ctm[3].abs(),
                        ],
                        font_size: None,
                        color: None,
                        image_id: Some(format!("page{}:{}", page_number, name)),
                    });
                }
                _ => {}
            }
        }
    }
    Ok(nodes)
}

fn pdf_nodes(bytes: &[u8]) -> Result<Vec<PdfNode>, String> {
    let library_dir = installed_pdfium_library_dir()?;
    let mut nodes = extract_pdf_nodes_with_library(bytes, &library_dir)?;
    nodes.extend(pdf_image_nodes(bytes)?);
    Ok(nodes)
}

fn installed_pdfium_library_dir() -> Result<PathBuf, String> {
    let Some(root) = pdfium_runtime::installed_root() else {
        return Err("The PDF rendering runtime is not installed.".to_owned());
    };
    let Some(spec) = pdfium_runtime::pinned_release() else {
        return Err("PDF rendering is not supported on this platform.".to_owned());
    };
    if !pdfium_runtime::installer::ready(&root, &spec) {
        return Err("The PDF rendering runtime is not installed.".to_owned());
    }
    Ok(pdfium_runtime::installer::revision_dir(&root, &spec))
}

// ---------------------------------------------------------------------------
// PDFium worker

struct RenderJob {
    bytes: Vec<u8>,
    page: u32,
    crop: Option<AiPdfRect>,
    dpi: u32,
    reply: Sender<AiPdfRenderResult>,
}

enum PdfiumJob {
    Render(RenderJob),
    Extract {
        bytes: Vec<u8>,
        reply: Sender<Result<Vec<PdfNode>, String>>,
    },
}

struct PdfiumWorker {
    library_dir: PathBuf,
    sender: Sender<PdfiumJob>,
}

static WORKER: OnceLock<Mutex<Option<PdfiumWorker>>> = OnceLock::new();

fn worker_slot() -> &'static Mutex<Option<PdfiumWorker>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

fn worker(library_dir: &std::path::Path) -> Result<Sender<PdfiumJob>, String> {
    let mut guard = worker_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = guard.as_ref() {
        if existing.library_dir == library_dir {
            return Ok(existing.sender.clone());
        }
        return Err("PDFium is already bound to another runtime revision.".to_owned());
    }
    let library_file = pdfium_platform_name(library_dir);
    let bindings = Pdfium::bind_to_library(&library_file)
        .map_err(|error| format!("PDFium could not be loaded: {error}"))?;
    let pdfium = Pdfium::new(bindings);
    let (sender, receiver) = mpsc::channel::<PdfiumJob>();
    std::thread::Builder::new()
        .name("pdfium-render".to_owned())
        .spawn(move || {
            for job in receiver {
                match job {
                    PdfiumJob::Render(job) => {
                        let result =
                            run_render_job(&pdfium, job.bytes, job.page, job.crop, job.dpi);
                        let _ = job.reply.send(result);
                    }
                    PdfiumJob::Extract { bytes, reply } => {
                        let result = run_extract_job(&pdfium, bytes);
                        let _ = reply.send(result);
                    }
                }
            }
        })
        .map_err(|error| format!("The PDFium worker could not start: {error}"))?;
    *guard = Some(PdfiumWorker {
        library_dir: library_dir.to_path_buf(),
        sender: sender.clone(),
    });
    Ok(sender)
}

fn pdfium_platform_name(library_dir: &std::path::Path) -> PathBuf {
    library_dir.join(Pdfium::pdfium_platform_library_name())
}

fn run_render_job(
    pdfium: &Pdfium,
    bytes: Vec<u8>,
    page: u32,
    crop: Option<AiPdfRect>,
    dpi: u32,
) -> AiPdfRenderResult {
    if page == 0 {
        return render_error("The page number must be at least 1.");
    }
    let dpi = if dpi == 0 { DEFAULT_RENDER_DPI } else { dpi };
    if dpi > 1_200 {
        return render_error("The requested DPI is too high.");
    }
    let document = match pdfium.load_pdf_from_byte_vec(bytes, None) {
        Ok(document) => document,
        Err(_) => return render_error("The PDF could not be opened by PDFium."),
    };
    let page_count = document.pages().len() as usize;
    if page_count == 0 || page as usize > page_count {
        return render_error("The requested page is out of range.");
    }
    let Ok(pdf_page) = document.pages().get((page - 1) as i32) else {
        return render_error("The requested page is out of range.");
    };
    let page_width_pt = pdf_page.width().value;
    let page_height_pt = pdf_page.height().value;
    if page_width_pt <= 0.0 || page_height_pt <= 0.0 {
        return render_error("The PDF page has invalid dimensions.");
    }
    let scale = dpi as f32 / 72.0;
    let region = match crop {
        Some(crop) => {
            if crop.x < 0.0
                || crop.y < 0.0
                || crop.width <= 0.0
                || crop.height <= 0.0
                || crop.x + crop.width > f64::from(page_width_pt) + 0.01
                || crop.y + crop.height > f64::from(page_height_pt) + 0.01
            {
                return render_error("The crop rectangle is outside the page.");
            }
            crop
        }
        None => AiPdfRect {
            x: 0.0,
            y: 0.0,
            width: f64::from(page_width_pt),
            height: f64::from(page_height_pt),
        },
    };
    let width_px = (region.width * scale as f64).round() as u32;
    let height_px = (region.height * scale as f64).round() as u32;
    if width_px == 0
        || height_px == 0
        || width_px > MAX_RENDER_SIDE
        || height_px > MAX_RENDER_SIDE
        || u64::from(width_px) * u64::from(height_px) > MAX_RENDER_PIXELS
    {
        return render_error("The requested render size is too large.");
    }
    let left_px = (region.x * scale as f64) * scale as f64 * 0.0;
    let _ = left_px;
    let scale_pt = scale as f64;
    let left = region.x * scale_pt;
    let top = (f64::from(page_height_pt) - (region.y + region.height)) * scale_pt;
    let config = match PdfRenderConfig::new()
        .set_fixed_size(width_px as i32, height_px as i32)
        .clip(0, 0, width_px as i32, height_px as i32)
        .reset_matrix(pdfium_render::prelude::PdfMatrix::new(
            scale,
            0.0,
            0.0,
            scale,
            -left as f32,
            -top as f32,
        )) {
        Ok(config) => config,
        Err(_) => return render_error("PDFium rejected the render transform."),
    };
    let bitmap = match pdf_page.render_with_config(&config) {
        Ok(bitmap) => bitmap,
        Err(_) => return render_error("PDFium could not render the page."),
    };
    let image = match bitmap.as_image() {
        Ok(image) => image,
        Err(_) => return render_error("The rendered bitmap could not be read."),
    };
    let mut png = Vec::new();
    let mut cursor = Cursor::new(&mut png);
    if image
        .write_to(&mut cursor, image::ImageFormat::Png)
        .is_err()
    {
        return render_error("The rendered bitmap could not be encoded.");
    }
    AiPdfRenderResult {
        ok: true,
        width: image.width(),
        height: image.height(),
        png: Some(png),
        error: None,
    }
}

fn run_extract_job(pdfium: &Pdfium, bytes: Vec<u8>) -> Result<Vec<PdfNode>, String> {
    let mut nodes = pdfium_text_nodes(pdfium, bytes.clone())?;
    nodes.extend(pdf_image_nodes(&bytes)?);
    Ok(nodes)
}

pub(crate) fn render_pdf_bytes(
    bytes: &[u8],
    page: u32,
    crop: Option<AiPdfRect>,
    dpi: u32,
) -> AiPdfRenderResult {
    if page == 0 {
        return render_error("The page number must be at least 1.");
    }
    if dpi > 1_200 {
        return render_error("The requested DPI is too high.");
    }
    if let Some(crop) = crop
        && (!crop.x.is_finite()
            || !crop.y.is_finite()
            || !crop.width.is_finite()
            || !crop.height.is_finite()
            || crop.x < 0.0
            || crop.y < 0.0
            || crop.width <= 0.0
            || crop.height <= 0.0)
    {
        return render_error("The crop rectangle is invalid.");
    }
    let Some(root) = pdfium_runtime::installed_root() else {
        return render_error("The PDF rendering runtime is not installed.");
    };
    let Some(spec) = pdfium_runtime::pinned_release() else {
        return render_error("PDF rendering is not supported on this platform.");
    };
    if !pdfium_runtime::installer::ready(&root, &spec) {
        return render_error("The PDF rendering runtime is not installed.");
    }
    let library_dir = pdfium_runtime::installer::revision_dir(&root, &spec);
    render_pdf_bytes_with_library(bytes, page, crop, dpi, &library_dir)
}

/// Renders with a specific installed library directory; used by tests and the default runtime.
pub fn render_pdf_bytes_with_library(
    bytes: &[u8],
    page: u32,
    crop: Option<AiPdfRect>,
    dpi: u32,
    library_dir: &std::path::Path,
) -> AiPdfRenderResult {
    let sender = match worker(library_dir) {
        Ok(sender) => sender,
        Err(message) => return render_error(&message),
    };
    let (reply, receiver) = mpsc::channel();
    if sender
        .send(PdfiumJob::Render(RenderJob {
            bytes: bytes.to_vec(),
            page,
            crop,
            dpi,
            reply,
        }))
        .is_err()
    {
        return render_error("The PDFium worker is unavailable.");
    }
    match receiver.recv() {
        Ok(result) => result,
        Err(_) => render_error("The PDFium worker did not respond."),
    }
}

fn extract_pdf_nodes_with_library(
    bytes: &[u8],
    library_dir: &std::path::Path,
) -> Result<Vec<PdfNode>, String> {
    let sender = worker(library_dir)?;
    let (reply, receiver) = mpsc::channel();
    if sender
        .send(PdfiumJob::Extract {
            bytes: bytes.to_vec(),
            reply,
        })
        .is_err()
    {
        return Err("The PDFium worker is unavailable.".to_owned());
    }
    match receiver.recv() {
        Ok(result) => result,
        Err(_) => Err("The PDFium worker did not respond.".to_owned()),
    }
}

// ---------------------------------------------------------------------------
// Overlay composition

fn parse_hex_color(value: &str, fallback: (f64, f64, f64)) -> (f64, f64, f64) {
    let trimmed = value.trim().trim_start_matches('#');
    if trimmed.len() == 6
        && let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&trimmed[0..2], 16),
            u8::from_str_radix(&trimmed[2..4], 16),
            u8::from_str_radix(&trimmed[4..6], 16),
        )
    {
        return (
            f64::from(r) / 255.0,
            f64::from(g) / 255.0,
            f64::from(b) / 255.0,
        );
    }
    fallback
}

fn overlay_error(message: &str, width: f64, height: f64) -> AiPdfOverlayResult {
    AiPdfOverlayResult {
        ok: false,
        bytes: None,
        page_width: width,
        page_height: height,
        applied_redactions: 0,
        placed_texts: 0,
        placed_images: 0,
        warnings: Vec::new(),
        error: Some(message.to_owned()),
    }
}

pub(crate) fn overlay_pdf(base: &[u8], request: &AiPdfOverlayRequest) -> AiPdfOverlayResult {
    if let Err(error) = validate_pdf(base) {
        return overlay_error(&error, 0.0, 0.0);
    }
    let Ok(mut document) = Document::load_mem(base) else {
        return overlay_error("The PDF cannot be parsed.", 0.0, 0.0);
    };
    let pages = document.get_pages();
    let Some(page_id) = pages.get(&request.page).copied() else {
        return overlay_error("The requested page is out of range.", 0.0, 0.0);
    };
    let Some(geometry) = page_geometry(&document, page_id) else {
        return overlay_error("The PDF page has no valid media box.", 0.0, 0.0);
    };
    let (page_width, page_height) = (geometry.width, geometry.height);
    let (origin_x, origin_y) = (geometry.origin_x, geometry.origin_y);
    let mode = if request.mode.trim().is_empty() {
        "replace"
    } else {
        request.mode.trim()
    };
    if mode != "replace" && mode != "bilingual" {
        return overlay_error(
            "The overlay mode must be replace or bilingual.",
            page_width,
            page_height,
        );
    }
    let mut warnings = Vec::new();
    let mut operations: Vec<Operation> = Vec::new();
    let mut applied_redactions = 0_u32;
    let mut placed_texts = 0_u32;
    let mut placed_images = 0_u32;

    if mode == "replace" {
        let default_color = parse_hex_color(
            request.cover_color.as_deref().unwrap_or("#ffffff"),
            (1.0, 1.0, 1.0),
        );
        for redaction in request.redactions.as_deref().unwrap_or(&[]) {
            if redaction.width <= 0.0
                || redaction.height <= 0.0
                || !redaction.x.is_finite()
                || !redaction.y.is_finite()
            {
                warnings.push("One redaction rectangle was invalid and skipped.".to_owned());
                continue;
            }
            let (r, g, b) = redaction
                .color
                .as_deref()
                .map(|color| parse_hex_color(color, default_color))
                .unwrap_or(default_color);
            operations.push(Operation::new("q", vec![]));
            operations.push(Operation::new(
                "rg",
                vec![
                    Object::Real(r as f32),
                    Object::Real(g as f32),
                    Object::Real(b as f32),
                ],
            ));
            operations.push(Operation::new(
                "re",
                vec![
                    Object::Real((redaction.x + origin_x) as f32),
                    Object::Real((redaction.y + origin_y) as f32),
                    Object::Real(redaction.width as f32),
                    Object::Real(redaction.height as f32),
                ],
            ));
            operations.push(Operation::new("f", vec![]));
            operations.push(Operation::new("Q", vec![]));
            applied_redactions += 1;
        }
    }

    let placements = request.placements.as_deref().unwrap_or(&[]);
    let all_text: String = placements
        .iter()
        .map(|placement| placement.text.as_str())
        .collect();
    if !placements.is_empty() {
        if let Some(loaded) = fonts::load_font_for_text(&all_text, request.font_family.as_deref()) {
            match embed_type0_font(&mut document, &loaded, &all_text) {
                Ok((font_ref, font_name, entries)) => {
                    let _ =
                        ensure_page_resource(&mut document, page_id, b"Font", &font_name, font_ref);
                    let font_data = FontRef::from_index(&loaded.bytes, loaded.index).ok();
                    let charmap = font_data.as_ref().map(|font| font.charmap());
                    let mut mapping: HashMap<char, u32> = HashMap::new();
                    for (ch, (_new_gid, cid)) in &entries.by_char {
                        mapping.insert(*ch, *cid);
                    }
                    for placement in placements {
                        if placement.width <= 0.0
                            || placement.height <= 0.0
                            || placement.text.trim().is_empty()
                            || placement.font_size <= 0.0
                        {
                            warnings.push("One text placement was invalid and skipped.".to_owned());
                            continue;
                        }
                        let valid_chars = placement.text.chars().all(|ch| {
                            ch.is_whitespace()
                                || mapping.contains_key(&ch)
                                || charmap
                                    .as_ref()
                                    .is_some_and(|map| map.map(ch as u32).is_some())
                        });
                        let has_all = placement
                            .text
                            .chars()
                            .all(|ch| ch.is_whitespace() || mapping.contains_key(&ch));
                        if !valid_chars || !has_all {
                            warnings.push("Missing glyphs for one text placement.".to_owned());
                            continue;
                        }
                        let item = super::AiTextMeasureItem {
                            id: "placement".to_owned(),
                            text: placement.text.clone(),
                            font_family: request.font_family.clone(),
                            font_size: placement.font_size,
                            width: placement.width,
                            height: Some(placement.height),
                            line_height: None,
                            min_size: Some(placement.min_size.unwrap_or(4.0)),
                        };
                        let measured = fonts::measure_text_batch(std::slice::from_ref(&item));
                        let suggested = measured
                            .items
                            .first()
                            .map(|result| result.suggested_size)
                            .unwrap_or(placement.font_size);
                        let size = suggested.min(placement.font_size).max(1.0);
                        let mut lines = Vec::new();
                        let mut current = String::new();
                        let mut current_width = 0.0_f64;
                        let font = font_data.as_ref();
                        let advances = font.map(|font| {
                            font.glyph_metrics(
                                Size::new(size as f32),
                                skrifa::instance::LocationRef::default(),
                            )
                        });
                        for ch in placement.text.chars() {
                            let advance = mapping
                                .get(&ch)
                                .and_then(|cid| {
                                    let old = entries.cid_old_gid.get(cid)?;
                                    advances
                                        .as_ref()
                                        .and_then(|metrics| {
                                            metrics.advance_width(skrifa::GlyphId::new(*old))
                                        })
                                        .map(f64::from)
                                })
                                .unwrap_or(size * 0.55);
                            if current_width + advance > placement.width && !current.is_empty() {
                                lines.push(std::mem::take(&mut current));
                                current_width = 0.0;
                            }
                            current.push(ch);
                            current_width += advance;
                        }
                        if !current.is_empty() {
                            lines.push(current);
                        }
                        let line_height = size * 1.2;
                        let max_lines = ((placement.height / line_height).floor() as usize).max(1);
                        if lines.len() > max_lines
                            || measured.items.first().is_some_and(|result| {
                                !result.fit && suggested <= placement.min_size.unwrap_or(4.0) + 0.01
                            })
                        {
                            warnings.push("A text placement may overflow its box.".to_owned());
                        }
                        lines.truncate(max_lines);
                        let (r, g, b) = parse_hex_color(
                            placement.color.as_deref().unwrap_or("#000000"),
                            (0.0, 0.0, 0.0),
                        );
                        let baseline_top = placement.y + placement.height - size;
                        for (line_index, line) in lines.iter().enumerate() {
                            let baseline = baseline_top - line_index as f64 * line_height;
                            let mut encoded = Vec::with_capacity(line.len() * 2);
                            let mut text_advance = 0.0_f64;
                            for ch in line.chars() {
                                let Some(cid) = mapping.get(&ch).copied() else {
                                    continue;
                                };
                                encoded.push((cid >> 8) as u8);
                                encoded.push((cid & 0xff) as u8);
                                if let Some(old_gid) = entries.cid_old_gid.get(&cid)
                                    && let Some(metrics) = advances.as_ref()
                                    && let Some(advance) =
                                        metrics.advance_width(skrifa::GlyphId::new(*old_gid))
                                {
                                    text_advance += f64::from(advance);
                                }
                            }
                            let _ = text_advance;
                            operations.push(Operation::new("q", vec![]));
                            operations.push(Operation::new(
                                "rg",
                                vec![
                                    Object::Real(r as f32),
                                    Object::Real(g as f32),
                                    Object::Real(b as f32),
                                ],
                            ));
                            operations.push(Operation::new("BT", vec![]));
                            operations.push(Operation::new(
                                "Tf",
                                vec![
                                    Object::Name(font_name.clone().into_bytes()),
                                    Object::Real(size as f32),
                                ],
                            ));
                            operations.push(Operation::new(
                                "Tm",
                                vec![
                                    Object::Real(1.0),
                                    Object::Real(0.0),
                                    Object::Real(0.0),
                                    Object::Real(1.0),
                                    Object::Real((placement.x + origin_x) as f32),
                                    Object::Real((baseline + origin_y) as f32),
                                ],
                            ));
                            operations.push(Operation::new(
                                "Tj",
                                vec![Object::String(encoded, StringFormat::Hexadecimal)],
                            ));
                            operations.push(Operation::new("ET", vec![]));
                            operations.push(Operation::new("Q", vec![]));
                        }
                        placed_texts += 1;
                    }
                }
                Err(message) => warnings.push(message),
            }
        } else {
            warnings.push("No installed font covers the requested glyphs.".to_owned());
        }
    }

    let mut image_counter = 0_u32;
    for placement in request.images.as_deref().unwrap_or(&[]) {
        if placement.width <= 0.0 || placement.height <= 0.0 || placement.bytes.is_empty() {
            warnings.push("One image placement was invalid and skipped.".to_owned());
            continue;
        }
        match add_image_xobject(&mut document, placement) {
            Ok(image_ref) => {
                image_counter += 1;
                let name = format!("LnxIm{}", image_counter);
                if ensure_page_resource_xobject(&mut document, page_id, &name, image_ref).is_err() {
                    warnings
                        .push("An image placement could not be attached to the page.".to_owned());
                    continue;
                }
                operations.push(Operation::new("q", vec![]));
                operations.push(Operation::new(
                    "cm",
                    vec![
                        Object::Real(placement.width as f32),
                        Object::Real(0.0),
                        Object::Real(0.0),
                        Object::Real(placement.height as f32),
                        Object::Real((placement.x + origin_x) as f32),
                        Object::Real((placement.y + origin_y) as f32),
                    ],
                ));
                operations.push(Operation::new("Do", vec![Object::Name(name.into_bytes())]));
                operations.push(Operation::new("Q", vec![]));
                placed_images += 1;
            }
            Err(message) => warnings.push(message),
        }
    }

    if !operations.is_empty()
        && document
            .add_to_page_content(page_id, Content { operations })
            .is_err()
    {
        return overlay_error(
            "The overlay content could not be attached.",
            page_width,
            page_height,
        );
    }
    let others: Vec<u32> = pages
        .keys()
        .copied()
        .filter(|number| *number != request.page)
        .collect();
    document.delete_pages(&others);
    let mut output = Vec::new();
    if document.save_to(&mut output).is_err() {
        return overlay_error(
            "The overlaid PDF could not be saved.",
            page_width,
            page_height,
        );
    }
    if let Err(error) = validate_pdf(&output) {
        return overlay_error(&error, page_width, page_height);
    }
    AiPdfOverlayResult {
        ok: true,
        bytes: Some(output),
        page_width,
        page_height,
        applied_redactions,
        placed_texts,
        placed_images,
        warnings,
        error: None,
    }
}

struct EmbeddedFont {
    by_char: HashMap<char, (u32, u32)>,
    cid_old_gid: HashMap<u32, u32>,
}

fn embed_type0_font(
    document: &mut Document,
    loaded: &fonts::LoadedFont,
    text: &str,
) -> Result<(ObjectId, String, EmbeddedFont), String> {
    let font = FontRef::from_index(&loaded.bytes, loaded.index)
        .map_err(|_| "The selected font cannot be parsed.".to_owned())?;
    let charmap = font.charmap();
    let metrics = font.glyph_metrics(Size::new(1000.0), skrifa::instance::LocationRef::default());
    let mut remapper = GlyphRemapper::new();
    let mut by_char: HashMap<char, (u32, u32)> = HashMap::new();
    let mut old_gids: Vec<(char, u32)> = Vec::new();
    let mut requested_chars: Vec<char> = Vec::new();
    let mut seen_chars = std::collections::HashSet::new();
    for ch in text.chars().filter(|ch| *ch != '\n' && *ch != '\r') {
        if seen_chars.insert(ch) {
            requested_chars.push(ch);
        }
    }
    for ch in requested_chars {
        let Some(glyph) = charmap.map(ch as u32) else {
            continue;
        };
        let old = glyph.to_u32();
        if old == 0 {
            continue;
        }
        remapper.remap(old as u16);
        old_gids.push((ch, old));
    }
    if old_gids.is_empty() {
        return Err("The selected font has no glyphs for the requested text.".to_owned());
    }
    let subset_bytes = subset(&loaded.bytes, loaded.index, &remapper)
        .map_err(|_| "The font subset could not be created.".to_owned())?;
    let mut cid_old_gid = HashMap::new();
    let mut widths: Vec<Object> = Vec::new();
    let mut cid_to_unicode: Vec<(u32, char)> = Vec::new();
    let mut max_cid = 0_u32;
    for (ch, old) in old_gids {
        let Some(new_gid_u16) = remapper.get(old as u16) else {
            continue;
        };
        let new_gid = u32::from(new_gid_u16);
        by_char.insert(ch, (new_gid, new_gid));
        cid_old_gid.insert(new_gid, old);
        max_cid = max_cid.max(new_gid);
        let width = metrics
            .advance_width(skrifa::GlyphId::new(old))
            .unwrap_or(1000.0);
        widths.push(Object::Integer(new_gid as i64));
        widths.push(Object::Real(width));
        cid_to_unicode.push((new_gid, ch));
    }
    widths.clear();
    let mut sorted: Vec<(u32, u32)> = cid_old_gid.iter().map(|(cid, old)| (*cid, *old)).collect();
    sorted.sort_by_key(|(cid, _)| *cid);
    let mut width_values: Vec<Object> = Vec::new();
    for (_, old) in &sorted {
        let width = metrics
            .advance_width(skrifa::GlyphId::new(*old))
            .unwrap_or(1000.0);
        width_values.push(Object::Real(width));
    }
    let mut descriptor = Dictionary::new();
    descriptor.set("Type", Object::Name(b"FontDescriptor".to_vec()));
    descriptor.set("FontName", Object::Name(b"LangnextSubset".to_vec()));
    descriptor.set("Flags", Object::Integer(4));
    descriptor.set(
        "FontBBox",
        Object::Array(vec![
            Object::Integer(0),
            Object::Integer(-200),
            Object::Integer(1000),
            Object::Integer(900),
        ]),
    );
    descriptor.set("ItalicAngle", Object::Integer(0));
    descriptor.set("Ascent", Object::Integer(800));
    descriptor.set("Descent", Object::Integer(-200));
    descriptor.set("CapHeight", Object::Integer(700));
    descriptor.set("StemV", Object::Integer(80));

    let mut font_file_dict = Dictionary::new();
    font_file_dict.set("Length1", Object::Integer(loaded.bytes.len() as i64));
    let mut font_file = Stream::new(font_file_dict, subset_bytes);
    font_file
        .compress()
        .map_err(|_| "The font subset could not be compressed.".to_owned())?;
    let font_file_id = document.add_object(font_file);
    descriptor.set("FontFile2", Object::Reference(font_file_id));
    let descriptor_id = document.add_object(descriptor);

    let mut cid_font = Dictionary::new();
    cid_font.set("Type", Object::Name(b"Font".to_vec()));
    cid_font.set("Subtype", Object::Name(b"CIDFontType2".to_vec()));
    cid_font.set("BaseFont", Object::Name(b"LangnextSubset".to_vec()));
    let mut system_info = Dictionary::new();
    system_info.set(
        "Registry",
        Object::String(b"Adobe".to_vec(), StringFormat::Literal),
    );
    system_info.set(
        "Ordering",
        Object::String(b"Identity".to_vec(), StringFormat::Literal),
    );
    system_info.set("Supplement", Object::Integer(0));
    cid_font.set("CIDSystemInfo", Object::Dictionary(system_info));
    cid_font.set("FontDescriptor", Object::Reference(descriptor_id));
    cid_font.set("DW", Object::Integer(1000));
    cid_font.set(
        "W",
        Object::Array(vec![Object::Integer(1), Object::Array(width_values)]),
    );
    cid_font.set("CIDToGIDMap", Object::Name(b"Identity".to_vec()));
    let cid_font_id = document.add_object(cid_font);

    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    cid_to_unicode.sort_by_key(|(cid, _)| *cid);
    for chunk in cid_to_unicode.chunks(100) {
        cmap.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (cid, ch) in chunk {
            let mut units = [0_u16; 2];
            let encoded = ch.encode_utf16(&mut units);
            let hex: String = encoded.iter().map(|unit| format!("{unit:04X}")).collect();
            cmap.push_str(&format!("<{cid:04X}> <{hex}>\n"));
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    let mut cmap_stream = Stream::new(Dictionary::new(), cmap.into_bytes());
    cmap_stream
        .compress()
        .map_err(|_| "The font mapping could not be compressed.".to_owned())?;
    let cmap_id = document.add_object(cmap_stream);

    let mut type0 = Dictionary::new();
    type0.set("Type", Object::Name(b"Font".to_vec()));
    type0.set("Subtype", Object::Name(b"Type0".to_vec()));
    type0.set("BaseFont", Object::Name(b"LangnextSubset".to_vec()));
    type0.set("Encoding", Object::Name(b"Identity-H".to_vec()));
    type0.set(
        "DescendantFonts",
        Object::Array(vec![Object::Reference(cid_font_id)]),
    );
    type0.set("ToUnicode", Object::Reference(cmap_id));
    let font_id = document.add_object(type0);
    let _ = max_cid;
    let _ = widths;
    Ok((
        font_id,
        "LnxF0".to_owned(),
        EmbeddedFont {
            by_char,
            cid_old_gid,
        },
    ))
}

fn ensure_page_resource(
    document: &mut Document,
    page_id: ObjectId,
    category: &[u8],
    name: &str,
    value: ObjectId,
) -> Result<(), String> {
    let page = document
        .get_object_mut(page_id)
        .map_err(|_| "The PDF page is invalid.".to_owned())?;
    let page = page
        .as_dict_mut()
        .map_err(|_| "The PDF page is invalid.".to_owned())?;
    if !matches!(
        page.get(b"Resources"),
        Ok(Object::Dictionary(_)) | Ok(Object::Reference(_))
    ) {
        page.set("Resources", Dictionary::new());
    }
    let resources_ref = match page.get(b"Resources").ok().cloned() {
        Some(Object::Reference(id)) => Some(id),
        _ => None,
    };
    let resources: &mut Dictionary = if let Some(id) = resources_ref {
        document
            .get_object_mut(id)
            .map_err(|_| "The PDF resources are invalid.".to_owned())?
            .as_dict_mut()
            .map_err(|_| "The PDF resources are invalid.".to_owned())?
    } else {
        page.get_mut(b"Resources")
            .ok()
            .and_then(|value| value.as_dict_mut().ok())
            .ok_or_else(|| "The PDF resources are invalid.".to_owned())?
    };
    let category = std::str::from_utf8(category).unwrap_or("Font").as_bytes();
    if !matches!(
        resources.get(category),
        Ok(Object::Dictionary(_)) | Ok(Object::Reference(_))
    ) {
        resources.set(category.to_vec(), Dictionary::new());
    }
    let category_ref = match resources.get(category).ok().cloned() {
        Some(Object::Reference(id)) => Some(id),
        _ => None,
    };
    let category_dict: &mut Dictionary = if let Some(id) = category_ref {
        // Re-borrow resources later; direct reference category must be updated via document object.
        // Resolve through document, avoiding holding the resources borrow across the call.
        // For simplicity, indirect category dictionaries are replaced in place by cloning.
        let _ = id;
        // Fall back to mutable dictionary by using a fresh resources map below.
        resources
            .get_mut(category)
            .ok()
            .and_then(|value| value.as_dict_mut().ok())
            .ok_or_else(|| "The PDF font resources are indirect and unsupported.".to_owned())?
    } else {
        resources
            .get_mut(category)
            .ok()
            .and_then(|value| value.as_dict_mut().ok())
            .ok_or_else(|| "The PDF font resources are invalid.".to_owned())?
    };
    category_dict.set(name.as_bytes().to_vec(), Object::Reference(value));
    Ok(())
}

fn ensure_page_resource_xobject(
    document: &mut Document,
    page_id: ObjectId,
    name: &str,
    value: ObjectId,
) -> Result<(), String> {
    ensure_page_resource(document, page_id, b"XObject", name, value)
}

fn add_image_xobject(
    document: &mut Document,
    placement: &AiPdfImagePlacement,
) -> Result<ObjectId, String> {
    let image = image::load_from_memory(&placement.bytes)
        .map_err(|_| "An image placement could not be decoded.".to_owned())?;
    let width = image.width();
    let height = image.height();
    if width == 0 || height == 0 {
        return Err("An image placement has invalid dimensions.".to_owned());
    }
    let mut dict = Dictionary::new();
    dict.set("Type", Object::Name(b"XObject".to_vec()));
    dict.set("Subtype", Object::Name(b"Image".to_vec()));
    dict.set("Width", Object::Integer(i64::from(width)));
    dict.set("Height", Object::Integer(i64::from(height)));
    dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
    dict.set("BitsPerComponent", Object::Integer(8));
    let is_jpeg = placement.bytes.starts_with(&[0xFF, 0xD8]);
    if is_jpeg {
        dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
        let stream = Stream::new(dict, placement.bytes.clone());
        return Ok(document.add_object(stream));
    }
    let rgb = image.to_rgb8();
    let mut stream = Stream::new(dict, rgb.into_raw());
    stream
        .compress()
        .map_err(|_| "An image placement could not be compressed.".to_owned())?;
    Ok(document.add_object(stream))
}

// ---------------------------------------------------------------------------
// PDF assembly

fn resolve_page_media_box(source: &Document, mut page: Dictionary) -> Dictionary {
    if page.get(b"MediaBox").is_ok() {
        return page;
    }
    let mut current = page.get(b"Parent").ok().cloned();
    let mut depth = 0;
    while let Some(Object::Reference(parent)) = current {
        if depth > 32 {
            break;
        }
        depth += 1;
        let Ok(dict) = source
            .get_object(parent)
            .and_then(|object| object.as_dict().cloned())
        else {
            break;
        };
        if let Ok(media_box) = dict.get(b"MediaBox") {
            page.set("MediaBox", media_box.clone());
            return page;
        }
        current = dict.get(b"Parent").ok().cloned();
    }
    page
}

fn copy_pdf_object(
    source: &Document,
    object: &Object,
    destination: &mut Document,
    cache: &mut HashMap<ObjectId, ObjectId>,
    depth: usize,
) -> Result<Object, String> {
    if depth > 64 {
        return Err("The PDF object tree is too deep to assemble.".to_owned());
    }
    match object {
        Object::Reference(id) => {
            if let Some(new_id) = cache.get(id) {
                return Ok(Object::Reference(*new_id));
            }
            let Some(target) = source.objects.get(id) else {
                return Err("A PDF page references a missing object.".to_owned());
            };
            let new_id = destination.add_object(Object::Null);
            cache.insert(*id, new_id);
            let copied = copy_pdf_object(source, target, destination, cache, depth + 1)?;
            destination.objects.insert(new_id, copied);
            Ok(Object::Reference(new_id))
        }
        Object::Array(values) => {
            let mut copied = Vec::with_capacity(values.len());
            for value in values {
                copied.push(copy_pdf_object(
                    source,
                    value,
                    destination,
                    cache,
                    depth + 1,
                )?);
            }
            Ok(Object::Array(copied))
        }
        Object::Dictionary(dict) => {
            let mut copied = Dictionary::new();
            for (key, value) in dict.iter() {
                if key.as_slice() == b"Parent" || key.as_slice() == b"P" {
                    continue;
                }
                copied.set(
                    key.clone(),
                    copy_pdf_object(source, value, destination, cache, depth + 1)?,
                );
            }
            Ok(Object::Dictionary(copied))
        }
        Object::Stream(stream) => {
            let mut dict = Dictionary::new();
            for (key, value) in stream.dict.iter() {
                if key.as_slice() == b"Length"
                    || key.as_slice() == b"Parent"
                    || key.as_slice() == b"P"
                {
                    continue;
                }
                dict.set(
                    key.clone(),
                    copy_pdf_object(source, value, destination, cache, depth + 1)?,
                );
            }
            Ok(Object::Stream(Stream::new(dict, stream.content.clone())))
        }
        other => Ok(other.clone()),
    }
}

pub(crate) fn assemble_pdf(
    entries: &[super::AiPdfAssembleEntry],
    outline: Option<&[String]>,
) -> super::AiPdfAssembleResult {
    fn fail(message: &str) -> super::AiPdfAssembleResult {
        super::AiPdfAssembleResult {
            ok: false,
            bytes: None,
            page_count: 0,
            warnings: Vec::new(),
            error: Some(message.to_owned()),
        }
    }
    if entries.is_empty() {
        return fail("PDF assembly needs at least one page.");
    }
    let mut destination = Document::with_version("1.5");
    let catalog_id = destination.add_object(Object::Dictionary(Dictionary::new()));
    let pages_id = destination.add_object(Object::Dictionary(Dictionary::new()));
    let mut page_ids: Vec<ObjectId> = Vec::new();
    let mut warnings = Vec::new();
    for entry in entries {
        if let Err(error) = validate_pdf(&entry.bytes) {
            return fail(&error);
        }
        let Ok(source) = Document::load_mem(&entry.bytes) else {
            return fail("A PDF source cannot be parsed.");
        };
        let source_pages = source.get_pages();
        let selected: Vec<(u32, ObjectId)> = match entry.page {
            Some(number) => match source_pages.get(&number) {
                Some(id) => vec![(number, *id)],
                None => return fail("A requested PDF page is out of range."),
            },
            None => source_pages.into_iter().collect(),
        };
        for (_, page_id) in selected {
            let Some(page_object) = source.objects.get(&page_id) else {
                return fail("A PDF page object is missing.");
            };
            let Ok(page_dict) = page_object.as_dict() else {
                return fail("A PDF page object is invalid.");
            };
            let page_dict = resolve_page_media_box(&source, page_dict.clone());
            let mut cache = HashMap::new();
            let mut copied_dict = Dictionary::new();
            for (key, value) in page_dict.iter() {
                if key.as_slice() == b"Parent" || key.as_slice() == b"P" {
                    continue;
                }
                match copy_pdf_object(&source, value, &mut destination, &mut cache, 0) {
                    Ok(copied) => copied_dict.set(key.clone(), copied),
                    Err(error) => return fail(&error),
                }
            }
            let new_page_id = destination.add_object(Object::Dictionary(copied_dict));
            page_ids.push(new_page_id);
        }
    }
    if page_ids.is_empty() {
        return fail("PDF assembly produced no pages.");
    }
    let kids = Object::Array(page_ids.iter().map(|id| Object::Reference(*id)).collect());
    let pages = match destination.objects.get_mut(&pages_id) {
        Some(Object::Dictionary(dict)) => dict,
        _ => return fail("PDF assembly could not create the page tree."),
    };
    pages.set("Type", Object::Name(b"Pages".to_vec()));
    pages.set("Count", Object::Integer(page_ids.len() as i64));
    pages.set("Kids", kids);
    for page_id in &page_ids {
        if let Some(Object::Dictionary(page)) = destination.objects.get_mut(page_id) {
            page.set("Parent", Object::Reference(pages_id));
        }
    }
    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(pages_id));
    if let Some(titles) = outline
        && !titles.is_empty()
    {
        let count = titles.len().min(page_ids.len());
        let root_id = destination.add_object(Object::Null);
        let item_ids: Vec<ObjectId> = (0..count)
            .map(|_| destination.add_object(Object::Null))
            .collect();
        for (index, item_id) in item_ids.iter().copied().enumerate() {
            let mut item = Dictionary::new();
            item.set(
                "Title",
                Object::String(titles[index].as_bytes().to_vec(), StringFormat::Literal),
            );
            item.set("Parent", Object::Reference(root_id));
            item.set(
                "Dest",
                Object::Array(vec![
                    Object::Reference(page_ids[index]),
                    Object::Name(b"Fit".to_vec()),
                ]),
            );
            if index > 0 {
                item.set("Prev", Object::Reference(item_ids[index - 1]));
            }
            if index + 1 < count {
                item.set("Next", Object::Reference(item_ids[index + 1]));
            }
            destination
                .objects
                .insert(item_id, Object::Dictionary(item));
        }
        let mut root = Dictionary::new();
        root.set("Type", Object::Name(b"Outlines".to_vec()));
        root.set("First", Object::Reference(item_ids[0]));
        root.set("Last", Object::Reference(item_ids[count - 1]));
        root.set("Count", Object::Integer(count as i64));
        destination
            .objects
            .insert(root_id, Object::Dictionary(root));
        catalog.set("Outlines", Object::Reference(root_id));
        if count < titles.len() {
            warnings.push("Some outline entries had no matching page.".to_owned());
        }
    }
    destination
        .objects
        .insert(catalog_id, Object::Dictionary(catalog));
    destination
        .trailer
        .set("Root", Object::Reference(catalog_id));
    let mut bytes = Vec::new();
    if destination.save_to(&mut bytes).is_err() {
        return super::AiPdfAssembleResult {
            ok: false,
            bytes: None,
            page_count: 0,
            warnings,
            error: Some("The assembled PDF could not be saved.".to_owned()),
        };
    }
    if let Err(error) = validate_pdf(&bytes) {
        return super::AiPdfAssembleResult {
            ok: false,
            bytes: None,
            page_count: 0,
            warnings,
            error: Some(error),
        };
    }
    super::AiPdfAssembleResult {
        ok: true,
        bytes: Some(bytes),
        page_count: page_ids.len() as u32,
        warnings,
        error: None,
    }
}
