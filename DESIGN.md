# Design System: Langnext

`DESIGN.md` is the Stitch design system for Langnext: the visual theme, palette, typography, component styling, and layout rules the app draws its screens with. It is extracted from `theme.json`, `nsh.json`, and the shared components in `src/components/ui`, and covers both light and dark themes. Upload it with `stitch upload design DESIGN.md`.

## 1. Visual Theme & Atmosphere

A quiet, flat desktop translator pairing the DaisyUI `lofi` light theme with the DaisyUI `dracula` dark theme, sharing the same flat geometry (`--radius-box: 0.5rem`, `--radius-field: 0.25rem`, `--radius-selector: 2rem`, `--border: 1px`, `--depth: 0`, `--noise: 0`). The window is a flat `base-300` chrome frame (`#EBEBEB` light / `#1F202A` dark) around an inset floating `base-100` work sheet (`#FFFFFF` light / `#282A36` dark): a 40px context-aware hidden title bar, a narrow icon rail with a leading primary active indicator, and one `rounded-lg` (8px) work sheet inset 8px from the right and bottom window edges holding flat `1px`-bordered cards. Surfaces step strictly through each theme's `base-300` → `base-200` → `base-100` stops, separated by `1px` hairlines with zero drop shadows. Density is compact but breathable: 36px controls, 14px interface text, 24px card padding. Light mode stays strictly monochrome outside semantic status (`info`, `success`, `warning`, `error`); dark mode uses Dracula's exact pink/purple/orange/cyan/green/yellow/red tokens with each tone's high-contrast `*-content` ink. Both themes are first-class.

## 2. Color Palette & Roles

Every color is derived strictly from the DaisyUI `lofi` (light) and `dracula` (dark) OKLCH palettes in `theme.json`; hex values below are sRGB references. Each pair reads light (`lofi`) / dark (`dracula`).

### Primary Foundation

- **Chrome (`#EBEBEB` / `#1F202A`, `sidebar`)**: title bar and navigation rail frame (`base-300`).
- **Paper (`#FFFFFF` / `#282A36`, `background`)**: work surface and dialog body (`base-100`).
- **Card (`#FFFFFF` / `#282A36`, `card`)**: flat `1px`-bordered cards, selected rail items, and dialogs (`base-100`).
- **Rail (`#F5F5F5` / `#232530`, `surface-rail`)**: the master list column of Integrations and Settings (`base-200`).
- **Subtle (`#F5F5F5` / `#232530`, `surface-subtle`)**: inset toolbars, result cards, and quiet table headers (`base-200`).
- **Control Well (`#FFFFFF` / `#232530`, `surface-control`)**: resting input, select, and field fills (`base-100` / `base-200`).
- **Popover (`#FFFFFF` / `#282A36`, `popover`)**: menus, selects, tooltips, and toasts (`base-100`).
- **Structure**: `1px` hairlines in black 12% / `#F8F8F3` 12% (`border`), input borders in black 20% / `#F8F8F3` 20% (`input`), and a scrim of black 40% / `#1F202A` 65% (`overlay`).

### Accent & Interactive

- **Primary (`#0D0D0D` / `#FF79C6`, `primary`)**: solid primary buttons, checked switch tracks, active indicator, and light-mode focus rings (`ring`).
- **Brand (`#0D0D0D` / `#FF79C6`, `brand`)**: brand emphasis mapped to `primary` so no color outside `lofi` or `dracula` appears.
- **Brand Soft (`#EBEBEB` / `#FF79C6` 16%, `brand-soft`)**: selected brand chips and matched sentence highlights.
- **Focus Ring (`#0D0D0D` / `#BD93F9`, `ring`, `sidebar-ring`)**: keyboard focus ring (`primary` in light, Dracula `secondary` purple in dark).
- **Hover / Selection (`#EBEBEB` / `#414558`, `accent`, `selection`)**: pointer hover, selected rows, and dropdown highlights (`base-300` / `neutral`).
- **Muted Fill (`#F5F5F5` / `#414558` or `#232530`, `secondary`, `muted`)**: neutral badges and buttons use `secondary` (`base-200` / `neutral`); quiet surfaces and dialog footers use `muted` (`base-200`).

### Typography & Text Hierarchy

- **Primary Ink (`#000000` / `#F8F8F3`, `foreground`)**: primary text and icons (`base-content`).
- **Muted Ink (black 55% / `#D6D7DB` 72%, `muted-foreground`)**: metadata, placeholders, captions, and field labels.
- **Rail Muted (`#262626` / `#D6D7DB` 78%, `sidebar-foreground`)**: inactive navigation icons and their tooltips.
- **On Primary Ink (`#FFFFFF` / `#16050E`, `primary-foreground`)**: text and icons on the primary fill (`primary-content`).
- **Neutral Secondary Ink (`#1A1919` / `#D6D7DB`, `secondary-foreground`)**: text and icons on neutral secondary fills (`secondary-content` in light / `neutral-content` in dark).

### Functional States

- **Info (`#5FCFDD` / `#8BE9FD`, ink `#031011` / `#071316`)**, **Success (`#69FEC3` / `#51FA7B`, ink `#04160E` / `#021505`)**, **Warning (`#FFCE69` / `#F1FA8C`, ink `#170F04` / `#141507`)**, **Destructive (`#FF9181` / `#FF5555`, ink `#180706` / `#160202`)**: solid badges use the tone fill with its dark `*-foreground` ink; inline notices pair a `1px` tone border with a tinted fill and `*-ink` icon; standalone status text uses `*-ink` (`*-content` in light for contrast, the semantic tone itself in dark).

## 3. Typography Rules

- **Interface font**: the platform UI font by default (Segoe UI on Windows, SF on macOS). Settings → Appearance → Font can switch the whole app to the bundled **Google Sans** (Regular 400, Medium 500, SemiBold 600, Italic 400) or to an installed family. CJK text falls back to `Microsoft YaHei UI`, then `Segoe UI`, then `sans-serif`.
- **Scale** (`16px` root): `text-xs` 12/16 for captions and badges; `text-sm` 14/20 for labels, body copy, buttons, inputs, and dialog text; `text-base` 16/24 for card headings (`font-semibold`); `text-lg` 18/28 for settings section headers and breadcrumbs (`font-semibold`); `text-2xl` 24/32 for page and empty-state titles (`font-semibold`).
- **Weights**: 400 body, 500 labels and dialog titles, 600 headings.
- **Numerals**: `tabular-nums` for byte counters, usage numbers, and statistics.
- No uppercase transforms, tracking changes, or decorative font weights.

## 4. Component Stylings

- **Buttons**: 36px (`md`), 32px (`sm`), and 24px (`xs`) heights, with 32/28/24px icon squares; `4px` (`--radius-field`) radius for `md`, `sm`, `xs`, `nav`, and `row` (`8px` for `card`); 14px medium labels, 12px for `xs`; zero drop shadows (`--depth: 0`). `primary` fills `primary` with inverted text; `secondary` uses the muted fill; `outline` uses the card fill behind the `1px` input border; `ghost`, `brand-ghost`, and `nav` suit toolbars and the rail; `destructive` comes filled, outlined (`destructive/15` fill + `destructive` border + `destructive-ink` text), and ghost (`destructive-ink`). Hover deepens the fill, press deepens it further or darkens to `border`, focus draws a 2px ring, and disabled is 50%. Regular buttons scale to 95% on press for 150ms; rail and list rows use color feedback instead.
- **Cards**: `8px` (`--radius-box`) radius, `1px` border, card fill, 24px padding, 20px stack gap, and zero drop shadow (`--depth: 0`). The `subtle` variant uses `surface-subtle` with no padding.
- **Dialogs**: one centered modal at 320 (`xs`), 384 (`sm`), 448 (`md`), or 512 (`lg`) px wide, `8px` radius, `1px` `input` border, `background` fill, and zero shadow; a header with 20px horizontal and 12px vertical padding around a 14px medium title; a scrollable body with 20px padding, 16px gaps, and a 384px maximum height; a `muted` footer with right-aligned actions. The backdrop is the 40% scrim, and the modal fades in and out. Escape and backdrop press dismiss unless the action is busy.
- **Inputs**: 36px (`md`) or 32px (`sm`) tall, `4px` radius, `surface-control` fill, and the `1px` input border; focus switches to the card fill and draws the 2px ring; 14px or 12px text, 14px leading icons, and a 28px inline clear button.
- **Selects, menus, popovers**: an `8px`-radius flat floating `popover` surface with a `1px` `input` border, 4px padding, and `4px`-radius items with 12px horizontal and 8px vertical padding; open and close fade with a 4px rise over 150ms.
- **Switches & checkboxes**: pills and circles (`--radius-selector: 2rem`). Switches use a 40×20 track (32×18 small) with a `1px` `input` border, `background` fill, and a `primary` thumb that inverts to `primary-foreground` on a `primary` track when checked. Checkboxes are circular (`rounded-full`).
- **Badges**: 12px medium text in a full pill (`rounded-full`) using solid `lofi` status fills with dark `*-foreground` text, icons, and 6px dots.
- **Progress**: an 8px (`md`) or 6px (`sm`) `muted` track with a `primary` indicator; indeterminate sweeps a third-width bar continuously across the track (resting under reduced motion), and status text is 12px tabular.
- **Navigation rail**: 56px wide, with 36px square icon buttons at a `4px` (`sidebar`) radius and 20px icons; hover is `sidebar-foreground` at 10%, press at 15%, and the selected destination pairs a leading 4px `brand` pill indicator with a `1px`-bordered `sidebar-accent` tile. Labels appear in right-side tooltips (`8px` radius).
- **Shared interaction states**: hover `accent`, press `border` or a 90% fill, focus the 2px `ring`, selection `selection` or `brand-soft`, disabled 50%; color and opacity transitions run 150ms ease-out, page content fades in over 200ms, and reduced motion makes all of it instant.

## 5. Layout Principles

- **Desktop canvas**: 1040×720 default and 720×520 minimum; a 40px context-aware hidden title bar with the app icon menu at the left, the active page or section breadcrumb aligned to the work sheet's leading edge, and system window controls inset by the native caption metrics.
- **Frame**: flat `sidebar` chrome holds a 56px icon rail and one floating work sheet inset 8px from the right and bottom window edges (`8px` radius, `1px` `border`, no shadow); switching destinations fades the content in place without moving the leading edge.
- **Unified workspace cards** (Document Translation, Images): each page opens directly inside the floating sheet with a single `8px`-radius card integrating a `surface-subtle` toolbar band (preset/route/OCR selectors and a harmonized `4px`-radius language bar), a concentric dashed dropzone or comparison body, and an action footer.
- **Split pages** (Integrations, Settings): a draggable master rail of 180–360px (default 240px, compact 192px below an 860px window width) beside a detail pane of at least 400px; each page remembers its rail width. Duplicate top titles are omitted from both rails and from Settings detail because the window title bar carries the section breadcrumb.
- **Content column**: centered, `max-w-5xl` (1024px) for Document Translation and Images or `max-w-4xl` (896px) for Integrations and Settings, with 24px horizontal padding (16px compact). Integrations list views place capability priority info tooltips and primary `+ Add` actions (24px `xs` button) directly in the 40px window title bar, leaving the detail sheet headerless, while item counts for Models and Presets appear as trailing pill badges on their navigation rows in the Integrations rail; sub-detail editors (`ChannelEditor`, `PresetEditor`) and capability channel breadcrumbs retain their inline 48px (`h-12`) header.
- **Spacing**: a 4px grid with 4, 8, 12, 16, 20, 24, 32, and 40px steps; cards pad 24px, dialogs 20px, and controls 8–16px horizontally. Arbitrary pixel values stay out of the styles.
- **Radii**: `4px` (`--radius-field`) for buttons, inputs, selects, and nav rows; `8px` (`--radius-box`) for cards, dialogs, popovers, and the work sheet; `full` (`--radius-selector`) for badges, switch tracks/thumbs, and checkboxes.
- **Quick Translate popup**: 420×360 at open with a 340×120 minimum; one flat vertical stream of source field, result cards, and footer toolbar, and a dictionary drawer that docks below while the window resizes to fit and keeps the source field in place.

## 6. Design System Notes for Stitch Generation

- **Atmosphere keywords**: daisyui lofi light monochrome and daisyui dracula dark theme, flat surfaces over base-300 chrome, crisp 1px borders, zero drop shadows (`--depth: 0`), zero noise (`--noise: 0`), tight 4px/8px corners paired with circular checkboxes and pill badges, status chips with dark ink.
- **Canonical colors (`lofi` light / `dracula` dark)**: background `#FFFFFF`/`#282A36`, card `#FFFFFF`/`#282A36`, sidebar `#EBEBEB`/`#1F202A`, surface-rail `#F5F5F5`/`#232530`, foreground `#000000`/`#F8F8F3`, primary `#0D0D0D`/`#FF79C6` (ink `#FFFFFF`/`#16050E`), secondary `#F5F5F5`/`#414558` (ink `#1A1919`/`#D6D7DB`), focus ring `#0D0D0D`/`#BD93F9`, chart accents (`#BD93F9`, `#FFB86C` in dark), info `#5FCFDD`/`#8BE9FD`, success `#69FEC3`/`#51FA7B`, warning `#FFCE69`/`#F1FA8C`, destructive `#FF9181`/`#FF5555`, hairline black 12% / `#F8F8F3` 12%.
- **Component prompts**: a 1040×720 flat utility translator window with a 40px `base-300` title bar showing the active page or breadcrumb, a 56px icon rail with a leading `primary` active bar, an 8px-inset 8px-radius floating `base-100` work sheet behind a 1px hairline with no shadow, and a unified workspace card whose `base-200` toolbar band sits above the dashed dropzone; 36px primary buttons (`#0D0D0D` light / `#FF79C6` dark) with 4px radius and 14px medium labels; pill badges in flat info/success/warning/error with dark text.

## 7. Motion Inventory

### Quick Translate — pending result

| Change                                       | Motion                                                                                                                                                                                                                                                                                                                                                                                      | Reduced motion                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A result card is waiting for its first token | The 12px “正在翻译” label is followed by three 4px `muted-foreground` dots that rest on the bottom of a 16px line (1px above the line edge, about 5px below the line centre). Each dot rises 4px at 18% of the cycle and returns at 36%, staggered by 100ms; the whole dot group lifts 2.5px at 30% and returns at 60%. One 1200ms loop, native `AnimatedValue.keyframes` on the UI thread. | The label stays, and all three dots rest at the low baseline with no transforms. |
| The first token arrives                      | The waiting row is replaced by the streaming result; no additional entrance motion.                                                                                                                                                                                                                                                                                                         | Same.                                                                            |

The label carries the state; the dots are decorative and hidden from assistive technologies. The shared tokens live in `motion.translatingDots`.

### Settings → Backup → Cloud sync

| Change                                                    | Motion                                                                                                                            | Reduced motion                                                        |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Primary, outline, or destructive button pressed           | Scale to 0.95 with hover/active color transition (`motion.pressScale`, 150ms ease-out).                                           | No scale (`scale-100`), color changes instantaneously (`duration-0`). |
| Switch toggled (include credentials, auto-sync, consents) | Track color fades (`motion.navigationFeedback`, 150ms ease-out) while thumb slides across (`motion.switchThumb`, 150ms ease-out). | Track and thumb snap immediately (`duration-0`).                      |
| Checking Google Drive dataset                             | Indeterminate progress bar sweeps smoothly across track (`motion.progressIndeterminate`, 1400ms ease-in-out).                     | Indicator rests statically at the start of the track (`opacity-70`).  |
| Inline notices and errors appear                          | Container fades in while rising 4px (`motion.popupEnter`, 150ms ease-out).                                                        | Appears in place without opacity or vertical motion.                  |
| Disconnect confirmation dialog opens or closes            | Modal and scrim fade (`motion.dialogAnimation`).                                                                                  | Opens and closes instantaneously.                                     |

### Settings → Backup — passwordless local backup and sync

| Change                                                                                          | Motion                                                                                                                                                                                  | Reduced motion |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Password field and unlock state removed; create or join panel changes to Ready or policy review | Same in-place content swap as section switching; the page content fade (`200ms ease-out`) runs only when the settings destination changes, so panel states swap without a new entrance. | Instant.       |
| Export dialog summary or import preview grows when a scope option is checked                    | No entrance motion; the existing preview and warning blocks appear in place, keeping the dialog's confirm button stable.                                                                | Same.          |
| Local export or import error appears                                                            | Existing inline text; no motion.                                                                                                                                                        | Same.          |
| Dialog open/close and buttons keep the existing dialog animation and press scale                | Unchanged from the shared `ui` components.                                                                                                                                              | Unchanged.     |

The removed password inputs, unlock submit and “remember unlock” switch add no state changes to inventory. Cloud sync's checking progress, inline notices, consent switches and dialog lines stay as listed above.

### Settings → Backup — collapsible option groups

| Change                                             | Motion                                                                                                                                                                               | Reduced motion                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Option group header hovered or pressed             | Header color wash and button press follow `motion.navigationFeedback` / `motion.pressScale` (150ms ease-out); geometry does not change.                                              | No scale; color changes instantaneously (`duration-0`).               |
| Option group expanded or collapsed                 | `Collapsible` reveal springs the content height open and closed (native critically damped 180ms response); the chevron rotates 90° through `motion.disclosureIcon` (150ms ease-out). | Content opens and closes at once; the chevron snaps without rotation. |
| Switch toggled inside a group                      | Track color fades through `motion.navigationFeedback` (150ms ease-out) and the thumb slides through `motion.switchThumb` (150ms ease-out).                                           | Track and thumb snap immediately (`duration-0`).                      |
| Group summary label changes after a switch toggles | Text updates in place; no entrance motion; header height and alignment stay stable.                                                                                                  | Same.                                                                 |

### Update dialog — release link

| Change                                                | Motion                                                                                                                                                       | Reduced motion                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| “What's new” / “更新内容” link hovered or pressed     | Background changes to `brand-soft` on hover and `brand/20` while pressed through `motion.navigationFeedback` (150ms ease-out). No movement or layout change. | Background changes instantaneously (`duration-0`). |
| “Later” / “Install” or “Dismiss” / “Download” pressed | Existing `motion.pressScale` (scale 0.95, 150ms ease-out); unchanged.                                                                                        | No scale (`scale-100`), instant color.             |
| Update dialog opens or closes                         | Existing `motion.dialogAnimation` fade; unchanged.                                                                                                           | Instant.                                           |

The release link opens the GitHub Release page outside the app, so it adds no in-app state or layout change.

### Settings → Translation

| Change                                                                                                               | Motion                                                                                                                                                                                                       | Reduced motion                                         |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Settings rail item “翻译” selected                                                                                   | Rail button color washes through `motion.navigationFeedback` (150ms ease-out) and the selected card style follows the same transition; detail content swaps in place because the panel is already available. | Color change is instantaneous (`duration-0`).          |
| Switches toggled (自动翻译, Markdown 渲染, 译文对照, 拖选文本后显示翻译按钮, 模拟复制获取文本, 双击 Ctrl+C 快速翻译) | Track color fades through `motion.navigationFeedback` (150ms ease-out); the thumb slides through `motion.switchThumb` (150ms ease-out).                                                                      | Track and thumb snap immediately (`duration-0`).       |
| Buttons pressed (下载, 取消, 重试, 下载并开启) and row hover                                                         | `motion.pressScale` scales 0.95 over 150ms ease-out with the hover/active color change; switch rows deepen their hover wash through `motion.navigationFeedback`.                                             | No scale (`scale-100`); colors change instantaneously. |
| 译文对照 explanation tooltip opens or closes                                                                         | Fades through `motion.tooltip` (150ms ease-out) at the translation row label.                                                                                                                                | Instantaneous.                                         |
| Alignment download confirmation dialog opens or closes                                                               | Modal and scrim fade through `motion.dialogAnimation`.                                                                                                                                                       | Instantaneous.                                         |
| Alignment model download progress updates                                                                            | Determinate fill follows `motion.progressValue` (200ms ease-out); reduced motion snaps the fill.                                                                                                             | Fill snaps immediately.                                |
| Inline status text appears in place (alignment errors, download pending, preference save error)                      | No entrance motion; the message sits beside its control and the card makes room without animating layout.                                                                                                    | Same.                                                  |

The Translation page keeps only semantic controls from `ui`; every state change above is owned by those shared components and their existing `motion` tokens.

### Document Translation — AI Timeline active segment

The active segment follows the translation-progress prototype with 6px alternating blue stripes at 115° clipped to the rounded 8px track. Issue states use the same geometry with the warning stripe tokens. The rest of the page keeps its existing shared control and disclosure motion.

| Change                                                    | Motion                                                                                                                                                                                                | Reduced motion                                                           |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| An active Timeline step is running                        | One oversize stripe layer translates horizontally by one stripe period (13.24px) over 900ms with linear timing, repeating natively on the UI thread via `AnimatedValue.keyframes`; no layout changes. | The stripe layer rests at offset 0 and keeps the static slanted pattern. |
| Active step changes or the run completes, stops, or fails | The old stripe layer disappears; a new active step starts its sweep at offset 0. No cross-fade is added.                                                                                              | Static slanted pattern while active; otherwise absent.                   |
| An issue state repairs the active step                    | The warning-tinted stripes use the same linear 900ms sweep and stop or switch back with the step state.                                                                                               | Warning-tinted static stripes; no sweep.                                 |

### Main Window — Refined Inset Canvas

| Change                                                | Motion                                                                                                                                                                                                                                                         | Reduced motion                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Active rail destination changes                       | Leading 4px `brand` indicator pill slides vertically via `AnimatedValue.timing` with `motion.navigationIndicator` (240ms ease-in-out), snapping on initial mount and resize; tile background transitions through `motion.navigationFeedback` (150ms ease-out). | Indicator snaps immediately; instant color change (`duration-0`). |
| Floating work sheet swaps destination                 | Inner content fades in through `motion.pageEnter` (200ms ease-out) while the opaque sheet frame, border, and shadow stay fixed.                                                                                                                                | Instant swap.                                                     |
| Unified workspace toolbar controls hovered or focused | Existing shared `Select`, `Menu`, and `Button` transitions (`motion.navigationFeedback`, `motion.pressScale`).                                                                                                                                                 | Instant.                                                          |

### Settings → Dictionary → Local dictionaries — index status

| Change                                                                                     | Motion                                                                                                                                           | Reduced motion                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Building or failed index status appears or clears beside the discovered dictionary heading | The status text is inserted or removed in place; no entrance motion and no layout animation. The header grows or wraps without animating layout. | Same; the text appears or clears immediately. |
| A dictionary gains its Indexed badge when indexing completes                               | Badge appears in place; no entrance motion.                                                                                                      | Same.                                         |
| Search, sort, switches, add/browse buttons, and drag reorder                               | Existing shared `ui` control transitions and reorder motion, unchanged.                                                                          | Unchanged.                                    |

### Settings → Integrations → Capability warnings

| Change                                                     | Motion                                                                                                        | Reduced motion                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| A capability warning or error appears in the notice column | `InlineNotice` fades and rises in with `motion.popupEnter`; the notice stack grows in place.                  | Appears without fading or movement. |
| A notice is dismissed with its close button                | Existing `motion.pressScale` press feedback; the notice is removed in place with no exit or layout animation. | Instant removal; no press scale.    |
| A skipped-channel warning is dismissed and remembered      | Same in-place removal; the dismissal is stored per capability and skipped count.                              | Same.                               |
