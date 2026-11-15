// 예산 화면의 순수 판단(ORB-268) — React 없는 값·함수라 시험이 직접 import 한다.

/** 원장 줄의 '보류' 표지(S005) — 두뇌를 부르기 전에 멈춘 run. 서버(listCosts)가 run 끝 상태로 estop·blocked 를 정한다. */
export const HELD_LABEL: Record<"estop" | "blocked", string> = { estop: "모두 멈춤으로 보류", blocked: "시작 전에 보류" };

type PolicyKey = { id: string; scope: string; scopeId: string | null; metric: string; window: string };

/**
 * 같은 범위·지표·창의 정책이 이미 있으면 그 id(S015) — 서버도 거절하지만 확인창까지 간 뒤에야 빨간 글이 뜨던 것을 만들기 전에 알린다.
 * 프로젝트·에이전트 범위인데 대상을 아직 안 골랐으면 비교하지 않는다(null).
 */
export function samePolicy(policies: readonly PolicyKey[], d: { scope: string; scopeId: string; metric: string; window: string }): string | null {
  const scopeId = d.scope === "global" ? null : d.scopeId || null;
  if (d.scope !== "global" && scopeId === null) return null;
  return policies.find((p) => p.scope === d.scope && (p.scopeId ?? null) === scopeId && p.metric === d.metric && p.window === d.window)?.id ?? null;
}

/** 걸린 시간(wall_ms) 정책은 화면에서 분으로 받고 보인다(ORB-296 S02 — 밀리초 칸에 '600'(분)을 넣으면 600ms 한도로 곧바로 멈췄다). 서버에는 밀리초. */
export const MS_PER_MIN = 60_000;

/** 칸 글 → 서버로 보낼 한도 글. 걸린 시간은 분 → 밀리초(정수), 다른 지표·숫자가 아닌 글은 그대로(서버가 다시 검사·거절). */
export function limitToServer(metric: string, text: string): string {
  const t = text.trim();
  if (metric !== "wall_ms" || t === "") return t;
  const n = Number(t);
  return Number.isFinite(n) ? String(Math.round(n * MS_PER_MIN)) : t;
}

/**
 * 저장된 한도 → 칸에 처음 넣을 글(걸린 시간은 분). 칸을 고치지 않고 다시 저장해도 한도가 그대로여야 한다(Codex r1 MAJOR — 반올림하면
 * 100ms 가 '0'분 → 0ms 로 바뀌어 맡기기가 막혔다): 소수 둘째 자리로 정확히 되돌아오면 짧게, 아니면 정확한 분 값 그대로.
 */
export function limitForInput(metric: string, n: number): string {
  if (metric !== "wall_ms") return String(n);
  const exact = n / MS_PER_MIN;
  const short = Math.round(exact * 100) / 100;
  return Math.round(short * MS_PER_MIN) === n ? String(short) : String(exact);
}

/** 한도 칸 이름 옆 단위. */
export const LIMIT_UNIT: Record<string, string> = { runs: "회", tokens: "토큰", wall_ms: "분", usd: "USD" };

const withUnit = (metric: string, v: string): string => (metric === "usd" ? `$${v}` : metric === "tokens" ? `${v} 토큰` : `${v}${LIMIT_UNIT[metric] ?? ""}`);

/**
 * 한도 바꾸기 확인창의 '지금 → 새' 글(ORB-296 S02). 두 쪽 다 같은 단위, 그리고 **반올림하지 않는다**(Codex r2 — 0.01분이 '0분',
 * 10 → 10.04분이 '10분 → 10분'으로 보였다): 새 값은 서버로 보낼 값을 칸 글로 되돌린 정확한 값. 숫자가 아닌 글은 그대로(서버가 거절).
 */
export function limitChangeText(metric: string, current: number, text: string): string {
  const sent = limitToServer(metric, text);
  const next = sent !== "" && Number.isFinite(Number(sent)) ? withUnit(metric, limitForInput(metric, Number(sent))) : text.trim();
  return `${withUnit(metric, limitForInput(metric, current))} → ${next}`;
}

/** 예산 정책이 묶인 프로젝트 — 서버 `scopeProjectId` 와 같다: 프로젝트 범위는 그 id, 에이전트 범위는 그 에이전트의 프로젝트, 전체·모르는 에이전트는 null. */
export function policyProjectId(p: { scope: string; scopeId: string | null }, agentProject: (id: string) => string | null | undefined): string | null {
  if (p.scope === "project") return p.scopeId || null;
  if (p.scope === "agent" && p.scopeId) return agentProject(p.scopeId) ?? null;
  return null;
}

/**
 * 이 예산 정책을 만들거나 바꾸거나 지울 수 없는 이유(ORB-299 I-15) — 서버 budget `mustManage` 와 같은 판정:
 * 프로젝트에 묶이지 않은 범위(전체)는 전체 owner 만, 묶이면 그 프로젝트 owner(전체 owner 포함). 할 수 있으면 null.
 */
export function policyEditWhy(why: (action: "owner" | "manage", projectId?: string | null) => string | null, projectId: string | null): string | null {
  return projectId === null ? why("owner") : why("manage", projectId);
}
