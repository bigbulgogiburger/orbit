// 사용자 두뇌 프로필(DB brains 표)과 종류별 어댑터. 개발 모드만 저장 없는 fake 를 제공한다.
// 프로필은 화이트리스트 검사. 비밀 값은 OS 금고에만, env 방식은 이름만 저장한다.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { type App, developmentMode } from "../core/app.ts";
import { assertActive, cleanupForApp, runForApp, shutdownSignal } from "../core/drain.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, intIn, oneOfValue, text } from "../core/errors.ts";
import { recordRunActivity } from "../org/run-activity.ts";
import { getRun } from "../org/runs.ts";
import { forwardBlockReason, MODEL_KEY_NAMES, outputMasker, SUBSCRIPTION_TOKEN_NAMES, subscriptionTokenAllowed } from "../runner/secrets.ts";
import { hasModelAddressSecrets, keepDisplayedAddress, modelAddress, MODEL_ADDRESS_FORMAT, MODEL_ADDRESS_SECRET } from "./address.ts";
import { authOf, brainSecretValues, keyDestination, keyEnvOf, withBrainKey } from "./auth.ts";
import { migrateLegacyBrains } from "./migration.ts";
import { brainKeyPresence, storedBrainKey, withBrainSecrets } from "./secrets.ts";
import { LOGIN_LIMITS, loginCheck } from "./login.ts";
import { brainEnv } from "./env.ts";
import { recordCodexTrust, watchCodexTrust } from "./codex-trust.ts";
import { BARE_COMMAND, type CommandWrap, SAFE_ARG, commandWrapScope } from "./stream.ts";
import { publicBrainRun } from "./output.ts";
import { BRAIN_KINDS, type BrainKind, type BrainOutcome, type BrainProbe, type BrainProfile, type BrainRun, type BrainTask, emptyRun } from "./types.ts";

export type BrainAdapter = {
  kind: BrainKind;
  run: (p: BrainProfile, task: BrainTask, env: NodeJS.ProcessEnv) => Promise<BrainRun>;
  probe: (p: BrainProfile, env: NodeJS.ProcessEnv) => BrainProbe | Promise<BrainProbe>;
};

const ADAPTERS = new Map<BrainKind, BrainAdapter>();
export function registerAdapter(a: BrainAdapter): void {
  ADAPTERS.set(a.kind, a);
}
export const adapterOf = (kind: BrainKind): BrainAdapter | undefined => ADAPTERS.get(kind);

const developmentBrain = (): BrainProfile => ({ name: "fake", kind: "fake", label: "시험용 모델(실제 모델 아님)", model: null, cli: null, envAllow: [], auth: { mode: "env" }, permission: "workspace-write", timeoutSec: 120, inactivitySec: 60, location: "local", options: { scenario: "edit" }, builtin: false });

export function ensureBrains(app: App): void {
  migrate(app.db, "brains", [`CREATE TABLE brains (name TEXT PRIMARY KEY, profile TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `ALTER TABLE brains ADD COLUMN key_ref TEXT`,
    `CREATE TABLE brain_migrations (id TEXT PRIMARY KEY)`]);
  migrateLegacyBrains(app);
}

const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 사용자 프로필을 엄격히 검사한다. 모르는 키·안전하지 않은 값은 통째로 거절. */
export function parseProfile(v: unknown): BrainProfile {
  return readProfile(v, false);
}

function readProfile(v: unknown, stored: boolean): BrainProfile {
  if (!isObj(v)) throw new OrbitError("BAD_INPUT", "모델 프로필은 객체여야 해요");
  const allowed = ["name", "kind", "label", "model", "cli", "envAllow", "auth", "permission", "timeoutSec", "inactivitySec", "location", "options", "windowsSandbox"];
  const unknownField = Object.keys(v).findIndex(k => !allowed.includes(k));
  if (unknownField !== -1) throw new OrbitError("BAD_INPUT", `모델 프로필의 ${unknownField + 1}번째 칸을 확인해 주세요 - API 키는 시크릿 저장소에 넣어 주세요`);
  const name = text(v.name, "모델 이름", { max: 40 });
  if (!NAME.test(name)) throw new OrbitError("BAD_INPUT", "모델 이름은 영어 소문자로 시작하는 1~40자");
  const kind = oneOfValue(v.kind, BRAIN_KINDS, "모델 종류");
  if (Object.hasOwn(v, "windowsSandbox") && kind !== "codex") throw new OrbitError("BAD_INPUT", "Windows 샌드박스는 codex 모델만 고를 수 있어요");
  const windowsSandbox = Object.hasOwn(v, "windowsSandbox") ? oneOfValue(v.windowsSandbox, ["user", "unelevated"] as const, "Windows 샌드박스") : undefined;
  const label = v.label === undefined ? name : text(v.label, "설명", { max: 80 });
  const model = v.model === undefined || v.model === null || v.model === "" ? null : text(v.model, "모델", { max: 64 });
  if (model !== null && !MODEL.test(model)) throw new OrbitError("BAD_INPUT", "모델 이름이 안전하지 않아요");
  const cli = v.cli === undefined || v.cli === null || v.cli === "" ? null : text(v.cli, "실행 파일", { max: 300 });
  if (cli !== null && !BARE_COMMAND.test(cli) && !(SAFE_ARG.test(cli) && /^([A-Za-z]:\\|\/)/.test(cli))) throw new OrbitError("BAD_INPUT", "실행 파일은 이름만 또는 절대 경로");
  const envIn = v.envAllow ?? [];
  if (!Array.isArray(envIn) || envIn.length > 8) throw new OrbitError("BAD_INPUT", "envAllow 는 8개 이하 변수 이름 목록");
  const envAllow = envIn.map((n, i) => {
    if (typeof n !== "string" || !ENV_NAME.test(n)) throw new OrbitError("BAD_INPUT", `${i + 1}번째 변수 이름을 확인해 주세요 - API 키는 시크릿 저장소에 넣어 주세요`);
    return n;
  });
  const permission = v.permission === undefined ? "read-only" : oneOfValue(v.permission, ["read-only", "workspace-write"] as const, "권한");
  const timeoutSec = v.timeoutSec === undefined ? 1800 : intIn(v.timeoutSec, "제한 시간(초)", 10, 14_400);
  const inactivitySec = v.inactivitySec === undefined ? 300 : intIn(v.inactivitySec, "무활동 제한(초)", 10, 3600);
  const location = v.location === undefined ? "local" : text(v.location, "실행 환경", { max: 40 });
  const options = v.options === undefined ? {} : v.options;
  if (!isObj(options) || JSON.stringify(options).length > 4000) throw new OrbitError("BAD_INPUT", "options 는 4KB 이하 객체");
  if (!stored && options.baseUrl != null) {
    const raw = options.baseUrl;
    const url = typeof raw === "string" ? modelAddress(raw) : null;
    if (typeof raw !== "string" || url === null) throw new OrbitError("BAD_INPUT", MODEL_ADDRESS_FORMAT);
    if (hasModelAddressSecrets(raw, url)) throw new OrbitError("BAD_INPUT", MODEL_ADDRESS_SECRET);
  }
  if (kind === "orbit" && typeof options.keyEnv === "string" && SUBSCRIPTION_TOKEN_NAMES.has(options.keyEnv.toUpperCase())) throw new OrbitError("BAD_INPUT", forwardBlockReason(options.keyEnv)!);
  let auth = authOf({ kind, envAllow });
  if (v.auth !== undefined) {
    if (!isObj(v.auth) || Object.keys(v.auth).some((k) => k !== "mode" && k !== "env")) throw new OrbitError("BAD_INPUT", "로그인 방식의 모양을 확인해 주세요");
    auth = { mode: oneOfValue(v.auth.mode, ["cli-login", "vault-key", "env"] as const, "로그인 방식") };
    if (v.auth.env !== undefined && (auth.mode !== "vault-key" || v.auth.env !== keyEnvOf({ kind, options }))) throw new OrbitError("BAD_INPUT", "API 키 환경변수 이름은 종류마다 고정되어 있어요");
  }
  if (auth.mode === "cli-login" && kind !== "claude-code" && kind !== "codex") throw new OrbitError("BAD_INPUT", "이 PC 로그인은 Claude Code·Codex 만 쓸 수 있어요");
  for (const [i, n] of envAllow.entries()) {
    const blocked = forwardBlockReason(n, false);
    if (blocked !== null && !subscriptionTokenAllowed(n, { kind, mode: auth.mode })) throw new OrbitError("BAD_INPUT", `${i + 1}번째 변수 이름을 확인해 주세요 - ${blocked}`);
  }
  if (kind === "orbit" && auth.mode === "env" && options.keyEnv !== undefined &&
      (typeof options.keyEnv !== "string" || !MODEL_KEY_NAMES.has(options.keyEnv) || !envAllow.includes(options.keyEnv))) throw new OrbitError("BAD_INPUT", "keyEnv는 envAllow에 있는 모델 제공자 키 이름이어야 해요");
  if (auth.mode !== "env" && envAllow.some((n) => MODEL_KEY_NAMES.has(n))) throw new OrbitError("BAD_INPUT", "이 로그인 방식에는 envAllow 로 모델 키·로그인 토큰을 적을 수 없어요");
  if (auth.mode === "vault-key") {
    const fixed = keyEnvOf({ kind, options });
    if (fixed === null || location !== "local") throw new OrbitError("BAD_INPUT", "시크릿 저장소 API 키는 지원하는 모델의 local 실행에서만 쓸 수 있어요");
    if (options.keyEnv !== undefined && options.keyEnv !== fixed) throw new OrbitError("BAD_INPUT", "API 키 환경변수 이름은 종류마다 고정되어 있어요");
    auth = { mode: "vault-key", env: fixed };
  }
  return { name, kind, label, model, cli, envAllow, auth, permission, timeoutSec, inactivitySec, location, options, ...(windowsSandbox === undefined ? {} : { windowsSandbox }), builtin: false };
}

function storedProfile(raw: string, name: string): BrainProfile {
  const v = jsonCol<Record<string, unknown>>(raw, {});
  if (!BRAIN_KINDS.includes(v.kind as BrainKind)) return { ...developmentBrain(), ...v, name, label: "더 지원하지 않는 종류", unsupported: true, builtin: false } as BrainProfile;
  const p = { ...v, name } as BrainProfile;
  const auth = authOf(p);
  const options = { ...p.options };
  const envAllow = p.envAllow.filter(n => (!SUBSCRIPTION_TOKEN_NAMES.has(n.toUpperCase()) || subscriptionTokenAllowed(n, { kind: p.kind, mode: auth.mode })) && (auth.mode !== "cli-login" || !MODEL_KEY_NAMES.has(n.toUpperCase())));
  const invalidEnvKey = p.kind === "orbit" && auth.mode === "env" && options.keyEnv !== undefined && (typeof options.keyEnv !== "string" || !MODEL_KEY_NAMES.has(options.keyEnv) || !envAllow.includes(options.keyEnv));
  if (invalidEnvKey || typeof options.keyEnv === "string" && SUBSCRIPTION_TOKEN_NAMES.has(options.keyEnv.toUpperCase())) delete options.keyEnv;
  // 옛 Claude 구독 이름은 추론한 env 방식으로 유지하고, 다른 종류의 이름·맞지 않는 keyEnv는 걸러 읽는다.
  return readProfile({ ...v, name, auth, options, envAllow }, true);
}

export function listBrains(app: App): BrainProfile[] {
  ensureBrains(app);
  const custom = all<{ name: string; profile: string }>(app.db, "SELECT name, profile FROM brains ORDER BY name").map((r) => storedProfile(r.profile, r.name)).filter((p) => p.kind !== "fake" || developmentMode(app));
  return developmentMode(app) && !custom.some((p) => p.name === "fake") ? [...custom, developmentBrain()] : custom;
}

/** 더 지원하지 않는 옛 내장 두뇌 이름(ORB-208) - 옛 판의 기본 두뇌였고 새 판으로 이관되지 않아 등록부에 줄이 없다. */
const RETIRED_BRAIN_NAMES: ReadonlySet<string> = new Set(["hermes"]);
export const retiredBrainName = (name: string): boolean => RETIRED_BRAIN_NAMES.has(name);
/** 에이전트가 가리키는 두뇌가 등록부에 없고 옛 내장 이름인가 - 화면 표시용(실행·건강검진은 그대로 막힌다). */
export function brainRetired(app: App, name: string): boolean {
  return retiredBrainName(name) && !listBrains(app).some((p) => p.name === name);
}

export function getBrain(app: App, name: string): BrainProfile {
  ensureBrains(app);
  const p = listBrains(app).find((p) => p.name === name);
  if (p === undefined) throw new OrbitError("NOT_FOUND", "이 에이전트의 모델이 없어요 - 모델을 다시 골라 주세요");
  return p;
}

/** App.now를 기준으로 같은 시각의 쓰기도 CAS로 구분하도록 1ms씩 증가시킨다. */
export function nextBrainTimestamp(app: App, previous?: string): string {
  const before = Date.parse(previous ?? "");
  return new Date(Math.max(app.now().getTime(), Number.isFinite(before) ? before + 1 : -Infinity)).toISOString();
}

/** 두뇌 프로필 지문 - 카드가 묶는 "어떤 두뇌로" 의 값. 프로필이 바뀌면 달라진다(위임 착수 카드·권한 넓히기 요청이 같이 쓴다, ORB-200 에서 delegate 에서 옮김). */
export const brainFingerprint = (p: BrainProfile): string => `sha256:${createHash("sha256").update(JSON.stringify(p)).digest("hex")}`;

export const BRAIN_EXISTS = "이미 같은 이름의 모델이 있어요";
/** 그 이름의 두뇌가 있는가 - 저장된 것이든 기본 제공이든(만들기만 길이 기본 두뇌를 가리지 않게). */
export function brainExists(app: App, name: string): boolean {
  try { getBrain(app, name); return true; }
  catch (e) { if (e instanceof OrbitError && e.code === "NOT_FOUND") return false; throw e; }
}

export type BrainSaveOptions = { createOnly?: boolean; preserveDisplayedAddress?: boolean };
/** opts.createOnly(ORB-196 R2): 같은 이름이 있으면 409 - 이 tx 안에서 존재 확인과 INSERT … DO NOTHING 을 함께 해 사이에 끼어들 틈이 없다. 감사·키 정리도 없다. */
export function saveBrain(app: App, input: unknown, actor: string, detachedKey?: (ref: string) => void, opts: BrainSaveOptions = {}): BrainProfile {
  ensureBrains(app);
  const parsed = parseProfile(input);
  if (parsed.kind === "fake" && !developmentMode(app)) throw new OrbitError("BAD_INPUT", "시험용 모델은 개발 모드에서만 쓸 수 있어요");
  let removed: string | null = null;
  const saved = tx(app.db, () => {
    const row = one<{ profile: string; key_ref: string | null; updated_at: string }>(app.db, "SELECT profile, key_ref, updated_at FROM brains WHERE name = ?", parsed.name);
    if (opts.createOnly) {
      const p = parsed;
      if (row || brainExists(app, p.name)) throw new OrbitError("CONFLICT", BRAIN_EXISTS);
      const at = nextBrainTimestamp(app, undefined);
      const { builtin: _b, ...stored } = p;
      if (run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at, key_ref) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(name) DO NOTHING", p.name, JSON.stringify(stored), at, at) !== 1) throw new OrbitError("CONFLICT", BRAIN_EXISTS);
      audit(app, actor, "brain.save", p.name, { kind: p.kind, envAllow: p.envAllow, location: p.location, created: true, ...(p.options.allowPlainHttp === true ? { plainHttp: true } : {}), ...(p.kind === "codex" ? { windowsSandbox: { before: null, after: p.windowsSandbox ?? "user" } } : {}) });
      app.bus.emit("brain", { id: p.name });
      return getBrain(app, p.name);
    }
    const before = row ? storedProfile(row.profile, parsed.name) : undefined;
    const p = opts.preserveDisplayedAddress ? keepDisplayedAddress(parsed, before) : parsed;
    const clear = !!row?.key_ref && (authOf(p).mode !== "vault-key" || !before || keyDestination(before) !== keyDestination(p));
    if (clear && !detachedKey) throw new OrbitError("CONFLICT", "시크릿 저장소 키를 정리하는 모델 저장 경로를 사용해 주세요");
    const at = nextBrainTimestamp(app, row?.updated_at);
    const { builtin: _b, ...stored } = p;
    run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at, key_ref) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(name) DO UPDATE SET profile = excluded.profile, updated_at = excluded.updated_at, key_ref = ?", p.name, JSON.stringify(stored), at, at, clear ? null : row?.key_ref ?? null);
    if (clear) { removed = row!.key_ref; audit(app, actor, "brain.secret.clear", p.name); }
    audit(app, actor, "brain.save", p.name, { kind: p.kind, envAllow: p.envAllow, location: p.location, ...(p.options.allowPlainHttp === true ? { plainHttp: true } : {}), ...(p.kind === "codex" || before?.kind === "codex" ? { windowsSandbox: { before: before?.kind === "codex" ? before.windowsSandbox ?? "user" : null, after: p.kind === "codex" ? p.windowsSandbox ?? "user" : null } } : {}) });
    app.bus.emit("brain", { id: p.name });
    return getBrain(app, p.name);
  });
  if (removed !== null) detachedKey!(removed);
  return saved;
}

export function deleteBrain(app: App, name: string, actor: string): void {
  ensureBrains(app);
  tx(app.db, () => {
    if (!one(app.db, "SELECT 1 FROM brains WHERE name = ?", name)) throw new OrbitError("NOT_FOUND", "저장된 사용자 모델이 아니에요");
    assertBrainUnused(app, name);
    if (brainHasKeyRef(app, name)) throw new OrbitError("CONFLICT", "시크릿 저장소 키를 정리하는 모델 삭제 경로를 사용해 주세요");
    run(app.db, "DELETE FROM brains WHERE name = ?", name);
    forgetProbe(app, name); // 같은 이름으로 다시 만들어도 옛 확인 결과가 따라오지 않게(ORB-272)
    audit(app, actor, "brain.delete", name);
    app.bus.emit("brain", { id: name });
  });
}

export const brainHasKeyRef = (app: App, name: string): boolean => !!one(app.db, "SELECT 1 FROM brains WHERE name = ? AND key_ref IS NOT NULL", name);
export function assertBrainUnused(app: App, name: string): void {
  if (!one(app.db, "SELECT 1 FROM sqlite_master WHERE name = 'agents'")) return;
  const users = all<{ name: string }>(app.db, "SELECT name FROM agents WHERE brain = ? AND status <> 'retired' ORDER BY name", name);
  if (users.length) throw new OrbitError("CONFLICT", `이 모델을 쓰는 에이전트가 있어요: ${users.slice(0, 3).map((r) => r.name).join(", ")}${users.length > 3 ? ` 외 ${users.length - 3}명` : ""} - 먼저 모델을 바꿔 주세요`);
}

// ── 실행 장소(ORB-33) - location ≠ local 인 두뇌는 exec 모듈이 등록한 감싸개로만 돈다. 없거나 모르는 장소면 돌리지 않는다(HOLD). ──
/**
 * 장소에서 한 번 돌리기 - wrap 은 두뇌가 띄우는 명령을 바꿔 끼우고, finish 는 두뇌가 끝난 뒤(던져도) 부른다:
 * 장소에 남은 것(컨테이너·원격 작업공간)을 멈추고·치우고 작업공간을 확인한다. stopped=false 면 공급자가 멈췄는지 모름(HOLD), problem 이 있으면 결과를 믿지 않는다.
 * note 는 결과를 바꾸지 않는 남김말(예: 원격 작업공간을 못 지웠다) - 두뇌 로그 끝에 붙는다.
 * start(#41)는 건강검진 뒤·두뇌 앞에 부른다(원격 작업공간 만들기 등). 이유를 돌려주면 두뇌를 돌리지 않는다 - temporary 면 다시 해 볼 만한 고장(unavailable), 아니면 사람이 고쳐야 함(failed).
 * stage(#41)는 두뇌 어댑터가 명령줄로 넘길 이 PC 파일(지시 파일)을 그 장소에서 읽을 수 있게 옮기고 그쪽 경로를 돌려준다(stageForLocation).
 */
export type LocationRun = {
  wrap: CommandWrap;
  start?: () => Promise<{ hold: string; temporary: boolean } | null>;
  stage?: (localFile: string) => Promise<string>;
  finish?: (outcome: BrainOutcome) => Promise<{ stopped: boolean; problem: string | null; note?: string | null }>;
};
/** 장소 이름·작업공간 → 그 장소에서 돌리는 방법, 또는 돌리면 안 되는 이유. 비동기다 - docker 는 작업공간의 git 목록을 읽는다(#55). */
export type LocationWrapper = (app: App, location: string, cwd: string) => Promise<LocationRun | { hold: string }>;
let locationWrapper: LocationWrapper | null = null;
export function registerLocationWrapper(fn: LocationWrapper): void {
  if (locationWrapper !== null) throw new Error("실행 환경 감싸개가 이미 있어요");
  locationWrapper = fn;
}
/** Orbit 프로세스 안에서 도는 두뇌 - 명령을 띄우지 않으니 실행 장소를 거칠 수 없다. */
const IN_PROCESS_KINDS: ReadonlySet<BrainKind> = new Set(["fake", "orbit"]);

const stageScope = new AsyncLocalStorage<(localFile: string) => Promise<string>>();
/**
 * 두뇌 어댑터가 명령줄로 넘길 이 PC 파일(지시 파일 등)을 지금 도는 실행 장소에서 읽을 수 있는 경로로 바꾼다(#41).
 * 이 PC(local)에서 돌면 그대로. 컨테이너면 그 파일만 든 폴더를 읽기 전용으로 붙인 안쪽 경로, ssh 면 원격 임시 파일 경로.
 * 옮기지 못하면 던진다 - 어댑터는 두뇌를 띄우지 않는다.
 */
export async function stageForLocation(localFile: string): Promise<string> {
  const stage = stageScope.getStore();
  return stage === undefined ? localFile : stage(localFile);
}

/** Activity observes local run events independently of the original decision callbacks. */
function activityEvents(app: App, task: BrainTask): BrainTask["onEvent"] {
  const { runId, onEvent } = task;
  if (runId === undefined) return onEvent;
  let record: BrainTask["onEvent"] | null;
  return (event) => {
    onEvent?.(event);
    try {
      if (record === undefined) {
        record = null;
        const run = getRun(app, runId);
        if (run.status === "running" && (run.kind === "delegate" || (run.refs.observe === true && run.refs.operation === "diagnosis"))) {
          record = recordRunActivity(app, run);
        }
      }
      record?.(event);
    } catch { /* A missed display signal cannot change a model run's result. */ }
  };
}

/** 두뇌를 돌린다. 어댑터가 없거나, 최근(10분 안) 건강검진이 통과(pass·warn)하지 않았으면 unavailable(→ HOLD). */
export async function runBrain(app: App, profile: BrainProfile, task: BrainTask): Promise<BrainRun> {
  assertActive(app);
  if (profile.unsupported || (profile.kind as string) === "hermes") return emptyRun("unavailable", "더 지원하지 않는 모델 종류예요 - 모델을 다시 골라 주세요");
  if (profile.kind === "fake" && !developmentMode(app)) return emptyRun("unavailable", "시험용 모델은 개발 모드에서만 쓸 수 있어요 - 모델을 다시 골라 주세요");
  task = { ...task, signal: task.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), task.signal]), onEvent: activityEvents(app, task) };
  if (authOf(profile).mode === "vault-key") {
    if (profile.location !== "local" || keyEnvOf(profile) === null) return emptyRun("unavailable", "시크릿 저장소 API 키는 지원하는 모델의 local 실행에서만 쓸 수 있어요");
    let value: string | null;
    try {
      value = await withBrainSecrets(app, profile.name, async () => {
        const snapshot = one<{ profile: string; created_at: string; updated_at: string; key_ref: string | null }>(app.db, "SELECT profile, created_at, updated_at, key_ref FROM brains WHERE name = ?", profile.name);
        if (!snapshot) throw new OrbitError("NOT_FOUND", "이 모델이 없어요");
        if (keyDestination(storedProfile(snapshot.profile, profile.name)) !== keyDestination(profile)) throw new OrbitError("CONFLICT", "모델 설정이 바뀌었어요 - 다시 시도해 주세요");
        const key = snapshot.key_ref === null ? null : await storedBrainKey(app, profile.name, snapshot.key_ref);
        const after = one(app.db, "SELECT profile, created_at, updated_at, key_ref FROM brains WHERE name = ?", profile.name);
        if (JSON.stringify(snapshot) !== JSON.stringify(after)) throw new Error();
        return key;
      });
    } catch (e) { return emptyRun("unavailable", e instanceof OrbitError && e.code === "CONFLICT" ? e.message : "OS 자격 증명 저장소를 읽지 못했거나 모델 설정이 바뀌었어요 - 모델과 환경변수 이름 방식을 확인하세요"); }
    if (value === null) return emptyRun("unavailable", "이 모델의 API 키가 없어요 - OS 자격 증명 저장소에 API 키를 넣어 주세요");
    return withBrainKey(profile, value, () => publicBrainRun((p, t) => runBrainAtLocation(app, p, t, true))(profile, task, app.env));
  }
  return publicBrainRun((p, t) => runBrainAtLocation(app, p, t))(profile, task, app.env);
}

async function runBrainAtLocation(app: App, profile: BrainProfile, task: BrainTask, keyPresent?: boolean): Promise<BrainRun> {
  const a = ADAPTERS.get(profile.kind);
  if (a === undefined) return emptyRun("unavailable", `이 모델 종류의 어댑터가 없어요: ${profile.kind}`);
  let place: LocationRun | undefined;
  if (profile.location !== "local") {
    if (IN_PROCESS_KINDS.has(profile.kind)) return emptyRun("unavailable", `${profile.kind} 모델은 Orbit 안에서 돌아 실행 환경(${profile.location})을 거칠 수 없어요`);
    let w: LocationRun | { hold: string };
    try {
      w = locationWrapper === null ? { hold: `실행 환경 기능이 없어 ${profile.location} 에서 돌릴 수 없어요` } : await runForApp(app, () => locationWrapper!(app, profile.location, task.cwd));
    } catch (e) {
      w = { hold: `실행 환경을 준비하지 못했어요: ${(e as Error).message}` };
    }
    if ("hold" in w) return emptyRun("unavailable", w.hold);
    place = w;
  }
  const pr = await probeBrain(app, profile, false, keyPresent);
  if (pr.status !== "pass" && pr.status !== "warn") return emptyRun("unavailable", `헬스 체크를 통과하지 못했어요(${pr.status}) - 시스템 화면에서 모델을 확인하세요`);
  if (place === undefined) {
    try {
      if (profile.kind === "codex") {
        const mask = outputMasker(brainSecretValues(app.env, profile));
        return await runForApp(app, () => watchCodexTrust(brainEnv(app.env, profile), task.cwd, () => a.run(profile, task, app.env), (notice) => recordCodexTrust(app, mask(notice), task.runId)));
      }
      return await runForApp(app, () => a.run(profile, task, app.env));
    } catch (e) {
      return emptyRun("crash", `모델 실행 중 오류: ${(e as Error).message}`);
    }
  }
  const finishPlace = async (p: LocationRun, outcome: BrainOutcome): Promise<{ stopped: boolean; problem: string | null; note?: string | null }> => {
    try {
      return p.finish === undefined ? { stopped: true, problem: null } : await cleanupForApp(app, () => p.finish!(outcome));
    } catch (e) {
      return { stopped: false, problem: `실행 환경을 정리하지 못했어요: ${(e as Error).message}` };
    }
  };
  // 장소 준비(원격 작업공간 등) - 못 하면 두뇌를 띄우지 않는다. 준비하다 만든 것은 finish 가 치운다.
  if (place.start !== undefined) {
    let why: { hold: string; temporary: boolean } | null;
    try {
      why = await runForApp(app, () => place!.start!());
    } catch (e) {
      why = { hold: `실행 환경(${profile.location})을 준비하지 못했어요: ${(e as Error).message}`, temporary: true };
    }
    if (why !== null) {
      const f = await finishPlace(place, "unavailable");
      const note = [f.problem, f.note].filter((x): x is string => typeof x === "string" && x !== "").join(" · ");
      // 두뇌를 띄우지 않았다 - 멈출 것이 없다(멈춤 확인됨).
      return { ...emptyRun(why.temporary ? "unavailable" : "failed", why.hold, note === "" ? "" : `[orbit] ${note}\n`), providerStopped: true };
    }
  }
  let used = 0;
  const inner = place.wrap;
  const counted: CommandWrap = (c) => {
    used++;
    return inner(c);
  };
  const stage = place.stage ?? (async (f: string) => f);
  let r: BrainRun;
  try {
    r = await runForApp(app, () => commandWrapScope.run(counted, () => stageScope.run(stage, () => a.run(profile, task, app.env))));
  } catch (e) {
    r = emptyRun("crash", `모델 실행 중 오류: ${(e as Error).message}`);
  }
  // 장소 정리·확인은 결과와 상관없이 한다 - 시간 초과로 docker 명령만 끊겨도 컨테이너는 계속 돌 수 있다.
  const f = await finishPlace(place, r.outcome);
  const log = typeof f.note === "string" && f.note !== "" ? `${r.log}\n[orbit] ${f.note}\n` : r.log;
  // 실행 장소를 한 번도 거치지 않고 끝난 결과는 믿지 않는다(이 PC 에서 돈 것일 수 있다).
  // 어댑터가 띄우기 전에 스스로 멈췄으면(예: 지시 파일을 장소로 못 옮김) 그 이유를 그대로 보인다 - 결과는 어느 쪽이든 완료가 아니다.
  if (used === 0) return { ...emptyRun("unavailable", r.outcome !== "completed" && r.error ? r.error : `실행 환경(${profile.location})을 거치지 않고 끝났어요 - 결과를 믿지 않아요`, log), usage: r.usage, usageComplete: r.usageComplete, cost: r.cost };
  const stopped: true | "unknown" = f.stopped && r.providerStopped === true ? true : "unknown";
  if (f.problem !== null) return { ...emptyRun("failed", `실행 환경(${profile.location}) 문제 - 결과를 믿지 않아요: ${f.problem}`, log), providerStopped: stopped, usage: r.usage, usageComplete: r.usageComplete, cost: r.cost };
  return { ...r, log, providerStopped: stopped };
}

// at = 이 데몬 시계(app.now)로 잰 검진 시각(유효 시간) · seq = 시작 순번(겹친 확인의 앞뒤 - 시계를 고쳐도 뒤집히지 않게, #377)
const probeCache = new Map<string, { probe: BrainProbe; at: number; seq: number }>();
let probeStarts = 0;
/**
 * 저장된 두뇌 줄의 세대 - 고친 시각(설정·키 바꾸기마다 올라감)과 금고 키 참조 이름(비밀 값 아님). 기본 제공 두뇌는 줄이 없어 null.
 * 키만 바꿔도, 지우고 같은 설정으로 다시 만들어도 달라진다(ORB-272).
 */
export function probeStamp(app: App, name: string): string {
  ensureBrains(app);
  const r = one<{ updated_at: string; key_ref: string | null }>(app.db, "SELECT updated_at, key_ref FROM brains WHERE name = ?", name);
  return JSON.stringify(r === undefined ? null : { at: r.updated_at, keyRef: r.key_ref });
}

/** 연결 확인이 어느 설정에서 나왔는지 - 프로필 전체·금고 키 유무·줄 세대. 하나라도 바뀌면 옛 결과는 지금 설정의 증거가 아니다(ORB-272). */
export const probePrint = (profile: BrainProfile, keyPresent: boolean | null | undefined, stamp: string): string =>
  createHash("sha256").update(JSON.stringify({ profile, keyPresent: keyPresent ?? null, stamp })).digest("hex");

/** 화면이 이 카드에서 돌린 결과를 버릴 때 쓰는 세대 지문 - 키만 바꿔도 달라진다(값은 줄 세대의 해시, 비밀 없음). */
export const probeGen = (app: App, name: string): string => createHash("sha256").update(probeStamp(app, name)).digest("hex").slice(0, 16);

// 사람이 누른 마지막 연결 확인(ORB-272) - 이 데몬이 켜져 있는 동안만 기억한다(새로 고침 뒤에도 '됨').
// 데몬을 다시 켜면 환경변수·CLI 로그인이 달라졌을 수 있어 '확인 필요'로 돌아간다(fail-closed). 상태·시각·지문만, 비밀 값 없음.
type LastProbe = { print: string; status: BrainProbe["status"]; at: string; seq: number };
const lastProbes = new WeakMap<App, Map<string, LastProbe>>();
// 이 데몬에서 그 이름의 두뇌를 지운 횟수 - 같은 시각(ms)에 같은 설정으로 다시 만들어 줄 세대가 같아져도, 지우기 전에 시작한 확인을 가려낸다.
const deletions = new WeakMap<App, Map<string, number>>();
const mapOf = <V>(w: WeakMap<App, Map<string, V>>, app: App): Map<string, V> => {
  const m = w.get(app) ?? new Map<string, V>();
  w.set(app, m);
  return m;
};
function forgetProbe(app: App, name: string): void {
  lastProbes.get(app)?.delete(name);
  const d = mapOf(deletions, app);
  d.set(name, (d.get(name) ?? 0) + 1);
}

const ticketBase = (app: App, name: string) => ({ stamp: probeStamp(app, name), deleted: deletions.get(app)?.get(name) ?? 0 });
let probeSeq = 0;
/** 연결 확인을 시작할 때 잡아 두는 표 - 줄 세대 + 지운 횟수 + 시작 순번. 끝났을 때 세대·지운 횟수가 같아야 결과를 남긴다. */
export const probeTicket = (app: App, name: string): string => JSON.stringify({ ...ticketBase(app, name), seq: ++probeSeq });

/**
 * 사람이 누른 연결 확인 결과를 남긴다. ticket 은 확인을 시작할 때 잡은 표(probeTicket) -
 * 확인하는 동안 설정·키가 바뀌었거나 지우고 다시 만들었으면 그 결과는 지금 두뇌의 증거가 아니라 남기지 않는다.
 * 같은 두뇌의 확인이 겹치면 늦게 시작한 쪽이 지금에 가깝다 - 먼저 시작해 늦게 끝난 확인은 그 결과를 덮지 않는다(#377).
 */
export function recordProbe(app: App, profile: BrainProfile, probe: BrainProbe, ticket: string): boolean {
  const t = JSON.parse(ticket) as { stamp: unknown; deleted: unknown; seq: number };
  if (JSON.stringify({ stamp: t.stamp, deleted: t.deleted }) !== JSON.stringify(ticketBase(app, profile.name))) return false;
  const prev = lastProbes.get(app)?.get(profile.name);
  if (prev !== undefined && prev.seq > t.seq) return false;
  mapOf(lastProbes, app).set(profile.name, { print: probePrint(profile, probe.keyPresent, probeStamp(app, profile.name)), status: probe.status, at: probe.at, seq: t.seq });
  return true;
}

/** 지금 설정과 지문이 같은 마지막 연결 확인 결과. 설정이 바뀌었거나 없거나 데몬을 다시 켰으면 null(모름 - '확인 필요'). */
export function lastProbeOf(app: App, profile: BrainProfile, keyPresent: boolean | null | undefined): { status: BrainProbe["status"]; at: string } | null {
  const r = lastProbes.get(app)?.get(profile.name);
  if (r === undefined || r.print !== probePrint(profile, keyPresent, probeStamp(app, profile.name))) return null;
  return { status: r.status, at: r.at };
}

/** 건강검진 결과를 믿는 시간 - CLI 가 바뀌거나 지워져도 오래된 "통과"로 돌지 않게. */
export const PROBE_TTL_MS = 10 * 60 * 1000;

/** 건강검진. 같은 프로필의 결과는 10분 동안 기억한다(force 면 다시). */
export async function probeBrain(app: App, profile: BrainProfile, force = false, knownKeyPresent?: boolean): Promise<BrainProbe> {
  assertActive(app);
  if (profile.unsupported || (profile.kind as string) === "hermes" || profile.kind === "fake" && !developmentMode(app)) return { status: "fail", checks: [{ code: "UNSUPPORTED", level: "error", message: "이 모델은 지금 사용할 수 없어요 - 모델을 다시 골라 주세요" }], version: null, at: app.now().toISOString() };
  const key = `${app.bootId}:${profile.name}:${JSON.stringify(profile)}`;
  const cached = probeCache.get(key);
  const now = app.now().getTime();
  const started = ++probeStarts;
  const age = cached === undefined ? Infinity : now - cached.at;
  const fresh = cached !== undefined && !force && age >= 0 && age < PROBE_TTL_MS;
  if (fresh && authOf(profile).mode === "cli-login") return cached.probe;
  const a = ADAPTERS.get(profile.kind);
  const p: BrainProbe = fresh ? cached.probe :
    a === undefined
      ? { status: "fail", checks: [{ code: "NO_ADAPTER", level: "error", message: `이 모델 종류의 어댑터가 아직 없어요: ${profile.kind}` }], version: null, at: app.now().toISOString() }
      : await runForApp(app, () => a.probe(profile, app.env));
  const auth = authOf(profile);
  // 기억은 늦게 시작한 확인이 이긴다 - 먼저 시작해 늦게 끝난 확인이 더 새 결과를 덮지 않게(#377).
  const remember = (probe: BrainProbe): void => {
    const cur = probeCache.get(key);
    if (cur === undefined || cur.seq < started) probeCache.set(key, { probe, at: now, seq: started });
  };
  // CLI 로그인 방식은 로그인까지 본 결과만 기억한다 - 설치 검사만 끝난 '통과'를 다른 호출이 그 사이에 읽지 않게(#377).
  if (!fresh && auth.mode !== "cli-login") remember(p);
  if (auth.mode === "vault-key") {
    const present = knownKeyPresent ?? await brainKeyPresence(app, profile.name);
    const level = present === true ? "info" : present === false ? "error" : "warn";
    return { ...p, keyPresent: present, status: p.status === "fail" || present === false ? "fail" : present === null ? "warn" : p.status, checks: [...p.checks, { code: "API_KEY", level, message: present === true ? "OS 자격 증명 저장소에 API 키가 있어요" : present === false ? "OS 자격 증명 저장소에 API 키를 넣어 주세요" : "OS 자격 증명 저장소의 API 키를 확인하지 못했어요" }] };
  }
  if (auth.mode !== "cli-login") return p;
  const { login, slow } = await loginCheck(profile, app.env);
  const level = login.status === "logged-in" ? "info" : login.status === "logged-out" ? "error" : "warn";
  // 늦은 답은 모름 그대로(주의) - 바쁜 PC 에서 생길 수 있다는 것과 다음 행동만 말한다(#377).
  const unknownText = slow ? `로그인 확인이 ${LOGIN_LIMITS.timeoutSec}초 안에 끝나지 않아 로그인 상태를 확인하지 못했어요 - PC 가 바쁘면 늦을 수 있어요. 잠시 뒤 다시 확인해 주세요` : "CLI 로그인 상태를 확인하지 못했어요";
  const result: BrainProbe = { ...p, login, status: p.status === "fail" || login.status === "logged-out" ? "fail" : login.status === "unknown" ? "warn" : p.status, checks: [...p.checks, { code: "CLI_LOGIN", level, message: login.status === "logged-in" ? "이 PC 의 CLI 에 로그인되어 있어요" : login.status === "logged-out" ? `터미널에서 \`${profile.kind === "codex" ? "codex" : "claude"}\` 를 열어 로그인하세요` : unknownText }] };
  remember(result);
  return result;
}
