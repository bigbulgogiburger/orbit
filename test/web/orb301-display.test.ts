// ORB-301 - 표시가 실제 상태를 못 따라가던 곳(UAT44 Z-37·Z-01·Z-36): 만료 배포 카드 이유(STALE_COMMIT 이 '확인 못 함'으로 묶임) ·
// 적용 결과 줄의 ESTOP 원어 · 배포 결과가 본문 아래 · 풀린 ESTOP 뒤에도 '모두 멈춤 풀기' · 사람이 누른 진단이 '트래커 · 일감 집기' ·
// 사람이 멈춘 맡기기가 '마쳤어요' · 홈 칩 둘이 같은 거르기 · '새 커밋이 오면'(동작은 tree 기준). 판정(HOLD·적용된 답만 효력)은 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { applyApproval, getApproval } from "../../src/approvals/approvals.ts";
import { operationsWake } from "../../src/core/hooks.ts";
import { one } from "../../src/core/db.ts";
import { heartbeatOverview, setEstop } from "../../src/heartbeat/index.ts";
import { createLocation, doctorLocation, setProjectLocation, switchDockerContext } from "../../src/exec/index.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { createWork } from "../../src/org/work.ts";
import { endedCardView } from "../../ui/src/lib/card-text.ts";
import { deployErrorText } from "../../ui/src/lib/deploy-text.ts";
import { ESTOP_LIFTED, diagnosisNote } from "../../ui/src/lib/observe.ts";
import { wakeTitle, wakeWho } from "../../ui/src/lib/pickup.ts";
import { runNewsTitle } from "../../ui/src/lib/run-text.ts";
import { world as deployWorld } from "../deploy/helpers.ts";
import { cleanup as delegateCleanup, world as delegateWorld } from "../delegate/helpers.ts";
import { commit } from "../runner/helpers.ts";
import { fakeBin } from "../exec/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(async () => {
  delegateCleanup();
  await cleanup();
});

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

test("ORB-301 Z-37 - a deploy card whose branch got a new commit expires as STALE_COMMIT (not '확인 못 함'), read in Korean; applied text has no ESTOP code", async () => {
  const w = await deployWorld();
  try {
    const a = await w.card();
    commit(w.repo.dir, { "next.txt": "next\n" }, "next"); // 로컬 배포 가지에 새 커밋 - 카드의 커밋과 달라짐
    const seen = getApproval(w.app, a.id);
    assert.equal(seen.status, "expired", "새 커밋 뒤에도 카드가 열려 있다");
    assert.equal(seen.expiredReason, "STALE_COMMIT", "새 커밋을 '배포 내용을 확인하지 못함'으로 묶었다");
    const view = endedCardView(seen);
    assert.equal(view?.text, deployErrorText("STALE_COMMIT"));
    assert.match(view?.text ?? "", /커밋이 바뀌었어요/);
    assert.equal(view?.code, "STALE_COMMIT");
  } finally {
    await w.close();
  }
  const w2 = await deployWorld();
  try {
    const a = await w2.card();
    w2.answer(a);
    applyApproval(w2.app, a.id, "person:" + w2.owner.id);
    const applied = getApproval(w2.app, a.id);
    assert.equal(applied.status, "applied");
    assert.doesNotMatch(String(applied.applyResult), /ESTOP/, "결과 줄에 ESTOP 원어가 보인다");
    assert.match(String(applied.applyResult), /모두 멈춤/);
  } finally {
    await w2.close();
  }
});

test("ORB-301 - on an applied deploy card the deploy result sits above the body ('적용한 결과는 위에' is true); 기한 only while waiting", () => {
  const src = ui("pages/approvals.tsx");
  const deploy = src.indexOf('<DeployApproval a={a} initial={deployment}');
  const note = src.indexOf("{APPLIED_BODY_NOTE}");
  const body = src.indexOf("<CardBody a={a}");
  assert.ok(deploy > 0 && note > 0 && body > 0);
  assert.equal(src.split("<DeployApproval").length - 1, 1, "배포 결과가 두 번 그려진다");
  assert.ok(deploy < note && deploy < body, "배포 결과가 본문 아래에 있다");
  assert.match(src, /\{\(a\.status === "open" \|\| a\.status === "answered"\) && a\.expiresAt && \(/);
});

test("ORB-301 - an ESTOP-skipped diagnosis stops pointing to '모두 멈춤 풀기' once ESTOP is off; the work API carries the live ESTOP value", async () => {
  const summary = "ESTOP: 모두 멈춤 중이에요";
  const on = diagnosisNote(summary, "p1", true);
  assert.deepEqual(on.links, [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  const off = diagnosisNote(summary, "p1", false);
  assert.equal(off.reason, ESTOP_LIFTED);
  assert.deepEqual(off.links, [], "풀렸는데도 「모두 멈춤 풀기」를 보인다");
  assert.deepEqual(diagnosisNote(summary, "p1").links, on.links, "옛 서버(값 없음)는 예전처럼");
  assert.match(ui("pages/observe.tsx"), /diagnosisNote\(x\.data\.summary, d\.sources\[0\]\?\.projectId, d\.estop\)/);

  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "모니터링 시험" }, "test");
  const work = createWork(app, { projectId: project.id, title: "모니터링 이슈" }, `person:${owner.id}`);
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const read = async (): Promise<unknown> => ((await c.get(`/api/observe/work/${encodeURIComponent(work.id)}`)).json as { estop?: unknown }).estop;
  setEstop(app, { on: true, by: "test" });
  assert.equal(await read(), true);
  setEstop(app, { on: false, by: "test" });
  assert.equal(await read(), false, "ESTOP 을 풀었는데 진단 줄은 아직 멈춤으로 읽는다");
});

test("ORB-301 - a diagnosis a person pressed is recorded as a human wake ('사람이 깨움 · 모니터링 진단'), an automatic one as '모니터링 이슈'", () => {
  const w = delegateWorld();
  for (const trigger of ["human", "auto"] as const) {
    const run = startRun(w.app, { kind: "manual", agentId: w.agent.id, projectId: w.project.id, workItemId: w.work.id, refs: { observe: true } });
    const id = operationsWake()!.begin(w.app, { agentId: w.agent.id, projectId: w.project.id, workItemId: w.work.id, version: w.work.version + (trigger === "auto" ? 1 : 0), runId: run.id, trigger });
    assert.ok(id);
    const row = one<{ source: string; trigger_kind: string; target: string; work: string }>(w.app.db, "SELECT source, trigger_kind, target, work FROM wakes WHERE id = ?", id!)!;
    const who = wakeWho({ source: row.source, work: row.work, trigger: row.trigger_kind, target: JSON.parse(row.target) as Record<string, unknown> });
    if (trigger === "human") {
      assert.equal(row.source, "manual", "사람이 누른 진단을 트래커 깨움으로 남겼다");
      assert.equal(row.trigger_kind, "human");
      assert.deepEqual(who, { source: "사람이 깨움", work: "모니터링 진단" });
    } else {
      assert.equal(row.trigger_kind, "auto");
      assert.deepEqual(who, { source: "모니터링 이슈", work: "모니터링 진단" });
    }
  }
  assert.deepEqual(wakeWho({ source: "tracker", work: "pickup", trigger: "auto", target: { workItemId: "w" } }), { source: "트래커", work: "이슈 가져오기" });
  assert.match(ui("pages/heartbeat.tsx"), /meta=\{<span[^>]*>\{who\.source\}/);
  const heartbeat = ui("pages/heartbeat.tsx");
  assert.match(heartbeat, /const title = wakeTitle\(who\.work, w\.work, hideCodes\(w\.reason\)\);/);
  // ORB-509 R6: 깨움 사유가 원문 코드(diagnosed · PASS)면 제목은 일 이름만 - 코드는 줄 글자로 내보내지 않는다
  const diagnosis = "모니터링 진단";
  assert.equal(wakeTitle(diagnosis, "routine", "diagnosed"), diagnosis);
  assert.equal(wakeTitle(diagnosis, "routine", "PASS"), diagnosis);
  assert.equal(wakeTitle(diagnosis, "routine", diagnosis), diagnosis);
  assert.equal(wakeTitle(diagnosis, "routine", diagnosis + ": 연결 확인"), diagnosis + ": 연결 확인");
  assert.equal(wakeTitle(diagnosis, "routine", "연결 확인"), diagnosis + " · 연결 확인");
  assert.match(heartbeat, /<ListRow title=\{title\} titleText=\{title\}/);
});

test("ORB-301 - home news title follows the run status (a stopped delegation is not '마쳤어요'); one chip for 막힘·미확인 항목·알림; tree wording on the decision card", () => {
  assert.equal(runNewsTitle("위임", "cancelled"), "위임 실행을 멈췄어요");
  assert.equal(runNewsTitle("위임", "succeeded"), "위임 실행을 마쳤어요");
  assert.equal(runNewsTitle("위임", "running"), "위임 실행을 하고 있어요");
  assert.equal(runNewsTitle("위임", "held"), "위임 실행을 보류했어요");
  assert.equal(runNewsTitle("위임", "failed"), "위임 실행을 실패했어요");
  const home = ui("pages/home.tsx");
  assert.match(home, /title: runNewsTitle\(what, r\.status\),/);
  assert.doesNotMatch(home, /실행을 마쳤어요`/);
  // 거르기마다 눌린 상태를 가진 칩 하나만 둔다.
  const chips = [...home.matchAll(/<FeedChip f="(\w+)"/g)].map((m) => m[1]);
  assert.equal(new Set(chips).size, chips.length, `같은 거르기 칩이 둘이다: ${chips.join(",")}`);
  assert.ok(chips.includes("alert"));
  const repo = ui("pages/repo.tsx");
  assert.doesNotMatch(repo, /새 커밋이 오거나 정책이 바뀌면/);
  assert.match(repo, /변경 내용이나 정책이 바뀌면 답이 만료돼요/);
  assert.match(repo, /같은 내용의 커밋은 답이 이어져요/);
  assert.doesNotMatch(ui("components/merge-gate.tsx"), /새 커밋이 오면 효력이 없어져요/);
});

test("ORB-301 Z-01 - after the context location's doctor reaches the engine, the heartbeat stops saying '엔진 확인 전'; a changed context goes back to unknown", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: { "desktop-linux": "unix:///Users/dev/.docker/run/docker.sock", other: "unix:///Users/dev/.other.sock" } } });
  const app = memApp();
  app.env = bin.env();
  const project = createProject(app, { name: "격리 시험" }, "test");
  createLocation(app, { kind: "docker", name: "desk", config: { image: "node:22-bookworm", context: "desktop-linux" } }, "test");
  setProjectLocation(app, project.id, "desk", "test");
  const engine = (): boolean | null => heartbeatOverview(app).projects.find((p) => p.id === project.id)!.dockerEngine;
  assert.equal(engine(), null, "헬스 체크 전인데 엔진을 안다고 한다");
  const r = await doctorLocation(app, "desk", "test");
  assert.equal(r.ok, true, r.reason ?? "");
  assert.equal(engine(), true, "장소 헬스 체크가 '엔진 연결 됨'인데 하트비트는 아직 확인 전이다");
  // context 를 바꾸면 옛 결과는 따라오지 않는다 - 다시 모름(fail-closed).
  await switchDockerContext(app, "desk", "other", "test");
  assert.equal(engine(), null);
});
