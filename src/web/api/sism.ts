// SI/SM API - 고객사·SLA 정책(이 PC 전체 설정: owner 만), 프로젝트↔고객사(프로젝트 관리자), 요청·응답·공수·확정 카드(그 프로젝트의 결정 권한),
// 월간 보고서(읽기). 거절은 FORBIDDEN 이고 아무것도 바꾸지 않는다. 보기만 하는 사람(viewer)은 서버가 먼저 막는다.
import type { App } from "../../core/app.ts";
import { OrbitError, idOf, intIn, oneOfValue } from "../../core/errors.ts";
import { type Person, canApprove, canManageProject } from "../../org/projects.ts";
import { getWork } from "../../org/work.ts";
import {
  REPORT_FORMATS,
  createCustomer,
  createSlaPolicy,
  deleteCustomer,
  deleteSlaPolicy,
  getCustomer,
  getTimeEntry,
  linkProjectCustomer,
  listCustomers,
  listRequests,
  listSlaPolicies,
  listTimeEntries,
  monthlyReport,
  monthRange,
  reportFile,
  requestTimeConfirm,
  respondWork,
  submitRequest,
  timeStatusOf,
  timeSummary,
  updateCustomer,
  updateSlaPolicy,
  addTimeEntry,
  correctTimeEntry,
  deleteTimeEntry,
  updateTimeEntry,
} from "../../sism/index.ts";
import { route } from "../router.ts";

const MAX_VERSION = Number.MAX_SAFE_INTEGER;

/** 고객사·SLA 정책은 이 PC 전체 설정이다 - 전체 owner 만 바꾼다. */
function mustOwner(person: Person): void {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${person.name} 님은 고객사·SLA 정책을 바꿀 수 없어요 - 이 PC 의 owner 만 할 수 있어요`);
}

/** 프로젝트에 묶인 일(요청·응답·공수·확정 카드)은 그 프로젝트의 결정 권한이 있어야 한다. */
function mustApprove(app: App, person: Person, projectId: string): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
}

/** 프로젝트 설정(고객사 잇기)·남의 공수 고치기는 그 프로젝트 관리자(전체 owner·프로젝트 owner)만. */
function mustManage(app: App, person: Person, projectId: string, what: string): void {
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 ${what} 수 없어요 - 프로젝트 owner 만 할 수 있어요`);
}

const optId = (v: string | null, what: string): string | undefined => (v === null || v === "" ? undefined : idOf(v, what));
const thisMonth = (app: App): string => app.now().toISOString().slice(0, 7);

// ── 고객사 ──
route("GET", "/api/customers", ({ app }) => ({ customers: listCustomers(app) }));
route("GET", "/api/customers/:id", ({ app, params }) => getCustomer(app, idOf(params.id, "고객사")));
route("POST", "/api/customers", ({ app, body, actor, person }) => {
  mustOwner(person);
  return createCustomer(app, body, actor);
});
route("PATCH", "/api/customers/:id", ({ app, params, body, actor, person }) => {
  mustOwner(person);
  return updateCustomer(app, idOf(params.id, "고객사"), intIn(body.version, "version", 1, MAX_VERSION), body, actor);
});
route("DELETE", "/api/customers/:id", ({ app, params, actor, person }) => {
  mustOwner(person);
  deleteCustomer(app, idOf(params.id, "고객사"), actor);
  return { ok: true };
});

// ── SLA 정책 ──
route("GET", "/api/sla-policies", ({ app }) => ({ policies: listSlaPolicies(app) }));
route("POST", "/api/sla-policies", ({ app, body, actor, person }) => {
  mustOwner(person);
  return createSlaPolicy(app, body, actor);
});
route("PATCH", "/api/sla-policies/:id", ({ app, params, body, actor, person }) => {
  mustOwner(person);
  return updateSlaPolicy(app, idOf(params.id, "SLA 정책"), intIn(body.version, "version", 1, MAX_VERSION), body, actor);
});
route("DELETE", "/api/sla-policies/:id", ({ app, params, actor, person }) => {
  mustOwner(person);
  deleteSlaPolicy(app, idOf(params.id, "SLA 정책"), actor);
  return { ok: true };
});

// ── 프로젝트 ↔ 고객사 ──
route("PUT", "/api/sism/projects/:id/customer", ({ app, params, body, actor, person }) => {
  const projectId = idOf(params.id, "프로젝트");
  mustManage(app, person, projectId, "프로젝트의 고객사를 바꿀");
  const customerId = body.customerId === undefined || body.customerId === null || body.customerId === "" ? null : idOf(body.customerId, "고객사");
  return linkProjectCustomer(app, projectId, customerId, actor);
});

// ── SM 요청·응답 ──
route("GET", "/api/sism/requests", ({ app, query }) => ({
  requests: listRequests(app, { customerId: optId(query.get("customerId"), "고객사"), projectId: optId(query.get("projectId"), "프로젝트"), open: query.get("open") === "1" }),
}));
route("POST", "/api/sism/requests", ({ app, body, actor, person }) => {
  const projectId = idOf(body.projectId, "프로젝트");
  mustApprove(app, person, projectId);
  return submitRequest(app, { projectId, kind: body.kind, priority: body.priority, title: body.title, body: body.body, reporter: body.reporter }, actor);
});
route("POST", "/api/work/:id/respond", ({ app, params, actor, person }) => {
  const w = getWork(app, idOf(params.id, "이슈"));
  mustApprove(app, person, w.projectId);
  return respondWork(app, w.id, actor);
});

// ── 공수 ──
route("GET", "/api/time-entries", ({ app, query }) => {
  const month = monthRange(query.get("month") || thisMonth(app)).month;
  const projectId = optId(query.get("projectId"), "프로젝트");
  const st = query.get("status");
  return {
    month,
    entries: listTimeEntries(app, { projectId, month, personId: optId(query.get("personId"), "사람"), status: st === null || st === "" ? undefined : timeStatusOf(st) }),
    summary: timeSummary(app, { month, projectIds: projectId === undefined ? undefined : [projectId] }),
  };
});

/** 내 공수는 결정 권한으로, 남의 공수는 프로젝트 관리자만 적고·고치고·지운다. */
function mustOwnOrManage(app: App, person: Person, projectId: string, personIds: (string | undefined)[]): void {
  mustApprove(app, person, projectId);
  if (personIds.some((p) => p !== undefined && p !== person.id)) mustManage(app, person, projectId, "다른 사람의 공수를 적거나 고칠");
}

route("POST", "/api/time-entries", ({ app, body, actor, person }) => {
  const projectId = idOf(body.projectId, "프로젝트");
  const personId = body.personId === undefined || body.personId === null || body.personId === "" ? person.id : idOf(body.personId, "작성자");
  mustOwnOrManage(app, person, projectId, [personId]);
  return addTimeEntry(app, { projectId, personId, minutes: body.minutes, date: body.date, workItemId: body.workItemId, note: body.note }, actor);
});
route("PATCH", "/api/time-entries/:id", ({ app, params, body, actor, person }) => {
  const e = getTimeEntry(app, idOf(params.id, "공수 기록"));
  mustOwnOrManage(app, person, e.projectId, [e.personId, body.personId === undefined ? undefined : idOf(body.personId, "작성자")]);
  return updateTimeEntry(app, e.id, intIn(body.version, "version", 1, MAX_VERSION), body, actor);
});
route("DELETE", "/api/time-entries/:id", ({ app, params, actor, person }) => {
  const e = getTimeEntry(app, idOf(params.id, "공수 기록"));
  mustOwnOrManage(app, person, e.projectId, [e.personId]);
  deleteTimeEntry(app, e.id, actor);
  return { ok: true };
});
route("POST", "/api/time-entries/:id/correct", ({ app, params, body, actor, person }) => {
  const e = getTimeEntry(app, idOf(params.id, "공수 기록"));
  mustOwnOrManage(app, person, e.projectId, [e.personId]);
  return correctTimeEntry(app, e.id, { minutes: body.minutes, date: body.date, note: body.note }, actor);
});
/** "공수 확정" 카드를 낸다 - 답·적용은 승인 카드 API(/api/approvals/:id/answer·apply)로. */
route("POST", "/api/sism/time-confirm", ({ app, body, actor, person }) => {
  const projectId = idOf(body.projectId, "프로젝트");
  mustApprove(app, person, projectId);
  return requestTimeConfirm(app, { projectId, month: body.month }, actor);
});

// ── 월간 보고서 ──
// format=json(기본)은 화면 미리보기용 보고서, html·md 는 내려받을 문서(파일 이름·종류·본문). 화면은 그 본문을 파일로 저장한다.
route("GET", "/api/sism/report", ({ app, query }) => {
  const report = monthlyReport(app, { customerId: query.get("customerId"), month: query.get("month") });
  const format = oneOfValue(query.get("format") || "json", REPORT_FORMATS, "형식");
  return format === "json" ? { report } : { report, file: reportFile(report, format) };
});
