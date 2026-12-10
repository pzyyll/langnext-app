# Document Translation UI Redesign & Feature Completion

## Overview

Redesign the two primary states of the Document Translation page (`src/features/document-translation/page.tsx`) to align with the two target design mockups while preserving Langnext's slate-and-paper design system (`DESIGN.md`), token architecture (`theme.json`), and NSH Design Guides.

## Task Analysis

1. **Primary task**: Translate a local document (`PDF`, `DOCX`, `PPTX`, `TXT`) via an authorized DeepL account and save the layout-preserved result to a new file.
2. **Screen 1 (Onboarding / Setup Required)**:
   - Shown when no eligible DeepL account has document translation enabled.
   - Displays a centered onboarding card with clear state heading (`Set up a DeepL account` or `Turn on document translation`), direct DeepL setup/enable dialog (`DeepLSetupDialog`), secondary link to `Presets`, a locked dropzone preview bar, and 3 concise workflow step cards (`Bind account`, `Choose target language`, `Keep layout on export`).
3. **Screen 2 (Translation Workspace)**:
   - Top toolbar: DeepL account selector, live remaining-character quota badge (loaded on explicit check, account switch, or after translation; never reads the secret key on initial page open), and unified source -> target language bar with swap button.
   - Main card: Large dashed drag-and-drop / picker zone (with selected file details, indeterminate progress during upload/translation/saving, ready/saved badges, and inline notices for errors/retries) above a structured card footer showing status/billing guidance and the single primary action CTA.
   - Bottom section: `Recent translations` list (`documentHistoryStore`, persisted under `Storage`) showing saved file name, language pair, billed characters (or size), relative timestamp, and direct `Open` (`AppPathsNative.openFile`) plus folder/remove overflow actions.
4. **Missing Features Added**:
   - Support `.pptx` and `.txt` alongside `.pdf` and `.docx` across native file reading/saving, TS file validation, DeepL MIME mapping, and UI format badges.
   - In-page `DeepLSetupDialog` for connecting a DeepL key or opting in an existing DeepL account directly from Screen 1.
   - Live DeepL remaining quota badge (`deepLUsageStore`) in Screen 2's toolbar.
   - Explicit language swap in the unified language pair bar.
   - Persistent `Recent translations` history (`documentHistoryStore`) and native `AppPathsNative.openFile` to open translated documents directly.

## Motion Inventory

Every state change on the Document Translation screens uses shared tokens from `src/components/motion.ts`:

| Change | Tool & Tokens | Reduced Motion |
| --- | --- | --- |
| Buttons pressed & hovered (`前往设置 DeepL`, `管理翻译预设`, `选择本地文件`, `开始翻译`, `另存为`, `打开译文`, `翻译另一个`, `查看额度`, `交换语言`) | `motion.pressScale` (`duration-150`, `ease-out`, `active:scale-95`) | `motion-reduce:duration-0 motion-reduce:scale-100` (instant, no scale) |
| Account, language selectors & row overflow menus | `motion.navigationFeedback` on trigger; `motion.popupEnter` (`150ms`, `easeOut`, `opacity [0, 1]`, `translateY [-4, 0]`) / `motion.popupHidden` on popup | Instant open/close (`translateY: 0`, `duration-0`) |
| Quick DeepL setup / opt-in dialog (`AppDialog`) | `motion.dialogAnimation` (`"fade"`) | Instant show/hide |
| Dropzone drag-over highlight (`document-drop`) | `motion.navigationFeedback` (`transition-colors duration-150 ease-out`) | Instant border/surface change |
| Inline notices (`InlineNotice`) & newly arrived workspace panels | `createMotion({ enter: motion.popupEnter })` (`150ms`, `easeOut`) | Instant appearance |
| Active upload / translation / saving indicator | `Progress` `indeterminate` native animation + `statusPulse` (`1300ms`, `easeInOut`) on active status icon | Static progress bar & resting opacity (`reducedOpacity: 1`) |
