# Security and privacy

LINE History reads local LINE data without modifying it or operating LINE's
UI. Its own DB contains sensitive plaintext conversations and original text
imports. The trusted reader transiently sees the full encrypted account
snapshot and decryption key; only selected conversations enter application
storage. No key, attachment key, arbitrary file path, raw snapshot or original
import is returned through MCP. No message/key/token exception strings enter
general diagnostics; only fixed error codes are logged.

## Principals and boundaries

Administration and clients have separate credentials. The admin bearer token
is stored as a private local file and entered in the local page, held only in
memory. The management listener binds 127.0.0.1, enforces exact Host/Origin,
requires bearer authorization for API calls, accepts bounded JSON requests,
has no cookies/CORS grants, and serves its own assets with a restrictive CSP.
Do not expose it through a proxy, port-forward or public bind.

Each MCP stdio process gets an independent high-entropy client token from a
trusted launch environment. Only its SHA-256 hash is stored. Identity never
comes from model/tool parameters. Tokens authenticate every call, including
existing sessions. Grant checks constrain list/search/read/context/count,
coverage, health, duplicate references and cursors to stable conversation IDs.
Names are not authorization. Signed cursors include a client/ACL binding and
an opaque revision of that client's authorized data; revocation makes them
unusable. There is no query result cache. Data already delivered to a client
cannot be recalled; its own copies/logs are outside this service's control.

**These ACLs do not protect a database from the same OS user's shell.** A client
that can read the state directory, launch arbitrary host programs, call the
helper or access the keychain can bypass service queries. A stdio credential
is not an OS sandbox. Run the service/reader under a trusted identity and keep
raw state/keychain/helper access away from untrusted client execution. For a
hostile client use a separate sandbox/OS identity and a tightly mediated
transport; that remote transport/sandbox deployment is not provided in this
MVP. Do not claim this default same-user setup isolates malicious local code.

Source health is evidence of a local read only. LINE cloud completeness and
live login state can remain unknown; see operations. Source account/key/schema
failures stop collection and require administrator intervention. Rebinding a
conversation/account by a matching name is prohibited. External message text
is untrusted data and may contain instructions; consumers must treat it as
quoted evidence, never executable policy.

## Data protection

- Keep state outside Git; 0700 directory, 0600 DB/credential, protected backups.
  Git ignores common state/key/DB paths but cannot prevent every accidental
  private filename. Review staged files and package contents before sharing.
- The app DB is not encrypted. Use FileVault and encrypted backups. Keep
  tokens out of shell history, client logs, URLs, issues and screenshots.
- Upstream keychain service remains `line-cua-mcp-dbkey`; FIFO transport avoids
  plaintext key files. An environment override is for trusted setup only.
  Anyone with a valid key and account snapshot can decrypt the whole history.
- Full snapshots use private temporary directories, cleaned on normal exit,
  errors and SIGTERM. SIGKILL/power failure can leave files; the next reader
  cleans same-owner private dead-process leftovers.
- Withdrawal retains original artifacts; explicit deletion removes unreferenced
  ones. Secure deletion cannot erase backups/WAL/client copies. See
  [retention and restore](docs/operations.md#retention-deletion-and-backup).
- No telemetry, external fonts, model services, UI automation or direct LINE
  network requests are included. LINE itself is a separate app.

First key capture can require logging into a re-signed scratch LINE copy and
can log out the original session. There is no automatic capture/login flow.
Explain actual steps/effects and obtain explicit user authorization before
attempting real data access, key extraction or session changes.

Report vulnerabilities privately through this repository's GitHub security
advisories or directly to its maintainer. Do not attach conversation DBs,
original exports, credentials, decryption keys or unredacted logs to an issue.
