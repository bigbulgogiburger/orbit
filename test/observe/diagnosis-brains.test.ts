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
for (const kind of ["claude-code", "codex", "orbit", "fake"] as const) {
  test(`R1-1 diagnosis forces ${kind} capability limits`, async (t) => {
    const app = memApp();
    app.env = { ...childEnv(process.env), HOME: app.home,
      USERPROFILE: app.home, APPDATA: app.home, LOCALAPPDATA: app.home };
    app.env.GH_TOKEN = "reads";
    const p = saveBrain(app, { name: `diag-${kind}`, kind,
      auth: { mode: "env" }, // 이 fixture 는 능력 차단만 검증하며 사용자 CLI 로그인 상태는 읽지 않는다.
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
      // read-only/never cannot disable Codex command execution. Reject it before
      // admission as well as at the direct runner boundary, like Orbit.
      if (kind === "codex" || kind === "orbit") {
        assert.throws(() => operationsBrain()!.check(app, agent.id), /도구.*끌 수 없어.*claude-code/);
        await assert.rejects(operationsBrain()!.run(app, { agentId: agent.id,
          runId: "synthetic", prompt: "untrusted log" }), /도구.*끌 수 없어.*claude-code/);
        assert.equal(invoked, false);
        assert.equal(existsSync(record), false);
        t.diagnostic(`${kind}: adapter calls=0, subprocesses=0`);
      } else {
        operationsBrain()!.check(app, agent.id);
        const result = await operationsBrain()!.run(app, { agentId: agent.id,
          runId: "synthetic", prompt: "untrusted log" });
        assert.equal(result.ok, true);
        assert.deepEqual(JSON.parse(result.text).reads, []);
        if (kind !== "fake") {
          const calls: string[][] = readFileSync(record, "utf8").trim()
            .split("\n").map(l => JSON.parse(l));
          const argv = calls.at(-1)!;
          t.diagnostic(JSON.stringify({ kind, argv }));
          assert.ok(argv.includes("--tools="));
          assert.ok(argv.includes("--allowedTools="));
          assert.ok(argv.includes("--restricted"));
          assert.ok(argv.includes("--strict-mcp-config"));
          assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
          assert.ok(!argv.includes("--dangerously-skip-permissions"));
        }
      }
      assert.deepEqual(getBrain(app, p.name).options, p.options);
    } finally { registerAdapter(original); }
  });
}
