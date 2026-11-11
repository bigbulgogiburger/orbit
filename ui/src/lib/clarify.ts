// 되묻기 대화(ORB-197) 응답 읽기·표시 판정 — 순수 함수만(루트 test/ 가 import 한다).
// 서버가 정한 값(질문 수·상한·빈 칸·초안)을 그대로 보인다. 화면은 초안으로 양식을 채울 뿐이고, 저장은 사람이 기존 POST /api/agents 를 누를 때만 일어난다.
import { canBlockTools, pickableBrains } from "./brains.ts";
import type { Brain } from "./types.ts";

export type ClarifyQuestion = { text: string; options: { label: string; description: string }[]; recommended: number };
export type ClarifyLine = { role: "human" | "assistant"; text: string; question?: ClarifyQuestion; fallback?: boolean; summary?: boolean; held?: boolean; runId?: string };
export type AgentDraftView = { name: string | null; title: string | null; role: string | null; instructions: string; look: unknown; missing: string[]; notes: string };
export type ClarifySession = {
  id: string;
  purpose: string;
  projectId: string | null;
  agentId: string | null;
  brain: string;
  status: "open" | "drafted" | "saved" | "closed";
  asked: number;
  maxAsk: number;
  busy: string | null;
  chat: ClarifyLine[];
  draft: AgentDraftView | null;
  missing: string[];
  slotLabels: Record<string, string>;
};
export type TurnResult = "asked" | "drafted" | "fallback-ask" | "fallback-draft" | "held" | "failed";

export const CLARIFY_RUN_LABEL = "에이전트 만들기 대화";
export const NO_TOOL_GUARANTEE = "이 두뇌로는 도구를 끈 대화를 보장하지 못해요";
export const FORM_INSTEAD = "양식으로 직접";
export const INSTRUCTIONS_MAX = 8000;
export const CONFLICT_TEXT = "다른 곳에서 바뀌었어요 — 새로 읽기";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const STATUSES = ["open", "drafted", "saved", "closed"] as const;

/** 서버 대화 응답. 모양이 깨졌으면 null — 화면이 추측해서 이어 가지 않는다. */
export function readSession(raw: unknown): ClarifySession | null {
  const s = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (!isRecord(s) || typeof s.id !== "string" || !STATUSES.includes(s.status as never) || typeof s.asked !== "number" || typeof s.maxAsk !== "number" || !Array.isArray(s.chat)) return null;
  return s as unknown as ClarifySession;
}

/**
 * 아직 답하지 않은 가장 최근 질문의 줄 번호(ORB-197 R1) — 그 뒤에 사람 줄이 없으면 된다(서버 요약 줄이 뒤에 붙어도).
 * 대화가 열려 있지 않거나 그런 질문이 없으면 -1.
 */
export function openQuestionIndex(s: Pick<ClarifySession, "status" | "chat">): number {
  if (s.status !== "open") return -1;
  for (let i = s.chat.length - 1; i >= 0; i--) {
    const c = s.chat[i]!;
    if (c.role === "human") return -1;
    if (c.question !== undefined && !c.summary) return i;
  }
  return -1;
}

export const progressText =(s: Pick<ClarifySession, "asked" | "maxAsk">): string => `질문 ${s.asked}/${s.maxAsk}`;

/** 되묻기 대화를 맡길 수 있는 두뇌 — 도구를 끌 수 있는 종류만(서버 조건과 같다). */
export const clarifyBrains = (raw: unknown): Brain[] => pickableBrains(raw).filter(canBlockTools);

/** 두뇌 고르기 칸의 글 — 종류·로그인 방식·모델. */
export function clarifyBrainText(b: Brain, kindText: (b: Brain) => string, loginText: (b: Brain) => string): string {
  return [b.name, kindText(b), loginText(b), b.model ? `모델 ${b.model}` : "기본 모델"].join(" · ");
}

/** 초안 → 에이전트 양식에 채울 값. 정해진 칸(이름·직함·역할·지침)만 — 권한·스스로 집기·바로 시작·깨우는 간격·두뇌·보고 대상은 넣지 않는다(양식 기본값, 스위치는 늘 꺼짐). */
export const DRAFT_FORM_KEYS = ["name", "title", "role", "instructions"] as const;
export function draftPreset(d: AgentDraftView): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of DRAFT_FORM_KEYS) {
    const v = d[k];
    if (typeof v === "string" && v.trim() !== "") out[k] = v;
  }
  return out;
}

/** 빈 필수 칸 이름(서버가 정한 목록)을 사람 말로. */
export const missingText = (s: Pick<ClarifySession, "missing" | "slotLabels">, keys: readonly string[] = s.missing): string => keys.map((k) => s.slotLabels[k] ?? k).join(", ");

/** 턴 결과 알림 — 막힘·실패는 다시 보내도 된다는 뜻만. */
export function turnNotice(r: TurnResult): { text: string; tone: "ok" | "warn" | "bad" | "info" } | null {
  if (r === "held") return { text: "멈췄어요 — 모두 멈춤(ESTOP)·예산을 확인한 뒤 다시 보내 주세요", tone: "warn" };
  if (r === "failed") return { text: "대화를 이어 가지 못했어요 — 다시 보내 주세요", tone: "bad" };
  if (r === "fallback-ask" || r === "fallback-draft") return { text: "두뇌 답을 받지 못해 Orbit 이 대신 물었어요", tone: "info" };
  return null;
}

/** 지침 저장 오류 — 판(version)이 바뀐 CONFLICT 만 "새로 읽기". 같은 409 인 HOLD 등은 서버 글 그대로. */
export function instructionsErrorText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "CONFLICT") return CONFLICT_TEXT;
  return err instanceof Error ? err.message : String(err);
}
export const isConflict = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "CONFLICT";

export const remainingChars = (text: string): number => INSTRUCTIONS_MAX - text.replace(/\r\n/g, "\n").length;

/** run 종류 글 — 되묻기 대화(refs.clarify)는 "직접" 대신 그 이름. */
export function runKindText(r: { kind: string; refs?: Record<string, unknown> | null }, kinds: Record<string, string>): string {
  if (r.kind === "manual" && isRecord(r.refs?.clarify)) return CLARIFY_RUN_LABEL;
  return kinds[r.kind] ?? r.kind;
}
