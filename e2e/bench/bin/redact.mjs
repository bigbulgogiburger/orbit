// The driver also injects maskText into the page before taking a screenshot.
export function maskText(value) {
  return String(value ?? "")
    .replace(/^[^\r\n]*\\?"value\\?"[^\S\r\n]*:[^\r\n]*$/gim, (line) =>
      /\\?"name\\?"[^\S\r\n]*:|orbit_sid|\bcookie\b|\bsession\b/i.test(line) ? "<가림>" : line)
    .replace(/(?:https?[:]\/\/[^\s"'<>/]+)?\/login(?:[/?][^\s"'<>)]*)/gi, "<로그인링크 가림>")
    .replace(/([?&#](?:token|t|login)=)[^&\s"'<>)]*/gi, "$1<가림>")
    .replace(/(\b(?:orbit_sid_\d+|(?:x-orbit-)?csrf(?:[-_]?token)?)[\"'\s:=]+)[A-Za-z0-9_.~%+-]{8,}/gi, "$1<가림>")
    .replace(/(\b(?:Set-Cookie|Cookie|Authorization|(?:x-(?:orbit-)?)?csrf(?:[-_]?token)?)\s*:[^\S\r\n]*)[^\r\n]+/gi, "$1<가림>")
    .replace(/\b(?:Bearer\s+|(?:ghp|github_pat|glpat|xox[bap])_|sk-)[A-Za-z0-9_.-]{10,}/gi, "<가림>")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<가림>")
    .replace(/^[^\r\n]*(?:\borbit_sid(?:_\d+)?\b|\b(?:set[-_ ]?)?cookie\b|\bcsrf(?:[-_]?token)?\b|[?&#]t=)[\t "'\x60,:;={}\[\]-]*[^\s"'\x60<>{}\[\],:;=-][^\r\n]*$/gim, "<가림>");
}

const privateField = /^(?:login|authorization|cookie|set-cookie|session[-_]?id|orbit_sid(?:_\d+)?|(?:x-(?:orbit-)?)?csrf(?:[-_]?token)?|(?:api[-_]?key|(?:access|refresh)?[-_]?token|password|secret))$/i;

// A prose wrapper can be malformed or unfinished while its children are valid JSON.
// Keep their boundaries independently and try an enclosing fragment before its children.
function fragmentsOf(value) {
  const roots = [];
  const stack = [];
  const append = (part) => (stack.at(-1)?.children ?? roots).push(part);
  const abandon = () => {
    for (const frame of stack) for (const child of frame.children) roots.push(child);
    stack.length = 0;
  };
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '"') {
      const start = i++;
      for (; i < value.length && value[i] !== '"' && !/[\r\n]/.test(value[i]); i++) {
        if (value[i] === "\\" && i + 1 < value.length && !/[\r\n]/.test(value[i + 1])) i++;
      }
      if (value[i] === '"') append({ start, end: i + 1, children: [] });
    } else if (ch === '{' || ch === '[') {
      if (stack.length >= 32) return null;
      stack.push({ start: i, close: ch === '{' ? '}' : ']', children: [] });
    } else if (ch === '}' || ch === ']') {
      if (stack.at(-1)?.close !== ch) abandon();
      else {
        const frame = stack.pop();
        append({ ...frame, end: i + 1 });
      }
    }
  }
  abandon();
  return roots;
}

function redactText(value, depth) {
  value = value.replaceAll("\0", "\uFFFD");
  const roots = fragmentsOf(value);
  if (roots === null) return "<가림>";
  const fragments = [];
  const parts = [];
  let cursor = 0;
  const emit = (start, end, replacement) => {
    parts.push(value.slice(cursor, start), `\0${fragments.length}\0`);
    fragments.push(replacement);
    cursor = end;
  };
  const visit = ({ start, end, children }) => {
    const fragment = value.slice(start, end);
    let parsed;
    try { parsed = JSON.parse(fragment); } catch {
      const preceding = cursor;
      const partCount = parts.length, fragmentCount = fragments.length;
      children.forEach(visit);
      // In malformed multi-line wrappers, the cues may be on different lines.
      // Only examine text left after valid child fragments have been protected.
      const loose = (parts.slice(partCount).join("") + value.slice(cursor, end)).slice(start - preceding);
      if (/\\?"value\\?"\s*:/i.test(loose) && /\\?"name\\?"\s*:|orbit_sid|\bcookie\b|\bsession\b/i.test(loose)) {
        parts.length = partCount;
        fragments.length = fragmentCount;
        cursor = preceding;
        emit(start, end, "<가림>");
      }
      return;
    }
    if (typeof parsed === "string" && !/^\s*[[{]/.test(parsed)) return;
    const masked = JSON.stringify(redact(parsed, depth + 1, true));
    emit(start, end, masked === JSON.stringify(parsed) ? fragment : masked);
  };
  roots.forEach(visit);
  parts.push(value.slice(cursor));
  return maskText(parts.join("")).replace(/\0(\d+)\0/g, (_, index) => fragments[Number(index)]);
}

export function redact(value, depth = 0, serialized = false) {
  if (depth > 32) return "<가림>";
  if (typeof value === "string") {
    return redactText(value, depth);
  }
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === "string" && privateField.test(value[0])) return [value[0], "<가림>"];
    return value.map((item) => redact(item, depth + 1, serialized));
  }
  if (!value || typeof value !== "object") return value;
  // Cookie and header entries carry the value separately. Keep numeric CDP metrics.
  const privatePair = typeof value.name === "string" && (serialized || typeof value.value === "string" || privateField.test(value.name))
    || Object.hasOwn(value, "value") && Object.keys(value).some((key) => privateField.test(key) || /^session$/i.test(key));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    maskText(key),
    privateField.test(key) || (key === "value" && privatePair)
      ? "<가림>" : redact(item, depth + 1, serialized),
  ]));
}

export function publicArgs(cmd, args) {
  if (cmd === "fill") return args.slice(0, 1);
  if (cmd === "type" || cmd === "eval") return [];
  if (cmd === "api" || cmd === "cdp") return args.slice(0, cmd === "api" ? 2 : 1);
  return args;
}

export function maskLocalPaths(text, { workDir, homeDir, profiles }) {
  const roots = [
    [homeDir, "<홈 폴더>"],
    [workDir, "<작업 폴더>"],
    ...profiles.map((path) => [path, "<사용자 폴더>"]),
  ].filter(([path]) => typeof path === "string" && path.length > 1);
  roots.sort(([a], [b]) => b.length - a.length);
  const escape = (part) => part.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  for (const [path, label] of roots) {
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
    const root = path.replace(/[\\/]+$/, "");
    if (!root || /^[a-z]:$/i.test(root)) continue;
    const pathname = windows ? root.split(/[\\/]+/).map(escape).join("[\\\\/]+") : escape(root);
    const boundary = String.raw`(?=$|[\s\\/"'<>:;,)\]}]|\.(?:\s|$))`;
    text = text.replace(new RegExp(pathname + boundary, windows ? "gi" : "g"), label);
  }
  return text;
}

export function shotName(value = "shot") {
  const name = String(value).replace(/\.png$/i, "");
  if (!/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(name) || name.includes("..")
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
      || maskText(name) !== name) throw new Error("사진 이름에는 짧은 화면 이름을 쓰세요.");
  return name;
}
