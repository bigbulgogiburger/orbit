// ORB-297 S71·S09 — 실행 기록 거르기(관측 정기 읽기 숨기기 기본·실패·보류만·더 보기), 배포 대상 규칙 JSON 오류는 그 칸을 고치면 지운다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { canLoadMore, DEFAULT_RUN_FILTER, RUN_MAX, runsQuery } from "../../ui/src/lib/run-filter.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "기록" }, "test");
  const a = createAgent(app, { name: "ops", projectId: p.id }, "test");
  const add = (kind: "manual" | "delegate", status: "succeeded" | "failed" | "held", refs: Record<string, unknown> = {}) => {
    const id = startRun(app, { kind, agentId: a.id, projectId: p.id, refs }).id;
    endRun(app, id, { status, outcome: status === "held" ? "BUDGET_HARD" : "completed" });
    return id;
  };
  return { app, owner, add };
}

test("ORB-297 S71 서버 거르기 - 모니터링 정기 읽기 숨기기(시험 읽기·서버 행동은 남김) · 실패·보류만", () => {
  const w = world();
  const failedDelegate = w.add("delegate", "failed");
  const heldDelegate = w.add("delegate", "held");
  w.add("delegate", "succeeded");
  const probe = w.add("manual", "failed", { observe: true, operation: "probe", sourceId: "s" });
  // 관측 표시가 없는 manual(배포·되묻기 등) — 키가 없어도 숨기면 안 된다(Codex r1: NULL 이 NOT 을 삼켰다)
  const deploy = w.add("manual", "held", { deploy: true });
  const bare = w.add("manual", "succeeded");
  const brokenRefs = w.add("manual", "failed", { observe: "yes" });
  for (let i = 0; i < 30; i++) w.add("manual", i % 7 === 0 ? "failed" : "succeeded", { observe: true, operation: "read", sourceId: "s" });
  const shown = listRuns(w.app, { hideObserveReads: true, limit: 100 });
  assert.equal(shown.some((r) => r.refs.observe === true && r.refs.operation === "read"), false, "정기 읽기가 남았다");
  assert.ok(shown.some((r) => r.id === probe), "사람이 누른 시험 읽기까지 숨겼다");
  for (const id of [deploy, bare, brokenRefs]) assert.ok(shown.some((r) => r.id === id), `모니터링 정기 읽기가 아닌 manual 줄(${id})을 숨겼다`);
  assert.equal(shown.length, 7);
  const problems = listRuns(w.app, { hideObserveReads: true, statuses: ["failed", "held"], limit: 100 }).map((r) => r.id).sort();
  assert.deepEqual(problems, [failedDelegate, heldDelegate, probe, deploy, brokenRefs].sort(), "정기 읽기 30건에 묻혀 실패·보류 줄을 못 찾는다");
  assert.equal(listRuns(w.app, { limit: 100 }).length, 37, "거르기 없이 부르면 지금처럼 전부");
});

test("ORB-297 S71 API - status·hide 를 읽고, 모르는 값은 거절(조용히 다 보이지 않게)", async () => {
  const w = world();
  w.add("delegate", "failed");
  w.add("manual", "succeeded", { observe: true, operation: "read" });
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const r = await c.get("/api/runs?limit=100&status=failed,held&hide=observe-read");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((r.json as { runs: { status: string }[] }).runs.map((x) => x.status), ["failed"]);
  assert.equal((await c.get("/api/runs?status=broken")).status, 400);
  assert.equal((await c.get("/api/runs?hide=everything")).status, 400);
});

test("ORB-347 home filter hides only successful reads and keeps failures, holds, active reads and human operations", async () => {
  const w = world();
  const refs = { observe: true, operation: "read" };
  w.add("manual", "succeeded", refs);
  const keep = [
    w.add("manual", "failed", refs), w.add("manual", "held", refs),
    w.add("manual", "succeeded", { observe: true, operation: "probe" }),
    w.add("manual", "succeeded", { observe: true, operation: "diagnosis" }),
    w.add("manual", "succeeded", {}), w.add("delegate", "succeeded"),
    startRun(w.app, { kind: "manual", refs }).id,
  ];
  const cancelled = startRun(w.app, { kind: "manual", refs });
  endRun(w.app, cancelled.id, { status: "cancelled", outcome: "cancelled" });
  keep.push(cancelled.id);
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const result = await c.get("/api/runs?limit=100&hide=observe-read-succeeded");
  assert.equal(result.status, 200, result.text);
  assert.deepEqual((result.json as { runs: { id: string }[] }).runs.map(r => r.id).sort(), keep.sort());
  const failed = await c.get("/api/runs?status=failed&hide=observe-read-succeeded");
  assert.deepEqual((failed.json as { runs: { status: string }[] }).runs.map(r => r.status), ["failed"]);
});

test("ORB-297 S71 화면 - 기본은 모니터링 정기 읽기 숨김, 실패·보류만 알약, 더 보기는 100건씩(상한 1000)", () => {
  assert.equal(runsQuery(DEFAULT_RUN_FILTER), "/api/runs?limit=100&hide=observe-read");
  assert.equal(runsQuery({ ...DEFAULT_RUN_FILTER, problemsOnly: true, hideObserveReads: false, limit: 200 }), "/api/runs?limit=200&status=failed%2Cheld");
  assert.equal(canLoadMore(100, DEFAULT_RUN_FILTER), true);
  assert.equal(canLoadMore(40, DEFAULT_RUN_FILTER), false);
  assert.equal(canLoadMore(RUN_MAX, { ...DEFAULT_RUN_FILTER, limit: RUN_MAX }), false);
  const page = read("ui/src/pages/runs.tsx");
  assert.match(page, /const q = useApi<\{ runs: Run\[\] \}>\(runsQuery\(filter\)\);/);
  assert.match(page, />실패·보류만<\/FilterChip>/);
  assert.match(page, />모니터링 정기 읽기 숨기기<\/FilterChip>/);
  assert.match(page, /canLoadMore\(runs\.length, filter\) && \(/);
});

test("ORB-297 S09 배포 대상 규칙 칸을 고치면 그 칸의 JSON 오류를 지운다", () => {
  const src = read("ui/src/components/deploy.tsx");
  assert.match(src, /onChange=\{e=>\{setRules\(e\.target\.value\);if\(error===RULES_JSON_ERROR\)setError\(""\);\}\}/);
  assert.match(src, /setError\(e instanceof SyntaxError\?RULES_JSON_ERROR:/);
  assert.match(src, /fieldAria\(id\+"rules",\{help:true,error:error===RULES_JSON_ERROR\?error:fields\[id\+"rules"\]\}\)/);
});
