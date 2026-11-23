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
// In source code and prose the key position holds an expression, so an unreadable key before an opener
// is not evidence of a setting. Secret-named keys and private keys still mask there; settings and unknown types keep the guess (#411).
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|[cm]ts|py|java|kts?|go|rs|rb|php|cs|swift|scala|c|cc|cpp|h|hpp|m|vue|svelte|sh|html|css|scss|mdx?)$/i;
// The name at the end of a source left side, before an optional compound operator (`??=` `||=` `+=` PHP `.=` …) - RVM-6.
// Shift operators are left out: `Set<Token>> =` closes a generic type, not a `>>=` assignment (RVN-4).
const SOURCE_TAIL = /([\p{L}\p{N}_$-]+)["'\]]*[ \t]*(?:\?\?|\|\||&&|\*\*|[-+*/%&|^.])?$/u;
// Only the end of a long left side can hold the name - bounds the scan of a failed match (RVN-7).
const SOURCE_TAIL_SPAN = 200;
const UNREAD_BLOCK = /^(?:\?[ \t]|:[ \t]*(?:[|>]|$))|[:=][ \t]*(?:[|>])[-+1-9]*[ \t]*(?:[#;].*)?$/;
const UNKNOWN = "[가림: 문맥 미확인]";
const SETTING_SECRET = "[가림: 설정 비밀]";

type Delimiters = { closes: string[]; quote: string };
type Delimited = Delimiters & { kind: "delimited" };
type IndentLevel = { indent: number; tabbed: boolean };
type Boundary = Delimited | { kind: "indent"; explicit: boolean } | { kind: "pem"; end: string }
  | { kind: "continued" } | { kind: "unproved" };
const UNPROVED = { kind: "unproved" } as const;
const LINE_END = /^[ \t]*(?:[,}\]]+[ \t]*)?(?:[#;].*)?$/;
const YAML_BLOCK = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?[ \t]*(?:#.*)?$/;
// TOML assignments and tables use the same sequences of bare or quoted keys.
const TOML_CONTROL = String.raw`\x00-\x08\x0a-\x1f\x7f`;
const TOML_SCALAR_BMP = String.raw`(?![dD][89a-fA-F])[\da-fA-F]{4}`;
const TOML_ESCAPE = String.raw`\\(?:["\\btnfre]|x[\da-fA-F]{2}|u${TOML_SCALAR_BMP}|U(?:0000${TOML_SCALAR_BMP}|000[1-9a-fA-F][\da-fA-F]{4}|0010[\da-fA-F]{4}))`;
const TOML_KEY = String.raw`(?:[\w-]+|"(?:[^"\\${TOML_CONTROL}]|${TOML_ESCAPE})*"|'[^'${TOML_CONTROL}]*')`;
const TOML_PATH = String.raw`${TOML_KEY}(?:[ \t]*\.[ \t]*${TOML_KEY})*`;
const TOML_KEY_PARTS = new RegExp(TOML_KEY, "g");
const TOML_SETTING = new RegExp(String.raw`^([ \t]*)(${TOML_PATH})[ \t]*=([ \t]*)`);
const TOML_TABLE = new RegExp(String.raw`^(?:\[[ \t]*${TOML_PATH}[ \t]*\]|\[\[[ \t]*${TOML_PATH}[ \t]*\]\])[ \t]*(?:#[^${TOML_CONTROL}]*)?$`);
const continued = (row: string): boolean => ((/\\+$/.exec(row.trimEnd())?.[0].length ?? 0) % 2) !== 0;

/** Track TOML strings and collections even when the line has no recognized setting. */
function readTomlLine(row: string, state: Delimiters): void {
  if (!/["'[\]{}]/.test(row)) return;
  let { quote } = state;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (quote === "") {
      if (ch === "#") break;
      if (ch === "[" || ch === "{") state.closes.push(ch === "[" ? "]" : "}");
      else if (state.closes.at(-1) === ch) state.closes.pop();
      else if (ch === '"' || ch === "'") {
        quote = row.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      }
    } else if (ch === "\\" && quote.startsWith('"')) {
      i++;
    } else if (row.startsWith(quote, i)) {
      i += quote.length - 1;
      if (quote.length === 3) {
        const end = i;
        while (row[i + 1] === ch) i++;
        if (i - end > 2) break;
      }
      quote = "";
    }
  }
  state.quote = quote.length === 3 ? quote : "";
}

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

function tomlKey(match: RegExpExecArray): string | null {
  const parts = match[2]!.match(TOML_KEY_PARTS)!.map((part) => settingKey(
    part.startsWith('"') ? part.replace(/\\[\\e]/g, (escape) => escape === "\\e" ? "\\u001b" : escape) : part, false));
  return parts.includes(null) ? null : parts.join(".");
}

function settingMatch(row: string, properties: boolean): RegExpExecArray | null {
  return (properties ? PROPERTY_SETTING.exec(row) : null) ?? SETTING.exec(row);
}

function atPeerIndent(level: IndentLevel, indent: string, content: string): boolean {
  // Comments, blank lines, tabs and YAML's indentless sequence do not prove a peer.
  return indent.length <= level.indent && !indent.includes("\t") && !(level.tabbed && indent.length > 0)
    && !/^(?:[#;]|\r?$)/.test(content) && !(indent.length === level.indent && /^-(?:[ \t]|\r?$)/.test(content));
}

function settingBlock(row: string, knownFormat: boolean, properties: boolean, toml: boolean, source: boolean) {
  const tomlMatch = toml ? TOML_SETTING.exec(row) : null;
  const match = tomlMatch ?? settingMatch(row, properties);
  const indent = match?.[1] ?? /^[ \t]*/.exec(row)![0];
  const key = tomlMatch ? tomlKey(tomlMatch) : match ? settingKey(match[2]!, properties) : null;
  const content = row.trim();
  const value = match ? row.slice(match[0].length) : "";
  // In source code an unquoted `name =>` is a function, not an assignment (#411). A quoted hash key ('password' => …) still is.
  if (source && match !== null && !/^["']/.test(match[2]!) && match[0].endsWith("=") && value.startsWith(">")) return null;
  const unknown = key === null && (UNREAD_BLOCK.test(content)
    || (match !== null && /^(?:["'\x60[{(|>#;]|\s*$)/.test(value)));
  if (unknown && !source) return { indent, header: UNKNOWN, body: UNKNOWN,
    boundary: match === null && /^\?[ \t]/.test(content) ? { kind: "indent", explicit: true } as const : valueBoundary(value, knownFormat) };
  // A source left side can be an expression; one ending in a secret name keeps masking its opened value.
  const name = key ?? (unknown && match !== null ? SOURCE_TAIL.exec(match[2]!.slice(-SOURCE_TAIL_SPAN))?.[1] ?? null : null);
  if (!name || !SECRET_KEY.test(name.normalize("NFKC").replace(/[\s_.-]+/g, ""))) return null;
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
  const extra = collectRanges(windows);
  const headers = new Map<number, string>();
  let window = 0;
  let found = false;
  const properties = /\.properties$/i.test(filename);
  const yaml = /\.ya?ml$/i.test(filename);
  const toml = /\.toml$/i.test(filename);
  const json = /\.json$/i.test(filename);
  const ini = /\.(?:ini|cfg|conf)$/i.test(filename);
  const env = /(?:^|\/)\.env(?:\.|$)|\.env$/i.test(filename);
  const knownFormat = properties || yaml || toml || json || ini || env;
  // A name that is a settings format (.ENV.JS) keeps that format's rules.
  const source = !knownFormat && SOURCE_FILE.test(filename);
  const tomlScope: Delimiters = { closes: [], quote: "" };
  let block: (IndentLevel & { start: number; body: string; boundary: Boundary }) | null = null;
  let guard: (IndentLevel & { start: number }) | null = null;
  const finish = (last: number) => {
    if (block) (block.body === UNKNOWN ? unknown : collected).add(block.start, last);
  };
  const confirmedPeer = (row: string, content: string, level: IndentLevel, match: RegExpExecArray | null, documentMarker: boolean) => {
    const key = match ? settingKey(match[2]!, properties) : null;
    const separator = match?.[0].trimEnd().at(-1);
    return (match && match[1]!.length <= level.indent && key !== null
      && (!yaml || /:[ \t]+$/.test(match[0]) || (separator === ":" && match[0].length === row.length))
      && (!json || (match[2]!.startsWith('"') && separator === ":"))
      && (!env || (separator === "=" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))))
      || (ini && /^\[[^\[\]]+\][ \t]*(?:[#;].*)?$/.test(content))
      || (yaml && (documentMarker || /^:[ \t]+(?:[|>]|$)/.test(content)));
  };
  let line = firstLine;
  for (let pos = 0; pos < text.length; line++) {
    const newline = text.indexOf("\n", pos);
    const end = newline === -1 ? text.length : newline;
    const row = text.slice(pos === 0 && firstLine === 1 && text.startsWith("\ufeff") ? 1 : pos, end).replace(/\r$/, "");
    pos = end + 1;
    const insideTomlString = tomlScope.quote !== "";
    const insideTomlCollection = tomlScope.closes.length !== 0;
    const tomlTop = toml && !insideTomlString && !insideTomlCollection;
    if (toml) readTomlLine(row, tomlScope);
    if (block && block.boundary.kind !== "indent") {
      const boundary = block.boundary;
      const next = boundary.kind === "delimited" ? readDelimited(row, boundary)
        : boundary.kind === "continued" && !continued(row) ? null
        : boundary.kind === "pem" && row.includes(boundary.end) ? null : boundary;
      if (next === null) { finish(line); block = null; }
      else block.boundary = next;
      continue;
    }
    if (insideTomlString || (guard && insideTomlCollection)) continue;
    if (block || guard) {
      const indent = /^[ \t]*/.exec(row)![0];
      const content = row.slice(indent.length);
      const table = tomlTop && TOML_TABLE.test(content);
      const tomlMatch = tomlTop ? TOML_SETTING.exec(row) : null;
      const tomlAssignment = tomlMatch && /^[^ \t#]/.test(row.slice(tomlMatch[0].length)) && tomlKey(tomlMatch) !== null ? tomlMatch : null;
      const formatPeer = block && (tomlAssignment ? indent.length <= block.indent : atPeerIndent(block, indent, content));
      const guardPeer = guard && (toml ? tomlAssignment && indent.length <= guard.indent : atPeerIndent(guard, indent, content));
      const match = toml ? tomlAssignment : (formatPeer || guardPeer ? settingMatch(row, properties) : null);
      const documentMarker = /^(?:---|\.\.\.)[ \t]*\r?$/.test(content);
      if (block) {
        if (!formatPeer && !(table && block.boundary.kind === "indent" && !block.boundary.explicit)) continue;
        if (block.boundary.kind === "indent" && block.boundary.explicit && !match && !documentMarker) {
          block.boundary = UNPROVED;
          continue;
        }
        finish(line - 1);
        block = null;
      }
      // A multiline assignment can end the indent block, while the guard still covers its body.
      if (guard && (table || (guardPeer && (toml
        ? tomlScope.quote === "" && tomlScope.closes.length === 0
        : confirmedPeer(row, content, guard, match, documentMarker))))) {
        extra.add(guard.start, line - 1);
        guard = null;
      }
    }
    if ((!properties && !/[:=?]/.test(row)) || /^[ \t]*[#;]/.test(row)) continue;
    const setting = settingBlock(row, knownFormat, properties, toml, source);
    if (setting) {
      found = true;
      while (windows[window] && windows[window]!.end < line) window++;
      if (windows[window] && windows[window]!.start <= line) headers.set(line, setting.header);
      const level = { indent: setting.indent.length, tabbed: setting.indent.includes("\t") };
      block = { start: line + 1, ...level, body: setting.body, boundary: setting.boundary };
      if (guard) {
        guard.indent = Math.min(guard.indent, level.indent);
        guard.tabbed ||= level.tabbed;
      } else guard = { start: line + 1, ...level };
    }
  }
  finish(line - 1);
  if (guard) extra.add(guard.start, line - 1);
  return { ranges: collected.ranges, unknown: unknown.ranges, extra: extra.ranges, headers, found, lastLine: line - 1 };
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
  const privateKeys: LineRange[] = [], config: LineRange[] = [], unknown: LineRange[] = [], extra: LineRange[] = [];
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
    extra.push(...settings.extra);
    for (const [line, header] of settings.headers) settingHeaders.set(line, header);
    // Later windows cannot disprove a block that started before their available context.
    if (start === 1) verifiedThrough = settings.lastLine;
    stripHeadings ||= keys.found || settings.found;
  }

  let p = 0, c = 0, u = 0, e = 0;
  const at: LineMask["at"] = (line) => {
    while (privateKeys[p] && privateKeys[p]!.end < line) p++;
    while (config[c] && config[c]!.end < line) c++;
    while (unknown[u] && unknown[u]!.end < line) u++;
    while (extra[e] && extra[e]!.end < line) e++;
    if (privateKeys[p] && privateKeys[p]!.start <= line) return "[가림: 개인 키]";
    if (config[c] && config[c]!.start <= line) return SETTING_SECRET;
    if (unknown[u] && unknown[u]!.start <= line) return UNKNOWN;
    if (extra[e] && extra[e]!.start <= line) return SETTING_SECRET;
    // A setting-like line in a later window could be part of an earlier secret value.
    if (line > verifiedThrough) return UNKNOWN;
    return settingHeaders.get(line) ?? null;
  };
  return { stripHeadings, at };
}
