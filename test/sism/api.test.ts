// SI/SM API(HTTP) - 권한: 고객사·SLA 정책은 전체 owner 만, 프로젝트↔고객사는 프로젝트 관리자만, 요청·응답·공수·확정 카드는 그 프로젝트의 결정 권한.
// 반례: 다른 프로젝트 owner·구성원 아닌 approver·viewer 는 403 이고 아무것도 바뀌지 않는다. 보고서는 JSON 미리보기 + md·html 내려받기 본문.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { Approval } from "../../src/approvals/approvals.ts";
import { run } from "../../src/core/db.ts";
import { addPerson, createProject, getProject, setMember } from "../../src/org/projects.ts";
import { getWork, listWork } from "../../src/org/work.ts";
import { type Customer, type SlaPolicy, type SmRequest, type TimeEntry, getTimeEntry, listCustomers, listSlaPolicies, listTimeEntries } from "../../src/sism/index.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { cleanup, client, clock, login, memApp, serve } from "../web/helpers.ts";
import { STD_TARGETS } from "./helpers.ts";

after(cleanup);

async function world() {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const app = memApp({ now: c.now });
  const owner = addPerson(app, { name: "주인" }, "test"); // 처음 사람 = 전체 owner
  const member = addPerson(app, { name: "구성원" }, "test"); // P 의 approver
  const pm = addPerson(app, { name: "프로젝트주인" }, "test"); // P 의 owner
  const outsider = addPerson(app, { name: "바깥사람" }, "test"); // 전체 approver, P 구성원 아님
  const otherOwner = addPerson(app, { name: "다른주인" }, "test"); // Q 의 owner
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const P = createProject(app, { name: "운영-P", mode: "sm" }, "test");
  const Q = createProject(app, { name: "운영-Q", mode: "sm" }, "test");
  setMember(app, P.id, member.id, "approver", "test");
  setMember(app, P.id, pm.id, "owner", "test");
  setMember(app, Q.id, otherOwner.id, "owner", "test");
  setMember(app, P.id, viewer.id, "viewer", "test");
  const ws = await serve(app);
  const as = async (p: { id: string }) => client(ws, await login(app, ws, p.id));
  const o = await as(owner);
  const pol = (await o.post("/api/sla-policies", { name: "기본", targets: STD_TARGETS })).json as SlaPolicy;
  const cus = (await o.post("/api/customers", { name: "가상고객-API", slaPolicyId: pol.id, contractStart: "2026-01-01", contractEnd: "2026-12-31" })).json as Customer;
  assert.equal((await o.put(`/api/sism/projects/${P.id}/customer`, { customerId: cus.id })).status, 200);
  return { app, c, owner, member, pm, outsider, otherOwner, viewer, P, Q, pol, cus, as, o };
}

test("고객사·SLA 정책은 이 PC 의 owner 만 만들고 고치고 지운다 - 다른 사람은 403 이고 아무것도 바뀌지 않는다", async () => {
  const w = await world();
  const others = [w.member, w.pm, w.outsider, w.otherOwner, w.viewer];
  for (const p of others) {
    const c = await w.as(p);
    assert.equal((await c.post("/api/customers", { name: `가상-${p.name}` })).status, 403, `${p.name} 고객사 만들기`);
    assert.equal((await c.patch(`/api/customers/${w.cus.id}`, { version: 1, name: "바뀜" })).status, 403, `${p.name} 고객사 고치기`);
    assert.equal((await c.del(`/api/customers/${w.cus.id}`)).status, 403, `${p.name} 고객사 지우기`);
    assert.equal((await c.post("/api/sla-policies", { name: `정책-${p.name}`, targets: STD_TARGETS })).status, 403);
    assert.equal((await c.patch(`/api/sla-policies/${w.pol.id}`, { version: 1, name: "바뀜" })).status, 403);
    assert.equal((await c.del(`/api/sla-policies/${w.pol.id}`)).status, 403);
    assert.equal((await c.get("/api/customers")).status, 200, "읽기는 된다");
  }
  assert.deepEqual(listCustomers(w.app).map((x) => [x.name, x.version]), [["가상고객-API", 1]]);
  assert.deepEqual(listSlaPolicies(w.app).map((x) => [x.name, x.version]), [["기본", 1]]);
  // owner 는 된다 - 쓰는 곳이 있는 정책·고객사는 지우지 않는다(409)
  assert.equal((await w.o.patch(`/api/customers/${w.cus.id}`, { version: 1, contact: "담당 나" })).status, 200);
  assert.equal((await w.o.del(`/api/sla-policies/${w.pol.id}`)).status, 409);
  assert.equal((await w.o.del(`/api/customers/${w.cus.id}`)).status, 409);
  assert.equal((await w.o.post("/api/sla-policies", { name: "틀림", targets: { P1: { respondMin: 30, resolveMin: 10 } } })).status, 400);
});

test("프로젝트↔고객사 잇기는 프로젝트 관리자(전체 owner·프로젝트 owner)만 - approver·다른 프로젝트 owner 는 403", async () => {
  const w = await world();
  for (const p of [w.member, w.outsider, w.otherOwner]) {
    const c = await w.as(p);
    assert.equal((await c.put(`/api/sism/projects/${w.P.id}/customer`, { customerId: null })).status, 403, p.name);
  }
  assert.equal(getProject(w.app, w.P.id).customerId, w.cus.id, "그대로");
  const pmc = await w.as(w.pm);
  assert.equal((await pmc.put(`/api/sism/projects/${w.P.id}/customer`, { customerId: null })).status, 200);
  assert.equal(getProject(w.app, w.P.id).customerId, null);
  assert.equal((await pmc.put(`/api/sism/projects/${w.P.id}/customer`, { customerId: "cus-nope-00000000" })).status, 404);
  assert.equal((await pmc.put(`/api/sism/projects/${w.Q.id}/customer`, { customerId: w.cus.id })).status, 403, "남의 프로젝트");
});

test("요청 접수·응답: 그 프로젝트의 결정 권한이 있어야 한다 - 구성원 아닌 approver·다른 프로젝트 owner·viewer 는 403, 이슈가 생기지 않는다", async () => {
  const w = await world();
  const body = { projectId: w.P.id, kind: "incident", priority: "P1", title: "주문 안 됨", reporter: "고객 담당" };
  for (const p of [w.outsider, w.otherOwner, w.viewer]) {
    const r = await (await w.as(p)).post("/api/sism/requests", body);
    assert.equal(r.status, 403, p.name);
  }
  assert.equal(listWork(w.app, { projectId: w.P.id }).length, 0);
  const mc = await w.as(w.member);
  const r = await mc.post("/api/sism/requests", body);
  assert.equal(r.status, 200, r.text);
  const out = r.json as { item: WorkItem; request: SmRequest; warnings: string[] };
  assert.equal(out.item.slaRespondBy, "2026-10-13T09:30:00.000Z");
  assert.equal(out.request.reporter, "고객 담당");
  assert.equal(out.request.customerName, "가상고객-API");
  assert.equal((await mc.post("/api/sism/requests", { ...body, kind: "task" })).status, 400);
  const list = (await (await w.as(w.viewer)).get(`/api/sism/requests?open=1&customerId=${w.cus.id}`)).json as { requests: SmRequest[] };
  assert.deepEqual(list.requests.map((x) => x.title), ["주문 안 됨"], "읽기는 viewer 도");
  for (const p of [w.outsider, w.otherOwner, w.viewer]) {
    assert.equal((await (await w.as(p)).post(`/api/work/${out.item.id}/respond`)).status, 403, p.name);
  }
  assert.equal(getWork(w.app, out.item.id).respondedAt, null, "403 은 아무것도 바꾸지 않는다");
  const ok = await mc.post(`/api/work/${out.item.id}/respond`);
  assert.equal(ok.status, 200);
  assert.equal((ok.json as { already: boolean }).already, false);
  assert.ok(getWork(w.app, out.item.id).respondedAt !== null);
});

test("FX14b RVS-2 masks legacy issue text returned by SLA requests and respond", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "Owner" }, "test");
  const project = createProject(app, { name: "Project", mode: "sm" }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const created = await api.post("/api/sism/requests", { projectId: project.id, kind: "incident", priority: "P1", title: "placeholder" });
  assert.equal(created.status, 200);
  const { item } = created.json as { item: WorkItem };
  const cookie = "C".repeat(32);
  const csrf = "H".repeat(32);
  const title = `compatibility request orbit_sid_4747=${cookie}`;
  const body = `requested service x-orbit-csrf: ${csrf}`;
  run(app.db, "UPDATE work_items SET title = ?, body = ? WHERE id = ?", title, body, item.id);
  const list = await api.get(`/api/sism/requests?projectId=${project.id}`);
  assert.equal(list.status, 200);
  assert.equal(list.text.includes(cookie), false, "SLA list leaked a credential");
  assert.equal((list.json as { requests: SmRequest[] }).requests[0]?.title, "compatibility request orbit_sid_4747=***");
  for (const already of [false, true]) {
    const response = await api.post(`/api/work/${item.id}/respond`);
    assert.equal(response.status, 200);
    assert.equal(response.text.includes(cookie) || response.text.includes(csrf), false, "SLA response leaked a credential");
    assert.deepEqual(response.json, {
      already, item: { ...getWork(app, item.id), title: "compatibility request orbit_sid_4747=***", body: "requested service x-orbit-csrf: ***" },
    });
  }
  const saved = getWork(app, item.id);
  assert.equal(saved.title === title && saved.body === body, true, "SLA response rewrote the legacy text");
});

test("공수: 내 공수는 결정 권한으로, 남의 공수는 프로젝트 관리자만 - 확정 카드는 승인 카드 API 로 답·적용해야 확정", async () => {
  const w = await world();
  const mc = await w.as(w.member);
  const pmc = await w.as(w.pm);
  const add = { projectId: w.P.id, minutes: 120, date: "2026-10-05", note: "장애 대응" };
  for (const p of [w.outsider, w.otherOwner]) assert.equal((await (await w.as(p)).post("/api/time-entries", add)).status, 403, p.name);
  assert.equal((await mc.post("/api/time-entries", { ...add, personId: w.pm.id })).status, 403, "approver 가 남의 공수");
  assert.equal(listTimeEntries(w.app).length, 0);
  const mine = (await mc.post("/api/time-entries", add)).json as TimeEntry;
  assert.equal(mine.personId, w.member.id, "작성자는 세션의 사람");
  assert.equal(mine.status, "claimed");
  const forMember = await pmc.post("/api/time-entries", { ...add, minutes: 30, personId: w.member.id });
  assert.equal(forMember.status, 200, "프로젝트 owner 는 남의 공수도");
  assert.equal((await mc.post("/api/time-entries", { ...add, minutes: 0 })).status, 400);
  assert.equal((await mc.post("/api/time-entries", { ...add, minutes: -10 })).status, 400);
  // 고치기·지우기
  assert.equal((await (await w.as(w.otherOwner)).patch(`/api/time-entries/${mine.id}`, { version: 1, minutes: 60 })).status, 403);
  assert.equal((await (await w.as(w.outsider)).del(`/api/time-entries/${mine.id}`)).status, 403);
  assert.equal(getTimeEntry(w.app, mine.id).minutes, 120);
  assert.equal((await pmc.patch(`/api/time-entries/${mine.id}`, { version: 1, minutes: 90 })).status, 200);
  // 확정 카드
  assert.equal((await (await w.as(w.outsider)).post("/api/sism/time-confirm", { projectId: w.P.id, month: "2026-10" })).status, 403);
  const card = (await mc.post("/api/sism/time-confirm", { projectId: w.P.id, month: "2026-10" })).json as Approval;
  assert.equal(card.kind, "time-confirm");
  assert.equal((await (await w.as(w.outsider)).post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403, "구성원 아닌 approver 는 답 못 함");
  // reject: 카드의 공수가 모두 자기(member) 것이면 승인을 받지 않는다 - 프로젝트 owner(pm)가 확정한다.
  assert.equal((await mc.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403, "자기 공수를 자기가 확정했다");
  assert.equal((await pmc.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 200);
  const sumOf = async () => ((await mc.get("/api/time-entries?month=2026-10")).json as { summary: { confirmedMinutes: number; claimedMinutes: number } }).summary;
  const before = await sumOf();
  assert.equal(before.confirmedMinutes, 0, "접수만으로는 미확정");
  assert.equal(before.claimedMinutes, 120);
  assert.equal((await mc.post(`/api/approvals/${card.id}/apply`)).status, 200);
  const s = await sumOf();
  assert.equal(s.confirmedMinutes, 120);
  assert.equal(s.claimedMinutes, 0);
  // 확정 기록은 고치지 못하고 정정 기록으로
  assert.equal((await mc.patch(`/api/time-entries/${mine.id}`, { version: 2, minutes: 10 })).status, 409);
  assert.equal((await (await w.as(w.outsider)).post(`/api/time-entries/${mine.id}/correct`, { minutes: 60 })).status, 403);
  const fix = await mc.post(`/api/time-entries/${mine.id}/correct`, { minutes: 60 });
  assert.equal(fix.status, 200, fix.text);
  assert.equal((fix.json as TimeEntry).corrects, mine.id);
});

test("reject: 공수 고치기·지우기·정정·확정 카드 - 다른 프로젝트 owner·구성원 아닌 approver 는 모두 403, approver 는 남의 기록에 403, 아무것도 바뀌지 않는다", async () => {
  const w = await world();
  const mc = await w.as(w.member);
  const pmc = await w.as(w.pm);
  const mine = (await mc.post("/api/time-entries", { projectId: w.P.id, minutes: 60, date: "2026-10-05" })).json as TimeEntry;
  const pms = (await pmc.post("/api/time-entries", { projectId: w.P.id, minutes: 45, date: "2026-10-06" })).json as TimeEntry;
  const done = (await mc.post("/api/time-entries", { projectId: w.P.id, minutes: 30, date: "2026-10-07" })).json as TimeEntry;
  const pmDone = (await pmc.post("/api/time-entries", { projectId: w.P.id, minutes: 15, date: "2026-10-08" })).json as TimeEntry;
  // 넷 다 확정한 뒤 mine·pms 는 정정 대상, 다시 미확정 둘을 만들어 고치기·지우기 대상
  const card = (await mc.post("/api/sism/time-confirm", { projectId: w.P.id, month: "2026-10" })).json as Approval;
  // member·pm 공수가 섞인 카드 - 둘 다 자기 것이 들어 있어 전체 owner 가 확정한다(자기 확정 금지).
  assert.equal((await w.o.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 200);
  assert.equal((await mc.post(`/api/approvals/${card.id}/apply`)).status, 200);
  const open = (await mc.post("/api/time-entries", { projectId: w.P.id, minutes: 20, date: "2026-10-09" })).json as TimeEntry;
  const pmOpen = (await pmc.post("/api/time-entries", { projectId: w.P.id, minutes: 25, date: "2026-10-10" })).json as TimeEntry;
  const snapshot = () => listTimeEntries(w.app).map((e) => [e.id, e.minutes, e.status, e.version]).sort();
  const before = snapshot();
  for (const p of [w.outsider, w.otherOwner]) {
    const c = await w.as(p);
    assert.equal((await c.patch(`/api/time-entries/${open.id}`, { version: 1, minutes: 5 })).status, 403, `${p.name} 고치기`);
    assert.equal((await c.del(`/api/time-entries/${open.id}`)).status, 403, `${p.name} 지우기`);
    assert.equal((await c.post(`/api/time-entries/${done.id}/correct`, { minutes: 5 })).status, 403, `${p.name} 정정`);
    assert.equal((await c.post("/api/sism/time-confirm", { projectId: w.P.id, month: "2026-10" })).status, 403, `${p.name} 확정 카드`);
  }
  // approver(구성원)는 자기 기록만 - 프로젝트 owner 의 기록은 고치기·지우기·정정·작성자 바꾸기 모두 403
  assert.equal((await mc.patch(`/api/time-entries/${pmOpen.id}`, { version: 1, minutes: 5 })).status, 403);
  assert.equal((await mc.del(`/api/time-entries/${pmOpen.id}`)).status, 403);
  assert.equal((await mc.post(`/api/time-entries/${pmDone.id}/correct`, { minutes: 5 })).status, 403);
  assert.equal((await mc.patch(`/api/time-entries/${open.id}`, { version: 1, personId: w.pm.id })).status, 403, "자기 기록을 남의 것으로 바꾸기");
  assert.deepEqual(snapshot(), before, "403 은 아무것도 바꾸지 않는다");
  assert.equal(listTimeEntries(w.app).filter((e) => e.corrects !== null).length, 0, "정정 기록도 생기지 않았다");
  assert.equal(getTimeEntry(w.app, mine.id).status, "confirmed");
  assert.equal(getTimeEntry(w.app, pms.id).status, "confirmed");
});

test("보고서: JSON 미리보기, md·html 은 내려받을 본문(종류·파일 이름), 모르는 형식은 400", async () => {
  const w = await world();
  const mc = await w.as(w.member);
  await mc.post("/api/sism/requests", { projectId: w.P.id, kind: "change", priority: "P2", title: "<b>배너</b> 바꾸기" });
  const v = await w.as(w.viewer);
  const j = await v.get(`/api/sism/report?customerId=${w.cus.id}&month=2026-10`);
  assert.equal(j.status, 200, j.text);
  assert.equal((j.json as { report: { requests: { total: number }; timezone: string } }).report.requests.total, 1);
  const md = (await v.get(`/api/sism/report?customerId=${w.cus.id}&month=2026-10&format=md`)).json as { file: { filename: string; contentType: string; body: string } };
  assert.equal(md.file.contentType, "text/markdown; charset=utf-8");
  assert.match(md.file.filename, /^orbit-report-2026-10-cus-[0-9a-z-]+\.md$/);
  assert.match(md.file.body, /가상고객-API/);
  assert.match(md.file.body, /&lt;b&gt;배너&lt;\/b&gt;/);
  const html = (await v.get(`/api/sism/report?customerId=${w.cus.id}&month=2026-10&format=html`)).json as { file: { contentType: string; body: string } };
  assert.equal(html.file.contentType, "text/html; charset=utf-8");
  assert.match(html.file.body, /^<!doctype html>/);
  assert.doesNotMatch(html.file.body, /<script/i);
  assert.equal((await v.get(`/api/sism/report?customerId=${w.cus.id}&month=2026-10&format=pdf`)).status, 400);
  assert.equal((await v.get(`/api/sism/report?customerId=${w.cus.id}&month=2026-1`)).status, 400);
});
