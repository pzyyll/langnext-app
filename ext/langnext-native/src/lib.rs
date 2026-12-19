//! Native extension entry. Add exports only when a feature needs Rust.

use nsh_core::prelude::*;

pub mod agent_database;
pub mod ai_document;
pub mod app_paths;
pub mod configuration_crypto;
pub mod configuration_files;
pub mod configuration_journal;
pub mod configuration_json;
mod database;
pub mod dictionary;
pub mod document_files;
pub mod document_history;
mod document_sample;
pub mod image_translation;
pub mod local_document;
pub mod model_files;
pub mod oauth_callback;
pub mod onnx_runtime;
pub mod paddle_ocr;
pub mod pdfium_runtime;
pub mod quick_translate;
pub mod screen_capture;
pub mod secure_store;
pub mod selection_text;
pub mod sentence_alignment;
pub mod sync_ledger;
pub mod system_fonts;
pub mod system_permissions;
mod translation_history;

/// Registers the application's native exports with NSH.
#[native_module("langnext-native")]
fn native(registry: &mut Registry) {
    // Load ONNX Runtime once, before any model call: an Intel Mac reads the copy
    // beside the executable, and the log line tells which one answered.
    let _ = onnx_runtime::load();
    // Clean obsolete PDFium revisions on startup, once the engine supplies the
    // app data directory and before the first runtime load.
    registry.setup(pdfium_runtime::PdfiumRuntimeNative::cleanup_obsolete_versions);
    registry.module::<agent_database::AgentDatabaseNative>();
    registry.module::<ai_document::AiDocumentNative>();
    registry.module::<app_paths::AppPathsNative>();
    registry.module::<configuration_crypto::ConfigurationCryptoNative>();
    registry.module::<configuration_files::ConfigurationFilesNative>();
    registry.module::<configuration_json::ConfigurationJsonNative>();
    registry.module::<configuration_journal::ConfigurationJournalNative>();
    registry.module::<dictionary::DictionaryNative>();
    registry.module::<document_files::DocumentFilesNative>();
    registry.module::<document_history::DocumentHistoryNative>();
    registry.module::<image_translation::ImageTranslationNative>();
    registry.module::<local_document::LocalDocumentNative>();
    registry.module::<oauth_callback::OAuthCallbackNative>();
    registry.register::<dictionary::DictionaryResourceView>();
    registry.module::<paddle_ocr::PaddleOcrNative>();
    registry.module::<pdfium_runtime::PdfiumRuntimeNative>();
    registry.module::<quick_translate::QuickTranslateNative>();
    registry.module::<screen_capture::ScreenCaptureNative>();
    registry.module::<secure_store::SecureStoreNative>();
    registry.module::<selection_text::SelectionTextNative>();
    registry.module::<sentence_alignment::SentenceAlignmentNative>();
    registry.module::<system_fonts::SystemFontsNative>();
    registry.module::<system_permissions::SystemPermissionsNative>();
    registry.module::<sync_ledger::SyncLedgerNative>();
    registry.module::<translation_history::TranslationHistoryNative>();
}
