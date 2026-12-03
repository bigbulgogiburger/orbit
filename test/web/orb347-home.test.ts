import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import { workFilterOf, workApiPath } from "../../ui/src/lib/goal-work.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureObserve } from "../../src/observe/store.ts";
import { createWork, transitionWork } from "../../src/org/work.ts";
import { agentRunStates, endRun, startRun } from "../../src/org/runs.ts";
import { createAgent, listAgents } from "../../src/org/agents.ts";
import { rolesForMe } from "../../ui/src/lib/session-change.ts";
import { waitsOn } from "../../ui/src/lib/pickup.ts";
import { call, cleanup, client, login, memApp, serve } from "./helpers.ts";
import { home as renderHome, textOf } from "./home-render.ts";
test.after(cleanup);

const source = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
function home() {
  const module = { exports: {} as Record<string, any> };
  const mocks: Record<string, unknown> = { "@/lib/labels": labels, "@/lib/route": route, "@/lib/run-text": runText, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/card-text": cardText, "@/lib/work-title": workTitle };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  runInNewContext(transformSync(source("pages/home.tsx") + "\nexport { buildFeed };", { loader: "tsx", format: "cjs" }).code, { module, exports: module.exports, require: (n: string) => mocks[n] ?? loose });
  return module.exports;
}

function directory(runs: unknown[], agent: unknown, personId: string, agentData: unknown, attention: unknown) {
  const module = { exports: {} as Record<string, any> };
  const react = { createContext: () => ({ Provider: "Provider" }), useEffect() {}, useMemo: (fn: () => unknown) => fn(), useRef: (current: unknown) => ({ current }) };
  const mocks: Record<string, unknown> = {
    react,
    "./use-api": { useApi: (path: string) => ({ data: path.startsWith("/api/runs?") ? { runs } : path === "/api/people" ? { people: [] } : path === "/api/agents?all=1" ? agentData ?? { agents: [agent], runStates: {} } : path === "/api/projects" ? { projects: [], myRoles: {}, rolesFor: personId } : path === "/api/attention" ? attention : undefined, error: null }) },
    "@/lib/session-change": { rolesForMe },
    "@/lib/pickup": { waitsOn },
    "@/lib/store": { useStore: (s: string) => s === "session" ? { person: { id: personId } } : null, sessionStore: "session", sessionChangeStore: "change" },
    "@/lib/api": { recheckSession() {} },
  };
  runInNewContext(transformSync(source("hooks/use-directory.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code,
    { module, exports: module.exports, jsx: (type: unknown, props: unknown) => ({ type, props }), require: (name: string) => mocks[name] ?? {} });
  return module.exports.DirectoryProvider({ children: null }).props.value;
}

test("ORB-347 shared directory mood recovers after a failed run followed by a successful monitoring read", async () => {
  let time = Date.now();
  const app = memApp({ now: () => new Date(time) });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "mood" }, "test");
  const agent = createAgent(app, { projectId: project.id, name: "monitor", role: "ops" }, "test");
  const failed = startRun(app, { kind: "manual", agentId: agent.id });
  endRun(app, failed.id, { status: "failed", outcome: "unreadable" });
  const path = /"(\/api\/runs\?[^\"]+)"/.exec(source("hooks/use-directory.tsx"))?.[1];
  assert.ok(path);
  const ws = await serve(app); const c = client(ws, await login(app, ws, owner.id));
  const before = await c.get(path);
  const mood = async (runs: unknown[]) => directory(runs, agent, owner.id, (await c.get("/api/agents?all=1")).json, (await c.get("/api/attention")).json);
  assert.equal((await mood((before.json as { runs: unknown[] }).runs)).moodOf(agent), "error");
  time += 1000;
  const recovered = startRun(app, { kind: "manual", agentId: agent.id, refs: { observe: true, operation: "read" } });
  endRun(app, recovered.id, { status: "succeeded", outcome: "observed" });
  const after = await c.get(path);
  assert.equal(after.status, 200, after.text);
  const dir = await mood((after.json as { runs: unknown[] }).runs);
  assert.equal(dir.moodOf(agent), "idle");
  assert.equal(dir.runs[0].id, recovered.id);
});

test("ORB-347 per-agent moods survive sixty newer reads from another agent", async () => {
  let time = Date.now();
  const app = memApp({ now: () => new Date(time) });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "moods" }, "test");
  const [x, y, z] = ["working", "failed", "monitor"].map(name => createAgent(app, { projectId: project.id, name, role: "ops" }, "test"));
  startRun(app, { kind: "manual", agentId: x!.id });
  const failed = startRun(app, { kind: "manual", agentId: y!.id });
  endRun(app, failed.id, { status: "failed", outcome: "unreadable" });
  for (let i = 0; i < 60; i++) {
    time += 1000;
    const read = startRun(app, { kind: "manual", agentId: z!.id, refs: { observe: true, operation: "read" } });
    endRun(app, read.id, { status: "succeeded", outcome: "observed" });
  }
  const ws = await serve(app); const c = client(ws, await login(app, ws, owner.id));
  const runs = ((await c.get("/api/runs?limit=60")).json as { runs: unknown[] }).runs;
  const agents = (await c.get("/api/agents?all=1")).json;
  const dir = directory(runs, x, owner.id, agents, (await c.get("/api/attention")).json);
  assert.equal(dir.moodOf(x), "working");
  assert.equal(dir.moodOf(y), "error");
  assert.equal(dir.moodOf(z), "idle");
});

test("ORB-347 agent states retain older active runs, break timestamp ties and preserve viewer scope", async () => {
  const time = Date.now(); // Same timestamp for the tied rows.
  const app = memApp({ now: () => new Date(time) });
  addPerson(app, { name: "owner" }, "test");
  const viewer = addPerson(app, { name: "viewer", role: "viewer" }, "test");
  assert.equal(viewer.role, "viewer");
  const project = createProject(app, { name: "states" }, "test");
  const [active, recovered, idle] = ["active", "recovered", "idle"].map(name => createAgent(app, { projectId: project.id, name, role: "ops" }, "test"));
  const old = startRun(app, { kind: "manual", agentId: active!.id });
  const newer = startRun(app, { kind: "manual", agentId: active!.id });
  endRun(app, newer.id, { status: "failed", outcome: "failed" });
  const fail = startRun(app, { kind: "manual", agentId: recovered!.id });
  endRun(app, fail.id, { status: "failed", outcome: "failed" });
  const success = startRun(app, { kind: "manual", agentId: recovered!.id });
  endRun(app, success.id, { status: "succeeded", outcome: "observed" });
  const foreign = createProject(app, { name: "foreign" }, "test");
  const outside = createAgent(app, { projectId: foreign.id, name: "outside", role: "ops" }, "test");
  startRun(app, { kind: "manual", agentId: outside.id });
  const ws = await serve(app); const c = client(ws, await login(app, ws, viewer.id));
  assert.equal((await call(ws.port, "/api/agents")).status, 401);
  assert.equal((await c.get("/api/runs")).status, 200);
  const response = await c.get(`/api/agents?projectId=${project.id}`);
  assert.equal(response.status, 200, response.text);
  const body = response.json as { runStates: Record<string, { running: boolean; latestStatus: string | null }> };
  assert.deepEqual(body.runStates[active!.id], { running: true, latestStatus: "failed" });
  assert.deepEqual(body.runStates[recovered!.id], { running: false, latestStatus: "succeeded" });
  assert.deepEqual(body.runStates[idle!.id], { running: false, latestStatus: null });
  assert.equal(body.runStates[outside.id], undefined);
  const core = readFileSync(new URL("../../src/web/api/core.ts", import.meta.url), "utf8");
  const handlerText = core.slice(core.indexOf('route("GET", "/api/agents",'), core.indexOf('route("GET", "/api/org",'));
  const weakened = handlerText.replace('projectId: query.get("projectId") ?? undefined', 'projectId: undefined');
  assert.notEqual(weakened, handlerText);
  let weakHandler!: (ctx: { app: typeof app; query: URLSearchParams }) => { runStates: Record<string, unknown> };
  runInNewContext(weakened, { listAgents, agentRunStates, route: (_method: string, _path: string, handler: typeof weakHandler) => { weakHandler = handler; } });
  const weak = weakHandler({ app, query: new URLSearchParams({ projectId: project.id }) });
  assert.throws(() => assert.equal(weak.runStates[outside.id], undefined), assert.AssertionError, "removing the scope filter must fail the same outside-agent assertion");
  const queue = (await c.get("/api/attention")).json;
  const dir = directory([], active, viewer.id, response.json, queue);
  assert.equal(dir.moodOf(active), "working");
  assert.equal(dir.moodOf(recovered), "idle");
  assert.equal(dir.moodOf(idle), "idle");
  endRun(app, old.id, { status: "succeeded", outcome: "completed" });
  const final = await c.get(`/api/agents?projectId=${project.id}`);
  assert.equal(directory([], active, viewer.id, final.json, queue).moodOf(active), "error");
  assert.equal(directory([], active, viewer.id, undefined, queue).moodOf(active), "unknown", "unknown state must not claim idle");
});
test("ORB-347: two sources with 24 successful reads do not fill the feed; failures, probes and diagnosis remain", () => {
  const run = (id: string, status = "succeeded", operation = "read") => ({ id, kind: "manual", refs: { observe: true, operation }, status, outcome: "observed", summary: "", error: null, agentId: null, projectId: null, startedAt: "2020-01-01", endedAt: "2020-01-01" });
  const runs = [...Array.from({ length: 24 }, (_, i) => run(`read-${i}`)), run("failure", "failed"), run("probe", "succeeded", "probe"), run("diagnosis", "succeeded", "diagnosis")];
  const feed = home().buildFeed({ attention: { items: [] }, work: [], runs, agentOf() {}, leadOf() {} }, []);
  assert.deepEqual(Array.from(feed, (f: any) => f.key).sort(), ["r-diagnosis", "r-failure", "r-probe"]);
});

test("ORB-347: home filters successful monitoring reads before its 60-run limit", async () => {
  let time = Date.now();
  const app = memApp({ now: () => new Date(time) });
  const owner = addPerson(app, { name: "owner" }, "test");
  const regular = startRun(app, { kind: "delegate" });
  endRun(app, regular.id, { status: "succeeded", outcome: "completed" });
  for (let i = 0; i < 60; i++) {
    time += 1000;
    const read = startRun(app, { kind: "manual", refs: { observe: true, operation: "read", trigger: "auto" } });
    endRun(app, read.id, { status: "succeeded", outcome: "observed" });
  }
  const reads: string[] = [];
  renderHome({ reads });
  const path = reads.find((p) => p.startsWith("/api/runs?"));
  assert.ok(path);
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const response = await c.get(path);
  assert.equal(response.status, 200, response.text);
  const runs = (response.json as { runs: { id: string }[] }).runs;
  assert.deepEqual(runs.map(r => r.id), [regular.id]);
  const page = renderHome({ responses: { [path]: response.json } });
  assert.deepEqual(page.filter((n) => n.type === "IdChip" && n.props.id.startsWith("run-")).map((n) => n.props.id), [regular.id]);
});
test("ORB-347: monitoring attention and notifications are grouped outside the feed; unrelated attention remains", () => {
  const work = [{ id: "monitor", title: "incident", kind: "incident", externalRef: null, status: "blocked", createdAt: new Date().toISOString(), assigneeAgentId: null }];
  const dir = { attention: { items: [{ kind: "blocked", projectId: null, title: "incident", why: "blocked", href: "#/work/monitor", at: null, workOrigin: "monitoring" }, { kind: "blocked", projectId: null, title: "other", why: "blocked", href: "#/work/other", at: null, workOrigin: "ordinary" }], summary: { running: 0 } }, work, monitoringWork: work, runs: [], actor() {}, agentOf() {}, leadOf() {}, projectOf() {} };
  const note = { id: "n", severity: "warn", ref: "#/work/monitor", projectId: null, title: "monitor", body: "", readAt: null, at: "2020-01-01" };
  const feed = home().buildFeed(dir, [note]);
  assert.equal(feed.length, 1); assert.equal(feed[0].href, "#/work/other");
  const page = renderHome({ dir: { ...dir, actor: () => ({ name: "Orbit", kind: "system" }) }, notes: [note] });
  const group = page.find((n) => n.type === "ListGroup" && n.props.title === "모니터링이 만든 이슈");
  assert.equal(group?.props.action.props.href, "#/work?monitoring=1");
  assert.equal(page.filter((n) => n.type === "ListRow" && n.props.href === "#/work/monitor").length, 1);
  assert.ok(page.some((n) => n.type === "p" && /상태 바꾸기/.test(textOf(n.children))));
});
test("ORB-347: monitoring list filters on the server before the 500 item limit", async () => {
  const app = memApp(); const person = addPerson(app, { name: "owner" }, "test"); const p = createProject(app, { name: "ops" }, "test");
  for (let i = 0; i < 501; i++) createWork(app, { projectId: p.id, title: `other-${i}`, priority: "P1" }, "test");
  const incident = createWork(app, { projectId: p.id, title: "monitor", kind: "incident", priority: "P4" }, "observe");
  ensureObserve(app);
  app.db.prepare("INSERT INTO observe_incidents(project_id,fingerprint,work_item_id,data) VALUES (?,?,?,?)")
    .run(p.id, "fixture", incident.id, JSON.stringify({ workItemId: incident.id }));
  const ws = await serve(app); const c = client(ws, await login(app, ws, person.id));
  const f = workFilterOf(new URLSearchParams("monitoring=1"));
  const r = await c.get(workApiPath(f));
  assert.equal(r.status, 200); assert.deepEqual((r.json as { items: { id: string }[] }).items.map(w => w.id), [incident.id]);
  const all = await c.get("/api/work");
  assert.deepEqual((all.json as { counts: unknown }).counts, { open: 502, blocked: 0, monitoring: 1 });
  transitionWork(app, incident.id, "done", `person:${person.id}`);
  assert.deepEqual(((await c.get("/api/work")).json as { counts: unknown }).counts, { open: 501, blocked: 0, monitoring: 0 });
  transitionWork(app, incident.id, "todo", "test");
  transitionWork(app, incident.id, "blocked", "test");
  assert.deepEqual(((await c.get("/api/work")).json as { counts: unknown }).counts, { open: 502, blocked: 1, monitoring: 1 });
  transitionWork(app, incident.id, "cancelled", "test");
  assert.deepEqual(((await c.get("/api/work")).json as { counts: unknown }).counts, { open: 501, blocked: 0, monitoring: 0 });
  assert.equal(workApiPath(workFilterOf(new URLSearchParams("monitoring=1&project=p&status=blocked"))), "/api/work?projectId=p&status=blocked&monitoring=1");
});

test("ORB-347: sidebar counts every open issue and retains the blocked total in its label", () => {
  const module = { exports: {} as Record<string, any> };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  let counts: { open: number; blocked: number; monitoring: number } | undefined;
  const mocks: Record<string, unknown> = {
    "@/lib/store": { useStore: () => null },
    "@/hooks/use-route": { useRoute: () => ({ name: "home" }) },
    "@/components/ui/sidebar": new Proxy({ useSidebar: () => ({ isMobile: false }) }, { get: (t, k) => k in t ? t[k as keyof typeof t] : String(k) }),
    "@/hooks/use-directory": { useDir: () => ({ work: ["todo", "todo", "in_progress", "blocked", "done", "cancelled"].map(status => ({ status })), workCounts: counts, agents: [], countReady: { attention: false, approvals: false, work: true, agents: false } }) },
    "cn": { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  };
  type N = { type: unknown; props: Record<string, any>; children: unknown[] };
  runInNewContext(transformSync(source("components/app-sidebar.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, { module, exports: module.exports, jsx: (type: unknown, props: N["props"], ...children: unknown[]) => ({ type, props: props ?? {}, children }), require: (n: string) => mocks[n] ?? loose });
  const all: N[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== "object" || !("children" in v)) return;
    const n = v as N;
    if (typeof n.type === "function") { walk(n.type({ ...n.props, children: n.children })); return; }
    all.push(n); n.children.forEach(walk);
  };
  walk(module.exports.AppSidebar());
  const badge = all.find(n => n.type === "SidebarMenuBadge" && /열린 이슈/.test(n.props["aria-label"]));
  assert.ok(badge); assert.equal(badge.children.at(-1), 4);
  assert.match(badge.props["aria-label"], /막힌 이슈 1건/);
  assert.match(badge.props.className, /text-subtle-foreground/);
  assert.doesNotMatch(badge.props.className, /text-bad/); // ORB-362: only home and approvals use a colored count.
  all.length = 0; counts = { open: 502, blocked: 7, monitoring: 4 }; walk(module.exports.AppSidebar());
  const full = all.find(n => n.type === "SidebarMenuBadge" && /열린 이슈/.test(n.props["aria-label"]));
  assert.equal(full?.children.at(-1), 502); assert.match(full?.props["aria-label"], /막힌 이슈 7건/);
});
