# Contributing to LINE History

Read [design](docs/design.md), [security](SECURITY.md) and
[upstream maintenance](docs/upstream.md). Use npm/package-lock for this product;
the original yarn.lock is an upstream reference only.

```sh
npm ci
npm test
npm run test:snapshot
# Optional encrypted checks require .venv + requirements-reader.txt.
npm run test:reader
git diff --check
```

`src/history/store.ts` owns transactions, provenance, source state and ACL query
rules; `importer.ts` parses evidence; `desktop.ts`/`desktop_reader.py` wrap the
upstream helper/reader; `collector.ts` reconciles; `admin.ts`/`ui.ts` expose local
administration; `mcp.ts` exposes queries; `index.ts` provides CLI/startup.
CLI/UI/MCP share the store instead of independent deduplication/ACL logic.

Use fictional synthetic names/data. Do not read real LINE/keychain data or
change login sessions without explaining steps and obtaining authorization.
Preserve original evidence and uncertainty. Do not introduce agent/role names,
private financial writes/workflows, embeddings, screen automation, send tools,
arbitrary SQL or client-controlled identity.

Keep generic upstream helper fixes separate from product changes. Retained
upstream UI source is not a product runtime/deployment path. `npm run test:upstream`
is an explicit legacy check; run `npm run build` afterward.
`dist/` is generated and never committed. Preserve original MIT attribution.
