// ORB-297 S71·S09 - 실행 기록 거르기(관측 정기 읽기 숨기기 기본·실패·보류만·더 보기), 배포 대상 규칙 JSON 오류는 그 칸을 고치면 지운다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { DEFAULT_RUN_FILTER, RUN_MAX, runsQuery } from "../../ui/src/lib/run-filter.ts";
import { cleanup, client, clock, login, memApp, serve } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

function world(now?: () => Date) {
  const app = memApp({ now });
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "기록" }, "test");
  const a = createAgent(app, { name: "ops", projectId: p.id }, "test");
  const add = (kind: "manual" | "delegate" | "routine", status: "succeeded" | "failed" | "held", refs: Record<string, unknown> = {}) => {
    const id = startRun(app, { kind, agentId: a.id, projectId: p.id, refs }).id;
    endRun(app, id, { status, outcome: status === "held" ? "BUDGET_HARD" : "completed" });
    return id;
  };
  return { app, owner, add, project: p };
}

test("ORB-395: a project run page reports truncation and reaches older manual reads without duplicates", async () => {
  const time = clock();
  const w = world(time.now);
  const periodic = w.add("manual", "succeeded", { observe: true, operation: "read", sourceId: "fixture", trigger: "auto" });
  const readNow = w.add("manual", "succeeded", { observe: true, operation: "read", sourceId: "fixture", trigger: "human" });
  const newer = Array.from({ length: 1001 }, () => w.add("delegate", "succeeded"));
  const outside = createProject(w.app, { name: "다른 프로젝트" }, "test");
  const outsideRun = startRun(w.app, { kind: "manual", projectId: outside.id });
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  // The current project run history consumer still reads the same runs array.
  const filter = { ...DEFAULT_RUN_FILTER, projectId: w.project.id, hideObserveReads: false, limit: RUN_MAX };
  const endpoint = runsQuery(filter);
  type Page = { runs: { id: string; projectId: string }[]; nextCursor: string | null };
  const first = await c.get(endpoint);
  assert.equal(first.status, 200);
  const p1 = first.json as Page;
  assert.equal(p1.runs.length, 1000);
  assert.ok(p1.nextCursor, "the server must report that older records remain");
  assert.deepEqual(p1.runs.map(r => r.id), newer.slice(1).reverse());
  assert.equal(p1.runs.every(r => r.projectId === w.project.id), true);

  time.advance(1000);
  const concurrent = w.add("delegate", "succeeded");
  const next = await c.get(runsQuery(filter, p1.nextCursor));
  assert.equal(next.status, 200);
  const p2 = next.json as Page;
  assert.deepEqual(p2.runs.map(r => r.id), [newer[0], readNow, periodic]);
  assert.equal(p2.nextCursor, null);
  const joined = [...p1.runs, ...p2.runs].map(r => r.id);
  assert.equal(new Set(joined).size, 1003);
  assert.ok(!joined.includes(outsideRun.id) && !joined.includes(concurrent));
  const hidden = await c.get(runsQuery({ ...filter, hideObserveReads: true }, p1.nextCursor));
  assert.equal(hidden.status, 200);
  assert.deepEqual((hidden.json as Page).runs.map(r => r.id), [newer[0], readNow]);
  assert.equal((hidden.json as Page).nextCursor, null);
  assert.equal((await c.get(`${endpoint}&before=missing`)).status, 400);
});

test("ORB-297 S71 서버 거르기 - 모니터링 정기 읽기 숨기기(시험 읽기·서버 행동은 남김) · 실패·보류만", () => {
  const w = world();
  const failedDelegate = w.add("delegate", "failed");
  const heldDelegate = w.add("delegate", "held");
  w.add("delegate", "succeeded");
  const probe = w.add("manual", "failed", { observe: true, operation: "probe", sourceId: "s" });
  // 관측 표시가 없는 manual(배포·되묻기 등) - 키가 없어도 숨기면 안 된다(Codex r1: NULL 이 NOT 을 삼켰다)
  const deploy = w.add("manual", "held", { deploy: true });
  const bare = w.add("manual", "succeeded");
  const brokenRefs = w.add("manual", "failed", { observe: "yes" });
  for (let i = 0; i < 30; i++) w.add("manual", i % 7 === 0 ? "failed" : "succeeded", { observe: true, operation: "read", sourceId: "s", trigger: "auto" });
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
  w.add("manual", "succeeded", { observe: true, operation: "read", trigger: "auto" });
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
  const refs = { observe: true, operation: "read", trigger: "auto" };
  w.add("manual", "succeeded", refs);
  w.add("routine", "succeeded", refs);
  const keep = [
    w.add("routine", "failed", refs), w.add("manual", "held", refs),
    w.add("manual", "succeeded", { ...refs, trigger: "human" }),
    w.add("manual", "succeeded", { observe: true, operation: "read" }),
    w.add("manual", "succeeded", { observe: true, operation: "probe" }),
    w.add("manual", "succeeded", { observe: true, operation: "diagnosis" }),
    w.add("manual", "succeeded", {}), w.add("delegate", "succeeded"), w.add("routine", "succeeded"),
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

test("프로젝트 상세의 최근 실행: 성공한 모니터링 정기 읽기는 빼고 준다(홈과 같은 규칙) - 실패·보류·도는 중인 읽기와 사람이 누른 시험·진단, 다른 실행은 남는다", async () => {
  const w = world();
  const refs = { observe: true, operation: "read", trigger: "auto" };
  // 정기 읽기 40건이 먼저 쌓인 뒤의 위임 하나 - 빼지 않으면 최근 30건이 전부 읽기라 위임이 밀려난다
  const delegate = w.add("delegate", "failed");
  for (let i = 0; i < 40; i++) w.add("manual", "succeeded", refs);
  const keep = [
    delegate,
    w.add("manual", "failed", refs), w.add("manual", "held", refs),
    w.add("manual", "succeeded", { ...refs, trigger: "human" }),
    w.add("manual", "succeeded", { observe: true, operation: "probe" }),
    w.add("manual", "succeeded", { observe: true, operation: "diagnosis" }),
    w.add("manual", "succeeded", {}),
    startRun(w.app, { kind: "manual", projectId: w.project.id, refs }).id,
  ];
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const result = await c.get(`/api/projects/${w.project.id}`);
  assert.equal(result.status, 200, result.text);
  const runs = (result.json as { runs: { id: string; status: string; refs: Record<string, unknown> }[] }).runs;
  assert.deepEqual(runs.map((r) => r.id).sort(), [...keep].sort());
  assert.equal(runs.some((r) => r.status === "succeeded" && r.refs.observe === true && r.refs.operation === "read" && r.refs.trigger === "auto"), false, "성공한 정기 읽기가 남았다");
  // 실행 기록 화면의 전체 보기에는 그대로 있다(지운 것이 아니라 이 목록에서만 뺀다)
  const all = await c.get(`/api/runs?limit=100&projectId=${w.project.id}`);
  assert.equal((all.json as { runs: unknown[] }).runs.length, keep.length + 40);
  assert.equal((result.json as { runsHidObserveReads?: boolean }).runsHidObserveReads, true, "뺀 것이 있는데 알리지 않는다");
  // 화면: 서버가 뺀 것이 있다고 할 때만 뺐다는 것과 전부 보는 법을 말한다(역할로 짐작하지 않는다 - 정기 읽기는 운영이 아닌 에이전트로도 돈다)
  const page = read("ui/src/pages/projects.tsx").replace(/\r\n/g, "\n");
  const recent = page.slice(page.indexOf('<Section title="최근 실행"'), page.indexOf('<Section title="설정"'));
  assert.match(recent, /description=\{d\.runsHidObserveReads \? "성공한 모니터링 정기 읽기는 빼고 보여요\.[^"]*「모니터링 정기 읽기 숨기기」를 끄면 포함돼요\." : undefined\}/);
  assert.match(recent, /href=\{`#\/runs\?project=\$\{enc\(p\.id\)\}`\}>모두 보기<\/a>/);
  assert.match(recent, /<RunRows runs=\{d\.runs\.slice\(0, 5\)\}/);
  // 안내가 가리키는 거르기 이름이 실행 기록 화면에 그대로 있다
  assert.match(read("ui/src/pages/runs.tsx"), /<Checkbox checked=\{filter\.hideObserveReads\}[^\n]+\/>\s*모니터링 정기 읽기 숨기기\s*<\/label>/);
  assert.match(read("src/web/api/core.ts"), /runsHidObserveReads: hasSuccessfulObserveReads\(app, p\.id\),/);
  assert.match(read("src/web/api/core.ts"), /runs: listRuns\(app, \{ projectId: p\.id, hideSuccessfulObserveReads: true, limit: 30 \}\)/);
});

test("프로젝트 상세: 뺀 정기 읽기가 없으면 뺐다고 말하지 않는다(runsHidObserveReads) - 실패한 읽기·사람이 누른 시험만 있는 프로젝트, 다른 프로젝트의 읽기", async () => {
  const w = world();
  w.add("delegate", "succeeded");
  w.add("manual", "failed", { observe: true, operation: "read" });
  w.add("manual", "succeeded", { observe: true, operation: "probe" });
  // 다른 프로젝트의 성공한 정기 읽기는 이 프로젝트의 답을 바꾸지 않는다
  const other = createProject(w.app, { name: "다른 프로젝트" }, "test");
  endRun(w.app, startRun(w.app, { kind: "manual", projectId: other.id, refs: { observe: true, operation: "read", trigger: "auto" } }).id, { status: "succeeded", outcome: "completed" });
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  type Detail = { runs: unknown[]; runsHidObserveReads?: boolean };
  const before = (await c.get(`/api/projects/${w.project.id}`)).json as Detail;
  assert.equal(before.runsHidObserveReads, false, "뺀 것이 없는데 뺐다고 말한다");
  assert.equal(before.runs.length, 3);
  assert.equal(((await c.get(`/api/projects/${other.id}`)).json as Detail).runsHidObserveReads, true);
  w.add("manual", "succeeded", { observe: true, operation: "read", trigger: "auto" });
  const after = (await c.get(`/api/projects/${w.project.id}`)).json as Detail;
  assert.equal(after.runsHidObserveReads, true);
  assert.equal(after.runs.length, 3, "성공한 정기 읽기가 목록에 남았다");
});

test("ORB-297 S71 화면 - 정기 읽기 숨김과 실패·보류 선택을 커서에도 보낸다", () => {
  assert.equal(runsQuery(DEFAULT_RUN_FILTER), "/api/runs?limit=100&hide=observe-read");
  // ORB-436: 「문제만」은 위임 때 검사가 실패 · 미확인인 후보(성공 실행)도 받아 화면이 거른다 - 정기 읽기를 보일 때도 성공한 정기 읽기는 서버에서 뺀다
  assert.equal(runsQuery({ ...DEFAULT_RUN_FILTER, problemsOnly: true, hideObserveReads: false, limit: 200 }), "/api/runs?limit=200&status=failed%2Cheld%2Csucceeded&hide=observe-read-succeeded");
  assert.equal(runsQuery({ ...DEFAULT_RUN_FILTER, problemsOnly: true, limit: RUN_MAX + 100 }, "run 1"), "/api/runs?limit=1000&status=failed%2Cheld%2Csucceeded&hide=observe-read&before=run+1");
  const page = read("ui/src/pages/runs.tsx");
  assert.match(page, /const q = useApi<RunPage>\(runsQuery\(filter\)\);/);
  assert.match(page, />문제만<\/FilterChip>/);
  assert.match(page, /<Checkbox checked=\{filter\.hideObserveReads\}[^\n]+\/>\s*모니터링 정기 읽기 숨기기\s*<\/label>/);
  assert.match(page, /get<unknown>\(runsQuery\(filter, cursor\)\)/);
  assert.match(page, /const \{ rows, nextCursor \} = readContinuation\(next, readOrder\);/);
});

test("ORB-297 S09 배포 대상 규칙 칸을 고치면 그 칸의 JSON 오류를 지운다", () => {
  const src = read("ui/src/components/deploy.tsx");
  assert.match(src, /onChange=\{e=>\{setRules\(e\.target\.value\);if\(error===RULES_JSON_ERROR\)setError\(""\);\}\}/);
  assert.match(src, /setError\(e instanceof SyntaxError\?RULES_JSON_ERROR:/);
  assert.match(src, /fieldAria\(id\+"rules",\{help:true,error:error===RULES_JSON_ERROR\?error:fields\.get\(id\+"rules"\)\}\)/);
});
