// ORB-88 r2: command_execution 실패 뒤의 findings=[] 는 성공 리뷰가 아니다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { maskFor } from "../../src/brains/env.ts";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import { assessCard, renderCard } from "../../src/runner/card.ts";
import { changeOf } from "../../src/runner/change.ts";
import { readContext } from "../../src/runner/context.ts";
import { commonDir } from "../../src/runner/git.ts";
import { readStructuredOutput } from "../../src/runner/review-output.ts";
import { runReview } from "../../src/runner/review.ts";
import { loadReceipts, storeFor } from "../../src/runner/store.ts";
import { cardScenario, cleanupAll, codexOut, writeStructuredAgent } from "./helpers.ts";

after(cleanupAll);
const HELPER = "Failed to create unified exec process: helper_unknown_error: setup refresh had errors";
const LOGON = "Failed to create unified exec process: CreateProcessWithLogonW failed: 1385";
const item = (output: string, overrides = {}) => ({ type: "command_execution", status: "failed", exit_code: -1, aggregated_output: output, ...overrides });
const output = (value: object) => `${JSON.stringify({ type: "item.completed", item: value })}\n${codexOut({ answer: '{"findings":[]}' })}`;

test("reject: codex 리뷰 파서는 helper·로그온 실패 뒤 findings=[]·turn.completed 를 성공으로 읽지 않는다", () => {
  for (const reason of [HELPER, LOGON]) {
    const r = readStructuredOutput("codex-jsonl", output(item(reason)));
    assert.equal(r.ok, false, "샌드박스가 시작되지 않았는데 지적 없음으로 읽었다");
    assert.match(r.ok ? "" : r.reason, /샌드박스/);
    const message = r.ok ? "" : r.reason;
    for (const text of ["리뷰 에이전트 설정", "agents.json", "ORBIT_HOME", "%APPDATA%/orbit", "argv 맨 앞", "-c", "windows.sandbox=unelevated", "격리 약함"]) assert.ok(message.includes(text), `${text}: ${message}`);
    assert.equal(message.includes("두뇌 설정"), false, "리뷰가 읽지 않는 두뇌 설정을 안내했다");
  }
  for (const value of [item(`prefix ${HELPER}`), item(`${HELPER}\nnoise`), item(`${HELPER}\n`), item(HELPER, { exit_code: 0 }), item(HELPER, { exit_code: 1 }), item(HELPER, { status: "completed" }), { type: "agent_message", text: HELPER }])
    assert.equal(readStructuredOutput("codex-jsonl", output(value)).ok, true, JSON.stringify(value));
});

test("reject: codex 리뷰 실패는 저장·카드·머지 게이트에서도 지적 없음이 아니며 비밀은 남지 않는다", async () => {
  const secret = "sk-orb88-review-fake-secret-0123456789";
  const s = await cardScenario();
  writeStructuredAgent(s.home, "codex-jsonl", output(item(`${HELPER}: ${secret}`)));
  const o = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, env: { ...process.env, OPENAI_API_KEY: secret } });
  assert.equal(o.kind, "review");
  if (o.kind !== "review") throw new Error("리뷰 기록 없음");
  assert.equal(o.review.status, "failed");
  assert.equal(o.status.state, "FAILED");
  assert.equal(JSON.stringify(o).includes(secret), false);
  for (const path of [o.reviewPath, o.logPath]) assert.equal(readFileSync(path, "utf8").includes(secret), false);
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("문맥 없음");
  const card = (await assessCard(read.ctx, s.home));
  assert.ok(card.ok);
  if (!card.ok) throw new Error("카드 없음");
  assert.equal(card.view.ai.state, "FAILED");
  assert.equal(JSON.stringify(card).includes(secret), false);
  const screen = renderCard(card.view, { version: 1, state: "OPEN", fresh: { fresh: true }, answer: null, applied: null, expiredReason: null });
  assert.equal(screen.includes(secret), false);
  const current = { ...card.current, diffFingerprint: o.review.subject.diffFingerprint, instructionsFingerprint: o.review.subject.instructionsFingerprint };
  const gate = judgeMergeGate({ schemaVersion: 0, change: (await changeOf(read.ctx)), current, targetRef: "refs/heads/main", expectedTargetOid: s.base, requiredScopes: ["test"], checks: loadReceipts(storeFor(commonDir(s.dir))).receipts, aiReviews: [o.review], humanReviews: [], decisions: [] });
  assert.equal(gate.verdict, "HOLD");
  assert.ok(gate.reasons.includes("AI_REVIEW_FAILED"), gate.reasons.join(","));
  assert.equal(gate.reasons.includes("AI_NOT_APPROVAL"), false, "실패 리뷰를 성공 증거로 썼다");
});

test("reject: 리뷰 파서도 비밀을 가린 뒤 이유 글을 제한한다", () => {
  const secret = "sk-orb88-parser-fake-secret-0123456789";
  const r = readStructuredOutput("codex-jsonl", output(item(`${HELPER}: ${secret} ${"x".repeat(1000)}`)), maskFor({ OPENAI_API_KEY: secret }));
  assert.equal(r.ok, false);
  assert.equal(JSON.stringify(r).includes(secret), false);
  assert.ok(!r.ok && r.reason.length <= 500);
});
