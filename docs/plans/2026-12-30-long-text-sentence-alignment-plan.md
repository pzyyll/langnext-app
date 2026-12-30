# Implementation Plan

**Goal:** Support fast, accurate semantic sentence alignment for long plain-text and Markdown translations across both the offline E5 model and remote OpenAI-compatible embedding channels.

**Inputs:** `docs/drafts/bug_1.md` failure diagnosis and user request to optimize semantic alignment for long texts in general, not limited to Markdown.

**Assumptions:**

- The practical ceiling for Quick Translate alignment is raised from `64` to `1024` sentences per side. Inputs above `1024` sentences per side return `None` cleanly instead of allocating unbounded memory or blocking the worker.
- Both plain text (multi-paragraph articles, giant single-paragraph prose, numbered lists/headings, hard-wrapped lines, indented paragraphs) and Markdown (headings, GFM tables, bold/italic/inline code, links, lists, blockquotes, fenced code blocks) go through one unified alignment pipeline.
- Raw UTF-16 source offsets stay anchored to the exact source string in `QuickTranslateSourceEditor` (preserving `# `, `- `, and opening/closing inline markers like `**...**`), while syntax noise is stripped only from the text sent to embedding models.
- Existing native module methods (`SentenceAlignmentNative.align`, `alignSemantic`, `embeddingInputs`, `alignEmbeddings`) keep their positional signatures and backwards-compatible behavior so existing desktop tests and mocks continue to work.
- For offline E5, returning `None` keeps the existing silent fallback behavior verified in `tests/app/quick-translate.test.tsx`. Remote provider HTTP/network failures keep the existing `quick-translate.alignmentError` notice.
- `TextView` right-edge table column clipping observed in the `bug_1.md` screenshot is a separate Markdown layout issue and is out of scope for this plan.
- NSH 0.12.0 runs QuickJS with a 2-second synchronous interrupt and isolates headless `open()` `dataDir`. Heavy native alignment methods (`refinement_inputs`, `align_refined_embeddings`, `align_embeddings`, `align_semantic`) run via async `blocking(...)`, while fast `embedding_inputs` and atomic `cancel_semantic` stay synchronous.

**Architecture:** Source extraction splits into a dedicated `source_blocks.rs` module that uses `pulldown-cmark` (`ENABLE_TABLES | ENABLE_STRIKETHROUGH`, `into_offset_iter()`) to separate Markdown tables into cells, skip fenced code blocks and horizontal rules, preserve indented plain-text paragraphs, keep raw UTF-16 spans intact, and emit clean `embed_text` plus `BlockKind` metadata. Sentence segmentation merges leading standalone ordinal/section prefixes (`2.`, `2A.`, `1.2.`) and keeps closing inline emphasis markers attached to their sentence for both plain text and Markdown. In `matching.rs`, `Plan` switches to a two-phase pipeline: Phase 1 embeds single sentences only (~50% fewer embeddings), builds L2-normalized group/window vectors (with 16-sentence virtual windows for giant single-paragraph plain texts) to compute a coarse monotonic corridor, and runs adaptive banded DP with a gentle block-kind tie-breaker; Phase 3 lazily embeds only unmatched-gap `1:2` / `2:1` merge and clause-split candidates. In `semantic.rs`, offline E5 adds input deduplication, length-sorted batching, dynamic intra-op threads, and cooperative inter-batch cancellation via an `AtomicU64` epoch. TypeScript wires the two-phase remote refinement flow, forwards abort signals to `cancelSemantic`, and eliminates duplicate `prepareMarkdownAlignment` calls in `popup.tsx`.

**Tech Stack:** Rust (`ext/langnext-native`, `nsh-core = "=0.12.0"`, `pulldown-cmark`, `unicode-segmentation`, `fastembed`/ONNX Runtime), NSH 0.12.0 TypeScript/TSX (`src/features/quick-translate/`), `mise` (`test-native`, `test`, `verify-fast`).

---

## File Map

- Create: `ext/langnext-native/src/sentence_alignment/source_blocks.rs` — structured source extraction (Markdown tables/headings/fenced code via `pulldown-cmark` with exact UTF-16 offset mapping + plain-text preservation) and clean `embed_text` projection.
- Modify: `ext/langnext-native/src/sentence_alignment.rs` — integrate `source_blocks`, carry `embed_text` and `BlockKind` on `Sentence`, merge leading ordinal/section prefixes and retain closing inline markers in `sentence_segments`, and expose `refinement_inputs`, `align_refined_embeddings`, and `cancel_semantic` on `SentenceAlignmentNative`.
- Modify: `ext/langnext-native/src/sentence_alignment/matching.rs` — raise `MAX_SENTENCES_PER_SIDE` to `1024`, embed single sentences only in Phase 1, add coarse group/window corridor + adaptive banded DP + block-kind tie-breaker, add Phase 3 lazy on-demand `1:2` / `2:1` merge and clause-split refinement, and add stateless external two-phase helpers.
- Modify: `ext/langnext-native/src/sentence_alignment/semantic.rs` — add input deduplication, length-sorted batching, dynamic `INFERENCE_THREADS`, cooperative inter-batch cancellation, and real-model regression tests for `docs/drafts/bug_1.md` and a > 100-sentence plain-text article.
- Modify: `src/features/quick-translate/sentence-alignment.ts` — orchestrate two-phase remote embedding alignment (`embeddingInputs` -> `refinementInputs` -> optional `alignRefinedEmbeddings`, falling back to `alignEmbeddings`) and forward `AbortSignal` aborts to `SentenceAlignmentNative.cancelSemantic?.()`.
- Modify: `src/features/quick-translate/popup.tsx` — cache Markdown `targetBlocks` per `(text, renderMode)` so `prepareMarkdownAlignment` is not run twice for the same result.
- Create: `tests/features/quick-translate/sentence-alignment.test.ts` — unit tests for two-phase remote alignment, 1:1 single-request fast path, abort forwarding to `cancelSemantic`, and long-text edge cases.
- Modify: `tests/app/quick-translate.test.tsx` — add headless UI regression tests for long plain-text and Markdown (`bug_1.md`-scale) alignment and single-pass Markdown preparation.

## Seams

- **Seam:** `SentenceAlignmentNative.align` and `SentenceAlignmentNative.embedding_inputs` — sentence boundary rules (ordinal prefixes, closing inline markers) and structured source block extraction (Markdown tables, headings, fenced code blocks, plain-text paragraphs, raw UTF-16 offsets).
- **Seam:** `matching::Plan` and `matching::external` — long-text scaling past 64 sentences (up to 1,024 per side) via coarse corridor + banded DP and lazy `1:2` / `2:1` + clause-split refinement for both plain text and Markdown.
- **Seam:** `SentenceAlignmentNative.refinement_inputs` and `SentenceAlignmentNative.align_refined_embeddings` — stateless two-phase remote embedding FFI contract and backwards compatibility with `align_embeddings`.
- **Seam:** `semantic::align` and `SentenceAlignmentNative.cancel_semantic` — deduplicated, length-sorted batched local E5 inference, dynamic threads, and cooperative inter-batch cancellation.
- **Seam:** `alignSentences` (`src/features/quick-translate/sentence-alignment.ts`) — TypeScript remote two-phase provider orchestration and abort cancellation forwarding.
- **Seam:** `QuickTranslatePopup` (`src/features/quick-translate/popup.tsx`) — single-pass Markdown alignment preparation and long-text card alignment rendering.

## Tasks

### Task 1: Fix sentence boundary splits for ordinal prefixes and closing inline markers

**Seam:** `SentenceAlignmentNative.align` and `SentenceAlignmentNative.embedding_inputs`

**Outcome:** Standalone leading section/ordinal prefixes (`2.`, `2A.`, `1.2.`, `## 2.`, `### 2B.`) stay attached to their heading or item text in both plain text and Markdown, and closing inline markers (`**`, `__`, `~~`, `` ` ``) after a period stay attached to the sentence that opened them instead of leaking onto the next sentence.

**Files:**

- Modify: `ext/langnext-native/src/sentence_alignment.rs`
- Test: `ext/langnext-native/src/sentence_alignment.rs` (unit tests)

**Steps:**

- [ ] **Red:** Add unit tests in `ext/langnext-native/src/sentence_alignment.rs` covering:
  - Plain-text and Markdown numbered headings: `"2. Expose the same operations as tools"`, `"2A. Share commands — Board"`, `"2A. 共享命令 — 看板"`, `"1.2. Overview section"` each stay a single sentence instead of splitting `"2."` / `"2A."` / `"1.2."`.
  - Normal prose ending with a number (`"See section 2. Next sentence starts here."`) still splits into two sentences.
  - Bold/inline closing delimiters: `"**Parity is the release gate.** Inventory every human Kanban operation."` splits into `("**Parity is the release gate.**", "Inventory every human Kanban operation.")` with no stray `"** "` prefix on the second sentence.
- [ ] **Green:** Update `sentence_segments` in `ext/langnext-native/src/sentence_alignment.rs`:
  - Extend trailing delimiter retention after `split_sentence_bound_indices()` so closing inline emphasis/code runs (`**`, `__`, `~~`, `*`, `_`, `` ` ``) immediately following a terminator are pulled back into the ending sentence when balanced against an earlier opening delimiter in the same segment.
  - Merge a leading segment into the following segment within the same group when the entire trimmed leading segment matches a standalone ordinal/section label (optional `#` prefix + digits/single-letter/dot-separated ordinal ending in `.`, such as `2.`, `2A.`, `1.2.`, `A.`).

**Validation:**

- Run (red): `mise run test-native -- sentence_alignment::tests`
- Expected: the new ordinal-prefix and bold-boundary tests fail.
- Run (green): `mise run test-native -- sentence_alignment::tests`
- Expected: all `sentence_alignment::tests` pass, including all existing quote, emoji, and CRLF tests.

### Task 2: Extract structured source blocks with exact UTF-16 offsets and syntax-clean embeddings

**Seam:** `SentenceAlignmentNative.embedding_inputs` and `SentenceAlignmentNative.align`

**Outcome:** Source Markdown tables split into per-cell groups (dropping `| --- | --- |` separator rows), fenced code blocks (` ``` ` / `~~~`) and horizontal rules are skipped, headings stay atomic, raw UTF-16 highlight ranges remain exact (including `# ` / `- ` / `**...**`), `embed_text` strips Markdown syntax noise, and plain text (multi-paragraph prose, hard-wrapped lines, indented 4-space paragraphs, non-table `a | b` prose) stays intact.

**Files:**

- Create: `ext/langnext-native/src/sentence_alignment/source_blocks.rs`
- Modify: `ext/langnext-native/src/sentence_alignment.rs`
- Test: `ext/langnext-native/src/sentence_alignment.rs` (unit tests)

**Steps:**

- [ ] **Red:** Add unit tests covering:
  - GFM table from `docs/drafts/bug_1.md`: source extracts 12 table cells (skipping `| --- | --- |`) with clean `embed_text` (no `|` pipes) and exact raw UTF-16 slices for each cell sentence.
  - Fenced code blocks (` ```ts\nconst x = 1;\n``` `) are excluded from source sentences, while 4-space indented plain-text paragraphs are preserved as normal prose.
  - Plain text containing `|` without a GFM separator row (`"Choose A | B. Next sentence."`) is not treated as a table.
  - Headings (`## 2. Expose...`), bold (`**Parity is the release gate.**`), inline code (`` `contract.ts` ``), and links (`[docs](https://example.com)`) emit syntax-stripped `embed_text` while keeping raw UTF-16 offsets aligned to existing expectations (`## Quick Translate`, `- **Card order**: ...`, surrogate emoji, CRLF).
  - Target blocks (`collect_block_sentences`) continue to work identically for both plain text and Markdown `targetBlocks`.
- [ ] **Green:** Implement `source_blocks.rs` using `pulldown_cmark::Parser::new_ext(source, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH).into_offset_iter()`:
  - Define `BlockKind { Heading, TableCell, ListItem, Paragraph }` and extend `Sentence` with `kind: BlockKind` and `embed_text: Cow<'a, str>`.
  - Skip `Tag::CodeBlock(CodeBlockKind::Fenced(_))` and `Event::Rule`; treat `Tag::CodeBlock(CodeBlockKind::Indented)` as plain prose lines so indented plain text is never dropped.
  - For each prose block (`Paragraph`, `Heading`, `Item`, `TableCell`), record the clean logical text alongside a byte-offset mapping back to raw `source` (including prefix markers `# ` / `- ` / `2) ` and closing inline delimiters for sentence range bounds).
  - Keep `Heading` blocks atomic (no mid-heading splits); run `sentence_segments` on `Paragraph`, `ListItem`, and `TableCell` blocks and map each sentence's clean bounds back to exact raw UTF-16 offsets.
  - Update `align_blocks` and `Plan::new` to read `source_blocks::collect_source_sentences` for source text and use `sentence.embed_text` for embedding inputs while keeping `sentence.text` / `utf16_start..utf16_end` for offsets and literal anchors.

**Validation:**

- Run (red): `mise run test-native -- sentence_alignment`
- Expected: the new GFM table, fenced code block, and clean `embed_text` tests fail.
- Run (green): `mise run test-native -- sentence_alignment`
- Expected: all new and existing `sentence_alignment` tests pass.

### Task 3: Replace the 64-sentence limit with coarse-corridor banded DP and lazy merge refinement

**Seam:** `matching::Plan` and `matching::external`

**Outcome:** Long texts up to `1024` sentences per side align accurately in both plain text and Markdown with ~50% fewer base embeddings, coarse group/window corridor guidance (including 16-sentence virtual windows for giant single-paragraph plain text), adaptive banded DP, and lazy on-demand `1:2` / `2:1` merge and clause-split refinement.

**Files:**

- Modify: `ext/langnext-native/src/sentence_alignment/matching.rs`
- Test: `ext/langnext-native/src/sentence_alignment/matching.rs` (unit tests)
- Test: `ext/langnext-native/src/sentence_alignment.rs` (`embedding_tests`)

**Steps:**

- [ ] **Red:** Add unit tests in `matching.rs` and `embedding_tests` covering:
  - A 200-sentence multi-paragraph plain-text document (including a 20-sentence skipped/inserted section in the middle) aligns every surviving pair accurately without hitting a 64-sentence cap.
  - A 150-sentence single-paragraph plain-text wall of text (no blank lines) aligns cleanly via virtual coarse windows.
  - Full `docs/drafts/bug_1.md` source + target (> 64 sentences with headings, paragraphs, GFM table, and repeated `"主体"` cells) returns a valid `Plan`, places base single sentences only in `Plan::inputs`, and matches cells without cross-row swaps.
  - Lazy refinement matches `1:2` target splits, `2:1` source merges, and group-final clause splits (preserving the existing `external_vectors_match_split_clauses_without_e5_prefix` behavior) while emitting zero refinement candidates on a clean 1:1 document.
  - An input exceeding `1024` sentences per side returns `None` from `Plan::new`.
- [ ] **Green:** Refactor `matching.rs`:
  - Raise `MAX_SENTENCES_PER_SIDE` from `64` to `1024`.
  - Change `Plan::new` so `plan.base_inputs` contains only single-sentence `embed_text` spans (`sources.len() + targets.len()`).
  - Add coarse corridor estimation: group sentences by `group_id`, splitting any single group larger than `COARSE_WINDOW_SENTENCES` (`16`) into 16-sentence virtual chunks; average and L2-normalize each group's base embeddings; run fast group-level monotonic DP to compute `expected_target(source_idx)` for each source sentence.
  - Implement banded DP (`align_scores_banded`): use full width when `sources.len() <= 128 && targets.len() <= 128`; otherwise band `t` within `expected_target(s) ± max(32, |S - T| + 24)` (clamped to `0..=T`). Add a small structural tie-breaker (`+0.005` when `source.kind == target.kind` for `Heading` / `TableCell`, applied only when cosine similarity already exceeds `minimum`).
  - Add Phase 3 candidate collection (`collect_refinement_candidates`): after Phase 2 1:1 banded DP, inspect unmatched sentences adjacent to matched pairs and unmatched gaps inside the same `group_id` to build only needed `(1, 2)` target spans, `(2, 1)` source spans, and clause-split candidates; invoke the refinement embed callback only if candidates are non-empty, then re-run banded DP with the refined scores plus clause-split tail absorption.

**Validation:**

- Run (red): `mise run test-native -- sentence_alignment`
- Expected: the 200-sentence, 150-sentence single-paragraph, `bug_1.md`, and lazy-refinement tests fail.
- Run (green): `mise run test-native -- sentence_alignment`
- Expected: all `matching::tests` and `embedding_tests` pass.

### Task 4: Expose stateless two-phase refinement for remote embedding providers

**Seam:** `SentenceAlignmentNative.refinement_inputs` and `SentenceAlignmentNative.align_refined_embeddings`

**Outcome:** Remote embedding providers send only single sentences on the first request, fetch a small second batch only when gaps exist, and preserve full backwards compatibility with `embedding_inputs` and `align_embeddings`.

**Files:**

- Modify: `ext/langnext-native/src/sentence_alignment/matching.rs`
- Modify: `ext/langnext-native/src/sentence_alignment.rs`
- Test: `ext/langnext-native/src/sentence_alignment.rs` (`embedding_tests`)

**Steps:**

- [ ] **Red:** Add tests in `embedding_tests`:
  - `embedding_inputs` returns single-sentence base texts only (no eager 2-sentence concatenations).
  - `refinement_inputs` returns an empty `Vec` when base vectors already align 1:1 with no gaps, and returns only the gap/merge/clause strings when a 1:2 or 2:1 mismatch exists.
  - `refinement_inputs` returns an empty `Vec` (not an error) if `base_embeddings.len()` does not match the base plan (protecting legacy mock callers).
  - `align_refined_embeddings` combines normalized `base_embeddings` + `refinement_embeddings` and returns the refined `SentenceAlignmentPair` list; `align_embeddings` remains valid when called with base embeddings alone.
- [ ] **Green:** Add `matching::external_refinement_inputs` and `matching::external_refined`, expose `SentenceAlignmentNative::refinement_inputs` and `SentenceAlignmentNative::align_refined_embeddings` as `pub async fn` backed by `blocking(...)` (matching `align_embeddings`) via `#[module]` while keeping `cancel_semantic` synchronous (`AtomicU64`), and update `SentenceAlignmentNative::embedding_inputs` / `align_embeddings` to delegate cleanly to the base-span plan.

**Validation:**

- Run (red): `mise run test-native -- sentence_alignment::embedding_tests`
- Expected: the new two-phase FFI tests fail because `refinement_inputs` and `align_refined_embeddings` do not exist.
- Run (green): `mise run test-native -- sentence_alignment`
- Expected: all native `sentence_alignment` tests pass.

### Task 5: Speed up offline E5 for long texts and add cooperative cancellation

**Seam:** `semantic::align` and `SentenceAlignmentNative.cancel_semantic`

**Outcome:** Local E5 deduplicates repeated sentences, sorts unique inputs by byte length before batching (eliminating padding waste on mixed short/long sentences), scales intra-op threads to `(available_parallelism / 2).clamp(2, 4)`, aborts between batches when `cancel_semantic` is called, and passes real-model regression checks on `docs/drafts/bug_1.md` and a > 100-sentence plain-text article.

**Files:**

- Modify: `ext/langnext-native/src/sentence_alignment/semantic.rs`
- Modify: `ext/langnext-native/src/sentence_alignment.rs`
- Test: `ext/langnext-native/src/sentence_alignment/semantic.rs` (unit + `#[ignore]` real-model tests)

**Steps:**

- [ ] **Red:** Add tests in `semantic.rs`:
  - Unit test verifying the deduplication + length-sorted batching helper maps duplicate and mixed-length inputs back to exact original indices and calls the batch runner with deduplicated, length-grouped chunks.
  - Unit test verifying `cancel_semantic` increments the cancellation epoch and causes an active batch loop to stop early and return `None`.
  - `#[ignore]` real-model test `aligns_bug_1_markdown_and_long_plain_text_with_the_real_model` loading `docs/drafts/bug_1.md` (asserting heading, prose, bold, inline-code, and every table cell align without dropping below high coverage) plus a > 100-sentence plain-text EN/ZH document.
- [ ] **Green:** Implement in `semantic.rs` and `sentence_alignment.rs`:
  - Replace hardcoded `INFERENCE_THREADS = 2` with `fn inference_threads() -> usize` returning `std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(2, 4)).unwrap_or(2)` and tune `INFERENCE_BATCH_SIZE` to `16`.
  - Add `static CANCEL_EPOCH: AtomicU64 = AtomicU64::new(0)` and `SentenceAlignmentNative::cancel_semantic()` (`CANCEL_EPOCH.fetch_add(1, Ordering::AcqRel)`).
  - Implement a reusable `embed_unique_sorted_batches` helper that deduplicates strings, sorts unique texts by byte length, loops over chunks of `INFERENCE_BATCH_SIZE`, checks `CANCEL_EPOCH.load(Ordering::Acquire) != start_epoch` before each batch (returning `Ok(None)` cleanly if cancelled), and scatters normalized vectors back to original indices.
  - Wire Phase 1 base embeddings and Phase 3 lazy refinement callback in `semantic::align` through `embed_unique_sorted_batches`.

**Validation:**

- Run (red): `mise run test-native -- sentence_alignment::semantic::tests`
- Expected: the deduplication/sorting and cancellation tests fail.
- Run (green): `mise run test-native -- sentence_alignment`
- Expected: all non-ignored native tests pass.
- Optional real-model check (when local E5 model directory is available):
  `LANGNEXT_ALIGNMENT_MODEL_DIR="<path-to-model>" cargo test --manifest-path ext/langnext-native/Cargo.toml sentence_alignment::semantic::tests -- --ignored`
- Expected: all ignored real-model tests pass, including `docs/drafts/bug_1.md` and the > 100-sentence plain-text test.

### Task 6: Wire two-phase remote alignment and abort cancellation in TypeScript

**Seam:** `alignSentences` (`src/features/quick-translate/sentence-alignment.ts`)

**Outcome:** `alignSentences` executes two-phase remote alignment (1 HTTP request when no gaps exist; small 2nd batch only when `refinementInputs` is non-empty), forwards `AbortSignal` to `SentenceAlignmentNative.cancelSemantic?.()` for offline E5, and stays compatible with legacy test mocks.

**Files:**

- Modify: `src/features/quick-translate/sentence-alignment.ts`
- Create: `tests/features/quick-translate/sentence-alignment.test.ts`

**Steps:**

- [ ] **Red:** Create `tests/features/quick-translate/sentence-alignment.test.ts` testing `alignSentences` (with injected/stubbed native and embed functions or module overrides):
  - Remote 1:1 case: `refinementInputs` returns `[]` -> `embedTexts` is called once, `alignEmbeddings` is called once, `alignRefinedEmbeddings` is not called.
  - Remote gap case: `refinementInputs` returns `["a b"]` -> `embedTexts` is called twice (second call contains only `["a b"]`), and `alignRefinedEmbeddings` receives base + refinement vectors.
  - Abort between Phase 1 and Phase 2 skips the 2nd `embedTexts` call and returns `[]`.
  - Offline E5 case (`choice === null`): aborting `signal` invokes `SentenceAlignmentNative.cancelSemantic()` and cleans up the abort listener after completion.
- [ ] **Green:** Update `src/features/quick-translate/sentence-alignment.ts`:
  - Accept an optional `deps?: AlignSentencesDeps` parameter (defaulting to `SentenceAlignmentNative`, `embedTexts`, `isE5`) so unit tests run directly and fast without headless `open()`.
  - For `!choice`, attach an `{ once: true }` abort listener that calls `SentenceAlignmentNative.cancelSemantic?.()`, run `SentenceAlignmentNative.alignSemantic(source, blocks)`, and remove the listener in `finally`.
  - For `choice !== null`, fetch `baseEmbeddings = await embedTexts(choice, texts, signal)`; if `SentenceAlignmentNative.refinementInputs` and `SentenceAlignmentNative.alignRefinedEmbeddings` are present, compute `extraTexts = await SentenceAlignmentNative.refinementInputs(source, blocks, baseEmbeddings, e5)`; if `extraTexts.length > 0` and `!signal.aborted`, embed `extraTexts` and return `alignRefinedEmbeddings(...)`; otherwise return `alignEmbeddings(...)`.

**Validation:**

- Run (red): `mise run test -- tests/features/quick-translate/sentence-alignment.test.ts`
- Expected: tests fail because two-phase refinement and `cancelSemantic` forwarding are not implemented.
- Run (green): `mise run test -- tests/features/quick-translate/sentence-alignment.test.ts`
- Expected: all tests in `sentence-alignment.test.ts` pass.

### Task 7: Eliminate duplicate Markdown preparation in `QuickTranslatePopup` and add UI regression tests

**Seam:** `QuickTranslatePopup` (`src/features/quick-translate/popup.tsx`)

**Outcome:** `QuickTranslatePopup` reuses prepared Markdown `targetBlocks` between the async alignment effect and `resolveCardAlignment` (avoiding double parsing on long Markdown translations), and headless UI tests confirm both long plain-text and `bug_1.md`-scale Markdown results render interactive sentence highlights and popovers.

**Files:**

- Modify: `src/features/quick-translate/popup.tsx`
- Modify: `tests/app/quick-translate.test.tsx`

**Steps:**

- [ ] **Red:** Add tests in `tests/app/quick-translate.test.tsx` (using `await app.waitFor(...)` per NSH 0.12.0 headless testing conventions):
  - A long plain-text translation (> 70 sentences) aligns and highlights hovered/clicked sentences in `QuickTranslatePopup` without dropping alignment.
  - A `bug_1.md`-scale Markdown translation (headings, bold, inline code, GFM table, > 70 sentences) aligns headings, prose, and table cells in `QuickTranslatePopup` and invokes `TextView.parse` / Markdown preparation only once per result rather than parsing twice before rendering.
- [ ] **Green:** In `src/features/quick-translate/popup.tsx`:
  - Store the `PreparedMarkdownAlignment` (or reuse `prepared` created in the alignment effect until consumed by `resolveCardAlignment`) on `SemanticPairEntry` so `resolveCardAlignment` finalizes that prepared document directly instead of calling `prepareMarkdownAlignment(input.text)` a second time. (Ensure cache eviction or re-finalization for back-translation comparison clones or re-prepares cleanly when `prepared` was already mutated.)

**Validation:**

- Run (red): `mise run test -- tests/app/quick-translate.test.tsx --filter "long"`
- Expected: the new long-text / single-pass preparation test fails.
- Run (green): `mise run test -- tests/app/quick-translate.test.tsx tests/features/quick-translate/sentence-highlight.test.tsx tests/app/alignment-channel.test.tsx`
- Expected: all new and existing quick-translate alignment tests pass.

## Final Validation

- Run: `mise run verify-fast`
- Expected: formatting, oxlint, Clippy, and NSH TypeScript/Rust checks all pass with zero errors.
- Run: `mise run test-native -- sentence_alignment`
- Expected: every Rust `sentence_alignment` unit test passes.
- Run: `mise run test -- tests/features/quick-translate/sentence-alignment.test.ts tests/features/quick-translate/sentence-highlight.test.tsx tests/app/alignment-channel.test.tsx tests/app/quick-translate.test.tsx`
- Expected: all alignment unit and headless UI tests pass.

## Failure Behavior

- Inputs exceeding `1024` sentences per side — `Plan::new` returns `None`, `embedding_inputs` returns `[]`, offline `align_semantic` returns `Ok(None)`, and the UI renders the full translation without alignment highlights (no crash, no OOM).
- Aborted offline E5 job — `cancel_semantic` bumps the epoch, the worker stops before the next batch, releases `RUNTIME`, and returns `Ok(None)`.
- Remote embedding HTTP/auth/network failure on Phase 1 or Phase 2 — throws `ProviderProtocolError`, `popup.tsx` records `pairs = null` and displays `quickTranslate.alignmentError` while keeping the translation visible.
- Legacy mock length mismatch in `refinement_inputs` — returns `[]` instead of failing, allowing `alignSentences` to fall back cleanly to `alignEmbeddings`.

## Privacy and Security

- Offline E5 performs all inference locally with zero network requests.
- Remote embedding providers continue routing exclusively through `createHttpFetch` with `privatePayloads: true` in `src/modules/ai/runtime/embeddings.ts`; never log source/target sentences or credentials above debug level.
- Deduplication and length-sorted batching keep all text in memory for the lifetime of a single alignment call only.

## Rollout Notes

- No persisted setting schema changes or user migrations are required.
- Existing downloaded `multilingual-e5-small` ONNX model files remain compatible without re-downloading.
- Do not add a release marker for this change.

## Risks and Mitigations

- **Indented plain text misclassified as Markdown code blocks** — `source_blocks.rs` skips only `CodeBlockKind::Fenced`, treating `CodeBlockKind::Indented` as ordinary prose.
- **Extra HTTP round-trip on remote providers** — Phase 3 triggers a 2nd request only when unmatched gaps exist; clean 1:1 translations take 1 request with ~50% fewer tokens than before.
- **Banded DP missing a match after a large skipped section** — Coarse group/window corridor DP runs first (using mean base embeddings at zero model cost) and centers the sentence band around the shifted corridor.
- **NSH `TextView` mutation on reused `PreparedMarkdownAlignment`** — Consume/detach the cached `PreparedMarkdownAlignment` once upon finalization and re-prepare only if a second finalization (such as back-translation comparison) needs a fresh AST.

## Open Questions

None.

## Out of Scope

- Fixing narrow-popup horizontal clipping of Markdown tables inside NSH `TextView` (separate UI layout issue visible in the `bug_1.md` screenshot).
- Adding a user-visible warning banner when a document exceeds `1024` sentences per side (can be added later if needed).
- Streaming incremental sentence alignment before a translation finishes.
