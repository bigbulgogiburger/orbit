// ORB-13 Codex 1라운드 지적의 재현 시험 — 외부 diff·textconv 차단, JSON 이스케이프된 비밀, 성공 우선 상태, 변경 ID, CLI 파일 확인.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { readContext } from "../../src/runner/context.ts";
import { commonDir, git, patchIdOf, tryGit } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { type ReviewOutcome, reviewCurrent, runReview } from "../../src/runner/review.ts";
import { reviewStatusOf } from "../../src/runner/review-status.ts";
import { loadReviews, storeFor } from "../../src/runner/store.ts";
import { type AgentSetup, cleanupAll, commit, initRepo, tmp, write, writeAgents } from "./helpers.ts";

after(cleanupAll);

type Scenario = { dir: string; base: string; head: string; home: string };

function scenario(mode: string, agent: AgentSetup = {}): Scenario {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n", "b.txt": "new\n" }, "change");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, mode, agent);
  return { dir, base, head, home };
}

const go = (s: Scenario, env: NodeJS.ProcessEnv = { ...process.env }, base: string = s.base): Promise<ReviewOutcome> =>
  runReview({ repoDir: s.dir, home: s.home, env, base, head: s.head });

function reviewOf(o: ReviewOutcome) {
  assert.equal(o.kind, "review", o.kind === "refused" ? `${o.code}: ${o.message}` : "");
  if (o.kind !== "review") throw new Error("unreachable");
  return o;
}

const saved = (s: Scenario) => loadReviews(storeFor(commonDir(s.dir)));

// ── 저장소 설정의 diff·textconv 프로그램은 리뷰 준비 중에 실행되지 않는다 ──

/** `*.txt` 를 드라이버 probe 로 보내고, 설정에 표식을 남기는 프로그램을 건다. */
function driverRepo(kind: "textconv" | "external") {
  const { dir, head: base } = initRepo({ ".gitattributes": "*.txt diff=probe\n", "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const marks = tmp("orbit-marks-");
  const mark = join(marks, `${kind}.ran`);
  write(marks, { [`${kind}.mjs`]: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "ran");\nconsole.log("x");\n` });
  const prog = `node ${join(marks, `${kind}.mjs`).replace(/\\/g, "/")}`;
  git(dir, ["config", kind === "textconv" ? "diff.probe.textconv" : "diff.external", prog]);
  return { dir, base, head, mark };
}

for (const kind of ["textconv", "external"] as const) {
  test(`설정의 ${kind} 프로그램: patch-id 계산과 리뷰 준비가 실행하지 않는다(대조: 맨 git diff 는 실행한다)`, async () => {
    const r = driverRepo(kind);
    // 대조 — 이 설정이 실제로 프로그램을 부른다는 것을 먼저 확인한다.
    assert.equal(tryGit(r.dir, ["diff", r.base, r.head]).status, 0);
    assert.equal(existsSync(r.mark), true, "대조 실패: 설정이 프로그램을 부르지 않아 이 시험이 의미 없다");
    unlinkSync(r.mark);

    const id = patchIdOf(r.dir, r.base, r.head);
    assert.notEqual(id, "unknown");
    assert.equal(existsSync(r.mark), false, `patch-id 계산이 ${kind} 프로그램을 실행했다`);

    const home = tmp("orbit-home-");
    approveRepo({ home, repoDir: r.dir, now: new Date() });
    writeAgents(home, "clean");
    const o = reviewOf(await runReview({ repoDir: r.dir, home, env: { ...process.env }, base: r.base, head: r.head }));
    assert.equal(o.review.status, "succeeded");
    assert.equal(existsSync(r.mark), false, `리뷰 준비가 ${kind} 프로그램을 실행했다`);
  });
}

// ── 비밀: 값의 JSON 이스케이프 모양도 가린다 ──

test("비밀: 큰따옴표가 든 값이 JSON 안(1겹·2겹)에 들어가도 저장된 기록·로그·지적에 남지 않는다", async () => {
  const SECRET = 'test-"credential"-123456';
  const once = String.raw`test-\"credential\"-123456`;
  const twice = String.raw`test-\\\"credential\\\"-123456`;
  const s = scenario("echo-secret", { arg: "MY_AGENT_KEY", env: ["MY_AGENT_KEY"] });
  const o = reviewOf(await go(s, { ...process.env, MY_AGENT_KEY: SECRET }));
  assert.equal(o.review.status, "succeeded");
  const text = o.review.findings[0]?.text ?? "";
  const log = readFileSync(o.logPath, "utf8");
  const rec = readFileSync(o.reviewPath, "utf8");
  assert.match(text, /\*\*\*/, "지적에 가림 표시가 없다");
  for (const [where, body] of [["지적", text], ["로그", log], ["기록", rec]] as const) {
    for (const form of [SECRET, once, twice]) assert.equal(body.includes(form), false, `${where}에 비밀이 남았다: ${form}`);
  }
  assert.ok(log.includes("***"), "로그에 가림 표시가 없다");
  // 지적 텍스트(속 JSON)를 다시 읽어도 비밀이 복원되지 않는다.
  assert.deepEqual(JSON.parse(text), { nested: "***" });
});

test("비밀: 값이 JSON 으로 5겹 중첩돼 나와도(지적 텍스트 4겹·stdout 5겹) 저장된 어디에도 남지 않는다", async () => {
  const SECRET = 'deep-"secret"-\\path-9876';
  const s = scenario("echo-secret-deep", { arg: "MY_AGENT_KEY", env: ["MY_AGENT_KEY"] });
  const o = reviewOf(await go(s, { ...process.env, MY_AGENT_KEY: SECRET }));
  assert.equal(o.review.status, "succeeded");
  const forms: string[] = [];
  let form = SECRET;
  for (let depth = 0; depth <= 6; depth++) {
    forms.push(form);
    form = JSON.stringify(form).slice(1, -1);
  }
  const text = o.review.findings[0]?.text ?? "";
  assert.match(text, /\*\*\*/);
  for (const [where, body] of [["지적", text], ["로그", readFileSync(o.logPath, "utf8")], ["기록", readFileSync(o.reviewPath, "utf8")]] as const) {
    for (const f of forms) assert.equal(body.includes(f), false, `${where}에 비밀이 남았다: ${f}`);
  }
});

// ── 상태: 나중의 실패가 앞의 유효한 성공을 가리지 않는다(저장된 기록 둘로) ──

test("저장된 기록 둘(성공 → 실패): 이번 실행 결과는 실패지만, 지금 상태(review status 와 같은 계산)는 성공한 쪽이다", async () => {
  const marker = join(tmp(), "once.txt");
  const s = scenario("once", { arg: marker });
  const first = reviewOf(await go(s));
  assert.equal(first.review.status, "succeeded");
  assert.equal(first.status.state, "FINDINGS");
  const second = reviewOf(await go(s));
  assert.equal(second.review.status, "failed");
  assert.equal(second.status.state, "FAILED", "이번 실행의 결과는 실패로 알린다");
  const loaded = saved(s);
  assert.equal(loaded.reviews.length, 2);
  assert.deepEqual(loaded.reviews.map((r) => r.status).sort(), ["failed", "succeeded"]);
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  if (!read.ok) return;
  const profile = pickAgent(loadAgents(s.home), undefined);
  assert.ok(profile !== undefined);
  if (profile === undefined) return;
  const now = reviewStatusOf(loaded.reviews, (await reviewCurrent(read.ctx, profile)));
  assert.equal(now.state, "FINDINGS", "새 실패가 앞의 성공 기록을 가렸다");
  assert.equal(now.reviewId, first.review.id);
});

// ── 변경 ID: 루트 커밋·base 커밋·head tree 로 독립 계산한 값과 같다 ──

test("변경 ID 는 루트 커밋·base 커밋·head tree 로 정해진다(base 가 루트가 아닐 때도)", async () => {
  const { dir, head: root } = initRepo({ "a.txt": "one\n" });
  const mid = commit(dir, { "a.txt": "mid\n" }, "mid");
  const head = commit(dir, { "a.txt": "two\n" }, "tip");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  const o = reviewOf(await runReview({ repoDir: dir, home, env: { ...process.env }, base: mid, head }));
  const tree = git(dir, ["rev-parse", `${head}^{tree}`]).trim();
  const expected = `chg-${createHash("sha256").update(`${root}\n${mid}\n${tree}`).digest("hex").slice(0, 16)}`;
  assert.equal(o.review.changeId, expected);
  // 같은 변경을 다시 리뷰하면 같은 ID 를, 다른 base 로 보면 다른 ID 를 얻는다.
  const again = reviewOf(await runReview({ repoDir: dir, home, env: { ...process.env }, base: mid, head }));
  assert.equal(again.review.changeId, expected);
  const other = reviewOf(await runReview({ repoDir: dir, home, env: { ...process.env }, base: root, head }));
  assert.notEqual(other.review.changeId, expected);
});

// ── CLI 경로: 절대 경로는 파일일 때만 설치된 CLI 로 본다 ──

test("에이전트 cli 가 절대 경로 디렉터리면 미실행(찾지 못했다)이다 — 실행을 시도해 실패로 기록하지 않는다", async () => {
  const s = scenario("clean", { cli: tmp("orbit-notacli-") });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "not-run");
  assert.match(o.review.notRunReason ?? "", /찾지 못했어요/);
});
