// ORB-535 - 적용된 git 결정 카드(card-*)가 그 프로젝트 메모리에 결정 기억 한 줄로 남고(웹 적용 · CLI 적용 뒤 틱 수집, 같은 카드 버전은 한 번만),
// 두뇌 지시문에 넣기 직전 효력을 다시 본다 - 지금도 적용됨 · 손상 없음 · 승인 · 기본 branch 에 합쳐짐 · 저장소가 그 프로젝트에 붙어 있음. 하나라도 아니면 넣지 않는다.
// 효력 판정은 merge/records.ts 가 core/hooks.ts registerGitDecisionLive 로 등록한다(아래 import 가 등록 경로를 태운다).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { run } from "../../src/core/db.ts";
import { gitDecisionLive, registerGitDecisionLive, runTickTasks } from "../../src/core/hooks.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { refreshGitDecisionReach, saveMergeObservation } from "../../src/merge/records.ts";
import { addMemory, collectGitDecisions, memoryContext, rememberGitDecision, searchMemory } from "../../src/memory/memory.ts";
import { createProject } from "../../src/org/projects.ts";
import { type CardRecord, applyAnswer, issueCard, listCardIds, loadCard, receiveAnswer } from "../../src/runner/decisions.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { applyGitCard, assessFor, issueGitCard } from "../../src/web/gitcards.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { type World, decide, gateOf, mergeWorld, oidOf, web } from "../merge/helpers.ts";

after(cleanup);

// 일부러 넣는 비밀 - 모양(sk-…)으로 가려져야 한다. 소스에 한 덩어리로 두지 않는다.
const SECRET = ["sk", "ORB535SECRET", "abcdefghijklmnopqrstuvwxyz"].join("-");
const QUERY = "결정 카드 승인";

const rootOf = (w: World): string => w.project.repos[0]!.rootCommit;
const storeOf = (w: World) => storeFor(commonDir(w.path));
const onlyCard = (w: World): CardRecord => {
  const ids = listCardIds(storeOf(w));
  assert.equal(ids.length, 1, `카드가 하나가 아니다: ${ids.join(", ")}`);
  return loadCard(storeOf(w), ids[0]!) as CardRecord;
};
const keyOf = (w: World, rec: CardRecord, version = 1): string => `git:${rootOf(w)}:${rec.cardId}:v${version}`;
/** 그 프로젝트의 git 결정 기억 줄. */
const gitMemories = (w: World, projectId = w.projectId) =>
  searchMemory(w.app, { projectId, q: "", kinds: ["decision"] }).results.filter((m) => m.ref?.startsWith("git:") === true);
/** 두뇌 지시문에 들어갈 메모리 조각(질의로). */
const injected = (w: World, projectId = w.projectId): string =>
  memoryContext(w.app, { projectId, query: QUERY }).map((p) => `${p.title}\n${p.body}`).join("\n\n");
const live = (w: World, rec: CardRecord, projectId = w.projectId, version = 1): boolean =>
  gitDecisionLive(w.app, { projectId, repoRoot: rootOf(w), cardId: rec.cardId, version });

/**
 * 이 변경을 main 에 합친 기록을 서랍에 직접 남긴다 - 실제로 합칠 수 없는 경우(거절 · 접수만)를 "합쳐짐"만 같게 맞춰 보려고.
 * ORB-542: 효력은 합친 커밋이 지금 대상 branch 끝에 들어 있을 때만이라, 대상 branch 를 그 커밋으로 실제로 옮기고 merge 틱 확인(refreshGitDecisionReach)을 부른다.
 */
async function markMerged(w: World, targetRef = "refs/heads/main"): Promise<void> {
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  saveMergeObservation(ctx.store, {
    schemaVersion: 0,
    changeId: a.changeId,
    repo: ctx.repo,
    targetRef,
    oldOid: w.s.base,
    newOid: w.s.head,
    mergedTree: oidOf(w.path, `${w.s.head}^{tree}`),
    via: "direct-git",
    provenance: "self-reported",
    at: w.app.now().toISOString(),
    adapter: null,
  });
  git(w.path, ["update-ref", targetRef, w.s.head]);
  await refreshGitDecisionReach(w.app);
}

/** CLI `orbit card apply` 흉내 - 웹 길(applyGitCard)을 거치지 않고 서랍에 직접 발급 · 접수 · 적용한다. */
async function cliApply(w: World, by: string): Promise<CardRecord> {
  const issued = await issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  const got = receiveAnswer(ctx.store, { cardId: a.cardId, version: issued.version, answer: "approve", by: { name: by, identityVerified: true }, channel: "cli", current: a.current, seenViewHash: a.hash, now: w.app.now() });
  assert.ok(got.ok, got.ok ? "" : got.message);
  const applied = applyAnswer(ctx.store, { cardId: a.cardId, version: issued.version, current: a.current, now: w.app.now() });
  assert.ok(applied.ok, applied.ok ? "" : applied.message);
  return onlyCard(w);
}

/** 승인 · 웹 적용 · 실제 merge 까지 끝낸 세계 - 효력 있는 git 결정(양성)의 출발점. */
async function approvedAndMerged(): Promise<{ w: World; rec: CardRecord }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.blockers));
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  await refreshGitDecisionReach(w.app); // merge 틱 확인(ORB-542)
  const rec = onlyCard(w);
  assert.equal(live(w, rec), true, "양성 대조: 승인 · 적용 · 합쳐진 카드가 효력 없음으로 나왔다");
  assert.ok(injected(w).includes(rec.cardId), "양성 대조: 승인 · 적용 · 합쳐진 git 결정이 지시문에 없다");
  return { w, rec };
}

test("공급자는 merge/records.ts 를 읽을 때 하나만 등록된다 - 두 번째 등록은 거절", () => {
  assert.throws(() => registerGitDecisionLive(() => true), /이미/);
});

test("웹 적용: applyGitCard 가 결정 기억 한 줄을 바로 남긴다(틱 수집 없이) - 같은 카드 버전은 한 번만, 본문에 카드 질문 · 비밀 원문 없음", async () => {
  const w = await mergeWorld();
  // 저장소 이름에 비밀을 섞는다 - 저장 전 가림을 거쳐야 한다.
  run(w.app.db, "UPDATE project_repos SET name = ? WHERE root_commit = ?", `repo-${SECRET}`, rootOf(w));
  assert.equal(gitMemories(w).length, 0);
  await decide(w); // 발급 → 답 → 웹 적용(applyGitCard)
  const rec = onlyCard(w);
  const mems = gitMemories(w);
  assert.equal(mems.length, 1, "웹 적용 뒤 git 결정 기억이 한 줄이 아니다");
  const m = mems[0]!;
  assert.equal(m.ref, keyOf(w, rec));
  assert.ok(m.body.startsWith("[orbit:decision-summary:v1]\n"), "요약 표식이 없다");
  assert.match(m.title, /^결정 카드 - 승인: /);
  assert.ok(m.body.includes(`카드: ${rec.cardId} (v1)`));
  assert.ok(m.body.includes("답: 승인 · 주인"));
  assert.ok(m.body.includes(`head ${w.s.head.slice(0, 12)}`));
  const question = rec.versions[0]!.issued.question;
  assert.ok(question.length > 0);
  for (const s of [m.title, m.body]) {
    assert.ok(!s.includes("ORB535SECRET"), `비밀 원문이 남았다: ${s}`);
    assert.ok(!s.includes(question), "카드 질문 원문이 복사됐다");
  }
  // 같은 카드 버전을 다시 적용해도 · 틱 수집이 다시 봐도 한 줄
  const again = await applyGitCard(w.app, w.projectId, w.path, "test", { cardId: rec.cardId, version: 1, head: w.s.head, base: w.s.base });
  assert.equal(again.already, true);
  assert.equal(gitMemories(w).length, 1);
  assert.equal(await collectGitDecisions(w.app), 0);
  assert.equal(gitMemories(w).length, 1);
  // 합치기 전에는 지시문에 넣지 않는다(기억 줄은 있다) - 합친 뒤에는 넣는다
  assert.ok(!injected(w).includes(rec.cardId), "아직 합치지 않은 승인이 지시문에 들어갔다");
  assert.equal(live(w, rec), false);
  const g = await gateOf(w);
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  await refreshGitDecisionReach(w.app); // merge 틱 확인(ORB-542) - 확인 전에는 넣지 않는다
  const text = injected(w);
  assert.ok(text.includes(rec.cardId), "승인 · 적용 · 합쳐진 git 결정이 지시문에 없다");
  assert.ok(!text.includes("[orbit:decision-summary:v1]"), "요약 표식을 떼지 않고 넣었다");
  assert.ok(!text.includes("ORB535SECRET"));
});

test("틱 수집: CLI 적용(서랍에 직접 applyAnswer)을 collectGitDecisions 가 한 줄로 남긴다 - 접수만은 남기지 않고, 두 번 돌려도 한 줄", async () => {
  const w = await mergeWorld();
  const issued = await issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  const got = receiveAnswer(ctx.store, { cardId: a.cardId, version: issued.version, answer: "approve", by: { name: `터미널 ${SECRET}`, identityVerified: true }, channel: "cli", current: a.current, seenViewHash: a.hash, now: w.app.now() });
  assert.ok(got.ok, got.ok ? "" : got.message);
  assert.equal(await collectGitDecisions(w.app), 0, "접수만 된 답을 결정 기억으로 남겼다");
  assert.equal(gitMemories(w).length, 0);
  const applied = applyAnswer(ctx.store, { cardId: a.cardId, version: issued.version, current: a.current, now: w.app.now() });
  assert.ok(applied.ok, applied.ok ? "" : applied.message);
  assert.equal(gitMemories(w).length, 0, "CLI 적용인데 웹 길이 남긴 것처럼 보인다");
  // 하트비트 틱(registerTickTask "memory")이 모은다
  const failed = await runTickTasks(w.app, w.app.now());
  assert.ok(!failed.some((f) => f.name === "memory"), JSON.stringify(failed));
  const rec = onlyCard(w);
  const mems = gitMemories(w);
  assert.equal(mems.length, 1, "틱 수집 뒤 git 결정 기억이 한 줄이 아니다");
  assert.equal(mems[0]!.ref, keyOf(w, rec));
  assert.ok(mems[0]!.body.startsWith("[orbit:decision-summary:v1]\n"));
  assert.ok(mems[0]!.body.includes("답: 승인 · 터미널"));
  for (const s of [mems[0]!.title, mems[0]!.body]) {
    assert.ok(!s.includes("ORB535SECRET"), `비밀 원문이 남았다: ${s}`);
    assert.ok(!s.includes(rec.versions[0]!.issued.question), "카드 질문 원문이 복사됐다");
  }
  assert.equal(await collectGitDecisions(w.app), 0);
  await runTickTasks(w.app, w.app.now());
  assert.equal(gitMemories(w).length, 1, "두 번 돌렸더니 줄이 늘었다");
});

test("주입 음성: 같은 카드의 새 버전(대체)이면 옛 적용 승인을 넣지 않는다", async () => {
  const { w, rec } = await approvedAndMerged();
  const v1 = rec.versions[0]!;
  const r = issueCard(storeOf(w), { cardId: rec.cardId, target: v1.issued.target, question: v1.issued.question, options: v1.issued.options, viewHash: v1.stored!.hash, view: v1.stored!.view, renew: true, now: w.app.now() });
  assert.deepEqual(r, { kind: "issued", version: 2 });
  assert.equal(live(w, rec), false);
  assert.ok(!injected(w).includes(rec.cardId), "대체된 버전의 결정이 지시문에 들어갔다");
});

test("주입 음성: 그 버전이 만료로 기록되면 넣지 않는다", async () => {
  const { w, rec } = await approvedAndMerged();
  const dir = join(storeOf(w).decisions, rec.cardId);
  writeFileSync(join(dir, "v1.expired.json"), `${JSON.stringify({ schemaVersion: 0, type: "expired", cardId: rec.cardId, cardVersion: 1, reason: "STALE_TREE", at: w.app.now().toISOString() })}\n`);
  assert.equal(live(w, rec), false);
  assert.ok(!injected(w).includes(rec.cardId), "만료된 결정이 지시문에 들어갔다");
});

test("주입 음성: 카드 서랍에 손상 파일이 있으면 넣지 않는다", async () => {
  const { w, rec } = await approvedAndMerged();
  writeFileSync(join(storeOf(w).decisions, rec.cardId, "v9.answer.json"), "{ 깨짐");
  assert.equal(live(w, rec), false);
  assert.ok(!injected(w).includes(rec.cardId), "손상된 카드의 결정이 지시문에 들어갔다");
});

test("주입 음성: 저장소를 프로젝트에서 떼면 넣지 않는다", async () => {
  const { w, rec } = await approvedAndMerged();
  run(w.app.db, "DELETE FROM project_repos WHERE root_commit = ?", rootOf(w));
  assert.equal(live(w, rec), false);
  assert.ok(!injected(w).includes(rec.cardId), "떼어 낸 저장소의 결정이 지시문에 들어갔다");
});

test("주입 음성: 같은 결정 줄이 다른 프로젝트 메모리에 있어도 그 프로젝트 질의에는 넣지 않는다", async () => {
  const { w, rec } = await approvedAndMerged();
  const other = createProject(w.app, { name: "옆 프로젝트" }, "test");
  const m = gitMemories(w)[0]!;
  // 같은 ref · 같은 요약 본문을 옆 프로젝트에 심는다(검색 범위만으로 걸러진 것이 아님을 보려고)
  addMemory(w.app, { projectId: other.id, kind: "decision", title: m.title, body: m.body, ref: m.ref }, "test");
  assert.equal(gitMemories(w, other.id).length, 1);
  assert.equal(live(w, rec, other.id), false);
  assert.ok(!injected(w, other.id).includes(rec.cardId), "다른 프로젝트 질의에 이 저장소의 결정이 들어갔다");
  assert.ok(injected(w).includes(rec.cardId), "원래 프로젝트에서는 그대로 들어가야 한다");
});

test("주입: 합친 기록이 있으면 승인 적용은 들어가고(양성), 거절 적용은 기억 줄만 남고 넣지 않는다", async () => {
  const ok = await mergeWorld();
  await decide(ok, "approve");
  await markMerged(ok);
  const okRec = onlyCard(ok);
  assert.equal(live(ok, okRec), true);
  assert.ok(injected(ok).includes(okRec.cardId), "양성 대조: 합친 기록이 있는 승인 적용이 지시문에 없다");

  const no = await mergeWorld();
  await decide(no, "reject");
  await markMerged(no);
  const noRec = onlyCard(no);
  const mems = gitMemories(no);
  assert.equal(mems.length, 1, "거절 적용도 기억 줄은 남는다");
  assert.match(mems[0]!.title, /^결정 카드 - 거절: /);
  assert.equal(live(no, noRec), false);
  assert.ok(!injected(no).includes(noRec.cardId), "거절 적용이 지시문에 들어갔다");
});

test("주입 음성: 접수만 된 답(적용 전)은 기억 줄이 생기지 않고, 줄을 심어도 넣지 않는다", async () => {
  const w = await mergeWorld();
  await decide(w, "approve", false);
  await markMerged(w);
  const rec = onlyCard(w);
  assert.equal(await collectGitDecisions(w.app), 0);
  assert.equal(gitMemories(w).length, 0, "접수만 된 답을 결정 기억으로 남겼다");
  addMemory(w.app, { projectId: w.projectId, kind: "decision", title: `결정 카드 - 승인: 심은 줄 ${rec.cardId}`, body: `[orbit:decision-summary:v1]\n카드: ${rec.cardId} (v1)`, ref: keyOf(w, rec) }, "test");
  assert.equal(live(w, rec), false);
  assert.ok(!injected(w).includes(rec.cardId), "적용 전 답이 지시문에 들어갔다");
});

test("주입 음성: 요약 표식이 없는 git 결정 줄은 효력이 있어도 넣지 않는다 - 틱 수집이 남긴 요약 줄은 넣는다(양성)", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w, "터미널 사람");
  await markMerged(w);
  assert.equal(live(w, rec), true);
  assert.equal(gitMemories(w).length, 0);
  addMemory(w.app, { projectId: w.projectId, kind: "decision", title: `결정 카드 - 승인: 표식 없음 ${rec.cardId}`, body: `카드: ${rec.cardId} (v1)`, ref: keyOf(w, rec) }, "test");
  assert.ok(!injected(w).includes(rec.cardId), "요약 표식 없는 git 결정 줄이 지시문에 들어갔다");
  assert.equal(await collectGitDecisions(w.app), 1);
  assert.ok(injected(w).includes(rec.cardId), "양성 대조: 틱 수집이 남긴 요약 줄이 지시문에 없다");
});

test("공급자 없음: merge 모듈을 읽지 않은 프로세스에서는 git 결정이 늘 효력 없음(false)이다", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const hooks = new URL("../../src/core/hooks.ts", import.meta.url).href;
  const memory = new URL("../../src/memory/memory.ts", import.meta.url).href;
  const ref = `git:${"a".repeat(40)}:card-0123456789ab:v1`;
  const q = { projectId: "prj-x1-0123abcd", repoRoot: "a".repeat(40), cardId: "card-0123456789ab", version: 1 };
  const code = [
    `const h = await import(${JSON.stringify(hooks)});`,
    `const m = await import(${JSON.stringify(memory)});`,
    `const out = [h.gitDecisionLive({}, ${JSON.stringify(q)}), m.decisionStillEffective({}, ${JSON.stringify(ref)}, ${JSON.stringify(q.projectId)})];`,
    // 양성 대조: 공급자를 붙이면 같은 질문이 true 로 바뀐다 - false 가 공급자 없음 때문임을 보인다
    "h.registerGitDecisionLive(() => true);",
    `out.push(m.decisionStillEffective({}, ${JSON.stringify(ref)}, ${JSON.stringify(q.projectId)}));`,
    "process.stdout.write(JSON.stringify(out));",
  ].join("\n");
  const script = join(tmp("orbit-orb535-child-"), "no-provider.mjs");
  writeFileSync(script, code);
  const r = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [false, false, true]);
});

test("주입 음성(Codex r1): main 이 있는 저장소에서 master 에만 합친 기록은 기본 대상이 아니라 넣지 않는다", async () => {
  const w = await mergeWorld();
  await decide(w, "approve");
  assert.equal(oidOf(w.path, "refs/heads/main^{commit}").length > 0, true, "전제: main 이 있다");
  // main 과 master 가 둘 다 있는 저장소 - 기본 대상은 main 하나다
  assert.equal(spawnSync("git", ["-C", w.path, "branch", "master", w.s.base], { encoding: "utf8" }).status, 0);
  await markMerged(w, "refs/heads/master");
  const rec = onlyCard(w);
  assert.equal(live(w, rec), false, "main 이 기본 대상인데 master 기록으로 효력이 생겼다");
  assert.ok(!injected(w).includes(rec.cardId));
  // 양성 대조: 같은 모양의 세계에서 main 에 합친 기록이면 효력이 있다(머지 기록은 한 번만 쓰여 같은 세계를 다시 쓰지 않는다)
  const m = await mergeWorld();
  await decide(m, "approve");
  await markMerged(m, "refs/heads/main");
  assert.equal(live(m, onlyCard(m)), true, "양성 대조: main 기록이면 효력이 있다");
});

test("저장 실패(Codex r1): 프로젝트가 있는데 기억을 못 남기면 '봤다'를 풀어 다음 수집이 다시 남긴다", async () => {
  const w = await mergeWorld();
  const d = { projectId: w.projectId, repoRoot: rootOf(w), repoName: "repo", cardId: "card-0123456789ab", version: 1, answer: "approve", by: "주인", appliedAt: w.app.now().toISOString(), target: { baseCommit: w.s.base, headCommit: w.s.head, tree: oidOf(w.path, `${w.s.head}^{tree}`) } };
  // 기억 원본 파일 자리에 폴더를 두어 쓰기를 실패시킨다
  const file = join(w.app.home, "memory", w.projectId, "memories.jsonl");
  mkdirSync(file, { recursive: true });
  assert.equal(rememberGitDecision(w.app, d), false);
  rmSync(file, { recursive: true, force: true });
  assert.equal(rememberGitDecision(w.app, d), true, "한 번 실패한 카드 버전이 영영 빠졌다");
  assert.equal(rememberGitDecision(w.app, d), false, "같은 카드 버전은 한 번만");
});

test("저장 뒤 실패(Codex d1): 원본 줄은 써졌는데 감사가 실패하면 '봤다'를 풀지 않는다 - 다시 불러도 한 줄", async () => {
  const w = await mergeWorld();
  const d = { projectId: w.projectId, repoRoot: rootOf(w), repoName: "repo", cardId: "card-fedcba987654", version: 1, answer: "approve", by: "주인", appliedAt: w.app.now().toISOString(), target: { baseCommit: w.s.base, headCommit: w.s.head, tree: oidOf(w.path, `${w.s.head}^{tree}`) } };
  w.app.db.exec("CREATE TEMP TRIGGER orb535_fail BEFORE INSERT ON audit WHEN NEW.action = 'memory.add' BEGIN SELECT RAISE(ABORT, 'orb535 audit down'); END");
  rememberGitDecision(w.app, d);
  w.app.db.exec("DROP TRIGGER orb535_fail");
  assert.equal(rememberGitDecision(w.app, d), false, "이미 원본에 남은 카드 버전을 다시 남겼다");
  assert.equal(gitMemories(w).filter((m) => m.ref === `git:${d.repoRoot}:${d.cardId}:v1`).length, 1, "같은 카드 버전이 두 줄");
});

test("반쯤 쓴 줄(Codex d2): 원본에 ref 가 든 끊긴 줄만 있으면 남지 않은 것이다 - '봤다'를 풀어 다음에 다시 남긴다", async () => {
  const w = await mergeWorld();
  const d = { projectId: w.projectId, repoRoot: rootOf(w), repoName: "repo", cardId: "card-0a1b2c3d4e5f", version: 1, answer: "approve", by: "주인", appliedAt: w.app.now().toISOString(), target: { baseCommit: w.s.base, headCommit: w.s.head, tree: oidOf(w.path, `${w.s.head}^{tree}`) } };
  const key = `git:${d.repoRoot}:${d.cardId}:v1`;
  const file = join(w.app.home, "memory", w.projectId, "memories.jsonl");
  mkdirSync(join(w.app.home, "memory", w.projectId), { recursive: true });
  // 디스크가 가득 차 ref 까지만 쓰인 줄 - 그 뒤 쓰기는 실패한다(읽기 전용)
  writeFileSync(file, `{"id":"mem-cut","kind":"decision","ref":${JSON.stringify(key)}\n`);
  chmodSync(file, 0o444);
  try {
    assert.equal(rememberGitDecision(w.app, d), false);
  } finally {
    chmodSync(file, 0o644);
  }
  assert.equal(rememberGitDecision(w.app, d), true, "끊긴 줄을 저장된 기록으로 보고 다시 남기지 않았다");
});

test("reftable 저장소(Codex d2): ref 를 파일로 읽을 수 없으면 기본 대상을 모르니 효력 없음", async () => {
  const { w, rec } = await approvedAndMerged();
  mkdirSync(join(commonDir(w.path), "reftable"), { recursive: true });
  assert.equal(live(w, rec), false, "기본 대상을 모르는데 효력으로 봤다");
});
