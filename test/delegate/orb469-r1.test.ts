// #469~#473 리뷰 1차(Codex BLOCK) 위임 쪽 회귀 - (3) 착수 카드 적용 뒤 앞 이슈가 다시 열려도 적용된 승인이 대기열에서 사라지지 않는다,
// (6) "앞 이슈에서 바뀐 것" 블록의 저장소 이름은 커밋 범위 · 바뀐 파일을 가져온 run 의 실제 저장소다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { all, one } from "../../src/core/db.ts";
import { registerExternalHead } from "../../src/core/hooks.ts";
import { PREREQ_WAIT, delegationDone, priorWorkOf, proposeDelegateStart, promptFor, startQueued } from "../../src/delegate/index.ts";
import { addRepo, createProject, getProject } from "../../src/org/projects.ts";
import { listRuns, startRun } from "../../src/org/runs.ts";
import { createWork, getWork, transitionWork, updateWork } from "../../src/org/work.ts";
import { readFileSync } from "node:fs";
import { git } from "../../src/runner/git.ts";
import { commit, initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { type World, cleanup, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

/** 시작 직전(바깥 변경 확인 때) 한 번 부를 일 - 시작 덩어리 안 기다림 HOLD 를 만들려고 쓴다. 이 파일에서만 등록한다(바깥 변경 판별은 없다고 답한다). */
const beforeTx: { once: (() => void) | null } = { once: null };
registerExternalHead(async () => {
  const f = beforeTx.once;
  beforeTx.once = null;
  f?.();
  return null;
});

const setStatus = (w: World, id: string, status: string) => w.app.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, id);
type Row = { claimed_at: string | null; result: string | null; started_run_id: string | null };
const rowOf = (w: World, id: string): Row => ({ ...one<Row>(w.app.db, "SELECT claimed_at, result, started_run_id FROM delegate_queue WHERE approval_id = ?", id)! });
const waits = (w: World, id: string): number => all(w.app.db, "SELECT 1 FROM audit WHERE action = 'delegate.queue.wait' AND subject = ?", id).length;

/** 앞 이슈(끝남) → 뒤 이슈 착수 카드를 내고 owner 가 승인을 접수·적용한다. */
function appliedAfter(w: World): { a: string; c: string; card: Approval } {
  const a = createWork(w.app, { projectId: w.project.id, title: "앞 일" }, "test");
  const c = createWork(w.app, { projectId: w.project.id, title: "뒤 일", dependsOn: [a.id] }, `person:${w.owner.id}`);
  setStatus(w, a.id, "done");
  const card = proposeDelegateStart(w.app, { workItemId: c.id, actor: "test" }).approval!;
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.equal(applyApproval(w.app, card.id, "test").status, "applied");
  return { a: a.id, c: c.id, card };
}

async function settle(ids: readonly string[]): Promise<void> {
  for (const id of ids) await delegationDone(id);
}

test("(3) 적용 뒤 앞 이슈가 다시 열리면 대기열 줄을 소진하지 않고 남긴다 - 감사 · 알림은 한 번, 앞 이슈가 끝나면 다음 틱에 시작", async () => {
  const w = world();
  const { a, c, card } = appliedAfter(w);
  transitionWork(w.app, a, "todo", "test"); // 끝 → 할 일(다시 열림). 뒤 이슈 version 은 그대로라 카드는 낡지 않았다
  const first = await startQueued(w.app);
  assert.deepEqual([first.started, first.skipped, first.waiting], [[], [], [card.id]], "기다림을 시작 · 건너뜀으로 처리했다");
  assert.deepEqual(rowOf(w, card.id), { claimed_at: null, result: PREREQ_WAIT, started_run_id: null }, "적용된 승인이 대기열에서 소진됐다");
  assert.equal(getApproval(w.app, card.id).status, "applied", "카드 효력(적용)이 바뀌었다");
  assert.equal(listRuns(w.app, { projectId: w.project.id }).filter((r) => r.workItemId === c).length, 0, "기다리는데 run 이 생겼다");
  assert.equal(waits(w, card.id), 1);
  const second = await startQueued(w.app);
  assert.deepEqual(second.waiting, [card.id]);
  assert.equal(waits(w, card.id), 1, "틱마다 감사가 늘었다");
  setStatus(w, a, "done");
  // 집은 순간에는 기다림 표지가 지워져 있어야 한다 - 시작 중에 멈추면 recoverStaleClaims(result 가 빈 집은 줄)가 되살린다
  let during: Row | null = null;
  beforeTx.once = () => { during = rowOf(w, card.id); };
  const third = await startQueued(w.app);
  assert.notEqual(during, null, "시험 전제: 시작 중의 줄을 보지 못했다");
  assert.notEqual(during!.claimed_at, null);
  assert.equal(during!.result, null, "집은 줄에 기다림 표지가 남아 멈추면 되살릴 수 없다");
  assert.equal(third.started.length, 1, `앞 이슈가 끝났는데 시작하지 않았다: ${JSON.stringify(third)}`);
  await settle(third.started);
  assert.equal(rowOf(w, card.id).started_run_id, third.started[0]);
  assert.equal(listRuns(w.app, { projectId: w.project.id }).find((r) => r.id === third.started[0])?.refs.approvalId, card.id);
});

test("(3) 기다리는 줄이 20개를 넘어도 앞 이슈가 끝난 줄은 밀리지 않고 다음 틱에 시작한다(#471 리뷰 2차)", async () => {
  const w = world();
  const { a, card } = appliedAfter(w);
  transitionWork(w.app, a, "todo", "test");
  assert.deepEqual((await startQueued(w.app)).waiting, [card.id], "시험 전제: 줄이 기다림 표지를 받지 않았다");
  // 아직 열린 앞 이슈를 기다리는 줄 21개 - 모두 이 줄보다 먼저 들어왔다
  const open = createWork(w.app, { projectId: w.project.id, title: "아직 안 끝난 앞 일" }, "test");
  for (let i = 0; i < 21; i++) {
    const c = createWork(w.app, { projectId: w.project.id, title: `기다리는 일 ${i}`, dependsOn: [open.id] }, "test");
    w.app.db.prepare("INSERT INTO delegate_queue (approval_id, work_item_id, agent_id, at, result) VALUES (?, ?, ?, ?, ?)")
      .run(`appr-t-wait-${String(i).padStart(2, "0")}`, c.id, w.agent.id, `2000-01-01T00:00:${String(i).padStart(2, "0")}.000Z`, PREREQ_WAIT);
  }
  setStatus(w, a, "done");
  const out = await startQueued(w.app);
  assert.equal(out.started.length, 1, `앞 이슈가 끝난 줄이 기다리는 줄 뒤로 밀렸다: ${JSON.stringify(out)}`);
  await settle(out.started);
  assert.equal(rowOf(w, card.id).started_run_id, out.started[0]);
});

test("(3) 도는 run 이 있는 프로젝트의 줄이 20개를 넘어도 다른 프로젝트의 착수 카드는 이번 틱에 시작한다(#471 리뷰 3차)", async () => {
  const w = world();
  const { card } = appliedAfter(w);
  // 다른 프로젝트 - run 이 하나 돌고 있고, 이 카드보다 먼저 들어온 새 줄 21개
  const other = createProject(w.app, { name: "다른 프로젝트" }, "test");
  startRun(w.app, { kind: "delegate", projectId: other.id });
  for (let i = 0; i < 21; i++) {
    const c = createWork(w.app, { projectId: other.id, title: `바쁜 프로젝트 일 ${i}` }, "test");
    w.app.db.prepare("INSERT INTO delegate_queue (approval_id, work_item_id, agent_id, at) VALUES (?, ?, ?, ?)")
      .run(`appr-t-busy-${String(i).padStart(2, "0")}`, c.id, w.agent.id, `2000-01-01T00:00:${String(i).padStart(2, "0")}.000Z`);
  }
  const out = await startQueued(w.app);
  assert.equal(out.started.length, 1, `다른 프로젝트의 줄 때문에 착수가 밀렸다: ${JSON.stringify({ started: out.started, waiting: out.waiting.length })}`);
  await settle(out.started);
  assert.equal(rowOf(w, card.id).started_run_id, out.started[0]);
  const status = one<{ status: string }>(w.app.db, "SELECT status FROM runs WHERE id = ?", out.started[0]!)?.status;
  assert.ok(status !== undefined && status !== "held", `착수가 보류됐다: ${status}`);
  assert.equal(all(w.app.db, "SELECT 1 FROM delegate_queue WHERE approval_id LIKE 'appr-t-busy-%' AND claimed_at IS NOT NULL").length, 0, "바쁜 프로젝트의 줄을 집었다");
});

test("(3) 같은 프로젝트의 적용된 착수 카드 둘은 한 틱에 하나만 시작한다 - 프로젝트당 동시 1 run(리뷰 4차)", async () => {
  const w = world();
  const first = appliedAfter(w);
  const second = appliedAfter(w);
  const out = await startQueued(w.app);
  assert.equal(out.started.length, 1, `같은 프로젝트에서 둘이 함께 시작했다: ${JSON.stringify(out.started)}`);
  const left = rowOf(w, first.card.id).started_run_id === out.started[0] ? second.card.id : first.card.id;
  assert.ok(out.waiting.includes(left), "남은 카드가 기다림으로 보이지 않는다");
  await settle(out.started);
});

test("(3) 시작 덩어리 안에서 앞 이슈 기다림으로 멈춰도(확인 뒤 다시 열림) 줄을 남기고 run 을 만들지 않는다", async () => {
  const w = world();
  const { a, c, card } = appliedAfter(w);
  beforeTx.once = () => void setStatus(w, a, "todo");
  const out = await startQueued(w.app);
  assert.equal(beforeTx.once, null, "시험 전제: 시작 덩어리 직전에 앞 이슈를 다시 열지 못했다");
  assert.deepEqual([out.started, out.skipped, out.waiting], [[], [], [card.id]]);
  assert.deepEqual(rowOf(w, card.id), { claimed_at: null, result: PREREQ_WAIT, started_run_id: null });
  assert.equal(listRuns(w.app, { projectId: w.project.id }).filter((r) => r.workItemId === c).length, 0);
  setStatus(w, a, "done");
  const next = await startQueued(w.app);
  assert.equal(next.started.length, 1, JSON.stringify(next));
  await settle(next.started);
});

test("(3) 기다리는 사이 이슈가 바뀌면 카드 최신성 규칙대로 줄을 끝낸다(낡음) - 기다림이 낡은 승인을 살려 두지 않는다", async () => {
  const w = world();
  const { a, c, card } = appliedAfter(w);
  transitionWork(w.app, a, "todo", "test");
  assert.deepEqual((await startQueued(w.app)).waiting, [card.id]);
  updateWork(w.app, c, getWork(w.app, c).version, { title: "뒤 일(고침)" }, "test");
  setStatus(w, a, "done");
  const out = await startQueued(w.app);
  assert.deepEqual(out.started, []);
  assert.equal(out.skipped.length, 1);
  assert.match(out.skipped[0]!.reason, /^낡음: /);
  const row = rowOf(w, card.id);
  assert.notEqual(row.claimed_at, null, "낡은 줄이 다시 집힐 수 있게 남았다");
  assert.match(String(row.result), /^낡음: /);
});

/** 둘째 저장소(이름이 다른 폴더)를 같은 프로젝트에 붙인다. */
function secondRepo(w: World): { root: string; dir: string } {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, { "B.md": "둘째 저장소\n" }));
  const p = addRepo(w.app, { repoDir: dir, projectId: w.project.id, actor: "test" });
  return { root: p.repos.find((r) => r.rootCommit !== w.project.repos[0]!.rootCommit)!.rootCommit, dir };
}

const addRun = (w: World, id: string, workId: string, refs: Record<string, unknown>) =>
  w.app.db.prepare("INSERT INTO runs (id, kind, project_id, work_item_id, status, summary, refs, started_at, cost_status) VALUES (?, 'delegate', ?, ?, 'succeeded', '요약 한 줄', ?, ?, 'none')")
    .run(id, w.project.id, workId, JSON.stringify(refs), new Date().toISOString());

test("(6) 앞 이슈 블록의 저장소는 커밋 범위 · 파일을 가져온 run 의 저장소 - 이슈 칸이 다른 저장소여도, run 의 저장소가 빠졌으면 '모름'", async () => {
  const w = world();
  const first = w.project.repos[0]!.rootCommit;
  const { root: second } = secondRepo(w);
  const repos = getProject(w.app, w.project.id).repos;
  const nameA = repos.find((r) => r.rootCommit === first)!.name;
  const nameB = repos.find((r) => r.rootCommit === second)!.name;
  assert.notEqual(nameA, nameB, "시험 전제: 두 저장소 이름이 달라야 한다");
  // 저장소 A 에 커밋 하나(옆 branch) - run 이 A 에서 일한 결과
  git(w.dir, ["checkout", "-q", "-b", "t-side"]);
  const head = commit(w.dir, { "a-only.ts": "export const a = 1;\n" }, "a side");
  git(w.dir, ["checkout", "-q", "main"]);
  // 이슈 칸은 B 인데 위임은 A 에서 했다(위임 때 저장소를 따로 고름)
  const a = createWork(w.app, { projectId: w.project.id, title: "앞 일", repoRoot: second }, "test");
  const c = createWork(w.app, { projectId: w.project.id, title: "뒤 일", dependsOn: [a.id], repoRoot: second }, "test");
  addRun(w, "run-t-a", a.id, { repoRoot: first, base: w.base, commit: head });
  setStatus(w, a.id, "done");
  const prior = await priorWorkOf(w.app, getWork(w.app, c.id));
  assert.equal(prior.length, 1);
  assert.equal(prior[0]!.repoName, nameA, "다른 저장소의 변경을 이슈 칸 저장소 이름으로 붙였다");
  assert.deepEqual(prior[0]!.files?.names, ["a-only.ts"]);
  const text = promptFor(w.app, getWork(w.app, c.id), w.agent, prior);
  assert.ok(text.includes(`### 앞 일 (저장소 ${nameA})`), text);
  assert.equal(text.includes(`(저장소 ${nameB})`), false);
  // run 의 저장소가 프로젝트에서 빠졌으면 이슈 칸 저장소로 바꿔 대지 않는다
  w.app.db.prepare("UPDATE runs SET refs = ? WHERE id = 'run-t-a'").run(JSON.stringify({ repoRoot: "f".repeat(40), base: w.base, commit: head }));
  const gone = await priorWorkOf(w.app, getWork(w.app, c.id));
  assert.equal(gone[0]!.repoName, "모름");
  assert.equal(gone[0]!.files, null, "모르는 저장소에서 파일 목록을 만들었다");
  // run 이 없으면 이슈 칸 저장소
  w.app.db.prepare("DELETE FROM runs WHERE id = 'run-t-a'").run();
  assert.equal((await priorWorkOf(w.app, getWork(w.app, c.id)))[0]!.repoName, nameB);
});

test("(3) 화면의 앞 이슈 대기 표지는 서버 고정 표지와 글자까지 같다", () => {
  const page = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.ok(page.includes(`const PREREQ_WAIT = ${JSON.stringify(PREREQ_WAIT)};`), "화면 표지와 서버 표지가 갈렸다");
});
