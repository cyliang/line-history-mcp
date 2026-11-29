// Generic LINE Reader regression tests. Uses only the native helper and
// synthetic SQLite files; no LINE History modules, LINE data, keychain or UI.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('skip verified-snapshot.test.mjs: native helper requires macOS');
  process.exit(0);
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const folder = mkdtempSync(join(tmpdir(), 'line-verified-snapshot-test-'));
const app = join(folder, 'LINE Reader Test.app');
const binary = join(app, 'Contents/MacOS/line-reader');
const home = join(folder, 'home');
const dbdir = join(home, 'Library/Containers/jp.naver.line.mac/Data/Library/Containers/jp.naver.line/Data/db');
const source = join(dbdir, 'nativehistory.EDB');
const wal = source + '-wal';
let writer;
const output = () => mkdtempSync(join(folder, 'out-'));
const run = (out, env = {}) => spawnSync(binary, ['verified-snapshot', '--out', out], {
  env: { LINE_READER_TEST_HOME: home, ...env }, encoding: 'utf8', timeout: 15000,
});
const result = (out) => JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));

try {
  execFileSync('bash', [join(root, 'scripts/build-helper.sh'), app], {
    env: { ...process.env, LINE_READER_TEST: '1' }, stdio: 'ignore',
  });
  const missingDirectory = output();
  assert.notEqual(run(missingDirectory).status, 0);
  assert.equal(result(missingDirectory).error, 'SOURCE_DIRECTORY_MISSING');
  console.log('✓ missing source directory has a fixed path-free diagnostic');

  mkdirSync(dbdir, { recursive: true });
  writeFileSync(join(dbdir, 'qwb_backup_ignored.edb'), 'synthetic backup candidate');
  writeFileSync(join(dbdir, 'anotherprefix_album.edb'), 'x'.repeat(10000));
  writeFileSync(join(dbdir, 'unrelated.sqlite'), 'synthetic unrelated file');
  writeFileSync(join(dbdir, '.hidden.edb'), 'synthetic hidden file');
  writeFileSync(join(dbdir, '.edb'), 'synthetic empty stem');
  mkdirSync(join(dbdir, 'directory.edb'));
  symlinkSync(join(folder, 'missing-target'), join(dbdir, 'link.edb'));
  const missingDatabase = output();
  assert.notEqual(run(missingDatabase).status, 0);
  assert.equal(result(missingDatabase).error, 'SOURCE_DATABASE_MISSING');
  console.log('✓ underscore siblings, hidden/empty-stem names, directories and symlinks are excluded');

  if (process.getuid() !== 0) {
    const denied = output();
    chmodSync(dbdir, 0o000);
    try {
      assert.notEqual(run(denied).status, 0);
      assert.equal(result(denied).error, 'SOURCE_ACCESS_DENIED');
    } finally { chmodSync(dbdir, 0o700); }
    console.log('✓ access-denied source directory has a distinct fixed diagnostic');
  } else {
    console.log('skip source access-denied check: root bypasses Unix directory permissions');
  }
  // Exit without SQLite close, leaving committed pages in an actual WAL.
  // The source fixture is static while the native helper verifies it.
  execFileSync('python3', ['-c', `
import os,sqlite3,sys
con=sqlite3.connect(sys.argv[1])
con.execute('PRAGMA journal_mode=WAL')
con.execute('PRAGMA wal_autocheckpoint=0')
con.execute('CREATE TABLE example(id INTEGER,body TEXT)')
con.execute("INSERT INTO example VALUES(1,'synthetic WAL record')")
con.commit()
os._exit(0)
`, source]);
  assert.ok(existsSync(wal));
  const beforeDb = readFileSync(source), beforeWal = readFileSync(wal);
  const stable = output();
  assert.equal(run(stable).status, 0);
  assert.equal(result(stable).snapshotConsistency, 'quiet-window-v1');
  assert.equal(result(stable).mainDbSelection, 'unique-nonhidden-edb-v2');
  assert.equal(result(stable).keySent, false);
  assert.deepEqual(readFileSync(join(stable, 'm.edb')), beforeDb);
  assert.deepEqual(readFileSync(join(stable, 'm.edb-wal')), beforeWal);
  assert.equal(existsSync(join(stable, 'm.edb-shm')), false);
  const integrity = JSON.parse(execFileSync('python3', ['-c', `
import json,sqlite3,sys
con=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
print(json.dumps({'integrity':con.execute('PRAGMA integrity_check').fetchone()[0],
'body':con.execute('SELECT body FROM example').fetchone()[0]}))
`, join(stable, 'm.edb')], { encoding: 'utf8' }));
  assert.deepEqual(integrity, { integrity: 'ok', body: 'synthetic WAL record' });
  assert.deepEqual(readFileSync(source), beforeDb, 'source database remains unchanged');
  assert.deepEqual(readFileSync(wal), beforeWal, 'source WAL remains unchanged');
  console.log('✓ non-qwb uppercase .EDB primary retains verified DB/WAL data while larger underscore siblings are ignored');

  for (const basename of ['qwbanother.edb', 'differentprimary.edb']) {
    const other = join(dbdir, basename);
    writeFileSync(other, 'another synthetic account candidate');
    const ambiguous = output();
    assert.notEqual(run(ambiguous).status, 0);
    assert.equal(result(ambiguous).error, 'SOURCE_AMBIGUOUS');
    assert.equal(existsSync(join(ambiguous, 'm.edb')), false);
    rmSync(other);
  }
  console.log('✓ qwb/non-qwb and two non-qwb primary candidates both fail closed across prefixes');

  const legacy = output();
  const legacyRun = spawnSync(binary, ['snapshot', '--out', legacy], {
    env: { LINE_READER_TEST_HOME: home }, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(legacyRun.status, 0);
  assert.equal(readFileSync(join(legacy, 'm.edb'), 'utf8'), 'synthetic backup candidate');
  console.log('✓ legacy snapshot retains its original qwb-only selector and fallback');

  writer = spawn('python3', ['-u', '-c', `
import sys,time
with open(sys.argv[1],'r+b',buffering=0) as out:
    print('READY',flush=True)
    value=0
    while True:
        out.seek(0);out.write(str(value).encode());value+=1;time.sleep(.002)
`, wal], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve, reject) => {
    writer.stdout.once('data', resolve);
    writer.once('error', reject);
    writer.once('exit', () => reject(new Error('synthetic writer exited early')));
  });
  const busy = output();
  assert.notEqual(run(busy, { LINE_READER_TEST_SNAPSHOT_PAUSE_US: '50000' }).status, 0);
  assert.equal(result(busy).error, 'SNAPSHOT_BUSY');
  assert.equal(existsSync(join(busy, 'm.edb')), false);
  assert.equal(existsSync(join(busy, 'm.edb-wal')), false);
  console.log('✓ changing WAL is rejected after bounded retries and partial copies are removed');
  console.log(`verified snapshot: ${process.getuid() !== 0 ? 7 : 6} checks passed (synthetic files; direct native test helper).`);
} finally {
  if (writer && writer.exitCode === null) {
    const exited = new Promise(resolve => writer.once('exit', resolve));
    writer.kill();
    await exited;
  }
  rmSync(folder, { recursive: true, force: true });
}
