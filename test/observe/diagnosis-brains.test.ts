import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { adapterOf, getBrain, registerAdapter, saveBrain } from "../../src/brains/registry.ts";
import { commandWrapScope } from "../../src/brains/stream.ts";
import { operationsBrain } from "../../src/core/hooks.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);
const shim = fileURLToPath(new URL("./diagnosis-cli.mjs", import.meta.url));
for (const kind of ["claude-code", "codex", "hermes", "orbit", "fake"] as const) {
  test(`R1-1 diagnosis forces ${kind} capability limits`, async (t) => {
    const app = memApp();
    app.env = { ...childEnv(process.env), HOME: app.home,
      USERPROFILE: app.home, APPDATA: app.home, LOCALAPPDATA: app.home };
    app.env.GH_TOKEN = "reads";
    const p = saveBrain(app, { name: `diag-${kind}`, kind,
      permission: "workspace-write", options: { allowBash: true,
        toolsets: ["terminal"], noTools: false, diagnosis: false,
        allowedTools: ["Bash"], scenario: "ok",
        reply: '{"reads":[],"summary":"done"}' } }, "test");
    const project = createProject(app, { name: kind }, "test");
    const agent = createAgent(app, { name: kind, projectId: project.id,
      role: "ops", brain: p.name }, "test");
    const original = adapterOf(kind)!;
    const record = join(app.home, "argv.jsonl");
    let invoked = false;
    registerAdapter({ ...original,
      probe: () => ({ status: "pass", checks: [], version: "fake", at: app.now().toISOString() }),
      run: (profile, task, env) => {
        invoked = true;
        return commandWrapScope.run(c => ({ ...c, cli: process.execPath,
          args: [shim, kind, record, ...c.args] }),
        () => original.run(profile, task, env));
      } });
    try {
      if (kind === "hermes" || kind === "orbit") {
        await assert.rejects(operationsBrain()!(app, { agentId: agent.id,
          runId: "synthetic", prompt: "untrusted log" }), /도구.*차단/);
        assert.equal(invoked, false);
        assert.equal(existsSync(record), false);
        t.diagnostic(`${kind}: adapter calls=0, subprocesses=0`);
      } else {
        const result = await operationsBrain()!(app, { agentId: agent.id,
          runId: "synthetic", prompt: "untrusted log" });
        assert.equal(result.ok, true);
        assert.deepEqual(JSON.parse(result.text).reads, []);
        if (kind !== "fake") {
          const calls: string[][] = readFileSync(record, "utf8").trim()
            .split("\n").map(l => JSON.parse(l));
          const argv = calls.at(-1)!;
          t.diagnostic(JSON.stringify({ kind, argv }));
          if (kind === "claude-code") {
            assert.ok(argv.includes("--tools="));
            assert.ok(argv.includes("--allowedTools="));
            assert.ok(argv.includes("--restricted"));
            assert.ok(argv.includes("--strict-mcp-config"));
            assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
          } else {
            assert.equal(argv[argv.indexOf("-s") + 1], "read-only");
            assert.equal(argv[argv.indexOf("-a") + 1], "never");
          }
          assert.ok(!argv.includes("--dangerously-skip-permissions"));
        }
      }
      assert.deepEqual(getBrain(app, p.name).options, p.options);
    } finally { registerAdapter(original); }
  });
}
