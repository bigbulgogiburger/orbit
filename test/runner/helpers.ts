// 러너 테스트 도우미 — 임시 git 저장소·가짜 TAP 출력·정책 파일을 만든다. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCheck } from "../../src/runner/check.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";

const made: string[] = [];

export function tmp(prefix = "orbit-t-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

export function cleanupAll(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

const IDENTITY = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"];

export function write(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export function commit(dir: string, files: Record<string, string>, message = "c"): string {
  write(dir, files);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message], { configs: IDENTITY });
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

export function initRepo(files: Record<string, string>): { dir: string; head: string } {
  const dir = tmp();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  return { dir, head: commit(dir, files, "init") };
}

export type TapCounts = { pass?: number; fail?: number; cancelled?: number; skipped?: number; todo?: number };

/** node:test 가 찍는 모양의 TAP 출력. */
export function tapText(c: TapCounts): string {
  const pass = c.pass ?? 0;
  const fail = c.fail ?? 0;
  const cancelled = c.cancelled ?? 0;
  const skipped = c.skipped ?? 0;
  const todo = c.todo ?? 0;
  const total = pass + fail + cancelled + skipped + todo;
  return [
    "TAP version 13",
    `1..${total}`,
    `# tests ${total}`,
    "# suites 0",
    `# pass ${pass}`,
    `# fail ${fail}`,
    `# cancelled ${cancelled}`,
    `# skipped ${skipped}`,
    `# todo ${todo}`,
    "# duration_ms 1",
  ].join("\n");
}

/** `node tap.mjs` 가 TAP 을 찍고 정해진 종료 코드로 끝난다. `extra` 는 그 앞에 실행할 JS. */
export function tapScript(c: TapCounts, exitCode = 0, extra = ""): string {
  return `${extra}\nconsole.log(${JSON.stringify(tapText(c))});\nprocess.exit(${exitCode});\n`;
}

export type PolicyOpts = {
  commands?: { name: string; run: string; report: "tap" | "none" }[];
  minRun?: number;
  maxSkipped?: number;
  timeoutSec?: number;
  borrow?: string[];
};

export function policyText(o: PolicyOpts = {}): string {
  return `${JSON.stringify(
    {
      schemaVersion: 0,
      commands: o.commands ?? [{ name: "test", run: "node tap.mjs", report: "tap" }],
      minRun: o.minRun ?? 1,
      maxSkipped: o.maxSkipped ?? 0,
      ...(o.timeoutSec !== undefined ? { timeoutSec: o.timeoutSec } : {}),
      ...(o.borrow !== undefined ? { borrow: o.borrow } : {}),
    },
    null,
    2,
  )}\n`;
}

/** 정책 + `node tap.mjs` 를 가진 저장소 파일 묶음. */
export function projectFiles(tap: string, policy: string = policyText(), extra: Record<string, string> = {}): Record<string, string> {
  return { ".orbit/policy.json": policy, "tap.mjs": tap, ...extra };
}

// ── AI 리뷰 시험용: 가짜 에이전트(fake-agent.mjs)를 agents.json 으로 연결한다 ──

export const FAKE_AGENT = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));

export type AgentSetup = { arg?: string; env?: string[]; timeoutSec?: number; name?: string; cli?: string; extraArgv?: string[] };

/** 설정 폴더의 agents.json 에 가짜 에이전트 하나를 적고 기본으로 삼는다. */
export function writeAgents(home: string, mode: string, o: AgentSetup = {}): void {
  const name = o.name ?? "fake";
  const argv = [...(o.extraArgv ?? []), FAKE_AGENT, mode, ...(o.arg === undefined ? [] : [o.arg])];
  const entry = { cli: o.cli ?? "node", argv, env: o.env ?? [], timeoutSec: o.timeoutSec ?? 60 };
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { [name]: entry }, default: name }, null, 2));
}

// ── 결정 카드 시험용: 정책·검사·AI 리뷰가 갖춰진(또는 일부러 빠진) 실제 저장소 ──

export type CardScenarioOpts = {
  /** 검사 영수증: pass(기본)·fail·none(영수증 없음). */
  check?: "pass" | "fail" | "none";
  /** AI 리뷰: none(기본, 에이전트 설정만 있음)·가짜 에이전트 모드(clean·findings·required-only·ansi). */
  review?: "none" | "clean" | "findings" | "required-only" | "ansi" | "ansi-c1";
  /** false 면 정책 파일 없이 만든다. */
  policy?: boolean;
};

/** main 에 정책이 든 base, feat 브랜치에 head 한 커밋. 저장소는 승인돼 있다. */
export async function cardScenario(o: CardScenarioOpts = {}): Promise<{ dir: string; home: string; base: string; head: string }> {
  const withPolicy = o.policy !== false;
  const check = o.check ?? "pass";
  const files = withPolicy ? projectFiles(check === "fail" ? tapScript({ pass: 2, fail: 1 }, 1) : tapScript({ pass: 3 })) : { "README.md": "readme\n" };
  const { dir, head: base } = initRepo(files);
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "feature\n" }, "feature");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const env = { ...process.env };
  if (withPolicy && check !== "none") await runCheck({ repoDir: dir, home, env, base, head });
  const review = o.review ?? "none";
  writeAgents(home, review === "none" ? "clean" : review);
  if (review !== "none") await runReview({ repoDir: dir, home, env, base, head });
  return { dir, home, base, head };
}
