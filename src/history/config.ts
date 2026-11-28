import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function stateDirectory(): string {
  return resolve(process.env.LINE_HISTORY_HOME ?? join(homedir(), 'Library', 'Application Support', 'LINE History'));
}

export function privateDirectory(path: string): void {
  if (existsSync(path) && (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink())) throw new Error('UNSAFE_STATE_DIRECTORY');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

export function initialize(path: string): { dbPath: string; tokenPath: string } {
  privateDirectory(path);
  const tokenPath = join(path, 'admin.token');
  if (!existsSync(tokenPath)) writeFileSync(tokenPath, randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  if (!lstatSync(tokenPath).isFile() || lstatSync(tokenPath).isSymbolicLink()) throw new Error('UNSAFE_CREDENTIAL_FILE');
  chmodSync(tokenPath, 0o600);
  return { dbPath: join(path, 'history.sqlite'), tokenPath };
}

export function adminCredential(path: string): string {
  const tokenPath = join(path, 'admin.token');
  if (!existsSync(tokenPath) || !lstatSync(tokenPath).isFile() || lstatSync(tokenPath).isSymbolicLink() || (lstatSync(tokenPath).mode & 0o077)) throw new Error('INITIALIZE_FIRST');
  const token = readFileSync(tokenPath, 'utf8').trim();
  if (token.length < 32) throw new Error('INVALID_ADMIN_CREDENTIAL');
  return token;
}

export function equalCredential(actual: string, expected: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

export function errorCode(error: unknown): string {
  const value = error as { code?: unknown; message?: unknown };
  const code = typeof value?.code === 'string' ? value.code : typeof value?.message === 'string' ? value.message : '';
  // Error text may contain paths, keys or message contents. Never surface it.
  if (/^(import_file_too_large|unsupported_encoding_utf16be|invalid_text_encoding|unsupported_text_encoding|invalid_time_zone)$/.test(code)) return code.toUpperCase();
  return /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? code : 'OPERATION_FAILED';
}
