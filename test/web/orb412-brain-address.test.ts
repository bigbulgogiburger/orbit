import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getBrain, runBrain, type BrainProfile } from "../../src/brains/index.ts";
import { one, run } from "../../src/core/db.ts";
import { addPerson } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { oText } from "../brains/mock-api.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const address = "https://llm.example.invalid/v1";
const fixture = "orb412-address-fixture";
const unsafe = [
  `${address}?key=${fixture}`, `https://account:${fixture}@llm.example.invalid/v1`,
  `${address}#${fixture}`, "https://@llm.example.invalid/v1",
];

async function world() {
  const app = memApp({ vault: createMemoryVault() });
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

test("ORB-412 resaving a legacy displayed address preserves its stored destination and vault key", async () => {
  const { app, owner, viewer } = await world();
  const profile = { name: "legacy", kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "openai", baseUrl: address } };
  assert.equal((await owner.post("/api/brains", profile)).status, 200);
  assert.equal((await owner.put("/api/brains/legacy/key", { value: "sk-test-fixture-only-legacy-key" })).status, 200);
  const stored = () => one<{ profile: string; key_ref: string | null }>(app.db, "SELECT profile, key_ref FROM brains WHERE name = ?", profile.name)!;
  const ref = stored().key_ref!;
  assert.ok(ref);
  for (const [legacy, options, warning] of [
    [`${address}?key=${fixture}`, { api: "openai", baseUrl: address }, "query"],
    [`invalid-${fixture}`, { api: "openai" }, "hidden"],
  ] as const) {
    run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", legacy, profile.name);
    const list = await viewer.get("/api/brains");
    assert.ok(!list.text.includes(fixture));
    assert.equal((list.json as { brains: { name: string; baseUrlWarning?: string }[] }).brains.find(b => b.name === profile.name)?.baseUrlWarning, warning);
    const saved = await owner.post("/api/brains", { ...profile, label: "edited", options });
    assert.equal(saved.status, 200);
    assert.ok(!saved.text.includes(fixture));
    assert.equal((JSON.parse(stored().profile) as BrainProfile).options.baseUrl, legacy);
    assert.equal(stored().key_ref, ref);
    assert.equal(await app.vault.get(ref), "sk-test-fixture-only-legacy-key");
  }
  run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", `${address}?key=${fixture}`, profile.name);
  assert.equal((await owner.post("/api/brains", { ...profile, replaceBaseUrl: true })).status, 200);
  assert.equal((JSON.parse(stored().profile) as BrainProfile).options.baseUrl, address);
  assert.equal(stored().key_ref, null);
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

test("FX16a-1 the model endpoint ignores list metadata and still rejects unknown settings", async () => {
  const { app, owner } = await world();
  const name = "older-client";
  const profile = { name, kind: "orbit", model: "fixture", options: { baseUrl: address } };
  assert.equal((await owner.post("/api/brains", profile)).status, 200);
  const legacy = `${address}?key=${fixture}`;
  run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", legacy, name);
  const list = await owner.get("/api/brains");
  const displayed = (list.json as { brains: (BrainProfile & { baseUrlWarning?: string })[] }).brains.find(b => b.name === name)!;
  assert.equal(displayed.baseUrlWarning, "query");
  const readStored = () => one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = ?", name)!.profile;
  const saved = await owner.post("/api/brains", { ...displayed, label: "Updated" });
  assert.equal(saved.status, 200, saved.text);
  const stored = readStored();
  assert.equal((JSON.parse(stored) as BrainProfile).options.baseUrl, legacy);
  for (const key of ["keyPresent", "unsupported", "lastProbe", "probeGen", "baseUrlWarning"]) {
    assert.equal(Object.hasOwn(JSON.parse(stored), key), false, key);
  }
  assert.ok(!saved.text.includes(fixture));
  assert.equal((await owner.post("/api/brains", { ...displayed, unknownSetting: true })).status, 400);
  assert.equal(readStored(), stored);
});

test("FX16a-2 HTTP save accepts empty query and fragment delimiters", async () => {
  const { app, owner } = await world();
  const name = "empty-delimiters";
  for (const baseUrl of [`${address}?`, `${address}#`, `${address}?#`]) {
    const response = await owner.post("/api/brains", { name, kind: "orbit", model: "fixture", options: { baseUrl } });
    assert.equal(response.status, 200, response.text);
    const row = one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = ?", name)!;
    assert.equal((JSON.parse(row.profile) as BrainProfile).options.baseUrl, baseUrl);
    assert.equal(Object.hasOwn(response.json as object, "baseUrlWarning"), false);
  }
});

for (const [caseId, suffix, baseUrl, allowed] of [
  ["FX16a-2", "empty query", `${address}?`, true],
  ["FX16a-2", "empty fragment", `${address}#`, true],
  ["FX16a-2", "query value", `${address}?key=${fixture}`, false],
  ["FX16a-2", "fragment value", `${address}#${fixture}`, false],
  ["FX16a-2", "user info", `https://user:${fixture}@llm.example.invalid/v1`, false],
  ["FX17-4", "trailing space", `${address} `, true],
  ["FX17-4", "leading space", ` ${address}`, true],
  ["FX17-4", "spaces around a query value", ` ${address}?key=x `, false],
  ["FX17-4", "spaces around a fragment value", ` ${address}#frag `, false],
  ["FX17-4", "spaces around user info", ` https://user:${fixture}@llm.example.invalid/v1 `, false],
  ["FX17-4", "spaces around empty user info", " https://@llm.example.invalid/v1 ", false],
] as const) {
  test(`${caseId} stored address with ${suffix} is checked on probe and execution`, async t => {
    const { app, owner } = await world();
    const name = "legacy-model";
    const profile = { name, kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "openai", baseUrl: address } };
    assert.equal((await owner.post("/api/brains", profile)).status, 200);
    const key = "sk-test-fixture-only-legacy-key";
    assert.equal((await owner.put(`/api/brains/${name}/key`, { value: key })).status, 200);
    run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", baseUrl, name);
    const fetchModel = t.mock.method(globalThis, "fetch", async (..._args: Parameters<typeof fetch>) => Response.json(oText("done")));
    const probe = await owner.post(`/api/brains/${name}/probe`);
    const result = await runBrain(app, getBrain(app, name), { prompt: "fixture", cwd: app.home });
    assert.equal(probe.status, 200, probe.text);
    assert.equal((probe.json as { status: string }).status, allowed ? "pass" : "fail", probe.text);
    assert.equal(result.outcome, allowed ? "completed" : "unavailable", result.error ?? "");
    const calls = fetchModel.mock.calls;
    assert.equal(calls.length, allowed ? 1 : 0);
    if (allowed) {
      assert.equal(calls[0]!.arguments[0], `${address}/chat/completions`);
      assert.equal(new Headers(calls[0]!.arguments[1]?.headers).get("Authorization"), `Bearer ${key}`);
      assert.equal(result.finalText, "done");
    } else {
      assert.match(probe.text, /사용자 정보·질의·조각/);
      assert.ok(!probe.text.includes(fixture));
    }
  });
}
