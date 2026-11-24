import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { join } from "node:path";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { one, run } from "../../src/core/db.ts";
import { injectTool } from "../../src/observe/index.ts";
import type { Source } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
const publicKey = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("base64url").replaceAll("-", "+").replaceAll("_", "/");

for (const [kind, message] of [
  ["missing", "이 PC 에서 키 파일을 찾지 못했어요"],
  ["unreadable", "키 파일을 읽을 권한이 없어요"],
  ["public", "개인 키 파일 모양이 아니에요(공개 키 .pub 를 고르셨나요?)"],
] as const) {
  test("ORB-431 key preflight rejects " + kind + " on save and connection test before any child", async (t) => {
    const app = memApp();
    const owner = addPerson(app, { name: "owner" }, "test");
    const project = createProject(app, { name: "fixture" }, "test");
    const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
    createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
    const keyPath = join(app.home, "private-path-marker.pem");
    const keyBody = "sensitive-fixture-content";
    const calls: string[] = [];
    injectTool(app, async (cli) => {
      calls.push(cli);
      const stdout = cli === "ssh-keyscan" ? "fixture ssh-ed25519 " + publicKey : "";
      return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
    });
    const ws = await serve(app);
    const api = client(ws, await login(app, ws, owner.id));
    const target = { host: "fixture.internal", port: 22, user: "operator", auth: { kind: "key-file", path: keyPath, passphrase: false } };
    const connection = { kind: "ssh", target, log: { kind: "tail", path: "/var/log/app", lines: 20 } };
    const input = { name: "fixture", projectId: project.id, agentId: agent.id, connection };
    const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n";
    writeFileSync(keyPath, privateKey);
    const saved = await api.post("/api/observe/sources", input);
    assert.equal(saved.status, 200);
    const { id } = saved.json as Source;
    const path = "/api/observe/sources/" + id;
    const verified = await api.post(path + "/connect", { expectedFingerprint: fingerprint });
    assert.equal((verified.json as Source).status, "ok");
    assert.ok(calls.includes("ssh"));
    calls.length = 0;

    if (kind === "missing") await fs.unlink(keyPath);
    if (kind === "public") writeFileSync(keyPath, "ssh-ed25519 " + publicKey + " " + keyBody);
    if (kind === "unreadable") {
      const open = fs.open;
      t.mock.method(fs, "open", (...args: Parameters<typeof fs.open>) => {
        if (args[0] === keyPath) throw Object.assign(new Error(keyPath + " " + keyBody), { code: "EACCES" });
        return open(...args);
      });
    }

    for (const response of [await api.post("/api/observe/sources", input), await api.patch(path, { target })]) {
      assert.equal(response.status, 409);
      const { error } = response.json as { error: { code: string; message: string; detail: { next: string } } };
      assert.equal(error.code, "HOLD");
      assert.equal(error.message, message);
      assert.equal(error.detail.next, "settings");
      assert.ok(!response.text.includes("private-path-marker") && !response.text.includes(keyBody));
    }
    assert.equal(one<{ n: number }>(app.db, "SELECT count(*) AS n FROM observe_sources")?.n, 1);

    const read = await api.post(path + "/connect", {});
    assert.equal(read.status, 200);
    const state = read.json as Source;
    assert.equal(state.status, "unreadable");
    assert.equal(state.problem, message);
    assert.equal(state.problemNext, "settings");
    const list = (await api.get("/api/observe/sources")).json as { sources: Source[] };
    assert.equal(list.sources[0]?.problemNext, "settings");

    // Legacy row with no confirmed key, and a previously confirmed row that is explicitly rescanned.
    for (const hostKey of [null, state.hostKey]) {
      run(app.db, "UPDATE observe_sources SET data = json_set(data, '$.hostKey', json(?)) WHERE id = ?", JSON.stringify(hostKey), id);
      const checked = await api.post(path + "/connect", { expectedFingerprint: fingerprint });
      assert.equal(checked.status, 409);
      assert.equal((checked.json as { error: { message: string } }).error.message, message);
    }
    assert.deepEqual(calls, []);
  });
}
