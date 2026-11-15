import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import type { AiReview } from "../../src/contract/types.ts";
import { parseAiReview } from "../../src/contract/validate.ts";
import { aiReview } from "../contract/helpers.ts";
import { loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { readContext } from "../../src/runner/context.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { type ReviewOutcome, reviewCurrent, runReview } from "../../src/runner/review.ts";
import { reviewStatusOf } from "../../src/runner/review-status.ts";
import { loadReviews, saveReview, storeFor } from "../../src/runner/store.ts";
import { type AgentSetup, cleanupAll, commit, initRepo, tmp, write, writeAgents } from "./helpers.ts";

after(cleanupAll);

type Scenario = { dir: string; base: string; head: string; home: string };

/** base(a.txt) → head(a.txt 수정 + b.txt 추가). 저장소는 승인돼 있고 가짜 에이전트가 기본이다. */
function scenario(mode: string, agent: AgentSetup = {}, approve = true): Scenario {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n", "b.txt": "new\n" }, "change");
  const home = tmp("orbit-home-");
  if (approve) approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, mode, agent);
  return { dir, base, head, home };
}

const go = (s: Scenario, extra: { env?: NodeJS.ProcessEnv; base?: string; head?: string; agent?: string; maxDiffChars?: number; maxOutputBytes?: number } = {}): Promise<ReviewOutcome> =>
  runReview({ repoDir: s.dir, home: s.home, env: extra.env ?? { ...process.env }, base: extra.base ?? s.base, head: extra.head ?? s.head, agent: extra.agent, maxDiffChars: extra.maxDiffChars, maxOutputBytes: extra.maxOutputBytes });

function reviewOf(o: ReviewOutcome) {
  assert.equal(o.kind, "review", o.kind === "refused" ? `${o.code}: ${o.message}` : "");
  if (o.kind !== "review") throw new Error("unreachable");
  return o;
}

const saved = (s: Scenario) => loadReviews(storeFor(commonDir(s.dir)));
const repoState = (dir: string): string => `${git(dir, ["rev-parse", "HEAD"]).trim()}|${git(dir, ["status", "--porcelain=v1", "--untracked-files=all"])}|${git(dir, ["stash", "list"])}`;

test("지적 없음: 성공 기록을 남기지만 상태 라벨에 '승인 아님'이 붙고 PASS 라는 말이 없다", async () => {
  const s = scenario("clean");
  const o = reviewOf(await go(s));
  const r = o.review;
  assert.equal(r.status, "succeeded");
  assert.deepEqual(r.findings, []);
  assert.equal(r.notRunReason, null);
  assert.equal(o.status.state, "NO_FINDINGS");
  assert.match(o.status.label, /승인 아님/);
  assert.equal(/통과|PASS/.test(o.status.label), false);
  assert.equal(r.provenance, "ai-suggested");
  assert.equal(r.subject.baseCommit, s.base);
  assert.equal(r.subject.headCommit, s.head);
  assert.match(r.subject.diffFingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.match(r.subject.instructionsFingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(r.agent, { cli: "node", model: "unknown" });
  // 서랍에 계약 검사를 통과한 기록 하나와 로그가 있다.
  const loaded = saved(s);
  assert.equal(loaded.invalid.length, 0);
  assert.equal(loaded.reviews.length, 1);
  parseAiReview(JSON.parse(readFileSync(o.reviewPath, "utf8")));
  assert.match(readFileSync(o.logPath, "utf8"), /상태 succeeded/);
});

test("지적 있음: 필수·제안을 구분해 f1·f2 로 기록하고 해결 표시는 비어 있다", async () => {
  const s = scenario("findings");
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "succeeded");
  assert.deepEqual(o.review.findings, [
    { id: "f1", required: true, text: "null 검사가 빠졌다", resolution: null },
    { id: "f2", required: false, text: "이름을 더 분명히", resolution: null },
  ]);
  assert.equal(o.status.state, "FINDINGS");
  assert.deepEqual(o.status.findings, { total: 2, requiredOpen: 1 });
});

test("코드 펜스로 감싼 답도 읽는다", async () => {
  const o = reviewOf(await go(scenario("fenced")));
  assert.equal(o.review.status, "succeeded");
  assert.equal(o.review.findings[0]?.text, "펜스 안의 답");
});

test("해석 실패: 설명만 있는 답은 failed 이고 지적 없음이 아니다", async () => {
  const s = scenario("prose");
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "failed");
  assert.deepEqual(o.review.findings, []);
  assert.match(o.review.notRunReason ?? "", /답을 읽지 못했어요/);
  assert.equal(o.status.state, "FAILED");
  assert.notEqual(o.status.state, "NO_FINDINGS");
});

test("해석 실패: JSON 이 두 덩어리여도 failed 다", async () => {
  const o = reviewOf(await go(scenario("two")));
  assert.equal(o.review.status, "failed");
  assert.equal(o.status.state, "FAILED");
});

test("에이전트가 비정상 종료하면(종료 코드 3) 답이 있어도 failed 다", async () => {
  const o = reviewOf(await go(scenario("exit3")));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /종료 코드 3/);
  assert.deepEqual(o.review.findings, []);
});

test("출력이 상한을 넘으면 failed 다(뒤쪽 답을 믿지 않는다)", async () => {
  const o = reviewOf(await go(scenario("huge"), { maxOutputBytes: 1000 }));
  assert.equal(o.review.status, "failed");
  assert.match(o.review.notRunReason ?? "", /상한/);
});

test("제한 시간을 넘기면 aborted 로 기록하고 프로세스를 끊는다", async () => {
  const s = scenario("hang", { timeoutSec: 10 });
  const started = Date.now();
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "aborted");
  assert.match(o.review.notRunReason ?? "", /제한 시간/);
  assert.equal(o.status.state, "FAILED");
  assert.ok(Date.now() - started < 60_000);
});

test("에이전트 CLI 가 없으면 미실행(사유)으로 기록한다 — 지적 없음이 아니다", async () => {
  const s = scenario("clean", { cli: "orbit-no-such-agent-xyz" });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "not-run");
  assert.match(o.review.notRunReason ?? "", /찾지 못했어요: orbit-no-such-agent-xyz/);
  assert.equal(o.status.state, "NOT_RUN");
});

test("변경이 없으면(base = head) 에이전트를 부르지 않고 미실행으로 기록한다", async () => {
  const marker = join(tmp(), "ran.txt");
  const s = scenario("marker", { arg: marker });
  const o = reviewOf(await go(s, { base: s.head }));
  assert.equal(o.review.status, "not-run");
  assert.match(o.review.notRunReason ?? "", /변경이 없어요/);
  assert.equal(existsSync(marker), false, "변경이 없는데 에이전트가 실행됐다");
});

test("너무 큰 diff 는 잘라서 리뷰하지 않고 에이전트도 부르지 않는다(미실행)", async () => {
  const markerDir = tmp();
  const marker = join(markerDir, "ran.txt");
  const s = scenario("marker", { arg: marker });
  const o = reviewOf(await go(s, { maxDiffChars: 20 }));
  assert.equal(o.review.status, "not-run");
  assert.match(o.review.notRunReason ?? "", /너무 커서/);
  assert.equal(existsSync(marker), false, "큰 diff 인데 에이전트가 실행됐다");
  // 대조: 한계 안이면 실행된다.
  const ok = reviewOf(await go(s));
  assert.equal(ok.review.status, "succeeded");
  assert.equal(existsSync(marker), true);
});

test("읽기 전용 구조: 에이전트는 저장소가 아닌 빈 임시 폴더에서 prompt.md 만 보고, 끝나면 폴더가 지워진다", async () => {
  const s = scenario("probe", { arg: "NOPE" });
  const before = repoState(s.dir);
  const o = reviewOf(await go(s, { env: { ...process.env, GITHUB_TOKEN: "ghp_notforagent1234567890abcdefgh" } }));
  assert.equal(o.review.status, "succeeded");
  const seen = JSON.parse(o.review.findings[0]?.text ?? "{}") as Record<string, unknown>;
  assert.deepEqual(seen.files, ["prompt.md"]);
  assert.equal(seen.hasGit, false);
  assert.equal(seen.hasDiff, true);
  assert.equal(seen.hasInstructions, true);
  assert.equal(String(seen.entry).startsWith("Read the file prompt.md"), true);
  const cwd = String(seen.cwd);
  assert.equal(cwd.toLowerCase().startsWith(s.dir.toLowerCase()), false, "에이전트의 작업 폴더가 저장소 안이다");
  assert.equal(existsSync(cwd), false, "임시 폴더가 남았다");
  assert.equal(repoState(s.dir), before, "리뷰가 저장소를 바꿨다");
});

test("환경: 부모의 토큰은 에이전트에게 가지 않고, 프로파일이 이름을 적은 키만 간다(저장할 땐 가린다)", async () => {
  const KEY = "agent-secret-value-77";
  const s = scenario("probe", { arg: "MY_AGENT_KEY", env: ["MY_AGENT_KEY"] });
  const o = reviewOf(await go(s, { env: { ...process.env, GITHUB_TOKEN: "ghp_notforagent1234567890abcdefgh", MY_AGENT_KEY: KEY } }));
  const text = o.review.findings[0]?.text ?? "";
  const seen = JSON.parse(text) as Record<string, unknown>;
  assert.equal(seen.token, "none", "부모의 GITHUB_TOKEN 이 에이전트에게 갔다");
  assert.equal(seen.agentKey, "***", "명시한 키가 에이전트에게 가지 않았거나 저장할 때 가려지지 않았다");
  assert.equal(text.includes(KEY), false);
  assert.equal(readFileSync(o.logPath, "utf8").includes(KEY), false);
  assert.equal(readFileSync(o.reviewPath, "utf8").includes(KEY), false);
});

test("AI 출력의 셸 명령·패치는 실행·적용되지 않는다(글로만 저장)", async () => {
  const s = scenario("evil");
  const before = repoState(s.dir);
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "succeeded");
  const text = o.review.findings[0]?.text ?? "";
  assert.ok(text.includes("rm -rf /") && text.includes("diff --git"), "글은 그대로 저장돼야 한다");
  for (const dir of [s.dir, process.cwd(), join(s.dir, ".git")]) assert.equal(existsSync(join(dir, "PWNED")), false, `${dir} 에 PWNED 가 생겼다`);
  assert.equal(repoState(s.dir), before, "패치처럼 보이는 글이 작업 폴더에 적용됐다");
  assert.equal(readFileSync(join(s.dir, "a.txt"), "utf8").replace(/\r\n/g, "\n"), "two\n");
});

test("에이전트가 임시 폴더에 만든 연결(junction)을 따라가 내 폴더를 지우지 않는다", async () => {
  const victim = tmp("orbit-victim-");
  write(victim, { "keep/important.txt": "do not delete" });
  const s = scenario("link", { arg: victim });
  const o = reviewOf(await go(s));
  assert.equal(readFileSync(join(victim, "keep", "important.txt"), "utf8"), "do not delete");
  assert.equal(o.review.status, "succeeded");
  assert.equal(o.notes.some((n) => n.includes("정리 못 함")), false, o.notes.join("|"));
});

test("거절: 승인 안 된 저장소·모르는 에이전트·틀린 agents.json 은 기록 없이 거절한다", async () => {
  const a = scenario("clean", {}, false);
  const ra = await go(a);
  assert.equal(ra.kind, "refused");
  if (ra.kind === "refused") assert.equal(ra.code, "NOT_APPROVED");

  const b = scenario("clean");
  const rb = await go(b, { agent: "nope" });
  assert.equal(rb.kind, "refused");
  if (rb.kind === "refused") assert.equal(rb.code, "UNKNOWN_AGENT");

  const c = scenario("clean");
  writeFileSync(join(c.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { fake: { cli: "node", argv: ["a;b"] } } }));
  const rc = await go(c);
  assert.equal(rc.kind, "refused");
  if (rc.kind === "refused") assert.equal(rc.code, "BAD_AGENTS");

  for (const x of [a, b, c]) assert.equal(saved(x).reviews.length, 0);
});

test("새 커밋이 생기면 옛 리뷰는 오래됨(STALE_TREE)이다 — 다른 tree 의 지적을 쓰지 않는다", async () => {
  const s = scenario("findings");
  reviewOf(await go(s));
  const head2 = commit(s.dir, { "c.txt": "more\n" }, "second");
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: head2 }));
  assert.ok(read.ok);
  if (!read.ok) return;
  const profile = pickAgent(loadAgents(s.home), undefined);
  assert.ok(profile !== undefined);
  if (profile === undefined) return;
  const status = reviewStatusOf(saved(s).reviews, (await reviewCurrent(read.ctx, profile)));
  assert.equal(status.state, "STALE");
  assert.equal(status.staleReason, "STALE_TREE");
  assert.equal(status.findings.total, 0, "옛 지적이 현재 근거로 나왔다");
});

test("같은 diff 를 두 번 리뷰하면 기록 둘이 쌓이고 최신 성공이 상태가 된다", async () => {
  const s = scenario("clean");
  reviewOf(await go(s));
  const second = reviewOf(await go(s));
  const loaded = saved(s);
  assert.equal(loaded.reviews.length, 2);
  assert.notEqual(loaded.reviews[0]?.id, loaded.reviews[1]?.id);
  assert.equal(second.status.state, "NO_FINDINGS");
  assert.equal(readdirSync(join(commonDir(s.dir), "orbit", "reviews")).length, 2);
});

test("reject: 서랍은 계약에 안 맞는 리뷰를 거절하고, 깨진 파일은 숨기지 않고 알린다", async () => {
  const s = scenario("clean");
  reviewOf(await go(s));
  const store = storeFor(commonDir(s.dir));
  const bogus = { ...aiReview(), status: "bogus" } as unknown as AiReview;
  assert.throws(() => saveReview(store, bogus));
  const unsafe = { ...aiReview(), id: "../evil" } as AiReview;
  assert.throws(() => saveReview(store, unsafe), /안전하지 않아요/);
  writeFileSync(join(store.reviews, "broken-rev.json"), "{ nope");
  const loaded = loadReviews(store);
  assert.equal(loaded.reviews.length, 1, "깨진 파일이 정상 기록처럼 읽혔다");
  assert.deepEqual(loaded.invalid, ["broken-rev.json"]);
});
