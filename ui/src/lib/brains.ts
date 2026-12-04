// 두뇌 화면의 응답 읽기와 표시 결정(ORB-195) - React 없는 순수 함수라 루트 시험이 직접 부른다.
// 서버 응답 모양에 기대는 곳을 여기 한 곳에 모았다. 칸이 없거나 모르는 값이면 늘 안전한 쪽(키 확인 불가·방식 모름·고를 수 없음)으로 읽는다.
import { BRAIN_KIND, COST_STATUS, type ToneName } from "./labels.ts";
import type { Brain, BrainAuthMode, BrainProbe, ReadOnlyStatus, Run } from "./types.ts";
import { hasModelAddressSecrets, modelAddress, MODEL_ADDRESS_FORMAT, MODEL_ADDRESS_SECRET } from "../../../src/brains/address.ts";
import { isPricing, pricingAuthOf, pricingFor, type Pricing } from "../../../src/brains/pricing.ts";

export type BrainChip = { sym: string; text: string; tone: ToneName };
export type KeyState = "present" | "absent" | "unknown";
/** API 직접(orbit)은 API 형식마다 변수 이름이 다르다. */
export type BrainKeyEnv = string | { anthropic: string | null; openai: string | null } | null;
export type BrainKindOption = { kind: string; label: string; blurb: string; authModes: BrainAuthMode[]; keyEnv: BrainKeyEnv; models: string[] };
export type VaultState = { ok: boolean; reason: string };
export type BrainCatalog = { kinds: BrainKindOption[]; vault: VaultState };
export type AuthChoice = { mode: BrainAuthMode; disabled: boolean; reason: string | null };
export type LoginView = BrainChip & { hint: string | null };

export const OWNER_ONLY_REASON = "전체 owner 만 모델을 만들고 고치고 지울 수 있어요";
export const NEED_BRAIN = "먼저 모델을 연결해 주세요.";
/** 연결 확인을 아직 안 한 두뇌 - 홈 첫 세팅·두뇌 화면이 같은 말(ORB-329 20). */
export const PROBE_NOT_YET = "연결 확인 전";
/** 두뇌가 없어 에이전트를 못 만들 때 - 홈·조직도·만들기 창 두 탭이 같은 말과 같은 버튼을 쓴다(ORB-294 B-30·S31). */
export const AGENT_NEED_BRAIN = "에이전트는 모델이 있어야 만들 수 있어요 - 먼저 모델을 연결해 주세요.";
export const BRAIN_LINK = "모델 연결하러 가기";
export const NEED_TOOL_BLOCK_BRAIN = "쓸 수 있는 모델이 없어요 - Claude Code·Codex·API 모델 중 하나를 연결해 주세요.";
export const BRAIN_NAME_RE = /^[a-z][a-z0-9_-]{0,39}$/;
export const MODEL_CUSTOM = "__custom__";
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const AUTH_MODES: readonly BrainAuthMode[] = ["cli-login", "vault-key", "env"];
const KIND_BLURB: Record<string, string> = {
  "claude-code": "이 PC 에 깔린 Claude Code 로 일해요",
  codex: "이 PC 에 깔린 Codex 로 일해요",
  orbit: "API 주소와 키로 모델을 바로 불러요(다른 회사·사내 모델도)",
};
const TOOL_BLOCK_KINDS: readonly string[] = ["claude-code", "fake"];
/** 도구 없는 대화(관측 진단·오브 꾸미기·명령 틀 제안)에 쓸 수 있는 종류(ORB-234) - 서버 src/brains/types.ts 의 NO_TOOL_CHAT_KINDS 와 같다. */
const CHAT_KINDS: readonly string[] = ["claude-code", "codex", "orbit", "fake"];
const NAME_PREFIX: Record<string, string> = { "claude-code": "claude", codex: "codex", orbit: "api" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAuthMode = (v: unknown): v is BrainAuthMode => AUTH_MODES.includes(v as BrainAuthMode);

// ── 목록·상태 ──

/** GET /api/brains 의 brains. 모양이 깨졌으면 null - "두뇌가 없다"로 단정하지 않는다. */
export function readBrains(raw: unknown): Brain[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.brains)) return null;
  return raw.brains.filter((b): b is Brain => isRecord(b) && typeof b.name === "string" && b.name !== "");
}

/** 칸이 없거나 false 면 쓸 수 있는 두뇌, 그 밖의 값은 true 가 아니어도 모르니 고를 수 없는 쪽으로 읽는다. */
export const isUnsupported = (b: Brain): boolean => b.unsupported !== undefined && b.unsupported !== null && b.unsupported !== false;

/** GET /api/brains 응답에서 고를 수 있는 두뇌. 응답이 깨졌으면 빈 목록. */
export const pickableBrains = (raw: unknown): Brain[] => (readBrains(raw) ?? []).filter((b) => !isUnsupported(b));

/** 명령 도구를 끌 수 있는 두뇌 - 서버의 되묻기 대화와 같은 조건이다(틀 제안·오브 꾸미기는 ORB-234 부터 canChatWithoutTools). 읽기 전용은 서버가 실행할 때 강제하므로 저장된 값을 보지 않는다. */
export const canBlockTools = (b: Brain): boolean => !isUnsupported(b) && TOOL_BLOCK_KINDS.includes(b.kind);

/** 오브 꾸미기·명령 틀 제안에 고를 수 있는 두뇌(ORB-234) - 서버가 읽기 전용·도구 없이 돌리고 도구 흔적이면 결과를 버린다. 지원 끝난 종류만 빠진다. */
export const canChatWithoutTools = (b: Brain): boolean => !isUnsupported(b) && CHAT_KINDS.includes(b.kind);

/** 지금 고른 이름이 목록에 있으면 그대로, 아니면 첫 번째, 없으면 빈 글자(고를 수 없음). 이름을 박아 두지 않는다. */
export const pickBrain = (current: string, list: Brain[]): string => (list.some((b) => b.name === current) ? current : (list[0]?.name ?? ""));

/** 저장소를 고치는 역할(담당·구현) - 쓰기 가능(workspace-write) 두뇌여야 한다(ORB-312 3). */
export const WRITE_ROLES: readonly string[] = ["lead", "builder"];
export const AGENT_PICK_BRAIN = "모델을 골라 주세요 - 담당·구현은 쓰기 가능하고 연결 확인을 통과한 모델이 맞아요";
/**
 * 에이전트 만들기의 두뇌 기본값(ORB-312 3) - 사람이 연결 확인을 통과시킨(pass·warn) 두뇌 중에서, 담당·구현이면 쓰기 가능한 것.
 * 맞는 것이 없으면 빈 글자 - 이름 순 첫 두뇌(읽기만·연결 미확인일 수 있다)로 말없이 잡지 않고 사람이 고르게 한다.
 */
export function defaultBrainFor(role: string, list: readonly Brain[]): string {
  const probed = list.filter((b) => b.lastProbe?.status === "pass" || b.lastProbe?.status === "warn");
  const fit = WRITE_ROLES.includes(role) ? probed.filter((b) => b.permission === "workspace-write") : probed;
  return fit[0]?.name ?? "";
}

/** 에이전트의 두뇌가 쓸 수 있는 목록에 없는가 - 목록을 제대로 읽었을 때만 판단한다(아직 못 읽었거나 깨졌으면 모르니 경고하지 않는다). */
export function brainGone(raw: unknown, name: string): boolean {
  return readBrains(raw) !== null && !pickableBrains(raw).some((b) => b.name === name);
}

export const UNSUPPORTED_BRAIN = "더 지원하지 않는 종류의 모델이에요 - 모델을 다시 골라 주세요";
/** 에이전트의 두뇌가 목록에 지원 끝남(unsupported)으로 왔는가(ORB-208) - 목록에 그 이름이 아예 없으면(못 찾음) false. */
export function brainUnsupported(raw: unknown, name: string): boolean {
  const b = (readBrains(raw) ?? []).find((x) => x.name === name);
  return b !== undefined && isUnsupported(b);
}

/** 지원 끝난 두뇌로 보일까 - 목록에 unsupported 로 왔거나, 서버가 등록부에 없는 옛 내장 이름이라고 알려 줬을 때(brainRetired, ORB-208). */
export const brainNotSupported = (raw: unknown, name: string, retired: unknown): boolean => retired === true || brainUnsupported(raw, name);

/** 설명 글. 서버는 설명이 없으면 이름을 채워 주므로, 이름과 같으면 없는 것으로 본다. */
export const brainDescription = (b: Brain): string => (b.label === b.name ? "" : (b.label ?? ""));

/** 인증·키가 바뀌면 카드를 새로 그려 지난 연결 확인 결과를 버린다. */
export const brainCardKey = (b: Brain): string => `${b.name}:${b.windowsSandbox ?? "user"}:${authModeOf(b) ?? ""}:${keyStateOf(b.keyPresent)}`;

export const brainKindText = (b: Brain): string => (isUnsupported(b) ? undefined : BRAIN_KIND[b.kind]) ?? "지원하지 않는 종류";

export const authModeOf = (b: Brain): BrainAuthMode | null => (isAuthMode(b.auth?.mode) ? b.auth.mode : null);

const AUTH_CHIP: Record<BrainAuthMode, BrainChip> = {
  "cli-login": { sym: "●", text: "이 PC 로그인", tone: "muted" },
  "vault-key": { sym: "◆", text: "API 키 · 시크릿 저장소", tone: "muted" },
  env: { sym: "$", text: "환경변수", tone: "muted" },
};

export function authChip(b: Brain): BrainChip {
  const mode = authModeOf(b);
  if (mode === null) return { sym: "?", text: "로그인 방식 확인 불가", tone: "warn" };
  // 시험용 모델은 바깥 모델을 부르지 않아 로그인도 환경변수도 읽지 않는다 - '환경변수'라고 하면 무엇을 넣어야 하는지 찾게 된다(#436)
  if (b.kind === "fake" && mode === "env" && envNameOf(b) === "") return { sym: "○", text: "로그인 필요 없음", tone: "muted" };
  // 환경변수 방식은 어떤 변수인지까지 - 「고치기」를 열지 않아도 보이게(ORB-320 13)
  const env = mode === "env" ? envNameOf(b) : "";
  return env !== "" ? { ...AUTH_CHIP[mode], text: `${AUTH_CHIP[mode].text} ${env}` } : AUTH_CHIP[mode];
}

/** true 만 있음, false 만 없음 - 그 밖의 모든 값은 확인 불가다. */
export const keyStateOf = (v: unknown): KeyState => (v === true ? "present" : v === false ? "absent" : "unknown");

/** API 키 방식 두뇌의 키 상태. 연결 확인이 값을 주면(null 포함) 목록 값보다 앞선다. 다른 방식이면 null. */
export function brainKeyState(b: Brain, probe?: BrainProbe | null): KeyState | null {
  if (authModeOf(b) !== "vault-key") return null;
  return keyStateOf(probe && "keyPresent" in probe ? probe.keyPresent : b.keyPresent);
}

const KEY_CHIP: Record<KeyState, BrainChip> = {
  present: { sym: "✓", text: "키 있음", tone: "ok" },
  absent: { sym: "✕", text: "키 없음", tone: "warn" },
  unknown: { sym: "?", text: "키 확인 불가", tone: "warn" },
};
export const keyChip = (s: KeyState): BrainChip => KEY_CHIP[s];

const KEY_EDIT_TEXT: Record<KeyState, string> = {
  present: "저장된 키 있음 - 바꾸려면 새 키를 넣으세요",
  absent: "저장된 키가 없어요 - 키를 넣어 주세요",
  unknown: "키가 있는지 확인하지 못했어요 - 새 키를 넣으면 바뀌어요",
};
export const keyEditText = (s: KeyState): string => KEY_EDIT_TEXT[s];

// ── 연결 확인 ──

export function readProbe(raw: unknown): BrainProbe {
  const o = isRecord(raw) ? raw : {};
  const status = o.status === "pass" || o.status === "fail" ? o.status : "warn";
  const checks = (Array.isArray(o.checks) ? o.checks : []).filter(isRecord).filter((c) => typeof c.code === "string" && typeof c.message === "string");
  const out: BrainProbe = {
    status,
    checks: checks.map((c) => ({ code: String(c.code), message: String(c.message), level: c.level === "info" || c.level === "error" ? c.level : "warn" })),
    version: typeof o.version === "string" ? o.version : null,
    at: typeof o.at === "string" ? o.at : "",
  };
  if (isRecord(o.login)) {
    const status = o.login.status === "logged-in" || o.login.status === "logged-out" ? o.login.status : "unknown";
    const m = o.login.authMethod;
    out.login = { status, authMethod: m === "claude.ai" || m === "api-key" || m === "chatgpt" ? m : null };
  }
  if ("keyPresent" in o) out.keyPresent = o.keyPresent === true ? true : o.keyPresent === false ? false : null;
  return out;
}

const loginMethodText = (m: "claude.ai" | "api-key" | "chatgpt" | null): string | null => (m === "api-key" ? "API 키" : m === null ? null : "구독 로그인");

function loggedOutHint(b: Brain): string {
  const mode = authModeOf(b);
  if (mode === "vault-key") return "저장한 키를 확인한 뒤 다시 눌러 주세요";
  if (mode === "env") return "Orbit 을 띄운 터미널의 환경변수를 확인한 뒤 다시 눌러 주세요";
  const cli = b.kind === "codex" ? "codex" : b.kind === "claude-code" ? "claude" : "그 도구";
  return `터미널에서 ${cli} 를 열어 로그인한 뒤 다시 눌러 주세요`;
}

/** 연결 확인의 로그인 줄. 이 PC 로그인 방식인데 답이 없으면 숨기지 않고 확인 불가로 보인다. 로그인과 상관없는 방식이고 답도 없으면 null. */
export function loginView(b: Brain, probe: BrainProbe): LoginView | null {
  if (probe.login === undefined) {
    const mode = authModeOf(b);
    if (mode === "vault-key" || mode === "env") return null;
    return { sym: "?", text: "로그인 확인 불가", tone: "warn", hint: null };
  }
  if (probe.login.status === "logged-in") {
    const method = loginMethodText(probe.login.authMethod);
    return { sym: "✓", text: method ? `로그인됨 · ${method}` : "로그인됨", tone: "ok", hint: null };
  }
  if (probe.login.status === "logged-out") return { sym: "✕", text: "로그인 안 됨", tone: "bad", hint: loggedOutHint(b) };
  return { sym: "?", text: "로그인 확인 불가", tone: "warn", hint: null };
}

// ── 만들기·고치기에서 고를 것 ──

const envText = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function readKeyEnv(v: unknown): BrainKeyEnv {
  if (!isRecord(v)) return envText(v);
  const anthropic = envText(v.anthropic);
  const openai = envText(v.openai);
  return anthropic === null && openai === null ? null : { anthropic, openai };
}

/** 빈칸일 때 쓸 변수 이름. API 직접은 고른 API 형식에 따라 다르다. */
export function keyEnvFor(kind: BrainKindOption, api: "anthropic" | "openai"): string | null {
  return kind.keyEnv !== null && typeof kind.keyEnv === "object" ? kind.keyEnv[api] : kind.keyEnv;
}

/** GET /api/brains/kinds. 못 읽었거나 깨졌으면 고를 수 있는 종류 0 - 화면이 목록을 지어내지 않는다. */
export function readBrainKinds(raw: unknown): BrainCatalog {
  const o = isRecord(raw) ? raw : {};
  const v = isRecord(o.vault) ? o.vault : {};
  const ok = v.ok === true;
  const vault: VaultState = { ok, reason: ok ? "" : typeof v.reason === "string" && v.reason !== "" ? v.reason : "시크릿 저장소 상태를 확인하지 못했어요." };
  const kinds: BrainKindOption[] = [];
  for (const k of Array.isArray(o.kinds) ? o.kinds : []) {
    if (!isRecord(k) || typeof k.kind !== "string" || k.kind === "") continue;
    const authModes = (Array.isArray(k.authModes) ? k.authModes : []).filter(isAuthMode);
    if (authModes.length === 0) continue;
    kinds.push({
      kind: k.kind,
      label: typeof k.label === "string" && k.label !== "" ? k.label : (BRAIN_KIND[k.kind] ?? k.kind),
      blurb: KIND_BLURB[k.kind] ?? "",
      authModes,
      keyEnv: readKeyEnv(k.keyEnv),
      models: (Array.isArray(k.models) ? k.models : []).filter((m): m is string => typeof m === "string" && m !== ""),
    });
  }
  return { kinds, vault };
}

function vaultBlockedText(kind: BrainKindOption, vault: VaultState): string {
  // 서버 이유가 이미 환경변수를 안내하면 같은 말을 덧붙이지 않는다.
  return kind.authModes.includes("env") && !vault.reason.includes("환경변수") ? `${vault.reason} 환경변수 방식으로 쓸 수 있어요.` : vault.reason;
}

/** vault.ok 가 true 일 때만 API 키 방식을 고를 수 있다. */
export function authChoices(kind: BrainKindOption, vault: VaultState): AuthChoice[] {
  return kind.authModes.map((mode) => {
    const blocked = mode === "vault-key" && vault.ok !== true;
    return { mode, disabled: blocked, reason: blocked ? vaultBlockedText(kind, vault) : null };
  });
}

/** 고를 수 있는 것 가운데 첫 번째. 환경변수는 고급이라 다른 길이 없을 때만. 없으면 null. */
export function defaultAuthMode(kind: BrainKindOption, vault: VaultState): BrainAuthMode | null {
  const open = authChoices(kind, vault).filter((c) => !c.disabled);
  return (open.find((c) => c.mode !== "env") ?? open[0])?.mode ?? null;
}

/**
 * 고칠 때는 저장된 방식을 그대로 둔다 - 금고가 잠시 안 돼도 저장만으로 방식이 몰래 바뀌지 않게.
 * 새로 만들 때 「API 키로 연결」로 열었으면(prefer "api-key", ORB-272) 키 방식이 골라진 채 - 금고가 되면 금고 키, 안 되면 환경변수 이름.
 */
export function initialAuthMode(stored: BrainAuthMode | null, kind: BrainKindOption, vault: VaultState, prefer?: "api-key"): BrainAuthMode | null {
  if (stored !== null && kind.authModes.includes(stored)) return stored;
  if (prefer === "api-key") {
    const open = authChoices(kind, vault).filter((c) => !c.disabled).map((c) => c.mode);
    const key = (["vault-key", "env"] as const).find((m) => open.includes(m));
    if (key !== undefined) return key;
  }
  return defaultAuthMode(kind, vault);
}

export const modelPickOf = (model: string | null | undefined, models: string[]): string => (!model ? "" : models.includes(model) ? model : MODEL_CUSTOM);

/** 비워 두면 null = 그 도구의 기본 모델. */
export function resolveModel(pick: string, text: string, models: string[]): string | null {
  const v = (models.length === 0 || pick === MODEL_CUSTOM ? text : pick).trim();
  return v === "" ? null : v;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
const fit = (s: string, max: number) => s.slice(0, max).replace(/[-_]+$/, "");

/** 종류·모델에서 이름을 지어 준다. 서버 이름 규칙을 지키고, 같은 이름을 POST 하면 고치기가 되므로 있는 이름은 피한다. */
export function suggestBrainName(kind: string, model: string | null, taken: readonly string[]): string {
  const raw = NAME_PREFIX[kind] ?? slug(kind);
  const prefix = /^[a-z]/.test(raw) ? raw : "brain";
  const m = model === null ? "" : slug(model);
  const base = fit(m === "" ? prefix : m.startsWith(`${prefix}-`) ? m : `${prefix}-${m}`, 40);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const next = `${fit(base, 40 - suffix.length)}${suffix}`;
    if (!taken.includes(next)) return next;
  }
}

export type BrainFormCheck = {
  isEdit: boolean;
  name: string;
  taken: readonly string[];
  mode: BrainAuthMode | null;
  storedMode: BrainAuthMode | null;
  vaultOk: boolean;
  keyFilled: boolean;
  env: string;
  keyEnv: string | null;
  timeout: string;
  baseUrl: string;
};

/** 보내기 전에 막을 까닭 하나(쉬운 말), 없으면 null. 최종 판정은 서버다. */
export function brainFormProblem(c: BrainFormCheck): string | null {
  if (!BRAIN_NAME_RE.test(c.name)) return "이름은 영어 소문자로 시작하고, 소문자·숫자·-·_ 로 40자까지 써요";
  if (!c.isEdit && c.taken.includes(c.name)) return "같은 이름의 모델이 있어요 - 다른 이름을 써 주세요";
  if (c.mode === null) return "로그인 방식을 골라 주세요";
  if (c.mode === "vault-key") {
    if (!c.vaultOk && (c.keyFilled || c.storedMode !== "vault-key")) return "시크릿 저장소를 쓸 수 없어요 - 다른 로그인 방식을 골라 주세요";
    if (!c.keyFilled && c.storedMode !== "vault-key") return "API 키를 넣어 주세요";
  }
  if (c.mode === "env") {
    // 이름을 비울 수 있다 - 기본 이름이 있는 종류는 그것을 쓰고, 없는 종류(개발용 fake)는 넘길 변수가 없다.
    const name = c.env.trim() || c.keyEnv;
    if (name && !ENV_NAME_RE.test(name)) return "환경변수 이름은 영어·숫자·_ 만 써요";
  }
  const t = c.timeout.trim();
  if (t !== "" && (!/^[0-9]+$/.test(t) || Number(t) <= 0)) return "제한 시간은 1 이상의 숫자로 적어 주세요";
  const raw = c.baseUrl.trim();
  if (raw !== "") {
    const url = modelAddress(raw);
    if (url === null) return MODEL_ADDRESS_FORMAT;
    if (hasModelAddressSecrets(raw, url)) return MODEL_ADDRESS_SECRET;
  }
  return null;
}

// ── 보낼 본문 ──

/** 두뇌 고르기 칸의 이름표 - 설명 탭(clarifyBrainText)과 같은 '이름 · 종류 · 로그인 · 모델' 한 꼴. 'codex - codex' 처럼 이름을 두 번 쓰지 않는다(ORB-320 2). */
export const brainPickText = (b: Brain): string => [b.name, brainKindText(b), authChip(b).text, b.model ? `모델 ${b.model}` : "기본 모델"].join(" · ");

/** 연결 확인 결과 표지 - 홈 첫 세팅과 두뇌 카드가 같은 말을 한다(ORB-320 1). */
export const PROBE_STATE: Readonly<Record<BrainProbe["status"], { sym: string; text: string; tone: ToneName }>> = {
  pass: { sym: "✓", text: "연결됨", tone: "ok" },
  warn: { sym: "▲", text: "확인 일부 못 함", tone: "warn" },
  fail: { sym: "✕", text: "연결 안 됨", tone: "bad" },
};

/**
 * 읽기 전용 모델의 확인 결과를 목록 줄에도 올릴지 - 지금 지문으로 증명된 것만 줄에서 뺀다.
 * 실패(쓰기가 됨)·증명 못 함·낡음·확인 안 함(null)은 펼치지 않아도 줄에 보인다. 읽기 전용이 아닌 모델(undefined)은 해당 없음.
 */
export const readOnlyOnRow = (s: ReadOnlyStatus | null | undefined): boolean => s !== undefined && !(s !== null && s.current && s.verdict === "proved");

/** 서버가 보관한 마지막 연결 확인(ORB-272 - 지금 설정과 같을 때만 온다). 모양이 이상하면 null(모름 - '아직 안 함'). */
export function savedProbe(b: Brain): { status: BrainProbe["status"]; at: string | null } | null {
  const last: unknown = b.lastProbe;
  if (last === null || typeof last !== "object") return null;
  const { status, at } = last as { status?: unknown; at?: unknown };
  if (status !== "pass" && status !== "warn" && status !== "fail") return null;
  return { status, at: typeof at === "string" ? at : null };
}

const DISPLAY_ONLY = ["builtin", "keyPresent", "unsupported", "lastProbe", "probeGen", "baseUrlWarning"] as const;

/** 저장된 두뇌에서 화면용 칸을 뗀 프로필 - 이 화면에 없는 칸(cli·envAllow·location·options…)을 다시 보내 잃지 않게 한다. */
export function storedProfile(b: Brain): Record<string, unknown> {
  const out: Record<string, unknown> = { ...b };
  for (const k of DISPLAY_ONLY) delete out[k];
  return out;
}

const envAllowOf = (b: Brain | null): string[] => (Array.isArray(b?.envAllow) ? b.envAllow.filter((n) => typeof n === "string") : []);

/** 환경변수 방식 두뇌의 변수 이름(서버는 envAllow 로 받는다). 다른 방식이면 빈 글자. */
export function envNameOf(b: Brain): string {
  if (authModeOf(b) !== "env") return "";
  if (b.kind === "orbit") return envText(b.options?.keyEnv) ?? (apiFormatOf(b) === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY");
  return envText(b.auth?.env) ?? envAllowOf(b)[0] ?? "";
}

export const apiFormatOf = (b: Brain | null): "anthropic" | "openai" => (b?.options?.api === "openai" ? "openai" : "anthropic");
export const baseUrlOf = (b: Brain | null): string => (typeof b?.options?.baseUrl === "string" ? b.options.baseUrl : "");

// ── 값 매기는 방식(ORB-539) - 정해 둔 글이 없으면 서버가 로그인 방식에서 정한다(src/brains/pricing.ts 를 같이 쓴다) ──

/** 「값 매기는 방식」 칸에서 고른 것. 빈 글자 = 기본(저장하지 않아 로그인 방식이 바뀌면 따라온다). */
export type PricingPick = "" | Pricing;
export const PRICING_OPTIONS: [value: PricingPick, label: string][] = [
  ["", "기본(로그인 방식 따라: 이 PC 로그인은 구독, API 키는 쓴 만큼)"],
  ["subscription_included", "구독에 포함"],
  ["metered", "쓴 만큼(API 요금)"],
  ["unknown", "모름"],
];
export const PRICING_RATES_TEXT = "단가로 계산";
/** 저장된 pricing 이 단가 객체(API 직접)인가 - 화면은 이 값을 고치거나 덮지 않는다. */
export const pricingRates = (b: Brain | null): boolean => isRecord(b?.options?.pricing);
/** 칸의 처음 값 - 정해 둔 글이면 그것, 아니면 기본. */
export function pricingPickOf(b: Brain | null): PricingPick {
  const v = b?.options?.pricing;
  return isPricing(v) ? v : "";
}

const PRICING_CHIP: Record<Pricing, BrainChip> = {
  subscription_included: { sym: "↻", text: "구독", tone: "muted" },
  metered: { sym: "$", text: "쓴 만큼", tone: "muted" },
  unknown: { sym: "?", text: "값 모름", tone: "warn" },
};
/** 모델 목록의 값 매기는 방식 표지 - 지금 적용되는 것. 정해 두지 않았으면 '(기본)', 단가 객체면 '단가로 계산'. */
export function pricingChip(b: Brain): BrainChip {
  if (pricingRates(b)) return { sym: "$", text: PRICING_RATES_TEXT, tone: "muted" };
  const env = envText(b.auth?.env);
  const { pricing, source } = pricingFor(b.options?.pricing, pricingAuthOf(b.kind, authModeOf(b), env !== null ? [env, ...envAllowOf(b)] : envAllowOf(b)));
  const chip = PRICING_CHIP[pricing];
  return source === "default" ? { ...chip, text: `${chip.text}(기본)` } : chip;
}

// ── 실행 비용 표시(ORB-539) - 원장 줄이 구독이면 금액 대신 '구독'. 서버가 costLedger 를 싣지 않았으면 지금처럼 금액 ──

type RunCost = Pick<Run, "costUsd" | "costLedger">;
/** 실행 한 줄의 비용 글 - 구독이면 '구독'(금액 0 도 아님), 금액이 있으면 money(금액), 없으면 null(부르는 쪽이 지금처럼 상태 글을). */
export function runCostText(r: RunCost, money: (usd: number) => string): string | null {
  if (r.costLedger === "subscription") return COST_STATUS.subscription ?? "구독";
  return typeof r.costUsd === "number" ? money(r.costUsd) : null;
}
/** 여러 실행의 비용 합 - 구독 run 은 금액 합에서 빼고 따로 센다. unknown: 구독이 아닌데 금액이 없는 run 이 있다. */
export function runCostTotal(runs: readonly RunCost[]): { usd: number; unknown: boolean; subscription: number } {
  let usd = 0;
  let unknown = false;
  let subscription = 0;
  for (const r of runs) {
    if (r.costLedger === "subscription") subscription += 1;
    else if (r.costUsd === null) unknown = true;
    else if (typeof r.costUsd === "number") usd += r.costUsd;
  }
  return { usd, unknown, subscription };
}

export type BrainDraft = {
  name: string;
  kind: string;
  label: string;
  model: string | null;
  permission: "read-only" | "workspace-write";
  mode: BrainAuthMode;
  env: string;
  keyEnv: string | null;
  timeout: string;
  api: "anthropic" | "openai";
  baseUrl: string;
  /** 값 매기는 방식(ORB-539). 빈 글자 = 기본(저장된 글을 지운다), 글 = 그 값으로. 빠지면 저장된 값을 건드리지 않는다. 단가 객체는 늘 그대로. */
  pricing?: PricingPick;
};

/** POST /api/brains 본문. 키 값은 여기 절대 넣지 않는다(PUT …/key 로 따로). */
export function brainBody(stored: Brain | null, d: BrainDraft): Record<string, unknown> {
  const body: Record<string, unknown> = { ...(stored ? storedProfile(stored) : {}), name: d.name, kind: d.kind, model: d.model, permission: d.permission };
  body.auth = { mode: d.mode };
  // 화면에 보이던 변수 이름만 바꾸고, 화면에 없는 envAllow 이름은 그대로 둔다.
  const shown = stored ? envNameOf(stored) : "";
  const kept = envAllowOf(stored).filter((n) => n !== shown);
  const env = d.env.trim() || d.keyEnv;
  body.envAllow = d.mode === "env" && env ? [env, ...kept.filter((n) => n !== env)] : kept;
  if (d.label.trim() !== "") body.label = d.label.trim();
  if (d.timeout.trim() !== "") body.timeoutSec = Number(d.timeout.trim());
  if (d.kind === "orbit") {
    const options: Record<string, unknown> = { ...stored?.options, api: d.api };
    if (d.mode === "env" && env) options.keyEnv = env;
    else delete options.keyEnv;
    if (d.baseUrl.trim() === "") delete options.baseUrl;
    else options.baseUrl = d.baseUrl.trim();
    body.options = options;
  } else if (d.mode !== "env" && stored?.options) {
    const options = { ...stored.options };
    delete options.keyEnv;
    body.options = options;
  }
  // 값 매기는 방식은 모든 로그인 방식 갈래 뒤에 한 번 - 단가 객체(API 직접)는 덮지 않는다.
  if (d.pricing !== undefined) {
    const options: Record<string, unknown> = isRecord(body.options) ? { ...body.options } : {};
    if (!isRecord(options.pricing)) {
      if (d.pricing === "") delete options.pricing;
      else options.pricing = d.pricing;
    }
    if (body.options !== undefined || Object.keys(options).length > 0) body.options = options;
  }
  return body;
}

const GENERIC_ERROR = /^요청 실패\(\d+\)$/;
const statusOf = (err: unknown): unknown => (typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined);

/** 서버 거절 글. 서버 문장은 그대로 보이고, 문장이 없을 때만 503(금고 불가)을 쉬운 말로 바꾼다. */
export function brainErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message !== "" && !GENERIC_ERROR.test(message)) return message;
  if (statusOf(err) === 503) return "시크릿 저장소를 쓸 수 없어요 - 잠시 뒤 다시 해 주세요";
  return message || "저장하지 못했어요";
}

/** 두뇌 지우기 거절. 409 는 쓰는 에이전트가 있다는 뜻이고 서버 문장(이름·남은 수)을 그대로 보인다. */
export function brainDeleteErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (statusOf(err) === 409 && (message === "" || GENERIC_ERROR.test(message))) return "이 모델을 쓰는 에이전트가 있어 지울 수 없어요 - 에이전트의 모델을 먼저 바꿔 주세요";
  return brainErrorText(err);
}


/**
 * 키 칸 바로 아래 빨간 글(ORB-273 S047) - 창은 열어 둔 채 다시 넣게 한다. 이유 안의 '-' 와 겹치지 않게 ':' 로 잇고, 키 값이 섞인 이유는 버린다.
 */
export function keyRejectText(err: unknown, secret: string): string {
  const why = err instanceof Error ? brainErrorText(err) : "";
  const safe = why !== "" && (secret === "" || !why.includes(secret));
  return `모델은 저장했어요. 키는 받지 않았어요${safe ? `: ${why.replace(/[.。]\s*$/, "")}` : ""}. 키를 다시 넣고 「키 저장」을 누르면 키만 보내요.`; // 실제 버튼 이름(ORB-320 5)
}

/** codex 의 'Windows 샌드박스' 고르기 칸은 Orbit 이 Windows 에서 돌 때만 쓸모 있다(ORB-241). 모르는 OS 면 숨긴다 - 이미 고른 '격리 약함'은 표지로 따로 보인다. */
export const showWindowsSandbox = (platform: string | undefined): boolean => platform === "win32";
/** 고르기 칸 선택지 - 영어 원문 대신 무엇이 달라지는지. */
export const WINDOWS_SANDBOX_OPTIONS: [value: "user" | "unelevated", label: string][] = [
  ["user", "내 Codex 설정 그대로(기본)"],
  ["unelevated", "관리자 설정 없이(격리 약함)"],
];
export const WINDOWS_SANDBOX_HINT = "Windows 에서 codex 가 쓰는 샌드박스예요. '관리자 설정 없이'는 관리자 권한 설치 없이 돌지만 격리가 약해서, Orbit 의 격리 실행 환경으로 치지 않아요.";

/**
 * 환경변수 방식 두뇌의 서버 거절이 '변수 이름' 칸의 문제면 그 칸 아래에 보일 글(ORB-329 21), 아니면 null(지금처럼 창 아래).
 * 칸이 이름을 보이므로 앞머리 '<이름>: ' 는 떼고, 예시는 이 종류의 키 이름(Codex 면 CODEX_API_KEY)으로 바꾼다.
 */
export function envRejectText(text: string, envName: string, keyEnv: string | null): string | null {
  const t = text.trim();
  const about = (envName !== "" && t.startsWith(`${envName}:`)) || /(?:두뇌|모델)·검사 프로그램에 넘기지 않아요|모델 제공자 키\(예:|Claude Code (?:두뇌|모델)·리뷰 에이전트에만 넘길 수 있어요/.test(t); // GUARD:orb329-env-field
  if (!about) return null;
  const body = envName !== "" && t.startsWith(`${envName}:`) ? t.slice(envName.length + 1).trim() : t;
  return keyEnv === null ? body : body.replace(/\(예: [A-Z_·]+\)/, `(예: ${keyEnv})`);
}
