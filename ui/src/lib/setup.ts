// 첫 세팅(ORB-196) — 에이전트가 하나도 없을 때 홈에 한 번 뜨는 기본 세팅의 판정. React 없는 순수 함수라 루트 시험이 직접 부른다.
// 서버에 "끝냈다" 표시를 두지 않는다 — 띄울지·단계가 됐는지는 지금 데이터로만 계산한다. 못 읽은 것은 "됨"으로 치지 않는다(fail-closed).
import { brainBody, pickableBrains, readBrains, suggestBrainName } from "./brains.ts";
import type { Brain, BrainProbe, DetectedBrain, Project } from "./types.ts";

export type StepState = "done" | "todo" | "unknown";

/** 띄울지 — 목록을 다 읽었고 에이전트가 하나도 없을 때만. 은퇴한 에이전트도 "있음"이다(`/api/agents?all=1`). */
export function showFirstSetup(d: { ready: boolean; agents: readonly unknown[] }): boolean {
  return d.ready && d.agents.length === 0;
}

/** 키를 정렬한 JSON — 같은 내용이면 같은 글. 배열 순서는 그대로(순서가 바뀌어도 다른 지문 — 지나치게 무효화하는 쪽이 fail-closed). */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (typeof v === "object" && v !== null) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]));
  return v;
}

/**
 * 두뇌의 지문 — 연결 확인 결과가 어느 설정에서 나왔는지. 인증 칸을 골라 담지 않고 서버가 준 그 두뇌 객체 전체를 쓴다(ORB-196 R2:
 * options.keyEnv 처럼 빠뜨린 칸이 생기지 않게). 무엇이든 바뀌면 옛 결과는 지금 설정의 증거가 아니다.
 * 빼는 칸 없음 — GET /api/brains 의 두뇌 객체에는 연결 확인이 바꾸는 칸(확인 시각 등)이 없다(확인 결과는 이 카드의 상태에만 있다).
 */
export function authPrint(b: Brain): string {
  // lastProbe 는 연결 확인이 바꾸는 칸이라 지문에서 뺀다(ORB-272) — 넣으면 확인할 때마다 이 카드의 결과가 스스로 무효가 된다.
  const { lastProbe: _seen, ...rest } = b;
  return JSON.stringify(stable(rest));
}

/** 이 카드에서 돌린 연결 확인 한 번 — 결과와, 그때의 인증 지문. */
export type SeenProbe = { probe: BrainProbe; auth: string };

/** 지금 목록의 두뇌에 아직 유효한 연결 확인 결과 — 인증 지문이 같을 때만. 다르면 확인 안 한 것(undefined). */
export function probeFor(b: Brain, probes: Readonly<Record<string, SeenProbe | undefined>>): BrainProbe | undefined {
  const s = probes[b.name];
  return s !== undefined && s.auth === authPrint(b) ? s.probe : undefined;
}

/**
 * 이 카드에서 돌린 결과가 없으면 서버에 남은 마지막 연결 확인(ORB-272) — 새로 고침 뒤에도 '됨'. 서버가 지금 설정과 지문이 같을 때만 준다.
 * 모양이 이상하면 없음(모름 — '확인 필요').
 */
export function statusFor(b: Brain, probes: Readonly<Record<string, SeenProbe | undefined>>): BrainProbe["status"] | undefined {
  const p = probeFor(b, probes);
  if (p !== undefined) return p.status;
  const last = b.lastProbe;
  return last !== null && typeof last === "object" && (last.status === "pass" || last.status === "warn" || last.status === "fail") ? last.status : undefined;
}

/**
 * ① 두뇌 — 고를 두뇌 0개면 todo. 있으면 이 카드에서 돌린 연결 확인 결과로: pass·warn 이 하나라도 있으면 done,
 * 확인한 것이 모두 fail 이고 확인 안 한 것이 없으면 todo, 아직 확인하지 않았으면 unknown("연결 확인 필요"). 목록 오류·모양 깨짐은 unknown.
 * 확인 뒤 인증 설정이 바뀐 결과는 쓰지 않는다(probeFor).
 */
export function brainStep(raw: unknown, error: boolean, probes: Readonly<Record<string, SeenProbe | undefined>>): { state: StepState; brains: Brain[] } {
  if (error || raw === undefined) return { state: "unknown", brains: [] };
  const brains = pickableBrains(raw);
  const shaped = typeof raw === "object" && raw !== null && Array.isArray((raw as { brains?: unknown }).brains);
  if (!shaped) return { state: "unknown", brains: [] };
  if (brains.length === 0) return { state: "todo", brains };
  const seen = brains.map((b) => statusFor(b, probes));
  if (seen.some((s) => s === "pass" || s === "warn")) return { state: "done", brains };
  if (seen.every((s) => s === "fail")) return { state: "todo", brains };
  return { state: "unknown", brains };
}

/** ② 예산 — GET /api/budget 의 unset. 전체 정책이 있거나, 프로젝트가 있고 모두 프로젝트 정책으로 덮였으면 done. 못 읽거나 모양이 다르면 unknown. */
export function budgetStep(raw: unknown, error: boolean, projectCount: number): StepState {
  if (error || typeof raw !== "object" || raw === null) return "unknown";
  const unset = (raw as { unset?: unknown }).unset;
  if (typeof unset !== "object" || unset === null) return "unknown";
  const { global, projects } = unset as { global?: unknown; projects?: unknown };
  if (typeof global !== "boolean" || !Array.isArray(projects)) return "unknown";
  if (!global) return "done";
  return projectCount > 0 && projects.length === 0 ? "done" : "todo";
}

/** ③ 프로젝트·저장소 — 저장소가 붙은 프로젝트가 하나라도 있으면 done. */
export function repoStep(projects: readonly Pick<Project, "repos" | "archived">[]): StepState {
  return projects.some((p) => !p.archived && p.repos.length > 0) ? "done" : "todo";
}

/** 첫 프로젝트(저장소가 붙은 것 먼저) — ④ 에이전트 양식의 기본 프로젝트. */
export function firstProjectId(projects: readonly Pick<Project, "id" | "repos" | "archived">[]): string | null {
  const live = projects.filter((p) => !p.archived);
  return (live.find((p) => p.repos.length > 0) ?? live[0])?.id ?? null;
}

/** ④ 에이전트 만들기 버튼 — 고를 두뇌가 1개 이상이면 연다(만들기 양식과 같은 규칙). 연결 상태가 나쁘면 서버가 맡기기에서 보류로 막는다. */
export const canMakeAgent = (raw: unknown): boolean => pickableBrains(raw).length > 0;

// ── 예산 ──

/** 미리 채우는 값 — 화면에 보일 뿐, 사람이 "정하기"를 누르기 전에는 정책이 생기지 않는다. 하루 창은 UTC 기준. */
export const BUDGET_PRESET = { scope: "global", metric: "runs", window: "day" } as const;
export const BUDGET_DEFAULT_LIMIT = "30";

export const BUDGET_LIMIT_HINT = "0 이상의 정수를 적어 주세요";
/** 예산 칸 아래 안내를 보일까(ORB-208) — 값이 있는데 정수 모양이 아닐 때만. 비어 있으면 보이지 않는다. */
export const budgetLimitInvalid = (limitText: string): boolean => limitText.trim() !== "" && budgetBody(limitText, false) === null;

/** POST /api/budgets 본문. 한도는 0 이상의 정수만(0 은 무제한이 아니라 0). 모양이 아니면 null — 보내지 않는다. */
export function budgetBody(limitText: string, unlimited: boolean): Record<string, unknown> | null {
  if (unlimited) return { ...BUDGET_PRESET, unlimited: true };
  const t = limitText.trim();
  if (!/^\d{1,9}$/.test(t)) return null;
  return { ...BUDGET_PRESET, limit: t };
}

/** 위임 run 의 outcome(`admission:BUDGET_UNSET`) 또는 맡기기 응답의 hold(`BUDGET_UNSET: …`)가 예산 미설정 막힘인가. */
export function isBudgetUnset(v: string | null | undefined): boolean {
  return typeof v === "string" && (v === "admission:BUDGET_UNSET" || v.startsWith("BUDGET_UNSET:"));
}

/** 지켜볼 가지에서 커밋을 못 찾은 맡기기 보류(서버 src/delegate/delegate.ts `baseOf`)면 프로젝트 화면으로 가는 길(#243). */
export function watchHoldHref(hold: string | null | undefined, projectId: string | null | undefined): string | null {
  return typeof hold === "string" && hold.includes("지켜볼 가지를 바꿔") && typeof projectId === "string" && projectId !== "" ? `#/projects/${encodeURIComponent(projectId)}` : null;
}
export const WATCH_HOLD_LINK = "프로젝트 화면에서 지켜볼 가지 바꾸기";

/** 지켜볼 가지 입력(쉼표로 나눔) → 목록. 빈 칸은 뺀다. */
export const parseWatchBranches = (text: string): string[] => text.split(",").map((s) => s.trim()).filter((s) => s !== "");

export const WRITE_DENIED_TEXT = "쓰기가 거부됐어요 — 이 두뇌 연결은 읽기 전용이에요.";
export const PERMISSION_REQUEST_LINK = "권한 넓히기 요청 보기";
export const WIDEN_IN_BRAINS = "권한을 넓히려면 두뇌 화면에서 고쳐 주세요";
/**
 * 쓰기 거부와 같은 근거 실행의 요청 상태만 읽는다. refs·모델 글을 다시 판정하지 않는다.
 * 옛 응답은 기존 열린 요청 링크·두뇌 화면 안내를 유지한다.
 */
export function writeDeniedNote(r: { writeDenied?: unknown; permissionRequestId?: unknown; permissionRequest?: unknown }): { text: string; href: string | null; hint: string | null } | null {
  if (r.writeDenied !== true) return null;
  const id = typeof r.permissionRequestId === "string" && r.permissionRequestId !== "" ? r.permissionRequestId : null;
  const fallback = { text: WRITE_DENIED_TEXT, href: id === null ? null : `#/approvals/${encodeURIComponent(id)}`, hint: id === null ? WIDEN_IN_BRAINS : null };
  const p = r.permissionRequest;
  if (typeof p !== "object" || p === null) return fallback;
  const { id: requestId, status, answer, appliedAt, effectLive } = p as Record<string, unknown>;
  if (typeof requestId !== "string" || requestId === "" || typeof status !== "string") return fallback;
  let state: string;
  let hint: string | null = null;
  if (status === "open") state = "권한 넓히기 요청이 기다리고 있어요.";
  else if (status === "answered" && ["approve", "reject", "hold"].includes(String(answer))) state = "답이 접수됐고 아직 적용 전이에요.";
  else if (status === "applied" && typeof appliedAt === "string" && appliedAt !== "") {
    if (answer === "approve") {
      state = "권한 넓히기를 승인해 적용했어요.";
      if (effectLive !== true) hint = "현재 권한은 두뇌 화면에서 확인해 주세요.";
    } else if (answer === "reject") state = "권한 넓히기를 거절했어요.";
    else if (answer === "hold") state = "보류로 닫혔어요. 권한은 넓히지 않았어요.";
    else return fallback;
  } else if (status === "expired") state = "권한 넓히기 요청이 만료됐어요.";
  else if (status === "superseded") state = "다른 권한 넓히기 요청으로 바뀌었어요.";
  else return fallback;
  return { text: `이 실행에서 쓰기가 거부됐어요. ${state}`, href: `#/approvals/${encodeURIComponent(requestId)}`, hint };
}

// ── 두뇌 ──

/** 감지 응답(GET /api/brains/detect)을 읽는다. 모양이 깨졌으면 null — "못 찾음"으로 단정하지 않는다. */
export function readDetected(raw: unknown): DetectedBrain[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const list = (raw as { brains?: unknown }).brains;
  if (!Array.isArray(list)) return null;
  const out: DetectedBrain[] = [];
  for (const x of list) {
    if (typeof x !== "object" || x === null) return null;
    const { kind, found, login } = x as Record<string, unknown>;
    if ((kind !== "claude-code" && kind !== "codex") || typeof found !== "boolean") return null;
    let l: DetectedBrain["login"] = null;
    if (typeof login === "object" && login !== null) {
      const s = (login as { status?: unknown }).status;
      const m = (login as { authMethod?: unknown }).authMethod;
      l = { status: s === "logged-in" || s === "logged-out" ? s : "unknown", authMethod: typeof m === "string" ? m : null };
    }
    out.push({ kind, found, login: found ? (l ?? { status: "unknown", authMethod: null }) : null });
  }
  return out;
}

/** 감지 한 줄의 상태 — 연결할 수 있음(찾음·로그인됨) / 로그인 필요 / 확인 불가 / 못 찾음. */
export type DetectView = "ready" | "login" | "unknown" | "missing";
export function detectView(d: DetectedBrain): DetectView {
  if (!d.found) return "missing";
  if (d.login?.status === "logged-in") return "ready";
  if (d.login?.status === "logged-out") return "login";
  return "unknown";
}

/** 두뇌 이름 목록 — 목록을 성공적으로 읽었을 때만. 읽는 중·오류·모양 이상이면 null(모름 — 새 두뇌를 만들지 않는다). */
export function brainNames(raw: unknown, error: boolean): string[] | null {
  if (error || raw === undefined) return null;
  return readBrains(raw)?.map((b) => b.name) ?? null;
}

export const LIST_UNREAD = "두뇌 목록을 읽지 못했어요 — 다시 시도해 주세요.";
export const NAME_TAKEN = "이미 같은 이름의 두뇌가 있어요 — 목록을 다시 확인해 주세요.";

/**
 * "이걸로 연결"을 누른 순간의 본문. 화면에 보인 목록(taken)으로 이름을 정하고, 방금 다시 읽은 목록(fresh)에 같은 이름이 있거나
 * 다시 읽기가 실패·모양 이상이면 만들지 않는다 — 서버는 같은 이름 POST 를 기존 두뇌 고치기로 받으므로(권한이 넓어질 수 있다).
 */
export function connectBody(kind: "claude-code" | "codex", taken: readonly string[] | null, fresh: unknown): { body: Record<string, unknown> } | { error: string } {
  const now = brainNames(fresh, false);
  if (taken === null || now === null) return { error: LIST_UNREAD };
  // createOnly: 막는 것은 서버다(R2) — 같은 이름이 그사이 생겨도 서버가 409 로 거절하고 기존 두뇌를 고치지 않는다. 위 미리 읽기는 안내용.
  const body: Record<string, unknown> = { ...firstBrainBody(kind, taken), createOnly: true };
  return now.includes(String(body.name)) ? { error: NAME_TAKEN } : { body };
}

/** 첫 세팅에서만 같은 종류 연결을 재사용한다. 만들기 대화의 연결 정책은 그대로다. */
export function setupConnectBody(kind: "claude-code" | "codex", taken: readonly string[] | null, fresh: unknown): ReturnType<typeof connectBody> {
  const list = readBrains(fresh);
  if (list === null) return { error: LIST_UNREAD };
  const plan = connectBody(kind, taken, fresh);
  if ("error" in plan) return plan;
  if (list.some((b) => b.kind === kind)) return { error: "이미 같은 종류의 연결이 있어요 — 기존 연결을 확인해 주세요." };
  return plan;
}

/** "이걸로 연결" — 찾은 CLI 를 이 PC 로그인 방식·고치기까지 권한으로 만드는 POST /api/brains 본문. 키 값은 없다. */
export function firstBrainBody(kind: "claude-code" | "codex", taken: readonly string[]): Record<string, unknown> {
  return brainBody(null, { name: suggestBrainName(kind, null, taken), kind, label: "", model: null, permission: "workspace-write", mode: "cli-login", env: "", keyEnv: null, timeout: "", api: "anthropic", baseUrl: "" });
}

export const CLI_NAME: Record<DetectedBrain["kind"], string> = { "claude-code": "claude", codex: "codex" };
export const DETECT_LABEL: Record<DetectedBrain["kind"], string> = { "claude-code": "Claude Code", codex: "Codex" };

/**
 * 저장소 붙이기 알림(ORB-272) — 이미 그 프로젝트에 붙어 있던 저장소를 다시 붙이면(서버 reattached) 새로 생긴 것처럼 말하지 않는다:
 * 파랑 안내 "이미 ○○ 프로젝트에 붙어 있어 그리로 데려왔어요". 처음 붙였으면 초록 "붙였어요".
 */
export function attachToast(p: Pick<Project, "name" | "watchBranches"> & { reattached?: boolean }): { text: string; tone: "ok" | "info" } {
  if (p.reattached === true) return { text: `이미 ${p.name} 프로젝트에 붙어 있어 그리로 데려왔어요 — 새 프로젝트는 만들지 않았어요`, tone: "info" };
  return { text: `붙였어요: ${p.name} — 지켜볼 가지 ${p.watchBranches.join(", ") || "없음"}`, tone: "ok" };
}
