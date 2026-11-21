// The driver also injects maskText into the page before taking a screenshot.
export function maskText(value) {
  return String(value ?? "")
    .replace(/(?:https?[:]\/\/[^\s"'<>/]+)?\/login(?:[/?][^\s"'<>)]*)/gi, "<로그인링크 가림>")
    .replace(/([?&#](?:token|t|login)=)[^&\s"'<>)]*/gi, "$1<가림>")
    .replace(/(\b(?:orbit_sid_\d+|(?:x-orbit-)?csrf(?:[-_]?token)?)[\"'\s:=]+)[A-Za-z0-9_.~%+-]{8,}/gi, "$1<가림>")
    .replace(/(\b(?:Set-Cookie|Cookie|Authorization)\s*:\s*)[^\r\n"'<>]+/gi, "$1<가림>")
    .replace(/\b(?:Bearer\s+|(?:ghp|github_pat|glpat|xox[bap])_|sk-)[A-Za-z0-9_.-]{10,}/gi, "<가림>")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<가림>");
}

export function redact(value) {
  if (typeof value === "string") return maskText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    maskText(key),
    /^(?:login|authorization|cookie|set-cookie|orbit_sid_\d+|(?:x-orbit-)?csrf(?:[-_]?token)?|(?:api[-_]?key|(?:access|refresh)?[-_]?token|password|secret))$/i.test(key)
      ? "<가림>" : redact(item),
  ]));
}

export function publicArgs(cmd, args) {
  if (cmd === "fill") return args.slice(0, 1);
  if (cmd === "type" || cmd === "eval") return [];
  if (cmd === "api" || cmd === "cdp") return args.slice(0, cmd === "api" ? 2 : 1);
  return args;
}

export function shotName(value = "shot") {
  const name = String(value).replace(/\.png$/i, "");
  if (!/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(name) || name.includes("..")
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
      || maskText(name) !== name) throw new Error("사진 이름에는 짧은 화면 이름을 쓰세요.");
  return name;
}
