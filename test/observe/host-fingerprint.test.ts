// ORB-220 - 알고 있는 서버 지문을 넣으면 기계가 대조해 같을 때만 바로 저장, 다르면 HOLD.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { all } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { listWork } from "../../src/org/work.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { addSource, confirmHost, getSource, injectTool, normalizeFingerprint, readSource, saveSource, scanHost } from "../../src/observe/index.ts";
import { call, cleanup, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
const shim = fileURLToPath(new URL("./fake-tool.mjs", import.meta.url));
// fake-tool.mjs 의 ssh-keyscan 이 돌려주는 키와 그 지문.
const KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const RECEIVED = `SHA256:${createHash("sha256").update(Buffer.from(KEY, "base64")).digest("base64").replace(/=+$/, "")}`;
const OTHER = `SHA256:${"B".repeat(43)}`;
let seq = 0;

async function world() {
  const app = memApp();
  app.env = { ...childEnv(process.env), HOME: app.home, USERPROFILE: app.home };
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: `지문-${++seq}` }, "test");
  const lead = createAgent(app, { name: `lead-${seq}`, role: "lead", projectId: project.id }, "test");
  const ops = createAgent(app, { name: `ops-${seq}`, role: "ops", projectId: project.id, reportsTo: lead.id }, "test");
  const record = join(app.home, "fake-record.jsonl"); const config = join(app.home, "fake-config.json");
  writeFileSync(config, JSON.stringify({ stdout: "" }));
  injectTool(app, (tool, args, o) => runArgv(process.execPath, [shim, tool, ...args], { ...o, env: { ...o.env, ORBIT_FAKE_CONFIG: config, ORBIT_FAKE_RECORD: record } }));
  const calls = (): unknown[] => existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean) : [];
  const source = await addSource(app, { projectId: project.id, agentId: ops.id, name: "가짜 서버",
    connection: { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } }, log: { kind: "docker-logs", container: "app", since: "2026-10-20T00:00:00Z" } },
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 },
  }, owner.id);
  const audits = (action: string) => all<{ detail: string }>(app.db, "SELECT detail FROM audit WHERE action = ? AND subject = ?", action, source.id);
  const setFixture = (fixture: object): void => writeFileSync(config, JSON.stringify(fixture));
  return { app, owner, source, calls, audits, setFixture };
}

test("ORB-419 SSH exit 255 explains fixed client diagnostics without reading or changing the pinned key", async () => {
  const w = await world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const pinned = (await scanHost(w.app, w.source.id, w.owner.id, RECEIVED)).hostKey;
  assert.ok(pinned);
  const cases = [
    ["@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @", /서버 지문이 확인한 값과 달라요.*지문을 다시 받아 대조/, 255, "host-changed"],
    ["Host key verification failed.", /서버 지문이 확인한 값과 달라요/, 255, "host-changed"],
    ["operator@example.internal: Permission denied (publickey,password).", /서버가 이 인증을 받지 않았어요/, 255, "connection"],
    ["operator@example.internal: Permission denied (password).", /서버가 이 인증을 받지 않았어요/, 255, "connection"],
    ["operator@example.internal: Permission denied (keyboard-interactive).", /서버가 이 인증을 받지 않았어요/, 255, "connection"],
    ["ssh: connect to host example.internal port 22: Connection timed out", /서버에 닿지 않아요/, 255, "connection"],
    ["ssh: connect to host example.internal port 22: Operation timed out", /서버에 닿지 않아요/, 255, "connection"],
    ["ssh: connect to host example.internal port 22: Connection refused", /서버가 연결을 거절했어요/, 255, "connection"],
    ["ssh: Could not resolve hostname example.internal: Name or service not known", /서버 주소를 찾지 못했어요/, 255, "connection"],
    ["operator@example.internal: other SSH failure", /연결·권한·명령·출력 상한을 확인하세요 \(종료 코드 255\)$/, 255, "connection"],
    ["operator@example.internal: Permission denied (publickey).", /연결·권한·명령·출력 상한을 확인하세요 \(종료 코드 1\)$/, 1, "settings"],
    ["Host key verification failed.", /연결·권한·명령·출력 상한을 확인하세요 \(종료 코드 1\)$/, 1, "settings"],
  ] as const;
  for (const [diagnostic, message, exitCode, next] of cases) {
    w.setFixture({ stdout: "ERROR output must not become an issue\n", stderr: `${diagnostic}\r\nprivate-stderr-fixture\n`, exitCode });
    const result = await readSource(w.app, w.source.id);
    assert.match(result.problem ?? "", message, diagnostic);
    assert.equal(result.problemNext, next);
    assert.equal(result.status, "unreadable");
    assert.equal(result.readResult, undefined);
    assert.equal(result.lastReadAt, null);
    assert.deepEqual(result.cursor, w.source.cursor);
    assert.deepEqual(result.hostKey, pinned);
    assert.equal(result.pendingHost, null);
  }
  assert.equal(listWork(w.app).length, 0);
  assert.equal(w.audits("observe.host.confirm").length, 1);
  const shown = JSON.stringify([getSource(w.app, w.source.id).problem, listRuns(w.app), listNotifications(w.app)]);
  assert.doesNotMatch(shown, /example\.internal|operator|private-stderr-fixture|Permission denied|Connection refused|REMOTE HOST IDENTIFICATION/);
});

test("ORB-419 ssh-keyscan failure uses fixed network guidance only when the diagnostic identifies it", async () => {
  const w = await world();
  const pinned = (await scanHost(w.app, w.source.id, w.owner.id, RECEIVED)).hostKey;
  const cases = [
    ["getaddrinfo example.internal: Name or service not known", 1, /서버 주소를 찾지 못했어요/, "connection"],
    ["connect (`example.internal'): Operation timed out", 1, /서버에 닿지 않아요/, "connection"],
    ["ssh: Could not resolve hostname example.internal: Name or service not known", 255, /서버 주소를 찾지 못했어요/, "connection"],
    ["", 1, /연결·권한·명령·출력 상한을 확인하세요/, "settings"],
  ] as const;
  for (const [stderr, exitCode, message, next] of cases) {
    w.setFixture({ keyscanFailure: { stderr, exitCode } });
    await assert.rejects(scanHost(w.app, w.source.id, w.owner.id), (e: unknown) => {
      assert.ok(e instanceof OrbitError);
      assert.equal(e.code, "HOLD");
      assert.equal(e.detail.next, next);
      assert.match(e.message, message);
      assert.doesNotMatch(e.message, /example\.internal|getaddrinfo|timed out/);
      return true;
    });
    assert.deepEqual(getSource(w.app, w.source.id).hostKey, pinned);
    assert.equal(getSource(w.app, w.source.id).pendingHost, null);
  }
});

for (const [label, diagnostic, message] of [
  ["authentication method list", "operator@example.internal: Permission denied (gssapi-with-mic,password).", /서버가 이 인증을 받지 않았어요/],
  ["banner exchange timeout", "Connection timed out during banner exchange", /서버에 닿지 않아요/],
  ["address and port timeout", "Connection to 2001:db8::12 port 2222 timed out", /서버에 닿지 않아요/],
] as const) {
  test(`OB1d RVX-3 OpenSSH ${label} is classified only for client exit 255`, async () => {
    const w = await world();
    createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
    const pinned = (await scanHost(w.app, w.source.id, w.owner.id, RECEIVED)).hostKey;
    for (const exitCode of [255, 1]) {
      w.setFixture({ stderr: `${diagnostic}\r\nprivate-stderr-fixture\r\n`, exitCode });
      const result = await readSource(w.app, w.source.id);
      assert.equal(result.status, "unreadable");
      assert.equal(result.readResult, undefined);
      assert.deepEqual(result.hostKey, pinned);
      assert.equal(result.problemNext, exitCode === 255 ? "connection" : "settings");
      assert.match(result.problem ?? "", exitCode === 255 ? message : /연결·권한·명령·출력 상한을 확인하세요 \(종료 코드 1\)$/);
    }
    const shown = JSON.stringify([getSource(w.app, w.source.id).problem, listRuns(w.app), listNotifications(w.app)]);
    assert.doesNotMatch(shown, /example\.internal|operator|2001:db8::12|private-stderr-fixture|Permission denied|timed out/);
  });
}

test("OB1b owner rescans a pinned host without reading logs and only confirmation replaces the pin", async () => {
  const w = await world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const previousBytes = Buffer.from(KEY, "base64");
  previousBytes[previousBytes.length - 1] = 1;
  const pinned = {
    key: `ssh-ed25519 ${previousBytes.toString("base64")}`,
    fingerprint: `SHA256:${createHash("sha256").update(previousBytes).digest("base64").replace(/=+$/, "")}`,
  };
  saveSource(w.app, { ...w.source, hostKey: pinned });
  w.setFixture({ stderr: "Host key verification failed.", exitCode: 255 });
  assert.equal((await readSource(w.app, w.source.id)).status, "unreadable");
  w.setFixture({});
  const ws = await serve(w.app);
  const projectOwner = addPerson(w.app, { name: "project-owner", role: "approver" }, "test");
  setMember(w.app, w.source.projectId, projectOwner.id, "owner", "test");
  const headersFor = async (personId: string) => {
    const session = await login(w.app, ws, personId);
    return { cookie: session.cookie, origin: ws.url, "x-orbit-csrf": session.csrf, "content-type": "application/json" };
  };
  const headers = await headersFor(w.owner.id);
  const limited = await headersFor(projectOwner.id);
  const path = `/api/observe/sources/${w.source.id}`;
  const listed = async () => {
    const r = await call(ws.port, "/api/observe/sources", { headers });
    assert.equal(r.status, 200);
    const row = (r.json as { sources: {
      id: string; status: string; problemNext: string; hostKey: { fingerprint: string }; pendingHost: { fingerprint: string } | null;
    }[] }).sources.find(s => s.id === w.source.id);
    assert.ok(row);
    return row;
  };
  assert.equal((await listed()).problemNext, "host-changed");
  const before = w.calls().length;
  assert.equal((await call(ws.port, `${path}/scan-host`, { method: "POST", headers: limited })).status, 403);
  assert.equal((await call(ws.port, `${path}/scan-host`, {
    method: "POST", headers: { ...headers, "x-orbit-csrf": "invalid" },
  })).status, 403);
  assert.equal(w.calls().length, before);
  assert.equal(getSource(w.app, w.source.id).pendingHost, null);

  assert.equal((await call(ws.port, `${path}/scan-host`, { method: "POST", headers })).status, 200);
  assert.equal(w.calls().length, before + 1);
  assert.match(String(w.calls().at(-1)), /"tool":"ssh-keyscan"/);
  assert.deepEqual(getSource(w.app, w.source.id).hostKey, pinned);
  const pending = await listed();
  assert.equal(pending.status, "unreadable");
  assert.equal(pending.problemNext, "host-changed");
  assert.deepEqual(pending.hostKey, { fingerprint: pinned.fingerprint });
  assert.deepEqual(pending.pendingHost, { fingerprint: RECEIVED });

  const confirm = (sessionHeaders: typeof headers, fingerprint: string) =>
    call(ws.port, `${path}/confirm-host`, { method: "POST", headers: sessionHeaders, body: { fingerprint } });
  assert.equal((await confirm(limited, RECEIVED)).status, 403);
  assert.equal((await confirm(headers, pinned.fingerprint)).status, 409);
  assert.deepEqual(getSource(w.app, w.source.id).hostKey, pinned);
  assert.equal((await confirm(headers, RECEIVED)).status, 200);
  const confirmed = getSource(w.app, w.source.id);
  assert.deepEqual(confirmed.hostKey, { key: `ssh-ed25519 ${KEY}`, fingerprint: RECEIVED });
  assert.equal(confirmed.pendingHost, null);
  assert.equal(confirmed.lastReadAt, null);
  assert.equal(w.calls().length, before + 1);
  assert.equal(listWork(w.app).length, 0);
});

// 실서버 확인(2026-11-23): 키를 바꿨다 되돌리면 받아 둔 지문이 남아, 읽기는 되는데 화면이 "지문을 확인해야 읽을 수 있어요" 와 옛 지문을 보였다.
// 저장 지문으로 SSH 가 끝까지 성공하면 서버가 아직 그 키를 가졌다는 증명이라, 대조용으로 받아 둔 지문만 지운다(신뢰 키는 그대로).
test("OB1c successful SSH with the pinned key clears a stale received fingerprint, failures keep it", async () => {
  const w = await world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const pinned = (await scanHost(w.app, w.source.id, w.owner.id, RECEIVED)).hostKey!;
  const stale = { key: `ssh-ed25519 ${"C".repeat(68)}`, fingerprint: OTHER };
  saveSource(w.app, { ...getSource(w.app, w.source.id), pendingHost: stale });

  w.setFixture({ stderr: "Host key verification failed.", exitCode: 255 });
  assert.equal((await readSource(w.app, w.source.id)).status, "unreadable");
  assert.deepEqual(getSource(w.app, w.source.id).pendingHost, stale);

  w.setFixture({ stdout: "" });
  assert.equal((await readSource(w.app, w.source.id, true)).status, "ok");
  assert.equal(getSource(w.app, w.source.id).pendingHost, null);
  assert.deepEqual(getSource(w.app, w.source.id).hostKey, pinned);

  saveSource(w.app, { ...getSource(w.app, w.source.id), pendingHost: stale });
  assert.equal((await readSource(w.app, w.source.id)).status, "ok");
  assert.equal(getSource(w.app, w.source.id).pendingHost, null);
  assert.deepEqual(getSource(w.app, w.source.id).hostKey, pinned);
});

test("ORB-220 matching known fingerprint is saved as the confirmed host key without a second click", async () => {
  const w = await world();
  const s = await scanHost(w.app, w.source.id, w.owner.id, RECEIVED);
  assert.deepEqual(s.hostKey?.fingerprint, RECEIVED);
  assert.equal(s.pendingHost, null);
  assert.equal(getSource(w.app, w.source.id).hostKey?.fingerprint, RECEIVED);
  assert.equal(w.audits("observe.host.confirm").length, 1);
  // 사람이 넣는 흔한 꼴(앞 SHA256: 생략·끝 = ·공백)도 같은 지문으로 본다.
  const v = await world();
  const loose = `  ${RECEIVED.slice("SHA256:".length)}=  `;
  assert.equal((await scanHost(v.app, v.source.id, v.owner.id, loose)).hostKey?.fingerprint, RECEIVED);
});

test("ORB-220 mismatching known fingerprint is held, nothing is saved, and the mismatch is audited", async () => {
  const w = await world();
  await assert.rejects(scanHost(w.app, w.source.id, w.owner.id, OTHER), (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && e.message.includes(RECEIVED) && !e.message.includes(OTHER));
  const s = getSource(w.app, w.source.id);
  assert.equal(s.hostKey, null);
  assert.equal(s.pendingHost, null);
  const audit = w.audits("observe.host.mismatch");
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0]!.detail), { received: RECEIVED });
  assert.equal(w.audits("observe.host.confirm").length, 0);
});

test("ORB-220 malformed known fingerprint is rejected before any ssh child runs", async () => {
  const w = await world();
  for (const bad of ["SHA256:짧음", "MD5:aa:bb", "x".repeat(43) + ";id", 42]) {
    await assert.rejects(scanHost(w.app, w.source.id, w.owner.id, bad), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  }
  assert.equal(w.calls().length, 0);
  assert.throws(() => normalizeFingerprint("SHA256:" + "A".repeat(44)), /서버 지문/);
});

test("ORB-220 blank known fingerprint keeps the human confirmation: only pendingHost until confirmHost", async () => {
  const w = await world();
  for (const blank of [undefined, null, ""]) {
    const s = await scanHost(w.app, w.source.id, w.owner.id, blank);
    assert.equal(s.hostKey, null);
    assert.equal(s.pendingHost?.fingerprint, RECEIVED);
  }
  assert.equal(confirmHost(w.app, w.source.id, RECEIVED, w.owner.id).hostKey?.fingerprint, RECEIVED);
});

test("ORB-220 web scan-host takes only expectedFingerprint and returns 409 on mismatch", async () => {
  const w = await world(); const ws = await serve(w.app); const session = await login(w.app, ws, w.owner.id);
  const headers = { cookie: session.cookie, origin: ws.url, "x-orbit-csrf": session.csrf, "content-type": "application/json" };
  const path = `/api/observe/sources/${w.source.id}/scan-host`;
  assert.equal((await call(ws.port, path, { method: "POST", headers, body: { fingerprint: RECEIVED } })).status, 400);
  assert.equal((await call(ws.port, path, { method: "POST", headers, body: { expectedFingerprint: OTHER } })).status, 409);
  assert.equal(getSource(w.app, w.source.id).hostKey, null);
  assert.equal((await call(ws.port, path, { method: "POST", headers, body: { expectedFingerprint: RECEIVED } })).status, 200);
  assert.equal(getSource(w.app, w.source.id).hostKey?.fingerprint, RECEIVED);
});

test("ORB-220 creation wizard keeps fingerprint comparison optional and probes the saved source", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  const comparison = readFileSync(new URL("../../ui/src/components/fingerprint-match.tsx", import.meta.url), "utf8");
  const steps = readFileSync(new URL("../../ui/src/lib/connect-steps.ts", import.meta.url), "utf8");
  assert.match(comparison, /<details className="space-y-2">\s*<summary[^>]*>더 확실히 확인하기 \(선택\)/);
  assert.match(comparison, /<Field label="서버 관리자나 AWS에서 받은 지문" htmlFor=\{id\} help=\{help\}>/);
  // #436: 지문을 받는 도구는 이름(ssh-keyscan)으로 - 「서버 지문을 받는 도구」라고만 하면 무엇을 깔아야 하는지 모른다
  assert.match(ui, /PATH에서 ssh와 ssh-keyscan\(서버 지문 받기\)을 찾아요/);
  // 리뷰 C 낮음(가 17): 원래 지적은 「지문 / 서버 확인」 두 말이었다 - 시간 다 됨 안내에 「지문」 문장을 더 넣지 않고 한 문장으로 할 일만 말해요
  assert.match(ui, /<p className="basis-full">계속 시간이 다 되면 ssh-keyscan이 같이 든 다른 OpenSSH의 ssh 실행 파일을 골라 주세요\.<\/p>/);
  assert.doesNotMatch(ui, /고른 ssh 옆의 ssh-keyscan|없으면 PATH의 것/);
  assert.doesNotMatch(ui, /서버 지문을 받는 도구/);
  assert.match(comparison, /className="min-h-0 w-full font-mono text-xs"\s*rows=\{3\}/);
  assert.match(comparison, /ssh-keygen -lf \/etc\/ssh\/ssh_host_ed25519_key\.pub/);
  assert.match(ui, /post<Source>\("\/api\/observe\/sources",[\s\S]*setupPending: true[\s\S]*await probe\(saved\.id, false\)/);
  assert.match(ui, /supplied = f\.fingerprint \?\? ""[\s\S]*probeRequest\(read, supplied\)/);
  assert.match(steps, /"fingerprint-mismatch", \{ text: "서버가 보낸 값이 붙여 넣은 값과 달라요\."/);
});
