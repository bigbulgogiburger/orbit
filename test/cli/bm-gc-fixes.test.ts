// 리뷰 2차 고침 레인 GC(CLI·README·UAT 도구) - C-1~C-6 을 고정한다. 데몬을 띄우지 않고, 링크는 가짜 토큰만 쓴다.
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test, { after } from "node:test";
import { repoAddCommand } from "../../src/cli/common.ts";
import { daemonLoginText, daemonUpText } from "../../src/cli/daemon.ts";
import { type DoctorReport, doctorReport, doctorText } from "../../src/cli/doctor.ts";
import { main } from "../../src/cli/main.ts";
import { createLocation } from "../../src/exec/index.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(() => {
  cleanup();
  cleanupAll();
});

async function run(args: string[]) {
  let out = ""; let err = "";
  const code = await main(args, { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd: process.cwd(), env: {} });
  return { code, out, err };
}

// ── C-1: daemon.sh 의 가리기는 출력 문구가 아니라 링크 모양으로 - 새 up·open 출력에 걸어 토큰이 남지 않는지 본다.
function sedBinary(): string | null {
  const candidates = ["sed", ...(process.platform === "win32" ? ["C:\\Program Files\\Git\\usr\\bin\\sed.exe"] : [])];
  for (const c of candidates) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8" });
    if (r.error === undefined) return c;
    if (c !== "sed" && existsSync(c)) return c;
  }
  return null;
}

test("C-1 daemon.sh 의 sed 가 up·open 출력과 데몬 로그 줄의 로그인 링크를 모양으로 가려요(문구에 기대지 않아요)", (t) => {
  const script = readFileSync(new URL("../../e2e/uat/tools/daemon.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const expr = /\| sed -E '([^']*)'/.exec(script)?.[1];
  assert.ok(expr !== undefined, "daemon.sh 에서 up 출력을 거르는 sed 식을 찾지 못했어요");
  assert.doesNotMatch(expr, /로그인 링크/, "가리기가 출력 문구에 기대면 문구가 바뀔 때 링크가 샌다");
  const sed = sedBinary();
  if (sed === null) { t.skip("이 PC 에서 sed 를 찾지 못했어요 - 식만 고정했어요"); return; }
  const url = "http://127.0.0.1:4747";
  const token = "FAKEtokenFAKEtoken_0123-abcd";
  const link = `${url}/login?t=${token}`;
  const outputs = [
    `${daemonUpText(url, link, "")}\n이 창에서 내리기: Ctrl+C`,
    daemonUpText(url, link, "뒤에서 돌아요", "logs/daemon.log"),
    `이미 떠 있어요: ${url}\n${daemonLoginText(link, true)}`,
    daemonLoginText(link),
    `GET /login?t=${token} 303`,
  ];
  for (const text of outputs) {
    const r: SpawnSyncReturns<string> = spawnSync(sed, ["-E", expr], { input: `${text}\n`, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(token), `토큰이 그대로 남았어요: ${text.split("\n")[0]}`);
    assert.match(r.stdout, /\/login<가림/);
    // 링크가 아닌 줄은 그대로 남는다(안내를 지우지 않는다).
    const keep = text.split("\n").filter((l) => !l.includes("/login"));
    for (const l of keep) assert.ok(r.stdout.includes(l), `링크 아닌 줄이 바뀌었어요: ${l}`);
  }
});

// ── C-2
test("C-2 README 는 전체 명령이 orbit help all 에 있다고 안내해요(--help 는 시작 안내만)", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  assert.doesNotMatch(readme, /모든 명령은 `orbit --help`/);
  assert.match(readme, /모든 명령은 `orbit help all`.*`orbit help <묶음>`/);
});

// ── C-3
test("C-3 help·--help·-h 뒤의 모르는 낱말은 0 으로 끝나고 묶음이 없다는 말과 묶음 목록을 보여요", async () => {
  const results = await Promise.all([["help", "xyz"], ["--help", "xyz"], ["-h", "xyz"]].map(run));
  for (const r of results) {
    assert.equal(r.code, 0); assert.equal(r.err, "");
    assert.equal(r.out, results[0]!.out);
  }
  const out = results[0]!.out;
  assert.match(out.split("\n")[0]!, /"xyz" 라는 명령 묶음은 없어요/);
  assert.match(out, /orbit help all/);
  const groups = /^묶음: (.*)$/m.exec(out)?.[1]?.split(" · ") ?? [];
  for (const g of ["up", "open", "doctor", "card", "check", "repo"]) assert.ok(groups.includes(g), `묶음 목록에 ${g} 가 없어요`);
  // 목록에 든 이름은 모두 실제로 묶음 도움말이 나와요.
  for (const g of groups) {
    const r = await run(["help", g]);
    assert.equal(r.code, 0, g);
    assert.doesNotMatch(r.out, /명령 묶음은 없어요/, g);
    assert.match(r.out, new RegExp(`^  orbit ${g}`, "m"), g);
  }
  for (const word of ["version", "help"]) {
    const r = await run(["help", word]);
    assert.equal(r.code, 0, word); assert.match(r.out, /명령 묶음은 없어요/);
  }
  const weird = await run(["help", "a\u001b[31mb"]);
  assert.equal(weird.code, 0); assert.doesNotMatch(weird.out, /\u001b/);
});

test("C-3 --help·-h 뒤의 묶음 이름은 help <묶음> 과 같은 결과예요", async () => {
  const want = await run(["help", "card"]);
  assert.match(want.out, /^ {2}orbit card /m);
  for (const flag of ["--help", "-h"]) {
    const r = await run([flag, "card"]);
    assert.equal(r.code, 0); assert.equal(r.err, ""); assert.equal(r.out, want.out);
  }
});

// ── C-4
test("C-4 첫 세팅 안내는 up 에서만 조건부로 붙고 open·--as 길에서는 빠져요", () => {
  const url = "http://127.0.0.1:4747";
  const link = `${url}/login?t=FAKEtokenFAKEtoken`;
  const open = daemonLoginText(link);
  assert.doesNotMatch(open, /첫 세팅/);
  assert.match(open, /orbit down/);
  for (const up of [daemonUpText(url, link, ""), daemonUpText(url, link, "뒤에서 돌아요", "logs/daemon.log"), daemonLoginText(link, true)]) {
    assert.match(up, /처음이면 화면의 첫 세팅 안내를 따라 주세요/);
    assert.doesNotMatch(up, /^화면의 첫 세팅 안내를 따라 주세요/m);
  }
});

// ── C-5
function report(): DoctorReport {
  return { version: "test", telemetry: "none", egress: [], items: [
    { section: "설정", name: "쓰기", level: "ok", detail: "설정 폴더에 쓸 수 있다" },
    { section: "설정", name: "데몬", level: "info", detail: "떠 있지 않다 - orbit up 으로 띄운다" },
  ] };
}

test("C-5 doctor 요약은 확인하지 못한 항목을 따로 세고, 있으면 '준비됐어요'라고 하지 않아요", () => {
  const ready = doctorText(report()).split("\n")[1]!;
  assert.match(ready, /^준비됐어요 - 막힌 것 0 · 확인할 것 0 · 확인 못 한 것 0$/);

  const r = report();
  r.items.push({ section: "모델", name: "Codex 저장소 신뢰", level: "info", detail: "사용자 Codex trust 항목을 확인하지 못했어요. 설정을 읽지 못했거나 크기 상한을 넘었어요. 자동으로 고치지 않아요", unknown: true });
  const before = JSON.stringify(r);
  const line = doctorText(r).split("\n")[1]!;
  assert.doesNotMatch(line, /준비됐어요/);
  assert.match(line, /막힌 것 0 · 확인할 것 0 · 확인 못 한 것 1\(Codex 저장소 신뢰\)/);
  assert.equal(JSON.stringify(r), before);

  r.items.push({ section: "실행 환경", name: "git", level: "fail", detail: "PATH 에서 찾지 못했다" });
  assert.match(doctorText(r).split("\n")[1]!, /^막힌 것이 1개.*확인할 것 0 · 확인 못 한 것 1/);
});

test("C-5 헬스 체크 전인 실행 환경은 확인 못 한 것으로 표시되고 JSON 의 기존 필드는 그대로예요", async () => {
  const home = tmp("orbit-doctor-gc-");
  const app = memApp({ home });
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.test", remoteRoot: "/srv/repo" } }, "t");
  const r = await doctorReport(app, home, { PATH: process.env.PATH ?? "" });
  const far = r.items.find((i) => i.name === "far")!;
  assert.deepEqual({ ...far, detail: undefined }, { section: "실행 환경", name: "far", level: "info", detail: undefined, unknown: true });
  assert.ok(r.items.filter((i) => i.unknown === true).every((i) => i.level === "info"), "확인 못 한 표지는 info 항목에만 붙어요");
  const line = doctorText(r).split("\n")[1]!;
  assert.doesNotMatch(line, /준비됐어요/);
  assert.match(line, /확인 못 한 것 \d+\([^)]*far/);
});

// ── C-6
test("C-6 Windows 승인 안내는 세 셸에서 같게 읽히는 경로면 큰따옴표 꼴, 아니면 PowerShell 기준이라고 밝혀요", () => {
  for (const path of ["C:\\Users\\me\\repo", "D:\\내 문서\\회사 일\\api-back (1)", "C:\\a_b\\c-d\\e.f"]) {
    assert.equal(repoAddCommand(path, "win32"), `orbit repo add "${path}"`, path);
  }
  const unsafe = [
    "C:\\a'b", "C:\\a\"b", "C:\\a$b", "C:\\a`b", "C:\\a%PATH%b", "C:\\a!b", "C:\\a^b", "C:\\a&b", "C:\\a;b", "C:\\a=b",
    "C:\\a\u201cb", "C:\\a\u2019b", "C:\\a\nb",
    "\\\\server\\share\\repo", "C:\\a\\\\b", "C:\\", "C:\\repo\\",
    "/repo/x", "repo", "C:repo", "C:\\a:b",
  ];
  for (const path of unsafe) {
    const cmd = repoAddCommand(path, "win32");
    assert.ok(cmd.startsWith("PowerShell에서 orbit repo add '"), path);
    assert.equal(cmd, `PowerShell에서 orbit repo add '${path.replaceAll("'", "''")}'`, path);
  }
  assert.equal(repoAddCommand("/repo/it's", "linux"), "orbit repo add '/repo/it'\\''s'");
  assert.equal(repoAddCommand("/repo/x", "darwin"), "orbit repo add '/repo/x'");
});
