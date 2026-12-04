// 되묻기 대화(ORB-197) 응답 읽기·표시 판정 - 순수 함수만(루트 test/ 가 import 한다).
// 서버가 정한 값(질문 수·상한·빈 칸·초안)을 그대로 보인다. 화면은 초안으로 양식을 채울 뿐이고, 저장은 사람이 기존 POST /api/agents 를 누를 때만 일어난다.
import { AGENT_NEED_BRAIN, isUnsupported, pickableBrains } from "./brains.ts";
import { CLI_NAME, DETECT_LABEL, detectView } from "./setup.ts";
import type { Brain, DetectedBrain } from "./types.ts";
import { ESTOP_PAST_TAIL, type EstopCtx, type NextStep, heldToast, josa, liftSteps, nextSteps } from "./plain.ts";

export type ClarifyQuestion = { text: string; options: { label: string; description: string }[]; recommended: number };
/** code: 입장에서 막힌 줄의 거절 코드(ORB-206, 옛 줄에는 없다). */
export type ClarifyLine = { role: "human" | "assistant"; text: string; question?: ClarifyQuestion; fallback?: boolean; slot?: string; summary?: boolean; held?: boolean; code?: string; runId?: string };
export type AgentDraftView = { name: string | null; title: string | null; role: string | null; instructions: string; look: unknown; missing: string[]; notes: string };
/** 일감 초안(ORB-198) - 담당·자동 시작·권한·두뇌 칸은 없다. */
export type WorkDraftView = { title: string; body: string; kind: string; priority: string; openQuestions: string[]; missing: string[]; notes: string };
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
  turnProgress?: { receivedAt: string; stage: string };
  chat: ClarifyLine[];
  draft: AgentDraftView | null;
  missing: string[];
  slotLabels: Record<string, string>;
  /** 일감 대화(ORB-198) - 두뇌 턴 수·상한, 코드 읽기, 다른 두뇌 안내, 맡긴 일감. */
  turns?: number;
  maxTurns?: number;
  repo?: { read: boolean; reason: string | null } | null;
  brainNote?: string | null;
  workItemId?: string | null;
  refinement?: { version: number; title: string; body: string; kind: string; priority: string } | null;
};
export type TurnResult = "asked" | "answered" | "drafted" | "fallback-ask" | "fallback-draft" | "held" | "failed";

export const CLARIFY_RUN_LABEL = "에이전트 만들기 대화";
export const NO_TOOL_GUARANTEE = "설명해서 만들기는 Claude Code 나 Codex 모델이 있어야 해요 - 지금은 양식으로 바로 만들 수 있어요.";
export const FORM_INSTEAD = "양식으로 직접";
export const INSTRUCTIONS_MAX = 8000;
export const CONFLICT_TEXT = "다른 곳에서 먼저 바뀌었어요"; // 알림 옆에 「새로 읽기」 버튼이 붙는다(ORB-256) - 글에 다시 쓰지 않는다

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const STATUSES = ["open", "drafted", "saved", "closed"] as const;

/** 서버 대화 응답. 모양이 깨졌으면 null - 화면이 추측해서 이어 가지 않는다. */
export function readSession(raw: unknown): ClarifySession | null {
  const s = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (!isRecord(s) || typeof s.id !== "string" || !STATUSES.includes(s.status as never) || typeof s.asked !== "number" || typeof s.maxAsk !== "number" || !Array.isArray(s.chat)) return null;
  return s as unknown as ClarifySession;
}

/**
 * 아직 답하지 않은 가장 최근 질문의 줄 번호(ORB-197 R1) - 그 뒤에 사람 줄이 없으면 된다(서버 요약 줄이 뒤에 붙어도).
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

export const UNKNOWN_TURN_STAGE = "대화의 현재 단계를 확인하지 못했어요.";
const TURN_STAGE: Readonly<Record<string, string>> = {
  accepted: "서버가 대화 요청을 받았어요.",
  prepare: "대화에 쓸 자료를 확인하고 있어요.",
  model: "모델의 답을 기다리고 있어요.",
  validate: "모델 답을 확인하고 있어요.",
  "fallback-draft": "지금까지 정한 내용으로 초안을 만들고 있어요.",
};

/** 사람이 답을 보냈는데 아직 서버 세션을 다시 읽기 전(로컬 전송 중) - 모름이 아니라 보내는 중(ORB-537-6). */
export const SENDING_TURN_STAGE = "대화 요청을 보내는 중이에요.";
/** 서버가 대화를 잡았는데(busy) 단계가 아직 안 실린 틈 - 받는 중. */
export const RECEIVING_TURN_STAGE = "서버가 대화 요청을 받는 중이에요.";

/**
 * 대기 줄 글(ORB-375 · ORB-537-6). '확인하지 못했어요'는 다시 읽기가 실패했거나(readFailed) 표에 없는 단계 값일 때만 -
 * 아직 안 온 틈(보내는 중 · 받는 중)은 그렇게 말한다.
 */
export function turnStage(s: Pick<ClarifySession, "busy" | "turnProgress">, { readFailed = false }: { readFailed?: boolean } = {}): { text: string; receivedAt: string | null } {
  const progress = s.busy === "turn" || s.busy === "draft" ? s.turnProgress : undefined;
  const stage = progress?.stage;
  const receivedAt = progress?.receivedAt;
  const text = readFailed ? UNKNOWN_TURN_STAGE // GUARD:orb537-turn-gap
    : !progress ? (s.busy === null ? SENDING_TURN_STAGE : RECEIVING_TURN_STAGE)
      : typeof stage === "string" && Object.hasOwn(TURN_STAGE, stage) ? TURN_STAGE[stage]! : UNKNOWN_TURN_STAGE;
  return {
    text,
    receivedAt: !readFailed && typeof receivedAt === "string" && Number.isFinite(Date.parse(receivedAt)) ? receivedAt : null,
  };
}

/** 되묻기 대화를 맡길 수 있는 종류 - 서버 src/clarify/engine.ts 의 clarifyKind 와 같다(ORB-219: codex 는 바꿀 수 없게 돌린다). */
const CLARIFY_KINDS: readonly string[] = ["claude-code", "codex", "fake"];
/** 되묻기 대화를 맡길 수 있는 두뇌(서버 조건과 같다). 오브 꾸미기·관측 진단·틀 제안의 canChatWithoutTools(ORB-234)와는 따로 둔다. */
export const clarifyBrains = (raw: unknown): Brain[] => pickableBrains(raw).filter((b) => !isUnsupported(b) && CLARIFY_KINDS.includes(b.kind));

/** 대화할 두뇌 칸 아래 한 줄 - codex 면 "아무것도 바꾸지 못해요"(ORB-219), 아니면 없음. */
export const clarifyBrainNote = (b: Brain | undefined): string | null => (b?.kind === "codex" ? "이 대화에서 Codex 는 아무것도 바꾸지 못해요" : null);

/** "이 PC 에서 찾기" 결과 줄(ORB-218) - Claude Code·Codex 각각, 쓸 수 있으면(ready) 줄 없음. */
export function detectLines(detected: DetectedBrain[] | null): string[] {
  if (detected === null) return [];
  const out: string[] = [];
  for (const kind of ["claude-code", "codex"] as const) {
    const d = detected.find((x) => x.kind === kind);
    if (d === undefined || !d.found) out.push(`이 PC 에서 ${DETECT_LABEL[kind]} 를 찾지 못했어요.`);
    else if (detectView(d) !== "ready") out.push(`${DETECT_LABEL[kind]} 는 찾았지만 로그인이 확인되지 않았어요 - 터미널에서 ${CLI_NAME[kind]} 로 로그인해 주세요.`);
  }
  return out;
}

/** 두뇌 고르기 칸의 글 - 종류·로그인 방식·모델. */
export function clarifyBrainText(b: Brain, kindText: (b: Brain) => string, loginText: (b: Brain) => string): string {
  return [b.name, kindText(b), loginText(b), b.model ? `모델 ${b.model}` : "기본 모델"].join(" · ");
}

/** 초안 → 에이전트 양식에 채울 값. 정해진 칸(이름·직함·역할·지침)만 - 권한·스스로 집기·바로 시작·깨우는 간격·두뇌·보고 대상은 넣지 않는다(양식 기본값, 스위치는 늘 꺼짐). */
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

/**
 * 말풍선으로 그리지 않을 줄 - 띠가 마지막 막힘을 보이면 그 줄, 그리고 뒤에 같은 글의 막힘이 또 있는 앞 막힘 줄(ORB-260).
 * 막힌 채 다시 보내면 같은 이유가 말풍선·띠로 두 번 보이지 않게 - 사람이 보낸 말은 그대로 남는다.
 */
export function hiddenChatLines(chat: readonly Pick<ClarifyLine, "held" | "text">[], band: boolean): Set<number> {
  const out = new Set<number>();
  const later = new Set<string>();
  for (let i = chat.length - 1; i >= 0; i--) {
    const c = chat[i]!;
    if (c.held !== true) continue;
    if ((band && i === chat.length - 1) || later.has(c.text)) out.add(i);
    later.add(c.text);
  }
  return out;
}

/** 막힌 대화의 보내기를 끈 이유(ORB-320 8) - 막힌 채 보내면 보류 실행·경보만 쌓인다. */
export const STUCK_WHY = "막힌 이유를 먼저 풀어 주세요 - 풀었으면 「다시 보낼게요」를 누른 뒤 보내요.";

/** 막힌 줄이 예산 미설정이면 그 자리에 '지금 정하기'(#/budget) 링크를 그린다(ORB-206) - 코드가 BUDGET_UNSET 일 때만. */
export const budgetLink = (c: Pick<ClarifyLine, "held" | "code">): boolean => c.held === true && c.code === "BUDGET_UNSET";

/** 띠의 막힘을 풀러 가는 길(ORB-314 재확인 11 - 모두 멈춤이면 하트비트). 예산 미설정은 '지금 정하기'가 따로 있어 뺀다. */
export const bandSteps = (c: Pick<ClarifyLine, "held" | "code">, estop?: EstopCtx): NextStep[] => (c.held === true && !budgetLink(c) ? liftSteps(nextSteps(c.code), estop) : []);
/** 막힌 띠의 글 - 모두 멈춤으로 멈춘 대화인데 지금은 풀렸으면 '끈 뒤 다시 보내 주세요' 대신 그때 일로(ORB-324). 모르면 저장된 글 그대로. */
export const ESTOP_BAND_PAST = `그때 모두 멈춤 중이라 멈췄어요 - ${ESTOP_PAST_TAIL.replace("같은 일을 다시 시작해 주세요", "같은 질문을 다시 보내 주세요")}`;
export const bandText = (c: Pick<ClarifyLine, "held" | "code" | "text">, estopNow: boolean | undefined): string => (c.held === true && c.code === "ESTOP" && estopNow === false ? ESTOP_BAND_PAST : c.text); // GUARD:orb324-band-past

/**
 * 턴 결과 알림 - 막힘·실패는 다시 보내도 된다는 뜻만.
 * 막힌 줄에 거절 코드가 있으면(ORB-206) 그 줄이 대화에 이유를 이미 보이므로 일반 글을 다시 띄우지 않는다.
 */
export function turnNotice(r: TurnResult, last?: Pick<ClarifyLine, "held" | "code">): { text: string; tone: "ok" | "warn" | "bad" | "info" } | null {
  if (r === "held" && last?.held === true && typeof last.code === "string") return null;
  if (r === "held") return { text: "멈췄어요 - 모두 멈춤·예산을 확인한 뒤 다시 보내 주세요", tone: "warn" };
  if (r === "failed") return { text: "대화를 이어 가지 못했어요 - 다시 보내 주세요", tone: "bad" };
  if (r === "fallback-ask") return { text: "대화에 새 질문이 있어요", tone: "info" };
  if (r === "fallback-draft") return { text: "대화에 초안이 있어요", tone: "info" };
  return null;
}

/** 지침 저장 오류 - 판(version)이 바뀐 CONFLICT 만 "새로 읽기". 같은 409 인 HOLD 등은 서버 글 그대로. */
export function instructionsErrorText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "CONFLICT") return CONFLICT_TEXT;
  return err instanceof Error ? err.message : String(err);
}
export const isConflict = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "CONFLICT";

export const remainingChars = (text: string): number => INSTRUCTIONS_MAX - text.replace(/\r\n/g, "\n").length;

/** run 종류 글 - 되묻기 대화(refs.clarify)는 "직접" 대신 그 이름. */
export function runKindText(r: { kind: string; refs?: Record<string, unknown> | null }, kinds: Record<string, string>): string {
  if (r.kind === "manual" && isRecord(r.refs?.clarify)) return r.refs.clarify.purpose === "work" ? WORK_CHAT_RUN_LABEL : CLARIFY_RUN_LABEL;
  return kinds[r.kind] ?? r.kind;
}

// ── 일감 대화(ORB-198) ──

export const WORK_CHAT_RUN_LABEL = "이슈 대화";
export const CREATE_WORK_INSTEAD = "이슈를 직접 만들어 위임";
export const NEW_CHAT_HINT = "새 대화를 시작해 주세요";
export const WORK_DRAFT_KEYS = ["title", "body", "kind", "priority"] as const;
export type WorkCommitBody = { title: string; body: string; kind: string; priority: string };

/** 초안 → 일감 초안 보기. 모양이 아니면 null(에이전트 초안 등). */
export function workDraftOf(d: unknown): WorkDraftView | null {
  if (!isRecord(d) || typeof d.title !== "string" || typeof d.body !== "string" || typeof d.kind !== "string" || typeof d.priority !== "string") return null;
  return { title: d.title, body: d.body, kind: d.kind, priority: d.priority, openQuestions: Array.isArray(d.openQuestions) ? d.openQuestions.filter((x): x is string => typeof x === "string") : [], missing: Array.isArray(d.missing) ? d.missing.filter((x): x is string => typeof x === "string") : [], notes: typeof d.notes === "string" ? d.notes : "" };
}

/** 맡기기 본문 - 사람이 화면에서 본(고친) 네 칸만. 담당·자동 시작 같은 칸은 보내지 않는다(서버도 400). */
export function commitBody(f: WorkCommitBody): WorkCommitBody {
  return { title: f.title, body: f.body, kind: f.kind, priority: f.priority };
}

/** 코드 읽기 안내 - 일감 대화에서만. 읽지 않으면 이유를 함께. */
export function readNotice(s: Pick<ClarifySession, "purpose" | "repo">): { text: string; tone: "info" | "warn" } | null {
  if (s.purpose !== "work" || !s.repo) return null;
  if (s.repo.read) return { text: "코드를 읽으며 진행해요 - 기본 브랜치 사본을 읽기만 해요(Read·Grep·Glob)", tone: "info" };
  return { text: `코드를 읽지 않고 진행해요(${s.repo.reason ?? "조건이 맞지 않아요"})`, tone: "warn" };
}

/**
 * 코드를 읽지 않을 때 읽게 하는 다음 길(#234 감사, S135) - 서버 이유(`src/clarify/engine.ts` readPlan)마다 고칠 곳 하나.
 * 모르는 이유·프로젝트 없는 대화는 null.
 */
/** 에이전트 화면의 두뇌 고르기 칸(pages/org.tsx AgentBrainEditor 의 select id) - 같은 화면이면 주소가 아니라 이 칸으로 옮긴다(ORB-318 S135). */
export const AGENT_BRAIN_FIELD = "agent-brain";
export function readNextStep(s: Pick<ClarifySession, "purpose" | "repo" | "projectId">, agentId: string): { text: string; href: string; focus?: string } | null {
  if (s.purpose !== "work" || !s.repo || s.repo.read) return null;
  const reason = s.repo.reason ?? "";
  const project = s.projectId ? `#/projects/${encodeURIComponent(s.projectId)}` : null;
  if (/^이 (?:두뇌는|모델은) Claude Code 가 아니에요/.test(reason)) return { text: "코드를 읽게 하려면 이 에이전트의 모델을 Claude Code 로 바꾼 뒤 새 대화를 시작해 주세요(이 대화는 시작할 때의 모델을 계속 써요)", href: `#/agents/${encodeURIComponent(agentId)}`, focus: AGENT_BRAIN_FIELD };
  if (/^이 (?:두뇌|모델)의 읽기 전용 확인/.test(reason)) return { text: "코드를 읽게 하려면 모델 화면에서 이 모델의 읽기 전용 확인을 다시 돌려 주세요", href: "#/brains" };
  if (project && (reason.startsWith("프로젝트에 승인된 저장소가 없어요") || reason.startsWith("프로젝트에 저장소가 여럿이에요"))) return { text: "코드를 읽게 하려면 프로젝트에 저장소를 하나만 붙여 주세요", href: project };
  if (project && reason.startsWith("기본 브랜치(")) return { text: "코드를 읽게 하려면 프로젝트의 '감시 branch'를 저장소에 있는 branch 로 맞춰 주세요", href: project };
  return null;
}

export const turnsText = (s: Pick<ClarifySession, "turns" | "maxTurns">): string | null => (typeof s.turns === "number" && typeof s.maxTurns === "number" ? `모델 턴 ${s.turns}/${s.maxTurns}` : null);
export const turnsFull = (s: Pick<ClarifySession, "turns" | "maxTurns">): boolean => typeof s.turns === "number" && typeof s.maxTurns === "number" && s.turns >= s.maxTurns;

/** 에이전트의 이어 갈 대화 - 열린(open·drafted) 것 하나. */
export const openWorkSession = (xs: readonly ClarifySession[]): ClarifySession | null => xs.find((x) => x.status === "open" || x.status === "drafted") ?? null;

export type CommitResult = { workItemId: string; delegate: { runId: string | null; status: string; hold: string | null } };
/** 맡기기 결과 글 - 보류여도 일감은 남는다. */
export function commitText(r: CommitResult): { text: string; tone: "ok" | "warn"; action?: { label: string; run: () => void } } {
  if (r.delegate.hold === null && r.delegate.runId !== null) return { text: "이슈를 만들고 맡겼어요 - 실행 상태는 아래에서 봐요", tone: "ok" };
  // 코드 접두는 떼고 예산이면 「예산 보기」(ORB-314 I-04) - 일감 화면 「담당에게 맡기기」와 같은 알림
  return heldToast(r.delegate.hold ?? "이유를 알 수 없어요", "이슈는 만들었고 위임은 보류됐어요");
}

/** HOLD 로 대화를 못 연 이유가 "대화할 두뇌 없음" 이면 일감을 직접 만드는 길을 보인다. */
export const noChatBrain = (message: string): boolean => /대화할 수 있는 (?:두뇌가|모델이) 없어요/.test(message);

// ── 대화 입력(ORB-208) ──

export const VIEWER_CHAT_NOTE = "결정 권한이 있는 사람만 대화하고 위임할 수 있어요 - 지난 대화는 읽을 수 있어요";
export const ENTER_HINT = "Enter 로 보내고 Shift+Enter 로 줄을 바꿔요";
export type EnterKey = { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean };
/**
 * 입력 칸의 키 - Enter = 보내기(send), Shift+Enter = 줄바꿈(pass, 기본 동작).
 * 한글 조합 중(isComposing 또는 keyCode 229)의 Enter 는 조합을 끝내는 키라 보내지 않는다(pass).
 * 보내기가 꺼져 있으면(빈 글·기다리는 중) Enter 는 아무 일도 하지 않는다(block - 줄바꿈도 막는다).
 * 길게 눌러 반복되는 Enter(repeat)도 보내지 않는다 - 같은 글이 여러 번 나가지 않게.
 */
export function enterAction(e: EnterKey, canSend: boolean): "send" | "block" | "pass" {
  if (e.key !== "Enter" || e.shiftKey) return "pass";
  if (e.isComposing === true || e.keyCode === 229) return "pass";
  return canSend && e.repeat !== true ? "send" : "block";
}

/**
 * 지침 편집기가 서버 지침이 바뀐 것을 받을 때(ORB-240) - base 는 편집을 시작한 서버 글, text 는 화면의 글.
 * 서버 글이 그대로(판만 바뀜)면 그대로, 화면 글과 같아졌으면(내 저장) 충돌 아님, 깨끗하면 새 글을 받고, 쓰던 중에 남이 바꿨으면 충돌.
 */
export function syncInstructions(s: { base: string; text: string }, server: string): { base: string; text: string; conflict: boolean } {
  if (server === s.base) return { ...s, conflict: false };
  if (s.text === server || s.text === s.base) return { base: server, text: server, conflict: false };
  return { base: server, text: s.text, conflict: true };
}

/**
 * 에이전트 양식의 「만들기」를 끄는 이유(ORB-272) - 두 탭 모두 프로젝트 기본값이 '없음'이라, 사람이 고르지 않은 프로젝트의 담당이 생기지 않게.
 * 담당(lead)은 프로젝트를 골라야 하고, 전체 owner 가 아니면 프로젝트 없는 에이전트(전사)는 만들 수 없다(서버 mustManage). 켜도 되면 null.
 */
export function agentFormWhy(v: Readonly<Record<string, string | boolean>>, owner: boolean, agents: readonly { name: string; role: string; projectId: string | null; status: string }[] = []): string | null {
  // 고를 두뇌가 없으면(두뇌 칸이 빈 값) 그게 진짜 막힌 이유 - 프로젝트·역할 이유를 대신 말하지 않는다(ORB-320 11)
  if (v.brain === "") return AGENT_NEED_BRAIN;
  if (v.projectId !== "") {
    // 한 프로젝트에 담당은 하나 - 만든 뒤 거절되기 전에 그 자리에서 이유와 다른 길(ORB-292 B-25). 서버도 같은 판단으로 거절한다.
    const lead = v.role === "lead" ? agents.find((a) => a.role === "lead" && a.projectId === v.projectId && a.status !== "retired") : undefined;
    return lead === undefined ? null : `이 프로젝트에는 이미 담당 ${lead.name}${josa(lead.name, "이", "가")} 있어요 - 역할을 구현·리뷰 등으로 바꾸면 만들 수 있어요`;
  }
  if (v.role === "lead") return "담당은 맡을 프로젝트를 골라야 해요 - 프로젝트를 고르거나 역할을 바꿔 주세요";
  if (!owner) return "프로젝트를 골라 주세요 - 프로젝트 없는 에이전트(전사)는 전체 owner 만 만들 수 있어요";
  return null;
}

/**
 * 초안 카드에 보일 두뇌 메모(ORB-302 4) - 서버는 초안 메모를 대화 줄로도 남기므로(engine), 대화의 마지막 두뇌 말과 같으면
 * 카드에서 다시 보이지 않는다(같은 말이 연달아 두 번). 다르거나 대화에 없으면 그대로.
 */
export function draftNotesToShow(notes: string, chat: readonly ClarifyLine[]): string | null {
  const n = notes.trim();
  if (n === "") return null;
  const last = [...chat].reverse().find((l) => l.role === "assistant");
  return last !== undefined && last.text.trim() === n ? null : n;
}
