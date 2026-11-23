import assert from "node:assert/strict";
import { after, test } from "node:test";
import { one, run } from "../../src/core/db.ts";
import { secretRef } from "../../src/deploy/credentials.ts";
import type { Target } from "../../src/deploy/types.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const token = "mock+ORB412/token?=";
const username = "fixture-user";
const forms = [token, Buffer.from(token).toString("base64"), encodeURIComponent(token),
  Buffer.from(`${username}:${token}`).toString("base64"), encodeURIComponent(`${username}:${token}`)];

async function world() {
  const memory = createMemoryVault();
  let unreadable = false;
  let existingTokenRef: string | undefined;
  let existingToken = false;
  const vault = { ...memory, get: (ref: string) => {
    if (unreadable && ref.endsWith("/token")) throw new Error(token);
    if (existingToken && ref.endsWith("/token")) { existingTokenRef = ref; return Promise.resolve(token); }
    return memory.get(ref);
  } };
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const member = addPerson(app, { name: "member", role: "viewer" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  setMember(app, project.id, member.id, "viewer", "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const reader = client(ws, await login(app, ws, member.id));
  const spec = { name: "fixture", projectId: project.id, endpoint: "https://jenkins.example.invalid", job: "release", transport: { kind: "https" } };
  const created = await api.post("/api/deploy/targets", spec);
  assert.equal(created.status, 200);
  const target = created.json as Target;
  const path = `/api/deploy/targets/${target.id}`;
  const stored = () => one<{ data: string }>(app.db, "SELECT data FROM deploy_targets WHERE id = ?", target.id)!.data;
  const update = (parameters: Target["parameters"]) => api.patch(path, { version: (JSON.parse(stored()) as Target).version, parameters });
  const set = (field: string, value: string) => api.put(`${path}/secret`, { field, value });
  const list = () => reader.get(`/api/deploy/targets?projectId=${project.id}`);
  return { app, api, memory, spec, target, stored, update, set, list, breakVault: () => { unreadable = true; },
    useExistingToken: () => { existingToken = true; }, existingTokenRef: () => existingTokenRef };
}

test("ORB-412 checks a generated target's credential ref before creating fixed parameters", async () => {
  const w = await world();
  w.useExistingToken();
  const response = await w.api.post("/api/deploy/targets", {
    ...w.spec, name: "other", parameters: { VALUE: { kind: "fixed", value: token } },
  });
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(token));
  assert.match(w.existingTokenRef() ?? "", /^deploy\/dpt-[a-z0-9-]+\/token$/);
  assert.notEqual(w.existingTokenRef(), secretRef(w.target.id, "token"));
  assert.equal(one<{ count: number }>(w.app.db, "SELECT count(*) AS count FROM deploy_targets")?.count, 1);
});

test("ORB-412 blocks Jenkins credential forms in fixed and enum parameter saves for the same target", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: token } })).status, 400, "also protects a token entered before a username");
  assert.equal((await w.set("username", username)).status, 200);
  const previous = w.stored();
  for (const value of forms) {
    for (const parameters of [
      { VALUE: { kind: "fixed", value } } as const,
      { VALUE: { kind: "enum" as const, values: ["public", `prefix-${value}-suffix`] } },
    ]) {
      const response = await w.update(parameters);
      assert.equal(response.status, 400);
      assert.match(response.text, /시크릿 저장소/);
      assert.ok(!response.text.includes(value));
      assert.equal(w.stored(), previous);
    }
  }
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: username } })).status, 200);
  assert.equal((await w.api.post("/api/deploy/targets", { ...w.spec, name: "other", parameters: { VALUE: { kind: "fixed", value: token } } })).status, 200);
});

test("ORB-412 blocks later token registration when parameters already contain its forms", async () => {
  const w = await world();
  assert.equal((await w.set("username", username)).status, 200);
  assert.equal((await w.set("token", "other-fixture-token")).status, 200);
  assert.equal((await w.update({ VALUE: { kind: "enum", values: ["public", `prefix-${forms[3]}`] } })).status, 200);
  const previous = w.stored();
  const response = await w.set("token", token);
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(token));
  assert.ok(!response.text.includes(forms[3]!));
  assert.equal(w.stored(), previous);
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), "other-fixture-token");
});

test("ORB-412 masks only matching legacy Jenkins parameter values in a member list", async () => {
  const w = await world();
  assert.equal((await w.set("username", username)).status, 200);
  assert.equal((await w.set("token", token)).status, 200);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    FIXED: { kind: "fixed", value: `prefix-${forms[2]}` },
    CHOICE: { kind: "enum", values: [username, forms[3], "public"] },
  }), w.target.id);
  const previous = w.stored();
  const response = await w.list();
  assert.equal(response.status, 200);
  for (const value of forms) assert.ok(!response.text.includes(value));
  const [target] = (response.json as { targets: Target[] }).targets;
  assert.deepEqual(target?.parameters, { FIXED: { kind: "fixed", value: "***" }, CHOICE: { kind: "enum", values: [username, "***", "public"] } });
  assert.equal(w.stored(), previous);
});

test("ORB-412 allows parameter saves if the vault is unreadable and masks unverified values in the list", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  w.breakVault();
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: token } })).status, 200);
  assert.ok(w.stored().includes(token));
  const response = await w.list();
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(token));
  const [target] = (response.json as { targets: (Target & { secrets: { token: null } })[] }).targets;
  assert.equal(target?.secrets.token, null);
  assert.deepEqual(target?.parameters.VALUE, { kind: "fixed", value: "***" });
});
