import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runCheck } from "../../src/runner/check.ts";
import { git } from "../../src/runner/git.ts";
import { parsePolicy } from "../../src/runner/policy.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { CONTRACT_CHECK_EXAMPLE, CONTRACT_CHECK_STEPS } from "../../ui/src/lib/check-help.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);

// 설치 없는 대역. 실행한 worktree 밖에 쓰지 않고, 기준의 git 객체와 현재 파일만 읽는다.
const compare = `
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const [base, head] = process.argv.slice(2);
const before = JSON.parse(execFileSync("git", ["show", base], { encoding: "utf8" }));
const after = JSON.parse(readFileSync(head, "utf8"));
process.exit(Object.keys(before.paths).some((path) => !Object.hasOwn(after.paths, path)) ? 1 : 0);
`;
const command = { name: "contract", report: "none" as const, run: "node contract-diff.mjs main:openapi.json openapi.json" };
const spec = (...paths: string[]) => JSON.stringify({ openapi: "3.0.3", info: { title: "Fixture", version: "1" }, paths: Object.fromEntries(paths.map((p) => [p, {}])) });

test("계약 예시의 명령 필드는 실제 러너에 넣는 종료 코드 명령과 같다", () => {
  const example = JSON.parse(CONTRACT_CHECK_EXAMPLE);
  assert.deepEqual({ ...example, run: command.run }, command);
  assert.match(example.run, /\b(?:main|<기준 branch>):/);
});

test("계약 검사 예시는 oasdiff의 외부 스펙 참조를 꺼요", () => {
  const { run } = JSON.parse(CONTRACT_CHECK_EXAMPLE);
  assert.match(run, /(?:^| )--allow-external-refs=false(?: |$)/);
});

test("oasdiff git 기준 스펙에는 수정 버전 조건 문장을 보여 준다", () => {
  assert.ok(CONTRACT_CHECK_STEPS.includes("이 옵션은 oasdiff 1.18.1 이상에서 git 기준 스펙에도 적용돼요."));
});

test("계약 검사 예시는 저장소 밖의 빈 oasdiff 설정 파일로 고정한다", () => {
  const { run } = JSON.parse(CONTRACT_CHECK_EXAMPLE);
  const config = '--config "/absolute/path/to/trusted-oasdiff.yaml"';
  const help = "저장소 밖에 내용이 {}인 설정 파일을 미리 만들고, --config 뒤의 경로를 그 파일의 절대 경로로 바꿔 주세요. 경로의 큰따옴표는 남겨 주세요.";
  assert.ok(run.includes(` ${config} `));
  assert.ok(CONTRACT_CHECK_STEPS.includes(help));
  const runner = readFileSync(new URL("../../.claude/docs/reference/runner.md", import.meta.url), "utf8");
  assert.ok(runner.includes(CONTRACT_CHECK_EXAMPLE));
  assert.ok(runner.includes("`--config`는 작업 폴더의 기본 설정 탐색을 건너뛴다."));
});

test("계약 검사 예시는 Windows 경로의 JSON 표기를 안내하고 설정 경로를 인자 하나로 넘긴다", () => {
  const hint = "Windows에서는 C:/경로/oasdiff.yaml처럼 슬래시를 쓰거나 JSON에서 역슬래시를 두 번 써 주세요.";
  assert.ok(CONTRACT_CHECK_STEPS.includes(hint));
  const runner = readFileSync(new URL("../../.claude/docs/reference/runner.md", import.meta.url), "utf8");
  assert.ok(runner.includes(hint));

  const policy = policyText({ commands: [{ name: "test", run: "node tap.mjs", report: "tap" }, JSON.parse(CONTRACT_CHECK_EXAMPLE)] });
  const prefix = "oasdiff breaking ";
  for (const [jsonPath, path] of [
    ["C:/config files/oasdiff.yaml", "C:/config files/oasdiff.yaml"],
    [String.raw`C:\\config files\\oasdiff.yaml`, String.raw`C:\config files\oasdiff.yaml`],
  ] as const) {
    const { run } = parsePolicy(policy.replace("/absolute/path/to/trusted-oasdiff.yaml", jsonPath)).commands[1]!;
    assert.ok(run.startsWith(prefix));
    const argv = JSON.parse(execSync(`node -p "JSON.stringify(process.argv.slice(1))" -- ${run.slice(prefix.length)}`, {
      encoding: "utf8", timeout: 5_000, windowsHide: true,
    }));
    assert.deepEqual(argv, ["--config", path, "--fail-on", "ERR", "--allow-external-refs=false", "main:openapi.yaml", "openapi.yaml"]);
  }
});

test("실제 러너에서 기준 git 객체와 head 스펙을 비교하면 호환 변경은 통과하고 제거는 실패한다", async () => {
  const policy = policyText({ commands: [{ name: "test", run: "node tap.mjs", report: "tap" }, command] });
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 1 }), policy, {
    "contract-diff.mjs": compare,
    "openapi.json": spec("/orders"),
  }));
  const home = tmp("orbit-home-");
  approveRepo({ repoDir: dir, home, now: new Date() });
  git(dir, ["switch", "-c", "feature"]);
  const compatible = commit(dir, { "openapi.json": spec("/orders", "/payments") });
  const breaking = commit(dir, { "openapi.json": spec("/payments") });
  const cases = [{ head: compatible, exit: 0, result: "passed", verdict: "PASS" }, { head: breaking, exit: 1, result: "failed", verdict: "HOLD" }];
  for (const expected of cases) {
    const actual = await runCheck({ repoDir: dir, home, base, head: expected.head, env: { ...process.env } });
    if (actual.kind !== "receipt") assert.fail(`${actual.code}: ${actual.message}`);
    assert.equal(actual.receipt.subject.commit, expected.head);
    assert.equal(actual.receipt.commands.find((c) => c.cmd === command.run)?.exitCode, expected.exit);
    assert.equal(actual.receipt.result, expected.result);
    assert.equal(actual.verdict.verdict, expected.verdict);
    assert.deepEqual(actual.receipt.worktree, { clean: true, strayPaths: [] });
  }

  git(dir, ["update-ref", "refs/heads/main", breaking]);
  const advanced = await runCheck({ repoDir: dir, home, base, head: breaking, env: { ...process.env } });
  if (advanced.kind !== "receipt") assert.fail(`${advanced.code}: ${advanced.message}`);
  assert.equal(advanced.receipt.subject.commit, breaking);
  assert.equal(advanced.receipt.commands.find((c) => c.cmd === command.run)?.exitCode, 0, "정책 명령은 고정 base 대신 이동한 main을 읽는다");
  assert.equal(advanced.verdict.verdict, "PASS");
});

test("이동한 기준 branch에서 깨는 변경을 놓치는 한계를 안내한다", () => {
  assert.ok(CONTRACT_CHECK_STEPS.some((line) => /지금 끝/.test(line) && /merge 대상 branch/.test(line)));
  assert.ok(CONTRACT_CHECK_STEPS.some((line) => /이미 깨는 변경을 담고 있으면 잡지 못해요/.test(line)));
});
