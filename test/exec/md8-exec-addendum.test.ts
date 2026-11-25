// 걷기 8(MD8) 덧붙임 - 실제 EC2 에서 찾은 실행 환경의 거친 곳 둘.
//  3: 서버에 git 이 없으면(셸이 명령을 못 찾음, 127) "경로에 저장소가 없어요"가 아니라 "서버에 git 이 없어요"로 가른다. 가를 수 없으면 지금처럼 막힘.
// 11: 방금 통과한 시험(같은 서버 · 같은 경로 · 같은 commit)을 저장한 실행 환경의 목록 상태로 잇는다. 근거는 서버의 기록뿐.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { createLocation, doctorLocation } from "../../src/exec/index.ts";
import { previewSshLocation } from "../../src/exec/ssh-preview.ts";
import { injectTool } from "../../src/observe/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { makeApp } from "../helpers/app.ts";
import { cleanupAll, commit, initRepo, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { fakeBin } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => { for (const d of dbs) d.close(); });
after(cleanup);
after(cleanupAll);

const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const pin = { key: "ssh-ed25519 " + key, fingerprint };

function bare() {
  const bin = fakeBin(["ssh"]);
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-md8-exec-"), db, env: bin.env({ ...process.env }) });
  bootstrap(app);
  const { dir } = initRepo({ "a.txt": "a\n" });
  const remote = tmp("orbit-md8-remote-");
  git(remote, ["clone", "-q", dir, join(remote, "repo")]);
  return { app, bin, dir, remote };
}

test("MD8-3 시험: 서버에 git 이 없으면(127) gitMissing 으로 가르고, 경로에 저장소가 없을 때는 지금처럼 git 없음만", async () => {
  const w = bare();
  const config = { host: "build.example.invalid", user: "dev", port: 22, remoteRoot: "/srv/r/repo" };
  w.bin.set({ ssh: { map: [["/srv/r", w.remote]], noGit: true } });
  const noGit = await previewSshLocation(w.app, config, pin, w.dir);
  assert.deepEqual({ ...noGit, ms: null }, { connected: true, git: false, gitMissing: true, hasCommit: null, commitShort: null, ms: null });
  w.bin.set({ ssh: { map: [["/srv/r", w.remote]] } });
  const wrongPath = await previewSshLocation(w.app, { ...config, remoteRoot: "/srv/r/missing" }, pin, w.dir);
  assert.deepEqual({ ...wrongPath, ms: null }, { connected: true, git: false, hasCommit: null, commitShort: null, ms: null }, "경로가 틀린 것은 git 없음으로 바꾸지 않아요");
  w.bin.set({ ssh: { fail: true } });
  const down = await previewSshLocation(w.app, config, pin, w.dir);
  assert.equal(down.connected, false);
  assert.equal("gitMissing" in down, false, "닿지 못한 것은 git 없음이 아니에요");
});

test("MD8-3 연결 확인: 셸이 git 을 못 찾으면(127) 경로를 탓하지 않고 설치와 PATH 를 같이 말해요 - 경로가 틀리면 지금 글 그대로", async () => {
  const w = bare();
  createLocation(w.app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", remoteRoot: "/srv/r/repo" } }, "test");
  createLocation(w.app, { kind: "ssh", name: "nowhere", config: { host: "build.example.invalid", remoteRoot: "/srv/r/missing" } }, "test");
  w.bin.set({ ssh: { map: [["/srv/r", w.remote]], noGit: true } });
  const noGit = await doctorLocation(w.app, "far", "test");
  assert.equal(noGit.ok, false);
  // 127 은 "설치 안 됨"이 아니라 "셸이 git 을 못 찾음" - 설치돼 있어도 ssh 로 들어온 셸의 PATH 에 없으면 같다(리뷰 6).
  assert.match(noGit.reason ?? "", /^서버에서 git 을 찾지 못했어요 - git 을 설치했는지, ssh 로 들어온 셸의 PATH 에 git 이 있는지 확인한 뒤/);
  assert.doesNotMatch(noGit.reason ?? "", /git 이 없어요/, "설치돼 있는데 PATH 에만 없는 경우를 '없어요'로 단정해요");
  assert.doesNotMatch(noGit.reason ?? "", /경로|\/srv/, "git 을 못 찾았는데 경로를 탓해요");
  assert.equal(noGit.unreachable, undefined);
  w.bin.set({ ssh: { map: [["/srv/r", w.remote]] } });
  const missing = await doctorLocation(w.app, "nowhere", "test");
  assert.match(missing.reason ?? "", /원격 저장소\(\/srv\/r\/missing\)를 찾지 못했어요/);
  assert.equal((await doctorLocation(w.app, "far", "test")).ok, true);
});

test("MD8-3 화면: git 을 못 찾으면 「경로 고치기」 대신 설치 · PATH 확인 뒤 「다시 시험」 - 경로 안내는 저장소가 없을 때만", () => {
  const src = readFileSync(new URL("../../ui/src/pages/exec-add.tsx", import.meta.url), "utf8");
  assert.match(src, /const noGitTool = missingGit && preview\?\.gitMissing === true;/);
  assert.match(src, /detail: noGitTool \? "서버에서 git을 찾지 못했어요\." : missingGit \? "이 경로에 git 저장소가 없어요\."/);
  assert.match(src, /next: noGitTool \? "git을 설치했는지, ssh로 들어온 셸의 PATH에 git이 있는지 확인한 뒤 다시 시험해 주세요\."/);
  assert.match(src, /controls: noGitTool \? <Button[^>]*onClick=\{retryCommit\}>다시 시험<\/Button>\s*: missingGit && <Button/);
});

/** 확인한 서버(모니터링 소스) · 저장소 하나인 프로젝트 · 그 저장소를 받아 둔 원격 - orb431 fixture 를 줄였다 */
async function world(t: TestContext) {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const tcp = createServer(socket => socket.end());
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  t.after(() => new Promise<void>(resolve => tcp.close(() => resolve())));
  const { port } = tcp.address() as { port: number };
  const keyPath = join(app.home, "probe.pem");
  await writeFile(keyPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const saved = await api.post("/api/observe/sources", { projectId: project.id, agentId: agent.id, name: "server", connection: {
    kind: "ssh", target: { host: "127.0.0.1", user: "operator", port, auth: { kind: "key-file", path: keyPath, passphrase: false } }, log: { kind: "tail", path: "/var/log/app", lines: 5 },
  } });
  assert.equal(saved.status, 200, saved.text);
  const id = (saved.json as { id: string }).id;
  injectTool(app, async (cli) => {
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  for (const r of [await api.post(`/api/observe/sources/${id}/scan-host`), await api.post(`/api/observe/sources/${id}/confirm-host`, { fingerprint })]) assert.equal(r.status, 200, r.text);
  const { dir } = initRepo({ "app.txt": "initial\n" });
  const remote = tmp("orbit-md8-11-");
  git(remote, ["clone", "-q", "--no-hardlinks", dir, join(remote, "app")]);
  const bin = fakeBin(["ssh"], { ssh: { map: [["/srv", remote]] } });
  app.env = bin.env(app.env);
  addRepo(app, { repoDir: dir, projectId: project.id, actor: "test" });
  const config = { projectId: project.id, sourceId: id, fingerprint, remoteRoot: "/srv/app" };
  type Loc = { name: string; lastDoctor: { ok: boolean; commitMissing?: true; warnings?: string[] } | null };
  const status = async (name: string) => ((await api.get("/api/exec-locations")).json as { locations: Loc[] }).locations.find(l => l.name === name)?.lastDoctor ?? null;
  return { app, owner, project, api, ws, bin, dir, config, status, port };
}

test("MD8-11 방금 통과한 시험을 저장하면 목록이 「확인 전」이 아니라 확인됨 - 서버를 다시 부르지 않아요", async t => {
  const w = await world(t);
  const preview = await w.api.post("/api/exec-locations/ssh-preview", w.config);
  assert.equal(preview.status, 200, preview.text);
  assert.equal((preview.json as { hasCommit: boolean }).hasCommit, true);
  const seen = w.bin.calls().length;
  const created = await w.api.post("/api/exec-locations", { kind: "ssh", name: "tested", config: w.config });
  assert.equal(created.status, 200, created.text);
  assert.equal((created.json as { lastDoctor: { ok: boolean } | null }).lastDoctor?.ok, true);
  const doc = await w.status("tested");
  assert.equal(doc?.ok, true);
  assert.equal(doc?.commitMissing, undefined);
  assert.deepEqual(doc?.warnings, ["격리 아님 - 모델만 원격에서 돌고 검사는 이 PC 에서 돌아요"], "연결 확인과 같은 주의 글");
  assert.equal(w.bin.calls().length, seen, "저장 때 원격 git 을 다시 부르지 않아요");
  // 기록은 한 번만 쓴다 - 같은 시험으로 두 번째 저장은 잇지 않는다
  const again = await w.api.post("/api/exec-locations", { kind: "ssh", name: "tested-twice", config: w.config });
  assert.equal(again.status, 200, again.text);
  assert.equal(await w.status("tested-twice"), null);
});

test("MD8-11 시험한 내용과 저장한 내용이 다르면 지금처럼 「확인 전」 - 다른 경로 · 그 사이 commit 이 바뀜 · 시험 없이 저장", async t => {
  const w = await world(t);
  assert.equal((await w.api.post("/api/exec-locations/ssh-preview", w.config)).status, 200);
  const other = await w.api.post("/api/exec-locations", { kind: "ssh", name: "other-root", config: { ...w.config, remoteRoot: "/srv/other" } });
  assert.equal(other.status, 200, other.text);
  assert.equal(await w.status("other-root"), null, "다른 경로를 저장했는데 시험 결과를 이었어요");

  assert.equal((await w.api.post("/api/exec-locations/ssh-preview", w.config)).status, 200);
  commit(w.dir, { "app.txt": "moved after the test\n" });
  const moved = await w.api.post("/api/exec-locations", { kind: "ssh", name: "moved-head", config: w.config });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(await w.status("moved-head"), null, "시험한 뒤 commit 이 바뀌었는데 통과로 이었어요");

  const untested = await w.api.post("/api/exec-locations", { kind: "ssh", name: "untested", config: w.config });
  assert.equal(untested.status, 200, untested.text);
  assert.equal(await w.status("untested"), null);
  const claimed = await w.api.post("/api/exec-locations", { kind: "ssh", name: "claimed", config: w.config, lastDoctor: { ok: true } });
  assert.notEqual(claimed.status, 200, "화면이 보낸 '통과했어요'를 받지 않아요");
  assert.equal(await w.status("claimed"), null);
});

test("MD8-11 주소를 직접 쓴 길도 같아요 - 시험 때와 같은 프로젝트로 저장하면 확인됨, 프로젝트 없이 저장하면 「확인 전」", async t => {
  const w = await world(t);
  const direct = { host: "127.0.0.1", user: "operator", port: w.port, remoteRoot: "/srv/app", fingerprint };
  const preview = await w.api.post("/api/exec-locations/ssh-preview", { ...direct, projectId: w.project.id });
  assert.equal(preview.status, 200, preview.text);
  assert.equal((preview.json as { hasCommit: boolean }).hasCommit, true);
  const created = await w.api.post("/api/exec-locations", { kind: "ssh", name: "direct-tested", previewProjectId: w.project.id, config: direct });
  assert.equal(created.status, 200, created.text);
  assert.equal((await w.status("direct-tested"))?.ok, true);

  assert.equal((await w.api.post("/api/exec-locations/ssh-preview", { ...direct, projectId: w.project.id })).status, 200);
  const other = await w.api.post("/api/exec-locations", { kind: "ssh", name: "direct-no-project", config: direct });
  assert.equal(other.status, 200, other.text);
  assert.equal(await w.status("direct-no-project"), null, "시험한 프로젝트와 다르게 저장했는데 결과를 이었어요");
});

test("MD8-11 이 PC 의 커밋을 확인하지 못한 시험(저장소 둘)은 잇지 않아요 - 화면도 그 줄을 '모름'으로 보여서", async t => {
  const w = await world(t);
  addRepo(w.app, { repoDir: initRepo({ "other.txt": "second\n" }).dir, projectId: w.project.id, actor: "test" });
  const preview = await w.api.post("/api/exec-locations/ssh-preview", w.config);
  assert.deepEqual({ ...(preview.json as object), ms: null }, { connected: true, git: true, hasCommit: null, commitShort: null, ms: null });
  assert.equal((await w.api.post("/api/exec-locations", { kind: "ssh", name: "commit-unknown", config: w.config })).status, 200);
  assert.equal(await w.status("commit-unknown"), null, "모름을 통과로 이었어요");
});

test("MD8-11 시험이 통과하지 않았으면 잇지 않아요 - 원격에 그 commit 이 없으면 지금처럼 「커밋 받기 전」", async t => {
  const w = await world(t);
  commit(w.dir, { "app.txt": "local only\n" });
  const preview = await w.api.post("/api/exec-locations/ssh-preview", w.config);
  assert.equal((preview.json as { hasCommit: boolean }).hasCommit, false);
  assert.equal((await w.api.post("/api/exec-locations", { kind: "ssh", name: "waiting", config: w.config })).status, 200);
  const doc = await w.status("waiting");
  assert.equal(doc?.commitMissing, true);
  w.bin.set({ ssh: { map: [["/srv", "/nowhere"]], noGit: true } });
  const noGit = await w.api.post("/api/exec-locations/ssh-preview", w.config);
  assert.deepEqual({ ...(noGit.json as object), ms: null }, { connected: true, git: false, gitMissing: true, hasCommit: null, commitShort: null, ms: null });
  assert.equal((await w.api.post("/api/exec-locations", { kind: "ssh", name: "no-git", config: w.config })).status, 200);
  assert.equal(await w.status("no-git"), null);
});

test("MD8-11 기록은 시험한 사람의 것 - 다른 owner 가 같은 설정으로 저장하면 「확인 전」, 시험한 사람이 저장하면 확인됨", async t => {
  const w = await world(t);
  const other = client(w.ws, await login(w.app, w.ws, addPerson(w.app, { name: "owner-b", role: "owner" }, "test").id));
  assert.equal((await w.api.post("/api/exec-locations/ssh-preview", w.config)).status, 200);
  const theirs = await other.post("/api/exec-locations", { kind: "ssh", name: "saved-by-other", config: w.config });
  assert.equal(theirs.status, 200, theirs.text);
  assert.equal(await w.status("saved-by-other"), null, "다른 사람의 시험 결과를 이었어요");
  const mine = await w.api.post("/api/exec-locations", { kind: "ssh", name: "saved-by-tester", config: w.config });
  assert.equal(mine.status, 200, mine.text);
  assert.equal((await w.status("saved-by-tester"))?.ok, true, "다른 사람의 저장이 시험한 사람의 기록을 지웠어요");
});

test("MD8-11 기록은 10분만 - 10분 뒤 저장 · 시계가 거꾸로 간 저장은 「확인 전」, 그 안이면 확인됨(커밋 받기 전 기록도 같은 시계)", async t => {
  const w = await world(t);
  let now = Date.now(); // 로그인 세션도 이 시계를 보니 지금에서 출발한다
  w.app.now = () => new Date(now);
  const tried = async (name: string, after: number, tester = w.api) => {
    const preview = await tester.post("/api/exec-locations/ssh-preview", w.config);
    assert.equal(preview.status, 200, preview.text);
    now += after;
    const saved = await w.api.post("/api/exec-locations", { kind: "ssh", name, config: w.config });
    assert.equal(saved.status, 200, saved.text);
    return w.status(name);
  };
  // 시계가 거꾸로 간 경우: 세션도 같은 시계라, 같은 사람의 늦게 연 세션으로 시험하고 일찍 연 세션(w.api)으로 저장한다.
  now += 5 * 60_000;
  const late = client(w.ws, await login(w.app, w.ws, w.owner.id));
  assert.equal(await tried("clock-went-back", -1_000, late), null, "시계가 거꾸로 갔는데 이었어요");
  assert.equal(await tried("after-ten-minutes", 10 * 60_000), null, "10분 지난 시험 결과를 이었어요");
  assert.equal((await tried("within-ten-minutes", 10 * 60_000 - 1_000))?.ok, true);

  commit(w.dir, { "app.txt": "local only\n" }); // 원격에 없는 commit - '커밋 받기 전' 기록 길
  assert.equal(await tried("missing-late", 10 * 60_000), null, "10분 지난 '커밋 받기 전' 기록을 이었어요");
  assert.equal((await tried("missing-in-time", 60_000))?.commitMissing, true);
});
