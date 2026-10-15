// 러너 테스트 도우미 — 임시 git 저장소·가짜 TAP 출력·정책 파일을 만든다. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

export type AgentSetup = { arg?: string; env?: string[]; timeoutSec?: number; name?: string; cli?: string; extraArgv?: string[]; output?: string };

/** 설정 폴더의 agents.json 에 가짜 에이전트 하나를 적고 기본으로 삼는다. */
export function writeAgents(home: string, mode: string, o: AgentSetup = {}): void {
  const name = o.name ?? "fake";
  const argv = [...(o.extraArgv ?? []), FAKE_AGENT, mode, ...(o.arg === undefined ? [] : [o.arg])];
  const entry = { cli: o.cli ?? "node", argv, env: o.env ?? [], timeoutSec: o.timeoutSec ?? 60, ...(o.output === undefined ? {} : { output: o.output }) };
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { [name]: entry }, default: name }, null, 2));
}

// ── 구조화 출력 실측 표본(2026-10-15, 세션 id·사용자 경로는 가짜로 바꿈) — Claude Code 2.1.300 `-p --output-format json`, codex-cli 0.162.1 `exec --json` ──

export const CLAUDE_SAMPLE = fileURLToPath(new URL("./fixtures/review-claude-2.1.300.json", import.meta.url));
export const CODEX_SAMPLE = fileURLToPath(new URL("./fixtures/review-codex-0.162.1.jsonl", import.meta.url));

/** claude 결과 JSON 표본에 칸을 덮어쓴 사본(undefined 를 주면 그 칸을 뺀다). */
export function claudeOut(over: Record<string, unknown> = {}): string {
  const o = { ...(JSON.parse(readFileSync(CLAUDE_SAMPLE, "utf8")) as Record<string, unknown>), ...over };
  for (const [k, v] of Object.entries(over)) if (v === undefined) delete o[k];
  return `${JSON.stringify(o)}\n`;
}

/** codex JSONL 표본의 사본 — 마지막 답 글·turn.completed 의 usage 를 바꾸거나 줄을 고친다(map 이 null 을 주면 그 줄을 뺀다). */
export function codexOut(o: { answer?: string; usage?: unknown; map?: (e: Record<string, unknown>) => Record<string, unknown> | null } = {}): string {
  const events = readFileSync(CODEX_SAMPLE, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  const lastAnswer = events.map((e, i) => ({ e, i })).filter(({ e }) => (e.item as { type?: string } | undefined)?.type === "agent_message" && e.type === "item.completed").at(-1)?.i;
  const out = events.flatMap((e, i) => {
    let x = e;
    if (o.answer !== undefined && i === lastAnswer) x = { ...x, item: { ...(x.item as object), text: o.answer } };
    if (o.usage !== undefined && x.type === "turn.completed") x = { ...x, usage: o.usage };
    const m = o.map === undefined ? x : o.map(x);
    return m === null ? [] : [JSON.stringify(m)];
  });
  return `${out.join("\n")}\n`;
}

/** 주어진 글을 그대로 stdout 에 내는 가짜 구조화 에이전트를 기본으로 둔다(답 모양 output 을 함께 적는다). */
export function writeStructuredAgent(home: string, output: string, stdout: string, o: AgentSetup = {}): void {
  const file = join(tmp("orbit-agent-out-"), "out.txt");
  writeFileSync(file, stdout);
  writeAgents(home, "raw", { ...o, arg: file, output });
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
