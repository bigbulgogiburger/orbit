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
  new RegExp(`(?<![\\w./%-])(http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::[0-9]{1,5})?${LOGIN_PATH}\\?${LOGIN_TOKEN_PARAM}=)${TOKEN_CHARS}+`, "g"),
  new RegExp(`(?<![\\w./%-])(${LOGIN_PATH}\\?${LOGIN_TOKEN_PARAM}=)${TOKEN_CHARS}{${TOKEN_LENGTH}}(?!${TOKEN_CHARS})`, "g"),
  new RegExp(`(?<![\\w.-])(${SESSION_COOKIE_PREFIX}[0-9]+[ \\t]*=[ \\t]*)${TOKEN_CHARS}+`, "g"),
  new RegExp(`(?<![\\w.-])(${CSRF_HEADER}:[ \\t]*)${TOKEN_CHARS}+`, "gi"),
];

type SessionSecrets = () => Iterable<string>;
const sessionSecrets = new WeakMap<App, Set<SessionSecrets>>();

export function registerSessionSecrets(app: App, source: SessionSecrets): () => void {
  const sources = sessionSecrets.get(app) ?? new Set<SessionSecrets>();
  sources.add(source);
  sessionSecrets.set(app, sources);
  return () => { sources.delete(source); };
}

/** The CLI may mint links in a different process. Match against the shared hashes without storing raw links. */
function loginSecretsIn(app: App, candidates: string[]): string[] {
  if (!one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'web_tokens'")) return [];
  const rows = all<{ token_hash: string }>(app.db, "SELECT token_hash FROM web_tokens WHERE used_at IS NULL AND expires_at >= ?", app.now().toISOString());
  if (rows.length === 0) return [];
  const hashes = new Set(rows.map((row) => row.token_hash));
  return [...new Set(candidates)].filter((token) => hashes.has(loginTokenHash(token)));
}

export function maskOrbitAuth(app: App, text: string): string {
  let out = text;
  for (const re of authShapes) out = out.replace(re, `$1${MASKED_SECRET}`);
  const runs = out.match(tokenRuns);
  if (!runs) return out;
  // Only a complete run can be a pasted login token. Live session values are
  // already available in memory and can still be matched inside a longer run.
  const candidates = runs.filter((word) => word.length === TOKEN_LENGTH);
  const values = candidates.length === 0 ? [] : loginSecretsIn(app, candidates);
  for (const source of sessionSecrets.get(app) ?? []) {
    for (const value of source()) if (out.includes(value)) values.push(value);
  }
  return values.length > 0 ? outputMasker(values)(out) : out;
}
