// #74: 다른 목록 조회 없이도 기한 지난 미적용 새 카드는 현재 적용된 결정 기억을 가리지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, getApproval, issueApproval, receiveApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { contextFor } from "../../src/core/hooks.ts";
import { collectDecisions, ensureFresh, ensureMemory } from "../../src/memory/memory.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);
registerApprovalKind("memory-expiry-test", { label: "메모리 기한 시험", apply: () => "적용함" });

function world(disk = false) {
  let time = Date.parse("2026-10-17T00:00:00.000Z");
  const home = tmp("orbit-memory-expiry-");
  const app = makeApp({ home, db: openDb(disk ? home : ":memory:"), env: {}, now: () => new Date(time) });
  ensureAudit(app);
  ensureOrg(app);
  ensureMemory(app);
  const owner = addPerson(app, { name: "주인" }, "test").id;
  const projectId = createProject(app, { name: "배포 창" }, "test").id;
  const issue = (body: string) => issueApproval(app, { kind: "memory-expiry-test", subjectKey: `${projectId}:deploy`, projectId, title: "배포 결정", body, ttlSec: 60, createdBy: "test" });
  const answer = (card: Approval, value = "approve") => receiveApproval(app, { id: card.id, answer: value, personId: owner, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  const ctx = () => contextFor(app, { projectId, agentId: null, query: "배포" }).text;
  const old = issue("OLD74_MARK: 현재 배포 결정");
  answer(old);
  applyApproval(app, old.id, "test");
  collectDecisions(app);
  assert.match(ctx(), /OLD74_MARK/, "양성 대조: 현재 적용 결정이 없다");
  return { app, projectId, issue, answer, ctx, set: (ms: number) => void (time = ms) };
}

for (const delta of [-1, 0, 1]) {
  test(`결정 메모리: 새 열린 카드의 기한 ${delta}ms - 정각부터 옛 적용 결정 유지 (#74)`, () => {
    const w = world();
    try {
      const newer = w.issue("EXPIRED74_MARK: 미적용 새 배포 결정");
      w.set(Date.parse(newer.expiresAt as string) + delta);
      assert.equal(getApproval(w.app, newer.id).status, "open", "목록 조회나 별도 sweep 없이 재현해야 한다");
      const text = w.ctx();
      if (delta < 0) assert.doesNotMatch(text, /OLD74_MARK/, "기한 안 열린 새 판은 기존처럼 옛 결정을 가린다");
      else assert.match(text, /OLD74_MARK/, "기한 지난 미적용 새 판이 현재 적용 결정을 가렸다");
      assert.doesNotMatch(text, /EXPIRED74_MARK/, "미적용·만료 카드 본문은 결정 메모리가 아니다");
    } finally {
      w.app.db.close();
    }
  });
}

test("결정 메모리: 승인 접수만 된 새 판도 기한이 지나면 옛 적용 결정을 가리지 않는다 (#74)", () => {
  const w = world();
  try {
    const newer = w.issue("EXPIRED74_MARK: 접수만 된 배포 결정");
    w.answer(newer);
    w.set(Date.parse(newer.expiresAt as string));
    assert.equal(getApproval(w.app, newer.id).status, "answered");
    const text = w.ctx();
    assert.match(text, /OLD74_MARK/);
    assert.doesNotMatch(text, /EXPIRED74_MARK/);
  } finally {
    w.app.db.close();
  }
});

test("결정 메모리: 새 판을 승인·적용하면 새 결정만 남고, 적용 뒤 답변 기한이 지나도 유지된다 (#74)", () => {
  const w = world();
  try {
    const newer = w.issue("NEW74_MARK: 새로 적용할 배포 결정");
    w.answer(newer);
    applyApproval(w.app, newer.id, "test");
    w.set(Date.parse(newer.expiresAt as string) + 1);
    const text = w.ctx();
    assert.match(text, /NEW74_MARK/);
    assert.doesNotMatch(text, /OLD74_MARK/);
  } finally {
    w.app.db.close();
  }
});

test("결정 메모리: 거절 접수도 열린 새 판처럼 옛 결정을 가리고, 기한이 지나면 옛 결정이 돌아온다 (#74)", () => {
  const w = world();
  try {
    const newer = w.issue("REJECTED74_MARK: 거절할 새 배포 결정");
    w.answer(newer, "reject");
    const received = w.ctx();
    assert.doesNotMatch(received, /OLD74_MARK|REJECTED74_MARK/, "접수만 된 거절은 열린 새 판과 같게 옛 결정을 가린다");
    w.set(Date.parse(newer.expiresAt as string));
    assert.equal(getApproval(w.app, newer.id).status, "answered", "목록 조회 없이 접수 상태의 기한 경과를 재현한다");
    const expired = w.ctx();
    assert.match(expired, /OLD74_MARK/, "미적용 거절의 기한이 지나면 옛 적용 결정이 돌아와야 한다");
    assert.doesNotMatch(expired, /REJECTED74_MARK/);
  } finally {
    w.app.db.close();
  }
});

test("결정 메모리: 거절을 적용하면 옛 승인 효력이 없어지고, 그 뒤 기한이 지나도 돌아오지 않는다 (#74)", () => {
  const w = world();
  try {
    const newer = w.issue("REJECTED74_MARK: 적용할 거절");
    w.answer(newer, "reject");
    applyApproval(w.app, newer.id, "test");
    assert.doesNotMatch(w.ctx(), /OLD74_MARK|REJECTED74_MARK/, "적용된 거절은 옛 승인 효력을 없앤다");
    w.set(Date.parse(newer.expiresAt as string) + 1);
    assert.doesNotMatch(w.ctx(), /OLD74_MARK|REJECTED74_MARK/, "적용된 거절은 미적용 카드의 기한 만료와 다르다");
  } finally {
    w.app.db.close();
  }
});

test("결정 메모리: 다른 연결의 쓰기 잠금과 다른 프로젝트 만료 카드가 있어도 빠르게 현재 결정을 유지한다 (#74)", (t) => {
  const w = world(true);
  const writer = openDb(w.app.home);
  try {
    const projectId = createProject(w.app, { name: "다른 배포 창" }, "test").id;
    const unrelated = issueApproval(w.app, { kind: "memory-expiry-test", subjectKey: `${projectId}:deploy`, projectId, title: "다른 프로젝트 결정", body: "UNRELATED74_MARK", ttlSec: 60, createdBy: "test" });
    w.set(Date.parse(unrelated.expiresAt as string));
    // 검색 색인의 주기적 건강 검사는 잠금 전에 마친다. 만료 카드는 그대로 둔 채 결정 재확인의 쓰기를 검증한다.
    ensureFresh(w.app, w.projectId);
    writer.exec("BEGIN IMMEDIATE");
    try {
      const start = performance.now();
      const text = w.ctx();
      const elapsedMs = performance.now() - start;
      t.diagnostic(JSON.stringify({ elapsedMs, oldIncluded: text.includes("OLD74_MARK") }));
      assert.ok(elapsedMs < 1000, `문맥 생성이 쓰기 잠금을 기다렸다: ${elapsedMs}ms`);
      assert.match(text, /OLD74_MARK/, "다른 프로젝트 만료 카드가 현재 적용 결정을 가렸다");
      assert.doesNotMatch(text, /UNRELATED74_MARK/);
    } finally {
      writer.exec("ROLLBACK");
    }
  } finally {
    writer.close();
    w.app.db.close();
  }
});

test("결정 메모리: 기한 지난 새 판을 판정해도 카드·감사·사건과 DB 쓰기 수는 바뀌지 않는다 (#74)", () => {
  for (const answer of [null, "approve", "reject"]) {
    const w = world();
    try {
      const newer = w.issue("EXPIRED74_MARK: 기한 지난 미적용 배포 결정");
      if (answer !== null) w.answer(newer, answer);
      w.set(Date.parse(newer.expiresAt as string));
      ensureFresh(w.app, w.projectId);
      const snapshot = () => ({
        cards: w.app.db.prepare("SELECT * FROM approvals ORDER BY id").all(),
        audit: w.app.db.prepare("SELECT count(*) AS n FROM audit").get(),
        events: w.app.db.prepare("SELECT count(*) AS n FROM events").get(),
        changes: w.app.db.prepare("SELECT total_changes() AS n").get(),
      });
      const before = snapshot();
      const text = w.ctx();
      assert.deepEqual(snapshot(), before, `문맥 생성이 DB를 바꿨다: ${answer ?? "open"}`);
      assert.match(text, /OLD74_MARK/);
      assert.doesNotMatch(text, /EXPIRED74_MARK/);
    } finally {
      w.app.db.close();
    }
  }
});
