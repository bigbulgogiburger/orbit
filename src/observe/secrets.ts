import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { secretValues } from "../runner/secrets.ts";
import type { Connection, Source } from "./types.ts";

export const SECRET_FIELDS = ["password", "key", "passphrase", "access-id", "secret-key"] as const;
export type SecretField = typeof SECRET_FIELDS[number];
export const secretRef = (id: string, field: SecretField): string => `observe/${id}/${field}`;
export function fieldsFor(c: Connection): SecretField[] {
  if (c.kind === "cloudwatch") return c.auth.kind === "keys" ? ["access-id", "secret-key"] : [];
  if (!("auth" in c.target)) return [];
  const a = c.target.auth;
  return [
    ...(a.kind === "password" ? ["password" as const] : []),
    ...(a.kind === "key-content" ? ["key" as const] : []),
    ...((a.kind === "key-file" || a.kind === "key-content") && a.passphrase
      ? ["passphrase" as const] : []),
  ];
}
export async function vaultReady(app: App): Promise<void> {
  try { if ((await app.vault.status()).ok) return; } catch { /* fixed error only */ }
  throw new OrbitError("HOLD", "금고 준비 안 됨 → 막힘");
}
const queues = new WeakMap<App, Map<string, Promise<unknown>>>();
export async function withSourceSecrets<T>(app: App, id: string, action: () => Promise<T>): Promise<T> {
  const map = queues.get(app) ?? new Map<string, Promise<unknown>>();
  queues.set(app, map);
  const next = (map.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
  map.set(id, next);
  try { return await next; } finally { if (map.get(id) === next) map.delete(id); }
}
export function validateSecret(field: SecretField, value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length < 4 || value.includes("\0") ||
    Buffer.byteLength(value) > (field === "key" ? 64_000 : 1023) ||
    (field !== "key" && /[\r\n]/.test(value)) ||
    (field === "key" && !/^-----BEGIN ((?:OPENSSH |RSA |EC |ENCRYPTED )?)PRIVATE KEY-----\r?\n[\s\S]+-----END \1PRIVATE KEY-----\s*$/.test(value))) {
    throw new OrbitError("BAD_INPUT", "비밀 값의 형식·크기를 확인하세요(키 64KB, 그 밖 1023바이트 이하)");
  }
}
export type CredentialSnapshot = {
  fields: Partial<Record<SecretField, string>>;
  defaults: Record<string, string>;
  values: string[];
};
/** One vault get per field for the whole read/probe/diagnosis/action. */
export async function loadCredentials(app: App, s: Source): Promise<CredentialSnapshot> {
  return withSourceSecrets(app, s.id, async () => {
    const fields: CredentialSnapshot["fields"] = {};
    const expected = fieldsFor(s.connection);
    if (expected.length) await vaultReady(app);
    for (const field of expected) {
      let value: string | null;
      try { value = await app.vault.get(secretRef(s.id, field)); }
      catch { throw new OrbitError("HOLD", "금고 준비 안 됨 — 인증을 읽지 못했어요"); }
      if (!value) throw new OrbitError("HOLD", "금고에 필요한 인증이 없다 → 막힘");
      validateSecret(field, value);
      fields[field] = value;
    }
    const defaults: Record<string, string> = {};
    if (s.connection.kind === "cloudwatch" && s.connection.auth.kind === "default") {
      for (const k of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"]) {
        if (app.env[k]) defaults[k] = app.env[k]!;
      }
    }
    return { fields, defaults,
      values: [...secretValues(app.env), ...Object.values(fields), ...Object.values(defaults)] };
  });
}
