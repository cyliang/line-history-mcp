import { z } from 'zod';

// Store only fixed categories, even if a reader throws a message that looks like a code.
export const terminalErrors = new Set([
  'ACCOUNT_CHANGED', 'KEY_UNAVAILABLE', 'DECRYPT_FAILED', 'SCHEMA_UNSUPPORTED', 'SOURCE_UNAVAILABLE',
  'SOURCE_DIRECTORY_MISSING', 'SOURCE_ACCESS_DENIED', 'SOURCE_DATABASE_MISSING', 'SOURCE_AMBIGUOUS',
  'HELPER_UPGRADE_REQUIRED', 'SNAPSHOT_UNVERIFIED', 'SNAPSHOT_INVALID', 'SNAPSHOT_TOO_LARGE',
  'ACCOUNT_UNAVAILABLE', 'CHAT_UNAVAILABLE', 'READER_UNAVAILABLE', 'INVALID_SNAPSHOT', 'INVALID_MESSAGE',
  'INVALID_NATIVE_MESSAGE_ID', 'DUPLICATE_SNAPSHOT_CHAT', 'INCOMPLETE_SNAPSHOT',
]);
const backoffErrors = new Set(['HELPER_LAUNCH_FAILED', 'HELPER_TIMEOUT']);
const backoffMinutes = [1, 2, 4, 8, 15];
const historyLimit = 10;
const retryErrors = new Set([...backoffErrors, 'SNAPSHOT_BUSY', 'READER_FAILED', 'COLLECTION_CHANGED',
  'INVALID_SELECTION', 'CONVERSATION_NOT_COLLECTED', 'ERR_SQLITE_ERROR', 'OPERATION_FAILED']);

function sourceErrorCode(code: string) {
  return terminalErrors.has(code) || retryErrors.has(code) ? code : 'OPERATION_FAILED';
}

const diagnostic = z.object({
  stage: z.enum(['spawn', 'open', 'result', 'helper', 'reader']),
  exitCode: z.int32().optional(),
  errno: z.int32().optional(),
  domain: z.enum(['NSOSStatusErrorDomain', 'NSPOSIXErrorDomain', 'NSCocoaErrorDomain',
    'RBSRequestErrorDomain', 'FBSOpenApplicationServiceErrorDomain']).optional(),
  domainCode: z.int32().optional(),
});
export function safeDiagnostic(value: unknown) {
  return diagnostic.safeParse(value).data;
}

const failure = z.object({
  at: z.iso.datetime(),
  code: z.string().transform(sourceErrorCode),
  count: z.int().positive(),
  retryAt: z.iso.datetime().nullable(),
  diagnostic: diagnostic.optional(),
});
type Failure = z.infer<typeof failure>;
const history = z.array(failure).max(historyLimit);

export function readFailures(value: unknown): Failure[] {
  // Optional metadata must never prevent a sync, including after a downgrade.
  if (typeof value !== 'string') return [];
  try { return history.safeParse(JSON.parse(value)).data ?? []; } catch { return []; }
}

export function recordFailure(previous: Failure[], code: string, continuing: boolean, stopped: boolean, detail: unknown): Failure[] {
  const last = previous[0];
  const count = continuing && last && backoffErrors.has(last.code) && backoffErrors.has(code) ? last.count + 1 : 1;
  const at = new Date();
  const delayMinutes = backoffMinutes[Math.min(count, backoffMinutes.length) - 1];
  const retryAt = !stopped && backoffErrors.has(code) ? new Date(at.getTime() + delayMinutes * 60_000).toISOString() : null;
  return [{ at: at.toISOString(), code: sourceErrorCode(code), count, retryAt, diagnostic: safeDiagnostic(detail) },
    ...previous.slice(0, historyLimit - 1)];
}
