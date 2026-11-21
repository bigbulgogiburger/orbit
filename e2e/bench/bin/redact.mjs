// The driver also injects maskText into the page before taking a screenshot.
export function maskText(value) {
  return String(value ?? "")
    .replace(/(?:https?[:]\/\/[^\s"'<>/]+)?\/login(?:[/?][^\s"'<>)]*)/gi, "<로그인링크 가림>")
    .replace(/([?&#](?:token|t|login)=)[^&\s"'<>)]*/gi, "$1<가림>")
    .replace(/(\b(?:orbit_sid_\d+|(?:x-orbit-)?csrf(?:[-_]?token)?)[\"'\s:=]+)[A-Za-z0-9_.~%+-]{8,}/gi, "$1<가림>")
    .replace(/(\b(?:Set-Cookie|Cookie|Authorization|(?:x-(?:orbit-)?)?csrf(?:[-_]?token)?)\s*:[^\S\r\n]*)[^\r\n]+/gi, "$1<가림>")
    .replace(/\b(?:Bearer\s+|(?:ghp|github_pat|glpat|xox[bap])_|sk-)[A-Za-z0-9_.-]{10,}/gi, "<가림>")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<가림>");
}

const privateField = /^(?:login|authorization|cookie|set-cookie|orbit_sid_\d+|(?:x-(?:orbit-)?)?csrf(?:[-_]?token)?|(?:api[-_]?key|(?:access|refresh)?[-_]?token|password|secret))$/i;

export function redact(value) {
  if (typeof value === "string") {
    // CDP can place a serialized object inside a string value.
    if (/^\s*[\[{]/.test(value)) {
      let parsed;
      try { parsed = JSON.parse(value); } catch { /* Plain text. */ }
      if (parsed !== undefined) {
        const masked = JSON.stringify(redact(parsed));
        return masked === JSON.stringify(parsed) ? value : masked;
      }
    }
    return maskText(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === "string" && privateField.test(value[0])) return [value[0], "<가림>"];
    return value.map(redact);
  }
  if (!value || typeof value !== "object") return value;
  // Cookie and header entries carry the value separately. Keep numeric CDP metrics.
  const privatePair = typeof value.name === "string" && (typeof value.value === "string" || privateField.test(value.name));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    maskText(key),
    privateField.test(key) || (key === "value" && privatePair)
      ? "<가림>" : redact(item),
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
