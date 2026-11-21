// CLI 시험(orbit project·person·agent·goal·work·brain·up·open·down·status) — main([...], io) 를 같은 프로세스에서 부른다.
// 종료 코드: 0 끝남 · 1 통과 아님(떠 있지 않음·규칙상 못 함) · 2 시작 못 함(데몬 없음·없는 대상·틀린 값) · 64 사용법.
// 막혀야 하는 것: 표 밖 전이, 없는 사람으로 로그인 링크, 한 번 쓰는 링크 재사용, 죽은 pid 의 daemon.json 을 떠 있음으로 보기.
// up --detach 는 bin/orbit.mjs 를 자식으로 띄워 확인하고, 끝나면 daemon.stop → 기다림 → (남았으면) 강제 종료로 반드시 내린다.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { openBrowser } from "../../src/cli/daemon.ts";
import { EXIT, main } from "../../src/cli/main.ts";
import { runningDaemon } from "../../src/daemon/client.ts";
import { DAEMON_FILE, type Daemon, STOP_FILE, openApp, readDaemonFile, startDaemon } from "../../src/daemon/daemon.ts";
import { seedBrains } from "../helpers/app.ts";
import type { Agent } from "../../src/org/agents.ts";
import type { GoalProgress } from "../../src/org/goals.ts";
import type { Person, Project } from "../../src/org/projects.ts";
import { pidAlive } from "../../src/org/runs.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { tmp } from "../runner/helpers.ts";
import { call, cleanup } from "../web/helpers.ts";

const live: Daemon[] = [];
const childPids: number[] = [];
after(async () => {
  for (const d of live.splice(0)) await d.stop("시험 정리");
  for (const pid of childPids.splice(0)) await killAndWait(pid);
  await cleanup();
});

type Run = { code: number; out: string; err: string };

async function orbit(home: string, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home, ORBIT_DEV: "1" } });
  return { code, out: out.join(""), err: err.join("") };
}

const json = <T>(r: Run): T => JSON.parse(r.out) as T;
const sleep = (ms: number): Promise<void> => new Promise((d) => setTimeout(d, ms));

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

async function killAndWait(pid: number): Promise<void> {
  if (!pidAlive(pid)) return;
  try {
    process.kill(pid);
  } catch {
    /* 이미 없음 */
  }
  await until(() => !pidAlive(pid), 10_000);
}

function deadPid(): number {
  const r = spawnSync(process.execPath, ["-e", ""]);
  return r.pid as number;
}

test("org: project·person·agent·goal·work·brain 명령으로 만들고 보고, 표 밖 전이·없는 대상·틀린 값은 1·2 로 거절한다", async () => {
  const home = tmp("orbit-cli-");
  const fixture = openApp(home, { ...process.env, ORBIT_DEV: "1" });
  seedBrains(fixture); fixture.db.close();
  const p = await orbit(home, "project", "add", "알파", "--mode", "si", "--json");
  assert.equal(p.code, EXIT.ok, p.err);
  const project = json<{ project: Project }>(p).project;
  assert.equal(project.mode, "si");
  assert.equal((await orbit(home, "project", "add", "알파")).code, EXIT.notPass, "같은 이름 프로젝트가 만들어졌다");
  assert.equal((await orbit(home, "project", "add", "베타", "--mode", "chaos")).code, EXIT.refused);
  const listed = await orbit(home, "project", "list");
  assert.match(listed.out, new RegExp(`${project.id}\\s+알파\\s+\\[si\\]`));
  assert.equal(json<{ project: Project }>(await orbit(home, "project", "show", project.id, "--json")).project.id, project.id);
  assert.equal((await orbit(home, "project", "show", "prj-zzzzzz-00000000")).code, EXIT.refused);

  const firstOut = json<{ person: Person; note?: string }>(await orbit(home, "person", "add", "김", "--role", "viewer", "--json"));
  const first = firstOut.person;
  assert.equal(first.role, "owner", "첫 사람은 owner 여야 한다");
  assert.match(firstOut.note ?? "", /첫 사람은 이 PC 의 owner/, "요청과 다른 역할이 된 이유를 알려야 한다(UAT7)");
  const viewerOut = json<{ person: Person; note?: string }>(await orbit(home, "person", "add", "이", "--role", "viewer", "--json"));
  const viewer = viewerOut.person;
  assert.equal(viewer.role, "viewer");
  assert.equal(viewerOut.note, undefined, "요청대로 됐으면 알림이 없다");
  assert.equal((await orbit(home, "person", "add", "박", "--role", "god")).code, EXIT.refused);
  assert.equal(json<{ people: Person[] }>(await orbit(home, "person", "list", "--json")).people.length, 2);

  const a = await orbit(home, "agent", "add", "alpha-lead", "--project", project.id, "--brain", "fake", "--title", "담당", "--json");
  assert.equal(a.code, EXIT.ok, a.err);
  const agent = json<{ agent: Agent }>(a).agent;
  assert.deepEqual([agent.role, agent.brain, agent.status], ["lead", "fake", "active"]);
  assert.equal((await orbit(home, "agent", "add", "Bad Name", "--project", project.id)).code, EXIT.refused);
  assert.equal((await orbit(home, "agent", "add", "alpha-lead-2", "--project", project.id)).code, EXIT.notPass, "담당이 둘이 됐다");
  assert.equal(json<{ agent: Agent }>(await orbit(home, "agent", "pause", agent.id, "--json")).agent.status, "paused");
  assert.match((await orbit(home, "agent", "list", "--project", project.id)).out, /alpha-lead\s+\[lead·paused\]/);
  assert.equal(json<{ agent: Agent }>(await orbit(home, "agent", "resume", agent.id, "--json")).agent.status, "active");
  assert.equal((await orbit(home, "agent", "pause", "agt-zzzzzz-00000000")).code, EXIT.refused);

  const g = json<{ goal: GoalProgress }>(await orbit(home, "goal", "add", "출시", "--json")).goal;
  const sub = json<{ goal: GoalProgress }>(await orbit(home, "goal", "add", "베타 출시", "--parent", g.id, "--json")).goal;
  assert.equal(sub.parentId, g.id);
  assert.equal((await orbit(home, "goal", "add", "고아", "--parent", "goal-zzzzzz-00000000")).code, EXIT.refused);

  const w = json<{ item: WorkItem }>(await orbit(home, "work", "add", "로그인 고치기", "--project", project.id, "--goal", sub.id, "--priority", "P1", "--json")).item;
  assert.deepEqual([w.status, w.priority, w.goalId], ["todo", "P1", sub.id]);
  assert.equal((await orbit(home, "work", "add", "우선순위 틀림", "--project", project.id, "--priority", "P9")).code, EXIT.refused);
  assert.equal((await orbit(home, "work", "move", w.id, "done")).code, EXIT.notPass, "todo 에서 done 으로 건너뛰었다");
  assert.equal((await orbit(home, "work", "move", w.id, "in_progress")).code, EXIT.notPass, "체크아웃 없이 진행 중이 됐다");
  assert.equal((await orbit(home, "work", "move", w.id, "nope")).code, EXIT.refused);
  const moved = await orbit(home, "work", "move", w.id, "blocked");
  assert.equal(moved.code, EXIT.ok, moved.err);
  assert.equal(moved.out.trim(), `${w.id}: blocked`);
  assert.deepEqual(json<{ items: WorkItem[] }>(await orbit(home, "work", "list", "--status", "blocked", "--json")).items.map((x) => x.id), [w.id]);
  assert.deepEqual(json<{ items: WorkItem[] }>(await orbit(home, "work", "list", "--status", "todo", "--json")).items, []);
  const goals = await orbit(home, "goal", "list");
  assert.match(goals.out, /출시\s+\[active\] 이슈 0\/1 · 막힘 1/);
  assert.match(goals.out, /\n {2}goal-\S+\s+베타 출시/, "하위 목표가 들여쓰기로 보이지 않는다");

  const brains = json<{ brains: { name: string }[] }>(await orbit(home, "brain", "list", "--json")).brains.map((b) => b.name);
  for (const n of ["claude-code", "codex", "fake"]) assert.ok(brains.includes(n), `모델 목록에 ${n} 이 없다`);
  assert.equal((await orbit(home, "brain", "probe", "no-such-brain")).code, EXIT.refused);
});

test("사용법: 하위 명령 없음·모르는 하위 명령·모르는 옵션·남는 인자·틀린 상태 값·틀린 포트는 64 이고 사용법을 보인다", async () => {
  const home = tmp("orbit-cli-");
  const cases: string[][] = [
    ["project"],
    ["project", "frob"],
    ["agent", "list", "--bogus"],
    ["work", "move", "a", "b", "c"],
    ["work", "list", "--status", "nope"],
    ["person", "add"],
    ["goal", "add", "x", "--json=1"],
    ["status", "extra"],
    ["status", "--verbose"],
    ["open", "--as"],
    ["down", "now"],
    ["up", "--port", "99999"],
    ["up", "--port", "abc"],
    ["up", "--port", "-1"],
    ["frobnicate"],
  ];
  for (const args of cases) {
    const r = await orbit(home, ...args);
    assert.equal(r.code, EXIT.usage, `${args.join(" ")} → ${r.code} ${r.err}`);
    // 그 명령 묶음의 사용법이 바로 보이면 된다(묶음 이름만 침·빠진 인자·틀린 값) - 다른 묶음의 사용법까지 쏟지는 않는다(ORB-370).
    if (new RegExp(`^ {2}orbit ${args[0]}\\b`, "m").test(r.err)) {
      assert.doesNotMatch(r.err, /^ {2}orbit card\b/m, `${args.join(" ")} 가 다른 묶음의 사용법까지 쏟는다`);
      continue;
    }
    // 모르는 명령은 짧은 오류 + 도움말 길(orbit help <묶음>|all)을 보인다 — 그 길이 실제로 그 명령의 사용법을 준다.
    const pointer = /orbit help (\S+)/.exec(r.err)?.[1];
    assert.ok(pointer !== undefined, `${args.join(" ")} 의 사용법·도움말 안내가 없다: ${r.err}`);
    const h = await orbit(home, "help", pointer);
    assert.equal(h.code, EXIT.ok);
    assert.match(h.out, new RegExp(`^ {2}orbit ${pointer === "all" ? "up" : pointer}\\b`, "m"), `${args.join(" ")} 의 도움말 길(orbit help ${pointer})에 사용법이 없다`);
  }
  assert.equal(existsSync(join(home, DAEMON_FILE)), false, "사용법 오류인데 데몬이 떴다");
});

test("브라우저 열기(open·up --open): 여는 자식에게 호스트·Orbit 인증·모르는 비밀·모델 키 환경변수를 넘기지 않고, 화면 표시에 필요한 변수는 남긴다", () => {
  const seen: { cmd: string; args: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
  const fake = (cmd: string, args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
    seen.push({ cmd, args, env: opts.env });
    const child = { on: () => child, unref: () => undefined };
    return child;
  };
  // xdg-open 이 데스크톱을 알아보는 변수(KDE·GNOME·MATE·WSL)도 남긴다 — 빠지면 엉뚱한 여는 프로그램을 부른다
  const keep = { PATH: "/bin", SystemRoot: "C:\\Windows", DISPLAY: ":0", XAUTHORITY: "/x", WAYLAND_DISPLAY: "w", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", BROWSER: "firefox", LANG: "ko_KR.UTF-8", XDG_CURRENT_DESKTOP: "KDE", KDE_SESSION_VERSION: "5", KDE_FULL_SESSION: "true", GNOME_DESKTOP_SESSION_ID: "this-is-deprecated", MATE_DESKTOP_SESSION_ID: "m", XDG_SESSION_DESKTOP: "KDE", WSL_DISTRO_NAME: "Ubuntu" };
  // 비밀 모양이 아닌 이름의 비밀(DB_PASS·MYSQL_PWD·자격증명 든 프록시)과 모르는 이름도 — 허용 목록 밖은 넘기지 않는다
  const drop = { GH_TOKEN: "t", github_token: "t", ORBIT_SESSION: "s", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", HF_TOKEN: "k", SLACK_BOT_TOKEN: "s", MY_SECRET: "s", DATABASE_URL: "u", AWS_PROFILE: "p", DB_PASS: "p", mysql_pwd: "p", HTTPS_PROXY: "http://u:p@proxy:8080", NODE_OPTIONS: "--require x", SOME_TOOL_CONFIG: "c" };
  openBrowser("http://127.0.0.1:4747/login#once", { ...keep, ...drop }, fake as unknown as typeof spawn);
  assert.equal(seen.length, 1, "브라우저를 열지 않았다");
  assert.ok(seen[0]?.args.includes("http://127.0.0.1:4747/login#once"));
  assert.deepEqual(Object.keys(seen[0]?.env ?? {}).sort(), Object.keys(keep).sort(), "여는 자식의 환경이 부모 그대로이거나 필요한 변수를 뺐다");
});

test("status·open·down: 떠 있지 않으면 status 1·open 2·down 0, 죽은 pid 의 daemon.json 도 떠 있음이 아니다", async () => {
  const home = tmp("orbit-cli-");
  const s = await orbit(home, "status");
  assert.equal(s.code, EXIT.notPass);
  assert.match(s.out, /떠 있지 않아요/);
  assert.deepEqual(json<{ running: boolean }>(await orbit(home, "status", "--json")), { running: false });
  const o = await orbit(home, "open", "--print");
  assert.equal(o.code, EXIT.refused);
  assert.match(o.err, /먼저 orbit up/);
  assert.equal(o.out, "", "데몬이 없는데 로그인 링크가 나왔다");
  writeFileSync(join(home, DAEMON_FILE), JSON.stringify({ pid: deadPid(), port: 1, url: "http://127.0.0.1:1", bootId: "boot-dead", startedAt: "x", version: "x" }));
  assert.equal((await orbit(home, "status")).code, EXIT.notPass);
  assert.equal((await orbit(home, "open", "--json")).code, EXIT.refused);
  const d = await orbit(home, "down");
  assert.equal(d.code, EXIT.ok);
  assert.match(d.out, /떠 있는 Orbit이 없어요/);
});

test("status·open·down: 떠 있는 데몬을 찾아 한 번 쓰는 로그인 링크를 만들고(--as 로 다른 사람), CLI 로 바꾼 것이 웹에 보이며, down 이 내린다", async () => {
  const home = tmp("orbit-cli-");
  const d = await startDaemon({ home, port: 0, log: () => {} });
  live.push(d);
  const st = await orbit(home, "status", "--json");
  assert.equal(st.code, EXIT.ok, st.err);
  const info = json<{ running: boolean; port: number; bootId: string; pid: number }>(st);
  assert.deepEqual([info.running, info.port, info.bootId, info.pid], [true, d.web.port, d.app.bootId, process.pid]);
  assert.match((await orbit(home, "status")).out, new RegExp(`떠 있어요: http://127\\.0\\.0\\.1:${d.web.port}`));

  const op = await orbit(home, "open", "--json");
  assert.equal(op.code, EXIT.ok, op.err);
  const link = json<{ url: string; login: string }>(op).login;
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${d.web.port}/login\\?t=[A-Za-z0-9_-]{20,64}$`));
  const path = link.slice(`http://127.0.0.1:${d.web.port}`.length);
  const first = await call(d.web.port, path);
  assert.equal(first.status, 303, first.text);
  assert.equal((await call(d.web.port, path)).status, 401, "로그인 링크를 두 번 썼다");
  const cookie = String((first.headers["set-cookie"] ?? [])[0]).split(";")[0] as string;
  const me = (await call(d.web.port, "/api/session", { headers: { cookie } })).json as { person: Person };
  assert.equal(me.person.role, "owner", "--as 없이 받은 링크는 owner 여야 한다");

  // CLI 가 같은 DB 에 쓴 것이 떠 있는 데몬의 API 에 바로 보인다.
  assert.equal((await orbit(home, "person", "add", "둘째", "--role", "viewer")).code, EXIT.ok);
  assert.equal((await orbit(home, "project", "add", "CLI에서-만듦")).code, EXIT.ok);
  const projects = (await call(d.web.port, "/api/projects", { headers: { cookie } })).json as { projects: Project[] };
  assert.ok(projects.projects.some((p) => p.name === "CLI에서-만듦"));

  const as = await orbit(home, "open", "--as", "둘째", "--print");
  assert.equal(as.code, EXIT.ok, as.err);
  const asPath = (as.out.match(/\/login\?t=[A-Za-z0-9_-]+/) ?? [""])[0];
  const asLogin = await call(d.web.port, asPath);
  assert.equal(asLogin.status, 303);
  const asCookie = String((asLogin.headers["set-cookie"] ?? [])[0]).split(";")[0] as string;
  assert.equal(((await call(d.web.port, "/api/session", { headers: { cookie: asCookie } })).json as { person: Person }).person.name, "둘째");
  const nobody = await orbit(home, "open", "--as", "없는사람", "--json");
  assert.equal(nobody.code, EXIT.refused);
  assert.equal(nobody.out, "", "없는 사람의 로그인 링크가 나왔다");

  const dn = await orbit(home, "down");
  assert.equal(dn.code, EXIT.ok, dn.err);
  assert.match(dn.out, /내렸어요/);
  live.splice(live.indexOf(d), 1);
  await d.stopped;
  assert.equal(existsSync(join(home, DAEMON_FILE)), false);
  assert.equal((await orbit(home, "status")).code, EXIT.notPass);
});

test("up(앞에서): 띄우면 JSON 으로 주소·로그인 링크를 주고, 이미 떠 있으면 already 로 답하며, daemon.stop 으로 내려가면 0 으로 끝난다", async () => {
  const home = tmp("orbit-cli-");
  const out: string[] = [];
  const err: string[] = [];
  const running = main(["up", "--port", "0", "--json"], { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home } });
  let stopped = false;
  void running.then(() => (stopped = true));
  try {
    assert.ok(await until(() => out.join("").trim().endsWith("}"), 15_000), `up 이 주소를 알리지 않았다: ${err.join("")}`);
    const j = JSON.parse(out.join("")) as { url: string; login: string; pid: number };
    assert.equal(j.pid, process.pid);
    const info = readDaemonFile(home);
    assert.ok(info !== null);
    assert.equal(j.url, info.url);
    assert.notEqual(await runningDaemon(home), null);
    const login = await call(info.port, j.login.slice(info.url.length));
    assert.equal(login.status, 303, "up 이 준 로그인 링크가 안 된다");

    const again = await orbit(home, "up", "--json");
    assert.equal(again.code, EXIT.ok, again.err);
    const a = json<{ already: boolean; url: string; pid: number }>(again);
    assert.deepEqual([a.already, a.url, a.pid], [true, info.url, process.pid]);
    assert.equal(readDaemonFile(home)?.bootId, info.bootId, "두 번째 up 이 데몬을 새로 띄웠다");

    // 뒤에서 띄운 자식(--quiet)은 출력이 로그 파일로 간다 — 이미 떠 있어도 로그인 링크를 찍지 않는다.
    const quiet = await orbit(home, "up", "--quiet");
    assert.equal(quiet.code, EXIT.ok, quiet.err);
    assert.match(quiet.out, /이미 떠 있어요/);
    assert.doesNotMatch(quiet.out + quiet.err, /\/login\?t=/, "--quiet 가 로그인 링크를 찍었다");
  } finally {
    writeFileSync(join(home, STOP_FILE), "test");
    assert.ok(await until(() => stopped, 8000), "daemon.stop 을 보고도 up 이 끝나지 않았다");
  }
  assert.equal(await running, EXIT.ok);
  assert.equal(existsSync(join(home, DAEMON_FILE)), false);
});

test("up --detach: bin/orbit.mjs 가 뒤에서 데몬을 띄우고 돌아오며(pid 는 자식), down 으로 내린다 - 남으면 강제로 끝낸다", async () => {
  const home = tmp("orbit-cli-");
  const bin = fileURLToPath(new URL("../../bin/orbit.mjs", import.meta.url));
  const env = { ...process.env, ORBIT_HOME: home };
  // 바로 자식(bin)만 기다린다 — 뒤에서 뜬 손자(데몬)의 출력은 로그 파일로 간다.
  const r = await new Promise<{ code: number | null; out: string; err: string }>((ok) => {
    const c = spawn(process.execPath, [bin, "up", "--detach", "--port", "0", "--json"], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    c.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    c.stderr.on("data", (b: Buffer) => (err += b.toString("utf8")));
    let code: number | null = null;
    c.on("exit", (n) => {
      code = n;
      setTimeout(() => ok({ code, out, err }), 2000).unref();
    });
    c.on("close", (n) => ok({ code: n, out, err }));
    setTimeout(() => {
      c.kill();
      ok({ code: -1, out, err: `${err}\n(시간 초과)` });
    }, 60_000).unref();
  });
  const info = readDaemonFile(home);
  if (info !== null && info.pid !== process.pid) childPids.push(info.pid);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out) as { url: string; login: string; pid: number; log: string };
  assert.ok(info !== null, "daemon.json 이 없다");
  assert.equal(j.pid, info.pid);
  assert.notEqual(j.pid, process.pid);
  assert.ok(pidAlive(j.pid), "뒤에서 뜬 데몬이 살아 있지 않다");
  assert.equal(j.log, join(home, "logs", "daemon.log"));
  assert.ok(existsSync(j.log));
  const running = await runningDaemon(home);
  assert.equal(running?.pid, j.pid);
  assert.equal((await call(info.port, j.login.slice(info.url.length))).status, 303, "--detach 가 준 로그인 링크가 안 된다");

  const dn = await orbit(home, "down");
  assert.equal(dn.code, EXIT.ok, dn.err);
  assert.match(dn.out, /내렸어요/, "daemon.stop 으로 내려가지 않아 강제로 끝냈다");
  assert.ok(await until(() => !pidAlive(j.pid), 10_000), "down 뒤에도 데몬 프로세스가 남았다");
  assert.equal(existsSync(join(home, DAEMON_FILE)), false);
});
