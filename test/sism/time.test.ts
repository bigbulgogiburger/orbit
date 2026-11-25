// 공수 - 범위 검사, 미확정은 합계 밖(따로 표시), "공수 확정" 카드(스냅샷·접수만으로는 미확정·적용하면 그 기록들만·낡음), 확정 기록 불변, 정정 기록, M/M, 달 경계.
import assert from "node:assert/strict";
import test from "node:test";
import { type Approval, applyApproval, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { addPerson } from "../../src/org/projects.ts";
import {
  type TimeSnap,
  addTimeEntry,
  correctTimeEntry,
  deleteTimeEntry,
  getTimeEntry,
  listTimeEntries,
  requestTimeConfirm,
  snapshotHash,
  timeSummary,
  updateTimeEntry,
} from "../../src/sism/index.ts";
import { throwsCode } from "../org/helpers.ts";
import { approveAndApply, world } from "./helpers.ts";

const code = (c: string) => (e: unknown) => e instanceof OrbitError && e.code === c;

function setup() {
  const w = world("2026-10-20T03:00:00.000Z");
  // 기본 작성자는 확정하는 승인자와 다른 사람이다(자기 공수는 자기가 확정하지 않는다).
  const worker = addPerson(w.app, { name: "작업자" }, "test");
  const add = (minutes: number, date = "2026-10-05", personId = worker.id) => addTimeEntry(w.app, { projectId: w.project.id, personId, minutes, date }, "test");
  const sum = (month = "2026-10") => timeSummary(w.app, { month, projectIds: [w.project.id] });
  return { ...w, worker, add, sum };
}

test("reject: 공수는 1~1440분 정수만 - 0·음수·24시간 넘음·소수·NaN·글자는 거절하고 아무것도 남기지 않는다", () => {
  const w = setup();
  for (const bad of [0, -30, 1441, 90.5, Number.NaN, "두시간", null, undefined]) {
    throwsCode(() => addTimeEntry(w.app, { projectId: w.project.id, personId: w.approver.id, minutes: bad, date: "2026-10-05" }, "test"), "BAD_INPUT", String(bad));
  }
  throwsCode(() => w.add(60, "2026-02-30"), "BAD_INPUT", "달력에 없는 날");
  throwsCode(() => w.add(60, "2026/10/05"), "BAD_INPUT", "날짜 모양");
  assert.equal(listTimeEntries(w.app).length, 0);
  assert.equal(w.add(1).minutes, 1);
  assert.equal(w.add(1440).minutes, 1440);
  assert.equal(addTimeEntry(w.app, { projectId: w.project.id, personId: w.approver.id, minutes: "90" }, "test").date, "2026-10-20", "날짜가 없으면 오늘(UTC)");
});

test("미확정 공수는 합계·M/M 에 넣지 않고 추정으로 따로 센다", () => {
  const w = setup();
  w.add(120);
  w.add(30);
  const s = w.sum();
  assert.equal(s.confirmedMinutes, 0);
  assert.equal(s.mm, 0);
  assert.equal(s.claimedMinutes, 150);
  assert.equal(s.claimedCount, 2);
  assert.deepEqual(s.byPerson.map((p) => [p.name, p.confirmedMinutes, p.claimedMinutes]), [["작업자", 0, 150]]);
});

test("공수 확정 카드: 미확정 기록의 스냅샷(id·분·날짜·작성자…)과 해시를 묶고, 본문에 한 줄씩 보인다", () => {
  const w = setup();
  const a = w.add(120, "2026-10-01");
  const b = w.add(45, "2026-10-02");
  w.add(60, "2026-11-01"); // 다른 달 - 묶지 않는다
  const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  assert.equal(card.kind, "time-confirm");
  assert.equal(card.subjectKey, `${w.project.id}:2026-10`);
  assert.equal(card.projectId, w.project.id);
  const entries = card.payload.entries as TimeSnap[];
  assert.deepEqual(entries.map((e) => e.id), [a.id, b.id]);
  assert.deepEqual(entries[0], { id: a.id, projectId: w.project.id, workItemId: null, personId: w.worker.id, minutes: 120, date: "2026-10-01", note: "", corrects: null });
  assert.equal(card.payload.hash, snapshotHash(entries));
  assert.equal(card.payload.totalMinutes, 165);
  assert.match(card.body, /^1\. 2026-10-01 · 작업자 · 2시간$/m);
  assert.match(card.body, /^2\. 2026-10-02 · 작업자 · 45분$/m);
  // ORB-296 S48: 본문 줄마다 내부 기록 id 원문을 보이지 않는다(무엇을 확정하는지는 payload 가 정한다)
  for (const id of [a.id, b.id]) assert.equal(card.body.includes(id), false, `본문에 내부 id ${id}`);
  assert.equal(card.recommend, null, "Orbit 이 확정을 권하지 않는다");
  // 같은 스냅샷이면 같은 카드, 기록이 늘면 새 버전(옛 화면은 대체)
  assert.equal(requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test").id, card.id);
  w.add(15, "2026-10-03");
  const v2 = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  assert.equal(v2.version, 2);
  assert.equal(getApproval(w.app, card.id).status, "superseded");
});

test("reject: 확정할 미확정 공수가 없으면 카드를 내지 않는다", () => {
  const w = setup();
  assert.throws(() => requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), code("CONFLICT"));
  throwsCode(() => requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-13" }, "test"), "BAD_INPUT", "달 모양");
});

test("접수만으로는 미확정 그대로 - 적용해야 카드에 보인 기록들만 확정(확정자 = 승인한 사람, 확정 시각 = 적용 시각)", () => {
  const w = setup();
  const a = w.add(120, "2026-10-01");
  const b = w.add(45, "2026-10-02");
  const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  const late = w.add(30, "2026-10-03"); // 카드 뒤에 생긴 기록 - 카드에 없다
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.approver.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.equal(getTimeEntry(w.app, a.id).status, "claimed", "접수만으로 확정됐다");
  assert.equal(w.sum().confirmedMinutes, 0);
  w.clock.advance(3600);
  const done = applyApproval(w.app, card.id, `person:${w.owner.id}`);
  assert.equal(done.status, "applied");
  assert.match(done.applyResult ?? "", /공수 2건\(2시간 45분\)을 확정했어요/);
  for (const id of [a.id, b.id]) {
    const e = getTimeEntry(w.app, id);
    assert.equal(e.status, "confirmed");
    assert.equal(e.confirmedBy, w.approver.id, "확정자는 승인한 사람");
    assert.equal(e.confirmedByName, "승인자");
    assert.equal(e.confirmedAt, "2026-10-20T04:00:00.000Z");
    assert.equal(e.approvalId, card.id);
  }
  assert.equal(getTimeEntry(w.app, late.id).status, "claimed", "카드에 없던 기록은 그대로");
  const s = w.sum();
  assert.equal(s.confirmedMinutes, 165);
  assert.equal(s.claimedMinutes, 30);
});

test("reject: 거절·보류를 적용해도 확정되지 않는다", () => {
  for (const answer of ["reject", "hold"]) {
    const w = setup();
    const a = w.add(60);
    const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
    receiveApproval(w.app, { id: card.id, answer, personId: w.approver.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
    assert.equal(applyApproval(w.app, card.id, "test").status, "applied");
    assert.equal(getTimeEntry(w.app, a.id).status, "claimed", answer);
  }
});

test("reject: 카드를 낸 뒤 기록을 고치거나(분·날짜·작성자·메모) 지우면 카드는 낡음으로 만료되고 아무것도 확정되지 않는다", () => {
  const changes: [string, (w: ReturnType<typeof setup>, id: string, v: number) => void, RegExp][] = [
    ["분", (w, id, v) => updateTimeEntry(w.app, id, v, { minutes: 90 }, "test"), /기록이 바뀌었어요/],
    ["날짜", (w, id, v) => updateTimeEntry(w.app, id, v, { date: "2026-10-09" }, "test"), /기록이 바뀌었어요/],
    ["작성자", (w, id, v) => updateTimeEntry(w.app, id, v, { personId: addPerson(w.app, { name: "다른이" }, "test").id }, "test"), /기록이 바뀌었어요/],
    ["메모", (w, id, v) => updateTimeEntry(w.app, id, v, { note: "고침" }, "test"), /기록이 바뀌었어요/],
    ["지움", (w, id) => deleteTimeEntry(w.app, id, "test"), /기록이 지워졌어요/],
  ];
  for (const [what, change, why] of changes) {
    const w = setup();
    const a = w.add(60);
    const keep = w.add(30);
    const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
    receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.approver.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
    change(w, a.id, a.version);
    assert.throws(() => applyApproval(w.app, card.id, "test"), code("CONFLICT"), what);
    const after: Approval = getApproval(w.app, card.id);
    assert.equal(after.status, "expired", what);
    assert.match(after.expiredReason ?? "", why, what);
    assert.equal(getTimeEntry(w.app, keep.id).status, "claimed", `${what}: 다른 기록도 확정되지 않는다`);
    assert.equal(w.sum().confirmedMinutes, 0, what);
  }
});

test("reject: 확정한 기록은 고치기·지우기를 거절한다 - 함수도, DB 직접 고치기(트리거)도", () => {
  const w = setup();
  const a = w.add(60);
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  const e = getTimeEntry(w.app, a.id);
  assert.equal(e.status, "confirmed");
  throwsCode(() => updateTimeEntry(w.app, a.id, e.version, { minutes: 30 }, "test"), "CONFLICT", "확정 기록 고치기");
  throwsCode(() => deleteTimeEntry(w.app, a.id, "test"), "CONFLICT", "확정 기록 지우기");
  assert.throws(() => w.app.db.prepare("UPDATE time_entries SET minutes = 1 WHERE id = ?").run(a.id), /frozen/);
  assert.throws(() => w.app.db.prepare("DELETE FROM time_entries WHERE id = ?").run(a.id), /kept/);
  assert.throws(() => w.app.db.prepare("INSERT OR REPLACE INTO time_entries (id, project_id, person_id, minutes, date, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 1, '2026-10-01', 'claimed', 'x', 'x', 'x')").run(a.id, w.project.id, w.approver.id), /exists/);
  assert.equal(getTimeEntry(w.app, a.id).minutes, 60);
});

test("정정 기록: 확정 기록을 가리키는 새 미확정 기록 - 확정되기 전엔 원래 값을, 확정되면 원래 기록 대신 정정 값을 센다", () => {
  const w = setup();
  const a = w.add(120);
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  const fix = correctTimeEntry(w.app, a.id, { minutes: 90, note: "실제는 1시간 30분" }, "test");
  assert.equal(fix.status, "claimed");
  assert.equal(fix.corrects, a.id);
  assert.equal(fix.date, "2026-10-05", "날짜를 안 주면 원래 날짜");
  assert.equal(fix.personId, w.worker.id, "정정 기록의 작성자는 원래 기록의 작성자");
  assert.equal(getTimeEntry(w.app, a.id).correctedBy, fix.id);
  let s = w.sum();
  assert.equal(s.confirmedMinutes, 120, "정정이 확정되기 전엔 원래 값");
  assert.equal(s.claimedMinutes, 90);
  assert.equal(s.pendingCorrections, 1);
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  s = w.sum();
  assert.equal(s.confirmedMinutes, 90, "확정된 정정이 원래 기록을 대신한다");
  assert.equal(s.confirmedCount, 1);
  assert.equal(s.claimedMinutes, 0);
  assert.equal(getTimeEntry(w.app, a.id).minutes, 120, "원래 기록은 고쳐지지 않았다");
  // 0분 정정 = 원래 기록이 없던 것
  const b = w.add(30, "2026-10-06");
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  correctTimeEntry(w.app, b.id, { minutes: 0 }, "test");
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  assert.equal(w.sum().confirmedMinutes, 90);
});

test("reject: 미확정 기록의 정정·같은 기록의 정정 두 번·정정 아닌 0분은 거절한다", () => {
  const w = setup();
  const a = w.add(60);
  throwsCode(() => correctTimeEntry(w.app, a.id, { minutes: 30 }, "test"), "CONFLICT", "미확정은 바로 고친다");
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.approver);
  correctTimeEntry(w.app, a.id, { minutes: 30 }, "test");
  throwsCode(() => correctTimeEntry(w.app, a.id, { minutes: 20 }, "test"), "CONFLICT", "정정은 하나만");
  throwsCode(() => correctTimeEntry(w.app, a.id, { minutes: -5 }, "test"), "BAD_INPUT");
  assert.throws(() => w.app.db.prepare("INSERT INTO time_entries (id, project_id, person_id, minutes, date, status, created_by, created_at, updated_at) VALUES ('time-x-00000000', ?, ?, 0, '2026-10-01', 'claimed', 'x', 'x', 'x')").run(w.project.id, w.approver.id), /CHECK/, "DB 도 정정 아닌 0분을 막는다");
});

test("M/M: 확정 160시간 = 1 M/M, ORBIT_MM_HOURS 를 바꾸면 그 기준으로(틀린 값은 160)", () => {
  const w = setup();
  for (let d = 1; d <= 8; d++) w.add(1200, `2026-10-${String(d).padStart(2, "0")}`); // 8 × 20시간 = 160시간
  w.add(600, "2026-10-09"); // 미확정 - M/M 밖
  const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  assert.equal((card.payload.entries as unknown[]).length, 9);
  approveAndApply(w.app, card, w.approver);
  w.add(300, "2026-10-10");
  let s = w.sum();
  assert.equal(s.confirmedMinutes, 160 * 60 + 600);
  assert.equal(s.mmHours, 160);
  assert.equal(s.mm, 1.063);
  w.app.env = { ORBIT_MM_HOURS: "85" };
  s = w.sum();
  assert.equal(s.mmHours, 85);
  assert.equal(s.mm, 2);
  for (const bad of ["0", "-1", "abc", "1000"]) {
    w.app.env = { ORBIT_MM_HOURS: bad };
    assert.equal(w.sum().mmHours, 160, bad);
  }
});

test("달 경계: 10-31 은 10월, 11-01 은 11월(날짜 그대로, UTC 달)", () => {
  const w = setup();
  w.add(60, "2026-10-31");
  w.add(30, "2026-11-01");
  w.add(15, "2026-09-30");
  assert.equal(w.sum("2026-10").claimedMinutes, 60);
  assert.equal(w.sum("2026-11").claimedMinutes, 30);
  assert.deepEqual(listTimeEntries(w.app, { month: "2026-10" }).map((e) => e.date), ["2026-10-31"]);
  throwsCode(() => w.sum("2026-1"), "BAD_INPUT");
});

test("reject: 자기 공수는 자기가 확정하지 않는다 - 섞인 카드는 승인해도 답한 사람의 기록만 남기고, 모두 자기 것이면 승인을 받지 않는다(적용 때도 다시 본다)", () => {
  const w = setup();
  const theirs = w.add(60, "2026-10-01");
  const mine = w.add(30, "2026-10-02", w.approver.id);
  const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  approveAndApply(w.app, card, w.approver);
  assert.equal(getTimeEntry(w.app, theirs.id).status, "confirmed");
  assert.equal(getTimeEntry(w.app, mine.id).status, "claimed", "승인한 사람이 자기 공수를 확정했다");
  assert.match(getApproval(w.app, card.id).applyResult ?? "", /자신의 공수 1건은 남겼어요/);
  // 남은 카드는 자기 것뿐 - 승인을 받지 않고, 다른 사람(owner)은 확정한다. 거절·보류는 받는다.
  const own = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  throwsCode(() => receiveApproval(w.app, { id: own.id, answer: "approve", personId: w.approver.id, seenViewHash: own.viewHash, channel: "web", identityVerified: true }), "FORBIDDEN", "자기 공수뿐인 카드를 승인했다");
  assert.equal(getApproval(w.app, own.id).status, "open");
  approveAndApply(w.app, own, w.owner);
  assert.equal(getTimeEntry(w.app, mine.id).status, "confirmed");
  assert.equal(getTimeEntry(w.app, mine.id).confirmedBy, w.owner.id);
});
