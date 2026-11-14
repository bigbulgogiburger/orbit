import { TEST_BRAINS } from "../helpers/app.ts";
// 두뇌 자식 프로세스 환경 — 토큰류는 envAllow 로 이름을 적지 않으면 넘어가지 않는다. 기본 허용(PATH 등)만.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { brainEnv, maskFor } from "../../src/brains/env.ts";
import { ENV_ALLOW, isSecretName } from "../../src/runner/secrets.ts";
import { FAKE_SECRETS, cleanupDirs, fakeCli, profile, readSeen, tmpDir } from "./helpers.ts";

after(cleanupDirs);

const PARENT: NodeJS.ProcessEnv = {
  PATH: "/usr/bin",
  SystemRoot: "C:\\Windows",
  HOME: "/home/x",
  ...FAKE_SECRETS,
  ORBIT_CHECK: "1",
  NODE_OPTIONS: "--require ./evil.js",
  EDITOR: "vim",
  SSH_AUTH_SOCK: "/tmp/agent.1",
  ORBIT_TEST_NOT_ALLOWED: "x",
  USER: "alice",
};
const MARKERS = new Set(["NoDefaultCurrentDirectoryInExePath", "NO_COLOR", "ORBIT_BRAIN", "GIT_NO_REPLACE_OBJECTS"]);
const allowedUpper = new Set(ENV_ALLOW.map((n) => n.toUpperCase()));

test("reject: envAllow 가 없으면 토큰류(GH_TOKEN·GITHUB_TOKEN·ANTHROPIC/OPENAI 키·AWS 비밀 등)가 하나도 안 간다", () => {
  const env = brainEnv(PARENT, profile({ envAllow: [] }));
  for (const k of Object.keys(FAKE_SECRETS)) assert.equal(k in env, false, k);
  for (const k of Object.keys(env)) assert.ok(allowedUpper.has(k.toUpperCase()) || MARKERS.has(k), `허용 목록 밖 변수: ${k}`);
  assert.equal(Object.keys(env).filter(isSecretName).length, 0);
});

test("기본 허용(PATH·SystemRoot·HOME)과 두뇌 표식만 간다 · 검사 표식 ORBIT_CHECK 는 빠진다", () => {
  const env = brainEnv(PARENT, profile());
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.HOME, "/home/x");
  assert.equal(env.ORBIT_BRAIN, "1");
  assert.equal(env.GIT_NO_REPLACE_OBJECTS, "1");
  assert.equal("ORBIT_CHECK" in env, false);
  for (const k of ["NODE_OPTIONS", "EDITOR", "SSH_AUTH_SOCK", "ORBIT_TEST_NOT_ALLOWED"]) assert.equal(k in env, false, k);
});

test("envAllow 에 이름을 적은 변수 하나만 더 간다(다른 토큰은 여전히 안 간다)", () => {
  const env = brainEnv(PARENT, profile({ envAllow: ["ANTHROPIC_API_KEY"] }));
  assert.equal(env.ANTHROPIC_API_KEY, FAKE_SECRETS.ANTHROPIC_API_KEY);
  for (const k of Object.keys(FAKE_SECRETS).filter((n) => n !== "ANTHROPIC_API_KEY")) assert.equal(k in env, false, k);
});

test("envAllow 에 적었지만 부모에 없는 변수는 만들지 않는다(빈 값·'undefined' 금지)", () => {
  const env = brainEnv({ PATH: "/bin" }, profile({ envAllow: ["OPENAI_API_KEY"] }));
  assert.equal("OPENAI_API_KEY" in env, false);
});

test("내장 두뇌마다: 받는 비밀 이름 ⊆ 그 두뇌의 envAllow (claude·codex 는 0개)", () => {
  for (const b of TEST_BRAINS) {
    const env = brainEnv(PARENT, b);
    const secrets = Object.keys(env).filter(isSecretName).sort();
    assert.deepEqual(secrets, [...b.envAllow].sort(), b.name);
  }
});

test("maskFor: 부모 환경의 비밀 값을 원문·JSON 이스케이프 모양 모두 가린다", () => {
  const mask = maskFor(PARENT);
  const raw = Object.values(FAKE_SECRETS).join(" | ");
  const out = mask(`${raw}\n${JSON.stringify({ k: raw })}\n${JSON.stringify(JSON.stringify({ k: raw }))}`);
  for (const v of Object.values(FAKE_SECRETS)) assert.equal(out.includes(v as string), false, v);
});

test("실제 자식(claude 어댑터): 토큰이 환경에 없고, 지시는 인자가 아니라 stdin 으로 간다", async () => {
  const cwd = tmpDir();
  const parent = { ...process.env, ...FAKE_SECRETS, ORBIT_CHECK: "1", NODE_OPTIONS: "--max-old-space-size=4096", ORBIT_TEST_NOT_ALLOWED: "x" };
  const prompt = "MODE=ok 비밀 지시문 — 인자로 새면 안 된다";
  const r = await claudeAdapter.run(profile({ cli: fakeCli(cwd, "claude") }), { prompt, cwd }, parent);
  assert.equal(r.outcome, "completed", r.error ?? "");
  const seen = readSeen(cwd);
  const upper = seen.envKeys.map((k) => k.toUpperCase());
  for (const k of Object.keys(FAKE_SECRETS)) assert.equal(upper.includes(k), false, `자식에 ${k} 가 갔다`);
  for (const k of ["NODE_OPTIONS", "ORBIT_TEST_NOT_ALLOWED", "ORBIT_CHECK"]) assert.equal(upper.includes(k), false, k);
  assert.deepEqual(seen.envKeys.filter(isSecretName), []);
  assert.equal(seen.marks.ORBIT_BRAIN, "1");
  assert.equal(seen.stdin, prompt);
  assert.equal(seen.argv.some((a) => a.includes("비밀") || a.includes("MODE=")), false);
});

test("실제 자식(codex 어댑터): 토큰이 환경에 없다", async () => {
  const cwd = tmpDir();
  const r = await codexAdapter.run(profile({ kind: "codex", cli: fakeCli(cwd, "codex") }), { prompt: "MODE=ok", cwd }, { ...process.env, ...FAKE_SECRETS });
  assert.equal(r.outcome, "completed", r.error ?? "");
  const seen = readSeen(cwd);
  for (const k of Object.keys(FAKE_SECRETS)) assert.equal(seen.envKeys.map((x) => x.toUpperCase()).includes(k), false, k);
  assert.deepEqual(seen.envKeys.filter(isSecretName), []);
});

test("실제 자식: envAllow 로 허락한 키만 가고, 로그에는 그 값이 가려진다", async () => {
  const cwd = tmpDir();
  const r = await claudeAdapter.run(profile({ cli: fakeCli(cwd, "claude"), envAllow: ["ANTHROPIC_API_KEY"] }), { prompt: "MODE=env-echo", cwd }, { ...process.env, ...FAKE_SECRETS });
  assert.equal(r.outcome, "completed", r.error ?? "");
  const seen = readSeen(cwd);
  assert.equal(seen.marks.ANTHROPIC_API_KEY, FAKE_SECRETS.ANTHROPIC_API_KEY);
  assert.deepEqual(seen.envKeys.filter(isSecretName), ["ANTHROPIC_API_KEY"]);
  assert.match(r.log, /키는/, "자식이 찍은 줄이 로그에 남아야 가림을 시험할 수 있다");
  assert.equal(r.log.includes(FAKE_SECRETS.ANTHROPIC_API_KEY as string), false, "로그에 키 값이 그대로 남았다");
});

test("reject: 프로필에 호스트·Orbit 토큰 이름이 들어 있어도(옛 규칙으로 저장된 것) brainEnv 는 그 값을 넘기지 않는다", () => {
  const parent = { ...PARENT, GITHUB_TOKEN: "ghp_parentvalue_12345678", ORBIT_SESSION: "orbit-session-value", ANTHROPIC_API_KEY: "sk-ant-model-key-123456" };
  const env = brainEnv(parent, profile({ envAllow: ["GITHUB_TOKEN", "ORBIT_SESSION", "ANTHROPIC_API_KEY"] }));
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.ORBIT_SESSION, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-model-key-123456");
});

test("ORB-216: brainEnv 에 USER 가 간다(맥 키체인 로그인 찾기용)", () => {
  assert.equal(brainEnv(PARENT, profile()).USER, "alice");
});

test("ORB-216: 로그인 확인 환경(cli-login, envAllow 비움)에도 USER 가 가고 토큰은 안 간다", () => {
  const env = brainEnv(PARENT, profile({ envAllow: [], auth: { mode: "cli-login" } }));
  assert.equal(env.USER, "alice");
  for (const k of Object.keys(FAKE_SECRETS)) assert.equal(k in env, false, k);
});
