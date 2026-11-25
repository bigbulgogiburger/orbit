import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { CODEX_WEAK_ISOLATION } from "../../src/brains/types.ts";
import { ContractError, parseAiReview } from "../../src/contract/validate.ts";
import { REVIEW_ENTRY, commandLineOf, loadAgents } from "../../src/runner/agents.ts";
import { commonDir } from "../../src/runner/git.ts";
import { runReview } from "../../src/runner/review.ts";
import { loadReviews, storeFor } from "../../src/runner/store.ts";
import { cardScenario, cleanupAll } from "./helpers.ts";
import { writeCodexReview } from "./codex-review-fixture.ts";

after(cleanupAll);
const execution = { windowsSandbox: "unelevated" as const, isolationWarning: CODEX_WEAK_ISOLATION };

// 계약은 도구 중립이다 - 실행 방식(Windows 샌드박스 선택)은 AiReview 계약 칸이 아니므로 검사기가 모르는 키로 거절한다(#89).
test("ORB89: 계약 검사기는 AiReview 의 execution 칸을 모르는 키로 거절한다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  writeCodexReview(s.home, true);
  const result = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, env: process.env });
  assert.ok(result.kind === "review");
  assert.doesNotThrow(() => parseAiReview(result.review));
  assert.throws(() => parseAiReview({ ...result.review, execution }), ContractError);
});

test("ORB89 r4: 실행 정보는 반환값·로그에만 남기고 저장된 AiReview 에 새 칸을 만들지 않는다", async () => {
  for (const weak of [true, false]) {
    const s = await cardScenario({ check: "none", review: "none" });
    writeCodexReview(s.home, weak);
    const profile = loadAgents(s.home).byName.get("codex");
    assert.ok(profile);
    const result = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, env: process.env });
    assert.ok(result.kind === "review");
    assert.equal(result.review.status, "succeeded", result.review.notRunReason ?? "");
    assert.deepEqual(result.execution, weak ? execution : undefined);
    assert.equal(Object.hasOwn(result.review, "execution"), false);
    const saved = loadReviews(storeFor(commonDir(s.dir)));
    assert.deepEqual(saved.invalid, []);
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(result.reviewPath, "utf8")), "execution"), false);
    assert.ok(saved.reviews.some((r) => r.id === result.review.id));
    const commandLine = readFileSync(result.logPath, "utf8").split("\n").find((line) => line.startsWith("$ "));
    assert.ok(commandLine);
    const argv = JSON.parse(readFileSync(join(dirname(profile.cli), "seen.json"), "utf8")) as string[];
    assert.equal(argv.at(-1), REVIEW_ENTRY);
    assert.equal(argv.filter((a) => a === "windows.sandbox=unelevated").length, weak ? 1 : 0);
    if (weak) assert.equal(argv[argv.indexOf("windows.sandbox=unelevated") - 1], "-c");
    assert.equal(commandLine, `$ ${commandLineOf({ ...profile, argv: argv.slice(0, -1) }, process.platform)}`);
  }
});

test("ORB89 r3: 실행 중 agents.json 이 기본값으로 바뀌어도 실행 당시 리뷰 선택을 보존한다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  writeCodexReview(s.home, true, true);
  const result = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, env: process.env });
  assert.equal(loadAgents(s.home).byName.get("codex")?.argv[0], "exec");
  assert.ok(result.kind === "review");
  assert.deepEqual(result.execution, execution);
});

test("ORB89 r3: 리뷰 에이전트를 부르지 않은 기록에는 실행 경고를 만들지 않는다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  writeCodexReview(s.home);
  let called = false;
  const result = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.base, env: process.env, onExecution: () => { called = true; } });
  assert.ok(result.kind === "review");
  assert.equal(result.review.status, "not-run");
  assert.equal(result.execution, undefined);
  assert.equal(called, false);
});
