// 월간 운영 보고서 - 숫자(건수·준수율·평균), UTC 달 경계, 확정 공수만 합계(미확정은 따로), 처리한 변경, 비용 원장 있음/없음, HTML·Markdown 이스케이프.
import assert from "node:assert/strict";
import test from "node:test";
import { startRun, endRun } from "../../src/org/runs.ts";
import { transitionWork } from "../../src/org/work.ts";
import { MAX_REPORT_REQUESTS, addTimeEntry, createCustomer, monthlyReport,renderReportHtml, renderReportMarkdown, reportFile, requestTimeConfirm, submitRequest, updateCustomer, getCustomer, linkProjectCustomer } from "../../src/sism/index.ts";
import { createProject } from "../../src/org/projects.ts";
import { throwsCode } from "../org/helpers.ts";
import { type World, approveAndApply, complete, world } from "./helpers.ts";

/** 시계를 그 시각으로(앞으로만). */
const to = (w: World, iso: string): void => {
  const d = (Date.parse(iso) - w.clock.now().getTime()) / 1000;
  if (d < 0) throw new Error("시계는 앞으로만");
  w.clock.advance(d);
};

function october() {
  const w = world("2026-10-01T00:00:00.000Z");
  const req = (kind: string, priority: string, title: string) => submitRequest(w.app, { projectId: w.project.id, kind, priority, title }, "test").item;
  // A: P1 장애 - 10분에 응답, 200분에 해결(둘 다 지킴)
  const a = req("incident", "P1", "결제 장애");
  complete(w.app, w.project.id, a.id, { clock: w.clock, respondAfterMin: 10, resolveAfterMin: 190 });
  // B: P2 변경 - 90분에 응답(60분 놓침), 600분에 해결(480분 놓침)
  to(w, "2026-10-02T00:00:00.000Z");
  const b = req("change", "P2", "화면 문구 변경");
  complete(w.app, w.project.id, b.id, { clock: w.clock, respondAfterMin: 90, resolveAfterMin: 510 });
  // C: P3 문의 - 응답 없음(보고서 때는 두 기한 모두 넘김)
  to(w, "2026-10-03T00:00:00.000Z");
  const c = req("inquiry", "P3", "계정 문의");
  // 실행 기록에 묶인 커밋·영수증(처리한 변경)
  const run = startRun(w.app, { kind: "manual", projectId: w.project.id, workItemId: b.id });
  endRun(w.app, run.id, { status: "succeeded", outcome: "done", refs: { receiptIds: ["rcpt-aaaa-0001"], cardIds: ["card-bbbb"], commit: "0123456789abcdef0123456789abcdef01234567" } });
  // F: 정책이 없는 동안 받은 문의 - 기한 없음
  to(w, "2026-10-04T00:00:00.000Z");
  const cur = getCustomer(w.app, w.customer.id);
  updateCustomer(w.app, cur.id, cur.version, { slaPolicyId: null }, "test");
  const f = req("inquiry", "P3", "기한 없는 문의");
  updateCustomer(w.app, cur.id, cur.version + 1, { slaPolicyId: w.policy.id }, "test");
  // D: 10월의 마지막 순간(UTC)에 받은 문의 - 취소
  to(w, "2026-10-31T23:59:59.000Z");
  const d = req("inquiry", "P4", "월말 문의");
  transitionWork(w.app, d.id, "cancelled", "test");
  // E: 11월 첫 순간 - 10월 보고서에 들어가지 않는다
  to(w, "2026-11-01T00:00:00.000Z");
  const e = req("incident", "P1", "11월 장애");
  // 공수: 10월 120분 확정 + 30분 미확정
  addTimeEntry(w.app, { projectId: w.project.id, personId: w.approver.id, minutes: 120, date: "2026-10-15" }, "test");
  to(w, "2026-11-05T00:00:00.000Z");
  // 승인자의 공수는 다른 사람(owner)이 확정한다 - 자기 확정 금지.
  approveAndApply(w.app, requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test"), w.owner);
  addTimeEntry(w.app, { projectId: w.project.id, personId: w.approver.id, minutes: 30, date: "2026-10-16" }, "test");
  return { w, a, b, c, d, e, f };
}

test("보고서 숫자: 건수(종류·우선순위)·준수율(기한 없는 건 분모 밖)·평균 응답/해결 시간·UTC 달 경계", () => {
  const { w, a, e } = october();
  const r = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" });
  assert.equal(r.timezone, "UTC");
  assert.equal(r.from, "2026-10-01T00:00:00.000Z");
  assert.equal(r.to, "2026-11-01T00:00:00.000Z");
  assert.equal(r.requests.total, 5, "A·B·C·F·D - 11월 1일 0시의 E 는 빠진다");
  assert.ok(!r.requests.items.some((x) => x.workItemId === e.id));
  assert.ok(r.requests.items.some((x) => x.title === "월말 문의"), "10-31 23:59:59Z 는 10월");
  assert.deepEqual(r.requests.byKind, { incident: 1, change: 1, inquiry: 3 });
  assert.deepEqual(r.requests.byPriority, { P1: 1, P2: 1, P3: 2, P4: 1 });
  assert.equal(r.requests.open, 2, "C·F");
  assert.equal(r.requests.cancelled, 1);
  assert.equal(r.requests.outOfContract, 0);
  assert.deepEqual(r.sla.respond, { met: 1, missed: 2, pending: 0, noDeadline: 1, closed: 1, rate: 1 / 3 });
  assert.deepEqual(r.sla.resolve, { met: 1, missed: 2, pending: 0, noDeadline: 1, closed: 1, rate: 1 / 3 });
  assert.deepEqual(r.avg, { respondMinutes: 50, respondedCount: 2, resolveMinutes: 400, resolvedCount: 2 });
  assert.equal(r.requests.items.find((x) => x.workItemId === a.id)?.respond, "met");
  assert.equal(r.changes.resolvedChangeRequests, 1);
  assert.deepEqual(r.changes.runs.map((x) => [x.receiptIds, x.cardIds, x.commit?.slice(0, 7)]), [[["rcpt-aaaa-0001"], ["card-bbbb"], "0123456"]]);
  assert.deepEqual(r.changes.approvals, [], "공수 확정 카드는 11월에 적용됐다");
  const nov = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-11" });
  assert.equal(nov.requests.total, 1);
  assert.equal(nov.sla.respond.pending + nov.sla.respond.missed, 1);
  assert.equal(nov.changes.approvals.length, 1, "11월에 적용된 승인 카드");
});

test("보고서 공수: 확정 기록만 합계·M/M, 미확정은 추정으로 따로 보인다(HTML·Markdown 에도)", () => {
  const { w } = october();
  const r = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" });
  assert.equal(r.time.confirmedMinutes, 120);
  assert.equal(r.time.claimedMinutes, 30);
  assert.equal(r.time.mm, 0.013);
  const html = renderReportHtml(r);
  assert.match(html, /<th>확정<\/th><td class="n">2시간<\/td>/);
  assert.match(html, /미확정\(추정\)<\/th><td class="n">30분/);
  assert.match(html, /미확정 시간은 추정이라 합계에 넣지 않았어요\./);
  const md = renderReportMarkdown(r);
  assert.match(md, /\| 확정 \| 2시간 \| 1 \|/);
  assert.match(md, /\| 미확정\(추정\) \| 30분 \| 1 \|/);
  assert.match(md, /미확정 시간은 추정이라 합계에 넣지 않았어요\./);
});

test("비용: 원장 표가 없으면 '비용 원장 없음'(0 을 지어내지 않는다), 있으면 그 달·그 고객사 프로젝트만 읽고 가격 모름·구독은 따로", () => {
  const { w } = october();
  const none = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" }).cost;
  assert.equal(none.available, false);
  assert.match(none.note, /비용 원장 없음/);
  assert.match(renderReportHtml(monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" })), /비용 원장 없음/);
  const other = createProject(w.app, { name: "다른 고객사 일" }, "test");
  w.app.db.exec(`CREATE TABLE cost_events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, project_id TEXT, usd REAL, status TEXT NOT NULL, in_tok INTEGER, out_tok INTEGER, at TEXT NOT NULL)`);
  const ins = w.app.db.prepare("INSERT INTO cost_events (run_id, project_id, usd, status, in_tok, out_tok, at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  ins.run("r1", w.project.id, 1.5, "reported", 100, 50, "2026-10-10T00:00:00.000Z");
  ins.run("r2", w.project.id, 0.25, "estimated", 10, 5, "2026-10-11T00:00:00.000Z");
  ins.run("r3", w.project.id, null, "unpriced", 7, 3, "2026-10-12T00:00:00.000Z");
  ins.run("r4", w.project.id, null, "subscription", 0, 0, "2026-10-13T00:00:00.000Z");
  ins.run("r5", other.id, 9, "reported", 0, 0, "2026-10-13T00:00:00.000Z");
  ins.run("r6", w.project.id, 9, "reported", 0, 0, "2026-11-01T00:00:00.000Z");
  const k = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" }).cost;
  assert.equal(k.available, true);
  assert.deepEqual(k.reported, { count: 1, usd: 1.5 });
  assert.deepEqual(k.estimated, { count: 1, usd: 0.25 });
  assert.deepEqual(k.unpriced, { count: 1 }, "가격 모름은 금액이 아니라 건수");
  assert.deepEqual(k.subscription, { count: 1 });
  assert.equal(k.knownUsd, 1.75);
  assert.equal(k.tokens, 175);
});

test("reject: 비용 원장의 사용량 모름(토큰 칸 비어 있음)은 토큰 합계에 0 으로 섞지 않고, 모르는 상태는 가격 모름으로 센다", () => {
  const { w } = october();
  w.app.db.exec(`CREATE TABLE cost_events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, project_id TEXT, usd REAL, status TEXT NOT NULL, in_tok INTEGER, out_tok INTEGER, at TEXT NOT NULL)`);
  const ins = w.app.db.prepare("INSERT INTO cost_events (run_id, project_id, usd, status, in_tok, out_tok, at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  ins.run("r1", w.project.id, 1.5, "reported", 100, 50, "2026-10-10T00:00:00.000Z");
  ins.run("r2", w.project.id, null, "unpriced", null, null, "2026-10-11T00:00:00.000Z"); // 사용량 모름
  ins.run("r3", w.project.id, null, "none", 0, 0, "2026-10-12T00:00:00.000Z"); // 두뇌를 부르지 않음 - 쓴 것 없음
  ins.run("r4", w.project.id, 2, "future-status", 10, 10, "2026-10-13T00:00:00.000Z"); // 이 보고서가 모르는 상태
  const r = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" });
  const k = r.cost;
  assert.equal(k.tokens, 170, "아는 토큰만 합친다");
  assert.equal(k.tokensUnknown, 1, "사용량 모름은 따로 센다");
  assert.deepEqual(k.unpriced, { count: 2 }, "모르는 상태는 금액을 모르는 것으로");
  assert.equal(k.knownUsd, 1.5, "모르는 상태의 금액은 아는 합계에 넣지 않는다");
  assert.match(renderReportHtml(r), /사용량 모름 1건/);
  assert.match(renderReportMarkdown(r), /사용량 모름 1건/);
});

test("reject: 한 달 요청이 셀 수 있는 상한보다 많으면 건수는 전체로, 숫자가 일부만 센 것임을 보고서에 적는다", () => {
  const w = world("2026-10-01T00:00:00.000Z");
  const at = "2026-10-02T00:00:00.000Z";
  w.app.db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO work_items (id, project_id, title, kind, priority, status, customer_id, created_at, updated_at)
       SELECT printf('work-bulk-%08x', i), ?, '문의', 'inquiry', 'P4', 'todo', ?, ?, ? FROM n`,
    )
    .run(MAX_REPORT_REQUESTS + 1, w.project.id, w.customer.id, at, at);
  w.app.db.prepare("INSERT INTO sm_requests (work_item_id, project_id, customer_id, received_at) SELECT id, project_id, customer_id, created_at FROM work_items WHERE id LIKE 'work-bulk-%'").run();
  const r = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-10" });
  assert.equal(r.requests.total, MAX_REPORT_REQUESTS + 1, "건수는 전체");
  assert.equal(r.requests.counted, MAX_REPORT_REQUESTS);
  assert.equal(r.requests.countsTruncated, true);
  assert.match(renderReportHtml(r), new RegExp(`앞의 ${MAX_REPORT_REQUESTS}건만 셌어요`));
  assert.match(renderReportMarkdown(r), new RegExp(`앞의 ${MAX_REPORT_REQUESTS}건만 셌어요`));
  const small = monthlyReport(w.app, { customerId: w.customer.id, month: "2026-09" });
  assert.equal(small.requests.countsTruncated, false);
  assert.doesNotMatch(renderReportHtml(small), /건만 셌어요/);
});

test("reject: 사용자 글자는 HTML 로 해석되지 않는다 - 제목·고객사 이름의 <script>·따옴표, Markdown 의 표·링크 문법", () => {
  const w = world("2026-10-05T00:00:00.000Z");
  const evil = createCustomer(w.app, { name: `가상<b>고객</b>"'`, contact: "<img src=x onerror=alert(1)>" }, "test");
  const p = createProject(w.app, { name: "<i>프로젝트</i>" }, "test");
  linkProjectCustomer(w.app, p.id, evil.id, "test");
  submitRequest(w.app, { projectId: p.id, kind: "incident", priority: "P1", title: "<script>alert(1)</script> | [링크](javascript:alert(1))" }, "test");
  const r = monthlyReport(w.app, { customerId: evil.id, month: "2026-10" });
  const html = renderReportHtml(r);
  assert.doesNotMatch(html, /<script/i, "스크립트 태그가 없다");
  assert.doesNotMatch(html, /<img|가상<b>|<i>프로젝트/i, "사용자 글자의 태그가 그대로 들어가지 않는다");
  assert.match(html, /&lt;i&gt;프로젝트&lt;\/i&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, "담당자 칸도 글자 그대로");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /가상&lt;b&gt;고객&lt;\/b&gt;&quot;&#39;/);
  assert.equal(html.match(/<style>/g)?.length, 1, "스타일은 <style> 하나");
  assert.doesNotMatch(html, /<link|<[a-z][^>]*\s(?:src|href)=|https?:\/\//i, "바깥 자원·속성 주입 없음");
  const md = renderReportMarkdown(r);
  assert.match(md, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(md, /\\\[링크\\\]\(javascript:alert\(1\)\)/, "링크 문법은 글자 그대로");
  assert.match(md, / \\\| /, "표를 깨는 | 는 이스케이프");
  assert.doesNotMatch(md, /<script|<img/i);
  const f = reportFile(r, "md");
  assert.equal(f.contentType, "text/markdown; charset=utf-8");
  assert.equal(f.filename, `orbit-report-2026-10-${evil.id}.md`, "파일 이름에 사용자 글자를 넣지 않는다");
  assert.equal(reportFile(r, "html").contentType, "text/html; charset=utf-8");
});

test("reject: 달 모양·고객사 id 가 틀리면 보고서를 만들지 않는다", () => {
  const w = world();
  for (const m of ["2026-13", "2026-1", "202610", "", null]) throwsCode(() => monthlyReport(w.app, { customerId: w.customer.id, month: m }), "BAD_INPUT", String(m));
  throwsCode(() => monthlyReport(w.app, { customerId: "cus-nope-00000000", month: "2026-10" }), "NOT_FOUND");
  throwsCode(() => monthlyReport(w.app, { customerId: "../x", month: "2026-10" }), "BAD_INPUT");
});
