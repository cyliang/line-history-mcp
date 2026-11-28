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
npm audit
npm pack --dry-run
```

`npm test` builds only the product and runs Node test files:

| Suite | Evidence |
| --- | --- |
| history-importer | encodings, multiline/CRLF, equal text/time, missing facts, DST uncertainty, unsupported records |
| history-store | same-name chats, every ACL query, revoke/old cursors, page bounds, unrelated-data cursor isolation, provenance/revisions, reimport/overlap, withdrawal, late history, backup/restart |
| history-store interruption/concurrency | SQLite write failure rollback; actual SIGKILL in a transaction; two-process collection opt-out and stale-lease races |
| history-admin | separate admin auth, Host/Origin, malformed paths, JSON bounds/safe errors, preview/confirm/reimport/withdraw/delete |
| history-integration | actual SDK client → stdio child server → SQLite → ACL reply; live revoke; collector retry/stop/resume and late history |

The store suite also checks concurrent confirm/withdraw/reimport/binding,
atomic batch deletion failure, scoped health/coverage pagination and explicit
message/provenance truncation. A browser smoke check with isolated fictional
data verified admin sign-in, grant state, readable multiline batch samples and
the rendered management layout without console errors. It did not invoke a
real Desktop source.

`test:snapshot` tests only the reusable native helper, compiling a temporary
test build with fake home/key support. It verifies real synthetic DB/WAL byte
consistency, query/integrity, ambiguity and concurrent-WAL fail-closed behavior
without invoking LaunchServices or Keychain.

`test:reader` uses `.venv/bin/python` and the pinned APSW cipher dependency.
It tests selected-only extraction from a real synthetic AES128CBC encrypted
SQLite DB/WAL through the direct native test helper and upstream decryption,
schema/account/key failures and temporary-file cleanup. Running the Python
file without APSW explicitly skips encrypted integration; a skip is not
success for that path. CI installs the dependency and tests it on macOS.

`test:upstream` retains legacy checks. During development its helper suite
passed 12 direct-native checks but the final LaunchServices `open` check did
not produce a result in this environment. The new direct-native/encrypted
checks pass independently; this does not establish permissions or operation
on a user's actual LINE installation.

Before real acceptance, separately explain/authorize the source version,
key reuse/capture procedure, permission prompts and any session impact. Test
native app launch, selected conversation read, account transition/key failure
and actual phone export samples. Never substitute synthetic mocks for consent
or claim these interactive feasibility steps are complete.

Packaging uses an allowlisted build/files list. Verify absence of upstream
`dist/server.js`, `line.js`, `driver.js`, `ocr*`, `files.js`, private imports,
databases, tokens and keys. No package publication is part of verification.
