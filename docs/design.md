# LINE History MVP

## Product and upstream baseline

LINE History is a platform-independent, local history service for macOS. It
reads LINE data without sending messages or changing LINE data. It writes only
its own database, credentials and indexes. No LLM or external model service is
part of ingestion or search.

Baseline: `886341c` from `andrew54068/line-cua-mcp`. GitHub parent and source
are both `andrew54068/line-cua-mcp`; origin remains
`cyliang/line-history-mcp`. The working tree was clean before implementation.
The original MIT license and history remain intact.

Reusable: `helper/line-reader.c`, the named macOS permission boundary, keychain
and FIFO transport, and the schema/decoding functions in `src/linedb.py`.
New: a verified snapshot command, selected-conversation reader, persistent
multi-source SQLite store, text parser, collector, ACL query service, MCP
adapter and local administration page. Original UI/OCR/send modules
stay in the source tree solely to preserve upstream mergeability. An
allowlisted build excludes their executable code and entry points.

## Boundaries and data flow

```text
LINE files -> native helper -> private verified snapshot -> selected-chat reader
                                                        -> collector
phone .txt -> preview/parser -> explicit confirmation    -> SQLite store
                                                           | query + ACL
admin browser -> loopback management API                   | MCP stdio clients
```

One application, separate modules. CLI, management API and MCP use the same
store. Only the trusted management process calls the reader or importer.
MCP never reads LINE, runs arbitrary SQL, accepts host paths, or manages grants.
The full snapshot and key stay transient inside the trusted reader. Only
explicitly selected conversations are persisted. Discovery exposes names to
the administrator, never to ordinary clients.

The management page loads that discovery list on entry. A checkbox mutation
uses server-observed native IDs and atomically creates or reuses its account,
source and conversation before enabling collection. The catalog is only cached
briefly in memory; merely listing chats never inserts them into the store.
Disabling collection retains history and grants and does not require a working
Desktop reader. Manual creation/linking is reserved for text-only history and
other explicit advanced operations.

## Storage and identity

Accounts and conversations have service-owned stable IDs; optional native IDs
bind them to LINE identities. Names are labels, never authorization keys.
Text-only conversations can exist before a Desktop conversation exists; an
administrator explicitly links them later. Each message has a stable citation
and one or more source observations. Observations preserve raw input, source
reference, native message/sender IDs when known, acquisition time, source
version, batch, time precision, time zone and issues. Source revisions are
retained instead of overwriting raw evidence.

Raw import bytes are transactional SQLite artifacts keyed by SHA-256. Batch
identity includes conversation, hash, parser version and time zone. Reimport
is idempotent. Different sources without native message IDs remain separate
observations/messages with duplicate candidates for review. Order/context
helps explain candidates; ambiguous repetition never causes deletion. This
MVP deliberately has no automatic cross-source fuzzy merge.

Withdrawing a batch removes its support, retaining messages supported by
other observations. The original artifact is retained until explicit batch
deletion. Absence from a later Desktop snapshot is `not_visible`, never proof
of recall or permission to delete imported history. Unknown events remain
unsupported; a recall is only authoritative with explicit source evidence.

## Synchronization

Each collector pass reads one validated snapshot for all selected chats.
It reconciles native message IDs and content revisions across the entire
selected local history. This is more I/O than a future source change journal,
but catches late old messages and edits without relying on maximum time.
Repeated observations are idempotent. SQLite commits observations and the
checkpoint atomically; interrupted transactions roll back. A fenced lease
prevents overlapping collectors applying stale snapshots. Transient failures
retry; identity/key/schema failures stop the source until explicit resumption.

Health reports local read success and last successful observation separately
from unknown LINE cloud synchronization and unknown history completeness.
No UI-driven backfill or iCloud backup parsing is offered.

## Security

Administration is a loopback-only HTTP listener with no login, bounded JSON
requests, Host/Origin validation and no cookies. It trusts local users and
applications that can reach the management listener. No external scripts,
fonts or telemetry are loaded. Each MCP process receives its own client bearer token
through its trusted launch configuration. Tools do not accept a principal ID.
All list/search/read/context/count/coverage/health/cursor paths recheck the
client and conversation grant. ACL revisions invalidate cursors. No query
response cache survives revocation; already delivered data cannot be recalled.

This constrains service queries, not shell access by the same OS user.
Untrusted clients need an isolated execution environment without management
listener, raw state, helper, keychain or host shell access. See SECURITY.md.

## Delivery stages and checks

1. DB-only entry/build, reusable selected-chat reader and snapshot validation.
2. Persistent store, sample-validated text import, preview/confirm/withdraw UI.
3. Background reconciliation, fenced checkpoints, retries and stopped sources.
4. Credential-bound MCP with ACL on every query, bounded pages/context.

Synthetic tests cover parser multiline/DST/unsupported records, same-name
conversations, repeated equal messages, reimport/overlap, batch withdrawal,
late history/revisions, interrupted commits, source failure, pagination,
cross-client queries/revocation, direct stable-ID selection and local management
request boundaries. Real LINE key
capture, data reads, session changes and macOS permission feasibility require
separate informed authorization and are not implied by synthetic checks.
