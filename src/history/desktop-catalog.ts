import type { DesktopDiscovery, DesktopReader } from './desktop.js';
import type { HistoryStore } from './store.js';

function checkedDiscovery(value: DesktopDiscovery): DesktopDiscovery {
  const validId = (id: unknown): id is string => typeof id === 'string' && !!id.trim() && id.length <= 256;
  if (!value || !validId(value.accountId) || typeof value.version !== 'string' || !value.version ||
      !Array.isArray(value.conversations) || value.conversations.length > 100_000) throw new Error('INVALID_SOURCE_DISCOVERY');
  const ids = new Set<string>();
  for (const chat of value.conversations) {
    if (!chat || !validId(chat.nativeChatId) || ids.has(chat.nativeChatId) ||
        (chat.name !== null && typeof chat.name !== 'string')) throw new Error('INVALID_SOURCE_DISCOVERY');
    ids.add(chat.nativeChatId);
  }
  return value;
}

/** A transient catalog for local management. Viewing it never persists chats.
 * Only an explicit selection creates persistent account/source/chat records.
 * MCP queries do not call this service or share its cached discovery. */
export class DesktopCatalog {
  private cached?: { discovery: DesktopDiscovery; acquiredAt: number };
  private pending?: Promise<DesktopDiscovery>;

  constructor(private store: HistoryStore, private reader: Pick<DesktopReader, 'discover'>,
              private clock: () => number = Date.now, private maxAgeMs = 60_000) {}

  private refresh(): Promise<DesktopDiscovery> {
    if (this.pending) return this.pending;
    this.cached = undefined;
    const request = Promise.resolve().then(() => this.reader.discover()).then(checkedDiscovery).then(discovery => {
      this.cached = { discovery, acquiredAt: this.clock() };
      return discovery;
    });
    this.pending = request;
    void request.finally(() => { if (this.pending === request) this.pending = undefined; }).catch(() => {});
    return request;
  }

  private current(): Promise<DesktopDiscovery> {
    if (this.pending) return this.pending;
    const age = this.cached ? this.clock() - this.cached.acquiredAt : -1;
    if (this.cached && age >= 0 && age < this.maxAgeMs) return Promise.resolve(this.cached.discovery);
    return this.refresh();
  }

  async list() {
    const discovery = await this.refresh();
    const account = this.store.accounts().find(account => account.nativeId === discovery.accountId);
    const saved = new Map(this.store.adminConversations()
      .filter(chat => account && chat.accountId === account.id && chat.nativeChatId)
      .map(chat => [chat.nativeChatId, chat]));
    return { ...discovery, conversations: discovery.conversations.map(chat => ({
      ...chat, conversationId: saved.get(chat.nativeChatId)?.id ?? null,
      collected: saved.get(chat.nativeChatId)?.collected ?? false,
    })) };
  }

  async setCollection(nativeAccountId: string, nativeChatId: string, enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new Error('INVALID_COLLECTION');
    if (!enabled) return this.store.setDesktopCollected(nativeAccountId, nativeChatId, null, false);
    const discovery = await this.current();
    if (discovery.accountId !== nativeAccountId) throw new Error('ACCOUNT_CHANGED');
    const chat = discovery.conversations.find(chat => chat.nativeChatId === nativeChatId);
    if (!chat) throw new Error('CHAT_UNAVAILABLE');
    return this.store.setDesktopCollected(discovery.accountId, chat.nativeChatId, chat.name, true);
  }
}
