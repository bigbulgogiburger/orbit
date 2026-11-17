import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { getTarget, owner, saveTarget, fail } from "./store.ts";
export type SecretField = "token" | "username";
export const secretRef = (id: string, field: SecretField): string => "deploy/" + id + "/" + field;
function fieldOf(v: unknown): SecretField {
  if (v !== "token" && v !== "username") throw new OrbitError("BAD_INPUT", "시크릿 저장소 입력 칸 오류");
  return v;
}
const chains = new Map<string, Promise<unknown>>();
/** 한 대상의 금고 쓰기(넣기·지우기·대상 삭제)를 한 줄로 세운다 — 삭제 중에 넣은 값이 금고에 홀로 남지 않게(ORB-222). 데몬은 한 프로세스다. */
export function serialTarget<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  chains.set(id, tail);
  void tail.then(() => { if (chains.get(id) === tail) chains.delete(id); });
  return next;
}
function notDeleting(app: App, id: string): void { if (getTarget(app, id).deleting) fail("TARGET_DELETING"); }
export const setSecret = (app: App, id: string, field: unknown, value: unknown, personId: string): Promise<void> => serialTarget(id, () => setSecretNow(app, id, field, value, personId));
export const clearSecret = (app: App, id: string, field: unknown, personId: string): Promise<void> => serialTarget(id, () => clearSecretNow(app, id, field, personId));
async function setSecretNow(app: App, id: string, field: unknown, value: unknown, personId: string): Promise<void> {
  owner(app, personId); notDeleting(app, id); const f = fieldOf(field);
  if (typeof value !== "string" || value.length < 1 || value.length > 1023 || /[\x00\r\n]/.test(value) || f === "username" && value.includes(":")) throw new OrbitError("BAD_INPUT", "시크릿 저장소 값 형식 오류");
  try { await app.vault.set(secretRef(id, f), value); } catch { fail("VAULT_UNAVAILABLE"); }
  tx(app.db, () => { notDeleting(app, id); const t = getTarget(app, id); t.credentialRevision++; t.version++; t.enabled = false; saveTarget(app, t); audit(app, "person:" + personId, "deploy.secret.set", id, { field: f }); });
}
async function clearSecretNow(app: App, id: string, field: unknown, personId: string): Promise<void> {
  owner(app, personId); notDeleting(app, id); const f = fieldOf(field);
  try { await app.vault.delete(secretRef(id, f)); } catch { fail("VAULT_UNAVAILABLE"); }
  tx(app.db, () => { notDeleting(app, id); const t = getTarget(app, id); t.credentialRevision++; t.version++; t.enabled = false; saveTarget(app, t); audit(app, "person:" + personId, "deploy.secret.clear", id, { field: f }); });
}
export async function credentials(app: App, id: string): Promise<{ authorization: string; values: string[]; tokenValues: string[] }> {
  try {
    const username = await app.vault.get(secretRef(id, "username")), token = await app.vault.get(secretRef(id, "token"));
    if (!username || !token || /[\x00\r\n:]/.test(username) || /[\x00\r\n]/.test(token)) fail("CREDENTIALS_MISSING");
    const basic = Buffer.from(username + ":" + token).toString("base64");
    const tokenValues = [token, Buffer.from(token).toString("base64"), basic, username + ":" + token];
    const forms = [...new Set(tokenValues.flatMap(v => [v, encodeURIComponent(v)]))]; // GUARD:deploy-r1-token-forms
    return { authorization: "Basic " + basic, values: [username, ...forms], tokenValues: forms };
  } catch (e) { if (e instanceof OrbitError && e.message === "CREDENTIALS_MISSING") throw e; return fail("CREDENTIALS_UNAVAILABLE"); }
}
export async function presence(app: App, id: string): Promise<{ token: boolean | null; username: boolean | null }> {
  const out: { token: boolean | null; username: boolean | null } = { token: null, username: null };
  for (const f of ["token", "username"] as const) try { out[f] = !!await app.vault.get(secretRef(id, f)); } catch { /* unknown is not absent */ }
  return out;
}
