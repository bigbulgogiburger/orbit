import { invocation } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { SECRET_ASSIGNMENT_NAME } from "../runner/secrets.ts";

export type LineRange = { start: number; end: number };
type LineMask = { stripHeadings: boolean; at: (line: number) => string | null };
const BLOB_BYTES = 32 * 1024 * 1024;
const WINDOW_BYTES = 512 * 1024;
const PREFIX_BYTES = BLOB_BYTES - WINDOW_BYTES;
const LOOKBEHIND_LINES = 48;
const KEY_MARKER = /-----(BEGIN|END) ([A-Z ]*PRIVATE KEY)-----/g;
const ASSIGNMENT = new RegExp(`^([ \\t]*(?:-[ \\t]+)*)(["']?)[a-z0-9_.-]*${SECRET_ASSIGNMENT_NAME}\\2[ \\t]*[:=]`, "i");
const UNKNOWN = "[가림: 문맥 미확인]";

/** Retain only ranges that can affect a displayed hunk. Both inputs are ordered by line. */
function collectRanges(windows: readonly LineRange[]) {
  const ranges: LineRange[] = [];
  let i = 0;
  let found = false;
  return {
    ranges,
    get found() { return found; },
    add(start: number, end: number): void {
      if (end < start) return;
      found = true;
      while (windows[i] && windows[i]!.end < start) i++;
      if (windows[i] && windows[i]!.start <= end) ranges.push({ start, end });
    },
  };
}

function privateKeyRanges(text: string, windows: readonly LineRange[], firstLine: number, complete: boolean) {
  const collected = collectRanges(windows);
  let start = 0, kind = "", line = firstLine, pos = 0;
  for (const marker of text.matchAll(KEY_MARKER)) {
    for (let next = text.indexOf("\n", pos); next !== -1 && next < marker.index; next = text.indexOf("\n", pos)) {
      line++;
      pos = next + 1;
    }
    if (marker[1] === "BEGIN" && start === 0) {
      start = line;
      kind = marker[2]!;
    } else if (marker[1] === "END" && start !== 0 && kind === marker[2]) {
      collected.add(start, line);
      start = 0;
    } else return null;
  }
  if (start !== 0) {
    if (complete) return null;
    collected.add(start, Infinity);
  }
  return collected;
}

function configRanges(text: string, windows: readonly LineRange[], firstLine: number) {
  const collected = collectRanges(windows);
  let block: { start: number; indent: number; tabbed: boolean } | null = null;
  let line = firstLine;
  for (let pos = 0; pos < text.length; line++) {
    const newline = text.indexOf("\n", pos);
    const end = newline === -1 ? text.length : newline;
    const row = text.slice(pos === 0 && firstLine === 1 && text.startsWith("\ufeff") ? 1 : pos, end);
    pos = end + 1;
    if (block !== null) {
      const indent = /^[ \t]*/.exec(row)![0];
      const content = row.slice(indent.length);
      // Comments and blank lines do not prove the end of an indented value.
      if (indent.length > block.indent || indent.includes("\t") || (block.tabbed && indent.length > 0)
        || /^(?:[#;]|\r?$)/.test(content) || (indent.length === block.indent && /^-(?:[ \t]|\r?$)/.test(content))) continue;
      collected.add(block.start, line - 1);
      block = null;
    }
    const key = ASSIGNMENT.exec(row);
    if (key) block = { start: line + 1, indent: key[1]!.length, tabbed: key[1]!.includes("\t") };
  }
  if (block !== null) collected.add(block.start, line - 1);
  return { ranges: collected.ranges, found: collected.found, lastLine: line - 1 };
}

function captureWindows(hunks: readonly LineRange[]) {
  const windows: (LineRange & { chunks: Buffer[] })[] = [];
  for (const { start, end } of hunks) {
    const from = Math.max(1, start - LOOKBEHIND_LINES);
    const previous = windows.at(-1);
    if (previous && from <= previous.end + 1) previous.end = Math.max(previous.end, end);
    else windows.push({ start: from, end, chunks: [] });
  }
  let i = 0, line = 1, remaining = WINDOW_BYTES;
  const take = (chunk: Buffer): void => {
    let pos = 0;
    const advance = () => {
      const newline = chunk.indexOf(10, pos);
      if (newline === -1) pos = chunk.length;
      else { pos = newline + 1; line++; }
    };
    while (pos < chunk.length && windows[i] && remaining > 0) {
      const window = windows[i]!;
      while (pos < chunk.length && line < window.start) advance();
      const start = pos;
      while (pos < chunk.length && line <= window.end) advance();
      if (pos > start) {
        const bytes = Buffer.from(chunk.subarray(start, Math.min(pos, start + remaining)));
        window.chunks.push(bytes);
        remaining -= bytes.length;
      }
      if (line > window.end) i++;
    }
  };
  return { windows, take };
}

/** Read the fixed blob. A large blob keeps only bounded windows around the displayed hunks for inspection. */
export async function blobLineMask(path: string, oid: string, hunks: readonly LineRange[], timeoutSec: number): Promise<LineMask | null> {
  if (/^0+$/.test(oid)) return { stripHeadings: false, at: () => UNKNOWN };
  const capture = captureWindows(hunks);
  const call = invocation(["cat-file", "blob", oid]);
  const run = await runArgv("git", call.full, { cwd: path, env: { ...call.env, GIT_NO_LAZY_FETCH: "1" } as Record<string, string>,
    timeoutSec, maxBytes: PREFIX_BYTES, onStdout: capture.take });
  if (!run.started || run.exitCode !== 0 || run.timedOut || run.note || run.stdout.includes("\0")) return null;
  if (run.truncated && run.bytes.length !== PREFIX_BYTES) return null;
  const sources = run.truncated ? capture.windows.map(({ start, chunks }) => {
    const bytes = Buffer.concat(chunks);
    // An incomplete line cannot establish the start or end of a secret block.
    return { start, text: bytes.subarray(0, bytes.lastIndexOf(10) + 1).toString("utf8") };
  }) : [{ start: 1, text: run.stdout }];
  let verifiedThrough = 0;
  let stripHeadings = run.truncated;
  const privateKeys: LineRange[] = [], config: LineRange[] = [];
  for (const { start, text } of sources) {
    if (text.includes("\0")) continue;
    const keys = privateKeyRanges(text, hunks, start, !run.truncated);
    if (keys === null) {
      if (!run.truncated) return null;
      continue;
    }
    const settings = configRanges(text, hunks, start);
    privateKeys.push(...keys.ranges);
    config.push(...settings.ranges);
    // Later windows cannot disprove a block that started before their available context.
    if (start === 1) verifiedThrough = settings.lastLine;
    stripHeadings ||= keys.found || settings.found;
  }

  let p = 0, c = 0;
  const at: LineMask["at"] = (line) => {
    while (privateKeys[p] && privateKeys[p]!.end < line) p++;
    while (config[c] && config[c]!.end < line) c++;
    if (privateKeys[p] && privateKeys[p]!.start <= line) return "[가림: 개인 키]";
    if (config[c] && config[c]!.start <= line) return "[가림: 설정 비밀]";
    return line <= verifiedThrough ? null : UNKNOWN;
  };
  return { stripHeadings, at };
}
