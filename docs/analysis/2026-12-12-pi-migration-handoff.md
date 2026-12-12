# Pi migration handoff

Use worktree `F:/workspace/labs/langnext/.agents/worktrees/dsh-eaf077c9-7c0e`.
Read `main:docs/plans/2026-12-12-pi-ai-migration-plan.md`.
The user requires a key for Chat, including local gateways. Keep single JSON responses. Do not use environment keys.

## Baseline 70d1c3fb

- Windows x86_64, NSH 0.9.0, Pi 1.10.0. Run `mise run package -- --target windows`.
- The installer has 34,175,112 bytes. The portable ZIP has 47,927,789 bytes.
  Copies are in `F:/workspace/labs/langnext/.nsh/tmp/langnext-70d1c3fb-base/`.
- NSH rejects nested directories without App.tsx. Use single files or `mise run test-file -- .`.
  The baseline had 1,471 passes and 14 skips, including 102 AI passes and 17 Agent passes.
- The first native doctest could not find fastembed during concurrent builds. The sequential run passed.

## Stage 0 at 77857200

Removed native response schemas from `src/modules/ai/`, host requests and dictionary code.
The host, client and five protocol tests failed before the change and passed after it.
The dictionary validator check, `mise run verify-fast` and `mise run test` passed.
NSH reported 1,464 passes and 14 skips. All 26 dictionary tests passed.

## Stage 1 at efd68fa7

- `src/modules/ai/runtime/route.ts` applies the same root and protocol rules to AiClient and Pi.
- `src/modules/ai/runtime/quickjs.ts` installs the clone fallback for both entry points.
- `src/modules/ai/runtime/pi-model.ts` binds a Chat model and credentials to one Pi collection.
  The new route requires a configured key. The user removed the anonymous Chat requirement.
- `src/modules/ai/runtime/pi-fetch.ts` uses the application HTTP boundary. It rejects changes of
  origin and redirects. It keeps the HTTP error category and filters remote diagnostics.
- `mise run verify-fast` and `mise run test` passed. NSH reported 1,477 passes and 14 skips.
  The full run included 5 Pi model tests, 8 Pi transport tests, 13 HTTP and log tests,
  6 storage tests and the QuickJS test. The SDK used injected HTTP responses.
  The 401 and HTTP 200 error tests exposed remote diagnostics before the fixes.
  The final tests confirmed safe messages, one send per attempt, cancellation and idle timeouts.

## Pause after stage 1

The user requested a pause. Stages 2 to 5 remain open.
Production generation in `src/modules/ai/runtime/client.ts` and `src/modules/agent/model.ts`
still uses the existing protocols. Resume at section 2.1 with the Chat client tests in
`src/modules/ai/runtime/client.test.ts`. Keep the single JSON gateway response case.
No live provider calls, startup measurements or macOS checks have run.
