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
const SECRET_KEY = new RegExp(SECRET_ASSIGNMENT_NAME.replaceAll("[_-]?", "") + "$", "i");
const SETTING = /^([ \t]*(?:-[ \t]+)*)(?:export[ \t]+)?(?:[[{,][ \t]*)?((?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^'":=]*?))[ \t]*[:=]([ \t]*)/i;
const PROPERTY_SETTING = /^([ \t]*)((?:\\.|[^ \t:=\\])+)[ \t]+(?:[:=][ \t]*)?/;
const PLAIN_KEY = /^[\p{L}\p{N}_ .\t-]+$/u;
const UNREAD_BLOCK = /^(?:\?[ \t]|:[ \t]*(?:[|>]|$))|[:=][ \t]*(?:[|>])[-+1-9]*[ \t]*(?:[#;].*)?$/;
const UNKNOWN = "[가림: 문맥 미확인]";
const SETTING_SECRET = "[가림: 설정 비밀]";

type Delimited = { kind: "delimited"; closes: string[]; quote: string };
type Boundary = Delimited | { kind: "indent"; explicit: boolean } | { kind: "pem"; end: string }
  | { kind: "continued" } | { kind: "unproved" };
const UNPROVED = { kind: "unproved" } as const;
const LINE_END = /^[ \t]*(?:[,}\]]+[ \t]*)?(?:[#;].*)?$/;
const YAML_BLOCK = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?[ \t]*(?:#.*)?$/;
const continued = (row: string): boolean => ((/\\+$/.exec(row.trimEnd())?.[0].length ?? 0) % 2) !== 0;

/** A quote, collection or continuation stays active until its close is proven. */
function readDelimited(row: string, state: Delimited): Boundary | null {
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (state.quote !== "") {
      if (ch === "\\" && (state.quote === '"' || state.quote === '"""' || state.quote === "\x60"
        || (state.quote === "'" && row[i + 1] === "'"))) i++;
      else if (ch === state.quote && ch === "'" && row[i + 1] === "'") i++;
      else if (row.startsWith(state.quote, i)) {
        if (state.quote.length === 3) {
          const start = i;
          while (row[i + 1] === ch) i++;
          if (i - start >= 5) return UNPROVED;
        }
        state.quote = "";
      }
    } else if (ch === "#" || ch === ";") break;
    else if (/^["'\x60]$/.test(ch)) {
      const triple = ch !== "\x60" && row.startsWith(ch.repeat(3), i);
      state.quote = triple ? ch.repeat(3) : ch;
      if (triple) i += 2;
    } else if (ch === "[" || ch === "{" || ch === "(") state.closes.push(ch === "[" ? "]" : ch === "{" ? "}" : ")");
    else if (ch === "]" || ch === "}" || ch === ")") {
      if (state.closes.pop() !== ch) return UNPROVED;
    }
    if (state.quote === "" && state.closes.length === 0) {
      const rest = row.slice(i + 1);
      return LINE_END.test(rest) ? null : continued(rest) ? { kind: "continued" } : UNPROVED;
    }
  }
  return state;
}

function valueBoundary(value: string, knownFormat: boolean): Boundary {
  const row = value.trimEnd();
  const pem = /^-----BEGIN ([A-Z ]*PRIVATE KEY)-----/.exec(row);
  if (pem) {
    const end = `-----END ${pem[1]}-----`;
    return row.includes(end) ? { kind: "indent", explicit: false } : { kind: "pem", end };
  }
  if (YAML_BLOCK.test(row)) return knownFormat ? { kind: "indent", explicit: true } : UNPROVED;
  if (/^["'\x60[{(]/.test(row)) {
    return readDelimited(row, { kind: "delimited", quote: "", closes: [] }) ?? { kind: "indent", explicit: false };
  }
  if (continued(row)) return knownFormat ? { kind: "continued" } : UNPROVED;
  if (/^[\p{L}\p{N}_.:/@+%~$-]+(?:[ \t]+[#;].*)?$/u.test(row)) return { kind: "indent", explicit: false };
  if (knownFormat && (row === "" || /^[#;]/.test(row))) return { kind: "indent", explicit: true };
  // A marker or compound value whose grammar we cannot establish stays secret.
  return UNPROVED;
}

function settingKey(raw: string, properties: boolean): string | null {
  if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  if (raw.startsWith('"')) {
    try {
      // JSON escapes also work in double-quoted YAML keys. Normalize YAML's wider hex forms.
      return JSON.parse(raw.replace(/\\(?:\\|x([0-9a-f]{2})|U([0-9a-f]{8}))/gi, (escape, byte, point) =>
        byte ? `\\u00${byte}` : point ? JSON.stringify(String.fromCodePoint(parseInt(point, 16))).slice(1, -1) : escape));
    } catch { return null; }
  }
  if (properties) raw = raw.replace(/\\(?:u([0-9a-f]{4})|([ \t._-]))/gi, (_, hex, char) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : char);
  return PLAIN_KEY.test(raw) && raw.trim() !== "" ? raw : null;
}

function settingBlock(row: string, knownFormat: boolean, properties: boolean) {
  const match = properties ? (PROPERTY_SETTING.exec(row) ?? SETTING.exec(row)) : SETTING.exec(row);
  const indent = match?.[1] ?? /^[ \t]*/.exec(row)![0];
  const key = match ? settingKey(match[2]!, properties) : null;
  const content = row.trim();
  const value = match ? row.slice(match[0].length) : "";
  const unknown = key === null && (UNREAD_BLOCK.test(content)
    || (match !== null && /^(?:["'\x60[{(|>#;]|\s*$)/.test(value)));
  if (unknown) return { indent, header: UNKNOWN, body: UNKNOWN,
    boundary: match === null && /^\?[ \t]/.test(content) ? { kind: "indent", explicit: true } as const : valueBoundary(value, knownFormat) };
  if (!key || !SECRET_KEY.test(key.normalize("NFKC").replace(/[\s_.-]+/g, ""))) return null;
  // The downstream log masker can format a simple assignment without mistaking
  // the closing bracket of its own marker for part of the configuration.
  return { indent, header: match![0] + "***", body: SETTING_SECRET, boundary: valueBoundary(value, knownFormat) };
}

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

function configRanges(text: string, windows: readonly LineRange[], firstLine: number, filename: string) {
  const collected = collectRanges(windows);
  const unknown = collectRanges(windows);
  const headers = new Map<number, string>();
  let window = 0;
  let found = false;
  const properties = /\.properties$/i.test(filename);
  const knownFormat = /(?:^|\/)\.env(?:\.|$)|\.(?:ya?ml|toml|json|ini|cfg|conf|env|properties)$/i.test(filename);
  let block: { start: number; indent: number; tabbed: boolean; body: string; boundary: Boundary } | null = null;
  const finish = (last: number) => {
    if (block) (block.body === UNKNOWN ? unknown : collected).add(block.start, last);
  };
  let line = firstLine;
  for (let pos = 0; pos < text.length; line++) {
    const newline = text.indexOf("\n", pos);
    const end = newline === -1 ? text.length : newline;
    const row = text.slice(pos === 0 && firstLine === 1 && text.startsWith("\ufeff") ? 1 : pos, end).replace(/\r$/, "");
    pos = end + 1;
    if (block !== null) {
      const boundary = block.boundary;
      if (boundary.kind !== "indent") {
        const next = boundary.kind === "delimited" ? readDelimited(row, boundary)
          : boundary.kind === "continued" && !continued(row) ? null
          : boundary.kind === "pem" && row.includes(boundary.end) ? null : boundary;
        if (next === null) { finish(line); block = null; }
        else block.boundary = next;
        continue;
      }
      const indent = /^[ \t]*/.exec(row)![0];
      const content = row.slice(indent.length);
      // Comments and blank lines do not prove the end of an indented value.
      if (indent.length > block.indent || indent.includes("\t") || (block.tabbed && indent.length > 0)
        || /^(?:[#;]|\r?$)/.test(content) || (indent.length === block.indent && /^-(?:[ \t]|\r?$)/.test(content))) continue;
      if (boundary.explicit && !SETTING.test(row) && !(properties && PROPERTY_SETTING.test(row))
        && !/^(?:---|\.\.\.)[ \t]*\r?$/.test(content)) {
        block.boundary = UNPROVED;
        continue;
      }
      finish(line - 1);
      block = null;
    }
    if ((!properties && !/[:=?]/.test(row)) || /^[ \t]*[#;]/.test(row)) continue;
    const setting = settingBlock(row, knownFormat, properties);
    if (setting) {
      found = true;
      while (windows[window] && windows[window]!.end < line) window++;
      if (windows[window] && windows[window]!.start <= line) headers.set(line, setting.header);
      block = { start: line + 1, indent: setting.indent.length, tabbed: setting.indent.includes("\t"), body: setting.body, boundary: setting.boundary };
    }
  }
  finish(line - 1);
  return { ranges: collected.ranges, unknown: unknown.ranges, headers, found, lastLine: line - 1 };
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
export async function blobLineMask(path: string, filename: string, oid: string, hunks: readonly LineRange[], timeoutSec: number): Promise<LineMask | null> {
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
  const privateKeys: LineRange[] = [], config: LineRange[] = [], unknown: LineRange[] = [];
  const settingHeaders = new Map<number, string>();
  for (const { start, text } of sources) {
    if (text.includes("\0")) continue;
    const keys = privateKeyRanges(text, hunks, start, !run.truncated);
    if (keys === null) {
      if (!run.truncated) return null;
      continue;
    }
    const settings = configRanges(text, hunks, start, filename);
    privateKeys.push(...keys.ranges);
    config.push(...settings.ranges);
    unknown.push(...settings.unknown);
    for (const [line, header] of settings.headers) settingHeaders.set(line, header);
    // Later windows cannot disprove a block that started before their available context.
    if (start === 1) verifiedThrough = settings.lastLine;
    stripHeadings ||= keys.found || settings.found;
  }

  let p = 0, c = 0, u = 0;
  const at: LineMask["at"] = (line) => {
    while (privateKeys[p] && privateKeys[p]!.end < line) p++;
    while (config[c] && config[c]!.end < line) c++;
    while (unknown[u] && unknown[u]!.end < line) u++;
    if (privateKeys[p] && privateKeys[p]!.start <= line) return "[가림: 개인 키]";
    if (config[c] && config[c]!.start <= line) return SETTING_SECRET;
    if (unknown[u] && unknown[u]!.start <= line) return UNKNOWN;
    const header = settingHeaders.get(line);
    if (header !== undefined) return header;
    return line <= verifiedThrough ? null : UNKNOWN;
  };
  return { stripHeadings, at };
}
