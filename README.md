# Langnext

[中文](README.zh-CN.md)

Langnext is a desktop application for translation.

## Features

- **Models.** Connect a model provider.
- **Presets.** Save a translation setup. A preset can use AI Translation, the DeepL API, DeepLX, Google Cloud Translation, or Google Web, and it can keep prompt templates.
- **DeepLX.** Send translations to a DLX server you configure. The preset keeps the endpoint and an optional server access token. DeepLX is not the DeepL API.
- **Google Web.** Translate without an API key through Google Translate's undocumented web endpoint. Google publishes no support, quota, or compatibility contract for it, so availability can change without notice.
- **Quick Translate.** Translate in a small window. The window remains available when the main window is hidden, and it can show several preset results for the same text.
- **Translate Selection.** Translate selected text on Windows and macOS.
- **Screenshot Translate.** Translate text in a screen region on Windows and macOS. Recognition can use a model, Baidu OCR, or Google Cloud Vision.
- **Double-copy.** Translate copied text after two quick copies on Windows and macOS.
- **Drag button.** Show a translate button after you drag over text.
- **Sentence alignment.** Match a translated sentence to its source sentence. Alignment runs on this computer, on Windows and on Apple Silicon Macs.
- **History.** Open a recent translation again.
- **Text-to-speech.** Read a translation aloud through Google Cloud TTS or Azure Speech.
- **Back-translation.** Translate a result back toward the source language.
- **Dictionary.** A single-word query previews a local dictionary in the source toolbar. **See dictionary** stays available for that query even when the preview has no hit. The docked drawer compares enabled sources: local books open together, and an online dictionary runs when you select its tab (`Alt+D`, `Alt+Left` to step back, `Esc` to dismiss). Configure the sources in **Settings → Dictionary**. The channel order is the tab order.
- **Wordbook.** Save a Quick Translate result or dictionary entry to a local Anki deck.
- **Language detection.** Resolve an automatic language choice with a model, Google, or Google Cloud.
- **Appearance.** Use Light, Dark, or the system appearance.
- **Interface language.** Use the system language, English, or Simplified Chinese.
