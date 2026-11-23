import assert from "node:assert/strict";
import { after, test } from "node:test";
import { all } from "../../src/core/db.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const fixture = "orb412-setting-fixture";

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const ws = await serve(app);
  return { app, owner, project, api: client(ws, await login(app, ws, owner.id)) };
}

test("ORB-412 profile errors identify the position of unknown fields and invalid or forbidden environment names", async () => {
  const { api } = await world();
  const profile = { name: "model", kind: "codex", auth: { mode: "env" } };
  for (const [body, error, secret] of [
    [{ ...profile, [fixture]: true }, /4번째.*칸/, fixture],
    [{ ...profile, envAllow: ["PLAIN", fixture] }, /2번째.*변수 이름/, fixture],
    [{ ...profile, envAllow: ["PLAIN", "ORBIT_ORB412_FIXTURE"] }, /2번째.*변수 이름/, "ORBIT_ORB412_FIXTURE"],
  ] as const) {
    const result = await api.post("/api/brains", body);
    assert.equal(result.status, 400);
    assert.match(result.text, error);
    assert.ok(!result.text.includes(secret));
  }
});

test("ORB-412 channel errors omit unknown config names, duplicate users and duplicate channel names", async () => {
  const { api, owner } = await world();
  const data = { name: fixture, kind: "telegram", secretEnv: "ORBIT_TELEGRAM_TOKEN", config: { chatId: "42" } };
  const unknown = await api.post("/api/channels", { ...data, config: { ...data.config, [fixture]: true } });
  assert.equal(unknown.status, 400);
  assert.match(unknown.text, /2번째.*설정/);
  assert.ok(!unknown.text.includes(fixture));
  const telegramUserId = "123451234512345";
  const mapping = { telegramUserId, personId: owner.id };
  const duplicate = await api.post("/api/channels", { ...data, allowList: [mapping, mapping] });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.text, /2번째.*허용 사용자/);
  assert.ok(!duplicate.text.includes(telegramUserId));
  const unknownPerson = await api.post("/api/channels", { ...data, allowList: [{ ...mapping, personId: fixture }] });
  assert.equal(unknownPerson.status, 404);
  assert.match(unknownPerson.text, /1번째.*허용 사용자/);
  assert.ok(!unknownPerson.text.includes(fixture));
  const created = await api.post("/api/channels", data);
  assert.equal(created.status, 200);
  const { id } = created.json as { id: string };
  const badPatch = await api.patch(`/api/channels/${id}`, { config: { [fixture]: true } });
  assert.equal(badPatch.status, 400);
  assert.match(badPatch.text, /1번째.*설정/);
  assert.ok(!badPatch.text.includes(fixture));
  const nameTaken = await api.post("/api/channels", data);
  assert.equal(nameTaken.status, 409);
  assert.match(nameTaken.text, /같은 이름의 알림 채널이 있어요/);
  assert.ok(!nameTaken.text.includes(fixture));
});

test("ORB-412 tracker errors omit a duplicate source and unknown update field", async () => {
  const { api, project } = await world();
  const input = { kind: "github", repo: `example/${fixture}`, projectId: project.id };
  const first = await api.post("/api/trackers", input);
  assert.equal(first.status, 200);
  const duplicate = await api.post("/api/trackers", input);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.text, /같은 GitHub 트래커가 이미 붙어 있어요/);
  assert.ok(!duplicate.text.includes(fixture));
  const { id, version } = first.json as { id: string; version: number };
  const patch = await api.patch(`/api/trackers/${id}`, { version, [fixture]: true });
  assert.equal(patch.status, 400);
  assert.match(patch.text, /2번째.*칸/);
  assert.ok(!patch.text.includes(fixture));
});

test("ORB-412 monitoring and deployment validation omit unknown field names and duplicate target names", async () => {
  const { api, project } = await world();
  const unknown = await api.post("/api/observe/sources", { [fixture]: true });
  assert.equal(unknown.status, 400);
  assert.ok(!unknown.text.includes(fixture));
  const spec = { name: fixture, projectId: project.id, endpoint: "https://jenkins.example.invalid", job: "release", transport: { kind: "https" } };
  const badTarget = await api.post("/api/deploy/targets", { ...spec, [fixture]: true });
  assert.equal(badTarget.status, 400);
  assert.ok(!badTarget.text.includes(fixture));
  assert.equal((await api.post("/api/deploy/targets", spec)).status, 200);
  const duplicate = await api.post("/api/deploy/targets", spec);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.text, /같은 이름의 배포 대상/);
  assert.ok(!duplicate.text.includes(fixture));
});

test("ORB-412 omits pasted values from a deployment project error and both delete audit events", async () => {
  const { app, api, project } = await world();
  const spec = { name: fixture, projectId: project.id, endpoint: "https://jenkins.example.invalid", job: "release", transport: { kind: "https" } };
  const missing = await api.post("/api/deploy/targets", { ...spec, projectId: fixture });
  assert.equal(missing.status, 404);
  assert.match(missing.text, /프로젝트/);
  assert.ok(!missing.text.includes(fixture));
  const created = await api.post("/api/deploy/targets", spec);
  assert.equal(created.status, 200);
  const { id, version } = created.json as { id: string; version: number };
  const removed = await api.del(`/api/deploy/targets/${id}?version=${version}`);
  assert.equal(removed.status, 200);
  const rows = all(app.db, "SELECT * FROM audit WHERE action IN ('deploy.target.deleting', 'deploy.target.delete')");
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes(fixture));
  assert.ok(JSON.stringify(rows).includes(project.id));
});
