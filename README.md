# Langnext

[中文](README.zh-CN.md)

Langnext is a desktop translation and dictionary app built around a floating Quick Translate window.

## Features

### AI & Multi-Engine Translation

- **Model Providers & Protocols.** Connect OpenAI, Google Gemini, Anthropic, DeepSeek, or custom endpoints across OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Gemini APIs.
- **AI Presets & Fallback Chains.** Save translation presets with a primary model, ordered fallback models, temperature and output token limits, an option to skip reasoning for faster responses, and customizable prompt templates (`{{source_language}}`, `{{target_language}}`, `{{text}}`).
- **Classic & Self-Hosted Engines.** Mix AI presets with DeepL API, self-hosted DeepLX servers (separate from the DeepL API), Google Cloud Translation, or keyless Google Web translation (undocumented endpoint with no stability guarantee).
- **Parallel Comparison & Auto-Routing.** View results from multiple enabled presets side by side in Quick Translate, with priority-ordered language detection (LLM, Google, or Google Cloud) that automatically routes between your primary and target languages when the target is set to Automatic.

### Quick Translate & Selection Capture

- **Floating Workspace.** Summon Quick Translate (`Alt+Shift+D` on Windows or from the system tray) even while the main window stays hidden.
- **Windows Selection Triggers.** Capture text via the Translate Selection shortcut (`Alt+D`, using UI Automation with optional `Ctrl+C` fallback), a floating translate button after dragging over text, or double-copy (`Ctrl+C × 2`).
- **Reading & Verification.** Use offline sentence alignment on Windows (Multilingual E5 Small) to highlight matching source and translated sentences, toggle Markdown rendering, and back-translate results.

### OCR & Screenshot Translation

- **Screen & Image Input.** Capture a screen region on Windows (`Alt+S` or from the tray) or paste an image directly into Quick Translate.
- **Multi-Channel Recognition.** Run ordered OCR channels with automatic backup fallback across Windows built-in offline **PaddleOCR** (`PP-OCRv6 Small`), multimodal vision models, Baidu OCR, and Google Cloud Vision.

### Local MDX & AI Dictionary

- **Offline MDX/MDD Dictionaries.** Import local `.mdx` files or folders with companion `.mdd` resources and local indexing to view full HTML entries, images, and audio offline.
- **Contextual AI Dictionary.** Look up selected words together with their surrounding sentence using an AI model.
- **Unified Lookup Drawer.** Preview phonetics and open the dictionary inline for single-word queries, or select text across Quick Translate (`Alt+D` in the popup) to compare local books and online tabs in a docked drawer (`Alt+Left` to go back, `Esc` to dismiss).

### Text-to-Speech

- **Cloud Speech Synthesis.** Read source text, translations, and back-translations aloud via **Google Cloud TTS** (voice families, gender, per-language voice overrides, speaking rate, and pitch) or **Azure Speech**, ordered by priority.
- **Dictionary Audio.** Play embedded pronunciation clips directly from local MDX/MDD dictionary entries.

### Anki Wordbook

- **Direct Deck Export.** Save Quick Translate results or dictionary entries—with phonetics, definitions, and context or example sentences—to a configured **Anki** deck and note type over local **AnkiConnect**.

## Development

See [Development](docs/development.md) to build from source.

## License

Licensed under the [Apache License 2.0](LICENSE). See [Third-Party Components and Models](docs/license.md) for bundled and downloadable OCR component notices.
