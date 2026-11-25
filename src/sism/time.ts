// 공수(투입 시간) - 기록은 미확정(claimed)으로 들어오고, "공수 확정"(time-confirm) 승인 카드가 **적용**돼야 확정(confirmed)된다.
// 카드는 확정할 미확정 기록의 스냅샷(기록 id·분·날짜·작성자 … 와 그 해시)을 payload 로 묶고, 적용되면 그 기록들만 확정한다.
// 카드를 낸 뒤 그 기록이 바뀌거나 지워지면 낡음으로 만료된다. 확정한 기록은 고치지 않는다 - 원래 기록을 가리키는 정정 기록을 새로 쓴다.
// 월 합계·M/M·보고서는 확정 기록만 센다(확정 정정이 있는 원래 기록은 빼고 정정 기록을 센다). 미확정은 추정치로 따로 보인다.
import { createHash } from "node:crypto";
import { type Approval, type ApprovalOption, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, oneOfValue, optText } from "../core/errors.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { dateOnly } from "./customers.ts";
import { TIME_STATUSES, ensureSism } from "./schema.ts";

export type TimeStatus = (typeof TIME_STATUSES)[number];
export type TimeEntry = {
  id: string;
  projectId: string;
  projectName: string;
  workItemId: string | null;
  personId: string;
  personName: string;
  minutes: number;
  date: string;
  note: string;
  status: TimeStatus;
  confirmedBy: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  approvalId: string | null;
  /** 이 기록이 바로잡는 원래 기록(정정 기록일 때). */
  corrects: string | null;
  /** 이 기록을 바로잡는 정정 기록(있으면). */
  correctedBy: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
};

/** 하루 최대 공수(분) - 24시간. */
export const MAX_MINUTES = 24 * 60;
/** 카드 하나가 묶는 기록 수 상한 - 사람이 카드에서 전부 읽을 수 있을 만큼. 나머지는 다음 카드로. */
export const CONFIRM_BATCH = 100;
const CARD_BODY_MAX = 7800;

/** 1 M/M 의 시간 - 환경 변수 ORBIT_MM_HOURS(1~744), 없거나 틀리면 160. */
export function mmHours(app: App): number {
  const v = app.env.ORBIT_MM_HOURS;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 744 ? n : 160;
}

/** "YYYY-MM" 달 → 그 달의 날짜 범위(끝은 다음 달 1일, 미포함)와 UTC 시각 범위. */
export function monthRange(month: unknown): { month: string; fromDate: string; toDate: string; fromIso: string; toIso: string } {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new OrbitError("BAD_INPUT", "달은 YYYY-MM 이어야 해요");
  const [y, m] = month.split("-").map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  return { month, fromDate: from.toISOString().slice(0, 10), toDate: to.toISOString().slice(0, 10), fromIso: from.toISOString(), toIso: to.toISOString() };
}

/** UTC 시각을 사람이 읽는 꼴로(YYYY-MM-DD HH:mm) - 보고서·SLA 알림이 함께 쓴다. */
export const utc = (iso: string | null): string => (iso === null ? "-" : `${iso.slice(0, 16).replace("T", " ")}`);

export const fmtMinutes = (n: number): string => {
  const h = Math.floor(n / 60);
  const m = n % 60;
  return h === 0 ? `${m}분` : m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
};

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const SELECT = `SELECT t.*, p.name AS project_name, ps.name AS person_name, cb.name AS confirmed_by_name,
    (SELECT c.id FROM time_entries c WHERE c.corrects = t.id) AS corrected_by
  FROM time_entries t JOIN projects p ON p.id = t.project_id JOIN people ps ON ps.id = t.person_id LEFT JOIN people cb ON cb.id = t.confirmed_by`;

const toEntry = (r: Record<string, unknown>): TimeEntry => ({
  id: String(r.id),
  projectId: String(r.project_id),
  projectName: String(r.project_name ?? ""),
  workItemId: sv(r.work_item_id),
  personId: String(r.person_id),
  personName: String(r.person_name ?? ""),
  minutes: Number(r.minutes),
  date: String(r.date),
  note: String(r.note),
  status: String(r.status) as TimeStatus,
  confirmedBy: sv(r.confirmed_by),
  confirmedByName: sv(r.confirmed_by_name),
  confirmedAt: sv(r.confirmed_at),
  approvalId: sv(r.approval_id),
  corrects: sv(r.corrects),
  correctedBy: sv(r.corrected_by),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

export function getTimeEntry(app: App, id: string): TimeEntry {
  ensureSism(app);
  const r = one<Record<string, unknown>>(app.db, `${SELECT} WHERE t.id = ?`, id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `공수 기록이 없어요: ${id}`);
  return toEntry(r);
}

export type TimeFilter = { projectId?: string; projectIds?: readonly string[]; month?: string; personId?: string; status?: TimeStatus; limit?: number };

export function listTimeEntries(app: App, f: TimeFilter = {}): TimeEntry[] {
  ensureSism(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.projectId !== undefined) (where.push("t.project_id = ?"), args.push(f.projectId));
  if (f.projectIds !== undefined) {
    if (f.projectIds.length === 0) return [];
    where.push(`t.project_id IN (${f.projectIds.map(() => "?").join(",")})`);
    args.push(...f.projectIds);
  }
  if (f.month !== undefined) {
    const r = monthRange(f.month);
    where.push("t.date >= ? AND t.date < ?");
    args.push(r.fromDate, r.toDate);
  }
  if (f.personId !== undefined) (where.push("t.person_id = ?"), args.push(f.personId));
  if (f.status !== undefined) (where.push("t.status = ?"), args.push(f.status));
  const limit = Math.min(Math.max(f.limit ?? 500, 1), 2000);
  return all<Record<string, unknown>>(app.db, `${SELECT} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY t.date DESC, t.created_at DESC LIMIT ?`, ...args, limit).map(toEntry);
}

function workRef(app: App, projectId: string, v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const id = idOf(v, "이슈");
  const w = one<{ project_id: string }>(app.db, "SELECT project_id FROM work_items WHERE id = ?", id);
  if (w === undefined) throw new OrbitError("NOT_FOUND", `이슈가 없어요: ${id}`);
  if (w.project_id !== projectId) throw new OrbitError("BAD_INPUT", "이슈는 같은 프로젝트여야 해요");
  return id;
}

const minutesOf = (v: unknown, min = 1): number => intIn(v, "공수(분)", min, MAX_MINUTES);

export type TimeInput = { projectId: unknown; personId: unknown; minutes: unknown; date?: unknown; workItemId?: unknown; note?: unknown };

/** 공수를 미확정으로 적는다. 분은 1~1440(24시간), 날짜는 YYYY-MM-DD(없으면 오늘 UTC). */
export function addTimeEntry(app: App, i: TimeInput, actor: string): TimeEntry {
  ensureSism(app);
  const projectId = idOf(i.projectId, "프로젝트");
  const personId = idOf(i.personId, "작성자");
  const minutes = minutesOf(i.minutes);
  const date = i.date === undefined || i.date === null || i.date === "" ? app.now().toISOString().slice(0, 10) : dateOnly(i.date, "날짜");
  const note = optText(i.note, "메모", { max: 500 }) ?? "";
  const id = newId("time", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    getProject(app, projectId);
    getPerson(app, personId);
    const workItemId = workRef(app, projectId, i.workItemId);
    run(
      app.db,
      "INSERT INTO time_entries (id, project_id, work_item_id, person_id, minutes, date, note, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'claimed', ?, ?, ?)",
      id, projectId, workItemId, personId, minutes, date, note, actor, at, at,
    );
    audit(app, actor, "sism.time.add", id, { projectId, personId, minutes, date });
    app.bus.emit("sism", { id, projectId });
    return getTimeEntry(app, id);
  });
}

function mustBeClaimed(e: TimeEntry): void {
  if (e.status !== "claimed") throw new OrbitError("CONFLICT", "확정한 공수는 고치거나 지울 수 없어요 - 정정 기록을 새로 쓰세요");
}

/** 미확정 기록만 고친다(version 을 맞춰야 한다). 이 기록을 묶은 "공수 확정" 카드는 낡음으로 만료된다. */
export function updateTimeEntry(app: App, id: string, version: number, patch: Record<string, unknown>, actor: string): TimeEntry {
  ensureSism(app);
  return tx(app.db, () => {
    const cur = getTimeEntry(app, id);
    mustBeClaimed(cur);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: cur.version });
    const minutes = patch.minutes === undefined ? cur.minutes : minutesOf(patch.minutes, cur.corrects === null ? 1 : 0);
    const date = patch.date === undefined ? cur.date : dateOnly(patch.date, "날짜");
    const note = patch.note === undefined ? cur.note : (optText(patch.note, "메모", { max: 500 }) ?? "");
    const personId = patch.personId === undefined ? cur.personId : getPerson(app, idOf(patch.personId, "작성자")).id;
    const workItemId = patch.workItemId === undefined ? cur.workItemId : workRef(app, cur.projectId, patch.workItemId);
    const n = run(
      app.db,
      "UPDATE time_entries SET minutes = ?, date = ?, note = ?, person_id = ?, work_item_id = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? AND status = 'claimed'",
      minutes, date, note, personId, workItemId, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    audit(app, actor, "sism.time.update", id, { fields: Object.keys(patch) });
    app.bus.emit("sism", { id, projectId: cur.projectId });
    return getTimeEntry(app, id);
  });
}

/** 미확정 기록만 지운다. */
export function deleteTimeEntry(app: App, id: string, actor: string): void {
  ensureSism(app);
  tx(app.db, () => {
    const cur = getTimeEntry(app, id);
    mustBeClaimed(cur);
    run(app.db, "DELETE FROM time_entries WHERE id = ? AND status = 'claimed'", id);
    audit(app, actor, "sism.time.delete", id, { projectId: cur.projectId, minutes: cur.minutes, date: cur.date });
    app.bus.emit("sism", { id, projectId: cur.projectId });
  });
}

/**
 * 확정한 기록을 바로잡는 정정 기록을 새로 쓴다(미확정으로 시작 - 집계에 들어가려면 다시 "공수 확정" 카드).
 * 정정 기록의 분은 "바른 값"이다(0 이면 원래 기록이 없던 것으로). 확정되면 원래 기록 대신 정정 기록을 센다.
 * 한 기록의 정정은 하나만 - 정정을 다시 바로잡으려면 그 정정 기록을 고치거나(미확정일 때) 정정한다(확정됐을 때).
 */
export function correctTimeEntry(app: App, id: string, i: { minutes: unknown; date?: unknown; note?: unknown }, actor: string): TimeEntry {
  ensureSism(app);
  const minutes = minutesOf(i.minutes, 0);
  return tx(app.db, () => {
    const orig = getTimeEntry(app, id);
    if (orig.status !== "confirmed") throw new OrbitError("CONFLICT", "미확정 기록은 정정 기록 없이 바로 고치세요");
    if (orig.correctedBy !== null) throw new OrbitError("CONFLICT", `이미 정정 기록이 있어요: ${orig.correctedBy}`);
    const date = i.date === undefined || i.date === null || i.date === "" ? orig.date : dateOnly(i.date, "날짜");
    const note = optText(i.note, "메모", { max: 500 }) ?? `정정: ${orig.id}`;
    const nid = newId("time", app.now());
    const at = app.now().toISOString();
    run(
      app.db,
      "INSERT INTO time_entries (id, project_id, work_item_id, person_id, minutes, date, note, status, corrects, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'claimed', ?, ?, ?, ?)",
      nid, orig.projectId, orig.workItemId, orig.personId, minutes, date, note, orig.id, actor, at, at,
    );
    audit(app, actor, "sism.time.correct", nid, { corrects: orig.id, from: orig.minutes, to: minutes });
    app.bus.emit("sism", { id: nid, projectId: orig.projectId });
    return getTimeEntry(app, nid);
  });
}

// ── 합계 ──

export type PersonTime = { personId: string; name: string; confirmedMinutes: number; claimedMinutes: number; mm: number };
export type TimeSummary = {
  month: string;
  mmHours: number;
  /** 확정 기록 합(분) - 확정 정정이 있는 원래 기록은 빼고 정정 기록을 센다. */
  confirmedMinutes: number;
  confirmedCount: number;
  mm: number;
  /** 미확정(추정) - 합계에 섞지 않는다. */
  claimedMinutes: number;
  claimedCount: number;
  /** 아직 미확정인 정정 기록 수. */
  pendingCorrections: number;
  byPerson: PersonTime[];
};

const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d;

/** 달·프로젝트(들)의 공수 합계. 확정만 합계·M/M 에 넣고, 미확정은 따로 센다. */
export function timeSummary(app: App, f: { month: string; projectIds?: readonly string[] }): TimeSummary {
  ensureSism(app);
  const r = monthRange(f.month);
  const hours = mmHours(app);
  const base = { month: r.month, mmHours: hours, confirmedMinutes: 0, confirmedCount: 0, mm: 0, claimedMinutes: 0, claimedCount: 0, pendingCorrections: 0, byPerson: [] as PersonTime[] };
  if (f.projectIds !== undefined && f.projectIds.length === 0) return base;
  const where = ["t.date >= ?", "t.date < ?"];
  const args: string[] = [r.fromDate, r.toDate];
  if (f.projectIds !== undefined) {
    where.push(`t.project_id IN (${f.projectIds.map(() => "?").join(",")})`);
    args.push(...f.projectIds);
  }
  const rows = all<{ person_id: string; name: string; status: string; minutes: number; corrects: string | null; superseded: number }>(
    app.db,
    `SELECT t.person_id, ps.name, t.status, t.minutes, t.corrects,
       EXISTS (SELECT 1 FROM time_entries c WHERE c.corrects = t.id AND c.status = 'confirmed') AS superseded
     FROM time_entries t JOIN people ps ON ps.id = t.person_id WHERE ${where.join(" AND ")}`,
    ...args,
  );
  const people = new Map<string, PersonTime>();
  const personOf = (id: string, name: string): PersonTime => {
    let p = people.get(id);
    if (p === undefined) people.set(id, (p = { personId: id, name, confirmedMinutes: 0, claimedMinutes: 0, mm: 0 }));
    return p;
  };
  for (const x of rows) {
    const p = personOf(String(x.person_id), String(x.name));
    if (x.status === "confirmed") {
      if (Number(x.superseded) === 1) continue;
      base.confirmedMinutes += Number(x.minutes);
      base.confirmedCount++;
      p.confirmedMinutes += Number(x.minutes);
    } else {
      base.claimedMinutes += Number(x.minutes);
      base.claimedCount++;
      p.claimedMinutes += Number(x.minutes);
      if (x.corrects !== null) base.pendingCorrections++;
    }
  }
  base.mm = round(base.confirmedMinutes / 60 / hours, 3);
  base.byPerson = [...people.values()].map((p) => ({ ...p, mm: round(p.confirmedMinutes / 60 / hours, 3) })).sort((a, b) => b.confirmedMinutes - a.confirmedMinutes || a.name.localeCompare(b.name));
  return base;
}

// ── "공수 확정" 카드 ──

/** 카드가 묶는 기록 한 줄 - 이 칸이 하나라도 바뀌면 카드는 낡는다(키 순서를 고정한다). */
export type TimeSnap = { id: string; projectId: string; workItemId: string | null; personId: string; minutes: number; date: string; note: string; corrects: string | null };

const snapOf = (e: { id: string; projectId: string; workItemId: string | null; personId: string; minutes: number; date: string; note: string; corrects: string | null }): TimeSnap => ({
  id: e.id,
  projectId: e.projectId,
  workItemId: e.workItemId,
  personId: e.personId,
  minutes: e.minutes,
  date: e.date,
  note: e.note,
  corrects: e.corrects,
});

export const snapshotHash = (entries: readonly TimeSnap[]): string => `sha256:${createHash("sha256").update(JSON.stringify(entries)).digest("hex")}`;

const CONFIRM_OPTIONS: readonly ApprovalOption[] = [
  { answer: "approve", label: "확정", effect: "적용하면 이 카드에 보인 기록들만 확정돼요. 확정한 기록은 고칠 수 없고, 바로잡을 땐 정정 기록을 새로 써요." },
  { answer: "reject", label: "거절", effect: "확정하지 않아요. 기록은 미확정(추정) 그대로 남아요." },
  { answer: "hold", label: "보류", effect: "보류로만 기록해요. 다시 정하려면 새 카드를 받아 주세요." }, // ORB-432: 새 카드부터(옛 카드는 화면 표)
];

/** 카드 본문의 기록 한 줄 - 내부 기록 id 원문 대신 번호(ORB-296 S48). 무엇을 확정하는지는 payload(entries·hash)가 정하고, 본문은 사람이 읽는 글이다. */
function lineOf(e: TimeEntry, i: number): string {
  const note = e.note === "" ? "" : ` · ${e.note.replace(/\s+/g, " ").slice(0, 40)}`;
  const fix = e.corrects === null ? "" : " · 정정 기록";
  return `${i + 1}. ${e.date} · ${e.personName} · ${fmtMinutes(e.minutes)}${note}${fix}`;
}

/**
 * 프로젝트·달의 미확정 공수를 확정하는 카드를 낸다. 카드 본문에 기록마다 한 줄씩 보이고, payload 에 같은 기록의 스냅샷과 해시를 묶는다.
 * 같은 대상의 열린 카드가 있고 스냅샷이 같으면 그 카드를, 다르면 새 버전을 낸다(옛 화면은 superseded).
 */
export function requestTimeConfirm(app: App, i: { projectId: unknown; month: unknown }, actor: string): Approval {
  ensureSism(app);
  const projectId = idOf(i.projectId, "프로젝트");
  const r = monthRange(i.month);
  const project = getProject(app, projectId);
  const rows = listTimeEntries(app, { projectId, month: r.month, status: "claimed", limit: 2000 }).sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));
  if (rows.length === 0) throw new OrbitError("CONFLICT", `${r.month} 에 확정할 미확정 공수가 없어요`);
  let picked = rows.slice(0, CONFIRM_BATCH);
  const bodyOf = (xs: TimeEntry[]): string => {
    const total = xs.reduce((s, e) => s + e.minutes, 0);
    const rest = rows.length - xs.length;
    return [
      `${project.name} 의 ${r.month} 미확정 공수 ${xs.length}건(합계 ${fmtMinutes(total)})을 확정할까요?`,
      "확정하면 이 기록들은 고칠 수 없고, 바로잡을 일은 정정 기록으로 새로 써요. 월 합계·M/M·보고서는 확정한 기록만 세요.",
      "자기 공수는 자기가 확정하지 않아요 - 승인해도 답한 사람의 기록은 남겨 두고, 다른 승인자가 다음 카드로 확정해요.",
      ...(rest > 0 ? [`나머지 ${rest}건은 이 카드에 들어 있지 않아요 - 적용한 뒤 다음 카드로 확정하세요.`] : []),
      "",
      ...xs.map(lineOf),
    ].join("\n");
  };
  while (picked.length > 1 && bodyOf(picked).length > CARD_BODY_MAX) picked = picked.slice(0, -1);
  const entries = picked.map(snapOf);
  const totalMinutes = picked.reduce((s, e) => s + e.minutes, 0);
  return issueApproval(app, {
    kind: "time-confirm",
    subjectKey: `${projectId}:${r.month}`,
    projectId,
    title: `${project.name}: ${r.month} 공수 ${picked.length}건(${fmtMinutes(totalMinutes)})을 확정할까요?`,
    body: bodyOf(picked),
    options: CONFIRM_OPTIONS,
    recommend: null,
    payload: { projectId, month: r.month, entries, hash: snapshotHash(entries), totalMinutes },
    createdBy: actor,
  });
}

type ConfirmPayload = { projectId?: unknown; month?: unknown; entries?: unknown; hash?: unknown };

function entriesOf(a: Approval): TimeSnap[] | null {
  const p = a.payload as ConfirmPayload;
  if (!Array.isArray(p.entries) || p.entries.length === 0 || typeof p.hash !== "string") return null;
  return p.entries as TimeSnap[];
}

registerApprovalKind("time-confirm", {
  label: "공수 확정",
  // 근거(묶인 공수 기록)가 지워지거나 바뀌면 적용 전이라도 바로 만료로 보인다 - 지운 기록을 '결정 대기'로 계속 보이며 답을 받지 않는다(ORB-318 S083).
  expireWhenStale: true,
  // 자기 확정 금지 - 카드의 기록이 모두 답한 사람 것이면 승인을 받지 않는다(일부면 apply 가 그 사람 것만 남긴다).
  answerBlock: (_app, a, personId, answer) => {
    if (answer !== "approve") return null;
    const entries = entriesOf(a);
    return entries !== null && entries.length > 0 && entries.every((e) => e.personId === personId) ? "이 카드의 공수가 모두 자기 것이에요 - 자기 공수는 다른 승인자가 확정해요" : null;
  },
  // 적용 직전(적용 덩어리 안): 스냅샷 해시가 맞고, 묶인 기록이 모두 아직 미확정이며, 카드를 낸 때와 한 칸도 다르지 않아야 한다.
  staleReason: (app, a) => {
    ensureSism(app);
    const entries = entriesOf(a);
    if (entries === null) return "카드에 공수 스냅샷이 없어요";
    if (snapshotHash(entries) !== (a.payload as ConfirmPayload).hash) return "카드의 공수 스냅샷이 깨졌어요";
    for (const e of entries) {
      const row = one<Record<string, unknown>>(app.db, "SELECT * FROM time_entries WHERE id = ?", String(e.id));
      // 내부 id 는 이유 글에 붙이지 않는다 - 사람에게 뜻이 없고 화면에 그대로 보였다(ORB-255 Z-24)
      if (row === undefined) return "카드를 낸 뒤 공수 기록이 지워졌어요";
      if (row.status !== "claimed") return "카드의 공수 기록 중 이미 확정된 것이 있어요";
      const now = snapOf({
        id: String(row.id),
        projectId: String(row.project_id),
        workItemId: sv(row.work_item_id),
        personId: String(row.person_id),
        minutes: Number(row.minutes),
        date: String(row.date),
        note: String(row.note),
        corrects: sv(row.corrects),
      });
      if (JSON.stringify(now) !== JSON.stringify(e)) return "카드를 낸 뒤 공수 기록이 바뀌었어요";
    }
    return null;
  },
  // 그 기록들만 확정한다. 확정자 = 승인한 사람, 확정 시각 = 적용 시각. 승인한 사람 자신의 기록은 확정하지 않고 남긴다(자기 확정 금지).
  apply: (app, a, actor) => {
    const all = entriesOf(a);
    if (all === null || a.answeredBy === null) throw new OrbitError("CONFLICT", "확정할 기록이나 승인한 사람을 알 수 없어요");
    const entries = all.filter((e) => e.personId !== a.answeredBy);
    const own = all.length - entries.length;
    const at = app.now().toISOString();
    let n = 0;
    let minutes = 0;
    for (const e of entries) {
      const changed = run(
        app.db,
        "UPDATE time_entries SET status = 'confirmed', confirmed_by = ?, confirmed_at = ?, approval_id = ?, updated_at = ?, version = version + 1 WHERE id = ? AND status = 'claimed'",
        a.answeredBy, at, a.id, at, String(e.id),
      );
      n += changed;
      if (changed === 1) minutes += Number(e.minutes);
    }
    if (n !== entries.length) throw new OrbitError("CONFLICT", "확정하려던 기록 일부가 이미 바뀌었어요");
    audit(app, actor, "sism.time.confirm", a.id, { count: n, minutes, by: a.answeredBy, ownLeft: own });
    app.bus.emit("sism", { id: a.id, projectId: a.projectId ?? undefined });
    return `공수 ${n}건(${fmtMinutes(minutes)})을 확정했어요${own > 0 ? ` · 승인한 사람 자신의 공수 ${own}건은 남겼어요(다른 승인자가 확정)` : ""}`;
  },
});

export const timeStatusOf = (v: unknown): TimeStatus => oneOfValue(v, TIME_STATUSES, "공수 상태");
