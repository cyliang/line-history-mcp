/** Trusted DB-only adapter. Client queries never invoke this reader. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "./types.js";
import { safeDiagnostic } from "./source-failures.js";

const here = dirname(fileURLToPath(import.meta.url));
export type DesktopSnapshot = Snapshot;
export interface DesktopDiscovery {
  accountId: string;
  version: string;
  conversations: { nativeChatId: string; name: string | null }[];
}
export interface SourceInspection {
  scope: "line-desktop-db-directory";
  inspectedAt: string;
  entriesReturned: number;
  fileCount: number;
  directoryCount: number;
  symlinkCount: number;
  otherEntryCount: number;
  extensionCounts: Record<string, number>;
  strictMainCandidateCount: number;
  legacyQwbCandidateCount: number;
  extensionMainCandidateCount: number;
  sourceSelectionPolicy: "unique-nonhidden-edb-v2" | "qwb-prefix-v1";
  listingTruncated: boolean;
  fileContentsRead: false;
  keyRequested: false;
  knownMissing: string[];
}
export class DesktopReaderError extends Error {
  readonly diagnostic;
  constructor(public readonly code: string, detail?: unknown) {
    super(code);
    this.name = "DesktopReaderError";
    this.diagnostic = safeDiagnostic(detail);
  }
}

export class DesktopReader {
  constructor(private readonly timeoutMs = 240_000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 240_000) throw new DesktopReaderError("INVALID_READER_TIMEOUT");
  }

  private async run<T>(command: "discover" | "read" | "inspect", ids: string[] = []): Promise<T> {
    const candidate = join(here, "../../.venv/bin/python3");
    const python = process.env.LINE_HISTORY_PYTHON ?? (existsSync(candidate) ? candidate : "python3");
    return new Promise<T>((resolve, reject) => {
      const child = spawn(python, [join(here, "desktop_reader.py"), command], {
        stdio: ["pipe", "pipe", "pipe"], timeout: this.timeoutMs,
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let settled = false;
      const fail = (code: string, detail?: unknown) => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new DesktopReaderError(code, detail));
      };
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 128 * 1024 * 1024) fail("SNAPSHOT_TOO_LARGE");
        else chunks.push(chunk);
      });
      // Drain without retaining potentially sensitive Python/native diagnostics.
      child.stderr.resume();
      child.stdin.on("error", () => fail("READER_FAILED"));
      child.on("error", () => fail("READER_UNAVAILABLE"));
      child.on("close", (status, signal) => {
        if (settled) return;
        if (signal) { fail("HELPER_TIMEOUT", { stage: "reader" }); return; }
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (status !== 0 || result.code) fail(typeof result.code === "string" ? result.code : "READER_FAILED", result.diagnostic);
          else { settled = true; resolve(result as T); }
        } catch { fail("READER_FAILED"); }
      });
      child.stdin.end(JSON.stringify(ids));
    });
  }

  discover(): Promise<DesktopDiscovery> { return this.run("discover"); }
  inspectSource(): Promise<SourceInspection> { return this.run("inspect"); }
  read(nativeChatIds: string[]): Promise<DesktopSnapshot> { return this.run("read", nativeChatIds); }
}
