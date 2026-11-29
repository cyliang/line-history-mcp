// Explicit distribution check. Uses a private temporary prefix and npm's
// registry for runtime dependencies; it never publishes or reads LINE data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const folder = mkdtempSync(join(tmpdir(), 'line-history-package-'));
const cache = join(folder, 'cache'), prefix = join(folder, 'installation'), state = join(folder, 'state');
const npm = args => execFileSync('npm', [...args, '--cache', cache], { encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024 });
let client;
try {
  const packed = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', folder]))[0];
  assert.ok(packed.files.some(f => f.path === 'dist/history/index.js'));
  assert.ok(packed.files.every(f => !/(?:^|\/)(?:server|line|driver|ocr|attachments|files)(?:\.|\/)|\.(?:sqlite|edb|token|key)$/.test(f.path)), 'package excludes upstream UI and private state');
  mkdirSync(prefix, { mode: 0o700 });
  npm(['install', '--prefix', prefix, join(folder, packed.filename), '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']);
  const bin = join(prefix, 'node_modules/.bin/line-history');
  const env = { ...process.env, LINE_HISTORY_HOME: state, LINE_HISTORY_CLIENT_TOKEN: '' };
  const cli = (...args) => execFileSync(bin, args, { env, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const value = (...args) => JSON.parse(cli(...args));
  assert.match(cli('--help'), /LINE History/); cli('init');
  assert.equal(existsSync(join(state, 'history.sqlite')), true);
  assert.equal(existsSync(join(state, 'admin.token')), false, 'packaged initialization has no management login credential');
  const account = value('account-create', 'Synthetic packaged account');
  const conversation = value('conversation-create', account.id, 'Synthetic packaged conversation');
  const text = join(folder, 'synthetic.txt'); writeFileSync(text, '2026/01/01\n08:00\tAlex\tinstalled package record\n');
  const batch = value('import-preview', conversation.id, text, 'UTC'); value('import-confirm', batch.id);
  const credential = value('client-create', 'Synthetic packaged client'); value('grant', credential.id, conversation.id, 'on');
  const transport = new StdioClientTransport({ command: bin, args: ['mcp'], env: { ...env, LINE_HISTORY_CLIENT_TOKEN: credential.token }, stderr: 'pipe' });
  client = new Client({ name: 'package-install-check', version: '1' });
  transport.stderr?.resume(); await client.connect(transport);
  const result = JSON.parse((await client.callTool({ name: 'history_search', arguments: { conversationId: conversation.id } })).content[0].text);
  assert.equal(result.items[0].text, 'installed package record');
  value('grant', credential.id, conversation.id, 'off');
  assert.equal((await client.callTool({ name: 'history_read', arguments: { messageId: result.items[0].id } })).isError, true);
  console.log('Packaged installation: bin, initialization, text import, stdio query and live revocation passed (synthetic data).');
} finally {
  if (client) await client.close();
  rmSync(folder, { recursive: true, force: true });
}
