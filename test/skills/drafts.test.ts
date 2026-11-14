import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { deleteBrainWithSecrets } from "../../src/brains/secrets.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { all, openDb, run } from "../../src/core/db.ts";
import { beginShutdown } from "../../src/core/drain.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { setEstop } from "../../src/heartbeat/estop.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getRun, listRuns } from "../../src/org/runs.ts";
import { BUILD_INSTRUCTIONS, RETRY_INSTRUCTIONS, parseBuild, parseEvals, parseGrade } from "../../src/skills/draft-format.ts";
import { buildTurn, stopDraft, stopDraftRuns, testDraft } from "../../src/skills/draft-runs.ts";
import { comparison, createDraft, draftChat, draftDetail, draftEvals, draftPackage, draftPath, draftResults, draftTitle, editEvals, getDraft, proposeDraft, saveFeedback } from "../../src/skills/drafts.ts";
import { getSkill, listSkills, proposeSkill, skillPackage } from "../../src/skills/skills.ts";
import { tmp } from "../runner/helpers.ts";
import { call, cleanup, client, login, serve, trackDb } from "../web/helpers.ts";

const SKILL = "---\nname: draft-skill\ndescription: 시험 절차\n---\n1. 결과를 확인\n";
const cases = [{ id: 1, prompt: "첫 시험", expectations: ["contains answer"] }, { id: 2, prompt: "다음 시험", expectations: ["contains answer"] }];
const files = [{ path: "SKILL.md", content: SKILL }, { path: "references/info.md", content: "REFERENCE_MARKER" }, { path: "scripts/check.js", content: "SCRIPT_BODY_MUST_NEVER_ENTER_PROMPT" }, { path: "assets/template.txt", content: "ASSET_BODY_MUST_NEVER_ENTER_PROMPT" }];
const answer = (changes = {}) => JSON.stringify({ reply: "초안을 만들었어요", draft: { files }, evals: cases, ...changes });
const grade = (changes = {}) => JSON.stringify({ expectations: [{ text: "contains answer", passed: true, evidence: "answer", ...changes }] });
const seen: { brain: string; prompt: string; cwd: string; empty: boolean; permission: string }[] = [];
const replyOverrides = new Map<string, (prompt: string) => string>();
const fake = adapterOf("fake")!;
registerAdapter({ kind: "fake", run: (p, task, env) => {
  seen.push({ brain: p.name, prompt: task.prompt, cwd: task.cwd, empty: readdirSync(task.cwd).length === 0, permission: p.permission });
  const reply = replyOverrides.get(p.name)?.(task.prompt);
  return fake.run(reply === undefined ? p : { ...p, options: { ...p.options, reply } }, task, env);
}, probe: fake.probe });
after(async () => { await stopDraftRuns(); await cleanup(); });

function world(o: { limit?: number; env?: NodeJS.ProcessEnv } = {}) {
  const app = makeApp({ home: tmp("orbit-draft-"), db: trackDb(openDb(":memory:")), env: { PATH: process.env.PATH, ...o.env } });
  bootstrap(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "프로젝트" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", ...(o.limit === undefined ? { unlimited: true } : { limit: o.limit }) }, "test");
  brain(app, "builder", answer()); brain(app, "tester", "answer content"); brain(app, "grader", grade());
  const actor = `person:${owner.id}`;
  const draft = createDraft(app, { scope: "global", brain: "builder" }, actor);
  return { app, owner, project, actor, draft };
}
function brain(app: App, name: string, reply: string, options = {}) {
  saveBrain(app, { name, kind: "fake", permission: "workspace-write", timeoutSec: 20, inactivitySec: 10, options: { reply, ...options } }, "test");
}
async function built(o: Parameters<typeof world>[0] = {}) {
  const w = world(o);
  const r = await buildTurn(w.app, w.draft.id, "결과를 확인하는 스킬이 필요해요", w.actor);
  assert.equal(r.status, "done", r.reason ?? "");
  return { ...w, draft: getDraft(w.app, w.draft.id) };
}

test("ORB-195-skill-draft: deleting an unfinished draft brain is allowed; later build holds without another brain", async () => {
  const w = world();
  const before = seen.length;
  await deleteBrainWithSecrets(w.app, "builder", "test");
  await assert.rejects(buildTurn(w.app, w.draft.id, "fixture", w.actor), (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && e.message.includes("두뇌"));
  assert.equal(seen.length, before);
  assert.equal(getDraft(w.app, w.draft.id).busy, null);
});

test("대화 메타데이터와 파일 원본 · 빈 읽기 전용 폴더 · 별도 build run과 자기 원장", async () => {
  const w = await built();
  assert.equal(w.draft.iteration, 0); assert.equal(w.draft.createdBy, w.actor);
  assert.equal(w.draft.status, "open");
  assert.equal(draftChat(w.app, w.draft).length, 2);
  assert.ok(existsSync(draftPath(w.app, w.draft.id, "chat.jsonl")));
  assert.equal(draftPackage(w.app, w.draft)!.files.length, 5);
  const r = listRuns(w.app)[0]!;
  assert.equal(r.kind, "skill-build"); assert.equal(r.status, "succeeded");
  assert.ok(r.usage); assert.equal(r.costUsd, 0.01);
  assert.equal(all(w.app.db, "SELECT * FROM cost_events WHERE run_id = ?", r.id).length, 1);
  assert.ok(seen.at(-1)!.empty); assert.equal(seen.at(-1)!.permission, "read-only"); assert.ok(!existsSync(seen.at(-1)!.cwd));
});
test("질문 하나 → 선택한 답은 다음 사람 말, 초안 없이 의도부터 묻기", async () => {
  const w = world();
  const question = { text: "범위는?", options: [{ label: "한 프로젝트", description: "좁게" }, { label: "전체", description: "모두" }], recommended: 0 };
  brain(w.app, "builder", JSON.stringify({ reply: "먼저 정해요", question }));
  assert.equal((await buildTurn(w.app, w.draft.id, "스킬이 필요해요", w.actor)).status, "done");
  assert.equal(getDraft(w.app, w.draft.id).iteration, -1);
  assert.deepEqual(draftChat(w.app, w.draft)[1]?.question, question);
  brain(w.app, "builder", answer());
  await buildTurn(w.app, w.draft.id, question.options[0]!.label, w.actor);
  assert.equal(draftChat(w.app, w.draft)[2]?.text, "한 프로젝트");
});
test("reject: 질문 둘·선택지 1/5개·권장 범위 밖·모르는 항목", () => {
  const q = { text: "질문", options: [{ label: "가", description: "설명" }, { label: "나", description: "설명" }], recommended: 0 };
  assert.ok(parseBuild(JSON.stringify({ reply: "답", question: q }), {}));
  for (const bad of [ { questions: [q, q] }, { question: [q, q] }, { question: { ...q, options: q.options.slice(0, 1) } }, { question: { ...q, options: Array(5).fill(q.options[0]) } }, { question: { ...q, recommended: 2 } } ]) assert.throws(() => parseBuild(JSON.stringify({ reply: "답", ...bad }), {}));
});
test("reject: 잘못된 꾸러미·원문 비밀·JSON 아닌 답은 거절 기록, 이전 초안 유지", async () => {
  const secret = "sk-draft-secret-01234567890123456789";
  const w = await built({ env: { OPENAI_API_KEY: secret } });
  const before = draftPackage(w.app, w.draft)!.hash;
  for (const reply of ["이것은 JSON 아님", answer({ draft: { files: [...files, { path: "../escape", content: "bad" }] } }), answer({ draft: { files: [{ path: "SKILL.md", content: SKILL + secret }] } }), answer({ reply: secret }), answer({ draft: { files: [...files, { path: "evals/evals.json", content: JSON.stringify({ skill_name: "draft-skill", evals: Array.from({ length: 11 }, (_, id) => ({ ...cases[0], id })) }) }] }, evals: undefined })]) {
    brain(w.app, "builder", reply);
    const r = await buildTurn(w.app, w.draft.id, "고쳐 주세요", w.actor);
    assert.equal(r.status, "failed"); assert.equal(getRun(w.app, r.runId).status, "failed");
    assert.equal(getDraft(w.app, w.draft.id).iteration, 0);
    assert.equal(draftPackage(w.app, w.draft)!.hash, before);
    assert.ok(draftChat(w.app, w.draft).at(-1)!.rejected);
    assert.ok(!JSON.stringify(draftDetail(w.app, w.draft.id)).includes(secret));
  }
  assert.ok(!readFileSync(draftPath(w.app, w.draft.id, "chat.jsonl"), "utf8").includes(secret));
});
test("reject: 시험 문장 11개·기준 9개·중복 id·빈 기준·비밀", () => {
  assert.equal(parseEvals(cases, {}).length, 2);
  for (const bad of [Array.from({ length: 11 }, (_, id) => ({ ...cases[0], id })), [{ ...cases[0], expectations: Array(9).fill("a") }], [cases[0], cases[0]], [{ ...cases[0], expectations: [""] }], [{ ...cases[0], prompt: "ghp_" + "aB12".repeat(10) }]]) assert.throws(() => parseEvals(bad, {}));
});
test("시험은 문장마다 두 run·채점도 각각 run, scripts/assets 본문 미주입 · 비교 분모·시간·토큰", async () => {
  const w = await built(); const start = seen.length;
  const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  assert.equal(results.cells.length, 4);
  for (const c of results.cells) { assert.equal(c.status, "done"); assert.equal(c.gradeStatus, "done", c.gradeReason ?? ""); assert.ok(c.grade!.expectations[0]!.passed); }
  const calls = seen.slice(start);
  assert.deepEqual(calls.map((c) => c.brain), ["tester", "grader", "tester", "grader", "tester", "grader", "tester", "grader"]);
  for (const c of calls) { assert.ok(c.empty); assert.equal(c.permission, "read-only"); assert.ok(!c.prompt.includes(files[2]!.content)); assert.ok(!c.prompt.includes(files[3]!.content)); }
  assert.match(calls[0]!.prompt, /REFERENCE_MARKER/); assert.doesNotMatch(calls[2]!.prompt, /REFERENCE_MARKER/);
  // 시험 run 은 일을 시킨다 — "스킬 시험"이라고 알리지 않고, 비교(스킬 없음)에는 스킬 칸 자체가 없다(UAT39).
  for (const i of [0, 2]) { assert.ok(calls[i]!.prompt.startsWith("너는 아래 [자료] 사용자 요청을 받은 AI 도우미다")); assert.ok(calls[i]!.prompt.includes("## [자료] 사용자 요청")); assert.ok(!calls[i]!.prompt.includes("스킬 시험이다")); }
  assert.ok(calls[0]!.prompt.includes("## [자료] 스킬")); assert.ok(!calls[2]!.prompt.includes("## [자료] 스킬")); assert.ok(!calls[2]!.prompt.includes("스킬 없음"));
  const runs = listRuns(w.app, { limit: 100 });
  assert.equal(runs.filter((r) => r.kind === "skill-test").length, 4); assert.equal(runs.filter((r) => r.kind === "skill-grade").length, 4);
  assert.equal(all(w.app.db, "SELECT * FROM cost_events").length, 9);
  const summary = comparison(results);
  assert.equal(summary.withSkill.passRate, 1); assert.equal(summary.withSkill.total, 2); assert.equal(summary.withSkill.averageTokens, 150); assert.equal(summary.delta.passRate, 0);
  const again = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  assert.notEqual(again.attempt, results.attempt);
  assert.ok(existsSync(draftPath(w.app, w.draft.id, "iteration-0", `${results.attempt}.json`)));
});
test("reject: ESTOP은 사람 시험도 칸마다 held·이유·두뇌 미호출, 원래 build 원장 그대로", async () => {
  const w = await built(); const start = seen.length;
  const ledger = all(w.app.db, "SELECT * FROM cost_events");
  setEstop(w.app, { on: true, by: w.actor });
  const r = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  assert.equal(seen.length, start);
  for (const c of r.cells) { assert.equal(c.status, "held"); assert.match(c.reason!, /ESTOP/); assert.equal(c.gradeStatus, "held"); }
  assert.deepEqual(all(w.app.db, "SELECT * FROM cost_events WHERE run_id = ?", listRuns(w.app).find((r) => r.kind === "skill-build")!.id), ledger);
  assert.equal(comparison(r).withSkill.passRate, null); assert.equal(comparison(r).withSkill.ungraded, 2);
});
test("reject: 예산 hard는 칸별 held이고 추가 두뇌 호출 없음", async () => {
  const w = await built({ limit: 1 }); const start = seen.length;
  const r = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  assert.equal(seen.length, start);
  r.cells.forEach((c) => { assert.equal(c.status, "held"); assert.match(c.reason!, /BUDGET_HARD/); });
});
test("reject: 채점 기준 수·글 불일치·근거 없음·결과에 없는 통과 인용은 채점 실패", async () => {
  const w = await built();
  for (const reply of [JSON.stringify({ expectations: [] }), grade({ text: "다른 기준" }), grade({ evidence: "" }), grade({ evidence: "꾸며낸 근거" })]) {
    brain(w.app, "grader", reply);
    const r = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
    r.cells.forEach((c) => { assert.equal(c.gradeStatus, "failed"); assert.equal(c.grade, undefined); });
    assert.equal(comparison(r).withSkill.passRate, null); assert.equal(comparison(r).withSkill.total, 0);
  }
  assert.throws(() => parseGrade(grade(), { ...cases[0]!, expectations: [] }, "answer", {}));
  // ORB-140: 칸에 걸린 규칙이 남는다(뭉뚱그린 문구가 아니라).
  brain(w.app, "grader", grade({ evidence: "꾸며낸 근거" }));
  const why = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  why.cells.forEach((c) => assert.match(c.gradeReason!, /두뇌 답을 받지 않았다 — 통과 근거는 결과 글의 정확한 인용이거나/));
});
test("ORB-140 구조·개수·없음 기준 — 결과 글 인용을 품은 설명은 통과 근거, 품은 인용이 하나라도 없거나 인용이 없으면 거절", () => {
  const output = "결제플랫폼팀 3P — 10월 4주차\n\nProgress\n- 카드 결제 재시도 로직 배포, 결제 실패율 3.2%→1.1%로 감소\n\nPlans\n- 정산 마무리\n\nProblems\n- 법무 검토 필요";
  const ok = (evidence: string) => parseGrade(grade({ evidence }), cases[0]!, output, {}).expectations[0]!.evidence;
  for (const evidence of [
    '세 머리말이 모두 있다: "Progress", "Plans", "Problems"',
    "글머리 3개(“- 카드 결제 재시도 로직 배포…”, \"- 정산 마무리\", \"- 법무 검토 필요\")",
    '"결제플랫폼팀 3P — 10월 4주차"로 바로 시작하고 인사말이 없다',
    '"카드 결제 재시도 ... 실패율 3.2%→1.1%로 감소" 가 있다',
  ]) assert.equal(ok(evidence), evidence);
  for (const evidence of [
    '세 머리말: "Progress", "Plans", "Risks"',
    "세 머리말이 모두 있고 인사말이 없다",
    '"Progress" 와 " " 가 있다',
    '머리말 "P" 가 있다',
    '"…" 만 있다',
    '"카드 결제 ... 꾸며낸 조각" 이 있다',
  ]) assert.throws(() => parseGrade(grade({ evidence }), cases[0]!, output, {}), evidence);
  // Codex 1차: 짝 안 맞음·줄바꿈 인용·빈 인용·조각 순서 뒤집기·한 번 나온 조각 재사용·꾸민 들여쓰기는 거절.
  const plain = "Failure rate 3.2% -> 1.1%\nProgress\nPlans\nProblems\n- first item";
  const rejected = (evidence: string) => assert.throws(() => parseGrade(grade({ evidence }), cases[0]!, plain, {}), evidence);
  for (const evidence of ['Headers: "Progress", "Risks\nInvented"', 'Headers: "Progress", ""', 'Increased: "1.1% ... 3.2%"', '"Progress ... Progress"', 'Indented: "    - first item"', 'x "Progress', '“Progress"', '"Progress”', "”Progress“", '“The "Risks" header”']) rejected(evidence);
  // Codex 2차: 다른 종류 따옴표가 든 정확한 인용은 통과(“…"…"…” / "…“…”…").
  const nested = 'The "Progress" header is present. Then “Plans” follows.';
  for (const evidence of ['Header: “The "Progress" header is present.”', 'Next: "Then “Plans” follows."']) assert.equal(parseGrade(grade({ evidence }), cases[0]!, nested, {}).expectations[0]!.evidence, evidence);
  assert.equal(parseGrade(grade({ evidence: 'Decreased: "3.2% ... 1.1%", "- first item"' }), cases[0]!, plain, {}).expectations[0]!.passed, true);
  // 실패 판정은 설명만으로 된다(통과만 인용 확인).
  assert.equal(parseGrade(grade({ passed: false, evidence: "인사말이 따로 없다" }), cases[0]!, output, {}).expectations[0]!.passed, false);
});
test("채점 못 한 칸을 분모에서 빼고 실제 실패 판정은 분모에 포함", async () => {
  const w = await built();
  brain(w.app, "grader", grade({ passed: false, evidence: "찾을 수 없음" }));
  const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  delete results.cells[0]!.grade; results.cells[0]!.gradeStatus = "failed";
  const c = comparison(results);
  assert.equal(c.withSkill.total, 1); assert.equal(c.withSkill.passRate, 0); assert.equal(c.withSkill.ungraded, 1);
  assert.equal(c.baseline.total, 2);
});
test("의견은 반복별 저장 · 빈 의견 괜찮음 · 다음 사람 말 → 새 반복, 과거 초안·시험 불변", async () => {
  const w = await built();
  saveFeedback(w.app, w.draft.id, 0, { 1: "더 짧게", 2: "" });
  assert.throws(() => saveFeedback(w.app, w.draft.id, 0, { 1: "a".repeat(2001) }));
  const before = draftPackage(w.app, w.draft)!.hash;
  brain(w.app, "builder", answer({ draft: { files: [{ path: "SKILL.md", content: SKILL + "2. 짧게\n" }] } }));
  await buildTurn(w.app, w.draft.id, undefined, w.actor, true);
  const d = getDraft(w.app, w.draft.id);
  assert.equal(d.iteration, 1);
  assert.match(draftChat(w.app, d).at(-2)!.text, /1: 더 짧게\n2: 괜찮음/);
  assert.equal(draftPackage(w.app, d, 0)!.hash, before);
  assert.ok(!seen.at(-1)!.prompt.includes(files[2]!.content));
  assert.match(seen.at(-1)!.prompt, /더 짧게/);
});
test("시험 문장 편집은 새 반복, 패키지 evals와 별도 evals가 일치하며 이전 결과 보존", async () => {
  const w = await built();
  const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  const d = editEvals(w.app, w.draft.id, [cases[0]]);
  assert.equal(d.iteration, 1); assert.equal(draftEvals(w.app, d).length, 1);
  const f = draftPackage(w.app, d)!.files.find((f) => f.path === "evals/evals.json")!;
  assert.deepEqual(JSON.parse(f.content).evals, [cases[0]]);
  assert.deepEqual(draftResults(w.app, d, 0), JSON.parse(JSON.stringify(results))); assert.equal(draftResults(w.app, d), null);
});
test("제안의 출처·참고 요약 → 접수만으로 꺼짐 → 적용 뒤 활성, 고치기 반복0과 비교는 옛 판", async () => {
  const w = await built();
  await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  const p = proposeDraft(w.app, w.draft.id, w.actor);
  assert.match(p.approval.body, new RegExp(`만들기 대화 ${w.draft.id} 반복 0`));
  assert.match(p.approval.body, /참고.*2\/2.*비교.*2\/2/); assert.match(p.approval.body, /채점 통과는 승인 아님/);
  assert.equal(getDraft(w.app, w.draft.id).status, "proposed"); assert.equal(listSkills(w.app, { status: "active" }).length, 0);
  receiveApproval(w.app, { id: p.approval.id, answer: "approve", personId: w.owner.id, seenViewHash: p.approval.viewHash, channel: "web", identityVerified: true });
  assert.equal(getSkill(w.app, p.skill.id).status, "proposed");
  applyApproval(w.app, p.approval.id, w.actor);
  assert.equal(getSkill(w.app, p.skill.id).status, "active");
  const edit = createDraft(w.app, { targetSkillId: p.skill.id, brain: "builder" }, w.actor);
  assert.equal(edit.iteration, 0); assert.deepEqual(draftPackage(w.app, edit)!.files, skillPackage(w.app, getSkill(w.app, p.skill.id)).files);
  brain(w.app, "builder", answer({ draft: { files: [{ path: "SKILL.md", content: SKILL + "OLD_BASELINE_DIFFERENCE" }] } }));
  await buildTurn(w.app, edit.id, "고쳐 주세요", w.actor);
  const from = seen.length;
  await testDraft(w.app, edit.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  const calls = seen.slice(from);
  assert.match(calls[0]!.prompt, /OLD_BASELINE_DIFFERENCE/); assert.doesNotMatch(calls[2]!.prompt, /OLD_BASELINE_DIFFERENCE/); assert.match(calls[2]!.prompt, /REFERENCE_MARKER/);
  const next = proposeDraft(w.app, edit.id, w.actor);
  assert.equal(next.skill.version, 2); assert.equal(getSkill(w.app, p.skill.id).status, "active");
});
test("reject: 사람 중단·데몬 종료는 진행 두뇌를 취소, 폴더·점유 정리, 나머지 칸은 중단", async () => {
  const w = await built();
  brain(w.app, "tester", "answer", { scenario: "slow", delayMs: 1000 });
  const running = testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  assert.throws(() => buildTurn(w.app, w.draft.id, "충돌", w.actor), /진행 중/);
  await stopDraft(w.app, w.draft.id);
  const r = await running;
  r.cells.forEach((c) => assert.equal(c.status, "cancelled"));
  assert.equal(getDraft(w.app, w.draft.id).busy, null);
  const next = testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  beginShutdown(w.app);
  const stopped = await next;
  stopped.cells.forEach((c) => assert.equal(c.status, "cancelled"));
  assert.equal(getDraft(w.app, w.draft.id).busy, null);
  assert.throws(() => buildTurn(w.app, w.draft.id, "다시", w.actor), /종료 중/);
});
test("사라진 프로세스의 시험 점유와 파일 상태는 이어 열 때 실패로 회수", async () => {
  const w = await built();
  writeFileSync(draftPath(w.app, w.draft.id, "iteration-0", "results.json"), JSON.stringify({ attempt: "old", cells: [{ evalId: 1, side: "with_skill", status: "running", gradeStatus: "pending" }] }));
  run(w.app.db, "UPDATE skill_drafts SET busy = 'test', busy_pid = NULL WHERE id = ?", w.draft.id);
  const d = getDraft(w.app, w.draft.id);
  assert.equal(d.busy, null); assert.equal(draftResults(w.app, d)!.cells[0]!.status, "failed");
});
test("reject: API 전 작업은 viewer·다른 프로젝트 owner·CSRF/Origin/Host 차단, 세션 사람만 기록", async () => {
  const w = world();
  const viewer = addPerson(w.app, { name: "보기", role: "viewer" }, "test");
  const outsider = addPerson(w.app, { name: "다른 주인", role: "approver" }, "test");
  const ws = await serve(w.app);
  const session = await login(w.app, ws, w.owner.id), o = client(ws, session);
  const v = client(ws, await login(w.app, ws, viewer.id)); const other = client(ws, await login(w.app, ws, outsider.id));
  const beta = (await o.post("/api/projects", { name: "다른 프로젝트" })).json as { id: string };
  await o.put(`/api/projects/${beta.id}/members/${outsider.id}`, { role: "owner" });
  const input = { scope: "project", projectId: w.project.id, brain: "builder", createdBy: `person:${outsider.id}` };
  assert.equal((await v.post("/api/skills/drafts", input)).status, 403); assert.equal((await other.post("/api/skills/drafts", input)).status, 403);
  assert.equal((await call(ws.port, "/api/skills/drafts", { method: "POST", headers: { cookie: session.cookie, "content-type": "application/json" }, body: input })).status, 403);
  assert.equal((await call(ws.port, "/api/skills/drafts", { method: "POST", headers: { cookie: session.cookie, "content-type": "application/json", "x-orbit-csrf": session.csrf, origin: "https://evil.test" }, body: input })).status, 403);
  assert.equal((await call(ws.port, "/api/skills/drafts", { method: "POST", host: "evil.test", headers: { cookie: session.cookie, "content-type": "application/json", "x-orbit-csrf": session.csrf }, body: input })).status, 421);
  const created = await o.post("/api/skills/drafts", input); assert.equal(created.status, 200, created.text);
  const d = created.json as { id: string; createdBy: string }; assert.equal(d.createdBy, w.actor);
  for (const name of ["turn", "test", "stop", "evals", "feedback", "improve", "propose", "close"]) {
    for (const denied of [v, other]) assert.equal((await denied.post(`/api/skills/drafts/${d.id}/${name}`, {})).status, 403, name);
  }
  assert.equal((await other.get(`/api/skills/drafts/${d.id}`)).status, 403);
  assert.equal((await o.post(`/api/skills/drafts/${d.id}/turn`, { message: "의도" })).status, 200);
  const detail = await o.get(`/api/skills/drafts/${d.id}`); assert.equal(detail.status, 200);
  assert.equal((await o.post(`/api/skills/drafts/${d.id}/close`, {})).status, 200);
  assert.equal((await o.post(`/api/skills/drafts/${d.id}/turn`, { message: "닫힌 대화" })).status, 409);
  const member = addPerson(w.app, { name: "담당 승인자", role: "approver" }, "test");
  assert.equal((await o.put(`/api/projects/${w.project.id}/members/${member.id}`, { role: "approver" })).status, 200);
  const authorized = client(ws, await login(w.app, ws, member.id));
  assert.equal((await authorized.post("/api/skills/drafts", input)).status, 200);
  assert.equal((await authorized.post("/api/skills/drafts", { scope: "global", brain: "builder" })).status, 403);
});
test("reject: 사람 말·의견·꾸러미의 비밀은 저장 전 차단, 오류·감사·화면에 비밀 없음", async () => {
  const secret = "ghp_" + "ABcd0123".repeat(5);
  const w = await built({ env: { GITHUB_TOKEN: secret } });
  assert.throws(() => buildTurn(w.app, w.draft.id, secret, w.actor));
  assert.throws(() => saveFeedback(w.app, w.draft.id, 0, { 1: secret }));
  assert.throws(() => editEvals(w.app, w.draft.id, [{ ...cases[0], prompt: secret }]));
  assert.ok(!JSON.stringify(draftDetail(w.app, w.draft.id)).includes(secret));
  assert.ok(!JSON.stringify(all(w.app.db, "SELECT * FROM audit")).includes(secret));
});

test("기존 꾸러미 시험의 선택적 files와 생략한 expectations를 읽되 반복0 바이트는 그대로", () => {
  const w = world();
  const evals = [{ id: 1, prompt: "입력 자료 확인", files: ["assets/template.txt"] }];
  const p = proposeSkill(w.app, { scope: "global", files: [...files, { path: "evals/evals.json", content: JSON.stringify({ skill_name: "draft-skill", evals }) }] }, w.actor);
  receiveApproval(w.app, { id: p.approval.id, answer: "approve", personId: w.owner.id, seenViewHash: p.approval.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, p.approval.id, w.actor);
  const d = createDraft(w.app, { targetSkillId: p.skill.id, brain: "builder" }, w.actor);
  assert.equal(draftPackage(w.app, d)!.hash, p.skill.proposalHash);
  assert.deepEqual(draftEvals(w.app, d), [{ ...evals[0], expectations: [] }]);
});
test("최대 10사례·두 비교·8기준의 큰 UTF-8 결과도 파일에서 이어 읽기", async () => {
  const w = await built();
  const evals = Array.from({ length: 10 }, (_, id) => ({ id, prompt: "시험", expectations: Array.from({ length: 8 }, (_, i) => `기준 ${i}`) }));
  const d = editEvals(w.app, w.draft.id, evals);
  const results = { attempt: "large", cells: evals.flatMap((e) => ["with_skill", "baseline"].map((side) => ({ evalId: e.id, side, status: "done", gradeStatus: "done", output: "가".repeat(24000), grade: { expectations: e.expectations.map((text) => ({ text, passed: true, evidence: "가".repeat(4000) })) } }))) };
  const content = JSON.stringify(results);
  assert.ok(Buffer.byteLength(content) > 2 * 1024 * 1024);
  writeFileSync(draftPath(w.app, d.id, `iteration-${d.iteration}`, "results.json"), content);
  assert.equal(draftResults(w.app, d)!.cells.length, 20);
});
test("fake 표식별 답으로 기본 두뇌 하나가 만들기·시험·채점을 끝까지 수행", async () => {
  const w = world();
  brain(w.app, "builder", "fallback", { replies: { "너는 Orbit 스킬 만들기": answer(), "너는 근거 채점자다": grade(), "사용자 요청을 받은 AI 도우미": "answer" } });
  assert.equal((await buildTurn(w.app, w.draft.id, "새 스킬", w.actor)).status, "done");
  const r = await testDraft(w.app, w.draft.id, w.actor);
  assert.equal(r.cells.length, 4); r.cells.forEach((c) => assert.equal(c.gradeStatus, "done"));
});
test("제안한 대화도 고치면 open의 새 반복 → 별도 새 판 제안, 원래 꾸러미는 불변", async () => {
  const w = await built();
  const first = proposeDraft(w.app, w.draft.id, w.actor);
  assert.match(first.approval.body, /참고 — 이 판은 아직 시험하지 않았습니다/); assert.doesNotMatch(first.approval.body, /채점 못 함 0칸/);
  const firstHash = first.skill.proposalHash;
  brain(w.app, "builder", answer({ draft: { files: [{ path: "SKILL.md", content: SKILL + "2. 다시 확인\n" }] } }));
  assert.equal((await buildTurn(w.app, w.draft.id, "제안 뒤에도 고쳐 주세요", w.actor)).status, "done");
  const d = getDraft(w.app, w.draft.id);
  assert.equal(d.iteration, 1); assert.equal(d.status, "open");
  const next = proposeDraft(w.app, d.id, w.actor);
  assert.equal(next.skill.version, 2); assert.notEqual(next.approval.id, first.approval.id);
  assert.equal(getSkill(w.app, first.skill.id).proposalHash, firstHash);
  assert.equal(listSkills(w.app, { status: "active" }).length, 0);
});

test("reject: ORB133-fix1 24,025자 결과의 끝 위반을 잘라 채점·통과로 세지 않는다", async () => {
  const w = await built();
  const output = "answer" + " ".repeat(24000 - 6) + "\nVIOLATION" + "!".repeat(15);
  assert.equal(output.length, 24025);
  brain(w.app, "long-tester", "answer");
  replyOverrides.set("long-tester", () => output);
  try {
    const from = seen.length;
    const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "long-tester", gradeBrain: "grader" });
    assert.equal(seen.slice(from).filter((c) => c.brain === "grader").length, 0, "잘린 결과를 채점 두뇌에 보냈다");
    for (const c of results.cells) {
      assert.equal(c.status, "done"); assert.equal(c.output!.length, 24000);
      assert.equal(c.outputTruncated, true); assert.equal(c.gradeStatus, "held");
      assert.match(c.gradeReason!, /잘림/); assert.equal(c.gradeRunId, undefined); assert.equal(c.grade, undefined);
    }
    for (const s of [comparison(results).withSkill, comparison(results).baseline]) {
      assert.equal(s.total, 0); assert.equal(s.passRate, null); assert.equal(s.ungraded, 2); assert.equal(s.truncated, 2);
    }
    assert.equal(draftResults(w.app, w.draft)!.cells[0]!.outputTruncated, true, "파일 원본에서 잘림 표시가 사라졌다");
    replyOverrides.set("long-tester", (prompt) => prompt.includes("첫 시험") ? output : "answer content");
    const mixed = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "long-tester", gradeBrain: "grader" });
    for (const s of [comparison(mixed).withSkill, comparison(mixed).baseline]) {
      assert.equal(s.total, 1); assert.equal(s.passed, 1); assert.equal(s.ungraded, 1); assert.equal(s.truncated, 1);
    }
    replyOverrides.set("long-tester", () => output.slice(0, 24000));
    const boundary = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "long-tester", gradeBrain: "grader" });
    boundary.cells.forEach((c) => { assert.equal(c.outputTruncated, false); assert.equal(c.gradeStatus, "done"); });
    assert.equal(comparison(boundary).withSkill.total, 2); assert.equal(comparison(boundary).withSkill.truncated, 0);
  } finally { replyOverrides.delete("long-tester"); }
});
test("reject: ORB133-fix1 사람이 적은 고유 expected_output을 채점 자료에서 빼지 않는다", async () => {
  const w = await built();
  const expected_output = "REFERENCE_ANSWER_FIX1_20261027";
  editEvals(w.app, w.draft.id, [{ ...cases[0], expected_output }]);
  const from = seen.length;
  const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  const calls = seen.slice(from), graders = calls.filter((c) => c.brain === "grader");
  assert.equal(graders.length, 2);
  for (const c of graders) {
    assert.ok(c.prompt.includes(`"expected_output":"${expected_output}"`), "채점 자료에 기대 결과가 없다");
    assert.match(c.prompt, /기대 결과.*참고 정답/); assert.match(c.prompt, /근거는 여전히 결과 글에서 인용/);
  }
  calls.filter((c) => c.brain === "tester").forEach((c) => assert.ok(!c.prompt.includes(expected_output), "참고 정답이 시험 두뇌에 들어갔다"));
  results.cells.forEach((c) => { assert.equal(c.gradeStatus, "done"); assert.equal(c.grade!.expectations[0]!.evidence, "answer"); });
});
test("reject: ORB133-fix1 공백·한 글자·기호뿐인 근거는 통과·실패 모두 거절한다", async () => {
  const output = "answer   content\t \n\u2002\u00a0a.!";
  for (const passed of [true, false]) for (const evidence of ["   ", "\t \n", "\u2002\u00a0", "a", "!", "a."]) {
    assert.throws(() => parseGrade(grade({ passed, evidence }), cases[0]!, output, {}), `근거 ${JSON.stringify(evidence)} 판정 ${passed}`);
  }
  assert.equal(parseGrade(grade({ evidence: " \n answer \t " }), cases[0]!, "answer content", {}).expectations[0]!.evidence, "answer");
  assert.equal(parseGrade(grade({ evidence: " 답변 " }), cases[0]!, "정확한 답변", {}).expectations[0]!.evidence, "답변");
  const w = await built();
  brain(w.app, "tester", output); brain(w.app, "grader", grade({ evidence: "   " }));
  const results = await testDraft(w.app, w.draft.id, w.actor, { testBrain: "tester", gradeBrain: "grader" });
  results.cells.forEach((c) => { assert.equal(c.gradeStatus, "failed"); assert.equal(c.grade, undefined); });
  assert.equal(comparison(results).withSkill.passRate, null);
});

// ── ORB-264 — evals.json 모양 거절은 같은 턴에 한 번 다시 묻기 · 멈춘 턴은 '멈춤' · 목록 이름 ──
const wrongEvalsFile = () => answer({ draft: { files: [...files, { path: "evals/evals.json", content: JSON.stringify({ evals: cases }) }] }, evals: undefined });
const buildRuns = (app: App) => listRuns(app).filter((r) => r.kind === "skill-build");
test("ORB-264 지시문은 files 의 evals/evals.json 모양({skill_name, evals})을 알려 준다", () => {
  assert.match(BUILD_INSTRUCTIONS, /evals\/evals\.json/);
  assert.match(BUILD_INSTRUCTIONS, /"skill_name":"<SKILL\.md 의 name>","evals":\[\.\.\.\]/);
});
test("ORB-264 evals.json 모양이 틀린 첫 답은 같은 턴에 한 번 다시 물어 새 반복을 만든다", async () => {
  const w = await built();
  const before = buildRuns(w.app).length;
  let calls = 0;
  replyOverrides.set("builder", () => ++calls === 1 ? wrongEvalsFile() : answer());
  try {
    const r = await buildTurn(w.app, w.draft.id, undefined, w.actor, true);
    assert.equal(r.status, "done", r.reason ?? "");
    assert.equal(calls, 2);
    assert.equal(getDraft(w.app, w.draft.id).iteration, 1, "새 반복이 생긴다");
    const runs = buildRuns(w.app).slice(0, buildRuns(w.app).length - before);
    assert.deepEqual(runs.map((x) => x.status).sort(), ["failed", "succeeded"]);
    const retry = seen.at(-1)!.prompt;
    assert.ok(retry.includes(RETRY_INSTRUCTIONS) && retry.includes("[자료] 받지 않은 이유") && retry.includes("skill_name·evals 모양이 틀리다"));
    assert.equal(draftChat(w.app, w.draft).at(-1)!.rejected, undefined);
  } finally { replyOverrides.delete("builder"); }
});
test("ORB-264 reject: 두 번 다 틀리면 해요체 다음 길 · 세 번째는 묻지 않음 · 초안 그대로", async () => {
  const w = await built();
  const before = { runs: buildRuns(w.app).length, hash: draftPackage(w.app, w.draft)!.hash };
  replyOverrides.set("builder", () => wrongEvalsFile());
  try {
    const r = await buildTurn(w.app, w.draft.id, "고쳐 주세요", w.actor);
    assert.equal(r.status, "failed");
    assert.equal(buildRuns(w.app).length - before.runs, 2, "자동 재요청은 한 번만");
    const last = draftChat(w.app, w.draft).at(-1)!;
    assert.equal(last.rejected, true);
    assert.equal(last.text, "두뇌 답 모양이 맞지 않아 받지 않았어요 — 한 번 더 눌러 주세요(걸린 규칙은 실행 기록에 있어요)");
    assert.equal(r.reason, last.text);
    assert.match(getRun(w.app, r.runId).error ?? "", /evals\/evals\.json: skill_name·evals 모양이 틀리다/, "걸린 규칙은 실행 기록에");
    assert.equal(getDraft(w.app, w.draft.id).iteration, 0);
    assert.equal(draftPackage(w.app, w.draft)!.hash, before.hash);
  } finally { replyOverrides.delete("builder"); }
});
test("ORB-264 reject: 다시 묻기도 입장(모두 멈춤·예산)을 다시 본다 — 막히면 두뇌를 부르지 않는다", async () => {
  const w = await built();
  const start = seen.length;
  replyOverrides.set("builder", () => { setEstop(w.app, { on: true, by: w.actor }); return wrongEvalsFile(); });
  try {
    const r = await buildTurn(w.app, w.draft.id, "고쳐 주세요", w.actor);
    assert.equal(r.status, "held");
    assert.equal(seen.length - start, 1, "모두 멈춤이 켜진 뒤로는 두뇌를 다시 부르지 않는다");
    assert.equal(getDraft(w.app, w.draft.id).iteration, 0);
  } finally { replyOverrides.delete("builder"); setEstop(w.app, { on: false, by: w.actor }); }
});
test("ORB-264 멈춘 턴은 '답 거절' 이 아니라 '멈춤' — 다시 묻지 않는다", async () => {
  const w = await built();
  brain(w.app, "builder", answer(), { scenario: "slow", delayMs: 1000 });
  const start = seen.length;
  const turn = buildTurn(w.app, w.draft.id, "보내자마자 멈춤", w.actor);
  await new Promise((r) => setTimeout(r, 100));
  await stopDraft(w.app, w.draft.id);
  const r = await turn;
  assert.equal(r.status, "cancelled");
  assert.equal(r.reason, "멈췄어요");
  const chat = draftChat(w.app, w.draft);
  assert.equal(chat.at(-2)!.text, "보내자마자 멈춤", "보낸 글은 기록에 남는다");
  assert.deepEqual({ text: chat.at(-1)!.text, stopped: chat.at(-1)!.stopped, rejected: chat.at(-1)!.rejected }, { text: "멈췄어요", stopped: true, rejected: undefined });
  assert.equal(seen.length - start, 1);
});
test("ORB-264 '만드는 중' 이름: 말 전 없음 → 첫 말 앞 30자 → 초안의 스킬 이름", async () => {
  const w = world();
  assert.equal(draftTitle(w.app, w.draft), null);
  const question = { text: "범위는?", options: [{ label: "한 프로젝트", description: "좁게" }, { label: "전체", description: "모두" }], recommended: 0 };
  brain(w.app, "builder", JSON.stringify({ reply: "먼저 정해요", question }));
  const long = "주간 보고서를 매주 같은 꼴로 정리해 주는 스킬이 필요해요 — 진행·위험·다음 할 일";
  await buildTurn(w.app, w.draft.id, `  ${long}\n둘째 줄`, w.actor);
  assert.equal(draftTitle(w.app, getDraft(w.app, w.draft.id)), `${[...long].slice(0, 30).join("")}…`);
  brain(w.app, "builder", answer());
  await buildTurn(w.app, w.draft.id, "한 프로젝트", w.actor);
  assert.equal(draftTitle(w.app, getDraft(w.app, w.draft.id)), "draft-skill");
});
test("ORB-264 '만드는 중' 이름은 비밀을 가린다", async () => {
  const secret = "sk-draft-secret-01234567890123456789";
  const w = world({ env: { OPENAI_API_KEY: secret } });
  // 사람 말의 비밀은 보내기에서 거절되지만, 파일에 남은 옛 줄도 읽을 때 가린다.
  writeFileSync(draftPath(w.app, w.draft.id, "chat.jsonl"), `${JSON.stringify({ role: "human", text: `${secret} 키`, at: "2026-11-15T00:00:00.000Z" })}\n`);
  const title = draftTitle(w.app, getDraft(w.app, w.draft.id));
  assert.ok(title !== null && !title.includes(secret), String(title));
  // 공백 든 비밀 — 공백을 접어 비밀이 다시 생겨도 가린다.
  const spaced = world({ env: { SERVICE_PASSWORD: "alpha bravo" } });
  writeFileSync(draftPath(spaced.app, spaced.draft.id, "chat.jsonl"), `${JSON.stringify({ role: "human", text: "alpha  bravo 써요", at: "2026-11-15T00:00:00.000Z" })}\n`);
  const t2 = draftTitle(spaced.app, getDraft(spaced.app, spaced.draft.id));
  assert.ok(t2 !== null && !t2.includes("alpha bravo"), String(t2));
});
