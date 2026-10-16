// orbit doctor(ORB-17) — 준비 상태와 "바깥으로 보내는 곳" 목록. 사람이 켠 창구·트래커·Orbit 두뇌·ssh 장소만 목록에 생기고,
// 비밀은 환경변수 이름과 있음/없음만 보인다(값은 보고서 어디에도 없다). 텔레메트리는 없다.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/registry.ts";
import { main } from "../../src/cli/main.ts";
import { doctorReport, doctorText, registryOf } from "../../src/cli/doctor.ts";
import { createLocation } from "../../src/exec/index.ts";
import { createChannel, updateChannel } from "../../src/gateway/store.ts";
import { createProject } from "../../src/org/projects.ts";
import { addTracker } from "../../src/tracker/tracker.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(() => {
  cleanup();
  cleanupAll();
});

const SECRETS = { ORBIT_DOC_HOOK: "hook-secret-value-0123456789", ORBIT_DOC_GL: "glpat-doctor-fake-0123456789", ANTHROPIC_API_KEY: "sk-ant-doctor-fake-0123456789" };
/** 이 파일이 쓰는 비밀 이름을 뺀 부모 환경 — "없음" 단언이 부모에 같은 이름이 있어도 흔들리지 않게(Codex r2). */
const bareEnv = (): NodeJS.ProcessEnv => {
  const e = { ...process.env };
  for (const k of [...Object.keys(SECRETS), "ORBIT_DOC_SLACK"]) delete e[k];
  return e;
};

test("빈 설정: Node·git·쓰기 ✓, 바깥으로 보내는 곳에 창구·트래커·Orbit 두뇌·ssh 가 없다, 텔레메트리 없음", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  const r = await doctorReport(app, home, bareEnv());
  const by = (name: string) => r.items.find((i) => i.name === name);
  assert.equal(by("Node.js")?.level, "ok");
  assert.equal(by("git")?.level, "ok");
  assert.equal(by("쓰기")?.level, "ok");
  assert.equal(r.telemetry, "none");
  assert.deepEqual(r.egress.filter((e) => /창구|트래커|Orbit 두뇌|ssh/.test(e.what)), []);
  assert.match(doctorText(r), /\[텔레메트리\] 없음/);
});

test("사람이 켠 것만 목록에: 켠 webhook·GitLab 트래커·Orbit 두뇌·ssh 장소는 호스트와 함께, 꺼진 창구는 없음 — 비밀 값은 보고서에 없고 이름만", async () => {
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

  const r = await doctorReport(app, home, env);
  const to = (what: RegExp) => r.egress.filter((e) => what.test(e.what)).map((e) => e.to);
  assert.deepEqual(to(/알림 창구/), ["hooks.example.test"], "켠 창구만, 그 호스트로");
  assert.deepEqual(to(/트래커/), ["gitlab.example.test"]);
  assert.deepEqual(to(/Orbit 두뇌 my-orbit/), ["llm.example.test"]);
  assert.deepEqual(to(/ssh 실행 장소/), ["build.example.test"]);
  const all = `${JSON.stringify(r)}\n${doctorText(r)}`;
  for (const [name, value] of Object.entries(SECRETS)) {
    assert.equal(all.includes(value), false, `${name} 의 값이 보고서에 나왔다`);
  }
  assert.ok(all.includes("ORBIT_DOC_HOOK") && all.includes("ORBIT_DOC_GL"), "비밀은 이름으로 보여야 한다");
  assert.match(all, /비밀 ORBIT_DOC_HOOK 있음/);
  const noSecret = await doctorReport(app, home, bareEnv());
  assert.match(JSON.stringify(noSecret), /비밀 ORBIT_DOC_HOOK 없음/, "환경변수가 없으면 없음으로 보인다");
});

test("두뇌 CLI 는 찾기만 하고 실행하지 않는다(모델 키를 넘기거나 바깥에 닿을 수 있다) — 없으면 주의", async () => {
  const home = tmp("orbit-doctor-");
  const app = memApp({ home });
  const dir = tmp("orbit-doctor-cli-");
  const mark = join(dir, "ran.txt");
  // 실행되면 표시 파일을 남기고 키를 찍는 가짜 두뇌 CLI — doctor 가 실행했다면 표시가 생긴다.
  const cli = join(dir, process.platform === "win32" ? "fake-brain.cmd" : "fake-brain.sh");
  writeFileSync(cli, process.platform === "win32" ? `@echo off\r\necho ran> "${mark}"\r\necho %ANTHROPIC_API_KEY%\r\n` : `#!/bin/sh\necho ran > "${mark}"\necho "$ANTHROPIC_API_KEY"\n`, { mode: 0o755 });
  saveBrain(app, { name: "my-claude", kind: "claude-code", cli, envAllow: ["ANTHROPIC_API_KEY"] }, "t");
  saveBrain(app, { name: "gone", kind: "codex", cli: join(dir, "no-such-codex.exe") }, "t");
  const r = await doctorReport(app, home, { ...bareEnv(), ...SECRETS });
  assert.equal(existsSync(mark), false, "doctor 가 두뇌 CLI 를 실행했다");
  const by = (name: string) => r.items.find((i) => i.section === "두뇌" && i.name === name);
  assert.equal(by("my-claude")?.level, "ok");
  assert.match(by("my-claude")?.detail ?? "", /찾음 .*실행해 보지는 않았다/);
  assert.equal(by("gone")?.level, "warn");
  assert.deepEqual(r.egress.filter((e) => /^두뇌 CLI (my-claude|gone)$/.test(e.what)).map((e) => e.what), ["두뇌 CLI my-claude"], "찾은 CLI 만 바깥 목록에(기본 두뇌는 이 PC 에 따라 다르다)");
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
  assert.deepEqual(to(/box의 이미지/), ["registry.local:5000(이미지 레지스트리)"], "brainNetwork none 이어도 이미지 받기는 바깥 길이다");
  assert.deepEqual(to(/hub의 이미지/), ["docker.io(이미지 레지스트리)"]);
  assert.deepEqual(to(/hub의 context far-engine/), ["그 docker context 가 가리키는 docker 엔진"]);
  assert.deepEqual(to(/알림 창구 팀/), ["hooks.slack-gov.example.test"], "Slack 은 실제로 보내는 호스트");
  assert.equal(`${JSON.stringify(r)}${doctorText(r)}`.includes(slackPath), false, "Slack 비밀 주소의 경로가 보고서에 나왔다");
  const none = await doctorReport(app, home, bareEnv());
  assert.deepEqual(none.egress.filter((e) => /알림 창구 팀/.test(e.what)).map((e) => e.to), ["?"], "비밀이 없으면 호스트를 모른다");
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
