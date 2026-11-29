import { randomUUID } from 'node:crypto';
import type { HistoryStore } from './store.js';
import type { DesktopReader } from './desktop.js';
import { errorCode } from './config.js';

const TERMINAL = new Set(['ACCOUNT_CHANGED', 'KEY_UNAVAILABLE', 'DECRYPT_FAILED', 'SCHEMA_UNSUPPORTED', 'SOURCE_UNAVAILABLE', 'SOURCE_DIRECTORY_MISSING', 'SOURCE_ACCESS_DENIED', 'SOURCE_DATABASE_MISSING', 'SOURCE_AMBIGUOUS', 'HELPER_UPGRADE_REQUIRED', 'HELPER_LAUNCH_FAILED', 'SNAPSHOT_UNVERIFIED', 'SNAPSHOT_INVALID', 'SNAPSHOT_TOO_LARGE', 'ACCOUNT_UNAVAILABLE', 'CHAT_UNAVAILABLE', 'READER_UNAVAILABLE', 'INVALID_SNAPSHOT', 'INVALID_MESSAGE', 'INVALID_NATIVE_MESSAGE_ID', 'DUPLICATE_SNAPSHOT_CHAT', 'INCOMPLETE_SNAPSHOT']);

/** One ordinary program reconciles all selected history, independent of MCP. */
export class Collector {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private readonly owner = randomUUID();

  constructor(private store: HistoryStore, private reader: Pick<DesktopReader, 'read'>, private intervalMs = 60_000) {}

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const source of this.store.sources()) {
        if (source.state === 'stopped') continue;
        const selected = this.store.adminConversations().filter(c => c.accountId === source.accountId && c.collected && c.nativeChatId);
        if (!selected.length) continue;
        const lease = this.store.claimSource(source.id, this.owner, 300_000);
        if (!lease) continue;
        try {
          const snapshot = await this.reader.read(selected.map(c => c.nativeChatId!));
          this.store.applySnapshot(source.id, snapshot, lease, selected.map(c => c.nativeChatId!));
        } catch (error) {
          const code = errorCode(error);
          this.store.recordSourceFailure(source.id, code, TERMINAL.has(code), lease);
        } finally {
          this.store.releaseSource(source.id, lease);
        }
      }
    } finally { this.running = false; }
  }

  start(): void {
    this.stopped = false;
    const run = async () => {
      try { await this.tick(); } catch { /* Retry next pass; no private exception logging. */ }
      if (!this.stopped) this.timer = setTimeout(run, this.intervalMs);
    };
    void run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.running) await new Promise(resolve => setTimeout(resolve, 20));
  }
}
