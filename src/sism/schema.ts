// SI/SM 확장 표 — 고객사·SLA 정책·SM 요청(기한 설정 기록)·SLA 사건(임박·위반)·공수.
// 켜고 끄는 묶음이다: 이 표를 쓰는 화면·명령을 안 쓰면 기본 흐름(일감·위임)은 그대로다.
// 공수는 미확정(claimed)으로 들어오고, "공수 확정" 카드가 **적용**돼야 확정(confirmed)된다. 확정한 줄은 DB 트리거가 고치기·지우기를 막는다.
import type { App } from "../core/app.ts";
import { migrate } from "../core/db.ts";
import { ensureOrg } from "../org/schema.ts";

export const SM_KINDS = ["incident", "change", "inquiry"] as const;
export const TIME_STATUSES = ["claimed", "confirmed"] as const;
export const SLA_EVENT_KINDS = ["set", "warn", "breach", "responded"] as const;
export const SLA_TARGETS = ["respond", "resolve"] as const;

const list = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(",");

export function ensureSism(app: App): void {
  ensureOrg(app);
  migrate(app.db, "sism", [
    `CREATE TABLE sla_policies (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, targets TEXT NOT NULL,
       business_hours INTEGER NOT NULL DEFAULT 0, biz_start_hour INTEGER NOT NULL DEFAULT 9, biz_end_hour INTEGER NOT NULL DEFAULT 18,
       utc_offset_min INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
     CREATE TABLE customers (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, contract_start TEXT, contract_end TEXT, contact TEXT NOT NULL DEFAULT '',
       sla_policy_id TEXT REFERENCES sla_policies(id), note TEXT NOT NULL DEFAULT '',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
     CREATE TABLE sm_requests (
       work_item_id TEXT PRIMARY KEY REFERENCES work_items(id), project_id TEXT NOT NULL REFERENCES projects(id), customer_id TEXT,
       reporter TEXT NOT NULL DEFAULT '', received_at TEXT NOT NULL, policy_id TEXT, policy TEXT, contract_note TEXT);
     CREATE INDEX sm_requests_customer ON sm_requests(customer_id, received_at);
     CREATE INDEX sm_requests_project ON sm_requests(project_id, received_at);
     CREATE TABLE sla_events (
       id INTEGER PRIMARY KEY AUTOINCREMENT, work_item_id TEXT NOT NULL,
       kind TEXT NOT NULL CHECK (kind IN (${list(SLA_EVENT_KINDS)})), target TEXT NOT NULL CHECK (target IN (${list(SLA_TARGETS)})),
       deadline TEXT, warn_at TEXT, at TEXT NOT NULL);
     CREATE INDEX sla_events_work ON sla_events(work_item_id, target, id);
     CREATE UNIQUE INDEX sla_events_once ON sla_events(work_item_id, kind, target, deadline) WHERE kind IN ('warn', 'breach');
     CREATE TABLE time_entries (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), work_item_id TEXT REFERENCES work_items(id),
       person_id TEXT NOT NULL REFERENCES people(id),
       minutes INTEGER NOT NULL,
       date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN (${list(TIME_STATUSES)})),
       confirmed_by TEXT, confirmed_at TEXT, approval_id TEXT, corrects TEXT REFERENCES time_entries(id),
       created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
       CHECK (minutes BETWEEN 0 AND 1440 AND (minutes > 0 OR corrects IS NOT NULL)),
       CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)));
     CREATE INDEX time_project_date ON time_entries(project_id, date);
     CREATE UNIQUE INDEX time_one_correction ON time_entries(corrects) WHERE corrects IS NOT NULL;
     CREATE TRIGGER time_confirmed_frozen BEFORE UPDATE ON time_entries WHEN OLD.status = 'confirmed' BEGIN SELECT RAISE(ABORT, 'confirmed time entry is frozen'); END;
     CREATE TRIGGER time_confirmed_kept BEFORE DELETE ON time_entries WHEN OLD.status = 'confirmed' BEGIN SELECT RAISE(ABORT, 'confirmed time entry is kept'); END;
     CREATE TRIGGER time_no_replace BEFORE INSERT ON time_entries WHEN EXISTS (SELECT 1 FROM time_entries WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'time entry id exists'); END;`,
  ]);
}
