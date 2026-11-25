// 변경 감시 - 임시 git 저장소에서 새 커밋 → 무인 조건이 없으면 skipped + 알림, 적용된 허용 카드가 있으면 영수증·결정 카드,
// 같은 tree 는 다시 안 함, ESTOP 이면 집지 않음(깨진 ESTOP 도), 사람이 깨우면 무인 조건과 무관, 프로젝트당 동시 1 run.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import test, { after } from "node:test";
import { REQUIRED_ADMISSIONS, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { estopPath, listWakes, manualWake, reconcile, setEstop } from "../../src/heartbeat/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { git, gitSpawns } from "../../src/runner/git.ts";
import { run } from "../../src/core/db.ts";
import { enqueueWake } from "../../src/heartbeat/store.ts";
import { cleanup } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";
import { attention, attentionAsync } from "../../src/web/attention.ts";
import { cardState, issueGitCard } from "../../src/web/gitcards.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

test("변경 감시: 처음 틱은 기준만 잡고, 새 커밋이 오면 무인 조건이 없어 검사하지 않고 skipped(no_isolated_executor) + 알림 - 같은 tree 는 다시 안 함", async () => {
  const w = world();
  const r0 = await reconcile(w.app);
  assert.deepEqual([r0.queued, r0.claimed], [0, 0], "처음 보는 브랜치에서 wake 가 났다");
  const head = w.commit();
  const r1 = await reconcile(w.app);
  assert.deepEqual([r1.queued, r1.claimed], [1, 1]);
  const [wk] = listWakes(w.app, { projectId: w.project.id });
  assert.deepEqual([wk?.source, wk?.work, wk?.status, wk?.skipReason, wk?.trigger], ["change", "watch", "skipped", "no_isolated_executor", "auto"]);
  assert.equal(wk?.target.head, head);
  assert.match(wk?.error ?? "", /무인 실행 조건이 없어요\. 실행 환경을 docker 로 정하거나 이 PC 무인 실행을 허용해 주세요/, "건너뛴 이유가 화면에 보일 글로 남지 않았다"); // ORB-291 S53: 다음 길을 말한다
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }), [], "무인 조건 없이 검사 run 이 생겼다");
  const n = listNotifications(w.app, { projectId: w.project.id }).find((x) => x.kind === "heartbeat.watch");
  assert.equal(n?.severity, "warn");
  assert.match(n?.title ?? "", /새 커밋을 봤어요\. 무인 실행 조건이 없어 검사는 사람이 시작해요\./);
  assert.equal(n?.code, "no_isolated_executor", "알림에 사유 코드가 없어 홈 피드 다음 길이 빠진다(ORB-291)");
  const r2 = await reconcile(w.app);
  assert.deepEqual([r2.queued, r2.claimed], [0, 0], "같은 tree 를 다시 했다");
  assert.equal(listWakes(w.app, { projectId: w.project.id }).length, 1);
});

test("회수 알림의 링크가 회수된 실행을 열어요", async () => {
  let now = new Date("2026-11-25T00:00:00.000Z");
  const w = world({ now: () => now });
  const expired = startRun(w.app, { kind: "watch", projectId: w.project.id, leaseSec: 60 });
  now = new Date(now.getTime() + 61_000);
  const tick = await reconcile(w.app);
  assert.equal(tick.reaped, 1);
  const note = listNotifications(w.app, { projectId: w.project.id }).find(n => n.kind === "heartbeat.reaped");
  assert.equal(note?.ref, `#/runs?run=${expired.id}`);
  assert.equal(listRuns(w.app, { projectId: w.project.id }).find(r => r.id === expired.id)?.outcome, "lease-expired");
});

test("reject: 접수만 된(적용 안 된) 이 PC 무인 실행 허용 카드로는 자동 검사를 하지 않는다", async () => {
  const w = world();
  unattendedCard(w, false);
  await reconcile(w.app);
  w.commit();
  await reconcile(w.app);
  const [wk] = listWakes(w.app, { projectId: w.project.id });
  assert.deepEqual([wk?.status, wk?.skipReason], ["skipped", "no_isolated_executor"]);
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }), []);
});

test("변경 감시: 허용 카드가 적용됐으면 새 커밋 → 검사 기록·결정 카드가 run refs 에 남고, 같은 tree(빈 커밋)는 다시 하지 않는다", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const head = w.commit();
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["watch", "done", "PASS"]], JSON.stringify(r));
  const [run] = listRuns(w.app, { projectId: w.project.id });
  assert.deepEqual([run?.kind, run?.status, run?.outcome, run?.agentId], ["watch", "succeeded", "PASS", w.lead.id]);
  assert.equal(run?.refs.receiptIds?.length, 1, "검사 기록이 없다");
  assert.equal(run?.refs.cardIds?.length, 1, "결정 카드가 없다");
  assert.equal(run?.refs.commit, head);
  const [wk] = listWakes(w.app, { projectId: w.project.id });
  assert.deepEqual([wk?.status, wk?.outcome, wk?.runId], ["done", "PASS", run?.id]);
  assert.equal(listNotifications(w.app, { projectId: w.project.id }).find((x) => x.kind === "heartbeat.watch")?.severity, "info");
  git(w.dir, ["commit", "-q", "--allow-empty", "-m", "same tree"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
  const again = await reconcile(w.app);
  assert.deepEqual([again.queued, again.claimed], [0, 0], "같은 tree 를 다시 검사했다");
  assert.equal(listRuns(w.app, { projectId: w.project.id }).length, 1);
});

test("변경 감시의 자동 검사·결정 카드: 무거운 읽기는 비동기, worktree 쓰기는 동기(#79 R3)", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  w.commit();
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  let r;
  try {
    r = await reconcile(w.app);
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["watch", "done", "PASS"]], JSON.stringify(r));
  assert.equal(listRuns(w.app, { projectId: w.project.id })[0]?.refs.cardIds?.length, 1, "결정 카드가 없다");
  const heavy = calls.filter((a) => ["status", "diff", "patch-id"].includes(a[0] ?? "")).map((a) => a.slice(0, 3).join(" "));
  assert.deepEqual(heavy, [], "감시 실행 경로가 무거운 git 을 동기로 불렀다");
  assert.ok(calls.some(a => a[0] === "worktree" && a[1] === "add"), "자동 검사의 worktree 쓰기가 동기가 아니다");
});

test("ESTOP: 파일이 있으면 wake 는 접수돼도 집지 않는다(깨진 ESTOP 도) - 지우면 다시 돌고, 대기 중 브랜치가 또 움직였으면 옛 wake 는 superseded", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  setEstop(w.app, { on: true, by: "test" });
  w.commit();
  const r1 = await reconcile(w.app);
  assert.deepEqual([r1.estop, r1.queued, r1.claimed], [true, 1, 0], "ESTOP 중에 집었다");
  w.commit();
  setEstop(w.app, { on: false, by: "test" });
  mkdirSync(estopPath(w.home)); // 깨진 ESTOP(폴더)
  const r2 = await reconcile(w.app);
  assert.deepEqual([r2.estop, r2.queued, r2.claimed], [true, 1, 0], "깨진 ESTOP 인데 집었다");
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }), []);
  rmSync(estopPath(w.home), { recursive: true });
  const r3 = await reconcile(w.app);
  assert.deepEqual(r3.results.map((x) => [x.status, x.reason]), [["skipped", "superseded"]], "옛 tree 를 검사했다");
  const r4 = await reconcile(w.app);
  assert.deepEqual(r4.results.map((x) => [x.status, x.reason]), [["done", "PASS"]]);
  assert.deepEqual(listWakes(w.app, { projectId: w.project.id }).map((x) => x.status), ["done", "skipped"]);
});

test("사람이 깨우면(trigger human) 무인 조건과 무관하게 검사하고, ESTOP 중에도 사람 wake 는 집는다", async () => {
  const w = world();
  const wk = manualWake(w.app, w.lead.id, `person:${w.owner.id}`, "직접 확인");
  assert.deepEqual([wk.source, wk.trigger, wk.status], ["manual", "human", "queued"]);
  setEstop(w.app, { on: true, by: "test" });
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.wakeId, x.status, x.reason]), [[wk.id, "done", "PASS"]], JSON.stringify(r));
  const [run] = listRuns(w.app, { projectId: w.project.id });
  assert.equal(run?.refs.receiptIds?.length, 1);
});

test("프로젝트 잠금: 그 프로젝트에 도는 run 이 있으면 wake 를 집지 않고, 끝나면 집는다", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const busy = startRun(w.app, { kind: "manual", projectId: w.project.id });
  w.commit();
  const r1 = await reconcile(w.app);
  assert.deepEqual([r1.queued, r1.claimed], [1, 0], "프로젝트에 run 이 도는데 또 집었다");
  endRun(w.app, busy.id, { status: "succeeded", outcome: "ok" });
  const r2 = await reconcile(w.app);
  assert.deepEqual(r2.results.map((x) => x.status), ["done"]);
});

test("reject: 모두 멈춤 중에는 사람 일의 재시도(retry)도 집지 않는다 - 지금 사람이 깨운 일(manual)만 집고, 풀면 재시도가 돈다", async () => {
  const w = world();
  const head = git(w.dir, ["rev-parse", "refs/heads/main"]).trim();
  const tree = git(w.dir, ["rev-parse", `${head}^{tree}`]).trim();
  const { wake: retry } = enqueueWake(w.app, {
    agentId: w.lead.id,
    projectId: w.project.id,
    source: "retry",
    work: "watch",
    reason: "다시 시도 1/2",
    key: ["retry", w.project.id, "wake-root", "1"],
    target: { root: w.root, branch: "main", head, tree, by: `person:${w.owner.id}` },
    trigger: "human",
    attempt: 1,
    parentId: "wake-root",
  });
  setEstop(w.app, { on: true, by: "test" });
  const r1 = await reconcile(w.app);
  assert.deepEqual([r1.estop, r1.claimed], [true, 0], "모두 멈춤 중에 재시도를 집었다");
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }), []);
  setEstop(w.app, { on: false, by: "test" });
  const r2 = await reconcile(w.app);
  assert.deepEqual(r2.results.map((x) => [x.wakeId, x.status, x.reason]), [[retry.id, "done", "PASS"]], JSON.stringify(r2));
});

test("지금 할 일: main 에 커밋해 하트비트가 낸 결정 카드(이전 머리 → 새 커밋)가 결정 줄로 보이고, 빈 기본 변경(base=head)의 엉뚱한 미확인 항목 줄은 없다", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const head = w.commit();
  await reconcile(w.app);
  const [run] = listRuns(w.app, { projectId: w.project.id });
  const cardId = run?.refs.cardIds?.[0];
  assert.ok(cardId !== undefined, "하트비트가 카드를 내지 않았다");
  const items = (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.href.includes("/repos/"));
  const decide = items.filter((i) => i.kind === "decide");
  assert.equal(decide.length, 1, `결정 줄이 없다: ${JSON.stringify(items)}`);
  assert.match(decide[0]?.href ?? "", new RegExp(`/repos/[0-9a-f]{40}\\?head=${head}&base=[0-9a-f]{40}$`), "결정 줄이 그 카드의 범위(head·base)로 열리지 않는다");
  assert.equal(items.filter((i) => i.kind === "gap").length, 0, `빈 기본 변경의 미확인 항목 줄이 떴다: ${JSON.stringify(items)}`);
  // 화면(/api/attention)은 일꾼 스레드 길이다 - 하트비트 카드 갈래까지 같은 결과(ORB-48)
  assert.deepEqual(await attentionAsync(w.app, w.owner), (await attention(w.app, w.owner)));
});

test("지금 할 일: 하트비트 카드 뒤에 다른 run 이 100건 넘게 쌓여도 답하지 않은 그 카드의 결정 줄은 남는다", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const head = w.commit();
  await reconcile(w.app);
  for (let i = 0; i < 105; i++) endRun(w.app, startRun(w.app, { kind: "manual", projectId: w.project.id }).id, { status: "succeeded", outcome: "ok" });
  // 같은 프로젝트의 다른 저장소 감시 run 이 쌓여도
  for (let i = 0; i < 60; i++) endRun(w.app, startRun(w.app, { kind: "watch", projectId: w.project.id }).id, { status: "succeeded", outcome: "PASS", refs: { cardIds: [`card-other${i}`], root: "f".repeat(40), commit: "e".repeat(40), base: "d".repeat(40) } });
  const decide = (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.kind === "decide" && i.href.includes(`head=${head}`));
  assert.equal(decide.length, 1, "다른 run(다른 저장소의 감시 run 포함)이 쌓이자 하트비트 카드 줄이 사라졌다");
});

test("지금 할 일: 새 커밋이 정책 파일을 깨뜨려 기본 범위가 읽히지 않아도, base 정책으로 낸 하트비트 카드의 결정 줄은 보인다(기본 범위의 미확인 항목 줄과 함께)", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const head = w.commit({ ".orbit/policy.json": "{}\n" });
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status]), [["watch", "done"]], JSON.stringify(r));
  const items = (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.href.includes("/repos/"));
  assert.equal(items.filter((i) => i.kind === "gap" && !i.href.includes("?")).length, 1, `기본 범위를 못 읽은 미확인 항목 줄이 없다: ${JSON.stringify(items)}`);
  assert.equal(items.filter((i) => i.kind === "decide" && i.href.includes(`head=${head}`)).length, 1, `기본 범위 오류가 하트비트 카드 줄을 숨겼다: ${JSON.stringify(items)}`);
  assert.deepEqual(await attentionAsync(w.app, w.owner), (await attention(w.app, w.owner)));
});

test("지금 할 일: 하트비트 카드가 기본 카드와 같은 카드(같은 base·tree - 같은 tree 로 amend 해 head 만 다름)면 한 줄만 보인다", async () => {
  const w = world();
  const cfg = { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] };
  const base = git(w.dir, ["rev-parse", "HEAD"]).trim();
  git(w.dir, ["checkout", "-q", "-b", "feat"]);
  const c1 = w.commit();
  // 하트비트가 feat 의 c1(base → c1)을 보고 낸 카드와 그 감시 run 기록
  const card = (await issueGitCard(w.app, w.dir, "test", { head: c1, base }));
  endRun(w.app, startRun(w.app, { kind: "watch", projectId: w.project.id }).id, { status: "succeeded", outcome: "PASS", refs: { cardIds: [card.cardId], commit: c1, base, root: w.root } });
  git(w.dir, ["commit", "-q", "--amend", "-m", "amended"], cfg);
  const s = (await cardState(w.app, w.dir));
  assert.deepEqual([s.cardId, s.head === c1, s.base], [card.cardId, false, base], "반례 전제: 기본 카드가 같은 카드 id 이고 head 만 다르다");
  const lines = (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.href.includes("/repos/"));
  assert.equal(lines.length, 1, `같은 카드가 기본 줄과 하트비트 줄로 두 번 보인다: ${JSON.stringify(lines)}`);
  assert.deepEqual(await attentionAsync(w.app, w.owner), (await attention(w.app, w.owner)));
});

test("지금 할 일: refs JSON 이 깨진 감시 run 이 있어도 던지지 않고, 기본 브랜치가 아직 커밋 없는 branch(unborn)로 바뀌어도 하트비트 카드 줄은 보인다", async () => {
  const w = world();
  unattendedCard(w);
  await reconcile(w.app);
  const head = w.commit();
  await reconcile(w.app);
  const broken = startRun(w.app, { kind: "watch", projectId: w.project.id });
  endRun(w.app, broken.id, { status: "succeeded", outcome: "PASS" });
  run(w.app.db, "UPDATE runs SET refs = '{broken' WHERE id = ?", broken.id);
  const decideOf = async () => (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.kind === "decide" && i.href.includes(`head=${head}`));
  assert.equal((await decideOf()).length, 1, "깨진 refs 하나에 하트비트 카드 줄이 사라졌다");
  git(w.dir, ["checkout", "-q", "--orphan", "new-history"]);
  const items = (await attention(w.app, w.owner)).items.filter((i) => i.projectId === w.project.id && i.href.includes("/repos/"));
  assert.equal(items.filter((i) => i.kind === "decide" && i.href.includes(`head=${head}`)).length, 1, `unborn HEAD 에 하트비트 카드 줄이 숨었다: ${JSON.stringify(items)}`);
  assert.equal(items.filter((i) => i.kind === "decide").length, 1, "같은 카드가 두 번 보인다");
});
