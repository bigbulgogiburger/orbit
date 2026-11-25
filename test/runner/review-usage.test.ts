// AI 리뷰 사용량(#41) - 리뷰 에이전트의 구조화 출력(claude-json·codex-jsonl)에서 답 글과 토큰을 읽는다. 실측 표본을 가짜 에이전트가 그대로 낸다.
// 막혀야 하는 것(reject:): 구조화 출력이 깨지면(평문·잘림·실패 알림·답 글이 산문) "지적 없음"이 아니라 failed, 평문 프로파일·잘린 출력은 사용량 모름,
// 평문 프로파일의 지침 지문은 이 칸이 생겼다는 이유만으로 바뀌지 않는다(옛 리뷰가 오래됨이 되지 않게).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { REVIEW_ENTRY, loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { sha256 } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { type ReviewOutcome, runReview } from "../../src/runner/review.ts";
import { INSTRUCTIONS, instructionsFingerprint } from "../../src/runner/review-parse.ts";
import { CLAUDE_SAMPLE, CODEX_SAMPLE, type AgentSetup, claudeOut, cleanupAll, codexOut, commit, initRepo, tmp, writeAgents, writeStructuredAgent } from "./helpers.ts";

after(cleanupAll);

type Scenario = { dir: string; base: string; head: string; home: string };

function scenario(): Scenario {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  return { dir, base, head, home };
}

const go = (s: Scenario, maxOutputBytes?: number): Promise<ReviewOutcome> => runReview({ repoDir: s.dir, home: s.home, env: { ...process.env }, base: s.base, head: s.head, maxOutputBytes });

function reviewOf(o: ReviewOutcome) {
  assert.equal(o.kind, "review", o.kind === "refused" ? `${o.code}: ${o.message}` : "");
  if (o.kind !== "review") throw new Error("unreachable");
  return o;
}

function structured(output: "claude-json" | "codex-jsonl", stdout: string, o: AgentSetup = {}): Scenario {
  const s = scenario();
  writeStructuredAgent(s.home, output, stdout, o);
  return s;
}

test("claude-json: 결과 JSON 의 답 글에서 지적을 읽고, 토큰 네 칸·추정 금액을 돌려주며 로그에도 남긴다", async () => {
  const o = reviewOf(await go(structured("claude-json", readFileSync(CLAUDE_SAMPLE, "utf8"))));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  assert.equal(o.review.findings.length, 3);
  assert.equal(o.review.findings.filter((f) => f.required).length, 2);
  assert.deepEqual(o.spend, { usage: { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 }, usd: 0.28472499999999995, costStatus: "estimated" });
  const log = readFileSync(o.logPath, "utf8");
  assert.match(log, /답 모양 claude-json · 사용량 토큰 입력 4 · 출력 992 · 캐시 읽기 52505 · 캐시 쓰기 31796 · 추정 \$0\.2847/);
});

test("codex-jsonl: 마지막 agent_message 에서 지적을 읽고 turn.completed 의 토큰을 돌려준다(금액 모름)", async () => {
  const o = reviewOf(await go(structured("codex-jsonl", readFileSync(CODEX_SAMPLE, "utf8"))));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  assert.equal(o.review.findings.length, 1);
  assert.equal(o.review.findings[0]?.required, true);
  assert.deepEqual(o.spend, { usage: { in: 16765, out: 207, cacheRead: 41088, cacheWrite: 0 }, usd: null, costStatus: "unpriced" });
});

test("구조화 출력의 지적 없음도 지적 없음(승인 아님) - 답 글은 평문 답과 같은 규칙으로 읽는다", async () => {
  const o = reviewOf(await go(structured("codex-jsonl", codexOut({ answer: '{"findings":[]}' }))));
  assert.equal(o.review.status, "succeeded");
  assert.deepEqual(o.review.findings, []);
  assert.equal(o.status.state, "NO_FINDINGS");
  assert.notEqual(o.spend?.usage ?? null, null);
});

test("reject: 평문(text) 프로파일은 답은 읽지만 사용량은 모름 - 0 으로 치지 않는다", async () => {
  const s = scenario();
  writeAgents(s.home, "clean");
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "succeeded");
  assert.deepEqual(o.spend, { usage: null, usd: null, costStatus: "unpriced" });
  assert.match(readFileSync(o.logPath, "utf8"), /답 모양 text · 사용량 토큰 모름/);
});

test("reject: claude-json 이라 적었는데 평문 답(--output-format 없음)이 오면 failed - 지적 없음이 아니다", async () => {
  const s = scenario();
  writeAgents(s.home, "clean", { output: "claude-json" });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /답을 읽지 못했어요: claude 출력에 결과\(type result\)가 없어요/);
  assert.notEqual(o.status.state, "NO_FINDINGS");
  assert.deepEqual(o.spend, { usage: null, usd: null, costStatus: "unpriced" });
});

test("reject: codex-jsonl 이라 적었는데 평문 글이 오면 failed", async () => {
  const s = scenario();
  writeAgents(s.home, "prose", { output: "codex-jsonl" });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /JSON 이 아닌 줄/);
});

test("reject: 결과 JSON 은 멀쩡한데 답 글이 산문이면 failed - 쓴 토큰은 안다", async () => {
  const o = reviewOf(await go(structured("claude-json", claudeOut({ result: "Looks good to me! No issues." }))));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /답을 읽지 못했어요: 답이 JSON 하나가 아니에요/);
  assert.deepEqual(o.spend?.usage, { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 });
});

test("reject: claude 가 오류로 끝난 결과(is_error·error_max_turns)는 failed", async () => {
  const o = reviewOf(await go(structured("claude-json", claudeOut({ subtype: "error_max_turns", is_error: true, result: '{"findings":[]}' }))));
  assert.equal(o.review.status, "failed");
  assert.deepEqual(o.review.findings, [], "지적 0개가 지적 없음으로 남지 않는다");
  assert.match(o.review.notRunReason ?? "", /성공으로 끝내지 않았어요\(error_max_turns, is_error\)/);
});

test("reject: codex 가 turn.failed 를 알리면 앞선 답 글이 있어도 failed, 사용량 모름", async () => {
  const out = codexOut({ answer: '{"findings":[]}', map: (e) => (e.type === "turn.completed" ? { type: "turn.failed", error: { message: "boom" } } : e) });
  const o = reviewOf(await go(structured("codex-jsonl", out)));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /codex 가 실패를 알렸어요: boom/);
  assert.deepEqual(o.spend, { usage: null, usd: null, costStatus: "unpriced" });
});

test("reject: 출력이 상한을 넘어 잘리면 failed 이고 사용량도 모름(앞쪽만 보고 지어내지 않음)", async () => {
  const o = reviewOf(await go(structured("claude-json", readFileSync(CLAUDE_SAMPLE, "utf8")), 1000));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /출력이 상한을 넘었어요/);
  assert.deepEqual(o.spend, { usage: null, usd: null, costStatus: "unpriced" });
});

test("에이전트를 부르지 않은 리뷰(CLI 없음)는 사용량 칸이 null(부르지 않음)", async () => {
  const s = scenario();
  writeAgents(s.home, "clean", { cli: process.platform === "win32" ? "C:\\nope\\no-such-agent.exe" : "/nope/no-such-agent", output: "claude-json" });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "not-run");
  assert.equal(o.spend, null);
  assert.match(readFileSync(o.logPath, "utf8"), /사용량 에이전트를 부르지 않음/);
});

test("지침 지문: 평문 프로파일은 옛 공식 그대로(옛 리뷰가 오래됨이 되지 않음), 답 모양이 바뀌면 지문이 달라진다", () => {
  const home = tmp("orbit-home-");
  writeAgents(home, "clean");
  const text = pickAgent(loadAgents(home), undefined);
  assert.ok(text !== undefined);
  const old = `sha256:${sha256(JSON.stringify({ instructions: INSTRUCTIONS, entry: REVIEW_ENTRY, agent: { name: text.name, cli: text.cli, argv: text.argv, model: text.model } }))}`;
  assert.equal(instructionsFingerprint(text), old);
  assert.notEqual(instructionsFingerprint({ ...text, output: "claude-json" }), old, "답 읽는 법이 바뀌었는데 같은 지문");
  assert.notEqual(instructionsFingerprint({ ...text, output: "claude-json" }), instructionsFingerprint({ ...text, output: "codex-jsonl" }));
});
