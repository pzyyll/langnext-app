//! Text measurement and fitting for Office labels using the shared system fonts.

use std::sync::{Mutex, OnceLock};

use cosmic_text::{Attrs, Buffer, Family, FontSystem, Metrics, Shaping};
use skrifa::prelude::{FontRef, MetadataProvider};

use super::{AiTextMeasureBatchResult, AiTextMeasureItem, AiTextMeasureResult};

fn font_system() -> &'static Mutex<FontSystem> {
    static FONTS: OnceLock<Mutex<FontSystem>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut system = FontSystem::new();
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

struct Measured {
    width: f64,
    height: f64,
    lines: u32,
}

fn measure_at(fonts: &mut FontSystem, item: &AiTextMeasureItem, size: f64) -> Measured {
    let width_limit = item.width.max(0.0) as f32;
    let line_height = item.line_height.unwrap_or(size * 1.2).max(1.0) as f32;
    let mut buffer = Buffer::new(fonts, Metrics::new(size as f32, line_height));
    buffer.set_size(Some(width_limit), None);
    let attrs = match item
        .font_family
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(family) => Attrs::new().family(Family::Name(family)),
        None => Attrs::new(),
    };
    buffer.set_text(&item.text, &attrs, Shaping::Advanced, None);
    buffer.shape_until_scroll(fonts, false);
    let mut lines = 0_u32;
    let mut widest = 0.0_f32;
    for run in buffer.layout_runs() {
        if run.glyphs.is_empty() && run.line_w == 0.0 {
            continue;
        }
        lines += 1;
        widest = widest.max(run.line_w);
    }
    if lines == 0 {
        lines = 1;
    }
    Measured {
        width: f64::from(widest),
        height: f64::from(lines as f32 * line_height),
        lines,
    }
}

fn fits(measured: &Measured, item: &AiTextMeasureItem) -> bool {
    if measured.width > item.width + 0.01 {
        return false;
    }
    match item.height {
        Some(height) => measured.height <= height + 0.01,
        None => true,
    }
}

fn overflow_ratio(measured: &Measured, item: &AiTextMeasureItem) -> f64 {
    let width_ratio = if item.width > 0.0 {
        measured.width / item.width
    } else if measured.width > 0.0 {
        f64::INFINITY
    } else {
        1.0
    };
    let height_ratio = match item.height {
        Some(height) if height > 0.0 => measured.height / height,
        _ => 0.0,
    };
    width_ratio.max(height_ratio)
}

pub(crate) fn measure_text_batch(items: &[AiTextMeasureItem]) -> AiTextMeasureBatchResult {
    let fonts = font_system();
    let mut fonts = fonts
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut results = Vec::with_capacity(items.len());
    for item in items {
        let size = if item.font_size.is_finite() && item.font_size > 0.0 {
            item.font_size
        } else {
            12.0
        };
        let dimensions_ok = item.width.is_finite()
            && item.width > 0.0
            && item
                .height
                .is_none_or(|height| height.is_finite() && height > 0.0);
        if !item.text.is_empty() && dimensions_ok {
            let measured = measure_at(&mut fonts, item, size);
            let fit = fits(&measured, item);
            let min_size = item
                .min_size
                .filter(|value| value.is_finite() && *value > 0.0)
                .unwrap_or(1.0)
                .min(size);
            let mut suggested_size = if fit { size } else { min_size };
            if !fit {
                let mut candidate = (size - 0.5).max(min_size);
                while candidate >= min_size {
                    let attempt = measure_at(&mut fonts, item, candidate);
                    if fits(&attempt, item) {
                        suggested_size = candidate;
                        break;
                    }
                    if candidate <= min_size {
                        break;
                    }
                    candidate = (candidate - 0.5).max(min_size);
                }
            }
            results.push(AiTextMeasureResult {
                id: item.id.clone(),
                fit,
                width: measured.width,
                height: measured.height,
                line_count: measured.lines,
                suggested_size,
                overflow_ratio: if fit {
                    1.0
                } else {
                    overflow_ratio(&measured, item)
                },
            });
        } else {
            results.push(AiTextMeasureResult {
                id: item.id.clone(),
                fit: item.text.is_empty() && dimensions_ok,
                width: 0.0,
                height: 0.0,
                line_count: 0,
                suggested_size: size,
                overflow_ratio: if dimensions_ok { 1.0 } else { f64::INFINITY },
            });
        }
    }
    AiTextMeasureBatchResult { items: results }
}

/// One loaded system font face used for PDF text placement.
pub(crate) struct LoadedFont {
    pub bytes: Vec<u8>,
    pub index: u32,
}

const PREFERRED_FAMILIES: [&str; 10] = [
    "Microsoft YaHei UI",
    "Microsoft YaHei",
    "PingFang SC",
    "Noto Sans CJK SC",
    "Source Han Sans SC",
    "SimSun",
    "Arial Unicode MS",
    "Segoe UI",
    "Noto Sans",
    "DejaVu Sans",
];

/// Loads an installed font face that covers every non-whitespace glyph in `text`.
pub(crate) fn load_font_for_text(text: &str, preferred: Option<&str>) -> Option<LoadedFont> {
    let fonts = font_system();
    let fonts = fonts
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let db = fonts.db();
    let mut ordered: Vec<fontdb::ID> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let wanted = preferred.map(str::trim).filter(|value| !value.is_empty());
    let names: Vec<&str> = wanted
        .into_iter()
        .chain(PREFERRED_FAMILIES.iter().copied())
        .collect();
    for name in names {
        for face in db.faces() {
            if face
                .families
                .iter()
                .any(|(family, _)| family.eq_ignore_ascii_case(name))
                && seen.insert(face.id)
            {
                ordered.push(face.id);
            }
        }
    }
    // Any remaining installed face can still serve as a last-resort fallback.
    for face in db.faces() {
        if seen.insert(face.id) {
            ordered.push(face.id);
        }
    }
    let needed: Vec<char> = text.chars().filter(|ch| !ch.is_whitespace()).collect();
    for id in ordered {
        let Some((bytes, index)) = db.with_face_data(id, |data, index| (data.to_vec(), index))
        else {
            continue;
        };
        let Ok(font) = FontRef::from_index(&bytes, index) else {
            continue;
        };
        let charmap = font.charmap();
        if needed.iter().all(|ch| {
            charmap
                .map(*ch as u32)
                .is_some_and(|glyph| glyph.to_u32() != 0)
        }) {
            return Some(LoadedFont { bytes, index });
        }
    }
    None
}

/// Copies a bounded set of installed system font faces for Typst's FontBook.
pub(crate) fn typst_system_fonts() -> Vec<(Vec<u8>, u32)> {
    let fonts = font_system();
    let fonts = fonts
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let db = fonts.db();
    let mut ordered: Vec<fontdb::ID> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for name in PREFERRED_FAMILIES {
        for face in db.faces() {
            if face
                .families
                .iter()
                .any(|(family, _)| family.eq_ignore_ascii_case(name))
                && seen.insert(face.id)
            {
                ordered.push(face.id);
            }
        }
    }
    for face in db.faces() {
        if ordered.len() >= 64 {
            break;
        }
        if seen.insert(face.id) {
            ordered.push(face.id);
        }
    }
    ordered
        .into_iter()
        .take(64)
        .filter_map(|id| db.with_face_data(id, |data, index| (data.to_vec(), index)))
        .collect()
}
