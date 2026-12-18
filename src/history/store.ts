import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DesktopSnapshot, ImportInput, ParsedMessage, Principal, SearchOptions } from "./types.js";
import { readFailures, recordFailure } from "./source-failures.js";

export class HistoryError extends Error {
  constructor(public code: string) { super(code.toUpperCase()); this.code = code.toUpperCase(); this.name = "HistoryError"; }
}
type Row = Record<string, any>;
type PageOptions = { limit?: number; cursor?: string };
const TEXT_LIMIT = 16000;
const clipped = (text: string | null, limit = TEXT_LIMIT) => ({ text: text === null ? null : text.slice(0, limit), textTruncated: text !== null && text.length > limit, originalLength: text?.length ?? 0 });
const FIELD_LIMITS = { sender: 512, senderId: 512, nativeId: 512, timeText: 512, timeZone: 200, contentType: 200 };
function publicMessageFields(p: ParsedMessage, nativeId: string | null = p.nativeId ?? null) {
  const original = { sender: p.sender, senderId: p.senderId ?? null, nativeId,
    timeText: p.timeText, timeZone: p.timeZone, contentType: p.contentType };
  const fields: Record<string, string | null> = {}, originalLengths: Record<string, number> = {};
  let metadataTruncated = false;
  for (const key of Object.keys(original) as Array<keyof typeof original>) {
    const value = original[key]; originalLengths[key] = value?.length ?? 0;
    fields[key] = value === null ? null : value.slice(0, FIELD_LIMITS[key]);
    if (value !== null && value.length > FIELD_LIMITS[key]) metadataTruncated = true;
  }
  const issueRows = p.issues.slice(0, 100), issuesTruncated = p.issues.length > 100 || issueRows.some(issue => issue.length > 200);
  return { ...fields, ...clipped(p.text), metadataTruncated: metadataTruncated || issuesTruncated, originalLengths,
    issues: issueRows.map(issue => issue.slice(0, 200)), issuesTruncated, issueCount: p.issues.length,
    issueOriginalLengths: issueRows.map(issue => issue.length) };
}
const now = () => new Date().toISOString();
const digest = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const json = (s: unknown) => JSON.stringify(s);
const parse = <T = any>(s: unknown): T => JSON.parse(String(s));
function fail(code: string): never { throw new HistoryError(code); }
const pageLimit = (value = 50) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) fail("invalid_limit");
  return value;
};
const idRequired = (value: string) => { if (!value || value.length > 256) fail("invalid_id"); };
const PROJECT = `SELECT m.id, m.conversation_id, m.native_id, m.sequence,m.sort_time,
  o.id AS observation_id, o.payload, o.visibility FROM messages m JOIN observations o ON o.id=(
  SELECT x.id FROM observations x WHERE x.message_id=m.id AND x.current=1
  ORDER BY (x.kind='desktop') DESC,x.acquired_at DESC,x.rowid DESC LIMIT 1)`;

const REQUIRED_COLUMNS: Record<string, string[]> = {
  meta: ["key", "value"], accounts: ["id", "label", "native_id"],
  conversations: ["id", "account_id", "name", "native_chat_id", "collected"],
  clients: ["id", "label", "token_hash", "active", "acl_version", "data_version"],
  grants: ["client_id", "conversation_id"], artifacts: ["hash", "bytes"],
  batches: ["id", "conversation_id", "file_name", "hash", "parser_version", "time_zone", "state", "acquired_at", "parsed", "issues", "candidates", "message_count", "range_start", "range_end", "issue_count", "candidate_count"],
  sources: ["id", "account_id", "native_account_id", "state", "last_success", "last_attempt", "error_code", "checkpoint", "lease_token", "lease_until", "last_version"],
  messages: ["sequence", "id", "conversation_id", "native_id", "sort_time"],
  observations: ["id", "message_id", "kind", "reference", "batch_id", "source_id", "version", "acquired_at", "last_seen", "ordinal", "payload", "payload_hash", "current", "visibility", "last_seen_ordinal"],
  candidate_links: ["message_id", "candidate_id", "reason"],
};
const SCHEMA_V1 = `
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,label TEXT NOT NULL,native_id TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),
        name TEXT NOT NULL,native_chat_id TEXT,collected INTEGER NOT NULL DEFAULT 0,UNIQUE(account_id,native_chat_id));
      CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,label TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,
        active INTEGER NOT NULL DEFAULT 1,acl_version INTEGER NOT NULL DEFAULT 0,data_version INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS grants(client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,PRIMARY KEY(client_id,conversation_id));
      CREATE TABLE IF NOT EXISTS artifacts(hash TEXT PRIMARY KEY,bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,hash TEXT NOT NULL REFERENCES artifacts(hash),parser_version TEXT NOT NULL,time_zone TEXT NOT NULL,
        state TEXT NOT NULL,acquired_at TEXT NOT NULL,parsed TEXT NOT NULL,issues TEXT NOT NULL,candidates TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,range_start INTEGER,range_end INTEGER,issue_count INTEGER NOT NULL DEFAULT 0,candidate_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(conversation_id,hash,parser_version,time_zone));
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),native_account_id TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active',last_success TEXT,last_attempt TEXT,error_code TEXT,checkpoint TEXT,lease_token TEXT,lease_until INTEGER,last_version TEXT);
      CREATE TABLE IF NOT EXISTS messages(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        native_id TEXT,sort_time INTEGER,UNIQUE(conversation_id,native_id));
      CREATE INDEX IF NOT EXISTS messages_order ON messages(conversation_id,sort_time);
      CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,reference TEXT NOT NULL,batch_id TEXT REFERENCES batches(id) ON DELETE CASCADE,
        source_id TEXT REFERENCES sources(id),version TEXT NOT NULL,acquired_at TEXT NOT NULL,last_seen TEXT NOT NULL,
        ordinal INTEGER NOT NULL,payload TEXT NOT NULL,payload_hash TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
        visibility TEXT NOT NULL DEFAULT 'visible',last_seen_ordinal INTEGER);
      CREATE INDEX IF NOT EXISTS observation_message ON observations(message_id,current);
      CREATE INDEX IF NOT EXISTS observation_source ON observations(source_id,reference,current);
      CREATE TABLE IF NOT EXISTS candidate_links(message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,reason TEXT NOT NULL,
        PRIMARY KEY(message_id,candidate_id));
      PRAGMA user_version=1;
    `;

/** Trusted service storage. Administrators call mutation methods; MCP adapters
 * authenticate a credential once and pass only the resulting principal to the
 * query methods. The OS user running this service can access this database. */
export class HistoryStore {
  private db: DatabaseSync;
  private cursorKey: Buffer;
  constructor(path: string) {
    if (path !== ":memory:") {
      const dir = dirname(path);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const directory = lstatSync(dir);
      if (directory.isSymbolicLink() || !directory.isDirectory() || (directory.mode & 0o077) !== 0) fail("unsafe_state_directory");
      if (existsSync(path) && lstatSync(path).isSymbolicLink()) fail("unsafe_database_path");
    }
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    try {
      this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;");
      const version = Number(this.get("PRAGMA user_version")!.user_version);
      if (version !== 0 && version !== 1) fail("unsupported_store_schema");
      this.validateSchema(version === 0);
      const journal = String(this.get("PRAGMA journal_mode")!.journal_mode).toLowerCase();
      if (journal !== "wal") this.db.exec("PRAGMA journal_mode=WAL");
      if (version === 0) {
        this.tx(() => {
          // Another initializer may have completed while this connection was
          // waiting for the write lock. Never replace its signing secret.
          const currentVersion = Number(this.get("PRAGMA user_version")!.user_version);
          if (currentVersion === 1) { this.validateSchema(); return; }
          if (currentVersion !== 0) fail("unsupported_store_schema");
          this.validateSchema(true);
          this.db.exec(SCHEMA_V1);
          this.run("INSERT OR IGNORE INTO meta VALUES('cursor_key',?)", randomBytes(32).toString("hex"));
        });
      }
      this.validateSchema();
      const key = this.get("SELECT value FROM meta WHERE key='cursor_key'")?.value;
      if (typeof key !== "string" || !/^[0-9a-f]{64}$/i.test(key)) fail("store_corrupt");
      this.cursorKey = Buffer.from(key, "hex");
    } catch (error) { this.db.close(); throw error; }
  }
  /** Existing v1 stores are inspected without DDL or INSERT OR IGNORE writes.
   * A missing table/column is incompatible data, not an empty store to repair. */
  private validateSchema(partial = false) {
    const tables = new Set(this.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'").map(row => row.name));
    if (partial && [...tables].some(name => !Object.hasOwn(REQUIRED_COLUMNS, name))) fail("unsupported_store_schema");
    for (const [name, expected] of Object.entries(REQUIRED_COLUMNS)) {
      if (!tables.has(name)) { if (partial) continue; fail("unsupported_store_schema"); }
      const columns = new Set(this.all(`PRAGMA table_info("${name}")`).map(row => row.name));
      if (expected.some(column => !columns.has(column))) fail("unsupported_store_schema");
    }
  }

  close() { this.db.close(); }
  backup(destinationPath: string) {
    const path = resolve(destinationPath);
    if (existsSync(path)) fail("backup_destination_exists");
    // VACUUM creates the destination itself. Protect it from its first byte,
    // including while a large backup is still being written.
    const previousMask = process.umask(0o077);
    try { this.db.prepare("VACUUM INTO ?").run(path); chmodSync(path, 0o600); }
    finally { process.umask(previousMask); }
    return { path };
  }
  private get(sql: string, ...args: SQLInputValue[]) { return this.db.prepare(sql).get(...args) as Row | undefined; }
  private all(sql: string, ...args: SQLInputValue[]) { return this.db.prepare(sql).all(...args) as Row[]; }
  private run(sql: string, ...args: SQLInputValue[]) { return this.db.prepare(sql).run(...args); }
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  private changed(conversationIds: string[]) {
    const ids = [...new Set(conversationIds)];
    if (!ids.length) return;
    this.run(`UPDATE clients SET data_version=data_version+1 WHERE id IN
      (SELECT client_id FROM grants WHERE conversation_id IN (${ids.map(() => "?").join(",")}))`, ...ids);
  }
  private revision(client: Row) {
    return createHmac("sha256", this.cursorKey).update(`${client.id}:${client.data_version}`).digest("base64url");
  }
  private conversation(id: string) {
    idRequired(id);
    return this.get("SELECT * FROM conversations WHERE id=?", id) ?? fail("conversation_not_found");
  }
  createAccount(label: string, nativeId?: string) {
    if (!label.trim() || label.length > 200) fail("invalid_label");
    const id = randomUUID(); this.run("INSERT INTO accounts VALUES(?,?,?)", id, label, nativeId ?? null);
    return { id, label, nativeId: nativeId ?? null };
  }
  bindAccount(accountId: string, nativeId: string) { return this.configureSource(accountId, nativeId); }
  linkConversation(id: string, nativeChatId: string) { return this.bindConversation(id, nativeChatId); }
  accounts() { return this.all("SELECT id,label,native_id AS nativeId FROM accounts ORDER BY rowid"); }
  createConversation(accountId: string, name: string, nativeChatId?: string) {
    if (!name.trim() || name.length > 500) fail("invalid_name");
    if (!this.get("SELECT 1 FROM accounts WHERE id=?", accountId)) fail("account_not_found");
    if (nativeChatId) idRequired(nativeChatId);
    const id = randomUUID();
    this.run("INSERT INTO conversations(id,account_id,name,native_chat_id) VALUES(?,?,?,?)", id, accountId, name, nativeChatId ?? null);
    return { id, accountId, name, nativeChatId: nativeChatId ?? null, collected: false };
  }
  /** Explicitly bind a history-only conversation after administrator verifies
   * its identity. Names never grant access or establish this relationship. */
  bindConversation(id: string, nativeChatId: string) {
    idRequired(nativeChatId);
    return this.tx(() => {
      const c = this.conversation(id);
      if (c.native_chat_id && c.native_chat_id !== nativeChatId) fail("conversation_already_bound");
      this.run("UPDATE conversations SET native_chat_id=? WHERE id=?", nativeChatId, id); this.changed([id]);
      return this.adminConversations().find(c => c.id === id)!;
    });
  }
  adminConversations(): Row[] {
    return this.all("SELECT id,account_id AS accountId,name,native_chat_id AS nativeChatId,collected FROM conversations ORDER BY rowid")
      .map(c => ({ ...c, collected: Boolean(c.collected) }));
  }
  setCollected(id: string, enabled: boolean) {
    return this.tx(() => {
      const c = this.conversation(id);
      if (enabled && !c.native_chat_id) fail("native_chat_id_required");
      this.run("UPDATE conversations SET collected=? WHERE id=?", Number(enabled), id); this.changed([id]);
      return this.adminConversations().find(c => c.id === id)!;
    });
  }
  /** The caller verifies enabled selections against trusted Desktop discovery.
   * Persist only the selected stable identity, never the entire chat catalog or
   * a name-based match with a text-import conversation. */
  setDesktopCollected(nativeAccountId: string, nativeChatId: string, name: string | null, enabled: boolean) {
    if (typeof nativeAccountId !== "string" || !nativeAccountId.trim() || nativeAccountId.length > 256 ||
        typeof nativeChatId !== "string" || !nativeChatId.trim() || nativeChatId.length > 256) fail("invalid_id");
    if (typeof enabled !== "boolean") fail("invalid_collection");
    if (name !== null && (typeof name !== "string" || name.length > 500)) fail("invalid_name");
    const displayName = name?.trim() ? name : "未命名對話";
    return this.tx(() => {
      let account = this.get("SELECT id FROM accounts WHERE native_id=?", nativeAccountId);
      if (!account) {
        if (!enabled) return null;
        account = { id: randomUUID() };
        this.run("INSERT INTO accounts(id,label,native_id) VALUES(?,?,?)", account.id, "我的 LINE", nativeAccountId);
      }
      let c = this.get("SELECT * FROM conversations WHERE account_id=? AND native_chat_id=?", account.id, nativeChatId);
      // Disabling remains available when Desktop is unavailable or a source
      // needs repair; it must not create or reconfigure any source metadata.
      if (!enabled && !c) return null;
      if (enabled) {
        const source = this.get("SELECT native_account_id FROM sources WHERE account_id=?", account.id);
        if (source && source.native_account_id !== nativeAccountId) fail("ACCOUNT_CHANGED");
        if (!source) this.run("INSERT INTO sources(id,account_id,native_account_id) VALUES(?,?,?)", randomUUID(), account.id, nativeAccountId);
        if (!c) {
          c = { id: randomUUID(), name: displayName, collected: 0 };
          this.run("INSERT INTO conversations(id,account_id,name,native_chat_id) VALUES(?,?,?,?)", c.id, account.id, displayName, nativeChatId);
        }
      }
      // Repeated clicks/retries preserve query cursors and client revisions.
      if (Boolean(c!.collected) !== enabled) {
        this.run("UPDATE conversations SET collected=? WHERE id=?", Number(enabled), c!.id);
        this.changed([c!.id]);
      }
      return { id: c!.id as string, accountId: account.id as string, name: c!.name as string, nativeChatId, collected: enabled };
    });
  }
  deleteConversation(id: string) {
    this.conversation(id);
    this.tx(() => {
      this.run("UPDATE clients SET acl_version=acl_version+1 WHERE id IN (SELECT client_id FROM grants WHERE conversation_id=?)", id);
      this.run("DELETE FROM conversations WHERE id=?", id);
      this.run("DELETE FROM artifacts WHERE hash NOT IN (SELECT hash FROM batches)");
      // ACL versions above already invalidate affected principals.
    });
    return { deleted: true };
  }
  createClient(label: string) {
    if (!label.trim() || label.length > 200) fail("invalid_label");
    const id = randomUUID(), token = randomBytes(32).toString("base64url");
    this.run("INSERT INTO clients(id,label,token_hash) VALUES(?,?,?)", id, label, digest(token));
    return { id, label, token };
  }
  clients() {
    return this.all("SELECT id,label,active,acl_version AS aclVersion FROM clients ORDER BY rowid").map(c => ({
      ...c, active: Boolean(c.active), conversationIds: this.all("SELECT conversation_id AS id FROM grants WHERE client_id=?", c.id).map(g => g.id),
    }));
  }
  setGrant(clientId: string, conversationId: string, allowed: boolean) {
    return this.tx(() => {
      this.conversation(conversationId);
      if (!this.get("SELECT 1 FROM clients WHERE id=? AND active=1", clientId)) fail("client_not_found");
      if (allowed) this.run("INSERT OR IGNORE INTO grants VALUES(?,?)", clientId, conversationId);
      else this.run("DELETE FROM grants WHERE client_id=? AND conversation_id=?", clientId, conversationId);
      this.run("UPDATE clients SET acl_version=acl_version+1 WHERE id=?", clientId);
      return { clientId, conversationId, allowed };
    });
  }
  revokeClient(id: string) {
    this.run("UPDATE clients SET active=0,acl_version=acl_version+1 WHERE id=?", id);
    return { revoked: true };
  }
  authenticate(token: string): Principal {
    if (typeof token !== "string" || token.length < 20 || token.length > 256) fail("unauthorized");
    const c = this.get("SELECT id FROM clients WHERE token_hash=? AND active=1", digest(token));
    if (!c) fail("unauthorized");
    return { id: c.id };
  }
  private client(principal: Principal) {
    return this.get("SELECT id,acl_version,data_version FROM clients WHERE id=? AND active=1", principal.id) ?? fail("unauthorized");
  }
  private authorized(principal: Principal, conversationId: string) {
    this.client(principal);
    if (!this.get("SELECT 1 FROM grants WHERE client_id=? AND conversation_id=?", principal.id, conversationId)) fail("not_found_or_forbidden");
  }
  private cursor(principal: Principal, scope: unknown, cursor?: string): any {
    const c = this.client(principal), query = digest(json(scope));
    if (!cursor) return { client: c.id, acl: c.acl_version, revision: this.revision(c), query, after: null };
    if (cursor.length > 2048) fail("invalid_cursor");
    const [data, signature, extra] = cursor.split(".");
    if (!data || !signature || extra) fail("invalid_cursor");
    const expected = createHmac("sha256", this.cursorKey).update(data).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) fail("invalid_cursor");
    let value: Row;
    try { value = parse(Buffer.from(data, "base64url").toString()); } catch { return fail("invalid_cursor"); }
    if (value.client !== c.id || value.acl !== c.acl_version || value.revision !== this.revision(c) || value.query !== query) fail("stale_cursor");
    return value;
  }
  private encodeCursor(value: unknown) {
    const data = Buffer.from(json(value)).toString("base64url");
    return `${data}.${createHmac("sha256", this.cursorKey).update(data).digest("base64url")}`;
  }
  listConversations(principal: Principal, options: { limit?: number; cursor?: string } = {}) {
    const limit = pageLimit(options.limit), cursor = this.cursor(principal, { kind: "conversations", limit }, options.cursor);
    const rows = this.all(`SELECT c.id,c.name,c.collected,c.native_chat_id AS nativeChatId FROM conversations c
      JOIN grants g ON g.conversation_id=c.id WHERE g.client_id=? AND c.id>? ORDER BY c.id LIMIT ?`, principal.id, cursor.after ?? "", limit + 1);
    const more = rows.length > limit; const items: Row[] = rows.slice(0, limit).map(c => ({ ...c, collected: Boolean(c.collected) }));
    return { items, nextCursor: more ? this.encodeCursor({ ...cursor, after: items.at(-1)!.id }) : null };
  }
  private queryRows(principal: Principal, options: SearchOptions = {}) {
    this.client(principal);
    if (options.conversationId) this.authorized(principal, options.conversationId);
    if (options.text !== undefined && (typeof options.text !== "string" || options.text.length > 1000)) fail("invalid_search");
    if ([options.from, options.to].some(v => v !== undefined && !Number.isSafeInteger(v))) fail("invalid_date");
    if (options.from !== undefined && options.to !== undefined && options.from > options.to) fail("invalid_date");
    const where = ["EXISTS(SELECT 1 FROM grants g WHERE g.client_id=? AND g.conversation_id=m.conversation_id)"];
    const args: SQLInputValue[] = [principal.id];
    if (options.conversationId) { where.push("m.conversation_id=?"); args.push(options.conversationId); }
    if (options.text !== undefined) { where.push("instr(lower(COALESCE(json_extract(o.payload,'$.text'),'')),lower(?))>0"); args.push(options.text); }
    if (options.from !== undefined) { where.push("m.sort_time>=?"); args.push(options.from); }
    if (options.to !== undefined) { where.push("m.sort_time<=?"); args.push(options.to); }
    return { where, args };
  }
  search(principal: Principal, options: SearchOptions = {}) {
    const { where, args } = this.queryRows(principal, options), limit = pageLimit(options.limit);
    const scope = { kind: "messages", ordering: "nullable-sequence-v2", conversationId: options.conversationId ?? null, text: options.text ?? null,
      from: options.from ?? null, to: options.to ?? null, limit };
    const cursor = this.cursor(principal, scope, options.cursor);
    const select = (extra: string, values: SQLInputValue[], count: number) => this.all(`${PROJECT} WHERE ${[...where, ...(extra ? [extra] : [])].join(" AND ")}
      ORDER BY m.sort_time,m.sequence LIMIT ?`, ...args, ...values, count);
    let rows: Row[];
    if (!cursor.after) rows = select("", [], limit + 1);
    else if (cursor.after.time === null) {
      // SQLite sorts null timestamps first. Read their remaining insertion
      // order, then continue into dated records, without a sorting expression
      // that defeats the conversation/time index.
      rows = select("m.sort_time IS NULL AND m.sequence>?", [cursor.after.sequence], limit + 1);
      if (rows.length < limit + 1) rows.push(...select("m.sort_time IS NOT NULL", [], limit + 1 - rows.length));
    } else rows = select("(m.sort_time,m.sequence)>(?,?)", [cursor.after.time, cursor.after.sequence], limit + 1);
    const more = rows.length > limit, items = rows.slice(0, limit).map(r => this.message(r));
    const last = rows[Math.min(rows.length, limit) - 1];
    return { items, nextCursor: more ? this.encodeCursor({ ...cursor, after: { time: last.sort_time, sequence: last.sequence } }) : null,
      knownMissing: ["Complete conversation coverage and LINE cloud synchronization are unknown.", "Ambiguous overlapping-source duplicates are preserved separately.",
        ...(options.from !== undefined || options.to !== undefined ? ["Date filters exclude records whose timestamp is unknown."] : [])] };
  }
  private message(row: Row) {
    const p = parse<ParsedMessage>(row.payload);
    const sourceRows = this.all(`SELECT kind,reference,batch_id AS batchId,source_id AS sourceId,version,acquired_at AS acquiredAt,last_seen AS lastSeen,
      ordinal,COALESCE(last_seen_ordinal,ordinal) AS lastSeenOrdinal,visibility,current FROM observations WHERE message_id=?
      ORDER BY current DESC,acquired_at DESC,rowid DESC LIMIT 21`, row.id);
    const sources = sourceRows.slice(0, 20).map(s => ({ ...s, current: Boolean(s.current),
      reference: String(s.reference).slice(0, 512), version: String(s.version).slice(0, 200),
      metadataTruncated: String(s.reference).length > 512 || String(s.version).length > 200,
      originalLengths: { reference: String(s.reference).length, version: String(s.version).length } }));
    const candidates = this.all("SELECT candidate_id AS messageId,reason FROM candidate_links WHERE message_id=? ORDER BY rowid LIMIT 21", row.id);
    return { id: row.id, conversationId: row.conversation_id, timestamp: p.timestamp, timePrecision: p.timePrecision,
      ...publicMessageFields(p, row.native_id), visibility: row.visibility,
      citation: `line-history://message/${row.id}`, sources, sourcesTruncated: sourceRows.length > 20,
      duplicateCandidates: candidates.slice(0, 20), duplicateCandidatesTruncated: candidates.length > 20 };
  }
  readMessage(principal: Principal, id: string, before = 0, after = 0) {
    this.client(principal);
    if (![before, after].every(v => Number.isInteger(v) && v >= 0 && v <= 20)) fail("invalid_context_limit");
    const row = this.get(`${PROJECT} WHERE m.id=? AND EXISTS(SELECT 1 FROM grants g WHERE g.client_id=? AND g.conversation_id=m.conversation_id)`, id, principal.id);
    if (!row) fail("not_found_or_forbidden");
    const time = row.sort_time;
    const select = (extra: string, values: SQLInputValue[], count: number, descending = false) => this.all(`${PROJECT}
      WHERE m.conversation_id=? AND ${extra} ORDER BY m.sort_time ${descending ? "DESC" : "ASC"},m.sequence ${descending ? "DESC" : "ASC"} LIMIT ?`,
      row.conversation_id, ...values, count);
    let previous: Row[], next: Row[];
    if (time === null) {
      previous = select("m.sort_time IS NULL AND m.sequence<?", [row.sequence], before, true);
      next = select("m.sort_time IS NULL AND m.sequence>?", [row.sequence], after);
      if (next.length < after) next.push(...select("m.sort_time IS NOT NULL", [], after - next.length));
    } else {
      previous = select("(m.sort_time,m.sequence)<(?,?)", [time, row.sequence], before, true);
      if (previous.length < before) previous.push(...select("m.sort_time IS NULL", [], before - previous.length, true));
      next = select("(m.sort_time,m.sequence)>(?,?)", [time, row.sequence], after);
    }
    previous.reverse();
    return { message: this.message(row), before: previous.map(r => this.message(r)), after: next.map(r => this.message(r)),
      knownMissing: ["Context contains only locally collected and imported records; completeness is unknown."] };
  }
  coverage(principal: Principal, conversationId?: string, options: PageOptions = {}) {
    this.client(principal); if (conversationId) this.authorized(principal, conversationId);
    const limit = pageLimit(options.limit), cursor = this.cursor(principal, { kind: "coverage", conversationId: conversationId ?? null, limit }, options.cursor);
    const rows = this.all(`SELECT c.id,c.name,c.collected FROM conversations c JOIN grants g ON g.conversation_id=c.id
      WHERE g.client_id=? AND c.id>? ${conversationId ? "AND c.id=?" : ""} ORDER BY c.id LIMIT ?`,
      principal.id, cursor.after ?? "", ...(conversationId ? [conversationId] : []), limit + 1);
    const more = rows.length > limit;
    return { conversations: rows.slice(0, limit).map(c => {
      const counts = this.get("SELECT count(*) AS count,min(sort_time) AS oldest,max(sort_time) AS newest FROM messages WHERE conversation_id=?", c.id)!;
      const invisible = this.get("SELECT count(DISTINCT m.id) AS count FROM messages m JOIN observations o ON o.message_id=m.id WHERE m.conversation_id=? AND o.current=1 AND o.visibility='not_visible'", c.id)!.count;
      return { id: c.id, name: c.name, collected: Boolean(c.collected), ...counts, currentlyNotVisibleInDesktop: invisible,
        knownMissing: ["LINE cloud synchronization is not observed.", "Complete conversation coverage is unknown.", "Attachments are descriptions only; bytes are unavailable.", "Counts may include unresolved overlapping-source duplicates."],
        sources: this.all("SELECT DISTINCT o.kind FROM observations o JOIN messages m ON m.id=o.message_id WHERE m.conversation_id=?", c.id).map(s => s.kind) };
    }), nextCursor: more ? this.encodeCursor({ ...cursor, after: rows[limit - 1].id }) : null };
  }
  adminCoverage() {
    return { conversations: this.adminConversations().map(c => {
      const stats = this.get(`SELECT count(*) AS count,min(m.sort_time) AS oldest,max(m.sort_time) AS newest,
        SUM(CASE WHEN json_extract(o.payload,'$.contentType')='unsupported' THEN 1 ELSE 0 END) AS unsupported,
        SUM(CASE WHEN m.sort_time IS NULL THEN 1 ELSE 0 END) AS unknownTime
        FROM messages m JOIN observations o ON o.id=(SELECT x.id FROM observations x WHERE x.message_id=m.id AND x.current=1
          ORDER BY (x.kind='desktop') DESC,x.acquired_at DESC,x.rowid DESC LIMIT 1) WHERE m.conversation_id=?`, c.id)!;
      const invisible = this.get(`SELECT count(DISTINCT m.id) AS count FROM messages m JOIN observations o ON o.message_id=m.id
        WHERE m.conversation_id=? AND o.current=1 AND o.visibility='not_visible'`, c.id)!.count;
      return { id: c.id, name: c.name, ...stats, unsupported: stats.unsupported ?? 0, unknownTime: stats.unknownTime ?? 0,
        currentlyNotVisibleInDesktop: invisible,
        knownMissing: ["LINE cloud synchronization is not observed.", "Complete conversation coverage is unknown.", "Attachment bytes are unavailable."] };
    }) };
  }
  health(principal: Principal, options: PageOptions = {}) {
    const limit = pageLimit(options.limit), cursor = this.cursor(principal, { kind: "health", limit }, options.cursor);
    const rows = this.all(`SELECT DISTINCT s.id,s.state,s.last_success AS lastSuccess,s.last_attempt AS lastAttempt,s.error_code AS errorCode,s.last_version AS lastVersion
      FROM sources s JOIN conversations c ON c.account_id=s.account_id JOIN grants g ON g.conversation_id=c.id
      WHERE g.client_id=? AND s.id>? ORDER BY s.id LIMIT ?`, principal.id, cursor.after ?? "", limit + 1);
    return { sources: rows.slice(0, limit), nextCursor: rows.length > limit ? this.encodeCursor({ ...cursor, after: rows[limit - 1].id }) : null,
      cloudSync: "unknown", completeness: "unknown" };
  }
  private validateMessage(p: ParsedMessage) {
    if (!p || !Number.isSafeInteger(p.ordinal) || p.ordinal < 0 || !Array.isArray(p.issues) || p.issues.some(i => typeof i !== "string") ||
      typeof p.raw !== "string" || typeof p.contentType !== "string" ||
      (p.text !== null && typeof p.text !== "string") || (p.sender !== null && typeof p.sender !== "string") ||
      (p.senderId !== undefined && p.senderId !== null && typeof p.senderId !== "string") ||
      (p.timeText !== null && typeof p.timeText !== "string") || (p.timeZone !== null && typeof p.timeZone !== "string") ||
      (p.nativeId !== undefined && p.nativeId !== null && typeof p.nativeId !== "string") ||
      (p.timestamp !== null && !Number.isSafeInteger(p.timestamp)) ||
      !["minute", "millisecond", "unknown"].includes(p.timePrecision)) fail("invalid_message");
  }
  private candidates(conversationId: string, messages: ParsedMessage[]) {
    // These are suggestions, never deletion/merge decisions. Include adjacent
    // records so identical text/time by itself cannot silently collapse data.
    const existing = this.all(`${PROJECT} WHERE m.conversation_id=? ORDER BY m.sort_time,m.sequence`, conversationId);
    const out: Row[] = [], index = new Map<string, number[]>();
    const key = (p: ParsedMessage) => json([p.sender, p.timestamp === null ? null : Math.floor(p.timestamp / 60000), p.text]);
    for (let j = 0; j < existing.length; j++) {
      const p = parse<ParsedMessage>(existing[j].payload), k = key(p);
      const entries = index.get(k) ?? []; entries.push(j); index.set(k, entries);
    }
    for (let i = 0; i < messages.length; i++) {
      const p = messages[i]; if (p.timestamp === null || p.text === null) continue;
      for (const j of index.get(key(p)) ?? []) {
        const context = (a?: ParsedMessage, b?: Row) => Boolean(a && b && a.text === parse<ParsedMessage>(b.payload).text && a.sender === parse<ParsedMessage>(b.payload).sender);
        out.push({ ordinal: p.ordinal, messageId: existing[j].id, reason: "same_sender_minute_text_ambiguous",
          previousContextMatches: context(messages[i - 1], existing[j - 1]), nextContextMatches: context(messages[i + 1], existing[j + 1]),
          action: "retained_separately" });
        if (out.length >= 1000) return out;
      }
    }
    return out;
  }
  previewImport(conversationId: string, input: ImportInput) {
    if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > 20 * 1024 * 1024 ||
      digest(input.bytes) !== input.hash || !input.parserVersion || !input.timeZone ||
      !Array.isArray(input.messages) || !Array.isArray(input.issues)) fail("invalid_import");
    const ordinals = new Set<number>();
    for (const p of input.messages) { this.validateMessage(p); if (ordinals.has(p.ordinal)) fail("duplicate_ordinal"); ordinals.add(p.ordinal); }
    return this.tx(() => {
      this.conversation(conversationId);
      const existing = this.get("SELECT id,state FROM batches WHERE conversation_id=? AND hash=? AND parser_version=? AND time_zone=?", conversationId, input.hash, input.parserVersion, input.timeZone);
      if (existing && existing.state !== "withdrawn") return this.batch(existing.id);
      const candidates = this.candidates(conversationId, input.messages), id = existing?.id ?? randomUUID();
      const issues = [...input.issues];
      if (candidates.length >= 1000) issues.push({ code: "DUPLICATE_CANDIDATES_CAPPED", message: "Preview shows at most 1000 duplicate candidates; every incoming message is retained." });
      let start: number | null = null, end: number | null = null;
      for (const p of input.messages) if (p.timestamp !== null) { start = start === null ? p.timestamp : Math.min(start, p.timestamp); end = end === null ? p.timestamp : Math.max(end, p.timestamp); }
      this.run("INSERT OR IGNORE INTO artifacts VALUES(?,?)", input.hash, input.bytes);
      if (existing) this.run("UPDATE batches SET state='preview',parsed=?,issues=?,candidates=?,acquired_at=? WHERE id=?", json(input.messages), json(issues), json(candidates), now(), id);
      else this.run(`INSERT INTO batches(id,conversation_id,file_name,hash,parser_version,time_zone,state,acquired_at,parsed,issues,candidates)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`, id, conversationId, input.fileName.slice(0, 500), input.hash,
        input.parserVersion, input.timeZone, "preview", now(), json(input.messages), json(issues), json(candidates));
      this.run("UPDATE batches SET message_count=?,range_start=?,range_end=?,issue_count=?,candidate_count=? WHERE id=?", input.messages.length, start, end, issues.length, candidates.length, id);
      return this.batch(id);
    });
  }
  private batchSummary(b: Row) {
    return { id: b.id, conversationId: b.conversation_id, fileName: b.file_name, hash: b.hash,
      parserVersion: b.parser_version, timeZone: b.time_zone, state: b.state, acquiredAt: b.acquired_at,
      count: b.message_count, range: { from: b.range_start, to: b.range_end }, issueCount: b.issue_count, candidateCount: b.candidate_count };
  }
  private batch(id: string) {
    const b = this.get("SELECT * FROM batches WHERE id=?", id) ?? fail("batch_not_found");
    const messages = parse<ParsedMessage[]>(b.parsed), issues = parse<any[]>(b.issues);
    return { ...this.batchSummary(b),
      sample: messages.slice(0, 5).map(p => ({ ordinal: p.ordinal, timestamp: p.timestamp, timePrecision: p.timePrecision, ...publicMessageFields(p) })),
      issues: issues.slice(0, 200), issuesTruncated: issues.length > 200, duplicateCandidates: parse(b.candidates) };
  }
  adminBatch(id: string) { return this.batch(id); }
  batches(options: { summary?: boolean } = {}) {
    if (options.summary) return this.all(`SELECT id,conversation_id,file_name,hash,parser_version,time_zone,state,acquired_at,
      message_count,range_start,range_end,issue_count,candidate_count FROM batches ORDER BY rowid DESC`).map(b => this.batchSummary(b));
    return this.all("SELECT id FROM batches ORDER BY rowid DESC").map(b => this.batch(b.id));
  }
  originalFile(batchId: string) {
    const b = this.get("SELECT b.file_name,a.bytes FROM batches b JOIN artifacts a ON a.hash=b.hash WHERE b.id=?", batchId) ?? fail("batch_not_found");
    return { fileName: b.file_name as string, bytes: b.bytes as Uint8Array };
  }
  private refreshProjection(messageId: string) {
    this.run(`UPDATE messages SET sort_time=(SELECT json_extract(o.payload,'$.timestamp') FROM observations o
      WHERE o.message_id=messages.id AND o.current=1 ORDER BY (o.kind='desktop') DESC,o.acquired_at DESC,o.rowid DESC LIMIT 1) WHERE id=?`, messageId);
  }
  private insertObservation(messageId: string, p: ParsedMessage, details: { kind: string; reference: string; batchId?: string; sourceId?: string; version: string; acquiredAt: string }) {
    this.run(`INSERT INTO observations(id,message_id,kind,reference,batch_id,source_id,version,acquired_at,last_seen,ordinal,payload,payload_hash)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, randomUUID(), messageId, details.kind, details.reference, details.batchId ?? null, details.sourceId ?? null,
      details.version, details.acquiredAt, details.acquiredAt, p.ordinal, json(p), digest(json(details.kind === "desktop" ? { ...p, ordinal: undefined } : p)));
    this.refreshProjection(messageId);
  }
  confirmImport(id: string) {
    return this.tx(() => {
      const b = this.get("SELECT * FROM batches WHERE id=?", id) ?? fail("batch_not_found");
      if (b.state === "confirmed") return this.batch(id);
      if (b.state !== "preview") fail("batch_not_previewed");
      const parsed = parse<ParsedMessage[]>(b.parsed);
      if (!parsed.length) fail("empty_import");
      const links = parse<Row[]>(b.candidates);
      for (const p of parsed) {
        let m = p.nativeId ? this.get("SELECT id FROM messages WHERE conversation_id=? AND native_id=?", b.conversation_id, p.nativeId) : undefined;
        if (!m) { m = { id: randomUUID() }; this.run("INSERT INTO messages(id,conversation_id,native_id,sort_time) VALUES(?,?,?,?)", m.id, b.conversation_id, p.nativeId ?? null, p.timestamp); }
        this.insertObservation(m.id, p, { kind: "text", reference: `import:${id}:message:${p.ordinal}`, batchId: id, version: b.parser_version, acquiredAt: b.acquired_at });
        for (const link of links.filter(l => l.ordinal === p.ordinal)) {
          if (link.messageId !== m.id && this.get("SELECT 1 FROM messages WHERE id=? AND conversation_id=?", link.messageId, b.conversation_id)) {
            this.run("INSERT OR IGNORE INTO candidate_links VALUES(?,?,?)", m.id, link.messageId, link.reason);
            this.run("INSERT OR IGNORE INTO candidate_links VALUES(?,?,?)", link.messageId, m.id, link.reason);
          }
        }
      }
      this.run("UPDATE batches SET state='confirmed' WHERE id=?", id); this.changed([b.conversation_id]);
      return this.batch(id);
    });
  }
  private removeBatchSupport(id: string) {
    const affected = this.all("SELECT DISTINCT message_id FROM observations WHERE batch_id=?", id);
    this.run("DELETE FROM observations WHERE batch_id=?", id);
    for (const row of affected) this.refreshProjection(row.message_id);
    this.run("DELETE FROM messages WHERE NOT EXISTS(SELECT 1 FROM observations o WHERE o.message_id=messages.id)");
  }
  withdrawImport(id: string) {
    return this.tx(() => {
      const b = this.get("SELECT state,conversation_id FROM batches WHERE id=?", id) ?? fail("batch_not_found");
      if (b.state === "withdrawn") return this.batch(id);
      this.removeBatchSupport(id);
      this.run("UPDATE batches SET state='withdrawn' WHERE id=?", id); this.changed([b.conversation_id]);
      return this.batch(id);
    });
  }
  deleteBatch(id: string) {
    return this.tx(() => {
      const b = this.get("SELECT conversation_id FROM batches WHERE id=?", id) ?? fail("batch_not_found");
      this.removeBatchSupport(id);
      this.run("DELETE FROM batches WHERE id=?", id);
      this.run("DELETE FROM artifacts WHERE hash NOT IN (SELECT hash FROM batches)");
      this.changed([b.conversation_id]);
      return { deleted: true };
    });
  }
  sources(): Row[] {
    return this.all(`SELECT s.id,s.account_id AS accountId,s.native_account_id AS nativeAccountId,s.state,s.last_success AS lastSuccess,
      s.last_attempt AS lastAttempt,s.error_code AS errorCode,s.checkpoint,s.last_version AS lastVersion,m.value AS history
      FROM sources s LEFT JOIN meta m ON m.key='source_failures:'||s.id ORDER BY s.rowid`).map(({ history, ...s }) => {
        const failures = readFailures(history);
        const nextRetryAt = s.state === "retry" && failures[0]?.at === s.lastAttempt ? failures[0]?.retryAt : null;
        return { ...s, failures, nextRetryAt };
      });
  }
  private sourceFailures(sourceId: string) {
    return readFailures(this.get("SELECT value FROM meta WHERE key=?", "source_failures:" + sourceId)?.value);
  }
  configureSource(accountId: string, nativeAccountId: string) {
    idRequired(nativeAccountId);
    return this.tx(() => {
      const a = this.get("SELECT * FROM accounts WHERE id=?", accountId) ?? fail("account_not_found");
      if (a.native_id && a.native_id !== nativeAccountId) fail("ACCOUNT_CHANGED");
      const existing = this.get("SELECT * FROM sources WHERE account_id=?", accountId);
      if (existing && existing.native_account_id !== nativeAccountId) fail("ACCOUNT_CHANGED");
      this.run("UPDATE accounts SET native_id=? WHERE id=?", nativeAccountId, accountId);
      if (!existing) this.run("INSERT INTO sources(id,account_id,native_account_id) VALUES(?,?,?)", randomUUID(), accountId, nativeAccountId);
      return this.sources().find(s => s.accountId === accountId)!;
    });
  }
  claimSource(sourceId: string, owner: string, ttlMs = 300000, manual = false) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 3600000 || !owner) fail("invalid_lease");
    const token = randomUUID();
    return this.tx(() => {
      const source = this.get("SELECT state,lease_until,last_attempt FROM sources WHERE id=?", sourceId) ?? fail("source_not_found");
      if (source.state === "stopped" || Number(source.lease_until ?? 0) > Date.now()) return null;
      // Check under the lease transaction so a second worker cannot use stale
      // scheduling information after the first worker fails and releases.
      if (!manual && source.state === "retry") {
        const last = this.sourceFailures(sourceId)[0];
        if (last?.retryAt && last.at === source.last_attempt && Date.parse(last.retryAt) > Date.now()) return null;
      }
      this.run("UPDATE sources SET lease_token=?,lease_until=? WHERE id=?", token, Date.now() + ttlMs, sourceId);
      return token;
    });
  }
  releaseSource(sourceId: string, leaseToken: string) {
    this.run("UPDATE sources SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?", sourceId, leaseToken);
  }
  private checkLease(source: Row, leaseToken?: string) {
    if (source.lease_token && (source.lease_token !== leaseToken || Number(source.lease_until) <= Date.now())) fail("source_lease_lost");
    if (leaseToken && source.lease_token !== leaseToken) fail("source_lease_lost");
  }
  resumeSource(sourceId: string) {
    if (!this.get("SELECT 1 FROM sources WHERE id=?", sourceId)) fail("source_not_found");
    this.run("UPDATE sources SET state='active',error_code=NULL WHERE id=?", sourceId);
    return this.sources().find(s => s.id === sourceId)!;
  }
  recordSourceFailure(sourceId: string, code: string, stopped: boolean, leaseToken?: string, diagnostic?: unknown) {
    // Codes are a fixed diagnostic category; never persist paths, key material,
    // raw stderr or source message contents in general diagnostics.
    if (!/^[A-Z][A-Z0-9_]{0,79}$/.test(code)) fail("invalid_error_code");
    this.tx(() => {
      const source = this.get("SELECT * FROM sources WHERE id=?", sourceId) ?? fail("source_not_found");
      this.checkLease(source, leaseToken);
      if (source.state === "stopped" && !stopped) fail("source_stopped");
      const previous = this.sourceFailures(sourceId);
      const continuing = source.state === "retry" && previous[0]?.at === source.last_attempt;
      const failures = recordFailure(previous, code, continuing, stopped, diagnostic);
      this.run("UPDATE sources SET state=?,last_attempt=?,error_code=? WHERE id=?", stopped ? "stopped" : "retry", failures[0].at, failures[0].code, sourceId);
      // Optional v1 metadata. A successful snapshot resets the active retry
      // via sources.state, without destroying the bounded diagnostic history.
      this.run("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        "source_failures:" + sourceId, json(failures));
    });
    return this.sources().find(s => s.id === sourceId) ?? fail("source_not_found");
  }
  applySnapshot(sourceId: string, snapshot: DesktopSnapshot, leaseToken?: string, requestedChatIds?: string[]) {
    const source = this.get("SELECT * FROM sources WHERE id=?", sourceId) ?? fail("source_not_found");
    this.checkLease(source, leaseToken);
    if (source.state === "stopped") fail("source_stopped");
    if (source.native_account_id !== snapshot.accountId) fail("ACCOUNT_CHANGED");
    if (!snapshot.version || !snapshot.checkpoint || !Number.isFinite(Date.parse(snapshot.acquiredAt)) || !Array.isArray(snapshot.conversations)) fail("invalid_snapshot");
    // A collector must validate against the IDs it actually asked the reader
    // for. Current selections can change while that asynchronous read runs.
    const expected = requestedChatIds ?? this.all("SELECT native_chat_id FROM conversations WHERE account_id=? AND collected=1", source.account_id).map(c => c.native_chat_id);
    if (!Array.isArray(expected) || expected.some(id => typeof id !== "string" || !id.trim() || id.length > 256) ||
        new Set(expected).size !== expected.length) fail("invalid_snapshot");
    const requested = new Set<string>(expected);
    const seenChats = new Set<string>();
    for (const chat of snapshot.conversations) {
      if (seenChats.has(chat.nativeChatId)) fail("duplicate_snapshot_chat"); seenChats.add(chat.nativeChatId);
      if (!requested.has(chat.nativeChatId)) fail("invalid_snapshot");
      const nativeIds = new Set<string>();
      for (const p of chat.messages) {
        this.validateMessage(p); if (!p.nativeId || nativeIds.has(p.nativeId)) fail("invalid_native_message_id"); nativeIds.add(p.nativeId);
      }
    }
    // A missing requested chat must be diagnosed by the reader, never treated
    // as a successful partial refresh. Otherwise stale records look current.
    if (expected.some(id => !seenChats.has(id))) fail("incomplete_snapshot");
    this.tx(() => {
      const currentSource = this.get("SELECT * FROM sources WHERE id=?", sourceId) ?? fail("source_not_found");
      this.checkLease(currentSource, leaseToken);
      if (currentSource.state === "stopped") fail("source_stopped");
      if (currentSource.native_account_id !== snapshot.accountId) fail("ACCOUNT_CHANGED");
      const selectedNow = this.all("SELECT native_chat_id FROM conversations WHERE account_id=? AND collected=1", currentSource.account_id);
      if (selectedNow.length !== requested.size || selectedNow.some(c => !requested.has(c.native_chat_id))) fail("collection_changed");
      const affected: string[] = [];
      for (const chat of snapshot.conversations) {
        const c = this.get("SELECT id FROM conversations WHERE account_id=? AND native_chat_id=? AND collected=1", currentSource.account_id, chat.nativeChatId)
          ?? fail("conversation_not_collected");
        const previouslyVisible = new Set(this.all(`SELECT reference FROM observations WHERE source_id=? AND current=1 AND visibility='visible'
          AND message_id IN (SELECT id FROM messages WHERE conversation_id=?)`, sourceId, c.id).map(o => o.reference));
        let substantiveChange = false, stillVisible = 0;
        this.run(`UPDATE observations SET visibility='not_visible' WHERE source_id=? AND current=1 AND message_id IN
          (SELECT id FROM messages WHERE conversation_id=?)`, sourceId, c.id);
        for (const p of chat.messages) {
          let m = this.get("SELECT id FROM messages WHERE conversation_id=? AND native_id=?", c.id, p.nativeId!);
          if (!m) { m = { id: randomUUID() }; this.run("INSERT INTO messages(id,conversation_id,native_id,sort_time) VALUES(?,?,?,?)", m.id, c.id, p.nativeId!, p.timestamp); }
          const reference = `desktop:${chat.nativeChatId}:${p.nativeId}`;
          const hash = digest(json({ ...p, ordinal: undefined })), old = this.get("SELECT id,payload_hash FROM observations WHERE source_id=? AND reference=? AND current=1", sourceId, reference);
          if (previouslyVisible.has(reference)) stillVisible++;
          else substantiveChange = true;
          if (old?.payload_hash === hash) this.run("UPDATE observations SET last_seen=?,last_seen_ordinal=?,visibility='visible' WHERE id=?", snapshot.acquiredAt, p.ordinal, old.id);
          else {
            substantiveChange = true;
            this.run("UPDATE observations SET current=0 WHERE source_id=? AND reference=?", sourceId, reference);
            this.insertObservation(m.id, p, { kind: "desktop", reference, sourceId, version: snapshot.version, acquiredAt: snapshot.acquiredAt });
            this.run("UPDATE messages SET sort_time=? WHERE id=?", p.timestamp, m.id);
          }
        }
        if (substantiveChange || stillVisible !== previouslyVisible.size) affected.push(c.id);
      }
      this.run("UPDATE sources SET state='active',last_success=?,last_attempt=?,error_code=NULL,checkpoint=?,last_version=? WHERE id=?", snapshot.acquiredAt, now(), snapshot.checkpoint, snapshot.version, sourceId);
      this.changed(affected);
    });
    return this.sources().find(s => s.id === sourceId)!;
  }
}

export { HistoryError as StoreError };
