# Implementation Plan

**Goal:** Fix the eight reviewed transfer and Google Drive sync defects. Prove that a second installation can adopt, edit and reconcile a configuration without losing local changes or publishing unapproved keys.

**Inputs:** Review of `9c4c45f2` against [storage](2026-12-12-persistence-normalization-plan.md), [encryption](2026-12-12-configuration-encryption-plan.md), [local transfer](2026-12-12-configuration-transfer-plan.md) and [Drive sync](2026-12-12-google-drive-sync-plan.md). Issue numbers below refer to that review, not tracker IDs. All fixes are pending.

**Assumptions:** Keep whole-configuration replacement on full launch, including undo. Keep Quick Translate history local and independent. Do not change file formats, crypto profiles, Drive scopes, retention or providers. Use the existing stores, journal and ledger.

**Architecture:** Settings reviews and stages a change. Startup is the only place that applies it. The sync engine consumes a verified receipt before advancing the baseline. Manual and automatic operations share the same account state and publication checks.

**Tech Stack:** NSH, TypeScript, Rust, SQLite, OS credential storage and mise.

---

## File map and test boundaries

Paths in braces expand to separate files. Modify the listed files unless marked new. Each task uses the corresponding row, including its tests. For Settings and startup messages, use `t()` and update `locales/{en,zh-CN}.yml` in the same task.

| Task / review issue | Public behavior and implementation files | Tests |
| --- | --- | --- |
| 1 / #1 | Confirm, cancel and reopen: `src/app/{startup,startup-error}.tsx`, `src/features/settings/transfer-section.tsx`, `src/features/configuration/{replacement-application,recovery}.ts` | `tests/App.test.tsx`, `tests/features/settings/configuration-section.test.tsx`, `tests/features/configuration/{replacement-application,recovery}.test.ts` |
| 2 / #2 | Preview, restore and use credentials: `src/features/configuration/{credentials,replacement,model-reconstruction,storage-reconstruction,replacement-application,recovery}.ts`, `src/features/settings/transfer-section.tsx`, `src/features/{models,presets,tts}/store.ts`, `src/framework/integrations/credential-vault.ts` | `tests/features/configuration/{credentials,replacement,storage-reconstruction,replacement-application}.test.ts`, `tests/features/settings/configuration-section.test.tsx` |
| 3 / #5 | Review undo and retain recovery data: `src/features/configuration/{recovery,replacement-application}.ts`, `src/features/settings/transfer-section.tsx`, `ext/langnext-native/src/configuration_journal.rs` | Inline journal tests, `tests/features/configuration/recovery.test.ts`, `tests/features/settings/configuration-section.test.tsx` |
| 4 / #7 | Stage a remote choice and confirm it after launch: `src/features/sync/{engine,ledger,automatic}.ts`, `src/features/settings/sync-section.tsx`, `src/features/configuration/{replacement-application,recovery}.ts`, `src/app/startup.tsx` | `tests/features/sync/{engine,ledger}.test.ts`, `tests/App.test.tsx` |
| 5 / #3 | Join an existing dataset: `src/features/settings/sync-section.tsx`, `src/features/sync/{decision,engine,ledger}.ts` | `tests/features/settings/sync-section.test.tsx`, `tests/features/sync/{decision,engine}.test.ts` |
| 6 / #4 | Choose a conflict winner: same files and tests as Task 5 | Extend Task 5 tests |
| 7 / #8 | Approve credential changes before publication: `src/features/sync/{engine,ledger,automatic}.ts`, `src/features/configuration/credentials.ts`, `src/features/settings/sync-section.tsx` | `tests/features/sync/{engine,ledger}.test.ts`, `tests/features/settings/sync-section.test.tsx` |
| 8 / #6 | Change automatic sync immediately: `src/features/sync/{automatic,scheduler,engine,preferences}.ts`, `src/features/settings/sync-section.tsx`, `src/app/startup.tsx`, `docs/development.md` | **New** `tests/features/sync/automatic.test.ts`, existing `tests/features/sync/scheduler.test.ts`, `tests/features/settings/sync-section.test.tsx` |

## Execution

Work in order. Confirm the public test boundaries before implementation. Follow `/tdd`: add one failing behavior test, run the listed command, implement the smallest fix and rerun the same command. Repeat for each case. Missing imports, timeouts and zero matching tests do not count as red or green. Commit each passing task locally.

Use disposable profiles, synthetic secrets and the existing test ports. Exercise real codecs, encryption, journal and ledger. Use injected `fetchImpl` for Drive and controlled timers for scheduling. A direct call to an apply helper does not test startup. A button's presence does not test the resulting action.

### 1. Apply local imports exactly once on launch

- [ ] **Red:** Confirm an import that changes the language. Close the app and reopen `App.tsx` with the same storage and journal. Today `recoverConfigurationJournal` returns `prepared` and `startWork` ignores it. Expect the new language on the first rendered page, with no manual apply call.
- [ ] **Green:** Handle `prepared` after `initializeIntegrations` and before the parallel store loads. Use the authenticated journal entries. Compare all affected values, including absence and mixed local fields, with their recorded originals before writing. Reject stale changes and show a review-required result. Keep read errors distinct from mismatches. Never start the shell after a blocked recovery.
- [ ] Verify exact writes and the reconstructed portable snapshot against `expected` before committing. Roll back on mismatch. Keep the existing recovery rules for `applying` and `committed`. Show pending status and allow cancellation of a prepared local import. Do not let this action clear a sync transaction.
- [ ] Reopen twice, edit a setting between staging and restart, cancel before restart and interrupt a write. Expect no replay, no stale overwrite and no partial configuration. Closing to the tray must not activate anything.

**Red → green:** `mise run test -- tests/App.test.tsx tests/features/settings/configuration-section.test.tsx tests/features/configuration/recovery.test.ts tests/features/configuration/replacement-application.test.ts`.

### 2. Restore the approved credential set, not just the settings

- [ ] **Red:** Export a provider key, DeepLX token and Baidu key pair to an encrypted file. Import on an empty profile and reopen. Verify access through the real owner readers. Today `stageConfigurationReplacement` passes no credentials to `buildConfigurationWriteEntries`.
- [ ] **Green:** Use one binding plan for preview and journal creation. Distinguish omitted `credentials` from `[]` in both the approval digest and write plan. Omission preserves only matching local destinations. A present set replaces the selected owners' credentials, even when empty. Handle removed owners and changed destinations explicitly. A matching endpoint does not mean the key value is unchanged.
- [ ] Compare affected bindings and values privately at review and staging. Show destinations and counts for additions, replacements, removals and missing keys. Obtain separate consent for changes. Never render secrets or their digests. Reject a change after preview, including a key-only edit.
- [ ] Pass approved secret writes, removals, owner flags and generated local references into the same sealed transaction. Reuse provider and preset key helpers, capability namespaces and the vault encoder. Extract a pure encoding helper if needed; do not call a live vault write while staging. Never accept storage addresses from the file. Verify raw values before store load and owner-visible results after reopen.
- [ ] Test key-only replacement, explicit removal, changed endpoint, credential-free export with no secret reads and rollback after a secret write. Preserve the ability to edit a restored preset without a key.

**Red → green:** `mise run test -- tests/features/configuration tests/features/settings/configuration-section.test.tsx`.

### 3. Prevent undo from overwriting later changes

- [ ] **Red:** Apply an import, edit an affected preset, then select Undo. Expect a stale-state notice, no writes and no loss of the committed record. Today undo immediately writes the reverse entries.
- [ ] **Green:** Preview the reverse change against the committed post-image. Recheck on confirmation and launch. Reject any changed affected value or binding. Preserve unrelated edits. Set the undo target to the original portable configuration, not the forward `expected` value. Stage with origin `undo`; do not apply from Settings.
- [ ] The journal has one slot. Seal and verify the successor before atomically exchanging the expected committed transaction for a prepared one in SQLite. Reuse this operation for subsequent imports. If preparation fails, retain the prior row and key. Retire the old key only after durable replacement. Never replace a pending sync receipt before Task 4 consumes it.
- [ ] Test cancellation, failed staging, absence restoration, restart and a second launch. A file import or undo is a local change, not permission to publish.

**Red → green:** `mise run test-native -- configuration_journal` and `mise run test -- tests/features/configuration/recovery.test.ts tests/features/settings/configuration-section.test.tsx`.

### 4. Activate remote configuration through the same startup path

- [ ] **Red:** Select a remote successor. Before restart, expect unchanged live stores, unchanged accepted clock and a pending transaction. Today `chooseReviewed` calls `applyPreparedConfigurationReplacement` immediately.
- [ ] **Green:** Remove live apply and confirmation from Settings. Persist the account-bound proposal through `stageSyncReplacement`. Expose pending status and use `cancelSyncReplacement` for cancellation. Block publication, disconnect and conflicting replacements while the transaction is unresolved.
- [ ] Apply through Task 1. After store load, reconcile the ledger with the receipt via `confirmSyncReplacement`, even when automatic sync is off. Require matching account, transaction ID, origin and fresh payload digest. Run this local step before any sync operation; do not wait for Google to start the app. If the ledger is locked, keep the receipt and pause sync for retry.
- [ ] Cover restart before staging, after commit but before acknowledgment, rollback, cancellation and stale input. Advance the baseline once on verified success only. Clear a definitively cancelled proposal without advancing it. Never echo an ordinary download back to Drive.

**Red → green:** `mise run test -- tests/features/sync/engine.test.ts tests/features/sync/ledger.test.ts tests/App.test.tsx`.

### 5. Let a second device complete first use

- [ ] **Red:** Connect device B to A's existing encrypted dataset. Unlock and attempt to choose A's configuration. Today `first_use_existing` shows a message, but the UI renders candidates only for `review_required`.
- [ ] **Green:** Show the dataset credential policy and require acceptance before collecting local secrets. Route first use into the same comparison UI as later reviews. Offer use remote, publish local after review, or cancel. Adopt identical content with one dominant head without an upload or restore. Send divergent heads to Task 6. Keep first-use publication subject to Task 7.
- [ ] Test cancellation without baseline changes, adoption without creating a device file, next-launch activation and subsequent no-op sync. Re-list before creating the first dataset; if another device created it meanwhile, return to comparison.

**Red → green:** `mise run test -- tests/features/settings/sync-section.test.tsx tests/features/sync/decision.test.ts tests/features/sync/engine.test.ts`.

### 6. Resolve concurrent local and remote edits

- [ ] **Red:** From one accepted baseline, edit locally and publish a different remote successor. Select remote. Today staging compares the local digest with `acceptedDigest` and rejects the very edit under review. Also test choosing local when no remote file represents it.
- [ ] **Green:** Capture the local digest at review, distinct from the accepted baseline. Offer the current local configuration and distinct undominated remote candidates. Bind approval to account, policy, local digest, reviewed file IDs, versions, clocks and payload digests. Recheck before acting. A later edit or changed remote view requires a new comparison.
- [ ] For local selection, publish from the reviewed clocks. For remote selection, retain the resolution intent through Task 4. After commit, recheck the remote view before publishing the resolution. Join only accepted clocks and increment this writer once. Persist and retry the same ciphertext using the existing upload intent. Do not treat a simple download as a conflict resolution.
- [ ] Test both choices, cancellation and a remote update during restart. For `{A:2}` and `{A:1,B:1}`, resolution by B yields `{A:2,B:2}` exactly once. The next comparison must be a no-op.

**Red → green:** `mise run test -- tests/features/sync/decision.test.ts tests/features/sync/engine.test.ts tests/features/settings/sync-section.test.tsx`.

### 7. Require approval before publishing credential changes

- [ ] **Red:** With credential sync enabled, change only a key. Trigger scheduled and manual sync. Expect a review request and no Drive mutation until explicit approval. Today a local-only decision proceeds directly to `prepareSyncUpload`.
- [ ] **Green:** Route first publication, ordinary uploads and conflict resolutions through one approval check. Keep a credential comparison summary inside the encrypted ledger, scoped to owner and destination. Update it only with a verified baseline. Do not store raw keys in the summary. When the summary is absent, require a manual review before publishing credentials. Update ledger validation and fixtures together.
- [ ] Show affected owners and change types without values. Bind consent to the exact proposed payload and reviewed remote state. Seal only that verified capture. If either side changes, invalidate approval. A retry of an existing approved intent must use the original bytes. Preserve mandatory review for file imports, undo and partial saves.
- [ ] Test new, changed and removed credentials, rejection, a key edit during review, unrelated configuration changes and disabled credential sync. With credentials off, do not read keys. Never read history for comparison.

**Red → green:** `mise run test -- tests/features/sync/engine.test.ts tests/features/sync/ledger.test.ts tests/features/settings/sync-section.test.tsx`.

### 8. Make the automatic sync switch control the running app

- [ ] **Red:** Enable sync on a reconciled, unlocked account without restarting. Trigger a save, then disable sync and advance the clock. Expect one comparison while enabled and none after disabling. Today the switch only writes a preference.
- [ ] **Green:** Use one app-owned start/stop path for startup and Settings. Require a reconciled account and available authorization. Use an active session with consent; do not remember a key implicitly. If startup cannot unlock, show the paused state. Reflect preference-write failures in the control. Do not duplicate listeners when reopening Settings.
- [ ] Stop timers, unsubscribe and cancel outstanding work on disable, disconnect or quit. Ignore late completions, including a startup still unlocking. Retain uncertain upload intents for read-back. Serialize manual and scheduled operations per account and reload the latest ledger inside that boundary instead of using separate stale copies. Do not let a new account inherit another account's opt-in.
- [ ] Test rapid toggles, foreground checks, manual sync between scheduled runs, review pauses and shutdown. Update `docs/development.md` with the actual restart, consent and scheduler behavior.

**Red → green:** `mise run test -- tests/features/sync/automatic.test.ts tests/features/sync/scheduler.test.ts tests/features/settings/sync-section.test.tsx`.

## Final validation and handoff

- [ ] Run `mise run verify-fast`, then `mise run test`. Confirm the new startup, Settings, sync and native journal cases ran. Record failures and timeouts separately. Use `mise run verify` for release preparation or if build, dependency or packaging changes become necessary.
- [ ] On disposable desktop profiles, export on A, restore on B, restart twice and check model routing, synthetic keys, undo and unchanged history. Test both locales. Inspect logs for synthetic secret markers.
- [ ] With explicit approval only, use two signed installations and a dedicated Google test account. Verify first join, divergent offline edits, restart, key-only review, disable and reconnect. Confirm there is no second upload after convergence. Do not use production accounts, revoke grants or delete Drive data.
- [ ] Update the original transfer and sync checklists against observed results. Record commit IDs and any unverified platform or Google checks. Do not mark live acceptance complete from injected HTTP tests.

**Open gates:** No product decision is needed to start Task 1. Signed desktop checks and the live Google pilot require approved test environments. Keep automatic sync out of rollout until the manual two-device flow passes.
