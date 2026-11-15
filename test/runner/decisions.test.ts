// 결정 서랍(decisions.ts) — 발급 멱등·버전, 접수 거절, 중복, 적용·만료, 서랍 검사. git 없이 계약 값(current())과 임시 서랍으로 시험한다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import {
  ANSWERS,
  CARD_STATE_LABEL,
  type CardRecord,
  applyAnswer,
  cardIdOf,
  cardStateOf,
  expireIfStale,
  freshnessOfVersion,
  issueCard,
  listCardIds,
  loadCard,
  loadDecisionEvents,
  loadEffectiveDecisionEvents,
  receiveAnswer,
  targetOf,
} from "../../src/runner/decisions.ts";
import { exclusiveWrite } from "../../src/runner/fsx.ts";
import { type Store, storeFor } from "../../src/runner/store.ts";
import { OID, current } from "../contract/helpers.ts";
import { cleanupAll, tmp } from "./helpers.ts";

after(cleanupAll);

const NOW = new Date("2026-10-01T10:00:00Z");
const later = (min: number): Date => new Date(NOW.getTime() + min * 60_000);
const CARD = cardIdOf("chg-test");
const H1 = "sha256:view-1";
const H2 = "sha256:view-2";
const human = { name: "dhpyun", identityVerified: true as const };

const freshStore = (): Store => storeFor(tmp("orbit-dec-"));
const issue = (store: Store, o: { hash?: string; renew?: boolean; now?: Date } = {}) =>
  issueCard(store, { cardId: CARD, target: targetOf(current()), question: "머지해도 되나요?", options: [...ANSWERS], viewHash: o.hash ?? H1, view: { hash: o.hash ?? H1 }, renew: o.renew ?? false, now: o.now ?? NOW });
const answer = (store: Store, o: { answer?: string; version?: number; seen?: string; cur?: ReturnType<typeof current>; now?: Date } = {}) =>
  receiveAnswer(store, { cardId: CARD, version: o.version ?? 1, answer: o.answer ?? "approve", by: human, channel: "cli", current: o.cur ?? current(), seenViewHash: o.seen ?? H1, now: o.now ?? later(1) });
const rec = (store: Store): CardRecord => {
  const r = loadCard(store, CARD);
  assert.ok(r !== null);
  return r as CardRecord;
};
const files = (store: Store): string[] => (existsSync(join(store.decisions, CARD)) ? readdirSync(join(store.decisions, CARD)).sort() : []);

test("카드 id 는 변경 id 로 정해지고 같은 변경이면 같다", () => {
  assert.match(CARD, /^card-[0-9a-f]{12}$/);
  assert.equal(cardIdOf("chg-test"), CARD);
  assert.notEqual(cardIdOf("chg-other"), CARD);
});

test("발급: 같은 화면이면 같은 버전(멱등), 화면이 달라지면 새 버전, --renew 면 같은 화면이어도 새 버전", () => {
  const s = freshStore();
  assert.deepEqual(issue(s), { kind: "issued", version: 1 });
  assert.deepEqual(issue(s), { kind: "same", version: 1 });
  assert.deepEqual(issue(s, { hash: H2 }), { kind: "issued", version: 2 });
  assert.deepEqual(issue(s, { hash: H2, renew: true }), { kind: "issued", version: 3 });
  const r = rec(s);
  assert.equal(r.latest, 3);
  assert.deepEqual(r.versions.map((v) => v.version), [1, 2, 3]);
  assert.equal(cardStateOf(r, 1), "SUPERSEDED");
  assert.equal(cardStateOf(r, 2), "SUPERSEDED");
  assert.equal(cardStateOf(r, 3), "OPEN");
  assert.deepEqual(listCardIds(s), [CARD]);
  assert.equal(r.versions[0]?.issued.target.headCommit, OID.head);
});

test("발급: amend 로 head 커밋만 바뀌어도(tree·patch-id·정책 그대로) 같은 카드 버전이다", () => {
  const s = freshStore();
  issue(s);
  const amended = current();
  amended.headCommits = [OID.other];
  const r = issueCard(s, { cardId: CARD, target: targetOf(amended), question: "q", options: [...ANSWERS], viewHash: H1, view: {}, renew: false, now: NOW });
  assert.deepEqual(r, { kind: "same", version: 1 });
});

test("접수: 카드 최신 버전·같은 화면·선택지·대상 최신이면 한 건 기록하고 상태가 접수됨이다", () => {
  const s = freshStore();
  issue(s);
  const r = answer(s);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.event.type, "answer-received");
  assert.equal(r.event.answer, "approve");
  assert.deepEqual(r.event.by, human);
  assert.equal(r.event.channel, "cli");
  assert.deepEqual(r.event.target, rec(s).versions[0]?.issued.target);
  assert.equal(cardStateOf(rec(s), 1), "ANSWERED");
  assert.equal(CARD_STATE_LABEL.ANSWERED, "[접수됨·적용 전]");
  assert.deepEqual(files(s), ["v1.answer.json", "v1.issued.json", "v1.view.json"]);
});

test("reject: 카드·버전이 없거나 선택지가 아니거나 본 화면이 다르면 아무것도 쓰지 않고 이유를 말한다", () => {
  const s = freshStore();
  assert.deepEqual(receiveAnswer(s, { cardId: CARD, version: 1, answer: "approve", by: human, channel: "cli", current: current(), seenViewHash: H1, now: NOW }), { ok: false, code: "NO_CARD", message: `카드가 없어요: ${CARD}` });
  issue(s);
  const noVersion = answer(s, { version: 7 });
  assert.ok(!noVersion.ok && noVersion.code === "NO_VERSION");
  const bad = answer(s, { answer: "maybe" });
  assert.ok(!bad.ok && bad.code === "BAD_ANSWER");
  const approveFree = answer(s, { answer: "approve " });
  assert.ok(!approveFree.ok && approveFree.code === "BAD_ANSWER", "자유 문구는 승인이 아니다");
  const view = answer(s, { seen: "sha256:other-view" });
  assert.ok(!view.ok && view.code === "VIEW_CHANGED");
  assert.deepEqual(files(s), ["v1.issued.json", "v1.view.json"], "거절이면 답 파일이 생기지 않는다");
  assert.equal(cardStateOf(rec(s), 1), "OPEN");
});

test("reject: 더 새 카드 버전이 있으면 옛 버전에는 답할 수 없다(STALE_CARD)", () => {
  const s = freshStore();
  issue(s);
  issue(s, { hash: H2 });
  const r = answer(s, { version: 1 });
  assert.ok(!r.ok && r.code === "NOT_LATEST" && r.reason === "STALE_CARD");
  const ok = answer(s, { version: 2, seen: H2 });
  assert.ok(ok.ok);
  assert.deepEqual(files(s).filter((f) => f.includes(".answer.")), ["v2.answer.json"]);
});

test("만료: 변경(tree·patch-id·정책)이 바뀌면 접수를 거절하고 만료 이벤트를 남기며 이후에도 접수되지 않는다", () => {
  const cases: [string, (c: ReturnType<typeof current>) => void, string][] = [
    ["tree", (c) => { c.headTree = OID.other; c.resultTree = OID.other; }, "STALE_TREE"],
    ["patch-id", (c) => { c.patchId = "a".repeat(40); }, "STALE_PATCH"],
    ["정책", (c) => { c.policyFingerprint = "policy-2"; }, "STALE_POLICY"],
  ];
  for (const [name, edit, reason] of cases) {
    const s = freshStore();
    issue(s);
    const c = current();
    edit(c);
    const r = answer(s, { cur: c });
    assert.ok(!r.ok && r.code === "STALE" && r.reason === reason, name);
    assert.equal(cardStateOf(rec(s), 1), "EXPIRED", name);
    assert.deepEqual(files(s).filter((f) => f.includes(".answer.")), [], `${name}: 만료인데 답이 기록됐다`);
    const again = answer(s);
    assert.ok(!again.ok && again.code === "EXPIRED", `${name}: 만료된 카드에 (이제 최신 값이어도) 답이 접수됐다`);
  }
});

test("만료 아님: base 가 움직여도 patch-id·정책이 같으면 카드는 유효하다(계약 결정 5), base 가 그대로면 tree 가 달라야 만료", () => {
  const s = freshStore();
  issue(s);
  const moved = current();
  moved.baseCommit = OID.other2; // base 이동. 단 headTree 도 달라졌지만 base 가 달라서 tree 비교는 하지 않는다.
  moved.headTree = OID.other;
  moved.resultTree = OID.other;
  const r = answer(s, { cur: moved });
  assert.ok(r.ok, "base 가 움직인 변경은 patch-id 가 같으면 승인이 이어진다");
});

test("중복: 같은 카드 버전의 두 번째 답(같은 답이든 다른 답이든)은 이미 처리됨이고 처음 답이 남는다", () => {
  const s = freshStore();
  issue(s);
  const first = answer(s, { answer: "approve" });
  assert.ok(first.ok);
  for (const a of ["approve", "reject", "hold"]) {
    const dup = answer(s, { answer: a, now: later(5) });
    assert.ok(!dup.ok && dup.code === "ALREADY_ANSWERED", a);
  }
  const kept = JSON.parse(readFileSync(join(s.decisions, CARD, "v1.answer.json"), "utf8")) as { answer: string; at: string };
  assert.equal(kept.answer, "approve");
  assert.equal(kept.at, later(1).toISOString());
});

test("적용: 접수된 답을 다시 최신성 조회한 뒤 별도 이벤트로 남기고, 두 번 적용해도 한 건이다", () => {
  const s = freshStore();
  issue(s);
  const none = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) });
  assert.ok(!none.ok && none.code === "NO_ANSWER");
  answer(s);
  const a1 = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) });
  assert.ok(a1.ok && !a1.already);
  if (!a1.ok) return;
  assert.equal(a1.event.type, "answer-applied");
  assert.equal(a1.event.at, later(2).toISOString());
  const a2 = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(9) });
  assert.ok(a2.ok && a2.already && a2.event.at === a1.event.at, "두 번째 적용이 새 이벤트를 만들었다");
  assert.equal(cardStateOf(rec(s), 1), "APPLIED");
  assert.deepEqual(files(s).filter((f) => f.includes(".applied.")), ["v1.applied.json"]);
});

test("적용 전에 변경이 바뀌면 적용하지 않고 만료 이벤트를 남긴다(접수와 적용은 별도)", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  const c = current();
  c.headTree = OID.other;
  c.resultTree = OID.other;
  const r = applyAnswer(s, { cardId: CARD, version: 1, current: c, now: later(3) });
  assert.ok(!r.ok && r.code === "STALE" && r.reason === "STALE_TREE");
  assert.equal(cardStateOf(rec(s), 1), "EXPIRED");
  assert.deepEqual(files(s).filter((f) => f.includes(".applied.")), []);
  const again = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(4) });
  assert.ok(!again.ok && again.code === "EXPIRED", "만료된 카드가 나중에 적용됐다");
});

test("보류(hold)도 접수·적용되지만 승인·거절 이벤트가 아니다 — 선택지는 approve·reject·hold 뿐", () => {
  const s = freshStore();
  issue(s);
  assert.deepEqual(rec(s).versions[0]?.issued.options, ["approve", "reject", "hold"]);
  const r = answer(s, { answer: "hold" });
  assert.ok(r.ok);
  assert.ok(applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) }).ok);
  const events = loadDecisionEvents(s).events;
  assert.deepEqual(events.map((e) => e.type), ["card-issued", "answer-received", "answer-applied"]);
});

test("지연 만료: 대상이 바뀐 뒤 접근하면 만료를 기록하고(한 번만), 멀쩡하거나 이미 적용된 카드는 건드리지 않는다", () => {
  const s = freshStore();
  assert.equal(expireIfStale(s, CARD, current(), later(1)), null, "카드가 없으면 아무 일도 없다");
  issue(s);
  assert.equal(expireIfStale(s, CARD, current(), later(1)), null);
  const c = current();
  c.policyFingerprint = "policy-2";
  assert.equal(expireIfStale(s, CARD, c, later(2)), "STALE_POLICY");
  assert.equal(expireIfStale(s, CARD, c, later(3)), "STALE_POLICY");
  assert.equal(readdirSync(join(s.decisions, CARD)).filter((f) => f.includes("expired")).length, 1);
  const exp = JSON.parse(readFileSync(join(s.decisions, CARD, "v1.expired.json"), "utf8")) as { at: string };
  assert.equal(exp.at, later(2).toISOString(), "만료 기록이 덮어써졌다");

  const s2 = freshStore();
  issue(s2);
  answer(s2);
  applyAnswer(s2, { cardId: CARD, version: 1, current: current(), now: later(2) });
  assert.equal(expireIfStale(s2, CARD, c, later(5)), null, "적용이 끝난 결정은 그 시점의 기록으로 남는다");
});

test("reject: 서랍의 이벤트는 계약 검사를 통과해야 한다 — 깨진 파일·다른 카드 이름·내용 불일치는 숨기지 않고 알리고 움직이지 않는다", () => {
  const s = freshStore();
  issue(s);
  const dir = join(s.decisions, CARD);
  writeFileSync(join(dir, "v1.answer.json"), "{ nope");
  const broken = rec(s);
  assert.deepEqual(broken.invalid, [`${CARD}/v1.answer.json`]);
  const r = answer(s);
  assert.ok(!r.ok && r.code === "CORRUPT");
  assert.ok(!applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: NOW }).ok);
  const reissue = issue(s, { hash: H2 });
  assert.equal(reissue.kind, "refused");

  const s2 = freshStore();
  issue(s2);
  // 다른 카드·다른 버전 이름으로 복사한 이벤트는 내용과 이름이 달라 읽지 않는다.
  writeFileSync(join(s2.decisions, CARD, "v2.issued.json"), readFileSync(join(s2.decisions, CARD, "v1.issued.json"), "utf8"));
  const mismatch = rec(s2);
  assert.deepEqual(mismatch.invalid, [`${CARD}/v2.issued.json`]);
  assert.equal(mismatch.latest, 1);
  assert.equal(mismatch.maxSeen, 2);
  assert.equal(loadDecisionEvents(s2).invalid.length, 1);
});

test("한 번 쓴 이벤트는 덮어쓰이지 않는다(배타적 생성)", () => {
  const dir = tmp("orbit-ex-");
  const f = join(dir, "x.json");
  assert.equal(exclusiveWrite(f, "first"), true);
  assert.equal(exclusiveWrite(f, "second"), false);
  assert.equal(readFileSync(f, "utf8"), "first");
  assert.deepEqual(readdirSync(dir), ["x.json"], "임시 파일이 남았다");
});

test("loadDecisionEvents: 모든 카드의 발급·접수·적용·만료를 순서대로 돌려준다(머지 게이트 입력)", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) });
  const c = current();
  c.headTree = OID.other;
  c.resultTree = OID.other;
  issue(s, { hash: H2, now: later(3) });
  expireIfStale(s, CARD, c, later(4));
  const { events, invalid } = loadDecisionEvents(s);
  assert.deepEqual(invalid, []);
  assert.deepEqual(events.map((e) => `${e.type}#${"cardVersion" in e ? e.cardVersion : "?"}`), ["card-issued#1", "answer-received#1", "answer-applied#1", "card-issued#2", "expired#2"]);
});

// ── Codex 1라운드(ORB-6) 반례: 손상·이미 적용·경쟁·발급 중단·폴백 쓰기 ──

test("게이트 입력: 손상된 파일이 있는 카드는 통째로 빼고 알린다 — 읽지 못한 새 버전 뒤에 옛 적용 승인만 남아 PASS 되지 않는다", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  assert.ok(applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) }).ok);
  assert.equal(loadEffectiveDecisionEvents(s).events.some((e) => e.type === "answer-received"), true, "대조군: 정상 카드의 적용된 승인은 들어간다");
  issue(s, { hash: H2, now: later(3) });
  writeFileSync(join(s.decisions, CARD, "v2.issued.json"), "");
  const r = loadEffectiveDecisionEvents(s);
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.invalid, [`${CARD}/v2.issued.json`]);
});

test("손상은 숨기지 않는다: 발급 이벤트 없는 답·못 읽는 발급 이벤트·폴더 아닌 카드 항목을 알리고, 표식(.claim)·임시 파일은 손상이 아니다", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  writeFileSync(join(s.decisions, CARD, "v1.answer.json.claim"), "");
  assert.deepEqual(rec(s).invalid, [], "표식 파일은 무시한다");
  rmSync(join(s.decisions, CARD, "v1.issued.json"));
  assert.deepEqual(rec(s).invalid, [`${CARD}/v1.answer.json (발급 이벤트가 없어요)`]);
  assert.equal(rec(s).versions.length, 0);

  const s2 = freshStore();
  issue(s2);
  writeFileSync(join(s2.decisions, CARD, "v1.issued.json"), "");
  assert.deepEqual(rec(s2).invalid, [`${CARD}/v1.issued.json`]);

  // 카드 이름 자리에 일반 파일: 그 카드만 손상으로 알리고 다른 카드는 계속 읽힌다.
  const s3 = freshStore();
  issue(s3);
  writeFileSync(join(s3.decisions, "card-file"), "x");
  assert.deepEqual(listCardIds(s3), [CARD, "card-file"].sort());
  assert.deepEqual(loadCard(s3, "card-file")?.invalid, ["card-file (카드 폴더를 읽지 못했어요)"]);
  const r = loadEffectiveDecisionEvents(s3);
  assert.deepEqual(r.events.map((e) => e.type), ["card-issued"]);
  assert.deepEqual(r.invalid, ["card-file (카드 폴더를 읽지 못했어요)"]);
  assert.equal(loadDecisionEvents(s3).events.length, 1);
});

test("이미 적용한 답: 그대로면 이미 적용(already), 대상(정책·tree)이 바뀐 뒤 다시 적용하면 성공이 아니라 STALE 이고 적용 이력은 그대로다", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  assert.ok(applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2) }).ok);
  const again = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(3) });
  assert.ok(again.ok && again.already);
  const policy = current();
  policy.policyFingerprint = "policy-2";
  const byPolicy = applyAnswer(s, { cardId: CARD, version: 1, current: policy, now: later(4) });
  assert.ok(!byPolicy.ok && byPolicy.code === "STALE" && byPolicy.reason === "STALE_POLICY");
  const tree = current();
  tree.headTree = OID.other;
  tree.resultTree = OID.other;
  const byTree = applyAnswer(s, { cardId: CARD, version: 1, current: tree, now: later(5) });
  assert.ok(!byTree.ok && byTree.code === "STALE");
  assert.deepEqual(files(s).filter((f) => f.includes("expired")), [], "이미 적용한 카드는 만료 기록을 새로 쓰지 않는다");
  assert.equal(files(s).includes("v1.applied.json"), true);
});

test("접수·적용 도중 새 카드 버전이 나오면 기록은 대체된 버전의 이력으로 남아도 NOT_LATEST 로 알린다", () => {
  const s = freshStore();
  issue(s);
  const r = receiveAnswer(s, {
    cardId: CARD,
    version: 1,
    answer: "approve",
    by: human,
    channel: "cli",
    current: current(),
    seenViewHash: H1,
    now: later(1),
    beforeWrite: () => {
      issue(s, { hash: H2, now: later(1) });
    },
  });
  assert.ok(!r.ok && r.code === "NOT_LATEST" && r.reason === "STALE_CARD");
  assert.equal(rec(s).latest, 2);
  assert.equal(files(s).includes("v1.answer.json"), true, "기록은 이력으로 남는다");
  assert.deepEqual(loadEffectiveDecisionEvents(s).events.filter((e) => e.type === "answer-received"), [], "접수만 된 답은 게이트 입력에 없다");

  const s2 = freshStore();
  issue(s2);
  answer(s2);
  const a = applyAnswer(s2, {
    cardId: CARD,
    version: 1,
    current: current(),
    now: later(2),
    beforeWrite: () => {
      issue(s2, { hash: H2, now: later(2) });
    },
  });
  assert.ok(!a.ok && a.code === "NOT_LATEST");
});

test("옛 카드 버전: 적용은 NOT_LATEST 로 거절하고 표시용 최신성은 STALE_CARD, 최신 버전은 최신이다", () => {
  const s = freshStore();
  issue(s);
  answer(s);
  issue(s, { hash: H2, now: later(2) });
  const r = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(3) });
  assert.ok(!r.ok && r.code === "NOT_LATEST");
  assert.deepEqual(freshnessOfVersion(rec(s), 1, current()), { fresh: false, reason: "STALE_CARD" });
  assert.deepEqual(freshnessOfVersion(rec(s), 2, current()), { fresh: true });
});

test("발급이 중간에 멈춘 버전(화면만 있음): 같은 화면이면 이어서 끝내고 다른 화면이면 건너뛴다 — 미발급 번호를 돌려주지 않는다", () => {
  const stuck = (store: Store, hash: string): void => {
    assert.equal(exclusiveWrite(join(store.decisions, CARD, "v1.view.json"), JSON.stringify({ hash, view: {} })), true);
  };
  const s = freshStore();
  stuck(s, H1);
  assert.deepEqual(rec(s).incomplete, [{ version: 1, hash: H1 }]);
  assert.deepEqual(rec(s).invalid, []);
  assert.deepEqual(issue(s), { kind: "issued", version: 1 });
  assert.deepEqual(rec(s).incomplete, []);
  assert.deepEqual(rec(s).versions.map((v) => v.version), [1]);
  assert.deepEqual(issue(s), { kind: "same", version: 1 });

  const s2 = freshStore();
  stuck(s2, H1);
  assert.deepEqual(issue(s2, { hash: H2 }), { kind: "issued", version: 2 });
  assert.deepEqual(rec(s2).versions.map((v) => v.version), [2], "v1 은 발급 이벤트가 없어 카드 버전이 아니다");
  assert.deepEqual(rec(s2).invalid, []);
  assert.deepEqual(rec(s2).incomplete, []);

  const s3 = freshStore();
  stuck(s3, H1);
  assert.deepEqual(issue(s3, { renew: true }), { kind: "issued", version: 1 }, "--renew 도 멈춘 같은 화면 버전을 이어서 끝내면 된다");
});

test("하드 링크가 안 되는 파일시스템 폴백: 완성본만 대상 이름으로 나타나고 한 건만 통과하며, 표식만 있으면 이미 처리됨으로 거절한다", () => {
  const dir = tmp("orbit-ex-");
  const f = join(dir, "x.json");
  const noLink = (): void => {
    throw Object.assign(new Error("no link"), { code: "ENOTSUP" });
  };
  assert.equal(exclusiveWrite(f, "first", noLink), true);
  assert.equal(exclusiveWrite(f, "second", noLink), false);
  assert.equal(readFileSync(f, "utf8"), "first");
  assert.deepEqual(readdirSync(dir).sort(), ["x.json", "x.json.claim"], "임시 파일이 남았다");
  const g = join(dir, "y.json");
  writeFileSync(`${g}.claim`, "");
  assert.equal(exclusiveWrite(g, "x", noLink), false, "쓰다 멈춘 표식");
  assert.equal(existsSync(g), false);
});

// ── Codex 2라운드(ORB-6) 반례: 적용 충돌 분기·표식만 남은 폴백 ──

test("적용 충돌: 다른 쪽이 먼저 적용하고 새 카드 버전까지 발급했으면 이미 적용(already) 성공이 아니라 NOT_LATEST 다", () => {
  const apply = (s: Store, extra: { beforeWrite?: () => void } = {}) => applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2), ...extra });
  const s = freshStore();
  issue(s);
  answer(s);
  const r = apply(s, {
    beforeWrite: () => {
      assert.ok(apply(s).ok, "다른 쪽이 먼저 적용");
      issue(s, { hash: H2, now: later(2) });
    },
  });
  assert.ok(!r.ok && r.code === "NOT_LATEST" && r.reason === "STALE_CARD");

  // 대조군: 새 버전 없이 충돌만이면 이미 적용(already)이다.
  const s2 = freshStore();
  issue(s2);
  answer(s2);
  const c = apply(s2, {
    beforeWrite: () => {
      assert.ok(apply(s2).ok);
    },
  });
  assert.ok(c.ok && c.already);
  assert.deepEqual(files(s2).filter((f) => f.includes("applied")), ["v1.applied.json"]);
});

test("적용·접수하다 멈춘 표식(.claim)만 남은 폴백 상태는 처리된 것이 아니다 — 적용은 IN_PROGRESS, 접수는 처리 중 안내로 거절하고 이벤트 파일이 없다", () => {
  const noLink = (): void => {
    throw Object.assign(new Error("no link"), { code: "ENOTSUP" });
  };
  const s = freshStore();
  issue(s);
  answer(s);
  writeFileSync(join(s.decisions, CARD, "v1.applied.json.claim"), "");
  const r = applyAnswer(s, { cardId: CARD, version: 1, current: current(), now: later(2), link: noLink });
  assert.ok(!r.ok && r.code === "IN_PROGRESS");
  assert.equal(files(s).includes("v1.applied.json"), false);
  assert.equal(loadEffectiveDecisionEvents(s).events.some((e) => e.type === "answer-applied"), false);

  const s2 = freshStore();
  issue(s2);
  writeFileSync(join(s2.decisions, CARD, "v1.answer.json.claim"), "");
  const a = receiveAnswer(s2, { cardId: CARD, version: 1, answer: "approve", by: human, channel: "cli", current: current(), seenViewHash: H1, now: later(1), link: noLink });
  assert.ok(!a.ok && a.code === "ALREADY_ANSWERED" && a.message.includes("처리 중"));
  assert.equal(files(s2).includes("v1.answer.json"), false);
});
