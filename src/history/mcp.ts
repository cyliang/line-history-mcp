import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { HistoryStore } from './store.js';
import { errorCode } from './config.js';

const id = z.string().min(1).max(200);
const page = { limit: z.number().int().min(1).max(100).optional(), cursor: z.string().max(4096).optional() };
const schemas = {
  history_health: z.object(page).strict(),
  history_list_conversations: z.object(page).strict(),
  history_search: z.object({ ...page, conversationId: id.optional(), text: z.string().max(1000).optional(), from: z.number().int().optional(), to: z.number().int().optional() }).strict(),
  history_read: z.object({ messageId: id, before: z.number().int().min(0).max(20).optional(), after: z.number().int().min(0).max(20).optional() }).strict(),
  history_coverage: z.object({ ...page, conversationId: id.optional() }).strict(),
};
const props = {
  limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: { type: 'string', maxLength: 4096 },
  conversationId: { type: 'string', maxLength: 200 }, text: { type: 'string', maxLength: 1000 },
  from: { type: 'integer', description: 'Inclusive Unix milliseconds; unknown-time records require an unfiltered query.' },
  to: { type: 'integer', description: 'Inclusive Unix milliseconds.' },
};
export const HISTORY_TOOLS = [
  { name: 'history_health', description: 'Paged local source health for authorized conversations. Cloud synchronization and history completeness remain unknown.', inputSchema: { type: 'object' as const, properties: { limit: props.limit, cursor: props.cursor }, additionalProperties: false } },
  { name: 'history_list_conversations', description: 'List authorized conversations by stable ID, with bounded pagination. Names are labels.', inputSchema: { type: 'object' as const, properties: { limit: props.limit, cursor: props.cursor }, additionalProperties: false } },
  { name: 'history_search', description: 'Search authorized history by conversation, date and literal text. Preserved ambiguous duplicates, source citations and gaps are included; dates are Unix milliseconds.', inputSchema: { type: 'object' as const, properties: props, additionalProperties: false } },
  { name: 'history_read', description: 'Read one authorized message and up to 20 messages before/after it in the same conversation.', inputSchema: { type: 'object' as const, properties: { messageId: { type: 'string' }, before: { type: 'integer', minimum: 0, maximum: 20 }, after: { type: 'integer', minimum: 0, maximum: 20 } }, required: ['messageId'], additionalProperties: false } },
  { name: 'history_coverage', description: 'Paged counts, observed date ranges and known limitations for authorized conversations. Observed ranges do not establish complete history.', inputSchema: { type: 'object' as const, properties: { conversationId: props.conversationId, limit: props.limit, cursor: props.cursor }, additionalProperties: false } },
].map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }));

/** The token is trusted transport configuration, never a tool argument. */
export function invokeHistoryTool(store: HistoryStore, token: string, name: string, args: unknown): unknown {
  const principal = store.authenticate(token); // Rechecked for every call, including existing sessions.
  switch (name) {
    case 'history_health': return store.health(principal, schemas.history_health.parse(args));
    case 'history_list_conversations': return store.listConversations(principal, schemas.history_list_conversations.parse(args));
    case 'history_search': return store.search(principal, schemas.history_search.parse(args));
    case 'history_read': { const a = schemas.history_read.parse(args); return store.readMessage(principal, a.messageId, a.before, a.after); }
    case 'history_coverage': { const a = schemas.history_coverage.parse(args); return store.coverage(principal, a.conversationId, a); }
    default: throw new Error('UNKNOWN_TOOL');
  }
}

export function createHistoryMcp(store: HistoryStore, token: string): Server {
  store.authenticate(token);
  const server = new Server({ name: 'line-history-mcp', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => { store.authenticate(token); return { tools: HISTORY_TOOLS }; });
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      const result = invokeHistoryTool(store, token, request.params.name, request.params.arguments ?? {});
      const text = JSON.stringify(result);
      if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('RESPONSE_LIMIT_REDUCE_PAGE');
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      const code = error instanceof z.ZodError ? 'INVALID_ARGUMENTS' : errorCode(error);
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: code }) }] };
    }
  });
  return server;
}

export async function serveMcp(store: HistoryStore, token: string): Promise<Server> {
  const server = createHistoryMcp(store, token);
  await server.connect(new StdioServerTransport());
  return server;
}
