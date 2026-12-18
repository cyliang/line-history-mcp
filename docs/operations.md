# Installation, retention and operations

## Install from source

Use macOS 13+, Node 22.13+ (Node's SQLite module still emits an experimental
warning on Node 22), and npm. Text import and MCP queries require no Python,
LINE installation, screen recording, accessibility or model API access.

```sh
git clone https://github.com/cyliang/line-history-mcp.git
cd line-history-mcp
npm ci
npm run build
node dist/history/index.js init
node dist/history/index.js serve
```

Open `http://127.0.0.1:3210` to use the management page directly; no management
login or token is required. The listener trusts local users and applications
that can reach it. It retains exact Host/Origin checks and bounded JSON requests.
MCP client credentials and conversation grants remain separate and mandatory.

State defaults to `~/Library/Application Support/LINE History/` (0700), with
`history.sqlite` (0600) and SQLite WAL/SHM. Set
`LINE_HISTORY_HOME` to a private directory to override it. Never use a shared
directory, a Git-tracked folder, or an unencrypted cloud-synced state directory.
Use FileVault or equivalent protection for the unencrypted application DB.

Older installations may contain `admin.token`. It is no longer read or needed
and may be removed after upgrading. It is unrelated to the LINE database key
in macOS Keychain and to the MCP client credentials stored by their clients.

`serve [port]` always binds **127.0.0.1**; no bind-address option is provided.
It runs the collector every 60 seconds, only for explicitly enabled native
conversations. It does not install a login item or launch daemon. Keep the
process running when continuous collection is wanted. `sync` performs one
pass. Run `--help` for the administrative CLI equivalents.
`status` prints counts, stable internal IDs and sanitized source diagnostics. It omits
conversation/account labels, import filenames and message samples. Detailed
history and import previews are available only through explicit query/preview
operations and the local management page.

## Choose conversations to collect

After configuring the [Desktop source prerequisites](#optional-line-desktop-source),
open the management page. Its first section automatically loads the local LINE
conversation list and shows each conversation's **continuous collection** checkbox.
Check the conversations you want to preserve. The service creates or reuses
the account, source and selected conversation in one transaction, using the
native account and conversation IDs returned by the trusted reader. No account,
history-conversation or binding forms are needed for this workflow.

Discovery only displays the catalog; it does not create stored conversations
or ingest messages. Unselected catalog entries stay out of the application DB.
Checking a conversation enables the next collector pass; use **sync selected
conversations now** for an immediate pass. Unchecking stops future ingestion
and preserves existing history and client grants. A stopped source is not
implicitly resumed by checking a conversation; inspect its error and explicitly
resume it after resolving the cause.

The management process briefly caches discovery in memory so checkbox changes
do not each copy the LINE database. Enabling uses the server-observed account,
chat ID and name; client-submitted names cannot establish identity. Same-name
chats remain separate. Unchecking saved conversations remains possible when
the source is unavailable. Existing text-only history is not linked merely
because its display name matches; explicit linking remains an advanced action.

## Text-first workflow

1. Select an existing saved conversation, or use the advanced controls to create
   an account label and a history-only conversation. This works even if LINE
   Desktop has never seen the conversation and does not require Desktop discovery.
2. Choose a `.txt`, its conversation and the time zone in which the export's
   local times were recorded. A file may arrive via iCloud Drive; that is just
   file transfer, not LINE iCloud-backup parsing.
3. Inspect count, observed range, sample, parsing issues and duplicate
   candidates. Preview is persisted as a pending batch, excluded from queries.
4. Confirm to publish the batch to authorized queries. Inspect batch results
   and withdraw or delete a batch when needed.
5. Create a client and save its credential privately; it is shown only once.
   Grant its allowed stable conversation IDs. New clients have no grants.

Supported synthetic-validated grammar: UTF-8 (optional BOM) or UTF-16LE with
BOM, a `YYYY/MM/DD` or `YYYY.MM.DD` header (optional parenthesized weekday),
then `HH:mm<TAB>sender<TAB>text`. Continuation lines, including blanks, remain
in multiline messages. Strictly decode; do not silently replace corrupt bytes.
Only 24-hour times are parsed. iOS bracket/AM-PM/localized variants and system
events remain unsupported records until samples establish their grammar.
No actual phone export was used to validate this release.

Parser `line-txt-tab/2` resets date context at unsupported or ambiguous date
boundaries, preserving those lines as unsupported records instead of carrying
an earlier day's timestamp forward. A date line without a following timed
record is ambiguous. A multiline body that exactly imitates a valid date and
timed-record boundary cannot be unambiguously distinguished from a real export
boundary; the original bytes remain available as evidence. A version change
creates a separate batch, so review old batches before reparsing a file.

Times have minute precision and a user-declared IANA zone. Invalid dates,
nonexistent/ambiguous DST times and missing time/sender facts remain explicit
issues, often with a null timestamp. Date filters exclude unknown-time records;
an unfiltered query returns them. Attachment/sticker placeholders remain text;
no attachment recovery, download or execution is attempted. A continuation
that itself looks like a record boundary is ambiguous and is marked unsupported.

The original bytes, SHA-256, parser version, time zone and batch are retained.
Reimporting the same file into the same conversation with the same parser and
zone is idempotent. Reimport after withdrawal reopens that batch for preview.
An explicit parser-version or zone change makes a distinct batch. Different
overlapping files and Desktop records without shared native message IDs remain
separate, with conservative candidate links; candidates include adjacent
context and are capped at 1000 with a warning. There is no automatic fuzzy
merge or deletion based on equal text/minute. Native-ID evidence can associate
multiple observations, but TXT does not provide native message IDs in this MVP.

## Optional LINE Desktop source

Requires the Mac running LINE, Xcode Command Line Tools, the native helper and
the encrypted-reader dependency:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements-reader.txt
npm run helper:install
```

Installing/upgrading the helper may change its code signature and require
macOS data-access approval again. No production helper was installed by the
MVP's synthetic tests. The retained helper uses upstream bundle identifier
`com.dawson.line-reader` and keychain service `line-cua-mcp-dbkey` so existing
installations can be reused. A deployment upgrade should be scheduled, not
silently installed over an existing helper.

**Key acquisition is a separate, manual feasibility step.** There is no key
capture command here. Upstream describes making an ad-hoc signed scratch copy
of LINE, logging in, inspecting its memory with a debugger, and saving the key
to Keychain. Logging in can log out the original Desktop session. Do not do
this without understanding and explicitly approving those steps and effects.
See the [upstream instructions](https://github.com/andrew54068/line-cua-mcp#readme).
An existing valid key can be reused; no key is exposed to MCP or written into
the application DB. `LINE_DB_KEY` remains an upstream trusted-process override;
prefer Keychain. Never include it in client tool arguments or logs.

Opening the management page automatically invokes LINE Reader to load the local
conversation list and may prompt for macOS permission. Select **continuous
collection** beside the intended conversations; account/source/conversation
setup is automatic. Retry or refresh the list when the source becomes available.
Names never establish identity or merge conversations. Separate same-name
conversations retain different stable IDs and grants. If you need to attach an
existing phone-only history conversation, use the explicit advanced linking
controls rather than creating a relationship from its name.

All selected chats are read once per collector pass from one verified snapshot.
The `unique-nonhidden-edb-v2` selection policy accepts exactly one regular,
nonhidden `.edb` file with a nonempty stem and no underscores; the extension
match is ASCII case-insensitive and no fixed account filename prefix is
required. Multiple candidates fail closed. Filename eligibility only locates
a candidate; it is not proof that the file is the right database. The existing
key, integrity, supported schema and single-profile checks remain mandatory.
Snapshots carry the policy marker; an older helper needs an explicit upgrade.
The helper checks DB/WAL file identities, sizes, nanosecond change times and
bytes over a quiet copy window, retries three times on change, and rejects
ambiguous main DBs. It regenerates snapshot SHM. The reader opens only that
private copy, starts a read transaction, checks SQLite integrity, required
schema and single account profile, then extracts selected chats. This is
conservative quiet-window validation, not an atomic filesystem-snapshot API;
busy sources can return `SNAPSHOT_BUSY`. Integrity checking alone is not treated
as proof of snapshot consistency.

Leases fence overlapping collectors. Results and checkpoint commit in one
SQLite transaction. Every pass reconciles the full selected local history by
native message ID, catching late older messages and revisions. No query copies
the LINE DB, and no maximum-timestamp-only heuristic is used. Repeated unchanged
observations update last-seen metadata. Changed payloads retain prior evidence.

Key/decryption, missing/changed account, ambiguous database, missing selected
chat, incompatible helper/schema and invalid snapshot failures **stop** the
source. Investigate, then use **resume source**; never silently relink an
account. Transient snapshot contention and generic read failures retry on the
next pass. A killed worker lease expires within five minutes. Checkpoint and
last-success do not advance after failure.

Source discovery distinguishes `SOURCE_DIRECTORY_MISSING` (the supported
directory does not exist), `SOURCE_ACCESS_DENIED` (macOS/filesystem denied
access), `SOURCE_DATABASE_MISSING` (no eligible main DB in a readable
directory), and `SOURCE_AMBIGUOUS` (multiple candidates). These diagnostics do
not prove cloud/login state. The reader never compensates by choosing the
largest file or guessing a different account's database.

### Automatic retries and local diagnostics

For `HELPER_LAUNCH_FAILED` and `HELPER_TIMEOUT`, each source retries on the
first background pass after 1, 2, 4, 8, then 15 minutes. Further failures
keep the 15-minute delay. The retry time survives a restart. A successful
read resets the delay. **立即同步指定對話** and CLI `sync` bypass the wait
while respecting active leases and stopped sources. Sources already marked
`stopped` by older builds still need **恢復來源並重試** once.

Check **同步健康** in the management page or run `node dist/history/index.js status`.
`nextRetryAt` applies to the current delay. Each source retains its ten most
recent collector failures in `failures`, newest first, even after recovery.
Each entry gives the timestamp, category, count in the helper retry sequence,
and any retry time calculated at that point. When available, `diagnostic`
identifies the failed stage (spawning or waiting for `open`, waiting for
the result, a helper-reported failure, or the reader process), the exit
code of `open`, OS errno or a known macOS error domain and numeric code.
The exit code describes the launcher and cannot establish whether the helper
started. A specific native failure such as `SOURCE_ACCESS_DENIED` takes
precedence over a generic launch failure. The detailed history stays local
and is omitted from MCP responses.

For a trusted local setup diagnosis, `node dist/history/index.js source-inspect`
reports only entry counts and file-extension categories from the configured DB
directory. It accepts no source path, requests no key, opens no DB/file
contents, follows no entry symlink and does not recurse. The native inspection
is bounded to 256 returned entries; truncation is explicit. Private basenames
exist only in the helper's private transient result, then the Python adapter
reduces them to counts before returning. `sourceSelectionPolicy` and
`strictMainCandidateCount` describe the installed helper's policy;
`extensionMainCandidateCount` shows the newer filename-shape candidates, and
`legacyQwbCandidateCount` shows the original upstream prefix matches. These
counters do not trigger selection or decryption. This command does not initialize the
application store or expose a new MCP tool, and cannot establish schema/key
compatibility or locate data outside the configured directory. An older
installed helper reports `HELPER_UPGRADE_REQUIRED`; update it deliberately and
recheck macOS permissions if its code signature changes.

**Known feasibility boundary:** a retained readable DB/profile cannot prove
that LINE is currently logged in. Detectable missing/changed profiles stop;
logout that leaves identical local evidence, cloud sync progress and remote
history completeness remain unknown. Real version/session behavior still
requires separately authorized validation. Success means local observation,
never proof of full cloud history. Disappeared Desktop records are
`not_visible`, never inferred recalled/deleted. Explicit recall events not
recognized by this reader remain unsupported; imported history is preserved.

Full encrypted snapshots and keys are transient, never returned to clients.
Temporary directories are removed on success/error/SIGTERM and dead-process
leftovers cleaned on the next reader invocation; SIGKILL/power loss cannot run
immediate cleanup. Treat the temporary volume as sensitive too.

## MCP clients

Configure a separate client credential in each client's **trusted launch
configuration**. The service does not accept `clientId` or `agentId` arguments:

```json
{
  "command": "node",
  "args": ["/absolute/path/line-history-mcp/dist/history/index.js", "mcp"],
  "env": {
    "LINE_HISTORY_HOME": "/private/path/LINE History",
    "LINE_HISTORY_CLIENT_TOKEN": "<this-client-credential>"
  }
}
```

This is generic stdio MCP; no platform, role or private agent workflow is
required. The stdio process queries collected data only, and does not run a
collector. Run the trusted management process independently. No MCP HTTP
listener or remote deployment is included in this MVP.

`history_health`, `history_list_conversations`, `history_search`,
`history_read`, `history_coverage` all recheck the live client/grants. Search
dates are inclusive Unix milliseconds; text is literal SQLite substring search
(ASCII case folding), with normal conversation/time indexes. Pages are 1–100
messages/conversations (default 50); context is at most 20 before and 20 after.
Health and coverage lists also paginate. Message text is limited to 16000
characters, provenance to 20 observations and candidate links to 20, with
explicit truncation flags; original evidence remains stored. Responses have
a 4 MiB byte ceiling; reduce page/context size if the limit is reached.
No embeddings, arbitrary SQL, host paths, raw-file export or all-account export.
Results include stable `line-history://message/<id>` citations, source
observations and known gaps. Citations are identifiers, not network URLs.

Pagination cursors are signed and tied to the authenticated client, ACL,
query and authorized data revisions. Revocation invalidates existing cursors
and future reads in running processes. Data changes may require restarting
pagination; unchanged sync heartbeats only refresh source observation metadata
and preserve cursors. Ordering is unknown-time records first, then timestamp
and stable insertion sequence. The ordering upgrade makes earlier-version
message cursors stale without changing message IDs or raw evidence.
No result cache is maintained. Previously delivered data cannot
be recalled. See [SECURITY.md](../SECURITY.md) for the OS trust boundary.

## Retention, deletion and backup

There is no automatic expiry or pruning. Turning collection off stops future
ingestion and retains existing history. Withdrawal removes that batch's
observations and deletes messages without other supporting observations;
batch metadata and original bytes remain. **Delete batch and original** also
removes that metadata and an unreferenced original artifact. Shared artifacts
remain while another batch references them. **Delete conversation** removes
its messages, provenance, import batches, unreferenced artifacts and grants.
None of these actions writes to LINE.

The database uses SQLite secure_delete; deleted bytes may remain in WAL,
filesystem snapshots, previous backups and external client copies. Do not
promise cryptographic erasure. Stop all service/client processes before
filesystem-level maintenance or complete uninstallation. Delete the state
directory to remove all application data and credentials; remove helper/keychain
items only if no other application relies on them. Never delete LINE's own DB.

Use a consistent SQLite backup, not a live `.sqlite` file copied without WAL:

```sh
node dist/history/index.js backup /private/backup/history.sqlite
```

The destination must not exist and is set to 0600. Backups include raw imports,
message history, ACLs, hashed client credentials and the cursor-signing secret;
protect and encrypt them. No management token is needed for backup or restore.
Keychain keys are not in the DB backup.
To restore, stop **all** processes, preserve the current state as a rollback
copy, replace `history.sqlite` with the backup, remove only its stale service
`-wal`/`-shm` companions, enforce 0700/0600, and restart. Do not mix one backup's
database with another database's WAL. Existing grants/tokens from that backup
return; rotate/revoke credentials as appropriate after restore.
