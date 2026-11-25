// 월간 운영 보고서(고객사·달) - 요청 건수·SLA 준수율·평균 응답/해결 시간·처리한 변경·공수(확정만)·비용.
// 달의 경계와 모든 시각은 UTC 다(보고서에 적는다). 비용은 비용 원장(cost_events 표)이 있을 때만 읽는다 - 예산 모듈을 import 하지 않는다.
// 내보내기: HTML(인쇄용 독립 문서 - 스크립트 없음, 스타일은 <style> 하나) · Markdown. 사용자 문자열은 모두 HTML 이스케이프한다.
import { ensureApprovals } from "../approvals/approvals.ts";
import type { App } from "../core/app.ts";
import { all, jsonCol, one } from "../core/db.ts";
import { idOf } from "../core/errors.ts";
import { ensureRuns } from "../org/runs.ts";
import { PRIORITIES } from "../org/schema.ts";
import type { Priority } from "../org/work.ts";
import { getCustomer } from "./customers.ts";
import { SM_KINDS, ensureSism } from "./schema.ts";
import { type SlaState, getRequest } from "./sla.ts";
import { type TimeSummary, fmtMinutes, monthRange, timeSummary, utc } from "./time.ts";

export type Rate = { met: number; missed: number; pending: number; noDeadline: number; closed: number; rate: number | null };
export type ReportItem = {
  workItemId: string;
  title: string;
  kind: string;
  priority: Priority;
  status: string;
  receivedAt: string;
  respondBy: string | null;
  respondedAt: string | null;
  respond: SlaState;
  resolveBy: string | null;
  resolvedAt: string | null;
  resolve: SlaState;
  contractNote: string | null;
};
export type CostSummary = {
  available: boolean;
  note: string;
  /** 금액을 아는 것(reported + estimated)의 합. */
  knownUsd: number;
  reported: { count: number; usd: number };
  estimated: { count: number; usd: number };
  /** 가격을 모르는 사용 - 0 이 아니라 "모름"이다. */
  unpriced: { count: number };
  /** 구독 CLI 사용 - 금액 합계에 넣지 않고 따로 센다. */
  subscription: { count: number };
  /** 아는 토큰의 합 - 사용량을 모르는 줄은 0 으로 넣지 않고 tokensUnknown 으로 센다. */
  tokens: number | null;
  tokensUnknown: number;
};
export type MonthlyReport = {
  customer: { id: string; name: string; contractStart: string | null; contractEnd: string | null; contact: string };
  month: string;
  from: string;
  to: string;
  generatedAt: string;
  timezone: "UTC";
  projects: { id: string; name: string }[];
  requests: {
    /** 이 달에 받은 요청 전체 수. */
    total: number;
    /** 아래 숫자(종류·우선순위·준수율·평균)를 센 요청 수 - 상한(MAX_REPORT_REQUESTS)을 넘으면 total 보다 작다. */
    counted: number;
    countsTruncated: boolean;
    byKind: Record<string, number>;
    byPriority: Record<Priority, number>;
    open: number;
    cancelled: number;
    outOfContract: number;
    items: ReportItem[];
    /** 목록(items)이 상한에서 잘렸는가 - 숫자 합계는 잘리지 않는다. */
    itemsTruncated: boolean;
  };
  sla: { respond: Rate; resolve: Rate };
  avg: { respondMinutes: number | null; respondedCount: number; resolveMinutes: number | null; resolvedCount: number };
  changes: {
    resolvedChangeRequests: number;
    runs: { runId: string; workItemId: string | null; kind: string; commit: string | null; receiptIds: string[]; cardIds: string[] }[];
    approvals: { id: string; kind: string; title: string; appliedAt: string }[];
    note: string;
  };
  time: TimeSummary;
  cost: CostSummary;
};

/** 보고서 한 장이 하나씩 세는 요청 수 상한. 넘으면 건수(total)는 전체로 적고, 나머지 숫자는 앞의 이만큼만 셌다고 적는다. */
export const MAX_REPORT_REQUESTS = 5000;
const MAX_ITEMS = 300;

const emptyRate = (): Rate => ({ met: 0, missed: 0, pending: 0, noDeadline: 0, closed: 0, rate: null });

function tally(r: Rate, s: SlaState): void {
  if (s === "met") r.met++;
  else if (s === "missed" || s === "breach") r.missed++;
  else if (s === "ok" || s === "warn") r.pending++;
  else if (s === "none") r.noDeadline++;
  else r.closed++;
}

const finish = (r: Rate): Rate => ({ ...r, rate: r.met + r.missed === 0 ? null : r.met / (r.met + r.missed) });

const minutesBetween = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 60_000;
const avg = (xs: number[]): number | null => (xs.length === 0 ? null : Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10);

const tableExists = (app: App, name: string): boolean => one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name) !== undefined;

/** 비용 원장을 읽기만 한다. 표가 없거나 모양을 모르면 "없음"으로 적고 0 을 지어내지 않는다. */
function costOf(app: App, projectIds: string[], fromIso: string, toIso: string): CostSummary {
  const none = (note: string): CostSummary => ({ available: false, note, knownUsd: 0, reported: { count: 0, usd: 0 }, estimated: { count: 0, usd: 0 }, unpriced: { count: 0 }, subscription: { count: 0 }, tokens: null, tokensUnknown: 0 });
  if (!tableExists(app, "cost_events")) return none("비용 원장 없음 - 예산 기능을 켜면 비용이 여기에 모예요");
  // 보정 보기(ORB-223)가 있으면 그것을 읽는다 - 덧붙인 보정(두뇌 없는 관측 run → none)이 반영된 값이다.
  const ledger = one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = 'cost_ledger'") !== undefined ? "cost_ledger" : "cost_events";
  const cols = new Set(all<{ name: string }>(app.db, `PRAGMA table_info(${ledger})`).map((c) => String(c.name)));
  if (!["project_id", "usd", "status", "at"].every((c) => cols.has(c))) return none("비용 원장의 모양을 읽지 못했어요 - 비용을 싣지 않았어요");
  const out: CostSummary = { available: true, note: "구독 사용은 금액 합계에 넣지 않고, 가격을 모르는 사용은 0 이 아니라 '모름'으로 따로 세요", knownUsd: 0, reported: { count: 0, usd: 0 }, estimated: { count: 0, usd: 0 }, unpriced: { count: 0 }, subscription: { count: 0 }, tokens: null, tokensUnknown: 0 };
  if (projectIds.length === 0) return out;
  // 토큰 칸이 비어 있으면(사용량 모름) 0 으로 더하지 않고 따로 센다(D-025: 모르는 값은 0 이 아니다).
  const hasTok = cols.has("in_tok") && cols.has("out_tok");
  const tokens = hasTok ? "SUM(CASE WHEN in_tok IS NULL OR out_tok IS NULL THEN 0 ELSE in_tok + out_tok END)" : "NULL";
  const tokUnknown = hasTok ? "SUM(CASE WHEN in_tok IS NULL OR out_tok IS NULL THEN 1 ELSE 0 END)" : "0";
  const rows = all<{ status: string; n: number; usd: number | null; tok: number | null; tu: number | null }>(
    app.db,
    `SELECT status, COUNT(*) AS n, SUM(usd) AS usd, ${tokens} AS tok, ${tokUnknown} AS tu FROM ${ledger}
     WHERE project_id IN (${projectIds.map(() => "?").join(",")}) AND at >= ? AND at < ? GROUP BY status`,
    ...projectIds,
    fromIso,
    toIso,
  );
  let tok: number | null = hasTok ? 0 : null;
  for (const r of rows) {
    const n = Number(r.n);
    const usd = Number(r.usd ?? 0);
    if (r.status === "reported") out.reported = { count: n, usd };
    else if (r.status === "estimated") out.estimated = { count: n, usd };
    else if (r.status === "subscription") out.subscription = { count: n };
    // none = 두뇌를 부르지 않아 쓴 것 없음. 그 밖에 이 보고서가 모르는 상태는 금액을 모르는 것으로 센다(통과로 빼지 않는다).
    else if (r.status !== "none") out.unpriced = { count: out.unpriced.count + n };
    if (tok !== null) tok += Number(r.tok ?? 0);
    out.tokensUnknown += Number(r.tu ?? 0);
  }
  out.knownUsd = Math.round((out.reported.usd + out.estimated.usd) * 10_000) / 10_000;
  out.tokens = tok;
  return out;
}

/** 고객사·달의 월간 운영 보고서. 시계는 app.now - 아직 기한 전인 요청은 "진행 중"으로 분모에서 뺀다. */
export function monthlyReport(app: App, i: { customerId: unknown; month: unknown }): MonthlyReport {
  ensureSism(app);
  ensureRuns(app);
  ensureApprovals(app);
  const customer = getCustomer(app, idOf(i.customerId, "고객사"));
  const r = monthRange(i.month);
  const projects = all<{ id: string; name: string }>(app.db, "SELECT id, name FROM projects WHERE customer_id = ? ORDER BY name LIMIT 500", customer.id).map((p) => ({ id: String(p.id), name: String(p.name) }));
  const projectIds = projects.map((p) => p.id);

  const total = Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM sm_requests WHERE customer_id = ? AND received_at >= ? AND received_at < ?", customer.id, r.fromIso, r.toIso)?.n ?? 0);
  const ids = all<{ work_item_id: string }>(
    app.db,
    "SELECT work_item_id FROM sm_requests WHERE customer_id = ? AND received_at >= ? AND received_at < ? ORDER BY received_at LIMIT ?",
    customer.id, r.fromIso, r.toIso, MAX_REPORT_REQUESTS,
  ).map((x) => String(x.work_item_id));
  const byKind: Record<string, number> = Object.fromEntries(SM_KINDS.map((k) => [k, 0]));
  const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
  const respond = emptyRate();
  const resolve = emptyRate();
  const respondTimes: number[] = [];
  const resolveTimes: number[] = [];
  const items: ReportItem[] = [];
  let open = 0;
  let cancelled = 0;
  let outOfContract = 0;
  for (const id of ids) {
    const q = getRequest(app, id);
    byKind[q.kind] = (byKind[q.kind] ?? 0) + 1;
    byPriority[q.priority] = (byPriority[q.priority] ?? 0) + 1;
    if (q.status === "cancelled") cancelled++;
    else if (q.status !== "done") open++;
    if (q.contractNote !== null) outOfContract++;
    tally(respond, q.respond);
    tally(resolve, q.resolve);
    if (q.respondedAt !== null) respondTimes.push(minutesBetween(q.receivedAt, q.respondedAt));
    if (q.status === "done" && q.resolvedAt !== null) resolveTimes.push(minutesBetween(q.receivedAt, q.resolvedAt));
    if (items.length < MAX_ITEMS)
      items.push({ workItemId: q.workItemId, title: q.title, kind: q.kind, priority: q.priority, status: q.status, receivedAt: q.receivedAt, respondBy: q.respondBy, respondedAt: q.respondedAt, respond: q.respond, resolveBy: q.resolveBy, resolvedAt: q.resolvedAt, resolve: q.resolve, contractNote: q.contractNote });
  }

  const resolvedChangeRequests = Number(
    one<{ n: number }>(
      app.db,
      `SELECT COUNT(*) AS n FROM sm_requests r JOIN work_items w ON w.id = r.work_item_id
       WHERE r.customer_id = ? AND w.kind = 'change' AND w.status = 'done' AND w.resolved_at >= ? AND w.resolved_at < ?`,
      customer.id, r.fromIso, r.toIso,
    )?.n ?? 0,
  );
  const inList = projectIds.map(() => "?").join(",");
  const runs =
    projectIds.length === 0
      ? []
      : all<Record<string, unknown>>(
          app.db,
          `SELECT id, work_item_id, kind, refs FROM runs WHERE project_id IN (${inList}) AND status = 'succeeded' AND ended_at >= ? AND ended_at < ? ORDER BY ended_at LIMIT 200`,
          ...projectIds, r.fromIso, r.toIso,
        )
          .map((x) => {
            const refs = jsonCol<{ receiptIds?: unknown; cardIds?: unknown; commit?: unknown }>(x.refs, {});
            const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 20) : []);
            return { runId: String(x.id), workItemId: x.work_item_id === null ? null : String(x.work_item_id), kind: String(x.kind), commit: typeof refs.commit === "string" ? refs.commit : null, receiptIds: strs(refs.receiptIds), cardIds: strs(refs.cardIds) };
          })
          .filter((x) => x.commit !== null || x.receiptIds.length > 0 || x.cardIds.length > 0);
  const approvals =
    projectIds.length === 0
      ? []
      : all<{ id: string; kind: string; title: string; applied_at: string }>(
          app.db,
          `SELECT id, kind, title, applied_at FROM approvals WHERE project_id IN (${inList}) AND status = 'applied' AND answer = 'approve' AND applied_at >= ? AND applied_at < ? ORDER BY applied_at LIMIT 200`,
          ...projectIds, r.fromIso, r.toIso,
        ).map((x) => ({ id: String(x.id), kind: String(x.kind), title: String(x.title), appliedAt: String(x.applied_at) }));

  return {
    customer: { id: customer.id, name: customer.name, contractStart: customer.contractStart, contractEnd: customer.contractEnd, contact: customer.contact },
    month: r.month,
    from: r.fromIso,
    to: r.toIso,
    generatedAt: app.now().toISOString(),
    timezone: "UTC",
    projects,
    requests: { total, counted: ids.length, countsTruncated: total > ids.length, byKind, byPriority, open, cancelled, outOfContract, items, itemsTruncated: total > items.length },
    sla: { respond: finish(respond), resolve: finish(resolve) },
    avg: { respondMinutes: avg(respondTimes), respondedCount: respondTimes.length, resolveMinutes: avg(resolveTimes), resolvedCount: resolveTimes.length },
    changes: {
      resolvedChangeRequests,
      runs,
      approvals,
      note: "실행 기록에 묶인 커밋과 검사 기록, 카드, 그리고 적용된 승인 카드만 세요. 손으로 돌린 검사 기록은 저장소 화면이나 orbit check list 에서 보세요.",
    },
    time: timeSummary(app, { month: r.month, projectIds }),
    cost: costOf(app, projectIds, r.fromIso, r.toIso),
  };
}

// ── 내보내기 ──

/** HTML 이스케이프 - 보고서에 들어가는 사용자 문자열은 모두 이것을 거친다. */
export const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;"));

/** Markdown 표 칸 - HTML 이스케이프 + 링크·강조·코드·표 문법 글자를 글자 그대로. 줄바꿈은 공백으로. (# 은 줄 머리가 아니면 뜻이 없고, 엔티티 &#39; 를 깨므로 두지 않는다) */
export const mdText = (s: unknown): string => esc(s).replace(/[\r\n]+/g, " ").replace(/([\\`*_[\]|])/g, "\\$1");

const KIND_TEXT: Readonly<Record<string, string>> = { incident: "장애", change: "변경", inquiry: "문의" };
const STATUS_TEXT: Readonly<Record<string, string>> = { backlog: "백로그", todo: "할 일", in_progress: "진행 중", in_review: "검토 중", blocked: "막힘", done: "끝", cancelled: "취소" };
const SLA_TEXT: Readonly<Record<SlaState, string>> = { none: "- 기한 없음", ok: "◯ 여유", warn: "▲ 임박(75%)", breach: "■ 넘김", met: "✓ 지킴", missed: "✕ 늦음", closed: "- 취소" };

const pct = (r: Rate): string => (r.rate === null ? "해당 없음" : `${(r.rate * 100).toFixed(1)}%`);
const mins = (m: number | null): string => (m === null ? "없음" : fmtMinutes(Math.round(m)));
const usdText = (n: number): string => `$${n.toFixed(n >= 1 ? 2 : 4)}`;

function rateLine(r: Rate): string {
  return `지킴 ${r.met} · 놓침 ${r.missed}. 진행 중 ${r.pending}건과 기한 없음 ${r.noDeadline}건, 취소 ${r.closed}건은 분모에서 뺐어요`;
}

/** 요청이 상한보다 많아 숫자를 일부만 셌을 때의 안내(없으면 빈 글). */
const countsNote = (q: MonthlyReport["requests"]): string =>
  q.countsTruncated ? `요청이 많아 앞의 ${q.counted}건만 셌어요. 전체는 ${q.total}건이에요. 종류와 우선순위, 준수율, 평균은 이 ${q.counted}건으로 낸 숫자예요.` : "";

/** 토큰 합계 안내 - 사용량을 모르는 줄은 합계에 넣지 않았다고 적는다. */
const tokensNote = (k: CostSummary): string =>
  k.tokens === null ? "" : `토큰 합계 ${k.tokens.toLocaleString("en-US")}${k.tokensUnknown > 0 ? ` - 사용량 모름 ${k.tokensUnknown}건은 합계에 넣지 않았어요` : ""}`;

const STYLE = `
:root{color-scheme:light;--ink:#1f2330;--mute:#5d6475;--line:#d9dce5;--soft:#f4f5f9;--brand:#5b4bdb}
*{box-sizing:border-box}body{margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:var(--ink);background:#fff}
main{max-width:860px;margin:0 auto;padding:32px 24px 48px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;padding-bottom:4px;border-bottom:2px solid var(--brand)}
.sub,.note,footer{color:var(--mute)}.note{font-size:12px}
table{width:100%;border-collapse:collapse;margin:8px 0;font-size:13px}th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{background:var(--soft);font-weight:600}td.n{text-align:right;font-variant-numeric:tabular-nums}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin:12px 0}
.kpi{border:1px solid var(--line);border-radius:10px;padding:10px 12px}.kpi b{display:block;font-size:20px}
code{font:12px ui-monospace,Consolas,monospace;word-break:break-all}
footer{margin-top:32px;font-size:12px;border-top:1px solid var(--line);padding-top:8px}
@media print{main{padding:0}h2{break-after:avoid}table{break-inside:auto}tr{break-inside:avoid}}
`;

const row = (cells: string[], th = false): string => `<tr>${cells.map((c) => (th ? `<th>${c}</th>` : `<td>${c}</td>`)).join("")}</tr>`;
const numRow = (label: string, ...vals: string[]): string => `<tr><th>${label}</th>${vals.map((v) => `<td class="n">${v}</td>`).join("")}</tr>`;

/** 인쇄용 독립 HTML - 스크립트 없음, 외부 자원 없음, 스타일은 <style> 하나. */
export function renderReportHtml(r: MonthlyReport): string {
  const c = r.customer;
  const contract = c.contractStart === null && c.contractEnd === null ? "계약 기간 미등록" : `계약 ${esc(c.contractStart ?? "?")} ~ ${esc(c.contractEnd ?? "?")}`;
  const t = r.time;
  const parts: string[] = [];
  parts.push(`<header><h1>월간 운영 보고서</h1><p class="sub">${esc(c.name)} · ${esc(r.month)} · ${contract}${c.contact === "" ? "" : ` · 담당 ${esc(c.contact)}`}</p>
<p class="note">모든 날짜와 시각은 UTC 기준이에요. 달의 경계도 UTC 로 나눠요. 프로젝트: ${r.projects.length === 0 ? "없음" : r.projects.map((p) => esc(p.name)).join(", ")}</p></header>`);
  parts.push(`<section><h2>1. 요약</h2><div class="kpis">
<div class="kpi">요청<b>${r.requests.total}건</b></div>
<div class="kpi">응답 준수율<b>${pct(r.sla.respond)}</b></div>
<div class="kpi">해결 준수율<b>${pct(r.sla.resolve)}</b></div>
<div class="kpi">확정 공수<b>${fmtMinutes(t.confirmedMinutes)}</b>${t.mm} M/M</div>
</div></section>`);
  parts.push(`<section><h2>2. 요청 건수</h2><table>
${row(["종류", "건수"], true)}
${SM_KINDS.map((k) => numRow(KIND_TEXT[k] ?? k, String(r.requests.byKind[k] ?? 0))).join("\n")}
</table><table>
${row(["우선순위", "건수"], true)}
${PRIORITIES.map((p) => numRow(p, String(r.requests.byPriority[p]))).join("\n")}
</table><p class="note">아직 열린 요청 ${r.requests.open}건 · 취소 ${r.requests.cancelled}건 · 계약 기간 밖에 받은 요청 ${r.requests.outOfContract}건</p>${r.requests.countsTruncated ? `<p class="note">${esc(countsNote(r.requests))}</p>` : ""}</section>`);
  parts.push(`<section><h2>3. SLA 준수율</h2><table>
${row(["기한", "준수율", "내역"], true)}
${row(["응답", pct(r.sla.respond), rateLine(r.sla.respond)])}
${row(["해결", pct(r.sla.resolve), rateLine(r.sla.resolve)])}
</table><p class="note">준수율은 지킨 건수를 지킨 건수와 놓친 건수의 합으로 나눈 값이에요. 기한 없는 요청은 분모에서 빼고 따로 적었어요. 기한이 아직 오지 않은 열린 요청은 "진행 중"으로 셌어요.</p></section>`);
  parts.push(`<section><h2>4. 평균 응답·해결 시간</h2><table>
${row(["", "평균", "건수"], true)}
${numRow("응답", mins(r.avg.respondMinutes), String(r.avg.respondedCount))}
${numRow("해결", mins(r.avg.resolveMinutes), String(r.avg.resolvedCount))}
</table></section>`);
  parts.push(`<section><h2>5. 처리한 변경</h2><p>이 달에 끝낸 변경 요청 ${r.changes.resolvedChangeRequests}건</p>
${r.changes.runs.length === 0 ? "<p class=\"note\">실행 기록에 묶인 커밋·검사 기록·카드 없음</p>" : `<table>${row(["실행", "커밋", "검사 기록", "카드"], true)}${r.changes.runs.map((x) => row([`<code>${esc(x.runId)}</code>`, x.commit === null ? "-" : `<code>${esc(x.commit.slice(0, 12))}</code>`, x.receiptIds.map((s) => `<code>${esc(s)}</code>`).join("<br>") || "-", x.cardIds.map((s) => `<code>${esc(s)}</code>`).join("<br>") || "-"])).join("")}</table>`}
${r.changes.approvals.length === 0 ? "" : `<table>${row(["적용된 승인 카드", "종류", "제목"], true)}${r.changes.approvals.map((a) => row([`<code>${esc(a.id)}</code>`, esc(a.kind), esc(a.title)])).join("")}</table>`}
<p class="note">${esc(r.changes.note)}</p></section>`);
  parts.push(`<section><h2>6. 공수</h2><table>
${row(["", "시간", "건수"], true)}
${numRow("확정", fmtMinutes(t.confirmedMinutes), String(t.confirmedCount))}
${numRow("미확정(추정)", fmtMinutes(t.claimedMinutes), String(t.claimedCount))}
</table><p>확정 M/M: <b>${t.mm}</b> (1 M/M = ${t.mmHours}시간)</p>
${t.byPerson.length === 0 ? "" : `<table>${row(["사람", "확정", "미확정(추정)", "M/M"], true)}${t.byPerson.map((p) => `<tr><td>${esc(p.name)}</td><td class="n">${fmtMinutes(p.confirmedMinutes)}</td><td class="n">${fmtMinutes(p.claimedMinutes)}</td><td class="n">${p.mm}</td></tr>`).join("")}</table>`}
<p class="note">합계·M/M 은 "공수 확정" 카드로 확정한 기록만 세요. 미확정 시간은 추정이라 합계에 넣지 않았어요.${t.pendingCorrections > 0 ? ` 아직 확정되지 않은 정정 기록 ${t.pendingCorrections}건이 있어요.` : ""}</p></section>`);
  const k = r.cost;
  parts.push(`<section><h2>7. 비용</h2>${
    k.available
      ? `<table>${row(["구분", "건수", "금액"], true)}
${numRow("보고됨", String(k.reported.count), usdText(k.reported.usd))}
${numRow("추정", String(k.estimated.count), usdText(k.estimated.usd))}
${numRow("가격 모름", String(k.unpriced.count), "모름")}
${numRow("구독(금액 따로)", String(k.subscription.count), "-")}
${numRow("금액을 아는 합계", "", usdText(k.knownUsd))}
</table>${k.tokens === null ? "" : `<p class="note">${esc(tokensNote(k))}</p>`}`
      : ""
  }<p class="note">${esc(k.note)}</p></section>`);
  parts.push(`<section><h2>부록. 요청 목록</h2>${
    r.requests.items.length === 0
      ? "<p class=\"note\">이 달에 받은 요청이 없어요.</p>"
      : `<table>${row(["받은 때", "종류", "우선", "제목", "상태", "응답", "해결"], true)}${r.requests.items
          .map((x) => row([utc(x.receivedAt), esc(KIND_TEXT[x.kind] ?? x.kind), esc(x.priority), `${esc(x.title)}${x.contractNote === null ? "" : `<br><span class="note">${esc(x.contractNote)}</span>`}`, esc(STATUS_TEXT[x.status] ?? x.status), SLA_TEXT[x.respond], SLA_TEXT[x.resolve]]))
          .join("")}</table>${r.requests.itemsTruncated ? `<p class="note">목록은 앞의 ${r.requests.items.length}건만 실었어요${r.requests.countsTruncated ? "" : "(합계는 전부)"}.</p>` : ""}`
  }</section>`);
  parts.push(`<footer>Orbit 이 ${esc(utc(r.generatedAt))} (UTC) 에 만들었어요 · 고객사 <code>${esc(c.id)}</code></footer>`);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>월간 운영 보고서 - ${esc(c.name)} ${esc(r.month)}</title>
<style>${STYLE}</style>
</head>
<body><main>
${parts.join("\n")}
</main></body>
</html>
`;
}

/** Markdown 보고서 - 사용자 문자열은 HTML 이스케이프 + Markdown 문법 글자 이스케이프. */
export function renderReportMarkdown(r: MonthlyReport): string {
  const c = r.customer;
  const t = r.time;
  const k = r.cost;
  const L: string[] = [];
  L.push(`# 월간 운영 보고서 - ${mdText(c.name)} ${r.month}`, "");
  L.push(`- 계약: ${c.contractStart === null && c.contractEnd === null ? "미등록" : `${mdText(c.contractStart ?? "?")} ~ ${mdText(c.contractEnd ?? "?")}`}${c.contact === "" ? "" : ` · 담당 ${mdText(c.contact)}`}`);
  L.push(`- 프로젝트: ${r.projects.length === 0 ? "없음" : r.projects.map((p) => mdText(p.name)).join(", ")}`);
  L.push("- 모든 날짜와 시각은 **UTC** 기준이에요. 달의 경계도 UTC 로 나눠요.", "");
  L.push("## 1. 요청 건수", "", "| 종류 | 건수 |", "|---|---:|", ...SM_KINDS.map((x) => `| ${KIND_TEXT[x] ?? x} | ${r.requests.byKind[x] ?? 0} |`), "");
  L.push("| 우선순위 | 건수 |", "|---|---:|", ...PRIORITIES.map((p) => `| ${p} | ${r.requests.byPriority[p]} |`), "");
  L.push(`합계 ${r.requests.total}건 · 열린 요청 ${r.requests.open}건 · 취소 ${r.requests.cancelled}건 · 계약 기간 밖 ${r.requests.outOfContract}건`, "");
  if (r.requests.countsTruncated) L.push(countsNote(r.requests), "");
  L.push("## 2. SLA 준수율", "", "| 기한 | 준수율 | 내역 |", "|---|---:|---|", `| 응답 | ${pct(r.sla.respond)} | ${rateLine(r.sla.respond)} |`, `| 해결 | ${pct(r.sla.resolve)} | ${rateLine(r.sla.resolve)} |`, "");
  L.push("준수율은 지킨 건수를 지킨 건수와 놓친 건수의 합으로 나눈 값이에요. 기한 없는 요청은 분모에서 빼고 따로 적었어요.", "");
  L.push("## 3. 평균 응답·해결 시간", "", "| | 평균 | 건수 |", "|---|---:|---:|", `| 응답 | ${mins(r.avg.respondMinutes)} | ${r.avg.respondedCount} |`, `| 해결 | ${mins(r.avg.resolveMinutes)} | ${r.avg.resolvedCount} |`, "");
  L.push("## 4. 처리한 변경", "", `이 달에 끝낸 변경 요청 ${r.changes.resolvedChangeRequests}건`, "");
  if (r.changes.runs.length > 0) {
    L.push("| 실행 | 커밋 | 검사 기록 | 카드 |", "|---|---|---|---|");
    for (const x of r.changes.runs) L.push(`| ${mdText(x.runId)} | ${x.commit === null ? "-" : mdText(x.commit.slice(0, 12))} | ${x.receiptIds.map(mdText).join(", ") || "-"} | ${x.cardIds.map(mdText).join(", ") || "-"} |`);
    L.push("");
  }
  for (const a of r.changes.approvals) L.push(`- 적용된 승인 카드 ${mdText(a.id)} (${mdText(a.kind)}) ${mdText(a.title)}`);
  L.push("", mdText(r.changes.note), "");
  L.push("## 5. 공수", "", "| | 시간 | 건수 |", "|---|---:|---:|", `| 확정 | ${fmtMinutes(t.confirmedMinutes)} | ${t.confirmedCount} |`, `| 미확정(추정) | ${fmtMinutes(t.claimedMinutes)} | ${t.claimedCount} |`, "");
  L.push(`확정 M/M: **${t.mm}** (1 M/M = ${t.mmHours}시간). 합계·M/M 은 "공수 확정" 카드로 확정한 기록만 세요. 미확정 시간은 추정이라 합계에 넣지 않았어요.${t.pendingCorrections > 0 ? ` 아직 확정되지 않은 정정 기록 ${t.pendingCorrections}건이 있어요.` : ""}`, "");
  if (t.byPerson.length > 0) {
    L.push("| 사람 | 확정 | 미확정(추정) | M/M |", "|---|---:|---:|---:|");
    for (const p of t.byPerson) L.push(`| ${mdText(p.name)} | ${fmtMinutes(p.confirmedMinutes)} | ${fmtMinutes(p.claimedMinutes)} | ${p.mm} |`);
    L.push("");
  }
  L.push("## 6. 비용", "");
  if (k.available) {
    L.push("| 구분 | 건수 | 금액 |", "|---|---:|---:|", `| 보고됨 | ${k.reported.count} | ${usdText(k.reported.usd)} |`, `| 추정 | ${k.estimated.count} | ${usdText(k.estimated.usd)} |`, `| 가격 모름 | ${k.unpriced.count} | 모름 |`, `| 구독(금액 따로) | ${k.subscription.count} | - |`, `| 금액을 아는 합계 | | ${usdText(k.knownUsd)} |`, "");
    if (k.tokens !== null) L.push(tokensNote(k), "");
  }
  L.push(mdText(k.note), "");
  L.push("## 부록. 요청 목록", "");
  if (r.requests.items.length === 0) L.push("이 달에 받은 요청이 없어요.");
  else {
    L.push("| 받은 때 | 종류 | 우선 | 제목 | 상태 | 응답 | 해결 |", "|---|---|---|---|---|---|---|");
    for (const x of r.requests.items) L.push(`| ${utc(x.receivedAt)} | ${KIND_TEXT[x.kind] ?? mdText(x.kind)} | ${x.priority} | ${mdText(x.title)}${x.contractNote === null ? "" : ` (${mdText(x.contractNote)})`} | ${STATUS_TEXT[x.status] ?? mdText(x.status)} | ${SLA_TEXT[x.respond]} | ${SLA_TEXT[x.resolve]} |`);
    if (r.requests.itemsTruncated) L.push("", `목록은 앞의 ${r.requests.items.length}건만 실었어요${r.requests.countsTruncated ? "" : "(합계는 전부)"}.`);
  }
  L.push("", `---`, `Orbit 이 ${utc(r.generatedAt)} (UTC) 에 만들었어요 · 고객사 ${mdText(c.id)}`, "");
  return L.join("\n");
}

export const REPORT_FORMATS = ["json", "html", "md"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

/** 내려받을 파일 - 이름은 고객사 id·달만 쓴다(사용자 글자를 파일 이름에 넣지 않는다). */
export function reportFile(r: MonthlyReport, format: "html" | "md"): { filename: string; contentType: string; body: string } {
  const base = `orbit-report-${r.month}-${r.customer.id}`;
  return format === "html"
    ? { filename: `${base}.html`, contentType: "text/html; charset=utf-8", body: renderReportHtml(r) }
    : { filename: `${base}.md`, contentType: "text/markdown; charset=utf-8", body: renderReportMarkdown(r) };
}
