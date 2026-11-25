// 관측 CLI 안내(ORB-144) - 공식 https 설치 문서·로그인 명령 표, 찾기만 하는 판정(실행·--version 없음), 구조화 코드로만 로그인 필요.
import assert from "node:assert/strict";
import { copyFileSync, linkSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { CLI_GUIDE, CLI_TEXT, CliProblemError, cliGuides, cliStatus, findCli, loginFailed, moduleMissing, OFFICIAL_DOC_HOSTS, officialDocUrl, permissionDenied, runOutcomeOf, tagRun, ssoExpired } from "../../src/observe/cli-guide.ts";
import { TemplateReadError } from "../../src/observe/transport.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { withoutPath } from "../helpers/env.ts";

after(cleanupAll);
const win = process.platform === "win32";
/** 실행되지 않는 가짜 CLI 파일 - 판정이 파일을 찾기만 하는지 보는 용도(실제 aws 등은 건드리지 않는다). */
function fakeCli(dir: string, name: string): string {
  const p = join(dir, name + (win ? ".exe" : ""));
  try { linkSync(process.execPath, p); } catch { copyFileSync(process.execPath, p); }
  return p;
}

test("표: aws·az·gcloud 설치 문서는 모두 https 공식 호스트이고 로그인 명령은 정해진 3종(aws 는 프로필이면 --profile)", () => {
  assert.deepEqual(Object.keys(CLI_GUIDE).sort(), ["aws", "az", "gcloud"]);
  for (const [cli, g] of Object.entries(CLI_GUIDE)) {
    const u = new URL(g.installUrl);
    assert.equal(u.protocol, "https:", cli);
    assert.ok((OFFICIAL_DOC_HOSTS as readonly string[]).includes(u.hostname), `${cli}: ${u.hostname}`);
    assert.ok(officialDocUrl(g.installUrl), cli);
  }
  assert.equal(CLI_GUIDE.aws.login(), "aws login");
  assert.equal(CLI_GUIDE.aws.login("prod-read"), "aws login --profile prod-read");
  assert.equal(CLI_GUIDE.aws.ssoLogin!("prod-read"), "aws sso login --profile prod-read");
  assert.equal(CLI_GUIDE.az.login(), "az login");
  assert.equal(CLI_GUIDE.gcloud.login(), "gcloud auth login");
  assert.deepEqual(cliGuides(), {
    // SSO(IAM Identity Center) 세션 갱신 명령도 API 값으로 준다(Codex 델타10).
    aws: { installUrl: CLI_GUIDE.aws.installUrl, loginCommand: "aws login", ssoLoginCommand: "aws sso login" },
    az: { installUrl: CLI_GUIDE.az.installUrl, loginCommand: "az login" },
    gcloud: { installUrl: CLI_GUIDE.gcloud.installUrl, loginCommand: "gcloud auth login" },
  });
});

test("reject: http·다른 호스트·사용자 정보·포트가 붙은 주소는 허용 목록 검사가 거절한다", () => {
  for (const bad of ["http://docs.aws.amazon.com/cli/", "https://docs.aws.amazon.com.evil.test/cli/", "https://evil.test/install",
    "https://user@learn.microsoft.com/cli/azure/", "https://cloud.google.com:8443/sdk/", "javascript:alert(1)", "not a url"]) {
    assert.equal(officialDocUrl(bad), false, bad);
  }
});

test("PATH 가 빈 env 에서 aws·az·gcloud(템플릿 있음)는 missing, 설치 링크와 로그인 명령이 같이 온다", () => {
  const empty = withoutPath({});
  const aws = cliStatus({ cli: "aws", program: null, profile: null, auth: "default", lastProblem: null }, empty)!;
  assert.equal(aws.state, "missing"); assert.equal(aws.path, null);
  assert.equal(aws.installUrl, CLI_GUIDE.aws.installUrl); assert.equal(aws.loginCommand, "aws login"); assert.equal(aws.loginNeeded, false);
  assert.match(aws.message, /찾지 못했어요/);
  const dir = tmp("orbit-cli-guide-");
  const az = cliStatus({ cli: "az", program: { exe: join(dir, win ? "python.exe" : "python"), prefix: ["-I", join(dir, "az.py")] }, profile: null, auth: "default", lastProblem: null }, empty)!;
  assert.equal(az.state, "missing"); assert.equal(az.loginCommand, "az login");
  const profile = cliStatus({ cli: "aws", program: null, profile: "ops", auth: "profile", lastProblem: null }, empty)!;
  assert.equal(profile.loginCommand, "aws login --profile ops");
});

test("절대 경로 실행 파일이 있으면 found(경로만, 실행 안 함), PATH 의 aws 도 found", () => {
  const dir = tmp("orbit-cli-guide-");
  const exe = fakeCli(dir, "aws");
  assert.equal(findCli({ exe, prefix: [] }, withoutPath({})), exe);
  const viaPath = cliStatus({ cli: "aws", program: null, profile: null, auth: "default", lastProblem: null }, { PATH: dir })!;
  assert.equal(viaPath.state, "found"); assert.equal(viaPath.path, exe); assert.match(viaPath.message, /실행해 보지는 않았어요/);
});

test("reject: Windows .cmd 절대 경로·없는 python 진입 파일은 missing", () => {
  const dir = tmp("orbit-cli-guide-");
  const cmd = join(dir, "az.cmd");
  writeFileSync(cmd, "@echo off\r\n");
  if (win) assert.equal(findCli({ exe: cmd, prefix: [] }, withoutPath({})), null, ".cmd 는 셸이 해석하므로 찾은 것으로 치지 않는다");
  const python = fakeCli(dir, "python");
  assert.equal(findCli({ exe: python, prefix: ["-I", join(dir, "missing", "gcloud.py")] }, withoutPath({})), null);
  mkdirSync(join(dir, "lib"));
  assert.equal(findCli({ exe: python, prefix: ["-I", join(dir, "lib")] }, withoutPath({})), null, "폴더는 진입 파일이 아니다");
  writeFileSync(join(dir, "lib", "gcloud.py"), "");
  assert.equal(findCli({ exe: python, prefix: ["-I", join(dir, "lib", "gcloud.py")] }, withoutPath({})), python);
  const st = cliStatus({ cli: "gcloud", program: { exe: python, prefix: ["-I", join(dir, "missing.py")] }, profile: null, auth: "default", lastProblem: null }, withoutPath({}))!;
  assert.equal(st.state, "missing");
});

test("템플릿 없는 Windows az·gcloud 는 거짓 '없음' 대신 unknown(.cmd 래퍼라 맨 이름으로는 못 찾음), aws 는 missing", () => {
  for (const cli of ["az", "gcloud"]) {
    const st = cliStatus({ cli, program: null, profile: null, auth: "default", lastProblem: null }, withoutPath({}))!;
    assert.equal(st.state, win ? "unknown" : "missing", cli);
    if (win) assert.equal(st.message, CLI_TEXT.unknown);
  }
});

test("로그인 필요는 구조화 코드 login 에서만 - 코드가 없거나 cli-missing 이면 아님", () => {
  const dir = tmp("orbit-cli-guide-"); fakeCli(dir, "aws");
  const of = (lastProblem: "login" | "cli-missing" | null) => cliStatus({ cli: "aws", program: null, profile: "ops", auth: "profile", lastProblem }, { PATH: dir })!;
  assert.equal(of("login").loginNeeded, true); assert.equal(of("login").loginCommand, "aws login --profile ops");
  assert.match(of("login").message, /로그인 실패/);
  assert.equal(of(null).loginNeeded, false); assert.equal(of("cli-missing").loginNeeded, false);
});

test("reject: keys 방식의 자격 실패는 로그인 명령이 아니라 시크릿 저장소 키 확인 문구(로그인 명령 null)", () => {
  const dir = tmp("orbit-cli-guide-"); fakeCli(dir, "aws");
  const st = cliStatus({ cli: "aws", program: null, profile: null, auth: "keys", lastProblem: "keys" }, { PATH: dir })!;
  assert.equal(st.loginNeeded, false); assert.equal(st.loginCommand, null); assert.equal(st.keysRejected, true); assert.equal(st.message, CLI_TEXT.keys);
  // A login code never turns into key guidance or a login command for a keys source.
  const stale = cliStatus({ cli: "aws", program: null, profile: null, auth: "keys", lastProblem: "login" }, { PATH: dir })!;
  assert.equal(stale.loginNeeded, false); assert.equal(stale.loginCommand, null); assert.equal(stale.keysRejected, false);
});

test("reject: ncloud·nhncloud·ssh 등 안내 밖의 CLI 는 null(표시 안 함)", () => {
  for (const cli of ["ncloud", "nhncloud", "ssh", "constructor", ""]) {
    assert.equal(cliStatus({ cli, program: null, profile: null, auth: "default", lastProblem: null }, withoutPath({})), null, cli);
  }
});

test("loginFailed 는 ORB-143 의 고정 서명만 보고, CliProblemError 는 늘 HOLD", () => {
  for (const s of ["An error occurred (ExpiredToken)", "Unable to locate credentials", "Please run az login", "AADSTS700082", "gcloud auth login required", "invalid_grant", "credential has expired"]) assert.equal(loginFailed(s), true, s);
  // aws login (CLI 2.32+) session expiry - botocore LoginRefreshRequired (Codex delta4).
  assert.equal(loginFailed("Your session has expired or credentials have changed. Please reauthenticate using 'aws login'."), true);
  // AWS SSO token expiry (botocore tokens.py) and SSO session expiry (Codex delta8).
  assert.equal(loginFailed("Error when retrieving token from sso: Token has expired and refresh failed"), true);
  assert.equal(loginFailed("The SSO session associated with this profile has expired or is otherwise invalid. To refresh this SSO session run aws sso login with the corresponding profile."), true);
  for (const s of ["", "Connection timed out", "ResourceNotFoundException"]) assert.equal(loginFailed(s), false, s);
  const e = new CliProblemError("cli-missing", CLI_TEXT.missing("aws"));
  assert.equal(e.code, "HOLD"); assert.equal(e.problem, "cli-missing"); assert.match(e.message, /aws CLI 필요/);
  assert.match(CLI_TEXT.login(), /^CLI 로그인이 없거나 만료됐어요 - CLI 에서 다시 로그인하세요$/);
});
test("reject: AccessDenied is a permission problem, not a login problem (Codex r2)", () => {
  for (const e of ["An error occurred (AccessDeniedException) when calling the FilterLogEvents operation", "User: x is not authorized to perform: logs:FilterLogEvents", "(AuthorizationFailed) The client does not have authorization", "PERMISSION_DENIED: Permission denied for logging.logEntries.list"]) {
    assert.equal(permissionDenied(e), true, e); assert.equal(loginFailed(e), false, e);
  }
  for (const e of ["ExpiredToken", "Unable to locate credentials", "Please run az login"]) assert.equal(permissionDenied(e), false, e);
});
test("reject: python -m entry is unknown until a run proves it - never a false found (Codex delta)", () => {
  const dir = tmp("orbit-cli-guide-"); const py = fakeCli(dir, "python");
  const program = { exe: py, prefix: ["-I", "-m", "azure.cli"] };
  const before = cliStatus({ cli: "az", program, profile: null, auth: "default", lastProblem: null }, { PATH: dir })!;
  assert.equal(before.state, "unknown"); assert.equal(before.message, CLI_TEXT.module);
  assert.equal(cliStatus({ cli: "az", program, profile: null, auth: "default", lastProblem: null, programMissing: true }, { PATH: dir })!.state, "missing");
  assert.equal(cliStatus({ cli: "az", program, profile: null, auth: "default", lastProblem: null, programRan: true }, { PATH: dir })!.state, "found");
  assert.equal(moduleMissing("ModuleNotFoundError: No module named 'azure'"), true); assert.equal(moduleMissing("ExpiredToken"), false);
});
test("reject: a login failure is never hidden by an unknown module entry, and a stale missing record never beats a found file (Codex delta)", () => {
  const dir = tmp("orbit-cli-guide-"); const py = fakeCli(dir, "python"); const aws = fakeCli(dir, "aws");
  const program = { exe: py, prefix: ["-I", "-m", "azure.cli"] };
  const unknownLogin = cliStatus({ cli: "az", program, profile: null, auth: "default", lastProblem: "login" }, { PATH: dir })!;
  assert.equal(unknownLogin.state, "unknown"); assert.equal(unknownLogin.loginNeeded, true); assert.equal(unknownLogin.loginCommand, "az login"); assert.match(unknownLogin.message, /로그인 실패/);
  assert.equal(cliStatus({ cli: "az", program, profile: null, auth: "default", lastProblem: "login", programRan: true }, { PATH: dir })!.state, "found");
  const stale = cliStatus({ cli: "aws", program: { exe: aws, prefix: [] }, profile: null, auth: "default", lastProblem: "cli-missing", programMissing: true }, { PATH: dir })!;
  assert.equal(stale.state, "found"); assert.equal(stale.path, aws);
});
test("ORB-144 실행 결과: 실행 전에 멈춘 실패·시작 실패·원인 모를 실패는 근거가 아니고(null), 인증 뒤 실패는 ran (Codex 델타4·5·6)", () => {
  assert.equal(runOutcomeOf(new OrbitError("HOLD", "ESTOP")), null);
  assert.equal(runOutcomeOf(new TemplateReadError("credentials", "시크릿 저장소에 필요한 인증이 없어요")), null);
  assert.equal(runOutcomeOf(new CliProblemError("cli-missing", "x")), "missing");
  assert.equal(runOutcomeOf(new CliProblemError("permission", "x")), "permission");
  assert.equal(runOutcomeOf(new TemplateReadError("credentials", "x", "login")), "login");
  assert.equal(runOutcomeOf(new TemplateReadError("parse", "x")), "ran");
  assert.equal(runOutcomeOf(new TemplateReadError("response", "CLI 실행을 시작하지 못했어요")), null, "a found file that did not launch");
  assert.equal(runOutcomeOf(new TemplateReadError("response", "종료 코드 1")), null, "started, unknown cause");
  assert.equal(runOutcomeOf(tagRun(new TemplateReadError("parse", "ESTOP"), "login")), "login", "a tag beats the parse step");
  assert.equal(runOutcomeOf(tagRun(new OrbitError("HOLD", "x"), "ran")), "ran");
  assert.equal(runOutcomeOf(tagRun(tagRun(new OrbitError("HOLD", "ESTOP"), "login"), "ran")), "login", "the first tag (what the run revealed) wins");
});
test("reject: AWS SSO 세션·토큰 만료는 aws login 이 아니라 aws sso login(같은 프로필)을 안내한다 (Codex 델타10)", () => {
  for (const e of ["The SSO session associated with this profile has expired or is otherwise invalid. To refresh this SSO session run aws sso login with the corresponding profile.", "Error when retrieving token from sso: Token has expired and refresh failed", "Error loading SSO Token: Token for https://example.awsapps.com/start does not exist"]) {
    assert.equal(ssoExpired(e), true, e); assert.equal(loginFailed(e), true, e);
  }
  // An Azure refresh-token expiry or an ordinary AWS expiry is not SSO.
  for (const e of ["AADSTS700082: The refresh token has expired due to inactivity", "An error occurred (ExpiredToken) when calling the FilterLogEvents operation", "Your session has expired or credentials have changed. Please reauthenticate using 'aws login'."]) assert.equal(ssoExpired(e), false, e);
  const dir = tmp("orbit-cli-guide-"); fakeCli(dir, "aws");
  const sso = cliStatus({ cli: "aws", program: null, profile: "ops", auth: "profile", lastProblem: "sso" }, { PATH: dir })!;
  assert.equal(sso.loginNeeded, true); assert.equal(sso.loginCommand, "aws sso login --profile ops"); assert.match(sso.message, /SSO/);
  assert.equal(cliStatus({ cli: "aws", program: null, profile: null, auth: "default", lastProblem: "sso" }, { PATH: dir })!.loginCommand, "aws sso login");
  // A keys source never gets a login command, SSO or not.
  assert.equal(cliStatus({ cli: "aws", program: null, profile: null, auth: "keys", lastProblem: "sso" }, { PATH: dir })!.loginCommand, null);
  assert.equal(cliGuides().aws.ssoLoginCommand, "aws sso login");
});
