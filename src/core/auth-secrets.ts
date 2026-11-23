import { createHash } from "node:crypto";
import type { App } from "./app.ts";
import { all, one } from "./db.ts";
import { MASKED_SECRET, outputMasker } from "../runner/secrets.ts";

export const LOGIN_PATH = "/login";
export const LOGIN_TOKEN_PARAM = "t";
export const SESSION_COOKIE_PREFIX = "orbit_sid_";
export const CSRF_HEADER = "x-orbit-csrf";
export const AUTH_TOKEN_BYTES = 24;
const TOKEN_LENGTH = Math.ceil(AUTH_TOKEN_BYTES * 4 / 3);
export const loginTokenHash = (t: string): string => createHash("sha256").update(t).digest("hex");

const TOKEN_CHARS = "[A-Za-z0-9_-]";
const tokenRuns = new RegExp(`${TOKEN_CHARS}{${TOKEN_LENGTH},}`, "g");
// Explicit Orbit fields can also contain a clipped token copied from another surface.
const authShapes = [
  new RegExp(`(?<![\\w./%-])(http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::[0-9]{1,5})?${LOGIN_PATH}\\?${LOGIN_TOKEN_PARAM}=)(${TOKEN_CHARS}+)`, "g"),
  new RegExp(`(?<![\\w./%-])(${LOGIN_PATH}\\?${LOGIN_TOKEN_PARAM}=)(${TOKEN_CHARS}{1,${TOKEN_LENGTH}})(?!${TOKEN_CHARS})`, "g"),
  new RegExp(`(?<![\\w.-])(${SESSION_COOKIE_PREFIX}[0-9]+[ \\t]*=[ \\t]*)(${TOKEN_CHARS}+)`, "g"),
  new RegExp(`(?<![\\w.-])(${CSRF_HEADER}:[ \\t]*)(${TOKEN_CHARS}+)`, "gi"),
];

function maskAuthShape(match: string, prefix: string, token: string): string {
  const looksLikeToken = token.length >= 16 || (token.length >= 6 && /[A-Za-z]/.test(token) && /[0-9]/.test(token));
  return looksLikeToken ? `${prefix}${MASKED_SECRET}` : match;
}

type SessionSecrets = () => Iterable<string>;
const sessionSecrets = new WeakMap<App, Set<SessionSecrets>>();

export function registerSessionSecrets(app: App, source: SessionSecrets): () => void {
  const sources = sessionSecrets.get(app) ?? new Set<SessionSecrets>();
  sources.add(source);
  sessionSecrets.set(app, sources);
  return () => { sources.delete(source); };
}

/** The CLI may mint links in a different process, so read the shared hashes. */
function activeLoginHashes(app: App): ReadonlySet<string> {
  if (!one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'web_tokens'")) return new Set();
  const rows = all<{ token_hash: string }>(app.db, "SELECT token_hash FROM web_tokens WHERE used_at IS NULL AND expires_at >= ?", app.now().toISOString());
  return new Set(rows.map((row) => row.token_hash));
}

/** Use one masker per synchronous response. Read login hashes only on the first candidate. */
export function orbitAuthMasker(app: App): (text: string) => string {
  let hashes: ReadonlySet<string> | undefined;
  return (text) => {
    let out = text;
    for (const re of authShapes) out = out.replace(re, maskAuthShape);
    const runs = out.match(tokenRuns);
    if (!runs) return out;
    // Only a complete run can be a pasted login token. Live session values are
    // already available in memory and can still be matched inside a longer run.
    const candidates = runs.filter((word) => word.length === TOKEN_LENGTH);
    const values: string[] = [];
    if (candidates.length > 0) {
      const active = hashes ??= activeLoginHashes(app);
      if (active.size > 0) {
        for (const candidate of new Set(candidates)) if (active.has(loginTokenHash(candidate))) values.push(candidate);
      }
    }
    for (const source of sessionSecrets.get(app) ?? []) {
      for (const value of source()) if (out.includes(value)) values.push(value);
    }
    return values.length > 0 ? outputMasker(values)(out) : out;
  };
}

export function maskOrbitAuth(app: App, text: string): string {
  return orbitAuthMasker(app)(text);
}
