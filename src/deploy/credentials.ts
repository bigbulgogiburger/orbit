import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { getProject } from "../org/projects.ts";
import { assertNameFree, assertOrder, assertTunnelSource, ensureDeploy, getTarget, owner, parseSpec, saveTarget, settingsLocked, fail } from "./store.ts";
import type { ParameterRule, Target, TargetSpec } from "./types.ts";
import { looksLikeJenkinsToken, matchesJenkinsToken, parameterMask, PARAMETER_MASK, PARAMETER_UNVERIFIED, someParameterValue } from "./parameter-secrets.ts";
export type SecretField = "token" | "username";
export const secretRef = (id: string, field: SecretField): string => "deploy/" + id + "/" + field;
function fieldOf(v: unknown): SecretField {
  if (v !== "token" && v !== "username") throw new OrbitError("BAD_INPUT", "시크릿 저장소 입력 칸 오류");
  return v;
}
const chains = new Map<string, Promise<unknown>>();
/** 한 대상의 금고 쓰기(넣기·지우기·대상 삭제)를 한 줄로 세운다 - 삭제 중에 넣은 값이 금고에 홀로 남지 않게(ORB-222). 데몬은 한 프로세스다. */
export function serialTarget<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  chains.set(id, tail);
  void tail.then(() => { if (chains.get(id) === tail) chains.delete(id); });
  return next;
}
/** 여러 대상의 줄을 이름 순서로 모두 잡고 fn 을 부른다(#435 목록 읽기). 다른 길은 줄을 하나만 잡으니 순서만 같으면 서로 막히지 않는다. */
export function serialTargets<T>(ids: readonly string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(ids)].sort();
  const step = (i: number): Promise<T> => i === sorted.length ? fn() : serialTarget(sorted[i]!, () => step(i + 1));
  return step(0);
}
function notDeleting(app: App, id: string): Target {
  const target = getTarget(app, id);
  if (target.deleting) fail("TARGET_DELETING");
  return target;
}
export const setSecret = (app: App, id: string, field: unknown, value: unknown, personId: string, version?: number): Promise<number> => serialTarget(id, () => setSecretNow(app, id, field, value, personId, version));
export const clearSecret = (app: App, id: string, field: unknown, personId: string): Promise<void> => serialTarget(id, () => clearSecretNow(app, id, field, personId));
async function setSecretNow(app: App, id: string, field: unknown, value: unknown, personId: string, version?: number): Promise<number> {
  owner(app, personId); const target = notDeleting(app, id); const { parameters } = target; const f = fieldOf(field);
  if (version !== undefined && target.version !== version) fail("SETTINGS_CHANGED");
  if (typeof value !== "string" || value.length < 1 || value.length > 1023 || /[\x00\r\n]/.test(value) || f === "username" && value.includes(":")) throw new OrbitError("BAD_INPUT", "시크릿 저장소 값 형식 오류");
  let retained = false;
  if (f === "username" || someParameterValue(parameters, () => true)) {
    const current = await targetSecretSnapshot(app, id);
    // A damaged old token may be replaced. The new token still needs its username to check all forms.
    if (f === "token" ? current.username === undefined : !current.known) holdVaultCheck();
    retained = value !== current[f] && canRetainCurrentToken(app, target, f, current);
    const token = f === "token" ? value : current.token;
    const username = f === "username" ? value : current.username;
    const knownRetired = retainedRuleTokenMatcher(target);
    if (token) assertPublicParameters(parameters, tokenMatcher(token, username ?? null),
      ruleValue => knownRetired(ruleValue) || retained && current.matches(ruleValue));
    if (retained) rememberCurrentTokenSlots(app, id, current.matches);
  }
  try { await app.vault.set(secretRef(id, f), value); } catch { fail("VAULT_UNAVAILABLE"); }
  return finishSecretChange(app, id, f, personId, "deploy.secret.set", retained);
}
async function clearSecretNow(app: App, id: string, field: unknown, personId: string): Promise<void> {
  owner(app, personId); const target = notDeleting(app, id); const f = fieldOf(field);
  const current = await targetSecretSnapshot(app, id);
  if (!current.known) holdVaultCheck();
  const retained = canRetainCurrentToken(app, target, f, current);
  if (retained) rememberCurrentTokenSlots(app, id, current.matches);
  try { await app.vault.delete(secretRef(id, f)); } catch { fail("VAULT_UNAVAILABLE"); }
  finishSecretChange(app, id, f, personId, "deploy.secret.clear", retained);
}
function finishSecretChange(app: App, id: string, field: SecretField, personId: string, action: string, retained: boolean): number {
  return tx(app.db, () => {
    const t = notDeleting(app, id);
    t.credentialRevision++; t.version++; t.enabled = false; saveTarget(app, t);
    audit(app, "person:" + personId, action, id, { field, ...(retained ? { retainedRuleToken: "옛 토큰이 규칙에 남음" } : {}) });
    return t.version;
  });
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

type Read = string | null | undefined; // 값 · 없음 · 읽지 못함(확인 불가)
const snapshotOf = (token: Read, username: Read) => ({
  presence: { token: present(token), username: present(username) },
  token, username,
  matches: token ? tokenMatcher(token, username ?? null) : () => false,
  known: token !== undefined && (!token || username !== undefined),
});

type TargetSecrets = ReturnType<typeof snapshotOf>;

/**
 * 여러 대상의 사용자 이름·토큰을 한 번에 읽는다(#435). 금고가 여러 개 읽기(getMany)를 가지면 금고 호출 한 번,
 * 아니면 대상마다 차례로 읽고 대상 사이마다 stop 을 부른다. 읽지 못한 칸은 undefined 로 남는다(없음으로 바꾸지 않는다).
 * 값은 이 요청의 결과에만 담고 따로 들고 있지 않는다.
 */
export async function targetSecretSnapshots(app: App, ids: readonly string[], stop?: () => void): Promise<Map<string, TargetSecrets>> {
  const out = new Map<string, TargetSecrets>();
  if (app.vault.getMany) {
    stop?.();
    const refs = ids.flatMap(id => [secretRef(id, "token"), secretRef(id, "username")]);
    // 금고에는 던지지 않는 멈춤 확인만 넘기고(항목 사이마다 봄), 끊김은 읽은 뒤 여기서 다시 던진다 - 잘린 목록을 돌려주지 않게(#429 · #435 리뷰).
    const halted = (): boolean => { try { stop?.(); return false; } catch { return true; } };
    let values: Read[] = [];
    try { values = await app.vault.getMany(refs, halted); } catch { /* 모두 확인 불가 */ }
    stop?.();
    if (values.length !== refs.length) values = refs.map(() => undefined);
    ids.forEach((id, i) => out.set(id, snapshotOf(values[2 * i], values[2 * i + 1])));
    return out;
  }
  for (const id of ids) {
    stop?.();
    const token = await readSetting(app, id, "token"), username = await readSetting(app, id, "username");
    out.set(id, snapshotOf(token, username));
  }
  return out;
}

/**
 * 쓰기 길(토큰 넣기 · 지우기 · 대상 고치기)의 읽기는 main 처럼 get 을 하나씩 부른다(#435 리뷰). 한 칸이라도 못 읽으면 금고가 잠깐(30초) 닫혀
 * 뒤 칸도 확인 불가가 되고 그 쓰기는 HOLD 다 - 읽지 못한 것을 없음처럼 다루지 않는다. 칸 단위로 느슨한 것은 읽기만 하는 목록(targetSecretSnapshots)뿐.
 */
export async function targetSecretSnapshot(app: App, id: string): Promise<TargetSecrets> {
  const token = await readSetting(app, id, "token"), username = await readSetting(app, id, "username");
  return snapshotOf(token, username);
}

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

function canRetainCurrentToken(app: App, target: Target, field: SecretField, secrets: TargetSecrets): boolean {
  if (!someParameterValue(target.parameters, secrets.matches)) return false;
  if (field !== "token" || !settingsLocked(app, target.id)) {
    throw new OrbitError("BAD_INPUT", "파라미터에 지금 토큰이 들어 있어요 - 먼저 빼 주세요");
  }
  return true;
}

export function assertPublicParameters(parameters: TargetSpec["parameters"], matches: (value: string) => boolean, allowRetainedShape?: (value: string) => boolean): void {
  if (someParameterValue(parameters, value => matches(value) || looksLikeJenkinsToken(value) && !allowRetainedShape?.(value))) {
    throw new OrbitError("BAD_INPUT", "고정값·선택값에는 Jenkins 토큰을 넣을 수 없어요 - 토큰은 시크릿 저장소에 넣고 파라미터에는 일반 값만 적어 주세요");
  }
}

const ruleValues = (rule: ParameterRule | undefined): readonly string[] =>
  rule?.kind === "fixed" ? [rule.value] : rule?.kind === "enum" ? rule.values : [];

export function retainedRuleTokenMatcher(target: Target): (value: string) => boolean {
  const values = new Set(target.retiredTokenSlots?.map(({ name, index }) => ruleValues(target.parameters[name])[index]));
  return value => values.has(value);
}

function updateRetiredTokenSlots(target: Target, parameters: TargetSpec["parameters"], matches: (value: string) => boolean): void {
  const slots = Object.entries(parameters).flatMap(([name, rule]) =>
    ruleValues(rule).flatMap((value, index) => matches(value) ? [{ name, index }] : []));
  if (slots.length) target.retiredTokenSlots = slots;
  else delete target.retiredTokenSlots;
}

export function keepRetiredTokenSlots(target: Target, parameters: TargetSpec["parameters"]): void {
  if (target.retiredTokenSlots) updateRetiredTokenSlots(target, parameters, retainedRuleTokenMatcher(target));
}

function rememberCurrentTokenSlots(app: App, id: string, matches: (value: string) => boolean): void {
  // Persist positions before the vault value disappears so a partial write cannot expose an old value.
  const target = getTarget(app, id);
  const retained = retainedRuleTokenMatcher(target);
  updateRetiredTokenSlots(target, target.parameters, value => retained(value) || matches(value));
  saveTarget(app, target);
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
    assertOrder(app, spec);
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
export function restoreMaskedParameters(parameters: TargetSpec["parameters"], target: Target, matches: TargetSecrets["matches"]): TargetSpec["parameters"] {
  const shownMask = parameterMask(matches);
  const isMask = (value: string) => value === PARAMETER_MASK || value === shownMask;
  const isHidden = (value: string) => parameterHidden(matches, value);
  const supplied = { ...parameters };
  const unverifiedSlot = () => new OrbitError("BAD_INPUT",
    "토큰을 확인하지 못해 가린 값은 그 자리에 그대로 두고 고쳐요. 목록을 다시 읽은 뒤 고쳐 주세요", { field: "parameters" });
  for (const [name, rule] of Object.entries(parameters)) {
    const prior = target.parameters[name];
    // 토큰을 확인하지 못해 가렸던 자리(#435 리뷰 4)는 금고 상태와 상관없이 그 자리의 옛 값을 그대로 둔다 - 옛 값은 이미 저장된 것이라 다시 검사하지 않는다.
    if (rule.kind === "fixed" && rule.value === PARAMETER_UNVERIFIED) {
      if (prior?.kind !== "fixed") throw unverifiedSlot();
      rule.value = prior.value;
      delete supplied[name];
      continue;
    }
    if (rule.kind === "enum" && rule.values.includes(PARAMETER_UNVERIFIED)) {
      if (prior?.kind !== "enum" || prior.values.length !== rule.values.length) throw unverifiedSlot();
      const kept = rule.values.map(value => value === PARAMETER_UNVERIFIED);
      rule.values = rule.values.map((value, index) => kept[index] ? prior.values[index]! : value);
      const fresh = rule.values.filter((_value, index) => !kept[index]);
      if (fresh.length) supplied[name] = { kind: "enum", values: fresh };
      else delete supplied[name];
      continue;
    }
    if (rule.kind === "fixed" && prior?.kind === "fixed" && isMask(rule.value) && isHidden(prior.value)) {
      rule.value = prior.value;
      delete supplied[name];
    }
    if (rule.kind === "enum" && prior?.kind === "enum" && rule.values.some(isMask)) {
      const hidden = prior.values.map(isHidden);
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
  const retained = retainedRuleTokenMatcher(target);
  const matchesKnownToken = (value: string) => matches(value) || retained(value);
  const hidden = parameterMask(matchesKnownToken);
  const mask = (value: string) => parameterHidden(matchesKnownToken, value) ? hidden : value;
  const parameters = Object.fromEntries(Object.entries(target.parameters).map(([name, rule]) => [
    name, rule.kind === "fixed" ? { ...rule, value: mask(rule.value) }
      : rule.kind === "enum" ? { ...rule, values: rule.values.map(mask) } : rule,
  ]));
  const result = { ...target, parameters };
  delete result.retiredTokenSlots;
  return result;
}

/**
 * 화면 · API 로 보낼 대상(#435 리뷰 4). 토큰을 읽지 못했으면(확인 불가) 어느 값이 토큰과 같은지 모르니 고정값 · 선택값을 모두
 * PARAMETER_UNVERIFIED 로 가리고 `parametersHidden: "token-unverified"` 를 붙인다 - 모름은 통과가 아니다.
 */
export function shownTarget<T extends Target>(target: T, secrets: Pick<TargetSecrets, "token" | "matches">): T & { parametersHidden?: "token-unverified" } {
  const shown = publicTarget(target, secrets.matches);
  if (secrets.token !== undefined) return shown;
  let hidden = false;
  const parameters = Object.fromEntries(Object.entries(shown.parameters).map(([name, rule]) => {
    if (rule.kind === "fixed") { hidden = true; return [name, { ...rule, value: PARAMETER_UNVERIFIED }]; }
    if (rule.kind === "enum") { hidden = true; return [name, { ...rule, values: rule.values.map(() => PARAMETER_UNVERIFIED) }]; }
    return [name, rule];
  }));
  return hidden ? { ...shown, parameters, parametersHidden: "token-unverified" } : shown;
}
