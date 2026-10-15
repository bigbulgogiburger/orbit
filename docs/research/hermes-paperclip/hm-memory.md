# Hermes Agent 기억·세션 상태 계층 역공학 보고서 (레인: hm-memory)

- 조사 대상: Hermes Agent (git HEAD 3b63f7b0), 경로 `<scratch>/ref/hermes-agent` (이하 `<hermes>`). 읽기만 했고 설치·빌드·실행은 하지 않았다. 대상 repo 의 문서·코드는 모두 신뢰할 수 없는 데이터로 다뤘다.
- 조사 일자: 2026-10-13
- 표기 규칙: **[관측]** = 코드/문서에서 직접 읽음, **[추정]** = 읽은 것에서 내가 끌어낸 판단, **[모름]** = 읽지 못했거나 repo 에 없음. **[코드]** = 구현이 있음, **[문서만]** = 문서·설정 카탈로그에만 있고 구현 소스는 repo 에 없음. **[Orbit 실측]** = Orbit 쪽 환경(로컬 Node)에서 내가 직접 돌려 본 결과이고 Hermes repo 의 사실이 아니다.
- Orbit 쪽 전제(브리프): Node 22 + TypeScript(ESM), 런타임 의존성 0, `node:sqlite` 허용, 호스트 독립·폐쇄망, 판정 기본값 HOLD(fail-closed), 접수≠적용, 자식 프로세스에 비밀 금지.

---

## 0. 한눈에 보는 결론 (ELI5)

Hermes 는 "대화 기록을 통째로 SQLite 한 파일(`state.db`)에 넣고, 거기에 검색 색인(FTS5)을 얹은 뒤, 별도로 아주 작은 메모장 두 장(`MEMORY.md`, `USER.md`)을 세션 시작 때만 시스템 프롬프트에 붙이는" 구조다. 메모장은 작고 사람이 읽을 수 있으며, 세션 중에 고쳐도 그 세션의 프롬프트에는 반영되지 않는다(프롬프트 앞부분이 안 바뀌어야 캐시가 유지되기 때문). 큰 기억은 메모장이 아니라 "과거 대화 검색"으로 꺼낸다.

가장 값진 것은 기능 자체보다 **이 구조가 겪은 사고 목록**이다. 코드 주석과 PR 번호에 남은 교훈: FTS 색인 재빌드를 동시에 두 프로세스가 돌리면 DB 가 깨진다, 오래된 SQLite 의 WAL 버그, 파일 하나를 닫기만 해도 잠금이 풀리는 POSIX 함정, 죽은 PID 가 잡은 잠금이 영원히 턴을 막는 문제 등. Orbit 은 `node:sqlite` 로 같은 문제를 다시 맞게 되므로, 이 사고 목록은 설계 체크리스트로 직접 쓸 수 있다.

Orbit 에 가장 중요한 세 가지 채택 후보:
1. **정본(canonical)과 파생(derived) 분리 + FTS 는 fail-open(LIKE 대체), 쓰기 경로는 fail-closed**. 검색 색인이 깨져도 기록은 계속 쌓이고, 색인 재빌드는 살아 있는 경로에서 절대 하지 않는다.
2. **write-approval 스테이징**: 기억·스킬 쓰기를 `pending/<id>.json` 으로 쌓고 사람이 승인해야 반영, 교체·삭제는 대상 원문을 못 박아서(pinned) 원문이 바뀌면 승인을 거절. 이것은 Orbit 의 접수≠적용과 스킬 자동 생성 "사람 승인 후 활성" 에 거의 그대로 대응한다. 단 Hermes 는 게이트 모듈 로드 실패 시 fail-open 이라 Orbit 은 반대로(fail-closed) 해야 한다.
3. **TTL 임대(lease) 행 + holder/pid + 트랜잭션 안 펜싱**: Orbit 의 하트비트·에이전트 소유권·일감 점유에 쓸 수 있는 검증된 패턴.

---

## 1. 구조 개요

### 1.1 파일 레이아웃 [관측·코드]

- 세션 저장소 파사드 `<hermes>/hermes_state.py` (1719줄)는 약 16개 믹스인(`hermes_state_*.py`, 합계 약 2.06만 줄)을 합성한다. 믹스인: schema, fts, search, sessions, messages, compression, gateway, maintenance, usage, titles, rewind, coverage, portability, repair, dbfile, wal, readpool, holders, lockguard, lockowners, pidns, health, errors, user_copy, ids, identity, timeline, registry, telegram, tool_retries, profile_repair, guard.
- 스키마 버전 31 (`hermes_state_common.py:283`), `SCHEMA_SQL` `hermes_state_common.py:372-632`, 지연 색인 `DEFERRED_INDEX_SQL` `:635-742`.
- DB 위치: 프로필별 `$HERMES_HOME/state.db` (프로필마다 하나). 파일 권한 0600.
- 별도 파일 기억: `$HERMES_HOME/memories/MEMORY.md`, `USER.md` (`tools/memory_tool.py`, `tools/memory_tool_store.py`).
- 대기열: `$HERMES_HOME/pending/{memory,skills}/<8hex>.json` (`tools/write_approval.py`).

### 1.2 기억의 종류 (사용자가 물은 3분류와 대응)

| Orbit 질문 | Hermes 대응 | 저장소 | 프롬프트에 들어가는 방식 |
|---|---|---|---|
| 사용자 모델 | `USER.md` (1,375자 한도) + 선택 외부 provider(Honcho 등) | 파일 | 세션 시작 시 얼린 스냅샷 |
| 프로젝트 사실 | `MEMORY.md`(2,200자) + 컨텍스트 파일(`.hermes.md`/AGENTS.md/CLAUDE.md/.cursorrules) | 파일 + repo 안 파일 | 스냅샷 / 컨텍스트 계층 |
| 세션 기록 | `state.db` 의 `sessions`/`messages` | SQLite | 자동 주입 안 됨. `session_search` 도구로 에이전트가 필요할 때 검색 |
| 외부 장기 기억 | `MemoryProvider` 플러그인(최대 1개) | 외부(대부분 repo 밖) | 매 턴 prefetch 결과를 `<memory-context>` 로 사용자 메시지에 덧붙임 |

---

## 2. SQLite 스키마

### 2.1 테이블 [관측·코드]

(`hermes_state_common.py:372-632`)

- `schema_version`
- `system_prompts(hash PK = sha256, prompt)` — 시스템 프롬프트를 내용주소(content-addressed)로 중복 제거. `sessions.system_prompt_hash` 가 가리킨다. (긴 시스템 프롬프트가 세션마다 중복 저장되는 것을 막음.)
- `sessions` — id, source, user_id, session_key, chat_id/type/thread, model, `model_config`(JSON; `_branched_from`/`_delegate_from`/`_reset_from` 표식), `parent_session_id`, started_at/ended_at/end_reason, 토큰·비용 칼럼, cwd/git_branch/git_repo_root, title/title_source(derived|llm|user), last_activity_at/description/provenance, handoff_* , compression_failure_cooldown_until/error, compression_fallback_streak, compression_ineffective_count, compression_recovery_deadline, compression_overload_streak, archived/auto_archived/pinned/hidden, profile_name 등.
- `messages` — id AUTOINCREMENT, session_id, role, content, tool_call_id/tool_calls/tool_name, `timestamp REAL`, token_count, finish_reason, reasoning*, **`active`**, **`compacted`**, **`api_content`**(사이드카), display_kind/metadata/identity/order, **`message_uid`**, absorbed_message_uids, tool_call_uids.
- `session_model_usage` — PK(session, model, billing_provider, base_url, mode, task), 토큰·비용.
- `state_meta(key, value)` — 마커·커서(`fts_stale`, `fts_rebuild_high_water`, `fts_rebuild_progress`, 백필 커서 등).
- `gateway_routing`, `gateway_hygiene_state`
- `conversation_generations` — 상대(peer)별 단조 증가 카운터. **일부러 GC 하지 않음**(ABA 문제 방지).
- `gateway_heartbeats(backend_id, pid, started_at, last_heartbeat, profile, host)`
- `compression_locks(session_id PK, holder, acquired_at, expires_at)`
- `session_turn_leases(conversation_id PK, holder, ..., expires_at)`
- `async_delegations`
- `delivery_obligations` (게이트웨이 outbox, `gateway/delivery_ledger.py` 에서 지연 생성)

### 2.2 소프트 삭제 의미론 [관측]

| active | compacted | 의미 |
|---|---|---|
| 1 | 0 | 살아 있는 대화 |
| 0 | 1 | 압축으로 보관(아직 검색 가능) |
| 0 | 0 | 되돌리기(rewind/undo)로 숨김 |

트리거가 `message_uid`(`hex(randomblob(16))`)와 display_order 를 발급한다.

### 2.3 마이그레이션 방식 [관측]

- 선언형 `_reconcile_columns()`: 현재 DB 의 칼럼과 `SCHEMA_SQL` 을 비교해 빠진 칼럼만 `ALTER TABLE ADD COLUMN`. 데이터·색인 변경만 버전 게이트 체인으로 처리.
- 큰 백필은 조각 단위(`message_uid` 백필 2,000행/조각, open 당 약 1초 예산, 커서는 `state_meta`).
- `schema_read_probe_statements()` 가 `SCHEMA_SQL` 에서 `SELECT "t"."c" ... LIMIT 0` 형태의 읽기 프로브를 만들어 스키마 일치를 확인. **한정(qualified) 칼럼명을 쓰는 이유**: 따옴표로 감싼 한정 안 된 식별자는 칼럼이 없을 때 조용히 문자열 리터럴이 되어 버린다(SQLite 의 오래된 동작).
- `DROP TRIGGER IF EXISTS` 도 쓰기 잠금을 잡기 때문에 `_execute_ddl_skipping_settled_triggers` 는 `sqlite_master.sql` 을 먼저 비교하고 같으면 건너뛴다.

### 2.4 ID [관측]

`hermes_state_ids.new_session_id` = `YYYYMMDD_HHMMSS_<6hex>`. 복구(salvage)용 `SESSION_ID_RECOGNIZERS`.

### 2.5 쿼리 위생 [관측]

- 미리보기·최근성 쿼리는 `INDEXED BY idx_messages_session` 를 지정하고, 쓰레기 epoch 값을 `_sql_freshest_of` 로 clamp (#91536).
- 쿼리 마감: `conn.set_progress_handler` 로 `list_recent_sessions_bounded` 에서 시한 (`hermes_state.py:1311`).
- 큰 IN 목록은 900개 단위로 쪼갬(변수 개수 제한).

**Orbit 시사점**: 
- 정본 테이블은 `messages`(append 위주) + `state_meta`. `system_prompts` 의 내용주소 dedupe 는 Orbit 의 "에이전트 프롬프트/정책 스냅샷"(영수증이 어떤 정책·프롬프트로 만들어졌는지)에 그대로 응용할 만하다 [추정].
- **`node:sqlite` 에는 progress handler / interrupt 가 없다**([Orbit 실측]) → Hermes 식 "쿼리 마감"은 불가. 대안: 모든 목록 쿼리에 LIMIT, 무거운 FTS 질의는 `worker_threads` 로 격리하고 타임아웃 시 워커를 종료 [추정].

---

## 3. FTS5 사용

### 3.1 세 개의 색인 [관측·코드]

(`hermes_state_common.py`, `hermes_state_fts.py`, `hermes_state_search.py`)

1. `messages_fts` — `unicode61` 토크나이저, **external-content** 방식, 대상은 `messages` 가 아니라 뷰 `messages_fts_src` (칼럼 content / tool_name / tool_calls). tool 역할 행은 앞 8,192자만 색인(`FTS_TOOL_CONTENT_PREFIX_CHARS`).
2. `messages_fts_trigram` — `tokenize='trigram'`, 뷰는 role='tool' 제외, source 가 cron/subagent 이거나 `_delegate_from` 인 행 제외. 텍스트 크기의 약 2.6배라 비용이 크다.
3. (선택) `messages_fts_cjk` — 네이티브 토크나이저 `cjk_unicode61`(`native/fts5_cjk/`, 겹치는 바이그램). `load_fts5_cjk_extension` 으로 `$HERMES_HOME/lib/libfts5_cjk.so` 를 로드, 파일이 없으면 비활성.

주석에 남은 동기: trigram 은 3글자 이상이어야 해서 **1~2글자 한/중국어 단어(일본, 구글)가 LIKE 전체 스캔으로 떨어져 수 GB DB 에서 3~6초** 걸렸다.

### 3.2 동기화 [관측]

- `AFTER INSERT / DELETE / UPDATE OF` 트리거 + external-content 의 `'delete'` 명령.
- 트리거는 `state_meta` 의 `fts_rebuild_high_water`/`fts_rebuild_progress` 로 게이트: 행이 색인되는 조건은 `id <= progress OR id > high_water`.
- `FTS_STORAGE_VERSION = 3`: "정렬된 투영 뷰"로 바꿔서 반복되던 **"checksum mismatch"** 를 고쳤다. 즉 색인에 들어가는 투영(어느 행·어느 칼럼)의 경계가 트리거 쪽과 색인 쪽에서 어긋나면 external-content 가 깨진다.
- 지연 조각 재빌드 `fts_rebuild_step`: `BEGIN IMMEDIATE` 안에서 조각을 점유하고 progress 와 행을 같은 트랜잭션에서 갱신. 끝낼 때 `<fts>_docsize` 안티조인으로 경계 청소. 재빌드 중 검색은 색인되지 않은 id 구간에 대해 제한된 LIKE 스캔으로 보충.

### 3.3 검색 파이프라인 [관측]

`_sanitize_fts5_query`:
- 길이 2,048자 상한, 균형 잡힌 따옴표 구문 보호, FTS 특수문자 제거, 매달린 AND/OR/NOT 제거, 하이픈·점·밑줄 포함 토큰은 따옴표로 감쌈, `*` 연타 축약.

라우팅:
- tool 역할 → LIKE
- CJK → cjk-bigram → trigram(토큰당 CJK 3글자 이상) → LIKE
- 라틴 miss → cjk/trigram 재시도 → **OR 완화(OR-relaxed) 재시도**
- `snippet()` + 앞뒤 1메시지 문맥(200자), 필터(source/exclude/role/after/before), 정렬(rank/newest/oldest), 느린 검색 로깅(기본 1000ms).

### 3.4 유지보수 [관측]

- 쓰기 1000회마다 제한된 `'merge'`(`usermerge=2`). `'optimize'` 는 10GB 에서 색인당 9~18초라 일상 경로에서 금지.
- `optimize_fts_storage`, `rebuild_fts` 는 프로세스 간 승인(admission) 아래서만.

### 3.5 FTS 손상 처리 — 가장 가치 있는 부분 [관측]

- `SQLITE_CORRUPT_VTAB` 또는 `fts5:` 가 `messages_fts*` 를 가리키는 오류 → `state_meta.fts_stale` 기록 + **같은 트랜잭션에서 동기화 트리거를 DROP** + 정본 쓰기 재시도 + LIKE 대체 검색으로 계속 서비스("fail-open").
- 살아 있는 경로에서는 **FTS5 `'rebuild'` 를 절대 실행하지 않는다**. 재빌드는 open 시에만, `fts_rebuild_admission` 아래에서.
- 승인 장치: `<db>.fts_rebuild.lock` 파일(flock/msvcrt), 120초, 보유자 기록 JSON `{pid, pidns, start_ticks}`, 보유자가 **확실히 죽었을 때만** orphan fd 를 깨고 진행, 아니면 fail closed. **이유: 두 프로세스가 동시에 재빌드해서 운영 DB 가 깨졌다 (PR #93200).**

**Orbit 시사점 (adopt/adapt)**:
- 정본 vs 파생 분리 규칙은 그대로: "검색이 깨지면 기록은 계속, 검색은 LIKE 로 degrade, 재빌드는 시작 시 단독으로만."
- external-content FTS 는 디스크 절약이 크지만 **트리거와 색인 정의의 투영이 한 곳에 있어야** 한다(뷰 하나로 통일). Orbit 은 처음부터 `FTS_STORAGE_VERSION` 하나만 둔다 [추정].
- 한국어: 아래 §3.6.

### 3.6 한국어 처리 — Orbit 실측 [Orbit 실측]

로컬 Node v22.23.3 의 `node:sqlite` 는 SQLite **3.51.3** 을 내장하고 `ENABLE_FTS5` 가 켜져 있다. `unicode61` 과 `trigram` 모두 동작.

| 실험 | 결과 |
|---|---|
| unicode61, 질의 "프로젝트" vs 문서 "프로젝트에서" | 0건 (조사가 붙은 어절은 다른 토큰) |
| unicode61, 접두 "프로젝트*" | 1건 |
| trigram, 2글자 "일본", "구글" | 0건 (3글자 미만 불가) |
| **앱 레벨 겹치는 바이그램 전처리 + plain unicode61 FTS5 테이블** | "일본", "구글", "프로젝트", "트에서" 모두 1건 |

결론: Hermes 처럼 네이티브 `.so` 토크나이저를 로드할 필요 없이, **색인 전/질의 시점에 한글 구간을 겹치는 2-gram 으로 쪼개 공백으로 이어 붙인 텍스트를 일반 unicode61 FTS 테이블에 넣으면** 1~2글자 한국어 검색이 된다. 런타임 의존성 0·폐쇄망 요건에 맞는다. 비용은 색인 크기 증가(대략 한글 구간 2배)와, 원문 표시용 스니펫을 따로 만들어야 한다는 점(색인 칼럼은 변형 텍스트, 원문은 별도 칼럼) [추정].

---

## 4. 무엇을 언제 기억하고 언제 꺼내나

### 4.1 내장 정선(curated) 기억 [관측·코드]

(`tools/memory_tool.py`, `tools/memory_tool_store.py`)

- 파일: `MEMORY.md`(에이전트 노트·프로젝트/환경 사실, 2,200자) / `USER.md`(사용자 프로필, 1,375자). 항목 구분자 `\n§\n`.
- 동작: add / replace / remove + 원자적 `operations` 배치. 한도는 **배치 최종 결과에만** 검사. 저장소를 전부 비우는 것은 거절. 완전 동일 항목은 no-op. 부분 문자열 매칭(타이포그래피 접기) 후 **항목 전체 교체**. 실패 시 `closest_entries` 힌트. 턴당 통합 실패 3회 상한 후 "더 이상 재시도하지 말 것"이라는 종결 응답.
- 파일 안전: 별도 `.lock` 파일에 대한 fcntl/msvcrt 잠금, 임시 파일 + rename 원자 쓰기, 엄격한 UTF-8-sig 읽기(기존 파일을 못 읽으면 쓰기 거절), **외부 변경 감지**(항목 하나가 전체 한도보다 크면 `.bak.<ts>` 로 보관 후 쓰기 거절).
- 위협 패턴 스캔(`tools/threat_patterns.py`, 범위 all ⊂ context ⊂ strict, 65,536자 상한, 보이지 않는 유니코드 검사)을 쓰기 시점과 **로드 시점** 양쪽에서 수행. 막힌 항목은 스냅샷에서만 `[BLOCKED:...]` 로 대체.
- **얼린 스냅샷(frozen snapshot)**: 세션 시작 시 한 번 렌더링해서 시스템 프롬프트의 volatile 층에 넣는다 (`agent/system_prompt.py:_memory_parts`). 머리말 예: `MEMORY (your personal notes) [67% — 1,474/2,200 chars]`. 세션 중 쓰기는 디스크에는 반영되지만 프롬프트에는 반영되지 않아 접두 캐시가 안정적이다.
- 문서의 경고: 한 Hermes home 당 에이전트 하나만; 기억은 **세션 경계에서만** 효과; 모델이 도구를 호출하지 않고 "저장했다"고 주장하는 경우가 있다.

**Orbit 시사점 (adapt)**: 프로젝트별 기억의 "작은 정선 층"으로 적합. 단 Orbit 은 
- 파일 대신 `node:sqlite` 의 `memory_entries` 테이블 + `kind`(`user`/`project`) + 글자 상한 + `status`(`pending|active|retired`)로 두는 편이 승인 흐름·감사에 유리하다 [추정]. 
- 스냅샷은 "에이전트 실행 시작 시 한 번 렌더링 → 그 실행의 입력 해시로 영수증에 기록"하면, **어떤 기억이 그 판단에 들어갔는지**가 재현된다. Hermes 에는 없는 Orbit 고유의 이점이다 [추정].
- "모델이 저장했다고 거짓말" 문제는 Orbit 에서는 **도구 호출 결과(저장된 id)만 사실로 인정**하는 규칙으로 막는다.

### 4.2 write-approval 게이트 [관측·코드] (`tools/write_approval.py`)

- 설정 `memory.write_approval` / `skills.write_approval`(불리언). 켜져 있으면: 인터랙티브 CLI 메모리 쓰기만 인라인 프롬프트, 그 외에는 **스테이징** `pending/{memory,skills}/<8hex>.json` = `{id, subsystem, action, summary, origin: foreground|background_review, created_at, payload}`.
- 명령: `/memory pending | approve | reject`.
- 스테이징된 replace/remove 는 **전체 `matched_entry` 원문에 못 박힌다(pinned)**: 승인 시점에 그 항목이 바뀌었으면 "stale" 로 승인 거절. 못 박기 이전 형식의 기록은 거절.
- 백그라운드 리뷰 포크는 무인으로는 `add` 만 가능, replace/remove 는 스테이징(`_background_delete_gate`).
- 약점 [관측]: 게이트 모듈을 로드하지 못하면 **fail-open**(승인 없이 진행)으로 문서화돼 있다. 스테이징 자체가 실패하면 쓰기는 손실(안전하지만 조용함).

**Orbit 시사점 (adopt, 단 방향 반전)**:
- 이것이 Orbit 의 **스킬 자동 생성·개선(사람 승인 후 활성)** 과 **접수≠적용** 에 거의 1:1 대응한다. `pending → approved(접수) → applied(적용)` 3단계로 확장: 접수 시 `matched_entry` 해시·tree·정책 해시를 함께 못 박고, 적용 직전에 다시 확인하여 하나라도 달라지면 만료(ORB-6 의 "변경이 바뀌면 옛 답 만료"와 동일 패턴).
- 게이트 로드 실패·스테이징 실패는 **fail-closed**(쓰기 거부 + 사람에게 알림)로 한다.
- 승인자 신원: 비대화형 CLI 가 승인으로 접수되면 안 된다는 Orbit 규칙(CLAUDE.md Key Rules)을 그대로 적용.

### 4.3 백그라운드 리뷰(자동 기억·스킬 제안) [관측·코드] (`agent/background_review.py`, 1340줄)

- 사용자 턴 N=10 마다(`memory.nudge_interval`, `skills.creation_nudge_interval`) **데몬 스레드가 에이전트를 포크**(같은 접두 캐시, 도구 화이트리스트).
- 취소/핸드셰이크는 ABA 안전 실행 토큰, 살아 있는 사용자 턴에 의해 선점(preempt), 선택적으로 더 싼 보조 모델(`auxiliary.background_review`, 다이제스트 재생), `max_input_tokens` 상한, 로컬 GPU 점유 시 연기.
- 프롬프트는 사실을 **정확히 한 저장소로만** 라우팅하라고 지시; 스킬 프롬프트는 사건 서사·부정적 주장·미해결 실패를 스킬에 쓰지 말라고 금지.

**Orbit 시사점 (adapt)**: "N턴마다/일감 종료마다 자동 제안 → 스테이징 → 사람 승인" 루프는 Orbit 담당 에이전트의 하트비트 사이클에 얹기 좋다. 단 Orbit 은 
- 포크하지 않고 **영수증 기반 입력만** 주고(저장소 접근 없음, ORB-13 원칙), 
- 제안은 모두 pending 으로 가고 
- "지적 없음/제안 없음 ≠ 승인" 규칙을 유지.

### 4.4 세션 검색 도구 `session_search` [관측·코드] (`tools/session_search_tool.py`)

- LLM 호출 없음. 모양(shape) 4가지: **discover**(FTS 스캔 300행 → 계통 루트로 중복 제거, cron 강등, kanban/subagent/tool 출처 숨김, 현재 계통 제외(압축·리셋된 경우 예외), 상위 적중 적응형 수화(hydration), 처음/끝 3개 bookend), **scroll**(메시지 id 주변 ±window), **read**(머리 20/꼬리 10, 메시지당 2000자 상한), **browse**.
- 상대 시간 경계("7d"), 다른 프로필 읽기 전용 열기, **세션 id 가 다른 프로필로 새어 들어가지 않음**(#106761).

**Orbit 시사점 (adopt)**: "과거 일감·영수증·결정 카드 검색"을 같은 4가지 모양으로 제공. 계통 루트 중복 제거는 Orbit 의 "같은 일감의 재시도/재발급"을 하나로 묶는 데 쓸 수 있다. 프로젝트 경계(다른 고객사 프로젝트 기억 누설 금지)는 SI/SM 시나리오에서 필수 — Hermes 의 #106761 사고가 같은 위험이다.

### 4.5 외부 기억 provider [관측·코드 + 문서만]

(`agent/memory_provider.py` ABC, `agent/memory_manager.py`)

- 내장 + **외부 최대 1개**. 수명주기 훅: `initialize / system_prompt_block / prefetch / queue_prefetch / sync_turn / on_turn_start / on_session_end / on_session_switch / on_pre_compress / on_memory_write / shutdown`.
- prefetch 는 데몬 스레드에서 8초 타임아웃, 멈춘 동안은 건너뜀. 쓰기는 단일 워커 FIFO 로 직렬화, 종료 시 5초 drain 후 포기한 쓰기를 보고. 사소한 프롬프트 게이트(`TRIVIAL_PROMPT_RE`).
- **provider 로 나가는 모든 데이터는 `redact_for_egress` 로 비밀 제거** (redact_secrets 설정이 꺼져 있어도).
- 회상은 `<memory-context>` 펜스 블록으로 **사용자 메시지의 API 복사본 끝에** 붙인다 (`agent/turn_context.py:compose_user_api_content`). 바이트 안정 재생을 위해 `api_content` 사이드카에 저장. 반복된 회상 불릿 dedupe, 결정적 회상 표시기, `sanitize_context` 가 펜스 태그를 제거, provider 도구 이름이 코어 도구를 가릴 수 없음, 압축 전 체크포인트 API v2 는 fail-closed.
- **Honcho**: repo 에 소스 없음 [문서만]. `honcho.md`, `plugin-catalog/honcho.yaml`, `hermes-honcho-plugin.yaml` 만 있고 구현은 외부 `plastic-labs/honcho`. 문서상 변증(dialectic) 추론, peer card, 주기(contextCadence 1, dialecticCadence 2, dialecticDepth 1~3), recallMode hybrid/context/tools, sessionStrategy per-session/per-directory/per-repo/global. 소스가 없으니 내부 동작은 [모름].
- 코어 트리 안의 provider 는 `plugins/memory/{byterover,retaindb}` 뿐이고, Hermes 는 provider 를 플러그인 카탈로그로 빼는 중 (RetainDB/ByteRover 가 2026-10-15 코어에서 빠짐).
- Holographic(외부): 로컬 SQLite FTS5 사실 저장소 + 신뢰 점수(+0.05/−0.10) + HRR — repo 안에는 없음 [문서만 추정].

**Orbit 시사점**:
- 회상 주입 방식(펜스 블록을 **시스템 프롬프트가 아니라 사용자 메시지 복사본 끝에**, 원문과 분리 저장, 펜스 태그 제거)은 adopt. 시스템 프롬프트 접두를 안정으로 유지 + 회상은 신뢰하지 않는 데이터로 취급하는 두 가지를 동시에 얻는다. Orbit 의 두뇌 칸(claude-code/codex CLI)은 사용자 메시지만 넘길 수 있으므로 오히려 자연스럽다.
- "외부 provider 최대 1개 + egress 비밀 제거" → 두뇌 칸마다 egress 필터(비밀 가리기, ORB-3 의 secrets.ts 재사용) 통과를 의무화.
- Honcho·HRR·신뢰 점수 provider 는 skip (서버 의존·외부).

### 4.6 프로젝트 사실 (컨텍스트 파일) [관측·코드]

- 컨텍스트 파일 우선순위: `.hermes.md` / `AGENTS.override.md` / `AGENTS.md` / `CLAUDE.md` / `.cursorrules` (첫 일치 승), git 루트→cwd 체인 병합, 하위 디렉터리 점진 발견, 보안 스캔은 "warn+load"(경고하고 로드). SOUL.md(정체성)는 `HERMES_HOME` 에서만.
- 시스템 프롬프트 층: stable → context → volatile(스킬 인덱스, MEMORY, USER, provider 블록, 타임스탬프, 런타임 환경).

**Orbit 시사점**: Orbit 은 repo 안 파일을 신뢰하지 않는 원칙(정책은 base 커밋/고정본에서만)이 있으므로, 컨텍스트 파일 자동 로드는 "head 에서 읽지 않는다" 규칙과 충돌할 수 있다. base 커밋의 AGENTS.md/CLAUDE.md 만 읽게 하는 변형 필요 [추정]. 스캔이 "warn+load" 인 점은 Orbit 에서는 "경고 + 사람 승인 전까지 미적용(HOLD)" 로 강화.

### 4.7 타 도구 세션 가져오기 [관측·코드] (`hermes_cli/foreign_sessions.py`)

Claude Code `~/.claude/projects/` jsonl 과 Codex `~/.codex/sessions/` rollout 을 **읽기만** 하고 가져온다: 래퍼 태그 제거, 연속 동일 역할 턴 병합, tool use 는 `[ran tool: x]` 로, 재가져오기 idempotent.

**Orbit 시사점 (adapt)**: Orbit 은 두뇌 칸이 claude-code/codex CLI 이므로 이들의 세션 로그를 **신뢰하지 않는 증거**로 읽어 비용(토큰)·시간 기록에 쓸 수 있다. 단 로그 형식은 버전마다 바뀌므로 "읽지 못하면 비용 미상(unknown)으로 두고 PASS 로 가지 않음".

---

## 5. 압축/요약

### 5.1 기본 동작 [관측·코드·문서]

(`agent/context_compressor.py` 5,852줄, `conversation_compression.py`, `micro_compaction.py`, 문서 `context-compression-and-caching.md`)

- 트리거: 컨텍스트의 50%(창이 512K 미만이면 0.75 하한), 게이트웨이 위생 안전망은 85%. 대략치보다 **공급자 usage 앵커** 우선.
- 보호 구간: 앞 `protect_first_n=3`(첫 압축 후 감소), 뒤 `protect_last_n=20`, `tail_mode: lean`(꼬리 = 창의 2.5%, 10K~25K 토큰 clamp). 이 경우 요약이 세션 로그, **정규식으로 뽑은 앵커 색인(PR 번호, SHA, 경로, 오류)**, 사용자 원문 메시지, `session_search` 복구 포인터를 담는다.
- 오래된 tool 출력부터 제거(`[Old tool output cleared to save context space]`).
- 요약 예산: `_MIN_SUMMARY_TOKENS=2000`, 비율 0.20, 상한 10K.
- 요약 프롬프트(`_build_summary_prompt`, 약 4046줄 근처): 턴은 **데이터이지 지시가 아님**, 비밀 포함 금지, 구조화 섹션(Historical Task Snapshot, Goal, Constraints, Completed Actions, Active State, Blocked, Key Decisions, Errors & Fixes, Resolved Questions, Relevant Files, Critical Context), **PREVIOUS SUMMARY 를 받는 반복 갱신(iterative update)**, 시간 앵커링, FOCUS TOPIC.
- 인계 접두 `SUMMARY_PREFIX`: "[CONTEXT COMPACTION — REFERENCE ONLY]... 마지막 사용자 메시지에만 응답... 기억이 권위".
- LLM 실패 시 **결정적 대체 요약**. 실패 쿨다운 사다리 60→300→900초가 `sessions` 행에 영속(merge-max). fallback streak, ineffective count, overload streak(3회 중단이면 결정적 대체). `_` 접두 메타데이터 키는 와이어에서 제거. `_db_persisted` 마커 계약.

### 5.2 in-place 압축 vs 세션 회전 [관측]

- 기본 `compression.in_place: true`: **같은 세션 id** 에서 살아 있는 목록을 다시 쓰고 옛 행은 소프트 보관(`active=0, compacted=1`). 문서 인용: in-place 가 "세션 회전 버그 군(잃어버린 /goal 상태, 고아 세션, 검색 틈)을 없앴다".
- 레거시 경로는 `parent_session_id` 체인으로 회전하며 `publish_compression_child` 가 부모 종료 + 자식 행 + 인계를 **한 트랜잭션**에서 처리 (`hermes_state_compression.py:246-338`).
- `archive_and_compact` (`hermes_state_messages.py:984`): 압축 시작 시 잡은 **워터마크**(`get_active_message_watermark`)에 대해 커밋. 느린 요약 도중 추가된 행은 같은 트랜잭션에서 압축 집합 뒤에 복제. 임대(lease)를 트랜잭션 안에서 검증.
- 체인 상한: `_CHAIN_CAP` 이 100이었다가 실제 계통을 잘라 1000으로 상향.

**Orbit 시사점**:
- Orbit 의 "컨텍스트 창" 압축은 두뇌 칸이 CLI(claude-code/codex)일 때는 CLI 쪽이 하므로 Orbit 이 직접 할 일이 아니다. Orbit 이 직접 압축을 해야 하는 곳은 (a) 자체 최소 두뇌, (b) **긴 일감 이력을 프로젝트 기억으로 요약**하는 정기 점검(월간 보고서의 재료)이다.
- (a) 에서는 in-place + 워터마크 + 소프트 보관을 채택 (adapt). 세션 회전·parent 체인 방식은 skip.
- 반복 요약 + 앵커 색인은 Orbit 에 잘 맞는다: 앵커를 **git SHA, 이슈 키(ORB-n), 영수증 id, 결정 카드 id** 로 바꾸면 요약이 "근거 포인터"를 잃지 않는다. 요약은 증거가 아니라 **참고용(REFERENCE ONLY)** 으로 표시하고 판정 입력으로는 쓰지 않는다(요약 ≠ 승인).

---

## 6. 동시성·WAL·내구성·손상 복구

### 6.1 쓰기 경로 [관측·코드] (`hermes_state.py:995-1112` `_execute_write`)

- `BEGIN IMMEDIATE`, SQLite 타임아웃 1초 + **앱 레벨 지터 재시도**(처음 2초는 20~150ms, 이후 250ms~1s), 시간 기반 인내심: 일상 20초 / 전사(transcript) 60초 / 활동 하트비트 쓰기 0.5초.
- 콜백은 **멱등**이어야 한다(재시도되므로).
- 잠금 오류는 **텍스트가 아니라 결과 코드**(SQLITE_BUSY/LOCKED, "vtable constructor failed" 포함)로 분류. BEGIN 에서만 IOERR 한 번 재시도.
- 50회 쓰기마다 PASSIVE 체크포인트 (TRUNCATE 는 65K+ 페이지 DB 에서 B-tree 를 깼음, #45383). `journal_size_limit` 64 MiB.
- 읽기 경로: `mode=ro` 연결 풀(파일당 최대 8, 프로세스당 24) + 허가증, fd 여유 게이트, 5초 읽기 busy 타임아웃, WAL 전환 중 ro open 의 ioerr 재시도, 실패 시 writer 잠금으로 degrade.

**Orbit 시사점 (adopt)**: Orbit 실측 [Orbit 실측]에서 `node:sqlite` 는 잠긴 DB 에 대해 `code=ERR_SQLITE_ERROR, errcode=5, errstr="database is locked"` 를 던지므로 **errcode 기반 분류**가 가능하다(텍스트 매칭 불필요). `{timeout:ms}` 옵션과 `{readOnly:true}` 연결도 WAL 중 동작. `node:sqlite` 는 동기 API 이므로 busy 대기 재시도는 이벤트 루프를 막는다 → 쓰기는 전용 워커 하나로 직렬화하는 구조를 권장 [추정]. `wal_checkpoint(PASSIVE)` 는 `{busy, log, checkpointed}` 를 돌려준다.

### 6.2 WAL 정책 [관측·코드] (`hermes_state_wal.py`, `hermes_cli/sqlite_runtime.py:23`)

- 기본 WAL. "locking protocol" / "not authorized" / "disk i/o error"(NFS/SMB/FUSE/ZFS) 시 DELETE 모드로 대체. virtiofs/9p 에서는 WAL 거절.
- **이미 WAL 인 DB 를 살아있는 상태에서 DELETE 로 내리지 않는다**(never live-downgrade) — 일시적 EIO 로 내렸다가 섞인 저널 모드로 손상된 사고.
- `is_sqlite_wal_reset_vulnerable` = SQLite 3.7.0~3.51.2 중 백포트 3.44.6 / 3.50.7 제외. 취약 빌드에서는 WAL 을 켜지 않는다. macOS 는 `checkpoint_fullfsync` + `synchronous=FULL`.

**Orbit 시사점 (adopt)**: 로컬 `node:sqlite` 가 3.51.3 이라 [Orbit 실측] 지금은 안전하지만, Orbit 이 지원할 **Node 22 하위 버전**은 SQLite 가 달라질 수 있다. 시작 시 `select sqlite_version()` 으로 기능 감지 → 취약이면 DELETE 모드 또는 경고(HOLD). 폐쇄망·네트워크 드라이브(사내 공유 폴더에 `.orbit` 를 두는 SI/SM 환경)가 실제로 흔하므로 DELETE 대체 경로는 필수다.

### 6.3 파일 신원·손상 격리 [관측·코드]

- DB inode / `application_id` / WAL 사이드카 세대 추적, `DeletedWalGenerationError`, `StateDbReplacedError`, `StateDbCorruptError`(**끈적한 격리**: 쓰기·재오픈·닫을 때 체크포인트 모두 금지, Py3.12+ 에서는 `SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE`).
- 프로세스 전역 끈적한 건강 래치 `hermes_state_health.py`.
- 0바이트/헤더 불량 DB 는 open 시 격리(quarantine). `sqlite_master` 가 깨졌으면 백업 후 **1회만** 자동 수리(`hermes_state_repair.py`, `_claim_repair_attempt`).
- POSIX 잠금 취소 함정: DB 파일의 아무 fd 든 닫으면 SQLite 의 fcntl 잠금이 취소됨 → OFD 잠금 가드 `hermes_state_lockguard.py` (Windows 에서는 해당 없음 [추정]).
- 테스트 격리 가드: 테스트 프로세스가 운영 `state.db` 를 열면 거절.
- 전사 쓰기 실패 시 `sessions/<id>.jsonl` + 게이트웨이 `pending_messages/` 스풀로 우회 저장.
- 오류 분류 `classify_persistence_error`: locked, compression, compression_closed, turn_lease, corrupt, fts_index, replaced, deleted_wal, disk, session_row_missing, unknown. **손상 표지를 "disk" 보다 먼저 검사**해야 한다("disk image is malformed" 가 "disk" 를 포함하므로). 쉬운 말 문구표 `hermes_state_user_copy.py`.
- 유지보수 명령(`sessions optimize / optimize-storage / prune`, `set-journal-mode`)은 다른 프로세스가 DB 를 잡고 있으면 거절(보유자 스캔, `--force`). `state.db` 를 복사할 때 `-wal`/`-shm` 없이 복사 금지. `state-snapshots/`, `sessions recover --inspect-only`, `sessions repair --check-only`. 문서 `website/docs/developer-guide/state-db-recovery.md`, `user-guide/session-storage-recovery.md`.

**Orbit 시사점**:
- adopt: 손상 격리(끈적한 래치 + 쓰기 금지 + 사람에게 쉬운 말 안내), 헤더 불량 DB 격리, 오류 분류표 + 쉬운 말 문구표(ORB-6 의 카드 문구와 같은 정신), 스냅샷은 `node:sqlite` 의 `backup()` ([Orbit 실측] 모듈에 존재) 로 일관된 사본 생성, `pragma integrity_check`/`quick_check`('ok' 확인).
- adapt: 자동 수리는 Orbit 에서는 "복구 제안 + 사람 승인"으로 낮춘다. 데이터가 영수증·결정 이력이므로 자동 변경은 fail-closed 원칙과 충돌.
- skip: OFD 잠금 가드, WAL 사이드카 세대 추적(`StateDbReplacedError` 류) — Windows 우선 환경에서 비용 대비 효과가 낮고 Orbit 은 DB 파일 하나를 단일 소유 프로세스(담당 에이전트 대장) 가 쓰는 구조를 권장하기 때문 [추정].

### 6.4 임대(lease)와 소유권 [관측·코드]

- `_claim_lease_row` (`hermes_state_compression.py:61`): 오래된 보유자 행 DELETE → `INSERT OR IGNORE` → SELECT 로 확인. holder 문자열에 `pid=` 포함. 회수 조건은 `expires_at < now` **또는** 로컬 PID 가 확실히 죽음(`_compression_lock_holder_process_is_dead`, PID 네임스페이스 인식, **PID 재사용이 살아있는 임대를 훔치면 안 됨**). 갱신은 holder 만 가능(만료 시각 기준 아님), TTL 기본 300초.
- 턴 임대는 계통 루트 키, 만료 유예 청소 86,400초, `SessionTurnLeaseLostError` 로 **fail-fast 펜싱**, 전사 쓰기는 트랜잭션 안에서 임대를 검증 (`_check_transcript_write_guards`).
- 하트비트 (`hermes_state_gateway.py:839-877`): `register_backend_heartbeat`(upsert; `backend_id` 는 프로세스 수명 동안 안정, 재기동이 죽은 전임자의 하트비트를 물려받지 않도록 `started_at` 포함), `clear_backend_heartbeat`(atexit), `prune_stale_heartbeats`(`DELETE ... RETURNING backend_id`, 오래된 행만), `list_backend_heartbeats`. `touch_session_activity` 는 뒤로 가지 않고 약 60초 속도 제한.
- 인계(handoff) 상태기계 (`hermes_state_gateway.py:879-971`) [관측]: `NULL|completed|failed → pending → running → completed|failed`. 
  - `request_handoff`: 진행 중이면 False (`UPDATE ... WHERE handoff_state IS NULL OR IN ('completed','failed')`).
  - `claim_handoff`: `pending → running` 원자 CAS.
  - `fail_handoff(only_states=...)`: 포기하는 대기자는 반드시 `("pending",)` 만 대상으로 CAS — 감시자가 이미 `running` 으로 점유했으면 터미널 상태는 감시자 소유. 그렇지 않으면 대기자가 `failed` 를 쓰고 감시자가 나중에 `completed` 로 덮어써 **split-brain**(사용자는 "게이트웨이 다운"으로 들었는데 실제로는 전달됨).
  - `reclaim_stale_running_handoffs`: 시작 시 `running` 인 행은 **이전 게이트웨이가 죽은 것**이므로 다시 큐에 넣지 않고 **failed 로 종결**한다 — 죽은 게이트웨이가 이미 세션 키를 바꾸고 합성 턴을 보냈을 수 있어 재시도하면 **이중 전달** 위험. `running` 으로 남기면 `request_handoff` 가 영원히 거절하는 독이 됨. 실패 시 경고 로그 + 빈 목록.

**Orbit 시사점 (adopt, 중요)**:
- 이 CAS 상태기계는 Orbit 의 **일감 점유(트래커 일감 집어 위임), 결정 카드 접수→적용, 담당 에이전트 실행 슬롯** 모두에 쓸 수 있는 원형이다. 핵심 규칙 3개: ① 전이는 `UPDATE ... WHERE state IN (...)` 의 rowcount 로 판정, ② 포기하는 쪽은 자기가 본 상태에만 CAS, ③ 시작 시 `running` 고아는 **재시도가 아니라 종결(failed/expired)** — 부수효과가 이미 일어났을 수 있기 때문. 이 ③은 접수≠적용·fail-closed 와 정확히 같은 정신이다.
- 임대 TTL + holder(pid, host) + "살아 있는 PID 를 훔치지 않음" 규칙은 하트비트 설계에 그대로. 다만 Orbit 은 다중 호스트(Docker/SSH 실행 장소)를 가지므로 pid 는 **같은 host 에서만** 사망 판정에 쓰고, 다른 host 는 TTL 만 신뢰한다 [추정].
- 하트비트 `backend_id` 에 `started_at` 을 넣어 재기동 구분 — 채택.

---

## 7. 기능별 요약 판정표

| # | 기능 | 판정 | 한 줄 이유 |
|---|---|---|---|
| 1 | SQLite 상태 DB (sessions/messages/state_meta, source 태그) | adapt | 구조는 채택, 믹스인 16개 규모는 불필요 |
| 2 | 소프트 삭제 플래그(active/compacted) | adopt | 감사 가능·검색 유지 |
| 3 | `system_prompts` 내용주소 dedupe | adopt | 정책/프롬프트 스냅샷 재현에 유용 |
| 4 | 선언형 컬럼 reconcile + 청크 백필 | adapt | 단순화한 버전 |
| 5 | external-content FTS5 + 투영 뷰 | adopt | 디스크 절약, 단 투영 한 곳 |
| 6 | trigram 색인 전 출처 적용 | skip | 비용 2.6배 |
| 7 | 네이티브 CJK 토크나이저 | skip | 폐쇄망·의존성 0 위배 |
| 8 | 앱 레벨 겹치는 2-gram + unicode61 | adapt(신규) | 실측으로 한국어 1~2글자 해결 |
| 9 | 질의 sanitizer + OR 완화 재시도 | adopt | 입력 안전·재현율 |
| 10 | FTS fail-open + `fts_stale` + 재빌드는 open 시 단독 | adopt | 정본/파생 분리 |
| 11 | BEGIN IMMEDIATE + 지터 재시도 + errcode 분류 | adopt | node:sqlite 에서 가능 |
| 12 | PASSIVE 체크포인트, TRUNCATE 금지 | adopt | 대형 DB 손상 사례 |
| 13 | WAL 버전 감지·대체·never-downgrade | adopt | 폐쇄망·공유 폴더 |
| 14 | 손상 격리·끈적한 래치·쉬운 말 안내 | adopt | |
| 15 | 자동 수리 | adapt | 사람 승인 후 |
| 16 | TTL 임대 + holder/pid + 트랜잭션 내 펜싱 | adopt | |
| 17 | 하트비트 테이블 + 스테일 정리 | adopt | |
| 18 | 인계(handoff) CAS 상태기계 + 고아 종결 | adopt | 일감 점유·접수/적용 |
| 19 | 정선 기억 + 얼린 스냅샷 | adapt | 테이블화 + 입력 해시 기록 |
| 20 | write-approval 스테이징 + pinned 원문 | adopt(반전) | fail-closed 로 |
| 21 | 백그라운드 리뷰(자동 제안) | adapt | 영수증 입력, 포크 없음 |
| 22 | session_search 4모양 | adopt | 프로젝트 경계 엄수 |
| 23 | 회상 주입(펜스, 사용자 메시지 복사본) | adopt | |
| 24 | 외부 provider(Honcho 등) | skip | 외부 의존, 소스 없음 |
| 25 | in-place 압축 + 워터마크 | adapt | 자체 두뇌/정기 요약만 |
| 26 | 반복 요약 + 앵커 색인 | adopt | 앵커=SHA/이슈키/영수증 |
| 27 | 타 도구 세션 가져오기 | adapt | 신뢰 못 하는 증거로 |
| 28 | rewind/timeline/display_order | skip | UI 복잡도 |
| 29 | Telegram/게이트웨이 전용 테이블 | skip | 메신저 레인이 따로 |

---

## 8. 함정(pitfalls) 목록 — Hermes 가 겪은 문제

1. **WAL-reset 버그**: SQLite 3.7.0~3.51.2(백포트 3.44.6/3.50.7 제외)에서 위험 → 취약 빌드는 WAL 금지. [관측: `hermes_cli/sqlite_runtime.py:23`]
2. **POSIX 잠금 취소**: DB 의 아무 fd 든 close 하면 SQLite 잠금이 취소됨 → OFD 가드. [관측]
3. **삭제된 WAL 세대 분기(split-brain)**: `DeletedWalGenerationError`. [관측]
4. **FTS 동시 재빌드가 운영 DB 를 깨뜨림** (PR #93200) → 프로세스 간 승인 + 보유자 사망 증명 시에만 깨기. [관측]
5. **손상 후 라이브 체크포인트가 읽을 수 있던 파일을 "not a database"로 만듦** → 끈적한 격리, 닫을 때 체크포인트 금지. [관측]
6. **큰 DB 에서 TRUNCATE 체크포인트가 B-tree 손상** (#45383, 65K+ 페이지) → PASSIVE 만. [관측]
7. **저널 모드 혼합 손상**: 일시적 EIO 로 DELETE 로 내렸다가 → never live-downgrade. [관측]
8. **virtiofs/9p/ZFS/NFS 에서 WAL 문제**: 거절 또는 DELETE 대체. [관측]
9. **external-content FTS 의 'delete' 가 색인에 없는 rowid 에 대해 호출되면 색인이 깨짐** → 트리거 게이트(progress/high_water). [관측]
10. **투영 경계 이동이 "checksum mismatch" 반복** → FTS_STORAGE_VERSION=3, 투영 뷰 정렬. [관측]
11. **모델이 도구 호출 없이 "저장했다"고 주장**. [관측: 문서 경고]
12. **한 home 을 여러 에이전트가 공유하면 기억이 서로 오염/복합**. [관측: 문서 경고]
13. **기억 중독(memory poisoning)이 세션을 넘어 지속** → 로드 시점 위협 스캔, 정규식 스캐너는 보조일 뿐 [추정: 정규식 단독 방어는 불충분].
14. **죽은 PID 가 잡은 잠금이 턴을 막음** → pid 사망 증명 + TTL. [관측]
15. **세션 회전 버그 군**(잃어버린 /goal 상태, 고아 세션, 검색 틈) → in-place 압축. [관측: 문서]
16. **체인 상한 100 이 실제 계통을 잘라냄** → 1000. [관측]
17. **IN 목록 변수 한도** → 900 단위. [관측]
18. **한정 안 된 큰따옴표 식별자가 문자열 리터럴이 됨** → 한정 칼럼명 프로브. [관측]
19. **cron/subagent 어휘가 BM25 회상을 오염** → 색인에서 제외/강등. [관측]
20. **다른 프로필로 세션 id 가 새는 문제** (#106761). [관측]
21. **게이트(write-approval) 모듈 로드 실패 시 fail-open** — Hermes 의 약점. [관측]
22. **한 번에 `optimize` 가 대형 DB 에서 9~18초/색인** → 제한된 `merge` 만. [관측]
23. **수 GB DB 에서 1~2글자 한국어 LIKE 스캔 3~6초** → CJK 바이그램. [관측]
24. **handoff running 고아가 독이 되어 영원히 재요청을 막음 / 재큐잉하면 이중 전달** → 종결(failed). [관측: `hermes_state_gateway.py:927-971`]

---

## 9. Orbit 이식 시 구체 제안 (설계 초안, 추정)

1. **DB 구성**: 프로젝트마다 `.orbit/state.db` 하나(담당 에이전트 대장은 전역 DB 하나). 프로젝트 간 기억 누설 방지를 위해 파일 경계로 분리(Hermes 의 프로필=파일 하나와 동일). 질문 열림: 전역 1개 vs 프로젝트별 N개 (§10).
2. **테이블 최소 집합**: `meta(key,value)`, `events`(append-only 정본: 영수증·결정 카드·접수/적용·하트비트 이력, 이벤트 해시 포함), `memory_entries(id, kind, text, status, pinned_hash, created_at)`, `pending_writes(id, subsystem, action, payload_json, matched_hash, origin, created_at, decided_at, decided_by)`, `leases(key PK, holder, host, pid, acquired_at, expires_at)`, `heartbeats(agent_id, host, pid, started_at, last_heartbeat)`, `search_docs` + FTS5(`search_fts`, 한글 2-gram 전처리).
3. **쓰기 직렬화**: 프로세스당 하나의 DB 쓰기 워커. `BEGIN IMMEDIATE` + errcode 5/6 지터 재시도(시간 예산). 콜백 멱등.
4. **기억 승인**: 모든 기억·스킬 쓰기는 `pending_writes` 로 먼저. `matched_hash`(= replace/remove 대상 원문 해시) + tree/정책 해시를 못 박아 적용 직전 재확인. 게이트 실패 = 거부(fail-closed).
5. **검색 degrade**: FTS 오류 → `fts_stale` 표시 + LIKE 대체 + 사람에게 한 줄 알림. 재빌드는 `orbit memory reindex` 명령(다른 보유자가 있으면 거절)으로만.
6. **스냅샷/복구**: `backup()` 기반 `orbit state snapshot`, `integrity_check`, 헤더 불량 시 격리 + 복구 제안.
7. **회상 주입**: 두뇌 칸 입력(사용자 메시지)에 `<memory-context>`(신뢰하지 않는 데이터 표시) 펜스로 덧붙이고, 주입한 기억 id 목록과 입력 해시를 영수증에 남긴다.
8. **egress 필터**: 두뇌 칸으로 나가는 기억·요약은 ORB-3 의 비밀 가리기를 통과.

---

## 10. 열린 질문 / 미확인 [모름]

- 읽지 못한 파일: `hermes_state_dbfile.py`(849줄), `hermes_state_lockguard.py`, `hermes_state_repair.py`(1160줄), `hermes_state_portability.py`(내보내기/가져오기 상한: 500 세션, 세션당 10K 메시지, 합계 50K, 5MB/25MB), `hermes_state_registry.py`, `hermes_state_holders.py`, `hermes_state_usage.py`(비용 회계), `micro_compaction.md`, `memory-provider-plugin.md`, `agent/curator.py`(스킬 레인), `agent/context_engine.py`. 이들의 내부 동작은 이 보고서에서 [모름] 으로 둔다.
- Honcho 구현은 repo 에 없다(문서·카탈로그 yaml 만). 변증 추론의 실제 알고리즘은 [모름].
- `node:sqlite` 를 메인 이벤트 루프에서 동기로 쓸지, `worker_threads` 로 분리할지는 Orbit 쪽 결정 사항. FTS 질의가 무거워질 때 이벤트 루프 점유 위험이 있다 [추정].
- 프로젝트별 DB vs 전역 DB 하나, 기억 글자 상한 값(Hermes 2,200/1,375 는 영어 기준이며 한글은 토큰당 글자 수가 달라 재측정 필요 [추정]).
- 한글 겹치는 바이그램 vs trigram 병행 여부, 색인 크기 실측(대용량 SI/SM 이력에서).
- 폐쇄망 환경에서 구버전 Node 22.x 의 내장 SQLite 버전 분포 — WAL 취약 구간에 걸리는 빌드가 실제로 있는지.
- Windows 에서 `BEGIN IMMEDIATE` 대기 중 antivirus 파일 잠금으로 인한 `SQLITE_BUSY` 빈도 (Hermes 가 POSIX 중심이라 Windows 사례는 repo 에서 얻기 어려움) [모름].
- 승인 UX: Orbit 은 대화형 터미널·localhost 웹(ORB-14) 중 어디서 `pending_writes` 를 승인하게 할지, 비대화형 신원 문제(ORB-6 규칙)와의 정합.

---

## 11. 증거 색인 (파일:줄)

| 주제 | 위치 |
|---|---|
| 스키마 버전/SCHEMA_SQL/지연 색인 | `<hermes>/hermes_state_common.py:283`, `:372-632`, `:635-742` |
| 쓰기 경로 | `<hermes>/hermes_state.py:995-1112` |
| 최근 목록 쿼리 마감 | `<hermes>/hermes_state.py:1311` |
| 임대 점유 | `<hermes>/hermes_state_compression.py:61` |
| 압축 자식 발행(원자) | `<hermes>/hermes_state_compression.py:246-338` |
| archive_and_compact | `<hermes>/hermes_state_messages.py:984` |
| 하트비트 + 인계 상태기계 | `<hermes>/hermes_state_gateway.py:839-971` |
| WAL 취약 판정 | `<hermes>/hermes_cli/sqlite_runtime.py:23` |
| FTS/검색/재빌드 | `<hermes>/hermes_state_fts.py`, `hermes_state_search.py` |
| 손상 격리/수리 | `<hermes>/hermes_state_health.py`, `hermes_state_repair.py`, `hermes_state_errors.py`, `hermes_state_user_copy.py` |
| 정선 기억 | `<hermes>/tools/memory_tool.py`, `tools/memory_tool_store.py`, `tools/threat_patterns.py` |
| write-approval | `<hermes>/tools/write_approval.py` |
| 백그라운드 리뷰 | `<hermes>/agent/background_review.py` |
| 세션 검색 | `<hermes>/tools/session_search_tool.py` |
| provider 계층 | `<hermes>/agent/memory_provider.py`, `agent/memory_manager.py`, `agent/turn_context.py` |
| 압축 | `<hermes>/agent/context_compressor.py`, `conversation_compression.py`, `micro_compaction.py` |
| 시스템 프롬프트 층 | `<hermes>/agent/system_prompt.py` (`_memory_parts`) |
| 타 도구 세션 가져오기 | `<hermes>/hermes_cli/foreign_sessions.py` |
| 복구 문서 | `<hermes>/website/docs/developer-guide/state-db-recovery.md`, `user-guide/session-storage-recovery.md` |

(줄 번호는 조사 당시 HEAD 3b63f7b0 기준이며, 일부 줄 번호는 근사치로 "근처"라고 표기했다.)

---

## 12. Orbit 쪽에서 직접 돌려 본 확인 (Hermes 사실 아님) [Orbit 실측]

- 로컬 Node v22.23.3 내장 SQLite 3.51.3 (WAL-reset 안전 구간). 컴파일 옵션: ENABLE_FTS5, FTS3, DBSTAT_VTAB, MATH_FUNCTIONS, SESSION, THREADSAFE=1.
- FTS5 `unicode61`, `trigram` 모두 `node:sqlite` 에서 동작.
- 한국어: §3.6 표 참조.
- `journal_mode=wal` 가능. 두 번째 연결의 `BEGIN IMMEDIATE` 는 첫 연결이 쓰기 잠금을 잡은 동안 `code=ERR_SQLITE_ERROR, errcode=5, errstr="database is locked"` 를 던짐.
- `{readOnly:true}` 연결이 WAL 중에도 읽기 가능. `{timeout:ms}` 옵션 존재. `wal_checkpoint(PASSIVE)` 는 `{busy, log, checkpointed}` 반환.
- 모듈 export: `DatabaseSync, StatementSync, constants, backup`. 메서드: `enableLoadExtension/loadExtension/createSession/applyChangeset/function/aggregate`. **progress handler / interrupt 없음.**
- `pragma integrity_check` / `quick_check` 가 `'ok'` 반환.
- 위 실험은 메모리/임시 DB 에서만 했고 정리했다. <orbit> 에는 쓰지 않았다.
