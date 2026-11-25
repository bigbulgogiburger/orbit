import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { CheckReceipt, Current } from "../../src/contract/types.ts";
import { runCheck } from "../../src/runner/check.ts";
import { buildCurrent, readContext } from "../../src/runner/context.ts";
import { git } from "../../src/runner/git.ts";
import { pinPolicy, resolvePolicy } from "../../src/runner/policy.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { STATUS_LABEL, statusOf } from "../../src/runner/status.ts";
import { loadReceipts } from "../../src/runner/store.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);

const REPO = { rootCommit: "a".repeat(40), localName: "demo", hostUrl: null };
const TREE = "b".repeat(40);

function receipt(o: Partial<CheckReceipt> = {}): CheckReceipt {
  return {
    schemaVersion: 0,
    id: "r1",
    changeId: "chg-1",
    provenance: "self-reported",
    subject: { repo: REPO, commit: "c".repeat(40), tree: TREE },
    policy: { fingerprint: "blob:p1", source: "protected-base", protection: "tool-path", minRun: 1, maxSkipped: 0 },
    scope: ["test"],
    commands: [{ cmd: "node tap.mjs", toolVersion: "node v22", exitCode: 0 }],
    report: { format: "tap", parsed: true, sha256: "d".repeat(64), counts: { run: 3, passed: 3, failed: 0, skipped: 0 } },
    maskedFailures: 0,
    worktree: { clean: true, strayPaths: [] },
    runner: { identityVerified: true },
    result: "passed",
    at: "2026-10-01T00:00:00.000Z",
    adapter: null,
    ...o,
  };
}

const current: Current = {
  repo: REPO,
  baseCommit: "e".repeat(40),
  headTree: TREE,
  headCommits: ["c".repeat(40)],
  resultTree: TREE,
  patchId: "f".repeat(40),
  policyFingerprint: "blob:p1",
  diffFingerprint: "none",
  instructionsFingerprint: "none",
};

test("통과: 최신 검사 기록이 통과이고 판정도 PASS 일 때만이다", () => {
  const s = statusOf([receipt()], current);
  assert.equal(s.state, "PASS");
  assert.equal(s.label, STATUS_LABEL.PASS);
  assert.equal(s.receiptId, "r1");
});

test("보류: 결과는 passed 인데 판정이 HOLD 면 통과로 표시하지 않고 이유를 보인다", () => {
  const s = statusOf([receipt({ maskedFailures: 1 })], current);
  assert.equal(s.state, "HOLD");
  assert.ok(s.reasons.includes("MASKED_FAILURE"));
});

test("실패", () => {
  const s = statusOf([receipt({ result: "failed" })], current);
  assert.equal(s.state, "FAILED");
  // '실패 (NO_EVIDENCE)'처럼 증거가 없는 것으로 읽히지 않게 - 실패 영수증의 '통과 증거 없음'은 뺀다(ORB-318 T036). 판정(judge)은 따로 그대로 본다.
  assert.ok(!s.reasons.includes("NO_EVIDENCE"), s.reasons.join(","));
  assert.equal(s.receiptId !== null, true);
});

test("미검증: 보고를 읽지 못해 확인할 수 없는 경우", () => {
  const s = statusOf([receipt({ result: "unknown", report: { format: "tap", parsed: false, sha256: null, counts: "unknown" } })], current);
  assert.equal(s.state, "UNVERIFIED");
});

test("미실행: 검사 기록이 없다", () => {
  const s = statusOf([], current);
  assert.equal(s.state, "NOT_RUN");
  assert.equal(s.receiptId, null);
});

test("미실행: 최신 검사 기록이 not-run 이다", () => {
  assert.equal(statusOf([receipt({ result: "not-run" })], current).state, "NOT_RUN");
});

test("오래됨: head tree 가 바뀌면 옛 검사 기록은 STALE_TREE 다", () => {
  const s = statusOf([receipt()], { ...current, headTree: "9".repeat(40), resultTree: "9".repeat(40) });
  assert.equal(s.state, "STALE");
  assert.equal(s.staleReason, "STALE_TREE");
});

test("오래됨: 정책 지문이 바뀌면 옛 검사 기록은 STALE_POLICY 다", () => {
  const s = statusOf([receipt()], { ...current, policyFingerprint: "blob:p2" });
  assert.equal(s.state, "STALE");
  assert.equal(s.staleReason, "STALE_POLICY");
});

test("다른 저장소의 검사 기록은 보지 않는다", () => {
  const other = receipt({ subject: { repo: { ...REPO, rootCommit: "1".repeat(40) }, commit: "c".repeat(40), tree: TREE } });
  assert.equal(statusOf([other], current).state, "NOT_RUN");
});

test("신선한 검사 기록이 여럿이면 가장 최근 것이 이긴다", () => {
  const older = receipt({ id: "old", at: "2026-10-01T00:00:00.000Z" });
  const newer = receipt({ id: "new", at: "2026-10-01T01:00:00.000Z", result: "failed" });
  const s = statusOf([older, newer], current);
  assert.equal(s.state, "FAILED");
  assert.equal(s.receiptId, "new");
});

test("오래된 것과 신선한 것이 섞이면 신선한 것만 본다", () => {
  const stale = receipt({ id: "stale", at: "2026-10-02T00:00:00.000Z", subject: { repo: REPO, commit: "c".repeat(40), tree: "9".repeat(40) } });
  const fresh = receipt({ id: "fresh", at: "2026-10-01T00:00:00.000Z" });
  assert.equal(statusOf([stale, fresh], current).receiptId, "fresh");
});

// ── 실제 git 에서: 새 커밋·정책 변경 뒤에 옛 영수증이 오래됨으로 바뀐다 ──

test("실제 저장소: 통과 → 새 커밋 뒤 오래됨(STALE_TREE) → 다시 검사하면 통과", async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 2 })));
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const env = { ...process.env };

  const first = await runCheck({ repoDir: dir, home, env });
  assert.equal(first.kind === "receipt" && first.status.state, "PASS");

  const statusNow = async (): Promise<ReturnType<typeof statusOf>> => {
    const r = (await readContext({ repoDir: dir, home }));
    assert.equal(r.ok, true);
    if (!r.ok) throw new Error("unreachable");
    const p = (await resolvePolicy({ repoDir: r.ctx.top, home, rootCommit: r.ctx.repo.rootCommit, baseCommit: r.ctx.baseCommit }));
    assert.equal(p.ok, true);
    if (!p.ok) throw new Error("unreachable");
    return statusOf(loadReceipts(r.ctx.store).receipts, buildCurrent(r.ctx, p.value.contract.fingerprint));
  };

  assert.equal((await statusNow()).state, "PASS");
  commit(dir, { "note.txt": "새 변경" }, "more");
  const stale = (await statusNow());
  assert.equal(stale.state, "STALE");
  assert.equal(stale.staleReason, "STALE_TREE");

  const second = await runCheck({ repoDir: dir, home, env });
  assert.equal(second.kind === "receipt" && second.status.state, "PASS");
  assert.equal((await statusNow()).state, "PASS");
});

test("실제 저장소: 정책을 고정하면 옛 검사 기록은 STALE_POLICY 다", async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 2 })));
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const o = await runCheck({ repoDir: dir, home, env: { ...process.env } });
  assert.equal(o.kind === "receipt" && o.status.state, "PASS");

  const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  pinPolicy(home, root, policyText({ minRun: 2 }));

  const r = (await readContext({ repoDir: dir, home }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const p = (await resolvePolicy({ repoDir: r.ctx.top, home, rootCommit: r.ctx.repo.rootCommit, baseCommit: r.ctx.baseCommit }));
  assert.equal(p.ok, true);
  if (!p.ok) return;
  const s = statusOf(loadReceipts(r.ctx.store).receipts, buildCurrent(r.ctx, p.value.contract.fingerprint));
  assert.equal(s.state, "STALE");
  assert.equal(s.staleReason, "STALE_POLICY");
});
