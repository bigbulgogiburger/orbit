// 조직 표 - 사람·프로젝트(저장소 0~N개)·담당 에이전트(조직도)·목표·일감. 상태 값은 CHECK 로 DB 가 한 번 더 막는다.
// 프로젝트는 저장소와 다르다: 고객사 운영(SM)처럼 저장소 없는 프로젝트도, 저장소 여럿을 묶은 프로젝트도 있다.
import type { App } from "../core/app.ts";
import { migrate } from "../core/db.ts";

export const PROJECT_MODES = ["general", "si", "sm"] as const;
export const PERSON_ROLES = ["owner", "approver", "viewer"] as const;
export const AGENT_ROLES = ["lead", "builder", "reviewer", "qa", "ops"] as const;
export const AGENT_STATUSES = ["active", "paused", "retired"] as const;
export const GOAL_STATUSES = ["active", "done", "dropped"] as const;
export const WORK_KINDS = ["task", "incident", "change", "inquiry", "routine", "alert"] as const;
export const WORK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
export const PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
export const WORK_SOURCES = ["local", "github", "gitlab", "jira"] as const;

const list = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(",");

export function ensureOrg(app: App): void {
  migrate(app.db, "org", [
    `CREATE TABLE people (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
       role TEXT NOT NULL DEFAULT 'approver' CHECK (role IN (${list(PERSON_ROLES)})),
       created_at TEXT NOT NULL);
     CREATE TABLE projects (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
       mode TEXT NOT NULL DEFAULT 'general' CHECK (mode IN (${list(PROJECT_MODES)})),
       customer_id TEXT, watch_branches TEXT NOT NULL DEFAULT '["main"]', archived INTEGER NOT NULL DEFAULT 0,
       allow_unattended_local INTEGER NOT NULL DEFAULT 0, exec_location TEXT NOT NULL DEFAULT 'local',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
     CREATE TABLE project_repos (
       root_commit TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL, name TEXT NOT NULL, added_at TEXT NOT NULL);
     CREATE INDEX project_repos_project ON project_repos(project_id);
     CREATE TABLE project_members (
       project_id TEXT NOT NULL REFERENCES projects(id), person_id TEXT NOT NULL REFERENCES people(id),
       role TEXT NOT NULL CHECK (role IN (${list(PERSON_ROLES)})), PRIMARY KEY (project_id, person_id));
     CREATE TABLE agents (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, title TEXT NOT NULL DEFAULT '',
       role TEXT NOT NULL CHECK (role IN (${list(AGENT_ROLES)})),
       project_id TEXT REFERENCES projects(id), reports_to TEXT REFERENCES agents(id),
       brain TEXT NOT NULL DEFAULT 'fake', review_brain TEXT, heartbeat_sec INTEGER NOT NULL DEFAULT 300 CHECK (heartbeat_sec >= 10),
       auto_pickup INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'active' CHECK (status IN (${list(AGENT_STATUSES)})), holds TEXT NOT NULL DEFAULT '[]',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
     CREATE UNIQUE INDEX agents_one_lead ON agents(project_id) WHERE role = 'lead' AND status <> 'retired';
     CREATE TABLE goals (
       id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', parent_id TEXT REFERENCES goals(id),
       status TEXT NOT NULL DEFAULT 'active' CHECK (status IN (${list(GOAL_STATUSES)})),
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
     CREATE TABLE work_items (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), goal_id TEXT REFERENCES goals(id), parent_id TEXT REFERENCES work_items(id),
       title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
       kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN (${list(WORK_KINDS)})),
       priority TEXT NOT NULL DEFAULT 'P3' CHECK (priority IN (${list(PRIORITIES)})),
       status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN (${list(WORK_STATUSES)})),
       assignee_agent_id TEXT REFERENCES agents(id), checkout_run_id TEXT,
       source TEXT NOT NULL DEFAULT 'local' CHECK (source IN (${list(WORK_SOURCES)})), external_ref TEXT,
       customer_id TEXT, sla_respond_by TEXT, sla_resolve_by TEXT, responded_at TEXT, resolved_at TEXT,
       labels TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL DEFAULT 'human',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
       CHECK ((status = 'in_progress') = (checkout_run_id IS NOT NULL)));
     CREATE UNIQUE INDEX work_external ON work_items(project_id, source, external_ref) WHERE external_ref IS NOT NULL;
     CREATE INDEX work_project_status ON work_items(project_id, status);`,
    // 2단계: 집은 일을 카드 없이 시작(auto_start) · 무인 실행 결정 순번(unattended_rev - 벽시계가 아니라 적용 순서로 낡음을 판정).
    // 이미 나간 단계는 고치지 않는다 - 1단계만 있는 DB 에도 이 단계가 열을 더한다.
    `ALTER TABLE agents ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE projects ADD COLUMN unattended_rev INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE agents ADD COLUMN look TEXT;`,
    // 4단계(#469~#473): 이슈의 저장소 칸 · 약속 메모, 저장소별 기본 브랜치(없으면 프로젝트 감시 브랜치) · 그 브랜치를 못 찾았는지(감시가 채움),
    // 먼저 끝나야 할 이슈(의존). 옛 이슈는 저장소 칸이 비어 있어 지금과 똑같이 동작한다.
    `ALTER TABLE work_items ADD COLUMN repo_root TEXT;
     ALTER TABLE work_items ADD COLUMN promise_note TEXT NOT NULL DEFAULT '';
     ALTER TABLE project_repos ADD COLUMN base_branch TEXT;
     ALTER TABLE project_repos ADD COLUMN branch_missing INTEGER NOT NULL DEFAULT 0;
     CREATE TABLE work_deps (
       work_id TEXT NOT NULL REFERENCES work_items(id), depends_on TEXT NOT NULL REFERENCES work_items(id),
       created_at TEXT NOT NULL, PRIMARY KEY (work_id, depends_on), CHECK (work_id <> depends_on));
     CREATE INDEX work_deps_on ON work_deps(depends_on);`,
    // 5단계(#476): 저장소별 담당 에이전트(선택). NULL 이면 없음 - 옛 저장소는 지금과 똑같이 리드 규칙으로 배정된다.
    `ALTER TABLE project_repos ADD COLUMN agent_id TEXT;`,
    // 6단계(#529): 모니터링 재읽기가 횟수 · 마지막 시각만 바꾼 쓰기의 수. 서버(collect)만 판(version)과 같은 UPDATE 로 올린다 -
    // 착수 카드는 "판 차이 = 이 칸 차이"일 때만 판 오름을 낡음으로 보지 않는다. 옛 이슈는 0 에서 시작한다.
    `ALTER TABLE work_items ADD COLUMN recount_rev INTEGER NOT NULL DEFAULT 0;`,
  ]);
}
