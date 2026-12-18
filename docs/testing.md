# Verification

All fixtures are fictional, generated locally. No real LINE data, keys,
login/logout, cloud backfill, sending, production services or model calls are
needed or authorized by these tests.

```sh
npm ci
npm test
npm run test:snapshot
python3 -m venv .venv
.venv/bin/pip install -r requirements-reader.txt
npm run test:reader
# macOS LaunchServices-enabled session (synthetic test helper only):
npm run test:launchservices
# Installs the local tarball into a disposable prefix; npm registry access:
npm run test:package
npm audit
npm pack --dry-run
```

`npm test` builds only the product and runs Node test files:

| Suite | Evidence |
| --- | --- |
| history-importer | encodings, multiline/CRLF, equal text/time, missing facts, DST uncertainty, unsupported records |
| history-store | same-name chats, every ACL query, revoke/old cursors, page bounds, unrelated-data cursor isolation, provenance/revisions, reimport/overlap, withdrawal, late history, backup/restart |
| history-store interruption/concurrency | SQLite write failure rollback; actual SIGKILL in a transaction; two-process collection opt-out and stale-lease races |
| history-admin | management without login, Host/Origin, direct native-ID selection, discovery without persistence, failure/offline unchecking, JSON bounds/safe errors, import lifecycle |
| history-desktop-selection | atomic account/source/conversation selection, idempotency, same-name identities, existing history/grants, rollback and stopped sources |
| history-desktop-catalog | transient discovery cache, concurrent reads, expiry/account changes, invalid identities and offline unchecking |
| history-integration | actual SDK client → stdio child server → SQLite → ACL reply; live revoke; collector retry/stop/resume, late history and selection changes during a read |
| history-retry | persisted helper backoff, recovery and reset, manual sync, lease fencing, bounded local diagnostics, atomic failure writes and MCP isolation |
| history-cli | real CLI init/import/grant/withdraw/backup lifecycle; private status summaries; initialization without a management token |
| history-ui | automatic state and native-list loading, checkbox identity/error recovery, import preview identity, multiline/unsupported evidence and stale responses |

The store suite also checks concurrent confirm/withdraw/reimport/binding,
atomic batch deletion failure, scoped health/coverage pagination and explicit
message/provenance truncation. Restart checks cover reading an existing store
under a concurrent write lock, interrupted initialization, incompatible schema,
corrupt signing keys and bounded metadata while preserving original evidence.
Pagination checks cover unknown-time and equal-time boundaries, heartbeat
continuation, substantive-change invalidation and SQLite query plans using the
existing conversation/time index rather than sorting all of a conversation.
The UI suite uses synthetic state and a DOM test harness. It checks direct
entry without a credential prompt, automatic native-list discovery and direct
collection checkboxes without automatic selection. It also checks the
import/collection controls; it does
not establish browser rendering or real Desktop compatibility. Browser and
real-data acceptance remain separate from these tests.

`test:snapshot` tests only the reusable native helper, compiling a temporary
test build with fake home/key support. It verifies real synthetic DB/WAL byte
consistency, query/integrity, ambiguity and concurrent-WAL fail-closed behavior
without invoking LaunchServices or Keychain. It also verifies bounded directory
metadata inspection: no recursion/file-content access (including mode000 files),
symlink avoidance, rejection of key/path arguments and fixed access diagnostics.
Selection tests include non-`qwb` and uppercase-extension candidates,
underscore siblings, hidden files and competing candidates across prefixes.
Reader tests reject older snapshot-selection policies and keep metadata
counter semantics tied to the installed helper's declared policy.

`test:reader` uses `.venv/bin/python` and the pinned APSW cipher dependency.
It tests selected-only extraction from a real synthetic AES128CBC encrypted
SQLite DB/WAL through the direct native test helper and upstream decryption,
schema/account/key failures and temporary-file cleanup. Running the Python
file without APSW explicitly skips encrypted integration; a skip is not
success for that path. CI installs the dependency and tests it on macOS.

`test:launchservices` is an explicit opt-in synthetic test. It exercises the
complete TypeScript → Python → upstream LaunchServices `open` → temporary test
helper → FIFO synthetic key → AES encrypted DB/WAL path, checking discovery,
selected-only multiline extraction, missing key and missing chat. It checks
keyless directory metadata through the same chain, verifies a missing-directory
failure reaches the adapter with a sanitized stage and launcher exit code,
and confirms private filenames are reduced to counts. It never
uses the production helper, real home data or Keychain. Without its environment
flag the test reports a skip in the ordinary Node suite.

The previously failing LaunchServices check was caused by managed sandbox
denial (`kLSNoExecutableErr`), not a missing test executable. The complete
synthetic product path and all 13 legacy helper checks pass in an approved
LaunchServices-enabled execution context. The upstream launcher now reports
launch failure immediately, rather than spending another three minutes
waiting for a result that cannot arrive. Unit tests also cover nonzero launch,
timeout and missing-result diagnostics. These checks do not establish real
LINE permissions, schema compatibility or session state.

`test:package` builds a local tarball, checks its allowlisted files, installs it
with runtime dependencies into a private temporary prefix, and verifies the
installed executable's initialization, import, MCP read and live revocation.
It may contact npm for dependencies; it does not publish or modify installed
services. Its disposable state is removed afterward.

Before real acceptance, separately explain/authorize the source version,
key reuse/capture procedure, permission prompts and any session impact. Test
native app launch, selected conversation read, account transition/key failure
and actual phone export samples. Never substitute synthetic mocks for consent
or claim these interactive feasibility steps are complete.

Packaging uses an allowlisted build/files list. Verify absence of upstream
`dist/server.js`, `line.js`, `driver.js`, `ocr*`, `files.js`, private imports,
databases, tokens and keys. No package publication is part of verification.
