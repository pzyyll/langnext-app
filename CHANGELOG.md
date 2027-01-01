# Changelog

## [0.10.0](https://github.com/pzyyll/langnext-app/compare/v0.9.0...v0.10.0) (2027-01-01)

### Features

* **Long-text plain and Markdown sentence alignment:** Quick Translate sentence alignment now handles long plain-text and Markdown documents (up to 1,024 sentences per side, up from 64) with Markdown-aware block parsing, multi-pass refinement for merged or split sentences across both offline and channel embedding models, and cooperative cancellation when an in-flight local alignment is superseded. (5e0b1b2)
* **Launch at login setting:** Settings > General now includes a **Launch at login** switch backed by your operating system's login-item setting, showing an inline alert if reading or updating the system setting fails or still requires system approval. (320f354)

### Bug Fixes

* **Collapsed source after screenshot OCR:** Quick Translate now collapses the source editor after screenshot OCR deliveries, matching clipboard and selection translations. (35b81c8)
* **Long dictionary headword wrapping:** Long dictionary headwords in Quick Translate now wrap within the pane instead of overflowing and getting clipped. (2d083ba)
* **Collapsed source chevron alignment:** The expand chevron in Quick Translate's collapsed source bar now aligns to the trailing edge instead of sitting right next to the truncated first line. (363dbae)

## [0.9.0](https://github.com/pzyyll/langnext-app/compare/v0.8.0...v0.9.0) (2026-12-27)

### Features

* **PaddleOCR model management:** The PaddleOCR model card in Settings now matches the offline semantic model layout, showing a connecting state before downloads begin and adding **Open folder** to view the installed model directory in your system file manager and **Remove download** (with a confirmation dialog) to delete the downloaded PP-OCRv6 Small model files. Removing the model turns PaddleOCR off until you download it again. (f4b974f, 132e23a)

### Improvements

* **Expanded translation card surface:** Expanded Quick Translate result cards now sit on a subtle tinted surface so open results are visually distinct from both the source editor and collapsed rows. (e797948, 2f32e1c)
* **Dictionary drawer entry cards:** Full dictionary web entries in the Quick Translate drawer are now framed as padded, bordered cards on a light subtle surface so dictionary stylesheets with dark text stay legible even in dark mode. (6128a0c, 7c37c4c)

### Bug Fixes

* **Opening offline model folders:** Clicking **Open folder** for downloaded offline models no longer fails when triggered before the native reactive runtime has been entered. (0422cea)
* **Dictionary drawer reveal without source reflow:** Opening or closing the Quick Translate dictionary drawer now resizes the window once and smoothly reveals the drawer without reflowing the source editor, respecting reduced-motion preferences. (0b54671)
* **Dictionary drawer loading state:** Full dictionary web entries in the Quick Translate drawer now keep showing the loading state until the entry has loaded and its height is measured, instead of flashing an unmeasured card. (1469019)
* **Semantic model menu alignment:** Options in the Settings semantic model picker now align horizontally with the menu footer. (a4a6cba)

## [0.8.0](https://github.com/pzyyll/langnext-app/compare/v0.7.0...v0.8.0) (2026-12-27)

### Features

* **OpenAI-compatible embedding models for sentence alignment:** You can now add and filter Embedding models on OpenAI-compatible channels (using the OpenAI Embeddings API) and select them for Quick Translate sentence alignment alongside the offline Multilingual E5 Small model, with a redesigned semantic model picker and management layout in Settings. Selecting a channel model sends source text and translations to that channel for alignment, and provider charges may apply. (a18d63c, b9791ab, 250b01b, 1fee89f, 64edc46)
* **Source editor undo and redo:** Quick Translate's source editor now supports undo (`Ctrl+Z` / `⌘Z`) and redo (`Ctrl+Shift+Z` / `⇧⌘Z` or `Ctrl+Y` / `⌘Y`), starting a fresh edit history whenever a new translation or restored history item replaces the source text. (3000503)
* **Open offline model folder:** Sentence alignment settings now include an **Open folder** button to open the downloaded offline model directory in the system file manager (Explorer on Windows, Finder on macOS), with a toast notification if opening fails. (0637ab4, ed49ce2)

### Improvements

* **Quick Translate minimalist layout and collapsed source bar:** Collapsing the source editor now compacts it into a single-row bar with inline dictionary and speech controls on a subtle surface, while expanded translation cards sit on the primary background with softer dividers. (165ea5e)
* **Output card toggle animation:** Quick Translate output card toggle icons now animate smoothly between plus and minus when expanding or collapsing, respecting reduced-motion preferences. (f0709a4)
* **Sentence alignment highlight visibility:** Matched sentences in the Quick Translate source editor and translated output now use a clearer info-tinted highlight. (ea3fe76)
* **Inline result-card error notices:** Translation errors inside Quick Translate result cards are now displayed as structured inline notices instead of plain text. (bfe5a33)
* **Toast styling and status icons:** App-wide toast notifications now use tinted surfaces and distinct status icons for info, success, warning, and destructive states. (8627bf7)

### Bug Fixes

* **Source editor state across collapse:** Collapsing and re-expanding the Quick Translate source input now preserves the rich editor session instead of remounting it, keeping focus and caret behavior intact. (1857f0a)
* **Scrolling back through dictionary tabs:** Switching to an earlier dictionary source tab in Quick Translate now keeps part of the previous tab visible on the left so you can continue moving backward without manually scrolling. (7b7bd84)

## [0.7.0](https://github.com/pzyyll/langnext-app/compare/v0.6.1...v0.7.0) (2026-12-26)

### Improvements

* **Immediate configuration apply:** Importing a configuration backup or applying a Google Drive sync replacement now takes effect immediately and reloads active settings and live translation sessions without restarting the app. The pending-replacement and undo steps in Backup settings have been removed, and backup summaries now show change counts. (31a0c35)
* **Anki settings page:** The Wordbook Anki settings page has been redesigned with a status badge and enable toggle in the header, clearer Connection and Destination sections, simplified Connect/Reconnect actions, and an unsaved-changes indicator with a Discard action. (91045a2, da5ef7f)
* **Sentence alignment settings:** The semantic model download UI now displays the model size in MB, a connecting state before transfer starts, downloaded/total MB progress, and clearer download failure guidance, and its sentence alignment tooltip now matches other settings tooltips. (675bb49, 6d0b96a)
* **Dismissible capability notices:** Notices on capability pages are now grouped into one warning column and can be dismissed, with dismissed skipped-channel warnings remembered per capability and skipped count. (5644ee4)
* **Local dictionary index status:** Local dictionary indexing and failure indicators now appear beside the discovered dictionary heading instead of below the list. (47a257f)
* **Sidebar indicator motion:** The active destination bar in the sidebar now slides smoothly between items instead of jumping, respecting reduced-motion preferences. (40efba6)

### Bug Fixes

* **Broken model references and backup recovery:** Deleting an AI provider or model now cleans up references in AI presets and capability channels and blocks deletions that would leave a preset empty. Importing a valid backup can now also recover from corrupted local settings while preserving local-only channels (clearing saved credentials if the backup excludes them), with specific error messages for backup issues. (ef1c087)
* **Dictionary API backup and sync:** Exporting a configuration backup or capturing settings for sync no longer fails when a Dictionary API channel is configured. (6c61200)
* **Corrupted local sync data recovery:** When local Google Drive sync data becomes corrupted and unreadable, Sync settings now lets you rebuild the local sync data and re-check Google Drive without deleting local settings or Drive files, and shows clearer retry guidance when credential storage is temporarily unavailable. (a478945, 429ef65)
* **Quick Translate overlay clicks:** Clicking items in dropdowns, menus, or popovers that extend outside the Quick Translate popup window no longer closes the popup. (9311fb3)
* **Quick Translate pronunciation playback:** Dictionary pronunciation playback in Quick Translate now stays active until the audio clip finishes playing instead of ending immediately, while still stopping cleanly when interrupted or replaced. (ddd42c5)
* **Quick Translate footer divider:** Removed the duplicate divider line that appeared above the Quick Translate footer after the last translation card or history result. (8f38726)

## [0.6.1](https://github.com/pzyyll/langnext-app/compare/v0.6.0...v0.6.1) (2026-12-24)

### Improvements

* **Main window layout:** The main window is now a flat frame around an inset, rounded work sheet set 8px in from the right and bottom edges, with a slightly shorter 40px title bar. The title bar shows the current page, or "Integrations > section" and "Settings > section" for those pages, so page headings no longer take space inside the work area. Document translation and Image translation now keep their controls in a toolbar at the top of one workspace card. The selected sidebar destination is also marked by a short bar at the left edge of the rail. (2d97781)
* **Themes:** Light mode now uses the DaisyUI lofi theme and dark mode uses the DaisyUI dracula theme. Surfaces are flat, with 1px borders instead of drop shadows and smaller corner radii. (cebf089,7ea68cd)
* **Integrations actions:** On the Models, Presets, Language Detection, Dictionary, OCR and Text-to-Speech lists in Integrations, the add button now sits at the right of the title bar. Language Detection, Dictionary, OCR and Text-to-Speech also show an info icon next to the title with the priority hint. These controls are hidden while you view an item's details. (efaf4fa)
* **Selected toggle buttons:** A selected brand-style toggle button, such as an active toolbar toggle in Quick Translate, now uses a neutral highlight instead of a brand-colored tint. (f57dab9)

### Bug Fixes

* **Quick Translate focus:** When the Quick Translate window opened, the input could be focused before the window was active, so the caret could be missing. The input now gets focus once the window is active, and the caret shows so you can type right away. (bf58090)
* **App and tray icons:** The app and tray icons show the original LN artwork again. (2be64ec)

## [0.6.0](https://github.com/pzyyll/langnext-app/compare/v0.5.0...v0.6.0) (2026-12-22)

### Features

* **Dictionary API:** Add Dictionary API as a dictionary channel, with no API key needed. Choose Dictionary API v2 or Open Dictionary v3 and, if you want, a different base URL. Quick Translate shows the full entry, including etymology, pronunciations with recorded audio you can play, examples, translations, synonyms, antonyms and other related words. This dictionary lists English words only.
* **DeepSeek and Doubao speech:** Add DeepSeek and Doubao Speech 3.0 as text-to-speech channels. Choose Stella or Tide for DeepSeek, or pick a Doubao voice from the preset list. Backups and Google Drive sync include these channels and their saved keys.

### Improvements

* **Google Drive sync:** When the cloud copy differs from this computer, choose which copy to keep and see what each choice replaces. The wording now says which copy replaces the other, and device IDs and digests no longer appear. The note shown while Google Drive is disconnected is gone.
* **Sync and backup results:** Dismiss a finished sync or backup result when you no longer need it.
* **Reordering:** While you drag a row in Quick Translate or another vertical list, the other rows slide aside to show where it will land. The order is saved when you release.
* **History:** History icons in Document translation and Image translation now sit on a neutral background, so they look clearer.

### Bug Fixes

* **Quick Translate presets:** When automatic translation was off, adding a preset left the new card without a translation. The new card now translates the text already in the input.
* **Quick Translate input:** After you cleared the input on Windows or macOS, the caret could disappear. The caret now stays visible, and you can keep typing right away.
* **Switch labels:** A long switch label, such as the revoke option in the Google Drive disconnect dialog, could run past the edge of its row. Long labels now wrap inside the row.
* **Dictionary audio:** Some recorded dictionary pronunciations failed to play. More clips now play, including OGG files, and a failure still shows a message.

## [0.5.0](https://github.com/pzyyll/langnext-app/compare/v0.4.0...v0.5.0) (2026-12-20)

### Features

* **Document translation:** Use AI to translate PDF, DOCX, XLSX, PPTX, Markdown and TXT files. Follow progress, cancel a task or recover interrupted work.
* **Local backups:** Export settings, Quick Translate history or both to a JSON file. Preview changes before you replace settings or merge history. If you include API keys or other credentials, the file stores them in plain text.
* **Google Drive:** Sync settings across devices, turn on automatic sync and review conflicts before you apply changes.

### Improvements

* **Settings:** Find translation options under Translation and view details about Google's free language detector.
* **Updates:** Open the GitHub release page from the update dialog.

### Bug Fixes

* **Document translation:** You can now save over an existing file after you confirm the replacement.

## [0.4.0](https://github.com/pzyyll/langnext-app/compare/v0.3.1...v0.4.0) (2026-12-15)


### Features

* **ai:** register opencode-go provider and verify routing ([8882e1f](https://github.com/pzyyll/langnext-app/commit/8882e1f655a977fb01f1121b38cf70fbbbd2856f))
* **ai:** reuse official Pi providers and model facts ([df7cd67](https://github.com/pzyyll/langnext-app/commit/df7cd67469417ebd2b61740dbc7b5d6130b477e0))
* **ai:** share protocol thinking validation across editor and runtime ([c450600](https://github.com/pzyyll/langnext-app/commit/c450600f73cb9b9cdb51f8b891b446e716638dbd))
* **ai:** support multi-API factory routing and session propagation ([53ae2b9](https://github.com/pzyyll/langnext-app/commit/53ae2b9adba898df6aa76105689faf6f08a7523b))
* **document-translation:** show channel icon beside preset name ([42e810a](https://github.com/pzyyll/langnext-app/commit/42e810ab009a3f50a9ede8080357d314764ad30a))
* **image-translation:** use the OCR channel's own icon ([af26ab4](https://github.com/pzyyll/langnext-app/commit/af26ab4cc914294d9b77f77a992d097512576f1b))
* **models:** edit and persist reasoning levels ([e80a234](https://github.com/pzyyll/langnext-app/commit/e80a2349fedc06229f75c85410357e5d45ddf6e1))
* **models:** reveal saved API key from masked field ([d21e210](https://github.com/pzyyll/langnext-app/commit/d21e210fcaa390e5aab17feb3d54121b491320a7))
* **presets:** bind reasoning levels per model ([bade20f](https://github.com/pzyyll/langnext-app/commit/bade20fb1204cf1519ed12cf1486d9a8ed3d3a76))
* **presets:** redesign LLM models as draggable expandable list ([6d802ed](https://github.com/pzyyll/langnext-app/commit/6d802ed9c921d6a6773dde787c8e429ff548c2cc))
* **presets:** remove temperature/max-tokens and align preset layout ([5bc99eb](https://github.com/pzyyll/langnext-app/commit/5bc99eb0a9fa87b3ab7e5e9cbf3b4baba3f33714))
* **quick-translate:** add dot-wave translating indicator ([18da242](https://github.com/pzyyll/langnext-app/commit/18da2421b9ae33fcc5a4527422824ee8687e0a19))
* **settings:** unify AI model chain UI with per-model thinking levels ([74db2b4](https://github.com/pzyyll/langnext-app/commit/74db2b495d7cc6d594b7aaca030d03162182b757))
* **ui:** consolidate models, presets, and capabilities under integrations ([eb83376](https://github.com/pzyyll/langnext-app/commit/eb83376e82f306c755575d2159dfa72dff58b8e4))
* **ui:** unify credential fields with masked reveal ([890ccd7](https://github.com/pzyyll/langnext-app/commit/890ccd73db49394936905c498bd29e9817e38bb2))


### Bug Fixes

* **agent:** include effective tool model APIs in document recovery fingerprint ([b8d3e39](https://github.com/pzyyll/langnext-app/commit/b8d3e39e7817cc1f4ac69df43a3c3fd522c9417e))
* **ai:** align thinking choices with model and protocol constraints ([4592fdf](https://github.com/pzyyll/langnext-app/commit/4592fdfec7c4468e8d8470581926ac7cfa26081d))
* **ai:** constrain official OpenAI Chat thinking values ([4a589e1](https://github.com/pzyyll/langnext-app/commit/4a589e1d48ebe6a42142879109dca4d6c8f6c52c))
* **ai:** convert OpenCode Go Messages effort for deepseek-v4.1-flash ([2788e81](https://github.com/pzyyll/langnext-app/commit/2788e819410df99b3a921fc71e3aca94e5f81bd1))
* **ai:** declare managed session headers on provider definitions ([724af10](https://github.com/pzyyll/langnext-app/commit/724af100523764be5d07ecce1f2f10992c005bf9))
* **ai:** deliver mapped thinking values across all protocols ([7f3d6dc](https://github.com/pzyyll/langnext-app/commit/7f3d6dc98695817d6de86b047d5eb9f40818aed5))
* **ai:** derive thinking levels from the effective Pi model ([894c5cc](https://github.com/pzyyll/langnext-app/commit/894c5ccc77dfee1495c032be235c5d94c4f4dc1e))
* **ai:** enforce model-specific thinking values on official OpenAI Chat ([b606a99](https://github.com/pzyyll/langnext-app/commit/b606a9994194739d1a8b32eb1586f6a6d4c28d0d))
* **ai:** honor custom thinking table when built-in reasoning is false ([59a6ce9](https://github.com/pzyyll/langnext-app/commit/59a6ce93f1bd5200f887bcd1a7b0edf0473dcf3e))
* **ai:** honor saved model facts and thinking levels ([205bd74](https://github.com/pzyyll/langnext-app/commit/205bd745322a22f897a47fb4c90697a80267b190))
* **ai:** preserve Gemma 4 thinking levels with uppercase catalog values ([be43eec](https://github.com/pzyyll/langnext-app/commit/be43eec320aea016df038a1c655c444f2358ed44))
* **ai:** reject incomplete and refused generations ([e7ced4e](https://github.com/pzyyll/langnext-app/commit/e7ced4e8ef0fd84bbc6afbb01f7632cb3253a642))
* **ai:** reject prototype keys in executable API capabilities ([1bb2d26](https://github.com/pzyyll/langnext-app/commit/1bb2d26520bebf0807ba03c8cbe25a60b21e54e7))
* **ai:** require explicit mappings for extended thinking levels ([e01e708](https://github.com/pzyyll/langnext-app/commit/e01e70808e31ebf11d5cdfdbf2dd27f61a664376))
* **ai:** send DeepSeek Messages adaptive effort on the official root ([213c3a0](https://github.com/pzyyll/langnext-app/commit/213c3a00fe75155192398c5e95c96caafe0ef7b9))
* **ai:** separate default reasoning from explicit off payloads ([356c8c0](https://github.com/pzyyll/langnext-app/commit/356c8c012e1878bf72d2ae854f49daf928f3947a))
* **ai:** share the effective thinking model with presets and translation ([f4c072c](https://github.com/pzyyll/langnext-app/commit/f4c072cc1b36b020f75993dd06e6d097cafcae2c))
* **ai:** stop falling back to official catalog when saved model facts are null ([1caaf8b](https://github.com/pzyyll/langnext-app/commit/1caaf8bf143380e49978fbf49af28977aa3dd88b))
* **document-translation:** own local document handles per job run ([118bfbd](https://github.com/pzyyll/langnext-app/commit/118bfbd1117fe2d4e3f6e8cbb866564fa40b81e2))
* **document-translation:** rename native API route to document API ([5f17fc4](https://github.com/pzyyll/langnext-app/commit/5f17fc400dcb9119f75fa254c785fbd074339ae2))
* **image-translation:** reset running state when restoring history ([74ccf9f](https://github.com/pzyyll/langnext-app/commit/74ccf9fd6c9868eae12585e5097ceab372aac13f))
* **models:** normalize missing thinking fields when opening model config ([23400d0](https://github.com/pzyyll/langnext-app/commit/23400d00d2e47d43cb2d43fa38f058af688218dc))
* **models:** unify model fetching copy ([96f2392](https://github.com/pzyyll/langnext-app/commit/96f2392cb1282a864303e4ec0775d8d1ea6ed917))
* **translation:** honor cancellation during Google Cloud usage recording ([b73dcb5](https://github.com/pzyyll/langnext-app/commit/b73dcb5ad0725e0ad50a330b233cf153772b9fab))
* **translation:** keep failure causes across model fallback ([544a94e](https://github.com/pzyyll/langnext-app/commit/544a94ecdd8cbf93e3d50d6653d1593fc176b511))
* **ui:** display raw pi-ai thinking level names without localization ([f692aa3](https://github.com/pzyyll/langnext-app/commit/f692aa3709da2883464c96b05949ebaf4ac21e4c))


### Reverts

* **quick-translate:** restore D dot-wave timing ([b13ee6e](https://github.com/pzyyll/langnext-app/commit/b13ee6e25526ec6b44589593bf0a56775974e774))

## [0.3.1](https://github.com/pzyyll/langnext-app/compare/v0.3.0...v0.3.1) (2026-12-12)


### Bug Fixes

* **selection:** read focused windowless documents and allow copy fallback ([8119d83](https://github.com/pzyyll/langnext-app/commit/8119d83d965162bf92a96e2da9252e800117ee3e))

## [0.3.0](https://github.com/pzyyll/langnext-app/compare/v0.2.1...v0.3.0) (2026-12-10)


### Features

* **app:** assemble built-in feature modules at startup ([9927a2e](https://github.com/pzyyll/langnext-app/commit/9927a2eef7dc3a866fdfea28e13ce68466bef2a4))
* **deepl:** translate documents through the file protocol ([ce4c104](https://github.com/pzyyll/langnext-app/commit/ce4c10483b2d605b62df03ca792af5f749b3a549))
* **document-translation:** add local TXT, Markdown, and DOCX translation ([170f882](https://github.com/pzyyll/langnext-app/commit/170f882d1fc9e668246c6c1902d5bd1c24e66014))
* **document-translation:** add the document page to the main window ([fa5b33c](https://github.com/pzyyll/langnext-app/commit/fa5b33cd9895ea7231cabcca43a3390bd2ce922c))
* **document-translation:** redesign onboarding and workspace UI with quota and history ([d378de3](https://github.com/pzyyll/langnext-app/commit/d378de323d94c64b2d4b989afeea00483a091b33))
* **document-translation:** run one document job without resubmitting it ([30c0a83](https://github.com/pzyyll/langnext-app/commit/30c0a8310343181ab5d9807920139ec7fc0fc364))
* **document-translation:** store recent history in SQLite ([a240265](https://github.com/pzyyll/langnext-app/commit/a240265bccc6551d9173cc5b5a9e790d9dbddfb7))
* **document-translation:** streamline UI, support auto target, and unify page layout ([45b29b4](https://github.com/pzyyll/langnext-app/commit/45b29b449cb3b7652f89566ad7d325abfff64094))
* **http:** send document calls without logging their contents ([d9d80b7](https://github.com/pzyyll/langnext-app/commit/d9d80b769bdb888f2eec734f410f622f4b5f77f7))
* **image-translation:** add Images page with positioned OCR and composed results ([b3cdf9a](https://github.com/pzyyll/langnext-app/commit/b3cdf9a73350f4a0746aff8f49f05e25b5ad9d34))
* **image-translation:** add the Images page ([51b337e](https://github.com/pzyyll/langnext-app/commit/51b337e76cee98eb5862e54b0193154019b6c820))
* **image-translation:** align the empty Images dropzone with the prototype ([503f1a5](https://github.com/pzyyll/langnext-app/commit/503f1a57fe8e6323104d7b51003b08874b63038a))
* **image-translation:** align the Images page with the supplied prototype ([8026f8f](https://github.com/pzyyll/langnext-app/commit/8026f8ff2c9166dbb0e6297a7a4d6296c6c96cc6))
* **image-translation:** animate unified translation progress and preview stage ([f50bf94](https://github.com/pzyyll/langnext-app/commit/f50bf9491742256b33c8ae05fb87809e89936b7d))
* **image-translation:** keep the toolbar choices across launches ([0d24efb](https://github.com/pzyyll/langnext-app/commit/0d24efb41bb4f4d48605e4f791d20ce5b85f2848))
* **integrations:** hide the document receipt inside the job ([90b280d](https://github.com/pzyyll/langnext-app/commit/90b280dde07c77456ce3dfbb1ffb74a2231bb725))
* **integrations:** register Anki as a wordbook destination ([6610af3](https://github.com/pzyyll/langnext-app/commit/6610af3c1fd14340fddc5f939b7936d36f3d6321))
* **integrations:** register DeepL document translation ([32b930b](https://github.com/pzyyll/langnext-app/commit/32b930b8db27bd5f3ed51d833394bf0d4b22dcc7))
* **platform:** open and save document files locally ([65958b1](https://github.com/pzyyll/langnext-app/commit/65958b17d13d290539b6794b3ed0f1ff74ef522a))
* **presets:** opt DeepL presets into document translation ([98dff81](https://github.com/pzyyll/langnext-app/commit/98dff81b2b437d3c5491af5afbfbdb5488c10af3))
* **quick-translate:** blink a block cursor while a reply streams ([c360688](https://github.com/pzyyll/langnext-app/commit/c36068804730bc78ca19afe0214d7453eff2727f))
* **settings:** host Wordbook destinations from the integration registry ([dafd9d0](https://github.com/pzyyll/langnext-app/commit/dafd9d0f531216de8cb6ead887f8dcda8a11540a))
* **settings:** render sections from assembled feature modules ([425cc90](https://github.com/pzyyll/langnext-app/commit/425cc90976c8c54dbea9dc0f9224358ee4f230f1))
* **sidebar:** put documents and images above channels ([6e6eef6](https://github.com/pzyyll/langnext-app/commit/6e6eef6523235620720b5960ec2b42ce149e5ad5))
* **wordbook:** dispatch collection to one selected destination ([d7124ce](https://github.com/pzyyll/langnext-app/commit/d7124ce042280e483b3e77226c0a5169f0aebe9b))


### Bug Fixes

* **document-translation:** ask to turn on the switch when an account exists ([b7394c8](https://github.com/pzyyll/langnext-app/commit/b7394c85dc7f53248f0360e067a214b55845e95c))
* **document-translation:** fall back when the Markdown handler fails ([3741fee](https://github.com/pzyyll/langnext-app/commit/3741feef54c39a39d61a4886f6f7b0445ed1677d))
* **document-translation:** open Markdown results and remove duplicate hints ([ff36e52](https://github.com/pzyyll/langnext-app/commit/ff36e52a4035cea051928cecafe29008ae76fcf2))
* **document-translation:** open Markdown results in a text editor ([57d2a55](https://github.com/pzyyll/langnext-app/commit/57d2a55aac0a80da3e6585a0954d082355e9277a))
* **http:** keep text request records valid for multipart uploads ([b9a35a6](https://github.com/pzyyll/langnext-app/commit/b9a35a64d970c6315fcecef7a2dd24fbf626d88a))
* **image-translation:** save the translated copy with the image's own extension ([b85c6c6](https://github.com/pzyyll/langnext-app/commit/b85c6c6bffffa49f4204812f6aee088957bbca58))
* **image-translation:** trim the empty hint and keep the history row inside its card ([1e856cf](https://github.com/pzyyll/langnext-app/commit/1e856cf813adadd835b1994f23d59db29fda9e8f))
* **settings:** keep the TTS sample and Save on one row ([5cb6c87](https://github.com/pzyyll/langnext-app/commit/5cb6c872fc7d46295289bc78bc59845435313439))
* **shell:** open the first rail destination on startup ([34261bf](https://github.com/pzyyll/langnext-app/commit/34261bff9d015e0304eb3c1c5de6befc525e3b0b))
* **sidebar:** use solid icons for selected document and image ([5035e0f](https://github.com/pzyyll/langnext-app/commit/5035e0f8ba1bf36b74d6646d44d7499e7523b6a4))
* **sidebar:** use the lined document icon for documents ([f5c1e70](https://github.com/pzyyll/langnext-app/commit/f5c1e7068aa44323d4a79c0304b0d17c612865d0))
* **wordbook:** discard replies for a changed destination ([342580c](https://github.com/pzyyll/langnext-app/commit/342580c716d09b185d376293f3098c66b60dc191))
* **wordbook:** hide collection for unreadable credentials ([b476de0](https://github.com/pzyyll/langnext-app/commit/b476de002a80442cb2943a615bf21d17ab2f30e4))
* **wordbook:** propagate unexpected destination load failures ([f9a5033](https://github.com/pzyyll/langnext-app/commit/f9a5033bdc01ff210952ab9b49ec4c41845a4c01))

## [0.2.1](https://github.com/pzyyll/langnext-app/compare/v0.2.0...v0.2.1) (2026-12-08)


### Features

* **update:** enable signed in-app updates: the app reads `latest.json` from the newest GitHub release, checks it with the packaged public key, and installs the platform archive on restart or quit

### Build System

* name the Windows release assets after their version and sign the update manifest in the release job

## [0.2.0](https://github.com/pzyyll/langnext-app/compare/v0.1.1...v0.2.0) (2026-12-08)


### Features

* **macos:** pick dictionary files with the system panel ([62dc076](https://github.com/pzyyll/langnext-app/commit/62dc076e921f4f08b834cce6f20df78135681f95))
* **macos:** run local OCR and sentence alignment on Intel Macs ([e09a646](https://github.com/pzyyll/langnext-app/commit/e09a6469a9b39a9b6052aca0d65cc8db3bf0194b))
* **macos:** show sentence alignment where the model runs ([5dfd22d](https://github.com/pzyyll/langnext-app/commit/5dfd22dc3dcb6048326f278cb195df2564f92290))
* **settings:** show every macOS permission with its state ([ab3c8e7](https://github.com/pzyyll/langnext-app/commit/ab3c8e7e489bfccfda15a7b3f6aca56861b84703))
* **updater:** add Check for Updates menu entry ([e660d2f](https://github.com/pzyyll/langnext-app/commit/e660d2f4c66637676b4c13007c0e8568614a32d5))


### Bug Fixes

* **build:** link the Clang runtime for Apple Silicon ONNX Runtime ([87e1946](https://github.com/pzyyll/langnext-app/commit/87e19461bdb0357e1202a35a01b256f6b225115b))
* **macos:** capture the rectangle the window server reports ([e871968](https://github.com/pzyyll/langnext-app/commit/e8719686cbf5592fefb5a0bac46f05f278ca0248))
* **macos:** capture the screen after the selection surface closes ([bdf4941](https://github.com/pzyyll/langnext-app/commit/bdf494190d33668ffd3eae81b40c56d5ec809a73))
* **macos:** dim the selection surface with a valid color ([a36d027](https://github.com/pzyyll/langnext-app/commit/a36d02711ac4bf8e7c666c3f575bf8a1f3470881))
* **macos:** end the selection where the button is released ([9de9782](https://github.com/pzyyll/langnext-app/commit/9de9782ea4fcfe27c7cd7e25c42525e079421b0e))
* **macos:** gate PaddleOCR and alignment on the host architecture ([f94838f](https://github.com/pzyyll/langnext-app/commit/f94838f3a3efc63df2b368a7d9e86d9d7eb731e4))
* **macos:** grant the overlay windows the selection surface needs ([a4869b6](https://github.com/pzyyll/langnext-app/commit/a4869b6b981dfc8d094199ec0f79953dd93a79ac))
* **macos:** inset app icon to 824px squircle per NSH and Apple guidelines ([070eb4e](https://github.com/pzyyll/langnext-app/commit/070eb4e1b7fce5e169fd7c9e6519e4c67411a0af))
* **macos:** let the alignment model download on Apple Silicon ([6d9c796](https://github.com/pzyyll/langnext-app/commit/6d9c796720b1f2fa00781d5492201c10d4a5015a))
* **macos:** let the selection surface take the pointer and fill its window ([efaa080](https://github.com/pzyyll/langnext-app/commit/efaa080deb6160ee6f859dace5f178de1904b58d))
* **macos:** mount the screen selection surface in the app ([39602e4](https://github.com/pzyyll/langnext-app/commit/39602e4698ac4fb5beae785c6abd7fd7739828ef))
* **macos:** read the selection the drag named, not the app's own focus ([84212c5](https://github.com/pzyyll/langnext-app/commit/84212c5122f20345f8431bb2dd11c08f9558776d))
* **macos:** run the event tap's loop so the double-copy arrives ([cdc6634](https://github.com/pzyyll/langnext-app/commit/cdc6634483bdf65823058a9360165d8c228a5ea8))
* **macos:** say which keys the app's own selection surface reads ([0043a7d](https://github.com/pzyyll/langnext-app/commit/0043a7de932251526d216019b340634153c84ce3))
* **macos:** take the release from the mouse while it drags ([963862d](https://github.com/pzyyll/langnext-app/commit/963862d2417852b82d53165eae338f505f115bad))
* **quick-translate:** name Input Monitoring when double copy cannot start on macOS ([f9aaf67](https://github.com/pzyyll/langnext-app/commit/f9aaf67a1c5e0eea4e30f757a0dcd79a22cfa751))
* **screen-capture:** align macOS overlay mask and dashed border with Windows ([8d07e43](https://github.com/pzyyll/langnext-app/commit/8d07e43ec78be39ed184cbdc6a374c65e35072bb))
* **settings:** use card foreground color on permissions card labels ([2a8b5b2](https://github.com/pzyyll/langnext-app/commit/2a8b5b29c58f70a2067c04545ecbfc18905b364a))
* **updater:** use compact themed update dialog ([51282b5](https://github.com/pzyyll/langnext-app/commit/51282b56575eac8cf09644bcf8fa9a0b3cf8717c))

## [0.1.1](https://github.com/pzyyll/langnext-app/compare/v0.1.0...v0.1.1) (2026-12-07)


### Bug Fixes

* **dictionary:** avoid reloading HTML entry when drawer notice state changes ([cee1347](https://github.com/pzyyll/langnext-app/commit/cee134799b20ed289bcfecc407894213a9e93309))
* **dictionary:** move drawer error notices below tabs as dismissible banners ([37db33e](https://github.com/pzyyll/langnext-app/commit/37db33e9cd1a9e8ad6407b3a2d60108c831941b7))
* **quick-translate:** unify output surface background and keep last card divider ([fceb019](https://github.com/pzyyll/langnext-app/commit/fceb019df0b77c23aa6b9cdcebbcde50caa2cfdd))
* **sentence-alignment:** save the semantic model under models ([638d0e4](https://github.com/pzyyll/langnext-app/commit/638d0e420f76e01340820ac1402024c13554a084))
