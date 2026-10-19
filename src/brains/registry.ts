// 두뇌 레지스트리 — 내장 프로필 + 사용자가 더한 프로필(DB brains 표). 종류마다 어댑터 하나.
// 프로필 값은 화이트리스트로 검사한다(명령줄에 끼어들 수 없게). 비밀은 envAllow 에 "이름"만 적는다.
import { AsyncLocalStorage } from "node:async_hooks";
import type { App } from "../core/app.ts";
import { assertActive, cleanupForApp, runForApp, shutdownSignal } from "../core/drain.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run } from "../core/db.ts";
import { OrbitError, intIn, oneOfValue, text } from "../core/errors.ts";
import { forwardBlockReason } from "../runner/secrets.ts";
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

const base: Pick<BrainProfile, "model" | "cli" | "envAllow" | "timeoutSec" | "inactivitySec" | "location" | "options" | "builtin"> = {
  model: null,
  cli: null,
  envAllow: [],
  timeoutSec: 1800,
  inactivitySec: 300,
  location: "local",
  options: {},
  builtin: true,
};

export const BUILTIN_BRAINS: readonly BrainProfile[] = [
  { ...base, name: "claude-code", kind: "claude-code", label: "Claude Code (읽기·편집, Bash 없음)", permission: "workspace-write" },
  { ...base, name: "claude-review", kind: "claude-code", label: "Claude Code (읽기 전용)", permission: "read-only", timeoutSec: 900 },
  { ...base, name: "codex", kind: "codex", label: "Codex (작업공간 쓰기)", permission: "workspace-write" },
  { ...base, name: "codex-review", kind: "codex", label: "Codex (읽기 전용)", permission: "read-only", timeoutSec: 900 },
  { ...base, name: "hermes", kind: "hermes", label: "Hermes Agent (stream-json)", permission: "workspace-write" },
  { ...base, name: "orbit", kind: "orbit", label: "Orbit 자체 최소 두뇌(API 키 필요)", permission: "workspace-write", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic" } },
  { ...base, name: "fake", kind: "fake", label: "시험용 두뇌(실제 모델 아님)", permission: "workspace-write", timeoutSec: 120, inactivitySec: 60, options: { scenario: "edit" } },
];

export function ensureBrains(app: App): void {
  migrate(app.db, "brains", [`CREATE TABLE brains (name TEXT PRIMARY KEY, profile TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`]);
}

const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 사용자 프로필을 엄격히 검사한다. 모르는 키·안전하지 않은 값은 통째로 거절. */
export function parseProfile(v: unknown): BrainProfile {
  if (!isObj(v)) throw new OrbitError("BAD_INPUT", "두뇌 프로필은 객체여야 한다");
  const allowed = ["name", "kind", "label", "model", "cli", "envAllow", "permission", "timeoutSec", "inactivitySec", "location", "options", "windowsSandbox"];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new OrbitError("BAD_INPUT", `두뇌 프로필의 모르는 키: ${k}`);
  const name = text(v.name, "두뇌 이름", { max: 40 });
  if (!NAME.test(name)) throw new OrbitError("BAD_INPUT", "두뇌 이름은 영어 소문자로 시작하는 1~40자");
  const kind = oneOfValue(v.kind, BRAIN_KINDS, "두뇌 종류");
  if (Object.hasOwn(v, "windowsSandbox") && kind !== "codex") throw new OrbitError("BAD_INPUT", "Windows 샌드박스는 codex 두뇌만 고를 수 있다");
  const windowsSandbox = Object.hasOwn(v, "windowsSandbox") ? oneOfValue(v.windowsSandbox, ["user", "unelevated"] as const, "Windows 샌드박스") : undefined;
  const label = v.label === undefined ? name : text(v.label, "설명", { max: 80 });
  const model = v.model === undefined || v.model === null || v.model === "" ? null : text(v.model, "모델", { max: 64 });
  if (model !== null && !MODEL.test(model)) throw new OrbitError("BAD_INPUT", "모델 이름이 안전하지 않다");
  const cli = v.cli === undefined || v.cli === null || v.cli === "" ? null : text(v.cli, "실행 파일", { max: 300 });
  if (cli !== null && !BARE_COMMAND.test(cli) && !(SAFE_ARG.test(cli) && /^([A-Za-z]:\\|\/)/.test(cli))) throw new OrbitError("BAD_INPUT", "실행 파일은 이름만 또는 절대 경로");
  const envIn = v.envAllow ?? [];
  if (!Array.isArray(envIn) || envIn.length > 8) throw new OrbitError("BAD_INPUT", "envAllow 는 8개 이하 변수 이름 목록");
  const envAllow = envIn.map((n) => {
    if (typeof n !== "string" || !ENV_NAME.test(n)) throw new OrbitError("BAD_INPUT", `변수 이름 모양이 아니다: ${String(n)}`);
    const blocked = forwardBlockReason(n);
    if (blocked !== null) throw new OrbitError("BAD_INPUT", blocked);
    return n;
  });
  const permission = v.permission === undefined ? "read-only" : oneOfValue(v.permission, ["read-only", "workspace-write"] as const, "권한");
  const timeoutSec = v.timeoutSec === undefined ? 1800 : intIn(v.timeoutSec, "제한 시간(초)", 10, 14_400);
  const inactivitySec = v.inactivitySec === undefined ? 300 : intIn(v.inactivitySec, "무활동 제한(초)", 10, 3600);
  const location = v.location === undefined ? "local" : text(v.location, "실행 장소", { max: 40 });
  const options = v.options === undefined ? {} : v.options;
  if (!isObj(options) || JSON.stringify(options).length > 4000) throw new OrbitError("BAD_INPUT", "options 는 4KB 이하 객체");
  return { name, kind, label, model, cli, envAllow, permission, timeoutSec, inactivitySec, location, options, ...(windowsSandbox === undefined ? {} : { windowsSandbox }), builtin: false };
}

export function listBrains(app: App): BrainProfile[] {
  ensureBrains(app);
  const custom = all<{ profile: string }>(app.db, "SELECT profile FROM brains ORDER BY name").map((r) => ({ ...jsonCol<BrainProfile>(r.profile, BUILTIN_BRAINS[0] as BrainProfile), builtin: false }));
  const names = new Set(custom.map((c) => c.name));
  return [...BUILTIN_BRAINS.filter((b) => !names.has(b.name)).map((b) => structuredClone(b)), ...custom];
}

export function getBrain(app: App, name: string): BrainProfile {
  ensureBrains(app);
  const r = one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = ?", name);
  if (r !== undefined) return { ...parseProfile(JSON.parse(r.profile)), builtin: false };
  const b = BUILTIN_BRAINS.find((x) => x.name === name);
  if (b === undefined) throw new OrbitError("NOT_FOUND", `두뇌가 없다: ${name}`);
  return structuredClone(b); // 내장 프로필끼리 같은 options·envAllow 객체를 나눠 쓰므로 고쳐도 원본이 바뀌지 않게 복사본을 준다
}

export function saveBrain(app: App, input: unknown, actor: string): BrainProfile {
  ensureBrains(app);
  const p = parseProfile(input);
  const before = listBrains(app).find((b) => b.name === p.name);
  const at = app.now().toISOString();
  const { builtin: _b, ...stored } = p;
  run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET profile = excluded.profile, updated_at = excluded.updated_at", p.name, JSON.stringify(stored), at, at);
  audit(app, actor, "brain.save", p.name, { kind: p.kind, envAllow: p.envAllow, location: p.location, ...(p.options.allowPlainHttp === true ? { plainHttp: true } : {}), ...(p.kind === "codex" || before?.kind === "codex" ? { windowsSandbox: { before: before?.kind === "codex" ? before.windowsSandbox ?? "user" : null, after: p.kind === "codex" ? p.windowsSandbox ?? "user" : null } } : {}) });
  app.bus.emit("brain", { id: p.name });
  return getBrain(app, p.name);
}

export function deleteBrain(app: App, name: string, actor: string): void {
  ensureBrains(app);
  if (run(app.db, "DELETE FROM brains WHERE name = ?", name) !== 1) throw new OrbitError("NOT_FOUND", `사용자 두뇌가 아니다: ${name}`);
  audit(app, actor, "brain.delete", name);
  app.bus.emit("brain", { id: name });
}

// ── 실행 장소(ORB-33) — location ≠ local 인 두뇌는 exec 모듈이 등록한 감싸개로만 돈다. 없거나 모르는 장소면 돌리지 않는다(HOLD). ──
/**
 * 장소에서 한 번 돌리기 — wrap 은 두뇌가 띄우는 명령을 바꿔 끼우고, finish 는 두뇌가 끝난 뒤(던져도) 부른다:
 * 장소에 남은 것(컨테이너·원격 작업공간)을 멈추고·치우고 작업공간을 확인한다. stopped=false 면 공급자가 멈췄는지 모름(HOLD), problem 이 있으면 결과를 믿지 않는다.
 * note 는 결과를 바꾸지 않는 남김말(예: 원격 작업공간을 못 지웠다) — 두뇌 로그 끝에 붙는다.
 * start(#41)는 건강검진 뒤·두뇌 앞에 부른다(원격 작업공간 만들기 등). 이유를 돌려주면 두뇌를 돌리지 않는다 — temporary 면 다시 해 볼 만한 고장(unavailable), 아니면 사람이 고쳐야 함(failed).
 * stage(#41)는 두뇌 어댑터가 명령줄로 넘길 이 PC 파일(지시 파일)을 그 장소에서 읽을 수 있게 옮기고 그쪽 경로를 돌려준다(stageForLocation).
 */
export type LocationRun = {
  wrap: CommandWrap;
  start?: () => Promise<{ hold: string; temporary: boolean } | null>;
  stage?: (localFile: string) => Promise<string>;
  finish?: (outcome: BrainOutcome) => Promise<{ stopped: boolean; problem: string | null; note?: string | null }>;
};
/** 장소 이름·작업공간 → 그 장소에서 돌리는 방법, 또는 돌리면 안 되는 이유. 비동기다 — docker 는 작업공간의 git 목록을 읽는다(#55). */
export type LocationWrapper = (app: App, location: string, cwd: string) => Promise<LocationRun | { hold: string }>;
let locationWrapper: LocationWrapper | null = null;
export function registerLocationWrapper(fn: LocationWrapper): void {
  if (locationWrapper !== null) throw new Error("실행 장소 감싸개가 이미 있다");
  locationWrapper = fn;
}
/** Orbit 프로세스 안에서 도는 두뇌 — 명령을 띄우지 않으니 실행 장소를 거칠 수 없다. */
const IN_PROCESS_KINDS: ReadonlySet<BrainKind> = new Set(["fake", "orbit"]);

const stageScope = new AsyncLocalStorage<(localFile: string) => Promise<string>>();
/**
 * 두뇌 어댑터가 명령줄로 넘길 이 PC 파일(지시 파일 등)을 지금 도는 실행 장소에서 읽을 수 있는 경로로 바꾼다(#41).
 * 이 PC(local)에서 돌면 그대로. 컨테이너면 그 파일만 든 폴더를 읽기 전용으로 붙인 안쪽 경로, ssh 면 원격 임시 파일 경로.
 * 옮기지 못하면 던진다 — 어댑터는 두뇌를 띄우지 않는다.
 */
export async function stageForLocation(localFile: string): Promise<string> {
  const stage = stageScope.getStore();
  return stage === undefined ? localFile : stage(localFile);
}

/** 두뇌를 돌린다. 어댑터가 없거나, 최근(10분 안) 건강검진이 통과(pass·warn)하지 않았으면 unavailable(→ HOLD). */
export async function runBrain(app: App, profile: BrainProfile, task: BrainTask): Promise<BrainRun> {
  assertActive(app);
  task = { ...task, signal: task.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), task.signal]) };
  return publicBrainRun((p, t) => runBrainAtLocation(app, p, t))(profile, task, app.env);
}

async function runBrainAtLocation(app: App, profile: BrainProfile, task: BrainTask): Promise<BrainRun> {
  const a = ADAPTERS.get(profile.kind);
  if (a === undefined) return emptyRun("unavailable", `이 두뇌 종류의 어댑터가 없다: ${profile.kind}`);
  let place: LocationRun | undefined;
  if (profile.location !== "local") {
    if (IN_PROCESS_KINDS.has(profile.kind)) return emptyRun("unavailable", `${profile.kind} 두뇌는 Orbit 안에서 돌아 실행 장소(${profile.location})를 거칠 수 없다`);
    let w: LocationRun | { hold: string };
    try {
      w = locationWrapper === null ? { hold: `실행 장소 기능이 없어 ${profile.location} 에서 돌릴 수 없다` } : await runForApp(app, () => locationWrapper!(app, profile.location, task.cwd));
    } catch (e) {
      w = { hold: `실행 장소를 준비하지 못했다: ${(e as Error).message}` };
    }
    if ("hold" in w) return emptyRun("unavailable", w.hold);
    place = w;
  }
  const pr = await probeBrain(app, profile);
  if (pr.status !== "pass" && pr.status !== "warn") return emptyRun("unavailable", `건강검진을 통과하지 못했다(${pr.status}) — 시스템 화면에서 두뇌를 확인하세요`);
  if (place === undefined) {
    try {
      if (profile.kind === "codex") return await runForApp(app, () => watchCodexTrust(brainEnv(app.env, profile), task.cwd, () => a.run(profile, task, app.env), (notice) => recordCodexTrust(app, notice, task.runId)));
      return await runForApp(app, () => a.run(profile, task, app.env));
    } catch (e) {
      return emptyRun("crash", `두뇌 실행 중 오류: ${(e as Error).message}`);
    }
  }
  const finishPlace = async (p: LocationRun, outcome: BrainOutcome): Promise<{ stopped: boolean; problem: string | null; note?: string | null }> => {
    try {
      return p.finish === undefined ? { stopped: true, problem: null } : await cleanupForApp(app, () => p.finish!(outcome));
    } catch (e) {
      return { stopped: false, problem: `실행 장소를 정리하지 못했다: ${(e as Error).message}` };
    }
  };
  // 장소 준비(원격 작업공간 등) — 못 하면 두뇌를 띄우지 않는다. 준비하다 만든 것은 finish 가 치운다.
  if (place.start !== undefined) {
    let why: { hold: string; temporary: boolean } | null;
    try {
      why = await runForApp(app, () => place!.start!());
    } catch (e) {
      why = { hold: `실행 장소(${profile.location})를 준비하지 못했다: ${(e as Error).message}`, temporary: true };
    }
    if (why !== null) {
      const f = await finishPlace(place, "unavailable");
      const note = [f.problem, f.note].filter((x): x is string => typeof x === "string" && x !== "").join(" · ");
      // 두뇌를 띄우지 않았다 — 멈출 것이 없다(멈춤 확인됨).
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
    r = emptyRun("crash", `두뇌 실행 중 오류: ${(e as Error).message}`);
  }
  // 장소 정리·확인은 결과와 상관없이 한다 — 시간 초과로 docker 명령만 끊겨도 컨테이너는 계속 돌 수 있다.
  const f = await finishPlace(place, r.outcome);
  const log = typeof f.note === "string" && f.note !== "" ? `${r.log}\n[orbit] ${f.note}\n` : r.log;
  // 실행 장소를 한 번도 거치지 않고 끝난 결과는 믿지 않는다(이 PC 에서 돈 것일 수 있다).
  // 어댑터가 띄우기 전에 스스로 멈췄으면(예: 지시 파일을 장소로 못 옮김) 그 이유를 그대로 보인다 — 결과는 어느 쪽이든 완료가 아니다.
  if (used === 0) return { ...emptyRun("unavailable", r.outcome !== "completed" && r.error ? r.error : `실행 장소(${profile.location})를 거치지 않고 끝났다 — 결과를 믿지 않는다`, log), usage: r.usage, usageComplete: r.usageComplete, cost: r.cost };
  const stopped: true | "unknown" = f.stopped && r.providerStopped === true ? true : "unknown";
  if (f.problem !== null) return { ...emptyRun("failed", `실행 장소(${profile.location}) 문제 — 결과를 믿지 않는다: ${f.problem}`, log), providerStopped: stopped, usage: r.usage, usageComplete: r.usageComplete, cost: r.cost };
  return { ...r, log, providerStopped: stopped };
}

const probeCache = new Map<string, { probe: BrainProbe; at: number }>(); // at = 이 데몬 시계(app.now)로 잰 검진 시각
/** 건강검진 결과를 믿는 시간 — CLI 가 바뀌거나 지워져도 오래된 "통과"로 돌지 않게. */
export const PROBE_TTL_MS = 10 * 60 * 1000;

/** 건강검진. 같은 프로필의 결과는 10분 동안 기억한다(force 면 다시). */
export async function probeBrain(app: App, profile: BrainProfile, force = false): Promise<BrainProbe> {
  assertActive(app);
  const key = `${profile.name}:${JSON.stringify(profile)}`;
  const cached = probeCache.get(key);
  const now = app.now().getTime();
  const age = cached === undefined ? Infinity : now - cached.at;
  if (cached !== undefined && !force && age >= 0 && age < PROBE_TTL_MS) return cached.probe;
  const a = ADAPTERS.get(profile.kind);
  const p: BrainProbe =
    a === undefined
      ? { status: "fail", checks: [{ code: "NO_ADAPTER", level: "error", message: `이 두뇌 종류의 어댑터가 아직 없다: ${profile.kind}` }], version: null, at: app.now().toISOString() }
      : await runForApp(app, () => a.probe(profile, app.env));
  probeCache.set(key, { probe: p, at: now });
  return p;
}
