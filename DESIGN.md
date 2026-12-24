# Design System: Langnext

`DESIGN.md` is the Stitch design system for Langnext: the visual theme, palette, typography, component styling, and layout rules the app draws its screens with. It is extracted from `theme.json`, `nsh.json`, and the shared components in `src/components/ui`, and covers both light and dark themes. Upload it with `stitch upload design DESIGN.md`.

## 1. Visual Theme & Atmosphere

A quiet, cool-slate desktop translator for people reading and writing across languages. The window is a slate chrome frame around an inset floating paper-white work sheet: a 40px context-aware hidden title bar, a narrow icon rail with a leading brand active indicator, and one rounded-2xl work sheet inset 8px from the right and bottom window edges holding elevated cards. Surfaces step from the frame (`#E6ECF4`) through the master rail (`#F3F7FA`) to pure white cards, separated by 1px hairlines and soft layered shadows. Density is compact but breathable: 36px controls, 14px interface text, 24px card padding. Color carries state, never decoration: slate ink for primary actions, one signal blue for the active source and rail indicator, and emerald, amber, and red only on status. Both themes are first-class; dark mode steps the same hierarchy through `#080C12`, `#0C111A`, and `#171E27`.

## 2. Color Palette & Roles

Every color is an OKLCH token in `theme.json`; the hex values below are sRGB references. Each pair reads light / dark.

### Primary Foundation

- **Chrome Slate (`#E6ECF4` / `#080C12`, `sidebar`)**: title bar and navigation rail frame.
- **Paper White (`#FFFFFF` / `#0C111A`, `background`)**: work surface and dialog body.
- **Card White (`#FFFFFF` / `#171E27`, `card`)**: elevated cards, selected rail items, and dialogs.
- **Rail Slate (`#F3F7FA` / `#121720`, `surface-rail`)**: the master list column of Models, Presets, and Settings.
- **Subtle Slate (`#F6F9FC` / `#1C232C`, `surface-subtle`)**: inset result cards and quiet table headers.
- **Control Well (`#F9FBFD` / `#1E252F`, `surface-control`)**: resting input, select, and field fills.
- **Popover (`#F8FAFC` / `#192029`, `popover`)**: menus, selects, tooltips, and toasts.
- **Structure**: hairlines `#DDE4ED` / white 11% (`border`), input borders `#DAE1EB` / white 16% (`input`), and a 40% black scrim (`overlay`).

### Accent & Interactive

- **Ink Primary (`#0F172B` / `#E5EAF0`, `primary`)**: solid primary buttons and checked switch tracks.
- **Signal Blue (`#2563EB` / `#348BFF`, `brand`)**: brand accent, the source-tab indicator, and accent labels.
- **Blue Wash (`#E6F1FF` / `#122644`, `brand-soft`)**: selected brand chips and matched sentence highlights.
- **Hover Wash (`#E8EEF5` / `#262D38`, `accent`)**: pointer hover and selected quiet controls.
- **Selection Wash (`#E0E7F0` / `#2C3542`, `selection`)**: selected rows and dropdown highlights.
- **Muted Fill (`#EEF2F7` / `#212832`, `secondary`, `muted`)**: quiet fills, dialog footers, and badges.
- **Focus Ring (`#8493AA` / `#6E7B8E`, `ring`)**: 2px keyboard focus ring.

### Typography & Text Hierarchy

- **Slate Ink (`#0F172B` / `#F0F3F6`, `foreground`)**: primary text and icons.
- **Slate Muted (`#5A697E` / `#9BA6B5`, `muted-foreground`)**: metadata, placeholders, captions, and field labels.
- **Rail Muted (`#435165` / `#9EA9B8`, `sidebar-foreground`)**: inactive navigation icons and their tooltips.
- **Inverted Ink (`#F8FAFC` / `#101724`, `primary-foreground`)**: text and icons on the primary fill.

### Functional States

- **Success (`#079669` / `#10B981`)**, **Warning (`#D08700` / `#FE9A00`)**, **Destructive (`#E7000B` / `#FF6467`)**: 12px status text, a 6px dot, or a badge with a 1px 40% tone border over a 15% tone fill. Destructive actions pair the tone with a filled, outlined, or ghost button.

## 3. Typography Rules

- **Interface font**: the platform UI font by default (Segoe UI on Windows, SF on macOS). Settings → Appearance → Font can switch the whole app to the bundled **Google Sans** (Regular 400, Medium 500, SemiBold 600, Italic 400) or to an installed family. CJK text falls back to `Microsoft YaHei UI`, then `Segoe UI`, then `sans-serif`.
- **Scale** (`16px` root): `text-xs` 12/16 for captions and badges; `text-sm` 14/20 for labels, body copy, buttons, inputs, and dialog text; `text-base` 16/24 for card headings (`font-semibold`); `text-lg` 18/28 for settings section headers and breadcrumbs (`font-semibold`); `text-2xl` 24/32 for page and empty-state titles (`font-semibold`).
- **Weights**: 400 body, 500 labels and dialog titles, 600 headings.
- **Numerals**: `tabular-nums` for byte counters, usage numbers, and statistics.
- No uppercase transforms, tracking changes, or decorative font weights.

## 4. Component Stylings

- **Buttons**: 36px (`md`), 32px (`sm`), and 24px (`xs`) heights, with 32/28/24px icon squares; 12px radius for `md` and `sm`, 8px for `xs`; 14px medium labels, 12px for `xs`. `primary` fills slate ink with inverted text; `secondary` uses the muted fill; `outline` uses the card fill behind the input border; `ghost`, `brand-ghost`, and `nav` suit toolbars and the rail; `destructive` comes filled, outlined, and ghost. Hover deepens the fill, press deepens it further or darkens to `border`, focus draws a 2px ring, and disabled is 50%. Regular buttons scale to 95% on press for 150ms; rail and list rows use color feedback instead.
- **Cards**: 16px radius, 1px hairline, card fill, 24px padding, 20px stack gap, and a layered shadow (`0 2px 8px` slate at 6% plus `0 1px 2px` at 4%; dark `0 4px 12px` black at 34% plus `0 1px 3px` at 24%). The `subtle` variant drops to a 12px radius on `surface-subtle` with no padding.
- **Dialogs**: one centered modal at 320 (`xs`), 384 (`sm`), 448 (`md`), or 512 (`lg`) px wide, 16px radius, hairline border, `background` fill, and `shadow-xl`; a header with 20px horizontal and 12px vertical padding around a 14px medium title; a scrollable body with 20px padding, 16px gaps, and a 384px maximum height; a `muted` footer with right-aligned actions. The backdrop is the 40% scrim, and the modal fades in and out. Escape and backdrop press dismiss unless the action is busy.
- **Inputs**: 36px (`md`) or 32px (`sm`) tall, 12px radius, `surface-control` fill, and the 1px input border; focus switches to the card fill and draws the 2px ring; 14px or 12px text, 14px leading icons, and a 28px inline clear button.
- **Selects, menus, popovers**: a 16px-radius floating `popover` surface with a hairline and card shadow, 4px padding, and 12px-radius items with 12px horizontal and 8px vertical padding; open and close fade with a 4px rise over 150ms.
- **Switches**: a 40×20 track (32×18 small) in the input fill with a 16px thumb; the checked track uses `primary`, and the thumb slides in 150ms.
- **Badges**: 12px medium text in a 6px-radius chip or a full pill, with a 1px 40% tone border over a 15% tone fill and an optional 6px dot.
- **Progress**: an 8px (`md`) or 6px (`sm`) `muted` track with a `primary` indicator; indeterminate sweeps a third-width bar continuously across the track (resting under reduced motion), and status text is 12px tabular.
- **Navigation rail**: 56px wide, with 36px square icon buttons at a 12px radius and 20px icons; hover is `sidebar-foreground` at 10%, press at 15%, and the selected destination pairs a leading 4px `brand` pill indicator with a `sidebar-accent` card and control shadow. Labels appear in right-side tooltips.
- **Shared interaction states**: hover `accent`, press `border` or a 90% fill, focus the 2px `ring`, selection `selection` or `brand-soft`, disabled 50%; color and opacity transitions run 150ms ease-out, page content fades in over 200ms, and reduced motion makes all of it instant.

## 5. Layout Principles

- **Desktop canvas**: 1040×720 default and 720×520 minimum; a 40px context-aware hidden title bar with the app icon menu at the left, the active page or section breadcrumb aligned to the work sheet's leading edge, and system window controls inset by the native caption metrics.
- **Frame**: slate chrome holds a 56px icon rail and one floating work sheet inset 8px from the right and bottom window edges (`16px` radius, `1px` `border`, card shadow); switching destinations fades the content in place without moving the leading edge.
- **Unified workspace cards** (Document Translation, Images): each page opens directly inside the floating sheet with a single `rounded-2xl` card integrating a `surface-subtle` toolbar band (preset/route/OCR selectors and a harmonized `rounded-xl` language bar), a concentric dashed dropzone or comparison body, and an action footer.
- **Split pages** (Integrations, Settings): a draggable master rail of 180–360px (default 240px, compact 192px below an 860px window width) beside a detail pane of at least 400px; each page remembers its rail width. Duplicate top titles are omitted from both rails and from Settings detail because the window title bar carries the section breadcrumb.
- **Content column**: centered, `max-w-5xl` (1024px) for Document Translation and Images or `max-w-4xl` (896px) for Integrations and Settings, with 24px horizontal padding (16px compact); Integrations detail headers sit at 48px (`h-12`) to hold primary add actions, count badges, and sub-detail breadcrumbs.
- **Spacing**: a 4px grid with 4, 8, 12, 16, 20, 24, 32, and 40px steps; cards pad 24px, dialogs 20px, and controls 8–16px horizontally. Arbitrary pixel values stay out of the styles.
- **Radii**: 8px for small controls, 12px for default controls and surfaces, 16px for cards and dialogs, and full for pills, switch tracks, and thumbs.
- **Quick Translate popup**: 420×360 at open with a 340×120 minimum; one flat vertical stream of source field, result cards, and footer toolbar, and a dictionary drawer that docks below while the window resizes to fit and keeps the source field in place.

## 6. Design System Notes for Stitch Generation

- **Atmosphere keywords**: cool slate desktop utility, paper-white work surface over slate chrome, crisp 1px hairlines, soft layered shadows, quiet precision, flat surfaces with only a surface-colored fade mask on overflowing tab strips, no decorative color.
- **Canonical colors**: background `#FFFFFF`/`#0C111A`, card `#FFFFFF`/`#171E27`, sidebar `#E6ECF4`/`#080C12`, surface-rail `#F3F7FA`/`#121720`, primary `#0F172B`/`#E5EAF0`, brand `#2563EB`/`#348BFF`, muted text `#5A697E`/`#9BA6B5`, hairline `#DDE4ED`/white 11%, ring `#8493AA`/`#6E7B8E`.
- **Component prompts**: a 1040×720 translator window with a 40px slate title bar showing the active page or breadcrumb, a 56px icon rail with a leading blue active bar, an 8px-inset 16px-radius floating white work sheet behind a 1px hairline and soft card shadow, and a unified workspace card whose subtle toolbar band sits above the dropzone; 36px slate-primary buttons with 12px radius and 14px medium labels; a 420×360 popup that streams source text into result cards above a compact footer toolbar.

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
| 译文对照 explanation tooltip opens or closes                                                                         | Fades through `motion.tooltip` (150ms ease-out) at the info trigger.                                                                                                                                         | Instantaneous.                                         |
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

| Change                                                | Motion                                                                                                                          | Reduced motion                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Active rail destination changes                       | Leading 4px `brand` indicator pill and tile background transition through `motion.navigationFeedback` (150ms ease-out).         | Instant color change (`duration-0`). |
| Floating work sheet swaps destination                 | Inner content fades in through `motion.pageEnter` (200ms ease-out) while the opaque sheet frame, border, and shadow stay fixed. | Instant swap.                        |
| Unified workspace toolbar controls hovered or focused | Existing shared `Select`, `Menu`, and `Button` transitions (`motion.navigationFeedback`, `motion.pressScale`).                  | Instant.                             |
