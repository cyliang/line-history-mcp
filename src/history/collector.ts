import { randomUUID } from 'node:crypto';
import type { HistoryStore } from './store.js';
import { DesktopReaderError, type DesktopReader } from './desktop.js';
import { errorCode } from './config.js';
import { terminalErrors } from './source-failures.js';

/** One ordinary program reconciles all selected history, independent of MCP. */
export class Collector {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private readonly owner = randomUUID();

  constructor(private store: HistoryStore, private reader: Pick<DesktopReader, 'read'>, private intervalMs = 60_000) {}

  async tick({ manual = false } = {}): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const source of this.store.sources()) {
        if (source.state === 'stopped') continue;
        const selected = this.store.adminConversations().filter(c => c.accountId === source.accountId && c.collected && c.nativeChatId);
        if (!selected.length) continue;
        const lease = this.store.claimSource(source.id, this.owner, 300_000, manual);
        if (!lease) continue;
        try {
          const snapshot = await this.reader.read(selected.map(c => c.nativeChatId!));
          this.store.applySnapshot(source.id, snapshot, lease, selected.map(c => c.nativeChatId!));
        } catch (error) {
          const code = errorCode(error);
          this.store.recordSourceFailure(source.id, code, terminalErrors.has(code), lease,
            error instanceof DesktopReaderError ? error.diagnostic : undefined);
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
