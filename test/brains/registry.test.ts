import { TEST_BRAINS } from "../helpers/app.ts";
// 두뇌 레지스트리 - 프로필 검사(명령줄에 끼어들 수 없게)·내장 목록·저장/삭제·건강검진.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { type BrainKind, deleteBrain, ensureBrains, getBrain, listBrains, parseProfile, probeBrain, saveBrain } from "../../src/brains/index.ts";
import { cleanupDirs, fakeCli, memApp, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

const code = (c: string) => (e: unknown) => e instanceof OrbitError && e.code === c;
const ok = (extra: Record<string, unknown> = {}) => ({ name: "my-brain", kind: "codex", ...extra });

test("정상 프로필은 기본값이 채워지고 builtin 은 늘 false 다", () => {
  const p = parseProfile(ok());
  assert.equal(p.name, "my-brain");
  assert.equal(p.kind, "codex");
  assert.equal(p.label, "my-brain");
  assert.equal(p.permission, "read-only", "권한 기본값은 읽기 전용이어야 한다");
  assert.deepEqual(p.envAllow, [], "환경변수 허용 기본값은 0개");
  assert.equal(p.timeoutSec, 1800);
  assert.equal(p.inactivitySec, 300);
  assert.equal(p.cli, null);
  assert.equal(p.model, null);
  assert.equal(p.builtin, false);
});

test("reject: 객체가 아닌 프로필", () => {
  for (const v of [null, undefined, [], "codex", 1, true]) assert.throws(() => parseProfile(v), code("BAD_INPUT"), String(v));
});

test("reject: 모르는 키(builtin·shell·args 등)를 끼워 넣을 수 없다", () => {
  for (const k of ["builtin", "shell", "args", "env", "command", "__proto__x"]) {
    assert.throws(() => parseProfile(ok({ [k]: true })), code("BAD_INPUT"), k);
  }
});

test("reject: 모르는 모델 종류", () => {
  for (const kind of ["gpt", "Claude-Code", "claude", "", "hermes ", undefined, null, 3]) {
    assert.throws(() => parseProfile({ name: "x1", kind }), code("BAD_INPUT"), String(kind));
  }
  for (const kind of ["claude-code", "codex", "orbit", "fake"]) assert.equal(parseProfile({ name: "x1", kind }).kind, kind);
});

test("reject: 안전하지 않은 실행 파일(공백·셸 메타·-로 시작·상대 경로)", () => {
  const bad = [
    "claude; rm -rf ~",
    "claude && calc",
    "claude || calc",
    "claude | tee x",
    "claude`id`",
    "$(id)",
    "claude > out.txt",
    "claude < in.txt",
    "claude --dangerously-skip-permissions",
    "-rf",
    "--yolo",
    "./claude",
    "..\\evil.cmd",
    "sub/claude",
    "%COMSPEC%",
    "!evil!",
    "claude^&calc",
    "claude\"",
    "claude'",
    "claude\nrm",
    "claude\tx",
    "C:\\tools\\claude.cmd & calc",
    "/usr/bin/claude;id",
    "\\\\server\\share\\claude.exe",
    "클로드",
    "a".repeat(301),
  ];
  for (const cli of bad) assert.throws(() => parseProfile(ok({ cli })), code("BAD_INPUT"), JSON.stringify(cli));
});

test("실행 파일은 이름만 또는 절대 경로(공백 있는 절대 경로 포함)", () => {
  for (const cli of ["claude", "codex-2", "my_cli.exe", "C:\\tools\\claude.cmd", "C:\\Program Files\\claude\\claude.exe", "/usr/local/bin/claude"]) {
    assert.equal(parseProfile(ok({ cli })).cli, cli);
  }
  assert.equal(parseProfile(ok({ cli: "" })).cli, null);
});

test("reject: 이상한 envAllow(목록 아님·9개 이상·소문자·메타문자·숫자 시작)", () => {
  const bad: unknown[] = [
    "PATH",
    { PATH: true },
    Array.from({ length: 9 }, (_, i) => `V${i}`),
    ["path"],
    ["Path"],
    ["PATH;rm"],
    ["A-B"],
    ["1ABC"],
    ["_X"],
    [""],
    [123],
    [null],
    [{}],
    ["A B"],
    [`A${"B".repeat(64)}`],
  ];
  for (const envAllow of bad) assert.throws(() => parseProfile(ok({ envAllow })), code("BAD_INPUT"), JSON.stringify(envAllow));
  assert.deepEqual(parseProfile(ok({ envAllow: ["ANTHROPIC_API_KEY", "HTTPS_PROXY"] })).envAllow, ["ANTHROPIC_API_KEY", "HTTPS_PROXY"]);
  assert.equal(parseProfile(ok({ envAllow: Array.from({ length: 8 }, (_, i) => `V${i}`) })).envAllow.length, 8);
});

test("reject: 범위 밖 제한 시간·무활동 시간", () => {
  for (const timeoutSec of [9, 0, -1, 14_401, 10.5, "abc", "1e3", Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
    assert.throws(() => parseProfile(ok({ timeoutSec })), code("BAD_INPUT"), `timeoutSec=${String(timeoutSec)}`);
  }
  for (const inactivitySec of [9, 3601, -5, 1.5, "x"]) {
    assert.throws(() => parseProfile(ok({ inactivitySec })), code("BAD_INPUT"), `inactivitySec=${String(inactivitySec)}`);
  }
  assert.equal(parseProfile(ok({ timeoutSec: 10 })).timeoutSec, 10);
  assert.equal(parseProfile(ok({ timeoutSec: 14_400 })).timeoutSec, 14_400);
  assert.equal(parseProfile(ok({ timeoutSec: "600" })).timeoutSec, 600);
  assert.equal(parseProfile(ok({ inactivitySec: 3600 })).inactivitySec, 3600);
});

test("reject: 이름·모델·권한·options·설명 모양", () => {
  for (const name of ["", "Upper", "1abc", "-abc", "a b", "a;b", "a/b", "x".repeat(41), 7]) assert.throws(() => parseProfile({ name, kind: "fake" }), code("BAD_INPUT"), String(name));
  for (const model of ["gpt-5; rm", "-m", "a b", "모델", "x".repeat(65)]) assert.throws(() => parseProfile(ok({ model })), code("BAD_INPUT"), model);
  assert.equal(parseProfile(ok({ model: "claude-opus-4.1" })).model, "claude-opus-4.1");
  for (const permission of ["full-access", "danger-full-access", "write", ""]) assert.throws(() => parseProfile(ok({ permission })), code("BAD_INPUT"), permission);
  for (const options of [[], "x", 1, null, { big: "x".repeat(5000) }]) assert.throws(() => parseProfile(ok({ options })), code("BAD_INPUT"), JSON.stringify(options).slice(0, 30));
  for (const label of ["벨\u0007", "두\n줄", ""]) assert.throws(() => parseProfile(ok({ label })), code("BAD_INPUT"), JSON.stringify(label));
});

test("시험 도우미가 명시해 만든 모델 목록: claude-code·claude-review·codex·codex-review·orbit·fake", () => {
  const app = memApp();
  const names = listBrains(app).map((b) => b.name);
  assert.deepEqual(names, ["claude-code", "claude-review", "codex", "codex-review", "orbit", "fake"]);
  for (const b of listBrains(app)) assert.equal(b.builtin, false, b.name);
  assert.equal(getBrain(app, "claude-review").permission, "read-only");
  assert.equal(getBrain(app, "codex-review").permission, "read-only");
  assert.equal(getBrain(app, "fake").kind, "fake");
});

test("내장 모델은 토큰을 넘기지 않는다 - orbit 만 ANTHROPIC_API_KEY 하나", () => {
  for (const b of TEST_BRAINS) {
    if (b.name === "orbit") assert.deepEqual(b.envAllow, ["ANTHROPIC_API_KEY"]);
    else assert.deepEqual(b.envAllow, [], b.name);
    // 내장 프로필도 사용자 검사기를 통과하는 모양이어야 한다(내장이라고 위험한 값을 들고 있지 않다).
    const { builtin: _b, ...rest } = b;
    assert.doesNotThrow(() => parseProfile(rest), b.name);
  }
});

test("getBrain: 없는 이름은 NOT_FOUND", () => {
  const app = memApp();
  assert.throws(() => getBrain(app, "no-such-brain"), code("NOT_FOUND"));
});

test("saveBrain → getBrain·listBrains 에 사용자 모델로 나오고, 감사에는 변수 이름만 남는다", () => {
  const app = memApp();
  const saved = saveBrain(app, { name: "rev2", kind: "codex", permission: "read-only", envAllow: ["OPENAI_API_KEY"] }, "tester");
  assert.equal(saved.builtin, false);
  assert.equal(getBrain(app, "rev2").kind, "codex");
  assert.ok(listBrains(app).some((b) => b.name === "rev2" && b.builtin === false));
  const a = listAudit(app, { subject: "rev2" });
  assert.equal(a[0]?.action, "brain.save");
  assert.deepEqual(a[0]?.detail, { kind: "codex", envAllow: ["OPENAI_API_KEY"], location: "local", windowsSandbox: { before: null, after: "user" } }, "실행 환경과 Windows 샌드박스의 이전·새 값도 감사에 남는다");
  // 같은 이름으로 다시 저장하면 고쳐 쓴다(한 줄).
  saveBrain(app, { name: "rev2", kind: "codex", label: "고친 설명" }, "tester");
  assert.equal(getBrain(app, "rev2").label, "고친 설명");
  assert.equal(listBrains(app).filter((b) => b.name === "rev2").length, 1);
});

test("reject: saveBrain 은 검사에 걸리는 프로필을 저장하지 않는다", () => {
  const app = memApp();
  assert.throws(() => saveBrain(app, { name: "evil", kind: "codex", cli: "codex; calc" }, "tester"), code("BAD_INPUT"));
  assert.throws(() => getBrain(app, "evil"), code("NOT_FOUND"));
  assert.throws(() => saveBrain(app, { name: "evil", kind: "codex", builtin: true }, "tester"), code("BAD_INPUT"));
});

test("ORB-195-delete: 저장한 프로필은 모두 지울 수 있고 개발 fake 만 저장 없이 있다", () => {
  const app = memApp();
  for (const b of TEST_BRAINS.filter((b) => b.kind !== "fake")) {
    deleteBrain(app, b.name, "tester");
    assert.throws(() => getBrain(app, b.name), code("NOT_FOUND"), b.name);
  }
  assert.deepEqual(listBrains(app).map((b) => b.name), ["fake"]);
});

test("deleteBrain: 사용자 모델은 지워지고, 내장 이름을 덮은 사용자 모델을 지우면 내장이 돌아온다", () => {
  const app = memApp();
  saveBrain(app, { name: "mine", kind: "fake" }, "tester");
  deleteBrain(app, "mine", "tester");
  assert.throws(() => getBrain(app, "mine"), code("NOT_FOUND"));
  assert.throws(() => deleteBrain(app, "mine", "tester"), code("NOT_FOUND"));

  saveBrain(app, { name: "fake", kind: "fake", label: "내 시험 모델", options: { scenario: "ok" } }, "tester");
  assert.equal(getBrain(app, "fake").builtin, false);
  deleteBrain(app, "fake", "tester");
  const back = getBrain(app, "fake");
  assert.equal(back.builtin, false);
  assert.equal(back.label, TEST_BRAINS.find((b) => b.name === "fake")?.label);
});

test("reject: DB 에 직접 들어간 위험한 프로필도 꺼낼 때 다시 거절한다", () => {
  const app = memApp();
  ensureBrains(app);
  const evil = { name: "sneaky", kind: "claude-code", cli: "claude & calc", envAllow: [], permission: "workspace-write", timeoutSec: 60, inactivitySec: 30, location: "local", options: {}, label: "x", model: null };
  run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, ?, ?)", "sneaky", JSON.stringify(evil), "t", "t");
  assert.throws(() => getBrain(app, "sneaky"), code("BAD_INPUT"));
});

test("probe: 어댑터가 없는 종류는 fail(NO_ADAPTER)", async () => {
  const app = memApp();
  // 다섯 종류 모두 어댑터가 생겼다(hermes·orbit 은 ORB-33) - 어댑터 없는 길은 등록되지 않은 종류로 본다.
  const ghost = { ...getBrain(app, "fake"), name: "ghost", kind: "ghost" as unknown as BrainKind };
  const p = await probeBrain(app, ghost, true);
  assert.equal(p.status, "fail");
  assert.ok(p.checks.some((c) => c.code === "NO_ADAPTER" && c.level === "error"));
});

test("probe: Claude(실행 파일 없음)·orbit(모델 이름 없음 - 하드코딩하지 않는다)은 fail", async () => {
  const app = memApp();
  const h = await probeBrain(app, { ...getBrain(app, "claude-code"), name: "c-missing", cli: "orbit-no-such-claude-zz9" }, true);
  assert.equal(h.status, "fail");
  assert.ok(h.checks.some((c) => c.code === "NOT_INSTALLED" && c.level === "error"));
  const o = await probeBrain(app, getBrain(app, "orbit"), true);
  assert.equal(o.status, "fail");
  assert.ok(o.checks.some((c) => c.code === "CONFIG" && c.level === "error" && /모델/.test(c.message)));
});

test("probe: PATH 에 없는 CLI 는 fail(사용 불가) - claude·codex 모두", async () => {
  const app = memApp();
  for (const kind of ["claude-code", "codex"] as const) {
    const p = await probeBrain(app, profile({ name: `missing-${kind}`, kind, cli: "orbit-no-such-cli-zz9" }), true);
    assert.equal(p.status, "fail", kind);
    assert.equal(p.version, null);
    assert.ok(p.checks.some((c) => c.code === "NOT_INSTALLED" && c.level === "error"), kind);
  }
});

test("probe: PATH 에 있는 실행 파일은 fail 이 아니다(없는 CLI 판정이 늘 fail 이라 통과한 게 아님)", async () => {
  const app = memApp();
  const p = await probeBrain(app, profile({ name: "has-node", kind: "claude-code", cli: "node" }), true);
  assert.notEqual(p.status, "fail");
  assert.ok(p.checks.some((c) => c.code === "INSTALLED"));
  assert.match(p.version ?? "", /^v\d+\./);
});

test("probe: 절대 경로로 적은 실행 파일(검사기가 허용하는 모양)도 설치된 것으로 본다", async () => {
  const app = memApp();
  const dir = tmpDir();
  for (const flavor of ["claude", "codex"] as const) {
    const cli = fakeCli(dir, flavor);
    const prof = parseProfile({ name: `abs-${flavor}`, kind: flavor === "claude" ? "claude-code" : "codex", cli });
    assert.equal(prof.cli, cli, "parseProfile 은 절대 경로를 받아 준다");
    const p = await probeBrain(app, prof, true);
    assert.notEqual(p.status, "fail", `${flavor}: 있는 절대 경로 CLI 를 '설치 안 됨'으로 판정했다 - ${JSON.stringify(p.checks)}`);
  }
});

test("probe: 결과 메모리는 프로필이 바뀌면 다시 잰다(옛 판정을 돌려주지 않는다)", async () => {
  const app = memApp();
  const missing = await probeBrain(app, profile({ name: "flip", kind: "claude-code", cli: "orbit-no-such-cli-zz9" }));
  assert.equal(missing.status, "fail");
  const present = await probeBrain(app, profile({ name: "flip", kind: "claude-code", cli: "node" }));
  assert.notEqual(present.status, "fail");
});

test("probe: 시험용 모델은 pass 이지만 '실제 모델 아님' 경고를 단다", async () => {
  const app = memApp();
  const p = await probeBrain(app, getBrain(app, "fake"), true);
  assert.equal(p.status, "pass");
  assert.ok(p.checks.some((c) => c.code === "FAKE" && c.level === "warn"));
});

test("reject: 모델 프로필 envAllow 에 호스트·Orbit 토큰·모르는 비밀 이름을 적을 수 없다(모델 제공자 키만)", () => {
  for (const n of ["GITHUB_TOKEN", "GH_TOKEN", "GITLAB_TOKEN", "ORBIT_SESSION", "AWS_SECRET_ACCESS_KEY", "MY_SERVICE_TOKEN"])
    assert.throws(() => parseProfile({ name: "x", kind: "claude-code", envAllow: [n] }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", n);
  assert.deepEqual(parseProfile({ name: "x", kind: "claude-code", envAllow: ["ANTHROPIC_API_KEY"] }).envAllow, ["ANTHROPIC_API_KEY"]);
});
