/** LINE text exports are evidence, not an authoritative replacement for the
 * Desktop database. Keep every occurrence, including unsupported records. */
export const PARSER_VERSION = "line-txt-tab/2";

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

export interface ParsedExport {
  messages: ParsedMessage[];
  issues: string[];
  format: string;
}

type DateParts = { year: number; month: number; day: number; hour: number; minute: number; second?: number };
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DATE_HEADER = /^(\d{4})([/.])(\d{1,2})\2(\d{1,2})(?:\s*[（(][^）)\r\n]+[）)])?\s*$/;
const DATE_LIKE = /^\[?\d{4}[/.年\-]\d{1,2}[/.月\-]\d{1,2}/;
const MESSAGE = /^(\d{1,2}):(\d{2})\t([^\t]+)\t(.*)$/;
const ATTACHMENTS = new Set([
  "[照片]", "[圖片]", "[影片]", "[語音訊息]", "[語音]", "[貼圖]", "[檔案]",
  "[Photo]", "[Video]", "[Voice message]", "[Sticker]", "[File]",
]);

function decode(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("import_file_too_large");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) throw new Error("unsupported_encoding_utf16be");
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : "utf-8";
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error("invalid_text_encoding"); }
  // A BOM-less UTF-16 file or binary input must not silently become an export.
  if (text.includes("\0")) throw new Error("unsupported_text_encoding");
  return text;
}

function utc(parts: DateParts): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second ?? 0, 0);
  return date.getTime();
}

function validCalendar(parts: DateParts): boolean {
  const date = new Date(utc(parts));
  return parts.year >= 1 && parts.month >= 1 && parts.month <= 12 && parts.day >= 1 && parts.day <= 31 &&
    parts.hour >= 0 && parts.hour <= 23 && parts.minute >= 0 && parts.minute <= 59 &&
    date.getUTCFullYear() === parts.year && date.getUTCMonth() + 1 === parts.month &&
    date.getUTCDate() === parts.day;
}

/** Resolve the user-declared IANA zone without accepting Date's silent DST
 * adjustment. Both sides of a transition are tried; ambiguous times stay null. */
function localTimestamp(parts: DateParts, formatter: Intl.DateTimeFormat, offsetCache: Map<string, number[]>): { timestamp: number | null; issue?: string } {
  if (!validCalendar(parts)) return { timestamp: null, issue: "invalid_date_or_time" };
  const target = utc(parts);
  const rendered = (timestamp: number): DateParts => {
    const p = Object.fromEntries(formatter.formatToParts(timestamp).map(part => [part.type, part.value]));
    return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second) };
  };
  const dayKey = `${parts.year}-${parts.month}-${parts.day}`;
  let offsets = offsetCache.get(dayKey);
  if (!offsets) {
    const values = new Set<number>();
    const noon = utc({ ...parts, hour: 12, minute: 0 });
    for (let hours = -48; hours <= 48; hours += 6) {
      const sample = noon + hours * 3_600_000;
      values.add(utc(rendered(sample)) - sample);
    }
    offsets = [...values];
    offsetCache.set(dayKey, offsets);
  }
  const candidates = offsets.map(offset => target - offset).filter(candidate => {
    const value = rendered(candidate);
    return (["year", "month", "day", "hour", "minute"] as const).every(key => value[key] === parts[key]) && value.second === 0;
  });
  if (candidates.length !== 1) return { timestamp: null, issue: candidates.length ? "ambiguous_local_time" : "nonexistent_local_time" };
  return { timestamp: candidates[0] };
}

export function parseExport(bytes: Uint8Array, timeZone: string): ParsedExport {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    formatter.format(0);
  } catch { throw new Error("invalid_time_zone"); }
  const input = decode(bytes);
  const messages: ParsedMessage[] = [];
  const issues: string[] = [];
  let date: { year: number; month: number; day: number; raw: string } | null = null;
  let current: ParsedMessage | null = null;
  let recognized = false;
  let lineNumber = 0;
  const offsetCache = new Map<string, number[]>();

  const finish = () => {
    if (current) {
      if (current.contentType === "text" && current.text !== null && ATTACHMENTS.has(current.text)) current.contentType = "attachment_placeholder";
      messages.push(current);
    }
    current = null;
  };
  const unsupported = (raw: string, text: string, issue: string) => {
    finish();
    current = { ordinal: messages.length, sender: null, timestamp: null, timeText: null,
      timePrecision: "unknown", timeZone, contentType: "unsupported", text, raw, issues: [issue] };
    issues.push(`line_${lineNumber}:${issue}`);
    finish();
  };

  // Match actual source lines, retaining CRLF/CR/LF in raw. A terminal newline
  // does not invent an additional empty continuation line.
  const lines = input.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? [];
  if (lines.at(-1) === "") lines.pop();
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const raw = lines[lineIndex];
    lineNumber++;
    const line = raw.replace(/(?:\r\n|\n|\r)$/, "");
    const header = DATE_HEADER.exec(line);
    if (header) {
      finish();
      date = { year: Number(header[1]), month: Number(header[3]), day: Number(header[4]), raw: line };
      if (!validCalendar({ ...date, hour: 0, minute: 0 })) {
        unsupported(raw, line, "invalid_date_header");
        date = null;
      } else {
        // A date-looking continuation is ambiguous without a following
        // time-record boundary. Preserve it as evidence instead of silently
        // dropping it or changing the date of later messages.
        let next = lineIndex + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next >= lines.length || !/^\d{1,2}:\d{2}\t/.test(lines[next])) {
          unsupported(raw, line, "ambiguous_date_header");
          date = null;
        }
      }
      continue;
    }

    const match = MESSAGE.exec(line);
    if (match) {
      finish();
      recognized = true;
      const recordIssues: string[] = [];
      let timestamp: number | null = null;
      if (date) {
        const resolved = localTimestamp({ ...date, hour: Number(match[1]), minute: Number(match[2]) }, formatter, offsetCache);
        timestamp = resolved.timestamp;
        if (resolved.issue) recordIssues.push(resolved.issue);
      } else recordIssues.push("missing_date_header");
      if (!match[3].trim()) recordIssues.push("missing_sender");
      const originalTime = date ? `${date.raw} ${match[1]}:${match[2]}` : `${match[1]}:${match[2]}`;
      current = { ordinal: messages.length, sender: match[3].trim() ? match[3] : null, timestamp,
        timeText: originalTime, timePrecision: "minute", timeZone, contentType: "text",
        text: match[4], raw, issues: recordIssues };
      for (const issue of recordIssues) issues.push(`line_${lineNumber}:${issue}`);
      continue;
    }

    // These look like records in other export grammars, or tab-separated
    // system notices. Do not fold them into a previous person's message.
    if (DATE_LIKE.test(line) || /^(?:\[?\d{1,2}:\d{2}|(?:上午|下午|AM\b|PM\b))/i.test(line) || line.includes("\t")) {
      unsupported(raw, line, "unsupported_record_format");
      if (DATE_LIKE.test(line)) date = null;
      continue;
    }
    // Known export file preamble is metadata, not a fabricated system message.
    if (!recognized && !date && (/^\[LINE\].*(?:聊天記錄|聊天记录|Chat history)/i.test(line) || /^(?:儲存日期|保存日期|Saved on|Date saved)[:：]/i.test(line) || !line.trim())) {
      continue;
    }
    if (current) {
      current.raw += raw;
      current.text = `${current.text ?? ""}\n${line}`;
    } else if (line.trim()) unsupported(raw, line, "unparsed_line");
  }
  finish();
  if (!recognized) issues.push("no_supported_message_records");
  return { messages, issues, format: recognized ? "line-date-tab-24h" : "unsupported" };
}
