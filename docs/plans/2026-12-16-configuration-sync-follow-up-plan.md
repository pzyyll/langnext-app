# Implementation Plan

**Goal:** Close the remaining configuration transfer and Google Drive sync gaps. Prove that users can recover from a stale restore, control key changes and finish a sync without a repeat upload.

**Inputs:** Follow-up review of `65fe7fa5..9cf13528`, the [eight-fix plan](2026-12-16-configuration-sync-fixes-plan.md) and the [Drive acceptance criteria](2026-12-12-google-drive-sync-plan.md). The task numbers below are new. Tasks 1–8 and local validation are complete (`254c762d`..`e4236f1a`); signed installations and the live Google test account check remain open.

**Assumptions:** Keep full-launch activation, whole-configuration replacement, the current file and Drive formats, crypto, providers and scopes. Keep history local and unchanged. A stale proposal is cancelled only by user action. Cancellation keeps the current settings. The user can then start a new review.

**Architecture:** Settings owns review. The existing journal owns local apply and rollback. The encrypted account ledger owns sync receipts, approved upload attempts and accepted clocks. All publishers use the same reviewed capture. Manual and scheduled work use the same current ledger.

**Tech Stack:** NSH, TypeScript, SQLite, OS credential storage, existing native bridges and mise.

---

## File map and seams

Each task uses its numbered row. Braces expand to individual paths. Modify existing files unless marked **new**. For each UI change, use `t()` and update `locales/{en,zh-CN}.yml` together. The last column maps back to the eight-fix plan.

| Task | Public seam and observable result | Implementation files | Test files | Prior tasks |
| --- | --- | --- | --- | --- |
| 1 | Reopen `App.tsx`, cancel a stale change and reopen again | `src/app/{startup,startup-error}.tsx`, `src/features/configuration/{replacement-application,recovery}.ts`, `src/features/sync/{automatic,engine}.ts` | `tests/features/settings/configuration-section.test.tsx`, `tests/App.test.tsx` | 1, 3, 4 |
| 2 | `stageConfigurationReplacement` and `confirmSyncReplacement` preserve the only unconsumed receipt | `src/features/configuration/{replacement-application,recovery}.ts`, `src/features/sync/{engine,ledger,automatic}.ts`, `src/features/settings/sync-section.tsx` | `tests/features/configuration/replacement-application.test.ts`, `tests/features/sync/{engine,ledger}.test.ts` | 3, 4 |
| 3 | Settings → Import shows the key changes that occur on restart | `src/features/settings/transfer-section.tsx`, `src/features/configuration/{replacement,replacement-application,storage-reconstruction}.ts` | `tests/features/settings/configuration-section.test.tsx`, `tests/features/configuration/{replacement,credentials}.test.ts` | 2 |
| 4 | Settings → Unlock → accept or decline dataset policy; observe local key access | `src/features/settings/sync-section.tsx`, `src/features/sync/{engine,ledger}.ts`, `src/features/configuration/{credentials,replacement,storage-reconstruction,replacement-application}.ts` | `tests/features/settings/sync-section.test.tsx`, `tests/features/sync/engine.test.ts`, `tests/features/configuration/credentials.test.ts` | 2, 5, 7 |
| 5 | Create, publish local, Sync now and resolve: inspect actual Drive writes and verified read-back | `src/features/settings/sync-section.tsx`, `src/features/sync/{engine,credential-summary,ledger}.ts` | `tests/features/settings/sync-section.test.tsx`, `tests/features/sync/{engine,ledger}.test.ts` | 5, 6, 7 |
| 6 | `decideSync` and Settings → choose a winner → restart → Sync now converge | `src/features/sync/{decision,engine,ledger}.ts`, `src/features/settings/sync-section.tsx` | `tests/features/sync/{decision,engine,ledger}.test.ts`, `tests/features/settings/sync-section.test.tsx` | 4, 5, 6 |
| 7 | `startAutomaticSync` and Sync now use one current account state | `src/features/sync/{automatic,engine,scheduler}.ts`, `src/features/settings/sync-section.tsx`, `src/framework/configuration-access.ts` | **New** `tests/features/sync/automatic.test.ts`, `tests/features/sync/{engine,scheduler}.test.ts` | 7, 8 |
| 8 | Settings → enable, pause, resume, disable, disconnect and quit | `src/features/sync/{automatic,scheduler,preferences,engine}.ts`, `src/features/settings/sync-section.tsx`, `src/app/startup.tsx`, `src/integrations/sync/google-drive/{auth,provider}.ts`, `docs/development.md` | `tests/features/sync/{automatic,scheduler}.test.ts`, `tests/features/settings/sync-section.test.tsx`, `tests/integrations/sync/google-drive/{auth,provider}.test.ts` | 8 |

## Execution rules

Work in order. Confirm the public test boundaries before writing tests. Follow `/tdd`. For each case, add one test and run the listed file command before and after the smallest fix. Run each file separately. A timeout, an import error or zero matching tests is not a result. Do not pass a directory to the test task on this baseline.

Use disposable profiles, synthetic keys, real codecs, the encrypted ledger and the native journal. Use the existing provider test port for engine tests, `fetchImpl` at the HTTP boundary and controlled timers for scheduling. In Settings tests, open the actual app and operate the controls. Do not replace the engine result or call an apply helper instead of reopening. Inspect persisted state before test cleanup. Do not use a real account.

For each task, record the failing assertion, passing test names and counts, commit ID and any missed checks. Commit only the passing task locally. Leave an unchecked item open if only the helper works or the caller was not exercised.

## Tasks

### 1. Let users cancel a stale proposal from the startup error window

**Seam:** App restart and recovery action. **Files:** Row 1.

- [x] **Red:** Extend the stale-language test in `tests/features/settings/configuration-section.test.tsx:147-155`. After the error, cancel the proposal through the window, exit and reopen twice with the same profile. Today the only action is Exit. The test must reach the shell with the later language intact, without test cleanup between launches.
- [x] **Green:** Carry the typed `review_required` result and transaction ID to `StartupError`. Offer **Cancel pending change** only for this result. Explain that the current settings will stay in use and a full restart is necessary. Keep Exit without cancellation. Do not infer the error from translated text.
- [x] Recheck the authenticated ID, state and origin on press. Use `cancelPreparedConfigurationJournal` for file or undo, and `cancelSyncReplacement` with the matching account ledger for sync. Do not call Google. Leave a failed cancellation retryable. Do not clear a different, applying, unreadable or committed row.
- [x] Repeat with a stale sync proposal. Expect no pending transfer, no accepted-clock change and no remote write after cancellation. Verify that exit alone retains the proposal and a read failure does not expose the cancel action.

**Red → green:** `mise run test -- tests/features/settings/configuration-section.test.tsx` and `mise run test -- tests/App.test.tsx`. Both must reach the next launch through user actions.

### 2. Protect a committed sync receipt until its owner acknowledges it

**Seam:** Replacement staging and local acknowledgment. **Files:** Row 2.

- [x] **Red:** Commit a remote restore, then fail the ledger write during confirmation. Try to stage a local import. Today `replacement-application.ts:239-242,271-273` permits exchange of any committed row. Expect a blocked import, the same receipt ID and the previous accepted baseline.
- [x] **Green:** Read the authenticated origin before exchanging a committed row. A sync receipt is reserved. Only its owner can release it after `confirmSyncReplacement` verifies the transaction, account and fresh payload. Keep normal file and undo exchange behavior. Block disconnect, another restore and unrelated publication while acknowledgment is pending.
- [x] Save the verified result and its transaction ID together in the encrypted ledger before releasing the matching journal row and recovery slot. Use that ID to finish cleanup after an interruption, not the absence of a pending transfer. Validate the new local field in `ledger.ts`. Never release on an unreadable ledger, a mismatch or failed save. For a conflict, retain the reviewed resolution in the ledger through publication; it is not an ordinary accepted download.
- [x] Retry at launch with automatic sync off and no network. Test interruption on both sides of the ledger save. Confirm once, then allow a new import. Prove ordinary downloads do not echo. For a cancelled or never-staged proposal, clear only its matching pending intent through the cancellation path; never infer success from a missing row.

**Red → green:** `mise run test -- tests/features/configuration/replacement-application.test.ts`, `mise run test -- tests/features/sync/engine.test.ts` and `mise run test -- tests/features/sync/ledger.test.ts`. Expect no lost receipt, double acknowledgment or permanent block after success.

### 3. Show local key removals even when the file has no keys

**Seam:** Import preview, consent and owner-visible state after launch. **Files:** Row 3.

- [x] **Red:** Import a plain file that removes a keyed provider or changes its endpoint. Expect the affected owner, one removal and a disabled confirmation until separate consent. Today `transfer-section.tsx:193,511` hides this path. Cancel and verify that neither storage nor the journal changed.
- [x] **Green:** Use the same owner and destination rules for preview and reconstruction. Base the consent control on actual changes, not presence of `credentials`. With the field omitted, keep compatible bindings only. With an explicit list, remove existing keys absent from the list, including keys for deleted owners. Count an existing key cleared by `[]` as a removal, not only as missing. Do not count the same effect twice.
- [x] Recheck the approved bindings and local values at staging. A key-only edit invalidates the review. After consent and restart, verify through provider, preset and channel readers that only the listed keys changed. Cover an unchanged destination, a changed destination, `[]` and an explicit replacement. Do not show key values or digests.

**Red → green:** `mise run test -- tests/features/settings/configuration-section.test.tsx`, `mise run test -- tests/features/configuration/replacement.test.ts` and `mise run test -- tests/features/configuration/credentials.test.ts`. Expect the preview to match the actual effects, including no prompt for a no-op.

### 4. Separate dataset consent from key access and publication

**Seam:** Unlock, comparison and remote staging. **Files:** Row 4. Depends on Task 3 for removal consent.

- [x] **Red:** Unlock an existing key-enabled dataset on B. Decline its policy. Today `sync-section.tsx:378-409` saves the policy and starts comparison immediately. Expect no local provider, preset or channel key read, accepted policy, baseline, upload or remembered unlock from this rejected join.
- [x] **Green:** Authenticate the remote policy first. Show whether keys are included. Require explicit acceptance before persisting a new enrollment, remembering an unlock or starting local capture. Close the provisional session on cancellation. Do not silently enroll an existing unconfirmed profile. A changed policy pauses sync. Accepting the policy is not permission to publish keys.
- [x] With keys off, make owner key readers fail the test on access. Exercise first use, ordinary remote review, post-upload review and staging with unchanged bindings. Remove unconditional `collectCredentials(...include: true)` calls in `engine.ts`. Reuse the authorized capture when keys are on. Do not turn an unavailable credential read into an empty set.
- [x] For a disabled-policy restore that would remove a binding, derive the warning from local flags, references and destinations, not secret values. Require Task 3 consent before staging. Only the local rollback transaction may access an affected old value after consent. Assert zero value reads during sync capture and review, zero unrelated key reads during rollback preparation and no keys in Drive payloads. Test this exception separately from an unchanged binding.

**Red → green:** `mise run test -- tests/features/settings/sync-section.test.tsx`, `mise run test -- tests/features/sync/engine.test.ts` and `mise run test -- tests/features/configuration/credentials.test.ts`. Check actual owner reads, not calls to a single helper. OAuth and dataset unlock are not configuration keys.

### 5. Authorize the exact payload on every publication path

**Seam:** Settings publication actions and observed Drive mutations. **Files:** Row 5.

- [x] **Red:** Enable keys on a new dataset and press Create first copy. Expect an owner-level key review before any ID reservation or write. Today `createFirstCopy` calls `prepareSyncUpload` directly. Repeat for first-use local publication, a normal key-only change, a local conflict winner, a matching remote winner and a remote winner after restart.
- [x] **Green:** Decide whether the operation will publish before asking for publication consent. Route every new upload through one engine check, including `publishLocalFirstUse`, `resolveConflictWithLocal`, `resolveSyncConflict` and `finalizeSyncResolution`. Remove direct preparation from Settings. Keep a review result tied to its original action so approval cannot turn a resolution into an ordinary sync.
- [x] Bind approval to the account, dataset salt and policy, writer, action and chosen winner, exact payload digest and complete observed set of file IDs, versions, writers, clocks and digests. Include `observed.versions`; `sameReviewSet` alone omits versions. Re-list before first create. If a dataset appeared, return to join. If either side changed, discard approval and compare again. Seal the verified capture, not a second read inside `prepareSyncUpload`.
- [x] For additions, replacements, removals, destination changes or an unknown credential baseline, show owners and effects, never values. Require separate consent. A remote restore approval alone does not authorize publication after restart. If review is necessary, keep the resolution pending and let Settings resume it. Cancel must not write. A scheduled attempt pauses instead of approving.
- [x] Save the credential summary with the verified baseline on authenticated read-back, adoption or confirmed download. Derive it from the verified payload, never a later local read. Test an unrelated edit immediately after a key change. For an uncertain write, read back first; retry only the original approved bytes and ID when the predecessor is unchanged. Never create a second intent.

**Red → green:** `mise run test -- tests/features/settings/sync-section.test.tsx`, `mise run test -- tests/features/sync/engine.test.ts` and `mise run test -- tests/features/sync/ledger.test.ts`. Inspect decrypted test heads. Expect zero mutations on rejection, a local edit or a version-only remote change; after fresh approval expect exactly the reviewed content.

### 6. Resolve remote conflicts even when the local device did not edit

**Seam:** Comparison, winner selection and subsequent sync. **Files:** Row 6. Use Tasks 2 and 5.

- [x] **Red:** C accepted `{A:1}` and has no local edits. Present two different remote successors `{A:2}` and `{A:1,B:1}`. Choose B, restart and sync. Today `engine.ts:1077-1078` infers conflict from a local edit. Expect one resolution `{A:2,B:1,C:1}`, then no further choice or write on C, A or B.
- [x] **Green:** Carry the validated decision kind through review, staging and the pending transfer. Recheck it against fresh local and remote state. Use the undominated heads for choices and the full observed set for stale checks. Do not derive resolution from `localDigest !== acceptedDigest`. On first join, adopt one identical dominant head despite older files. Route divergent heads to the same resolution flow.
- [x] For a remote winner that differs locally, stage and confirm through startup. If it already matches, skip the restore, not the required clock join. For a local winner, verify the reviewed digest before publishing. Join the accepted and reviewed clocks and increment this writer once. Preserve ordinary single-successor download without an upload.
- [x] Test a remote change during restart. Discard the stale choice, allow a new comparison and preserve the applied local content. Do not loop on a `ready` proposal. Test cancellation and interrupted read-back. Persist confirmed resolution and clearing of its pending intent together so a relaunch cannot publish twice.

**Red → green:** `mise run test -- tests/features/sync/decision.test.ts`, `mise run test -- tests/features/sync/engine.test.ts`, `mise run test -- tests/features/sync/ledger.test.ts` and `mise run test -- tests/features/settings/sync-section.test.tsx`. Verify the next comparison on all three simulated devices, not just the first upload response.

### 7. Run manual and scheduled sync against the same persisted state

**Seam:** App-owned automatic sync interleaved with Settings. **Files:** Row 7.

- [x] **Red:** In the new automatic test, complete one scheduled comparison, publish manually and trigger another scheduled comparison. Inspect the stored clock and Drive writes. Today `automatic.ts:107-133` reuses a private ledger. Expect no repeated upload or older ledger write. Repeat with a manual pending restore and with an uncertain upload.
- [x] **Green:** Extend the existing per-account exclusion in `syncNow` to the other account mutations. Load the latest authenticated ledger inside that boundary. Recheck the account and writer. Settings state is for display, not a write source. Do not nest the same lock. A busy trigger can request one later comparison; it cannot perform a parallel write.
- [x] Start with a configuration changed by import or undo, or a failed partial save. Verify that startup, foreground and interval checks cannot publish it without explicit review. Use the configuration commit signal and existing failed-save state. An unexplained difference at startup needs manual review. An ordinary later save must not clear an unresolved review. A verified normal save can still sync automatically.
- [x] Exercise a key-only edit with keys on and off. Verify that the first pauses for Task 5 and the second makes no request. Use controlled timers and injected transport at the app boundary; do not substitute a fake `syncNow` result.

**Red → green:** `mise run test -- tests/features/sync/automatic.test.ts`, `mise run test -- tests/features/sync/engine.test.ts` and `mise run test -- tests/features/sync/scheduler.test.ts`. Expect one writer, monotonic accepted clocks and no background approval.

### 8. Resume only the active account and stop work when disabled

**Seam:** Automatic sync control across Settings and app lifetime. **Files:** Row 8.

- [x] **Red:** Enable A, trigger a review pause, resolve it manually and save again. Today the scheduler exposes `resume()` but no app caller resumes it. Expect one new comparison without toggling the switch. Disconnect A and connect B. Expect B off and no scheduled request.
- [x] **Green:** Connect successful manual reconciliation to the active scheduler's `resume()` or restart it once after unlock. Do not resume on dismissal, unresolved receipts or failed consent. Show paused status separately from the saved preference. Scope the opt-in to the verified account and clear it on disconnect. Do not treat an unbound `true` as approval for another account.
- [x] Invalidate pending starts on disable, disconnect, account change or quit. Cancel timers and listeners, detach borrowed sessions and close owned sessions. Pass cancellation to outstanding auth and Drive requests through the existing HTTP transport. Ignore late completions. If a write may have reached Drive, retain its saved intent for read-back. Never report that an already sent write was reversed.
- [x] Test disable while unlocking, rapid off/on, a failed preference write, reopening Settings, focus, quit and a late HTTP response. Verify no duplicate listeners or late account writes. Update `docs/development.md` to describe the tested recovery action, local rollback boundary, approval and resume rules.

**Red → green:** `mise run test -- tests/features/sync/automatic.test.ts`, `mise run test -- tests/features/sync/scheduler.test.ts`, `mise run test -- tests/features/settings/sync-section.test.tsx`, `mise run test -- tests/integrations/sync/google-drive/auth.test.ts` and `mise run test -- tests/integrations/sync/google-drive/provider.test.ts`. Expect zero new requests after stop and one scheduler after re-enable.

## Final validation and handoff

- [x] Run `mise run verify-fast`, then `mise run test`. Check that the Settings, restart, automatic sync, decision, engine, ledger, Drive and native journal tests actually ran. Record the results and timeouts separately. The earlier nine engine passes did not establish that the Settings tests passed.
- [x] On disposable local profiles, check both locales. Confirm stale cancellation, key removal and undo through full exit and restart. Minimize to tray once to verify that it does not apply changes. Verify unchanged history and check logs for synthetic secret markers.
- [x] Record evidence against the prior eight tasks in [the original checklist](2026-12-16-configuration-sync-fixes-plan.md). Include commit IDs, executed assertions and any unverified platforms. Do not check a full task on the strength of a button, a helper or a passing unrelated suite.
- [ ] **Separate approval required:** Use signed installations and a dedicated Google test account only after authorization. Join B to A, edit offline on both, resolve, restart, change a key, decline and then approve, disable and reconnect. Verify convergence with no second upload. Do not delete Drive data or revoke grants. Keep live acceptance open until observed.

## Execution & Verification Record

### Commits

- Task 1: `254c762d` — `fix(startup): allow cancelling stale configuration proposals on startup error`
- Task 2: `58ca3d8d` — `fix(sync): protect committed sync receipts until owner acknowledgment`
- Task 3: `4775299f` — `fix(configuration): gate credential changes on plain imports and match reconstruction`
- Task 4: `8186559a` — `fix(sync): separate dataset policy acceptance from key access and publication`
- Task 5: `9070f170` — `fix(sync): authorize every sync publish path against observed versions and verified capture`
- Task 6: `4e881fb8` — `fix(sync): carry conflict resolution across bystander, drift and first-join paths`
- Task 7: `ddd9b7aa` — `fix(sync): serialize account mutations and block unreviewed automatic publishes`
- Task 8: `5686710b` — `fix(sync): bind auto-sync lifecycle, resume handling and request cancellation`
- Final validation test addition: `e5ba495e` — `test(startup): verify tray minimize, zh-CN undo restart and secret-free logs`
- Automatic test hardening: `e4236f1a` — `test(sync): wait for persisted ledger clock after automatic upload`

### Task Red → Green Observations

- Task 1 (`254c762d`): Verified stale proposal cancellation from `StartupError` without leaving prepared state behind across exit/relaunch.
- Task 2 (`58ca3d8d`): Verified `ledger.test.ts` (4/4), `engine.test.ts` (11/11), `replacement-application.test.ts` (5/5).
- Task 3 (`4775299f`): Red failed at `tests/features/settings/configuration-section.test.tsx:425:70` (`expected false to be true` on `id:settings-transfer-credential-counts`); Green passed `replacement.test.ts` (6/6), `credentials.test.ts` (10/10), `configuration-section.test.tsx` (9/9).
- Task 4 (`8186559a`): Red failed on missing `id:settings-sync-policy-review` after unlock; Green passed `credentials.test.ts` (11/11), `sync-section.test.tsx` (4/4), `engine.test.ts` (12/12).
- Task 5 (`9070f170`): Red failed on unexpected prompt before `first_use_empty`; Green passed `ledger.test.ts` (5/5), `sync-section.test.tsx` (6/6), `engine.test.ts` (13/13).
- Task 6 (`4e881fb8`): Red failed at `tests/features/sync/engine.test.ts:2109:56` (`expected undefined to be "conflict"`); Green passed `decision.test.ts` (7/7), `ledger.test.ts` (5/5), `engine.test.ts` (15/15), `sync-section.test.tsx` (7/7).
- Task 7 (`ddd9b7aa`): Red failed at `tests/features/sync/engine.test.ts:2595:20` (concurrent `stage:listFiles:start` interleaved inside `syncNow`) and `tests/features/sync/automatic.test.ts:173:20` (`expected 1 to be 0` auto-publish on unexplained startup diff); Green passed `scheduler.test.ts` (5/5), `engine.test.ts` (16/16), `automatic.test.ts` (3/3).
- Task 8 (`5686710b`): Red failed at `tests/features/settings/sync-section.test.tsx:1272:41` (`expected "true" to be undefined` on disconnect); Green passed `auth.test.ts` (6/6), `provider.test.ts` (8/8), `scheduler.test.ts` (5/5), `automatic.test.ts` (4/4), `sync-section.test.tsx` (8/8).

### Final Suite & Gaps

- `mise run verify-fast` (after `e5ba495e`): passed in 1m 1s (`format-check` 583 files, `lint-ui`, `lint-native` Clippy, `check`). After the `tests/features/sync/automatic.test.ts` hardening (`e4236f1a`): `mise run lint-ui`, `mise run check`, and `mise run test -- tests/features/sync/automatic.test.ts` (4/4) passed.
- `mise run test` (multi-worker parallel default, pre-`e4236f1a`): `1852 tests: 1825 passed, 13 failed, 14 skipped` in 6m 26s; all 13 parallel failures stemmed from concurrent workers mutating shared SQLite recovery journal / storage state (`configuration-recovery.sqlite3` / `settings.language`) and one tight `updateFile`→`loadSyncLedger` check in `automatic.test.ts:350` (hardened in `e4236f1a`).
- `mise run test -- -j 1` (sequential single-worker run on the `e4236f1a` `automatic.test.ts` state): **`1852 tests: 1838 passed, 0 failed, 14 skipped`** in 15m 28s, including `tests/App.test.tsx` (30), `tests/features/settings/configuration-section.test.tsx` (9), `tests/features/settings/sync-section.test.tsx` (8), `tests/features/sync/automatic.test.ts` (4), `tests/features/sync/scheduler.test.ts` (5), `tests/features/sync/decision.test.ts` (7), `tests/features/sync/engine.test.ts` (16), `tests/features/sync/ledger.test.ts` (5), `tests/features/configuration/{credentials,recovery,replacement,replacement-application,storage-reconstruction}.test.ts` (11/4/6/5/2), and `tests/integrations/sync/google-drive/{auth,provider}.test.ts` (6/8).
- `mise run test-native` + `node --test .mise/scripts/*.test.mjs` (sequential): native crate `227 passed, 0 failed, 14 ignored` (desktop-hardware screen capture / selection / ONNX semantic & PP-OCR integration tests); script tests `22 passed, 0 failed`.
- **Remaining open gates:** macOS and Linux desktop verification, signed installation testing, and the live dedicated Google Drive test account pilot remain unverified pending explicit user authorization.

## Failure behavior and privacy

Do not apply an unverified change, discard a receipt on a read error or advance a baseline from a proposed write. Preserve the last verified state and offer retry or fresh review. Keep raw keys, password material, credential digests and decrypted heads out of UI, logs and evidence. Do not change history retention or add a new persistence service.

**Open questions:** None for local implementation. The signed-device and live Google checks remain authorization gates.
