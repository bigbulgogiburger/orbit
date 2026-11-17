import assert from "node:assert/strict";
import { after, test } from "node:test";
import { all, run } from "../../src/core/db.ts";
import { getApproval, receiveApproval, applyApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { getSource, getTemplate } from "../../src/observe/store.ts";
import { disableTemplate, enableTemplate, enabledTemplate, templatesFor } from "../../src/observe/template-card.ts";
import { testTemplate } from "../../src/observe/template-verify.ts";
import { diagnose, proposeAction } from "../../src/observe/operations.ts";
import { observeTick, readSource } from "../../src/observe/index.ts";
import { listWork } from "../../src/org/work.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
const { templateWorld } = await import(new URL("./fake-cloud-cli.mjs", import.meta.url).href);
after(cleanup);
async function applied() { const w = await templateWorld(); const c = w.propose(); w.apply(c); return { ...w, c, id: String(c.payload.templateId) }; }
async function enabled() { const w = await applied(); const r = await testTemplate(w.app, w.id, w.owner.id); assert.equal(r.ok, true, JSON.stringify(r)); enableTemplate(w.app, w.id, w.owner.id); return w; }

test("D4 card carries full argv, hash, check and names without credential values; proposal runs nothing", async () => {
  const w = await templateWorld("aws", "keys"); const c = w.propose();
  assert.equal(c.status, "open"); assert.equal(w.calls().length, 0);
  assert.equal(c.payload.hash.length, 64); assert.ok(c.payload.argvPreview.includes("⟨start⟩")); assert.equal(c.payload.check.ok, true);
  assert.deepEqual(c.payload.env, ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
  for (const value of ["fake-host-private-value", "fake-orbit-private-value", "fake-model-private-value"]) assert.equal(JSON.stringify(c).includes(value), false);
});
test("D4 received approval alone cannot test or enable and applies without a read", async () => {
  const w = await templateWorld(); const c = w.propose(); const id = String(c.payload.templateId);
  receiveApproval(w.app, { id: c.id, answer: "approve", personId: w.owner.id, seenViewHash: c.viewHash, channel: "web", identityVerified: true });
  await assert.rejects(testTemplate(w.app, id, w.owner.id), /적용된 카드/); assert.throws(() => enableTemplate(w.app, id, w.owner.id));
  applyApproval(w.app, c.id, "test"); assert.equal(getTemplate(w.app, id).status, "applied"); assert.equal(w.calls().length, 0);
});
test("D4 swapped valid spec is stale before apply (D7 mutation target)", async () => {
  const w = await templateWorld(); const c = w.propose();
  receiveApproval(w.app, { id: c.id, answer: "approve", personId: w.owner.id, seenViewHash: c.viewHash, channel: "web", identityVerified: true });
  const spec = structuredClone(w.spec); spec.args.push("--log-group-name", "swapped-valid-group");
  run(w.app.db, "UPDATE observe_templates SET spec = ? WHERE id = ?", JSON.stringify(spec), String(c.payload.templateId));
  assert.throws(() => applyApproval(w.app, c.id, "test"), /템플릿이 바뀌었어요/);
  assert.equal(getTemplate(w.app, String(c.payload.templateId)).status, "proposed"); assert.equal(w.calls().length, 0);
});
test("D4 stale view hash and changed source kind never test", async () => {
  const w = await applied(); run(w.app.db, "UPDATE approvals SET body = body || 'tampered' WHERE id = ?", w.c.id);
  await assert.rejects(testTemplate(w.app, w.id, w.owner.id), /해시/);
  const q = await applied(); const source = getSource(q.app, q.s.id); source.connection = { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake", pattern: "", auth: { kind: "default" } };
  run(q.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(source), source.id);
  await assert.rejects(testTemplate(q.app, q.id, q.owner.id), /소스 종류/); assert.equal(q.calls().length, 0);
});
test("D4 enable requires all six latest steps and matching report hash", async () => {
  const w = await applied(); assert.throws(() => enableTemplate(w.app, w.id, w.owner.id), /6단계/);
  await testTemplate(w.app, w.id, w.owner.id);
  const report = getTemplate(w.app, w.id).test!; report.hash = "wrong";
  run(w.app.db, "UPDATE observe_templates SET test = ? WHERE id = ?", JSON.stringify(report), w.id);
  assert.throws(() => enableTemplate(w.app, w.id, w.owner.id), /6단계/);
  report.hash = w.c.payload.hash; report.steps[2]!.ok = "skipped";
  run(w.app.db, "UPDATE observe_templates SET test = ? WHERE id = ?", JSON.stringify(report), w.id);
  assert.throws(() => enableTemplate(w.app, w.id, w.owner.id), /6단계/);
});
test("D4 failed rerun replaces previous green report", async () => {
  const w = await applied(); assert.equal((await testTemplate(w.app, w.id, w.owner.id)).ok, true);
  w.fixture({ exitCode: 2 }); assert.equal((await testTemplate(w.app, w.id, w.owner.id)).ok, false);
  assert.throws(() => enableTemplate(w.app, w.id, w.owner.id), /6단계/);
});
test("D4 applied source is skipped by heartbeat; probe holds until enabled", async () => {
  const w = await applied(); assert.deepEqual(await observeTick(w.app), []); assert.equal(w.calls().length, 0);
  assert.equal((await readSource(w.app, w.s.id, true)).status, "unreadable"); assert.match(getSource(w.app, w.s.id).problem!, /켜진 템플릿 없음/);
  assert.equal(w.calls().length, 0);
});
test("D4 enabled heartbeat executes pinned argv only, then disable stops reads", async () => {
  const w = await enabled(); const before = w.calls().length;
  assert.equal((await readSource(w.app, w.s.id)).status, "ok");
  const call = w.calls().at(-1); assert.equal(call.program, w.exe); assert.deepEqual(call.args.slice(0, 2), ["logs", "filter-log-events"]);
  assert.equal(w.calls().length, before + 1); assert.equal(listWork(w.app).length, 1);
  disableTemplate(w.app, w.s.id, w.owner.id); assert.deepEqual(await observeTick(w.app), []);
  assert.throws(() => enabledTemplate(w.app, w.s.id), /켜진 템플릿 없음/);
});
test("D4 new proposal leaves old enabled version live until replacement enables", async () => {
  const w = await enabled(); const c2 = w.propose();
  assert.equal(enabledTemplate(w.app, w.s.id).id, w.id); assert.equal((await readSource(w.app, w.s.id)).status, "ok");
  w.apply(c2); const id2 = String(c2.payload.templateId); await testTemplate(w.app, id2, w.owner.id); enableTemplate(w.app, id2, w.owner.id);
  assert.equal(getTemplate(w.app, w.id).status, "retired"); assert.equal(enabledTemplate(w.app, w.s.id).id, id2);
  assert.equal(templatesFor(w.app, w.s.id).filter(t => t.status === "enabled").length, 1);
});
test("D4 newer cards stale older unapplied cards", async () => {
  const w = await templateWorld(); const c = w.propose(); w.propose(); assert.equal(getApproval(w.app, c.id).status, "expired");
});
test("D4 enabled version remains readable beyond the bounded version list", async () => {
  const w = await enabled();
  for (let i = 0; i < 101; i++) w.propose();
  assert.equal(templatesFor(w.app, w.s.id).length, 100);
  assert.equal(enabledTemplate(w.app, w.s.id).id, w.id);
  assert.equal((await readSource(w.app, w.s.id)).status, "ok");
});
test("D4 card lookup attaches applied test without altering immutable payload", async () => {
  const w = await applied(); const report = await testTemplate(w.app, w.id, w.owner.id);
  const ws = await serve(w.app); const api = client(ws, await login(w.app, ws, w.owner.id));
  const response = await api.get(`/api/observe/templates/${w.id}`); assert.equal(response.status, 200);
  const body = response.json as { card: { id: string; test: unknown; viewHash: string } }; assert.equal(body.card.id, w.c.id); assert.deepEqual(body.card.test, report); assert.equal(body.card.viewHash, w.c.viewHash);
});
test("D4 cli-template has no SSH mutation path", async () => {
  const w = await enabled(); await readSource(w.app, w.s.id); const work = listWork(w.app)[0]!;
  assert.throws(() => proposeAction(w.app, w.s.id, work.id, "restart", "test", "test"), /읽기만/); assert.equal(all(w.app.db, "SELECT * FROM observe_actions").length, 0);
});
test("D4 tampering after enable blocks the next actual heartbeat read", async () => {
  const w = await enabled(); const before = w.calls().length;
  const spec = structuredClone(w.spec); spec.args.push("--log-group-name", "tampered-live-group");
  run(w.app.db, "UPDATE observe_templates SET spec = ? WHERE id = ?", JSON.stringify(spec), w.id);
  assert.equal((await readSource(w.app, w.s.id)).status, "unreadable"); assert.equal(w.calls().length, before);
});
test("D4 diagnosis rejects argv before any read, and only reflects valid slots", async () => {
  const w = await enabled(); await readSource(w.app, w.s.id); const work = listWork(w.app)[0]!;
  const local = requestUnattendedLocal(w.app, w.project.id, true, "test"); w.apply(local);
  const reply = (reads: unknown[]) => saveBrain(w.app, { name: "fake", kind: "fake", options: { scenario: "ok", reply: JSON.stringify({ reads, summary: "diagnostic" }) } }, "test");
  reply([{ slots: { filter: "WARN" }, argv: ["delete"] }]); const before = w.calls().length;
  const rejected = await diagnose(w.app, work.id, w.s.id, "human"); assert.equal(rejected.status, "skipped"); assert.equal(w.calls().length, before);
  reply([{ slots: { filter: "WARN" } }]); const good = await diagnose(w.app, work.id, w.s.id, "human");
  assert.equal(good.status, "succeeded", good.data.summary); assert.ok(w.calls().length > before); assert.equal(w.calls().at(-1).args.at(-1), "WARN");
});

test("fix1 diagnosis file and URL slots never reach a CLI child", async () => {
  const w = await enabled(); await readSource(w.app, w.s.id); const work = listWork(w.app)[0]!;
  w.apply(requestUnattendedLocal(w.app, w.project.id, true, "test"));
  for (const filter of ["file:///private", "FiLeB://private", "http://private", " HTTPS://private", "  @private"]) {
    saveBrain(w.app, { name: "fake", kind: "fake", options: { scenario: "ok", reply: JSON.stringify({ reads: [{ slots: { filter } }], summary: "diagnostic" }) } }, "test");
    const before = w.calls().length;
    const rejected = await diagnose(w.app, work.id, w.s.id, "human");
    assert.notEqual(rejected.status, "succeeded", filter); assert.equal(w.calls().length, before, filter);
  }
});
test("fix1 nextToken fails test and heartbeat without moving any cursor field", async () => {
  const w = await enabled(); const cursor = structuredClone(getSource(w.app, w.s.id).cursor);
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "partial", timestamp: 1, message: "ERROR partial" }], nextToken: "private-next-page" }) });
  const report = await testTemplate(w.app, w.id, w.owner.id);
  assert.equal(report.ok, false); assert.equal(report.steps[3]!.ok, false); assert.match(report.steps[3]!.reason, /남은 페이지/);
  assert.equal((await readSource(w.app, w.s.id)).status, "unreadable");
  const source = getSource(w.app, w.s.id); assert.match(source.problem!, /남은 페이지/); assert.deepEqual(source.cursor, cursor);
  assert.equal(listWork(w.app).length, 0);
});
