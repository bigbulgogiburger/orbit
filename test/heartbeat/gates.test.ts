// 하트비트 문 - ESTOP(파일 있음·깨짐·폴더 = 멈춤, 지우면 풀림, 사람 위임은 막음, 사람 검사·리뷰는 안 막음 - ORB-145)과 무인 실행 조건(격리 장소 또는 "적용된" 허용 카드).
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type AdmissionRequest, REQUIRED_ADMISSIONS, admit, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { applyApproval } from "../../src/approvals/approvals.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { listAudit } from "../../src/core/audit.ts";
import { estopPath, estopState, setEstop, unattendedOf } from "../../src/heartbeat/index.ts";
import { updateProject } from "../../src/org/projects.ts";
import { cleanup } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";

// 이 레인이 등록하지 않는 필수 검사(budget)만 빈자리를 대역으로 채운다.
for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

const req = (projectId: string | null, trigger: "auto" | "human", kind: AdmissionRequest["kind"] = "watch"): AdmissionRequest => ({ kind, trigger, agentId: null, projectId });

test("ESTOP: 파일이 있으면 자동(auto) 일은 ESTOP 으로 막히고 사람(human) 일은 막지 않는다 - 지우면 다시 돈다, 둘 다 감사 기록", () => {
  const w = world();
  unattendedCard(w);
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  const s = setEstop(w.app, { on: true, by: "person:test", reason: "배포 중" });
  assert.deepEqual([s.on, s.broken, s.reason, s.by], [true, false, "배포 중", "person:test"]);
  for (const kind of ["watch", "delegate", "routine", "review"] as const) {
    const a = admit(w.app, req(w.project.id, "auto", kind));
    assert.equal(a.ok === false && a.code, "ESTOP", kind);
    // 사람이 시작한 위임은 ESTOP 에 막힌다(ORB-145 결정 1 - 범위 정정). 사람이 누른 검사·루틴·리뷰는 그대로 통과.
    const h = admit(w.app, req(w.project.id, "human", kind));
    if (kind === "delegate") assert.equal(h.ok === false && h.code, "ESTOP", "사람이 시작한 위임이 ESTOP 을 지나갔다");
    else assert.deepEqual(h, { ok: true }, `사람이 누른 ${kind} 이 ESTOP 에 막혔다`);
  }
  setEstop(w.app, { on: false, by: "person:test" });
  assert.equal(estopState(w.home).on, false);
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  assert.deepEqual(
    listAudit(w.app, { subject: "ESTOP" }).map((e) => e.action),
    ["heartbeat.estop.off", "heartbeat.estop.on"],
  );
});

test("reject: 깨진 ESTOP(JSON 아님·배열·폴더)도 멈춤으로 본다(fail-safe)", () => {
  const w = world();
  unattendedCard(w);
  for (const bad of ["not json", "[1,2]", ""]) {
    writeFileSync(estopPath(w.home), bad);
    const s = estopState(w.home);
    assert.deepEqual([s.on, s.broken], [true, true], JSON.stringify(bad));
    const a = admit(w.app, req(w.project.id, "auto"));
    assert.equal(a.ok === false && a.code, "ESTOP");
  }
  setEstop(w.app, { on: false, by: "test" });
  mkdirSync(estopPath(w.home));
  assert.deepEqual([estopState(w.home).on, estopState(w.home).broken], [true, true], "폴더 ESTOP 이 멈춤이 아니다");
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false);
});

test("무인 실행 조건: 허용 카드가 없으면 자동 감시·위임·루틴은 no_isolated_executor, 리뷰·사람 trigger 는 무관", () => {
  const w = world();
  for (const kind of ["watch", "delegate", "routine"] as const) {
    const a = admit(w.app, req(w.project.id, "auto", kind));
    assert.equal(a.ok === false && a.code, "no_isolated_executor", kind);
    assert.deepEqual(admit(w.app, req(w.project.id, "human", kind)), { ok: true }, `사람 trigger ${kind} 가 무인 조건에 막혔다`);
  }
  assert.deepEqual(admit(w.app, req(w.project.id, "auto", "review")), { ok: true }, "리뷰(저장소를 주지 않음)가 무인 조건에 막혔다");
  const none = admit(w.app, req(null, "auto"));
  assert.equal(none.ok === false && none.code, "no_isolated_executor", "프로젝트 없는 무인 실행");
  assert.deepEqual(unattendedOf(w.app, w.project.id).ok, false);
});

test("reject: 접수만 된(적용 안 된) 이 PC 무인 실행 허용 카드로는 자동 감시를 열지 않는다 - 적용하면 열린다", () => {
  const w = world();
  const id = unattendedCard(w, false);
  const a = admit(w.app, req(w.project.id, "auto"));
  assert.equal(a.ok === false && a.code, "no_isolated_executor", "접수만으로 무인 실행이 열렸다");
  // 적용하면 열린다(효력은 적용된 답만).
  applyApproval(w.app, id, "test");
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  assert.equal(unattendedOf(w.app, w.project.id).allowLocal, true);
});

test("무인 실행 조건: 격리 실행 환경(exec_locations.isolated)가 붙은 프로젝트는 카드 없이 열린다 - local 이거나 모양 모르는 표는 격리 아님", () => {
  const w = world();
  w.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, config TEXT, isolated INTEGER)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'box', '{}', 1), ('loc-2', 'local', 'here', '{}', 1)").run();
  w.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(w.project.id);
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  assert.equal(unattendedOf(w.app, w.project.id).isolated, true);
  w.app.db.prepare("UPDATE projects SET exec_location = 'here' WHERE id = ?").run(w.project.id);
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "kind local 을 격리로 봤다");
  w.app.db.exec("DROP TABLE exec_locations; CREATE TABLE exec_locations (id TEXT PRIMARY KEY, name TEXT)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'here')").run();
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "isolated 칸 없는 표를 격리로 봤다");
});

test("reject: 실행 환경 이름이 모호하면 격리로 보지 않는다 - 기본값 local 은 같은 이름의 격리 실행 환경이 있어도 격리 아님, id·name 이 여러 줄에 걸리면 모두 격리여야 함", () => {
  const w = world();
  w.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, isolated INTEGER)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'local', 1)").run();
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "기본값 local 을 이름이 local 인 격리 실행 환경으로 봤다");
  // 'box' 는 격리 줄의 이름이자 비격리 줄의 id 다 - 아무 줄 하나로 열지 않는다.
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-2', 'docker', 'box', 1), ('box', 'ssh', 'other', 0)").run();
  w.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(w.project.id);
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "모호한 이름을 격리로 봤다");
  w.app.db.prepare("DELETE FROM exec_locations WHERE id = 'box'").run();
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true }, "모호함이 풀렸는데 격리로 보지 않는다");
});

test("reject: 보관한 프로젝트는 격리 실행 환경·적용된 허용 카드가 있어도 무인 실행을 하지 않는다(남은 wake·재시도 포함)", () => {
  const w = world();
  unattendedCard(w);
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  updateProject(w.app, w.project.id, { archived: true }, "test");
  const a = admit(w.app, req(w.project.id, "auto"));
  assert.equal(a.ok === false && a.code, "no_isolated_executor");
  assert.match(unattendedOf(w.app, w.project.id).reason, /보관/);
  assert.deepEqual(admit(w.app, req(w.project.id, "human")), { ok: true }, "사람이 누른 일까지 막았다");
});

test("reject: 가리키는 곳이 없는(깨진) ESTOP 링크도 멈춤으로 본다", (t) => {
  const w = world();
  try {
    symlinkSync(join(w.home, "nowhere.json"), estopPath(w.home), "file");
  } catch {
    t.skip("이 PC 에서는 기호 링크를 만들 수 없다");
    return;
  }
  const s = estopState(w.home);
  assert.deepEqual([s.on, s.broken], [true, true], "깨진 링크를 ESTOP 없음으로 봤다");
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false);
});

test("reject: 격리 실행 환경(docker)은 검사만 감싼다 - 무인 위임은 모델도 격리 실행 환경에서 돌 때만, 정책 명령 루틴은 늘 이 PC 무인 실행 허용 카드가 있어야 한다(4단 통합)", () => {
  const w = world();
  w.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, config TEXT, isolated INTEGER)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'box', '{}', 1)").run();
  w.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(w.project.id);
  const as = (kind: "watch" | "delegate" | "routine", brain: string | null) => admit(w.app, { ...req(w.project.id, "auto", kind), brain });
  assert.deepEqual(as("watch", null), { ok: true }, "격리 실행 환경에서 자동 검사가 막혔다");
  saveBrain(w.app, { name: "boxed", kind: "fake", location: "box" }, "test");
  saveBrain(w.app, { name: "here", kind: "fake" }, "test");
  for (const brain of ["here", null, "no-such-brain"]) {
    const a = as("delegate", brain);
    assert.equal(a.ok === false && a.code, "no_isolated_executor", `모델(${brain})가 이 PC 에서 도는데 무인 위임이 열렸다`);
  }
  assert.deepEqual(as("delegate", "boxed"), { ok: true }, "모델도 격리 실행 환경인데 무인 위임이 막혔다");
  const rt = as("routine", null);
  assert.equal(rt.ok === false && rt.code, "no_isolated_executor", "격리 실행 환경만으로 정책 명령 루틴이 이 PC 에서 열렸다");
  assert.deepEqual(admit(w.app, { ...req(w.project.id, "human", "delegate"), brain: "here" }), { ok: true }, "사람이 누른 위임까지 막았다");
  unattendedCard(w);
  assert.deepEqual(as("delegate", "here"), { ok: true }, "허용 카드를 적용했는데 위임이 막혔다");
  assert.deepEqual(as("routine", null), { ok: true }, "허용 카드를 적용했는데 루틴이 막혔다");
});

// ── ORB-145: 사람이 시작한 위임에도 ESTOP, 착수 카드 위임의 후보 검사 직전(stage check)에 무인 실행 조건 ──
const human = (projectId: string | null, stage: "start" | "check" | undefined, startCard: boolean | undefined, brain: string | null = null): AdmissionRequest => ({
  ...req(projectId, "human", "delegate"),
  brain,
  ...(stage === undefined ? {} : { stage }),
  ...(startCard === undefined ? {} : { startCard }),
});

test("ORB-145 ESTOP: 사람 위임 입장(stage start)·검사 직전(stage check) 모두 ESTOP 으로 막힌다", () => {
  const w = world();
  unattendedCard(w);
  for (const [stage, card] of [[undefined, undefined], ["start", true], ["start", false], ["check", true], ["check", false]] as const) {
    assert.deepEqual(admit(w.app, human(w.project.id, stage, card)), { ok: true }, `ESTOP 없이 막혔다(${stage}/${card})`);
  }
  setEstop(w.app, { on: true, by: "person:test" });
  for (const [stage, card] of [[undefined, undefined], ["start", true], ["start", false], ["check", true], ["check", false]] as const) {
    const a = admit(w.app, human(w.project.id, stage, card));
    assert.equal(a.ok === false && a.code, "ESTOP", `사람 위임(${stage}/${card})이 ESTOP 을 지나갔다`);
    const expected = stage === "check" ? /^모두 멈춤 중이에요\./ : /^모두 멈춤 중이라 위임을 시작하지 않았어요\./;
    assert.match(a.ok === false ? a.reason : "", expected);
    assert.match(a.ok === false ? a.reason : "", /하트비트에서 상태를 확인해 주세요\./);
    assert.doesNotMatch(a.ok === false ? a.reason : "", /맡기기/);
  }
  // 자동 일의 이유 문구는 그대로다.
  const auto = admit(w.app, req(w.project.id, "auto", "delegate"));
  assert.equal(auto.ok === false && auto.reason, "모두 멈춤 중이에요 - 새 자동 실행을 시작하지 않아요");
  // ORB-291 S07: 사람이 누른 관측 진단은 '자동'이라 하지 않는다
  const diag = admit(w.app, { kind: "observe-diagnose", trigger: "human", projectId: w.project.id, agentId: null });
  assert.equal(diag.ok === false && diag.code, "ESTOP");
  assert.match(diag.ok === false ? diag.reason : "", /사람이 누른 일도/);
  assert.doesNotMatch(diag.ok === false ? diag.reason : "", /자동/);
  // 깨진 ESTOP 은 사람 위임에도 문제 문구로 막는다(fail-closed).
  writeFileSync(estopPath(w.home), "not json");
  const broken = admit(w.app, human(w.project.id, "check", true));
  assert.equal(broken.ok === false && broken.code, "ESTOP");
  setEstop(w.app, { on: false, by: "person:test" });
  assert.deepEqual(admit(w.app, human(w.project.id, "check", true)), { ok: true }, "ESTOP 을 풀었는데 막혔다");
});

test("ORB-145 reject 경계: ESTOP 중에도 사람 watch·review 는 통과한다", () => {
  const w = world();
  setEstop(w.app, { on: true, by: "person:test" });
  for (const kind of ["watch", "review"] as const) {
    assert.deepEqual(admit(w.app, req(w.project.id, "human", kind)), { ok: true }, `사람이 누른 ${kind} 이 ESTOP 에 막혔다`);
    // 단계·착수 카드 표시가 잘못 붙어 와도 위임이 아니면 ESTOP 범위를 넓히지 않는다.
    assert.deepEqual(admit(w.app, { ...req(w.project.id, "human", kind), stage: "check", startCard: true }), { ok: true }, `${kind} 에 붙은 stage 가 ESTOP 을 걸었다`);
    const a = admit(w.app, req(w.project.id, "auto", kind));
    assert.equal(a.ok === false && a.code, "ESTOP", `자동 ${kind} 이 ESTOP 을 지나갔다`);
  }
});

test("ORB-145 무인 조건: 착수 카드 위임의 검사 단계는 격리도 허용 카드도 없으면 no_isolated_executor", () => {
  const w = world();
  saveBrain(w.app, { name: "here", kind: "fake" }, "test");
  for (const brain of [null, "here"]) {
    const a = admit(w.app, human(w.project.id, "check", true, brain));
    assert.equal(a.ok === false && a.code, "no_isolated_executor", `착수 카드 위임이 무인 조건 없이 후보 검사로 갔다(모델 ${brain})`);
    assert.match(a.ok === false ? a.reason : "", /무인 실행 조건이 없어요/); // ORB-432 F4: 무인 실행 조건 한 문장 + 다음 행동
  }
  const none = admit(w.app, human(null, "check", true));
  assert.equal(none.ok === false && none.code, "no_isolated_executor", "프로젝트 없는 착수 카드 검사가 열렸다");
  const missing = admit(w.app, human("prj-no-such", "check", true));
  assert.equal(missing.ok === false && missing.code, "no_isolated_executor", "없는 프로젝트의 착수 카드 검사가 열렸다");
});

test("ORB-145 무인 조건: 착수 카드 위임의 입장(stage start)·직접 위임(startCard 없음) 검사 단계는 무인 조건에 막히지 않는다", () => {
  const w = world();
  saveBrain(w.app, { name: "here", kind: "fake" }, "test");
  assert.equal(unattendedOf(w.app, w.project.id).ok, false, "전제: 무인 조건이 없는 프로젝트");
  assert.deepEqual(admit(w.app, human(w.project.id, "start", true, "here")), { ok: true }, "착수 카드 위임의 입장(모델 실행)을 무인 조건으로 막았다");
  assert.deepEqual(admit(w.app, human(w.project.id, undefined, true, "here")), { ok: true }, "단계 없는(입장) 착수 카드 위임을 막았다");
  assert.deepEqual(admit(w.app, human(w.project.id, "check", false, "here")), { ok: true }, "직접 위임한 위임의 검사 단계를 무인 조건으로 막았다(결정 범위 밖)");
  assert.deepEqual(admit(w.app, human(w.project.id, "check", undefined, "here")), { ok: true }, "착수 카드 표시 없는 검사 단계를 막았다");
  // 자동 위임은 단계와 상관없이 기존대로 막힌다.
  for (const stage of [undefined, "start", "check"] as const) {
    const a = admit(w.app, { ...req(w.project.id, "auto", "delegate"), brain: "here", ...(stage === undefined ? {} : { stage }) });
    assert.equal(a.ok === false && a.code, "no_isolated_executor", `자동 위임(${stage})이 무인 조건 없이 열렸다`);
  }
});

test("ORB-145 무인 조건: 적용된 허용 카드 또는 격리 실행 환경(모델은 local)면 착수 카드 검사 단계가 열린다 - 접수만 된 카드·보관 프로젝트는 막힘", () => {
  // 허용 카드: 접수만 → 막힘, 적용 → 열림.
  const w = world();
  const id = unattendedCard(w, false);
  const a = admit(w.app, human(w.project.id, "check", true));
  assert.equal(a.ok === false && a.code, "no_isolated_executor", "접수만 된 허용 카드로 착수 카드 검사가 열렸다");
  applyApproval(w.app, id, "test");
  assert.deepEqual(admit(w.app, human(w.project.id, "check", true)), { ok: true }, "적용된 허용 카드인데 착수 카드 검사가 막혔다");
  updateProject(w.app, w.project.id, { archived: true }, "test");
  const ar = admit(w.app, human(w.project.id, "check", true));
  assert.equal(ar.ok === false && ar.code, "no_isolated_executor", "보관 프로젝트에서 착수 카드 검사가 열렸다");

  // 격리 장소: 두뇌가 이 PC(local)에서 돌아도 착수 카드 검사는 열린다 - 두뇌 실행은 사람이 승인했고 검사는 프로젝트 장소가 감싼다.
  const v = world();
  v.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, config TEXT, isolated INTEGER)");
  v.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'box', '{}', 1)").run();
  v.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(v.project.id);
  saveBrain(v.app, { name: "here", kind: "fake" }, "test");
  assert.deepEqual(admit(v.app, human(v.project.id, "check", true, "here")), { ok: true }, "격리 실행 환경인데 모델이 local 이라고 착수 카드 검사를 막았다");
  // 같은 조건의 자동 위임은 두뇌도 격리여야 한다(기존 규칙 그대로).
  const auto = admit(v.app, { ...req(v.project.id, "auto", "delegate"), brain: "here", stage: "check" });
  assert.equal(auto.ok === false && auto.code, "no_isolated_executor", "자동 위임의 모델 격리 요구가 사라졌다");
  updateProject(v.app, v.project.id, { archived: true }, "test");
  const va = admit(v.app, human(v.project.id, "check", true, "here"));
  assert.equal(va.ok === false && va.code, "no_isolated_executor", "보관 프로젝트의 격리 실행 환경으로 착수 카드 검사가 열렸다");
});
