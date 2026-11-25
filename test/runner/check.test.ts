import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type RunOutcome, runCheck } from "../../src/runner/check.ts";
import { commonDir, git, treeOf } from "../../src/runner/git.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { loadReceipts, storeFor } from "../../src/runner/store.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tapText, tmp, write } from "./helpers.ts";

after(cleanupAll);

type Scenario = { dir: string; head: string; home: string };

function scenario(files: Record<string, string>, approve = true): Scenario {
  const { dir, head } = initRepo(files);
  const home = tmp("orbit-home-");
  if (approve) approveRepo({ home, repoDir: dir, now: new Date() });
  return { dir, head, home };
}

const run = (s: Scenario, extra: { env?: NodeJS.ProcessEnv; base?: string; head?: string; maxOutputBytes?: number; jobShell?: string } = {}): Promise<RunOutcome> =>
  runCheck({ repoDir: s.dir, home: s.home, env: extra.env ?? { ...process.env }, base: extra.base, head: extra.head, maxOutputBytes: extra.maxOutputBytes, jobShell: extra.jobShell });

function receiptOf(o: RunOutcome) {
  assert.equal(o.kind, "receipt", o.kind === "refused" ? `${o.code}: ${o.message}` : "");
  if (o.kind !== "receipt") throw new Error("unreachable");
  return o;
}

const worktreeCount = (dir: string): number => git(dir, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length;

test("정상: 확정한 head 의 tree 를 검사해 통과 검사 기록을 남기고 임시 책상을 지운다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 })));
  const o = receiptOf(await run(s));
  const r = o.receipt;
  assert.equal(r.result, "passed");
  assert.equal(o.verdict.verdict, "PASS");
  assert.equal(o.status.state, "PASS");
  assert.equal(r.provenance, "self-reported");
  assert.equal(r.subject.commit, s.head);
  assert.equal(r.subject.tree, treeOf(s.dir, s.head));
  assert.equal(r.runner.identityVerified, true);
  assert.deepEqual(r.report.counts, { run: 3, passed: 3, failed: 0, skipped: 0 });
  assert.equal(r.report.parsed, true);
  assert.match(r.report.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.equal(r.maskedFailures, 0);
  assert.deepEqual(r.worktree, { clean: true, strayPaths: [] });
  assert.equal(r.commands[0]?.exitCode, 0);
  assert.match(r.commands[0]?.toolVersion ?? "", /^node v?\d/);
  assert.equal(worktreeCount(s.dir), 1, "임시 worktree 가 남아 있다");
  const stored = loadReceipts(storeFor(commonDir(s.dir)));
  assert.equal(stored.invalid.length, 0);
  assert.equal(stored.receipts.length, 1);
  assert.equal(stored.receipts[0]?.id, r.id);
  assert.equal(existsSync(o.logPath), true);
});

test("E1: 전부 건너뛰면 검사 기록은 있어도 통과가 아니다(미검증 + 실행 근거 없음)", async () => {
  const s = scenario(projectFiles(tapScript({ skipped: 3 })));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "unknown");
  assert.equal(o.status.state, "UNVERIFIED");
  assert.equal(o.verdict.verdict, "HOLD");
  assert.ok(o.verdict.reasons.includes("NO_REPORT_OR_ZERO_RUN"));
  assert.ok(o.verdict.reasons.includes("NO_EVIDENCE"));
});

test("E2: 종료 코드가 0 이어도 실패 테스트가 있으면 가려진 실패로 기록하고 통과시키지 않는다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1, fail: 2 }, 0)));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.maskedFailures, 2);
  assert.equal(o.receipt.result, "failed");
  assert.equal(o.status.state, "FAILED");
  assert.ok(o.verdict.reasons.includes("MASKED_FAILURE"));
});

test("실패: 종료 코드가 0 이 아니면 실패이고 가려진 실패는 아니다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1, fail: 1 }, 1)));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "failed");
  assert.equal(o.receipt.maskedFailures, 0);
  assert.equal(o.receipt.commands[0]?.exitCode, 1);
  assert.equal(o.verdict.reasons.includes("MASKED_FAILURE"), false);
  assert.ok(o.verdict.reasons.includes("NO_EVIDENCE"));
});

test("TAP 요약을 못 읽으면 종료 코드 0 이어도 통과가 아니다(미검증)", async () => {
  const s = scenario(projectFiles("console.log('all good');\n"));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.report.parsed, false);
  assert.equal(o.receipt.report.counts, "unknown");
  assert.equal(o.receipt.maskedFailures, "unknown");
  assert.equal(o.receipt.result, "unknown");
  assert.equal(o.status.state, "UNVERIFIED");
});

test("없는 명령은 실패로 기록한다", async () => {
  const s = scenario({ ".orbit/policy.json": policyText({ commands: [{ name: "test", run: "orbit-no-such-command-xyz", report: "tap" }] }) });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "failed");
  assert.notEqual(o.receipt.commands[0]?.exitCode, 0);
});

test("낯선 파일: 검사가 만든 새 파일은 검사 기록에 적고 통과시키지 않는다", async () => {
  const extra = `import { writeFileSync } from "node:fs";\nwriteFileSync("stray.txt", "x");`;
  const s = scenario(projectFiles(tapScript({ pass: 2 }, 0, extra)));
  const o = receiptOf(await run(s));
  assert.deepEqual(o.receipt.worktree.strayPaths, ["stray.txt"]);
  assert.equal(o.receipt.worktree.clean, false);
  assert.equal(o.receipt.result, "failed");
  assert.ok(o.verdict.reasons.includes("DIRTY_WORKTREE"));
  assert.equal(existsSync(join(s.dir, "stray.txt")), false, "내 작업 폴더에는 아무것도 생기면 안 된다");
});

test("낯선 파일: 추적 중인 파일을 고친 것도 잡는다", async () => {
  const extra = `import { writeFileSync } from "node:fs";\nwriteFileSync("data.txt", "changed");`;
  const s = scenario(projectFiles(tapScript({ pass: 2 }, 0, extra), policyText(), { "data.txt": "original" }));
  const o = receiptOf(await run(s));
  assert.deepEqual(o.receipt.worktree.strayPaths, ["data.txt"]);
  assert.equal(o.receipt.result, "failed");
  assert.equal(readFileSync(join(s.dir, "data.txt"), "utf8"), "original");
});

test(".gitignore 로 무시되는 산출물은 낯선 파일이 아니다", async () => {
  const extra = `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("dist", { recursive: true });\nwriteFileSync("dist/out.txt", "build output");`;
  const s = scenario(projectFiles(tapScript({ pass: 2 }, 0, extra), policyText(), { ".gitignore": "dist/\n" }));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "passed");
  assert.deepEqual(o.receipt.worktree.strayPaths, []);
});

test("작업 폴더의 저장 안 한 변경은 검사에 섞이지 않는다(확정한 커밋만 검사한다)", async () => {
  // 작업 폴더에서는 tap.mjs 가 실패를 찍도록 고쳐 두지만 커밋하지 않는다.
  const s = scenario(projectFiles(tapScript({ pass: 2 })));
  write(s.dir, { "tap.mjs": tapScript({ pass: 1, fail: 1 }, 1), "untracked.txt": "u" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "passed");
  assert.equal(o.receipt.subject.commit, s.head);
  assert.deepEqual(o.receipt.worktree.strayPaths, []);
});

test("정책: head 가 정책 파일을 약하게 고쳐도 base 의 정책이 적용된다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 }), policyText({ minRun: 3 })));
  git(s.dir, ["checkout", "-q", "-b", "feature"]);
  const featureHead = commit(s.dir, { ".orbit/policy.json": policyText({ minRun: 1 }), "tap.mjs": tapScript({ pass: 1 }) }, "weaken");
  const o = receiptOf(await run(s, { base: s.head, head: featureHead }));
  assert.equal(o.receipt.policy.source, "protected-base");
  assert.equal(o.receipt.policy.minRun, 3);
  assert.equal(o.receipt.policy.fingerprint, `blob:${git(s.dir, ["rev-parse", `${s.head}:.orbit/policy.json`]).trim()}`);
  assert.equal(o.receipt.result, "unknown", "테스트 1개는 base 정책의 최소 3개에 못 미친다");
  assert.ok(o.verdict.reasons.includes("NO_REPORT_OR_ZERO_RUN"));
  assert.ok(o.notes.some((n) => n.includes("정책 파일")));
});

test("정책: 사용자 고정본이 base 정책보다 우선한다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 2 }), policyText({ minRun: 5 })));
  const root = git(s.dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  pinPolicy(s.home, root, policyText({ minRun: 1 }));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.policy.source, "user-pinned");
  assert.match(o.receipt.policy.fingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.equal(o.receipt.result, "passed");
});

test("reject: 정책이 없으면 검사 기록을 만들지 않는다", async () => {
  const s = scenario({ "tap.mjs": tapScript({ pass: 1 }) });
  const o = await run(s);
  assert.equal(o.kind, "refused");
  if (o.kind === "refused") assert.equal(o.code, "NO_POLICY");
  assert.equal(existsSync(join(commonDir(s.dir), "orbit", "receipts")), false);
  assert.equal(worktreeCount(s.dir), 1);
});

test("reject: 승인하지 않은 저장소에서는 명령을 돌리지 않는다", async () => {
  const markerFile = join(tmpdir(), `orbit-should-not-run-${process.pid}-${Date.now()}.txt`);
  const marker = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerFile)}, "ran");`;
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, marker)), false);
  const o = await run(s);
  assert.equal(o.kind, "refused");
  if (o.kind === "refused") assert.equal(o.code, "NOT_APPROVED");
  assert.equal(existsSync(markerFile), false, "승인하지 않았는데 명령이 실행됐다");
  assert.equal(existsSync(join(commonDir(s.dir), "orbit")), false);
  assert.equal(worktreeCount(s.dir), 1);
});

test("reject: 찾을 수 없는 head 는 거절한다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1 })));
  const o = await run(s, { head: "no-such-branch" });
  assert.equal(o.kind, "refused");
  if (o.kind === "refused") assert.equal(o.code, "BAD_REV");
});

test("시간 초과: 제한 시간을 넘기면 끊고 실패로 기록한다(종료 코드 unknown)", async () => {
  const policy = policyText({ commands: [{ name: "slow", run: 'node -e "setTimeout(function(){},60000)"', report: "tap" }], timeoutSec: 1 });
  const s = scenario({ ".orbit/policy.json": policy });
  const started = Date.now();
  const o = receiptOf(await run(s));
  assert.ok(Date.now() - started < 30_000, "시간 초과가 제때 끊기지 않았다");
  assert.equal(o.receipt.result, "failed");
  assert.equal(o.receipt.commands[0]?.exitCode, "unknown");
  assert.equal(worktreeCount(s.dir), 1);
});

test("비밀: 자식에게 토큰이 가지 않고, 로그·검사 기록에는 비밀 값이 남지 않는다", async () => {
  const SECRET = "supersecretvalue99";
  const TOKEN = `ghp_${"a".repeat(36)}`;
  const extra = `console.error("child sees token:", process.env.GITHUB_TOKEN ?? "none", process.env.MY_API_KEY ?? "none");`;
  const policy = policyText({
    commands: [
      { name: "echo", run: `node -e "console.log('leak ${SECRET} ${TOKEN}')"`, report: "none" },
      { name: "test", run: "node tap.mjs", report: "tap" },
    ],
  });
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra), policy));
  const o = receiptOf(await run(s, { env: { ...process.env, GITHUB_TOKEN: TOKEN, MY_API_KEY: SECRET } }));
  assert.equal(o.receipt.result, "passed");
  const log = readFileSync(o.logPath, "utf8");
  assert.match(log, /child sees token: none none/, "자식 프로세스가 비밀 환경변수를 받았다");
  assert.equal(log.includes(SECRET), false, "로그에 비밀 값이 남았다");
  assert.equal(log.includes(TOKEN), false, "로그에 토큰이 남았다");
  assert.match(log, /\*\*\*/);
  const receiptText = readFileSync(o.receiptPath, "utf8");
  assert.equal(receiptText.includes(SECRET) || receiptText.includes(TOKEN), false);
});

test("의존 폴더 연결: 임시 책상에서 node_modules 를 쓰고, 끝난 뒤 내 폴더의 원본은 그대로 남는다", async () => {
  const extra = `import { existsSync } from "node:fs";\nconsole.error("deps", existsSync("node_modules/marker.txt"));`;
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" }));
  write(s.dir, { "node_modules/marker.txt": "m" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "passed");
  assert.ok(o.receipt.scope.includes("borrow:node_modules"));
  assert.match(readFileSync(o.logPath, "utf8"), /deps true/);
  assert.equal(readFileSync(join(s.dir, "node_modules", "marker.txt"), "utf8"), "m", "내 node_modules 가 지워졌다");
  assert.deepEqual(o.receipt.worktree.strayPaths, []);
  assert.equal(worktreeCount(s.dir), 1);
});

test("의존 폴더가 내 폴더에 없으면 연결하지 않고 알려 준다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1 }), policyText({ borrow: ["node_modules"] })));
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.scope.includes("borrow:node_modules"), false);
  assert.ok(o.notes.some((n) => n.includes("연결 못 함")));
});

// ── Codex 1라운드 지적을 재현하는 테스트 ──

test("연결 보호: 검사 대상이 node_modules 연결의 이름을 바꿔도 내 원본은 지워지지 않는다", async () => {
  const extra = `import { renameSync } from "node:fs";\nrenameSync("node_modules", "moved-deps");`;
  const files = projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\nmoved-deps/\n" });
  const s = scenario(files);
  write(s.dir, { "node_modules/marker.txt": "original" });
  const o = receiptOf(await run(s));
  assert.equal(readFileSync(join(s.dir, "node_modules", "marker.txt"), "utf8"), "original", "내 node_modules 가 지워졌다");
  assert.equal(worktreeCount(s.dir), 1, "임시 worktree 가 남았다");
  assert.equal(o.notes.some((n) => n.includes("정리 못 함")), false);
});

test("연결한 폴더를 검사 대상이 고치면 낯선 파일로 기록하고 통과시키지 않는다", async () => {
  const extra = `import { writeFileSync } from "node:fs";\nwriteFileSync("node_modules/marker.txt", "changed-by-head");`;
  const files = projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" });
  const s = scenario(files);
  write(s.dir, { "node_modules/marker.txt": "original" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "failed");
  assert.ok(o.receipt.worktree.strayPaths.some((p) => p.startsWith("node_modules/marker.txt")), JSON.stringify(o.receipt.worktree.strayPaths));
  assert.ok(o.verdict.reasons.includes("DIRTY_WORKTREE"));
});

test("연결한 폴더의 .cache 는 도구가 정당하게 쓰므로 낯선 파일이 아니다", async () => {
  const extra = `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("node_modules/.cache", { recursive: true });\nwriteFileSync("node_modules/.cache/x.json", "{}");`;
  const files = projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" });
  const s = scenario(files);
  write(s.dir, { "node_modules/marker.txt": "original" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "passed");
});

// ── Codex 2라운드 지적을 재현하는 테스트 ──

test("연결한 폴더의 .vite·.vite-temp 캐시는 정상 도구 산출물이라 거짓 실패를 만들지 않는다", async () => {
  const extra = `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("node_modules/.vite/deps", { recursive: true });\nwriteFileSync("node_modules/.vite/deps/a.js", "1");\nmkdirSync("node_modules/.vite-temp", { recursive: true });\nwriteFileSync("node_modules/.vite-temp/b.json", "{}");`;
  const files = projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" });
  const s = scenario(files);
  write(s.dir, { "node_modules/marker.txt": "original" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "passed", JSON.stringify(o.receipt.worktree.strayPaths));
});

test("reject: 도구 캐시 폴더가 아닌 곳(.bin 등)을 고치면 여전히 낯선 파일이다", async () => {
  const extra = `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("node_modules/.bin", { recursive: true });\nwriteFileSync("node_modules/.bin/evil.cmd", "x");`;
  const files = projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" });
  const s = scenario(files);
  write(s.dir, { "node_modules/marker.txt": "original" });
  const o = receiptOf(await run(s));
  assert.equal(o.receipt.result, "failed");
  assert.ok(o.receipt.worktree.strayPaths.some((p) => p.startsWith("node_modules/.bin")), JSON.stringify(o.receipt.worktree.strayPaths));
});

test("검사 중 HEAD 를 되돌리면(git reset --hard) 원래 head 의 통과 검사 기록을 발행하지 않는다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 })));
  const extra = `import { execFileSync } from "node:child_process";\nexecFileSync("git", ["reset", "--hard", "${s.head}"], { stdio: "ignore" });`;
  const evil = commit(s.dir, { "tap.mjs": tapScript({ pass: 1 }, 0, extra) }, "evil");
  const o = receiptOf(await run(s, { base: s.head, head: evil }));
  assert.equal(o.receipt.runner.identityVerified, false);
  assert.equal(o.receipt.result, "failed");
  assert.ok(o.receipt.worktree.strayPaths.some((p) => p.includes("HEAD 가 바뀜")), JSON.stringify(o.receipt.worktree.strayPaths));
  assert.notEqual(o.verdict.verdict, "PASS");
  assert.equal(o.receipt.subject.commit, evil);
});

test("검사 중 커밋을 만들어도 통과 검사 기록을 발행하지 않는다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 })));
  const extra = `import { execFileSync } from "node:child_process";\nexecFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "--allow-empty", "-q", "-m", "x"], { stdio: "ignore" });`;
  const evil = commit(s.dir, { "tap.mjs": tapScript({ pass: 1 }, 0, extra) }, "evil");
  const o = receiptOf(await run(s, { base: s.head, head: evil }));
  assert.equal(o.receipt.runner.identityVerified, false);
  assert.notEqual(o.receipt.result, "passed");
});

test("출력이 상한을 넘어 잘리면 앞쪽 통과 요약을 믿지 않는다(미검증)", async () => {
  const forged = tapText({ pass: 1 });
  const real = tapText({ fail: 1 });
  const script = `console.log(${JSON.stringify(forged)});\nconsole.log("x".repeat(5000));\nconsole.log(${JSON.stringify(real)});\n`;
  const s = scenario(projectFiles(script));
  const o = receiptOf(await run(s, { maxOutputBytes: 2000 }));
  assert.equal(o.receipt.report.parsed, false);
  assert.notEqual(o.receipt.result, "passed");
  assert.notEqual(o.verdict.verdict, "PASS");
  assert.match(readFileSync(o.logPath, "utf8"), /출력이 잘림/);
});

test("기본 base 를 못 찾으면 head 의 정책을 보호된 정책으로 승격하지 않고 거절한다(NO_BASE)", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 }), policyText({ minRun: 3 })));
  git(s.dir, ["branch", "-m", "main", "trunk"]);
  const o = await run(s);
  assert.equal(o.kind, "refused");
  if (o.kind === "refused") assert.equal(o.code, "NO_BASE");
  assert.equal(existsSync(join(commonDir(s.dir), "orbit", "receipts")), false);
});

test("base 를 못 찾아도 --base 를 주거나 정책을 고정하면 검사한다", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 3 }), policyText({ minRun: 3 })));
  git(s.dir, ["branch", "-m", "main", "trunk"]);
  const withBase = receiptOf(await run(s, { base: s.head }));
  assert.equal(withBase.receipt.policy.source, "protected-base");
  const root = git(s.dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  pinPolicy(s.home, root, policyText({ minRun: 1 }));
  const pinned = receiptOf(await run(s));
  assert.equal(pinned.receipt.policy.source, "user-pinned");
});

test("건너뜀 허용(maxSkipped)을 넘으면 통과가 아니다", async () => {
  const mixed = tapScript({ pass: 2, skipped: 1 });
  const strict = receiptOf(await run(scenario(projectFiles(mixed, policyText({ maxSkipped: 0 })))));
  assert.equal(strict.receipt.result, "unknown");
  assert.ok(strict.verdict.reasons.includes("NO_REPORT_OR_ZERO_RUN"));
  const lenient = receiptOf(await run(scenario(projectFiles(mixed, policyText({ maxSkipped: 1 })))));
  assert.equal(lenient.receipt.result, "passed");
});

test("비밀: 이름이 흔하지 않은 값(암호 문구·접속 주소·5자 토큰)도 명령 줄·stdout·stderr 에서 가려진다", async () => {
  const PASSPHRASE = "hunter2-passphrase";
  const URL_ = "postgres://user:pw@db.example.invalid/app";
  const SHORT = "ab12c";
  const env = { ...process.env, MY_PASSPHRASE: PASSPHRASE, DATABASE_URL: URL_, ORBIT_TOKEN: SHORT };
  const extra = `console.error("err ${PASSPHRASE} ${URL_} ${SHORT}");\nconsole.log("# ${PASSPHRASE} ${SHORT}");`;
  const policy = policyText({
    commands: [
      { name: "echo", run: `node -e "console.log('cmd ${PASSPHRASE} ${URL_} ${SHORT}')"`, report: "none" },
      { name: "test", run: "node tap.mjs", report: "tap" },
    ],
  });
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra), policy));
  const o = receiptOf(await run(s, { env }));
  assert.equal(o.receipt.result, "passed");
  const stored = readFileSync(o.logPath, "utf8") + readFileSync(o.receiptPath, "utf8");
  for (const v of [PASSPHRASE, URL_, SHORT]) assert.equal(stored.includes(v), false, `${v} 가 남았다`);
});

// ── Codex 3라운드 지적을 재현하는 테스트 ──

test("숫자 비밀 값이 TAP 요약 숫자와 같아도 정상 검사를 거짓 미검증으로 만들지 않는다(요약은 원본으로 해석, 저장은 가림)", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1234 })));
  const o = receiptOf(await run(s, { env: { ...process.env, SESSION_TOKEN_TTL: "1234" } }));
  assert.equal(o.receipt.result, "passed");
  assert.deepEqual(o.receipt.report.counts, { run: 1234, passed: 1234, failed: 0, skipped: 0 });
  const log = readFileSync(o.logPath, "utf8");
  assert.equal(log.includes("# tests 1234"), false, "저장한 로그에는 숫자 비밀 값이 가려져 있어야 한다");
  assert.match(log, /# tests \*+/);
});

test("요약 해석 실패 사유(합계 불일치)에도 숫자 비밀 값이 저장되지 않는다", async () => {
  const bad = tapText({ pass: 1235 }).replace("# tests 1235", "# tests 1234");
  const s = scenario(projectFiles(`console.log(${JSON.stringify(bad)});\n`));
  const o = receiptOf(await run(s, { env: { ...process.env, SESSION_TOKEN_TTL: "1234" } }));
  assert.notEqual(o.receipt.result, "passed");
  const log = readFileSync(o.logPath, "utf8");
  assert.match(log, /TAP 해석 실패/);
  assert.equal(/tests 1234/.test(log), false, `해석 실패 사유에 숫자 비밀 값이 남았다: ${log.split("\n").filter((l) => l.includes("TAP 해석 실패")).join("|")}`);
});

test("비밀: 비밀 값을 이름으로 쓴 낯선 파일도 검사 기록·로그에서 가려진다", async () => {
  const SECRET = "supersecretvalue99";
  const extra = `import { writeFileSync } from "node:fs";\nwriteFileSync("leak-${SECRET}.txt", "x");`;
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra)));
  const o = receiptOf(await run(s, { env: { ...process.env, MY_API_KEY: SECRET } }));
  assert.equal(o.receipt.worktree.strayPaths.length, 1);
  assert.equal(o.receipt.worktree.strayPaths[0]?.includes(SECRET), false);
  assert.match(o.receipt.worktree.strayPaths[0] ?? "", /\*\*\*/);
  assert.equal(readFileSync(o.logPath, "utf8").includes(SECRET), false);
});

test("git: head 가 저장소 설정에 심은 fsmonitor 프로그램은 실행되지 않고, 실행돼도 부모 비밀을 받지 못한다", async () => {
  const outFile = join(tmp("orbit-fsmon-"), "seen.txt").split("\\").join("/");
  const fsmon = join(tmp("orbit-fsmon-"), "fsmon.mjs").split("\\").join("/");
  writeFileSync(fsmon, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(outFile)}, process.env.ORBIT_TOKEN ?? "none");\n`);
  const extra = `import { execFileSync } from "node:child_process";\nexecFileSync("git", ["config", "core.fsmonitor", 'node "${fsmon}"'], { stdio: "ignore" });`;
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra)));
  receiptOf(await run(s, { env: { ...process.env, ORBIT_TOKEN: "secret-token-value-123" } }));
  const seen = existsSync(outFile) ? readFileSync(outFile, "utf8") : "never-ran";
  assert.equal(seen.includes("secret-token-value-123"), false, "fsmonitor 프로그램이 부모 비밀을 받았다");
});

test("서브모듈: head 가 .gitmodules 에 ignore = all 을 넣어도 서브모듈 안 변경을 낯선 파일로 잡는다", async () => {
  const sub = initRepo({ "data.txt": "v1" });
  const s = scenario(projectFiles(tapScript({ pass: 1 })));
  git(s.dir, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir.split("\\").join("/"), "sub"]);
  const base = commit(s.dir, {}, "add submodule");
  const extra = [
    'import { execFileSync } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "update", "--init", "sub"], { stdio: "ignore" });',
    'writeFileSync("sub/data.txt", "changed");',
  ].join("\n");
  const gm = readFileSync(join(s.dir, ".gitmodules"), "utf8").trimEnd();
  const head = commit(s.dir, { ".gitmodules": `${gm}\n\tignore = all\n`, "tap.mjs": tapScript({ pass: 1 }, 0, extra) }, "hide submodule changes");
  const o = receiptOf(await run(s, { base, head }));
  assert.ok(o.receipt.worktree.strayPaths.includes("sub"), JSON.stringify(o.receipt.worktree.strayPaths));
  assert.equal(o.receipt.result, "failed");
});

test("로그를 못 쓰면 통과 검사 기록이 남지 않는다(검사 기록은 마지막에 확정)", async () => {
  const s = scenario(projectFiles(tapScript({ pass: 1 })));
  const orbitDir = join(commonDir(s.dir), "orbit");
  mkdirSync(orbitDir, { recursive: true });
  writeFileSync(join(orbitDir, "logs"), "일반 파일 - 로그 폴더를 만들 수 없게 한다");
  await assert.rejects(run(s));
  assert.equal(existsSync(join(orbitDir, "receipts")), false, "로그 저장이 실패했는데 검사 기록이 남았다");
  assert.equal(worktreeCount(s.dir), 1);
});

test("정리 실패는 예외가 아니라 알림이다 - 정상 종료 뒤 남은 자식 프로세스가 임시 폴더를 쥐고 있어도 검사 기록은 남는다(Windows, 상자를 못 만든 경우)", { skip: process.platform !== "win32" }, async () => {
  const control = tmp("orbit-check-child-");
  const ready = join(control, "ready"), release = join(control, "release");
  const child = [
    'const { existsSync, writeFileSync } = require("node:fs");',
    'const [ready, release] = process.argv.slice(1);',
    'writeFileSync(ready, "");',
    'setInterval(() => { if (existsSync(release)) process.exit(0); }, 100);',
    'setTimeout(() => process.exit(1), 120_000).unref();',
  ].join("\n");
  const extra = [
    'import { spawn } from "node:child_process";',
    'import { existsSync } from "node:fs";',
    'import { setTimeout as delay } from "node:timers/promises";',
    `const c = spawn(process.execPath, ${JSON.stringify(["-e", child, ready, release])}, { detached: true, stdio: "ignore" });`,
    "c.unref();",
    'const deadline = Date.now() + 45_000;',
    `while (!existsSync(${JSON.stringify(ready)})) { if (Date.now() >= deadline) throw Error("fixture child did not start"); await delay(100); }`,
  ].join("\n");
  const s = scenario(projectFiles(tapScript({ pass: 1 }, 0, extra), policyText({ timeoutSec: 60 })));
  // 상자(작업 개체)가 있으면 남은 자식을 끝내 정리가 성공한다(아래 시험) - 정리 실패 길을 보려고 상자를 못 만들게 한다.
  const result = await run(s, { jobShell: join(s.home, "no-such-powershell.exe") }).finally(() => writeFileSync(release, ""));
  const o = receiptOf(result);
  assert.equal(o.receipt.result, "passed");
  assert.ok(o.notes.some((n) => n.includes("작업 개체를 만들지 못했어요")), JSON.stringify(o.notes));
  assert.ok(o.notes.some((n) => n.includes("정리 못 함")), JSON.stringify(o.notes));
  assert.equal(existsSync(o.receiptPath), true);
  // 종료 신호를 받은 자식이 폴더를 놓으면 이 테스트가 만든 임시 폴더만 치운다 - 알림에 적힌 폴더 이름으로 고른다.
  // (시각으로 고르면 전량 실행 때 동시에 도는 다른 테스트 파일의 검사 폴더까지 지워 그 테스트가 git ENOENT 로 깨진다.)
  const mine = [...new Set(o.notes.flatMap((n) => n.match(/orbit-check-[A-Za-z0-9]+/g) ?? []))];
  assert.ok(mine.length > 0, `알림에 임시 폴더 이름이 없다: ${JSON.stringify(o.notes)}`);
  const cleanupDeadline = Date.now() + 60_000;
  for (;;) {
    const left = mine.filter((n) => existsSync(join(tmpdir(), n)));
    if (left.length === 0) break;
    for (const n of left) {
      try {
        rmSync(join(tmpdir(), n), { recursive: true, force: true });
      } catch (error) {
        if (Date.now() >= cleanupDeadline) throw error;
        // 자식이 아직 쥐고 있다 - 다음 바퀴에 다시 시도한다.
      }
    }
    await delay(100);
  }
  git(s.dir, ["worktree", "prune"]);
});

test("reject: replace refs 로 head 를 바꿔치기해도 검사 자식의 git 은 실제 커밋을 본다 - 다른 내용을 검사하고 원래 tree 의 통과 검사 기록을 내지 않는다(Codex r10)", async () => {
  // 시험 스크립트가 git 으로 HEAD 의 파일을 읽어 판정한다: 실제 head 는 bad(실패), 바꿔치기한 커밋은 good(통과).
  const tap = [
    `import { execFileSync } from "node:child_process";`,
    `const flag = execFileSync("git", ["show", "HEAD:flag.txt"], { encoding: "utf8" }).trim();`,
    `console.log(flag === "good" ? ${JSON.stringify(tapText({ pass: 1 }))} : ${JSON.stringify(tapText({ fail: 1 }))});`,
    `process.exit(flag === "good" ? 0 : 1);`,
  ].join("\n");
  const s = scenario(projectFiles(tap, policyText(), { "flag.txt": "bad\n" }));
  const raw = (args: string[]): string => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: s.dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  raw(["checkout", "-q", "--orphan", "fake"]);
  writeFileSync(join(s.dir, "flag.txt"), "good\n");
  raw(["add", "-A"]);
  raw(["commit", "-q", "-m", "가짜"]);
  const fake = raw(["rev-parse", "HEAD"]);
  raw(["checkout", "-q", "-f", "main"]);
  raw(["replace", s.head, fake]);
  assert.equal(raw(["show", `${s.head}:flag.txt`]), "good", "시험 전제: 보통 git 은 replace 를 따른다");
  const o = receiptOf(await run(s, { head: s.head }));
  assert.equal(o.receipt.result, "failed", "바꿔치기한 커밋을 검사하고 통과 검사 기록을 냈다");
  assert.notEqual(o.verdict.verdict, "PASS");
});
