# Maintaining the upstream relationship

Git history is continuous. GitHub's fork parent and source were verified on
2026-11-29 as `andrew54068/line-cua-mcp`. Both remote main refs and local HEAD
were `886341c` before LINE History development; the worktree was clean.

```sh
git remote -v
# origin   https://github.com/cyliang/line-history-mcp.git
# upstream https://github.com/andrew54068/line-cua-mcp.git
git fetch --prune origin
git fetch --prune upstream
git log --oneline --left-right main...upstream/main
git diff --stat main...upstream/main
```

Review upstream code, dependency and security changes before integration.
Make a local integration branch from a clean working tree, preserving any
existing work separately:

```sh
git switch -c integrate/upstream-YYYY-MM-DD
git merge --no-ff --no-commit upstream/main
```

Resolve conflicts deliberately. Keep the upstream helper/decryption behavior
reusable; review verified-snapshot, identity and supported schema assumptions.
Keep `src/history/`, `tsconfig.history.json` and the allowlisted package build
independent from upstream UI/send/OCR code. Preserve MIT LICENSE and NOTICE.
Prefer a small generic helper fix commit that can be proposed upstream and
separate product extension commits. Do not reinitialize Git or rewrite the
fork into an unrelated history. Do not automatically change configured remotes.

`package-lock.json` and **npm ci** are authoritative for LINE History. The
original `yarn.lock` is retained solely as the upstream dependency reference;
it does not describe LINE History's product build. `npm install` may rewrite
that upstream lock, so inspect and retain only intended changes. Resolve new
product dependencies in package-lock without importing upstream UI tools.

```sh
npm ci
npm test
npm run test:reader
npm run test:snapshot
npm audit
npm pack --dry-run
git diff --check
```

Review the tarball file list: no UI/OCR/send modules or generated OCR binary,
private state, raw imports, keys or credentials. If upstream UI code changed,
its retained development checks are available via `npm run test:upstream`;
that command intentionally builds upstream artifacts and is not a product
deployment build. Run `npm run build` again before packaging LINE History.

Finish the merge only after tests and review. A merge is **not deployment**.
Back up application state, inspect migration/helper changes and obtain any
needed operational authorization before explicitly upgrading a deployed
instance. Stop collectors, install the selected build/helper deliberately,
restart and verify local health and an authorized client's read. Never deploy
the just-fetched/just-merged upstream automatically. Real LINE reads, key
capture or session changes need their own informed approval; synthetic tests
do not establish those outcomes.
