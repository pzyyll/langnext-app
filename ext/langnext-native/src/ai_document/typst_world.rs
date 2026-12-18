//! In-memory Typst world that resolves only task sources and owned assets.

use std::collections::HashMap;

use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;

use super::fonts;
use super::{AiTypstCompileResult, AiTypstDiagnostic, AiTypstFile};

struct TypstWorld {
    library: LazyHash<Library>,
    fonts: Vec<Font>,
    book: LazyHash<FontBook>,
    main_id: FileId,
    paths: HashMap<FileId, String>,
    files: HashMap<FileId, Vec<u8>>,
}

impl TypstWorld {
    fn build(entry_path: &str, input: &[AiTypstFile]) -> Result<Self, String> {
        if !safe_virtual_path(entry_path) {
            return Err("The Typst entry path must be task-relative.".to_owned());
        }
        let mut paths = HashMap::new();
        let mut files = HashMap::new();
        let mut main_id = None;
        for file in input {
            if !safe_virtual_path(&file.path) {
                return Err("A Typst source path must be task-relative.".to_owned());
            }
            let vpath = VirtualPath::new(&file.path)
                .map_err(|_| "A Typst source path is invalid.".to_owned())?;
            let id = RootedPath::new(VirtualRoot::Project, vpath).intern();
            if files.insert(id, file.bytes.clone()).is_some() {
                return Err("The Typst source contains duplicate file paths.".to_owned());
            }
            paths.insert(id, file.path.clone());
            if file.path == entry_path {
                main_id = Some(id);
            }
        }
        let main_id = main_id.ok_or_else(|| "The Typst entry file is missing.".to_owned())?;
        let loaded = fonts::typst_system_fonts();
        let mut fonts = Vec::new();
        for (data, _index) in loaded {
            let bytes = Bytes::new(data);
            fonts.extend(Font::iter(bytes));
        }
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Ok(Self {
            library: LazyHash::new(Library::default()),
            fonts,
            book,
            main_id,
            paths,
            files,
        })
    }

    fn path_for(&self, id: FileId) -> Option<&str> {
        self.paths.get(&id).map(String::as_str)
    }
}

impl World for TypstWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main_id
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        let Some(bytes) = self.files.get(&id) else {
            return Err(FileError::AccessDenied);
        };
        let text = std::str::from_utf8(bytes)
            .map_err(|_| FileError::InvalidUtf8)?
            .to_owned();
        Ok(Source::new(id, text))
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        let Some(bytes) = self.files.get(&id) else {
            return Err(FileError::AccessDenied);
        };
        Ok(Bytes::new(bytes.clone()))
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<typst::foundations::Duration>) -> Option<Datetime> {
        None
    }
}

fn safe_virtual_path(path: &str) -> bool {
    if path.is_empty()
        || path.starts_with('/')
        || path.starts_with('~')
        || path.contains('\\')
        || path.contains(':')
        || path.contains('\0')
    {
        return false;
    }
    path.split('/').all(|segment| {
        !segment.is_empty() && segment != "." && segment != ".." && !segment.starts_with('~')
    })
}

fn diagnostic(world: &TypstWorld, diag: &SourceDiagnostic) -> AiTypstDiagnostic {
    let id = diag.span.id();
    let path = id.and_then(|id| world.path_for(id)).map(str::to_owned);
    let location = id.and_then(|id| {
        let range = world.range(diag.span)?;
        let source = world.source(id).ok()?;
        source.lines().byte_to_line_column(range.start)
    });
    let (line, column) = location.map_or((1, 1), |(line, column)| {
        (
            u32::try_from(line + 1).unwrap_or(u32::MAX),
            u32::try_from(column + 1).unwrap_or(u32::MAX),
        )
    });
    AiTypstDiagnostic {
        path,
        line,
        column,
        message: diag.message.to_string(),
        severity: match diag.severity {
            typst::diag::Severity::Error => "error".to_owned(),
            typst::diag::Severity::Warning => "warning".to_owned(),
        },
    }
}

pub(crate) fn compile_typst(entry_path: &str, files: &[AiTypstFile]) -> AiTypstCompileResult {
    let world = match TypstWorld::build(entry_path, files) {
        Ok(world) => world,
        Err(error) => {
            return compile_error(error, Vec::new());
        }
    };
    if world.fonts.is_empty() {
        return compile_error(
            "No installed system font is available for Typst.".to_owned(),
            Vec::new(),
        );
    }
    let compiled = typst::compile::<PagedDocument>(&world);
    let mut diagnostics: Vec<AiTypstDiagnostic> = compiled
        .warnings
        .iter()
        .map(|warning| diagnostic(&world, warning))
        .collect();
    let warnings: Vec<String> = compiled
        .warnings
        .iter()
        .map(|warning| warning.message.to_string())
        .collect();
    match compiled.output {
        Ok(document) => {
            let bytes = match typst_pdf::pdf(&document, &PdfOptions::default()) {
                Ok(bytes) => bytes,
                Err(errors) => {
                    diagnostics.extend(errors.iter().map(|error| diagnostic(&world, error)));
                    return AiTypstCompileResult {
                        ok: false,
                        bytes: None,
                        page_count: 0,
                        diagnostics,
                        warnings,
                        error: Some("The Typst document could not be exported to PDF.".to_owned()),
                    };
                }
            };
            AiTypstCompileResult {
                ok: true,
                page_count: document.pages().len() as u32,
                bytes: Some(bytes),
                diagnostics,
                warnings,
                error: None,
            }
        }
        Err(errors) => {
            diagnostics.extend(errors.iter().map(|error| diagnostic(&world, error)));
            AiTypstCompileResult {
                ok: false,
                bytes: None,
                page_count: 0,
                diagnostics,
                warnings,
                error: Some("The Typst source has errors.".to_owned()),
            }
        }
    }
}

fn compile_error(error: String, diagnostics: Vec<AiTypstDiagnostic>) -> AiTypstCompileResult {
    AiTypstCompileResult {
        ok: false,
        bytes: None,
        page_count: 0,
        diagnostics,
        warnings: Vec::new(),
        error: Some(error),
    }
}
