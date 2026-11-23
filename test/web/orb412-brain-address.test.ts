import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { BrainProfile } from "../../src/brains/index.ts";
import { one, run } from "../../src/core/db.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const address = "https://llm.example.invalid/v1";
const fixture = "orb412-address-fixture";
const unsafe = [
  `${address}?key=${fixture}`, `https://account:${fixture}@llm.example.invalid/v1`,
  `${address}#${fixture}`, `${address}?`, `${address}#`, "https://@llm.example.invalid/v1",
];

async function world() {
  const app = memApp();
  const ws = await serve(app);
  const owner = addPerson(app, { name: "owner" }, "test");
  const viewer = addPerson(app, { name: "viewer", role: "viewer" }, "test");
  return { app, owner: client(ws, await login(app, ws, owner.id)), viewer: client(ws, await login(app, ws, viewer.id)) };
}

test("ORB-412 rejects unsafe model addresses before creating or changing a profile", async () => {
  const { app, owner } = await world();
  const profile = { name: "direct", kind: "orbit", model: "fixture", options: { baseUrl: address } };
  const stored = () => one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = ?", profile.name)?.profile;
  for (const baseUrl of unsafe) {
    const response = await owner.post("/api/brains", { ...profile, options: { baseUrl } });
    assert.equal(response.status, 400);
    assert.match(response.text, /시크릿 저장소/);
    assert.ok(!response.text.includes(fixture));
    assert.equal(stored(), undefined);
  }
  assert.equal((await owner.post("/api/brains", profile)).status, 200);
  const previous = stored();
  assert.ok(previous?.includes(address));
  for (const baseUrl of unsafe) {
    assert.equal((await owner.post("/api/brains", { ...profile, options: { baseUrl } })).status, 400);
    assert.equal(stored(), previous);
  }
  assert.equal((await owner.post("/api/brains", { ...profile, options: { baseUrl: null } })).status, 200, "null keeps the provider default");
});

test("ORB-412 lists old model addresses without user info, query or fragment", async () => {
  const { app, owner, viewer } = await world();
  const name = "direct";
  assert.equal((await owner.post("/api/brains", { name, kind: "orbit", model: "fixture", options: { baseUrl: address } })).status, 200);
  const legacy = `https://acct:${fixture}@llm.example.invalid/v1?key=${fixture}#${fixture}`;
  run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", legacy, name);
  const response = await viewer.get("/api/brains");
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(fixture));
  const brain = (response.json as { brains: BrainProfile[] }).brains.find((b) => b.name === name);
  assert.equal(brain?.options.baseUrl, address);
  assert.ok(one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = ?", name)?.profile.includes(legacy));
  const probe = await owner.post(`/api/brains/${name}/probe`);
  assert.equal(probe.status, 200);
  assert.equal((probe.json as { status: string }).status, "fail");
  assert.match(probe.text, /사용자 정보·질의·조각/);
  assert.ok(!probe.text.includes(fixture));
});
