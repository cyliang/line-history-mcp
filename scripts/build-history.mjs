import { rmSync, mkdirSync, copyFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// An allowlisted build, never the upstream UI/OCR/send entry points.
rmSync('dist', { recursive: true, force: true });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.history.json'], { stdio: 'inherit' });
mkdirSync('dist/history', { recursive: true });
for (const [from, to] of [
  ['src/linedb.py', 'linedb.py'],
  ['src/history/desktop_reader.py', 'desktop_reader.py'],
]) copyFileSync(from, `dist/history/${to}`);
chmodSync('dist/history/index.js', 0o755);
