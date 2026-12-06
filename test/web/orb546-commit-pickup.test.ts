// ORB-546 - 대화 「위임」이 이슈를 만든 뒤 위임 시작이 끝날 때까지 그 이슈는 하트비트 자동 집기 대상이 아니다.
// 실제 commit API 를 부르고, 이슈 덩어리가 끝난 직후의 동기 지점(bus "clarify" - 그다음이 await beginDelegate)에서
// 하트비트와 같은 함수(nextPickup · pickupAhead · 이슈 화면 pickupStatus)가 그 이슈를 어떻게 보는지 잰다.
// 막혀야 하는 것: 그 틈에 담당이 그 이슈를 집는 것(시작 카드 · 경고 알림). 풀려야 하는 것: 시작이 끝난 뒤(보류로 끝나도) 보통 이슈처럼.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listApprovals } from "../../src/approvals/approvals.ts";
import { all, one } from "../../src/core/db.ts";
import { DELEGATE_START, delegationDone } from "../../src/delegate/index.ts";
import { PICKUP_STARTING_MS, holdPickupWhileStarting, nextPickup, pickupAhead, pickupStatus, releasePickupHold } from "../../src/heartbeat/pickup-scope.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getAgent, updateAgent } from "../../src/org/agents.ts";
import { getWork } from "../../src/org/work.ts";
import { GOOD_FILL, workDraft, workWorld } from "../clarify/work-helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

after(cleanup);

type View = { id: string; status: string; draft: { title: string; body: string; kind: string; priority: string } | null };
type Turn = { session: View };
type Commit = { workItemId: string; delegate: { runId: string | null; status: string; hold: string | null } };
type Seen = { workId: string; next: string | null; ahead: number | null; status: ReturnType<typeof pickupStatus> };
type Ev = { topic: string; id?: string; held: boolean };

async function web(o: Parameters<typeof workWorld>[0] = {}) {
  const w = await workWorld({ replies: { "작은 일": workDraft({ title: "README 설치 절" }, GOOD_FILL) }, ...o });
  // 담당(리드)이 새 이슈를 스스로 가져오게 - UAT 에서 틈에 집은 것과 같은 설정
  updateAgent(w.app, w.agent.id, getAgent(w.app, w.agent.id).version, { autoPickup: true }, "test");
  const ws = await serve(w.app);
  return { ...w, o: client(ws, await login(w.app, ws, w.owner.id)) };
}

/** 대화를 초안까지 끌고 가 commit 하고, 이슈 덩어리 직후의 동기 지점에서 자동 집기가 본 것을 같이 돌려준다. */
async function commitAndWatch(w: Awaited<ReturnType<typeof web>>, o: { noBudget?: boolean } = {}): Promise<{ out: Commit; seen: Seen[]; events: Ev[] }> {
  const r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "작은 일: README 에 설치 방법" })).json as Turn;
  assert.equal(r.session.status, "drafted", JSON.stringify(r));
  // 대화는 끝났고 위임 시작만 예산 입장 검사에 막히게 - 초안 뒤에 예산을 지운다(위임은 보류로 끝나고 이슈는 할 일로 남는다).
  if (o.noBudget === true) w.app.db.prepare("DELETE FROM budgets").run();
  const seen: Seen[] = [];
  const events: Ev[] = [];
  const off = w.app.bus.on((e) => {
    // 신호를 낸 순간 표지가 아직 있었는지 - 표지를 푼 뒤에 낸 신호여야 화면이 풀린 상태를 읽는다.
    events.push({ topic: e.topic, ...(e.id === undefined ? {} : { id: e.id }), held: e.id !== undefined && one(w.app.db, "SELECT 1 FROM heartbeat_meta WHERE key = ?", `pickup-starting:${e.id}`) !== undefined });
    if (e.topic !== "clarify" || e.id !== r.session.id) return;
    const row = one<{ work_item_id: string | null }>(w.app.db, "SELECT work_item_id FROM clarify_sessions WHERE id = ?", r.session.id);
    const workId = row?.work_item_id ?? null;
    if (workId === null) return;
    const lead = getAgent(w.app, w.agent.id);
    seen.push({
      workId,
      next: nextPickup(w.app, w.project.id, lead)?.work.id ?? null,
      ahead: pickupAhead(w.app, w.project.id, lead, workId),
      status: pickupStatus(w.app, getWork(w.app, workId)),
    });
  });
  try {
    const d = r.session.draft!;
    const c = await w.o.post(`/api/clarify/${r.session.id}/commit`, { title: d.title, body: d.body, kind: d.kind, priority: d.priority });
    assert.equal(c.status, 200, c.text);
    return { out: c.json as Commit, seen, events };
  } finally {
    off();
  }
}

const startCards = (w: { app: Awaited<ReturnType<typeof web>>["app"] }, workId: string) => listApprovals(w.app, { kind: DELEGATE_START }).filter((a) => a.subjectKey === workId);
const cardNotices = (w: { app: Awaited<ReturnType<typeof web>>["app"]; project: { id: string } }) =>
  listNotifications(w.app, { projectId: w.project.id }).filter((n) => n.kind === "approval.new" || n.kind === "delegate.held");
const holds = (w: { app: Awaited<ReturnType<typeof web>>["app"] }) => all(w.app.db, "SELECT key FROM heartbeat_meta WHERE key LIKE 'pickup-starting:%'");

test("reject: 대화 위임이 이슈를 만든 뒤 위임 시작 전 틈에 담당이 그 이슈를 집지 않아요 - 시작 카드 · 알림 0", async () => {
  const w = await web();
  const { out, seen } = await commitAndWatch(w);
  assert.equal(seen.length, 1, "이슈 덩어리 직후의 동기 지점을 한 번 봤다");
  const s = seen[0]!;
  assert.equal(s.workId, out.workItemId);
  assert.equal(s.next, null, "틈에 하트비트가 그 이슈를 집을 차례로 봤다");
  assert.equal(s.ahead, null, "틈에 그 이슈를 집기 줄에 세웠다");
  assert.deepEqual(s.status, { by: null, why: "대화에서 위임을 시작하는 중이에요" });
  assert.equal(out.delegate.status, "running", JSON.stringify(out.delegate));
  assert.deepEqual(startCards(w, out.workItemId), []);
  assert.deepEqual(cardNotices(w), []);
  assert.deepEqual(holds(w), [], "시작이 끝났는데 표지가 남았다");
  const done = out.delegate.runId === null ? null : delegationDone(out.delegate.runId);
  if (done !== null) await done;
});

test("위임 시작이 보류로 끝나도 표지는 풀려요 - 그 뒤는 보통 할 일처럼 담당이 가져가요", async () => {
  const w = await web();
  const { out, seen, events } = await commitAndWatch(w, { noBudget: true });
  assert.notEqual(out.delegate.status, "running", JSON.stringify(out.delegate));
  assert.equal(seen[0]?.next, null, "틈에는 집지 않는다");
  assert.equal(getWork(w.app, out.workItemId).status, "todo");
  assert.deepEqual(holds(w), [], "보류로 끝났는데 표지가 남았다");
  // 표지를 푼 뒤 이슈 변경 신호가 한 번 더 나가야 열린 이슈 화면이 '시작하는 중'을 다시 읽는다.
  const gap = events.findIndex((e) => e.topic === "clarify");
  assert.ok(gap >= 0);
  assert.ok(events.slice(gap + 1).some((e) => e.topic === "work" && e.id === out.workItemId && !e.held), "표지를 풀고 이슈 변경 신호를 내지 않았다");
  const lead = getAgent(w.app, w.agent.id);
  assert.equal(nextPickup(w.app, w.project.id, lead)?.work.id, out.workItemId, "끝난 뒤에도 집기 대상에서 빠져 있다");
  assert.equal(pickupStatus(w.app, getWork(w.app, out.workItemId))?.by, lead.id);
});

test("기한이 지난 표지는 집기를 막지 않아요 - 표지를 지우기 전에 프로세스가 멈춘 경우", async () => {
  const w = await web();
  const { out } = await commitAndWatch(w, { noBudget: true });
  w.app.db.prepare("INSERT INTO heartbeat_meta (key, value) VALUES (?, ?)").run(`pickup-starting:${out.workItemId}`, JSON.stringify({ until: new Date(w.app.now().getTime() - 1000).toISOString() }));
  const lead = getAgent(w.app, w.agent.id);
  assert.equal(nextPickup(w.app, w.project.id, lead)?.work.id, out.workItemId);
  w.app.db.prepare("UPDATE heartbeat_meta SET value = ? WHERE key = ?").run(JSON.stringify({ until: new Date(w.app.now().getTime() + 60_000).toISOString() }), `pickup-starting:${out.workItemId}`);
  assert.equal(nextPickup(w.app, w.project.id, lead), null, "기한 안의 표지는 집기를 막는다");
});

test("같은 프로세스에서 위임을 시작하는 중이면 기한이 지나도 집지 않아요 - 요청이 끝나 표지를 풀면 집어요", async () => {
  const w = await web();
  const { out } = await commitAndWatch(w, { noBudget: true });
  const lead = getAgent(w.app, w.agent.id);
  holdPickupWhileStarting(w.app, out.workItemId);
  w.app.db.prepare("UPDATE heartbeat_meta SET value = ? WHERE key = ?").run(JSON.stringify({ until: new Date(w.app.now().getTime() - PICKUP_STARTING_MS).toISOString() }), `pickup-starting:${out.workItemId}`);
  assert.equal(nextPickup(w.app, w.project.id, lead), null, "살아 있는 요청의 표지가 기한 때문에 풀렸다");
  releasePickupHold(w.app, out.workItemId);
  assert.equal(nextPickup(w.app, w.project.id, lead)?.work.id, out.workItemId);
});
