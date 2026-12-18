// Opt-in synthetic macOS integration. This must never fall back to the
// installed production helper or the real LINE home/keychain.
// LINE_HISTORY_TEST_LAUNCHSERVICES=1 node --test test/history-launchservices.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DesktopReader } from '../dist/history/desktop.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = join(root, '.venv/bin/python3');
const enabled = process.env.LINE_HISTORY_TEST_LAUNCHSERVICES === '1';

test('DesktopReader traverses LaunchServices, test helper FIFO and encrypted selected history', {
  skip: !enabled ? 'opt in with LINE_HISTORY_TEST_LAUNCHSERVICES=1 in a LaunchServices-enabled macOS session'
    : process.platform !== 'darwin' ? 'macOS only' : !existsSync(python) ? 'install the optional reader venv first' : false,
  timeout: 45_000,
}, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'line-history-launchservices-'));
  const app = join(folder, 'LINE Reader Test.app');
  const home = join(folder, 'home');
  const database = join(home, 'Library/Containers/jp.naver.line.mac/Data/Library/Containers/jp.naver.line/Data/db');
  const key = '00112233445566778899aabbccddeeff'; // Synthetic fixture only.
  const original = { ...process.env };
  try {
    mkdirSync(database, { recursive: true });
    execFileSync('bash', [join(root, 'scripts/build-helper.sh'), app], {
      env: { ...process.env, LINE_READER_TEST: '1' }, stdio: 'ignore', timeout: 15_000,
    });
    // Leave committed records in an encrypted WAL by bypassing connection close.
    execFileSync(python, ['-c', `
import apsw,os,sys
con=apsw.Connection(sys.argv[1])
con.pragma('cipher','aes128cbc');con.pragma('kdf_iter',1);con.pragma('key',sys.argv[2])
con.execute('PRAGMA journal_mode=WAL');con.execute('PRAGMA wal_autocheckpoint=0')
con.execute("""
CREATE TABLE _profile(_mid TEXT);
CREATE TABLE _chat(_id TEXT,_lastUpdatedTime INTEGER,_lastMessage TEXT);
CREATE TABLE _groupChat(_chatMid TEXT,_chatName TEXT);
CREATE TABLE _contact(_mid TEXT,_displayNameOverridden TEXT,_displayName TEXT,_targetProfileDetail TEXT);
CREATE TABLE _message(_id TEXT,_chatId TEXT,_from TEXT,_createdTime INTEGER,_text TEXT,_contentType INTEGER);
INSERT INTO _profile VALUES('uSyntheticAccount');
INSERT INTO _chat VALUES('cSelected',1700000000000,'synthetic');
INSERT INTO _chat VALUES('cUnselected',1700000000000,'synthetic');
INSERT INTO _groupChat VALUES('cSelected','Same synthetic name');
INSERT INTO _groupChat VALUES('cUnselected','Same synthetic name');
INSERT INTO _contact VALUES('uSyntheticSender',NULL,'Synthetic Sender',NULL);
INSERT INTO _message VALUES('mSelected','cSelected','uSyntheticSender',1700000000000,'synthetic first line\nsecond line',0);
INSERT INTO _message VALUES('mUnselected','cUnselected','uSyntheticSender',1700000000000,'unselected fixture text',0);
""")
os._exit(0)
`, join(database, 'modernsynthetic.edb'), key], { stdio: 'ignore', timeout: 15_000 });

    for (const name of Object.keys(process.env)) if (name.startsWith('LINE_READER_TEST_')) delete process.env[name];
    delete process.env.LINE_DB_KEY;
    process.env.LINE_READER_APP = app;
    process.env.LINE_READER_TEST_HOME = home;
    process.env.LINE_READER_TEST_KEY = key;
    process.env.LINE_HISTORY_PYTHON = python;
    const reader = new DesktopReader(15_000);
    process.env.LINE_READER_TEST_KEY = '';
    process.env.LINE_READER_TEST_HOME = join(folder, 'missing-home');
    mkdirSync(process.env.LINE_READER_TEST_HOME);
    await assert.rejects(reader.inspectSource(), error => {
      assert.equal(error.code, 'SOURCE_DIRECTORY_MISSING');
      assert.equal(error.diagnostic?.stage, 'helper');
      assert.ok(Number.isInteger(error.diagnostic.exitCode));
      assert.equal(JSON.stringify(error).includes(folder), false);
      return true;
    });
    process.env.LINE_READER_TEST_HOME = home;
    const metadata = await reader.inspectSource();
    assert.equal(metadata.scope, 'line-desktop-db-directory');
    assert.equal(metadata.extensionCounts.edb, 1);
    assert.equal(metadata.strictMainCandidateCount, 1);
    assert.equal(metadata.legacyQwbCandidateCount, 0);
    assert.equal(metadata.sourceSelectionPolicy, 'unique-nonhidden-edb-v2');
    assert.equal(metadata.fileContentsRead, false);
    assert.equal(metadata.keyRequested, false);
    assert.equal(JSON.stringify(metadata).includes('modernsynthetic'), false);
    process.env.LINE_READER_TEST_KEY = key;
    const discovery = await reader.discover();
    assert.equal(discovery.accountId, 'uSyntheticAccount');
    assert.deepEqual(discovery.conversations.map(c => c.nativeChatId).sort(), ['cSelected', 'cUnselected']);
    const snapshot = await reader.read(['cSelected']);
    assert.equal(snapshot.accountId, 'uSyntheticAccount');
    assert.equal(snapshot.conversations.length, 1);
    assert.equal(snapshot.conversations[0].nativeChatId, 'cSelected');
    const message = snapshot.conversations[0].messages[0];
    assert.equal(message.nativeId, 'mSelected');
    assert.equal(message.text, 'synthetic first line\nsecond line');
    assert.equal(message.senderId, 'uSyntheticSender');
    assert.equal(message.timeZone, 'UTC');
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes('mUnselected'), false);
    assert.equal(serialized.includes('unselected fixture text'), false);
    assert.equal(serialized.includes(key), false);
    assert.equal(serialized.includes(database), false);
    await assert.rejects(reader.read(['cMissing']), { code: 'CHAT_UNAVAILABLE' });
    process.env.LINE_READER_TEST_KEY = '';
    await assert.rejects(reader.read(['cSelected']), { code: 'KEY_UNAVAILABLE' });
  } catch (error) {
    if (error?.code === 'HELPER_LAUNCH_FAILED') {
      assert.fail('Synthetic LaunchServices was denied. Run this opt-in test outside the managed sandbox or with approved escalation; production LINE was not accessed.');
    }
    throw error;
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name];
    for (const [name, value] of Object.entries(original)) process.env[name] = value;
    rmSync(folder, { recursive: true, force: true });
  }
});
