import assert from "node:assert/strict";
import { after, test } from "node:test";
import { one, run } from "../../src/core/db.ts";
import { secretRef } from "../../src/deploy/credentials.ts";
import { PARAMETER_UNVERIFIED as HIDDEN } from "../../src/deploy/parameter-secrets.ts";
import type { Target } from "../../src/deploy/types.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { TOKEN, world as jenkinsWorld } from "./helpers.ts";
import { execute, reconcile, requestCard, verifyTarget } from "../../src/deploy/operations.ts";
import { getTarget, saveTarget, settingsLocked } from "../../src/deploy/store.ts";
import { looksLikeJenkinsToken } from "../../ui/src/lib/deploy-guide.ts";

after(cleanup);

const token = "mock+ORB412/token?=fixture-extended";
const username = "fixture-user";
const forms = [token, Buffer.from(token).toString("base64"), encodeURIComponent(token),
  Buffer.from(`${username}:${token}`).toString("base64"), encodeURIComponent(`${username}:${token}`)];

async function world() {
  const memory = createMemoryVault();
  const reads: string[] = [];
  let unreadable = false;
  let deletionFails = false;
  const vault = { ...memory, get: (ref: string) => {
    reads.push(ref);
    if (unreadable) throw new Error(token);
    return memory.get(ref);
  }, delete: async (ref: string) => {
    if (deletionFails && ref.endsWith("/token")) throw new Error(token);
    await memory.delete(ref);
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
    fixVault: () => { unreadable = false; }, path, failTokenDeletion: () => { deletionFails = true; }, reads };
}

test("FX16a-3 new targets can save normal rules without querying the unavailable vault", async () => {
  const w = await world();
  w.breakVault();
  w.reads.length = 0;
  const parameters = { CHANNEL: { kind: "fixed", value: "stable" } };
  const created = await w.api.post("/api/deploy/targets", { ...w.spec, name: "draft", parameters });
  assert.equal(created.status, 200, created.text);
  const { id } = created.json as Target;
  const target = getTarget(w.app, id);
  assert.equal(target.enabled, false);
  assert.equal(target.credentialRevision, 0);
  assert.deepEqual(target.parameters, parameters);
  assert.deepEqual((created.json as Target).parameters, parameters);

  const generated = "11" + "a1".repeat(16);
  const response = await w.api.post("/api/deploy/targets", {
    ...w.spec, name: "other", parameters: { CHANNEL: { kind: "fixed", value: generated } },
  });
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(generated));
  assert.equal(one<{ count: number }>(w.app.db, "SELECT count(*) AS count FROM deploy_targets")?.count, 2);
  assert.deepEqual(w.reads, []);
});

test("FX16a-3 a vault outage still blocks new rules on a credentialed target", async () => {
  const w = await world();
  assert.equal((await w.set("username", username)).status, 200);
  assert.equal((await w.set("token", token)).status, 200);
  const previous = w.stored();
  w.breakVault();
  const response = await w.update({ CHANNEL: { kind: "fixed", value: "stable" } });
  assert.equal(response.status, 409);
  assert.match(response.text, /OS 자격 증명 저장소/);
  assert.ok(!response.text.includes(token));
  assert.equal(w.stored(), previous);
});

test("ORB-412 keeps a Jenkins-generated token out of the first rules save on an empty target", async () => {
  const w = await world();
  const generated = "11" + "a1".repeat(16);
  const spec = { ...w.spec, name: "new target" };
  for (const parameters of [
    { FIXED: { kind: "fixed", value: generated } },
    { CHOICE: { kind: "enum", values: ["public", `prefix-${generated}-suffix`] } },
  ]) {
    const rejected = await w.api.post("/api/deploy/targets", { ...spec, parameters });
    assert.equal(rejected.status, 400);
    assert.ok(!rejected.text.includes(generated));
    assert.ok(!(await w.list()).text.includes(generated));
    assert.equal(one<{ count: number }>(w.app.db, "SELECT count(*) AS count FROM deploy_targets")?.count, 1);
  }
  const created = await w.api.post("/api/deploy/targets", { ...spec, parameters: { FIXED: { kind: "fixed", value: "production" },
    REVISION: { kind: "fixed", value: "11" + "c3".repeat(19) } } });
  assert.equal(created.status, 200);
  const { id } = created.json as Target;
  assert.equal(await w.memory.get(secretRef(id, "token")), null);
  const saved = await w.api.put(`/api/deploy/targets/${id}/secret`, { field: "token", value: generated });
  assert.equal(saved.status, 200);
  assert.equal(await w.memory.get(secretRef(id, "token")), generated);
  assert.ok(!(await w.list()).text.includes(generated));
});

test("FX14a-1 a 32-digit checksum stays visible and supports issuance and GET-only recovery", async () => {
  const w = await jenkinsWorld();
  try {
    const checksum = "b2".repeat(16);
    const t = getTarget(w.app, w.target.id);
    t.parameters = { CHECKSUM: { kind: "fixed", value: checksum } };
    saveTarget(w.app, t);
    w.state.xml = w.state.xml.replace("</parameterDefinitions>", "<hudson.model.StringParameterDefinition><name>CHECKSUM</name></hudson.model.StringParameterDefinition></parameterDefinitions>");
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const listed = await api.get(`/api/deploy/targets?projectId=${w.project.id}`);
    assert.equal(listed.status, 200);
    const [row] = (listed.json as { targets: Target[] }).targets;
    assert.deepEqual(row?.parameters, t.parameters);
    const verified = await verifyTarget(w.app, t.id, t.version, w.owner.id, w.transport);
    assert.deepEqual(verified.parameters, t.parameters);
    const input = { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture" };
    await assert.rejects(requestCard(w.app, t.id, { ...input, parameters: { CHECKSUM: "changed" } }, w.owner.id, w.transport), /FIXED_PARAMETER_CHANGED/);
    const card = await requestCard(w.app, t.id, { ...input, parameters: { CHECKSUM: checksum } }, w.owner.id, w.transport);
    assert.match(card.body, new RegExp(checksum));
    w.answer(card);
    w.state.queueStatus = 401;
    const d = await execute(w.app, card.id, w.owner.id, { version: card.version, seenViewHash: card.viewHash }, () => {}, w.transport);
    assert.equal(d.status, "unknown");
    assert.equal((await api.put(`/api/deploy/targets/${t.id}/secret`, { field: "token", value: "c3".repeat(16) })).status, 200);
    w.state.queueStatus = 200;
    assert.equal((await reconcile(w.app, d.id, w.owner.id, w.transport)).status, "succeeded");
    assert.equal(w.state.posts, 1);
  } finally { await w.close(); }
});

test("FX14a-1 recognizes generated shapes and an actual registered legacy token", async () => {
  const w = await world();
  const legacy = "d4".repeat(16);
  const generated = "11" + "a1".repeat(16);
  assert.equal(looksLikeJenkinsToken(legacy), false);
  assert.equal(looksLikeJenkinsToken(generated), true);
  const parameters: Target["parameters"] = { VALUE: { kind: "enum", values: [legacy, "latest"] } };
  assert.equal((await w.update(parameters)).status, 200);
  const prior = w.stored();
  const rejected = await w.set("token", legacy);
  assert.equal(rejected.status, 400);
  assert.ok(!rejected.text.includes(legacy));
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), null);
  assert.equal(w.stored(), prior);
  assert.equal((await w.update({})).status, 200);
  assert.equal((await w.set("token", legacy)).status, 200);
  assert.equal((await w.update(parameters)).status, 400);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    VALUE: { kind: "enum", values: [legacy, `prefix-${generated}-suffix`, "latest"] },
  }), w.target.id);
  const listed = await w.list();
  const [row] = (listed.json as { targets: Target[] }).targets;
  assert.deepEqual(row?.parameters.VALUE, { kind: "enum", values: ["***", "***", "latest"] });
  for (const secret of [legacy, generated]) assert.ok(!listed.text.includes(secret));
});

test("FX17-2 only an exact public fixed value can enter a deployment card", async () => {
  const w = await jenkinsWorld();
  try {
    const t = getTarget(w.app, w.target.id);
    t.parameters = { FILTER: { kind: "fixed", value: "release-*" } };
    saveTarget(w.app, t);
    const input = { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture" };
    await assert.rejects(requestCard(w.app, t.id, { ...input, parameters: { FILTER: "***" } }, w.owner.id, w.transport), /FIXED_PARAMETER_CHANGED/);
    assert.equal(one(w.app.db, "SELECT 1 FROM deploy_intents"), undefined);
    const card = await requestCard(w.app, t.id, { ...input, parameters: { FILTER: "release-*" } }, w.owner.id, w.transport);
    assert.ok(card.body.split("\n").includes('FILTER = "release-*"'));
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

test("FX17-2 a secret fixed value blocks issuance and directs the owner to the rules", async t => {
  const w = await jenkinsWorld();
  try {
    const legacy = "d4".repeat(16);
    const { id } = w.target;
    for (const [label, credential, secret, mask] of [
      ["current token", legacy, legacy, "***"],
      ["generated token shape", legacy, "11" + "a1".repeat(16), "***"],
      ["token equal to the mask", "***", "***", ""],
    ] as const) {
      await t.test(label, async () => {
        await w.app.vault.set(secretRef(id, "token"), credential);
        const target = getTarget(w.app, id);
        target.parameters = { PIN: { kind: "fixed", value: secret } };
        saveTarget(w.app, target);
        for (const parameters of [{ PIN: secret }, { PIN: mask }, {}]) {
          await assert.rejects(requestCard(w.app, id, { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture", parameters }, w.owner.id, w.transport),
            (error: Error) => /SECRET_IN_CARD.*규칙에서 빼 주세요/.test(error.message) && !error.message.includes(secret));
        }
      });
    }
    assert.equal(one(w.app.db, "SELECT 1 FROM deploy_intents"), undefined);
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

test("FX18-2 a secret in stored choices blocks issuance for both displayed choices", async t => {
  const w = await jenkinsWorld();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const target = getTarget(w.app, w.target.id);
    for (const [kind, secret] of [["current token", TOKEN], ["generated token shape", "11" + "a1".repeat(16)]] as const) {
      target.parameters = { CHANNEL: { kind: "enum", values: [secret, "***"] } };
      saveTarget(w.app, target);
      const listed = await api.get(`/api/deploy/targets?projectId=${w.project.id}`);
      assert.equal(listed.status, 200);
      assert.ok(!listed.text.includes(secret));
      const [shown] = (listed.json as { targets: Target[] }).targets;
      const channel = shown?.parameters.CHANNEL;
      assert.equal(channel?.kind, "enum");
      assert.deepEqual(channel.values, ["***", "***"]);
      for (const [choice, value] of channel.values.entries()) {
        await t.test(`${kind}: ${choice === 0 ? "default" : "second"} choice`, async () => {
          const input = { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture", parameters: { CHANNEL: value } };
          await assert.rejects(requestCard(w.app, target.id, input, w.owner.id, w.transport),
            (error: Error) => /SECRET_IN_CARD.*허용 파라미터 규칙에 토큰이 들어 있어요.*규칙에서 빼 주세요/.test(error.message) &&
              !error.message.includes(secret));
        });
      }
    }
    assert.equal(one(w.app.db, "SELECT 1 FROM deploy_intents"), undefined);
    assert.equal(one(w.app.db, "SELECT 1 FROM approvals WHERE kind = 'deploy'"), undefined);
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

test("FX18-2 public choices, including literal stars, still issue the chosen value", async () => {
  const w = await jenkinsWorld();
  try {
    const target = getTarget(w.app, w.target.id);
    target.parameters = { CHANNEL: { kind: "enum", values: ["stable", "***"] } };
    saveTarget(w.app, target);
    for (const value of ["stable", "***"]) {
      const input = { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture", parameters: { CHANNEL: value } };
      const card = await requestCard(w.app, target.id, input, w.owner.id, w.transport);
      assert.ok(card.body.split("\n").includes(`CHANNEL = ${JSON.stringify(value)}`));
    }
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

test("ORB-412 rejects an exact short token while allowing ordinary words containing it", async () => {
  const w = await world();
  assert.equal((await w.set("token", "prod")).status, 200);
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: "prod" } })).status, 400);
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: "production" } })).status, 200);
  assert.match((await w.list()).text, /production/);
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

test("FX17-1 public fixed values round-trip through a vault outage and recovery", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  const parameters: Target["parameters"] = {
    FILTER: { kind: "fixed", value: "release-*" }, CHANNEL: { kind: "fixed", value: "stable" },
  };
  assert.equal((await w.update(parameters)).status, 200);
  w.breakVault();
  const listed = await w.list();
  assert.equal(listed.status, 200);
  const [shown] = (listed.json as { targets: Target[] }).targets;
  w.fixVault();
  const saved = await w.api.patch(w.path, { version: shown!.version, parameters: {
    ...shown!.parameters, CHANNEL: { kind: "fixed", value: "canary" },
  } });
  const expected = { ...parameters, CHANNEL: { kind: "fixed", value: "canary" } };
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(getTarget(w.app, w.target.id).parameters, expected);
  // 토큰을 읽지 못한 동안은 값을 모두 가려요(#435 리뷰 4) - 가린 자리는 고칠 때 옛 값으로 돌아가 왕복은 그대로예요.
  assert.deepEqual(shown!.parameters, { FILTER: { kind: "fixed", value: HIDDEN }, CHANNEL: { kind: "fixed", value: HIDDEN } });
  assert.deepEqual((saved.json as Target).parameters, expected);
});

test("FX17-1 an unreadable vault still masks generated token shapes", async () => {
  const w = await world();
  const generated = "11" + "a1".repeat(16);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    FIXED: { kind: "fixed", value: generated }, CHOICE: { kind: "enum", values: ["stable", `prefix-${generated}`] },
  }), w.target.id);
  w.breakVault();
  const listed = await w.list();
  assert.equal(listed.status, 200);
  assert.ok(!listed.text.includes(generated));
  assert.deepEqual((listed.json as { targets: Target[] }).targets[0]?.parameters, {
    FIXED: { kind: "fixed", value: HIDDEN }, CHOICE: { kind: "enum", values: [HIDDEN, HIDDEN] },
  });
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

test("FX17-3 an unreadable vault preserves unchanged rules and holds real edits", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  const generated = "11" + "a1".repeat(16);
  const parameters: Target["parameters"] = {
    FIXED: { kind: "fixed", value: "public" }, CHOICE: { kind: "enum", values: ["blue", generated] },
  };
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify(parameters), w.target.id);
  const previous = w.stored();
  w.breakVault();
  const rejected = await w.update({ VALUE: { kind: "fixed", value: token } });
  assert.equal(rejected.status, 409);
  assert.match(rejected.text, /OS 자격 증명 저장소/);
  assert.ok(!rejected.text.includes(token));
  assert.equal(w.stored(), previous);
  const response = await w.list();
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(token));
  assert.ok(!response.text.includes(generated));
  const [target] = (response.json as { targets: (Target & { secrets: { token: null } })[] }).targets;
  assert.equal(target?.secrets.token, null);
  const displayed: Target["parameters"] = {
    FIXED: { kind: "fixed", value: HIDDEN }, CHOICE: { kind: "enum", values: [HIDDEN, HIDDEN] },
  };
  assert.deepEqual(target?.parameters, displayed);
  const literal = { ...target!.parameters, FIXED: { kind: "fixed", value: "***" } } satisfies Target["parameters"];
  const held = await w.update(literal);
  assert.equal(held.status, 409, held.text);
  assert.equal(w.stored(), previous);
  const patched = await w.api.patch(w.path, { version: target!.version, name: "renamed", parameters: target!.parameters });
  assert.equal(patched.status, 200);
  assert.ok(!patched.text.includes(generated));
  assert.deepEqual((patched.json as Target).parameters, target!.parameters);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, parameters);
  w.fixVault();
  const duplicate = await w.update({ ...target!.parameters, CHOICE: { kind: "enum", values: ["blue", "blue"] } });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.text, /같은 선택값은 한 번만/);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, parameters);
  const saved = await w.update(literal);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, { ...parameters, FIXED: literal.FIXED });
});

test("FX14a-2 preserves masked enum slots and rejects reorder and duplicates", async () => {
  const w = await world();
  const generated = "11" + "a1".repeat(16);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    VALUE: { kind: "enum", values: [generated, "latest"] },
  }), w.target.id);
  const previous = w.stored();
  const shown = ((await w.list()).json as { targets: Target[] }).targets[0]!.parameters;
  assert.deepEqual(shown.VALUE, { kind: "enum", values: ["***", "latest"] });
  for (const value of ["latest", "previous"]) {
    const reordered = await w.update({ VALUE: { kind: "enum", values: [value, "***"] } });
    assert.equal(reordered.status, 400);
    assert.match(reordered.text, /가린 줄을 그대로.*실제 값으로 다시/);
    assert.equal((reordered.json as { error: { detail: { field: string } } }).error.detail.field, "parameters");
    assert.equal(w.stored(), previous);
  }
  assert.equal((await w.update(shown)).status, 200);
  const updated = await w.update({ VALUE: { kind: "enum", values: ["***", "stable"] } });
  assert.equal(updated.status, 200);
  assert.ok(!updated.text.includes(generated));
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters.VALUE, { kind: "enum", values: [generated, "stable"] });
  const saved = w.stored();
  const duplicate = { VALUE: { kind: "enum" as const, values: ["stable", "stable"] } };
  for (const rejected of [await w.update(duplicate), await w.api.post("/api/deploy/targets", { ...w.spec, name: "new target", parameters: duplicate })]) {
    assert.equal(rejected.status, 400);
    assert.match(rejected.text, /같은.*한 번/);
    assert.equal((rejected.json as { error: { detail: { field: string } } }).error.detail.field, "parameters");
  }
  assert.equal(w.stored(), saved);
});

test("FX15a-1 preserves every masked enum slot or replaces the entire enum with real values", async () => {
  const w = await world();
  const first = "11" + "a1".repeat(16), second = "11" + "b2".repeat(16);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    VALUE: { kind: "enum", values: [first, second, "latest"] },
  }), w.target.id);
  const [shown] = ((await w.list()).json as { targets: Target[] }).targets;
  assert.deepEqual(shown?.parameters.VALUE, { kind: "enum", values: ["***", "***", "latest"] });
  const previous = w.stored();
  const update = (values: string[]) => w.update({ VALUE: { kind: "enum", values } });
  for (const values of [["latest", "***", "stable"], ["***", "stable", "latest"], ["***", "***"], ["***", "***", "latest", "***"]]) {
    const rejected = await update(values);
    assert.equal(rejected.status, 400, JSON.stringify(values));
    const { error } = rejected.json as { error: { message: string; detail: { field: string } } };
    assert.match(error.message, /가린 줄을 그대로.*실제 값으로 다시/);
    assert.equal(error.detail.field, "parameters");
    assert.equal(w.stored(), previous);
  }
  const saved = await update(["***", "***", "stable"]);
  assert.equal(saved.status, 200);
  assert.deepEqual((saved.json as Target).parameters.VALUE, { kind: "enum", values: ["***", "***", "stable"] });
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters.VALUE, { kind: "enum", values: [first, second, "stable"] });
  const kept = w.stored();
  assert.equal((await update(["canary", first])).status, 400);
  assert.equal((await update(["canary", "canary"])).status, 400);
  assert.equal(w.stored(), kept);
  assert.equal((await update(["canary", "stable"])).status, 200);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters.VALUE, { kind: "enum", values: ["canary", "stable"] });
});

test("ORB-412 protects an old token in both the PATCH response and credential rotation", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    VALUE: { kind: "fixed", value: token },
  }), w.target.id);
  const previous = JSON.parse(w.stored()) as Target;
  const patched = await w.api.patch(w.path, { version: previous.version, enabled: false });
  assert.equal(patched.status, 200);
  assert.ok(!patched.text.includes(token));
  assert.equal((patched.json as Target).parameters.VALUE?.kind, "fixed");
  for (const response of [
    await w.set("token", "rotated-token"),
    await w.api.del(`${w.path}/secret?field=token`),
  ]) {
    assert.equal(response.status, 400);
    assert.match(response.text, /지금 토큰.*먼저 빼/);
    assert.ok(!response.text.includes(token));
  }
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), token);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, previous.parameters);
  assert.ok(!(await w.list()).text.includes(token));
  assert.equal((await w.update({ VALUE: { kind: "fixed", value: "public" } })).status, 200);
  assert.equal((await w.set("token", "rotated-token")).status, 200);
  assert.equal((await w.api.del(`${w.path}/secret?field=token`)).status, 200);
});

test("FX16a-4 an unreadable old token can be replaced and the locked deployment reconciled by GET", async () => {
  const w = await jenkinsWorld();
  try {
    const t = getTarget(w.app, w.target.id);
    t.parameters = { CHANNEL: { kind: "fixed", value: "stable" } };
    saveTarget(w.app, t);
    w.state.xml = w.state.xml.replace("</parameterDefinitions>",
      "<hudson.model.StringParameterDefinition><name>CHANNEL</name></hudson.model.StringParameterDefinition></parameterDefinitions>");
    await verifyTarget(w.app, t.id, t.version, w.owner.id, w.transport);
    const card = await w.card();
    w.answer(card);
    w.state.queueStatus = 401;
    const d = await execute(w.app, card.id, w.owner.id, { version: card.version, seenViewHash: card.viewHash }, () => {}, w.transport);
    assert.equal(d.status, "unknown");
    assert.equal(settingsLocked(w.app, t.id), true);
    assert.equal(w.state.posts, 1);

    const vault = w.app.vault;
    const ref = secretRef(t.id, "token");
    w.app.vault = { ...vault, get: async key => {
      const value = await vault.get(key);
      if (key === ref && value === TOKEN) throw new Error("unreadable fixture item");
      return value;
    } };
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const put = (value: string) => api.put(`/api/deploy/targets/${t.id}/secret`, { field: "token", value });
    const conflicting = await put("stable");
    assert.equal(conflicting.status, 400, conflicting.text);
    assert.equal(await vault.get(ref), TOKEN);
    const rotated = await put("new-fixture-token");
    assert.equal(rotated.status, 200, rotated.text);
    assert.equal(await w.app.vault.get(ref), "new-fixture-token");
    assert.equal(settingsLocked(w.app, t.id), true);

    const before = { gets: w.state.gets, posts: w.state.posts };
    w.state.queueStatus = 200;
    assert.equal((await reconcile(w.app, d.id, w.owner.id, w.transport)).status, "succeeded");
    assert.equal(settingsLocked(w.app, t.id), false);
    assert.ok(w.state.gets > before.gets);
    assert.equal(w.state.posts - before.posts, 0);
  } finally { await w.close(); }
});

for (const [operation, tokenKind, oldToken] of [
  ["replace", "legacy", "d4".repeat(16)], ["delete", "legacy", "d4".repeat(16)], ["replace", "generated", "11" + "a1".repeat(16)],
] as const) {
  test(`FX18-1 ${operation} a ${tokenKind} token retained in locked rules without losing GET recovery`, async () => {
    const w = await jenkinsWorld();
    try {
      const replacement = "fx18-mock-replacement";
      const target = getTarget(w.app, w.target.id);
      target.parameters = { CHANNEL: { kind: "enum", values: ["stable", "d4".repeat(16)] } };
      saveTarget(w.app, target);
      w.state.xml = w.state.xml.replace("</parameterDefinitions>",
        "<hudson.model.StringParameterDefinition><name>CHANNEL</name></hudson.model.StringParameterDefinition></parameterDefinitions>");
      await verifyTarget(w.app, target.id, target.version, w.owner.id, w.transport);
      const input = { root: w.root, branch: w.branch, expectedCommit: w.head(), reason: "fixture", parameters: { CHANNEL: "stable" } };
      const card = await requestCard(w.app, target.id, input, w.owner.id, w.transport);
      w.answer(card);
      w.state.queueStatus = 401;
      const d = await execute(w.app, card.id, w.owner.id, { version: card.version, seenViewHash: card.viewHash }, () => {}, w.transport);
      assert.equal(d.status, "unknown");
      assert.equal(settingsLocked(w.app, target.id), true);
      assert.equal(w.state.posts, 1);

      // Reconstruct the old target after reserving its deployment, independent of today's card guard.
      const ref = secretRef(target.id, "token");
      target.parameters = { CHANNEL: { kind: "enum", values: ["stable", oldToken] } };
      run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify(target.parameters), target.id);
      await w.app.vault.set(ref, oldToken);
      const ws = await serve(w.app);
      const api = client(ws, await login(w.app, ws, w.owner.id));
      const path = `/api/deploy/targets/${target.id}`;
      const updateRules = (values: string[]) => api.patch(path, {
        version: getTarget(w.app, target.id).version, parameters: { CHANNEL: { kind: "enum", values } },
      });
      const setToken = (value: string) => api.put(`${path}/secret`, { field: "token", value });
      const list = () => api.get(`/api/deploy/targets?projectId=${w.project.id}`);
      const locked = await updateRules(["stable"]);
      assert.equal(locked.status, 409, locked.text);
      assert.match(locked.text, /TARGET_SETTINGS_LOCKED/);
      assert.equal((await setToken("stable")).status, 400, "the new token still cannot match a rule");
      assert.equal(await w.app.vault.get(ref), oldToken);

      const before = { gets: w.state.gets, posts: w.state.posts };
      const changed = operation === "delete" ? await api.del(`${path}/secret?field=token`) : await setToken(replacement);
      assert.equal(changed.status, 200, changed.text);
      assert.equal(await w.app.vault.get(ref), operation === "delete" ? null : replacement);
      assert.deepEqual(getTarget(w.app, target.id).parameters, target.parameters);
      assert.equal(settingsLocked(w.app, target.id), true);
      const audit = one<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE subject = ? AND action = ? ORDER BY id DESC LIMIT 1",
        target.id, operation === "delete" ? "deploy.secret.clear" : "deploy.secret.set");
      assert.deepEqual(JSON.parse(audit!.detail), { field: "token", retainedRuleToken: "옛 토큰이 규칙에 남음" });

      const obscured = async () => {
        const response = await list();
        assert.equal(response.status, 200, response.text);
        assert.ok(!response.text.includes(oldToken), "the old value remains masked after changing the vault");
        assert.ok(!response.text.includes("retiredTokenSlots"));
        assert.deepEqual((response.json as { targets: Target[] }).targets[0]?.parameters.CHANNEL, { kind: "enum", values: ["stable", "***"] });
      };
      await obscured();
      if (operation === "delete") assert.equal((await setToken(replacement)).status, 200);
      w.state.queueStatus = 200;
      assert.equal((await reconcile(w.app, d.id, w.owner.id, w.transport)).status, "succeeded");
      assert.equal(settingsLocked(w.app, target.id), false);
      assert.ok(w.state.gets > before.gets);
      assert.deepEqual(w.state.auth.slice(-2), Array(2).fill("Basic " + Buffer.from(`jenkins-user:${replacement}`).toString("base64")));
      assert.equal(w.state.posts - before.posts, 0);
      const verified = await verifyTarget(w.app, target.id, getTarget(w.app, target.id).version, w.owner.id, w.transport);
      assert.deepEqual(verified.parameters.CHANNEL, { kind: "enum", values: ["stable", "***"] });
      await assert.rejects(requestCard(w.app, target.id, input, w.owner.id, w.transport), /SECRET_IN_CARD.*규칙에서 빼 주세요/);
      const kept = await updateRules(["canary", "***"]);
      assert.equal(kept.status, 200, kept.text);
      assert.ok(!kept.text.includes(oldToken));
      assert.deepEqual(getTarget(w.app, target.id).parameters.CHANNEL, { kind: "enum", values: ["canary", oldToken] });
      assert.equal((await updateRules(["stable", "canary"])).status, 200);
      assert.equal(getTarget(w.app, target.id).retiredTokenSlots, undefined);
      await verifyTarget(w.app, target.id, getTarget(w.app, target.id).version, w.owner.id, w.transport);
      assert.match((await requestCard(w.app, target.id, input, w.owner.id, w.transport)).body, /CHANNEL = "stable"/);
    } finally { await w.close(); }
  });
}

test("FX16a-4 token replacement skips the old token read without values and still reports a failed write", async () => {
  const w = await world();
  assert.equal((await w.set("token", token)).status, 200);
  w.reads.length = 0;
  const vault = w.app.vault;
  w.app.vault = { ...vault, set: async () => { throw new Error("write failed"); } };
  const previous = w.stored();
  const failed = await w.set("token", "new-fixture-token");
  assert.equal(failed.status, 409, failed.text);
  assert.match(failed.text, /VAULT_UNAVAILABLE/);
  assert.equal(w.stored(), previous);
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), token);
  w.app.vault = vault;
  assert.equal((await w.set("token", "new-fixture-token")).status, 200);
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), "new-fixture-token");
  assert.equal(w.reads.filter(ref => ref === secretRef(w.target.id, "token")).length, 0);
});

test("FX16a-5 a public fixed value can be edited to literal stars and appears on the next card", async () => {
  const w = await jenkinsWorld();
  try {
    const t = getTarget(w.app, w.target.id);
    t.parameters = { FILTER: { kind: "fixed", value: "release-*" } };
    saveTarget(w.app, t);
    w.state.xml = w.state.xml.replace("</parameterDefinitions>",
      "<hudson.model.StringParameterDefinition><name>FILTER</name></hudson.model.StringParameterDefinition></parameterDefinitions>");
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const parameters = { FILTER: { kind: "fixed", value: "***" } };
    const saved = await api.patch(`/api/deploy/targets/${t.id}`, { version: t.version, parameters });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual((saved.json as Target).parameters, parameters);
    const current = getTarget(w.app, t.id);
    assert.deepEqual(current.parameters, parameters);
    await verifyTarget(w.app, t.id, current.version, w.owner.id, w.transport);
    const card = await w.card();
    assert.ok(card.body.split("\n").includes('FILTER = "***"'));
    assert.ok(!card.body.includes("release-*"));
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

test("FX16a-5 only hidden slots are restored when a public enum value becomes literal stars", async () => {
  const w = await world();
  const generated = "11" + "a1".repeat(16);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    FIXED: { kind: "fixed", value: generated }, CHOICE: { kind: "enum", values: [generated, "public"] },
    PUBLIC: { kind: "enum", values: ["stable", "canary"] },
  }), w.target.id);
  const [shown] = ((await w.list()).json as { targets: Target[] }).targets;
  assert.deepEqual(shown?.parameters, {
    FIXED: { kind: "fixed", value: "***" }, CHOICE: { kind: "enum", values: ["***", "public"] },
    PUBLIC: { kind: "enum", values: ["stable", "canary"] },
  } satisfies Target["parameters"]);
  const response = await w.update({ ...shown!.parameters,
    CHOICE: { kind: "enum", values: ["***", "***"] }, PUBLIC: { kind: "enum", values: ["***", "canary"] },
  });
  assert.equal(response.status, 200, response.text);
  assert.ok(!response.text.includes(generated));
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, {
    FIXED: { kind: "fixed", value: generated }, CHOICE: { kind: "enum", values: [generated, "***"] },
    PUBLIC: { kind: "enum", values: ["***", "canary"] },
  });
});

test("FX17-1 partial deletion masks only the values matching the remaining token", async () => {
  const w = await world();
  assert.equal((await w.set("username", username)).status, 200);
  assert.equal((await w.set("token", token)).status, 200);
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    VALUE: { kind: "fixed", value: forms[3] },
    CHOICE: { kind: "enum", values: ["stable", `Basic ${forms[3]}`, `${username}:${token}`, forms[4]] },
  }), w.target.id);
  w.failTokenDeletion();
  const version = (JSON.parse(w.stored()) as Target).version;
  const deletion = await w.api.del(`${w.path}?version=${version}`);
  assert.equal(deletion.status, 409);
  assert.equal(await w.memory.get(secretRef(w.target.id, "username")), null);
  assert.equal(await w.memory.get(secretRef(w.target.id, "token")), token);
  const listed = await w.list();
  assert.equal(listed.status, 200);
  assert.ok(!listed.text.includes(forms[3]!));
  assert.deepEqual((listed.json as { targets: Target[] }).targets[0]?.parameters, {
    VALUE: { kind: "fixed", value: "***" }, CHOICE: { kind: "enum", values: ["stable", "***", "***", "***"] },
  });
});
