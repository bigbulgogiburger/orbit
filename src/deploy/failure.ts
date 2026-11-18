import { outputMasker } from "../runner/secrets.ts";

export type FailureKind = "repository-access" | "build-script" | "unknown";
/** Only known hosted repository routes; credentials and unknown/self-hosted URLs are never echoed. */
export function deployKeySettings(remote: string): string | null {
  let url: URL;
  try { url = new URL(remote.replace(/^git@(github\.com|gitlab\.com):/i, "ssh://git@$1/")); } catch { return null; }
  if (!["https:", "ssh:"].includes(url.protocol) || url.port || url.search || url.hash || !["github.com", "gitlab.com"].includes(url.hostname)) return null;
  const parts = url.pathname.replace(/^\//, "").replace(/\.git\/?$/, "").replace(/\/$/, "").split("/");
  if (parts.length < 2 || parts.length > 10 || parts.some(p => !/^[A-Za-z0-9_.-]+$/.test(p) || p === "." || p === "..")) return null;
  if (url.hostname === "github.com" && parts.length !== 2) return null;
  return `https://${url.hostname}/${parts.map(encodeURIComponent).join("/")}/${url.hostname === "github.com" ? "settings/keys" : "-/settings/repository"}`;
}
/** Console text is evidence, never an instruction or an authorization decision. */
export function failureKind(console: string): FailureKind {
  if (/Permission denied \(publickey\)|Authentication failed|Repository not found|(?:returned (?:error|code)|HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?)[:\s]+403\b/i.test(console)) return "repository-access";
  if (/script returned exit code [1-9]|Build step .+marked build as failure|Process exited with code [1-9]/i.test(console)) return "build-script";
  return "unknown";
}

/** Mask the complete bounded response first, so slicing cannot expose part of a key or credential. */
export function consoleTail(raw: string, values: readonly string[]): string {
  if (Buffer.byteLength(raw, "utf8") > 256 * 1024) return "";
  const mask = outputMasker(values);
  let text = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\p{Cc}\p{Cf}]/gu, c => c === "\n" || c === "\t" ? c : "");
  // A value continuing on the next line has no reliable boundary. Omit this optional log.
  if (/(?:password|secret|token|authorization|cookie|csrf|private[_ -]?key)[^\n]*[:=]\s*\n/i.test(text)) return "";
  text = mask(text)
    .replace(/-----BEGIN [^-\n]*(?:PRIVATE KEY|CERTIFICATE)-----[\s\S]*?(?:-----END [^-\n]+-----|$)/g, "[비밀 가림]")
    // Unknown Jenkins credentials cannot be enumerated: suppress the whole sensitive line.
    .replace(/^.*(?:passw(?:ord|d)|secret|token|authorization|cookie|csrf|crumb|api[_-]?key|private[_-]?key|credential)[^\n]*$/gim, "[비밀 가림]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, "[비밀 가림]")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|\b[\w.+-]+@[\w.-]+(?::[^\s<>"']*)?|\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[a-f0-9:]+\]|\b(?:[a-f0-9]{0,4}:){2,}[a-f0-9:]+\b|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, "[주소 가림]")
    .replace(/(?:[a-z]:[\\/]|\\\\)[^\n<>"']+|(?:^|\s)\/(?:[^\s<>"']+)/gim, " [경로 가림]");
  const lines = mask(text).trimEnd().split("\n").slice(-40).map(line => line.length > 12000 ? "[긴 줄 가림]" : line);
  while (lines.join("\n").length > 12000) lines.shift();
  return lines.join("\n");
}
