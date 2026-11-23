import assert from "node:assert/strict";
import test from "node:test";
import { ENV_ALLOW, childEnv, forwardBlockReason, isSecretName, maskSecrets, readSecret, secretValues } from "../../src/runner/secrets.ts";

const PARENT: NodeJS.ProcessEnv = {
  Path: "C:\\bin",
  SystemRoot: "C:\\Windows",
  HOME: "/home/x",
  GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  GH_TOKEN: "gho_abcdefghijklmnopqrstuvwxyz0123456789",
  MY_API_KEY: "supersecretvalue",
  AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG",
  SSH_AUTH_SOCK: "/tmp/agent.1",
  EDITOR: "vim",
  NODE_OPTIONS: "--require ./evil.js",
  USER: "alice",
  LOGNAME: "alice",
  USER_TOKEN: "usertoken12345678",
};

test("RVP13-7 masks Telegram URL tokens while preserving similar source code", () => {
  const code = "{bot123:renderNotificationStatus(job)}";
  const shortSuffix = "{bot123456:renderNotificationStatus(job)}";
  const token = `123456:${"Ab_0-".repeat(7)}`;
  const text = `${code} ${shortSuffix} https://api.telegram.org/bot${token}/getMe`;
  assert.equal(maskSecrets(text, []), `${code} ${shortSuffix} https://api.telegram.org/***/getMe`);
});

test("자식 환경은 허용 목록만 받는다(대소문자 무시)", () => {
  const e = childEnv(PARENT);
  assert.equal(e.Path, "C:\\bin");
  assert.equal(e.SystemRoot, "C:\\Windows");
  assert.equal(e.HOME, "/home/x");
  assert.equal(e.EDITOR, undefined);
  assert.equal(e.SSH_AUTH_SOCK, undefined);
  assert.equal(e.NODE_OPTIONS, undefined);
});

test("reject: 비밀 이름 환경변수는 자식에게 가지 않는다", () => {
  const e = childEnv(PARENT);
  for (const k of ["GITHUB_TOKEN", "GH_TOKEN", "MY_API_KEY", "AWS_SECRET_ACCESS_KEY"]) assert.equal(k in e, false, k);
});

test("ORB-216: 자식 환경에 USER(사용자 이름)가 간다 - 맥 키체인 로그인 찾기용", () => {
  assert.equal(ENV_ALLOW.includes("USER"), true);
  assert.equal(childEnv(PARENT).USER, "alice");
});

test("reject: ORB-216 - USER 를 넘겨도 비밀 모양 이름·LOGNAME 은 안 간다", () => {
  const e = childEnv(PARENT);
  for (const k of ["GITHUB_TOKEN", "GH_TOKEN", "MY_API_KEY", "AWS_SECRET_ACCESS_KEY", "USER_TOKEN", "LOGNAME"]) assert.equal(k in e, false, k);
});

test("reject: 허용 목록에 있어도 비밀 이름 모양이면 뺀다", () => {
  assert.equal(ENV_ALLOW.includes("PATH"), true);
  assert.equal("PATH" in childEnv({ PATH: "/bin" }), true);
  assert.equal(isSecretName("PATH_TOKEN"), true);
  assert.equal("PATH_TOKEN" in childEnv({ PATH_TOKEN: "abcdefgh12345" }), false);
});

test("자식 환경에 현재 폴더 탐색 금지·표식이 들어간다", () => {
  const e = childEnv({});
  assert.equal(e.NoDefaultCurrentDirectoryInExePath, "1");
  assert.equal(e.ORBIT_CHECK, "1");
  assert.equal(e.GIT_NO_REPLACE_OBJECTS, "1");
  // 부모가 replace 를 켜 두어도(0) 자식에는 늘 꺼진(1) 값이 간다.
  assert.equal(childEnv({ GIT_NO_REPLACE_OBJECTS: "0" }).GIT_NO_REPLACE_OBJECTS, "1");
});

test("비밀 값을 찾아 가린다(긴 값 먼저)", () => {
  const values = secretValues(PARENT);
  assert.ok(values.includes("supersecretvalue"));
  const out = maskSecrets("키는 supersecretvalue 이고 토큰은 ghp_abcdefghijklmnopqrstuvwxyz0123456789 입니다", values);
  assert.equal(out.includes("supersecretvalue"), false);
  assert.equal(out.includes("ghp_abcdef"), false);
  assert.match(out, /\*\*\*/);
});

test("값을 몰라도 토큰 모양은 가린다", () => {
  const out = maskSecrets("a github_pat_AAAAAAAAAAAAAAAAAAAAAA b glpat-abcdefghijklmnopqrst c AKIAABCDEFGHIJKLMNOP d Bearer abcdefghijklmnopqrstuvwxyz", []);
  for (const leaked of ["github_pat_AAAA", "glpat-abcdef", "AKIAABCDEF", "Bearer abcdef"]) assert.equal(out.includes(leaked), false, leaked);
});

test("짧은 값은 비밀 값 목록에 넣지 않는다(흔한 낱말을 가리지 않게)", () => {
  assert.deepEqual(secretValues({ MY_TOKEN: "abc" }), []);
});

test("reject: readSecret 은 ORBIT_ 이름만 읽는다", () => {
  assert.throws(() => readSecret("GITHUB_TOKEN", { GITHUB_TOKEN: "x" }), /ORBIT_/);
  assert.throws(() => readSecret("orbit_lower", {}), /ORBIT_/);
  assert.equal(readSecret("ORBIT_X", { ORBIT_X: "v" }), "v");
  assert.equal(readSecret("ORBIT_X", {}), null);
  assert.equal(readSecret("ORBIT_X", { ORBIT_X: "" }), null);
});

test("비밀 이름 모양: 암호 문구·접속 주소·DSN 도 잡고, 저자 이름은 잡지 않는다", () => {
  for (const n of ["MY_PASSPHRASE", "DATABASE_URL", "REDIS_URI", "SENTRY_DSN", "DB_CONNECTION_STRING", "NPM_CONFIG__AUTH", "DB_PW"]) {
    assert.equal(isSecretName(n), true, n);
  }
  for (const n of ["GIT_AUTHOR_NAME", "PWD", "PATH", "HOMEPAGE_URLS"]) assert.equal(isSecretName(n), false, n);
});

test("4자 이상 비밀 값은 가린다(5자 토큰 포함)", () => {
  const values = secretValues({ ORBIT_TOKEN: "ab12c", MY_PASSPHRASE: "hunter2-pass" });
  const out = maskSecrets("a ab12c b hunter2-pass c", values);
  assert.equal(out.includes("ab12c") || out.includes("hunter2"), false);
});

test("true/false·none 같은 켜기·끄기 낱말과 3자 이하 값은 가리지 않는다", () => {
  assert.deepEqual(secretValues({ AUTH_ENABLED: "true", MY_SECRET: "none", SESSION_TOKEN: "123" }), []);
});

// ── Codex 2라운드 지적을 재현하는 테스트 ──

test("숫자로만 된 비밀 토큰도 가린다(12345678)", () => {
  const values = secretValues({ ORBIT_TOKEN: "12345678" });
  assert.deepEqual(values, ["12345678"]);
  assert.equal(maskSecrets("cmd --pin 12345678 done", values).includes("12345678"), false);
});

test("HTTP_AUTHORIZATION 은 비밀 이름이고, 값(Bearer …)은 가리며, 자식에게도 안 간다", () => {
  assert.equal(isSecretName("HTTP_AUTHORIZATION"), true);
  assert.equal(isSecretName("PROXY_AUTHORIZATION"), true);
  for (const n of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "AUTHORITY_URLS"]) assert.equal(isSecretName(n), false, n);
  const env = { HTTP_AUTHORIZATION: "Bearer r2custom9876", PATH: "/bin" };
  const values = secretValues(env);
  assert.equal(maskSecrets("Authorization: Bearer r2custom9876", values).includes("r2custom9876"), false);
  assert.equal("HTTP_AUTHORIZATION" in childEnv(env), false);
});

test("아주 긴 비밀(7만 자, 따옴표 많음)도 JSON 이스케이프 0~2겹을 가린다 - 변형 길이 상한이 짧은 겹을 버리지 않는다", () => {
  const LONG = 'k"'.repeat(35000);
  let form = LONG;
  for (let depth = 0; depth <= 2; depth++) {
    assert.equal(maskSecrets(`x ${form} y`, [LONG]), "x *** y", `${depth}겹에서 긴 비밀이 남았다`);
    form = JSON.stringify(form).slice(1, -1);
  }
});

test("JSON 이스케이프로 0~8겹 감싼 값도 가린다(따옴표·역슬래시·줄바꿈이 든 값) - 9겹부터는 한계", () => {
  const SECRET = 'p"w\\x\nend-123456';
  let form = SECRET;
  for (let depth = 0; depth <= 8; depth++) {
    const masked = maskSecrets(`before ${form} after`, [SECRET]);
    assert.equal(masked, "before *** after", `${depth}겹에서 비밀이 남았다`);
    form = JSON.stringify(form).slice(1, -1);
  }
  // 대조: 값과 상관없는 글은 건드리지 않는다.
  assert.equal(maskSecrets('plain "quoted" text', [SECRET]), 'plain "quoted" text');
});

test("reject: 호스트·Orbit·클라우드·메신저 인증 변수와 모르는 비밀 이름은 자식에게 이름으로도 넘기지 못한다 - 모델 제공자 키만", () => {
  for (const n of ["GITHUB_TOKEN", "GH_TOKEN", "GH_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "GL_TOKEN", "CI_JOB_TOKEN", "ORBIT_SESSION", "ORBIT_LOGIN_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN", "AWS_SECRET_ACCESS_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "SSH_AUTH_SOCK", "SLACK_BOT_TOKEN", "TELEGRAM_BOT_TOKEN", "MY_SERVICE_TOKEN", "DATABASE_URL", "github_token", "ANTHROPIC_UNKNOWN_SECRET", "CODEX_GITHUB_TOKEN", "OPENAI_PRIVATE_KEY", "OPENAI_GH_TOKEN", "HF_SECRET", "CLAUDE_CODE_OAUTH_TOKEN", "claude_code_oauth_token"])
    assert.notEqual(forwardBlockReason(n), null, n);
  for (const n of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "MY_KEY", "HTTPS_PROXY"])
    assert.equal(forwardBlockReason(n), null, n);
});
