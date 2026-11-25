// ORB-187 서버 쪽 - 사람에게 보이는 문구(변수 뒤 조사·내부 코드·ISO 원문), 거절(없는 SSH 원천·이미 합친 변경·권한 403 유지),
// 화면이 받는 값(canAnswer·slaComputed)과 감사·실패 기억. 화면 쪽은 orb183-186-187-ui.test.ts.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { firstLine } from "../../src/exec/doctor.ts";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { type Approval, issueApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { all } from "../../src/core/db.ts";
import { OrbitError, idOf } from "../../src/core/errors.ts";
import { deployTunnelProvider } from "../../src/core/hooks.ts";
import { getTarget, targets } from "../../src/deploy/store.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { addMemory as _keepMemoryRegistered, searchMemory } from "../../src/memory/memory.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { createWork } from "../../src/org/work.ts";
import { tryGit, tryGitAsync } from "../../src/runner/git.ts";
import { createCustomer, createSlaPolicy, linkProjectCustomer, slaTick, submitRequest } from "../../src/sism/index.ts";
import { issueGitCard, issueGitCardOff } from "../../src/web/gitcards.ts";
import { world as deployWorld } from "../deploy/helpers.ts";
import { decide, gateOf, mergeWorld, throwsCode, web } from "../merge/helpers.ts";
import { STD_TARGETS, world as sismWorld } from "../sism/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
void _keepMemoryRegistered;

registerApprovalKind("orb187-plain", { label: "시험 카드", apply: () => null });
registerApprovalKind("orb187-half", { label: "승인만 막힌 카드", apply: () => null, answerBlock: (_a, _c, _p, answer) => (answer === "approve" ? "승인은 막혔어요" : null) });
registerApprovalKind("orb187-blocked", { label: "모두 막힌 카드", apply: () => null, answerBlock: () => "막혔어요" });

const message = (r: { json: unknown }): string => (r.json as { error: { message: string } }).error.message;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((x) => {
    const p = join(dir, x);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
}

async function people() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "viewer", role: "viewer" }, "test");
  const project = createProject(app, { name: "알파" }, "test");
  setMember(app, project.id, approver.id, "approver", "test");
  const ws = await serve(app);
  return {
    app,
    owner,
    approver,
    viewer,
    project,
    outsider: client(ws, await login(app, ws, addPerson(app, { name: "비구성원", role: "approver" }, "test").id)),
    own: client(ws, await login(app, ws, owner.id)),
    app2: client(ws, await login(app, ws, approver.id)),
    view: client(ws, await login(app, ws, viewer.id)),
  };
}

// ── ORB-187-server-text ──

test("ORB-187-server-text viewer 거절은 이름·역할을 겹쳐 말하지 않는다('viewer 은 …(viewer)' 없음)", async () => {
  const w = await people();
  const r = await w.view.post("/api/projects", { name: "못 만듦" });
  assert.equal(r.status, 403, r.text);
  assert.equal(message(r), "보기만 할 수 있는 계정이에요");
});

test("ORB-187-server-text 권한 거절은 이름 뒤에 조사를 바로 붙이지 않고 -요 로 끝난다", async () => {
  const w = await people();
  const r = await w.app2.patch(`/api/projects/${createProject(w.app, { name: "베타" }, "test").id}`, { name: "빼앗김" });
  assert.equal(r.status, 403, r.text);
  assert.match(message(r), /^승인자 님은 .*어요$/);
  assert.doesNotMatch(message(r), /승인자 은 /);
});

test("ORB-187-server-text 소스에 변수 바로 뒤 조사를 붙인 권한·입력 거절이 없다", () => {
  const bad: string[] = [];
  for (const f of walk("src")) {
    for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
      if (!/OrbitError\("(FORBIDDEN|BAD_INPUT)"/.test(line)) continue;
      if (/`\$\{(?:c\.)?(?:person|current|target)\.name\} ?(?:은|는|이|가|을|를)[ (]/.test(line) || /`\$\{what\} ?(?:은|는|이|가|을|를)[ (]/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("ORB-187-server-text 내부 코드 문구가 소스와 응답에 없다('id 모양이 아니다'·'없는 API'·'를 PATH 에서')", async () => {
  for (const f of walk("src")) {
    const s = readFileSync(f, "utf8");
    assert.doesNotMatch(s, /id 모양이 아니다/, f);
    assert.doesNotMatch(s, /message: "없는 API"/, f);
    assert.doesNotMatch(s, /\$\{(?:cli|tool)\} 를 PATH 에서/, f);
  }
  const w = await people();
  const r = await w.own.get("/api/nope");
  assert.equal(r.status, 404);
  assert.equal(message(r), "없는 주소예요");
  assert.throws(() => idOf("x", "프로젝트"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && e.message === "프로젝트 주소가 올바르지 않아요");
});

test("ORB-187-server-text git 을 띄우지 못하면(ENOENT) OS 오류 원문 대신 사람 문장을 준다 - 다른 오류는 그대로", () => {
  const original = cp.spawnSync;
  const failing = (code: string, text: string) => {
    cp.spawnSync = (() => ({ pid: 0, output: [], status: null, signal: null, stdout: null, stderr: null, error: Object.assign(new Error(text), { code }) })) as unknown as typeof cp.spawnSync;
    syncBuiltinESMExports();
  };
  try {
    failing("ENOENT", "spawnSync git ENOENT");
    const missing = tryGit(".", ["status"]);
    assert.equal(missing.stderr, "git 실행 파일을 찾지 못했어요");
    failing("EPERM", "spawnSync git EPERM");
    assert.match(tryGit(".", ["status"]).stderr, /EPERM/, "다른 오류를 ENOENT 문장으로 덮었다");
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
});

test("ORB-187-server-text 비동기 git 도 띄우지 못하면(ENOENT) OS 오류 원문 대신 사람 문장을 준다", async () => {
  const keep = { PATH: process.env.PATH, Path: process.env.Path };
  process.env.PATH = "";
  process.env.Path = "";
  try {
    const r = await tryGitAsync(".", ["status"]);
    assert.equal(r.status, null);
    assert.equal(r.stderr, "git 실행 파일을 찾지 못했어요");
  } finally {
    process.env.PATH = keep.PATH;
    if (keep.Path !== undefined) process.env.Path = keep.Path;
  }
});

test("ORB-246 없는 작업 폴더에서 띄운 git 의 ENOENT 는 'git 을 못 찾았다'가 아니라 '작업 폴더가 없어요'(동기·비동기)", async () => {
  const gone = join(tmpdir(), `orbit-orb246-${process.pid}-nope`, "uat43");
  assert.equal(tryGit(gone, ["status"]).stderr, `작업 폴더가 없어요: ${gone}`);
  const r = await tryGitAsync(gone, ["status"]);
  assert.equal(r.status, null);
  assert.equal(r.stderr, `작업 폴더가 없어요: ${gone}`);
});

test("ORB-187-server-refuse 쓰기 직전 재확인 뒤에는 await 가 없다 - 그 사이 권한이 바뀌어도 카드가 나가지 않게", () => {
  const src = readFileSync(join(process.cwd(), "src/web/gitcards.ts"), "utf8");
  for (const name of ["issueGitCard", "issueGitCardOff"]) {
    const body = src.slice(src.indexOf(`export async function ${name}(`));
    const fn = body.slice(0, body.indexOf("\n}"));
    assert.ok(fn.includes("assertActive(app);"), name);
    assert.doesNotMatch(fn.slice(fn.indexOf("assertActive(app);")), /\bawait\b/, `${name} 재확인 뒤 await`);
  }
});

test("ORB-187-server-text SLA 알림 본문의 기한은 ISO 원문이 아니고 dedupeKey 는 원문 그대로다(중복 알림 방지)", () => {
  const w = sismWorld();
  const r = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "장애" }, "test");
  w.clock.advance(23 * 60);
  assert.equal(slaTick(w.app, w.clock.now()).warned, 1);
  const n = listNotifications(w.app, { limit: 50 }).find((x) => x.kind === "sla.warn");
  assert.ok(n, "임박 알림이 없다");
  assert.match(n.body, /응답 기한: 2026-10-13 09:30 \(UTC\)/);
  assert.doesNotMatch(n.body, /\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  const raw = all<{ dedupe_key: string }>(w.app.db, "SELECT dedupe_key FROM notifications WHERE kind = 'sla.warn'");
  assert.deepEqual(raw.map((x) => x.dedupe_key), [`sla:${r.item.id}:respond:warn:2026-10-13T09:30:00.000Z`]);
});

test("ORB-187-server-text 보고서의 SLA 표기가 웹 SLA 표와 글자까지 같다", () => {
  const web = readFileSync("ui/src/pages/sism.tsx", "utf8");
  const report = readFileSync("src/sism/report.ts", "utf8");
  const table = /const SLA_TEXT[^{]*=\s*\{([^}]*)\}/.exec(report)?.[1];
  assert.ok(table, "SLA_TEXT 를 찾지 못했다");
  const seen = Object.fromEntries([...table.matchAll(/(\w+): "([^"]*)"/g)].map((m) => [m[1] as string, m[2] as string]));
  const rows = [...web.matchAll(/^\s*(\w+): \{ sym: "([^"]*)", text: "([^"]*)", tone:/gm)].filter((m) => ["none", "ok", "warn", "breach", "met", "missed", "closed"].includes(m[1] as string));
  assert.equal(rows.length, 7);
  for (const m of rows) assert.equal(seen[m[1] as string], `${m[2]} ${m[3]}`, m[1] as string);
});

// ── ORB-187-server-refuse ──

async function deployClient() {
  const w = await deployWorld();
  const ws = await serve(w.app);
  return { w, c: client(ws, await login(w.app, ws, w.owner.id)) };
}
const sshBody = (projectId: string, sourceId: string) => ({ name: "터널 배포", projectId, endpoint: "http://127.0.0.1:8080", job: "release", transport: { kind: "ssh-tunnel", sourceId }, parameters: {} });

test("ORB-187-server-refuse 없는 SSH 소스로 배포 연결을 만들면 400, 저장되지 않는다", async () => {
  const { w, c } = await deployClient();
  try {
    const before = targets(w.app).length;
    const r = await c.post("/api/deploy/targets", sshBody(w.target.projectId, "obs-nothere-1a2b3c4d"));
    assert.equal(r.status, 400, r.text);
    assert.equal((r.json as { error: { code: string } }).error.code, "BAD_INPUT");
    assert.match(message(r), /SSH 소스/);
    assert.equal(targets(w.app).length, before, "거절했는데 저장됐다");
  } finally {
    await w.close();
  }
});

test("ORB-187-server-refuse 없는 SSH 소스로 고치는 PATCH 도 400, 원래 설정이 그대로다 - 소스를 확인 못 하면 거절(fail-closed)", async () => {
  const { w, c } = await deployClient();
  const provider = deployTunnelProvider();
  assert.ok(provider, "터널 공급자가 없다");
  const snapshot = provider.snapshot;
  try {
    const t = getTarget(w.app, w.target.id);
    const r = await c.patch(`/api/deploy/targets/${t.id}`, { version: t.version, endpoint: "http://127.0.0.1:8080", transport: { kind: "ssh-tunnel", sourceId: "obs-nothere-1a2b3c4d" } });
    assert.equal(r.status, 400, r.text);
    assert.equal(getTarget(w.app, t.id).transport.kind, "https");
    assert.equal(getTarget(w.app, t.id).version, t.version, "거절했는데 판이 올랐다");
    provider.snapshot = () => "";
    const empty = await c.post("/api/deploy/targets", sshBody(w.target.projectId, "obs-nothere-1a2b3c4d"));
    assert.equal(empty.status, 400, "확인 값이 비었는데 저장됐다");
  } finally {
    provider.snapshot = snapshot;
    await w.close();
  }
});

test("ORB-187-server-refuse 이미 합친 변경에는 새 카드를 내지 않는다 - 아직 안 합친 변경은 발급된다(짝)", async () => {
  const w = await mergeWorld();
  await decide(w);
  const again = await issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  assert.ok(again.version >= 1, "안 합친 변경의 카드가 발급되지 않았다");
  const g = await gateOf(w);
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  await throwsCode(() => issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: w.s.base, renew: true }), "CONFLICT", /이미 합친 변경/);
  await throwsCode(() => issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base, renew: true }), "CONFLICT", /이미 합친 변경/);
  // head·base 를 안 주는 기본 저장소 화면 경로도 막는다(병합 뒤 기본 base 가 달라져 changeId 만으로는 못 잡는다).
  await throwsCode(() => issueGitCardOff(w.app, w.path, "test", { renew: true }), "CONFLICT", /이미 합친 변경/);
  await throwsCode(() => issueGitCard(w.app, w.path, "test", { renew: true }), "CONFLICT", /이미 합친 변경/);
  // 카드 단위는 (base, head) 범위다 - 다른 base 로 고른 범위(release 승격 등)는 막지 않는다.
  const otherBase = (await tryGit(w.path, ["commit-tree", `${w.s.base}^{tree}`, "-m", "같은 tree 다른 커밋"], { configs: ["user.name=t", "user.email=t@example.invalid"] })).stdout.trim();
  assert.match(otherBase, /^[0-9a-f]{40}$/);
  assert.ok((await issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: otherBase })).version >= 1, "다른 base 범위의 카드가 막혔다");
});

test("ORB-187-server-refuse 예전에 합친 기록이 있어도 아직 안 합친 새 head 의 카드는 발급된다", async () => {
  const w = await mergeWorld();
  await decide(w);
  await issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  const g = await gateOf(w);
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  const fresh = (await tryGit(w.path, ["commit-tree", `${w.s.head}^{tree}`, "-p", w.s.head, "-m", "아직 안 합친 커밋"], { configs: ["user.name=t", "user.email=t@example.invalid"] })).stdout.trim();
  assert.match(fresh, /^[0-9a-f]{40}$/);
  const r = await issueGitCardOff(w.app, w.path, "test", { head: fresh, base: w.s.head });
  assert.ok(r.version >= 1, "안 합친 새 head 카드가 막혔다");
});

test("ORB-187-server-refuse 다른 가지에만 합친 변경은 막지 않는다 - 기본 대상 branch(main)에 아직 안 합쳤으니 재발급된다", async () => {
  const w = await mergeWorld();
  await decide(w);
  await issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  assert.equal((await tryGit(w.path, ["branch", "staging", w.s.base])).status, 0);
  const g = await gateOf(w, { targetRef: "staging" });
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, targetRef: "staging", person: w.owner, seenGateHash: g.gateHash, via: web });
  const again = await issueGitCardOff(w.app, w.path, "test", { head: w.s.head, base: w.s.base, renew: true });
  assert.ok(again.version >= 1, "staging 에만 합쳤는데 main 카드 재발급이 막혔다");
});

test("ORB-187-server-refuse approver 의 설정 카드 답은 403 그대로다", async () => {
  const w = await people();
  const a = issueApproval(w.app, { kind: "unattended-local", subjectKey: `orb187:${w.project.id}`, projectId: w.project.id, title: "무인 실행?", body: "본문", createdBy: "test", payload: { projectId: w.project.id, allow: true, unattendedRev: 0 } });
  const r = await w.app2.post(`/api/approvals/${a.id}/answer`, { answer: "approve", seenViewHash: a.viewHash });
  assert.equal(r.status, 403, r.text);
  assert.match(message(r), /^승인자 님은 이 카드에 답할 수 없어요/);
  const after2 = (await w.own.get(`/api/approvals/${a.id}`)).json as Approval;
  assert.equal(after2.status, "open", "거절했는데 답이 접수됐다");
});

test("ORB-187-server-refuse viewer 의 변경 요청은 403 그대로다(문구만 바뀌었다)", async () => {
  const w = await people();
  const a = issueApproval(w.app, { kind: "orb187-plain", subjectKey: "viewer-try", projectId: w.project.id, title: "열까요?", body: "본문", createdBy: "test" });
  assert.equal((await w.view.post(`/api/approvals/${a.id}/answer`, { answer: "approve", seenViewHash: a.viewHash })).status, 403);
  assert.equal((await w.view.patch(`/api/projects/${w.project.id}`, { name: "바뀜" })).status, 403);
  assert.equal(((await w.own.get(`/api/approvals/${a.id}`)).json as Approval).status, "open");
});

// ── ORB-187-server-field ──

type Listed = Approval & { canAnswer: boolean };

test("ORB-187-server-field canAnswer - owner 참, approver 는 설정 카드 거짓·일반 카드 참, viewer 거짓(목록·단건 같음)", async () => {
  const w = await people();
  const config = issueApproval(w.app, { kind: "unattended-local", subjectKey: `orb187f:${w.project.id}`, projectId: w.project.id, title: "무인 실행?", body: "본문", createdBy: "test", payload: { projectId: w.project.id, allow: true, unattendedRev: 0 } });
  const plain = issueApproval(w.app, { kind: "orb187-plain", subjectKey: "plain", projectId: w.project.id, title: "열까요?", body: "본문", createdBy: "test" });
  const one = async (c: typeof w.own, a: Approval) => ((await c.get(`/api/approvals/${a.id}`)).json as Listed).canAnswer;
  const list = async (c: typeof w.own, a: Approval) => ((await c.get("/api/approvals")).json as { approvals: Listed[] }).approvals.find((x) => x.id === a.id)?.canAnswer;
  for (const read of [one, list]) {
    assert.equal(await read(w.own, config), true, "owner 설정 카드");
    assert.equal(await read(w.app2, config), false, "approver 설정 카드");
    assert.equal(await read(w.app2, plain), true, "approver 일반 카드");
    assert.equal(await read(w.view, plain), false, "viewer 일반 카드");
  }
});

test("ORB-187-server-field canAnswer - 선택지가 모두 막힌 카드는 거짓(눌러서 403 나지 않게)", async () => {
  const w = await people();
  const blocked = issueApproval(w.app, { kind: "orb187-blocked", subjectKey: "blocked", projectId: w.project.id, title: "막힘", body: "본문", createdBy: "test" });
  assert.equal(((await w.own.get(`/api/approvals/${blocked.id}`)).json as Listed).canAnswer, false);
});

test("ORB-187-server-field blockedAnswers - 승인만 막힌 카드는 답할 수 있고(참) 승인 선택지만 이유와 함께 알려 준다", async () => {
  const w = await people();
  const half = issueApproval(w.app, { kind: "orb187-half", subjectKey: "half", projectId: w.project.id, title: "반만 막힘", body: "본문", createdBy: "test" });
  const got = (await w.own.get(`/api/approvals/${half.id}`)).json as Listed & { blockedAnswers: Record<string, string> };
  assert.equal(got.canAnswer, true);
  assert.deepEqual(got.blockedAnswers, { approve: "승인은 막혔어요" });
  const listed = ((await w.own.get("/api/approvals")).json as { approvals: (Listed & { blockedAnswers: Record<string, string> })[] }).approvals.find((x) => x.id === half.id);
  assert.deepEqual(listed?.blockedAnswers, { approve: "승인은 막혔어요" });
});

test("ORB-187-server-field slaComputed - 기한을 계산했을 때만 참, 고객사 없으면 거짓", async () => {
  const w = await people();
  const noCustomer = await w.own.post("/api/sism/requests", { projectId: w.project.id, kind: "inquiry", priority: "P3", title: "문의" });
  assert.equal(noCustomer.status, 200, noCustomer.text);
  const none = noCustomer.json as { slaComputed: boolean; warnings: string[] };
  assert.equal(none.slaComputed, false);
  assert.match(none.warnings[0] as string, /계산하지 않았어요$/);
  const policy = createSlaPolicy(w.app, { name: "기본", targets: STD_TARGETS }, "test");
  const customer = createCustomer(w.app, { name: "가상고객-하나", contractStart: "2020-01-01", contractEnd: "2099-12-31", contact: "담당", slaPolicyId: policy.id }, "test");
  linkProjectCustomer(w.app, w.project.id, customer.id, "test");
  const withSla = await w.own.post("/api/sism/requests", { projectId: w.project.id, kind: "inquiry", priority: "P3", title: "문의 둘" });
  assert.equal((withSla.json as { slaComputed: boolean }).slaComputed, true, withSla.text);
});

test("ORB-187-server-field 배포 연결 PATCH 는 감사에 필드 이름만 남긴다 - 값은 없다(D-003)", async () => {
  const { w, c } = await deployClient();
  try {
    const t = getTarget(w.app, w.target.id);
    const r = await c.patch(`/api/deploy/targets/${t.id}`, { version: t.version, name: "비밀스러운-새이름", job: "release-next" });
    assert.equal(r.status, 200, r.text);
    const rows = all<{ actor: string; detail: string }>(w.app.db, "SELECT actor, detail FROM audit WHERE subject = ? AND action = 'deploy.target.update'", t.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.actor, `person:${w.owner.id}`);
    const detail = JSON.parse(rows[0]?.detail as string) as { version: number; fields: string[] };
    assert.deepEqual([...detail.fields].sort(), ["job", "name"]);
    assert.equal(detail.version, t.version + 1);
    assert.doesNotMatch(rows[0]?.detail as string, /비밀스러운|release-next/);
  } finally {
    await w.close();
  }
});

test("ORB-187-server-field 실패 메모리 제목에 이슈 제목이 들어간다(80자로 자름) - 이슈 없는 run 은 전과 같다", () => {
  const app = memApp();
  const p = createProject(app, { name: "메모리 프로젝트" }, "test");
  const long = `결제 모듈 교체 ${"가".repeat(120)}`;
  const work = createWork(app, { projectId: p.id, title: long }, "test");
  const withWork = startRun(app, { kind: "delegate", projectId: p.id, workItemId: work.id, brain: "fake" });
  endRun(app, withWork.id, { status: "failed", outcome: "timeout", error: "빌드 시간 초과" });
  const noWork = startRun(app, { kind: "delegate", projectId: p.id, brain: "fake" });
  endRun(app, noWork.id, { status: "failed", outcome: "timeout", error: "빌드 시간 초과" });
  const found = searchMemory(app, { projectId: p.id, q: "", kinds: ["failure"] }).results;
  const a = found.find((m) => m.ref === withWork.id);
  const b = found.find((m) => m.ref === noWork.id);
  assert.ok(a && b, "실패 메모리가 없다");
  assert.ok(a.title.startsWith(`${[...long].slice(0, 80).join("")} - 위임 실패 원인: 빌드 시간 초과`), a.title); // ORB-291 보이는 말
  assert.equal(b.title, "위임 실패 원인: 빌드 시간 초과");
});

test("ORB-187-server-field reject: 80자로 자르기 전에 비밀을 가린다 - 잘린 비밀 앞부분이 실패 메모리에 남지 않는다", () => {
  const app = memApp();
  const secret = "synthReviewCredential0123456789";
  (app as unknown as { env: NodeJS.ProcessEnv }).env = { ...app.env, UAT41_API_KEY: secret };
  const p = createProject(app, { name: "메모리 비밀" }, "test");
  const title = `${"가".repeat(72)}${secret}`;
  const work = createWork(app, { projectId: p.id, title }, "test");
  const run = startRun(app, { kind: "delegate", projectId: p.id, workItemId: work.id, brain: "fake" });
  endRun(app, run.id, { status: "failed", outcome: "timeout", error: "시간 초과" });
  const m = searchMemory(app, { projectId: p.id, q: "", kinds: ["failure"] }).results.find((x) => x.ref === run.id);
  assert.ok(m, "실패 메모리가 없다");
  assert.equal(m.title.includes(secret.slice(0, 8)), false, m.title);
});

test("ORB-187-server-text ssh 의 CP949 8진 표기는 안내로 바뀌고 앞의 영어 문구는 남는다", () => {
  const line = firstLine(String.raw`ssh: Could not resolve hostname x: \276\313\267\301 \270\370\307\321`);
  assert.doesNotMatch(line, /\\[0-7]{3}/);
  assert.match(line, /^ssh: Could not resolve hostname x: \(글자가 깨진 OS 메시지\)$/);
  assert.equal(firstLine(String.raw`path C:\123 end`), String.raw`path C:\123 end`, "8진 표기 하나뿐인 경로까지 지웠다");
});

test("ORB-187-server-text 머지 게이트 STALE 안내는 이 변경으로 다시 받으라고 말한다", () => {
  const s = readFileSync(new URL("../../src/merge/gate.ts", import.meta.url), "utf8");
  assert.match(s, /STALE: "이 변경에 맞는 기록이 아니에요\. 새 커밋이나 정책 변경이 있었거나, 다른 변경에 준 답이에요 - 이 변경으로/);
});

test("ORB-187-server-field canApply - 프로젝트 구성원 approver·owner 참, 비구성원 approver·viewer 거짓(목록·단건 같음)", async () => {
  const w = await people();
  const plain = issueApproval(w.app, { kind: "orb187-plain", subjectKey: "apply", projectId: w.project.id, title: "열까요?", body: "본문", createdBy: "test" });
  const one = async (c: typeof w.own) => ((await c.get(`/api/approvals/${plain.id}`)).json as Approval & { canApply: boolean }).canApply;
  const list = async (c: typeof w.own) => ((await c.get("/api/approvals")).json as { approvals: (Approval & { canApply: boolean })[] }).approvals.find((x) => x.id === plain.id)?.canApply;
  for (const read of [one, list]) {
    assert.equal(await read(w.own), true, "owner");
    assert.equal(await read(w.app2), true, "구성원 approver");
    assert.equal(await read(w.outsider), false, "비구성원 approver");
    assert.equal(await read(w.view), false, "viewer");
  }
});
