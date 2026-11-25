import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { registeredSecretValues } from "../core/hooks.ts";
import { secretValues } from "../runner/secrets.ts";
import type { VaultStatus } from "../vault/index.ts";
import type { Connection, Source, TemplateSpec } from "./types.ts";

export const SECRET_FIELDS = ["password", "key", "passphrase", "access-id", "secret-key", "session-token"] as const;
export type SecretField = typeof SECRET_FIELDS[number];
export const secretRef = (id: string, field: SecretField): string => `observe/${id}/${field}`;
export function fieldsFor(c: Connection, spec?: TemplateSpec): SecretField[] {
  switch (c.kind) {
    case "cli-template": return c.auth.kind === "keys" ? [...new Set(spec ? spec.env.map(e => e.field) : ["access-id" as const, "secret-key" as const])] : [];
    case "cloudwatch": return c.auth.kind === "keys" ? ["access-id", "secret-key"] : [];
    case "ssh": break;
    default: throw new OrbitError("HOLD", "모르는 소스 종류");
  }
  if (!("auth" in c.target)) return [];
  const a = c.target.auth;
  return [
    ...(a.kind === "password" ? ["password" as const] : []),
    ...(a.kind === "key-content" ? ["key" as const] : []),
    ...((a.kind === "key-file" || a.kind === "key-content") && a.passphrase
      ? ["passphrase" as const] : []),
  ];
}
export const VAULT_TOOL_MISSING_TEXT = "시크릿 저장소 도구를 찾지 못했어요. 이 PC에 도구를 설치하고 Orbit을 다시 시작해 주세요";
export async function vaultReady(app: App): Promise<void> {
  let status: VaultStatus | undefined;
  try { status = await app.vault.status(); } catch { /* fixed error only */ }
  if (status?.ok) return;
  const message = status?.reasonCode === "vault_tool_missing" ? VAULT_TOOL_MISSING_TEXT : "시크릿 저장소 준비 안 됨 → 막힘";
  throw new OrbitError("HOLD", message, { next: "secrets" });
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
    throw new OrbitError("BAD_INPUT", "비밀 값의 형식과 크기를 확인해 주세요. 키는 64KB, 그 밖의 값은 1023바이트까지예요");
  }
}
export type CredentialSnapshot = {
  fields: Partial<Record<SecretField, string>>;
  defaults: Record<string, string>;
  values: string[];
};
/** One vault get per field for the whole read/probe/diagnosis/action. */
export async function loadCredentials(app: App, s: Source, spec?: TemplateSpec): Promise<CredentialSnapshot> {
  return withSourceSecrets(app, s.id, async () => {
    const fields: CredentialSnapshot["fields"] = {};
    const expected = fieldsFor(s.connection, spec);
    // Drafts have no spec yet. Mask all source fields, including credentials left
    // after switching to CLI login; absence is safe only after a successful read.
    const optional: SecretField[] = s.connection.kind === "cli-template" && !spec ? SECRET_FIELDS.filter(f => !expected.includes(f)) : [];
    if (expected.length || optional.length) await vaultReady(app);
    for (const field of [...expected, ...optional]) {
      let value: string | null;
      try { value = await app.vault.get(secretRef(s.id, field)); }
      catch { throw new OrbitError("HOLD", "시크릿 저장소 준비 안 됨 - 인증을 읽지 못했어요", { next: "secrets" }); }
      if (!value && optional.includes(field)) continue;
      if (!value) throw new OrbitError("HOLD", `시크릿 저장소에 필요한 인증이 없어요 - ${field} 가 비어 있어요`, { next: "secrets" });
      validateSecret(field, value);
      fields[field] = value;
    }
    const defaults: Record<string, string> = {};
    if (s.connection.kind === "cloudwatch" && s.connection.auth.kind === "default") {
      for (const k of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"]) {
        if (app.env[k]) defaults[k] = app.env[k]!;
      }
    }
    if (s.connection.kind === "cli-template" && s.connection.auth.kind === "cli-login") {
      const names = { aws: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE"], azure: ["AZURE_CONFIG_DIR"], gcp: ["CLOUDSDK_CONFIG"], ncp: [] as string[], nhn: [] as string[] }[s.connection.cloud];
      for (const name of names) if (app.env[name]) defaults[name] = app.env[name]!;
    }
    return { fields, defaults,
      values: [...secretValues(app.env, registeredSecretValues(app)), ...Object.values(fields), ...Object.values(defaults)] };
  });
}
