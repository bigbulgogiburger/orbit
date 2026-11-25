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
      // ORB-234: codex·orbit 도 진단에 쓴다 - 증명 대신 "바꿀 수 없게"(읽기 전용·도구 없이·빈 폴더, 도구 흔적이면 결과 버림).
      operationsBrain()!.check(app, agent.id);
      const result = await operationsBrain()!.run(app, { agentId: agent.id,
        runId: "synthetic", prompt: "untrusted log" });
      if (kind === "orbit") {
        // orbit 은 프로세스 안 HTTP 두뇌라 대역 CLI 를 거치지 않는다 - 이 fixture 엔 키가 없어 공급자를 부르지 않고 끝난다.
        assert.equal(result.ok, false);
        assert.equal(result.notCalled, true);
        assert.equal(existsSync(record), false);
      } else {
        assert.equal(result.ok, true);
        assert.deepEqual(JSON.parse(result.text).reads, []);
      }
      if (kind === "claude-code" || kind === "codex") {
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
          assert.ok(!argv.includes("--dangerously-skip-permissions"));
        } else {
          // 저장된 workspace-write·allowBash 를 덮어 읽기 전용·승인 묻지 않음으로 잠근다.
          assert.equal(argv[argv.indexOf("-s") + 1], "read-only");
          assert.equal(argv[argv.indexOf("-a") + 1], "never");
          assert.ok(argv.includes("exec"));
          assert.ok(!argv.includes("workspace-write"));
          assert.ok(!argv.some(a => a.includes("danger")));
        }
      }
      assert.deepEqual(getBrain(app, p.name).options, p.options);
    } finally { registerAdapter(original); }
  });
}
