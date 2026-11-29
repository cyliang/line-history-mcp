import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HistoryStore } from '../dist/history/store.js';

test('CLI initialization, text import, grants, private diagnostics and backup work without a Desktop source', () => {
  const folder = mkdtempSync(join(tmpdir(), 'history-cli-test-'));
  const home = join(folder, 'state');
  const entry = resolve('dist/history/index.js');
  const env = { ...process.env, LINE_HISTORY_HOME: home, LINE_HISTORY_CLIENT_TOKEN: '' };
  const call = (...args) => spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', timeout: 10_000 });
  const json = (...args) => { const result = call(...args); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
  try {
    const missing = call('mcp');
    assert.notEqual(missing.status, 0); assert.match(missing.stderr, /CLIENT_CREDENTIAL_REQUIRED/);
    assert.equal(existsSync(home), false, 'MCP never initializes new administrative state');
    const missingDatabase = spawnSync(process.execPath, [entry, 'mcp'], { env: { ...env, LINE_HISTORY_CLIENT_TOKEN: 'synthetic-unregistered-client-token' }, encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(missingDatabase.status, 0); assert.match(missingDatabase.stderr, /INITIALIZE_FIRST/);
    const uninitializedStatus = call('status');
    assert.notEqual(uninitializedStatus.status, 0); assert.match(uninitializedStatus.stderr, /INITIALIZE_FIRST/);
    assert.equal(existsSync(home), false, 'operational commands do not implicitly initialize state');
    const diagnostic = spawnSync(process.execPath, [entry, 'source-inspect'], { env: { ...env, LINE_HISTORY_PYTHON: join(folder, 'missing-python') }, encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(diagnostic.status, 0); assert.match(diagnostic.stderr, /READER_UNAVAILABLE/);
    assert.equal(existsSync(home), false, 'metadata setup diagnostics do not initialize state');
    const diagnosticPath = call('source-inspect', '/private/arbitrary-path');
    assert.notEqual(diagnosticPath.status, 0); assert.match(diagnosticPath.stderr, /INVALID_ARGUMENTS/);
    assert.equal(existsSync(home), false);
    assert.equal(call('init').status, 0);
    const tokenPath = join(home, 'admin.token');
    assert.equal(statSync(home).mode & 0o777, 0o700);
    assert.equal(existsSync(tokenPath), false, 'initialization needs no management credential');
    assert.equal(statSync(join(home, 'history.sqlite')).mode & 0o777, 0o600);

    const account = json('account-create', 'PRIVATE_SYNTHETIC_ACCOUNT');
    const conversation = json('conversation-create', account.id, 'PRIVATE_SYNTHETIC_CONVERSATION');
    const file = join(folder, 'PRIVATE_SYNTHETIC_FILE.txt');
    writeFileSync(file, '2026/01/01\n08:00\tPrivate sender\tPRIVATE_SYNTHETIC_MESSAGE\nsecond line\n');
    const preview = json('import-preview', conversation.id, file, 'UTC');
    assert.equal(preview.state, 'preview'); assert.equal(preview.count, 1);
    assert.equal(json('import-confirm', preview.id).state, 'confirmed');
    assert.equal(json('import-preview', conversation.id, file, 'UTC').id, preview.id);
    const client = json('client-create', 'PRIVATE_SYNTHETIC_CLIENT');
    json('grant', client.id, conversation.id, 'on');
    assert.equal(call('init').status, 0);
    assert.equal(existsSync(tokenPath), false, 'repeat initialization does not create a management credential');
    const reopened = new HistoryStore(join(home, 'history.sqlite'));
    try {
      const principal = reopened.authenticate(client.token);
      assert.equal(reopened.search(principal).items[0].text, 'PRIVATE_SYNTHETIC_MESSAGE\nsecond line', 'repeat init preserves client credentials, grants and history');
    } finally { reopened.close(); }
    // Existing installations may retain this obsolete file. Its value is no
    // longer consulted by local management commands or by MCP authentication.
    writeFileSync(tokenPath, '', { mode: 0o600 });
    const status = json('status');
    assert.equal(status.accountCount, 1); assert.equal(status.batches[0].count, 1);
    assert.equal(JSON.stringify(status).includes('PRIVATE_SYNTHETIC'), false, 'general diagnostics omit names, filenames and message samples');
    assert.equal(JSON.stringify(status).includes(client.token), false);

    const backup = join(folder, 'backup.sqlite'); json('backup', backup);
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    const restored = new HistoryStore(backup);
    try {
      const principal = restored.authenticate(client.token);
      assert.equal(restored.search(principal).items[0].text, 'PRIVATE_SYNTHETIC_MESSAGE\nsecond line');
    } finally { restored.close(); }
    json('import-withdraw', preview.id);
    assert.equal(json('status').batches[0].state, 'withdrawn');
    json('client-revoke', client.id);
    const revoked = spawnSync(process.execPath, [entry, 'mcp'], { env: { ...env, LINE_HISTORY_CLIENT_TOKEN: client.token }, encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(revoked.status, 0); assert.match(revoked.stderr, /UNAUTHORIZED/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
