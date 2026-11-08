// 계약 연결: 실제 러너가 만든 검사 영수증·AI 리뷰·카드 답을 계약의 머지 판정(judgeMergeGate)에 넣어
// 접수·적용된 사람 승인만 승인으로 보이고, 만료·옛 head·보류·거절·미확인 신원·적용 전 답은 승인이 아님을 확인한다.
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import type { MergeGateInput, Verdict } from "../../src/contract/types.ts";
import { loadReceipts, loadReviews } from "../../src/runner/store.ts";
import { changeOf } from "../../src/runner/change.ts";
import { assessCard } from "../../src/runner/card.ts";
import { readContext } from "../../src/runner/context.ts";
import { loadEffectiveDecisionEvents } from "../../src/runner/decisions.ts";
import { commonDir } from "../../src/runner/git.ts";
import { cardScenario, cleanupAll, commit } from "./helpers.ts";

after(cleanupAll);

type Scn = Awaited<ReturnType<typeof cardScenario>>;

async function orbit(args: string[], s: Scn, interactive: boolean): Promise<number> {
  return main(args, { out: () => undefined, err: () => undefined, cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home }, interactive });
}
const range = (s: Scn, head = s.head): string[] => ["--base", s.base, "--head", head];
const storeOf = async (s: Scn) => {
  const r = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(r.ok);
  if (!r.ok) throw new Error("unreachable");
  return r.ctx.store;
};

/** 지금 상태의 머지 판정. 검사·AI 리뷰·결정 이벤트(적용된 답만)를 서랍에서 읽어 넣는다. */
async function judge(s: Scn, head = s.head): Promise<Verdict> {
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("unreachable");
  const ctx = read.ctx;
  const a = (await assessCard(ctx, s.home));
  assert.ok(a.ok, a.ok ? "" : a.message);
  if (!a.ok) throw new Error("unreachable");
  // AI 리뷰의 지문은 리뷰 때 값을 쓴다(카드의 current 는 검사·결정 비교용이라 지문이 'none').
  const review = loadReviews(ctx.store).reviews[0];
  const current = { ...a.current, diffFingerprint: review?.subject.diffFingerprint ?? "none", instructionsFingerprint: review?.subject.instructionsFingerprint ?? "none" };
  const input: MergeGateInput = {
    schemaVersion: 0,
    change: (await changeOf(ctx)),
    current,
    targetRef: "refs/heads/main",
    expectedTargetOid: ctx.baseCommit,
    requiredScopes: ["test"],
    checks: loadReceipts(ctx.store).receipts,
    aiReviews: loadReviews(ctx.store).reviews,
    humanReviews: [],
    decisions: loadEffectiveDecisionEvents(ctx.store).events,
  };
  return judgeMergeGate(input);
}

async function decided(answer: string, o: { verified?: boolean; apply?: boolean } = {}): Promise<Scn> {
  const s = await cardScenario({ check: "pass", review: "clean" });
  assert.equal(await orbit(["card", "issue", ...range(s)], s, true), 0);
  const code = await orbit(["card", "answer", answer, ...range(s), "--by", "dhpyun", ...(o.verified === false ? ["--unverified"] : [])], s, o.verified !== false);
  assert.equal(code, 0);
  if (o.apply !== false) assert.equal(await orbit(["card", "apply", ...range(s)], s, true), 0);
  return s;
}

test("대조군: 카드 답이 없으면 검사·AI 리뷰가 다 좋아도 보류(AI 지적 없음은 승인이 아님)", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const v = (await judge(s));
  assert.equal(v.verdict, "HOLD");
  assert.deepEqual(v.reasons, ["AI_NOT_APPROVAL"]);
});

test("접수·적용된 신원 확인된 approve 는 승인으로 보인다 — 머지 판정이 PASS", async () => {
  const s = await decided("approve");
  const v = (await judge(s));
  assert.deepEqual(v, { verdict: "PASS", reasons: [] });
});

test("적용 전 답은 효력이 없다: 접수만 된 approve 는 게이트 입력에서 빠져 보류다, 적용하면 PASS", async () => {
  const s = await decided("approve", { apply: false });
  assert.equal((await judge(s)).verdict, "HOLD", "접수만 된 답이 승인으로 쓰였다");
  assert.equal(await orbit(["card", "apply", ...range(s)], s, true), 0);
  assert.equal((await judge(s)).verdict, "PASS");
});

test("신원 미확인(--unverified) approve 는 접수·적용돼도 IDENTITY_UNVERIFIED 로 보류", async () => {
  const s = await decided("approve", { verified: false });
  const v = (await judge(s));
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("IDENTITY_UNVERIFIED"), v.reasons.join(","));
});

test("hold 는 승인이 아니다, reject 는 REJECTED 로 막는다", async () => {
  const hold = (await judge(await decided("hold")));
  assert.equal(hold.verdict, "HOLD");
  assert.equal(hold.reasons.includes("REJECTED"), false);
  assert.ok(hold.reasons.includes("AI_NOT_APPROVAL"), hold.reasons.join(","));
  const reject = (await judge(await decided("reject")));
  assert.equal(reject.verdict, "HOLD");
  assert.ok(reject.reasons.includes("REJECTED"), reject.reasons.join(","));
});

test("변경된 head: 새 커밋이 생기면 옛 승인은 승인으로 쓰이지 않는다(STALE) — 적용했던 답도 마찬가지", async () => {
  const s = await decided("approve");
  assert.equal((await judge(s)).verdict, "PASS", "대조군");
  const newHead = commit(s.dir, { "later.txt": "x\n" }, "later");
  const v = (await judge(s, newHead));
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("STALE"), v.reasons.join(","));
  assert.equal(v.reasons.includes("REJECTED"), false);
});

test("카드 파일이 손상되면 그 카드의 옛 적용 승인도 쓰지 않는다 — 읽지 못한 새 버전이 승인을 무효로 한 것일 수 있다(fail-closed)", async () => {
  const s = await decided("approve");
  assert.equal((await judge(s)).verdict, "PASS", "대조군");
  assert.equal(await orbit(["card", "issue", ...range(s), "--renew"], s, true), 0);
  const cards = join(commonDir(s.dir), "orbit", "decisions");
  const [cardId] = readdirSync(cards);
  writeFileSync(join(cards, cardId as string, "v2.issued.json"), "");
  const v = (await judge(s));
  assert.equal(v.verdict, "HOLD");
  assert.equal(v.reasons.includes("REJECTED"), false);
  const read = loadEffectiveDecisionEvents((await storeOf(s)));
  assert.deepEqual(read.events, []);
  assert.equal(read.invalid.length, 1);
});

test("새 카드 버전(--renew)이 나오면 옛 버전의 승인은 더 이상 승인이 아니다(STALE_CARD)", async () => {
  const s = await decided("approve");
  assert.equal((await judge(s)).verdict, "PASS", "대조군");
  assert.equal(await orbit(["card", "issue", ...range(s), "--renew"], s, true), 0);
  const v = (await judge(s));
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("STALE"), v.reasons.join(","));
});
