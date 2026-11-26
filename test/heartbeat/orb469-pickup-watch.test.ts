// #469·#470·#471 하트비트 쪽 - 자동 집기는 앞 이슈를 기다리는 이슈와 저장소를 못 정한 이슈를 건너뛰고(이슈 화면에 이유), 접수 뒤 막히면 skipped 로 남겼다가
// 풀리면 같은 예약을 되살린다. 변경 감시는 저장소 기본 브랜치를 보고, 못 찾으면 저장소 줄에 표시하고 바뀔 때만 알린다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { REQUIRED_ADMISSIONS, type WorkerRequest, type WorkerResult, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { repoFor } from "../../src/delegate/delegate.ts";
import { listWakes, reconcile, streakOf } from "../../src/heartbeat/index.ts";
import { PICKUP_REPO_UNSET, nextPickup, pickupAhead, pickupBlocked, pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import type { WorkerLookup } from "../../src/heartbeat/reconcile.ts";
import { enqueueWake } from "../../src/heartbeat/store.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { addRepo, createProject, getProject, setRepoBranch } from "../../src/org/projects.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { git } from "../../src/runner/git.ts";
import { commit, initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { world } from "./helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

const calls: WorkerRequest[] = [];
const fakeWorker = async (_app: unknown, r: WorkerRequest): Promise<WorkerResult> => {
  calls.push(r);
  return { runId: null, outcome: "proposed" };
};
const FAKE: WorkerLookup = (k) => (k === "delegate" ? fakeWorker : undefined);
const setStatus = (w: ReturnType<typeof world>, id: string, status: string) => w.app.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, id);

test("#471 자동 집기: 앞 이슈를 기다리는 이슈는 건너뛰고 다음 후보 - 이슈 화면에 '먼저 끝나야 할 이슈' 이유, 앞 수에서도 빠진다", () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const first = createWork(w.app, { projectId: w.project.id, title: "앞 일", priority: "P4" }, "test");
  setStatus(w, first.id, "blocked"); // 할 일이 아니라 집히지 않는 앞 이슈
  const waiting = createWork(w.app, { projectId: w.project.id, title: "급하지만 기다림", priority: "P1", dependsOn: [first.id] }, "test");
  const free = createWork(w.app, { projectId: w.project.id, title: "나중 일", priority: "P3" }, "test");
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, free.id, "기다리는 이슈를 집었다");
  assert.equal(pickupAhead(w.app, w.project.id, w.lead, free.id), 0, "기다리는 이슈를 앞 차례로 셌다");
  const s = pickupStatus(w.app, getWork(w.app, waiting.id));
  assert.deepEqual([s?.by, s?.why], [null, "먼저 끝나야 할 이슈가 있어요: 앞 일. 그 이슈가 끝나면 가져가요"]);
  setStatus(w, first.id, "cancelled");
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, free.id, "취소된 앞 이슈를 통과로 봤다");
  setStatus(w, first.id, "done");
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, waiting.id, "앞 이슈가 끝났는데 집지 않는다");
});

test("#469 자동 집기: 저장소가 여럿인데 이슈 칸이 비면 건너뛰고 이유를 보인다 - 위임의 저장소 고르기(repoFor)가 보류할 때와 정확히 같다", () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const old = createWork(w.app, { projectId: w.project.id, title: "옛 이슈" }, "test");
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, old.id, "저장소 하나인 옛 데이터를 건너뛰었다");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, { "B.md": "둘째\n" }));
  const second = addRepo(w.app, { repoDir: dir, projectId: w.project.id, actor: "test" }).repos.find((r) => r.rootCommit !== w.root)!.rootCommit;
  assert.equal(nextPickup(w.app, w.project.id, w.lead), null, "저장소를 못 정한 이슈를 집었다");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, old.id)), { by: null, why: PICKUP_REPO_UNSET });
  const picked = updateWork(w.app, old.id, getWork(w.app, old.id).version, { repoRoot: second }, "test");
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, old.id, "저장소를 고른 이슈를 집지 않았다");
  // 같은 규칙인지 - 칸 비움 · 고름 · 빠진 저장소를 가리킴
  const repos = getProject(w.app, w.project.id).repos;
  for (const repoRoot of [null, second, w.root, "e".repeat(40)]) {
    const item = { ...picked, repoRoot };
    let held = false;
    try {
      repoFor(w.app, w.project.id, null, item);
    } catch (e) {
      held = e instanceof OrbitError && e.code === "HOLD";
    }
    assert.equal(pickupBlocked(w.app, item, repos) !== null, held, `repoRoot=${repoRoot}: 집기와 위임의 저장소 규칙이 갈렸다`);
  }
  // 저장소 없는 프로젝트는 지금 길 그대로(건너뛰지 않는다)
  const bare = createProject(w.app, { name: "기록만" }, "test");
  const rec = createWork(w.app, { projectId: bare.id, title: "기록" }, "test");
  assert.equal(pickupBlocked(w.app, getWork(w.app, rec.id), []), null);
});

test("#471 접수 뒤 앞 이슈가 막히면 집기를 skipped(waiting_on)로 남기고 막힘으로 세지 않는다 - 끝나면 같은 예약을 되살려 집는다", async () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const first = createWork(w.app, { projectId: w.project.id, title: "앞 일" }, "test");
  setStatus(w, first.id, "blocked");
  const b = createWork(w.app, { projectId: w.project.id, title: "뒤 일", dependsOn: [first.id] }, "test");
  // 앞 이슈가 끝났을 때 접수된 집기(그 뒤 앞 이슈가 다시 막힘) - 하트비트가 만드는 것과 같은 열쇠·대상
  const { wake } = enqueueWake(w.app, { agentId: w.lead.id, projectId: w.project.id, source: "timer", work: "pickup", reason: "이슈 집기: 뒤 일", key: ["pickup", w.project.id, b.id, String(b.version)], target: { workItemId: b.id, workVersion: b.version, pickupVersion: b.version } });
  calls.length = 0;
  await reconcile(w.app, undefined, { workerOf: FAKE });
  const skipped = listWakes(w.app, { projectId: w.project.id }).find((x) => x.id === wake.id);
  assert.deepEqual([skipped?.status, skipped?.skipReason], ["skipped", "waiting_on"]);
  assert.match(skipped?.error ?? "", /^먼저 끝나야 할 이슈가 있어요: 앞 일$/);
  assert.equal(calls.length, 0, "기다리는 이슈를 일꾼에게 넘겼다");
  assert.equal(streakOf(w.app, w.project.id).strikes, 0, "기다림을 막힘으로 셌다");
  setStatus(w, first.id, "done");
  await reconcile(w.app, undefined, { workerOf: FAKE });
  assert.deepEqual(calls.map((c) => c.workItemId), [b.id], "앞 이슈가 끝났는데 다시 집지 않았다");
  assert.equal(listWakes(w.app, { projectId: w.project.id }).find((x) => x.id === wake.id)?.status, "done", "같은 예약을 되살리지 않았다");
});

test("#470 변경 감시: 저장소 기본 브랜치를 못 찾으면 branchMissing 참 + 알림 한 번(틱마다 늘지 않음), 찾으면 거짓 - 다시 못 찾으면 다시 한 번", async () => {
  const c = clock();
  const w = world({ now: c.now, agent: { brain: "fake" } });
  const missingNotes = () => listNotifications(w.app, { projectId: w.project.id }).filter((n) => /브랜치를 찾지 못했어요/.test(n.title));
  const flag = () => getProject(w.app, w.project.id).repos[0]!.branchMissing;
  await reconcile(w.app);
  assert.equal(flag(), false);
  setRepoBranch(w.app, w.project.id, w.root, "nope", "test");
  for (let i = 0; i < 3; i++) {
    c.advance(60_000);
    await reconcile(w.app);
  }
  assert.equal(flag(), true, "못 찾은 브랜치를 말없이 넘겼다");
  assert.equal(missingNotes().length, 1, "알림이 틱마다 늘었다");
  assert.match(missingNotes()[0]!.title, /nope 브랜치를 찾지 못했어요/);
  setRepoBranch(w.app, w.project.id, w.root, null, "test");
  c.advance(60_000);
  await reconcile(w.app);
  assert.equal(flag(), false, "찾았는데 표시가 남았다");
  setRepoBranch(w.app, w.project.id, w.root, "nope", "test");
  c.advance(60_000);
  await reconcile(w.app);
  assert.equal(missingNotes().length, 2, "다시 못 찾았는데 알리지 않았다");
});

test("#470 변경 감시: 저장소에 기본 브랜치를 정하면 그 브랜치만 본다 - 정하지 않은 저장소는 프로젝트 감시 브랜치 그대로", async () => {
  const w = world({ agent: { brain: "fake" } });
  git(w.dir, ["branch", "develop"]);
  setRepoBranch(w.app, w.project.id, w.root, "develop", "test");
  await reconcile(w.app);
  const heads = () => w.app.db.prepare("SELECT branch FROM heartbeat_heads WHERE project_id = ? ORDER BY branch").all(w.project.id).map((r) => String(r.branch));
  assert.deepEqual(heads(), ["develop"], "저장소 기본 브랜치 대신 감시 브랜치를 봤다");
  w.commit(); // main 에 새 커밋 - 이 저장소는 develop 만 본다
  await reconcile(w.app);
  assert.equal(listWakes(w.app, { projectId: w.project.id }).filter((x) => x.work === "watch").length, 0, "정하지 않은 브랜치의 커밋에 검사가 났다");
  git(w.dir, ["checkout", "-q", "develop"]);
  commit(w.dir, { "dev.txt": "dev\n" }, "dev");
  await reconcile(w.app);
  const watch = listWakes(w.app, { projectId: w.project.id }).filter((x) => x.work === "watch");
  assert.deepEqual(watch.map((x) => x.target.branch), ["develop"]);
  // 기본 브랜치를 비우면 프로젝트 감시 브랜치(main)로 돌아간다
  setRepoBranch(w.app, w.project.id, w.root, null, "test");
  await reconcile(w.app);
  assert.ok(heads().includes("main"));
});
