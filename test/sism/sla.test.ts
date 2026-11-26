// SM 요청과 SLA - 기한 계산(24시간·업무 시간), 접수 경고(고객사·정책 없음, 계약 기간 밖), 첫 응답, 틱 작업의 75% 임박·위반 알림(한 번씩), 완료·취소 제외.
import assert from "node:assert/strict";
import test from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { runTickTasks } from "../../src/core/hooks.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { checkoutWork, transitionWork } from "../../src/org/work.ts";
import { SLA_SCAN_LIMIT, addSlaMinutes, createSlaPolicy, getRequest, listRequests, respondWork, slaTick, submitRequest, updateCustomer } from "../../src/sism/index.ts";
import { throwsCode } from "../org/helpers.ts";
import { STD_TARGETS, complete, world } from "./helpers.ts";

const MIN = 60_000;
const plus = (iso: string, min: number): string => new Date(Date.parse(iso) + min * MIN).toISOString();
const sla = (app: Parameters<typeof listNotifications>[0], kind: string) => listNotifications(app, { limit: 500 }).filter((n) => n.kind === kind);

test("기한 계산: 24시간 정책이면 받은 시각 + 시한(P1 30분·240분 … P4 480분·4320분)", () => {
  const w = world();
  const at = w.clock.now().toISOString();
  for (const p of ["P1", "P2", "P3", "P4"] as const) {
    const r = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: p, title: `장애 ${p}` }, "test");
    assert.equal(r.item.slaRespondBy, plus(at, STD_TARGETS[p].respondMin), p);
    assert.equal(r.item.slaResolveBy, plus(at, STD_TARGETS[p].resolveMin), p);
    assert.equal(r.item.kind, "incident");
    assert.equal(r.item.customerId, w.customer.id);
    assert.equal(r.request.respond, "ok");
    assert.deepEqual(r.warnings, []);
  }
  const p1 = listRequests(w.app, { open: true }).find((x) => x.priority === "P1");
  assert.equal(p1?.respondBy, "2026-10-13T09:30:00.000Z", "P1 응답 30분");
  assert.equal(p1?.respondWarnAt, plus(at, 22.5), "75% 지점(30분의 75% → 22분 30초, 초 단위 - #484)");
});

test("기한 계산(업무 시간, UTC+9 월~금 9~18시): 금요일 17:50 에 받은 30분은 월요일 9:20, 주말에 받은 것은 월요일 9시부터 센다", () => {
  const clock = { businessHours: true, bizStartHour: 9, bizEndHour: 18, utcOffsetMin: 540 };
  // 2026-10-16 은 금요일. 17:50 KST = 08:50Z
  assert.equal(new Date("2026-10-16T08:50:00.000Z").getUTCDay(), 5);
  assert.equal(addSlaMinutes(new Date("2026-10-16T08:50:00.000Z"), 30, clock).toISOString(), "2026-10-19T00:20:00.000Z", "월요일 09:20 KST");
  // 토요일 10:00 KST 에 받은 60분 → 월요일 10:00 KST
  assert.equal(addSlaMinutes(new Date("2026-10-17T01:00:00.000Z"), 60, clock).toISOString(), "2026-10-19T01:00:00.000Z");
  // 수요일 07:00 KST(업무 전) 에 받은 120분 → 수요일 11:00 KST
  assert.equal(addSlaMinutes(new Date("2026-10-13T22:00:00.000Z"), 120, clock).toISOString(), "2026-10-14T02:00:00.000Z");
  // 하루(9시간)를 넘는 시한은 다음 업무일로 이어진다: 화요일 09:00 KST + 600분(10시간) → 수요일 10:00 KST
  assert.equal(addSlaMinutes(new Date("2026-10-13T00:00:00.000Z"), 600, clock).toISOString(), "2026-10-14T01:00:00.000Z");
  // 24시간 계산은 그대로 더한다
  assert.equal(addSlaMinutes(new Date("2026-10-16T08:50:00.000Z"), 30, { ...clock, businessHours: false }).toISOString(), "2026-10-16T09:20:00.000Z");
  throwsCode(() => addSlaMinutes(new Date(), -1, clock), "BAD_INPUT", "음수 시한");
});

test("업무 시간 정책으로 받은 요청은 그 정책의 기한을 쓰고, 75% 지점도 업무 시간으로 센다", () => {
  const w = world("2026-10-16T08:50:00.000Z"); // 금요일 17:50 KST
  updateCustomer(w.app, w.customer.id, w.customer.version, { slaPolicyId: null }, "test");
  const biz = createSlaPolicy(w.app, { name: "업무 시간", targets: STD_TARGETS, businessHours: true, utcOffsetMin: 540 }, "test");
  updateCustomer(w.app, w.customer.id, w.customer.version + 1, { slaPolicyId: biz.id }, "test");
  const r = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "금요일 저녁 장애" }, "test");
  assert.equal(r.item.slaRespondBy, "2026-10-19T00:20:00.000Z");
  assert.equal(r.request.respondWarnAt, "2026-10-19T00:12:30.000Z", "22분 30초 = 금 10분 + 월 12분 30초(초 단위 - #484)");
});

test("reject: 고객사가 없는 프로젝트·정책 없는 고객사는 기한 없이 받고 경고한다", () => {
  const w = world();
  const bare = createProject(w.app, { name: "고객사 없음" }, "test");
  const a = submitRequest(w.app, { projectId: bare.id, kind: "inquiry", priority: "P2", title: "문의" }, "test");
  assert.equal(a.item.slaRespondBy, null);
  assert.equal(a.item.slaResolveBy, null);
  assert.equal(a.request.respond, "none");
  assert.match(a.warnings.join("\n"), /고객사가 없어/);
  updateCustomer(w.app, w.customer.id, w.customer.version, { slaPolicyId: null }, "test");
  const b = submitRequest(w.app, { projectId: w.project.id, kind: "change", priority: "P1", title: "변경" }, "test");
  assert.equal(b.item.slaRespondBy, null);
  assert.match(b.warnings.join("\n"), /SLA 정책이 없어/);
});

test("reject: 계약 기간 밖에 받은 요청은 받되 경고를 남긴다(UTC 날짜)", () => {
  const w = world("2027-01-05T03:00:00.000Z");
  const r = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "계약 끝난 뒤 장애" }, "test");
  assert.ok(r.item.slaRespondBy !== null, "기한은 그래도 계산한다");
  assert.match(r.request.contractNote ?? "", /계약 기간\(2026-12-31까지\)/);
  assert.match(r.warnings.join("\n"), /계약을 확인하세요/);
  const before = world("2025-12-31T23:00:00.000Z");
  assert.match(submitRequest(before.app, { projectId: before.project.id, kind: "inquiry", priority: "P4", title: "계약 전 문의" }, "test").request.contractNote ?? "", /계약 시작/);
  const inside = world("2026-12-31T23:59:59.000Z");
  assert.equal(submitRequest(inside.app, { projectId: inside.project.id, kind: "inquiry", priority: "P4", title: "마지막 날" }, "test").request.contractNote, null);
});

test("reject: 요청 종류·우선순위·제목이 틀리면 아무것도 만들지 않는다", () => {
  const w = world();
  throwsCode(() => submitRequest(w.app, { projectId: w.project.id, kind: "task", priority: "P1", title: "x" }, "test"), "BAD_INPUT", "task 는 SM 요청 종류가 아니다");
  throwsCode(() => submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P0", title: "x" }, "test"), "BAD_INPUT");
  throwsCode(() => submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "" }, "test"), "BAD_INPUT");
  throwsCode(() => submitRequest(w.app, { projectId: "prj-nope-00000000", kind: "incident", priority: "P1", title: "x" }, "test"), "NOT_FOUND");
  assert.equal(listRequests(w.app).length, 0);
});

test("첫 응답: '응답함' 은 처음 시각만 남기고(두 번째는 already), 진행 중(체크아웃)으로 바뀐 첫 순간도 첫 응답이다", () => {
  const w = world();
  const a = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "응답 시험" }, "test").item;
  w.clock.advance(5 * 60);
  const r1 = respondWork(w.app, a.id, "person:x");
  assert.equal(r1.already, false);
  assert.equal(r1.item.respondedAt, "2026-10-13T09:05:00.000Z");
  w.clock.advance(60);
  const r2 = respondWork(w.app, a.id, "person:x");
  assert.equal(r2.already, true);
  assert.equal(r2.item.respondedAt, "2026-10-13T09:05:00.000Z", "처음 시각 그대로");
  assert.equal(getRequest(w.app, a.id).respond, "met");
  assert.ok(listAudit(w.app, { subject: a.id }).some((e) => e.action === "sism.respond"));

  const b = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "체크아웃 시험" }, "test").item;
  w.clock.advance(40 * 60); // 응답 기한(30분) 넘김
  const agent = createAgent(w.app, { name: "ops-lead", projectId: w.project.id }, "test");
  const run = startRun(w.app, { kind: "manual", agentId: agent.id, projectId: w.project.id, workItemId: b.id });
  const got = checkoutWork(w.app, b.id, run.id, agent.id);
  assert.ok(got !== null, "체크아웃");
  assert.equal(got.status, "in_progress");
  assert.equal(got.respondedAt, "2026-10-13T09:46:00.000Z", "진행 중이 된 순간이 첫 응답");
  assert.equal(getRequest(w.app, b.id).respond, "missed", "기한(30분) 뒤에 진행 중이 됐다");
  const c = submitRequest(w.app, { projectId: w.project.id, kind: "inquiry", priority: "P3", title: "취소 시험" }, "test").item;
  transitionWork(w.app, c.id, "cancelled", "test");
  throwsCode(() => respondWork(w.app, c.id, "test"), "CONFLICT", "취소된 이슈");
});

test("틱: 75% 가 지나면 주의 알림 한 번, 넘기면 긴급 알림 한 번 - 같은 틱을 몇 번 돌아도 늘지 않는다", async () => {
  const w = world();
  const a = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "느린 장애" }, "test").item;
  w.clock.advance(21 * 60);
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 0 }, "75% 전");
  w.clock.advance(60); // 22분 - 아직 75%(22분 30초) 전, 분으로 버리지 않는다(#484)
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 0 }, "22분은 아직 75% 전");
  w.clock.advance(30); // 22분 30초 = 75%
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 1, breached: 0 });
  slaTick(w.app, w.clock.now());
  w.clock.advance(60);
  slaTick(w.app, w.clock.now());
  const warns = sla(w.app, "sla.warn");
  assert.equal(warns.length, 1, "임박 알림은 한 번만");
  assert.equal(warns[0]?.severity, "warn");
  assert.equal(warns[0]?.ref, `#/work/${a.id}`);
  assert.match(warns[0]?.title ?? "", /응답 기한 임박/);
  assert.equal(getRequest(w.app, a.id).respond, "warn");

  w.clock.advance(8 * 60); // 31분 → 응답 기한 넘김
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 1 });
  slaTick(w.app, w.clock.now());
  const breaches = sla(w.app, "sla.breach");
  assert.equal(breaches.length, 1, "위반 알림은 한 번만");
  assert.equal(breaches[0]?.severity, "urgent");
  assert.match(breaches[0]?.title ?? "", /응답 기한 넘김/);
  assert.equal(getRequest(w.app, a.id).respond, "breach");

  // 해결 기한(240분)도 따로 본다 - 180분(75%)에 주의, 240분 넘으면 긴급
  w.clock.advance(150 * 60);
  // 틱 작업 등록부로도 돈다(하트비트가 부르는 길)
  assert.deepEqual(await runTickTasks(w.app, w.clock.now()), []);
  assert.equal(sla(w.app, "sla.warn").length, 2);
  assert.ok(sla(w.app, "sla.warn").some((n) => /해결 기한 임박/.test(n.title)));
  w.clock.advance(60 * 60);
  slaTick(w.app, w.clock.now());
  slaTick(w.app, w.clock.now());
  assert.equal(sla(w.app, "sla.breach").length, 2);
});

test("틱: 처음 본 때 이미 기한을 넘겼으면 임박 없이 위반만 낸다", () => {
  const w = world();
  submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "밤사이 장애" }, "test");
  w.clock.advance(45 * 60);
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 1 });
  assert.equal(sla(w.app, "sla.warn").length, 0);
});

test("reject: 위반 알림을 이미 낸 열린 이슈가 틱 상한만큼 쌓여도 새 요청의 임박 알림이 밀리지 않는다", () => {
  const w = world();
  const old = "2026-10-01T00:00:00.000Z";
  // 오래 열려 있는 장애 SLA_SCAN_LIMIT 건 - 응답·해결 기한을 모두 넘겼고 위반 알림도 이미 냈다(빠르게 SQL 로 채운다).
  w.app.db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO work_items (id, project_id, title, kind, priority, status, sla_respond_by, sla_resolve_by, created_at, updated_at)
       SELECT printf('work-old-%08x', i), ?, '오래된 장애', 'incident', 'P1', 'todo', ?, ?, ?, ? FROM n`,
    )
    .run(SLA_SCAN_LIMIT, w.project.id, plus(old, 30), plus(old, 240), old, old);
  for (const [target, col] of [["respond", "sla_respond_by"], ["resolve", "sla_resolve_by"]] as const) {
    w.app.db.prepare(`INSERT INTO sla_events (work_item_id, kind, target, deadline, at) SELECT id, 'breach', ?, ${col}, ? FROM work_items WHERE id LIKE 'work-old-%'`).run(target, old);
  }
  const fresh = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "새 장애" }, "test").item;
  w.clock.advance(22 * 60 + 30); // 새 요청의 응답 기한 75%(22분 30초)
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 1, breached: 0 }, "새 요청을 본다");
  assert.deepEqual(sla(w.app, "sla.warn").map((n) => n.ref), [`#/work/${fresh.id}`]);
  // 응답한 뒤에도 남은 해결 기한은 계속 본다
  respondWork(w.app, fresh.id, "test");
  w.clock.advance(170 * 60); // 192분 - 해결 기한(240분)의 75%(180분) 지남
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 1, breached: 0 });
  assert.ok(sla(w.app, "sla.warn").some((n) => /해결 기한 임박.*새 장애/.test(n.title)));
});

test("틱: 응답한 요청은 응답 기한을 더 보지 않고, 완료·취소된 이슈는 아무 알림도 없다", () => {
  const w = world();
  const a = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "응답함" }, "test").item;
  const b = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "취소함" }, "test").item;
  const d = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "끝냄" }, "test").item;
  respondWork(w.app, a.id, "test");
  transitionWork(w.app, b.id, "cancelled", "test");
  complete(w.app, w.project.id, d.id);
  w.clock.advance(35 * 60);
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 0 }, "응답 기한은 응답으로 끝났고, 해결 기한(240분)은 아직 75% 전");
  w.clock.advance(300 * 60);
  slaTick(w.app, w.clock.now());
  const all = listNotifications(w.app, { limit: 500 }).filter((n) => n.kind.startsWith("sla."));
  assert.deepEqual(all.map((n) => n.title).sort(), ["SLA 해결 기한 넘김 - 응답함"], "취소한 b·끝낸 d 는 알림 없음, a 는 해결 기한만");
  assert.equal(getRequest(w.app, d.id).resolve, "met");
  assert.equal(getRequest(w.app, b.id).respond, "closed");
  assert.equal(getRequest(w.app, b.id).resolve, "closed");
});
