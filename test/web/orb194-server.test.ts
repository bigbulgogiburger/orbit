// ORB-194 서버 쪽 — 실제 임시 저장소에서: 카드 화면의 효력과 머지 게이트의 효력이 같은가, 위임 후보 카드가 홈 "결정"에 오는가, 병합 기록이 그 head 에만 붙는가.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { delegate } from "../../src/delegate/index.ts";
import type { GateResult } from "../../src/merge/gate.ts";
import { mergeGate } from "../../src/merge/gate.ts";
import { addPerson, setMember } from "../../src/org/projects.ts";
import { type Run, listRuns } from "../../src/org/runs.ts";
import { transitionWork } from "../../src/org/work.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { receiveAnswer } from "../../src/runner/decisions.ts";
import { git, gitSpawns } from "../../src/runner/git.ts";
import { type AttentionItem, attention, attentionAsync } from "../../src/web/attention.ts";
import { answerGitCard, applyGitCard, assessFor, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import { decisionBadge } from "../../ui/src/lib/merge-gate.ts";
import { cleanup as delegateCleanup, runOf, stubAdmissions, world } from "../delegate/helpers.ts";
import { IDENTITY, decide, mergeWorld, oidOf } from "../merge/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

stubAdmissions();
after(cleanup);
after(delegateCleanup);

// ── A. 카드 화면 = 머지 게이트 ──

/** CLI `card answer --unverified` 처럼 신원 미확인으로 접수하고, 적용까지 한다. */
async function appliedAnswer(answer: "approve" | "reject", identityVerified: boolean) {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const { s, app, projectId, path } = w;
  const issued = await issueGitCard(app, path, "t", { head: s.head, base: s.base });
  const { ctx, a } = await assessFor(app, path, s.head, s.base);
  assert.ok(a.ok);
  const r = receiveAnswer(ctx.store, { cardId: a.cardId, version: issued.version, answer, by: { name: "터미널", identityVerified }, channel: "cli", current: a.current, seenViewHash: a.hash, now: app.now() });
  assert.ok(r.ok, JSON.stringify(r));
  await applyGitCard(app, projectId, path, "t", { cardId: a.cardId, version: issued.version, head: s.head, base: s.base });
  const card = await cardState(app, path, s.head, s.base);
  const latest = card.versions?.find((v) => v.version === card.latest);
  assert.ok(latest !== undefined);
  return { latest, gate: await mergeGate(app, { projectId, path, head: s.head, base: s.base }) };
}

test("ORB-194-A: 신원 미확인으로 적용한 승인 - 서버가 신원 값을 내려주고, 카드도 게이트도 효력 없음(IDENTITY_UNVERIFIED)", async () => {
  const { latest, gate } = await appliedAnswer("approve", false);
  assert.equal(latest.identityVerified, false);
  assert.equal(gate.evidence?.decision.effective, false);
  assert.ok(gate.reasons.includes("IDENTITY_UNVERIFIED"), gate.reasons.join(","));
  assert.equal(decision.isEffective(latest), gate.evidence?.decision.effective);
  assert.equal(decision.cardStatusText(decision.cardStatusOf(latest, latest.issuedViewHash)).title, "적용됨 · 효력 없음");
});

test("ORB-194-A: 대조 - 신원 확인으로 적용한 승인은 카드도 게이트도 효력 있음(PASS)", async () => {
  const { latest, gate } = await appliedAnswer("approve", true);
  assert.equal(latest.identityVerified, true);
  assert.equal(gate.evidence?.decision.effective, true);
  assert.equal(gate.verdict, "PASS", JSON.stringify(gate.explain));
  assert.equal(decision.isEffective(latest), gate.evidence?.decision.effective);
});

test("ORB-194-A: 신원 미확인 거절 - 게이트는 신원과 무관하게 막고(REJECTED), 카드도 효력 있음(막음)으로 같은 말을 한다", async () => {
  const { latest, gate } = await appliedAnswer("reject", false);
  assert.ok(gate.reasons.includes("REJECTED"), gate.reasons.join(","));
  assert.equal(gate.verdict, "HOLD");
  assert.equal(latest.identityVerified, false);
  assert.equal(decision.isEffective(latest), true);
  const text = decision.cardStatusText(decision.cardStatusOf(latest, latest.issuedViewHash));
  assert.equal(text.title, "적용됨 · 효력 있음");
  assert.match(text.detail, /신원을 확인하지 못한 답이지만 거절은 안전을 위해 그대로 막아요/);
  assert.ok(gate.evidence !== null);
  assert.deepEqual(decisionBadge(gate.evidence.decision), { tone: "bad", text: "카드 거절 · 막음" }, "판정 뱃지와 말이 어긋나지 않는다");
});

test("ORB-194-A: 웹으로 답한 카드는 신원 확인됨 값이 내려온다", async () => {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  await decide(w);
  const card = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.equal(card.versions?.[0]?.identityVerified, true);
});

test("ORB-194-A: 신원 미확인 답의 홈 '적용 대기' 줄은 적용하면 효력이 생긴다고 하지 않는다", async () => {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const { s, app, path, owner } = w;
  const issued = await issueGitCard(app, path, "t", { head: s.head, base: s.base });
  const { ctx, a } = await assessFor(app, path, s.head, s.base);
  assert.ok(a.ok);
  assert.ok(receiveAnswer(ctx.store, { cardId: a.cardId, version: issued.version, answer: "approve", by: { name: "터미널", identityVerified: false }, channel: "cli", current: a.current, seenViewHash: a.hash, now: app.now() }).ok);
  const item = (await attention(app, owner)).items.find((i) => i.kind === "apply");
  assert.ok(item !== undefined);
  assert.match(item.why, /신원을 확인하지 못한 답/);
  assert.doesNotMatch(item.why, /적용해야 효력이 생긴다/);
});

// ── B. 위임 후보 카드가 홈 "결정"으로 ──

async function candidateWorld() {
  const w = world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test"); // 실제 예산 입장 검사가 붙어 있다(미설정은 통과가 아니다)
  const r = await delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" });
  assert.equal(r.outcome, "candidate", `${r.outcome} ${r.hold ?? ""}`);
  const run: Run = runOf(w.app, r.runId);
  const head = String(run.refs.commit);
  const base = String(run.refs.base);
  const root = w.project.repos[0]?.rootCommit as string;
  const candidates = async (who = w.owner): Promise<AttentionItem[]> => (await attention(w.app, who)).items.filter((i) => i.href.includes(`head=${head}`));
  return { ...w, run, head, base, root, candidates };
}

test("ORB-194-B: 위임이 끝나면 후보 카드가 홈 결정에 세어지고, 링크는 그 후보 범위의 카드를 연다 - 처음과 비동기 길이 같다", async () => {
  const w = await candidateWorld();
  const a = await attention(w.app, w.owner);
  assert.equal(a.counts.decide, 1, JSON.stringify(a.items));
  const item = a.items.find((i) => i.kind === "decide");
  assert.equal(item?.href, `#/projects/${w.project.id}/repos/${w.root}?head=${w.head}&base=${w.base}`);
  assert.match(item?.title ?? "", new RegExp(`위임 후보 ${w.head.slice(0, 12)}`));
  assert.deepEqual(await attentionAsync(w.app, w.owner), a);
});

test("ORB-194-B: 결정 권한이 없는 사람에게는 세지 않는다(지금 권한 규칙 그대로)", async () => {
  const w = await candidateWorld();
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "t");
  const outsider = addPerson(w.app, { name: "남", role: "approver" }, "t");
  const member = addPerson(w.app, { name: "구성원", role: "approver" }, "t");
  setMember(w.app, w.project.id, member.id, "approver", "t");
  assert.deepEqual(await w.candidates(viewer), []);
  assert.deepEqual(await w.candidates(outsider), []);
  assert.deepEqual((await w.candidates(member)).map((i) => i.kind), ["decide"]);
});

test("ORB-194-B: 답이 접수되면 적용 대기로, 적용되면 더 이상 기다리는 결정이 아니다", async () => {
  const w = await candidateWorld();
  const st = await cardState(w.app, w.dir, w.head, w.base);
  await answerGitCard(w.app, w.project.id, w.dir, w.owner, { answer: "approve", seenViewHash: st.viewHash, cardId: st.cardId, head: w.head, base: w.base });
  assert.deepEqual((await w.candidates()).map((i) => i.kind), ["apply"]);
  await applyGitCard(w.app, w.project.id, w.dir, "t", { cardId: st.cardId, version: 1, head: w.head, base: w.base });
  const a = await attention(w.app, w.owner);
  assert.deepEqual(await w.candidates(), []);
  assert.equal(a.counts.decide, 0, JSON.stringify(a.items));
});

test("ORB-194-B: 낡은 카드(정책이 바뀜)는 기다리는 결정으로 세지 않고 지금 규칙대로 미확인 항목으로 보인다", async () => {
  const w = await candidateWorld();
  pinPolicy(w.home, w.root, `${readFileSync(join(w.dir, ".orbit", "policy.json"), "utf8")}\n`);
  const a = await attention(w.app, w.owner);
  assert.equal(a.counts.decide, 0, JSON.stringify(a.items));
  assert.deepEqual((await w.candidates()).map((i) => i.kind), ["gap"]);
});

test("ORB-194-B: 검토 중이 아닌 이슈의 후보는 세지 않는다", async () => {
  const w = await candidateWorld();
  transitionWork(w.app, w.work.id, "done", "t");
  assert.deepEqual(await w.candidates(), []);
});

test("ORB-194-B: 기본 범위와 같은 카드면 두 번 세지 않는다", async () => {
  const w = await candidateWorld();
  git(w.dir, ["switch", "-q", `orbit/${w.work.id}`]);
  const a = await attention(w.app, w.owner);
  assert.equal(a.items.filter((i) => i.kind === "decide").length, 1, JSON.stringify(a.items));
});

test("ORB-194-B: 후보를 세는 길에 이벤트 루프를 막는 동기 git 이 없다", async () => {
  const w = await candidateWorld();
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  try {
    assert.equal((await w.candidates()).length, 1);
    assert.deepEqual(sync, [], "동기 git 을 불렀다");
  } finally {
    gitSpawns.sync = null;
  }
  assert.equal(listRuns(w.app, { projectId: w.project.id, kind: "delegate", status: "succeeded" }).length, 1);
});

// ── C. 병합 기록을 그 head 에만 ──

async function mergedWorld() {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const ws = await serve(w.app);
  const own = client(ws, await login(w.app, ws, w.owner.id));
  const root = w.project.repos[0]?.rootCommit as string;
  const url = `/api/projects/${w.projectId}/repos/${root}/merge-gate`;
  await decide(w);
  const g = (await own.get(`${url}?head=${w.s.head}&base=${w.s.base}`)).json as GateResult;
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const res = await own.post(`/api/projects/${w.projectId}/repos/${root}/merge`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash });
  assert.equal(res.status, 200, res.text);
  return { ...w, own, url, newOid: (res.json as { newOid: string }).newOid };
}
type Merged = GateResult & { mergedRecord?: { targetRef: string; newOid: string; at: string } | null };

test("ORB-194-C: merge 뒤 기본 범위(base 가 head 로 바뀌어 change 가 달라져도)로 다시 봐도 그 head 의 merge 기록이 온다", async () => {
  const w = await mergedWorld();
  const g = (await w.own.get(w.url)).json as Merged;
  assert.equal(g.head, w.s.head);
  assert.ok(g.blockers.some((b) => b.code === "ALREADY_MERGED"));
  assert.equal(g.verdict, "HOLD");
  assert.equal(g.mergedRecord?.newOid, w.newOid);
  assert.equal(g.mergedRecord?.targetRef, "refs/heads/main");
  assert.match(g.mergedRecord?.at ?? "", /^\d{4}-\d{2}-\d{2}T/);
});

test("ORB-194-C: 후보 범위(head·base)로 봐도 같은 기록이 온다", async () => {
  const w = await mergedWorld();
  const g = (await w.own.get(`${w.url}?head=${w.s.head}&base=${w.s.base}`)).json as Merged;
  assert.equal(g.mergedRecord?.newOid, w.newOid);
});

test("ORB-194-C: 판정 값은 서버 판정 그대로다(응답에 기록이 더해질 뿐)", async () => {
  const w = await mergedWorld();
  const g = (await w.own.get(w.url)).json as Merged;
  const direct = await mergeGate(w.app, { projectId: w.projectId, path: w.path });
  assert.deepEqual([g.verdict, g.reasons, g.blockers, g.gateHash], [direct.verdict, direct.reasons, direct.blockers, direct.gateHash]);
  assert.equal("mergedRecord" in direct, false, "게이트 결과 자체는 바뀌지 않는다");
});

test("ORB-194-C: 대상 branch 에 들어 있어도 Orbit 이 그 head 를 합친 기록이 아니면 기록을 주지 않는다", async () => {
  const w = await mergedWorld();
  // base 커밋은 main 에 들어 있지만(ALREADY_MERGED) 이 병합의 head 는 아니다 — 다른 병합의 commit·시각을 붙이면 안 된다.
  const g = (await w.own.get(`${w.url}?head=${w.s.base}&base=${w.s.base}`)).json as Merged;
  assert.ok(g.blockers.some((b) => b.code === "ALREADY_MERGED"), JSON.stringify(g.blockers));
  assert.equal(g.mergedRecord, null);
});

test("ORB-194-C: 한 번도 합친 적 없는 변경과 다른 대상 가지에는 기록이 없다", async () => {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const ws = await serve(w.app);
  const own = client(ws, await login(w.app, ws, w.owner.id));
  const root = w.project.repos[0]?.rootCommit as string;
  const url = `/api/projects/${w.projectId}/repos/${root}/merge-gate`;
  assert.equal(((await own.get(url)).json as Merged).mergedRecord, null, "아직 합치지 않음");

  await decide(w);
  const g = (await own.get(`${url}?head=${w.s.head}&base=${w.s.base}`)).json as GateResult;
  assert.equal((await own.post(`/api/projects/${w.projectId}/repos/${root}/merge`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash })).status, 200);
  git(w.path, ["branch", "release", oidOf(w.path, "refs/heads/main")], { configs: IDENTITY });
  const other = (await own.get(`${url}?target=release`)).json as Merged;
  assert.ok(other.blockers.some((b) => b.code === "ALREADY_MERGED"), JSON.stringify(other.blockers));
  assert.equal(other.mergedRecord, null, "release 에 합친 기록은 없다");
});
