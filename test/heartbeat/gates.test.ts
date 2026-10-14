// 하트비트 문 — ESTOP(파일 있음·깨짐·폴더 = 멈춤, 지우면 풀림, 사람 trigger 는 안 막음)과 무인 실행 조건(격리 장소 또는 "적용된" 허용 카드).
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

test("ESTOP: 파일이 있으면 자동(auto) 일은 ESTOP 으로 막히고 사람(human) 일은 막지 않는다 — 지우면 다시 돈다, 둘 다 감사 기록", () => {
  const w = world();
  unattendedCard(w);
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  const s = setEstop(w.app, { on: true, by: "person:test", reason: "배포 중" });
  assert.deepEqual([s.on, s.broken, s.reason, s.by], [true, false, "배포 중", "person:test"]);
  for (const kind of ["watch", "delegate", "routine", "review"] as const) {
    const a = admit(w.app, req(w.project.id, "auto", kind));
    assert.equal(a.ok === false && a.code, "ESTOP", kind);
    assert.deepEqual(admit(w.app, req(w.project.id, "human", kind)), { ok: true }, `사람이 누른 ${kind} 이 ESTOP 에 막혔다`);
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

test("reject: 접수만 된(적용 안 된) 무인 허용 카드로는 자동 감시를 열지 않는다 — 적용하면 열린다", () => {
  const w = world();
  const id = unattendedCard(w, false);
  const a = admit(w.app, req(w.project.id, "auto"));
  assert.equal(a.ok === false && a.code, "no_isolated_executor", "접수만으로 무인 실행이 열렸다");
  // 적용하면 열린다(효력은 적용된 답만).
  applyApproval(w.app, id, "test");
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true });
  assert.equal(unattendedOf(w.app, w.project.id).allowLocal, true);
});

test("무인 실행 조건: 격리 실행 장소(exec_locations.isolated)가 붙은 프로젝트는 카드 없이 열린다 — local 이거나 모양 모르는 표는 격리 아님", () => {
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

test("reject: 실행 장소 이름이 모호하면 격리로 보지 않는다 — 기본값 local 은 같은 이름의 격리 장소가 있어도 격리 아님, id·name 이 여러 줄에 걸리면 모두 격리여야 함", () => {
  const w = world();
  w.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, isolated INTEGER)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'local', 1)").run();
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "기본값 local 을 이름이 local 인 격리 장소로 봤다");
  // 'box' 는 격리 줄의 이름이자 비격리 줄의 id 다 — 아무 줄 하나로 열지 않는다.
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-2', 'docker', 'box', 1), ('box', 'ssh', 'other', 0)").run();
  w.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(w.project.id);
  assert.equal(admit(w.app, req(w.project.id, "auto")).ok, false, "모호한 이름을 격리로 봤다");
  w.app.db.prepare("DELETE FROM exec_locations WHERE id = 'box'").run();
  assert.deepEqual(admit(w.app, req(w.project.id, "auto")), { ok: true }, "모호함이 풀렸는데 격리로 보지 않는다");
});

test("reject: 보관한 프로젝트는 격리 장소·적용된 허용 카드가 있어도 무인 실행을 하지 않는다(남은 wake·재시도 포함)", () => {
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

test("reject: 격리 실행 장소(docker)는 검사만 감싼다 — 무인 위임은 두뇌도 격리 장소에서 돌 때만, 정책 명령 루틴은 늘 무인 로컬 실행 허용 카드가 있어야 한다(4단 통합)", () => {
  const w = world();
  w.app.db.exec("CREATE TABLE exec_locations (id TEXT PRIMARY KEY, kind TEXT, name TEXT, config TEXT, isolated INTEGER)");
  w.app.db.prepare("INSERT INTO exec_locations VALUES ('loc-1', 'docker', 'box', '{}', 1)").run();
  w.app.db.prepare("UPDATE projects SET exec_location = 'box' WHERE id = ?").run(w.project.id);
  const as = (kind: "watch" | "delegate" | "routine", brain: string | null) => admit(w.app, { ...req(w.project.id, "auto", kind), brain });
  assert.deepEqual(as("watch", null), { ok: true }, "격리 장소에서 자동 검사가 막혔다");
  saveBrain(w.app, { name: "boxed", kind: "fake", location: "box" }, "test");
  saveBrain(w.app, { name: "here", kind: "fake" }, "test");
  for (const brain of ["here", null, "no-such-brain"]) {
    const a = as("delegate", brain);
    assert.equal(a.ok === false && a.code, "no_isolated_executor", `두뇌(${brain})가 이 PC 에서 도는데 무인 위임이 열렸다`);
  }
  assert.deepEqual(as("delegate", "boxed"), { ok: true }, "두뇌도 격리 장소인데 무인 위임이 막혔다");
  const rt = as("routine", null);
  assert.equal(rt.ok === false && rt.code, "no_isolated_executor", "격리 장소만으로 정책 명령 루틴이 이 PC 에서 열렸다");
  assert.deepEqual(admit(w.app, { ...req(w.project.id, "human", "delegate"), brain: "here" }), { ok: true }, "사람이 누른 위임까지 막았다");
  unattendedCard(w);
  assert.deepEqual(as("delegate", "here"), { ok: true }, "허용 카드를 적용했는데 위임이 막혔다");
  assert.deepEqual(as("routine", null), { ok: true }, "허용 카드를 적용했는데 루틴이 막혔다");
});
