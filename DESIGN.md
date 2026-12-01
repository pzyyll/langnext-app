# Langnext Design

## Quick Translate History

The History button opens a recent-action menu in the Quick Translate window. Each item shows one line of source text. Selecting a record restores its original text and shows its saved translations as read-only cards. Editing the text or starting a translation returns to the current presets. The menu scrolls inside the window and does not resize it.

### Motion Inventory

| Change                                          | Motion                                                                                           | Reduced motion          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------- |
| History trigger or Copy button hover and press  | Shared `pressScale` feedback                                                                     | No transition or scale  |
| History row hover, focus, and press             | Shared `navigationFeedback` color transition                                                     | Immediate color change  |
| Menu opens or closes                            | Shared `popup` and `popupHidden` tokens                                                          | No transition or travel |
| Loading, empty, and error text; copied glyph    | Immediate replacement; no moving status indicator                                                | Same                    |
| Selected history restores text and result cards | Replace content together and return focus to the source field; use the normal window content fit | Same                    |

History has no drag, live updates, or persistent selection in the menu.

## Wordbook

Settings → Integrations → Wordbook configures one Anki destination. It does not list saved notes, and it has no main sidebar entry.

### Motion Inventory

| Change                                            | Motion                                                                            | Reduced motion          |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------- |
| Test Connection, Save, and enable switch press    | Shared `pressScale` and switch thumb feedback                                     | No transition or travel |
| Deck, note type, and field menus                  | Shared `popup` and `popupHidden` tokens                                           | No transition or travel |
| Connection status, field choices, and save result | Replace the status text in place. No layout animation.                            | Same                    |
| Quick Translate add press and tooltip             | Shared icon `pressScale` and tooltip. The status glyph and text replace in place. | No transition or travel |

Wordbook has no drag, live updates, or a new route transition.

## Quick Translate Selection Feedback

A selection read that delivers no text explains itself in the source toolbar. An empty selection shows ordinary muted text. An unreadable selection shows an inline alert with a secondary **Screenshot Translate** action that starts the existing region selection; a cancelled region keeps the draft and returns focus to the header Screenshot Translate action. A new attempt, a draft edit, a delivery, recognition, or closing replaces the message.

### Motion Inventory

| Change                                  | Motion                                                                       | Reduced motion         |
| --------------------------------------- | ---------------------------------------------------------------------------- | ---------------------- |
| Selection feedback appears or clears    | Immediate replacement in the existing status row; no moving status indicator | Same                   |
| Recovery action hover and press         | Shared `pressScale` feedback                                                 | No transition or scale |
| Window content fit after the status row | Unchanged: the existing content fit, which never widens the popup            | Same                   |

The feedback adds no overlay, travel, or live region; it does not move the keyboard focus.

## Quick Translate Selection Hint

After the user drags over text, an optional small **Translate Selection** icon appears beside the release point. It is an opt-in in **Settings → Application → Shortcuts**, off by default. The icon never takes the focus, so the selection stays with the application that owns it, and it reads nothing until it is clicked. It carries the action name as its accessible name only. It hides three seconds after it appears, unless the pointer rests on it: the countdown pauses while the pointer is there and starts again when the pointer leaves. It also hides on the next press outside it, on activation, when Quick Translate or its screenshot workflow takes over, or when the option is turned off. The **Translate Selection** shortcut remains the keyboard path.

### Motion Inventory

| Change                                | Motion                                                                                  | Reduced motion         |
| ------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------- |
| Hint appears or follows a new release | No opening transition, travel, or fade: it is placed before it opens                    | Same                   |
| Pointer rests on or leaves the hint   | No motion: the countdown pauses while the pointer rests and starts again when it leaves | Same                   |
| Hint disappears on expiry or a press  | Removed at once; nothing animates and the pointer never chases it                       | Same                   |
| Translate Selection press             | Shared `pressScale` feedback                                                            | No transition or scale |
| Drag button setting switch            | Shared switch motion                                                                    | No transition          |

## Quick Translate Vertical Stream

The Quick Translate popup arranges the source query, engine translation rows, and footer in one continuous edge-to-edge vertical stream separated by hairline borders on a uniform subtle output surface instead of isolated cards.

### Motion Inventory

| Change                                                                   | Motion                                                                                                                                                           | Reduced motion           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Stream row hover wash                                                    | Shared `navigationFeedback` color transition (`150ms` ease-out)                                                                                                  | Immediate color change   |
| Header, toolbar, and action buttons hover and press                      | Shared `pressScale` (`scale-95` on active) and color wash                                                                                                        | No transition or scale   |
| Row hover actions (reorder grip, remove) appear                          | Shared `tooltip` opacity fade (`150ms` ease-out) on row hover or keyboard focus                                                                                  | Immediate opacity change |
| Engine row collapse / expand indicator (`+` ↔ `×`)                       | Shared `disclosureIcon` rotation (`0deg` ↔ `45deg`, `150ms` ease-out); row body and window height fit update immediately so native `fitContentHeight` never lags | Immediate rotation       |
| Engine row drag reorder and release                                      | 1:1 pointer tracking (`cardOffset`) during pan; `180ms` `easeOut` settle on release                                                                              | Instant snap             |
| Language, preset, template, add-preset, and history dropdowns            | Shared `popup` and `popupHidden` reveal and dismiss; Select triggers keep `navigationFeedback`                                                                   | No transition or travel  |
| Streaming translation, loading, error, copy checkmark, and speech toggle | Immediate replacement in place; no pulsing or moving status indicators                                                                                           | Same                     |
| Inline back-translation hover                                            | Shared `navigationFeedback` color transition (`150ms` ease-out)                                                                                                  | Immediate color change   |
| Inline back-translation open, retry, error, and close                    | Immediate mount/unmount in place so window height fit tracks content cleanly; back-translate toggle holds `brand-ghost` `selected` fill                          | Same                     |

## Startup Failure

A start that fails before the app shell mounts shows a window of its own instead of nothing: a heading, the failure message (selectable), the log file path when the app writes one, and **Exit** on the desktops. It keeps the system title bar so it can be moved without the shell's drag row.

### Motion Inventory

| Change                             | Motion                                                               | Reduced motion         |
| ---------------------------------- | -------------------------------------------------------------------- | ---------------------- |
| Startup fails and the window opens | Opens at once, with no entrance animation: the message is the point  | Same                   |
| Exit press                         | Shared `pressScale` feedback; the app quits, so nothing closes after | No transition or scale |
| Failure message and log path       | Static text; it changes only when the app starts again               | Same                   |

The window adds no overlay, travel, live region, drag, or layout animation.

## Quick Translate Sentence Highlight

The same setting aligns the translation with the original text and the back-translation with the translation on its card. Hover over a matched sentence or use `Left`/`Right` in its preview to highlight both sides of that pair. Alignment stays active when the source editor is collapsed. A back-translation highlight does not change the original text.

Click a matched sentence or press `Enter`/`Space` in its preview to open the anchored popover with the text it matches. The highlight stays active while the popover is open. Selecting another sentence updates the popover. Click the active sentence again, click outside, or press `Escape` to close it. Scrolling, changing the source or Markdown mode, retrying the active output, closing the back-translation, or hiding the window also closes it.

| Surface                  | Gesture / Trigger                                                               | Motion                                                                                            | Reduced Motion          |
| ------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------- |
| Matched sentence pair    | Pointer hover, click hold, keyboard `Left`/`Right`, accessibility `Prev`/`Next` | Immediate `bg-brand-soft` toggle; no scroll, focus move, or caret change                          | Same immediate toggle   |
| Matched sentence popover | Sentence click, keyboard `Enter`/`Space`, accessibility action, dismiss         | Shared `popupEnter` (`150ms` `easeOut`, opacity `0 → 1`, translateY `-4pt → 0`); updates in place | Instant open, no travel |

The highlight itself adds no live region or layout animation.

The Sentence alignment switch is in Settings → Application → Quick Translate. A separate Semantic model row below it displays **Multilingual E5 Small** and owns manual **Download**, **Cancel**, **Retry**, progress, and the **Downloaded** badge. Turning **Sentence alignment** on without an installed model opens a confirmation dialog (**Cancel** and **Download and enable**) before any transfer starts. There is no download control in the floating window.

| Surface                        | Change                                                                                | Motion                                                                                                                  | Reduced Motion               |
| ------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Settings switch and info       | Toggle, disabled while downloading, focus, hover                                      | Shared `navigationFeedback`, `switchThumb`, focus ring, and `tooltip` (`150ms` ease-out)                                | Immediate change (`0ms`)     |
| Semantic model row and actions | Hover and press on **Download**, **Cancel**, and **Retry**; **Downloaded** badge swap | Shared `pressScale` (`150ms` ease-out, `active:scale-95`); badge and controls replace in place without layout animation | No transition or scale       |
| Model transfer status          | Progress percentage, **Turns on after download** hint, download/load/save alerts      | `Progress` indicator follows actual transfer percentage; hints and alerts replace in place with no pulse or travel      | Same                         |
| Download confirmation dialog   | Open, button hover/press, **Cancel**, **Download and enable**, Escape, backdrop press | Shared `dialogAnimation` (`fade`), `pressScale` on buttons, focus moves inside dialog and returns on dismiss            | Instant open/close, no scale |
| Quick Translate result         | Turn alignment on or off                                                              | Preview appears or clears immediately without replaying translation                                                     | Same                         |

## Quick Translate OCR Recognition

While OCR recognizes a captured region, an empty source field displays two staggered skeleton lines over the disabled editor so the input area never reads as a blank void, paired with a pulsing recognition mark in the bottom-left source status row and an active brand state on the header OCR button. When an existing draft is already present, the dimmed draft stays visible without skeleton bars.

### Motion Inventory

| Surface               | Change                                               | Motion                                                                                        | Reduced Motion               |
| --------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------- |
| Empty source skeleton | Appears while recognizing with an empty source field | Two staggered `Skeleton` bars pulse opacity (`0.45` ↔ `1`, `1300ms` `easeInOut`, `180ms` lag) | Static bars at `0.7` opacity |
| Source OCR status row | Recognition mark (`mdi:text-recognition`) active     | Opacity pulses (`0.45` ↔ `1`, `1300ms` `easeInOut`); text stays steady                        | Static mark at `1` opacity   |
| Header OCR button     | Enters and leaves `"recognizing"` phase              | Shared `brand-ghost` selected fill and brand icon tone swap                                   | Immediate color swap         |
| Recognition completes | Text arrives, errors, or returns to idle             | Skeleton and status row unmount immediately in place; recognized text replaces cleanly        | Same                         |

## Font Setting

Settings → Application → Appearance → Font picks the family every window draws in: the system font, a font the app ships, or one this system has installed. Windows lists its installed families under **Installed fonts**; other platforms offer the app's own faces only. A saved family the system no longer has returns to the system font at the next launch, and every choice falls back to the Windows Chinese UI font for characters the family lacks.

### Motion Inventory

| Surface              | Change                  | Motion                                                  | Reduced Motion          |
| -------------------- | ----------------------- | ------------------------------------------------------- | ----------------------- |
| Font select          | Open and close          | Shared `popup` and `popupHidden` tokens                 | No transition or travel |
| Font select trigger  | Hover, focus, press     | Shared `navigationFeedback`, focus ring                 | Immediate color change  |
| Every window's texts | Choosing a font         | Relayout in the chosen family at once; nothing animates | Same                    |
| Save failure alert   | Appears below the field | Replaces in place; no pulse or travel                   | Same                    |

## Quick Translate Dictionary

Quick Translate supports two dictionary entry points backed by **Settings → Integrations → Dictionary**, unified in a single non-modal docked drawer:

1. **Whole-word source queries:** Displays the primary phonetic beside `[🔊]` and an underlined `[See dictionary]` (`查询词典`) link inside the source toolbar only once a valid dictionary word entry resolves, without repeating the headword below the input; clicking opens the docked drawer with the full structured entry (zero extra request).
2. **In-text selection lookups:** Highlighting a word or short phrase across the source editor, translation output, back-translation, restored history, or drawer glosses triggers a 180 ms `[Look up]` pill, `Alt+D` shortcut, or native context menu opening the same docked drawer. Settings → Dictionary reuses the shared CapabilitySection layout, breadcrumb, and `popup`/`popupHidden` add-channel dialog transitions.

### Motion Inventory

| Surface                            | Change                                                                                 | Motion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Reduced Motion            |
| ---------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Selection `[Look up]` pill         | Opens near highlighted text bounds                                                     | Shared `popup` / `popupHidden` opacity & scale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Instant appear/dismiss    |
| Docked dictionary drawer           | Opens or resizes from bottom divider above footer                                      | Anchors top and stream in place while bottom drag handle adjusts drawer and window height together; converges to `min(preferred, entryHeight)` on switch/reopen, and elevates top edge when stream scrolls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Instant dock/resize/close |
| Drawer drill-down entry            | Replacing active entry from synonym/example selection                                  | Immediate content swap in-frame (`120ms` fade) with back arrow active                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Instant swap              |
| Local dictionary entry             | Every enabled hit is a tab; the selected entry is shown                                | The drawer keeps its own scroll. More than one hit shows the dictionary names as tabs and only the selected entry. One hit shows its name above the entry. The entry uses the dictionary's own HTML and CSS, including a stylesheet that sits beside the MDX. The host does not restyle links, rules, or type. The WebView is as tall as that entry, uses the drawer surface instead of its own page background, and runs only a height measurement. A script that ships with the entry runs in the page, so the dictionary's own controls work. It cannot reach the network. Entry links open that dictionary's record, and sound buttons play its MDD audio. A source switch in settings leaves that dictionary out of lookup. The structured summary is the fallback when the WebView is unavailable, the document is oversize, or rendering fails. | Instant swap              |
| Interactive full entry             | Summary body is replaced by the offline entry view when JavaScript is approved         | In-place swap; the document reports its own content height, which becomes the drawer's natural drag bound. A preferred height above the summary height is reachable, and Back restores the summary bound. No layout animation runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Instant swap              |
| Full entry resize                  | The measured document height arrives, or the user drags the resize handle              | The drag bound follows the active document's height; the WebView stays the only body scroll area and the summary never lays out underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Instant resize            |
| Interactive full entry unavailable | The platform is unqualified or JavaScript is not approved                              | The interactive action is not offered; local entries still open in the read-only HTML view, so no summary notice or dead opener is shown for them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Same                      |
| Full entry loading                 | Record renders, then the bridge reports ready                                          | The loading line is replaced in place by the entry view; no skeleton pulse because the wait is bounded to 2 s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Same                      |
| Full entry back                    | A linked entry returns to the previous entry, or the first back returns to the summary | The previous document fades in over `120ms`; history is not replayed and no layout animation runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Instant swap              |
| Full entry action feedback         | Sound or link action fails, or an available full entry cannot be shown                 | The inline alert replaces in place below the toolbar; the entry stays open. An oversized or failed available entry returns to the summary with a notice and focus on the opener                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Same                      |
