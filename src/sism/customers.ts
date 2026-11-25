// 고객사·SLA 정책 - SI/SM 팀이 운영하는 고객사와, 우선순위(P1~P4)별 응답·해결 시한.
// 정책을 고쳐도 이미 받은 요청의 기한은 그대로다(접수 때 정책을 사본으로 남긴다 - sla.ts).
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, optText, text } from "../core/errors.ts";
import { getProject, updateProject, type Project } from "../org/projects.ts";
import { PRIORITIES } from "../org/schema.ts";
import type { Priority } from "../org/work.ts";
import { ensureSism } from "./schema.ts";

export type SlaTarget = { respondMin: number; resolveMin: number };
export type SlaTargets = Record<Priority, SlaTarget>;
/** 기한을 세는 시계 - businessHours 가 거짓이면 24시간 그대로 센다. 참이면 월~금 bizStartHour~bizEndHour(UTC+utcOffsetMin 기준)만 센다. */
export type SlaClock = { businessHours: boolean; bizStartHour: number; bizEndHour: number; utcOffsetMin: number };
export type SlaPolicy = SlaClock & { id: string; name: string; targets: SlaTargets; createdAt: string; updatedAt: string; version: number };
export type Customer = {
  id: string;
  name: string;
  contractStart: string | null;
  contractEnd: string | null;
  contact: string;
  slaPolicyId: string | null;
  slaPolicyName: string | null;
  note: string;
  projects: { id: string; name: string }[];
  createdAt: string;
  updatedAt: string;
  version: number;
};

/** 한 시한의 최대값(분) - 60일. 더 긴 시한은 SLA 가 아니라 일정이다. */
export const MAX_TARGET_MIN = 60 * 24 * 60;

/** "YYYY-MM-DD" 날짜(달력에 있는 날만). */
export function dateOnly(v: unknown, what: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new OrbitError("BAD_INPUT", `${what}: YYYY-MM-DD 날짜로 적어 주세요`);
  const [y, m, d] = v.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) throw new OrbitError("BAD_INPUT", `${what}: 달력에 없는 날이에요(${v})`);
  return v;
}

const optDate = (v: unknown, what: string): string | null => (v === undefined || v === null || v === "" ? null : dateOnly(v, what));

/** P1~P4 모두 응답·해결 시한(분, 1~60일)이 있어야 한다. 응답 시한은 해결 시한보다 길 수 없다. */
export function targetsOf(v: unknown): SlaTargets {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new OrbitError("BAD_INPUT", "시한은 P1~P4 별 {respondMin, resolveMin} 이어야 해요");
  const src = v as Record<string, unknown>;
  const out = {} as SlaTargets;
  for (const p of PRIORITIES) {
    const t = src[p];
    if (typeof t !== "object" || t === null) throw new OrbitError("BAD_INPUT", `${p} 시한이 없어요`);
    const r = t as Record<string, unknown>;
    const respondMin = intIn(r.respondMin, `${p} 응답 시한(분)`, 1, MAX_TARGET_MIN);
    const resolveMin = intIn(r.resolveMin, `${p} 해결 시한(분)`, 1, MAX_TARGET_MIN);
    if (respondMin > resolveMin) throw new OrbitError("BAD_INPUT", `${p} 응답 시한이 해결 시한보다 길어요`);
    out[p] = { respondMin, resolveMin };
  }
  return out;
}

function clockOf(input: Record<string, unknown>, cur?: SlaClock): SlaClock {
  const businessHours = input.businessHours === undefined ? (cur?.businessHours ?? false) : input.businessHours === true;
  const bizStartHour = input.bizStartHour === undefined ? (cur?.bizStartHour ?? 9) : intIn(input.bizStartHour, "업무 시작 시각", 0, 23);
  const bizEndHour = input.bizEndHour === undefined ? (cur?.bizEndHour ?? 18) : intIn(input.bizEndHour, "업무 끝 시각", 1, 24);
  const utcOffsetMin = input.utcOffsetMin === undefined ? (cur?.utcOffsetMin ?? 0) : intIn(input.utcOffsetMin, "시간대(UTC 와의 차이, 분)", -720, 840);
  if (bizStartHour >= bizEndHour) throw new OrbitError("BAD_INPUT", "업무 시작 시각은 끝 시각보다 일러야 해요");
  return { businessHours, bizStartHour, bizEndHour, utcOffsetMin };
}

const toPolicy = (r: Record<string, unknown>): SlaPolicy => ({
  id: String(r.id),
  name: String(r.name),
  targets: jsonCol<SlaTargets>(r.targets, {} as SlaTargets),
  businessHours: Number(r.business_hours) === 1,
  bizStartHour: Number(r.biz_start_hour),
  bizEndHour: Number(r.biz_end_hour),
  utcOffsetMin: Number(r.utc_offset_min),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

export function getSlaPolicy(app: App, id: string): SlaPolicy {
  ensureSism(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM sla_policies WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `SLA 정책이 없어요: ${id}`);
  return toPolicy(r);
}

export function listSlaPolicies(app: App): SlaPolicy[] {
  ensureSism(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM sla_policies ORDER BY name LIMIT 500").map(toPolicy);
}

export function createSlaPolicy(app: App, input: Record<string, unknown>, actor: string): SlaPolicy {
  ensureSism(app);
  const name = text(input.name, "정책 이름", { max: 60 });
  const targets = targetsOf(input.targets);
  const c = clockOf(input);
  const id = newId("sla", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM sla_policies WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 SLA 정책이 있어요: ${name}`);
    run(
      app.db,
      "INSERT INTO sla_policies (id, name, targets, business_hours, biz_start_hour, biz_end_hour, utc_offset_min, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, name, JSON.stringify(targets), c.businessHours ? 1 : 0, c.bizStartHour, c.bizEndHour, c.utcOffsetMin, at, at,
    );
    audit(app, actor, "sism.sla.create", id, { name });
    app.bus.emit("sism", { id });
    return getSlaPolicy(app, id);
  });
}

/** 정책을 고친다(version 을 맞춰야 한다). 이미 받은 요청의 기한은 바뀌지 않는다. */
export function updateSlaPolicy(app: App, id: string, version: number, patch: Record<string, unknown>, actor: string): SlaPolicy {
  ensureSism(app);
  return tx(app.db, () => {
    const cur = getSlaPolicy(app, id);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: cur.version });
    const name = patch.name === undefined ? cur.name : text(patch.name, "정책 이름", { max: 60 });
    if (name !== cur.name && one(app.db, "SELECT 1 FROM sla_policies WHERE name = ? AND id <> ?", name, id) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 SLA 정책이 있어요: ${name}`);
    const targets = patch.targets === undefined ? cur.targets : targetsOf(patch.targets);
    const c = clockOf(patch, cur);
    const n = run(
      app.db,
      `UPDATE sla_policies SET name = ?, targets = ?, business_hours = ?, biz_start_hour = ?, biz_end_hour = ?, utc_offset_min = ?, updated_at = ?, version = version + 1
       WHERE id = ? AND version = ?`,
      name, JSON.stringify(targets), c.businessHours ? 1 : 0, c.bizStartHour, c.bizEndHour, c.utcOffsetMin, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    audit(app, actor, "sism.sla.update", id, { fields: Object.keys(patch) });
    app.bus.emit("sism", { id });
    return getSlaPolicy(app, id);
  });
}

/** 쓰는 고객사가 있으면 지우지 않는다(먼저 고객사의 정책을 바꾸세요). */
export function deleteSlaPolicy(app: App, id: string, actor: string): void {
  ensureSism(app);
  tx(app.db, () => {
    getSlaPolicy(app, id);
    const used = one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM customers WHERE sla_policy_id = ?", id);
    if (Number(used?.n ?? 0) > 0) throw new OrbitError("CONFLICT", `이 정책을 쓰는 고객사가 ${used?.n}곳 있어요 - 먼저 바꾸세요`);
    run(app.db, "DELETE FROM sla_policies WHERE id = ?", id);
    audit(app, actor, "sism.sla.delete", id);
    app.bus.emit("sism", { id });
  });
}

// ── 고객사 ──

function toCustomer(app: App, r: Record<string, unknown>): Customer {
  const id = String(r.id);
  const policyId = r.sla_policy_id === null ? null : String(r.sla_policy_id);
  const policy = policyId === null ? undefined : one<{ name: string }>(app.db, "SELECT name FROM sla_policies WHERE id = ?", policyId);
  return {
    id,
    name: String(r.name),
    contractStart: r.contract_start === null ? null : String(r.contract_start),
    contractEnd: r.contract_end === null ? null : String(r.contract_end),
    contact: String(r.contact),
    slaPolicyId: policyId,
    slaPolicyName: policy === undefined ? null : String(policy.name),
    note: String(r.note),
    projects: all<{ id: string; name: string }>(app.db, "SELECT id, name FROM projects WHERE customer_id = ? AND archived = 0 ORDER BY name LIMIT 200", id).map((p) => ({ id: String(p.id), name: String(p.name) })),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    version: Number(r.version),
  };
}

export function getCustomer(app: App, id: string): Customer {
  ensureSism(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM customers WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `고객사가 없어요: ${id}`);
  return toCustomer(app, r);
}

export function findCustomer(app: App, id: string | null): Customer | null {
  if (id === null) return null;
  ensureSism(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM customers WHERE id = ?", id);
  return r === undefined ? null : toCustomer(app, r);
}

export function listCustomers(app: App): Customer[] {
  ensureSism(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM customers ORDER BY name LIMIT 500").map((r) => toCustomer(app, r));
}

function contractOf(start: string | null, end: string | null): void {
  if (start !== null && end !== null && start > end) throw new OrbitError("BAD_INPUT", "계약 시작일이 종료일보다 늦어요");
}

function policyRef(app: App, v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const id = idOf(v, "SLA 정책");
  getSlaPolicy(app, id);
  return id;
}

export function createCustomer(app: App, input: Record<string, unknown>, actor: string): Customer {
  ensureSism(app);
  const name = text(input.name, "고객사 이름", { max: 80 });
  const contractStart = optDate(input.contractStart, "계약 시작일");
  const contractEnd = optDate(input.contractEnd, "계약 종료일");
  contractOf(contractStart, contractEnd);
  const contact = optText(input.contact, "담당자", { max: 200 }) ?? "";
  const note = optText(input.note, "메모", { max: 2000, multiline: true }) ?? "";
  const id = newId("cus", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    const slaPolicyId = policyRef(app, input.slaPolicyId);
    if (one(app.db, "SELECT 1 FROM customers WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 고객사가 있어요: ${name} - 다른 이름을 쓰거나, 고객사 목록에서 그 고객사를 고쳐 주세요`);
    run(
      app.db,
      "INSERT INTO customers (id, name, contract_start, contract_end, contact, sla_policy_id, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, name, contractStart, contractEnd, contact, slaPolicyId, note, at, at,
    );
    audit(app, actor, "sism.customer.create", id, { name });
    app.bus.emit("sism", { id });
    return getCustomer(app, id);
  });
}

export function updateCustomer(app: App, id: string, version: number, patch: Record<string, unknown>, actor: string): Customer {
  ensureSism(app);
  return tx(app.db, () => {
    const cur = getCustomer(app, id);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: cur.version });
    const name = patch.name === undefined ? cur.name : text(patch.name, "고객사 이름", { max: 80 });
    if (name !== cur.name && one(app.db, "SELECT 1 FROM customers WHERE name = ? AND id <> ?", name, id) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 고객사가 있어요: ${name} - 다른 이름을 써 주세요`);
    const contractStart = patch.contractStart === undefined ? cur.contractStart : optDate(patch.contractStart, "계약 시작일");
    const contractEnd = patch.contractEnd === undefined ? cur.contractEnd : optDate(patch.contractEnd, "계약 종료일");
    contractOf(contractStart, contractEnd);
    const contact = patch.contact === undefined ? cur.contact : (optText(patch.contact, "담당자", { max: 200 }) ?? "");
    const note = patch.note === undefined ? cur.note : (optText(patch.note, "메모", { max: 2000, multiline: true }) ?? "");
    const slaPolicyId = patch.slaPolicyId === undefined ? cur.slaPolicyId : policyRef(app, patch.slaPolicyId);
    const n = run(
      app.db,
      `UPDATE customers SET name = ?, contract_start = ?, contract_end = ?, contact = ?, sla_policy_id = ?, note = ?, updated_at = ?, version = version + 1
       WHERE id = ? AND version = ?`,
      name, contractStart, contractEnd, contact, slaPolicyId, note, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    audit(app, actor, "sism.customer.update", id, { fields: Object.keys(patch) });
    app.bus.emit("sism", { id });
    return getCustomer(app, id);
  });
}

/** 연결된 프로젝트나 받은 요청이 있으면 지우지 않는다(보고서가 그 고객사를 가리킨다). */
export function deleteCustomer(app: App, id: string, actor: string): void {
  ensureSism(app);
  tx(app.db, () => {
    getCustomer(app, id);
    const projects = Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM projects WHERE customer_id = ?", id)?.n ?? 0);
    const requests = Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM sm_requests WHERE customer_id = ?", id)?.n ?? 0);
    // 0 인 항목은 말하지 않고, 항목마다 다음 길을 붙인다(ORB-292 K-42) - 프로젝트는 끊으면 되고, 요청은 보고서가 가리키는 기록이라 남는다.
    if (projects > 0 || requests > 0) {
      const why = [projects > 0 ? `프로젝트 ${projects}개` : null, requests > 0 ? `요청 ${requests}건` : null].filter((x) => x !== null).join("·");
      const next = [projects > 0 ? "프로젝트는 고객사 탭의 「프로젝트 연결」에서 먼저 연결을 해제해 주세요" : null, requests > 0 ? "받은 요청은 보고서가 가리키는 기록이라 지울 수 없으니 고객사를 그대로 두세요" : null].filter((x) => x !== null).join(" · ");
      throw new OrbitError("CONFLICT", `이 고객사에 연결된 ${why}이 있어 지우지 않아요 - ${next}`, { projects, requests });
    }
    run(app.db, "DELETE FROM customers WHERE id = ?", id);
    audit(app, actor, "sism.customer.delete", id);
    app.bus.emit("sism", { id });
  });
}

/** 프로젝트를 고객사에 잇는다(null 이면 끊는다). 프로젝트 칸은 뼈대의 updateProject 로만 바꾼다. */
export function linkProjectCustomer(app: App, projectId: string, customerId: string | null, actor: string): Project {
  ensureSism(app);
  return tx(app.db, () => {
    getProject(app, projectId);
    if (customerId !== null) getCustomer(app, idOf(customerId, "고객사"));
    const p = updateProject(app, projectId, { customerId }, actor);
    app.bus.emit("sism", { id: projectId, projectId });
    return p;
  });
}
