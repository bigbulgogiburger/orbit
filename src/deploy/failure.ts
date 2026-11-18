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
  if (/Permission denied \(publickey\)|Repository not found|fatal:[ \t]*(?:Could not read from remote repository\b|Authentication failed for\b)/i.test(console) || gitAccessDenied(console)) return "repository-access";
  if (/fatal:[ \t]*unable to access\b|script returned exit code [1-9]|Build step '[^'\r\n]*' marked build as failure|Process exited with code [1-9]|(?:returned (?:error|code)|HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?)[:\s]+403\b/i.test(console)) return "build-script";
  return "unknown";
}
// The cause git prints after the URL: "fatal: unable to access '<url>': <cause>". Anchored, so linear time.
const GIT_ACCESS_CAUSE = /^(?:(?:The requested URL returned error|HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?)[ \t:]+)?(?:401|403)\b|^(?:Authentication|Permission)\b/i;
/** Line by line, no backtracking regex: the cause starts after the first "': " (the URL may hold a quote, not "': "). */
function gitAccessDenied(console: string): boolean {
  const head = /fatal:[ \t]*unable to access\b/i;
  for (const line of console.split(/\r?\n/)) {
    const at = line.search(head);
    if (at < 0) continue;
    const rest = line.slice(at).replace(head, "");
    const q = rest.indexOf("': ");
    const cause = q >= 0 && /^[ \t]+'/.test(rest) ? rest.slice(q + 3) : rest.replace(/^[ \t]*:/, "");
    if (GIT_ACCESS_CAUSE.test(cause.trimStart())) return true;
  }
  return false;
}
