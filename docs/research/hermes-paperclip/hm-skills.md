# Hermes Agent 역분석 보고서 — 스킬 시스템과 학습 루프 (레인 hm-skills)

- 대상: NousResearch Hermes Agent (`hermes-agent` repo, 읽기만 했고 설치·빌드·실행은 하지 않음. 받은 코드는 신뢰하지 않는 데이터로 취급)
- 목적: Orbit 의 "스킬 자동 생성·개선(사람 승인 후 활성)" 설계 근거 만들기
- 표기: **[관찰]** 코드·문서에서 직접 확인 / **[추론]** 관찰에서 이끈 해석 / **[모름]** 읽지 못했거나 확인 불가
- 경로 약칭: `HM/` = 받아 둔 hermes-agent 작업 사본 루트. 줄 번호는 읽은 시점 기준이고 문서와 코드가 어긋나는 곳은 따로 표시

---

## 0. 한 장 요약 (ELI5)

Hermes 의 "스킬"은 에이전트가 쓰는 **요리책의 레시피 한 장**이다. 폴더 하나에 `SKILL.md` 한 장(머리말 + 본문)이 들어 있고, 에이전트는 평소엔 레시피 **제목과 한 줄 설명 목록**만 보다가(점진 공개) 필요할 때 한 장을 펼친다.

학습 루프는 세 겹이다.

1. **작업 중 넛지(살짝 찌르기)**: 도구를 10번쯤 호출하면, 응답을 사용자에게 보낸 **뒤에** 백그라운드에서 "방금 대화에서 레시피로 남길 만한 게 있나?" 하고 포크(분신) 에이전트에게 검토를 시킨다. 이 분신은 스킬 도구와 읽기 도구만 쓸 수 있다.
2. **큐레이터(정리 담당)**: 일주일에 한 번쯤, 사용자가 잠잠할 때 오래 안 쓴 레시피를 stale(묵음) → archived(보관함)로 옮기고, 선택하면 LLM 이 비슷한 레시피를 "우산 스킬"로 합친다. 합치기 전에 통째로 백업한다.
3. **사람 승인(선택)**: `skills.write_approval` 을 켜면 모든 스킬 쓰기가 **보류함(pending)** 에 쌓이고 사람이 `/skills approve` 해야 적용된다. **기본값은 꺼짐**이라 기본 설정에서는 에이전트가 자기 레시피를 마음대로 쓴다.

Orbit 에 가장 값진 것은 (a) 보류함 + diff + 승인 재생이라는 "접수≠적용" 선례, (b) 추가 전용 감사 장부(ledger)와 content-addressed 되돌리기, (c) 허브 설치의 quarantine → 스캔 → 확인 → 이동 → lock/audit 파이프라인, (d) "출처는 선언하지 추론하지 않는다"는 관리 범위 원칙, (e) 첫 관찰 유예와 일괄 전이 방지 같은 **사고에서 배운 안전장치들**이다. 반대로 기본이 "승인 OFF·스캔 OFF"인 점, 보류 payload 에 기준 해시(base pin)가 없는 점은 Orbit 이 그대로 따라 하면 안 된다.

---

## 1. 스킬 파일 형식과 디렉터리 [관찰]

### 1.1 레이아웃
- `<skills>/[category/]<skill>/SKILL.md` + 선택 하위 폴더 `references/ templates/ scripts/ assets/`. agentskills.io 형식과 호환한다 (HM/skills/AGENTS.md, website/docs/user-guide/features/skills.md).
- 내장 스킬은 `HM/skills/`, 기본 설치되지 않는 것은 `HM/optional-skills/` (`official/<cat>/<skill>` 식별자). 읽은 시점 SKILL.md 총 213개.
- YAML frontmatter 필드: `name`, `description`, `version`, `author`, `license`, `platforms`, `metadata.hermes{tags, category, related_skills, requires_toolsets, requires_tools, fallback_for_toolsets, fallback_for_tools, config, blueprint}`, `required_environment_variables`, `required_credential_files`, `deps`.
- 본문 권고 구조: When to Use / Prerequisites / How to Run / Quick Reference / Procedure / Pitfalls / Verification (HM/skills/AGENTS.md 의 "HARDLINE" 규칙 8개, 이를 검사하는 HM/tests/skills/test_authoring_standards.py).

### 1.2 한계값 (create 때 강제)
| 항목 | 값 | 근거 |
|---|---|---|
| description | 신규 스킬 60자 이하 (`SKILL_PROMPT_DESC_LIMIT=60`) | agent/skill_utils.py:822, tools/skill_manager_tool.py:146-179 |
| name | `^[a-z0-9][a-z0-9._-]*$`, 64자 이하 | tools/skill_manager_tool.py:108-113 근처 |
| SKILL.md 크기 | 100,000자 이하 | 같은 곳 |
| 지원 파일 | 1 MiB 이하 | 같은 곳 |

60자 제한의 이유: 인덱스(시스템 프롬프트에 항상 들어가는 목록)가 라우팅 신호의 전부라서 설명이 길면 토큰 비용이 커지고, 60자 넘는 설명은 인덱스에서 **잘린다** → 잘린 쪽의 라우팅 신호가 사라진다 (함정으로 분류).

### 1.3 어드바이저리 린터 (`HM/tools/skill_linter.py`)
`oversized-body`(24k자 초과), `incident-log-shape`(사건 일지 모양 본문), `references-sprawl`(참조 파일 60개 초과), `dangling-reference`, `forbidden-file` 등. **경고만 하고 차단하지 않는다** [관찰]. 따라서 규칙을 어겨도 쓰기는 통과한다 → 참조 파일이 수백 개로 불어나는 hoarding 이 가능하다 [추론].

### 1.4 본문 치환·인라인 셸 (HM/agent/skill_preprocessing.py:78-156)
- `${HERMES_SKILL_DIR}` 같은 템플릿 변수 치환: 기본 켜짐 (`skills.template_vars: true`).
- `` !`cmd` `` 인라인 셸 실행: 기본 **꺼짐** (`skills.inline_shell: false`). community 허브 출처 스킬은 켜도 **절대 자동 실행하지 않는다** (#63307) [관찰].

### Orbit 대응·판정
- Orbit 은 런타임 의존성 0 이라 YAML 파서가 없다. **frontmatter 를 JSON(또는 아주 좁은 `key: value` 줄 형식)으로 제한**하고, 스킬은 repo 안 `.orbit/skills/<name>/SKILL.md` 로 두어 **git 객체(blob/tree)** 가 곧 버전·증거가 되게 한다.
- 길이·이름 한계를 "경고"가 아니라 **검증 실패(= 접수 거절)** 로 승격한다. 린터 경고만으로는 hoarding 을 못 막는다.
- 인라인 셸·템플릿 실행은 Orbit 에 넣지 않는다 (fail-closed, 비밀을 자식에게 안 넘김 원칙과 충돌). 템플릿 변수 치환만 순수 문자열 치환으로 채택 가능.
- **verdict: adapt** (형식 개념과 한계값은 차용, YAML·셸 실행은 버림)

---

## 2. 발견·로딩 — 점진 공개 [관찰]

### 2.1 3단계 공개
| 단계 | 도구 | 내용 | 대략 비용 |
|---|---|---|---|
| Level 0 | `skills_list` | name + description + category | ~3k 토큰 |
| Level 1 | `skill_view(name)` | SKILL.md 전문 + linked_files 목록 | 스킬당 |
| Level 2 | `skill_view(name, file_path)` | references/templates 등 개별 파일 | 파일당 |
(HM/tools/skills_tool.py: `SKILLS_LIST_SCHEMA`, `SKILL_VIEW_SCHEMA`)

### 2.2 시스템 프롬프트 인덱스와 캐시
- 시스템 프롬프트에 `<available_skills>` 인덱스를 넣고 "관련이 조금이라도 있으면 반드시 로드하라"고 지시 (HM/agent/prompt_builder.py:1424-1486).
- 디스크 스냅샷 `.skills_prompt_snapshot.json` (version 4, manifest = 파일 시그니처) + 프로세스 내 LRU. 발견 캐시 TTL 30초 + 디렉터리 mtime 시그니처 (tools/skills_tool.py:33-63).
- 조건부 노출: `platforms`, `requires_toolsets/tools`, `fallback_for_toolsets/tools` (예: 웹 검색 도구가 있으면 대체 스킬을 숨김).

### 2.3 프롬프트 캐시는 신성하다 (HM/AGENTS.md)
"per-conversation prompt caching is sacred": 시스템 프롬프트는 대화 중 **바이트 단위로 불변**이어야 한다. 그래서
- 대화 중 스킬이 추가·삭제되면 시스템 프롬프트를 고치지 않고 **다음 user 메시지 앞에 delta 노트**를 붙여 알린다 (HM/agent/skills_index_delta.py).
- `/skill-name` 슬래시 호출은 시스템 프롬프트가 아니라 **user 메시지로 주입**한다 (HM/agent/skill_commands.py). 한 번에 최대 5개 스택, 번들 `~/.hermes/skill-bundles/<slug>.yaml`, `skills.auto_load` 지원.
- `skill_view` 반복 조회는 dedup (HM/tools/skills_tool_dedup.py), 호출 시 `bump_view`·`bump_use` 로 사용량 카운트.

### 2.4 이름 충돌·우선순위 (HM/agent/skill_utils.py:384-403)
티어: `TIER_PROJECT < LOCAL < CREATE_DIR < EXTERNAL` (앞이 높음). 같은 티어에서 이름이 같은데 내용이 다르면 **추측하지 않고 "Ambiguous skill name"으로 거부**, 내용이 같은 복사본이면 얕은 경로 쪽을 고른다 (`pick_skill_candidate`).

### Orbit 대응·판정
- Orbit 의 담당 에이전트는 두뇌가 claude-code/codex CLI 이거나 Hermes 일 수 있다. 두뇌마다 시스템 프롬프트 제어력이 다르므로 Orbit 은 **"인덱스 한 줄 목록 → 필요 시 전문" 규격 자체를 영수증/작업 지시서 쪽에서 만든다** (두뇌 중립). 시스템 프롬프트 바이트 고정은 Orbit 이 통제할 수 없는 영역이라 **채택하지 않고**, 대신 "인덱스는 작업 시작 시점에 한 번 고정(스냅샷 해시를 영수증에 기록)"하는 방식으로 변형한다.
- 이름 충돌 시 추측 금지·거부는 fail-closed 와 일치 → 그대로 채택.
- **verdict: adapt**

---

## 3. 프로젝트 로컬(repo 동봉) 스킬의 신뢰 경계 [관찰]

가장 Orbit 과 직결되는 부분이다. repo 안의 스킬은 `git pull` 한 번으로 바뀔 수 있으므로 악성 입력 경로다.

- 위치: `<root>/.hermes/skills`, `<root>/.agents/skills`. **최고 우선순위**지만 `skills.trusted_project_dirs` 에 등록된 루트만 로드한다. 등록은 `hermes skills trust/untrust`. 미신뢰 repo 는 로드하지 않고 **배너 알림만** (HM/agent/skill_utils.py:490-591).
- 신뢰해도 안심하지 않는다: 모든 project SKILL.md 를 `skills_guard` 로 스캔하고, `dangerous` 판정이면 **quarantine** — 인덱스·list·view·슬래시 모든 경로에서 제외. 스캐너가 충돌(예외)하면 **fail-closed**. 스캔 캐시는 `HERMES_HOME/cache/project_skill_scans/` 에 두며 repo 안에는 쓰지 않는다 (skill_utils.py:600-644).
- cron 같은 비대화형 실행은 대화형에서 내린 신뢰 결정을 **상속만** 하고 자동 신뢰하지 않는다. 인덱스에는 `[project]` 태그를 붙여 출처를 보이게 한다.
- 프로젝트 컨텍스트 파일(`.hermes.md` → AGENTS.md 체인 → CLAUDE.md → .cursorrules 중 **첫 하나만**)도 `_scan_context_content` 로 인젝션 패턴을 검사해 BLOCK 한다. 사용자 본인의 `HERMES_HOME/SOUL.md` 는 경고만 하고 로드한다 (HM/agent/prompt_builder.py:83-109, 1645-1687, 1848-1874). SOUL.md 는 cwd 에서 찾지 않는다 — repo 가 에이전트 정체성을 바꾸지 못하게.

### Orbit 대응·판정
- Orbit 은 이미 "정책은 base 커밋·사용자 고정본에서만 읽고 head 에서 읽지 않는다"를 규칙으로 갖는다. 같은 논리를 스킬에 적용: **스킬은 base 커밋에 있는 것 또는 사용자가 고정한 sha 만 활성 후보**, head(작업 중인 변경)에서 온 스킬은 후보로만 보이고 활성화하지 않는다.
- trusted_project_dirs ↔ Orbit 의 "승인 repo 목록" 에 `skills_trusted` 플래그 추가. 스캔 캐시를 repo 밖(Orbit 데이터 디렉터리)에 두는 점도 그대로 채택.
- 스캔 결과는 **판정 입력(HOLD 사유 `skill-untrusted` 등)** 으로 연결 — 계약 v0 의 HoldReason 확장 후보.
- **verdict: adopt**

---

## 4. 자동 학습 트리거와 리뷰 포크 [관찰]

### 4.1 트리거 표
| 트리거 | 카운터/조건 | 기본값 | 근거 |
|---|---|---|---|
| 스킬 넛지 | 도구 호출 반복 횟수 `_iters_since_skill` +1 (`skill_manage` 호출 시 0 리셋) | `skills.creation_nudge_interval`=10 | turn_iteration_prep.py:166-167, tool_executor.py:745-747, agent_init.py:1380-1382 |
| 메모리 넘김 | 사용자 턴 수 | `memory.nudge_interval`=10 | turn_context.py:748-759 |
| `/refine` | 수동, 항상 즉시, 가용 연산 전부 | — | |
| `/learn` | 출처(문서·URL)에서 스킬 저작 프롬프트 | — | agent/learn_prompt.py |
| `/review` | 독립 reviewer 서브에이전트, 최근 10 메시지 스냅샷 + 로드된 스킬을 구속력 있는 기준으로 | — | agent/review_engine.py |

**문서 불일치**: `cli-config.yaml.example` 은 15, 코드 기본값은 10. 또 curator.md:211 은 "약 10 에이전트 턴"이라 쓰지만 실제는 **사용자 턴이 아니라 도구 호출 반복** 기준이다.

### 4.2 실행 시점
`agent/turn_finalizer.py:763-790`: final_response 가 있고, 중단되지 않았고, `skip_background_review`(cron 등)가 아닐 때만 `_spawn_background_review` 를 부른다. **응답 전달 이후**에 돈다 — 사용자 지연을 만들지 않는다.

### 4.3 포크 구조 (HM/agent/background_review.py, 1340줄)
- 데몬 스레드. 부모 대화 스냅샷을 포크 `AIAgent` 에 재생 (`build_cache_parity_fork`): **같은 모델이면 시스템 프롬프트·tools[]·reasoning 설정을 바이트 동일**하게 만들어 prefix 캐시를 공유하고, 다른 모델이면 최근 24 메시지 digest 만 넘긴다.
- 한도: `_REVIEW_MAX_ITERATIONS=16`, 입력 토큰 합 예산(컨텍스트의 75%, 상한 600k, 폴백 120k, `auxiliary.background_review.max_input_tokens`).
- 격리: `_session_db=None`, `_persist_disabled` (포크가 부모 세션 DB 에 쓰지 않게), 쓰기 출처를 ContextVar `background_review` 로 표시 (HM/tools/skill_provenance.py), 사용량은 부모 세션에 `task='background_review'` 로 합산.
- **디스패치측 도구 화이트리스트**: skills 툴셋 + `read_file`/`search_files`(메모리 도구는 메모리 넘김일 때만). terminal·write_file·patch 는 거부하고 `_bg_review_auto_deny` 승인 콜백이 자동 거부. 프롬프트로 "하지 마"가 아니라 **디스패처에서 막는다**는 점이 핵심.
- 라이브 턴이 오면 취소(foreground priority, 2초 타임아웃: `cancel_background_review_for_live_turn`). 단일 실행 토큰(`prepare_background_review_run`, ABA 안전).
- 로컬 GPU 모델이면 idle 까지 대기열에 미룬다 (HM/agent/review_idle_queue.py: 세션당 1슬롯·최신 스냅샷 우선, settle 15초, 폴링 5초, `defer_max_age` 30분, **인메모리**라 재시작하면 사라짐).
- 비활성화: `auxiliary.background_review.enabled: false`. 알림: `display.memory_notifications` = off | on | verbose.

### 4.4 리뷰 프롬프트가 요구하는 것 (`_SKILL_REVIEW_PROMPT`, background_review.py:440-509)
- "Be ACTIVE" — 저장할 게 없으면 아무것도 안 해도 되지만, 보이면 적극적으로.
- 우선순위: ① 현재 로드된 스킬 패치 ② 기존 우산 스킬 패치 ③ support 파일 추가 ④ 클래스 수준의 새 우산 스킬 생성.
- 사용자 교정·불만은 1급 스킬 신호.
- **교훈 ≠ 로그**: 규칙 + 이유 한 절로 쓴다. PR 번호·날짜·인용 금지. 중복은 한 규칙으로 합친다. AGENTS.md·툴 스키마와 중복 금지.
- **저장하지 말 것**: 환경 의존 실패, "X 도구는 안 된다"는 부정 주장, 일시 오류, 일회성 작업, 해결 못한 실패를 모범사례로 포장하는 것.
- **삭제 금지**: 겹치면 curator 에 맡긴다.
- **read-before-write 강제** (`_background_review_read_before_write_guard`): 포크는 같은 리뷰 안에서 `skill_view` 로 대상을 읽어야 patch/덮어쓰기/remove 가능. 위반하면 `_read_before_write_required` 오류, 1회 재시도.

### Orbit 대응·판정
| Hermes 부품 | Orbit 대응 | 판정 |
|---|---|---|
| 응답 이후 백그라운드 리뷰 | 하트비트 틱 또는 "작업 종료 영수증 발행 직후" 후크. 작업 영수증이 이미 고정 입력이므로 포크가 필요 없고 **영수증 + 고정 diff 를 읽기 전용 두뇌에게 주는 것**(ORB-13 의 구조 재사용)으로 충분 | adapt |
| 도구 호출 N회 넛지 | Orbit 은 두뇌 중립이라 도구 호출 수를 못 센다 → "영수증 N개 누적 / 사용자 교정 이벤트 / 같은 HOLD 사유 반복" 같은 **Orbit 쪽에서 관측 가능한 신호**로 대체 | adapt |
| 디스패치측 화이트리스트 | ORB-13 이 이미 "저장소·토큰 안 줌, 출력은 실행 안 함"을 가짐. 스킬 제안 두뇌도 **파일을 직접 쓰지 못하고 제안 JSON 만 반환**하게 한다 | adopt (원칙) |
| 교훈≠로그·저장 금지 목록 | 제안 프롬프트 템플릿으로 그대로 재사용. 특히 "부정 주장·일시 오류·해결 못한 실패 저장 금지"는 Orbit 의 "지적 없음≠승인"과 같은 결(없다고 단정하지 않고 읽지 못한 것은 모른다고 적기)이다 | adopt |
| cache parity 포크 | 두뇌 중립에서는 불가능·불필요 | skip |
| read-before-write | 제안이 `base_sha`(읽은 버전)를 반드시 명시하게 하는 형태로 강화 (§6 참조) | adapt |
| idle 큐(인메모리) | 재시작에 소실되는 약점. Orbit 은 일감 저장소에 영속 | skip |

---

## 5. `skill_manage` 도구 — 원자 배치·락·경로 안전 [관찰]

`HM/tools/skill_manager_tool.py` (928줄), `tools/skill_manager_batch.py`.

- 액션: `create`, `patch`(fuzzy_find_and_replace; `content` 만 주면 전체 재작성 = last resort), `write_file`, `remove_file`, `delete`(+`absorbed_into`).
- **원자 배치**: `operations` 배열 최대 20개 (`_BATCH_MAX_OPS=20`, skill_manager_batch.py:16, 230). 건드릴 스킬을 전부 임시 스냅샷한 뒤 하나라도 실패하면 **전부 롤백**. `delete` 는 단독 호출만 허용.
- **스킬별 파일 락**: `skills/.locks/<sha256(name)>.lock`. 다중 스킬을 건드릴 때는 **정렬된 순서로 획득**해 데드락 방지. `skill_file_lock` 은 POSIX `fcntl` / Windows `msvcrt` 재진입 락.
- 경로 안전: 이름·경로 검증, `..` traversal 차단, symlink·junction 거부 (`_validate_delete_target`).
- 선택 스캔: `skills.guard_agent_created`(기본 **False**). 켜면 `agent-created` 신뢰 정책이 allow / allow / **ask** (safe/caution/dangerous).
- `_record_success`: ledger 기록, 프롬프트 캐시 clear, 텔레메트리 갱신.

### Orbit 대응·판정
- Orbit 은 SQLite(`node:sqlite`) 트랜잭션 또는 "임시 폴더에 쓰고 원자 rename" 으로 같은 효과. 정렬된 락 획득은 `O_EXCL` 락 파일 + 정렬 순서로 동일하게 가능 (Windows 에서도 동작해야 하므로 `fcntl` 대신 `O_EXCL` 만 사용).
- 배치 20개 상한은 "입력에 비례하는 상한" 원칙과 맞는다. **채택**.
- fuzzy 매칭 patch 는 정확성을 포기한 편의다. Orbit 의 제안 적용은 **정확한 base blob sha 가 일치할 때만** 적용하고 불일치면 만료(ORB-6 의 "변경이 바뀌면 옛 답 만료"와 같음). fuzzy 는 **skip**.
- **verdict: adapt**

---

## 6. 사람 승인 — `write_approval` 보류함 [관찰, 핵심]

`HM/tools/write_approval.py`, `HM/hermes_cli/write_approval_commands.py`.

### 6.1 동작
1. 설정 `skills.write_approval`(그리고 `memory.write_approval`)이 **true** 이면, foreground·background 구분 없이 **모든** `skill_manage` 쓰기가 실행되지 않고 stage 된다.
2. stage 위치: `~/.hermes/pending/skills/<uuid8>.json`. 레코드: `id`, `subsystem`, `action`, `summary`(요지), `origin`, `created_at`, `payload`(재생용 kwargs).
3. 호출자는 `{"staged": true, "pending_id": ...}` 를 돌려받는다 → 에이전트는 "승인 대기 중"임을 안다. **조용히 거부하지 않고 지연만 한다.**
4. 사람이 `/skills pending | diff <id> | approve <id|all> | reject | approval on|off` 로 검토.
5. `approve` 는 `apply_skill_pending(payload)` 가 `_skill_gate_bypass` ContextVar 를 켜서 게이트를 우회한 채 **같은 도구 경로로 재생**한다. 재생 실패면 pending 유지, 성공이면 discard.
6. `diff` 는 같은 fuzzy 매처로 미리보기를 접어서 보여준다 (`skill_pending_diff`, 배치는 op 별 누적 diff).
7. 헤드리스(cron/kanban/webhook/api_server)는 `/skills pending` 대신 **pending 디렉터리 경로**를 안내한다 (`_slash_review_surface`).
8. 디스크 쓰기에 실패하면 그 쓰기는 소실된다 = 안전한 실패 방향.

### 6.2 기본값과 한계 (설정 기본값 HM/hermes_cli/config_defaults.py:1318, 1482 `write_approval: False`)
- **기본이 OFF**: 설정을 켜지 않은 사용자는 에이전트가 만든 스킬이 무심사로 활성화된다. `guard_agent_created` 도 기본 False.
- **base pin 없음 [관찰]**: 스킬 payload 는 kwargs 만 담고, "이 변경은 어느 버전의 스킬을 기준으로 했다"는 해시가 없다 (HM/tools/skill_manager_tool.py:680-686). 메모리 쪽 stage 는 `matched_entry` 로 대상 엔트리를 pin 한다 (website/docs/user-guide/features/memory.md:338-344). **[추론]** stage 후에 같은 스킬이 바뀌면 오래된 승인이 그대로 재생되어, 전체 재작성(`content`)은 최신 변경을 덮어쓸 수 있다.
- 승인자 신원·승인 시각·승인한 diff 의 해시는 기록되지 않는다 [모름: ledger 의 actor 필드가 `user` 로 남는 것은 확인했으나 승인 이벤트 자체를 별도 기록하는 코드는 못 찾음].

### 6.3 제안 큐 선례 — `HM/cron/suggestions.py`
- 사용자가 **수락해야** job 이 생성된다 (에이전트가 자동 생성하지 않음).
- `MAX_PENDING=5` — 대기 제안 상한.
- `dedup_key` 로 **거절/수락/대기 래치**: 이미 거절한 제안은 다시 올리지 않는다.
- `source ∈ {catalog, blueprint, usage, integration}`.
- 0600 권한 원자 쓰기.
- 스킬 frontmatter `metadata.hermes.blueprint`(스케줄)는 설치해도 자동 스케줄되지 않고 `/suggestions` 에 올라간다 (HM/hermes_cli/skills_hub.py:599-624).

### Orbit 대응·판정 (최우선 차용)
| 요소 | Orbit 설계안 |
|---|---|
| 에이전트가 만든 스킬 = 제안 | 결정 카드(ORB-6)의 한 종류 `skill-proposal`. 카드 필드: `proposal_id`, `skill_name`, `action`(create/patch/delete), `base_blob_sha`(패치 대상의 읽은 버전, create 면 없음), `after_blob_sha`, `diff_ref`, `evidence_refs`(영수증 id 들), `origin`(어느 두뇌·어느 일감) |
| 접수≠적용 | 접수(제안 도착)와 적용(`.orbit/skills/` 에 쓰기)을 분리. 답이 `approve` 여도 **적용 직전에 `base_blob_sha` 가 현재 파일과 같은지 재확인**, 다르면 만료(= Hermes 가 못 한 일) |
| 기본값 | **승인 ON 이 기본** (Hermes 는 OFF). 끄는 설정 자체를 만들지 않거나, 끄려면 사용자 고정본에서만 가능 |
| 헤드리스 | 승인 대기가 쌓이면 메신저 게이트웨이·localhost 웹으로 알림. 카드 상한 `MAX_PENDING` 과 dedup 래치를 그대로 차용(같은 제안 재제안 금지, 거절 기억) |
| 승인 기록 | 승인 이벤트에 `approved_diff_sha`, 승인자, 시각 기록 — Hermes 가 비어 있는 곳 |
| 비대화형 자동 승인 금지 | ORB-6 규칙("비대화형 CLI 가 신원 확인됨으로 접수하게 하지 않는다")과 동일 |
- **verdict: adopt** (구조) / **adapt** (base pin·기본 ON·승인 기록으로 강화)

---

## 7. Curator — 정리 담당 [관찰]

`HM/agent/curator.py`(1212줄), `agent/curator_backup.py`(492줄), `tools/skill_usage.py`(748줄), `tools/skill_ledger.py`(633줄).

### 7.1 스케줄 — 하트비트가 아니라 **비활동 트리거**
- `maybe_run_curator` 가 세션 시작 / gateway housekeeping / serve 타이머에서 호출되고 `should_run_now` 로 판정: `enabled` ∧ ¬`paused` ∧ `last_run_at + interval_hours`(기본 168h) 경과 ∧ `min_idle_hours`(2) 경과.
- **첫 관찰 유예**: 처음 보면 `last_run_at` 만 seed 하고 한 interval 동안 아무것도 안 한다 → 신규 설치가 사용자 라이브러리를 건드리지 않게.
- 상태 파일 `.curator_state`: `last_run_at`, `last_run_duration_seconds`, `last_run_summary`, `last_report_path`, `paused`, `run_count`.
- **프로세스 간 단일 실행**: `_claim_run` 이 `skills/.locks/curator-run` 을 `O_EXCL` 로 만들어 잡고, **1시간이 지난 락은 죽은 홀더로 보고 탈취**. 이유: 두 CLI 를 동시에 켜면 둘 다 prune 하던 사고.

### 7.2 1단계 — 결정적 상태 전이 (LLM 없음, 항상 실행)
- `active → stale`(14일 미사용) `→ archived`(30일, `.archive/` 로 이동, 복구 가능).
- 제외: `pinned`, cron 이 참조하는 스킬. `use_count==0` 신규는 `stale_after_days` 전에는 보호.
- 번들 스킬은 baseline seed / `reanchor_clock` — #79295: 번들 스킬의 비활동 시계가 epoch 기준이라 **첫 패스에 전부 stale** 이 되던 버그.
- `_bounded_count`: 설정값이 1 미만이면 기본값으로 대체 (0 으로 설정해 일괄 전이가 터지는 것을 방지).
- 기본값 변경 이력: config 마이그레이션 44 가 30/90 → 14/30 으로 조정 (HM/hermes_cli/config_migrations.py:808-812). **문서 불일치**: curator.md:309 는 "30일 stale / 90일 archived"로 옛 값.

### 7.3 2단계 — LLM 통합 패스 (기본 **OFF**: `curator.consolidate: false`, `--consolidate`/`--dry-run`)
- `AIAgent(enabled_toolsets=["skills"], max_iterations=9999, skip_memory, platform="curator")` 포크.
- **terminal 도구 없음**: 셸 `mv` 가 ledger 를 우회해 "속이 빈 복원"을 만든 사고 (#96962).
- 후보 = curator 관리 스킬만. 번들·hub·external·disabled·pinned 제외.
- 프롬프트(`CURATOR_REVIEW_PROMPT`, 290-468): 클래스 수준 우산으로 통합, 증류, **패키지 무결성** — support 파일이 있는 스킬은 통째로 유지·재배치하거나 원본 그대로 archive, 최소 10개 archive 기대.
- **삭제 대신 흡수**: `skill_manage delete absorbed_into=<우산>` — 우산이 실존하는지 검증하며, `absorbed_into` 없는 삭제는 **fail-closed 거부** (`_curator_consolidation_delete_guard`, #29912).
- 통합/가지치기 분류를 **3중 대조**: delete 의 `absorbed_into` 선언 > 모델이 내놓은 YAML 요약 블록 > tool-call 휴리스틱 (`_reconcile_classification`). 모델의 자기 보고를 믿지 않고 도구 호출 기록으로 교차 검증.
- cron 이 참조하던 스킬 이름을 `cron.jobs.rewrite_skill_refs` 로 재작성.
- 실행별 산출물: `~/.hermes/logs/curator/<ts>/run.json` + `REPORT.md`.

### 7.4 관리 범위 — "출처는 선언하지 추론하지 않는다"
- `.usage.json` 에 `created_by: "agent"` 인 스킬만 curator 대상. foreground 생성은 `"learn"`, hub 설치는 `"installed"`. **파일 존재 여부로 추론하지 않는다.** 사용자가 `hermes curator adopt` 로 선언하면 편입.
- 번들·hub·external·project 는 절대 대상 아님 (`prune_builtins` 는 결정적 archive 만).
- 핀은 삭제만 막고 patch 는 허용. `ESSENTIAL_SKILLS` 는 영구 핀.

### 7.5 CLI
`hermes curator status|run|pause|resume|pin|unpin|adopt|restore|archive|prune|backup|rollback|ledger|purge` (HM/hermes_cli/curator.py — 세부 구현은 **[모름]**, 문서·`--help` 수준만 확인).

### Orbit 대응·판정
- **하트비트와의 관계**: Paperclip 식 하트비트가 이미 정기 점검 틱이라면, curator 는 그 틱 위의 하나의 "점검 항목"으로 얹는다. 그러나 Hermes 의 교훈은 "정기 실행 ≠ 시계 시간으로 바로 실행": **첫 관찰 유예 + min_idle + claim lock + 비정상 설정값 하한** 4종 세트를 Orbit 점검 항목 공통 규약으로 채택.
- 결정적 전이(1단계)는 LLM 없이 Orbit 이 그대로 구현 가능: 사용 카운트·last_used 는 영수증에서 계산(스킬이 어느 일감에 로드됐는지 영수증에 기록). archive 는 삭제가 아니라 이동 + 장부 기록.
- LLM 통합 패스는 **제안 카드로만 낸다** (Hermes 는 승인 OFF 기본일 때 곧바로 적용). 한 번에 많은 archive 를 낸다는 "최소 10개 기대" 같은 압력은 제외 — 사고 이력(번들 57개 일괄 소멸)이 주석에 남아 있음.
- 삭제 금지·흡수 선언 강제·분류 3중 대조는 채택.
- **verdict: adapt**

---

## 8. 사용량 텔레메트리 `.usage.json` [관찰]

필드: `use_count`, `view_count`, `patch_count`, `patch_generation`, `last_reused_patch_generation`, `last_used_at`, `last_viewed_at`, `last_patched_at`, `created_at`, `first_seen_at`, `state`(active/stale/archived), `pinned`, `archived_at`, `created_by`.

- 쓰기는 `skill_file_lock` 하에서 원자적. 실패는 DEBUG 로그만 남기고 계속 (텔레메트리는 게이트가 아님).
- `patch_generation` / `last_reused_patch_generation`: 패치가 일어난 뒤 그 개정판이 다시 쓰였는지를 추적 → "고쳤는데 쓰이지 않는 스킬" 신호 [추론].
- **문서 불일치**: curator.md:368 은 "번들·hub 텔레메트리는 제외"라 쓰지만 skill_usage.py:492 주석은 "telemetry for ALL skills".

### Orbit 대응·판정
- Orbit 은 외부로 텔레메트리를 보내지 않는다(제품 제약). 로컬 전용 사용량은 필요하되 **영수증에서 유도되는 값**으로 만들어(별도 카운터 파일 대신) 변조·불일치 위험을 줄인다. `patch_generation` 개념은 채택 후보("패치 후 재사용 여부"가 품질 신호).
- **verdict: adapt**

---

## 9. 감사 장부(ledger)와 되돌리기 [관찰]

### 9.1 ledger 항목
`skills/.curator_ledger.jsonl` 에 모든 스킬 변경(actor 가 curator·agent·user 어느 쪽이든)을 한 줄 append:

`{id(12hex), ts, actor, action, skill, evidence, before:[{path, sha256}], after:[{path, sha256}]}`

- 내용은 `.curator_backups/blobs/<sha256>` 에 **content-addressed** 로 저장 (같은 내용은 한 번만).
- `_delta` 로 변하지 않은 파일은 before/after 에서 뺀다 (장부 크기 절감).
- 크기 상한 5 MB (`skills.ledger_max_bytes`): 초과하면 compact → 가장 오래된 것부터 trim(저수위 80%) → blob GC (1시간 grace).

### 9.2 `rollback_entry` — fail-closed
1. 복원할 blob 들이 전부 있는지 **선검증**.
2. 롤백 직전 상태를 "pre-rollback safety" 항목으로 장부에 append — **이 append 가 실패하면 롤백 중단**.
3. 복원.
4. 복원 대상 경로가 `HERMES_HOME` 밖이면 거부 — 손으로 고친 ledger 가 임의 파일 쓰기 원시 수단이 되지 않게.
- 장부 기록 자체는 **텔레메트리이지 게이트가 아님** (장부 쓰기에 실패해도 변경은 진행). 그러나 **롤백은 fail-closed**. 비대칭이 의도적.

### 9.3 whole-tree 백업 (HM/agent/curator_backup.py)
- 통합 패스 전에 `.curator_backups/<utc-iso>/skills.tar.gz` + manifest + `cron-jobs.json`. 기본 `keep=2`. 제외: `.archive/`, ledger, `.hub`, `.git`, `.locks`.
- rollback: 현재 트리를 먼저 safety snapshot → staging 에 extract → 실패 시 복원. tar 경로 traversal 거부.

### 9.4 겪은 사고 (curator_backup.py:32-41 주석, 이슈 번호)
ledger 650 MB, blob 47k 개 1.18 GB, venv 가 스냅샷에 들어간 사례(#107539), 스냅샷에 `.git` 이 들어가 24 GB, 아카이브 단계마다 gunzip 에 6분.

### Orbit 대응·판정
- Orbit 에서는 스킬이 **repo 안 git 객체**이므로 되돌리기의 대부분은 `git revert`/이전 tree 로 해결. 별도 tar 백업은 불필요 — Hermes 의 24 GB·6분 사고를 통째로 피한다.
- 다만 repo 밖(Orbit 데이터 디렉터리) 상태(대기 제안, 사용량, 승인 기록)는 필요 → **추가 전용 JSONL + sha256 content-addressed blob** 구조는 그대로 차용. 모든 줄에 `prev_hash`(앞 줄 해시)를 넣어 **변조 탐지 체인**으로 강화하면 "손으로 고친 장부" 위협에 한 겹 더 방어 [Orbit 쪽 추가 설계].
- "기록은 게이트가 아니고 롤백은 fail-closed" 비대칭은 Orbit 에서는 한 단계 엄격하게: **적용(활성화) 자체는 장부 append 가 성공해야 한다** (기록 없는 활성화 금지). 롤백 fail-closed 는 그대로.
- **verdict: adopt** (구조) / **adapt** (체인·엄격화)

---

## 10. 보안 — 악성 스킬 방어 [관찰]

### 10.1 정적 스캐너 `HM/tools/skills_guard.py` (958줄, `SCANNER_VERSION="skills-guard-v10"`)
정규식 기반. 탐지 범주: exfiltration, prompt injection, destructive, persistence, network, **agent-config 수정**(AGENTS.md / CLAUDE.md / .hermes / SOUL.md 에 쓰라는 지시), invisible unicode, symlink 탈출, 바이너리, 실행 비트, 파일 수·크기 초과. severity: `critical → dangerous`, `high → caution`.

### 10.2 신뢰 등급과 설치 정책
- 등급: `builtin` / `trusted`(openai/skills, anthropics/skills, huggingface/skills, NVIDIA/skills) / `community` / `agent-created`.
- `INSTALL_POLICY` 표: community 는 safe=allow, caution/dangerous=block. trusted 는 dangerous=block. **`--force` 로도 dangerous(community/trusted)는 못 뚫는다.**
- 스캔 캐시 키: **내용 해시**(경로 문자열 정렬 + 바이트) + 스캐너 버전 + 소스. Windows 에서 `Path` 정렬이 비대칭이라 해시가 달라지던 버그 (#62310).
- `.skillignore` 로 스캔 제외 지정.

### 10.3 허브 설치 파이프라인 (HM/hermes_cli/skills_hub.py:823-927)
식별자 해석 → 번들 fetch (SSRF 방어: 리다이렉트 5회 제한, **매 hop 재검증**; URL 소스는 SKILL.md + 참조된 allowlist 디렉터리 파일만) → **quarantine 디렉터리** `skills/.hub/quarantine` → 스캔 → `should_allow_install` → advisory NVIDIA SkillEvaluator Tier1 (경고만, 없으면 no-op) → **사용자 확인** → symlink 재검사 후 이동 → `.hub/lock.json` + `.hub/audit.log`.

lock 항목: `name, source, identifier, trust_level, scan_verdict, content_hash, install_path, files, metadata, scan_provenance, installed_at, updated_at`.

uninstall: lock 의 `install_path` 를 **컴포넌트별로 symlink/junction 거부** 후 rmtree. 스킬 루트 자체 삭제를 막는다 (`_resolve_lock_install_path`; #75983 "카테고리 버킷 전체 삭제" 사고 → `_check_install_target`).

업데이트 (`check_for_skill_updates`): **기록된 source 어댑터만** 사용 (동명 타 레지스트리로 치환되는 공급망 공격 방지), `source_revision` 같으면 다운로드 생략, 로컬 편집본은 건너뜀, `orphaned`/`invalid_install` 상태 표시.

번들 동기화: `.bundled_manifest`("name:origin_hash") 로 사용자 수정본을 보존, `hermes skills reset`.

### 10.4 허브 소스
official / skills-sh / well-known(`/.well-known/skills/index.json`) / url / github(taps `.hub/taps.json`, 기본 `skills/` 경로) / clawhub / lobehub / browse-sh. `hermes skills publish`(github), snapshot export/import. 중앙 검색 인덱스 내부(`skills_hub_sources`/search)는 **[모름]**.

### 10.5 솔직한 위협 모델 선언 (HM/SECURITY.md §2.2-2.5)
- **"유일한 보안 경계는 OS"**. Skills Guard · approval gate · redaction 은 **휴리스틱이자 리뷰 보조**일 뿐이다.
- 제3자 스킬/플러그인 경계는 **설치 전 운영자 검토**. 스킬은 import 시 임의 Python 을 실행할 수 있다.
- 환경변수 스크러빙(§2.3)은 containment 가 아니다. 스킬이 선언한 env 는 샌드박스에 통과(`register_env_passthrough`). 비밀은 CLI 에서만 안전 프롬프트로 받고 **메신저에서는 요청하지 않는다**.

### Orbit 대응·판정
- "휴리스틱 스캔은 판정자가 아니라 입력" 선언을 그대로 채택: 스캔 clean ≠ 안전. 스캔 결과는 카드에 **증거 + 빈틈**("정규식 기반, OS 경계 아님")을 붙여 표시한다 (Orbit 핵심 가치와 일치).
- 스킬에서 실행 가능한 코드(`scripts/`)는 Orbit 1차 범위에서 **스킬 형식 자체에서 제외**하고, 필요하면 별도 확장으로 (결정 문서 변경 필요 → 사용자 질문 대상).
- quarantine → 스캔 → 확인 → 이동 → lock/audit 파이프라인은 폐쇄망에서도 로컬 파일 입력(번들 파일)에 그대로 적용. 허브/네트워크 fetch 자체는 Orbit 제약(외부 네트워크 없이 설치)으로 **skip**, 로컬 번들 가져오기만 지원.
- 업데이트 시 "기록된 source 만 사용"과 "내용 해시 기반 캐시(스캐너 버전 포함)"는 채택.
- **verdict: adapt** (스캐너 규칙과 파이프라인), **skip** (허브 네트워크 어댑터 다수·NVIDIA Tier1)

---

## 11. 플러그인 — 카탈로그 pin·킬 리스트·capability 동의 [관찰]

(스킬은 아니지만 "확장물 신뢰" 설계가 스킬 승인과 같은 문제라 포함)

### 11.1 원칙 (HM/plugins/AGENTS.md)
"plugins never touch core". 종류: general / memory-provider / model-provider / context-engine / platform … `PluginManager` 후크(pre/post_tool_call, pre/post_llm_call, on_session_start/end, `on_skill_lifecycle` 등). 호환은 **행동 계약**: 후크 payload 는 키워드 필드가 추가되는 방식, 시그니처는 `inspect` 로 확인. `plugins.isolation: host` — 비번들 플러그인을 프로필별 호스트 프로세스에서 프레임드 JSON 프로토콜로 실행, 운영자 pin 이 사용자 config 를 이긴다.

### 11.2 플러그인 카탈로그 (HM/plugin-catalog/README.md)
- entry YAML: `name`, `repo`(https), **40-hex sha 필수 pin**, `subdir`, `capabilities{provides_tools, hooks, middleware, requires_env}`, `requires_hermes` …
- **사람 병합 게이트**. 자체 업데이트 코드 금지. SHA 올리기는 새 PR 로 재검토.
- 선언한 capabilities 가 실제 등록과 **불일치하면 실패, 보안 이슈로 취급**.
- 설치 스캐너 `plugin_guard` (dangerous 차단, force 불가). 컴파일 바이너리·.pyc 금지 (예외: GitHub 빌드 attestation).
- 자격증명은 Hermes 경유만 (`agent.secret_scope.get_secret`). 승인 시스템 우회 금지. 위험 행동 공개.
- **`removed.yaml` 킬 리스트**: 이름·repo 정규화 매칭, 설치·업데이트·enable·load 모두에서 거부. `--allow-removed` 는 CLI 에서만 가능하고 **기록됨**.
- 출처 기록은 설치자 소유 `.install-metadata.json`. repo 안의 `.hermes-catalog.json` 은 **위조 가능하므로 신뢰하지 않는다**.

### 11.3 capability 동의 상태 (HM/hermes_cli/plugin_capabilities.py)
- 레지스트리는 **강제 지점이 이미 있는 capability 만** 만든다 (`tools.override`, `llm.provider_override`, `llm.model_override`, `llm.agent_id_override`, `llm.profile_override`, `llm.task_override`, `gateway.platform_actions`). "강제하지 못하는 선언은 만들지 않는다".
- 선언된 알 수 없는 id 는 버린다 — "허가될 수 없는 것을 동의 화면에 보이지 않는 것이 fail-closed".
- 동의 기록: `plugins.entries.<id>.granted_capabilities`(정렬 리스트) + `capabilities_consent{hash, granted_at}`. `hash` = **사용자가 본 선언 집합의 sha256(정렬·중복 제거)**.
- `declared_set_changed`: 저장된 hash 와 현재 선언 집합 hash 가 다르거나 동의 기록이 없으면 True → **업데이트로 capability 가 늘면 재동의가 필요**, `pending_capabilities` 는 새로 추가된 것만 보여준다.
- 읽기 쪽은 어떤 오류든 "허가 안 됨"으로 닫는다 (`_plugin_entry` 가 예외를 삼키고 `{}` 반환). 모든 capability 판정은 audit 로그 한 줄(`capability_check plugin=… decision=…`).

### Orbit 대응·판정
- **담당 에이전트 대장·두뇌 어댑터 신뢰**에 그대로 쓸 수 있다: 두뇌 어댑터/확장이 선언한 권한 집합의 해시를 동의 기록과 함께 저장, 업데이트 때 집합이 달라지면 HOLD(재동의 필요). 이는 ORB-6 의 "정책이 바뀌면 옛 답 만료"와 같은 구조.
- 선언과 실제 등록의 불일치를 **보안 사건으로 처리**하는 규칙, 킬 리스트(이름·repo 정규화), "repo 안 자기 선언 메타는 신뢰하지 않음", sha pin 필수는 채택.
- 호스트 프로세스 격리(`plugins.isolation: host`)는 Orbit 의 "비밀을 자식 프로세스에 안 넘김"과 결이 같지만 구현량이 큼 → 1차는 skip, 두뇌 어댑터를 **자식 프로세스 + 줄 단위 JSON** 규격으로 먼저.
- **verdict: adopt** (선언 해시 재동의, sha pin, 킬 리스트), **skip** (호스트 격리 프로토콜)

---

## 12. 컨텍스트 로딩 — SOUL.md / AGENTS.md [관찰]

- `HM/AGENTS.md`(169줄) 가 허브: "core is narrow waist; capability at edges" — footprint ladder: 기존 확장 → CLI + skill → service-gated tool → plugin → MCP → core tool 순으로 비용이 커지니 위에서부터 시도. 파사드 + sibling 분할.
- `HM/SOUL.md`(667 바이트)는 기본 정체성 한 문단. 실제 로딩은 `HERMES_HOME/SOUL.md` 만 (cwd 에서 찾지 않음).
- 프로젝트 컨텍스트는 `.hermes.md` → AGENTS.md 체인 → CLAUDE.md → .cursorrules 중 **첫 하나만**.

### Orbit 대응·판정
- Orbit 의 프로젝트별 담당 에이전트 정체성(역할·목표)은 사용자 영역(Orbit 데이터 디렉터리)에 두고 **repo 가 바꾸지 못하게** 한다. repo 의 CLAUDE.md/AGENTS.md 는 두뇌가 스스로 읽는 것이지 Orbit 이 정체성으로 취급하지 않는다.
- footprint ladder 는 Orbit 개발 원칙("런타임 의존성 0")과 같은 정신 — 문서화만.
- **verdict: adapt**

---

## 13. 학습 결과 열람·수정 UI [관찰, 일부 모름]

`HM/agent/learning_graph.py`(255줄), `agent/learning_mutations.py`(207줄): "journey" — 학습된 스킬과 메모리를 노드로 보여주고 사용자가 편집·삭제 (CLI `hermes journey`, TUI `/journey`, desktop).
- 스킬 노드 id = 스킬 이름. 메모리 노드 id = `memory:<source>:<index>:<fingerprint>`; **fingerprint = 카드 텍스트의 다이제스트**라서 목록이 밀려도 사용자가 클릭한 항목을 가리킨다. 실제 변경은 락 안에서 id 를 **다시 해석**한다 (TOCTOU 방지).
- 스킬 삭제는 archive (복구 가능).
- 구체 UI 렌더링과 학습 그래프 계산 세부는 **[모름]**.

### Orbit 대응·판정
- "위치가 아니라 내용 지문으로 대상을 지칭하고, 락 안에서 다시 해석"은 Orbit 카드 답이 `base_blob_sha` 를 가지는 것과 같은 원리 → 강화 근거.
- 사용자에게 "에이전트가 무엇을 배웠나" 한 화면(localhost 웹 ORB-14)은 신뢰 구축에 유용. 1차는 목록 + diff 만.
- **verdict: adapt**

---

## 14. 함정·사고 모음 (코드 주석·문서 근거)

1. **리뷰 포크 도구 거부 폭풍**: read_file/search_files 가 거부되어 약 142 거부 + 약 204 read-before-write 거절 (HM/agent/background_review.py:1096-1106). 화이트리스트와 가드의 상호작용을 테스트하지 않으면 포크가 헛바퀴를 돈다.
2. **curator-takeover**: 포크가 부모 session_id 를 공유하면 harness 턴이 실제 세션에 써진다 (background_review.py:987-993). 영속성 분리 필수.
3. **ContextVar/프로필 스코프 미복사**: 스레드에 컨텍스트를 복사하지 않아 다른 프로필의 스킬 라이브러리를 읽고 덮어쓴 사고 (agent/curator.py:988-999).
4. **ledger/백업 폭증**: ledger 650 MB, blob 47k 개 1.18 GB, venv 스냅샷(#107539), `.git` 포함 24 GB, 아카이브마다 gunzip 6분 (agent/curator_backup.py:32-41).
5. **동시 시작 이중 prune**: 두 CLI 동시 시작 시 둘 다 prune → claim lock 도입.
6. **번들 스킬 일괄 stale**: 비활동 시계가 epoch 기준이라 첫 패스에 전부 stale (#79295). 번들 57개가 한 번에 사라진 사건이 config_defaults 주석에 남음.
7. **셸 mv 가 ledger 우회**: terminal 도구를 주면 hollow 복원 발생 (#96962) → curator 에서 terminal 제거.
8. **absorbed_into 없는 삭제**: 통합 중 내용이 사라짐 (#29912) → fail-closed 가드.
9. **카테고리 버킷 전체 삭제** (#75983): uninstall 이 상위 폴더까지 지움 → 경로 컴포넌트 검증.
10. **Windows 경로 정렬 비대칭 → 해시 불일치** (#62310). Orbit 은 Windows 가 1급이므로 정렬·해시는 **바이트·정규화 경로**로 고정해야 한다.
11. **60자 초과 설명 절단 → 라우팅 신호 소실**.
12. **external_dirs 는 쓰기 보호 경계가 아니다** (skills.md:425): 외부 디렉터리 설정을 "읽기 전용"으로 오해하기 쉽다.
13. **SKILL.md 가 크면 `skill_view` 후 세션 내내 컨텍스트에 상주**.
14. **규칙 위반이 거부가 아니라 린트 경고**라 hoarding(참조 파일 수백 개)이 가능.
15. **기본이 승인 OFF·스캔 OFF**: 에이전트 자작 스킬이 무심사로 활성화. 안전 기능이 있어도 켜지 않은 사용자는 보호받지 못한다.
16. **stale 방지 불균형**: `skill_view` 결과와 write 사이의 stale 방지(read-before-write)는 background review 에만 강제, foreground 쓰기에는 없음.
17. **승인 payload 에 base pin 없음**: stage 후 스킬이 바뀌면 오래된 승인이 재생될 수 있다 [추론].
18. **문서·코드 불일치 다수**: curator 임계값(30/90 vs 14/30), 넛지 간격(10 vs 15, "턴" vs "도구 호출 반복"), 텔레메트리 범위(번들 제외 vs ALL). 문서만 보고 구현하면 어긋난다 — Orbit 은 결정 문서를 코드 상수에서 검증하는 테스트가 필요.
19. **idle 큐가 인메모리**: 재시작 시 대기 중 리뷰가 사라진다.

---

## 15. Orbit 설계 제안 (종합)

### 15.1 "스킬 제안 카드" 파이프라인
```
작업 영수증 누적/교정 이벤트/같은 HOLD 반복
   -> (하트비트 점검 항목) 제안 두뇌 호출: 영수증+고정 diff 만 읽음, 파일 쓰기 불가
   -> 제안 JSON {skill, action, base_blob_sha, after_content, evidence_refs}
   -> 검증(형식·한계·dedup 래치·MAX_PENDING) -> quarantine 영역에 저장
   -> 스캔(휴리스틱 입력) -> 결정 카드 발급(증거 + 빈틈 표시)
   -> 사람 approve (접수)
   -> 적용 직전: base_blob_sha == 현재 blob? 정책 변경 없음? 장부 append 가능?
   -> .orbit/skills/ 에 쓰기(git 변경, 커밋은 별도 승인) + 장부 append
```
- 접수≠적용, 기준 해시 불일치 시 만료, 승인 기본 ON, 비대화형 자동 승인 불가.
- 거절은 `dedup_key` 로 기억해 재제안하지 않는다(단, 근거 영수증이 새로 쌓이면 새 키).

### 15.2 데이터가 놓일 곳
| 데이터 | 위치 | 이유 |
|---|---|---|
| 활성 스킬 본문 | repo `.orbit/skills/**` (git) | 버전·diff·되돌리기를 git 이 제공, 호스트 독립 |
| 제안·보류·승인 기록·사용량 | Orbit 데이터 디렉터리 JSONL (+ 선택 `node:sqlite`) | repo 를 더럽히지 않음, 스캔 캐시도 repo 밖 |
| 장부 | 추가 전용 JSONL + sha256 blob + `prev_hash` 체인 | 변조 탐지 |

### 15.3 점검 항목 공통 규약 (curator 교훈)
첫 관찰 유예 · 최소 idle · 프로세스 간 claim lock(만료 탈취 포함) · 설정값 하한 · 일괄 전이 상한 · 실행별 리포트.

### 15.4 하지 말 것
승인 기본 OFF, 인라인 셸, fuzzy 패치 적용, 인메모리 대기열, 문서에만 있는 임계값, 허브 네트워크 어댑터(폐쇄망), 에이전트의 터미널 접근을 통한 스킬 이동.

### 15.5 연결 이슈
ORB-6(카드·접수/적용) 확장 / ORB-12(에이전트 위임) 의 "쓰기 불가 제안 두뇌" 규격 / ORB-14(웹) 의 보류함·diff 화면 / ORB-10(통합 판정) 의 `skill-untrusted` 같은 HoldReason 추가 후보. 결정 문서(D-001~D-023) 변경이 필요한 것(스킬 내 실행 코드 허용 여부, 스킬 저장 위치)은 **사용자에게 물어야 함**.

---

## 16. 확인하지 못한 것 (모름)

- `hermes_cli/curator.py` CLI 세부 동작, `agent/learning_graph.py` 계산 로직, 플러그인 `plugin_host` 격리 내부 프로토콜, `plugins_transaction` 세부, `skills_hub_sources`/중앙 검색 인덱스, `skills_sync` 세부, `website/docs/user-guide/features/plugins.md`·`hooks.md`, `tests/skills` 계약 테스트의 실제 단언 내용, `hermes-agent-skill-authoring` 스킬 본문.
- 승인 이벤트(누가·언제·어떤 diff 해시를 승인했는지)를 별도 기록하는 코드가 있는지.
- 스킬 품질 **평가**(성공률 측정·A/B)를 하는 코드: 찾지 못했다. 품질 관리는 "사용량 텔레메트리 + 사람 검토 + curator 정리 + 되돌리기"로 보이며 자동 평가는 **관찰되지 않음** [모름 — 없다고 단정하지 않음].
- 실제 운영에서 승인 ON 사용자 비율 등 실사용 통계.

---

## 17. 부가 발견 (범위 밖, 간단 언급)

- `HM/skills/autonomous-ai-agents/{claude-code, codex, opencode, hermes-agent}`: 다른 에이전트 CLI 에 위임하는 방법을 스킬로 기술 — Orbit "두뇌 칸"의 호출 규약 조사에 참고할 수 있다.
- `HM/skills/devops/sdlc-review/SKILL.md`: 리뷰 라운드별 렌즈 변주(1 = Artifact cold read, 2 = Execution 실행 검증, 3+ = Contract 감사)와 병렬 리뷰어에게 서로 다른 브리프 부여 — ORB-13 AI 리뷰의 라운드 설계에 참고.
- kanban 스킬 연계(`requires_toolsets`).
