// 두뇌 레지스트리 — 내장 프로필 + 사용자가 더한 프로필(DB brains 표). 종류마다 어댑터 하나.
// 프로필 값은 화이트리스트로 검사한다(명령줄에 끼어들 수 없게). 비밀은 envAllow 에 "이름"만 적는다.
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run } from "../core/db.ts";
import { OrbitError, intIn, oneOfValue, text } from "../core/errors.ts";
import { forwardBlockReason } from "../runner/secrets.ts";
import { BARE_COMMAND, SAFE_ARG } from "./stream.ts";
import { BRAIN_KINDS, type BrainKind, type BrainProbe, type BrainProfile, type BrainRun, type BrainTask, emptyRun } from "./types.ts";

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
  const allowed = ["name", "kind", "label", "model", "cli", "envAllow", "permission", "timeoutSec", "inactivitySec", "location", "options"];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new OrbitError("BAD_INPUT", `두뇌 프로필의 모르는 키: ${k}`);
  const name = text(v.name, "두뇌 이름", { max: 40 });
  if (!NAME.test(name)) throw new OrbitError("BAD_INPUT", "두뇌 이름은 영어 소문자로 시작하는 1~40자");
  const kind = oneOfValue(v.kind, BRAIN_KINDS, "두뇌 종류");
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
  return { name, kind, label, model, cli, envAllow, permission, timeoutSec, inactivitySec, location, options, builtin: false };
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
  const at = app.now().toISOString();
  const { builtin: _b, ...stored } = p;
  run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET profile = excluded.profile, updated_at = excluded.updated_at", p.name, JSON.stringify(stored), at, at);
  audit(app, actor, "brain.save", p.name, { kind: p.kind, envAllow: p.envAllow });
  app.bus.emit("brain", { id: p.name });
  return getBrain(app, p.name);
}

export function deleteBrain(app: App, name: string, actor: string): void {
  ensureBrains(app);
  if (run(app.db, "DELETE FROM brains WHERE name = ?", name) !== 1) throw new OrbitError("NOT_FOUND", `사용자 두뇌가 아니다: ${name}`);
  audit(app, actor, "brain.delete", name);
  app.bus.emit("brain", { id: name });
}

/** 두뇌를 돌린다. 어댑터가 없거나, 최근(10분 안) 건강검진이 통과(pass·warn)하지 않았으면 unavailable(→ HOLD). */
export async function runBrain(app: App, profile: BrainProfile, task: BrainTask): Promise<BrainRun> {
  const a = ADAPTERS.get(profile.kind);
  if (a === undefined) return emptyRun("unavailable", `이 두뇌 종류의 어댑터가 없다: ${profile.kind}`);
  const pr = await probeBrain(app, profile);
  if (pr.status !== "pass" && pr.status !== "warn") return emptyRun("unavailable", `건강검진을 통과하지 못했다(${pr.status}) — 시스템 화면에서 두뇌를 확인하세요`);
  try {
    return await a.run(profile, task, app.env);
  } catch (e) {
    return emptyRun("crash", `두뇌 실행 중 오류: ${(e as Error).message}`);
  }
}

const probeCache = new Map<string, { probe: BrainProbe; at: number }>(); // at = 이 데몬 시계(app.now)로 잰 검진 시각
/** 건강검진 결과를 믿는 시간 — CLI 가 바뀌거나 지워져도 오래된 "통과"로 돌지 않게. */
export const PROBE_TTL_MS = 10 * 60 * 1000;

/** 건강검진. 같은 프로필의 결과는 10분 동안 기억한다(force 면 다시). */
export async function probeBrain(app: App, profile: BrainProfile, force = false): Promise<BrainProbe> {
  const key = `${profile.name}:${JSON.stringify(profile)}`;
  const cached = probeCache.get(key);
  const now = app.now().getTime();
  const age = cached === undefined ? Infinity : now - cached.at;
  if (cached !== undefined && !force && age >= 0 && age < PROBE_TTL_MS) return cached.probe;
  const a = ADAPTERS.get(profile.kind);
  const p: BrainProbe =
    a === undefined
      ? { status: "fail", checks: [{ code: "NO_ADAPTER", level: "error", message: `이 두뇌 종류의 어댑터가 아직 없다: ${profile.kind}` }], version: null, at: app.now().toISOString() }
      : await a.probe(profile, app.env);
  probeCache.set(key, { probe: p, at: now });
  return p;
}
