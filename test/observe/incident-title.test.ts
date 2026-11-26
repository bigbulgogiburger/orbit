import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork, listWork } from "../../src/org/work.ts";
import { addSource, confirmHost, getSource, incidentFor, injectTool, readSource, safeLog, scanHost, setSourceSecret, type Connection } from "../../src/observe/index.ts";
import { collect, errorsIn, hash, normalize, titleText } from "../../src/observe/group.ts";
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
  // Title/masking regression fixtures intentionally monitor logs only (numeric monitoring: metrics.test.ts).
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

test("ORB-151 JSON title uses masked normalized code and message through actual source ingestion", async () => {
  const w = await world();
  const secret = "AKIAABCDEFGHIJKLMNOP";
  const work = await w.ingest({ at: "2026-11-07T09:00:00Z", level: "ERROR", code: "UAT40_TOTAL_MISMATCH", correlationId: "12345678-1234-1234-1234-123456789abc", message: `total mismatch ${secret}` });
  assert.equal(work.title, "모니터링: ERROR UAT40_TOTAL_MISMATCH - total mismatch ***");
  assert.doesNotMatch(work.title, new RegExp(secret));
  assert.doesNotMatch(work.body, new RegExp(secret));
  assert.match(work.body, /\[자료: 가린 로그, 최대 50줄\]/);
  assert.match(work.body, /"correlationId"/);
});

test("ORB-151 aliases and non-string fields select only useful strings", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ severity: "ERROR", errorCode: "MATCH", msg: "one" }, "ERROR MATCH - one"],
    [{ lvl: "ERROR", error_code: "MATCH", error: "two" }, "ERROR MATCH - two"],
    [{ level: false, severity: "ERROR", code: [], type: "MATCH", message: {}, error: { message: "three" } }, "ERROR MATCH - three"],
    [{ level: "ERROR", errorType: "MATCH", message: false, msg: "four" }, "ERROR MATCH - four"],
    [{ message: "ERROR detail only" }, "ERROR detail only"],
    [{ code: "ERROR" }, "ERROR"],
    [{ level: "ERROR" }, "ERROR"],
    [{ level: "ERROR", code: "MATCH", message: "line\nwith\ttabs" }, "ERROR MATCH - line with tabs"],
  ];
  for (const [log, expected] of cases) {
    const w = await world();
    assert.equal((await w.ingest(log)).title, `모니터링: ${expected}`);
  }
});

test("ORB-151 plain invalid JSON arrays and objects without string fields keep the previous title", async () => {
  for (const raw of ["ERROR plain request 42", '{"message":"ERROR broken"', '["ERROR array"]', '{"other":"ERROR other","code":false,"message":null}', '{"level":"ERROR","count":42}']) {
    const w = await world();
    // ORB-367: 사람에게 보이는 제목은 자리표시(<n> 등)를 … 로 - 정규화 글 자체(지문 입력)는 그대로다.
    assert.equal((await w.ingest(raw)).title, `모니터링: ${titleText(normalize(raw))}`.slice(0, 180));
  }
});

test("ORB-151 title stays within 180 characters for JSON and plain logs", async () => {
  for (const raw of [JSON.stringify({ level: "ERROR", code: "MATCH", message: "detail ".repeat(80) }), "ERROR " + "plain text ".repeat(50)]) {
    const w = await world();
    const work = await w.ingest(raw);
    assert.equal(work.title.length, 180);
    assert.ok(work.title.startsWith(raw.startsWith("{") ? "모니터링: ERROR MATCH - detail" : "모니터링: ERROR plain"));
  }
});

test("ORB-151 repeated incidents preserve the existing stored title", async () => {
  const w = await world();
  const work = await w.ingest({ level: "ERROR", code: "MATCH", message: "same event", at: "2026-11-07T10:00:00Z" });
  run(w.app.db, "UPDATE work_items SET title = ? WHERE id = ?", "기존 제목 유지", work.id);
  await w.ingest({ level: "ERROR", code: "MATCH", message: "same event", at: "2026-11-08T10:00:00Z" });
  assert.equal(listWork(w.app).length, 1);
  assert.equal(getWork(w.app, work.id).title, "기존 제목 유지");
});

test("ORB-151 remask escaped AWS credentials after decoding the message", async () => {
  const w = await world();
  const work = await w.ingest(String.raw`{"level":"ERROR","message":"key \u0041KIAABCDEFGHIJKLMNOP"}`);
  assert.doesNotMatch(work.title, /AKIAABCDEFGHIJKLMNOP/);
  assert.match(work.title, /\*\*\*|가림/);
  assert.ok(work.title.startsWith("모니터링: ERROR - key "));
});

test("ORB-151 remask escaped assignments and credentials in every selected title field", async () => {
  const cases = [
    String.raw`{"level":"ERROR","message":"tok\u0065n=private-value"}`,
    String.raw`{"level":"\u0041KIAABCDEFGHIJKLMNOP","code":"\u0041KIAABCDEFGHIJKLMNOP","message":"ERROR key \u0041KIAABCDEFGHIJKLMNOP"}`,
    String.raw`{"level":"ERROR","message":"key AKIAABCD\u200bEFGHIJKLMNOP"}`,
  ];
  for (const raw of cases) {
    const w = await world();
    const work = await w.ingest(raw);
    assert.doesNotMatch(work.title, /AKIAABCDEFGHIJKLMNOP|private-value/);
    assert.match(work.title, /\*\*\*|가림/);
    assert.ok(work.title.startsWith("모니터링: "));
  }
});

test("ORB-151 remask decoded arbitrary source vault credentials using the existing read snapshot", async () => {
  const secret = "vault-only-private-value";
  const w = await world({ secret });
  const encoded = [...secret].map(char => String.fromCharCode(92) + "u" + char.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const work = await w.ingest(JSON.stringify({ level: "ERROR", message: `credential ${secret}` }).replace(secret, encoded));
  assert.doesNotMatch(work.title, new RegExp(secret));
  assert.match(work.title, /\*\*\*|가림/);
  assert.ok(work.title.startsWith("모니터링: ERROR - credential "));
  assert.equal(work.title, "모니터링: ERROR - credential ***");
});

test("ORB-151 controls decoded from JSON do not roll back the other normal log in the batch", async () => {
  const cases = [
    String.raw`{"level":"ERROR\u0000","code":"CO\u0000NTROL","message":"bad\u0000log"}`,
    String.raw`{"level":"ERROR","code":"CONTROL","message":"bad\u202e\u200blog"}`,
    String.raw`{"level":"ERROR","code":"CONTROL","message":"bad\u200blog"}`,
  ];
  const normal = JSON.stringify({ level: "ERROR", code: "NORMAL", message: "normal log" });
  for (const raw of cases) {
    const w = await world();
    await w.ingest(raw + "\n" + normal);
    const titles = listWork(w.app).map(work => work.title);
    assert.equal(titles.length, 2);
    assert.ok(titles.includes("모니터링: ERROR CONTROL - badlog"), JSON.stringify(titles));
    assert.ok(titles.includes("모니터링: ERROR NORMAL - normal log"), JSON.stringify(titles));
    for (const title of titles) assert.doesNotMatch(title, /[\u0000\u202e\u200b]/);
  }
});

test("ORB-157 raw invisible bidi and control characters become visible without losing the normal error", async () => {
  for (const options of [{}, { logKind: "docker-logs" as const }, { logKind: "journalctl" as const }, { secret: "fake-source-private-value" }]) {
    const w = await world(options);
    await w.ingest("ERROR invisible\u200B bidi\u202E bell\u0007\nERROR normal");
    const works = listWork(w.app);
    assert.equal(works.length, 2);
    const bad = works.find(work => work.title.includes("invisible"));
    assert.ok(bad);
    for (const marker of ["<U+200B>", "<U+202E>", "<U+0007>"]) {
      assert.ok(bad.title.includes(marker), bad.title);
      assert.ok(bad.body.includes(marker), marker);
    }
    for (const work of works) {
      assert.doesNotMatch(work.title + work.body, /[\u200B\u202E\u0007]/);
    }
    assert.ok(works.some(work => work.title === "모니터링: ERROR normal"));
    assert.equal(getSource(w.app, w.source.id).status, "ok");
  }
});

test("ORB-157 multiline snippets preserve LF tab and standalone CR while normalizing CRLF", async () => {
  const w = await world();
  await w.ingest("ERROR bad\u200B\r\ncontext\tcolumn\rretained\nERROR normal");
  for (const work of listWork(w.app)) {
    assert.match(work.body, /<U\+200B>\ncontext\tcolumn\rretained\nERROR normal/);
    assert.doesNotMatch(work.body, /\r\n/);
  }
});

test("ORB-157 visible expansion keeps the title and retained snippet within their limits", async () => {
  const w = await world();
  const work = await w.ingest("ERROR " + "\u200B".repeat(3000));
  assert.ok(work.title.length <= 180);
  assert.ok(incidentFor(w.app, work.id)!.snippet.length <= 8000);
  assert.match(work.title, /<U\+200B>/);
  assert.match(work.body, /<U\+200B>/);
  assert.ok(work.title.endsWith(">"));
  assert.ok(incidentFor(w.app, work.id)!.snippet.endsWith(">"));
  assert.doesNotMatch(work.title + work.body, /\u200B/);
});

test("ORB-157 masking precedes visible display so hidden credentials leave no character clues", async () => {
  const w = await world();
  const work = await w.ingest("ERROR token=private-value\u202E visible\u200B");
  assert.doesNotMatch(work.title + work.body, /private-value|<U\+202E>|[\u200B\u202E]/);
  assert.match(work.title, /가림|\*\*\*/);
  assert.match(work.title, /<U\+200B>/);
  assert.match(work.body, /<U\+200B>/);
});

test("ORB-157 fingerprints cursor identities and retained display snippets survive repeated collection", async () => {
  const w = await world();
  const raw = "ERROR bad\u200B\u202E\u0007 request 41\nERROR normal";
  const canonical = await errorsIn(safeLog(raw, secretValues(w.app.env)), w.source);
  await w.ingest(raw);
  const works = listWork(w.app);
  assert.deepEqual(works.map(work => work.externalRef).sort(), canonical.map(piece => `observe:${piece.fingerprint}`).sort());
  assert.deepEqual(getSource(w.app, w.source.id).cursor.seen.slice().sort(), canonical.map(piece => hash(`${piece.eventKey}:1`)).sort());
  const work = works.find(work => work.title.includes("bad"))!;
  const snippet = incidentFor(w.app, work.id)!.snippet;
  assert.match(snippet, /bad<U\+200B><U\+202E><U\+0007> request 41/);
  await w.ingest(raw.replace("request 41", "request 42"));
  const incident = incidentFor(w.app, work.id)!;
  assert.equal(incident.count, 2);
  assert.equal(incident.snippet, snippet);
  assert.equal(getWork(w.app, work.id).title, work.title);
  assert.ok(getWork(w.app, work.id).body.endsWith(snippet));
  assert.doesNotMatch(getWork(w.app, work.id).body, /[\u200B\u202E\u0007]/);
  assert.equal(listWork(w.app).length, 2);
});

test("ORB-458 incident body shows local first and last times and keeps the ISO evidence and grouping", async t => {
  const tz = process.env.TZ;
  process.env.TZ = "Asia/Seoul";
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const w = await world();
  const message = "ERROR database busy";
  const [piece] = await errorsIn(message, w.source);
  assert.ok(piece);
  const firstAt = "2026-11-26T04:35:33.941Z";
  const lastAt = "2026-11-26T15:01:00.000Z";
  const first = collect(w.app, w.source, piece, firstAt);
  const original = getWork(w.app, first.incident.workItemId);
  const next = collect(w.app, w.source, { ...piece, eventKey: "second-occurrence" }, lastAt);
  assert.equal(next.incident.workItemId, original.id);
  assert.equal(next.incident.count, 2);
  assert.deepEqual([next.incident.firstAt, next.incident.lastAt], [firstAt, lastAt]);
  const updated = getWork(w.app, original.id);
  assert.equal(updated.title, original.title);
  assert.equal(updated.externalRef, `observe:${piece.fingerprint}`);
  assert.ok(updated.body.includes(`처음: 2026-11-26 13:35 (UTC+9) (${firstAt})`));
  assert.ok(updated.body.includes(`마지막: 2026-11-27 00:01 (UTC+9) (${lastAt})`));
});
