// 되묻기 장치의 턴(ORB-197). 관측 틀 대화(src/observe/template-draft-runs.ts)의 골격: 입장(시작·두뇌 직전·끝난 뒤 세 번) → run → 빈 임시 폴더 + 도구 0개 두뇌 → 검사.
// 서버가 정한다: 질문 수(asked, 서버가 사람에게 실제로 낸 질문만 — 대체 질문 포함), 0~20 상한, 5번마다 요약, 끝내기(빈 필수 칸 0·[지금 초안 만들기]·20번).
// 두뇌가 형식을 틀리면 멈추지 않는다: 그 턴은 rejected 로 남기고 서버가 칸 목록의 질문으로 대신 묻거나(asked+1) 칸 값으로 초안을 만든다.
// 이 모듈에는 에이전트를 만드는 길이 없다 — 초안은 자료이고, 저장은 화면이 기존 POST /api/agents 를 사람이 누를 때만 일어난다.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrainProfile, brainRunInfo, getBrain, listBrains, mustHold, runBrain } from "../brains/index.ts";
import { type App, developmentMode } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { tx } from "../core/db.ts";
import { runForApp, shutdownSignal, shuttingDown } from "../core/drain.ts";
import { OrbitError } from "../core/errors.ts";
import { type Admission, admit, registerPending } from "../core/hooks.ts";
import { endRun, startRun, touchRun } from "../org/runs.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import { dataBlock, humanText, jsonAnswer, object, parseQuestion, type Question } from "./format.ts";
import { acceptFill, type ClarifyPurpose, type Draft, missingRequired, purposeOf, type Slots, summaryOf } from "./purposes.ts";
import { MAX_ASK, SUMMARY_EVERY, type Session, chargedRunOf, claim, createSession, getSession, linkAgent, noteCharge, release, saveSession } from "./store.ts";

export const NO_TOOL_GUARANTEE = "이 두뇌로는 도구를 끈 대화를 보장하지 못해요 — Claude Code 두뇌를 고르거나 양식으로 직접 만들어 주세요";

const pending = new Set<Promise<unknown>>();
registerPending("clarify", () => [...pending]);

/** 되묻기에 쓸 수 있는 종류인가 — 도구를 끈 대화를 보장할 수 있는 claude-code(codex·orbit 은 명령·읽기 도구를 끌 수 없다), 그리고 시험용 fake 는 개발 모드일 때만(저장 단계가 막아도 엔진이 한 번 더 본다, R1b). */
export const clarifyKind = (app: App, b: BrainProfile): boolean => !b.unsupported && (b.kind === "claude-code" || (b.kind === "fake" && developmentMode(app)));

/** 되묻기 두뇌 고르기 — 이름을 주면 그 두뇌(종류가 맞아야), 아니면 고를 수 있는 claude-code(개발 모드 fake) 중 첫째. 없으면 HOLD. */
export function clarifyBrain(app: App, name: unknown): BrainProfile {
  if (name !== undefined && name !== null && name !== "") {
    if (typeof name !== "string") throw new OrbitError("BAD_INPUT", "두뇌 이름이 틀려요");
    let b: BrainProfile;
    try { b = getBrain(app, name); } catch { throw new OrbitError("HOLD", "그 두뇌가 없어요 — 두뇌를 다시 골라 주세요"); }
    if (!clarifyKind(app, b)) throw new OrbitError("HOLD", NO_TOOL_GUARANTEE);
    return b;
  }
  const b = listBrains(app).find((x) => clarifyKind(app, x));
  if (b === undefined) throw new OrbitError("HOLD", NO_TOOL_GUARANTEE);
  return b;
}

/** 도구 0개·읽기 전용으로 덮은 프로필 — 저장된 프로필은 바꾸지 않는다. */
function noToolProfile(b: BrainProfile): BrainProfile {
  return { ...b, permission: "read-only", options: { ...b.options, noTools: true, allowBash: false, toolsets: [], allowedTools: [] } };
}

export type TurnResult = "asked" | "drafted" | "fallback-ask" | "fallback-draft" | "held" | "failed";
export type SessionView = Omit<Session, "chargedRun"> & { maxAsk: number; required: string[]; missing: string[]; slotLabels: Record<string, string> };

export function viewOf(s: Session): SessionView {
  const p = purposeOf(s.purpose);
  const { chargedRun: _c, busy, ...rest } = s;
  // 점유 토큰은 내보내지 않는다 — 무엇을 하는 중인지(turn·draft)만.
  return { ...rest, busy: busy === null ? null : (busy.split(":")[0] ?? "turn"), maxAsk: MAX_ASK, required: p.slots.filter((x) => x.required).map((x) => x.key), missing: missingRequired(p, s.slots).map((x) => x.key), slotLabels: Object.fromEntries(p.slots.map((x) => [x.key, x.label])) };
}

type Reply = { kind: "ask"; fill: Slots; question: Question } | { kind: "draft"; fill: Slots; draft: Draft; notes: string };

/** 두뇌 답 하나 — 모드(ask|draft)와 목적의 형식에 맞을 때만. 아니면 BAD_INPUT(형식 오류). */
export function parseReply(raw: string, p: ClarifyPurpose, slots: Slots, mode: "ask" | "draft", env: NodeJS.ProcessEnv): Reply {
  const v = object(jsonAnswer(raw), ["fill", "ask", "draft", "notes", "answer"]);
  if (v.answer !== undefined) {
    if (!p.mayAnswer) throw new OrbitError("BAD_INPUT", "이 대화는 답만 하는 형식을 받지 않는다");
    throw new OrbitError("BAD_INPUT", "답만 하는 형식은 아직 쓰지 않는다");
  }
  const fill = acceptFill(p, v.fill, env);
  const merged = { ...slots, ...fill };
  if (v.ask !== undefined && v.draft === undefined) {
    if (mode === "draft") throw new OrbitError("BAD_INPUT", "초안 단계에서 다시 물었다");
    if (v.notes !== undefined) throw new OrbitError("BAD_INPUT", "질문에는 notes 를 붙이지 않는다");
    return { kind: "ask", fill, question: parseQuestion(v.ask, env) };
  }
  if (v.draft !== undefined && v.ask === undefined) {
    const draft = p.parseDraft(v.draft, merged, env);
    const notes = v.notes === undefined ? "" : typeof v.notes === "string" && v.notes.length <= 2000 && outputMasker(secretValues(env))(v.notes) === v.notes ? v.notes.trim() : (() => { throw new OrbitError("BAD_INPUT", "notes 가 틀리다"); })();
    return { kind: "draft", fill, draft: { ...draft, notes: [draft.notes, notes].filter(Boolean).join("\n") }, notes };
  }
  throw new OrbitError("BAD_INPUT", "ask 와 draft 중 하나만 답해야 한다");
}

function promptFor(p: ClarifyPurpose, s: Session, mode: "ask" | "draft"): string {
  const history = s.chat.filter((c) => !c.held).slice(-40).map((c) => ({ role: c.role, text: c.text, ...(c.question ? { question: c.question.text } : {}) }));
  return [
    p.instructions,
    `[단계 asked=${s.asked} mode=${mode}] 지금까지 사람에게 낸 질문 ${s.asked}번 / 최대 ${MAX_ASK}번.`,
    dataBlock("지금까지 정한 칸", s.slots),
    dataBlock("비어 있는 필수 칸", missingRequired(p, s.slots).map((x) => x.key)),
    dataBlock("대화(최근 40줄, 비밀은 가렸다)", history),
  ].join("\n\n");
}

const startedOrHeld = (adm: Admission) => (adm.ok ? null : adm);

/**
 * 턴 하나. text 가 있으면 사람 글을 먼저 붙인다. draftNow 면 [지금 초안 만들기].
 * 어떤 두뇌 출력으로도 던지지 않는다(500 없음) — 결과는 대화 줄과 TurnResult 로 남고, 점유는 늘 푼다.
 */
async function turn(app: App, id: string, text: string | null, draftNow: boolean, actor: string): Promise<{ session: SessionView; result: TurnResult }> {
  if (shuttingDown(app)) throw new OrbitError("HOLD", "데몬이 종료 중이에요");
  const s0 = getSession(app, id);
  const p = purposeOf(s0.purpose);
  if (p.tools !== "none") throw new OrbitError("HOLD", "저장소를 읽는 대화는 읽기 전용 증명이 붙기 전에는 열 수 없어요");
  if (s0.status !== "open") throw new OrbitError("CONFLICT", "이미 초안이 나왔거나 닫힌 대화예요");
  const profile = noToolProfile(clarifyBrain(app, s0.brain));
  const human = text === null ? null : humanText(text, app.env);
  // 점유에는 주인이 있다(ORB-197 R1) — 이 턴만의 토큰. 대화 저장·점유 풀기는 이 토큰이 아직 점유 주인일 때만 된다.
  const owner = claim(app, id, draftNow ? "draft" : "turn", ["open"]);
  if (owner === null) throw new OrbitError("CONFLICT", "이 대화는 지금 답을 기다리는 중이에요");
  const work = runForApp(app, async (): Promise<{ session: SessionView; result: TurnResult }> => {
    let result: TurnResult = "failed";
    try {
      await step();
    } finally {
      // 푸는 곳은 여기 한 곳 — 토큰 조건이라 몇 번 불려도 남의 점유는 못 지운다.
      release(app, id, owner);
      app.bus.emit("clarify", { id, projectId: s0.projectId ?? undefined });
    }
    return { session: viewOf(getSession(app, id)), result };

    async function step(): Promise<void> {
    const s = getSession(app, id);
    if (human !== null) {
      // 서버가 대신 낸 질문(fallback·slot)에 대한 답은 서버가 그 칸에 넣는다 — 칸 검사(길이·모양)를 통과할 때만. 두뇌가 계속 틀려도 대화가 앞으로 간다.
      const last = [...s.chat].reverse().find((c) => c.role === "assistant" && !c.summary);
      const slot = last?.fallback && last.slot ? p.slots.find((x) => x.key === last.slot) : undefined;
      const v = human.trim();
      if (slot !== undefined && v.length <= slot.max && (slot.accept === undefined || slot.accept(v))) s.slots[slot.key] = v;
      s.chat.push({ role: "human", text: human });
    }
    const mode: "ask" | "draft" = draftNow || s.asked >= MAX_ASK || missingRequired(p, s.slots).length === 0 ? "draft" : "ask";
    const turnNo = s.asked;
    let runId: string | null = null;
    let cwd: string | null = null;
    const req = () => ({ kind: "review" as const, trigger: "human" as const, skillDraft: true, agentId: null, projectId: s.projectId, brain: profile.name, clarify: { id, chargedRun: chargedRunOf(app, id) }, ...(runId === null ? {} : { runId }) });
    const held = (adm: Admission & { ok: false }, cost?: Record<string, unknown>) => {
      if (runId !== null) endRun(app, runId, { status: "held", outcome: adm.code, error: "되묻기 대화의 ESTOP·예산 조건을 확인하세요", ...cost });
      s.chat.push({ role: "assistant", text: `멈췄어요(${adm.code}) — 모두 멈춤(ESTOP)·예산을 확인한 뒤 다시 보내 주세요`, held: true, ...(runId ? { runId } : {}) });
      result = "held";
    };
    try {
      const first = tx(app.db, () => {
        const adm = admit(app, req());
        const r = startRun(app, { kind: "manual", projectId: s.projectId, brain: profile.name, leaseSec: profile.timeoutSec + 300, refs: { clarify: { id, purpose: p.id, turn: turnNo }, ...brainRunInfo(profile) } });
        audit(app, actor, draftNow ? "clarify.draft" : "clarify.turn", id, { purpose: p.id, turn: turnNo, runId: r.id });
        return { adm, r };
      });
      runId = first.r.id;
      const stop1 = startedOrHeld(first.adm);
      if (stop1) { held(stop1); return finish(); }
      cwd = await mkdtemp(join(tmpdir(), "orbit-clarify-"));
      const stop2 = startedOrHeld(admit(app, req()));
      if (stop2) { held(stop2); return finish(); }
      let toolUsed = false;
      const res = await runBrain(app, profile, { cwd, prompt: outputMasker(secretValues(app.env))(promptFor(p, s, mode)), signal: shutdownSignal(app), runId, onSpawn: (pid) => touchRun(app, runId!, { pid }), onEvent: (e) => { if (e.kind === "tool") toolUsed = true; } });
      const cost = { usage: res.usage, costUsd: res.cost.usd, costStatus: res.cost.status };
      const stop3 = startedOrHeld(admit(app, req()));
      if (stop3) { held(stop3, cost); return finish(); }
      let reply: Reply | null = null;
      if (!mustHold(res) && !toolUsed) {
        try { reply = parseReply(res.finalText, p, s.slots, mode, app.env); } catch { reply = null; }
      }
      if (reply === null) {
        endRun(app, runId, { status: "failed", outcome: "rejected", error: toolUsed ? "되묻기 두뇌가 도구를 불러 답을 버렸다" : "되묻기 두뇌 답의 형식·비밀·완료 조건을 확인하지 못했다", ...cost });
        result = fallback(s, p, mode, runId);
      } else {
        endRun(app, runId, { status: "succeeded", outcome: "completed", summary: "되묻기 대화의 두뇌 답을 자료로 받았다", ...cost });
        Object.assign(s.slots, reply.fill);
        if (reply.kind === "ask") {
          s.asked += 1;
          s.chat.push({ role: "assistant", text: reply.question.text, question: reply.question, runId });
          result = "asked";
        } else {
          s.draft = reply.draft;
          s.status = "drafted";
          s.chat.push({ role: "assistant", text: reply.draft.notes || "초안을 만들었어요 — 확인하고 고친 뒤 저장해 주세요.", runId });
          result = "drafted";
        }
      }
      return finish();
    } catch {
      if (runId !== null) try { endRun(app, runId, { status: "failed", outcome: "crash", error: "되묻기 대화를 마치지 못했다" }); } catch { /* 이미 닫힘 */ }
      s.chat.push({ role: "assistant", text: "대화를 이어 가지 못했어요 — 다시 보내 주세요", held: true, ...(runId ? { runId } : {}) });
      result = "failed";
      return finish();
    } finally {
      if (runId !== null) try { noteCharge(app, id, runId); } catch { /* 원장이 아직 — 다음 입장에서 +1 로 센다 */ }
      if (cwd !== null) await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    function finish(): void {
      if ((result === "asked" || result === "fallback-ask") && s.asked % SUMMARY_EVERY === 0 && s.asked < MAX_ASK) {
        s.chat.push({ role: "assistant", text: `지금까지 정한 내용(질문 ${s.asked}/${MAX_ASK})\n${summaryOf(p, s.slots)}`, summary: true });
      }
      // 아직 점유 주인일 때만 쓴다 — 점유를 잃은 턴(죽은 프로세스 복구 등)의 결과가 나중 턴의 대화를 덮지 않는다.
      const written = saveSession(app, s, owner);
      audit(app, actor, "clarify.result", id, { purpose: p.id, turn: turnNo, result: written ? result : "lost" });
    }
    }
  });
  pending.add(work);
  void work.finally(() => pending.delete(work)).catch(() => {});
  return work;
}

/** 두뇌 답을 받지 못했을 때 — 질문 단계면 첫 빈 필수 칸의 미리 적은 질문(자유 입력), 초안 단계·20번·빈칸 없음이면 칸 값으로 초안. */
function fallback(s: Session, p: ClarifyPurpose, mode: "ask" | "draft", runId: string): TurnResult {
  const gap = missingRequired(p, s.slots)[0];
  if (mode === "ask" && gap !== undefined && s.asked < MAX_ASK) {
    s.asked += 1;
    s.chat.push({ role: "assistant", text: gap.ask, fallback: true, slot: gap.key, runId });
    return "fallback-ask";
  }
  s.draft = p.fallbackDraft(s.slots);
  s.status = "drafted";
  s.chat.push({ role: "assistant", text: s.draft.notes, fallback: true, runId });
  return "fallback-draft";
}

export async function startClarify(app: App, o: { purpose: unknown; projectId: string | null; brain: unknown; text: unknown }, actor: string) {
  const p = purposeOf(o.purpose);
  if (p.tools !== "none") throw new OrbitError("HOLD", "저장소를 읽는 대화는 읽기 전용 증명이 붙기 전에는 열 수 없어요");
  const b = clarifyBrain(app, o.brain);
  humanText(o.text, app.env); // 대화를 만들기 전에 모양을 본다
  const s = createSession(app, { purpose: p.id, projectId: o.projectId, brain: b.name }, actor);
  audit(app, actor, "clarify.start", s.id, { purpose: p.id, projectId: o.projectId });
  return turn(app, s.id, o.text as string, false, actor);
}
export const clarifyTurn = (app: App, id: string, text: unknown, actor: string) => {
  if (typeof text !== "string") throw new OrbitError("BAD_INPUT", "글로 적어 주세요");
  return turn(app, id, text, false, actor);
};
export const clarifyDraft = (app: App, id: string, actor: string) => turn(app, id, null, true, actor);

export function closeClarify(app: App, id: string, actor: string): SessionView {
  const s = getSession(app, id);
  if (s.busy !== null) throw new OrbitError("CONFLICT", "이 대화는 지금 답을 기다리는 중이에요");
  if (s.status === "saved" || s.status === "closed") return viewOf(s);
  s.status = "closed";
  if (!saveSession(app, s, null)) throw new OrbitError("CONFLICT", "이 대화는 지금 답을 기다리는 중이에요");
  audit(app, actor, "clarify.close", id, { purpose: s.purpose });
  return viewOf(getSession(app, id));
}

/** 저장 뒤 연결만 적는다 — 에이전트는 이미 기존 POST /api/agents 로 사람이 만들었다(그 에이전트가 실제로 있고 같은 프로젝트일 때만). */
export function markSaved(app: App, id: string, agent: { id: string; projectId: string | null }, actor: string): SessionView {
  const s = getSession(app, id);
  if (s.status !== "drafted" && s.status !== "open") throw new OrbitError("CONFLICT", "이미 저장했거나 닫은 대화예요");
  if (s.busy !== null) throw new OrbitError("CONFLICT", "이 대화는 지금 답을 기다리는 중이에요");
  if (agent.projectId !== s.projectId) throw new OrbitError("BAD_INPUT", "대화와 다른 프로젝트의 에이전트예요");
  if (!linkAgent(app, id, agent.id)) throw new OrbitError("CONFLICT", "이 대화는 지금 답을 기다리는 중이에요");
  audit(app, actor, "clarify.saved", id, { purpose: s.purpose, agentId: agent.id });
  app.bus.emit("clarify", { id, projectId: s.projectId ?? undefined });
  return viewOf(getSession(app, id));
}

export { getSession };
