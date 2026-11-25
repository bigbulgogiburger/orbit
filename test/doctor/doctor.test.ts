// orbit doctor(ORB-17) - 준비 상태와 "바깥으로 보내는 곳" 목록. 사람이 켠 창구·트래커·Orbit 두뇌·ssh 장소만 목록에 생기고,
// 비밀은 환경변수 이름과 있음/없음만 보인다(값은 보고서 어디에도 없다). 텔레메트리는 없다.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { copyFileSync, existsSync, linkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/registry.ts";
import { main } from "../../src/cli/main.ts";
import { doctorReport, doctorText, registryOf } from "../../src/cli/doctor.ts";
import { createLocation } from "../../src/exec/index.ts";
import { createTarget } from "../../src/deploy/credentials.ts";
import { saveTarget } from "../../src/deploy/store.ts";
import { createChannel, updateChannel } from "../../src/gateway/store.ts";
import { addPerson, addRepo, createProject, listProjects } from "../../src/org/projects.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addSource, getSource, saveSource } from "../../src/observe/store.ts";
import { CLI_GUIDE } from "../../src/observe/cli-guide.ts";
import { addTracker } from "../../src/tracker/tracker.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanupAll, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(() => {
  cleanup();
  cleanupAll();
});

const SECRETS = { ORBIT_DOC_HOOK: "hook-secret-value-0123456789", ORBIT_DOC_GL: "glpat-doctor-fake-0123456789", ANTHROPIC_API_KEY: "sk-ant-doctor-fake-0123456789" };
/** 이 파일이 쓰는 비밀 이름을 뺀 부모 환경 - "없음" 단언이 부모에 같은 이름이 있어도 흔들리지 않게(Codex r2). */
const bareEnv = (): NodeJS.ProcessEnv => {
  const e = { ...process.env };
  for (const k of [...Object.keys(SECRETS), "ORBIT_DOC_SLACK"]) delete e[k];
  return e;
};

test("빈 설정: Node·git·쓰기 ✓, 바깥으로 보내는 곳에 알림 채널·트래커·Orbit 모델·ssh 가 없다, 텔레메트리 없음", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  const r = await doctorReport(app, home, bareEnv());
  const by = (name: string) => r.items.find((i) => i.name === name);
  assert.equal(by("Node.js")?.level, "ok");
  assert.equal(by("git")?.level, "ok");
  assert.equal(by("쓰기")?.level, "ok");
  assert.equal(r.telemetry, "none");
  assert.deepEqual(r.egress.filter((e) => /알림 채널|트래커|Orbit 모델|ssh/.test(e.what)), []);
  assert.match(doctorText(r), /\[텔레메트리\] 없음/);
});

// ORB-199 R6: 병합 결과 push 는 승인된 저장소가 있을 때만 바깥 목록에 - 저장소가 몇 개든 한 줄, 원격 주소·호스트는 적지 않는다(읽지도 않는다).
const GIT_PUSH = { what: "git push(merge 결과 올리기)", to: "각 저장소에 git 으로 정해 둔 원격", when: "사람이 merge 뒤 push 를 누를 때만 보내요. 미리 보기 때 원격 브랜치 끝을 읽어요(ls-remote). 확인하면 그 commit 을 올려요. 강제 push 와 브랜치 삭제는 하지 않고, 태그도 올리지 않아요" };

test("git push(ORB-199): 승인된 저장소가 없으면 바깥 목록에 그 줄이 없다", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  createProject(app, { name: "저장소 없는 프로젝트" }, "test");
  const r = await doctorReport(app, home, bareEnv());
  assert.deepEqual(r.egress.filter((e) => /git push/.test(e.what)), []);
});

test("git push(ORB-199): 승인된 저장소가 있으면 정확히 한 줄(저장소가 둘이어도) - to·when 에 주소·호스트 글자가 없다", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  for (const name of ["a", "b"]) {
    const { dir } = initRepo(projectFiles(tapScript({ pass: 1 }), undefined, { "README.md": `# ${name}\n` }));
    addRepo(app, { repoDir: dir, actor: "test" });
  }
  const r = await doctorReport(app, home, bareEnv());
  const rows = r.egress.filter((e) => /git push/.test(e.what));
  assert.deepEqual(rows, [GIT_PUSH]);
  for (const s of [rows[0]!.to, rows[0]!.when]) {
    assert.doesNotMatch(s, /:\/\/|@|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/i, `주소·호스트 글자가 있다: ${s}`);
  }
  assert.match(doctorText(r), /git push\(merge 결과 올리기\) → 각 저장소에 git 으로 정해 둔 원격/);
});

test("git push(ORB-199 R6d): `orbit repo add` 만 한 상태(설정에 승인 저장소, 프로젝트 0개)도 그 줄 정확히 1개 - doctor 는 프로젝트를 만들지 않는다", async () => {
  const home = tmp("orbit-doctor-");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 }), undefined, { "README.md": "# only-approved\n" }));
  approveRepo({ home, repoDir: dir, now: new Date() });
  const app = memApp({ home });
  assert.deepEqual(listProjects(app, { includeArchived: true }), [], "시험 전제: 프로젝트가 없다");
  const r = await doctorReport(app, home, bareEnv());
  assert.deepEqual(r.egress.filter((e) => /git push/.test(e.what)), [GIT_PUSH]);
  assert.deepEqual(listProjects(app, { includeArchived: true }), [], "doctor 가 프로젝트를 만들었다(syncProjects)");
});

test("git push(ORB-199 R6d): 리뷰 재현과 같은 길 - 임시 홈에서 CLI `repo add` → `doctor --json` 에 그 줄 정확히 1개", async () => {
  const home = tmp("orbit-doctor-");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 }), undefined, { "README.md": "# cli-path\n" }));
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), cwd: dir, env: { ...bareEnv(), ORBIT_HOME: home } };
  assert.equal(await main(["repo", "add", dir], io), 0, err.join(""));
  out.length = 0;
  assert.equal(await main(["doctor", "--json"], io), 0, err.join(""));
  const r = JSON.parse(out.join("")) as { egress: { what: string; to: string; when: string }[] };
  assert.deepEqual(r.egress.filter((e) => /git push/.test(e.what)), [GIT_PUSH]);
});

test("git push(ORB-199 R6d): 설정 파일을 읽지 못하면(모름) 줄을 낸다 - 빠뜨리지 않는 쪽", async () => {
  const home = tmp("orbit-doctor-");
  writeFileSync(join(home, "config.json"), "{ 깨진 설정");
  const app = memApp({ home });
  const r = await doctorReport(app, home, bareEnv());
  assert.deepEqual(r.egress.filter((e) => /git push/.test(e.what)), [GIT_PUSH]);
});

test("사람이 켠 것만 목록에: 켠 webhook·GitLab 트래커·Orbit 모델·ssh 장소는 호스트와 함께, 꺼진 알림 채널은 없음 - 비밀 값은 보고서에 없고 이름만", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  const env = { ...bareEnv(), ...SECRETS };
  const p = createProject(app, { name: "문서" }, "t");
  const on = createChannel(app, { kind: "webhook", name: "켠 것", config: { url: "https://hooks.example.test/in" }, secretEnv: "ORBIT_DOC_HOOK" }, "t");
  updateChannel(app, on.id, { enabled: true }, "t");
  createChannel(app, { kind: "webhook", name: "꺼진 것", config: { url: "https://off.example.test/in" } }, "t");
  addTracker(app, { projectId: p.id, kind: "gitlab", baseUrl: "https://gitlab.example.test", projectPath: "g/p", tokenEnv: "ORBIT_DOC_GL" }, "t");
  saveBrain(app, { name: "my-orbit", kind: "orbit", envAllow: ["ANTHROPIC_API_KEY"], model: "m", options: { api: "anthropic", baseUrl: "https://llm.example.test" } }, "t");
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.test", remoteRoot: "/srv/repo" } }, "t");
  const owner = addPerson(app, { name: "주인" }, "t");
  const agent = createAgent(app, { name: "watcher", role: "lead", projectId: p.id }, "t");
  await addSource(app, { projectId: p.id, agentId: agent.id, name: "ssh-logs", connection: {
    kind: "ssh", target: { host: "logs.example.test", port: 2222, user: "watcher", auth: { kind: "agent" } },
    log: { kind: "tail", path: "/var/log/app", lines: 5 },
  } }, owner.id);

  const r = await doctorReport(app, home, env);
  const to = (what: RegExp) => r.egress.filter((e) => what.test(e.what)).map((e) => e.to);
  assert.deepEqual(to(/알림 채널/), ["hooks.example.test"], "켠 알림 채널만, 그 호스트로");
  assert.deepEqual(to(/트래커/), ["gitlab.example.test"]);
  assert.deepEqual(to(/Orbit 모델 my-orbit/), ["llm.example.test"]);
  assert.deepEqual(to(/ssh 실행 환경/), ["build.example.test"]);
  const monitoring = r.egress.find((e) => e.what === "모니터링 소스 ssh-logs");
  assert.equal(monitoring?.to, "사용자가 정한 logs.example.test:2222 에만");
  assert.match(monitoring?.when ?? "", /전체 owner가 연결 시험을 누르면 이 PC에서 이름을 찾고 SSH 포트의 TCP 연결을 확인해요/);
  const all = `${JSON.stringify(r)}\n${doctorText(r)}`;
  for (const [name, value] of Object.entries(SECRETS)) {
    assert.equal(all.includes(value), false, `${name} 의 값이 보고서에 나왔다`);
  }
  assert.ok(all.includes("ORBIT_DOC_HOOK") && all.includes("ORBIT_DOC_GL"), "비밀은 이름으로 보여야 한다");
  assert.match(all, /비밀 ORBIT_DOC_HOOK 있음/);
  const noSecret = await doctorReport(app, home, bareEnv());
  assert.match(JSON.stringify(noSecret), /비밀 ORBIT_DOC_HOOK 없음/, "환경변수가 없으면 없음으로 보인다");
});

test("ORB-373 doctor distinguishes missing credentials, unreadable vault entries and disabled settings", async () => {
  const vault = createMemoryVault();
  const home = tmp("orbit-doctor-auth-");
  const app = memApp({ home, vault });
  const owner = addPerson(app, { name: "owner", role: "owner" }, "test");
  const project = createProject(app, { name: "설정" }, "test");
  const channel = createChannel(app, { kind: "slack", name: "켜진 채널", config: {}, secretEnv: "ORBIT_DOC_SLACK" }, "test");
  updateChannel(app, channel.id, { enabled: true }, "test");
  createChannel(app, { kind: "slack", name: "꺼진 채널", config: {}, secretEnv: "ORBIT_DOC_SLACK" }, "test");
  const target = async (name: string, enabled: boolean) => {
    const item = await createTarget(app, { name, projectId: project.id, endpoint: "https://ci.example.test", job: "release", transport: { kind: "https" } }, owner.id);
    saveTarget(app, { ...item, enabled });
    return item;
  };
  const missing = await target("토큰 없음", true);
  const unreadable = await target("저장소 읽기 실패", true);
  const disabled = await target("꺼진 배포", false);
  const get = vault.get;
  const value = "vault-value-not-for-doctor";
  for (const t of [missing, unreadable]) await vault.set(`deploy/${t.id}/username`, value);
  const reads: string[] = [];
  vault.get = async (ref) => {
    reads.push(ref);
    if (ref === `deploy/${unreadable.id}/token`) throw new Error(value);
    return get(ref);
  };
  const r = await doctorReport(app, home, bareEnv());
  const item = (name: string) => r.items.find((i) => i.name === name)!;
  assert.equal(item("켜진 채널").level, "warn");
  assert.match(item("켜진 채널").detail, /비밀 ORBIT_DOC_SLACK 없음/);
  for (const name of ["꺼진 채널", "꺼진 배포"]) {
    assert.equal(item(name).level, "info");
    assert.match(item(name).detail, /꺼짐/);
    assert.equal(item(name).unknown, undefined);
  }
  assert.equal(item(missing.name).level, "warn");
  assert.match(item(missing.name).detail, /인증 값을 넣어/);
  assert.equal(item(unreadable.name).unknown, true);
  assert.match(item(unreadable.name).detail, /시크릿 저장소를 확인/);
  assert.ok(reads.every((ref) => !ref.startsWith(`deploy/${disabled.id}/`)));
  const output = doctorText(r);
  const summary = output.split("\n")[1]!;
  assert.match(summary, new RegExp(`확인할 것 ${r.items.filter((i) => i.level === "warn").length}`));
  assert.doesNotMatch(`${JSON.stringify(r)}\n${output}`, new RegExp(value));
});

test("모델 CLI 는 찾기만 하고 실행하지 않는다(모델 키를 넘기거나 바깥에 닿을 수 있다) - 없으면 주의", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  const dir = tmp("orbit-doctor-cli-");
  const mark = join(dir, "ran.txt");
  // 실행되면 표시 파일을 남기고 키를 찍는 가짜 두뇌 CLI - doctor 가 실행했다면 표시가 생긴다.
  const cli = join(dir, process.platform === "win32" ? "fake-brain.cmd" : "fake-brain.sh");
  writeFileSync(cli, process.platform === "win32" ? `@echo off\r\necho ran> "${mark}"\r\necho %ANTHROPIC_API_KEY%\r\n` : `#!/bin/sh\necho ran > "${mark}"\necho "$ANTHROPIC_API_KEY"\n`, { mode: 0o755 });
  saveBrain(app, { name: "my-claude", kind: "claude-code", cli, envAllow: ["ANTHROPIC_API_KEY"] }, "t");
  saveBrain(app, { name: "gone", kind: "codex", cli: join(dir, "no-such-codex.exe") }, "t");
  const r = await doctorReport(app, home, { ...bareEnv(), ...SECRETS });
  assert.equal(existsSync(mark), false, "doctor 가 모델 CLI 를 실행했다");
  const by = (name: string) => r.items.find((i) => i.section === "모델" && i.name === name);
  assert.equal(by("my-claude")?.level, "ok");
  assert.match(by("my-claude")?.detail ?? "", /찾음 .*실행해 보지는 않았다/);
  assert.equal(by("gone")?.level, "warn");
  assert.deepEqual(r.egress.filter((e) => /^모델 CLI (my-claude|gone)$/.test(e.what)).map((e) => e.what), ["모델 CLI my-claude"], "찾은 CLI 만 바깥 목록에(기본 모델은 이 PC 에 따라 다르다)");
  assert.equal(JSON.stringify(r).includes(SECRETS.ANTHROPIC_API_KEY), false);
});

test("docker 장소: 이미지 레지스트리(이미지가 없으면 docker 가 받는다)·context 가 바깥 목록에 · Slack 은 비밀 주소의 호스트만", async () => {
  assert.equal(registryOf("alpine:3.20"), "docker.io");
  assert.equal(registryOf("library/node:22"), "docker.io");
  assert.equal(registryOf("ghcr.io/team/node:22"), "ghcr.io");
  assert.equal(registryOf("registry.local:5000/team/node"), "registry.local:5000");
  assert.equal(registryOf("localhost/x"), "localhost");
  assert.equal(registryOf("MyRegistry/team/node:22"), "MyRegistry", "첫 칸에 대문자가 있으면 docker 는 레지스트리 호스트로 본다(Codex r2)");
  assert.equal(registryOf("team/node:22"), "docker.io");
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  createLocation(app, { kind: "docker", name: "box", config: { image: "registry.local:5000/team/node:22", brainNetwork: "none" } }, "t");
  createLocation(app, { kind: "docker", name: "hub", config: { image: "node:22-bookworm", context: "far-engine" } }, "t");
  const slackPath = "/services/T000/B000/slack-path-secret-0123456789";
  const sl = createChannel(app, { kind: "slack", name: "팀", config: {}, secretEnv: "ORBIT_DOC_SLACK" }, "t");
  updateChannel(app, sl.id, { enabled: true }, "t");
  const r = await doctorReport(app, home, { ...bareEnv(), ORBIT_DOC_SLACK: `https://hooks.slack-gov.example.test${slackPath}` });
  const to = (what: RegExp) => r.egress.filter((e) => what.test(e.what)).map((e) => e.to);
  assert.deepEqual(to(/box의 이미지/), ["이미지 레지스트리 registry.local:5000"], "brainNetwork none 이어도 이미지 받기는 바깥 길이다");
  assert.deepEqual(to(/hub의 이미지/), ["이미지 레지스트리 docker.io"]);
  assert.deepEqual(to(/hub의 context far-engine/), ["그 docker context 가 가리키는 docker 엔진"]);
  assert.deepEqual(to(/알림 채널 팀/), ["hooks.slack-gov.example.test"], "Slack 은 실제로 보내는 호스트");
  assert.equal(`${JSON.stringify(r)}${doctorText(r)}`.includes(slackPath), false, "Slack 비밀 주소의 경로가 보고서에 나왔다");
  const none = await doctorReport(app, home, bareEnv());
  assert.deepEqual(none.egress.filter((e) => /알림 채널 팀/.test(e.what)).map((e) => e.to), ["?"], "비밀이 없으면 호스트를 모른다");
});

test("CLI: orbit doctor --json 은 종료 0 과 보고서, 모르는 인자는 사용법(64)", async () => {
  const home = tmp("orbit-doctor-");
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home } };
  assert.equal(await main(["doctor", "--json"], io), 0, err.join(""));
  const r = JSON.parse(out.join("")) as { telemetry: string; items: { name: string }[] };
  assert.equal(r.telemetry, "none");
  assert.ok(r.items.some((i) => i.name === "git"));
  assert.equal(await main(["doctor", "extra"], io), 64);
});

// ── 관측 CLI(ORB-144) - 찾기만(실행·설치·로그인 확인 없음), 없으면 ! 와 공식 설치 문서 링크·로그인 명령.
/** PATH 를 대소문자 모든 이름에서 지우고 dir 하나(또는 빈 값)로 - 이 PC 의 실제 aws 가 끼어들지 않게. */
const withPath = (dir: string): NodeJS.ProcessEnv => {
  const e = bareEnv();
  for (const k of Object.keys(e)) if (k.toUpperCase() === "PATH") delete e[k];
  e.PATH = dir;
  return e;
};
async function observeWorld(home = tmp("orbit-doctor-"), app = memApp({ home })) {
  const owner = addPerson(app, { name: "주인" }, "t");
  const p = createProject(app, { name: "모니터링" }, "t");
  const agent = createAgent(app, { name: "watcher", role: "lead", projectId: p.id }, "t");
  const base = { projectId: p.id, agentId: agent.id };
  const cw = await addSource(app, { ...base, name: "cw", connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "profile", name: "ops" } } }, owner.id);
  const tpl = await addSource(app, { ...base, name: "tpl", connection: { kind: "cli-template", cloud: "aws", auth: { kind: "cli-login" } } }, owner.id);
  const keys = await addSource(app, { ...base, name: "keys", connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "keys" } } }, owner.id).catch(() => null);
  return { home, app, cw, tpl, keys };
}
const cliItem = (r: Awaited<ReturnType<typeof doctorReport>>, name: string) => r.items.find((i) => i.section === "모니터링 CLI" && i.name === name);

test("모니터링 CLI: aws 가 PATH 에 없으면 cloudwatch·cli-template 소스에 ! + 공식 설치 문서 링크 + 로그인 명령(Orbit 은 설치·실행 안 함)", async () => {
  const w = await observeWorld();
  const r = await doctorReport(w.app, w.home, withPath(""));
  for (const [name, login] of [["cw", "aws login --profile ops"], ["tpl", "aws login"]] as const) {
    const i = cliItem(r, name);
    assert.equal(i?.level, "warn", name);
    assert.ok(i!.detail.includes(CLI_GUIDE.aws.installUrl), name);
    assert.ok(i!.detail.includes(login), `${name}: ${i!.detail}`);
    assert.match(i!.detail, /설치·실행하지 않는다/);
  }
  assert.match(doctorText(r), /\[모니터링 CLI\]\n {2}! cw/);
  // 기존 "관측" 항목·바깥 목록은 그대로
  assert.ok(r.items.some((i) => i.section === "모니터링" && i.name === "cw"));
  assert.ok(r.egress.some((e) => e.what === "모니터링 소스 cw"));
});

test("모니터링 CLI: 가짜 aws 가 PATH 에 있으면 ✓(경로만) 이고 실행하지 않는다 - 소스가 있어도 자식 수가 늘지 않는다", async () => {
  const w = await observeWorld();
  const dir = tmp("orbit-doctor-aws-");
  const mark = join(dir, "ran.txt");
  let aws: string;
  if (process.platform === "win32") {
    aws = join(dir, "aws.exe");
    try { linkSync(process.execPath, aws); } catch { copyFileSync(process.execPath, aws); }
  } else {
    aws = join(dir, "aws");
    writeFileSync(aws, `#!/bin/sh\necho ran > "${mark}"\n`, { mode: 0o755 });
  }
  const env = withPath(dir);
  const count = async (app: typeof w.app, home: string) => {
    const cp = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
    const names = ["spawn", "spawnSync", "execFile", "execFileSync"] as const;
    const saved = Object.fromEntries(names.map((n) => [n, cp[n]!]));
    let n = 0;
    for (const k of names) cp[k] = (...a: unknown[]) => { n++; return saved[k]!(...a); };
    syncBuiltinESMExports();
    try { await doctorReport(app, home, env); } finally { for (const k of names) cp[k] = saved[k]!; syncBuiltinESMExports(); }
    return n;
  };
  // 같은 앱에서 관측 원천을 더하기 전·후의 doctor 자식 프로세스 수가 같다(관측 CLI 항목은 자식을 띄우지 않는다).
  const home0 = tmp("orbit-doctor-"); const app0 = memApp({ home: home0 });
  await count(app0, home0);
  const before = await count(app0, home0);
  assert.ok(before > 0, "시험 전제: 스텁이 doctor 의 자식(ssh -V·which 등)을 센다");
  await observeWorld(home0, app0);
  assert.equal(await count(app0, home0), before, "모니터링 소스가 doctor 의 자식 프로세스를 늘렸다");
  const r = await doctorReport(w.app, w.home, env);
  const i = cliItem(r, "cw");
  assert.equal(i?.level, "ok");
  assert.ok(i!.detail.includes(aws) && /실행해 보지는 않았다/.test(i!.detail), i!.detail);
  assert.equal(existsSync(mark), false, "doctor 가 aws 를 실행했다");
});

test("모니터링 CLI: 마지막 읽기가 로그인 실패면 ! + 로그인 명령, keys 방식은 로그인 명령 없이 ✓·코드 없는 실패는 안내 없음", async () => {
  const w = await observeWorld();
  const dir = tmp("orbit-doctor-aws-");
  const aws = join(dir, process.platform === "win32" ? "aws.exe" : "aws");
  // POSIX: a tiny script, not a hard link to node - linking/unlinking node changes its ctime, which is part of the
  // brain version key, so a concurrent read-only proof test would see a different fingerprint (ORB-225).
  if (process.platform === "win32") { try { linkSync(process.execPath, aws); } catch { copyFileSync(process.execPath, aws); } }
  else writeFileSync(aws, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const failedAt = new Date().toISOString();
  const s = getSource(w.app, w.cw.id); s.status = "unreadable"; s.problem = "aws CLI 로그인이 없거나 만료됐어요"; s.problemCode = "login";
  s.lastAuth = { at: failedAt, templateId: null, outcome: "login" }; saveSource(w.app, s);
  const r = await doctorReport(w.app, w.home, withPath(dir));
  const i = cliItem(r, "cw");
  assert.equal(i?.level, "warn"); assert.match(i!.detail, /로그인 실패 - aws login --profile ops$/);
  assert.equal(cliItem(r, "tpl")?.level, "ok", "다른 소스의 실패가 번지지 않는다");
  if (w.keys) {
    const k = getSource(w.app, w.keys.id); k.problemCode = "keys"; k.lastAuth = { at: failedAt, templateId: null, outcome: "keys" }; saveSource(w.app, k);
    const rk = await doctorReport(w.app, w.home, withPath(dir));
    // A rejected key is a warning (Codex delta9) - still without a login command, since a login cannot fix a key.
    assert.equal(cliItem(rk, "keys")?.level, "warn"); assert.equal(cliItem(rk, "keys")!.detail.includes("aws login"), false);
    assert.match(cliItem(rk, "keys")!.detail, /키가 거절됐거나 만료됐어요/);
  }
  // A later failure with an unknown cause records no evidence, so the login guidance stays; a later read that authenticated clears it.
  const plain = getSource(w.app, w.cw.id); plain.problemCode = null; plain.problem = "못 읽음 - 연결·권한·명령·출력 상한을 확인하세요"; saveSource(w.app, plain);
  assert.equal(cliItem(await doctorReport(w.app, w.home, withPath(dir)), "cw")?.level, "warn");
  const fixed = getSource(w.app, w.cw.id); fixed.lastAuth = { at: new Date(Date.parse(failedAt) + 2000).toISOString(), templateId: null, outcome: "ran" }; saveSource(w.app, fixed);
  assert.equal(cliItem(await doctorReport(w.app, w.home, withPath(dir)), "cw")?.level, "ok");
});
