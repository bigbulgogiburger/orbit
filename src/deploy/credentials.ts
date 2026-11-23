import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { getProject } from "../org/projects.ts";
import { assertNameFree, assertTunnelSource, ensureDeploy, getTarget, owner, parseSpec, saveTarget, fail } from "./store.ts";
import type { Target, TargetSpec } from "./types.ts";
import { looksLikeJenkinsToken, matchesJenkinsToken, parameterMask, PARAMETER_MASK, someParameterValue } from "./parameter-secrets.ts";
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
function notDeleting(app: App, id: string): Target {
  const target = getTarget(app, id);
  if (target.deleting) fail("TARGET_DELETING");
  return target;
}
export const setSecret = (app: App, id: string, field: unknown, value: unknown, personId: string): Promise<void> => serialTarget(id, () => setSecretNow(app, id, field, value, personId));
export const clearSecret = (app: App, id: string, field: unknown, personId: string): Promise<void> => serialTarget(id, () => clearSecretNow(app, id, field, personId));
async function setSecretNow(app: App, id: string, field: unknown, value: unknown, personId: string): Promise<void> {
  owner(app, personId); const { parameters } = notDeleting(app, id); const f = fieldOf(field);
  if (typeof value !== "string" || value.length < 1 || value.length > 1023 || /[\x00\r\n]/.test(value) || f === "username" && value.includes(":")) throw new OrbitError("BAD_INPUT", "시크릿 저장소 값 형식 오류");
  if (f === "username" || someParameterValue(parameters, () => true)) {
    const current = await targetSecretSnapshot(app, id);
    // A damaged old token may be replaced. The new token still needs its username to check all forms.
    if (f === "token" ? current.username === undefined : !current.known) holdVaultCheck();
    if (current.token && value !== current[f]) assertCurrentTokenAbsent(parameters, current);
    const token = f === "token" ? value : current.token;
    const username = f === "username" ? value : current.username;
    if (token) assertPublicParameters(parameters, tokenMatcher(token, username ?? null));
  }
  try { await app.vault.set(secretRef(id, f), value); } catch { fail("VAULT_UNAVAILABLE"); }
  tx(app.db, () => { notDeleting(app, id); const t = getTarget(app, id); t.credentialRevision++; t.version++; t.enabled = false; saveTarget(app, t); audit(app, "person:" + personId, "deploy.secret.set", id, { field: f }); });
}
async function clearSecretNow(app: App, id: string, field: unknown, personId: string): Promise<void> {
  owner(app, personId); notDeleting(app, id); const f = fieldOf(field);
  const current = await targetSecretSnapshot(app, id);
  if (!current.known) holdVaultCheck();
  assertCurrentTokenAbsent(getTarget(app, id).parameters, current);
  try { await app.vault.delete(secretRef(id, f)); } catch { fail("VAULT_UNAVAILABLE"); }
  tx(app.db, () => { notDeleting(app, id); const t = getTarget(app, id); t.credentialRevision++; t.version++; t.enabled = false; saveTarget(app, t); audit(app, "person:" + personId, "deploy.secret.clear", id, { field: f }); });
}
function credentialForms(token: string, username: string | null): string[] {
  const basic = Buffer.from((username ?? "") + ":" + token).toString("base64");
  const tokenValues = [token, Buffer.from(token).toString("base64"), ...(username ? [basic, username + ":" + token] : [])];
  const forms = [...new Set(tokenValues.flatMap(v => [v, encodeURIComponent(v)]))]; // GUARD:deploy-r1-token-forms
  return forms;
}

export async function credentials(app: App, id: string): Promise<{ authorization: string; values: string[]; tokenValues: string[]; matchesToken: (value: string) => boolean }> {
  try {
    const username = await app.vault.get(secretRef(id, "username")), token = await app.vault.get(secretRef(id, "token"));
    if (!username || !token || /[\x00\r\n:]/.test(username) || /[\x00\r\n]/.test(token)) fail("CREDENTIALS_MISSING");
    const basic = Buffer.from(username + ":" + token).toString("base64");
    const forms = credentialForms(token, username);
    return { authorization: "Basic " + basic, values: [username, ...forms], tokenValues: forms, matchesToken: value => matchesJenkinsToken(value, token, forms) };
  } catch (e) { if (e instanceof OrbitError && e.message === "CREDENTIALS_MISSING") throw e; return fail("CREDENTIALS_UNAVAILABLE"); }
}

async function readSetting(app: App, id: string, field: SecretField): Promise<string | null | undefined> {
  try { return await app.vault.get(secretRef(id, field)); } catch { return undefined; }
}

const present = (value: string | null | undefined): boolean | null => value === undefined ? null : !!value;

export async function presence(app: App, id: string): Promise<{ token: boolean | null; username: boolean | null }> {
  return { token: present(await readSetting(app, id, "token")), username: present(await readSetting(app, id, "username")) };
}

export async function targetSecretSnapshot(app: App, id: string) {
  const token = await readSetting(app, id, "token"), username = await readSetting(app, id, "username");
  return {
    presence: { token: present(token), username: present(username) },
    token, username,
    matches: token ? tokenMatcher(token, username ?? null) : () => false,
    known: token !== undefined && (!token || username !== undefined),
  };
}

type TargetSecrets = Awaited<ReturnType<typeof targetSecretSnapshot>>;

// A partial vault cleanup can remove the username while leaving the token readable.
function containsBasicToken(value: string, token: string): boolean {
  const encoded = value.replace(/%2b|%2f|%3d/gi, part => decodeURIComponent(part));
  const password = Buffer.from(token);
  return (encoded.match(/[a-z0-9+/]+={0,2}/gi) ?? []).some(candidate => {
    const pair = Buffer.from(candidate, "base64");
    const colon = pair.indexOf(0x3a);
    return colon > 0 && pair.subarray(colon + 1).equals(password) && pair.toString("base64") === candidate;
  });
}

function tokenMatcher(token: string, username: string | null): (value: string) => boolean {
  const forms = credentialForms(token, username);
  return value => matchesJenkinsToken(value, token, forms) || username === null && containsBasicToken(value, token);
}

export function holdVaultCheck(): never {
  throw new OrbitError("HOLD", "OS 자격 증명 저장소를 읽지 못해 확인할 수 없어요 - 잠시 뒤 다시 저장해 주세요");
}

function assertCurrentTokenAbsent(parameters: TargetSpec["parameters"], secrets: TargetSecrets): void {
  if (someParameterValue(parameters, secrets.matches)) {
    throw new OrbitError("BAD_INPUT", "파라미터에 지금 토큰이 들어 있어요 - 먼저 빼 주세요");
  }
}

export function assertPublicParameters(parameters: TargetSpec["parameters"], matches: (value: string) => boolean): void {
  if (someParameterValue(parameters, value => matches(value) || looksLikeJenkinsToken(value))) {
    throw new OrbitError("BAD_INPUT", "고정값·선택값에는 Jenkins 토큰을 넣을 수 없어요 - 토큰은 시크릿 저장소에 넣고 파라미터에는 일반 값만 적어 주세요");
  }
}

export async function createTarget(app: App, input: Record<string, unknown>, personId: string): Promise<Target> {
  owner(app, personId);
  ensureDeploy(app);
  const spec = parseSpec(input);
  assertUniqueEnumValues(spec.parameters);
  // A new target ID has no registered credential. The token shape check needs no vault.
  assertPublicParameters(spec.parameters, () => false);
  const t: Target = { ...spec, id: newId("dpt", app.now()), version: 1, credentialRevision: 0, configHash: null, enabled: false };
  tx(app.db, () => {
    owner(app, personId);
    getProject(app, spec.projectId);
    assertTunnelSource(app, spec);
    assertNameFree(app, spec.projectId, spec.name);
    run(app.db, "INSERT INTO deploy_targets VALUES (?,?)", t.id, JSON.stringify(t));
    app.bus.emit("deploy", { id: t.id, projectId: t.projectId });
  });
  audit(app, "person:" + personId, "deploy.target", t.id, { version: t.version });
  return t;
}

function assertUniqueEnumValues(parameters: TargetSpec["parameters"]): void {
  for (const rule of Object.values(parameters)) {
    if (rule.kind === "enum" && new Set(rule.values).size !== rule.values.length) {
      throw new OrbitError("BAD_INPUT", "같은 선택값은 한 번만 적어 주세요", { field: "parameters" });
    }
  }
}

const parameterHidden = (matches: TargetSecrets["matches"], value: string): boolean =>
  matches(value) || looksLikeJenkinsToken(value);

/** Restore only verified placeholders and return the submitted values that still need a secret check. */
export function restoreMaskedParameters(parameters: TargetSpec["parameters"], target: Target, secrets: TargetSecrets): TargetSpec["parameters"] {
  const shownMask = parameterMask(secrets.matches);
  const isMask = (value: string) => value === PARAMETER_MASK || value === shownMask;
  const wasHidden = (value: string) => parameterHidden(secrets.matches, value);
  const supplied = { ...parameters };
  for (const [name, rule] of Object.entries(parameters)) {
    const prior = target.parameters[name];
    if (rule.kind === "fixed" && prior?.kind === "fixed" && isMask(rule.value) && wasHidden(prior.value)) {
      rule.value = prior.value;
      delete supplied[name];
    }
    if (rule.kind === "enum" && prior?.kind === "enum" && rule.values.some(isMask)) {
      const hidden = prior.values.map(wasHidden);
      if (!hidden.some(Boolean)) continue;
      if (prior.values.length !== rule.values.length ||
          hidden.some((masked, index) => masked && !isMask(rule.values[index]!))) {
        throw new OrbitError("BAD_INPUT",
          "가린 값이 있는 선택지는 가린 줄을 그대로 두고 고쳐요. 바꾸려면 가린 값까지 모두 실제 값으로 다시 넣어 주세요",
          { field: "parameters" });
      }
      supplied[name] = { kind: "enum", values: rule.values.filter((_value, index) => !hidden[index]) };
      rule.values = rule.values.map((value, index) => hidden[index] ? prior.values[index]! : value);
    }
  }
  assertUniqueEnumValues(parameters);
  return supplied;
}

export function publicTarget<T extends Target>(target: T, matches: TargetSecrets["matches"]): T {
  const hidden = parameterMask(matches);
  const mask = (value: string) => parameterHidden(matches, value) ? hidden : value;
  const parameters = Object.fromEntries(Object.entries(target.parameters).map(([name, rule]) => [
    name, rule.kind === "fixed" ? { ...rule, value: mask(rule.value) }
      : rule.kind === "enum" ? { ...rule, values: rule.values.map(mask) } : rule,
  ]));
  return { ...target, parameters };
}
