import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { after, test } from "node:test";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { deleteBrainWithSecrets } from "../../src/brains/secrets.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { all, one, openDb, run } from "../../src/core/db.ts";
import { ensureRuns, listRuns, startRun } from "../../src/org/runs.ts";
import { addPerson, setMember } from "../../src/org/projects.ts";
import { setEstop } from "../../src/heartbeat/estop.ts";
import { createTemplateDraft, getTemplateDraft, proposeTemplateDraft } from "../../src/observe/template-drafts.ts";
import { chatTemplateDraft } from "../../src/observe/template-draft-runs.ts";
import { call, cleanup, client, login, memApp, serve, trackDb } from "../web/helpers.ts";
const { templateWorld } = await import(new URL("./fake-cloud-cli.mjs", import.meta.url).href);
const fake = adapterOf("fake")!;
const seen: { prompt: string; cwd: string; permission: string; empty: boolean; noTools: unknown }[] = [];
registerAdapter({ kind: "fake", probe: fake.probe, run: async (p, task, env) => {
  seen.push({ prompt: task.prompt, cwd: task.cwd, permission: p.permission, empty: readdirSync(task.cwd).length === 0, noTools: p.options.noTools });
  if (p.options.emitTool) task.onEvent?.({ kind: "tool", text: "command_execution", at: new Date().toISOString() });
  return fake.run(p, task, env);
} });
after(cleanup);
function brain(app: App, reply: unknown, options = {}) {
  saveBrain(app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: typeof reply === "string" ? reply : JSON.stringify(reply), ...options } }, "test");
}

test("ORB-195-template-draft: an unfinished conversation does not block deletion; later invocation is HOLD", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "fixture" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  const before = seen.length;
  await deleteBrainWithSecrets(w.app, "builder", "test");
  assert.throws(() => chatTemplateDraft(w.app, d.id, "fixture", w.owner.id), (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && e.message.includes("모델"));
  assert.equal(seen.length, before);
});
test("D5 ask is saved as a question; brain gets read-only empty cwd and separate run", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "리소스 이름은 무엇인가요?" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  const result = await chatTemplateDraft(w.app, d.id, "클라우드 로그를 읽고 싶어요", w.owner.id);
  assert.equal(result.chat.at(-1)!.question, true); assert.match(result.chat.at(-1)!.text, /리소스/);
  assert.equal(seen.at(-1)!.permission, "read-only"); assert.equal(seen.at(-1)!.empty, true); assert.equal(seen.at(-1)!.noTools, true); assert.equal(existsSync(seen.at(-1)!.cwd), false);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.status, "succeeded"); assert.equal(w.calls().length, 0);
});
test("D5 proposal and static check are saved without execution or card issuance", async () => {
  const w = await templateWorld(); brain(w.app, { proposal: w.spec, notes: "확인한 읽기 템플릿" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, "제안해 주세요", w.owner.id);
  const saved = getTemplateDraft(w.app, d.id); assert.deepEqual(saved.proposal, w.spec); assert.equal(saved.check!.ok, true);
  assert.equal(saved.approvalId, null); assert.equal(all(w.app.db, "SELECT * FROM observe_templates").length, 0); assert.equal(w.calls().length, 0);
});
test("D5 invalid JSON produces rejected run with no raw fragments", async () => {
  const w = await templateWorld(); brain(w.app, "fake-private-invalid-json");
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id); await chatTemplateDraft(w.app, d.id, "템플릿을 제안해 주세요", w.owner.id);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
  assert.equal(JSON.stringify(getTemplateDraft(w.app, d.id)).includes("fake-private-invalid-json"), false);
});
test("D5 prompt includes only masked human text and cloud/auth; no source credentials or refs", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "리전은요?" });
  await w.app.vault.set(`observe/${w.s.id}/secret-key`, "fake-private-vault-value");
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, "키 fake-host-private-value", w.owner.id);
  const prompt = seen.at(-1)!.prompt;
  for (const value of ["fake-host-private-value", "fake-private-vault-value", `observe/${w.s.id}`, w.s.name, w.s.id]) assert.equal(prompt.includes(value), false, value);
  assert.ok(prompt.includes("untrusted_data")); assert.ok(prompt.includes('"cloud":"aws"'));
});
test("D5 tool event plus otherwise valid JSON is rejected", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "리전은요?" }, { emitTool: true });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id); await chatTemplateDraft(w.app, d.id, "템플릿을 만들어 주세요", w.owner.id);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
});
test("D5 ESTOP blocks a human draft brain before invocation", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "리전은요?" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id); const before = seen.length;
  setEstop(w.app, { on: true, by: w.owner.id, reason: "시험 멈춤" }); await chatTemplateDraft(w.app, d.id, "템플릿을 만들어 주세요", w.owner.id);
  assert.equal(seen.length, before); assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.status, "held");
});
// ORB-234: codex 두뇌도 틀 제안에 - 진짜 codex 없이, 같은 기록을 남기는 codex 칸(이 파일 프로세스 안에서만).
function recordingCodex(): void {
  registerAdapter({ kind: "codex", probe: fake.probe, run: async (p, task, env) => {
    seen.push({ prompt: task.prompt, cwd: task.cwd, permission: p.permission, empty: readdirSync(task.cwd).length === 0, noTools: p.options.noTools });
    if (p.options.emitTool) task.onEvent?.({ kind: "tool", text: "command_execution", at: new Date().toISOString() });
    return fake.run(p, task, env);
  } });
}
test("ORB-234 Codex 모델로도 템플릿 제안 대화 - 읽기 전용·noTools·빈 임시 폴더(끝나면 지움), 실행 0", async () => {
  recordingCodex();
  const w = await templateWorld();
  saveBrain(w.app, { name: "cx", kind: "codex", permission: "workspace-write", options: { scenario: "ok", reply: JSON.stringify({ ask: "리전은요?" }) } }, "test");
  const d = createTemplateDraft(w.app, w.s.id, "cx", w.owner.id); const before = seen.length;
  const result = await chatTemplateDraft(w.app, d.id, "템플릿 만들기", w.owner.id);
  assert.equal(seen.length, before + 1, "codex 모델을 부르지 않았다");
  assert.equal(result.chat.at(-1)!.question, true);
  assert.equal(seen.at(-1)!.permission, "read-only"); assert.equal(seen.at(-1)!.empty, true); assert.equal(seen.at(-1)!.noTools, true); assert.equal(existsSync(seen.at(-1)!.cwd), false);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.status, "succeeded"); assert.equal(w.calls().length, 0);
});
test("ORB-234 Codex 템플릿 제안 턴에 도구 흔적이 오면 정상 답이어도 버린다(rejected)", async () => {
  recordingCodex();
  const w = await templateWorld();
  saveBrain(w.app, { name: "cx", kind: "codex", options: { scenario: "ok", reply: JSON.stringify({ ask: "리전은요?" }), emitTool: true } }, "test");
  const d = createTemplateDraft(w.app, w.s.id, "cx", w.owner.id); await chatTemplateDraft(w.app, d.id, "템플릿을 만들어 주세요", w.owner.id);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
});
test("ORB-234 reject: 더 지원하지 않는 종류의 모델은 템플릿 제안 전에 쉬운 말로 거절 - 호출 0", async () => {
  const w = await templateWorld(); brain(w.app, { ask: "리전은요?" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id); const before = seen.length;
  run(w.app.db, "UPDATE brains SET profile = ? WHERE name = 'builder'", JSON.stringify({ kind: "hermes", permission: "read-only" }));
  assert.throws(() => chatTemplateDraft(w.app, d.id, "템플릿 만들기", w.owner.id), /더 지원하지 않는 종류라 명령 템플릿 제안에 쓸 수 없어요 - Claude Code·Codex·API 모델을 골라 주세요/); assert.equal(seen.length, before);
});
test("D5 real HTTP mutations enforce owner/approver and existing session CSRF gates", async () => {
  const w = await templateWorld(); brain(w.app, { proposal: w.spec, notes: "고정할 템플릿" });
  const ws = await serve(w.app); const ownerSession = await login(w.app, ws, w.owner.id); const ownerApi = client(ws, ownerSession);
  const viewer = addPerson(w.app, { name: "보기", role: "viewer" }, "test"); setMember(w.app, w.project.id, viewer.id, "viewer", "test");
  const viewApi = client(ws, await login(w.app, ws, viewer.id));
  const start = `/api/observe/sources/${w.s.id}/template-drafts`;
  assert.equal((await call(ws.port, start, { method: "POST", headers: { cookie: ownerSession.cookie }, body: { brain: "builder" } })).status, 403);
  assert.equal((await viewApi.post(start, { brain: "builder" })).status, 403);
  const created = await ownerApi.post(start, { brain: "builder" }); assert.equal(created.status, 200); const id = (created.json as { id: string }).id;
  assert.equal((await viewApi.get(`/api/observe/template-drafts/${id}`)).status, 200);
  assert.equal((await viewApi.post(`/api/observe/template-drafts/${id}/chat`, { message: "제안" })).status, 403);
  assert.equal((await viewApi.post(`/api/observe/template-drafts/${id}/propose`)).status, 403);
  assert.equal((await ownerApi.post(`/api/observe/template-drafts/${id}/chat`, { message: "제안" })).status, 200);
  const proposed = await ownerApi.post(`/api/observe/template-drafts/${id}/propose`); assert.equal(proposed.status, 200);
  const card = proposed.json as { payload: { templateId: string } }; const tid = card.payload.templateId;
  assert.equal((await viewApi.post(`/api/observe/templates/${tid}/test`)).status, 403);
  assert.equal((await viewApi.post(`/api/observe/templates/${tid}/enable`)).status, 403);
  assert.equal((await viewApi.post(`/api/observe/templates/${tid}/disable`)).status, 403);
  const held = await ownerApi.post(`/api/observe/templates/${tid}/enable`); assert.equal(held.status, 409); assert.match(held.text, /적용된 카드/);
  w.apply(proposed.json);
  const approver = addPerson(w.app, { name: "프로젝트 승인자", role: "approver" }, "test"); setMember(w.app, w.project.id, approver.id, "approver", "test");
  const approveApi = client(ws, await login(w.app, ws, approver.id));
  assert.equal((await approveApi.post(`/api/observe/templates/${tid}/test`)).status, 200);
  assert.equal((await approveApi.post(`/api/observe/templates/${tid}/enable`)).status, 403);
  assert.equal((await approveApi.post(start, { brain: "builder" })).status, 403);
  const stranger = addPerson(w.app, { name: "다른 프로젝트", role: "viewer" }, "test"); const strangerApi = client(ws, await login(w.app, ws, stranger.id));
  assert.equal((await strangerApi.get(`/api/observe/template-drafts/${id}`)).status, 403);
});
for (const stage of [1, 2, 3, 4]) test(`D5 runs migration from legacy stage ${stage} preserves historical rows`, () => {
  const source = memApp(); const sql = one<{ sql: string }>(source.db, "SELECT sql FROM sqlite_master WHERE name = 'runs'")!.sql.replace(",'observe-template'", "").replace(",\"observe-template\"", "").replace(", 'observe-template'", "");
  const db = trackDb(openDb(":memory:")); db.exec(sql);
  for (let step = 1; step <= stage; step++) run(db, "INSERT INTO schema_steps VALUES ('runs', ?, '2026-01-01')", step);
  run(db, "INSERT INTO runs (id, kind, status, summary, refs, started_at) VALUES ('old', 'manual', 'succeeded', 'old-summary', '{\"preserved\":true}', '2026-01-01')");
  const app = makeApp({ home: source.home, db }); ensureRuns(app);
  assert.equal(one<{ summary: string }>(db, "SELECT summary FROM runs WHERE id = 'old'")!.summary, "old-summary");
  assert.equal(startRun(app, { kind: "observe-template" }).kind, "observe-template");
  const steps = all<{ step: number }>(db, "SELECT step FROM schema_steps WHERE module = 'runs' ORDER BY step");
  assert.deepEqual(steps.map(({ step }) => step), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(
    one<{ sql: string }>(db, "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'runs_activity_ended'")?.sql,
    "CREATE INDEX runs_activity_ended ON runs(ended_at) WHERE status <> 'running'",
  );
  assert.equal(
    one<{ sql: string }>(db, "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'runs_work_kind_started'")?.sql,
    "CREATE INDEX runs_work_kind_started ON runs(work_item_id, kind, started_at)",
  );
});

test("fix1 vault values are masked before human chat, prompt and assistant storage", async () => {
  const w = await templateWorld("aws", "keys");
  const values = ["private-vault-access-321", "private-vault-secret-654", "private-vault-session-987"];
  for (const [i, field] of ["access-id", "secret-key", "session-token"].entries()) await w.app.vault.set(`observe/${w.s.id}/${field}`, values[i]!);
  brain(w.app, { ask: `확인 ${values.join(" ")}` });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, `입력 ${values.join(" ")}`, w.owner.id);
  for (const value of values) {
    assert.equal(seen.at(-1)!.prompt.includes(value), false);
    assert.equal(JSON.stringify(getTemplateDraft(w.app, d.id)).includes(value), false);
    assert.equal(JSON.stringify(all(w.app.db, "SELECT * FROM observe_template_drafts")).includes(value), false);
  }
});
test("fix1 vault-bearing proposal fallback is rejected before template storage", async () => {
  const w = await templateWorld("aws", "keys"); const secret = "private-vault-fallback-123";
  await w.app.vault.set(`observe/${w.s.id}/access-id`, "private-vault-access");
  await w.app.vault.set(`observe/${w.s.id}/secret-key`, secret);
  w.spec.slots.filter.fallback = secret; brain(w.app, { proposal: w.spec, notes: `확인 ${secret}` });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, `제안 ${secret}`, w.owner.id);
  assert.equal(getTemplateDraft(w.app, d.id).proposal, null);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
  assert.throws(() => proposeTemplateDraft(w.app, d.id, w.owner.id), /제안/);
  for (const table of ["observe_template_drafts", "observe_templates", "runs", "audit"]) assert.equal(JSON.stringify(all(w.app.db, `SELECT * FROM ${table}`)).includes(secret), false, table);
});
test("fix2 vault value split by characters that masking strips cannot rejoin in chat or storage", async () => {
  const w = await templateWorld("aws", "keys"); const secret = "private-vault-split-246";
  await w.app.vault.set(`observe/${w.s.id}/access-id`, "private-vault-access");
  await w.app.vault.set(`observe/${w.s.id}/secret-key`, secret);
  const split = secret.match(/.{1,5}/g)!.join("\u007f");
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  brain(w.app, { ask: "리소스 이름은?" });
  assert.throws(() => chatTemplateDraft(w.app, d.id, `입력 ${split}`, w.owner.id), /대화 글/);
  brain(w.app, { ask: `확인 ${split}` });
  await chatTemplateDraft(w.app, d.id, "로그를 읽고 싶어요", w.owner.id);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
  brain(w.app, { proposal: { ...w.spec, slots: { ...w.spec.slots, filter: { ...w.spec.slots.filter, fallback: split } } }, notes: "제안" });
  await chatTemplateDraft(w.app, d.id, "제안해 주세요", w.owner.id);
  assert.equal(getTemplateDraft(w.app, d.id).proposal, null);
  for (const table of ["observe_template_drafts", "observe_templates", "runs", "audit"]) assert.equal(JSON.stringify(all(w.app.db, `SELECT * FROM ${table}`)).includes(secret), false, table);
});
test("fix1 unavailable vault holds the turn before saving human text or calling brain", async () => {
  for (const fail of ["status", "get"] as const) {
    const w = await templateWorld("aws", "keys"); brain(w.app, { ask: "리전?" });
    await w.app.vault.set(`observe/${w.s.id}/access-id`, "private-vault-access");
    await w.app.vault.set(`observe/${w.s.id}/secret-key`, "private-vault-secret");
    const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id); const before = seen.length;
    w.app.vault[fail] = async () => { throw new Error("private-vault-secret"); };
    await chatTemplateDraft(w.app, d.id, "입력 private-vault-secret", w.owner.id);
    assert.equal(seen.length, before); assert.equal(getTemplateDraft(w.app, d.id).busy, null);
    assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.status, "held");
    assert.equal(JSON.stringify(all(w.app.db, "SELECT * FROM observe_template_drafts")).includes("private-vault-secret"), false);
  }
});
test("fix1 program:{} proposal produces a rejected run", async () => {
  const w = await templateWorld(); brain(w.app, { proposal: { ...w.spec, program: {} }, notes: "깨진 모양" });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, "제안", w.owner.id);
  assert.equal(listRuns(w.app, { kind: "observe-template" })[0]!.outcome, "rejected");
  assert.equal(getTemplateDraft(w.app, d.id).proposal, null);
});
test("fix1 CLI login also masks source vault values left from earlier key auth", async () => {
  const w = await templateWorld(); const value = "private-earlier-source-key-321";
  await w.app.vault.set(`observe/${w.s.id}/secret-key`, value);
  brain(w.app, { ask: `확인 ${value}` });
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, `입력 ${value}`, w.owner.id);
  assert.equal(seen.at(-1)!.prompt.includes(value), false);
  assert.equal(JSON.stringify(getTemplateDraft(w.app, d.id)).includes(value), false);
});
