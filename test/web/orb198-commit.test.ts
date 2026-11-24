// ORB-198 일감 대화 → 맡기기(commit) — 진짜 makeApp + bootstrap(memApp) + 웹 서버. 시험용 두뇌(fake)로 채팅 → 초안 → commit → 일감 + 위임 run.
// 막혀야 하는 것: 맡기기 전 일감·위임 run, viewer·결정 권한 없는 사람의 시작·턴·맡기기(403), CSRF 없는 요청, 두 번째 맡기기·초안 전 맡기기(409),
// 본문에 담당·자동 시작 같은 칸(400), 비밀 원문이 DB·감사·run·일감 본문에 남는 것.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, approvalViewHash, issueApproval } from "../../src/approvals/approvals.ts";
import { createBudget, usageOfBudget } from "../../src/budget/budget.ts";
import { all, one, run } from "../../src/core/db.ts";
import { createSession, ensureClarify, saveSession } from "../../src/clarify/store.ts";
import { delegationDone, proposeDelegateStart } from "../../src/delegate/index.ts";
import { DELEGATE_START, START_OPTIONS, snapshotFor } from "../../src/delegate/start-card.ts";
import type { Notification } from "../../src/notify/notify.ts";
import { updateAgent } from "../../src/org/agents.ts";
import { addPerson } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { ask, seen } from "../clarify/helpers.ts";
import { GOOD_FILL, answer, workDraft, workWorld } from "../clarify/work-helpers.ts";
import { call, cleanup, client, login, serve } from "./helpers.ts";

after(cleanup);

test("RVP13-1 legacy chat is masked in detail, list and the next model prompt", async () => {
  const w = await web();
  const actor = `person:${w.owner.id}`;
  const session = createSession(w.app, { purpose: "work", projectId: w.project.id, agentId: w.agent.id, brain: "reader" }, actor);
  const token = mintLoginToken(w.app, w.owner.id);
  const shaped = "L".repeat(32);
  session.asked = 4;
  session.chat = [{ role: "human", text: `old chat: ${token}` }];
  session.slots = { goal: `old goal: http://localhost:4747/login?t=${shaped}` };
  assert.equal(saveSession(w.app, session, null), true);
  const stored = () => one<{ data: string }>(w.app.db, "SELECT data FROM clarify_sessions WHERE id = ?", session.id)!.data;
  const before = stored();
  const path = `/api/clarify/${session.id}`;
  for (const response of [
    await w.o.get(path),
    await w.o.get(`/api/clarify?purpose=work&agentId=${w.agent.id}`),
  ]) {
    assert.equal(response.status, 200);
    assert.match(response.text, /old chat: \*\*\*/);
    assert.match(response.text, /old goal: http:\/\/localhost:4747\/login\?t=\*\*\*/);
    assert.equal(response.text.includes(token) || response.text.includes(shaped), false);
  }
  assert.equal(stored(), before);
  const count = seen.length;
  const next = await w.o.post(`${path}/turn`, { text: "next message" });
  assert.equal(next.status, 200);
  assert.equal(seen.length, count + 1);
  const prompt = seen.at(-1)!.prompt;
  assert.match(prompt, /old chat: \*\*\*/);
  assert.match(prompt, /old goal: http:\/\/localhost:4747\/login\?t=\*\*\*/);
  assert.match(prompt, /next message/);
  assert.equal(prompt.includes(token) || prompt.includes(shaped), false);
  const saved = JSON.parse(stored()) as { chat: { text: string; summary?: boolean }[]; slots: { goal: string } };
  assert.equal(saved.chat[0]?.text === session.chat[0]!.text && saved.slots.goal === session.slots.goal, true, "the next turn preserves stored history");
  const summary = saved.chat.find((line) => line.summary);
  assert.ok(summary);
  assert.equal(summary.text.includes(shaped), false, "a new summary copied a credential from a legacy slot");
});

for (const surface of ["detail", "lists", "delegate", "priority"] as const) {
  test(`RVP13-1 legacy issue text is masked at ${surface}`, async () => {
    const w = await web();
    const token = mintLoginToken(w.app, w.owner.id);
    const shaped = "C".repeat(32);
    const item = createWork(w.app, { projectId: w.project.id, title: "placeholder", assigneeAgentId: w.agent.id }, "test");
    const title = `legacy title: ${token}`;
    const body = `legacy body: x-orbit-csrf: ${shaped}`;
    run(w.app.db, "UPDATE work_items SET title = ?, body = ? WHERE id = ?", title, body, item.id);
    const path = `/api/work/${item.id}`;
    const stored = () => one<{ title: string; body: string; priority: string }>(w.app.db, "SELECT title, body, priority FROM work_items WHERE id = ?", item.id);
    const before = stored();
    let text: string;
    if (surface === "detail") {
      updateAgent(w.app, w.agent.id, w.agent.version, { autoPickup: true }, "test");
      const next = createWork(w.app, { projectId: w.project.id, title: "Earlier in the queue", priority: "P1" }, "test");
      run(w.app.db, "UPDATE work_items SET title = ? WHERE id = ?", `earlier issue: ${token}`, next.id);
      const result = await w.o.get(path);
      assert.equal(result.status, 200);
      const detail = result.json as { pickup: { after: { id: string; title: string } } };
      assert.equal(detail.pickup.after.id, next.id);
      assert.equal(detail.pickup.after.title.includes(token), false, "the next issue's title leaked a credential in the detail response");
      assert.equal(detail.pickup.after.title, "earlier issue: ***");
      text = result.text;
      assert.deepEqual(stored(), before);
    } else if (surface === "lists") {
      const items = await w.o.get(`/api/work?projectId=${w.project.id}`);
      const project = await w.o.get(`/api/projects/${w.project.id}`);
      assert.equal(items.status, 200);
      assert.equal(project.status, 200);
      for (const response of [items, project]) {
        assert.equal(response.text.includes(token) || response.text.includes(shaped), false);
        assert.match(response.text, /legacy title: \*\*\*/);
        assert.match(response.text, /legacy body: x-orbit-csrf: \*\*\*/);
      }
      assert.deepEqual(stored(), before);
      text = items.text;
    } else if (surface === "delegate") {
      const count = seen.length;
      const result = await w.o.post(`${path}/delegate`, { version: item.version });
      assert.equal(result.status, 200);
      const started = result.json as { runId: string; status: string };
      assert.equal(started.status, "running");
      await settle(started.runId);
      assert.equal(seen.length, count + 1);
      text = seen.at(-1)!.prompt;
      assert.deepEqual(stored(), before);
    } else {
      const result = await w.o.patch(path, { version: item.version, priority: "P2" });
      assert.equal(result.status, 200);
      const row = stored()!;
      assert.equal(row.priority, "P2");
      assert.equal(row.title === title && row.body === body, true, "priority patch rewrote the stored issue text");
      text = result.text;
    }
    assert.equal(text.includes(token) || text.includes(shaped), false);
    assert.match(text, /legacy title: \*\*\*/);
    assert.match(text, /legacy body: x-orbit-csrf: \*\*\*/);
  });
}

for (const field of ["assigneeAgentId", "title", "body"] as const) {
  test(`RVU-6b patching ${field} masks the response and writes only the requested issue text`, async () => {
    const w = await web();
    const item = createWork(w.app, { projectId: w.project.id, title: "placeholder" }, "test");
    const legacyTitle = `Legacy title /login?t=${"L".repeat(32)}`;
    const legacyBody = `Legacy body x-orbit-csrf: required\n/login?t=${"B".repeat(32)}`;
    run(w.app.db, "UPDATE work_items SET title = ?, body = ? WHERE id = ?", legacyTitle, legacyBody, item.id);
    w.app.db.exec(`
      CREATE TEMP TABLE work_text_updates (field TEXT);
      CREATE TEMP TRIGGER watch_work_title AFTER UPDATE OF title ON work_items
        BEGIN INSERT INTO work_text_updates VALUES ('title'); END;
      CREATE TEMP TRIGGER watch_work_body AFTER UPDATE OF body ON work_items
        BEGIN INSERT INTO work_text_updates VALUES ('body'); END;
    `);

    const changedText = `Edited text /login?t=${"N".repeat(32)}`;
    const maskedEdit = "Edited text /login?t=***";
    const assignee = field === "assigneeAgentId" ? w.agent.id : null;
    const result = await w.o.patch(`/api/work/${item.id}`, {
      version: item.version,
      [field]: field === "assigneeAgentId" ? assignee : changedText,
    });

    assert.equal(result.status, 200, result.text);
    const stored = getWork(w.app, item.id);
    assert.deepEqual(
      { title: stored.title, body: stored.body, assignee: stored.assigneeAgentId, version: stored.version },
      {
        title: field === "title" ? maskedEdit : legacyTitle,
        body: field === "body" ? maskedEdit : legacyBody,
        assignee,
        version: item.version + 1,
      },
    );
    const writtenFields = all<{ field: string }>(w.app.db, "SELECT field FROM work_text_updates").map((row) => row.field);
    assert.deepEqual(writtenFields, field === "assigneeAgentId" ? [] : [field]);
    assert.deepEqual(result.json, {
      ...stored,
      title: field === "title" ? maskedEdit : "Legacy title /login?t=***",
      body: field === "body" ? maskedEdit : "Legacy body x-orbit-csrf: required\n/login?t=***",
    });
  });
}

for (const surface of ["transition", "attention", "start card"] as const) {
  test(`FX14b RVS-2 masks legacy issue credentials in ${surface}`, async () => {
    const w = await web();
    const values = ["L".repeat(32), "C".repeat(32), "H".repeat(32)];
    const [link, cookie, csrf] = values;
    const title = `old title /login?t=${link} orbit_sid_4747=${cookie} x-orbit-csrf: ${csrf}`;
    const body = `old body\nhttp://localhost:4747/login?t=${link}\norbit_sid_4747=${cookie}\nx-orbit-csrf: ${csrf}`;
    const maskedTitle = "old title /login?t=*** orbit_sid_4747=*** x-orbit-csrf: ***";
    const maskedBody = "old body\nhttp://localhost:4747/login?t=***\norbit_sid_4747=***\nx-orbit-csrf: ***";
    const item = createWork(w.app, { projectId: w.project.id, title: "placeholder", assigneeAgentId: w.agent.id }, "test");
    run(w.app.db, "UPDATE work_items SET title = ?, body = ? WHERE id = ?", title, body, item.id);
    const path = `/api/work/${item.id}`;
    if (surface === "transition") {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await w.o.post(`${path}/transition`, { status: "blocked" });
        assert.equal(response.status, 200);
        for (const value of values) assert.equal(response.text.includes(value), false, "transition leaked an Orbit credential");
        assert.deepEqual(response.json, { ...getWork(w.app, item.id), title: maskedTitle, body: maskedBody });
        assert.equal(getWork(w.app, item.id).version, item.version + 1);
      }
    } else if (surface === "attention") {
      const ordinary = createWork(w.app, { projectId: w.project.id, title: "ordinary blocked issue" }, "test");
      run(w.app.db, "UPDATE work_items SET status = 'blocked' WHERE id IN (?, ?)", item.id, ordinary.id);
      const response = await w.o.get("/api/attention");
      assert.equal(response.status, 200);
      for (const value of values) assert.equal(response.text.includes(value), false, "attention leaked an Orbit credential");
      const { items } = response.json as { items: { kind: string; href: string; title: string; workOrigin?: string }[] };
      const issue = items.find((entry) => entry.href === `#/work/${item.id}`);
      assert.equal(issue?.kind, "blocked");
      assert.equal(issue?.workOrigin, "ordinary");
      assert.equal(issue?.title, `${w.project.name} · ${maskedTitle}`);
      assert.equal(items.find((entry) => entry.href === `#/work/${ordinary.id}`)?.title, `${w.project.name} · ordinary blocked issue`);
    } else {
      const { approval } = proposeDelegateStart(w.app, { workItemId: item.id, actor: w.actor });
      assert.ok(approval);
      const response = await w.o.get(`/api/approvals/${approval.id}`);
      assert.equal(response.status, 200);
      for (const value of values) assert.equal(response.text.includes(value), false, "new start card leaked an Orbit credential");
      assert.ok(approval.body.includes(maskedTitle));
      const stored = one<{ title: string; body: string }>(w.app.db, "SELECT title, body FROM approvals WHERE id = ?", approval.id)!;
      for (const value of values) assert.equal((stored.title + stored.body).includes(value), false, "new start card stored an Orbit credential");
    }
    const stored = getWork(w.app, item.id);
    assert.equal(stored.title === title && stored.body === body, true, "the legacy issue text changed in storage");
  });
}

test("FX14b RVS-2 masks already stored issue notices in the feed and notification list", async () => {
  const w = await web();
  const work = createWork(w.app, { projectId: w.project.id, title: "old issue" }, "test");
  const cookie = "C".repeat(32);
  const csrf = "H".repeat(32);
  const title = `old issue orbit_sid_4747=${cookie}`;
  const body = `old detail x-orbit-csrf: ${csrf}`;
  run(w.app.db, "INSERT INTO notifications (id, project_id, kind, severity, title, body, ref, at) VALUES (?, ?, 'delegate.held', 'warn', ?, ?, ?, ?)",
    "ntf-legacy", w.project.id, title, body, `#/work/${work.id}`, w.app.now().toISOString());
  for (const path of ["/api/notifications", "/api/attention"]) {
    const response = await w.o.get(path);
    assert.equal(response.status, 200);
    assert.equal(response.text.includes(cookie) || response.text.includes(csrf), false, `legacy issue notice leaked credentials at ${path}`);
    assert.ok(response.text.includes("old issue orbit_sid_4747=***"));
    assert.ok(response.text.includes("old detail x-orbit-csrf: ***"));
  }
  const saved = one<{ title: string; body: string }>(w.app.db, "SELECT title, body FROM notifications WHERE id = ?", "ntf-legacy");
  assert.equal(saved?.title === title && saved?.body === body, true, "the legacy notice changed in storage");
});

test("FX15b RVT-4 masks legacy start-card summaries while preserving the issued decision", async (t) => {
  const w = await web();
  const link = "L".repeat(32);
  const cookie = "C".repeat(32);
  const csrf = "H".repeat(32);
  const bare = mintLoginToken(w.app, w.owner.id);
  const raw = `/login?t=${link} orbit_sid_4747=${cookie} x-orbit-csrf: ${csrf} ${bare}`;
  const masked = "/login?t=*** orbit_sid_4747=*** x-orbit-csrf: *** ***";
  const item = createWork(w.app, { projectId: w.project.id, title: "old issue", assigneeAgentId: w.agent.id }, "test");
  const { snap } = snapshotFor(w.app, item.id);
  const legacy = issueApproval(w.app, {
    kind: DELEGATE_START, subjectKey: item.id, projectId: w.project.id, title: `Start ${raw}`, body: `Issued body ${raw}`,
    options: START_OPTIONS, recommend: "approve", payload: { ...snap }, createdBy: w.actor,
  });
  const ordinary = createWork(w.app, { projectId: w.project.id, title: `ordinary issue ${"a".repeat(32)}`, assigneeAgentId: w.agent.id }, "test");
  const { approval: plain } = proposeDelegateStart(w.app, { workItemId: ordinary.id, actor: w.actor });
  assert.ok(plain);
  const href = `#/approvals/${legacy.id}`;
  const path = `/api/approvals/${legacy.id}`;
  const dedupeKey = `approval:${legacy.id}`;
  const noticeBody = `Ordinary notice detail\n${raw}`;
  run(w.app.db, "UPDATE notifications SET body = ? WHERE dedupe_key = ?", noticeBody, dedupeKey);

  const readMasked = async (path: string) => {
    const prepare = w.app.db.prepare;
    let hashReads = 0;
    w.app.db.prepare = function (sql) {
      if (sql.includes("SELECT token_hash FROM web_tokens")) hashReads++;
      return prepare.call(this, sql);
    };
    try {
      const response = await w.o.get(path);
      assert.equal(response.status, 200);
      assert.equal([link, cookie, csrf, bare].some((value) => response.text.includes(value)), false, `${path} exposed a fixture credential`);
      assert.equal(hashReads, 1, `${path} should read login hashes once`);
      return response.json;
    } finally {
      w.app.db.prepare = prepare;
    }
  };
  const home = async (kind: "decide" | "apply") => {
    const { items } = await readMasked("/api/attention") as { items: { kind: string; href: string; title: string }[] };
    const row = items.find((entry) => entry.href === href);
    assert.equal(row?.kind, kind);
    assert.equal(row?.title, `Start ${masked}`);
    assert.equal(items.find((entry) => entry.href === `#/approvals/${plain.id}`)?.title, plain.title);
  };
  await t.test("home masks the card waiting for an answer", () => home("decide"));
  await t.test("notification list masks the title and body with one login-hash read", async () => {
    const { notifications } = await readMasked("/api/notifications") as { notifications: Notification[] };
    const notice = notifications.find((n) => n.dedupeKey === dedupeKey);
    const ordinaryNotice = notifications.find((n) => n.dedupeKey === `approval:${plain.id}`);
    assert.equal(notice?.title, `승인 카드: Start ${masked}`); // ORB-432: 알림 제목 결정 카드 → 승인 카드(이 카드는 지금 코드로 발급)
    assert.equal(notice?.body, `Ordinary notice detail\n${masked}`);
    assert.equal(notice?.ref, href);
    assert.equal(ordinaryNotice?.title, `승인 카드: ${plain.title}`); // ORB-432: 새 알림은 승인 카드라 부른다(옛 빌드 알림은 화면 noticeText 가 바꿔 보인다)
    assert.equal(ordinaryNotice?.body, "승인 카드에서 답한 뒤 「적용」을 눌러 주세요.");
  });
  await t.test("answer has no effect until apply and the issued hash remains valid", async (t) => {
    const detail = await w.o.get(path);
    assert.equal(detail.status, 200);
    const shown = detail.json as Approval;
    assert.equal(shown.viewHash, legacy.viewHash);
    assert.equal(approvalViewHash(shown), legacy.viewHash);
    assert.equal((await w.o.post(`${path}/apply`)).status, 409);
    assert.equal((await w.o.post(`${path}/answer`, { answer: "approve", seenViewHash: `sha256:${"0".repeat(64)}` })).status, 409);
    const answer = await w.o.post(`${path}/answer`, { answer: "approve", seenViewHash: shown.viewHash });
    assert.equal(answer.status, 200);
    assert.equal((answer.json as Approval).status, "answered");
    const queued = () => all<{ work_item_id: string }>(w.app.db, "SELECT work_item_id FROM delegate_queue WHERE approval_id = ?", legacy.id);
    assert.deepEqual(queued(), []);
    await t.test("home masks the card waiting for apply", () => home("apply"));
    for (let attempt = 0; attempt < 2; attempt++) {
      const apply = await w.o.post(`${path}/apply`);
      assert.equal(apply.status, 200);
      assert.equal((apply.json as Approval).status, "applied");
      assert.deepEqual(queued().map((row) => row.work_item_id), [item.id]);
    }
  });
  const savedCard = one<{ title: string; body: string; view_hash: string }>(w.app.db, "SELECT title, body, view_hash FROM approvals WHERE id = ?", legacy.id);
  assert.ok(savedCard?.title === legacy.title && savedCard.body === legacy.body && savedCard.view_hash === legacy.viewHash);
  const savedNotice = one<{ title: string; body: string }>(w.app.db, "SELECT title, body FROM notifications WHERE dedupe_key = ?", dedupeKey);
  assert.ok(savedNotice?.title === `승인 카드: ${legacy.title}` && savedNotice.body === noticeBody); // ORB-432: 발급 때 제목 그대로 - 읽기가 저장 글을 바꾸지 않는다
});

type View = { id: string; status: string; asked: number; turns: number; draft: { title: string; body: string; kind: string; priority: string } | null; workItemId: string | null; repo: { read: boolean; reason: string | null } | null };
type Turn = { session: View; result: string };
type Commit = { session: View; workItemId: string; delegate: { runId: string | null; status: string; hold: string | null } };

async function web(o: Parameters<typeof workWorld>[0] = {}) {
  const w = await workWorld(o);
  const ws = await serve(w.app);
  const as = async (id: string) => client(ws, await login(w.app, ws, id));
  return { ...w, ws, o: await as(w.owner.id), as };
}
const settle = async (runId: string | null) => { if (runId) { const d = delegationDone(runId); if (d !== null) await d; } };
const counts = (app: Awaited<ReturnType<typeof web>>["app"]) => ({ work: all(app.db, "SELECT 1 FROM work_items").length, delegate: listRuns(app, { kind: "delegate", limit: 50 }).length });

for (const [label, replies, msgs, expectAsked] of [
  ["작은 일(질문 0번)", { "작은 일": workDraft({ title: "README 설치 절" }, GOOD_FILL) }, ["작은 일: README 에 설치 방법, 끝은 설치 절이 있을 때"], 0],
  ["큰 일(질문 3번 + 답 2번)", {
    "H6 정리": workDraft({ title: "설치 안내 쓰기", kind: "change", priority: "P2" }, { done: "README 에 설치 절이 있다" }),
    "H5 더": answer("두 번째 답"),
    "H4 물음": answer("첫 번째 답"),
    "H3 셋": ask("세 번째 질문"),
    "H2 둘": ask("두 번째 질문"),
    "H1 큰": ask("첫 번째 질문", { goal: "README 에 설치 방법을 적는다" }),
  }, ["H1 큰", "H2 둘", "H3 셋", "H4 물음", "H5 더", "H6 정리"], 3],
] as const) {
  test(`ORB-198-accept ${label} - 채팅 → 초안 → commit → 이슈(담당 = 그 에이전트, 만든 사람 = 누른 사람) + 위임 run running`, async () => {
    const w = await web({ replies });
    let r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: msgs[0] })).json as Turn;
    for (const m of msgs.slice(1)) r = (await w.o.post(`/api/clarify/${r.session.id}/turn`, { text: m })).json as Turn;
    assert.equal(r.session.status, "drafted", JSON.stringify(r));
    assert.equal(r.session.asked, expectAsked);
    assert.deepEqual(counts(w.app), { work: 0, delegate: 0 }, "위임 전에 이슈·위임 run 이 생겼다");
    // 사람이 화면에서 고친 최종 값으로 맡긴다 — 초안 값이 아니라
    const d = r.session.draft!;
    const c = await w.o.post(`/api/clarify/${r.session.id}/commit`, { title: `${d.title} (사람이 고침)`, body: `${d.body}\n\n사람이 덧붙임`, kind: d.kind, priority: d.priority });
    assert.equal(c.status, 200, c.text);
    const out = c.json as Commit;
    const work = getWork(w.app, out.workItemId);
    assert.equal(work.title, `${d.title} (사람이 고침)`);
    assert.match(work.body, /사람이 덧붙임$/);
    assert.equal(work.assigneeAgentId, w.agent.id);
    assert.equal(work.source, "local");
    assert.equal(work.createdBy, `person:${w.owner.id}`);
    assert.equal(out.delegate.status, "running", JSON.stringify(out.delegate));
    assert.equal(out.delegate.hold, null);
    assert.equal(out.session.status, "saved");
    assert.equal(out.session.workItemId, work.id);
    // 결과가 대화창에도 — 기존 GET /api/work/:id/runs
    const runs = (await w.o.get(`/api/work/${work.id}/runs`)).json as { runs: { id: string }[] };
    assert.deepEqual(runs.runs.map((x) => x.id), [out.delegate.runId]);
    // 일감 상세의 "이 일감을 만든 대화"
    const by = (await w.o.get(`/api/clarify?purpose=work&workItemId=${work.id}`)).json as { sessions: View[] };
    assert.deepEqual(by.sessions.map((s) => s.id), [r.session.id]);
    await settle(out.delegate.runId);
  });
}

test("ORB-198-commit 두 번째 commit 409 · drafted 가 아니면 409 · 담당·자동 시작 같은 칸은 400 - 어느 경우든 이슈가 더 생기지 않는다", async () => {
  const w = await web({ reply: ask("무엇을?") });
  const open = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "이슈" })).json as Turn;
  assert.equal(open.session.status, "open");
  assert.equal((await w.o.post(`/api/clarify/${open.session.id}/commit`, { title: "t" })).status, 409, "초안 전 위임");
  const drafted = (await w.o.post(`/api/clarify/${open.session.id}/draft`, {})).json as Turn;
  assert.equal(drafted.session.status, "drafted");
  for (const extra of [{ assigneeAgentId: "agent-x" }, { autoStart: true }, { projectId: "p" }, { brain: "codex" }]) {
    const bad = await w.o.post(`/api/clarify/${open.session.id}/commit`, { title: "t", ...extra });
    assert.equal(bad.status, 400, `${JSON.stringify(extra)} ${bad.text}`);
  }
  assert.equal(counts(w.app).work, 0);
  const first = await w.o.post(`/api/clarify/${open.session.id}/commit`, { title: "한 번만" });
  assert.equal(first.status, 200, first.text);
  const second = await w.o.post(`/api/clarify/${open.session.id}/commit`, { title: "두 번째" });
  assert.equal(second.status, 409, second.text);
  assert.equal(counts(w.app).work, 1);
  await settle((first.json as Commit).delegate.runId);
});

test("ORB-198-commit 위임 전 work_items·delegate run 0행(직접 SELECT), 위임이 보류되면 이슈는 남고 이유를 보인다", async () => {
  const w = await web({ reply: workDraft({ title: "보류될 일" }, GOOD_FILL) });
  const r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "이슈" })).json as Turn;
  assert.equal(r.session.status, "drafted");
  assert.equal(one<{ n: number }>(w.app.db, "SELECT COUNT(*) AS n FROM work_items")!.n, 0);
  assert.equal(one<{ n: number }>(w.app.db, "SELECT COUNT(*) AS n FROM runs WHERE kind = 'delegate'")!.n, 0);
  // 모두 멈춤(ESTOP) — 사람이 일감을 만들고 맡기기를 눌렀을 때와 같은 결과
  assert.equal((await w.o.post("/api/heartbeat/estop", { on: true, reason: "시험" })).status < 300, true);
  const c = (await w.o.post(`/api/clarify/${r.session.id}/commit`, { title: "보류될 일" })).json as Commit;
  assert.equal(c.session.status, "saved");
  assert.notEqual(c.delegate.status, "running");
  assert.ok(c.delegate.hold, JSON.stringify(c.delegate));
  assert.equal(getWork(w.app, c.workItemId).status, "todo");
});

test("ORB-198-authz 이슈 대화는 approver 이상만 시작·턴·초안·위임, viewer·구성원 아닌 approver 는 403(대화·이슈 0), viewer 는 읽기만, CSRF 없으면 거절", async () => {
  const w = await web({ reply: workDraft({ title: "t" }, GOOD_FILL) });
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  const stranger = addPerson(w.app, { name: "남의승인자", role: "approver" }, "test");
  for (const p of [viewer, stranger]) {
    const c = await w.as(p.id);
    assert.equal((await c.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "이슈" })).status, 403, p.name);
  }
  ensureClarify(w.app);
  assert.equal(all(w.app.db, "SELECT 1 FROM clarify_sessions").length, 0);
  const r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "이슈" })).json as Turn;
  for (const p of [viewer, stranger]) {
    const c = await w.as(p.id);
    assert.equal((await c.post(`/api/clarify/${r.session.id}/commit`, { title: "t" })).status, 403, p.name);
    assert.equal((await c.post(`/api/clarify/${r.session.id}/close`, {})).status, 403, p.name);
    assert.equal((await c.get(`/api/clarify/${r.session.id}`)).status, 200, `${p.name} 읽기`);
    assert.equal((await c.get(`/api/clarify?purpose=work&agentId=${w.agent.id}`)).status, 200, `${p.name} 목록`);
  }
  // CSRF 머리 없이 — 거절, 일감 0
  const s = await login(w.app, w.ws, w.owner.id);
  const noCsrf = await call(w.ws.port, `/api/clarify/${r.session.id}/commit`, { method: "POST", headers: { cookie: s.cookie, "content-type": "application/json" }, body: { title: "t" } });
  assert.equal(noCsrf.status, 403, noCsrf.text);
  assert.equal(counts(w.app).work, 0);
  // 일감 대화는 /saved 로 저장 우회가 안 된다
  assert.equal((await w.o.put(`/api/clarify/${r.session.id}/saved`, { agentId: w.agent.id })).status, 400);
});

test("ORB-198-budget 대화(질문 3 + 답 2 + 초안) = 실행 횟수 1, 그 뒤 위임으로 생긴 위임 run 은 따로 +1", async () => {
  const w = await web({
    replies: {
      "H6 정리": workDraft({ title: "t" }, { done: "끝" }),
      "H5 더": answer("답2"),
      "H4 물음": answer("답1"),
      "H3 셋": ask("q3"),
      "H2 둘": ask("q2"),
      "H1 큰": ask("q1", { goal: "목표" }),
    },
    budget: false,
  });
  const runs = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1000 }, "test");
  const used = () => usageOfBudget(w.app, runs, w.app.now()).used;
  let r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "H1 큰" })).json as Turn;
  for (const m of ["H2 둘", "H3 셋", "H4 물음", "H5 더", "H6 정리"]) r = (await w.o.post(`/api/clarify/${r.session.id}/turn`, { text: m })).json as Turn;
  assert.equal(r.session.status, "drafted");
  assert.equal(r.session.turns, 6);
  assert.equal(used(), 1, "대화 하나가 실행 1번이 아니다");
  const c = (await w.o.post(`/api/clarify/${r.session.id}/commit`, { title: "t" })).json as Commit;
  assert.equal(c.delegate.status, "running");
  await settle(c.delegate.runId);
  assert.equal(used(), 2, "위임 run 이 따로 1번으로 세지지 않았다");
});

test("ORB-198-secrets 사람 글·위임 본문의 비밀은 DB·감사·run·이슈 본문에 원문으로 없다", async () => {
  const token = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
  const w = await web({ reply: workDraft({ title: "t" }, GOOD_FILL) });
  const r = (await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: `토큰은 ${token} 이야` })).json as Turn;
  const c = (await w.o.post(`/api/clarify/${r.session.id}/commit`, { title: `제목 ${token}`, body: `본문 ${token}` })).json as Commit;
  await settle(c.delegate.runId);
  const dump = [
    ...all<{ data: string }>(w.app.db, "SELECT data FROM clarify_sessions").map((x) => x.data),
    ...all<{ detail: string }>(w.app.db, "SELECT detail FROM audit").map((x) => x.detail),
    ...all<Record<string, unknown>>(w.app.db, "SELECT * FROM runs").map((x) => JSON.stringify(x)),
    ...all<{ title: string; body: string }>(w.app.db, "SELECT title, body FROM work_items").map((x) => x.title + x.body),
  ].join("\n");
  assert.equal(dump.includes(token), false, "비밀 원문이 남았다");
});

test("ORB-413 current Orbit credentials are masked in work chat, commits, and direct issue writes", async () => {
  const w = await web({ reply: workDraft({ title: "t" }, GOOD_FILL) });
  const other = await login(w.app, w.ws, w.owner.id);
  const pendingLogin = mintLoginToken(w.app, w.owner.id);
  const sid = other.cookie.split("=")[1]!;
  const plain = "토큰을 넣어 주세요";
  const values = [pendingLogin, sid, other.csrf];
  // A login hash matches a complete base64url run. Live session values can
  // also be recognized inside a longer run because their exact values are in memory.
  const raw = `${plain} prefix(${pendingLogin})suffix prefix-${sid}-suffix prefix-${other.csrf}-suffix`;
  const expected = `${plain} prefix(***)suffix prefix-***-suffix prefix-***-suffix`;
  const start = await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: raw });
  assert.equal(start.status, 200, start.text);
  assert.ok(start.text.includes(expected), "대화 응답에서 현재 인증 값을 가리지 않았다");
  const { id } = (start.json as Turn).session;
  const committed = await w.o.post(`/api/clarify/${id}/commit`, { title: raw, body: raw });
  assert.equal(committed.status, 200, committed.text);
  const result = committed.json as Commit;
  await settle(result.delegate.runId);
  const item = await w.o.get(`/api/work/${result.workItemId}`);
  assert.equal(item.status, 200, item.text);
  assert.equal((item.json as { title: string }).title === expected, true, "이슈 읽기 응답에서 가림 또는 일반 글이 바뀌었다");

  const created = await w.o.post("/api/work", { projectId: w.project.id, title: raw, body: raw });
  assert.equal(created.status, 200, created.text);
  const direct = created.json as { id: string; version: number; title: string; body: string };
  assert.equal(direct.title === expected && direct.body === expected, true, "직접 만든 이슈의 제목·본문이 가려지지 않았다");
  const updated = await w.o.patch(`/api/work/${direct.id}`, { version: direct.version, title: `${raw}!`, body: `${raw}!` });
  assert.equal(updated.status, 200, updated.text);
  const edit = updated.json as { title: string; body: string };
  assert.equal(edit.title === `${expected}!` && edit.body === `${expected}!`, true, "수정한 이슈의 제목·본문이 가려지지 않았다");

  const dump = JSON.stringify([
    all(w.app.db, "SELECT data FROM clarify_sessions"),
    all(w.app.db, "SELECT title, body FROM work_items"),
    all(w.app.db, "SELECT detail FROM audit"),
    all(w.app.db, "SELECT * FROM runs"),
  ]);
  for (const secret of values) {
    for (const surface of [start.text, committed.text, item.text, created.text, updated.text, dump]) {
      assert.equal(surface.includes(secret), false, "현재 Orbit 인증 값이 저장 또는 응답에 남았다");
    }
  }
});
