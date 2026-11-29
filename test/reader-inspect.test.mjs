// Metadata-only native helper diagnostics, with a temporary synthetic home.
// Never invokes LaunchServices, installed helper, real LINE folders or keychain.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('skip reader-inspect.test.mjs: native helper requires macOS');
  process.exit(0);
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const folder = mkdtempSync(join(tmpdir(), 'line-reader-inspect-test-'));
const app = join(folder, 'LINE Reader Test.app');
const binary = join(app, 'Contents/MacOS/line-reader');
const home = join(folder, 'home');
const db = join(home, 'Library/Containers/jp.naver.line.mac/Data/Library/Containers/jp.naver.line/Data/db');
let checks = 0;
const outDir = () => mkdtempSync(join(folder, 'out-'));
const run = (out, rest = []) => spawnSync(binary, ['inspect-db', '--out', out, ...rest], {
  env: { LINE_READER_TEST_HOME: home, LINE_READER_TEST_KEY: '00112233445566778899aabbccddeeff' },
  encoding: 'utf8', timeout: 5000,
});
const result = out => JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
const check = (name, fn) => { fn(); checks++; console.log('✓ ' + name); };

try {
  execFileSync('bash', [join(root, 'scripts/build-helper.sh'), app], {
    env: { ...process.env, LINE_READER_TEST: '1' }, stdio: 'ignore',
  });
  check('missing fixed directory returns a path-free category', () => {
    const out = outDir();
    assert.notEqual(run(out).status, 0);
    assert.deepEqual(result(out), { ok: false, error: 'SOURCE_DIRECTORY_MISSING' });
  });
  mkdirSync(db, { recursive: true });
  check('empty fixed directory succeeds with explicit bounded scope', () => {
    const out = outDir();
    assert.equal(run(out).status, 0);
    assert.deepEqual(result(out), {
      ok: true, scope: 'line-desktop-db-directory', mainDbSelection: 'unique-nonhidden-edb-v2', entries: [],
      counts: { entries: 0, files: 0, directories: 0, symlinks: 0, other: 0 }, limit: 256, truncated: false,
    });
  });
  for (const [name, content] of [['qwbsynthetic.edb', 'synthetic encrypted placeholder'],
    ['qwb_backup.edb', 'synthetic backup'], ['other.db', 'synthetic database'], ['notes.txt', 'synthetic text']]) {
    writeFileSync(join(db, name), content);
  }
  mkdirSync(join(db, 'subdirectory'));
  writeFileSync(join(db, 'subdirectory/do-not-recurse.edb'), 'hidden child');
  const external = join(folder, 'external-unreadable');
  writeFileSync(external, 'must never read target contents');
  chmodSync(external, 0o000);
  symlinkSync(external, join(db, 'external-link'));
  symlinkSync(join(db, 'subdirectory'), join(db, 'directory-link'));
  execFileSync('mkfifo', [join(db, 'source-fifo')]);
  chmodSync(join(db, 'qwbsynthetic.edb'), 0o000);

  check('reports direct child metadata without regular-file reads, recursion, symlink following or key output', () => {
    const before = lstatSync(join(db, 'qwbsynthetic.edb'));
    const out = outDir();
    assert.equal(run(out).status, 0);
    const body = result(out), byName = new Map(body.entries.map(entry => [entry.name, entry]));
    assert.equal(body.scope, 'line-desktop-db-directory');
    assert.equal(body.limit, 256);
    assert.equal(body.truncated, false);
    assert.deepEqual(body.counts, { entries: 8, files: 4, directories: 1, symlinks: 2, other: 1 });
    assert.deepEqual(byName.get('qwbsynthetic.edb'), { name: 'qwbsynthetic.edb', type: 'file', bytes: before.size });
    assert.deepEqual(byName.get('external-link'), { name: 'external-link', type: 'symlink' });
    assert.deepEqual(byName.get('directory-link'), { name: 'directory-link', type: 'symlink' });
    assert.deepEqual(byName.get('source-fifo'), { name: 'source-fifo', type: 'other' });
    assert.deepEqual(byName.get('subdirectory'), { name: 'subdirectory', type: 'directory' });
    assert.equal(byName.has('do-not-recurse.edb'), false);
    assert.equal(JSON.stringify(body).includes(home), false);
    assert.equal(JSON.stringify(body).includes('must never read target contents'), false);
    assert.equal(JSON.stringify(body).includes('00112233445566778899aabbccddeeff'), false);
    assert.equal('keySent' in body, false);
    assert.deepEqual(readdirSync(out), ['result.json']);
    assert.equal(lstatSync(join(out, 'result.json')).mode & 0o777, 0o600);
    assert.equal(lstatSync(out).mode & 0o777, 0o700);
    const after = lstatSync(join(db, 'qwbsynthetic.edb'));
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.size, before.size);
  });

  check('rejects key-fifo and arbitrary source arguments', () => {
    for (const rest of [['--key-fifo', join(folder, 'not-opened.fifo')], [external], ['--path', external]]) {
      const out = outDir();
      assert.notEqual(run(out, rest).status, 0);
      assert.deepEqual(result(out), { ok: false, error: 'INVALID_INSPECT_ARGUMENTS' });
      assert.deepEqual(readdirSync(out), ['result.json']);
    }
  });

  if (process.getuid() !== 0) {
    check('source directory permission denial has a fixed category', () => {
      const out = outDir();
      chmodSync(db, 0o000);
      try {
        assert.notEqual(run(out).status, 0);
        assert.deepEqual(result(out), { ok: false, error: 'SOURCE_ACCESS_DENIED' });
      } finally { chmodSync(db, 0o700); }
    });
  }

  check('caps directory entries at256 and marks returned-only counts as truncated', () => {
    for (let i = 0; i < 300; i++) writeFileSync(join(db, `synthetic-${i}.db`), '');
    const out = outDir();
    assert.equal(run(out).status, 0);
    const body = result(out);
    assert.equal(body.truncated, true);
    assert.equal(body.entries.length, 256);
    assert.equal(body.counts.entries, 256);
    assert.equal(body.counts.files + body.counts.directories + body.counts.symlinks + body.counts.other, 256);
    assert.equal(body.limit, 256);
  });
  console.log(`inspect-db: ${checks} checks passed (metadata only; synthetic fixed directory).`);
} finally {
  // Restore synthetic permissions so cleanup also works after an assertion.
  if (existsSync(db)) chmodSync(db, 0o700);
  const source = join(db, 'qwbsynthetic.edb');
  if (existsSync(source)) chmodSync(source, 0o600);
  const external = join(folder, 'external-unreadable');
  if (existsSync(external)) chmodSync(external, 0o600);
  rmSync(folder, { recursive: true, force: true });
}
