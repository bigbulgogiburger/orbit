import assert from "node:assert/strict";
import test, { after } from "node:test";
import { adapterOf, registerAdapter } from "../../src/brains/index.ts";
import { getSession } from "../../src/clarify/store.ts";
import { createWork } from "../../src/org/work.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, client, login, serve, sse } from "../web/helpers.ts";
import { workWorld } from "./work-helpers.ts";

after(cleanup);

test("FX2: a blocked health check never announces model or validation", async () => {
  const { app, owner, agent } = await workWorld();
  const original = adapterOf("fake")!;
  let acknowledgeProbe!: () => void;
  let releaseProbe!: () => void;
  const probing = new Promise<void>((resolve) => { acknowledgeProbe = resolve; });
  const release = new Promise<void>((resolve) => { releaseProbe = resolve; });
  let called = false;
  registerAdapter({
    ...original,
    async probe() {
      acknowledgeProbe();
      await release;
      return { status: "fail", checks: [], version: null, at: app.now().toISOString() };
    },
    async run(...args) { called = true; return original.run(...args); },
  });
  const stages = new Set<string>();
  const off = app.bus.on((e) => {
    if (e.topic === "clarify" && e.id) {
      const stage = getSession(app, e.id).turnProgress?.stage;
      if (stage) stages.add(stage);
    }
  });
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const request = api.post("/api/clarify", { purpose: "work", agentId: agent.id, text: "설치 안내" });
  try {
    await Promise.race([probing, request.then(() => assert.fail("대화가 헬스 체크에 닿기 전에 끝났다"))]);
    const during = [...stages];
    releaseProbe();
    const result = await request;
    assert.equal(result.status, 200);
    assert.equal(called, false);
    assert.deepEqual(during, ["accepted", "prepare"]);
    assert.deepEqual([...stages], ["accepted", "prepare"]);
  } finally {
    releaseProbe();
    await request.catch(() => {});
    off();
    registerAdapter(original);
  }
});

test("FX2: a started model that returns no answer never announces validation", async () => {
  const { app, owner, agent } = await workWorld({ options: { scenario: "fail" } });
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const result = await api.post("/api/clarify", { purpose: "work", agentId: agent.id, text: "설치 안내" });
  assert.equal(result.status, 200);
  assert.equal((result.json as { session: { turnProgress?: { stage: string } } }).session.turnProgress?.stage, "model");
});

test("ORB-375: a slow refinement announces accepted and actual stages through SSE invalidation and the authorized API", async () => {
  const { app, owner, project, agent } = await workWorld({ options: { scenario: "slow", delayMs: 1200 } });
  const work = createWork(app, { title: "설치 안내", projectId: project.id }, owner.id);
  const ws = await serve(app);
  const auth = await login(app, ws, owner.id);
  const api = client(ws, auth);
  const events = await sse(ws.port, { cookie: auth.cookie });
  const stages = new Set<string>();
  const off = app.bus.on((e) => {
    if (e.topic !== "clarify" || !e.id) return;
    const s = getSession(app, e.id) as { turnProgress?: { stage: string } };
    if (s.turnProgress) stages.add(s.turnProgress.stage);
  });
  const started = Date.now();
  const request = api.post("/api/clarify", { purpose: "work", agentId: agent.id, workItemId: work.id, receivedAt: "fake" });
  try {
    await events.waitFor((es) => es.some((e) => e.data.topic === "clarify"));
    const live = await api.get(`/api/clarify?purpose=work&workItemId=${work.id}`);
    assert.equal(live.status, 200);
    const [session] = (live.json as { sessions: { id: string; busy: string; turnProgress: { stage: string; receivedAt: string } }[] }).sessions;
    assert.ok(session);
    const { id, busy, turnProgress } = session;
    assert.equal(busy, "turn");
    assert.ok(["accepted", "prepare", "model"].includes(turnProgress.stage));
    assert.ok(Date.parse(turnProgress.receivedAt) >= started && Date.parse(turnProgress.receivedAt) <= Date.now());
    const wire = events.events.find((e) => e.data.id === id);
    assert.deepEqual(wire?.data, { topic: "clarify", id, projectId: project.id });
    const result = await request;
    assert.equal(result.status, 200);
    assert.deepEqual((result.json as { session: { turnProgress: unknown; busy: unknown } }).session.turnProgress, { stage: "validate", receivedAt: turnProgress.receivedAt });
    assert.deepEqual([...stages], ["accepted", "prepare", "model", "validate"]);
  } finally {
    await request;
    off();
    events.close();
  }
});

test("ORB-375: rejected callers and budget holds never claim a model stage", async () => {
  const { app, owner, project, agent } = await workWorld({ budget: false });
  const ws = await serve(app);
  const viewer = addPerson(app, { name: "읽는 사람", role: "viewer" }, owner.id);
  const denied = client(ws, await login(app, ws, viewer.id));
  const api = client(ws, await login(app, ws, owner.id));
  const request = { purpose: "work", agentId: agent.id, text: "설치 안내" };
  const seq = app.bus.lastSeq();
  assert.equal((await denied.post("/api/clarify", request)).status, 403);
  assert.ok(!app.bus.since(seq).some((e) => e.topic === "clarify"));
  const response = await api.post("/api/clarify", request);
  assert.equal(response.status, 200);
  const { result, session } = response.json as { result: string; session: { busy: unknown; turnProgress?: { stage: string } } };
  assert.equal(result, "held");
  assert.equal(session.busy, null);
  assert.equal(session.turnProgress?.stage, "prepare");
  assert.ok(app.bus.since(seq).some((e) => e.topic === "clarify" && e.projectId === project.id));
  const id = (response.json as { session: { id: string } }).session.id;
  app.db.prepare("UPDATE clarify_sessions SET busy = 'turn:dead', busy_pid = NULL WHERE id = ?").run(id);
  const listing = await api.get(`/api/clarify?purpose=work&agentId=${agent.id}`);
  const [stale] = (listing.json as { sessions: { id: string; busy: string | null }[] }).sessions;
  assert.equal(stale?.id, id);
  assert.equal(stale?.busy, null, "a dead turn must not look active in the list");
});
