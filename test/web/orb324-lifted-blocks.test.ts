// ORB-324 — 풀린 모두 멈춤·예산 멈춤 긴급 알림이 홈 '막힘'에 남던 것, 빈 본문 알림의 종류 원값(heartbeat.estop), 지난 모두 멈춤을 지금 일처럼 말하던 스킬 시험 칸,
// 같은 이유를 두 번 보이던 모두 멈춤 보류 실행 줄, 시각 없이 겹쳐 보이던 진단 건너뜀 줄.
// 막혀야 하는 것: 지금 켜진 모두 멈춤·열린 hard 사건은 그대로 '막힘'(숨기지 않는다), 모르는 종류의 긴급 알림도 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { applyApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { createBudget, updateBudget } from "../../src/budget/budget.ts";
import { run } from "../../src/core/db.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { notify } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { attention } from "../../src/web/attention.ts";
import { ESTOP_BAND_PAST, bandSteps, bandText } from "../../ui/src/lib/clarify.ts";
import { liftSteps, nextSteps } from "../../ui/src/lib/plain.ts";
import { ESTOP_REASON_PAST, ESTOP_RUN_PAST, runLine, runSteps } from "../../ui/src/lib/run-text.ts";
import { TEST_ESTOP_LIFTED, heldReasonView } from "../../ui/src/lib/skill-draft.ts";
import { cleanup, clock, memApp } from "./helpers.ts";
import { att, home, queueLinks, textOf } from "./home-render.ts";

after(cleanup);

const T = new Date("2026-11-16T03:00:00.000Z");
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");

function world() {
  const c = clock(T);
  const app = memApp({ now: c.now });
  const owner = addPerson(app, { name: "주인", role: "owner" }, "t");
  const p = createProject(app, { name: "알파" }, "t");
  const a = createAgent(app, { name: "lead", projectId: p.id }, "t");
  const finish = (): void => {
    const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain: "fake" }).id;
    c.advance(60_000);
    endRun(app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 2, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  };
  const blocked = async () => (await attention(app, owner)).items.filter((i) => i.kind === "blocked");
  return { c, app, owner, p, finish, blocked };
}

test("ORB-324 ① 모두 멈춤: 켜면 '막힘' 한 줄(빈 이유는 쉬운 말) · 끄면 사라짐 · 다시 켜면 지금 것 한 줄만(지난 알림을 쌓아 세지 않는다)", async () => {
  const w = world();
  setEstop(w.app, { on: true, by: "person:t" }); // 이유를 비운 채
  let b = (await w.blocked()).filter((i) => i.title.startsWith("모두 멈춤"));
  assert.equal(b.length, 1, JSON.stringify(b));
  assert.equal(b[0]?.why, "멈춘 이유는 적지 않았어요 - 하트비트에서 풀 수 있어요");
  assert.doesNotMatch(b[0]?.why ?? "", /heartbeat\.estop/);
  assert.ok(b[0]?.notificationId, "알림에서 온 줄은 알림 id 를 가진다(화면 겹침 판정)");

  setEstop(w.app, { on: false, by: "person:t" });
  b = (await w.blocked()).filter((i) => i.title.startsWith("모두 멈춤"));
  assert.deepEqual(b, [], "풀린 모두 멈춤이 '막힘'에 남았다"); // GUARD:orb324-estop-live 를 되돌리면 여기서 빨개진다
  const a = await attention(w.app, w.owner);
  assert.equal(a.counts.blocked, 0, "머리 수에 풀린 멈춤이 세어졌다");

  w.c.advance(60_000);
  setEstop(w.app, { on: true, by: "person:t", reason: "배포 중" });
  b = (await w.blocked()).filter((i) => i.title.startsWith("모두 멈춤"));
  assert.equal(b.length, 1, "지난 모두 멈춤 알림까지 세었다");
  assert.equal(b[0]?.why, "배포 중");
});

test("ORB-324 ① 예산: hard 사건 알림은 사건이 열린 동안만 '막힘' - 카드 적용·정책 지움·창 넘어가면 빠진다", async () => {
  const w = world();
  const bud = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "t");
  w.finish();
  const budgetBlocks = async () => (await w.blocked()).filter((i) => i.title.includes("예산 한도에 닿아"));
  assert.equal((await budgetBlocks()).length, 1, "열린 hard 사건이 '막힘'에 없다(숨기면 안 된다)");

  const [card] = listApprovals(w.app, { kind: "budget-raise", status: ["open"] });
  assert.ok(card);
  const answered = receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.equal((await budgetBlocks()).length, 1, "접수만으로 '막힘'이 빠졌다 - 적용해야 풀린다");
  applyApproval(w.app, answered.id, "t");
  assert.deepEqual(await budgetBlocks(), [], "카드로 풀린 예산 멈춤이 '막힘'에 남았다"); // GUARD:orb324-hard-open

  assert.ok(bud);
});

test("ORB-324 ① 예산: 정책을 지우면 그 멈춤 알림이 '막힘'에서 빠지고, 창이 넘어가면 지난 창의 넘음 알림도 빠진다", async () => {
  const w = world();
  const b2 = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "t");
  w.finish();
  const budgetBlocks = async () => (await w.blocked()).filter((i) => i.title.includes("예산 한도에 닿아"));
  assert.equal((await budgetBlocks()).length, 1);
  // hard 사건이 열린 정책은 deleteBudget 이 거절한다(사건을 닫고 지우면 사건 쪽 판정으로도 빠진다) — 여기서는 정책 줄이 없어진 상태만 흉내 내 '정책 없음' 판정을 따로 잰다
  run(w.app.db, "DELETE FROM budgets WHERE id = ?", b2.id);
  assert.deepEqual(await budgetBlocks(), [], "지운 정책의 멈춤이 '막힘'에 남았다"); // GUARD:orb324-budget-gone

  const w2 = world();
  createBudget(w2.app, { scope: "global", metric: "runs", window: "day", limit: 1, hardStop: false }, "t");
  w2.finish();
  const over = async () => (await attention(w2.app, w2.owner)).items.filter((i) => i.title.includes("예산 한도를 넘었어요"));
  assert.equal((await over()).length, 1, "알림만 정책의 넘음 알림이 없다");
  w2.c.advance(24 * 3600 * 1000);
  assert.deepEqual(await over(), [], "지난 창의 넘음 알림이 남았다");
});

test("ORB-324 ① 모르는 종류의 긴급 알림·본문 빈 알림은 그대로 '막힘'(숨기지 않는다) - 이유 줄은 종류 원값 대신 쉬운 말", async () => {
  const w = world();
  notify(w.app, { kind: "observe.cleanup", severity: "urgent", title: "모니터링 인증 임시 파일을 지우지 못했어요", body: "" });
  const b = await w.blocked();
  assert.equal(b.length, 1);
  assert.equal(b[0]?.why, "자세한 설명이 없어요 - 눌러서 보세요");
  assert.doesNotMatch(b[0]?.why ?? "", /observe\.cleanup/);
});

test("ORB-324 ① 홈 피드: 알림 칸과 겹친 '내 차례' 줄은 알림 id 로 뺀다(빈 본문 이유를 서버가 채워도 겹치지 않게)", () => {
  const href = "#/agents/alert-target";
  const note = { id: "same-note", kind: "observe.cleanup", severity: "urgent", ref: href, title: "표시할 알림", body: "", at: new Date().toISOString(), readAt: null };
  const items = [
    { ...att("blocked", href, "중복되는 알림"), notificationId: note.id, why: "서버가 채운 이유" },
    { ...att("blocked", href, "같은 주소의 별도 알림"), notificationId: "other-note" },
  ];
  const page = home({ dir: { attention: { items, summary: { running: 0 } } }, notes: [note] });
  const queue = page.filter((n) => n.type === "span" && n.props.className === "d-title");
  assert.deepEqual(queue.map(textOf), ["같은 주소의 별도 알림"]);
  assert.deepEqual(queueLinks(page).map((n) => n.props.href), [href]);
  const news = page.filter((n) => n.type === "ListRow" && n.props.href === href);
  assert.deepEqual(news.map((n) => n.props.title), ["표시할 알림"]);
  assert.doesNotMatch(textOf(news[0]!.props.meta), /observe\.cleanup/);
});

test("ORB-324 ③ 스킬 시험 칸: 모두 멈춤으로 막힌 지난 시험이 지금 풀렸으면 지난 일로 말하고 '풀러 가기'를 없앤다 - 지금 켜져 있거나 모르면 예전처럼", () => {
  const reason = "ESTOP: 모두 멈춤(ESTOP) 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)";
  const lifted = heldReasonView(reason, false);
  assert.equal(lifted.text, TEST_ESTOP_LIFTED);
  assert.doesNotMatch(lifted.text, /중이에요/);
  assert.equal(lifted.steps, false);
  const on = heldReasonView(reason, true);
  assert.match(on.text, /모두 멈춤\(ESTOP\) 중이에요/);
  assert.equal(on.steps, true);
  assert.equal(heldReasonView(reason, undefined).steps, true, "옛 서버(모름)인데 지난 일로 말했다");
  // 다른 이유는 지금 상태와 상관없이 그대로
  assert.equal(heldReasonView("BUDGET_HARD: 예산 한도에 닿았어요", false).steps, true);
  // 화면 배선: 서버가 지금 모두 멈춤을 보내고 칸이 그것을 쓴다
  assert.match(src("web/api/skills.ts"), /estop: estopState\(app\.home\)\.on/);
  const page = ui("pages/skill-draft.tsx");
  assert.match(page, /heldReasonView\(reason, estop, canLift\)/);
  assert.match(page, /<HoldReason reason=\{shared\} estop=\{detail\.estop\} \/>/);
});

test("ORB-324 ④ 모두 멈춤으로 보류된 실행 줄: 결과 문장과 서버 이유가 같은 말이면 한 번만(표지도 하나)", () => {
  const r = { kind: "skill-test", status: "held", outcome: "ESTOP", summary: "", error: "ESTOP: 모두 멈춤(ESTOP) 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)" };
  const l = runLine(r);
  assert.match(l.text, /모두 멈춤 중이라 시작하지 않았어요/); // 표지 옆 문장에 '(ESTOP)' 원어는 빼고(ORB-327)
  assert.equal(l.reason, null, `같은 이유를 두 번 보였다: ${l.reason}`); // GUARD:orb324-estop-once
  assert.equal(l.reasonCode, null);
  assert.equal(l.code, "ESTOP");
  // 다른 코드의 자세한 이유(예산 수치)는 그대로 둔다
  const budget = runLine({ kind: "skill-test", status: "held", outcome: "BUDGET_HARD", summary: "", error: "BUDGET_HARD: 사용 3회 / 한도 2회" });
  assert.equal(budget.reason, "사용 3회 / 한도 2회");
});

test("ORB-324 ⑤ 진단 줄: 서로 다른 때의 같은 문장 건너뜀을 시각으로 가른다 - 서버는 id 의 시각을, 화면은 그 시각을 보인다", async () => {
  const { diagnoses } = await import("../../src/observe/operations.ts");
  const { ensureObserve } = await import("../../src/observe/store.ts");
  const w = world();
  ensureObserve(w.app);
  const t1 = new Date("2026-11-15T19:00:00.000Z"), t2 = new Date("2026-11-15T21:30:00.000Z");
  const data = JSON.stringify({ rounds: [], summary: "ESTOP: 모두 멈춤 중이에요" });
  run(w.app.db, "INSERT INTO observe_diagnostics VALUES (?, ?, ?, ?, ?, ?)", `diag-${t1.getTime().toString(36)}-0a1b2c3d`, "work-1", "src-1", null, "skipped", data);
  run(w.app.db, "INSERT INTO observe_diagnostics VALUES (?, ?, ?, ?, ?, ?)", `diag-${t2.getTime().toString(36)}-0a1b2c3e`, "work-1", "src-1", null, "skipped", data);
  run(w.app.db, "INSERT INTO observe_diagnostics VALUES (?, ?, ?, ?, ?, ?)", "diag-old-shape", "work-1", "src-1", null, "skipped", data);
  const ds = diagnoses(w.app, "work-1");
  assert.deepEqual(ds.map((d) => d.at), [null, t2.toISOString(), t1.toISOString()]);
  assert.match(ui("pages/observe.tsx"), /\{x\.at && <When iso=\{x\.at\}/);
});

test("ORB-324 Codex r1 ① 풀린 알림이 조회 상한을 먼저 차지해 살아 있는 긴급 알림을 밀어내지 않는다 - 켰다 끈 모두 멈춤 60번 뒤에도 보인다", async () => {
  const w = world();
  notify(w.app, { kind: "observe.cleanup", severity: "urgent", title: "모니터링 인증 임시 파일을 지우지 못했어요", body: "확인하세요" });
  for (let i = 0; i < 60; i++) {
    w.c.advance(1000);
    setEstop(w.app, { on: true, by: "person:t" });
    setEstop(w.app, { on: false, by: "person:t" });
  }
  const b = await w.blocked();
  assert.deepEqual(b.map((i) => i.title), ["모니터링 인증 임시 파일을 지우지 못했어요"], "살아 있는 긴급 알림이 풀린 알림에 밀려 사라졌다"); // GUARD:orb324-live-before-limit
});

test("ORB-324 Codex r1 ② 알림만 정책의 넘음 알림은 같은 창에서 한도를 풀거나(무제한) 사용량 위로 올리면 빠진다", async () => {
  for (const patch of [{ unlimited: true }, { limit: 5 }] as const) {
    const w = world();
    const b = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1, hardStop: false }, "t");
    w.finish();
    const over = async () => (await attention(w.app, w.owner)).items.filter((i) => i.title.includes("예산 한도를 넘었어요"));
    assert.equal((await over()).length, 1);
    updateBudget(w.app, b.id, b.version, patch, "t");
    assert.deepEqual(await over(), [], `${JSON.stringify(patch)} 뒤에도 넘음 알림이 지금 할 일로 남았다`); // GUARD:orb324-over-now
  }
});

test("ORB-324 Codex r2 경고(soft) 알림도 같은 창에서 무제한으로 풀거나 경고 기준 위로 한도를 올리면 빠진다", async () => {
  for (const patch of [{ unlimited: true }, { limit: 10 }] as const) {
    const w = world();
    const b = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 2, softPct: 50 }, "t");
    w.finish();
    const soft = async () => (await attention(w.app, w.owner)).items.filter((i) => i.title.includes("% 를 썼어요"));
    assert.equal((await soft()).length, 1, "경고 알림이 없다");
    updateBudget(w.app, b.id, b.version, patch, "t");
    assert.deepEqual(await soft(), [], `${JSON.stringify(patch)} 뒤에도 경고 알림이 지금 할 일로 남았다`); // GUARD:orb324-soft-now
  }
});

test("ORB-324 댓글 1 지금 모두 멈춤을 /api/attention 요약에 싣는다 - 화면이 지난 멈춤을 지금 일처럼 말하지 않게", async () => {
  const w = world();
  assert.equal((await attention(w.app, w.owner)).summary.estop, false);
  setEstop(w.app, { on: true, by: "person:t" });
  assert.equal((await attention(w.app, w.owner)).summary.estop, true);
  setEstop(w.app, { on: false, by: "person:t" });
  assert.equal((await attention(w.app, w.owner)).summary.estop, false);
});

test("ORB-324 댓글 1 풀린 모두 멈춤: 대화 띠·실행 줄은 그때 일로 말하고 '풀기' 길이 없다 · 풀 수 없는 사람(owner 아님)에겐 켜져 있어도 길이 없다", () => {
  const owner = { now: true, canLift: true }, lifted = { now: false, canLift: true }, viewer = { now: true, canLift: false };
  const esSteps = nextSteps("ESTOP");
  assert.equal(liftSteps(esSteps, owner).length, 1);
  assert.deepEqual(liftSteps(esSteps, lifted), [], "풀린 멈춤에 '풀기' 길"); // GUARD:orb324-lift-steps
  assert.deepEqual(liftSteps(esSteps, viewer), [], "풀 수 없는 사람에게 '풀기' 길");
  assert.equal(liftSteps(esSteps, undefined).length, 1, "맥락 모름(옛 서버)인데 길을 지웠다");
  assert.equal(liftSteps(nextSteps("BUDGET_HARD"), viewer).length, 1, "모두 멈춤이 아닌 길까지 지웠다");

  // 되묻기 띠
  const held = { held: true, code: "ESTOP", text: "모두 멈춤(ESTOP)이 켜져 있어 멈췄어요 - 끈 뒤 다시 보내 주세요" };
  assert.equal(bandText(held, false), ESTOP_BAND_PAST); // GUARD:orb324-band-past
  assert.doesNotMatch(ESTOP_BAND_PAST, /끈 뒤/);
  assert.equal(bandText(held, true), held.text);
  assert.equal(bandText(held, undefined), held.text);
  assert.deepEqual(bandSteps(held, lifted), []);
  assert.equal(bandSteps(held, owner).length, 1);

  // 실행 줄
  const r = { kind: "manual", status: "held", outcome: "ESTOP", summary: "", error: "되묻기 대화가 모두 멈춤(ESTOP)으로 멈췄어요", refs: { clarify: {} } };
  const past = runLine(r, false);
  assert.equal(past.text, ESTOP_RUN_PAST); // GUARD:orb324-run-past
  assert.equal(past.reason, null);
  assert.doesNotMatch(runLine(r, true).text, /그때/);
  assert.deepEqual(runSteps(r, past, lifted), []);
  assert.equal(runSteps(r, runLine(r, true), owner).length, 1);
  assert.deepEqual(runSteps(r, runLine(r, true), viewer), []);
  // 맡기기 입장 거절(Codex d1): 결과 'admission:ESTOP' · 이유는 코드 없는 문장 — 요약은 그대로, 이유만 그때 일로
  const adm = { kind: "delegate", status: "held", outcome: "admission:ESTOP", summary: "사전 검사에서 막혔어요 - 이슈는 할 일로 남아요", error: "모두 멈춤(ESTOP) 중이에요 - 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않아요", refs: {} };
  const admPast = runLine(adm, false);
  assert.equal(admPast.text, "시작 전 확인에서 멈췄어요. 이슈는 할 일로 남아요.");
  assert.equal(admPast.reason, ESTOP_REASON_PAST);
  assert.doesNotMatch(runLine(adm, true).reason ?? "", /그때/);
  // 후보를 만든 뒤 검사 직전 멈춤(Codex d1): '후보 브랜치는 남아 있어요' 요약을 지우지 않는다
  const cand = { kind: "delegate", status: "held", outcome: "admission:ESTOP", summary: "검사 직전 사전 검사(모두 멈춤·무인 실행 조건 등)에 막혀 후보를 검사하지 않았어요 - 후보 브랜치는 남아 있어요", error: "ESTOP: 모두 멈춤(ESTOP) 중이에요 - 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않아요", refs: {} };
  const candPast = runLine(cand, false);
  assert.match(candPast.text, /변경을 담은 branch는 남아 있어요/);
  assert.equal(candPast.reason, ESTOP_REASON_PAST);
  assert.equal(candPast.reasonCode, null);

  // 화면 배선 — 대화 칸·실행 목록·홈 피드가 같은 맥락(usePermit().estop)을 쓴다
  assert.match(src("web/attention.ts"), /estop: estopState\(app\.home\)\.on \}/);
  assert.match(ui("hooks/use-permit.ts"), /estop: \{ now: dir\.attention\?\.summary\.estop, canLift: whyNot\("owner", person, dir\.myRoles\) === null \}/);
  const chat = ui("components/clarify-chat.tsx");
  assert.match(chat, /\{bandText\(last, estop\?\.now\)\}/);
  assert.match(chat, /bandSteps\(last, estop\)/);
  assert.match(chat, /bandText\(c, estop\?\.now\)/);
  for (const f of ["components/work-chat.tsx", "components/agent-builder.tsx", "pages/work.tsx"]) assert.match(ui(f), /<ClarifyChat[\s\S]{0,80}estop=\{(permit\.)?estop\}/, f);
  const runs = ui("pages/runs.tsx");
  assert.match(runs, /runLine\(r, estop\?\.now\)/);
  assert.match(runs, /runSteps\(r, line, estop\)/);
  assert.equal((runs.match(/<RunRows [^\n]*estop=\{estop\} \/>/g) ?? []).length, 2);
  assert.match(ui("pages/org.tsx"), /runLine\(r, estop\?\.now\)/);
  assert.match(ui("pages/org.tsx"), /runSteps\(r, line, estop\)/);
  assert.match(ui("pages/org.tsx"), /<AgentRunRows runs=\{runs\} agent=\{a\} \/>/);
  assert.match(ui("pages/projects.tsx"), /<RunRows runs=\{d\.runs\.slice\(0, 5\)\} estop=\{permit\.estop\} \/>/);
  const home = ui("pages/home.tsx");
  assert.match(home, /liftSteps\(nextSteps\(code, projectId\), estop\)/);
  assert.match(home, /buildFeed\(\{ \.\.\.dir, runs: feedRuns\.data\?\.runs \?\? \[\] \}, notes\.data\?\.notifications \?\? \[\], estop\)/);
});

test("ORB-324 댓글 2 스킬 시험 막힘 상자: 길 링크를 보이면 '(하트비트에서 풀 수 있어요)'를 한 번만 · 링크와 표지 사이 간격 · 풀 수 없는 사람에겐 링크 없음", () => {
  const reason = "ESTOP: 모두 멈춤(ESTOP) 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)";
  const owner = heldReasonView(reason, true, true);
  assert.equal(owner.steps, true);
  assert.doesNotMatch(owner.text, /하트비트에서 풀 수 있어요/); // GUARD:orb324-test-estop-once
  const viewer = heldReasonView(reason, true, false);
  assert.equal(viewer.steps, false);
  assert.match(ui("pages/skill-draft.tsx"), /<CodeHint code=\{code\} className="ml-2" \/>/);
});
