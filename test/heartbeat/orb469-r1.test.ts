// #469~#473 리뷰 1차(Codex BLOCK) 하트비트 쪽 회귀 - (5) 일꾼이 준비하는 사이 앞 이슈가 다시 열려 멈춘 것은 막힘(진척 없음)으로 세지 않는다,
// (8) 저장소 기본 브랜치를 바꾸면 그 자리에서 새 브랜치를 확인해 옛 '못 찾음' 표시가 남지 않고, 감시 목록 밖의 일할 브랜치도 감시가 다시 맞춘다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type WorkerLookup } from "../../src/heartbeat/reconcile.ts";
import { workerOf } from "../../src/core/hooks.ts";
import { listWakes, reconcile, streakOf } from "../../src/heartbeat/index.ts";
import { enqueueWake } from "../../src/heartbeat/store.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getProject, setRepoBranch, updateProject } from "../../src/org/projects.ts";
import { createWork } from "../../src/org/work.ts";
import { git } from "../../src/runner/git.ts";
import { cleanup } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

type W = ReturnType<typeof world>;
const setStatus = (w: W, id: string, status: string) => w.app.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, id);

test("(5) 일꾼 준비 중 앞 이슈가 다시 열려 run 없이 멈추면 skipped(waiting_on) - 프로젝트 막힘 수가 늘지 않고, 끝나면 같은 예약을 되살린다", async () => {
  const real = workerOf("delegate");
  assert.notEqual(real, undefined, "통합본에 위임 일꾼이 없다");
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const first = createWork(w.app, { projectId: w.project.id, title: "앞 일" }, "test");
  setStatus(w, first.id, "done");
  const b = createWork(w.app, { projectId: w.project.id, title: "뒤 일", dependsOn: [first.id] }, "test");
  const { wake } = enqueueWake(w.app, { agentId: w.lead.id, projectId: w.project.id, source: "timer", work: "pickup", reason: "이슈 집기: 뒤 일", key: ["pickup", w.project.id, b.id, String(b.version)], target: { workItemId: b.id, workVersion: b.version, pickupVersion: b.version } });
  // 집기 전 확인은 지나고, 일꾼(실제 위임 일꾼)이 준비하는 사이 앞 이슈가 다시 열린다
  let reopened = 0;
  const racing: WorkerLookup = (k) => (k === "delegate" ? async (app, r) => { reopened++; setStatus(w, first.id, "todo"); return real!(app, r); } : undefined);
  await reconcile(w.app, undefined, { workerOf: racing });
  assert.equal(reopened, 1, "시험 전제: 일꾼까지 가지 않았다");
  const held = listWakes(w.app, { projectId: w.project.id }).find((x) => x.id === wake.id);
  assert.deepEqual([held?.status, held?.skipReason], ["skipped", "waiting_on"], "기다림을 일반 보류(done · hold)로 닫았다");
  assert.match(held?.error ?? "", /^먼저 끝나야 할 이슈가 있어요: 앞 일$/);
  assert.equal(streakOf(w.app, w.project.id).strikes, 0, "정상 기다림을 프로젝트 실패 횟수로 셌다");
  setStatus(w, first.id, "done");
  await reconcile(w.app, undefined, { workerOf: (k) => (k === "delegate" ? real : undefined) });
  const again = listWakes(w.app, { projectId: w.project.id }).find((x) => x.id === wake.id);
  assert.deepEqual([again?.status, again?.outcome], ["done", "proposed"], "앞 이슈가 끝났는데 같은 예약을 되살려 집지 않았다");
});

test("(8) 기본 브랜치를 바꾸면 바로 확인 - 못 찾던 A 에서 못 찾는 B 로 바꿔도 B 를 알리고, 있는 브랜치로 바꾸면 틱 없이 표시가 풀린다", () => {
  const w = world({ agent: { brain: "fake" } });
  const notes = () => listNotifications(w.app, { projectId: w.project.id }).filter((n) => /브랜치를 찾지 못했어요/.test(n.title)).map((n) => n.title);
  const flag = () => getProject(w.app, w.project.id).repos[0]!.branchMissing;
  setRepoBranch(w.app, w.project.id, w.root, "nope-a", "test");
  assert.equal(flag(), true, "없는 브랜치로 바꿨는데 '있음'으로 보였다");
  setRepoBranch(w.app, w.project.id, w.root, "nope-b", "test");
  assert.equal(flag(), true);
  assert.ok(notes().some((t) => /nope-b 브랜치를 찾지 못했어요/.test(t)), `B 를 알리지 않았다: ${JSON.stringify(notes())}`);
  // 이미 못 찾음인 같은 브랜치를 다시 저장해도 알림이 쌓이지 않는다(#470 리뷰 2차)
  const before = notes().length;
  setRepoBranch(w.app, w.project.id, w.root, "nope-b", "test");
  setRepoBranch(w.app, w.project.id, w.root, "nope-b", "test");
  assert.equal(notes().length, before, "같은 못 찾음을 저장할 때마다 알림이 쌓였다");
  git(w.dir, ["branch", "develop"]);
  setRepoBranch(w.app, w.project.id, w.root, "develop", "test");
  assert.equal(flag(), false, "있는 브랜치로 바꿨는데 옛 못 찾음 표시가 남았다");
  // 확인하지 못하면(저장소를 못 읽음) 있음으로 보이지 않는다
  w.app.db.prepare("UPDATE project_repos SET path = ? WHERE root_commit = ?").run(`${w.dir}-gone`, w.root);
  setRepoBranch(w.app, w.project.id, w.root, "main", "test");
  assert.equal(flag(), true, "확인하지 못한 브랜치를 '있음'으로 보였다");
});

test("(8) 감시 목록이 비어 일할 브랜치(main)가 감시 밖이어도 감시가 표시를 다시 맞춘다 - 옛 표시가 그대로 남지 않는다", async () => {
  const w = world({ agent: { brain: "fake" } });
  const flag = () => getProject(w.app, w.project.id).repos[0]!.branchMissing;
  updateProject(w.app, w.project.id, { watchBranches: [] }, "test");
  assert.deepEqual(getProject(w.app, w.project.id).watchBranches, [], "시험 전제: 감시 목록을 비우지 못했다");
  w.app.db.prepare("UPDATE project_repos SET branch_missing = 1 WHERE root_commit = ?").run(w.root); // 옛 브랜치에서 남은 표시
  await reconcile(w.app);
  assert.equal(flag(), false, "main 이 있는데 옛 못 찾음 표시가 남았다");
  const notes = () => listNotifications(w.app, { projectId: w.project.id }).filter((n) => /main 브랜치를 찾지 못했어요/.test(n.title));
  assert.equal(notes().length, 0);
  git(w.dir, ["branch", "-m", "main", "trunk"]);
  await reconcile(w.app);
  assert.equal(flag(), true, "감시 밖의 일할 브랜치를 못 찾았는데 표시하지 않았다");
  // 감시가 스스로 찾은 바뀜은 감시가 알린다 - 한 번만(틱마다 늘지 않는다)
  assert.equal(notes().length, 1, "감시가 못 찾음으로 바뀐 것을 알리지 않았다");
  await reconcile(w.app);
  await reconcile(w.app);
  assert.equal(notes().length, 1, "알림이 틱마다 늘었다");
});
