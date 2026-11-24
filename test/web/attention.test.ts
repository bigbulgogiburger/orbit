// "지금 할 일"(attention) 시험 — 열린 승인 카드는 답할 권한이 있는 사람에게만 decide, 접수된 답은 apply, 막힌 일감·멈춤 사유가 있는
// 에이전트는 blocked, 24시간 안 실패·보류 run 만 alert, git 카드는 빈틈 → decide → apply → (적용 후 없음) → 새 커밋이면 다시 빈틈.
// 순서는 decide → apply → gap → blocked → alert.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { createAgent, holdAgent, setAgentStatus } from "../../src/org/agents.ts";
import { ensureObserve } from "../../src/observe/store.ts";
import { addPerson, addRepo, createProject, setMember } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { createWork, transitionWork } from "../../src/org/work.ts";
import { type AttentionItem, type AttentionKind, attention } from "../../src/web/attention.ts";
import { answerGitCard, applyGitCard, issueGitCard, cardState } from "../../src/web/gitcards.ts";
import { cardScenario, commit } from "../runner/helpers.ts";
import { cleanup, client, clock, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const T = new Date("2026-10-13T09:00:00.000Z");
const H = 3600 * 1000;
const kinds = (items: AttentionItem[]): AttentionKind[] => items.map((i) => i.kind);
const ORDER: readonly AttentionKind[] = ["decide", "apply", "gap", "blocked", "alert"];

test("ORB-402-21: attention and monitoring use saved links and do not expose their fingerprints", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "t");
  const project = createProject(app, { name: "프로젝트" }, "t");
  const other = createProject(app, { name: "다른 프로젝트" }, "t");
  const local = createWork(app, { projectId: project.id, title: "일반 이슈", externalRef: "observe:prefix-only" }, "t");
  const monitoring = createWork(app, { projectId: project.id, title: "모니터링 이슈", kind: "incident" }, "observe");
  const missing = createWork(app, { projectId: project.id, title: "관계가 빠진 이슈", kind: "incident", externalRef: "observe:missing" }, "observe");
  const conflict = createWork(app, { projectId: project.id, title: "프로젝트가 엇갈린 이슈", kind: "incident" }, "observe");
  const open = createWork(app, { projectId: project.id, title: "막히지 않은 이슈", kind: "incident" }, "observe");
  for (const work of [local, monitoring, missing, conflict]) transitionWork(app, work.id, "blocked", "t");
  ensureObserve(app);
  const link = app.db.prepare("INSERT INTO observe_incidents(project_id,fingerprint,work_item_id,data) VALUES (?,?,?,?)");
  link.run(project.id, "private-fingerprint", monitoring.id, JSON.stringify({ workItemId: monitoring.id }));
  link.run(other.id, "private-conflict", conflict.id, JSON.stringify({ workItemId: conflict.id }));
  link.run(project.id, "private-open", open.id, JSON.stringify({ workItemId: open.id }));
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const read = await api.get("/api/attention");
  assert.equal(read.status, 200);
  const { items } = read.json as { items: AttentionItem[] };
  assert.equal(items.find((i) => i.href === `#/work/${local.id}`)?.workOrigin, "ordinary");
  assert.equal(items.find((i) => i.href === `#/work/${monitoring.id}`)?.workOrigin, "monitoring");
  assert.equal(items.find((i) => i.href === `#/work/${missing.id}`)?.workOrigin, "unknown");
  assert.equal(items.find((i) => i.href === `#/work/${conflict.id}`)?.workOrigin, "unknown");
  assert.doesNotMatch(read.text, /private-fingerprint|private-conflict|prefix-only/);
  const listed = await api.get("/api/work?monitoring=1");
  assert.equal(listed.status, 200);
  assert.deepEqual((listed.json as { items: { id: string }[] }).items.map((item) => item.id).sort(), [monitoring.id, open.id].sort());
  const all = await api.get("/api/work");
  assert.equal((all.json as { counts: { monitoring: number } }).counts.monitoring, 2);
});

test("승인 카드: 열린 카드는 답할 수 있는 사람(owner·구성원 approver)에게만 decide, viewer·남의 approver 에겐 안 보이고, 접수되면 모두에게 apply", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "t");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "t");
  const outsider = addPerson(app, { name: "남", role: "approver" }, "t");
  const member = addPerson(app, { name: "구성원", role: "approver" }, "t");
  const p = createProject(app, { name: "알파" }, "t");
  setMember(app, p.id, member.id, "approver", "t");
  const card = requestUnattendedLocal(app, p.id, true, "t");

  const decideOf = async (who: typeof owner): Promise<AttentionItem[]> => (await attention(app, who)).items.filter((i) => i.kind === "decide");
  assert.deepEqual((await decideOf(owner)).map((i) => i.href), [`#/approvals/${card.id}`]);
  assert.deepEqual((await decideOf(member)).map((i) => i.href), [`#/approvals/${card.id}`]);
  assert.deepEqual((await decideOf(viewer)), [], "viewer 에게 결정이 왔다");
  assert.deepEqual((await decideOf(outsider)), [], "구성원이 아닌 approver 에게 이 프로젝트 결정이 왔다");
  assert.equal((await decideOf(owner))[0]?.mark, "◆ 결정");
  assert.match((await decideOf(owner))[0]?.why ?? "", /권장: 보류/);
  const ws = await serve(app);
  const viewApi = client(ws, await login(app, ws, viewer.id));
  const outsiderFeed = await viewApi.get("/api/attention");
  assert.equal(outsiderFeed.status, 200);
  assert.equal((outsiderFeed.json as { readOnlyDecisions?: AttentionItem[] }).readOnlyDecisions, undefined);
  assert.doesNotMatch(outsiderFeed.text, new RegExp(card.id));
  setMember(app, p.id, viewer.id, "viewer", "t");
  const feed = await viewApi.get("/api/attention");
  assert.equal(feed.status, 200);
  assert.deepEqual((feed.json as { readOnlyDecisions: AttentionItem[] }).readOnlyDecisions.map(i => i.href), [`#/approvals/${card.id}`]);
  assert.equal((await viewApi.get(`/api/approvals/${card.id}`)).status, 200);
  assert.equal((await viewApi.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403);
  assert.equal((await viewApi.post(`/api/approvals/${card.id}/apply`, {})).status, 403);

  receiveApproval(app, { id: card.id, answer: "approve", personId: owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  for (const who of [owner, viewer, outsider]) {
    const a = (await attention(app, who));
    assert.deepEqual(kinds(a.items), ["apply"], `${who.name}: ${JSON.stringify(a.items)}`);
    assert.match(a.items[0]?.why ?? "", /'승인'으로 답했어요 - 적용해야/);
    assert.equal(a.counts.apply, 1);
  }
});

test("막힘·알림: 막힌 이슈와 멈춤 사유가 있는 에이전트는 blocked, 24시간 안의 실패·보류 run 만 alert(오래된 실패·성공은 아님)", async () => {
  const c = clock(T);
  const app = memApp({ now: c.now });
  const owner = addPerson(app, { name: "주인" }, "t");
  const p = createProject(app, { name: "베타" }, "t");
  const w = createWork(app, { projectId: p.id, title: "결제 오류" }, "t");
  createWork(app, { projectId: p.id, title: "그냥 할 일" }, "t");
  transitionWork(app, w.id, "blocked", "t");
  const held = createAgent(app, { name: "beta-lead", projectId: p.id }, "t");
  holdAgent(app, held.id, "budget", "t");
  const paused = createAgent(app, { name: "beta-qa", projectId: p.id, role: "qa" }, "t");
  setAgentStatus(app, paused.id, "paused", "t");

  const ended = (status: "failed" | "held" | "succeeded", ago: number, summary: string): void => {
    c.set(new Date(T.getTime() - ago));
    const r = startRun(app, { kind: "manual", projectId: p.id, agentId: held.id, brain: "fake" });
    endRun(app, r.id, { status, outcome: status, summary });
  };
  ended("failed", 25 * H, "오래된 실패");
  ended("failed", 2 * H, "최근 실패");
  ended("held", 1 * H, "최근 보류");
  ended("succeeded", 0.5 * H, "최근 성공");
  c.set(T);

  const a = (await attention(app, owner));
  const by = (k: AttentionKind): AttentionItem[] => a.items.filter((i) => i.kind === k);
  assert.deepEqual(by("blocked").map((i) => i.title).sort(), ["베타 · 결제 오류", "에이전트 beta-lead"].sort());
  assert.match(by("blocked").find((i) => i.title.startsWith("에이전트"))?.why ?? "", /멈춤: budget/);
  assert.deepEqual(by("alert").map((i) => i.why).sort(), ["보류: 최근 보류", "실패: 최근 실패"].sort());
  assert.ok(!a.items.some((i) => /오래된 실패|최근 성공|그냥 할 일/.test(`${i.title} ${i.why}`)), "보지 않아도 될 것이 올라왔다");
  assert.deepEqual(a.counts, { decide: 0, apply: 0, gap: 0, blocked: 2, alert: 2 });
  assert.equal(a.summary.projects, 1);
  assert.equal(a.summary.agents, 2);
  // 같은 종류 안에서는 최근 것이 먼저다.
  assert.deepEqual(by("alert").map((i) => i.why), ["보류: 최근 보류", "실패: 최근 실패"]);
});

test("git 카드: 증거가 모이면 decide → 발급 후 decide(질문) → 접수되면 apply → 적용되면 없음 → 새 커밋이면 gap, viewer 에게는 decide 가 없다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "t");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "t");
  const p = addRepo(app, { repoDir: s.dir, actor: "t" });
  const repoItems = async (who: typeof owner): Promise<AttentionItem[]> => (await attention(app, who)).items.filter((i) => i.href.startsWith(`#/projects/${p.id}/repos/`));

  assert.deepEqual((await repoItems(owner)).map((i) => [i.kind, i.why]), [["decide", "증거가 모였어요 - 결정 카드를 받으세요"]]);
  assert.deepEqual((await repoItems(viewer)), [], "viewer 에게 git 결정이 왔다");
  assert.equal((await attention(app, viewer)).readOnlyDecisions, undefined, "발급 전의 카드는 열람 줄이 아니다");

  (await issueGitCard(app, s.dir, "t"));
  assert.deepEqual((await repoItems(owner)).map((i) => [i.kind, i.why]), [["decide", "이 변경을 merge 할지 정해 주세요"]] /* ORB-432: 카드 글(해시)은 그대로, 홈 피드에서만 새 말 */);
  assert.deepEqual((await repoItems(viewer)), []);
  assert.equal((await attention(app, viewer)).readOnlyDecisions, undefined, "구성원이 아닌 viewer 에게 저장소 카드가 왔다");
  setMember(app, p.id, viewer.id, "viewer", "t");
  assert.deepEqual((await attention(app, viewer)).readOnlyDecisions?.map(i => [i.kind, i.why]), [["decide", "이 변경을 merge 할지 정해 주세요"]]);

  const st = (await cardState(app, s.dir));
  (await answerGitCard(app, p.id, s.dir, owner, { answer: "approve", seenViewHash: st.viewHash, cardId: st.cardId }));
  for (const who of [owner, viewer]) {
    const items = (await repoItems(who));
    assert.deepEqual(kinds(items), ["apply"], `${who.name}: ${JSON.stringify(items)}`);
    assert.match(items[0]?.why ?? "", /주인 님이 '승인'으로 답했어요/);
  }
  (await applyGitCard(app, p.id, s.dir, "t", { cardId: st.cardId, version: 1 }));
  assert.deepEqual((await repoItems(owner)), [], "적용된 카드가 할 일에 남았다");

  commit(s.dir, { "next.txt": "다음\n" }, "next");
  const after1 = (await repoItems(owner));
  assert.deepEqual(kinds(after1), ["gap"], JSON.stringify(after1));
  assert.match(after1[0]?.why ?? "", /미확인 항목 \d+개/);
});

test("git 카드: 정책이 없어 변경을 읽지 못하는 저장소는 gap 으로 이유를 보인다(조용히 빠지지 않는다)", async () => {
  const s = await cardScenario({ policy: false });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "t");
  addRepo(app, { repoDir: s.dir, actor: "t" });
  const a = (await attention(app, owner));
  assert.deepEqual(kinds(a.items), ["gap"]);
  // ORB-253: 원문 코드(NO_POLICY: …) 대신 무엇을 하면 되는지 쉬운 말로
  assert.match(a.items[0]?.why ?? "", /검사 규칙\(\.orbit\/policy\.json\)이 없어요 - 저장소 화면에서 만드는 법과 예시를 보세요/);
  assert.doesNotMatch(a.items[0]?.why ?? "", /NO_POLICY/);
});

test("순서: decide → apply → gap → blocked → alert, HTTP /api/attention 도 같은 결과를 준다", async () => {
  const c = clock(T);
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home, now: c.now });
  const owner = addPerson(app, { name: "주인" }, "t");
  const repoProject = addRepo(app, { repoDir: s.dir, actor: "t" }); // 영수증 없음 → gap
  const p = createProject(app, { name: "감마" }, "t");
  // 만드는 순서를 일부러 뒤집는다(alert → blocked → apply → decide).
  const r = startRun(app, { kind: "manual", projectId: p.id });
  endRun(app, r.id, { status: "failed", outcome: "x", summary: "실패" });
  const ag = createAgent(app, { name: "gamma-lead", projectId: p.id }, "t");
  holdAgent(app, ag.id, "human", "t");
  const w = createWork(app, { projectId: p.id, title: "막힘" }, "t");
  transitionWork(app, w.id, "blocked", "t");
  const off = requestUnattendedLocal(app, p.id, false, "t");
  receiveApproval(app, { id: off.id, answer: "approve", personId: owner.id, seenViewHash: off.viewHash, channel: "web", identityVerified: true });
  requestUnattendedLocal(app, p.id, true, "t");

  const a = (await attention(app, owner));
  const ks = kinds(a.items);
  assert.deepEqual([...new Set(ks)], ORDER, `종류가 빠졌거나 순서가 틀렸다: ${ks.join(",")}`);
  for (let i = 1; i < ks.length; i++) assert.ok(ORDER.indexOf(ks[i - 1] as AttentionKind) <= ORDER.indexOf(ks[i] as AttentionKind), `순서가 틀렸다: ${ks.join(",")}`);
  assert.ok(a.items.some((i) => i.kind === "gap" && i.projectId === repoProject.id));
  for (const i of a.items) assert.ok(i.mark.length > 0 && i.title.length > 0 && i.href.startsWith("#/"), `기호·제목·길이 빠진 줄: ${JSON.stringify(i)}`);

  const ws = await serve(app);
  const http = await client(ws, await login(app, ws, owner.id)).get("/api/attention");
  assert.equal(http.status, 200, http.text);
  assert.deepEqual(kinds((http.json as { items: AttentionItem[] }).items), ks);
});
