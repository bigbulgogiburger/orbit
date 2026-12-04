// 빈 임시 폴더 + 읽기 전용 두뇌. 만들기·시험·채점은 각자 입장·run·원장을 갖는다.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrainProfile, brainRunInfo, getBrain, mustHold, runBrain } from "../brains/index.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { run, tx } from "../core/db.ts";
import { runForApp, shutdownSignal, shuttingDown } from "../core/drain.ts";
import { OrbitError } from "../core/errors.ts";
import { admit, registerPending } from "../core/hooks.ts";
import { registerService } from "../daemon/services.ts";
import { type RunEnd, type RunKind, endRun, startRun, touchRun } from "../org/runs.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import { type SkillPackage } from "./package.ts";
import { BUILD_INSTRUCTIONS, GRADE_INSTRUCTIONS, RETRY_INSTRUCTIONS, TEST_INSTRUCTIONS, dataBlock, parseBuild, parseGrade, safeText } from "./draft-format.ts";
import { type Draft, type TestResults, appendChat, comparison, draftChanged, draftChat, draftEvals, draftFeedback, draftPackage, draftResults, feedbackMessage, getDraft, iterationPackage, iterationPath, nextIteration, packageEvals, requireIdle, writeDraftJson } from "./drafts.ts";

type CallResult = { status: "done" | "held" | "failed" | "cancelled"; runId: string; output: string; reason?: string; rule?: string; durationMs: number; usage?: import("../org/runs.ts").Usage | null };
type Inflight = { app: App; id: string; abort: AbortController; done: Promise<unknown> };
const inflight = new Set<Inflight>();
registerPending("skill-drafts", () => [...inflight].map((x) => x.done));
const maskFor = (app: App) => outputMasker(secretValues(app.env));

/** scripts·assets 는 목록만. 만들기 두뇌에게도 본문을 주지 않는다. */
export function packageData(pack: SkillPackage | null): unknown {
  return pack === null ? "(스킬 없음)" : { name: pack.parsed.name, files: pack.files.map((f) => ({ path: f.path, size: f.size })), content: pack.files.filter((f) => f.role === "skill" || f.role === "reference").map(({ path, content }) => ({ path, content })) };
}

type DraftRunKind = Extract<RunKind, "skill-build" | "skill-test" | "skill-grade">;
/** 끝난 run 요약 - 종류마다 무엇을 받았는지(#536-8: 시험 · 채점 줄에도 만들기 대화 글이 붙었다). 화면 ui/src/lib/run-text.ts 가 옛 줄을 같은 말로 바꿔 보인다. */
export const DRAFT_RUN_SUMMARY: Readonly<Record<DraftRunKind, string>> = {
  "skill-build": "만들기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 초안 내용으로만 써요",
  "skill-test": "스킬 시험에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 시험 결과로만 써요",
  "skill-grade": "스킬 채점에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 채점 근거로만 써요",
};

async function callBrain(app: App, d: Draft, kind: DraftRunKind, brain: string, prompt: string, signal: AbortSignal, actor: string, validate?: (raw: string) => void): Promise<CallResult> {
  let profile: BrainProfile;
  try { profile = { ...getBrain(app, brain), permission: "read-only" }; }
  catch { throw new OrbitError("HOLD", "대화의 모델이 없어요 - 모델을 다시 골라 주세요"); }
  const mask = maskFor(app);
  const { r, adm } = tx(app.db, () => {
    const adm = admit(app, { kind: "review", trigger: "human", skillDraft: true, agentId: null, projectId: d.projectId, brain: profile.name });
    const r = startRun(app, { kind, projectId: d.projectId, brain: profile.name, leaseSec: profile.timeoutSec + 300, refs: { draftId: d.id, iteration: d.iteration, ...brainRunInfo(profile) } });
    audit(app, actor, "skill.draft.run", d.id, { kind, runId: r.id });
    return { r, adm };
  });
  const started = Date.now();
  const base = { runId: r.id, output: "", durationMs: 0 };
  if (!adm.ok || signal.aborted) {
    const reason = signal.aborted ? stopText(signal) : mask(!adm.ok ? `${adm.code}: ${adm.reason}` : "중단");
    endRun(app, r.id, signal.aborted && signal.reason === HUMAN_STOP ? humanStopEnd() : { status: signal.aborted ? "cancelled" : "held", outcome: signal.aborted ? "cancelled" : !adm.ok ? adm.code : "held", error: reason });
    return { ...base, status: signal.aborted ? "cancelled" : "held", reason };
  }
  let cwd: string | null = null;
  try {
    cwd = mkdtempSync(join(tmpdir(), "orbit-skill-draft-"));
    let invalid: unknown = null;
    const res = await runBrain(app, profile, { cwd, prompt: mask(prompt), signal, runId: r.id, onSpawn: (pid) => touchRun(app, r.id, { pid }), onFinalText: (raw) => {
      if (validate) try { validate(raw); } catch (e) { invalid ??= e; }
    } });
    const cost = { usage: res.usage, costUsd: res.cost.usd, costStatus: res.cost.status, sessionKey: res.sessionKey };
    const durationMs = Date.now() - started;
    if (signal.aborted || mustHold(res)) {
      const reason = mask(signal.aborted ? stopText(signal) : `모델이 완료하지 못했어요(${res.outcome}): ${res.error ?? ""}`).slice(0, 1000);
      endRun(app, r.id, signal.aborted && signal.reason === HUMAN_STOP ? { ...humanStopEnd(), ...cost } : { status: signal.aborted ? "cancelled" : "held", outcome: res.outcome, error: reason, ...cost });
      return { ...base, status: signal.aborted ? "cancelled" : "held", reason, durationMs, usage: res.usage };
    }
    if (validate) {
      try { if (invalid !== null) throw invalid; validate(res.finalText); }
      catch (e) {
        // 걸린 규칙을 남긴다(UAT39 - 뭉뚱그린 문구로는 사람이 원인을 모른다). 우리 검사기의 문구만, 가린 뒤·200자.
        const rule = e instanceof OrbitError ? mask(e.message).slice(0, 200) : "JSON·꾸러미·비밀 또는 채점 근거 규칙에 맞지 않아요";
        const reason = `모델 답을 받지 않았어요 - ${rule}`;
        endRun(app, r.id, { status: "failed", outcome: "rejected", error: reason, ...cost });
        return { ...base, status: "failed", reason, rule, durationMs, usage: res.usage };
      }
    }
    const output = mask(res.finalText).slice(0, 512 * 1024);
    endRun(app, r.id, { status: "succeeded", outcome: "completed", summary: DRAFT_RUN_SUMMARY[kind], ...cost });
    return { status: "done", runId: r.id, output, durationMs, usage: res.usage };
  } catch {
    const reason = "모델 실행을 마치지 못했어요";
    endRun(app, r.id, { status: "failed", outcome: "crash", error: reason });
    return { ...base, status: "failed", reason, durationMs: Date.now() - started };
  } finally {
    if (cwd !== null) rmSync(cwd, { recursive: true, force: true });
  }
}

function launch<T>(app: App, id: string, operation: string, work: (d: Draft, signal: AbortSignal) => Promise<T>): Promise<T> {
  if (shuttingDown(app)) throw new OrbitError("HOLD", "데몬이 종료 중이에요");
  const d = getDraft(app, id); requireIdle(d);
  const claimed = run(app.db, "UPDATE skill_drafts SET busy = ?, busy_pid = ?, updated_at = ? WHERE id = ? AND busy IS NULL AND status != 'closed'", operation, process.pid, app.now().toISOString(), id);
  if (claimed !== 1) throw new OrbitError("CONFLICT", "이미 작업 중이에요");
  const abort = new AbortController();
  const entry: Inflight = { app, id, abort, done: Promise.resolve() };
  const done = runForApp(app, () => work(d, AbortSignal.any([abort.signal, shutdownSignal(app)]))).finally(() => {
    run(app.db, "UPDATE skill_drafts SET busy = NULL, busy_pid = NULL WHERE id = ?", id);
    inflight.delete(entry); draftChanged(app, id);
  });
  entry.done = done;
  inflight.add(entry); draftChanged(app, id);
  return done;
}
const STOPPED_TEXT = "멈췄어요";
// 누가 멈췄는지(ORB-318 S107) - 사람이 「멈추기」를 누른 것은 오류가 아니다. 빨간 오류 글 없이 '사람이 멈췄어요'로 끝낸다.
// 그 밖의 중단은 데몬 종료(stopDraftRuns·shutdownSignal)뿐이다.
const HUMAN_STOP = "person-stop";
const DAEMON_STOP = "daemon-stop";
export const HUMAN_STOP_TEXT = "사람이 멈췄어요";
const stopText = (signal: AbortSignal): string => (signal.reason === HUMAN_STOP ? HUMAN_STOP_TEXT : "데몬이 종료되며 멈췄어요");
const humanStopEnd = (): RunEnd => ({ status: "cancelled", outcome: "stopped-by-person", summary: HUMAN_STOP_TEXT });
const SHAPE_TEXT = "모델 답 모양이 맞지 않아 받지 않았어요. 한 번 더 눌러 주세요. 걸린 규칙은 실행 기록에 있어요";
export function buildTurn(app: App, id: string, message: unknown, actor: string, improve = false): Promise<CallResult> {
  const original = getDraft(app, id);
  const human = safeText(improve ? feedbackMessage(app, original) : message, app.env, 24000);
  return launch(app, id, "build", async (d, signal) => {
    appendChat(app, d, { role: "human", text: human });
    const mask = maskFor(app);
    const history = draftChat(app, d).slice(-40).map((r) => ({ role: r.role, text: r.text, ...(r.question ? { question: r.question } : {}) }));
    const prompt = [BUILD_INSTRUCTIONS, dataBlock("지금까지 대화(최근 40턴, 상한)", mask(JSON.stringify(history)).slice(-48000)), dataBlock("지금 초안", packageData(draftPackage(app, d))), dataBlock("최근 시험·채점 요약", comparison(draftResults(app, d))), dataBlock("사람 의견", draftFeedback(app, d)), dataBlock("시험 문장", draftEvals(app, d))].join("\n\n");
    const prepare = (raw: string) => {
      const reply = parseBuild(raw, app.env);
      const pack = reply.pack ?? draftPackage(app, d);
      const evals = reply.evals ?? (reply.pack?.files.some((f) => f.path === "evals/evals.json") ? packageEvals(reply.pack, app) : draftEvals(app, d));
      if ((reply.pack || reply.evals) && !pack) throw new OrbitError("BAD_INPUT", "시험 문장에는 초안이 필요해요");
      if (pack) {
        if (d.targetSkillId && pack.parsed.name !== draftPackage(app, d, 0)!.parsed.name) throw new OrbitError("BAD_INPUT", "고치는 스킬의 이름은 바꾸지 않아요");
        iterationPackage(pack, evals, app.env);
      }
      return { reply, pack, evals };
    };
    let res = await callBrain(app, d, "skill-build", d.brain, prompt, signal, actor, (raw) => { prepare(raw); });
    // 답 모양이 규칙에 걸렸으면 같은 턴 안에서 한 번만 다시 묻는다(ORB-264) - 입장(예산·멈춤)은 callBrain 이 다시 본다.
    if (res.status === "failed" && res.rule !== undefined && !signal.aborted) {
      res = await callBrain(app, d, "skill-build", d.brain, [prompt, RETRY_INSTRUCTIONS, dataBlock("받지 않은 이유", res.rule)].join("\n\n"), signal, actor, (raw) => { prepare(raw); });
    }
    if (res.status === "cancelled") {
      // 사람이 멈춘 턴은 거절이 아니다 - '멈춤' 으로 남긴다.
      appendChat(app, d, { role: "assistant", text: STOPPED_TEXT, runId: res.runId, stopped: true });
      return { ...res, reason: STOPPED_TEXT };
    }
    if (res.status === "failed" && res.rule !== undefined) {
      appendChat(app, d, { role: "assistant", text: SHAPE_TEXT, runId: res.runId, rejected: true });
      return { ...res, reason: SHAPE_TEXT };
    }
    if (res.status !== "done") {
      appendChat(app, d, { role: "assistant", text: res.reason ?? "모델 답을 받지 않았어요", runId: res.runId, rejected: true });
      return res;
    }
    try {
      const { reply, pack, evals } = prepare(res.output);
      if (reply.pack || reply.evals) {
        nextIteration(app, d, pack!, evals);
      }
      appendChat(app, d, { role: "assistant", text: reply.reply, question: reply.question, runId: res.runId });
    } catch {
      appendChat(app, d, { role: "assistant", text: "모델 답을 받지 않았어요 - 초안·시험 문장을 저장할 수 없어요", rejected: true, runId: res.runId });
      return { ...res, status: "failed", output: "", reason: "초안·시험 문장 검사를 통과하지 못했어요" };
    }
    return { ...res, output: "" };
  });
}

export function testDraft(app: App, id: string, actor: string, brains: { testBrain?: unknown; gradeBrain?: unknown } = {}): Promise<TestResults> {
  const d = getDraft(app, id);
  const pack = draftPackage(app, d);
  const evals = draftEvals(app, d);
  if (!pack || evals.length === 0) throw new OrbitError("CONFLICT", "초안과 시험 문장이 필요해요");
  let testBrain: string;
  let gradeBrain: string;
  try {
    testBrain = getBrain(app, brains.testBrain === undefined ? d.brain : safeText(brains.testBrain, app.env, 80)).name;
    gradeBrain = getBrain(app, brains.gradeBrain === undefined ? d.brain : safeText(brains.gradeBrain, app.env, 80)).name;
  } catch (e) {
    if (e instanceof OrbitError && e.code === "NOT_FOUND") throw new OrbitError("HOLD", "시험 대화의 모델이 없어요 - 모델을 다시 골라 주세요");
    throw e;
  }
  const baseline = d.targetSkillId === null ? null : draftPackage(app, d, 0);
  return launch(app, id, "test", async (current, signal) => {
    const results: TestResults = { attempt: newId("attempt", app.now()), cells: evals.flatMap((e) => (["with_skill", "baseline"] as const).map((side) => ({ evalId: e.id, side, status: "pending", gradeStatus: "pending" }))) };
    const dir = iterationPath(app, current);
    const save = (): void => { writeDraftJson(app, join(dir, `${results.attempt}.json`), results); writeDraftJson(app, join(dir, "results.json"), results); draftChanged(app, id); };
    save();
    try {
      for (const c of results.cells) {
        if (signal.aborted) { c.status = "cancelled"; c.reason = stopText(signal); c.gradeStatus = "held"; c.gradeReason = "채점 못 함 - 중단"; save(); continue; }
        const e = evals.find((e) => e.id === c.evalId)!;
        c.status = "running"; save();
        // 원조 skill-creator executor 처럼 일을 시킨다 - '시험'이라고 알리면 일 대신 스킬 평가 글을 쓴다(UAT39). 비교(스킬 없음)는 스킬 칸 자체가 없다.
        const skill = c.side === "with_skill" ? pack : baseline;
        const prompt = [TEST_INSTRUCTIONS, dataBlock("사용자 요청", e.prompt), ...(skill === null ? [] : [dataBlock("스킬", packageData(skill))])].join("\n\n");
        const res = await callBrain(app, current, "skill-test", testBrain, prompt, signal, actor);
        Object.assign(c, { status: res.status, runId: res.runId, reason: res.reason, output: res.output.slice(0, 24000), outputTruncated: res.output.length > 24000, durationMs: res.durationMs, usage: res.usage }); save();
        if (res.status !== "done") { c.gradeStatus = "held"; c.gradeReason = "채점 못 함 - 시험 결과 없음"; save(); continue; }
        if (c.outputTruncated) { c.gradeStatus = "held"; c.gradeReason = "채점 못 함 - 시험 결과 잘림(24,000자 상한)"; save(); continue; }
        const output = c.output!;
        const gradePrompt = [GRADE_INSTRUCTIONS, dataBlock("시험 문장", { prompt: e.prompt, expected_output: e.expected_output, expectations: e.expectations }), dataBlock("결과 글", output)].join("\n\n");
        const graded = await callBrain(app, current, "skill-grade", gradeBrain, gradePrompt, signal, actor, (raw) => { parseGrade(raw, e, output, app.env); });
        c.gradeRunId = graded.runId;
        c.gradeStatus = graded.status === "done" ? "done" : graded.status === "failed" ? "failed" : "held";
        c.gradeReason = graded.reason;
        if (graded.status === "done") c.grade = parseGrade(graded.output, e, output, app.env);
        save();
      }
    } finally {
      for (const c of results.cells) {
        if (c.status === "running" || c.status === "pending") { c.status = "failed"; c.reason = "시험이 도중에 끝났어요"; }
        if (c.gradeStatus === "pending") { c.gradeStatus = "failed"; c.gradeReason = "채점 못 함"; }
      }
      save();
    }
    return results;
  });
}
export async function stopDraft(app: App, id: string): Promise<void> {
  getDraft(app, id);
  const active = [...inflight].filter((x) => x.app === app && x.id === id);
  if (!active.length) throw new OrbitError("CONFLICT", "이 실행에서 진행 중인 작업이 없어요");
  active.forEach((x) => x.abort.abort(HUMAN_STOP));
  await Promise.allSettled(active.map((x) => x.done));
}
export async function stopDraftRuns(): Promise<void> {
  const xs = [...inflight];
  xs.forEach((x) => x.abort.abort(DAEMON_STOP));
  await Promise.allSettled(xs.map((x) => x.done));
}
registerService({ name: "skill-drafts", start: () => stopDraftRuns });
