# LINE History

[繁體中文](README.md) · [Design](docs/design.md) · [Operations](docs/operations.md) · [Security](SECURITY.md)

`line-history-mcp` is a local LINE history service for macOS: preserve selected
conversations, import older phone text exports, and query them through
conversation-scoped MCP credentials. It has no dependency on an agent platform,
private role/workflow, finance system, embeddings or model API.

This is an MVP with synthetic verification. The unofficial LINE schema, actual
phone export compatibility and real macOS/session behavior require separately
authorized validation. Do not treat synthetic tests as production acceptance.

- Reuses upstream's native helper, keychain/FIFO transport and DB decryption.
  Validates a quiet DB/WAL copy window and SQLite integrity before extraction.
- Saves selected conversations in its own SQLite store, with raw evidence,
  message/sender IDs, revisions, batches and time uncertainty.
- Provides loopback administration without a login for text preview, confirmation,
  idempotent reimport, batch withdrawal, collection, grants and source health.
  The page loads the local LINE conversation list; check the chats to collect.
- Reconciles the whole selected local history in a background program, catching
  late old records and revisions; commits observations/checkpoint atomically.
- Authenticates each stdio MCP client independently. Every query, count, context
  and cursor observes live conversation ACLs and revocation.

No screen automation, OCR, chat selection, message/file sending, downloading,
UI backfill or direct LINE iCloud-backup parsing is part of the product.

## Quick start

Node 22.13+ and npm; no LINE/Python permissions needed for text-only use:

```sh
npm ci
npm run build
node dist/history/index.js init
node dist/history/index.js serve
```

Open `http://127.0.0.1:3210` to use the management page directly. It trusts local
users and applications that can reach the listener; MCP clients still need
their own credentials and conversation grants. Exact Host/Origin checks remain,
and no remote management endpoint is provided.

With the Desktop source configured, the page automatically loads the local LINE
conversation list. Check **continuous collection** on the desired chats. The
account, source and selected conversation are created or reused automatically
using stable native IDs; no manual account creation or binding is required.
Listing does not persist unselected conversations. Unchecking stops collection
and retains saved history and grants.

For text imports, choose an already saved conversation, a `.txt` and time zone,
inspect its preview, then confirm. If a conversation exists only in phone
history, the advanced controls still let you create a text-history account and
conversation. Text import remains usable when Desktop discovery is unavailable.

The synthetic-validated parser supports UTF-8 or BOM UTF-16LE, `YYYY/MM/DD` or
`YYYY.MM.DD` headers and `HH:mm<TAB>sender<TAB>text` with multiline continuations.
Other formats/events are retained as unsupported. Equal text/minute candidates
are preserved separately; no automatic fuzzy merge. Original bytes and batch
metadata are retained. Attachments are descriptions/placeholders only.

For Desktop collection, follow [optional source setup](docs/operations.md#optional-line-desktop-source).
Key acquisition is manual and may require logging into a scratch LINE copy,
which can log out the original session. Nothing here automates that procedure.
A successful local read cannot establish cloud synchronization, complete
history, or current login if LINE leaves a readable retained DB/profile.

## MCP clients

Create a separate client credential and grant conversation IDs in the admin UI:

```json
{
  "command": "node",
  "args": ["/absolute/path/line-history-mcp/dist/history/index.js", "mcp"],
  "env": { "LINE_HISTORY_CLIENT_TOKEN": "<client-credential>" }
}
```

Tools: `history_health`, `history_list_conversations`, `history_search`,
`history_read`, `history_coverage`. Pages max 100; context max 20 each side.
Results include stable source citations and gaps. No import/grant mutations,
arbitrary SQL, host paths, keys or account-wide export are exposed to MCP.
ACLs constrain the service, not a shell running as the same OS user.

## Development

```sh
npm test
npm run test:snapshot
# After installing .venv and requirements-reader.txt:
npm run test:reader
# Synthetic LaunchServices path on macOS:
npm run test:launchservices
# Local tarball installation (fetches runtime dependencies from npm):
npm run test:package
npm audit
npm pack --dry-run
```

See [testing](docs/testing.md), [backup/deletion](docs/operations.md#retention-deletion-and-backup),
and [upstream updates](docs/upstream.md). npm/package-lock is authoritative;
the original yarn.lock is retained only as an upstream reference.

Derived from [andrew54068/line-cua-mcp](https://github.com/andrew54068/line-cua-mcp),
with continuous Git history and the original MIT [LICENSE](LICENSE) and
[NOTICE](NOTICE). Upstream UI source remains for merging but is excluded from
the product's default build/package. Updates are reviewed/merged/tested before
a separately initiated deployment; never automatically deployed.

Independent of LINE/NAVER. Use only authorized data. Provided AS IS under MIT.
