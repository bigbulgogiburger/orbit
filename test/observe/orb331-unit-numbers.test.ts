// ORB-331 — 관측 지문이 단위 붙은 숫자(1ms·0ms·2s·10KB·5%)를 지우지 않아 같은 에러가 일감 둘로 갈렸다. 되돌리면 여기 단언이 빨개진다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork, listWork } from "../../src/org/work.ts";
import { addSource, confirmHost, getSource, incidentFor, injectTool, readSource, safeLog, scanHost, setSourceSecret, type Connection } from "../../src/observe/index.ts";
import { normalize } from "../../src/observe/group.ts";
import { secretValues } from "../../src/runner/secrets.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

async function world(o: { secret?: string; logKind?: "tail" | "docker-logs" | "journalctl" } = {}) {
  const app = memApp({ vault: createMemoryVault() });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "제목 시험" }, "test");
  const watcher = createAgent(app, { name: "watcher", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  let raw = "";
  injectTool(app, async (cli) => {
    const stdout = cli === "ssh-keyscan" ? "example.internal ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n"
      : cli === "aws" ? JSON.stringify({ events: raw.split("\n").map((message, index) => ({ eventId: `event-${index}`, message, timestamp: app.now().getTime() })) })
      : o.logKind === "journalctl" ? raw.split("\n").map(MESSAGE => JSON.stringify({ MESSAGE })).join("\n")
      : o.logKind === "docker-logs" ? raw.split("\n").map(line => `${app.now().toISOString()} ${line}`).join("\n") : raw;
    return { started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: false };
  });
  const connection: Connection = o.secret === undefined
    ? { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } }, log: o.logKind === "journalctl"
      ? { kind: "journalctl", service: "app", since: "2026-10-20T00:00:00Z" } : o.logKind === "docker-logs"
        ? { kind: "docker-logs", container: "app", since: "2026-10-20T00:00:00Z" } : { kind: "tail", path: "/var/log/app.log", lines: 100 } }
    : { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "keys" } };
  // Fingerprint regressions isolate logs; default-on numeric monitoring is exercised in metrics.test.ts.
  const source = await addSource(app, { name: "가짜 로그", projectId: project.id, agentId: watcher.id, connection,
    ...(connection.kind === "ssh" ? { metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } } : {}),
  }, owner.id);
  if (o.secret === undefined) {
    await scanHost(app, source.id, owner.id);
    confirmHost(app, source.id, getSource(app, source.id).pendingHost!.fingerprint, owner.id);
  } else {
    await setSourceSecret(app, source.id, "access-id", "FAKEACCESSID", owner.id);
    await setSourceSecret(app, source.id, "secret-key", o.secret, owner.id);
  }
  const ingest = async (value: unknown) => {
    raw = typeof value === "string" ? value : JSON.stringify(value);
    const result = await readSource(app, source.id);
    assert.equal(result.status, "ok", result.problem ?? "");
    return listWork(app)[0]!;
  };
  return { app, ingest, source };
}

test("ORB-331 Z-02 걸린 시간만 다른 같은 에러 두 줄(1ms·0ms)은 한 이슈·2회", async () => {
  const w = await world();
  await w.ingest("INFO GET /api/orders/uat46jrnA-ERROR-x 404 1ms");
  await w.ingest("INFO GET /api/orders/uat46jrnA-ERROR-x 404 0ms");
  const items = listWork(w.app).filter((x) => x.kind === "incident");
  assert.equal(items.length, 1, `같은 에러가 이슈 ${items.length}개로 갈렸다: ${items.map((x) => x.title).join(" | ")}`);
  assert.equal(incidentFor(w.app, items[0]!.id)!.count, 2);
  assert.doesNotMatch(items[0]!.title, /\dms/, "제목에 걸린 시간이 남았다");
  // 다른 주소(쿠폰)는 따로
  await w.ingest("INFO GET /api/checkout?coupon=UAT46JRNB-ERROR 200 3ms");
  assert.equal(listWork(w.app).filter((x) => x.kind === "incident").length, 2);
});

test("ORB-331 normalize: 숫자+단위는 숫자째 <n>, 낱말 속 숫자(uat46jrnA·x86_64·v2)는 그대로", () => {
  for (const [a, b] of [["took 1ms", "took 0ms"], ["slow 1532ms", "slow 12ms"], ["retry in 2s", "retry in 30s"], ["body 10KB", "body 512KB"], ["cpu 5%", "cpu 97.5%"], ["wait 1.5s", "wait 2.25s"]]) {
    assert.equal(normalize(a!), normalize(b!), `${a} ≠ ${b}`);
  }
  assert.equal(normalize("INFO GET /x 404 1ms"), "INFO GET /x <n> <n>");
  assert.equal(normalize("cpu 5%"), "cpu <n>");
  assert.equal(normalize("/api/orders/uat46jrnA-ERROR-x"), "/api/orders/uat46jrnA-ERROR-x");
  assert.equal(normalize("arch x86_64 v2"), "arch x86_64 v2");
  assert.notEqual(normalize("GET /a 404 1ms"), normalize("GET /b 404 1ms"), "다른 주소까지 하나로 묶였다");
  // 숫자로 시작하는 식별자는 단위가 아니다 — 서로 다른 장애를 한 일감으로 합치지 않는다(묶음 Codex)
  assert.notEqual(normalize("ERROR GET /api/2fa failed"), normalize("ERROR GET /api/3ds failed"));
  assert.notEqual(normalize("ERROR upstream 4xx"), normalize("ERROR upstream 5xx"));
  assert.equal(normalize("ERROR GET /api/2fa failed"), "ERROR GET /api/2fa failed");
  assert.equal(normalize("took 3min"), normalize("took 12min"));
});
