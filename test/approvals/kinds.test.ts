// 무인 로컬 실행 허용(unattended-local) - 결정 카드가 "적용"돼야만 프로젝트의 allowUnattendedLocal 이 바뀐다.
// 무인 실행은 저장소 코드 실행이다(G4) - 접수만으로·거절로·낡은 답으로·확인 안 된 경로로 켜지면 안 된다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Approval, applyApproval, approvedFor, cardIdFor, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { type App, makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { addPerson, createProject, getProject, updateProject } from "../../src/org/projects.ts";

const code = (c: string) => (e: unknown) => e instanceof OrbitError && e.code === c;

function world() {
  const app: App = makeApp({ home: "unused-home", db: openDb(":memory:"), env: {} });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "고객사-운영" }, "test");
  const answer = (a: Approval, ans: string, o: { hash?: string; verified?: boolean } = {}): Approval =>
    receiveApproval(app, { id: a.id, answer: ans, personId: owner.id, seenViewHash: o.hash ?? a.viewHash, channel: o.verified === false ? "messenger" : "web", identityVerified: o.verified ?? true });
  const allowed = (): boolean => getProject(app, project.id).allowUnattendedLocal;
  return { app, owner, project, answer, allowed };
}

test("켜기 요청 카드: 종류·대상·cardId·payload·추천(보류)", () => {
  const w = world();
  const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
  assert.equal(a.kind, "unattended-local");
  assert.equal(a.subjectKey, `${w.project.id}:on`);
  assert.equal(a.cardId, cardIdFor("unattended-local", `${w.project.id}:on`));
  assert.equal(a.projectId, w.project.id);
  assert.deepEqual(a.payload, { projectId: w.project.id, allow: true, unattendedRev: 0 });
  assert.equal(a.recommend, "hold", "위험한 켜기는 보류를 추천해야 한다");
  assert.match(a.title, /고객사-운영/);
  assert.equal(a.status, "open");
});

test("요청 → 승인 접수 → 적용 순서에서 '적용'해야만 켜진다", () => {
  const w = world();
  assert.equal(w.allowed(), false, "기본은 꺼짐");
  const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
  w.answer(a, "approve");
  assert.equal(w.allowed(), false, "접수만으로 켜졌다");
  const done = applyApproval(w.app, a.id, "test");
  assert.equal(done.status, "applied");
  assert.equal(done.applyResult, "이 PC 무인 실행을 허용했어요");
  assert.equal(done.body, a.body);
  assert.equal(done.viewHash, a.viewHash);
  assert.equal(w.allowed(), true);
  assert.equal(approvedFor(w.app, "unattended-local", `${w.project.id}:on`)?.id, a.id);
});

test("reject: 거절·보류를 적용해도 켜지지 않는다", () => {
  for (const ans of ["reject", "hold"]) {
    const w = world();
    const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
    w.answer(a, ans);
    const done = applyApproval(w.app, a.id, "test");
    assert.equal(done.status, "applied", ans);
    assert.equal(done.applyResult, null, ans);
    assert.equal(w.allowed(), false, ans);
    assert.equal(approvedFor(w.app, "unattended-local", `${w.project.id}:on`), null, ans);
  }
});

test("reject: 신원 확인 안 된 경로(메신저)의 승인은 접수조차 안 된다", () => {
  const w = world();
  const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
  assert.throws(() => w.answer(a, "approve", { verified: false }), code("FORBIDDEN"));
  assert.equal(getApproval(w.app, a.id).status, "open");
  assert.equal(w.allowed(), false);
});

test("reject: 직접 프로젝트 고치기로는 켤 수 없다(카드로만)", () => {
  const w = world();
  assert.throws(() => updateProject(w.app, w.project.id, { allowUnattendedLocal: true }, "test"), code("FORBIDDEN"));
  assert.equal(w.allowed(), false);
});

test("같은 요청을 반복하면 같은 열린 카드를 재사용한다", () => {
  const w = world();
  const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
  const b = requestUnattendedLocal(w.app, w.project.id, true, "other");
  assert.equal(b.id, a.id);
  assert.equal(b.version, 1);
});

test("프로젝트 이름이 바뀌어 화면이 달라지면 옛 카드는 대체되고 옛 화면의 답은 거절된다", () => {
  const w = world();
  const v1 = requestUnattendedLocal(w.app, w.project.id, true, "test");
  updateProject(w.app, w.project.id, { name: "고객사-운영-2" }, "test");
  const v2 = requestUnattendedLocal(w.app, w.project.id, true, "test");
  assert.notEqual(v2.id, v1.id);
  assert.equal(v2.cardId, v1.cardId);
  assert.equal(v2.version, 2);
  assert.equal(getApproval(w.app, v1.id).status, "superseded");
  assert.throws(() => w.answer(v1, "approve"), code("CONFLICT"));
  assert.throws(() => w.answer(v2, "approve", { hash: v1.viewHash }), code("CONFLICT"));
  assert.equal(w.allowed(), false);
});

test("켜기와 끄기는 서로 다른 카드다 - 끄기 승인을 적용하면 꺼진다", () => {
  const w = world();
  const on = requestUnattendedLocal(w.app, w.project.id, true, "test");
  const off = requestUnattendedLocal(w.app, w.project.id, false, "test");
  assert.notEqual(on.cardId, off.cardId);
  assert.equal(off.recommend, "approve");
  assert.deepEqual(off.payload, { projectId: w.project.id, allow: false, unattendedRev: 0 });
  w.answer(on, "approve");
  applyApproval(w.app, on.id, "test");
  assert.equal(w.allowed(), true);
  w.answer(off, "approve");
  assert.equal(applyApproval(w.app, off.id, "test").applyResult, "이 PC 무인 실행 허용을 껐어요");
  assert.equal(w.allowed(), false);
});

test("reject: 접수 뒤 프로젝트가 보관되면 적용하지 않고 만료 기록을 남긴다", () => {
  const w = world();
  const a = requestUnattendedLocal(w.app, w.project.id, true, "test");
  w.answer(a, "approve");
  updateProject(w.app, w.project.id, { archived: true }, "test");
  assert.throws(() => applyApproval(w.app, a.id, "test"), code("CONFLICT"));
  const after = getApproval(w.app, a.id);
  assert.equal(after.status, "expired");
  assert.equal(after.expiredReason, "프로젝트가 보관됐어요");
  assert.equal(w.allowed(), false);
});

test("reject: 없는 프로젝트로는 요청할 수 없다", () => {
  const w = world();
  assert.throws(() => requestUnattendedLocal(w.app, "prj-0-00000000", true, "test"), code("NOT_FOUND"));
});

test("reject: 나중에 적용된 '끄기' 결정을 그보다 먼저 접수해 둔 옛 '켜기' 답이 뒤집지 못한다", () => {
  const w = world();
  // 1) 켜기 카드에 승인이 접수됐지만 아직 적용 전이다(적용은 따로 누르는 단계).
  const on = requestUnattendedLocal(w.app, w.project.id, true, "test");
  w.answer(on, "approve");
  // 2) 그 뒤 사람이 끄기를 결정하고 적용했다 - 지금 유효한 최신 결정은 "꺼짐".
  const off = requestUnattendedLocal(w.app, w.project.id, false, "test");
  w.answer(off, "approve");
  applyApproval(w.app, off.id, "test");
  assert.equal(w.allowed(), false);
  // 3) 남아 있던 옛 켜기 답을 누군가 적용한다 - 최신 결정을 거슬러 무인 코드 실행이 켜지면 안 된다.
  try {
    applyApproval(w.app, on.id, "test");
  } catch {
    /* 낡았다고 거절하는 것이 기대 동작 */
  }
  assert.equal(w.allowed(), false, "나중에 적용된 끄기 결정을 옛 켜기 답이 뒤집었다");
});

function kindsWorld() {
  let t = Date.parse("2026-10-13T00:00:00.000Z");
  const app: App = makeApp({ home: "unused-home", db: openDb(":memory:"), env: {}, now: () => new Date(t) });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "시계-시험" }, "test");
  return { app, owner, project, shift: (sec: number) => (t += sec * 1000) };
}

test("reject: 벽시계가 뒤로 가도, 나중에 적용된 끄기를 옛 켜기 승인이 뒤집지 못한다(적용 순번으로 판정)", () => {
  const w = kindsWorld();
  const on = requestUnattendedLocal(w.app, w.project.id, true, "test");
  receiveApproval(w.app, { id: on.id, answer: "approve", personId: w.owner.id, seenViewHash: on.viewHash, channel: "web", identityVerified: true });
  w.shift(-60); // 시계를 1분 되돌린 채로 끄기를 내고 적용한다
  const off = requestUnattendedLocal(w.app, w.project.id, false, "test");
  receiveApproval(w.app, { id: off.id, answer: "approve", personId: w.owner.id, seenViewHash: off.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, off.id, "test");
  w.shift(+120);
  assert.throws(() => applyApproval(w.app, on.id, "test"), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT");
  assert.equal(getProject(w.app, w.project.id).allowUnattendedLocal, false);
});

test("끄기 카드는 프로젝트가 보관된 뒤에도 적용된다(끄기는 늘 허용)", () => {
  const w = kindsWorld();
  const on = requestUnattendedLocal(w.app, w.project.id, true, "test");
  receiveApproval(w.app, { id: on.id, answer: "approve", personId: w.owner.id, seenViewHash: on.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, on.id, "test");
  const off = requestUnattendedLocal(w.app, w.project.id, false, "test");
  receiveApproval(w.app, { id: off.id, answer: "approve", personId: w.owner.id, seenViewHash: off.viewHash, channel: "web", identityVerified: true });
  updateProject(w.app, w.project.id, { archived: true }, "test");
  assert.equal(applyApproval(w.app, off.id, "test").status, "applied");
  assert.equal(getProject(w.app, w.project.id).allowUnattendedLocal, false);
});

test("ORB-185 무인 실행 카드 문구가 실행 환경 화면과 같다 - docker 만 격리, ssh 는 격리 아님", () => {
  const w = world();
  const body = requestUnattendedLocal(w.app, w.project.id, true, "test").body;
  assert.match(body, /격리 실행 환경\(docker\)을 붙이면/);
  assert.match(body, /ssh 는 모델만 원격이고 검사는 이 PC 라 격리가 아니에요/);
});

test("ORB-185 reject: 무인 실행 카드는 ssh 를 격리 실행 환경으로 말하지 않는다", () => {
  const w = world();
  assert.doesNotMatch(requestUnattendedLocal(w.app, w.project.id, true, "test").body, /Docker·SSH/);
});
