export interface ParsedMessage {
  ordinal: number;
  sender: string | null;
  senderId?: string | null;
  timestamp: number | null;
  timeText: string | null;
  timePrecision: "minute" | "millisecond" | "unknown";
  timeZone: string | null;
  contentType: string;
  text: string | null;
  raw: string;
  issues: string[];
  nativeId?: string | null;
}
export interface DesktopSnapshot {
  accountId: string;
  version: string;
  acquiredAt: string;
  checkpoint: string;
  conversations: { nativeChatId: string; name: string | null; messages: ParsedMessage[] }[];
}
export interface Principal { id: string }
export interface SearchOptions {
  conversationId?: string;
  text?: string;
  from?: number;
  to?: number;
  limit?: number;
  cursor?: string;
}
export interface ImportInput {
  bytes: Uint8Array;
  fileName: string;
  hash: string;
  parserVersion: string;
  timeZone: string;
  messages: ParsedMessage[];
  issues: unknown[];
}

export type Snapshot = DesktopSnapshot;
