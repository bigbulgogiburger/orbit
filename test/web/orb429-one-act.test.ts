import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../ui/src/lib/api.ts";
import { createOneAct } from "../../ui/src/lib/one-act.ts";
import { approvalAction, approvalDecisionWhy, observeBudgetBlock, repoAction, type DecisionIo } from "../../ui/src/lib/one-act-card.ts";
import type { Approval, CardState, CardVersion } from "../../ui/src/lib/types.ts";
import type { MergeGate } from "../../ui/src/lib/merge-gate.ts";

const time = "2026-11-24T00:00:00Z";
const hash = "seen";
const approval = (kind: string): Approval => ({
  id: "id", cardId: "family", version: 1, kind, subjectKey: "deployment", projectId: "project",
  title: "결정", body: "", status: "open", viewHash: hash, answer: null, options: [], recommend: null,
  answeredAt: null, appliedAt: null, answeredByName: null, identityVerified: null, channel: null,
  applyResult: null, canAnswer: true, canApply: true, expiresAt: null, expiredReason: null, createdAt: time, createdBy: "test",
});

function network(read: (path: string) => unknown, write: (path: string, body: unknown) => unknown) {
  const calls: { path: string; body: unknown }[] = [];
  const io: DecisionIo = {
    get: async <T>(path: string) => read(path) as T,
    post: async <T>(path: string, body?: unknown) => { calls.push({ path, body }); return write(path, body) as T; },
  };
  return { calls, io };
}

for (const [kind, mode, confirm, paths] of [
  ["deploy", "deploy", true, ["/api/approvals/id/answer", "/api/deploy/cards/id/apply"]],
  ["observe-action", "observe", true, ["/api/approvals/id/answer", "/api/approvals/id/apply", "/api/observe/actions/id/execute"]],
  ["skill-activate", undefined, false, ["/api/approvals/id/answer", "/api/approvals/id/apply"]],
] as const) {
  test(`${kind} 행동 수와 실제 요청 순서`, async () => {
    const a = approval(kind);
    let live = a;
    const { calls, io } = network(path => path.endsWith("/execution") ? { execution: null } : live, path => {
      if (path.endsWith("/answer")) return live = { ...a, status: "answered", answer: "approve", answeredAt: time, identityVerified: true, channel: "web" };
      if (path.includes("/deploy/")) return { approvalId: a.id, status: "queued", queueId: 12 };
      if (path.endsWith("/apply")) return live = { ...live, appliedAt: time, status: "applied" };
      return { status: "succeeded", result: "완료" };
    });
    const machine = createOneAct(() => {});
    const action = approvalAction({ card: a, answer: "approve", mode, current: () => live }, io);
    let presses = 1;
    await machine.press(hash, action, confirm);
    if (confirm) {
      assert.equal(calls.length, 0);
      presses += 1;
      await machine.confirm(hash);
    }
    assert.equal(presses, confirm ? 2 : 1);
    assert.deepEqual(calls.map(w => w.path), paths);
    for (const { body } of calls.slice(0, 2)) assert.equal((body as { seenViewHash: string }).seenViewHash, hash);
    assert.equal(machine.state.status, "done");
  });
}

test("접수 직후 새 화면을 알면 일반 적용 요청을 보내지 않아요", async () => {
  const a = approval("skill-activate");
  let live = a;
  const { calls, io } = network(() => live, () => {
    const recorded = { ...a, status: "answered", answer: "approve" } as const;
    live = { ...recorded, viewHash: "new" };
    return recorded;
  });
  const machine = createOneAct(() => {});
  await machine.press(hash, approvalAction({ card: a, answer: "approve", current: () => live }, io), false);
  assert.deepEqual(calls.map(w => w.path), ["/api/approvals/id/answer"]);
  assert.equal(machine.state.status, "stale");
});

test("기존 접수 카드는 현재 해시로 적용만 보내고 접수는 되풀이하지 않아요", async () => {
  const card: CardState = {
    available: true, cardId: "card", viewHash: hash, latest: 1,
    versions: [{ version: 1, state: "ANSWERED", answer: "approve", answeredBy: "owner", identityVerified: true,
      applied: false, expiredReason: null, fresh: true, staleReason: null, issuedViewHash: null }],
  };
  const { calls, io } = network(() => card, () => ({ cardId: "card", version: 1 }));
  const machine = createOneAct(() => {});
  await machine.press(hash, repoAction({ base: "/repo", card, range: {}, answer: "approve", current: () => card }, io), false);
  assert.deepEqual(calls, [{ path: "/repo/card/apply", body: { cardId: "card", version: 1, seenViewHash: hash } }]);
  assert.equal(machine.state.status, "done");
});

test("배포 중 서버가 모두 멈춤을 확인하면 같은 카드에 다음 길을 남겨요", async () => {
  const a = { ...approval("deploy"), status: "answered", answer: "approve" } as const;
  const error = new ApiError(409, { code: "HOLD", message: "ESTOP" });
  const { calls, io } = network(() => a, () => { throw error; });
  const failures: unknown[] = [];
  const machine = createOneAct(() => {});
  await machine.press(hash, approvalAction({ card: a, answer: "approve", mode: "deploy", current: () => a,
    onDeployRefusal: (e, result) => failures.push({ e, result }),
  }, io), true);
  await machine.confirm(hash);
  assert.equal(calls.length, 1);
  const state = machine.state;
  assert.equal(state.status, "failed");
  if (state.status !== "failed") assert.fail("거절 상태가 필요해요.");
  assert.deepEqual(state.feedback?.steps, [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  assert.deepEqual(failures, [{ e: error, result: { status: "failed", feedback: state.feedback } }]);
});

test("배포 요청이 끊기면 기록만 읽고 실행 전용 버튼을 열지 않아요", async () => {
  const a = { ...approval("deploy"), status: "answered", answer: "approve" } as const;
  const { calls, io } = network(path => path.includes("/deploy/") ? { deployments: [{ approvalId: a.id, status: "unknown" }] } : a, () => { throw new Error("network"); });
  const machine = createOneAct(() => {});
  await machine.press(hash, approvalAction({ card: a, answer: "approve", mode: "deploy", current: () => a }, io), true);
  await machine.confirm(hash);
  assert.equal(machine.canExecute(hash), false);
  assert.equal(machine.canResume(hash), false);
  assert.deepEqual(calls.map(w => w.path), ["/api/deploy/cards/id/apply"]);
});

test("viewer·다른 권한·기한·모두 멈춤·예산은 이유를 주고 요청을 보내지 않아요", async () => {
  const a = approval("observe-action");
  for (const [changed, conditions, message] of [
    [{}, { viewer: true }, /보기만/],
    [{ canAnswer: false }, {}, /권한/],
    [{ status: "superseded" }, {}, /카드/],
    [{ expiresAt: time }, {}, /기한/],
    [{}, { estop: true }, /모두 멈춤/],
    [{}, { executionBlock: "예산 한도에 닿았어요." }, /예산/],
  ] as const) {
    const card = { ...a, ...changed };
    const why = (current: Approval) => approvalDecisionWhy(current, "approve", { now: Date.parse(time), ...conditions });
    assert.match(why(card) ?? "", message);
    const { calls, io } = network(() => card, () => assert.fail("막힌 요청을 보냈어요."));
    const machine = createOneAct(() => {});
    await machine.press(hash, approvalAction({ card, answer: "approve", mode: "observe", current: () => card, why }, io), true);
    await machine.confirm(hash);
    assert.equal(calls.length, 0);
  }
  assert.equal(approvalDecisionWhy(approval("deploy"), "approve", { now: 0, executionBlock: "예산 한도에 닿았어요." }), null);
});

test("서버 명령 예산은 확인된 서버의 범위와 기존 예산 상태를 사용해요", () => {
  const count = { scope: "global", scopeId: null, state: "ok", metric: "runs", hardStop: true, unlimited: false, openIncident: null, used: 2, limit: 3, unsettledRuns: 1 };
  assert.match(observeBudgetBlock([count], "project", "agent") ?? "", /예산/);
  assert.match(observeBudgetBlock([{ ...count, scope: "agent", scopeId: "agent", state: "hard" }], "project", "agent") ?? "", /한도/);
  assert.match(observeBudgetBlock([{ ...count, scope: "agent", scopeId: "different", state: "hard" }], "project", "agent") ?? "", /예산.*정/);
  assert.equal(observeBudgetBlock([{ ...count, hardStop: false }], "project", "agent"), null);
  assert.equal(observeBudgetBlock([{ ...count, scope: "project", scopeId: "other", state: "hard" }, { ...count, unlimited: true }], "project", "agent"), null);
});

for (const outcome of ["merge", "human-review", "hold"]) test(`두 번 눌러 같은 카드 해시로 답을 적용하고 게이트를 따라요 (${outcome})`, async () => {
  const humanReview = outcome === "human-review";
  const held = outcome === "hold";
  const base = "/repo";
  const view = { head: "head", base: "base", tree: "tree" } as NonNullable<CardState["view"]>;
  const version = { version: 1, state: "OPEN", answer: null, fresh: true, issuedViewHash: hash } as NonNullable<CardState["versions"]>[number];
  const card: CardState = { available: true, cardId: "card", latest: 1, view, viewHash: hash, versions: [version] };
  const gate: MergeGate = {
    targetRef: "refs/heads/main", targetOid: "base", head: "head", base: "base", headTree: "tree", resultTree: "result",
    gateHash: "gate-before-apply", blockers: [], checkedOut: null, explain: [], reasons: [], notes: [], projectId: "project",
    changeId: "change", policy: null, requiredScopes: [], branches: ["refs/heads/main"], recentMerges: [],
    evidence: {
      check: { state: "PASS", label: "통과", receiptId: null }, ai: { state: "NO_FINDINGS", label: "지적 없음", reviewId: null, reason: null },
      openFindings: [], humanReviews: [], decision: { effective: true, cardId: "card", answer: "approve" },
    }, verdict: "PASS",
  };
  let current = card;
  let reviewed = false;
  const { calls, io } = network(path => {
    if (!path.includes("/merge-gate")) return current;
    if (!current.versions?.[0]?.answer) return startGate;
    if (humanReview && !reviewed) return {
      ...gate, verdict: "HOLD", reasons: ["NO_REVIEW"], gateHash: "gate-without-review",
      evidence: { ...gate.evidence!, check: { ...gate.evidence!.check, receiptId: "check" } },
    };
    return { ...gate, ...(held ? { verdict: "HOLD", explain: [{ text: "필수 지적을 먼저 확인해 주세요." }] } : {}), gateHash: "gate-after-apply", evidence: {
      ...gate.evidence!, check: { ...gate.evidence!.check, receiptId: humanReview ? "check" : null },
      humanReviews: reviewed ? [{ id: "review", verdict: "approve", identityVerified: true, fresh: true }] : [],
    } };
  }, path => {
    if (path.endsWith("/answer")) {
      current = { ...card, versions: [{ ...version, answer: "approve", state: "ANSWERED", identityVerified: true }] };
      return { cardId: "card", version: 1, answer: "approve" };
    }
    if (path.endsWith("/apply")) return { cardId: card.cardId, version: 1, already: false };
    if (path.endsWith("/human-review")) {
      reviewed = true;
      current = { ...current, viewHash: "view-after-my-review" };
      return { id: "review" };
    }
    return { newOid: "new", gateHash: "gate-after-apply", targetRef: gate.targetRef, head: gate.head, base: gate.base };
  });
  const machine = createOneAct(() => {});
  const startGate: MergeGate = humanReview ? { ...gate, gateHash: "gate-without-review", reasons: ["NO_REVIEW"], verdict: "HOLD",
    evidence: { ...gate.evidence!, check: { ...gate.evidence!.check, receiptId: "check" } } } : gate;
  await machine.press(hash, repoAction({ base, card, range: {}, answer: "approve", current: () => current, merge: startGate,
  }, io), true);
  assert.equal(calls.length, 0);
  if (humanReview) {
    const scope = "변경 전체와 회귀 시험 결과를 읽었어요";
    for (const review of [undefined, { read: false, scope }, { read: true, scope: "" }, { read: true, scope: "  " },
      { read: true, scope: "x".repeat(201) }]) {
      await machine.confirm(hash, review);
      assert.equal(machine.state.status, "confirming");
      assert.deepEqual(calls, []);
    }
    await machine.confirm(hash, { read: true, scope });
    assert.equal((calls.find(call => call.path.endsWith("/human-review"))?.body as { checkedScope: string }).checkedScope, scope);
    assert.deepEqual(calls.slice(0, 2).map(call => Object.keys(call.body as object).sort()), [
      ["answer", "cardId", "seenViewHash", "version"], ["cardId", "seenViewHash", "version"],
    ]);
  } else await machine.confirm(hash);
  assert.deepEqual(calls.map(w => w.path), ["/repo/card/answer", "/repo/card/apply", ...(humanReview ? ["/repo/human-review"] : []), ...(held ? [] : ["/repo/merge"])]);
  assert.equal((calls[1]?.body as { seenViewHash: string }).seenViewHash, hash);
  if (held) {
    assert.deepEqual(machine.state, { status: "hold", completed: ["receive", "apply"], step: "execute",
      feedback: { text: "필수 지적을 먼저 확인해 주세요." } });
  } else {
    assert.equal((calls.at(-1)?.body as { seenGateHash: string }).seenGateHash, "gate-after-apply");
    assert.equal(machine.state.status, "done");
  }
});

test("RF1 F1 a stale answer response or changed gate before the first write records zero effects", async () => {
  const view = { head: "head", base: "base", tree: "tree" } as NonNullable<CardState["view"]>;
  const card: CardState = { available: true, cardId: "card", latest: 1, view, viewHash: hash, versions: [
    { version: 1, state: "OPEN", answer: null, fresh: true, issuedViewHash: hash } as CardVersion,
  ] };
  const gate = { ...view, headTree: "tree", gateHash: "seen-gate", targetRef: "refs/heads/main", reasons: [] } as unknown as MergeGate;
  for (const gateMoved of [false, true]) {
    let effects = 0;
    const { calls, io } = network(path => path.includes("/merge-gate") ? { ...gate, gateHash: gateMoved ? "new-gate" : gate.gateHash } : card, path => {
      if (path.endsWith("/answer")) throw new ApiError(409, { code: "CONFLICT", message: "VIEW_CHANGED: 카드 근거가 바뀌었어요." });
      effects++;
      assert.fail("a later write escaped the stale rejection");
    });
    const machine = createOneAct(() => {});
    await machine.press(hash, repoAction({ base: "/repo", card, range: {}, answer: "approve", current: () => card, merge: gate }, io), true);
    await machine.confirm(hash);
    assert.equal(machine.state.status, "stale");
    assert.equal(effects, 0);
    assert.deepEqual(calls, gateMoved ? [] : [{ path: "/repo/card/answer", body: { answer: "approve", cardId: "card", version: 1, seenViewHash: hash } }]);
  }
});

test("RF1 B7: 이미 merge된 변경을 다시 읽을 때 같은 카드의 효력부터 확인해요", async () => {
  const version: CardVersion = { version: 1, state: "APPLIED", answer: "approve", fresh: true, applied: true, identityVerified: true,
    answeredBy: "reviewer", expiredReason: null, staleReason: null, issuedViewHash: hash };
  const view = { head: "head", base: "base", tree: "tree" } as NonNullable<CardState["view"]>;
  const card = { available: true, cardId: "card", latest: 1, viewHash: hash, view, versions: [version] } as CardState;
  const gate: MergeGate = {
    head: view.head, base: view.base, headTree: view.tree, targetOid: view.base,
    gateHash: "merged-gate", targetRef: "refs/heads/main", verdict: "HOLD", reasons: [], evidence: null,
    blockers: [{ code: "ALREADY_MERGED", message: "이미 합친 변경이에요" }],
    mergedRecord: { targetRef: "refs/heads/main", newOid: "new", at: time },
    checkedOut: null, explain: [], notes: [], projectId: "project", resultTree: null, changeId: "change",
    policy: null, requiredScopes: [], branches: ["refs/heads/main"], recentMerges: [],
  };
  let current = card;
  const { calls, io } = network(path => path.includes("/merge-gate") ? gate : current, () => assert.fail("다시 읽는 중에 썼어요"));
  const action = repoAction({ base: "/repo", card, range: {}, answer: "approve", current: () => current, merge: gate }, io);
  const seen = { seenViewHash: hash };
  const reason = "이 변경은 이미 대상 branch 에 들어가 있어요. 이 카드로 한 일인지는 확인하지 못했어요.";
  assert.equal(await action.read(seen), "execute");
  for (const latest of [
    { ...version, state: "OPEN", answer: null, applied: false },
    { ...version, state: "ANSWERED", applied: false },
    { ...version, state: "ANSWERED" },
    { ...version, identityVerified: false },
    { ...version, fresh: false },
    { ...version, answer: "reject" },
  ] as const) {
    current = { ...card, versions: [latest] };
    assert.deepEqual(await action.read(seen), { reached: "unreadable", feedback: { text: reason } });
  }
  current = { ...card, viewHash: "other-view" };
  assert.deepEqual(await action.read(seen), { reached: "unreadable", feedback: { text: reason } });
  assert.equal(calls.length, 0);
});

test("확정 거절 뒤는 상태를 다시 읽기 전까지 다시 보내지 않아요", async () => {
  const a = approval("skill-activate");
  const { calls, io } = network(() => a, () => { throw new ApiError(403, { message: "권한이 없어요" }); });
  const action = approvalAction({ card: a, answer: "approve", current: () => a }, io);
  const machine = createOneAct(() => {});
  await machine.press(hash, action, false);
  await machine.press(hash, action, false);
  assert.equal(calls.length, 1);
  assert.equal(machine.state.status, "failed");
});
