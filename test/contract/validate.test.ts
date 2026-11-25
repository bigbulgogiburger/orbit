// 검사기 - 잘못된 OID·이름표 밖 값·점수 칸·필수 칸 누락·잘못된 머지 관측은 거부, 올바른 기록은 통과.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ContractError,
  isIso,
  isOid,
  parseAiReview,
  parseChange,
  parseCheckReceipt,
  parseDecisionEvent,
  parseHumanReview,
  parseMergeGateInput,
  parseMergeObservation,
} from "../../src/contract/validate.ts";
import {
  aiReview,
  answerReceived,
  cardIssued,
  change,
  checkReceipt,
  gateInput,
  humanReview,
  mergeObservation,
} from "./helpers.ts";

type Loose = Record<string, any>;
const loose = <T>(v: T) => v as unknown as Loose;

/** ContractError 이고 path 가 기대값인지까지 본다. */
function rejects(fn: () => unknown, path: string) {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof ContractError, `ContractError 가 아님: ${String(e)}`);
    assert.equal(e.path, path);
    return true;
  });
}

// ── 거부 ──

test("reject: 짧은 OID", () => {
  const c = loose(change());
  c.base.commit = "abc1234";
  rejects(() => parseChange(c), "base.commit");
});

test("reject: 대문자 OID", () => {
  const c = loose(change());
  c.head.tree = "E".repeat(40);
  rejects(() => parseChange(c), "head.tree");
});

test("reject: 출처 이름표 5개 밖 값", () => {
  const o = loose(mergeObservation());
  o.provenance = "trusted";
  rejects(() => parseMergeObservation(o), "provenance");
  // 검사 기록은 self-reported|host-reported 만
  const r = loose(checkReceipt());
  r.provenance = "human-decision";
  rejects(() => parseCheckReceipt(r), "provenance");
});

test("reject: score·grade 같은 모르는 키", () => {
  const r = loose(checkReceipt());
  r.score = 0.9;
  rejects(() => parseCheckReceipt(r), "score");
  const a = loose(aiReview());
  a.subject.grade = "A";
  rejects(() => parseAiReview(a), "subject.grade");
});

test("reject: schemaVersion 누락·0 이 아닌 값", () => {
  const h = loose(humanReview());
  delete h.schemaVersion;
  rejects(() => parseHumanReview(h), "schemaVersion");
  const c = loose(change());
  c.schemaVersion = 1;
  rejects(() => parseChange(c), "schemaVersion");
});

test("reject: answer-received 에 target 누락", () => {
  const a = loose(answerReceived());
  delete a.target;
  rejects(() => parseDecisionEvent(a), "target");
});

test("reject: adapter 에 없는 host", () => {
  const c = loose(change());
  c.adapter = { host: "bitbucket", repo: "x/y", id: 1 };
  rejects(() => parseChange(c), "adapter.host");
});

test("reject: adapter 의 목록 밖 tool·모르는 키", () => {
  const r = loose(checkReceipt());
  r.provenance = "host-reported";
  r.adapter = { host: "gitlab", tool: "prtruth", version: "1", verdict: "PROVEN" };
  rejects(() => parseCheckReceipt(r), "adapter.tool");
  const c = loose(change());
  c.adapter = { host: "github", repo: "x/y", pullRequest: 15, score: 1 };
  rejects(() => parseChange(c), "adapter.score");
});

test("reject: 호스트 증거(adapter)가 있는데 self-reported", () => {
  const r = loose(checkReceipt());
  r.adapter = { host: "github", tool: "prtruth", version: "0.1.0", verdict: "PROVEN" };
  rejects(() => parseCheckReceipt(r), "provenance");
});

test("reject: 머지 모니터링의 짧은 OID", () => {
  const o = loose(mergeObservation());
  o.newOid = "3ad19f3";
  rejects(() => parseMergeObservation(o), "newOid");
});

test("reject: 머지 모니터링의 목록 밖 경로(via)", () => {
  const o = loose(mergeObservation());
  o.via = "force-push";
  rejects(() => parseMergeObservation(o), "via");
});

test("reject: 게이트 입력 안의 오류는 칸 경로로 알려 준다", () => {
  const g = loose(gateInput());
  g.checks[0].subject.tree = "not-an-oid";
  rejects(() => parseMergeGateInput(g), "checks[0].subject.tree");
  const d = loose(gateInput());
  d.decisions[1].type = "answered";
  rejects(() => parseMergeGateInput(d), "decisions[1].type");
});

test("reject: 시각·개수 칸의 잘못된 값", () => {
  const r = loose(checkReceipt());
  r.at = "2026-09-30";
  rejects(() => parseCheckReceipt(r), "at");
  const n = loose(checkReceipt());
  n.report.counts.run = -1;
  rejects(() => parseCheckReceipt(n), "report.counts.run");
});

// ── 통과 ──

test("작은 검사 함수: isOid 는 40·64자 소문자 hex, isIso 는 시각", () => {
  assert.ok(isOid("a".repeat(40)));
  assert.ok(isOid("0".repeat(64)));
  assert.ok(!isOid("a".repeat(41)));
  assert.ok(!isOid("A".repeat(40)));
  assert.ok(isIso("2026-09-30T06:01:16Z"));
  assert.ok(!isIso("2026-13-45T99:99:99Z"));
});

test("통과: 각 기록과 게이트 입력", () => {
  const g = gateInput();
  assert.equal(parseMergeGateInput(g), g);
  assert.equal(parseChange(change()).id, "chg-1");
  assert.equal(parseCheckReceipt(checkReceipt()).result, "passed");
  assert.equal(parseAiReview(aiReview()).status, "succeeded");
  assert.equal(parseHumanReview(humanReview()).verdict, "approve");
  assert.equal(parseDecisionEvent(cardIssued()).type, "card-issued");
  assert.equal(parseDecisionEvent(answerReceived()).type, "answer-received");
  assert.equal(
    parseDecisionEvent({ schemaVersion: 0, type: "expired", cardId: "c", cardVersion: 1, reason: "STALE_PATCH", at: "2026-09-30T11:00:00Z" })
      .type,
    "expired",
  );
});

test("통과: 머지 모니터링 (호스트 없음·mergedTree unknown·via unknown 포함)", () => {
  assert.equal(parseMergeObservation(mergeObservation()).via, "orbit-merge");
  const o = mergeObservation();
  o.mergedTree = "unknown";
  o.via = "unknown";
  o.provenance = "unverified";
  assert.equal(parseMergeObservation(o).mergedTree, "unknown");
});

test("통과: 호스트 칸 - 번호 있는 호스트·구버전 호스트 결손(unknown)·호스트 증거·답", () => {
  const c = change();
  c.kind = "host-change";
  c.adapter = { host: "github", repo: "owner/orbit", pullRequest: 15 };
  assert.equal(parseChange(c).adapter?.host, "github");
  c.adapter = { host: "gitlab", apiVersion: "unknown", project: "unknown", mergeRequestIid: "unknown" };
  assert.equal(parseChange(c).adapter?.host, "gitlab");

  const r = checkReceipt();
  r.provenance = "host-reported";
  r.adapter = {
    host: "github",
    tool: "check-run",
    checkRunId: 109761270706,
    appId: 15368,
    name: "test",
    conclusion: "success",
    completedAt: "2026-09-30T06:01:16Z",
  };
  assert.equal(parseCheckReceipt(r).provenance, "host-reported");
  r.adapter = { host: "github", tool: "commit-status", context: "ci/jenkins", state: "success", updatedAt: "2026-10-16T01:02:03Z" };
  assert.equal(parseCheckReceipt(r).adapter?.host, "github");
  r.adapter = { host: "github", tool: "commit-status", context: "ci/jenkins", state: "unknown", updatedAt: "unknown" };
  assert.equal(parseCheckReceipt(r).adapter?.host, "github");
  // 남는 칸·모양이 다른 시각은 거절
  assert.throws(() => parseCheckReceipt({ ...r, adapter: { host: "github", tool: "commit-status", context: "ci", state: "success", updatedAt: "어제" } }));
  assert.throws(() => parseCheckReceipt({ ...r, adapter: { host: "github", tool: "commit-status", context: "ci", state: "success", updatedAt: "unknown", url: "x" } }));

  const a = answerReceived();
  a.channel = "host";
  a.adapter = { host: "gitlab", kind: "note", apiVersion: "v3", noteId: "unknown" };
  assert.equal(parseDecisionEvent(a).type, "answer-received");
});
