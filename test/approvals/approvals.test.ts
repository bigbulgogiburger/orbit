// 승인 카드 상태기계 - 화면 해시에 묶인 답, 접수 ≠ 적용, 적용 직전 낡음 판정, 만료, 효력은 적용된 승인만.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";
import { type Approval, DEFAULT_OPTIONS, applyApproval, approvalEffectLive, approvalMemoryText, approvedFor, cardIdFor, getApproval, issueApproval, listApprovals, receiveApproval, registerApprovalKind, sweepExpired } from "../../src/approvals/approvals.ts";
import { type App, makeApp } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";

const code = (c: string) => (e: unknown) => e instanceof OrbitError && e.code === c;

// 시험 종류: 낡음 판정·효과를 시험이 조종한다.
const ctl = { stale: null as string | null, throwApply: false, effects: [] as string[] };
registerApprovalKind("test-gate", {
  label: "시험 문",
  staleReason: () => ctl.stale,
  apply: (_app, a) => {
    if (ctl.throwApply) throw new Error("효과 내다 실패");
    ctl.effects.push(a.id);
    return "효과를 냈다";
  },
});
registerApprovalKind("test-nostale", { label: "낡음 판정 없는 종류", apply: () => null });
const live = { value: true, throws: false };
registerApprovalKind("test-live", {
  label: "효과가 카드 밖에서 풀리는 종류",
  apply: () => "켰다",
  effectLive: () => {
    if (live.throws) throw new Error("판정 실패");
    return live.value;
  },
});

beforeEach(() => {
  ctl.stale = null;
  ctl.throwApply = false;
  ctl.effects = [];
});

function world() {
  let t = Date.parse("2026-10-13T00:00:00.000Z");
  const app: App = makeApp({ home: "unused-home", db: openDb(":memory:"), env: {}, now: () => new Date(t) });
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자" }, "test");
  const viewer = addPerson(app, { name: "구경꾼", role: "viewer" }, "test");
  const project = createProject(app, { name: "프로젝트A" }, "test");
  const issue = (over: Partial<Parameters<typeof issueApproval>[1]> = {}): Approval =>
    issueApproval(app, { kind: "test-gate", subjectKey: "subj-1", projectId: project.id, title: "열까요?", body: "본문", createdBy: "test", ...over });
  const answer = (a: Approval, ans: string, o: { personId?: string; hash?: string; verified?: boolean; channel?: "web" | "cli" | "messenger" } = {}): Approval =>
    receiveApproval(app, { id: a.id, answer: ans, personId: o.personId ?? owner.id, seenViewHash: o.hash ?? a.viewHash, channel: o.channel ?? "web", identityVerified: o.verified ?? true });
  return { app, owner, approver, viewer, project, issue, answer, tick: (sec: number) => (t += sec * 1000) };
}

test("approvalEffectLive - 판정을 두지 않은 종류는 살아 있음 · 둔 종류는 그 답 · 판정이 던지면 살아 있다고 치지 않는다", () => {
  const w = world();
  const plain = w.issue();
  assert.equal(approvalEffectLive(w.app, plain), true);
  const card = w.issue({ kind: "test-live", subjectKey: "live-1" });
  live.value = true;
  live.throws = false;
  assert.equal(approvalEffectLive(w.app, card), true);
  live.value = false;
  assert.equal(approvalEffectLive(w.app, card), false);
  live.value = true;
  live.throws = true;
  assert.equal(approvalEffectLive(w.app, card), false);
  live.throws = false;
});

test("approvalMemoryText - 기본은 카드 본문/기존 메모리, 종류별 글은 카드 원문을 바꾸지 않고 선택한다", () => {
  const w = world();
  const plain = w.issue();
  assert.equal(approvalMemoryText(plain), plain.body);
  assert.equal(approvalMemoryText(plain, "기존에 가려 저장한 메모리"), "기존에 가려 저장한 메모리");
  registerApprovalKind("test-memory-text", { label: "메모리 글 시험", apply: () => null, memoryText: (a) => `메모리용: ${a.title}` });
  const card = w.issue({ kind: "test-memory-text", subjectKey: "memory-text", body: "사람 검토 전용 본문" });
  assert.equal(approvalMemoryText(card), `메모리용: ${card.title}`);
  assert.equal(approvalMemoryText(card, "원문 사본"), `메모리용: ${card.title}`);
  assert.equal(getApproval(w.app, card.id).body, "사람 검토 전용 본문");
});

test("reject: 메모리용 글 생성 실패는 카드 본문이나 기존 메모리로 대신하지 않는다", () => {
  const w = world();
  registerApprovalKind("test-memory-throws", { label: "메모리 글 실패", apply: () => null, memoryText: () => { throw new Error("메모리 글 생성 실패"); } });
  const card = w.issue({ kind: "test-memory-throws", subjectKey: "memory-throws" });
  assert.throws(() => approvalMemoryText(card), /메모리 글 생성 실패/);
  assert.throws(() => approvalMemoryText(card, "기존 원문 사본"), /메모리 글 생성 실패/);
});

// ── cardId ──────────────────────────────────────────
test("cardIdFor = 'apr-' + sha256(kind:subjectKey) 앞 12자", () => {
  const want = `apr-${createHash("sha256").update("test-gate:subj-1").digest("hex").slice(0, 12)}`;
  assert.equal(cardIdFor("test-gate", "subj-1"), want);
  assert.notEqual(cardIdFor("test-gate", "subj-2"), want);
  assert.notEqual(cardIdFor("test-nostale", "subj-1"), want);
  const w = world();
  assert.equal(w.issue().cardId, want);
});

test("reject: 종류 이름에 ':'·대문자·공백을 못 넣는다(kind:subject 경계가 흐려지지 않게)", () => {
  for (const k of ["a:b", "Test", "has space", "x", "1abc", "-x", `a${"b".repeat(40)}`]) assert.throws(() => registerApprovalKind(k, { label: "x", apply: () => null }), /모양/, k);
});

// ── 발급 ────────────────────────────────────────────
test("reject: 모르는 종류는 발급하지 않는다", () => {
  const w = world();
  assert.throws(() => w.issue({ kind: "no-such-kind" }), code("BAD_INPUT"));
});

test("같은 화면으로 다시 발급하면 같은 카드(같은 id·버전 1)를 돌려준다", () => {
  const w = world();
  const a = w.issue();
  const b = w.issue();
  assert.equal(b.id, a.id);
  assert.equal(b.version, 1);
  assert.equal(listApprovals(w.app, { kind: "test-gate" }).length, 1);
  assert.deepEqual(a.options, [...DEFAULT_OPTIONS]);
  assert.equal(a.status, "open");
});

test("화면이 바뀌면 옛 버전은 superseded, 새 버전(같은 cardId·버전 2)이 열린다 - 옛 화면의 답은 받지 않는다", () => {
  const w = world();
  const v1 = w.issue();
  const v2 = w.issue({ body: "바뀐 본문" });
  assert.notEqual(v2.id, v1.id);
  assert.equal(v2.cardId, v1.cardId);
  assert.equal(v2.version, 2);
  assert.notEqual(v2.viewHash, v1.viewHash);
  const old = getApproval(w.app, v1.id);
  assert.equal(old.status, "superseded");
  assert.equal(old.expiredReason, "view-changed");
  assert.throws(() => w.answer(v1, "approve"), code("CONFLICT"), "닫힌 옛 버전에 답했다");
  assert.throws(() => w.answer(v2, "approve", { hash: v1.viewHash }), code("CONFLICT"), "옛 화면 해시로 새 버전에 답했다");
  assert.equal(w.answer(v2, "approve").status, "answered");
});

test("이미 답이 접수된 카드는 화면이 바뀌어도 바꾸지 않는다(적용 때 다시 확인)", () => {
  const w = world();
  const v1 = w.issue();
  w.answer(v1, "approve");
  const again = w.issue({ body: "바뀐 본문" });
  assert.equal(again.id, v1.id);
  assert.equal(again.status, "answered");
  assert.equal(again.body, "본문");
});

// ── 접수 ────────────────────────────────────────────
test("reject: 본 화면 해시가 발급 화면과 다르면 접수하지 않는다", () => {
  const w = world();
  const a = w.issue();
  assert.throws(() => w.answer(a, "approve", { hash: "sha256:0000" }), code("CONFLICT"));
  assert.throws(() => w.answer(a, "approve", { hash: "" }), code("CONFLICT"));
  assert.equal(getApproval(w.app, a.id).status, "open");
});

test("reject: 선택지에 없는 답", () => {
  const w = world();
  const a = w.issue();
  for (const ans of ["APPROVE", "yes", "", "approve "]) assert.throws(() => w.answer(a, ans), code("BAD_INPUT"), ans);
  assert.equal(getApproval(w.app, a.id).status, "open");
});

test("reject: 신원이 확인되지 않은 경로는 승인·거절을 못 하고 보류만 접수된다", () => {
  const w = world();
  const a = w.issue();
  for (const ans of ["approve", "reject"]) assert.throws(() => w.answer(a, ans, { verified: false, channel: "messenger" }), code("FORBIDDEN"), ans);
  assert.equal(getApproval(w.app, a.id).status, "open");
  const held = w.answer(a, "hold", { verified: false, channel: "messenger" });
  assert.equal(held.status, "answered");
  assert.equal(held.answer, "hold");
  assert.equal(held.identityVerified, false);
  assert.equal(held.channel, "messenger");
});

test("메신저 보류는 본 화면 증거(null) 없이 카드 id 로만 접수되고, 신원 확인 경로는 null 화면을 받지 않는다", () => {
  const w = world();
  const a = w.issue();
  const viaChat = (hash: string | null, verified: boolean) =>
    receiveApproval(w.app, { id: a.id, answer: "hold", personId: w.owner.id, seenViewHash: hash, channel: verified ? "web" : "messenger", identityVerified: verified });
  assert.throws(() => viaChat(null, true), code("CONFLICT"), "웹·CLI 는 본 화면 해시가 있어야 한다");
  assert.throws(() => viaChat("sha256:0000", false), code("CONFLICT"), "메신저가 해시를 보냈다면 발급 화면과 같아야 한다");
  assert.equal(getApproval(w.app, a.id).status, "open");
  const held = viaChat(null, false);
  assert.equal(held.status, "answered");
  assert.equal(held.answer, "hold");
});

test("reject: 답한 뒤 그 사람의 결정 권한이 없어지면 적용하지 않고 만료로 남긴다", () => {
  const w = world();
  setMember(w.app, w.project.id, w.approver.id, "approver", "test");
  const a = w.issue();
  w.answer(a, "approve", { personId: w.approver.id });
  setMember(w.app, w.project.id, w.approver.id, "viewer", "test");
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"));
  const after = getApproval(w.app, a.id);
  assert.equal(after.status, "expired");
  assert.match(after.expiredReason ?? "", /권한이 없어졌어요/);
  assert.deepEqual(ctl.effects, [], "권한 잃은 사람의 승인으로 효과를 냈다");
});

test("reject: 결정 권한이 없는 사람(구경꾼·구성원 아닌 승인자·구성원 구경꾼)", () => {
  const w = world();
  const a = w.issue();
  assert.throws(() => w.answer(a, "approve", { personId: w.viewer.id }), code("FORBIDDEN"), "전체 구경꾼");
  assert.throws(() => w.answer(a, "approve", { personId: w.approver.id }), code("FORBIDDEN"), "프로젝트 구성원이 아닌 승인자");
  setMember(w.app, w.project.id, w.approver.id, "viewer", "test");
  assert.throws(() => w.answer(a, "approve", { personId: w.approver.id }), code("FORBIDDEN"), "구성원이지만 구경꾼");
  assert.throws(() => w.answer(a, "approve", { personId: "psn-0-00000000" }), code("NOT_FOUND"), "없는 사람");
  assert.equal(getApproval(w.app, a.id).status, "open");
  setMember(w.app, w.project.id, w.approver.id, "approver", "test");
  const ok = w.answer(a, "approve", { personId: w.approver.id });
  assert.equal(ok.answeredBy, w.approver.id);
  assert.equal(ok.answeredByName, "승인자");
});

test("프로젝트 없는 카드는 전체 역할로 본다(승인자 가능·구경꾼 불가)", () => {
  const w = world();
  const a = w.issue({ projectId: null, subjectKey: "global" });
  assert.throws(() => w.answer(a, "approve", { personId: w.viewer.id }), code("FORBIDDEN"));
  assert.equal(w.answer(a, "approve", { personId: w.approver.id }).status, "answered");
});

test("reject: 이미 답한 카드에 다시 답할 수 없다(다른 사람·다른 답이어도)", () => {
  const w = world();
  const a = w.issue();
  w.answer(a, "reject");
  assert.throws(() => w.answer(a, "approve"), code("CONFLICT"));
  setMember(w.app, w.project.id, w.approver.id, "approver", "test");
  assert.throws(() => w.answer(a, "approve", { personId: w.approver.id }), code("CONFLICT"));
  assert.equal(getApproval(w.app, a.id).answer, "reject");
});

test("접수는 감사에 사람·답·경로를 남긴다", () => {
  const w = world();
  const a = w.issue();
  w.answer(a, "approve", { channel: "cli" });
  const rec = listAudit(w.app, { subject: a.id }).find((e) => e.action === "approval.receive");
  assert.equal(rec?.actor, `person:${w.owner.id}`);
  assert.deepEqual(rec?.detail, { answer: "approve", channel: "cli" });
});

// ── 만료 ────────────────────────────────────────────
test("기한이 지나면 sweepExpired 가 열린 카드를 만료로 닫고, 그 뒤 답은 거절된다", () => {
  const w = world();
  const a = w.issue({ ttlSec: 60 });
  assert.equal(a.expiresAt, "2026-10-13T00:01:00.000Z");
  w.tick(59);
  assert.equal(sweepExpired(w.app), 0);
  w.tick(1);
  assert.equal(sweepExpired(w.app), 1, "기한 시각 정각에 만료돼야 한다");
  const e = getApproval(w.app, a.id);
  assert.equal(e.status, "expired");
  assert.equal(e.expiredReason, "deadline");
  assert.throws(() => w.answer(a, "approve"), code("CONFLICT"));
  assert.equal(sweepExpired(w.app), 0, "두 번 닫지 않는다");
});

test("reject: 접수 뒤 기한이 지나면 적용하지 않는다(만료)", () => {
  const w = world();
  const a = w.issue({ ttlSec: 30 });
  w.answer(a, "approve");
  w.tick(31);
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"));
  assert.equal(getApproval(w.app, a.id).status, "expired");
  assert.deepEqual(ctl.effects, []);
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null);
});

test("reject: 덩어리 밖에서 본 뒤 잠금을 기다리는 사이 기한이 지나면, 덩어리 안에서 다시 보고 적용하지 않는다", () => {
  const w = world();
  const a = w.issue({ ttlSec: 30 });
  w.answer(a, "approve");
  w.tick(29);
  // 첫 시계 읽기(sweepExpired)는 기한 전, 그다음 읽기(잠금을 얻은 뒤)는 기한 뒤 - 다른 연결이 잠금을 쥐고 있던 것과 같다.
  const real = w.app.now;
  let reads = 0;
  w.app.now = () => (++reads === 1 ? real() : new Date(real().getTime() + 2000));
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"));
  w.app.now = real;
  const e = getApproval(w.app, a.id);
  assert.equal(e.status, "expired");
  assert.equal(e.expiredReason, "deadline");
  assert.equal(e.appliedAt, null);
  assert.deepEqual(ctl.effects, [], "기한이 지난 답으로 효과를 냈다");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null);
});

test("receiveApproval 은 접수 전에 만료부터 닫는다(데몬이 아직 안 돌았어도)", () => {
  const w = world();
  const a = w.issue({ ttlSec: 10 });
  w.tick(11);
  assert.throws(() => w.answer(a, "approve"), code("CONFLICT"));
  assert.equal(getApproval(w.app, a.id).status, "expired");
});

// ── 적용 ────────────────────────────────────────────
test("reject: 답이 접수되지 않은 카드는 적용하지 않는다", () => {
  const w = world();
  const a = w.issue();
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"));
  assert.deepEqual(ctl.effects, []);
  assert.throws(() => applyApproval(w.app, "apr-0-00000000", "test"), code("NOT_FOUND"));
});

test("승인 적용은 효과를 한 번만 낸다(두 번 불러도)", () => {
  const w = world();
  const a = w.issue();
  w.answer(a, "approve");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null, "접수만으로는 효력이 없다");
  const done = applyApproval(w.app, a.id, "test");
  assert.equal(done.status, "applied");
  assert.equal(done.applyResult, "효과를 냈다");
  assert.notEqual(done.appliedAt, null);
  const again = applyApproval(w.app, a.id, "test");
  assert.equal(again.status, "applied");
  assert.deepEqual(ctl.effects, [a.id]);
});

test("거절·보류 적용은 효과 없이 applied 로 닫는다", () => {
  for (const ans of ["reject", "hold"]) {
    const w = world();
    const a = w.issue();
    w.answer(a, ans);
    const done = applyApproval(w.app, a.id, "test");
    assert.equal(done.status, "applied", ans);
    assert.equal(done.applyResult, null, ans);
    assert.deepEqual(ctl.effects, [], ans);
    assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null, ans);
  }
});

test("reject: 적용 직전 낡음 판정에 걸리면 적용하지 않고 만료 기록을 남긴다", () => {
  const w = world();
  const a = w.issue();
  w.answer(a, "approve");
  ctl.stale = "대상이 바뀌었다";
  assert.throws(() => applyApproval(w.app, a.id, "test"), (e: unknown) => code("CONFLICT")(e) && /대상이 바뀌었다/.test((e as Error).message));
  const after = getApproval(w.app, a.id);
  assert.equal(after.status, "expired", "만료 기록이 되돌려졌다");
  assert.equal(after.expiredReason, "대상이 바뀌었다");
  assert.deepEqual(ctl.effects, []);
  assert.ok(listAudit(w.app, { subject: a.id }).some((e) => e.action === "approval.expire"));
  ctl.stale = null;
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"), "만료된 카드를 나중에 적용했다");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null);
});

test("효과가 던지면 적용하지 않고 답은 접수 상태로 남는다(고친 뒤 다시 적용 가능)", () => {
  const w = world();
  const a = w.issue();
  w.answer(a, "approve");
  ctl.throwApply = true;
  assert.throws(() => applyApproval(w.app, a.id, "test"), /효과 내다 실패/);
  const mid = getApproval(w.app, a.id);
  assert.equal(mid.status, "answered");
  assert.equal(mid.appliedAt, null);
  ctl.throwApply = false;
  assert.equal(applyApproval(w.app, a.id, "test").status, "applied");
});

test("낡음 판정이 없는 종류도 적용된다", () => {
  const w = world();
  const a = issueApproval(w.app, { kind: "test-nostale", subjectKey: "s", projectId: null, title: "t", body: "b", createdBy: "test" });
  w.answer(a, "approve");
  assert.equal(applyApproval(w.app, a.id, "test").status, "applied");
});

// ── 효력 ────────────────────────────────────────────
test("approvedFor 는 applied + approve 만 - 가장 최근에 적용된 버전이 이긴다", () => {
  const w = world();
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null);
  const v1 = w.issue();
  w.answer(v1, "approve");
  applyApproval(w.app, v1.id, "test");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1")?.id, v1.id);
  assert.equal(approvedFor(w.app, "test-gate", "subj-other"), null);
  assert.equal(approvedFor(w.app, "test-nostale", "subj-1"), null, "다른 종류의 같은 대상");

  // 적용 뒤 다시 발급하면 새 버전이 열린다. 아직 적용 전이라 v1 이 효력.
  const v2 = w.issue();
  assert.equal(v2.version, 2);
  w.answer(v2, "reject");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1")?.id, v1.id);
  applyApproval(w.app, v2.id, "test");
  assert.equal(approvedFor(w.app, "test-gate", "subj-1"), null, "나중에 적용된 거절이 옛 승인을 덮어야 한다");
});

test("기한 없는 카드는 없다 - 생략하면 7일, 0·음수·NaN·null·90일 초과는 거절", () => {
  const w = world();
  const a = w.issue();
  assert.equal(a.expiresAt, new Date(Date.parse("2026-10-13T00:00:00.000Z") + 7 * 24 * 3600 * 1000).toISOString());
  for (const ttlSec of [0, -5, Number.NaN, null, 90 * 24 * 3600 + 1, Infinity])
    assert.throws(() => w.issue({ subjectKey: `ttl-${String(ttlSec)}`, ttlSec } as never), code("BAD_INPUT"), String(ttlSec));
});
