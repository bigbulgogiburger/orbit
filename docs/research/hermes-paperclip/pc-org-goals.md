# Paperclip 역분석 보고서 — 레인 `pc-org-goals` (회사·조직도·역할·목표→일감 연결·위임·승인·감사·거버넌스)

- 작성일: 2026-10-13
- 대상: Paperclip 오픈소스 저장소 (HEAD `4b958ecbd8f33a7782fe6f29ec825f80f636b833`, 2026-10-12)
  - 로컬 사본: `<scratch>/ref/paperclip`
  - 아래 증거 경로는 모두 이 저장소 루트 기준의 상대 경로다.
- 방법: 읽기만 했다. 설치·빌드·실행은 하지 않았다. 내려받은 코드는 신뢰하지 않는 자료로 취급했다.
- 표기 규칙
  - **[관찰]** 코드나 문서에서 직접 확인한 것 (`파일:줄`)
  - **[추론]** 관찰에서 이끌어낸 해석
  - **[미확인]** 읽지 못했거나 근거가 없는 것
  - 줄 번호 없이 `파일 · 함수명`만 적은 증거는 함수 단위로 확인한 것이다. 줄 번호까지 확인한 것만 `:줄`을 붙였다.
  - "문서에만 있고 코드에 없는 것"은 반드시 그렇게 적었다 (6장 표 참고).

---

## 0. 한 장 요약 (쉬운 말로)

Paperclip 은 "AI 직원들로 이루어진 가상의 회사"를 굴리는 **관제실**이다. 직원(에이전트)을 직접 돌리는 엔진이 아니라, 누가 누구 밑이고(조직도), 어떤 목표 아래 어떤 일감을 누가 맡았고(체크아웃), 어떤 일은 사람(보드)이 OK 해야 진행되는지(승인)를 DB 한 곳에 적어 두고 지킨다.

Orbit 에 중요한 교훈은 다섯 가지다.

1. **일감 소유권은 "조건부 UPDATE 한 줄"로 원자적으로 잡는다.** 두 에이전트가 동시에 같은 일감을 집어도 DB 가 한 쪽만 통과시킨다. 실패한 쪽은 재시도하지 않고 멈춘다. 이건 Orbit 의 fail-closed 와 정확히 맞는다.
2. **사람 확인은 "승인(approval)" 상태기계로 모은다.** `pending → approved/rejected/revision_requested`, 조건부 UPDATE, 같은 답을 두 번 보내도 안전(멱등). Orbit ORB-6 카드와 구조가 같다.
3. **서명된 결정 카드(decisions)** 가 ORB-6 과 가장 가깝다. 대상의 "찍어 둔 상태(스냅샷)"가 달라지면 효과를 건너뛰고(strict staleness), 카드는 기한(TTL)이 지나면 만료되고, 효과 하나하나를 `(decision_id, effect_index)` 유니크 키로 선점해 중복 실행을 막는다. 단, Paperclip 은 **결정 = 즉시 적용**이다. Orbit 의 "접수 ≠ 적용"이 더 엄격하다.
4. **스펙과 코드가 많이 어긋난다.** 상태 전이표는 코드가 강제하지 않고, "CEO 전략 승인 전 작업 금지"는 문서에만 있고, 모든 일감이 회사 목표로 이어진다는 불변식도 강제하지 않으며(goal_id 가 nullable), 신규 에이전트 채용 승인도 기본값이 꺼짐이다. Orbit 은 같은 자리에서 기본값을 HOLD 로 둬야 한다.
5. **감사 로그가 약하다.** 해시 체인·서명이 없고, 에이전트나 회사를 지우면 감사 행도 같이 지워진다. Orbit 은 추가만 되고(append-only) 변조가 드러나는 로그로 가야 한다.

또 하나, 구조적으로 Orbit 과 반대인 점이 있다. Paperclip 에이전트는 **자기 토큰으로 서버 HTTP API 를 직접 호출**하며 비밀(JWT·Ed25519 개인키)을 자식 프로세스 환경변수로 받는다. Orbit 은 "에이전트에게 토큰·저장소를 주지 않고, 출력은 데이터일 뿐 러너가 검증해 적용한다"가 원칙이므로 이 부분은 그대로 가져올 수 없다. 권한 모델의 개념(주체·키·범위)만 가져오고 전달 방식은 Orbit 식으로 뒤집어야 한다.

---

## 1. 엔티티와 관계

### 1.1 관계도 (관찰한 스키마 기준)

```mermaid
graph TD
  C[companies<br/>issue_prefix, issue_counter, 예산, 승인 설정]
  A[agents<br/>role, reports_to, adapter, 예산, permissions]
  G[goals<br/>level, status, parent_id, owner_agent_id]
  P[projects<br/>goal_id(옛), lead_agent_id, visibility]
  PG[project_goals M:N]
  I[issues<br/>parent_id, project_id, goal_id, assignee, checkout_run_id]
  IR[issue_relations blocks]
  AP[approvals<br/>type, status, payload]
  IA[issue_approvals]
  D[decisions<br/>options+effects, signed_spec, target_snapshots]
  DE[decision_effect_executions]
  AL[activity_log]
  PPG[principal_permission_grants]
  CM[company_memberships]
  C --> A
  C --> G
  C --> P
  A -->|reports_to 자기참조| A
  G -->|parent_id| G
  P --- PG --- G
  P --> I
  I -->|parent_id| I
  I --- IR
  I --- IA --- AP
  D --> DE
  D -.target.-> I
  A --> AL
  CM --> PPG
```

### 1.2 테이블별 핵심 필드 (경로: `packages/db/src/schema/`)

| 테이블 | 핵심 필드 | 비고 |
|---|---|---|
| `companies.ts` | `status`, `pause_reason`, `issue_prefix`(유니크, 기본 "PAP"), `issue_counter`, `budget_monthly_cents`, `spent_monthly_cents`(numeric 24,7), `require_board_approval_for_new_agents`(**기본 false**), `default_responsible_user_id`, `interaction_resolver_governance`(jsonb) | 회사 = 격리 경계. 모든 행에 `company_id` |
| `agents.ts` | `role`(ceo·cto·cmo·cfo·security·engineer·designer·pm·qa·devops·researcher·general), `title`, `status`, `lifecycle_state`/`lifecycle_holds`/`lifecycle_version`, `reports_to`(자기 FK), `capabilities`(text), `adapter_type`, `adapter_config`, `runtime_config`, `budget_monthly_cents`, `spent_monthly_cents`, `permissions`(jsonb), `last_heartbeat_at` | 유니크 `(company_id, id)` |
| `goals.ts` | `level`(company·team·agent·task), `status`(planned·active·achieved·cancelled), `parent_id`, `owner_agent_id` | `project_goals` M:N 링크. `projects.goal_id`는 옛 "첫 목표" 칸을 동기화 |
| `projects.ts` | `goal_id`, `lead_agent_id`, `status`, `visibility`(open·private), `pause_reason`/`paused_at`, `env`, `execution_workspace_policy` | |
| `issues.ts` | 아래 1.3 | 매우 넓은 테이블 |
| `approvals.ts` | `type`(hire_agent·approve_ceo_strategy·budget_override_required·request_board_approval), `status`(pending·revision_requested·approved·rejected·cancelled), `payload`(jsonb), `decision_note`, `decided_by_user_id`, `decided_at` | `approval_comments`는 별도 테이블 |
| `activity_log.ts` | `actor_type`(agent·user·system·plugin), `actor_id`, `action`, `entity_type`, `entity_id`, `agent_id`, `run_id`, `responsible_user_id`, `details`(jsonb), `created_at` | 인덱스: (company, created_at), (company, agent, created_at), run_id, (entity_type, entity_id) |
| `decisions.ts` | `decision_bundles`, `decisions`, `decision_target_issues`, `decision_effect_executions` | 4장 F9 |
| 권한 | `principal_permission_grants`(principal_type/id, permission_key, scope jsonb; 회사·주체·키 유니크), `company_memberships`(role, status), `instance_user_roles` | |
| 기타 | `budget_policies`, `budget_incidents`, `cost_events`, `agent_wakeup_requests`, `agent_runtime_state`, `agent_task_sessions` | 예산·하트비트는 다른 레인 |

### 1.3 `issues` 테이블이 가진 칸들 (역할별로 묶음)

- **계층·소유**: `parent_id`, `project_id`, `goal_id`, `status`, `priority`, `assignee_agent_id` / `assignee_user_id` (둘 중 하나만 — 스키마 주석 "Issue can only have one assignee")
- **잠금**: `checkout_run_id`(소유권), `execution_run_id`(지금 도는 실행), `execution_locked_at`
- **출처(provenance)**: `origin_kind` / `origin_id` / `origin_run_id` / `origin_fingerprint`, `request_depth`(0..1024로 고정), `billing_code`, `responsible_user_id`
- **정책·상태**: `execution_policy`, `execution_state`, `unblock_descriptor`, `blocked_transition_at`, `blocked_owner_notified_at`, `monitor_*`, `work_mode`(standard·ask·planning), `status_version`
- **식별·시각**: `issue_number`, `identifier`(유니크 `PAP-123`), `started_at` / `completed_at` / `cancelled_at` / `hidden_at`
- **중복 방지용 유니크 부분 인덱스**: `issues_open_routine_execution_uq`, `issues_active_*_recovery/watchdog_*_uq`, `issues_onboarding_first_task_uq`, `issues_identifier_idx`
- **딸린 테이블**:
  - `issue_relations`: 종류는 `"blocks"` 하나뿐. 유니크 `(company, issue, related, type)`
  - `issue_approvals`: 일감↔승인 링크
  - `issue_execution_decisions`: 단계별 결정 기록 (행위자, 결과 approved/changes_requested, 본문, `created_by_run_id`)
  - `issue_tree_holds` / `hold_members`: 모드 pause·resume·cancel·restore, 해제 정책 manual·after_active_runs_finish
  - `issue_recovery_actions`: 원본당 활성 1개 유니크. 원인·지문·증거·`next_action`·`attempt_count`·`max_attempts`·`timeout_at`·`return_owner`
  - `issue_watchdogs`: 하위 트리 범위, 마지막으로 본 멈춤의 지문 저장
  - `issue_thread_interactions`: 종류, 요청/유효 resolver 정책(anyone·not_creator·human_only), 멱등 키, 수신자, 결과
  - `issue_comments`: `author_type`, `created_by_run_id`, `on_behalf_of_user_id`, 소프트 삭제, `source_trust`

[관찰] 모두 `packages/db/src/schema/*.ts`. Postgres + Drizzle 로 정의되어 있다. Orbit 은 SQLite(node:sqlite)이므로 구조만 가져오고 타입·인덱스는 새로 쓴다.

---

## 2. 문서 수준 모델 (코드가 아니라 문서에 적힌 것)

| 문서 | 내용 | 주의 |
|---|---|---|
| `doc/GOAL.md`, `doc/PRODUCT.md`, `doc/SPEC.md` | 관제실이지 에이전트 런타임이 아님. 위계는 회사 → 팀 → 에이전트 → 일감, 맨 위에 회사 목표. 어댑터 규격 `invoke / status / cancel`, 컨텍스트 전달 `thin | fat`. 원칙: "일감이 유일한 소통 채널", "원자적 단일 담당 체크아웃", "문제를 숨기지 말고 드러내라", "자동 재배정 없음" | 방향 문서 |
| `doc/SPEC-implementation.md` | V1 계약. SPEC.md 와 충돌하면 이쪽이 이긴다. 조직도는 엄격한 트리(`reports_to`, 순환 금지, 같은 회사), 예산 기간은 UTC 달력 월, 보드는 사람 한 명 | 실제 구현 기준에 가장 가까움 |
| `doc/TASKS.md` | Linear 식 모델(팀·워크플로 상태·마일스톤·이니셔티브) | **지향 문서. 실제 구현이 아님** |
| `doc/AGENT-LIFECYCLE.md` | 에이전트 수명주기 상태기계 | 3.1절 |
| `doc/execution-semantics.md` | §5 체크아웃 의미: `checkoutRunId`=소유권, `executionRunId`=실행 중 | F4 |
| `docs/guides/execution-policy.md` | 검토·승인 단계 | F7 |
| `docs/companies/companies-spec.md` | 이식 가능한 회사 패키지 포맷 | F17 |

---

## 3. 기능별 분석

각 절의 순서: 쉬운 말 → 어떻게 동작하나(메커니즘) → 증거 → Orbit 대응 → 판정 → 함정.

### F1. 조직도: `reports_to` 트리, 순환 검사, 사슬 건강 검사

**쉬운 말.** 직원마다 "내 상사가 누구인지" 한 칸이 있다. 상사를 바꿀 때 "내 아래 사람이 내 상사가 되는" 고리가 생기지 않는지 검사한다. 상사가 해고(terminated)되거나 없으면 그 밑 직원은 일을 못 받는다.

**메커니즘.**
- `agents.reports_to` 가 자기 테이블 FK. 같은 회사 안에서만 (`ensureManager`).
- `assertNoCycle(agentId, reportsTo)` 가 `reportsTo` 를 위로 따라가며 자기 자신을 만나면 "Agent cannot report to itself" / "Reporting relationship would create cycle" 로 거절.
- `getChainOfCommand` 는 위로 **최대 50칸**, 방문 집합(visited set)으로 순환을 끊는다. `orgForCompany` 가 트리를 만든다.
- `getAgentOrgChainHealth` 는 조상 중 terminated·없음·다른 회사·순환이 있으면 "무효"로 판정하고 수리 안내를 돌려준다. 이 경우 **배정 불가·호출 불가**. 조상이 *일시정지*일 뿐이면 막지 않고 `escalationWarning` 만 낸다.
- `assertAssignableAgent` 는 `pending_approval`·`terminated`·무효 사슬이면 `code: "agent_not_assignable"` 로 거절.
- `listInvalidOrgChainDescendantIds` 로 사슬이 끊긴 하위 에이전트의 실행을 취소한다.
- 에이전트를 지우면(`deleteAgentDependencies`) 부하의 `reports_to` 를 null 로, 일감의 담당자·`created_by_agent_id` 를 null 로 만든다.

**증거.**
- `server/src/lib/agent-records.ts:419` (`assertNoCycle`), `:472` (export 목록에 `ensureManager`, `assertNoCycle`)
- `server/src/services/agents.ts:229` (`getChainOfCommand`)
- `packages/shared/src/agent-eligibility.ts:126` (`getAgentOrgChainHealth`)
- `server/src/services/agent-assignability.ts` (`assertAssignableAgent`) — 함수 단위
- `server/src/services/agent-deletion.ts` (`deleteAgentDependencies`) — 함수 단위

**Orbit 대응.** 조직도는 Orbit 에서 "누구에게 에스컬레이션(올려 보내기)하나"와 "권한 범위(하위 트리)"를 정하는 용도로만 필요하다. SI/SM 팀이면 `사람/에이전트 → 담당 PM → 팀장` 정도. 다만 Paperclip 은 조직도가 *주 구조*이고 프로젝트는 부가(lead 1명)인데, Orbit 은 **프로젝트(고객사)가 주 구조**이고 담당 에이전트가 프로젝트에 붙는다. 그러므로 조직도는 작게(`principals.reports_to`, 사슬 상한, 순환 검사)만 둔다.

**판정: adapt.** 순환 검사·사슬 상한(50)·"사슬이 끊기면 배정 불가"는 가져온다. 에이전트 삭제 시 부하를 null 로 놓는 처리는 가져오지 않는다 — Orbit 은 지우지 않고 `terminated` 로 남겨 감사 연속성을 지킨다 (F12 함정 참고).

**함정.**
- 관리자가 terminated 가 되면 서브트리 전체가 호출 불가가 된다. 복구 안내 없이 두면 "조용히 멈춘 팀"이 된다. Paperclip 은 수리 안내 문구를 함께 반환한다.
- [추론] 일시정지 조상은 경고만 내는 설계라 "정지된 팀장 밑에서 일이 계속 돈다"는 의외의 상태가 가능하다. Orbit 은 정지 홀드(F18)를 하위로 전파할지 정해야 한다.

---

### F2. 역할과 권한: 권한 키 + 주체별 grant + 범위(scope)

**쉬운 말.** "할 수 있는 일"을 이름표(권한 키)로 쪼개고, 사람이든 에이전트든 이름표를 *범위와 함께* 쥐여 준다. 역할(owner/admin…)은 이름표 묶음의 기본값일 뿐이다.

**메커니즘.**
- `PERMISSION_KEYS` (`packages/shared/src/constants.ts:1003`): `agents:create/configure/suggest-changes`, `skills:create/suggest-changes`, `environments:manage`, `tools:*`, `audit:view_agent_actions`, `inbox:manage`, `users:invite`, `users:manage_permissions`, `tasks:assign`, `tasks:assign_scope`, `tasks:manage_active_checkouts`, `pipelines:write`, `joins:approve`.
- 사람 역할 (`server/src/services/company-member-roles.ts`):
  - owner: 전부 (`users:manage_permissions`, `joins:approve` 포함)
  - admin: `manage_permissions` 없음
  - operator: `joins:approve`·`manage_permissions` 없음
  - viewer: grant 없음. 읽기 전용. `routes/authz.ts` 의 `assertCompanyAccess` 가 GET 이 아니면 403 "Viewer access is read-only".
- 신규 일반 에이전트 기본 grant (`server/src/lib/agent-permissions.ts`, `NEW_STANDARD_AGENT_DEFAULT_GRANT_KEYS`):
  - `tasks:assign_scope` 는 `{subtreeRootAgentId: 자기 id}` 범위 — 자기 하위 트리에게만 배정 가능
  - `inbox:manage` 는 `{responsibleUserOnly: true}`
  - `canCreateAgents` 는 "create" 맥락이고 low-trust 가 아닐 때만 참. "stored" 맥락은 fail-closed.
- 판정 함수 `authorizationService.decide({actor, action, resource, scope})` → `{allowed, reason}`. 이유 코드: `allow_explicit_grant`, `allow_role_default`, `allow_manager_chain`, `deny_missing_grant`, `deny_company_boundary`, `deny_low_trust_boundary`, `deny_issue_private`. 행동: `issue:read/comment/mutate`, `agent_config:*`, `company_scope:read` 등. (`server/src/services/authorization.ts`)
- 에이전트가 행위자일 때 `assertCompanyAccess` 는 **"책임 사용자(responsible user)"의 멤버십과 교집합**을 낸다. 책임 사용자가 viewer 이면 에이전트도 쓰기 불가. 섀도 모드(shadow mode) 롤아웃 스위치가 있다.
- 보드 전용 행동(`assertBoard`): 승인 approve·reject·request-revision, 에이전트 pause·terminate, 키 관리.
- 배포 모드: `local_trusted`(로그인 없음, 암묵적 보드, 루프백만) vs `authenticated`(private/public).

**Orbit 대응.**
- `local_trusted` ↔ ORB-14 localhost 웹. 단, Orbit 은 루프백이라도 세션 인증·CSRF·Host 거부를 요구하므로 "로그인 없음"은 그대로 못 쓴다.
- 이유 코드를 가진 `decide()` 는 Orbit 의 "HOLD 사유(HoldReason)" 와 구조가 같다. 거절 이유를 코드로 돌려주고 감사에 남기는 방식은 그대로 쓸 만하다.
- "책임 사용자와의 교집합"은 Orbit 에서 **에이전트 권한 ≤ 그 일을 시킨 사람의 권한**이라는 규칙으로 번역한다 (F9 의 authority intersection 과 같은 원리).

**판정: adapt.** 키 수를 크게 줄인다. SI/SM 첫 시나리오에서는 대략 `task.assign`, `task.checkout.force`, `card.decide`, `policy.change`, `agent.manage`, `audit.view`, `member.manage` 7개면 충분하다 (제안, 근거: Paperclip 의 키 중 SI/SM 과 무관한 `tools:*`·`pipelines:write`·`environments:manage` 등을 뺀 것).

**함정.**
- 기본 grant 가 "자기 하위 트리 배정"으로 범위가 좁혀진 것은 좋은 설계지만, 범위 jsonb 의 의미(`subtreeRootAgentId`, `responsibleUserOnly`)가 키마다 다르다. 범위 스키마를 키별로 *타입으로* 못 박지 않으면 오타가 곧 권한 누수가 된다 ([추론]).
- `assertCompanyAccess` 의 섀도 모드 롤아웃은 "새 규칙이 틀려도 막지 않고 로그만 남기는" 기간을 만든다. Orbit 은 fail-closed 가 원칙이므로 섀도 모드는 *관찰 목적의 개발 기간*에만 쓰고 기본값은 막음이어야 한다.

---

### F3. 목표 → 프로젝트 → 일감 연결

**쉬운 말.** 일감이 "왜 하는 일인지"를 목표까지 거슬러 올라갈 수 있어야 한다는 것이 Paperclip 의 약속이다. 그런데 실제로는 *강제하지 않고*, 비어 있으면 가까운 목표를 대신 끼워 넣는다.

**메커니즘.**
- 목표는 `level`(회사·팀·에이전트·일감)과 `parent_id` 로 계층. `owner_agent_id` 가 담당.
- 프로젝트-목표는 M:N(`project_goals`). 옛 칸 `projects.goal_id` 는 "첫 번째 목표"로 동기화(`services/projects.ts` `syncGoalLinks`).
- 일감의 `goalId` 는 `resolveIssueGoalId` (`server/src/services/issue-goal-fallback.ts`)가 정한다. 우선순위: **명시 `goalId` > 프로젝트의 목표(`projects.goalId`, null 일 수 있음) > 회사 기본 목표**. 회사 기본 목표는 *프로젝트가 없을 때만* 쓰며, `getDefaultCompanyGoal` 은 "활성 상태의 뿌리 회사 목표"다.
- 자식 일감을 만들면 `parentId` 와 `goalId` 가 부모에서 이어진다.
- **[관찰] 목표 라우트(`server/src/routes/goals.ts`)에는 `assertCompanyAccess` 만 있고 권한 키 검사·부모 순환 검사가 없으며, 삭제는 하드 삭제다.**
- **[관찰] 목표 진척도 롤업(자식 목표/일감이 끝나면 목표 %가 오르는 것)은 찾지 못했다.** 대시보드와 `goalProgress` 를 grep 했으나 없었다. [미확인] 프론트엔드 쪽 계산은 이 레인에서 보지 못했다.
- **[관찰] SPEC 의 "모든 일감은 회사 목표까지 추적된다"는 불변식은 강제되지 않는다.** `goal_id` 가 nullable 이다.

**증거.** `packages/db/src/schema/goals.ts`, `server/src/services/projects.ts` (`syncGoalLinks`), `server/src/services/issue-goal-fallback.ts`, `server/src/routes/goals.ts`.

**Orbit 대응.** Orbit 의 정체성은 "빈틈이 붙은 결정"이다. 목표가 없는 일감을 조용히 `null` 로 두는 대신 **"목표 연결 없음"을 빈틈(gap)으로 카드에 표시**하는 쪽이 맞다. 제안:
- `tasks.goal_id` nullable + `tasks.goal_link` 칸에 `explicit | inherited_from_project | inherited_from_parent | none` 기록.
- `none` 이면 카드에 "이 일은 어떤 목표에도 연결되지 않았다"를 표시. 프로젝트 정책이 "목표 필수"일 때만 HOLD.
- SI/SM 은 목표가 "계약 SLA·월간 공수·구축 마일스톤"처럼 *수치가 있는 것*이므로, 목표에 `metric_kind`·`target_value`·`period` 를 두면 월간 보고서와 바로 연결된다 (제안; Paperclip 에는 없는 칸).

**판정: adapt.** 폴백 순서(명시 > 프로젝트 > 부모)는 가져오되 "회사 기본 목표로 조용히 덮기"는 가져오지 않는다 (덮으면 빈틈이 안 보인다).

**함정.** 불변식을 문서에만 두고 코드로 강제하지 않으면 시간이 지나며 목표 없는 일감이 쌓인다. 목표 삭제가 하드 삭제이면 일감의 `goal_id` 가 끊긴다 ([추론] — FK 처리는 확인하지 않았다).

---

### F4. 일감 원자적 체크아웃 (같은 일 두 번 하는 것 방지)

**쉬운 말.** 일감은 "내가 집었다" 도장을 찍어야 일할 수 있다. 도장을 찍는 순간이 **DB 에서 한 번에 일어나는 한 줄짜리 조건부 갱신**이라서, 두 에이전트가 동시에 집으면 한 명만 성공하고 나머지는 "충돌(409)"을 받는다. 충돌한 쪽은 다시 시도하지 않는다.

**메커니즘 (핵심 — 다시 구현할 수 있을 만큼).** `server/src/services/issues.ts:11715-11969` `checkout()`:

1. `assertAssignableAgent` — 에이전트가 배정 가능한가 (F1).
2. 하위 트리 일시정지 홀드 검사 → 409 "Issue checkout blocked by active subtree pause hold".
3. `clearExecutionRunIfTerminal` + `clearCheckoutRunIfTerminal` — 이전 실행이 끝났는데 잠금만 남은 경우를 정리. 행 잠금(`FOR UPDATE`) 후 **비교하고 지우기(compare-and-clear)**.
4. 풀리지 않은 막는 일감(blocker)이 있으면 422 "Issue is blocked by unresolved blockers".
5. **핵심 한 줄**: 아래 조건을 모두 만족할 때만 갱신.
   ```
   UPDATE issues SET status='in_progress', started_at=…, checkout_run_id=:run, execution_run_id=:run, assignee_agent_id=:agent
   WHERE id=:id
     AND status IN (:expectedStatuses)
     AND (assignee_agent_id IS NULL
          OR (assignee_agent_id=:agent AND (checkout_run_id IS NULL OR checkout_run_id=:run)))
     AND (실행 잠금이 비어 있음)
   ```
6. 0행이 갱신되었으면 아래 순서로 분기:
   - 주인 없는 체크아웃 인수(adopt)
   - **낡은(stale) 체크아웃/실행 런 인수** (`adoptStaleCheckoutRun`): 옛 런과 새 런 양쪽 행을 잠그고, 옛 런이 *종료 또는 없음*이고 행위자 런이 *살아 있을* 때만, 그리고 "명시적 연속 재시도 요청(continuation retry claim)"이 아닐 때만 소유권을 넘겨받는다.
   - 같은 런이 다시 요청한 경우 멱등 반환(`sameRunLock`)
   - 그 밖에는 `conflict("Issue checkout conflict", {status, assigneeAgentId, checkoutRunId, executionRunId})` → 409

`release()` (`:12124`): 행 잠금. 담당자 본인 또는 체크아웃 런만 해제 가능(그 런이 낡았으면 예외). 종료된 일감은 담당자를 유지하고, `in_progress` 는 `todo` 로 돌아가며 담당자가 비워진다.
`adminForceRelease` (`:12192`): 보드 전용. 잠금을 지우고 선택적으로 담당자도 지운다.

**라우트** (`server/src/routes/issues.ts`, 체크아웃 핸들러 ≈ 15850, 로그 `:15966` `issue.checked_out`):
- 프로젝트가 정지면 409.
- 에이전트는 **자기 자신으로만** 체크아웃(아니면 403). 담당자가 다르면 `assertCanAssignTasks`(`tasks:assign`) 필요.
- 에이전트는 `X-Paperclip-Run-Id` 헤더 필수.
- 체크아웃 후 담당자를 깨우되, 행위자가 같은 에이전트이고 런 id 가 있으면 깨우지 않는다 (`shouldWakeAssigneeOnCheckout`, `server/src/routes/issues-checkout-wakeup.ts`).

**두 가지 잠금의 의미** (`doc/execution-semantics.md` §5): `checkoutRunId` = 이 일감을 해도 되는 권리(소유권), `executionRunId` = 지금 실제로 도는 런. **에이전트는 409 를 절대 재시도하지 않는다** (프롬프트/스킬 수준 규칙 — `skills/paperclip/SKILL.md`).

**일감 생성 중복 방지** (`services/issues.ts`):
- `idempotencyKey`: 회사별 advisory lock(`pg_advisory_xact_lock`) 안에서 `issue_create_idempotency_keys` 테이블 조회, 보존기간 정리.
- `deduplicateByTitle`(선택): 같은 부모·열린 상태·48시간 이내·정규화한 제목이 같으면 재사용. 재사용도 `assertCanReuseIssue` 로 다시 권한 확인.
- 식별자 `prefix-counter` 는 `issue_counter = greatest(counter, max(issue_number)) + 1` 로 원자적 발급.
- 유니크 부분 인덱스로 "열린 루틴 실행 1개", "활성 복구/워치독 1개", "온보딩 첫 일감 1개" 등을 DB 수준에서 보장.

**Orbit 대응.**
- node:sqlite 로 그대로 구현 가능. `db.prepare("UPDATE …").run(...)` 의 반환 `changes` 가 0 인지로 분기한다. SQLite 는 쓰기가 직렬이므로 `BEGIN IMMEDIATE` 로 감싸 읽기-판단-쓰기 사이의 경합도 막는다. 행 잠금(`FOR UPDATE`)은 SQLite 에 없지만 `BEGIN IMMEDIATE` 가 DB 전체 쓰기 잠금을 잡으므로 대체된다 ([추론]).
- "런 id" 는 Orbit 에서 **러너가 만든 실행 번호**. 소유권을 *임대(lease)* 로 만들어 `checkout_lease_until` 을 둔다 — Paperclip 은 "하트비트 런이 종료 상태인가"에 의존하는데, Orbit 은 로컬 프로세스라 러너가 죽으면 상태를 못 남기므로 만료 시각이 더 안전하다 (제안).
- **409 → HOLD**: 충돌이면 에이전트가 재시도하지 않고 "이미 맡은 사람이 있다"를 사람에게 올린다. fail-closed 와 일치.
- 체크아웃 시점에 `base_commit`/`head_tree` 를 함께 기록하면 이후 영수증이 같은 확정 tree 를 가리킨다 (Orbit 고유 확장).
- 자동 재배정 없음 원칙도 그대로 채택: 낡은 잠금은 *러너가 확인한 뒤* 인수하고, 사람이 보지 않은 채 다른 에이전트에게 넘기지 않는다.

**판정: adopt** (조건부 UPDATE 한 줄 패턴, 409 비재시도, 생성 멱등 키) / **adapt** (낡은 잠금 인수 → 임대 만료 기반으로 단순화).

**함정.**
- 낡은 잠금 인수는 엣지 케이스가 많다(연속 재시도 요청, 양쪽 런 잠금, 종료/없음 구분). Paperclip 이 이 로직을 키운 것은 실제로 멈춘 일감이 쌓였기 때문일 것이다 ([추론]). Orbit 은 임대 만료 + 사람 알림 정도로 시작하고, 자동 인수는 나중에.
- 두 개의 런 id(소유권/실행)를 분리한 설계는 "소유는 했지만 지금 돌고 있지 않음"을 표현하려는 것이다. 모델이 더 복잡해지므로 Orbit 은 처음엔 한 칸(`checkout_run_id`)과 임대로 시작할 수 있다.
- 에이전트가 409 를 재시도하지 않는 것이 *프롬프트 규칙*이라는 점이 약하다. Orbit 은 러너가 코드로 막아야 한다 (409 를 받은 런은 즉시 종료 + HOLD 영수증).

---

### F5. 일감 분해와 위임 (부모/자식, 막는 일감, 요청 깊이, 깨우기 규칙)

**쉬운 말.** 부모 일감 아래 자식 일감을 만들어 쪼갠다. "부모-자식 관계"와 "이 일이 끝나야 저 일을 한다(막는 관계)"는 **별개**로 둔다. 자식이 모두 끝나면 부모 담당자를 깨운다.

**메커니즘.**
- 자식 생성: `parentId`, `goalId` 상속. `requestDepth = max(부모.requestDepth + 1, 입력값)`, 0..1024 고정.
- 서버가 `parentId` 를 생략하면 **현재 런이 다루는 일감**을 부모로 기본 지정 (챗·워치독·보드가 만든 경우 제외). `parentId: null` 이면 독립 일감.
- 막는 관계: `issue_relations(type='blocks')`. "parent/child alone is not a dependency" — 부모 완료를 막으려면 `blockParentUntilDone` 으로 막는 간선을 추가. 일괄 생성 상한 `MAX_CHILD_ISSUES_CREATED_BY_HELPER`.
- 깨우기 규칙:
  - `issue_blockers_resolved`: **레벨 트리거** + 멱등 키(막는 일감 집합 + 막힌 사이클 해시). `server/src/services/issue-dependency-wakeups.ts`. 취소된 blocker 는 "해결"로 치지 않는다.
  - `issue_children_completed`: 직접 자식이 모두 종료되면 부모 담당자를 깨운다. **[관찰] 트리거 경로 확인**: `server/src/routes/issues.ts:15714`(상태 PATCH 경로)와 `:19089`에서 `becameTerminal && issue.parentId` 일 때 `getWakeableParentAfterChildCompletion` 으로 깨울 부모를 찾아 `addWakeup(... reason: "issue_children_completed" ...)` 한다. 같은 위치에서 종료된 일감의 대기 중 interaction 을 만료시키고 샌드박스 임대를 정리한다.
  - @멘션은 문맥일 뿐 깨우지도 배정하지도 않는다.
  - 배정 깨우기: `queueIssueAssignmentWakeup`, backlog 는 건너뜀.
- 자식이 blocked/cancelled 가 되면 부모에 **"멈춤 중계" 시스템 댓글**(`addStopRelayCommentIfNeeded`, advisory lock `issue-stop-relay:{id}:{status}` 로 중복 방지).
- 팀 간 규칙은 대부분 `skills/paperclip/SKILL.md` 와 에이전트 프롬프트에 있다:
  - 다른 팀 일감은 취소 금지 → 자기 매니저에게 재배정
  - 에스컬레이션: **결정 → 아래로 위임 → 위로 에스컬레이션**
  - "택배원(courier) 패턴": 옆 팀에 부탁할 때는 *자기완결형 새 일감*을 만든다
  - 검토 일감: 자기 검토 일감에 평결을 남기고 done 처리
  - 직속 부모에게 보고 댓글은 신뢰도로 제어(표준 ON, `low_trust_review` OFF)

**Orbit 대응.** ORB-12(에이전트 위임)의 설계 입력.
- 부모-자식과 blocker 를 분리하는 모델은 SI/SM 에 잘 맞는다: "고객 요청(부모) → 분석·수정·검증(자식)", "배포 일감은 승인 일감이 끝나야 함(blocker)".
- `request_depth` 상한은 **위임 폭주(에이전트가 에이전트를 무한히 만드는 것) 방지 장치**로 그대로 쓸 만하다. Paperclip 은 상한을 1024로 크게 잡았는데 Orbit 은 훨씬 작게(예: 8) 잡는다 (제안).
- `issue_children_completed` 같은 "자식이 다 끝났으니 부모 확인" 신호는 담당 에이전트 대장(하트비트)에서 소비한다. 하트비트 레인과 접점이므로 거기서 정할 것.

**판정: adapt.** 레벨 트리거 + 멱등 키 깨우기, 부모/자식·blocker 분리, `request_depth` 상한, 멈춤 중계는 채택. 택배원 패턴은 프롬프트 수준이라 Orbit 스킬 문구로만 옮긴다.

**함정.**
- 깨우기 사유가 `issue_blockers_resolved`, `issue_children_completed`, 멘션, 배정, 승인 승인(`approval_approved`), 복구 … 로 계속 늘어난다. 하나하나가 "조용히 멈춘 일감"을 막으려고 추가된 반응형 패치로 보인다 ([추론]). Orbit 은 처음부터 "무엇이 에이전트를 깨우는가"를 *표 하나*(이벤트 → 수신자 → 멱등 키)로 고정하는 편이 낫다.
- 직속 부모 보고 댓글은 프롬프트 주입 통로가 된다 (아래 F14).

---

### F6. 일감 상태 전이: 스펙과 코드의 차이

**쉬운 말.** 문서에는 "이 상태에서 이 상태로만 갈 수 있다"는 표가 있는데, 코드는 "그 상태 이름이 존재하는가"만 본다. 대신 몇 가지 핵심 상황에만 가드를 둔다.

**관찰.**
- `server/src/services/issues.ts:312` `assertTransition(from, to)` 는 **대상 상태가 알려진 값인지만** 검사한다 (사용처 `:10949`). SPEC §8.2 전이표는 강제되지 않는다.
- 실제 가드:
  - `in_progress` 는 담당자 필요 (422)
  - `in_progress` 는 풀리지 않은 blocker 가 없어야 함
  - `blocked` 는 **도달 가능한 대기 경로**(blocker / 대기 중 interaction / `unblockDescriptor`)가 있어야 함 (`server/src/services/routable-blocked.ts`, 롤아웃 시각으로 게이트). 담당 에이전트에게 `issue_unblock_requested` 깨우기를 보낸다.
  - `in_review` 는 실제 검토 경로가 없으면 `invalid_issue_disposition` 으로 거절
  - 부수효과: `startedAt` / `completedAt` / `cancelledAt` 기록
- "코멘트 필수 백스톱": `issueCommentStatus` = satisfied / retry_queued / retry_exhausted (재시도 깨우기 1회).

**Orbit 대응.** 허용 전이를 **표로 두고 표에 없으면 HOLD**(fail-closed). 이것이 Paperclip 과의 가장 큰 차이가 된다. 표 예시(제안): `backlog→todo→in_progress→in_review→done`, `in_progress→blocked→in_progress`, 어디서든 `→cancelled`(권한 필요), `done→*` 금지(재개는 새 일감).
`blocked` 가 "도달 가능한 대기 경로를 가져야 한다"는 가드는 훌륭하다 — **"막힘"이라는 말로 일감을 방치하는 것을 막는다.** 그대로 채택.

**판정: adapt** (전이표 강제 + blocked 도달 가능성 가드 채택).

**함정.** 스펙이 강제되지 않으면 UI/에이전트가 이상한 전이를 하고 나중에 "왜 done→in_progress 가 되었나"를 설명할 수 없다. 롤아웃 시각으로 게이트된 가드(`routable-blocked`)는 *과거 행과 새 행이 다른 규칙*을 갖게 하므로 데이터 해석이 어려워진다.

---

### F7. 실행 정책: 검토·승인 단계 (executor ≠ reviewer)

**쉬운 말.** 일을 한 에이전트가 "끝!"이라고 해도 바로 done 이 되지 않고, 정해 둔 검토자(에이전트나 사람)에게 넘어간다. 검토자가 "변경 요청"을 3번 연속 하면 사람(책임 사용자)에게 올라간다.

**메커니즘** (`server/src/services/issue-execution-policy.ts`, `docs/guides/execution-policy.md`):
- `execution_policy.stages[]`: 종류 review / approval, 참가자(agent | user).
- 실행자가 "done" → 이슈가 `in_review` 가 되고 **첫 번째 적격 참가자**에게 배정(복귀 담당자는 제외).
- 승인 = 같은 PATCH 에서 `status=done` + 코멘트. 변경 요청 = done 이 아닌 상태 + 코멘트 → 복귀 담당자에게 돌아감.
- **현재 참가자만 진행 가능** (아니면 422).
- `DEFAULT_MAX_REVIEW_ROUNDS = 3` (`:69`): 에이전트의 changes-requested 가 연속 3번이면 책임 사용자에게 에스컬레이션하고 고정(sticky hold). 사람의 결정이 카운터를 리셋.
- 결정은 `issue_execution_decisions` 에 남음.

**Orbit 대응.** ORB-13(AI 리뷰)와 ORB-6(결정 카드)이 이미 있다. 여기서 가져올 것:
- "실행자 ≠ 검토자" 규칙을 *코드로* 강제 (같은 에이전트가 자기 결과를 승인하지 못함).
- **검토 라운드 상한 → 사람 에스컬레이션**: AI 끼리 무한 핑퐁을 끊는다.
- 단, Orbit 의 AI 리뷰는 "지적 없음 ≠ 승인"이다. Paperclip 에서는 검토자 에이전트의 "승인"이 *done 전이를 일으킨다*. Orbit 에서는 에이전트 승인으로 done 이 되지 않고 **사람의 카드 답(접수→적용)**만 done 을 일으킨다. 에이전트 승인은 카드에 "AI 검토 의견"으로 붙는 근거일 뿐이다.

**판정: adapt.** 라운드 상한·에스컬레이션·현재 참가자만 진행·결정 로그는 채택, "에이전트 승인으로 done" 은 채택하지 않음 (receipt ≠ apply 위반).

**함정.** 에이전트 승인으로 완료되는 구조는 *검토 에이전트가 프롬프트 주입에 넘어가면* 곧 완료로 이어진다. 상한 3은 임의값이다 — 근거 자료는 못 찾았다 ([미확인]).

---

### F8. 승인(approvals)과 "승인이 필요한 행동" 목록

**쉬운 말.** 에이전트가 하고 싶은 일이 민감하면 "승인 요청"을 올리고, 보드(사람)가 승인/거절/수정요청 중 하나를 고른다. 같은 답을 두 번 눌러도 한 번만 반영된다.

**승인 상태기계** (`server/src/lib/approval-records.ts`, `server/src/services/approvals.ts`):

| 현재 | 가능한 다음 | 누가 |
|---|---|---|
| pending | approved / rejected / revision_requested / cancelled | approve·reject·request-revision 은 **보드 전용**(`assertBoard`) |
| revision_requested | approved / rejected / (재제출 → pending) | 재제출은 **요청한 에이전트만** |
| approved·rejected·cancelled | 없음 | 종료 상태 |

- 결정 가능한(resolvable) 상태 = `pending | revision_requested`.
- `resolveApproval` 은 **조건부 UPDATE** 이고 멱등 재생: 같은 목표 상태면 `applied: false` 로 돌려주고, 다른 상태면 422.
- 승인되면 요청한 에이전트를 `approval_approved` 사유로 깨우며 `PAPERCLIP_APPROVAL_ID` / `STATUS` / `LINKED_ISSUE_IDS` 를 전달한다 (깨우기 실패도 `approval.requester_wakeup_failed` 로 감사).
- 상태만 복구하는 복구 런은 승인을 만들거나 수정할 수 없다.

**승인이 필요한 행동 (관찰 목록).**

| 유형 | 언제 | 코드 강제 여부 |
|---|---|---|
| `hire_agent` | `company.requireBoardApprovalForNewAgents` 가 true 일 때만 (**기본 false**). 이때 `/agent-hires` 가 에이전트를 `pending_approval` + 승인 + 일감 링크로 생성하고 직접 `POST /agents` 는 409. 런 단위 멱등(`hireFingerprint` + `agent.hire_created` 조회, `withHireRunLock`). 대기 에이전트의 설정은 동결(`pending_approval_agent_config_frozen`), API 키 발급 불가. 승인 → `approveHire`(트랜잭션) → preparing, 거절 → rejected | **코드가 강제 (옵션 켰을 때)** |
| `approve_ceo_strategy` | "CEO 가 전략 승인 전에는 일을 시작할 수 없다"(SPEC §12.2) | **[관찰] 문서·상수·UI 라벨·CLI 에만 있고 서버 강제가 없다 (문서 전용 게이트)** |
| `budget_override_required` | 예산 hard 임계치 사건이 열릴 때 자동 생성 (F11) | 코드가 강제 |
| `request_board_approval` | 에이전트가 `POST /approvals` 로 요청(`issueIds` 로 일감 연결), 또는 **도구 게이트웨이**(`server/src/services/tool-gateway.ts` ≈ 2479)가 고위험 도구 호출을 자동 요청(`argumentsHash`, 검토된 인자 그대로 *정확히 한 번* 실행). 옆에 `resolverPolicy: human_only` 인 `request_confirmation` interaction 이 같이 생김 | 코드가 강제 (도구 게이트웨이) |
| 기타 보드 전용 | 에이전트 pause·terminate, 키 관리, 강제 해제(`adminForceRelease`), 참여 요청 승인(`joins:approve`) | 코드가 강제 |

**보드(사람)의 권한** (SPEC §1 + 라우트): 제한 없음 / 예산 설정 / 에이전트·작업 항목 정지·재개 / 모든 것을 덮어쓰기 / UI 에 실시간 제어면. **정지된 일감이나 상위 일감이 있으면 새 보드 메시지는 재개될 때까지 막힌다.** [관찰] SPEC 은 보드를 "사람 한 명"으로 가정하지만 코드는 멤버십 4역할(owner·admin·operator·viewer)을 가진다 — 스펙 < 코드.

**Orbit 대응.** ORB-6 카드의 `issue → answer → apply` 가 이미 같은 상태기계다. 가져올 것:
- **조건부 UPDATE + 멱등 재생**, 종료 상태 불변, **재제출은 요청자만**.
- **승인 유형별 "문서 전용인지 코드 강제인지"를 처음부터 코드로**: Orbit 은 승인이 필요한 행동 목록을 *표(정책)로 두고* 목록에 없는 민감 행동은 HOLD.
- Orbit 의 승인 필요 행동 초안(SI/SM 시나리오, 제안): 새 에이전트 채용/활성화, 정책 변경, 예산 상한 초과 사용, 체크아웃 강제 해제, 외부로 나가는 쓰기(배포·메신저 전송), 스킬 활성화, 고객 데이터가 있는 repo 의 에이전트 권한 확대.

**판정: adopt** (승인 상태기계, 멱등 재생, 요청자만 재제출) / **adapt** (승인 대상 목록은 Orbit 용으로 새로 정의).

**함정.**
- 기본값이 `requireBoardApprovalForNewAgents=false` 라 "보수적 기본값" 원칙과 모순. Orbit 은 기본 켜짐(HOLD).
- 도구 게이트웨이의 "검토된 인자로 정확히 한 번 실행"은 **TOCTOU(검사 시점과 사용 시점 사이 변경) 방지**의 좋은 사례다 — 승인 때 `argumentsHash` 를 저장하고 실행 때 같은 해시인지 확인한다. Orbit 카드의 "tree 해시 고정"과 같은 철학이므로 이름을 맞춰 두면 좋다.

---

### F9. 서명된 결정 카드 (decisions) — ORB-6 과 가장 가까운 부분

**쉬운 말.** 에이전트가 "이 중에서 고르세요"라는 카드를 만든다. 선택지마다 "고르면 이런 일이 실제로 일어난다"가 *종류가 정해진 효과*로 적혀 있다. 카드는 만들 때 서명을 받고, 대상 일감의 상태를 찍어 둔다(스냅샷). 사람이 고르는 순간 서명을 확인하고, 대상이 그 사이에 바뀌었으면 그 효과는 건너뛴다.

**데이터 모델.**
- `decisions`: `options[]`(각각 typed effects), `inputs`, `status`(open·decided·expired·cancelled), `execution_status`(running·succeeded·partial·failed), `signed_spec`, `target_snapshots`, `expires_at`, `idempotency_key`, `continuation_policy`
- `decision_target_issues`: 카드 ↔ 대상 일감
- `decision_effect_executions`: 효과 선점 기록. **유니크 `(decision_id, effect_index)`**
- 효과 종류: `comment_on_issue`, `update_issue_status`, `assign_issue`, `resolve_blocker`, `create_issue`, `cancel_issue_tree`
- `target_snapshots`: 대상별 상태·담당자·`updatedAt` (cancel_tree 는 하위 후손 id 목록도)

**메커니즘.**
- **발급**: 기본 TTL 7일, 최대 30일. 에이전트당 열린 카드 상한 **50** (`PAPERCLIP_DECISIONS_OPEN_CAP`, `server/src/services/decisions.ts:214`). 멱등 키는 advisory lock 아래서 확인하고 **같은 키에 다른 내용이면 409**.
- **서명**: `decision-spec-v1` (`server/src/services/decision-signing.ts:6`). 정규 JSON `{decisionId, options, targetSnapshots}` 에 HMAC-SHA256. 키는 환경변수 `PAPERCLIP_DECISION_SIGNING_SECRET`(32자 이상) 또는 자동 생성 파일 `decision-signing.key`(디렉터리 0700, 파일 0600, 하드링크로 원자적 게시).
- **결정 `decide()`**:
  1. 서명 검증
  2. 같은 사용자의 재요청은 멱등 재생
  3. 만료/이미 결정됨이면 409 `decision_expired` / `decision_already_resolved`
  4. 조건부 UPDATE 로 `open → decided, executionStatus = running` 선점
  5. `runEffects`: 효과마다 `decision_effect_executions` 를 `(decision_id, effect_index)` 유니크로 선점(advisory lock `decision-effect:{id}:{index}`), 상태 executed / failed / skipped, 각각 감사(`decision.effect_*`)
- **권한 = 결정한 사용자 ∩ 카드를 만든 에이전트** (`:458-459` `deny_decision_intersection`). 만든 에이전트는 런의 책임 사용자를 대신해 `agent_jwt` 로 행동하므로, 둘 다 허용해야 효과가 실행된다.
- **엄격한 최신성**: `staleness: "strict"` 이면 대상의 `updatedAt` 이 다르면 효과를 `target_changed` 로 건너뜀 (cancel_tree 는 후손 집합이 바뀌었는지도 본다).
- 전체 `executionStatus` = succeeded / partial / failed.
- **이어가기(continuation)**: `wake_origin_agent` 로 카드를 만든 에이전트를 다시 깨운다. 최소 한 번(at-least-once) 전달 (`metadata.continuationPending`).
- **청소 `sweepExpired`**: `running` 인 채 멈춘 결정을 60초 유예 후 재개, 대기 중인 이어가기 전달, TTL·`target_gone`·`target_completed` 로 만료. 정지 제안은 해시 달린 서명 매니페스트. 통계는 `ruleKey` 별 proposed/accepted/rejected/expired 집계.

**ORB-6 과의 비교.**

| 항목 | Paperclip decisions | Orbit ORB-6 (현재) | 판단 |
|---|---|---|---|
| 접수와 적용 | 결정 즉시 효과 실행 (decide = apply) | **접수 ≠ 적용**, 적용 직전 최신성 재확인 | Orbit 이 더 엄격 — 유지 |
| 최신성 기준 | 대상별 `updatedAt` 스냅샷 | git tree·정책 변경 | Orbit 은 객체 해시라 위조·시계 오차에 강함 — 유지 |
| 카드 변조 방지 | HMAC 서명 | 카드 파일(뷰 버전) 배타 생성 | **서명 추가 검토** (아래) |
| 효과 중복 실행 방지 | 효과별 유니크 선점 | 적용 단계 단일 | 효과가 여럿이 되면 필요 |
| 권한 | 사용자 ∩ 에이전트 | 사람이 터미널에서 직접 | 위임(ORB-12) 후 필요 |
| 만료 | TTL + 대상 사라짐/완료 | tree·정책 바뀌면 만료 | TTL 추가 검토 |
| 열린 카드 상한 | 에이전트당 50 | 없음 | **카드 폭주(알림 피로) 방지 — 채택** |

**Orbit 대응.**
- 서명: 로컬 키 파일(0600) + HMAC-SHA256, Node 내장 `node:crypto` 만으로 가능 → 런타임 의존성 0 유지. 카드 파일을 *손으로 고쳐 승인 범위를 넓히는* 공격을 잡는다. (ORB-6 의 "손상된 카드 파일 처리"와 보완 관계.)
- 효과 선점 테이블: ORB-12 에서 카드 한 장이 여러 효과(코멘트+상태변경+배정)를 가질 때 필요.
- `sweepExpired`: Orbit 은 하트비트(다른 레인)가 주기적으로 `running` 이 멈춘 카드를 되살리는 일을 맡는다.

**판정: adapt.** 서명·유니크 효과 선점·열린 카드 상한·사용자∩에이전트 교집합·`running` 청소는 채택. decide = apply 구조와 `updatedAt` 스냅샷은 채택하지 않음.

**함정.**
- 서명 키가 환경변수/파일이므로 키가 새면 모든 카드가 위조 가능. Orbit 은 키를 에이전트 자식 프로세스에 넘기지 않는다 (CLAUDE.md 규칙: 토큰류를 자식에게 넘기지 않음).
- 이어가기를 *최소 한 번* 전달로 두면 에이전트 쪽이 중복을 견뎌야 한다. 멱등 키를 이어가기 메시지에도 달아야 한다.
- `staleness` 를 `strict` 로 안 두면(기본이 무엇인지는 확인하지 못함 — [미확인]) 대상이 바뀐 뒤에도 효과가 적용될 수 있다. Orbit 은 `strict` 만 둔다.

---

### F10. 일감 스레드 interaction (가벼운 확인) 과 resolver 정책

**쉬운 말.** 카드보다 가벼운 질문이다. "이 일감들을 만들어도 될까요?", "이 체크박스 확인해 주세요" 같은 것. 누가 답할 수 있는지(resolver 정책)를 정한다.

**메커니즘.**
- 종류: `suggest_tasks`, `ask_user_questions`, `request_confirmation`, `request_checkbox_confirmation`, `request_item_verdicts`
- resolver 정책: 기본 `anyone`, 선택 `not_creator`, `human_only`. 회사 단위 상한은 *좁히기만* 가능 (`companies.interaction_resolver_governance`).
- 대상이 묶인(target-bound) interaction 은 새 문서 리비전이 올라오면 `stale_target`, 사용자 댓글이 달리면 `superseded_by_comment` 로 만료.
- **받아들여도 "응답 기록"만 남고, 하위 효과는 각자 자기 권한 검사를 다시 거친다.** "거버넌스 대상 행동을 열린 interaction 으로 위장해도 아무 권한도 얻지 못한다"는 원칙.

**Orbit 대응.** `human_only` 를 Orbit 의 기본값으로 쓰고(에이전트가 에이전트의 질문에 답하지 못함), `anyone` 은 아예 없애도 된다. "응답 기록 ≠ 효과 적용"은 receipt ≠ apply 와 동형 — 이미 같은 철학이다.

**판정: adapt** (resolver 정책 개념만 채택, 5종 interaction UI 는 Orbit 에 맞게 줄임).

**함정.** 기본값이 `anyone` 이면 에이전트가 다른 에이전트의 요청에 스스로 답해 "사람이 확인한 척"할 수 있다 — 그래서 `human_only` 가 opt-in 으로 존재한다. fail-closed 는 기본이 `human_only` 여야 한다.

---

### F11. 예산 hard stop → 사건(incident) → 재승인 (교차 레인 요약)

> 예산·비용은 다른 레인의 주제다. 여기서는 *승인 거버넌스* 접점만 적는다.

**메커니즘.**
- `server/src/services/budgets.ts` `createIncidentIfNeeded`: hard 임계치가 열리면 사건 + `budget_override_required` 승인을 자동 생성. soft 임계치는 승인 없는 사건만.
- `budget_incidents` 는 **(정책, 기간 시작, 임계 종류) 당 열린 사건 1개** 유니크.
- 해결: `raise_budget_and_resume`(정책/회사/에이전트 예산을 올리고 `resumeScopeFromBudget`, 승인을 approved 로) 또는 dismiss(승인 rejected).
- 에이전트 범위는 라이프사이클로 일시정지, 프로젝트/회사 범위는 `pauseReason: "budget"`.
- `policyBlocks` = 금액 도달 / 대기 중 런 / 가격 미확인 이벤트(정책이 allow 가 아닐 때).
- `enforcementVersion` / `enforcementDeliveredVersion` 으로 *취소 전달*을 최소 한 번 보장.

**Orbit 대응.** 월간 UTC 달력 창은 SI/SM 월간 보고서와 맞는다. 예산 소진 시 "카드 한 장(예산 상향 승인/중단 유지)"으로 사람에게 오는 구조는 Orbit 이 원하는 모양 그대로다. 상세는 예산 레인에서.

**판정: adapt.**

**함정.** 가격 미확인 이벤트를 허용 정책에서만 통과시키는 `unpriced events when policy ≠ allow` 는 fail-closed 방향이라 좋다.

---

### F12. 감사 로그 (audit) — 형식과 약점

**기록 형식.** 모든 변경이 `logActivity(db, {...}, postCommitPublications?)` 를 부른다 (`server/src/services/activity-log.ts`).

```
{ companyId, actorType: agent|user|system|plugin, actorId, action, entityType, entityId,
  agentId?, runId?, agentApiKeyId?, issueId?, details?, responsibleUserIdOverride? }
```
저장 행: `activity_log` (1.2절). 저장 전 처리:
- 책임 사용자(`responsible_user_id`) 해석 순서: **명시 override > 사용자 행위자 > 런의 `responsibleUserId` > 일감 책임자/생성자 > API 키의 책임 사용자 > 회사 기본**.
- `details` 는 `sanitizeRecord`(`redaction.ts`: 비밀 키 정규식, JWT 탐지, 명령어 가리기)와 현재 사용자 가림을 거친다.
- 삽입 뒤 라이브 이벤트 `activity.logged` 발행, 일부 액션은 플러그인 이벤트로 매핑(approval.decided, budget.incident.opened …). 발행은 커밋 이후로 미룰 수 있다.
- `issue.updated` 영수증은 `changes: {field:{from,to}}` (`server/src/services/issue-change-receipt.ts` `buildIssueChanges`, 긴 글은 200자로 자름), `_previous`, `authorizationReason`, `reviewInteractionId`, `source` 등을 담는다.

**관찰한 액션 이름.** `issue.checked_out`, `issue.released`, `issue.admin_force_release`, `issue.cross_issue_influence_observed` / `_cap_rejected`, `approval.created/approved/rejected/revision_requested/resubmitted/comment_added`, `approval.requester_wakeup_queued/_failed`, `agent.hire_created`, `goal.created/updated/deleted`, `decision.created/decided/dismissed/cancelled/expired/effect_*`, `budget.soft_threshold_crossed`, `budget.incident_resolved`.

**약점 (관찰).**
1. 해시 체인·서명이 **없다** — 행을 수정해도 알 수 없다.
2. `deleteAgentDependencies`(`server/src/services/agent-deletion.ts`)가 에이전트의 `activity_log` 행·댓글·런·실행 결정을 **하드 삭제**한다. 회사 삭제는 전부 지운다.
3. 감사 쓰기가 변경과 *항상 같은 트랜잭션*은 아니다 — 라우트에서 서비스 호출 *뒤에* `logActivity` 를 부르는 경우가 있고, 명시적 트랜잭션을 넘기는 곳(결정·스킬)만 원자적.

**Orbit 대응 (제안).**
- 감사 행을 SQLite 한 테이블에 두고 `BEFORE UPDATE` / `BEFORE DELETE` 트리거로 `RAISE(ABORT)` → 앱 코드로도 못 고치게.
- `entry_hash = sha256(prev_hash || canonical_json(row))` 해시 체인. 체인 머리(head hash)를 git 객체/태그나 영수증에 주기적으로 고정하면 *git 중심 증거*와 맞물린다.
- 변경과 감사를 **같은 트랜잭션**에 넣는다.
- 에이전트를 삭제하지 않고 `terminated` 로 남긴다.
- `details` 비밀 가리기는 ORB-3 의 `secrets.ts` 를 재사용.
- Orbit 영수증(`check`/`review`)은 이미 사실상 감사 레코드다. 이 둘을 *같은 체인*에 올릴지는 열린 질문.

**판정: adapt** (필드 설계·책임 사용자 해석 순서·변경 diff 형식 채택, 약점 3가지는 반대로 설계).

**함정.** 위 약점 3가지 자체가 함정. 추가로 `details` 가 jsonb 자유 형식이라 액션마다 모양이 달라져 질의가 어렵다 ([추론]) — Orbit 은 액션별 스키마 표를 둔다.

---

### F13. 주의 피드 (attention) — 사람에게 오는 단일 큐

**쉬운 말.** 사람이 봐야 할 것들을 *한 줄로 세워서* 한 화면에 보여 준다. 승인, 결정 카드, 참여 요청, 복구 작업, 막힌 일감, 검토 요청, 실패한 런, 예산 경고, 에이전트 오류 등 **11종류**.

**메커니즘** (`server/src/services/attention.ts`):
- source kind 11종: approval, decision, issue_thread_interaction, join_request, recovery_action, productivity_review, blocker_attention, review, failed_run, budget_alert, agent_error_alert.
- 정렬: **심각도 우선, 그다음 소스 순위** (failed_run 이 맨 위, join_request 가 맨 아래).
- 결정 선반 보존 30일(기본), 90일 청소, Keep 플래그, 큐·분류(triage) 테이블 (`decision-queues.ts`, `decision-retention.ts`).
- 관련: `attention-exhausted-runs.ts`(재시도 소진한 런), `stalled-review-decisions.ts`(멈춘 검토).

**Orbit 대응.** Orbit 의 존재 이유 — "확인된 범위와 빈틈이 붙은 결정만 사람에게 오게 한다" — 가 곧 이 큐다. ORB-14(localhost 웹)의 첫 화면으로 그대로 쓴다. 차이점: Paperclip 은 11종을 *모두* 올리지만 Orbit 은 **범위·빈틈이 붙은 것만** 올린다 (소스 종류를 줄이고 "알림 피로"를 의도적으로 낮춘다). SI/SM 에서는 SLA 임박·초과를 심각도 가중치로.

**판정: adopt** (단일 큐, 심각도→소스순 정렬, 보존 기간). 단 종류는 Orbit 용으로 축소.

**함정.** 종류가 11개로 늘어난 것은 "새 실패 유형마다 새 알림"이 쌓인 결과로 보인다 ([추론]). 알림 총량 상한이나 묶기(digest) 규칙이 필요하다.

---

### F14. 프롬프트 주입 방어: 영향 범위 제한, 저신뢰 프리셋

**쉬운 말.** 에이전트는 외부 텍스트(댓글, 이슈 본문)를 읽다가 속을 수 있다. 그래서 *속아도 피해가 번지지 않게* 한 런이 다른 일감에 영향을 줄 수 있는 횟수를 제한하고, 믿음이 낮은 에이전트는 가둔다.

**메커니즘.**
- **교차 일감 영향 상한** (`server/src/services/cross-issue-influence-limit.ts`): `CROSS_ISSUE_INFLUENCE_LIMIT = 20` (`:8`). 한 런이 *자기 일감이 아닌* 일감에 하는 코멘트·갱신·interaction 해소는 합계 최대 20회. 2026-08-11 부터 강제(`:9` `CROSS_ISSUE_INFLUENCE_ENFORCE_AT`), 그 전에는 로그만. 런 행을 `FOR UPDATE` 로 잠그고 시도마다 `issue.cross_issue_influence_observed` / `_cap_rejected` 감사.
- **low-trust 프리셋** `low_trust_review`: 샌드박스 환경, 격리 작업공간, 경계 범위, 부모 댓글 금지, 권한 설정 금지. `protectedAgent.blockAssignment` 는 강한 차단.
- `source_trust` (댓글 칸), `deny_low_trust_boundary` (권한 이유 코드).
- 스킬 정책(`GET/PUT/DELETE /skill-policy`): 기본은 열림, 제한은 opt-in. 순서 규칙·우선순위·기본 효과, `expectedRevision` 불일치 시 409. 플랫폼 불변식은 덮을 수 없다.

**Orbit 대응.** 이미 ORB-13 이 "에이전트에게 저장소·토큰을 주지 않는다"로 가장 강한 방어를 한다. 추가로 가져올 것은 **한 런이 쓸 수 있는 부수효과 총량 상한**이다 — Orbit 에서는 "한 런이 만들 수 있는 카드·일감·코멘트의 개수"로 번역. 저렴하고 효과적인 안전망.

**판정: adapt** (런당 부수효과 상한, 상한 거절도 감사로 남김). 로그만 남기는 시행 전 기간은 Orbit 에선 두지 않는다 (fail-closed).

**함정.** 20이라는 값의 근거는 못 찾았다 ([미확인]). 상한을 넘으면 거절만 하고 사람에게 올리는 경로가 없다면 에이전트가 조용히 멈춘다 — Orbit 은 상한 초과 시 HOLD 카드를 올려야 한다.

---

### F15. 복구와 워치독: "자동 재배정하지 않고 드러낸다"

**쉬운 말.** 일감이 멈추면 Paperclip 은 *다른 에이전트에게 몰래 넘기지 않는다.* 복구 작업을 만들어 담당을 명시하고, 정해진 횟수만 시도한 뒤 사람에게 올린다.

**메커니즘.**
- `issue_recovery_actions`: 원본당 활성 1개 유니크. 원인·지문(fingerprint)·증거·`next_action`·`attempt_count`/`max_attempts`·`timeout_at`·`return_owner`. `routingPolicy: board_escalation_no_takeover_v1` (보드 에스컬레이션, 인수 금지).
- 워치독(`doc/SPEC-implementation.md` §9.9): 하위 트리 범위 에이전트. 한 번에 **최대 3개 변경**, 멈춤 지문에 대해 검증, **전부 되거나 전부 안 됨**. 지문 계보당 N회 시도 후 사람에게 에스컬레이션. 명시적 금지 목록: 승인·예산·런 취소·강제 해제 불가.
- 하위 트리 홀드(`issue_tree_holds`): pause·resume·cancel·restore 모드, 해제 정책 manual / after_active_runs_finish.
- 처리 보정: 처분 복구(disposition repair) 5회 + 지터 [추론: 상세 파일은 이 레인에서 읽지 않음].

**Orbit 대응.** 담당 에이전트 대장(하트비트 레인)과 맞물린다.
- "멈춤 지문 + 횟수 + 타임아웃 + 사람 에스컬레이션"은 그대로 쓸 만하다.
- **워치독을 별도 에이전트로 두는 것은 Orbit 초기엔 과하다.** 하트비트 틱이 같은 검사를 하고, 결과는 카드로 올린다.
- 워치독의 금지 목록(승인·예산·강제 해제 불가)은 *자동 복구 주체가 거버넌스 행동을 못 한다*는 좋은 규칙 — 채택.

**판정: adapt** (surface-not-reassign 원칙·지문·횟수 상한·금지 목록 채택, 워치독 에이전트 자체는 보류).

**함정.** 복구 장치가 계속 늘어난다 — 활성 복구 유니크 인덱스, 워치독 인덱스, 처분 복구, 모니터 … 모두 "멈춤"이라는 한 문제의 변형이다. 처음에 **멈춤 상태를 하나의 모델**(원인 코드 + 지문 + 시도 횟수 + 다음 행동)로 통일해 두면 늘어나지 않는다.

---

### F16. 에이전트 신원과 비밀

**메커니즘.**
- 에이전트마다 Ed25519 키쌍(`agent_identity_keys`): SPKI/PKCS#8 PEM, `keyId = "sha256:" + base64url(SPKI DER 의 sha256)`. 개인키는 `local_encrypted` 제공자로 암호화 저장(마스터 키 파일 0600, 원자적 게시).
- 관리되는 프로세스에는 환경변수 `PAPERCLIP_AGENT_KEY_ID` / `_PUBLIC_KEY` / `_PRIVATE_KEY` 로 전달(로그에서 가림). **베어러 토큰 인증은 바뀌지 않는다** — 런타임이 키를 *신뢰*받는다.
- 에이전트 API 키는 해시만 저장. 런 범위 단기 JWT 가 `PAPERCLIP_API_KEY`. 에이전트는 process 어댑터나 호스트 명령 설정을 못 정한다(보드 전용). Codex 셸은 `KEY/SECRET/TOKEN` 환경변수 제외를 유지하되 신원 변수와 `PAPERCLIP_API_KEY` 는 예외.

**Orbit 대응.** **Orbit 원칙과 정면 충돌.** Orbit 은 "토큰류 환경변수를 자식 프로세스에 넘기지 않고, 에이전트 출력은 데이터이며 러너가 검증해 적용한다." Paperclip 의 "에이전트가 자기 토큰으로 서버 API 호출" 모델은 가져오지 않는다. 가져올 수 있는 것은 "런 단위로 범위가 좁은 임시 자격"이라는 아이디어뿐이고, Orbit 에서는 **러너가 대신 호출하는 브로커(broker)** 형태로 바꿔야 한다. (`server/src/services/runner-goal-control-broker.ts` 같은 브로커 파일이 Paperclip 에도 있으나 이 레인에서 내용은 읽지 않았다 — [미확인].)

**판정: skip.**

**함정.** 개인키를 자식에게 환경변수로 주면 그 프로세스(와 그 자식)가 키를 유출할 수 있다. 서명이 필요한 곳(결정 서명)은 *서버 측 HMAC* 로 충분하다.

---

### F17. 이식 가능한 회사 패키지 (companies-spec)

**메커니즘** (`docs/companies/companies-spec.md`): 마크다운 패키지 — `COMPANY.md`, `TEAM.md`, `AGENTS.md`, `PROJECT.md`, `TASK.md`, `SKILL.md` + `.paperclip.yaml` 사이드카. 슬러그 기반 식별, **비밀 값·로컬 경로는 내보내지 않음**, 가져오면 하트비트 타이머를 강제로 끈다. [미확인] 구현 코드(importer/exporter)는 이 레인에서 읽지 않았다.

**Orbit 대응.** SI/SM 팀이 새 고객사를 붙일 때 "프로젝트 템플릿"(담당 에이전트, 정책, SLA 표, 보고서 양식)을 가져오는 용도. "가져오면 타이머 꺼짐"은 *활성화는 사람이 켠다*는 원칙으로 좋다.

**판정: adapt** (후순위). 첫 구현 범위에는 넣지 않는다.

---

### F18. 에이전트 수명주기 상태기계와 정지 홀드

**메커니즘** (`doc/AGENT-LIFECYCLE.md`, `agents.lifecycle_*`): `pending_approval → preparing → verifying → ready ↔ pausing/paused/resuming`, `terminating → cleaning_up → terminated`, `rejected`. 일시정지 **홀드는 독립적**이라 manual·budget·company 세 홀드가 따로 걸리고, *모두 풀려야* 재개. 에이전트별 DB 임대(lease), 버전 번호(`lifecycle_version`), 주기 스캔은 **분당 최대 100개 에이전트**.

**Orbit 대응.** 담당 에이전트 대장의 상태기계로 사용. "독립 홀드 집합 + 모두 풀려야 재개"는 예산 소진 정지와 수동 정지가 서로 풀어 주지 못하게 하는 좋은 장치(예산 때문에 멈춘 에이전트를 사람이 실수로 수동 재개해도 예산 홀드가 남아 있으면 안 켜짐).

**판정: adopt** (독립 홀드 집합) / **adapt** (상태 수는 줄임: `pending_approval → ready ↔ paused → terminated`).

**함정.** 상태가 많을수록 전이 오류가 늘어난다. Paperclip 도 버전 번호와 임대를 붙여 겨우 막는다.

---

## 4. 주요 표 모음

### 4.1 보드(사람) 권한 — 코드 vs 문서

| 권한 | 근거 | 수준 |
|---|---|---|
| 승인 approve / reject / request-revision | `assertBoard` (`server/src/routes/approvals.ts` 계열) | 코드 강제 |
| 에이전트 pause / terminate, 키 관리 | `assertBoard` | 코드 강제 |
| 체크아웃 강제 해제 | `adminForceRelease` (`server/src/services/issues.ts:12192`) | 코드 강제 |
| 예산 설정·사건 해소 | `budgets.ts` | 코드 강제 |
| "모든 것을 덮어쓴다" | SPEC §1 | 문서 서술. 실제로는 `deny_*` 이유 코드와 viewer 읽기 전용 등 제약이 있음 |
| 보드는 사람 한 명 | SPEC-implementation | 코드는 4역할 멤버십 — 스펙보다 넓음 |

### 4.2 스펙 vs 코드 괴리 (Orbit 이 같은 길을 가지 않기 위해)

| # | 스펙/문서 주장 | 코드 상태 | 증거 |
|---|---|---|---|
| 1 | 일감 상태 전이표 (SPEC §8.2) | 대상 상태가 존재하는지만 검사 | `server/src/services/issues.ts:312` |
| 2 | CEO 전략 승인 전에는 작업 금지 (SPEC §12.2) | 상수·UI·CLI·문서에만 있음. 서버 강제 없음 | grep 결과(`approve_ceo_strategy`) |
| 3 | 모든 일감이 회사 목표까지 추적됨 | `goal_id` nullable, 폴백으로 대충 채움 | `server/src/services/issue-goal-fallback.ts` |
| 4 | "보수적 기본값" | `requireBoardApprovalForNewAgents` 기본 false | `packages/db/src/schema/companies.ts` |
| 5 | 목표 계층 | 라우트에 권한·순환 검사 없음, 하드 삭제 | `server/src/routes/goals.ts` |
| 6 | 보드 = 한 명 | 4역할 멤버십 | `server/src/services/company-member-roles.ts` |
| 7 | Linear 식 모델 (팀·마일스톤·이니셔티브) | 구현 없음 | `doc/TASKS.md` (지향 문서) |
| 8 | 목표 진척도 | 롤업 없음 (서버 쪽 grep) | — |

### 4.3 증거 신뢰도 한눈에

| 항목 | 수준 |
|---|---|
| 체크아웃 SQL 구조, 상태 코드 | 관찰 (코드) |
| 승인 상태기계 | 관찰 (코드) |
| 결정 서명·효과 선점 | 관찰 (코드) |
| 감사 약점(삭제·체인 없음) | 관찰 (코드) |
| 하트비트·스케줄러 상세 | **미확인** (다른 레인) |
| 프론트엔드의 목표 진척 계산 | **미확인** |
| 처분 복구 5회·지터 세부 | 추론 (파일을 이 레인에서 정독하지 않음) |
| 20/3/50/7일 같은 상수의 근거 | **미확인** (값만 확인) |

---

## 5. Orbit 반영 제안 (순서)

SI/SM 첫 시나리오 기준, 앞 단계가 뒤 단계의 전제가 되는 순서다.

1. **일감 저장소 뼈대(SQLite)**: `principals`(사람·에이전트, `reports_to`), `projects`(고객사, 담당 에이전트), `goals`, `tasks`(상태 CHECK, `parent_id`, `goal_link`, 체크아웃 임대), `task_relations`(blocks), `audit_log`(append-only + 해시 체인).
2. **체크아웃**: 조건부 UPDATE 한 줄 + `BEGIN IMMEDIATE`. 409 → HOLD. 임대 만료 기반 낡은 잠금.
3. **전이표 강제 + `blocked` 도달 가능성 가드**.
4. **승인/카드 확장**: ORB-6 에 서명(HMAC), 열린 카드 상한, TTL, 효과 유니크 선점, 사용자 ∩ 에이전트 교집합.
5. **권한 키 7개 + 범위**, 거절 이유 코드(HoldReason 과 통합).
6. **주의 큐**(ORB-14 첫 화면), 런당 부수효과 상한.
7. **복구 모델 통일**(원인·지문·횟수·다음 행동) — 하트비트 레인과 합의.
8. 회사 패키지(템플릿 가져오기)는 후순위.

### 5.1 체크아웃 DDL/SQL 스케치 (제안 — Paperclip 구조를 SQLite 로 옮긴 것)

```sql
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  parent_id TEXT,
  goal_id TEXT,
  goal_link TEXT NOT NULL DEFAULT 'none'
    CHECK (goal_link IN ('explicit','from_project','from_parent','none')),
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('backlog','todo','in_progress','in_review','blocked','done','cancelled')),
  assignee_kind TEXT CHECK (assignee_kind IN ('agent','user')),
  assignee_id TEXT,
  checkout_run_id TEXT,
  checkout_lease_until INTEGER,        -- epoch ms, 러너가 갱신
  base_commit TEXT, head_tree TEXT,    -- 체크아웃 시점의 확정 객체
  request_depth INTEGER NOT NULL DEFAULT 0 CHECK (request_depth BETWEEN 0 AND 8),
  status_version INTEGER NOT NULL DEFAULT 0
);

-- 체크아웃: changes==0 이면 아래 분기(자기 재요청 멱등 / 낡은 임대 / 충돌→HOLD)
UPDATE tasks
   SET status='in_progress', assignee_kind='agent', assignee_id=:agent,
       checkout_run_id=:run, checkout_lease_until=:now+:ttl,
       base_commit=:base, head_tree=:tree, status_version=status_version+1
 WHERE id=:id
   AND status IN ('todo','in_progress')
   AND (assignee_id IS NULL
        OR (assignee_id=:agent AND (checkout_run_id IS NULL OR checkout_run_id=:run)));
```

---

## 6. 열린 질문

1. **"목표 없음"을 HOLD 로 볼지 빈틈 표시로만 볼지** — 프로젝트 정책으로 선택하게 하는 안(제안)이 있으나 결정이 필요하다 (사용자 결정 사항).
2. 사람 주체를 owner/admin/operator/viewer 4단계로 둘지, 2단계(승인자·열람자)로 줄일지.
3. 감사 해시 체인을 node:sqlite 테이블에 둘지, JSONL + git 노트로 둘지. git 중심 증거와 맞물리려면 후자가 자연스럽지만 질의가 불편하다.
4. 결정 카드 `target_snapshots` 를 git 객체(tree sha)에 묶을 때, git 객체가 없는 SI/SM 일감(장애 접수·변경 요청)은 무엇으로 스냅샷할지 — 일감 `status_version` + 본문 해시가 후보.
5. 체크아웃 임대 만료 시간과 갱신 주체(러너 하트비트)를 어디서 소유할지 — 하트비트 레인 합의 필요.
6. [미확인] `issue_children_completed` 이후 부모 에이전트가 실제로 하는 일(프롬프트 수준) — 이 레인에서는 트리거 경로(`server/src/routes/issues.ts:15714`)까지만 확인.
7. [미확인] 하트비트·스케줄러 세부, 처분 복구(5회+지터) 정독, `runner-goal-control-broker.ts` 내용.
8. 승인 대상 행동 목록 최종안 (5장 8절 제안을 사용자와 확정).

---

## 7. 함정 모음 (Paperclip 이 겪었거나 구조적으로 안고 있는 것)

1. 스펙 ↔ 코드 괴리 (4.2 표 8건) — 전이표·CEO 게이트·목표 추적 불변식이 문서에만 있다.
2. 복잡도가 반응형으로 불어남 — 실행 모델이 생존성 계약·모니터·복구 작업·워치독·처분 복구 등을 "멈춘 상태"가 발견될 때마다 추가한 결과로 보인다.
3. 감사 행이 에이전트/회사 삭제와 함께 사라짐, 해시 체인 없음, 감사와 변경이 항상 한 트랜잭션은 아님.
4. 낡은 체크아웃/실행 잠금 인수 로직의 엣지 케이스(연속 재시도 요청, 양쪽 런 잠금 등).
5. 409 비재시도가 프롬프트 수준 규칙.
6. 매니저가 terminated 되면 하위 에이전트가 모두 호출 불가가 됨.
7. 프롬프트 주입 우려가 많은 기능을 낳음 — 저신뢰 시 부모 댓글 금지, 교차 일감 영향 상한, "거버넌스 행동을 열린 interaction 으로 위장해도 권한 없음".
8. 기본값이 열림(`requireBoardApprovalForNewAgents=false`, resolver `anyone`, 스킬 정책 열림) — Orbit 은 반대로 닫힘(HOLD).
9. 롤아웃 시각으로 게이트된 규칙(교차 일감 상한 2026-08-11, `routable-blocked`)이 과거 데이터와 새 데이터의 의미를 다르게 만든다.
10. 에이전트가 자기 토큰으로 서버 API 를 부르고 개인키를 환경변수로 받음 — Orbit 의 "비밀을 자식에게 안 넘긴다"와 충돌.

---

## 8. 이 레인에서 읽지 않은 것 (경계)

- 하트비트 큐/스케줄러 (`server/src/services/heartbeat/*`) — 다른 레인(하트비트). 다만 `agent_wakeup_requests.status` 에 `deferred_issue_execution` 값이 있다는 것은 grep 으로 확인했다 (참조 위치: `server/src/services/chat-channels.ts:5848`, `chat-channels/failed-run-retry.ts:1477` 등). 이름으로 보아 "일감의 실행 잠금이 비기를 기다리는 깨우기"로 [추론]되지만, 큐/스케줄러 쪽 구현은 읽지 않았으므로 의미는 [미확인]이다.
- 플러그인·채팅 커넥터·클라우드 포트폴리오 — Orbit 범위 밖.
- UI(프론트엔드).
