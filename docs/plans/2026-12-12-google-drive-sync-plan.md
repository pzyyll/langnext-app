# Implementation Plan

**Goal:** Synchronize encrypted portable configuration, but no translation history, between Windows and macOS installations. Use Google Drive as the first provider.

**Inputs:** [Normalization](2026-12-12-persistence-normalization-plan.md), [encryption](2026-12-12-configuration-encryption-plan.md), [transfer and recovery](2026-12-12-configuration-transfer-plan.md), and the Google references below. The code baseline is `b4d45a55`. Complete stages A–C first. The user selected configuration-only sync.

**Assumptions:**

- Stage D. One active account and one dataset per account. No backend, general Drive access, remote backup archive, translation content, attachments or second provider. User-written prompts and other portable settings can still contain private text.
- Start with manual sync. Offer automatic checks and publishing only after the first explicit reconciliation. Inbound changes use the same next-launch activation and recovery as a local configuration import. Surface pending changes; never claim that live windows already changed.
- Encryption is mandatory. API keys are excluded by default. The first device sets the dataset's credential policy. Joining devices must explicitly accept it. Do not silently change policy or rotate a password in v1.

**Architecture:** A Drive adapter lists and reads current device files and writes only its installation's file. A provider-independent engine authenticates heads, compares their causal histories with a local baseline and chooses an action. The transfer service applies changes; an encrypted local ledger makes interrupted uploads and restores resumable.

**Tech Stack:** TypeScript, NSH desktop, `src/services/http.ts`, Rust loopback listener, OS credential storage, existing SQLite support and the three preceding plans. No Drive desktop client or push service.

---

## Scope and dependencies

- The sync engine receives only stage A's `readConfiguration`, stage C's opt-in `collectCredentials`, configuration codec, replacement preview, journal and receipts, and the stage B sync and ledger operations. Use the initialized integration registry. No generic file picker, directory upload, database copy or history reader is a sync dependency.
- A head is one installation's latest encrypted configuration and its version vector. Only the strict `langnext.config` inner object may appear in a head. Reject `langnext.quickHistory`, a history property anywhere outside the allowlist, a local file envelope and any attachment. Do not read or publish Quick Translate, image or document history, document agent tasks, Anki content, local dictionary indexes, usage totals, device permissions or logs.
- Keep `SyncProvider` independent of the capability registry in `src/app/integrations-setup.ts`. Drive authorization belongs to sync, not to translation, OCR, TTS or a Google Cloud preset. Do not reuse service API keys, channel credentials or billing state for Drive access.

## Release prerequisites

1. Use one dedicated Google Cloud project for the distribution. Keep tests and production in separate projects. Enable Drive API, configure branding, privacy disclosures, test users and a Desktop OAuth client. Supply the public client ID through a build-time setting. No developer token or confidential client secret in the repository. Disable Connect when unconfigured; local transfer must still work.
2. Request only `https://www.googleapis.com/auth/drive.appdata`. Check the [Drive discovery document](https://www.googleapis.com/discovery/v1/apis/drive/v3/rest) for `about.get`, `files.generateIds`, `files.list`, `files.get`, `files.create` and `files.update`. With approval, verify the actual desktop token exchange, permission ID, ID reservation in the app data space and read-back using that scope alone. If any operation is unavailable, stop the pilot. Do not widen scope or silently change the protocol.
3. [App data](https://developers.google.com/workspace/drive/api/guides/appdata) explicitly supports application configuration. [Drive terms](https://developers.google.com/workspace/drive/api/terms) and [Workspace policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) restrict app-content backups. Confirm this exact sync use, including optional encrypted credential content, before public rollout. Keep unconfirmed uses disabled. If credential sync is not approved, disable its opt-in and refuse such datasets rather than silently stripping credentials. Never advertise or implement cloud backup, revision browsing or retention of user documents.
4. Complete applicable [scope and app verification](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). External Testing refresh tokens for this scope normally [expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration). A short successful test does not prove production unattended access.

## Protocol

### Identity, storage and transport

- Use [desktop authorization code with PKCE](https://developers.google.com/identity/protocols/oauth2/native-app), system browser, random state, S256 and a unique verifier. Bind a temporary listener to `127.0.0.1` on an OS-assigned port before opening the browser. Use the same redirect URI at token exchange. Reject wrong host, path, method, state, duplicate parameters and replay. Bound request size and wait time. Close on success, denial, cancellation, timeout or shutdown. No embedded login or pasted codes.
- Use offline authorization. Verify granted scope. Call `about.get(fields=user(permissionId))`; bind state to the returned [permission ID](https://developers.google.com/workspace/drive/api/reference/rest/v3/User), never email or display name. Fail closed if missing. Keep access tokens in memory. Follow [token storage guidance](https://developers.google.com/identity/protocols/oauth2/resources/best-practices). Verify account identity before adopting new tokens, restoring sessions or writing. Keep an existing refresh token only for the same verified account when the exchange omits a replacement.
- Route all outbound calls through `createHttpFetch({ scope, logBodies: false })`. Set a static per-operation `logLabel`, `redirect: "manual"` and an abort signal on the request. Inject `fetchImpl` only in tests. Reject redirects. Never put bearer tokens in query strings. Restrict calls to the documented Google OAuth and Drive endpoints. Only the browser visits the authorization URL. The native callback returns a fixed localized completion page with no echoed parameters.
- Store one current file per installation in `appDataFolder`, with `appProperties` marker `langnextProtocol=config-v1`. No shared mutable manifest. Never identify a file by name or modification time. List all pages with `spaces=appDataFolder` and the marker, including only required metadata. Treat incomplete search, bad pagination, an unexpected marked file or inaccessible known head as uncertainty, not empty Drive.
- Allocate the file ID before encryption with [files.generateIds](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds), `space=appDataFolder`. Create using [multipart/related](https://developers.google.com/workspace/drive/api/guides/manage-uploads) with the reserved ID, marker, parent and encrypted text. Construct the MIME body as a string, not form-data. Update only that owned file with a media PATCH. Use authenticated `alt=media` reads. Cap a metadata page at 1 MiB and a head at 4.5 MiB. Stream and validate one head at a time. Keep only validated clock and digest summaries for comparison; fetch the selected head again and verify its version before use. Reject unavailable streaming for unbounded responses. Verify the stored head after writes. Use [pre-generated ID retry semantics](https://developers.google.com/workspace/drive/api/guides/create-file): a 409 requires read-back, not a second file.
- Drive [file versions](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) detect changed files but are not a compare-and-swap guarantee. Read metadata before and after content and repeat the listing before acting. Restart on a changed view. A new remote branch after this check must remain separate, not be overwritten.

### Logical head and local ledger

Each file is a stage B `sync` envelope. Its salt identifies the dataset. The authenticated plaintext has exactly the following fields:

| Field | Rule |
| --- | --- |
| `version` | Integer 1. Reject newer or unknown formats. |
| `writer` | Random installation UUID, never a host name. Bind one writer to one file ID. |
| `clock` | Map from writer UUID to positive safe integer; missing means zero. The writer must occur in its own clock. |
| `includeCredentials` | Boolean. Must match the dataset policy and presence of the inner credential array. |
| `payload` | Stage C's strict encrypted-mode configuration payload. The optional credentials property is present exactly when policy permits it. No filenames, logs, history, device settings or OAuth data. |

The AEAD context binds account and file ID. After authentication use stage C's duplicate-detecting native parser on the entire head, then validate the head and configuration. Enforce the stage B size limit on the whole plaintext, not just the inner configuration. Reject malformed counters, duplicate writer files, foreign salts, unrecognized policies and same clock with different content. Never pick the newest file as a fallback.

For a new device, reserve its own ID only when it first publishes. A newly reserved ID has no predecessor. A device that has only accepted remote data need not create a file.

Keep a separate local `configuration-sync.sqlite3` via `database::open_file`. Store account-scoped encrypted state: writer, owned file ID, dataset salt, policy, accepted clock, canonical payload digest, known file versions and clocks, pending transfer ID and at most one upload intent. Use stage B's `sealLedger / openLedger` with purpose `sync-ledger`, account context and an independent OS key. Never reuse a recovery key. Never store provider credentials or an unsealed payload in the ledger.

Verify the stage A single-writer requirement before publishing. The OS installation identity must match the ledger. If the local identity is missing, pause and require explicit reconciliation as a new device. If the owned file changed unexpectedly, do not overwrite it. Require reconciliation with a new writer ID. Unknown or lost state never authorizes a fresh upload over existing heads.

### Decision rules

A clock dominates another if all its counters are at least as large and at least one is larger. Compare counters, not timestamps. Keep all undominated heads. Compare canonical payloads, not ciphertext; use an encrypted local digest only for equality. A local edit is a change from the last accepted payload.

| Observed state | Required action |
| --- | --- |
| First connection, complete empty listing | Explain scope and obtain approval to create the dataset. Generate salt and writer. Re-list immediately before first publish. |
| First connection with existing data | Unlock and preview. Offer use remote or explicitly publish local after review. Identical local data can be adopted without writing. |
| No change since the last accepted clock and payload | No upload, restore or new counter. |
| Local only changed | Publish from the accepted clock. Never claim to have incorporated an unseen remote change. |
| One remote successor, no local change | Validate and stage through stage C's `stageReplacement`. Require review for changed destinations, credentials, removals or new automatic sending. |
| Concurrent heads with different content, or a remote successor plus different local edits | Pause automatic writes. Show all distinct candidates and local data. Require an explicit whole-configuration choice. |
| Identical content with different histories | Accept a dominating head or publish one joined clock for concurrent equal heads. Never reapply identical content. |
| Known head missing, remote empty after use, clock regression, mixed salts, changed policy, authentication failure or partial listing | Pause. Keep local data. Reconnect or review; never infer deletion, rebuild the dataset or downgrade encryption automatically. |

To publish a decision, take the component-wise maximum of **only** the clocks actually accepted, increment this writer's counter once, then persist the intent before sending. A conflict resolution includes every reviewed head. Recheck the local baseline and remote view after the decision. If either changed, discard the decision and show a new comparison.

Example: A publishes `{A:1}`. B accepts it. Offline A produces `{A:2}` and B produces `{A:1,B:1}`. Neither wins. If B resolves both, publish `{A:2,B:2}` only after the selected data is committed locally. The old A file is now dominated. No remote history or deletion is needed.

## File map and seams

New names below are proposed. Confirm these public test boundaries before implementation. Each row is a complete path set for the corresponding task. Use the preceding plans' crypto, payload, recovery and settings modules rather than alternate implementations.

| Task and public seam | Create | Modify or reuse | Tests |
| --- | --- | --- | --- |
| 1. `connectDrive / refreshDrive / disconnectDrive` | `ext/langnext-native/src/oauth_callback.rs`, `src/integrations/sync/google-drive/auth.ts` | Modify `ext/langnext-native/src/lib.rs`, `src/platform/configuration-crypto.ts`, `locales/{en,zh-CN}.yml`, `docs/development.md`; reuse `ext/langnext-native/src/secure_store.rs` and `src/services/http.ts` | Inline native tests; `tests/integrations/sync/google-drive/auth.test.ts` |
| 2. `SyncProvider` | `src/features/sync/provider.ts`, `src/integrations/sync/google-drive/provider.ts` | Reuse auth, `src/services/{http,http-log}.ts` | `tests/integrations/sync/google-drive/provider.test.ts`; extend `tests/services/http.test.ts` for transport behavior if needed |
| 3. `decideSync` | `src/features/sync/{head,decision}.ts` | Reuse `src/features/configuration/payload.ts` and `ext/langnext-native/src/configuration_json.rs` | `tests/features/sync/decision.test.ts` |
| 4. `syncNow` | `src/features/sync/{ledger,engine}.ts`, `ext/langnext-native/src/sync_ledger.rs` | Modify `ext/langnext-native/src/lib.rs` and `src/features/configuration/recovery.ts`; reuse stage B's `src/platform/configuration-crypto.ts` and `src/features/configuration/{snapshot,credentials,replacement}.ts` | Inline native tests, `tests/features/sync/engine.test.ts` |
| 5. `resolveConflict` and Settings | `src/features/settings/sync-section.tsx` | Modify `src/features/sync/engine.ts`, `src/features/settings/configuration-section.tsx`, `locales/{en,zh-CN}.yml` | `tests/features/settings/sync-section.test.tsx`, extend engine tests |
| 6. `startSync / stopSync` | `src/features/sync/scheduler.ts` | Modify `src/app/{startup,shell}.tsx`, `src/framework/configuration-access.ts`, `src/features/settings/sync-section.tsx`, `locales/{en,zh-CN}.yml`, `docs/development.md` | `tests/features/sync/scheduler.test.ts`, `tests/App.test.tsx` |

Auth tests cover token and callback isolation, not Google approval. Provider tests cover HTTP behavior, not merge policy. Decision tests are pure. Engine tests cover interruptions and commits. UI and scheduler tests cover intent and lifecycle, not real network access.

## Tasks

Follow `/tdd`. For each case, run the listed command with a failing behavior test, implement the minimum change, then repeat the command. Use injected `fetchImpl`, clocks and storage for faults in tests only. Verify real services separately with approval. Commit passing slices locally.

### 1. Authorize one device and isolate accounts

**Files and seam:** Row 1. Implement the Rust callback in the native module, expose a bounded asynchronous wait, and provide the public client ID through that same module.

- [x] **Red:** A callback with the wrong state must not exchange a code. Two simultaneous expired requests must not trigger separate refreshes.
- [ ] **Green:** Implement the browser and loopback flow. Generate state and verifier with OS randomness, use an S256 challenge, bound the listener to 5 minutes and an 8 KiB request header. Accept one valid result. Do not log the URL. Use `openUrl` from `nsh` only for the fixed Google authorization origin. Use `src/services/http.ts` for code exchange, refresh and revocation. Never put a token in a URL. Inject the public client ID through the native build environment `LANGNEXT_GOOGLE_CLIENT_ID`; document rebuild requirements.
- [ ] Serialize refresh per account. On invalid grant, pause for reconnect. Refuse to start unattended sync without a securely stored refresh token. Reject account mismatch before touching previous state. Stop outstanding calls and invalidate late completions on disconnect.
- [ ] Distinguish local disconnect from explicitly revoking Google access. Remove local authorization and remembered unlock material, keep local configuration and Drive data, and warn that revocation may affect other devices. Do not discard an unresolved transaction or upload intent silently.

**Red → green:** `mise run test-native -- oauth_callback` and `mise run test -- tests/integrations/sync/google-drive/auth.test.ts` — first expose an exchange on invalid state or duplicate refresh. Then reject replay, denial, timeout and cross-account adoption, and refresh only once.

### 2. Read and publish one encrypted head

**Files and seam:** Row 2.

- [x] **Red:** Put the only valid head on page two after an empty first page. Drop the response to a successful create. Expect discovery and one file after retry.
- [x] **Green:** Define the minimum provider contract: verified account, list metadata, reserve ID, read bounded content, create with reserved ID and update owned ID. Implement the exact Drive operations above. No delete, directory browsing, generic HTTP forwarding or second adapter.
- [x] Verify static log labels and body suppression with marker tokens. Reject redirected requests, wrong IDs, incomplete listing, oversized streams and changed versions. On timeout or 409, expose an uncertain result and allow read-back of that same ID. The engine authenticates the read-back in Task 4. The adapter must not claim success or reserve a second ID.

**Red → green:** `mise run test -- tests/integrations/sync/google-drive/provider.test.ts tests/services/http.test.ts tests/services/http-log.test.ts` — first expose a missed second page or duplicate create, then pass pagination, bounded streams, logging and uncertain-write tests.

### 3. Decide convergence without wall-clock ordering

**Files and seam:** Row 3.

- [x] **Red:** Apply the A/B example above with clock skew. Expect conflict, then a dominating resolution with exactly one new counter.
- [x] **Green:** Validate heads, implement dominance and the decision table. Never manufacture a join until equal payloads or an explicit user decision justify it. Test three concurrent writers, duplicate identities, simultaneous first-use salts, counter overflow, missing known files and a replayed earlier head.
- [x] Compare stage C's deterministic configuration bytes, not raw Storage. Changes to `defaultApi`, `apiOverride`, model limits, customized thinking maps, a fallback's `thinkingLevelsByModelId`, prompt text or card order must register. Ignore discovery timestamps, credential references, local UI state, encryption randomness and history. A key-only edit is a change only for an opted-in dataset.
- [x] Reject an authenticated head with a nested duplicate key, a history payload, an extra history field, an unsafe endpoint or a broken model chain. Do not normalize it into a valid proposal or advance the baseline.

**Red → green:** `mise run test -- tests/features/sync/decision.test.ts` — both offline branches survive until acknowledged; repeated comparison is a no-op after resolution.

### 4. Persist intent and acknowledge only committed changes

**Files and seam:** Row 4.

- [x] **Red:** Stop after Drive accepts an update but before the ledger advances. Restart. Expect a verified receipt without a second increment or overwritten newer file.
- [ ] **Green:** Run one engine operation per account. Persist an encrypted upload intent with file ID, expected prior version, exact sealed bytes, clock and expected digest. On restart, compare remote bytes and authenticate before acknowledging. Retry the same bytes only if the verified predecessor remains. A different successor pauses sync. Re-list after publishing to catch concurrent branches.
- [ ] Before staging a downloaded replacement, reserve a transaction ID in the ledger and pass it to stage C's `stageReplacement`. Bind the proposal to the reviewed head set and account. A crash before staging leaves only a cancellable intent. Keep the previous baseline until recovery produces a committed receipt and a fresh local capture matches the chosen content. Consume the receipt idempotently. Rollback, cancellation and stale previews never advance the clock.
- [ ] If a resolution needs a new head, recheck remote state after local activation before publishing. A new branch returns to review. Treat local configuration file imports and configuration undo as local changes requiring explicit publication, not downloaded changes. Never echo an ordinary successful download back to Drive.
- [ ] Test a local history import while the configuration is unchanged. Assert no upload, receipt, counter increment or baseline change. Run an actual configuration comparison with history access denied and markers in all three history stores. Inspect the authenticated test payload, not just ciphertext or logs. It must exclude those markers. With credentials off, assert zero secret reads during capture.
- [ ] Test OS identity loss, locked ledger, quota failure, expired authorization mid-operation and account switching. A failed or partial owner save, a `busy` capture or an invalid configuration is not an empty configuration. Do not send it. Resolve any uncertain upload by read-back before permitting another mutation.

**Red → green:** `mise run test-native -- sync_ledger` and `mise run test -- tests/features/sync/engine.test.ts` — first expose a second increment after a lost response, then verify restart converges without phantom completion, duplicate increments or unapproved uploads.

### 5. Ship manual synchronization and conflict review

**Files and seam:** Row 5.

- [ ] **Red:** Connect an account with existing data. Cancel the comparison and verify no local replacement, upload or baseline advancement.
- [ ] **Green:** In stage C's Settings section, state that only configuration syncs and that history transfer stays local. Disable Connect if the build is unconfigured. Offer connection, unlock, optional remembered key, explicit credential policy, Sync now, last confirmed success, pending activation, conflict review, pause and disconnect. Show masked account identity, device aliases derived from short writer IDs and per-section differences. Never show API keys. Give each conflicting version a distinct choice. Validate current consent before enabling remote credential changes.
- [ ] Offer the stage C local encrypted configuration export before replacing data. State which version wins and whether other devices will receive it. Keep both sides intact on dismissal. If multiple salts exist, pause for separate recovery; never choose by timestamp. Do not prompt for a new password per untrusted head. Use existing dialogs, accessible controls and localized text.
- [ ] Require review for a newly published secret set and any later new, changed or removed secrets. Do not send another device's credentials to a changed service. Do not offer silent password reset, remote deletion or an implicit policy downgrade.

**Red → green:** `mise run test -- tests/features/settings/sync-section.test.tsx` and `mise run test -- tests/features/sync/engine.test.ts` — first expose a write after cancellation, then verify no write, correct conflict and pending states, and both locales.

### 6. Add optional automatic checks

**Files and seam:** Row 6. Start only after manual sync passes the two-device gate.

- [ ] **Red:** Save three portable changes in a burst while offline. Reconnect with a remote edit. Expect one fresh comparison and conflict, not three queued uploads.
- [ ] **Green:** Subscribe to stage A's `onConfigurationCommitted`, not Storage change events alone. Debounce for 5 seconds. Ignore history writes and imports. Recheck the canonical digest before publishing; do not upload unchanged data. Skip secret-only triggers for a dataset without credentials. Never publish an unreviewed configuration file import, undo or partial save. If startup detects a changed local digest without a verified commit, require a manual comparison.
- [ ] Start only for an opted-in, reconciled account after recovery and successful store loads in `src/app/startup.tsx`. Check at ready startup, on foreground after at least 1 minute, every 15 minutes while running and on connectivity recovery when observable. Bind one scheduler to the app, not a Settings mount. Follow `src/app/shell.tsx` for quit and cleanup. Hiding the window is not quitting. Do not hold shutdown open.
- [ ] Coalesce triggers. Refresh once after 401. Back off with jitter on rate-limit responses and transient network or server failures, honoring Retry-After. Cap automatic retries at five per run. Pause for denied scope, storage quota, invalid grant, locked key, conflict, uncertain listing or unreviewed sensitive change. Never blindly retry a mutation with an unknown outcome.
- [ ] Stop timers, abort requests and ignore stale results on pause, account change or shutdown. Before disconnect or account change, require cancellation or completion of any staged cloud replacement. Suppress automatic operations while a proposal is pending. Recompare after local activation. Document setup, recovery, limits and the difference between disconnect, revoke and clearing Drive app data.

**Red → green:** `mise run test -- tests/features/sync/scheduler.test.ts` and `mise run test -- tests/App.test.tsx` — first expose duplicate comparisons, then prove one comparison after a burst and none from history, a stopped scheduler or an unconnected installation.

## Final validation and rollout

- [ ] Run `mise run verify` for build configuration and release changes. Confirm all new TS and native cases ran. Check localized desktop controls in both themes, keyboard navigation, reduced motion and cancellation.
- [ ] With explicit approval, use a dedicated Google test account, two signed desktop installations and synthetic configuration. Confirm the identity response, exact scopes, hidden space, PKCE, refresh, offline edits on both sides, conflict resolution, restart, key-only update, lost response and no repeat writes. Give each installation distinct synthetic Quick Translate history. Verify it stays local through conflict resolution, restart and undo. Confirm other Drive files are inaccessible to this feature without requesting wider scopes. No production accounts or real keys.
- [ ] Use isolated test data and separate approval for destructive tests such as removing app data or revoking grants. Without approval simulate these faults at the HTTP boundary and mark the live scenarios unverified. Check that no history, tokens, URLs, prompts or plaintext occur in logs.
- [ ] Release in order: local transfer → internal manual Drive pilot → verified manual sync → optional automation. A failed provider gate must not block local configuration or history transfer, or ordinary offline use.

## Risks and open questions

- The scheme assumes one writer per installation and a trustworthy local ledger. It detects known regressions, not a complete malicious rollback presented to a brand-new device. Device retirement, garbage collection, key rotation, field merges and other providers are separate work.
- **External gates:** Google project ownership, published client ID, consent-screen configuration, policy confirmation and approved live test profiles are not supplied by this plan. Do not publish or perform live writes without them.
