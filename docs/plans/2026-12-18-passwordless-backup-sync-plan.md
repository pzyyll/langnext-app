# Implementation Plan

**Goal:** Simplify local backup and Google Drive sync by removing every user-managed password. Local backups and cloud sync must work without a “set sync password” step.

**Inputs:** the configuration encryption, transfer and Drive sync plans; baseline `e040e573`.

## Decisions

- **Local backup**: every export is one plain `.json` document (`langnext.config`, version 1) with the selected optional `credentials` and `history` arrays. The export dialog keeps its summary and plaintext-credentials warning but has no password field. Import accepts `.json`, validates the document with the existing strict codec, and keeps the replacement preview, credential consent and history merge confirmations. Password-sealed `.langnext` files are no longer produced or read (demo-stage compatibility break).
- **Cloud sync**: a Drive head is the strict JSON `SyncHead` text itself, stored in `appDataFolder` under the same `langnextProtocol=config-v1` marker. Access control is the signed-in Google account's Drive authorization; the app no longer claims end-to-end encryption. `sealSync`/`openSync`, sync sessions, passwords and remembered sync keys leave the sync path.
- **One dataset per account**: without password-derived salts there is no dataset identity to compare. The `datasetSalt`, `datasetId`, `policyAccepted`, `mixed_salts` and `mixedSalts` concepts are removed from the ledger, decision table, engine and settings UI. The ledger already belongs to one verified account.
- **First join**: when there is no ledger and the account has remote heads, the app reads their policy from the validated head, shows the existing policy-review panel with the consent switch, and records `includeCredentials` from that policy only after acceptance. A new dataset sets the policy from its “include credentials” choice. Once a ledger exists the flow goes straight to Ready.
- **Unchanged locally**: the OS-key-protected sync ledger, recovery journal and OS credential slot for Google tokens remain. Credential publication approval, conflicts, pending restart, automatic sync and local recovery are unchanged behavior except that no session handle exists.

## Code map

| Area | Files |
| --- | --- |
| Payload | `src/features/configuration/payload.ts`: drop `ConfigurationPayloadMode` and the plain-mode credential/history exclusion |
| Local files | `src/features/configuration/files.ts`, `src/features/settings/backup-section.tsx`, `src/platform/configuration-files.ts`, native `configuration_files.rs` picker filters |
| Sync head | `src/features/sync/head.ts`: decode/encode plain head text through `decodePayload` without a mode |
| Sync engine | `src/features/sync/{engine,automatic,ledger,decision}.ts`: drop session handle, sealed envelope parsing, salt checks and `completeListing` mixed-salt plumbing |
| Settings UI | `src/features/settings/sync-section.tsx`: no password, remember switch, unlock stage or session; new create/join states |
| Copy | `locales/en.yml`, `locales/zh-CN.yml`, `DESIGN.md` motion inventory, `docs/development.md` |
| Tests | configuration payload/files, settings backup/sync, sync engine/automatic/ledger, App startup, native file picker tests |

## Verification

- `mise run lint-ui`, `mise run check`, affected `mise run test -- ...` suites.
- Native picker/configuration tests after filter changes: `mise run test-native -- configuration_files`.
- Light and dark visual checks of the changed Settings → Backup states (existing test harness screenshots), keyboard focus and both locales.
- Note the remaining native macOS/Linux and signed-device gaps rather than claiming them.

## Verification record

- `mise run verify-fast` — passed (format-check, lint-ui, lint-native, check).
- `mise run test -- tests/features/configuration/{payload,files}.test.ts tests/features/sync/ledger.test.ts` — 3, 4 and 5 tests passed.
- `mise run test -- tests/features/sync/{engine,automatic,decision,scheduler}.test.ts` — 16, 4, 7 and 5 tests passed.
- `mise run test -- tests/features/settings/{configuration-section,sync-section}.test.tsx` — 10 and 9 tests passed.
- `mise run test -- tests/App.test.tsx tests/features/configuration/replacement-application.test.ts tests/features/quick-translate/history-transfer.test.ts` — 30, 5 and 5 tests passed.
- `mise run test-native -- configuration_files` — 4 native tests passed (192 filtered out).
- Not verified here: real Google Drive account flow, signed desktop installers, macOS/Linux pickers.
