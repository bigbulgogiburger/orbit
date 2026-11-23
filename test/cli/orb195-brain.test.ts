import assert from "node:assert/strict";
import { after, test } from "node:test";
import { main } from "../../src/cli/main.ts";
import { brainKeyCommand } from "../../src/cli/org.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { run } from "../../src/core/db.ts";
import { openApp } from "../../src/daemon/daemon.ts";
import { cleanupDirs, tmpDir } from "../brains/helpers.ts";
import { FAKE_KEY, productionApp } from "../brains/orb195-helpers.ts";

after(cleanupDirs);
function terminal(home: string) {
  const out: string[] = [], err: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home, ORBIT_DEV: "" } };
  const invoke = async (...args: string[]) => {
    out.length = 0; err.length = 0;
    const code = await main(args, io);
    return { code, out: out.join(""), err: err.join("") };
  };
  return { io, out, err, invoke };
}

test("ORB-195-cli: add/edit/list/rm and auth fields; no fixed builtin or fake in production", async () => {
  const term = terminal(tmpDir("orbit-195-cli-"));
  assert.equal((await term.invoke("project", "list", "--auth", "vault-key")).code, 64, "brain flags must not widen other CLI commands");
  assert.deepEqual(JSON.parse((await term.invoke("brain", "list", "--json")).out).brains, []);
  const add = await term.invoke("brain", "add", "custom", "--kind", "claude-code", "--auth", "vault-key", "--model", "custom-model", "--json");
  assert.equal(add.code, 0);
  assert.equal(JSON.parse(add.out).brain.auth.mode, "vault-key");
  assert.match((await term.invoke("brain", "list")).out, /vault-key.*키 없음/);
  const edit = await term.invoke("brain", "edit", "custom", "--auth", "cli-login", "--label", "edited", "--json");
  assert.equal(edit.code, 0);
  assert.equal(JSON.parse(edit.out).brain.label, "edited");
  assert.equal((await term.invoke("brain", "add", "custom", "--kind", "codex")).code, 1);
  assert.equal((await term.invoke("brain", "add", "dummy", "--kind", "fake")).code, 2);
  assert.equal((await term.invoke("brain", "rm", "custom")).code, 0);
  assert.deepEqual(JSON.parse((await term.invoke("brain", "list", "--json")).out).brains, []);
});

test("ORB-195-cli-key: injected hidden input only; argument misuse never reflects the value", async () => {
  const term = terminal(tmpDir("orbit-195-cli-key-"));
  const misuse = await term.invoke("brain", "key", "set", "model", FAKE_KEY);
  assert.equal(misuse.code, 64);
  assert.ok(!misuse.err.includes(FAKE_KEY));
  const app = productionApp();
  saveBrain(app, { name: "model", kind: "claude-code", auth: { mode: "vault-key" } }, "test");
  try {
    assert.equal(await brainKeyCommand(app, "set", "model", term.io, async () => FAKE_KEY), 0);
    assert.match(term.out.join(""), /키: 있음/);
    assert.equal(await brainKeyCommand(app, "clear", "model", term.io), 0);
    assert.match(term.out.join(""), /키: 없음/);
    assert.ok(!JSON.stringify([term.out, term.err]).includes(FAKE_KEY));
  } finally { app.db.close(); }
});

test("ORB-412 model CLI errors identify the field or argument without repeating its text", async () => {
  const term = terminal(tmpDir("orbit-412-cli-"));
  const fixture = "orb412-cli-fixture";
  const add = ["brain", "add", "fixture", "--kind", "codex", "--auth", "env"];
  const rejected = await term.invoke(...add, "--env", `PLAIN,${fixture}`);
  assert.equal(rejected.code, 2);
  assert.match(rejected.err, /2번째.*변수 이름.*시크릿 저장소/);
  assert.ok(!rejected.err.includes(fixture));
  assert.equal((await term.invoke(...add)).code, 0);
  const edit = await term.invoke("brain", "edit", "fixture", "--env", fixture);
  assert.equal(edit.code, 2);
  assert.match(edit.err, /1번째.*변수 이름/);
  assert.ok(!edit.err.includes(fixture));
  assert.deepEqual(JSON.parse((await term.invoke("brain", "list", "--json")).out).brains[0].envAllow, []);
});

test("ORB-412 model CLI usage errors omit pasted options and positional arguments", async () => {
  const term = terminal(tmpDir("orbit-412-cli-"));
  const fixture = "orb412-cli-usage-fixture";
  for (const args of [
    ["brain", "add", "fixture", `--${fixture}`],
    ["brain", "add", "fixture", "--env", `--${fixture}`],
    ["brain", "add", "fixture", "extra", fixture],
    ["brain", fixture, "--env", fixture],
  ]) {
    const result = await term.invoke(...args);
    assert.equal(result.code, 64);
    assert.ok(!result.err.includes(fixture));
    assert.match(result.err, /orbit (?:brain|help brain)/);
  }
});

test("ORB-412 CLI kind changes validate an inherited legacy address", async () => {
  const home = tmpDir("orbit-412-address-");
  const term = terminal(home);
  assert.equal((await term.invoke("brain", "add", "legacy", "--kind", "orbit", "--auth", "env")).code, 0);
  const fixture = "orb412-cli-address-fixture";
  const app = openApp(home, term.io.env);
  try {
    run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = 'legacy'",
      `https://llm.example.invalid/v1?key=${fixture}`);
  } finally { app.db.close(); }
  const edit = await term.invoke("brain", "edit", "legacy", "--kind", "codex", "--auth", "cli-login", "--json");
  assert.equal(edit.code, 2);
  assert.match(edit.err, /시크릿 저장소/);
  assert.ok(!JSON.stringify(edit).includes(fixture));
  const list = await term.invoke("brain", "list", "--json");
  assert.ok(!list.out.includes(fixture));
  assert.equal(JSON.parse(list.out).brains[0].kind, "orbit");
  const repaired = await term.invoke("brain", "edit", "legacy", "--kind", "codex", "--auth", "cli-login", "--options", "{}", "--json");
  assert.equal(repaired.code, 0);
  assert.equal(JSON.parse(repaired.out).brain.kind, "codex");
});
