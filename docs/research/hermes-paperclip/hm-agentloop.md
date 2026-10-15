# hm-agentloop — Hermes Agent 의 에이전트 루프 · 프로바이더 · 도구 호출 역공학 리포트

작성일 2026-10-13 · 레인 hm-agentloop · 대상 repo `hermes-agent` (git HEAD `3b63f7b0 fix(install): Windows installs under a long profile path...`)
읽은 위치: `<scratch>/ref/hermes-agent` (이하 `<H>`). 모든 증거 경로는 `<H>` 기준 상대 경로 `path:줄`.

읽는 법
- **[관찰]** 코드·문서에서 직접 확인함. **[추정]** 코드에서 합리적으로 읽히지만 실행으로 확인 못 함. **[미확인]** 보지 못함 — 통합 때 실측 필요.
- 방법: 대상 repo 는 읽기만 했고 설치·빌드·실행은 하지 않았다. 내려받은 코드는 신뢰하지 않는 데이터로 다뤘다. 일반 소스 repo 분석이라 REA(바이너리 역공학) 도구는 쓰지 않고 소스를 직접 읽었다.
- Orbit 제약(판정 기준): 런타임 의존성 0(Node 22 내장만, `node:sqlite` 허용) · 호스트 독립·폐쇄망 · fail-closed(기본 HOLD) · git 객체 중심 증거 · 접수≠적용 · 자식 프로세스에 비밀 안 넘김.

---

## 0. 쉬운 말 요약 (ELI5)

Hermes 는 "AI 가 일하다가, 도구(파일 읽기·명령 실행 등)를 부르고, 결과를 받아 다시 생각하는" 돌림을 파이썬으로 아주 두껍게 만든 물건이다. 핵심은 세 겹이다.

1. **돌림판(루프)**: 사용자 말 → 모델 호출 → 도구 부르면 실행하고 결과를 대화에 붙여 다시 호출 → 글로만 답하면 끝. 횟수 상한(예산)이 있고, 같은 짓을 반복하면 경고하고 막는다.
2. **어댑터(프로바이더)**: 모델 회사마다 말투(요청·응답 모양)가 달라서, 중간에 "통역사"를 두고 안쪽은 늘 한 가지 모양(OpenAI 식 메시지 + 정규화된 응답)으로만 일한다. 모델 호출이 실패하면 "왜 실패했는지"를 28가지쯤으로 분류해 재시도·키 교체·다른 모델로 갈아타기를 정한다.
3. **안전장치**: 위험한 명령 승인 층, 환경변수에서 비밀 벗기기, 비상정지 파일(ESTOP), 위임 깊이 제한. 다만 문서가 스스로 말하듯 **진짜 방어선은 OS(컨테이너 등)** 이고 나머지는 휴리스틱이다.

Orbit 에게 쓸모 있는 것은 (가) 최소 두뇌를 만들 때 베껴도 되는 **얇은 규칙들**(도구 호출 검증 사다리, 저장 후 실행, 반복 가드, 비용 unknown ≠ 0, 비상정지)과 (나) Hermes 를 **두뇌 칸에 꽂을 때의 정확한 호출 방법과 함정**(`-z` 는 YOLO, `chat -q --format stream-json` 이 안전한 기본, ACP 는 건건이 승인 왕복, 모델 override 가드)이다. Hermes 전체(메신저·플러그인·프로필 다중화)를 가져오는 건 Orbit 의 "의존성 0·폐쇄망" 원칙과 맞지 않아 skip.

---

## 1. 구조 개요 [관찰]

- 언어: Python 본체 + 선택 Node TUI/Electron. 설계 원칙은 `AGENTS.md`, `agent/AGENTS.md` 에 선언: (1) **프롬프트 캐시는 신성** — 시스템 프롬프트는 바이트 단위로 안정, 컨텍스트를 바꾸는 유일한 합법 수단은 압축. (2) **좁은 허리** — 코어는 좁게, 기능은 플러그인·스킬·MCP 로.
- `run_agent.py` 는 얇은 파사드(`AIAgent`, 생성자 인자 약 60개). 실제 루프는 `agent/conversation_loop.py::run_conversation`(`:1709`) 이며 `agent/turn_*.py` 단계로 쪼개져 있다. 단계 간 상태는 `_LoopState` 데이터클래스(`conversation_loop.py:1381`) 하나로 주고받고, `_run_phase`(`:1476`)가 각 단계의 판정 `{action: continue|break|return}` 을 받아 돈다.
- 한 턴의 흐름: preflight → 요청 조립 → API 재시도 루프(`_run_api_retry_loop`, `:1497`) → 응답 정규화 → (도구 호출이면) 도구 라운드 / (글이면) 종료 후보 → 정지 게이트 → `finalize_turn`.
- 메시지는 OpenAI 형식(system/user/assistant/tool). **역할 교대는 엄격** — 잘못된 도구 배치는 user 메시지가 아니라 tool 역할 오류 행으로 답한다.

---

## 2. 기능별 분석

### F1. 루프 골격과 반복 예산 + 유예 호출 (grace call)

- **무엇을 하나**: 모델이 도구를 부르는 동안 최대 N 번까지만 돈다. 예산이 다 되면 도구 없이 한 번 더 호출해서 "지금까지 한 일 요약"을 받아낸다.
- **구현** [관찰]:
  - 루프 조건 `(api_call_count < max_iterations and iteration_budget.remaining > 0) or _budget_grace_call` — `agent/conversation_loop.py:1649`.
  - `IterationBudget` 은 스레드 안전 `consume()/refund()` — `agent/iteration_budget.py:25,34,42`. 프로그램식 도구(`execute_code`)만 부른 라운드는 환불 — `agent/turn_tool_round.py:197-200`.
  - 소진 시 `_handle_max_iterations` 가 도구 없는 요청 1회로 요약을 받음, 종료 사유는 `max_iterations_reached(n/m)` — `agent/turn_finalizer.py:124-171`.
  - 부모 기본 상한은 500, 서브에이전트는 기본 50(`delegation.max_iterations`; `tools/delegate_tool.py:105` 에 `DEFAULT_MAX_ITERATIONS = 250` 도 보임 — 두 값이 어느 경로에 쓰이는지는 [미확인]).
  - 컨텍스트 압력 중간 경고는 "모델이 일찍 포기하게 만든다"는 이유로 제거됨(`agent/turn_iteration_prep.py` 주석).
  - 벽시계 예산은 `--run-budget SECONDS`(80% 지점에 마무리 안내) — 반복 예산과 별개 [관찰].
- **Orbit 매핑**: 최소 두뇌의 루프 상한. ORB-12(에이전트 위임)의 "중단/예산" 입력. 담당 에이전트 대장의 일감 1건당 한도로 연결.
- **판정: adopt (상한 값은 조정)** — 500 기본값은 Orbit 에 너무 후하다. 기본은 작게(예: 30~50 턴) + 벽시계 한도를 **둘 다 필수**로 하고, 한도 초과는 PASS 가 아니라 **HOLD(사유: budget_exhausted)** 로 기록. 유예 호출은 "요약 받기"에만 쓰고 그 요약을 성공 근거로 쓰지 않는다.
- **함정**: 유예 호출 요약은 모델이 지어낸 서술일 수 있다 → 영수증 근거가 되어선 안 됨.

### F2. 턴 결과 사전과 "완료" 정의

- **무엇을 하나**: 한 번의 에이전트 실행이 어떻게 끝났는지를 하나의 사전(dict)으로 돌려준다.
- **구현** [관찰]: `agent/turn_finalizer.py:687-721` 키 — `final_response, messages, api_calls, completed, turn_exit_reason, failed, partial, interrupted, model, provider`, 토큰·비용 키, `service_tier`, `session_id`, 있을 때만 `error`/`guardrail`.
  - `completed = final_response is not None and not failed and not interrupted and (api_call_count < max_iterations or turn_exit_reason startswith "text_response(")` — `turn_finalizer.py:588-592`. 즉 **예산을 다 쓰고 글로 끝난 것만 완료**로 치고, 예산 고갈 요약은 완료가 아니다.
  - `turn_exit_reason` 값(열거 아닌 문자열): `text_response(finish_reason=...)`, `max_iterations_reached(n/m)`, `interrupted_by_user` / `interrupted_by_system(issuer)`, `guardrail_halt`, `pending_tool_result`, `session_persistence_failed`, `context_compression_timeout`, `all_retries_exhausted_no_response`, `empty_response_exhausted`, `repeated_outer_errors(...)` 등.
- **Orbit 매핑**: 두뇌 칸의 `BrainResult.exitReason`. 유한 열거(리터럴 유니온)로 만들어 영수증·결정 카드의 "빈틈" 칸으로 그대로 올릴 수 있다.
- **판정: adopt** — 문자열 자유형이 아니라 **닫힌 리터럴 유니온**으로. "completed"는 두뇌 자기 보고일 뿐이므로 Orbit 쪽 검증(경로 E 의 종료 도구 계약, 3.7 절 참고)과 분리해 `claimedDone` 으로 이름 붙인다.
- **함정**: Hermes 도 `turn_exit_reason` 이 한때 `code="unknown", retryable=True` 로 뭉개졌다는 주석이 있다(`turn_finalizer.py:579` 인근) → 사유는 처음부터 구분해 둘 것.

### F3. 도구 호출 검증 사다리

- **무엇을 하나**: 모델이 만든 도구 호출이 이상해도 루프가 죽지 않게, 단계별로 고치거나 오류를 돌려준다.
- **구현** [관찰] `agent/turn_tool_validation.py`:
  - 모르는 도구 이름 → 자동 보정 시도. 유효한 호출이 하나도 없으면 오류 tool 결과를 돌려주고 **3회 연속이면 부분 종료**. 섞인 배치는 잘못된 호출에만 오류.
  - 인자 JSON 이 깨지면 3회 재시도 후 복구용 tool 결과.
  - 인자가 `}`/`]` 로 안 끝나면 **잘림(truncated)으로 보고 실행 거부**(부분 종료).
  - 빈 인자는 `{}`. 중복 tool_call id 는 유일화.
  - 중복 호출 제거, `delegate_task` 호출 수 상한.
- **Orbit 매핑**: 최소 두뇌의 도구 디스패처. 잘림 인자 거부는 "읽지 못한 답을 지적 없음으로 보지 않는다"(ORB-13 원칙)와 같은 결.
- **판정: adopt** — 그대로 규칙표로 옮긴다. 특히 **잘린 인자는 절대 실행하지 않는다**는 fail-closed 규칙은 필수. 이름 자동 보정은 adapt(허용 목록 안에서만, 보정했다는 사실을 기록).
- **함정**: 이름 자동 보정이 틀린 도구로 이어질 수 있음 → 보정 이력을 영수증에 남길 것.

### F4. 저장 후 실행 (persist-before-execute)와 실패 턴 닫기

- **무엇을 하나**: 도구를 실행하기 **전에** 그 호출 의도(assistant tool_call 행)를 세션 DB 에 먼저 적는다. 적지 못하면 그 턴을 끝낸다. 실패한 턴은 Hermes 가 쓴 assistant 행으로 닫아 대화가 user 행으로 끝나지 않게 한다.
- **구현** [관찰]: `agent/turn_tool_round.py:147,171` (`session_persistence_failed`), `agent/conversation_loop.py:1813` `_close_durable_failed_turn`. `turn_finalizer.py:727` 에서 `session_persistence_failed` 를 별도 오류로 표면화.
- **Orbit 매핑**: Orbit 의 "접수≠적용"·영수증 원장과 정확히 같은 철학 — "하기 전에 하려는 것을 적는다". ORB-12 위임 때 도구 실행(= worktree 변경) 직전 의도 레코드를 남기는 근거.
- **판정: adopt** — 가장 가치 큰 규칙 중 하나. 최소 두뇌의 도구 라운드에 `intent → (실행) → outcome` 2행 기록을 강제하고, 의도 기록 실패 시 실행 금지.
- **함정**: 크래시 후 "의도만 있고 결과 없음" 행을 복구하는 규칙이 필요(Hermes 도 `pending_tool_result` 종료 사유를 둠, `turn_finalizer.py:560`). Orbit 은 재시작 시 이런 행을 `unknown → HOLD` 로 올려야 한다.

### F5. 도구 루프 가드레일 (반복·무진전 감지)

- **무엇을 하나**: 모델이 같은 도구를 같은 인자로 계속 실패하거나, 아무 진전 없이 돌고 있으면 경고 → 차단 → 정지.
- **구현** [관찰] `agent/tool_guardrails.py`:
  - 서명 = 도구 이름 + 인자를 정규화(키 정렬 JSON)한 SHA-256 (`:174`, `:623`).
  - 임계값 기본(`:124-129`): 같은 호출 실패 경고 2/차단 5, 같은 도구 실패 경고 3/정지 8, 무진전 경고 2/차단 5. 같은 호출 연속 3회 안내, 사이클 감지(주기 ≤4, 기록 64).
  - 파일을 실제로 바꾼 성공 호출(`PROGRESS_RESET_TOOL_NAMES`, `file_mutation_result_landed`)은 실패 카운트 리셋(`:62`, `:420`).
  - 한 턴 상한: 웹검색 50, 서브에이전트 50. 바이트 동일한 512자 이상 결과는 참조 스텁으로 압축.
  - **hard stop 은 무인(unattended) 플랫폼에서 기본 ON** — `_ATTENDED_PLATFORMS = {cli, tui, desktop, acp, subagent, api_server}` 밖이면 켜짐(`:85-97`).
- **Orbit 매핑**: 담당 에이전트가 사람 없이 도는 상황 = 무인. 최소 두뇌와 Hermes 어댑터 양쪽의 바깥 감시자로 쓸 수 있다(두뇌 내부에 없어도 Orbit 이 stream 에서 같은 서명을 세면 됨).
- **판정: adopt** — 알고리즘은 작다(해시+카운터). 무인이 기본 hard stop 이라는 점도 fail-closed 와 일치. 임계값은 설정표로.
- **함정**: 정지 결과를 "실패"가 아니라 `guardrail_halt` 로 구분해야 대시보드에서 "막힘" 알림으로 연결된다.

### F6. 정지 게이트 (stop gates) — "다 했어요"를 곧이곧대로 받지 않기

- **무엇을 하나**: 모델이 글로 답하며 끝내려 할 때, 조건이 안 맞으면 그 답을 임시 행으로 남기고 **합성 user 메시지로 한 번 더 재촉**해 계속 돌게 한다.
- **구현** [관찰] `agent/turn_stop_gates.py:105-177`:
  - 순서: ① verify-on-stop(검증 없이 종료 시도 시 검증 요구) → ② `pre_verify` 플러그인 훅(코드 수정 뒤) → ③ 칸반 워커 종료 도구 가드(`kanban_complete`/`block`/`request_review` 없이 끝내려 하면 재촉).
  - 재촉 행은 `_verification_stop_synthetic` 같은 플래그가 붙은 user 행. 답변은 "예산 고갈 시 대체 답"(`pending_verification_response`)으로만 보관, `final_response` 는 비워 에러 종료와 구분(`:119-130`).
  - 재촉 횟수에 상한이 있다(`max_verify_nudges`, 칸반은 1~2회 — `:79-82` 주석).
  - 주변 단계(`agent/turn_final_response.py:1-80`): 빈 응답/생각만 있는 응답 복구, 의도 선언만 하고 멈춘 응답의 이어가기, 길이 초과 이어붙이기, 도구 호출 누락 재프롬프트, 임시 스캐폴딩 행 제거 후 최종 flush, 폭주 반복 감지(`is_runaway_repetition`).
- **Orbit 매핑**: Orbit 의 핵심 철학("지적 없음 ≠ 승인")의 반대편 거울 — **"두뇌가 끝냈다고 말함 ≠ 끝남"**. Orbit 판 정지 게이트 = 두뇌가 종료를 선언하면 **정책의 검사(ORB-3 러너)를 base 정책으로 돌려 영수증을 만들고**, 실패하면 최대 N 회 재촉(실패 로그 요약을 새 입력으로), 그래도 안 되면 HOLD.
- **판정: adapt** — 재촉은 모델 설득이므로 Orbit 은 "재촉 횟수 상한 + 최종 판정은 영수증"으로만. 재촉 문구는 두뇌 자유 서술이 아니라 검사 결과의 구조화 요약.
- **함정**: 재촉 행도 user 역할이라 감사 로그에서 "사람 말"과 구분되도록 플래그가 필수(Hermes 는 `_..._synthetic` 플래그로 구분). Orbit 도 합성 입력을 사람 입력과 섞어 기록하면 안 됨.

### F7. 실패 분류기 · 재시도 · 폴백 체인

- **무엇을 하나**: 모델 호출 실패를 원인별로 나눠 "그냥 재시도 / 압축 후 재시도 / 키 교체 / 다른 모델로 갈아타기 / 포기"를 정한다.
- **구현** [관찰]:
  - `agent/error_classifier.py`: `FailoverReason`(`:34`, 약 28 값 — auth, auth_permanent, billing, rate_limit, upstream_rate_limit, overloaded, server_error, timeout, context_overflow, payload_too_large, model_not_found, model_entitlement, content_policy_blocked, incomplete_response, format_error, role_alternation …) → `ClassifiedError`(`:70`)의 힌트 4개 `retryable`, `should_compress`, `should_rotate_credential`, `should_fallback`(`:81-84`). 판정표는 모듈 상수(`_V_BILLING` 등, `:464-489`)로 선언적.
  - `agent/retry_utils.py`: 지터 백오프 + `Retry-After` 파싱.
  - 폴백 체인 `fallback_providers`: 401/403/404 즉시, 429/5xx 는 재시도 소진 후. **서브에이전트·보조 호출에는 적용 안 함.**
  - 키 풀 전략 4종(fill_first, round_robin, random, least_used — `agent/credential_pool.py`). 키를 돌리면 프로바이더 프롬프트 캐시가 리셋됨.
  - `agent/deadline.py`(`clamp_timeout`, `run_bounded_*`)로 모든 대기에 상한.
- **Orbit 매핑**: 최소 두뇌의 LLM 호출층. 폐쇄망에서는 폴백 체인이 "다른 로컬 모델"이 될 수 있음.
- **판정: adapt** — 분류표(원인 → 4개 힌트)는 채택. 28개 전부는 과하고, Orbit 은 8~10개(auth, billing, rate_limit, overloaded, timeout, context_overflow, content_policy, format_error, unknown)로 시작. **미분류는 retryable=false(fail-closed)** 로. 키 풀·키 로테이션은 skip(단일 키로 충분, 비밀 취급 면적 증가).
- **함정**: `billing` 이 나오면 재시도 대신 즉시 HOLD + 알림(예산 소진 알림과 연결). 폴백은 비용·데이터 경계(어느 회사 서버로 가는지)를 바꾸므로 **폴백 후보를 사용자가 명시 허용한 목록으로 제한**해야 한다.

### F8. 프로바이더 프로파일과 트랜스포트 정규화

- **무엇을 하나**: 모델 회사별 차이를 "선언형 프로파일 + 변환기"로 흡수하고, 안쪽 루프는 한 가지 모양만 본다.
- **구현** [관찰]:
  - `providers/base.py:42` `ProviderProfile` 데이터클래스 — name, api_mode, aliases, env_vars, base_url, `auth_type`(api_key | oauth_device_code | oauth_external | copilot | aws_sdk | external_process, `:65`), fallback_models, default_aux_model, supports_vision, 외부 프로세스형(`:111`)의 process_command/args. 훅: `prepare_messages`(`:195`), `build_extra_body`(`:203`), `build_api_kwargs_extras`, `create_client`, `fetch_models`, `classify_api_error`, `supported_reasoning_efforts`.
  - 약 40개 프로바이더 플러그인이 `plugins/model-providers/<name>/`(`__init__.py` 에서 `register_provider` + `plugin.yaml`). 사용자 덮어쓰기는 `$HERMES_HOME/plugins/model-providers/`.
  - `agent/transports/base.py:12` `ProviderTransport` ABC — `convert_messages`, `convert_tools`, `build_kwargs`, `normalize_response`. 정규화 타입 `agent/transports/types.py`: `ToolCall{id,name,arguments(JSON 문자열),provider_data}`(`:16`), `Usage`(`:46`), `NormalizedResponse{content,tool_calls,finish_reason(stop|tool_calls|length|content_filter),reasoning,usage,provider_data}`(`:61`).
  - api_mode 3종 `chat_completions`, `codex_responses`, `anthropic_messages`(+bedrock, 선택적 `codex_app_server`). 결정 순서: 명시 인자 → 프로바이더 감지 → base URL 휴리스틱 → 기본 `chat_completions`.
  - 런타임 해석 우선순위: 요청 명시 → config.yaml → env → 기본값(`hermes_cli/runtime_provider.py`).
  - **키 스코핑**: 각 프로바이더 키는 그 프로바이더 base URL 로만 간다. `provider: custom` 은 OpenAI 호환 엔드포인트(Ollama·LM Studio 등 로컬 포함) 아무거나.
  - Anthropic 변환기(`agent/anthropic_message_convert.py`): 병렬 `tool_result` 블록을 하나의 user 메시지로 합침, 인접 규칙을 어긴 고아 tool_use/tool_result 제거, 빈 텍스트 블록에 자리표시자, `cache_control` "system_and_3"(4 브레이크포인트, TTL 5m/1h).
  - **최소 컨텍스트 64,000 토큰** — 더 작은 모델은 거절(`agent/model_metadata.py:272` `MINIMUM_CONTEXT_LENGTH`).
- **Orbit 매핑**: 최소 두뇌의 "LLM API 직접" 층. 제로 의존성이므로 Node `fetch` 로 OpenAI 호환(chat completions) + Anthropic messages 두 트랜스포트만.
- **판정: adapt** — `NormalizedResponse` 모양(content/tool_calls/finish_reason/usage)과 "키는 자기 base URL 로만" 규칙은 채택. 프로파일 40개·플러그인 레지스트리·OAuth 변형은 skip. 처음엔 `openai-compatible`(로컬 포함) + `anthropic` 두 프로파일만, 설정은 JSON 선언형.
- **함정**: 64K 최소 컨텍스트 거절은 로컬 소형 모델을 쓰려는 폐쇄망 사용자에게 걸림돌 → Orbit 은 최소값을 설정 가능하게 하되 "작은 창에서는 압축 의존 → 신뢰도 낮음" 표시를 영수증에 남긴다. 변환기의 "고아 tool 블록 제거"는 대화를 조용히 바꾸는 동작이므로 로그 필수.

### F9. ACP 클라이언트 — 외부 에이전트 CLI 를 "두뇌"로 쓰는 법 (+ 텍스트 `<tool_call>` 폴백)

- **무엇을 하나**: Hermes 가 `copilot --acp` 같은 외부 에이전트 CLI 를 자식 프로세스로 띄워 JSON-RPC(ACP)로 대화한다. 도구 호출 채널이 없는 두뇌를 위해, 도구 스키마를 프롬프트에 글로 넣고 응답에서 `<tool_call>{...}</tool_call>` 블록을 파싱해 되돌린다.
- **구현** [관찰] `agent/copilot_acp_client.py`, `agent/acp_openai_bridge.py`, `plugins/model-providers/copilot-acp`:
  - NDJSON JSON-RPC 2.0. `initialize {protocolVersion:1, clientCapabilities:{fs:{readTextFile,writeTextFile}}, clientInfo}` → `session/new {cwd, mcpServers:[]}` → sessionId → `session/prompt {sessionId, prompt:[{type:"text",text}]}`. 스트림은 `session/update` 알림(`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `usage_update` …).
  - 서버→클라 요청: `session/request_permission`(Hermes 클라이언트는 `{outcome:{outcome:"cancelled"}}` 로 답함 → 외부 CLI 의 도구 권한 요청을 **거절**), `fs/read_text_file`·`fs/write_text_file`(경로는 절대경로이고 세션 cwd 안이어야 함, `:250-276`).
  - 시작 전 `--help` 에서 `--acp` 플래그를 찾아 프로빙, 없으면 빨리 실패(`:84-108`, `:351`) — 안 그러면 자식 타임아웃만큼 기다림.
  - 도구 스키마 텍스트 주입 문구: "도구를 쓰려면 반드시 `<tool_call>{...}</tool_call>` 블록으로 OpenAI function-call 모양 JSON 을 출력" (`:50`).
  - 세션 전체에 하나의 시간 예산(initialize + session/new + prompt)(`:406`).
  - 자식 env 는 `hermes_subprocess_env(inherit_credentials=True)` — 즉 **자격 증명을 자식에 상속**.
- **Orbit 매핑**: 두뇌 칸 규격의 실마리. claude-code/codex 를 이미 ORB-13 이 CLI 로 부르는 것과 같은 계열 — ACP 는 "프로세스 하나로 여러 CLI 를 같은 규격으로" 만드는 표준 후보.
- **판정: adapt** — (a) 텍스트 `<tool_call>` 폴백은 **최소 두뇌가 도구 채널 없는 로컬 모델을 지원할 때** 쓸 수 있으나 파싱 실패 = 지적 없음이 아니라 HOLD. (b) ACP 클라이언트를 Node 에서 직접 쓰는 건 NDJSON 라인 파서 정도라 의존성 0 으로 가능(약 수십 줄 규모 [추정]). (c) `request_permission` 에 "취소"로 답하는 기본값은 fail-closed 로 좋다. 단 자식에 자격 증명 상속은 Orbit 규칙("자식에 토큰 안 넘김")과 정면 충돌 → 반대로 간다.
- **함정**: `fs/*` 핸들러가 클라이언트 쪽에서 파일을 읽고 쓰므로 경로 검증(절대경로·cwd 내부·심볼릭 링크 탈출)이 핵심. Hermes 코드는 cwd 내부 검사를 하지만 심볼릭 링크/정션 처리는 [미확인].

### F10. 비용 모델 — `unknown` 은 0 이 아니다

- **무엇을 하나**: 비용 상태를 4가지(`actual | estimated | included | unknown`)로 두고, 모르면 금액을 `None` 으로 둔다.
- **구현** [관찰] `agent/usage_pricing.py:58` `CostStatus`, `:678-679` `_unknown_cost` → `amount_usd=None`. 구독 포함(`subscription_included`)은 `included` 로 따로(`:576`, `:692`).
- **중요한 부재** [관찰]: **루프 안에 달러 하드 예산이 없다** (grep 결과 세션 필터뿐). 있는 건 반복 횟수·`--run-budget` 벽시계·토큰 수.
- **Orbit 매핑**: Paperclip 에서 가져오기로 한 "예산·비용 한도"의 비용 상태 모델. Hermes 는 달러 한도를 안 주므로 **Orbit 이 직접 집행**해야 한다.
- **판정: adopt (상태 모델) + 신규(집행)** — `unknown` 이면 한도 판정에서 PASS 가 아니라 **HOLD** (판정 기본값 규칙과 일치). 한도 집행은 Orbit 어댑터가 stream 의 토큰 사용량에 단가표를 곱해 호출 사이에 검사하는 식으로 신규 설계.
- **함정**: 단가표가 낡으면 `estimated` 가 틀림 → 단가표에 버전·날짜를 붙여 영수증에 넣을 것(Hermes 는 `pricing_version` 필드를 둠, `:139`).

### F11. 컨텍스트 압축 (compression)

- **무엇을 하나**: 대화가 창 크기의 50% 에 닿으면, 오래된 도구 결과를 지우고 중간 대화를 요약으로 바꿔 계속 간다.
- **구현** [관찰] `agent/context_compressor*.py`, `website/docs/developer-guide/context-compression-and-caching.md`:
  - 1단계: 200자 넘는 오래된 도구 결과를 `[Old tool output cleared to save context space]` 로 치환(LLM 호출 없음). 2단계: 머리 3개 메시지 + 토큰 예산 꼬리 보호(도구 호출/결과 쌍은 쪼개지 않게 정렬). 3단계: 보조 LLM 한 번으로 구조화 요약(목표·제약·진행(완료/진행/막힘)·핵심 결정·관련 파일·다음 단계·중요 맥락). 4단계: 조립 후 `_sanitize_tool_pairs`.
  - 재압축은 이전 요약을 갱신(누적). 실패 쿨다운 사다리 60/300/900초(`context_compressor.py:792`), 반복 정체면 **결정적(deterministic) 요약으로 대체**, 공급자가 과대 컨텍스트임을 증명하면 쿨다운을 무시하고 한 번만 시도.
  - 문서화된 함정: 요약 모델의 컨텍스트가 메인 모델보다 작으면 **중간 대화가 조용히 사라진다.**
- **Orbit 매핑**: 최소 두뇌의 긴 일감 지원. ORB-13 처럼 "고정 diff 만 읽히는" 단발 작업에는 불필요.
- **판정: adapt** — 1단계(결정적 가지치기)와 "LLM 요약 실패 시 결정적 대체"만 코어에. LLM 요약은 선택 기능으로 두되, **요약이 들어간 턴은 영수증에 `compressed:true` 로 표시**(근거의 일부가 요약이라는 빈틈). 2~3단계 임계값은 설정표로.
- **함정**: 요약은 결정 근거를 바꿀 수 있음 → "승인" 근거 텍스트에는 요약본이 아니라 원본 해시를 연결.

### F12. 프롬프트 조립 3층과 캐시 불변

- **무엇을 하나**: 시스템 프롬프트를 (안정층: 정체성·도구 안내) → (컨텍스트층: 프로젝트 파일) → (휘발층: 스킬 색인·기억 스냅샷·시각/세션/모델) 순으로 조립하고, 세션 중 시스템 프롬프트는 바꾸지 않는다. 대화 중 주입은 user 메시지나 도구 결과에 실어 보낸다(`/steer` 는 도구 결과 뒤 독립 user 행).
- **구현** [관찰] `agent/system_prompt.py`, `website/docs/developer-guide/prompt-assembly.md`. 프로젝트 컨텍스트 파일은 `.hermes.md` → `AGENTS.md` → `CLAUDE.md` → `.cursorrules` 중 첫 일치. 기억은 세션당 동결 스냅샷. 컨텍스트 파일은 프롬프트 인젝션 스캔을 거치고, 설치 트리의 AGENTS.md 는 프로젝트 컨텍스트로 안 읽는다.
- **Orbit 매핑**: Orbit 의 "프로젝트 컨텍스트 = 쓰는 쪽(head)이 아니라 고정된 쪽에서 읽는다" 원칙과 접점. **head 의 AGENTS.md/CLAUDE.md 를 두뇌 지시로 자동 로드하면 정책을 head 에서 읽지 않는다는 규칙을 우회하는 통로가 된다.**
- **판정: adapt** — 3층 구조와 "시스템 프롬프트 불변" 은 채택(캐시 비용 절감). 컨텍스트 파일은 base 커밋/고정본에서만 읽는다. 프롬프트 인젝션 스캔은 신뢰 경계가 아니므로 경고용으로만.
- **함정**: 대화 중 시스템 프롬프트를 바꾸지 않는 원칙은 캐시 이득이 크지만, 정책이 바뀌었을 때 옛 정책으로 계속 도는 위험 → 정책 변경 시 세션을 새로 시작(ORB-6 의 "정책 바뀌면 옛 답 만료"와 일관).

### F13. 도구 레지스트리와 MCP 클라이언트

- **무엇을 하나**: 도구를 이름·툴셋·스키마·핸들러·가용성 검사 함수로 등록하고, 호출 결과는 항상 JSON 문자열로 돌린다. MCP 서버 도구도 같은 레지스트리로 합류.
- **구현** [관찰]:
  - `tools/registry.py`: `ToolEntry{name, toolset, schema, handler, check_fn, requires_env, is_async, max_result_size_chars, dynamic_schema_overrides}`. `register()` 가 `schema.parameters` 가 dict 인지 검증, `get_definitions()` 가 OpenAI `{"type":"function","function":{...}}` 를 내보냄, `dispatch()` 는 **모든 예외를 JSON 오류 문자열로** 돌림. 다른 툴셋 이름 가리기는 `override=True` 없이는 거절, 플러그인 덮어쓰기는 운영자 opt-in 필요. `check_fn` 결과는 약 30초 TTL 캐시.
  - 에이전트 수준 도구(todo, memory, session_search, delegate_task)는 `INLINE_TOOL_EXECUTORS` 표로 가로채기.
  - MCP(`tools/mcp_tool*.py`, `website/docs/reference/mcp-config-reference.md`): 설정 키 `mcp_servers`(`command/args/env` 또는 `url/headers`), `tools.include/exclude`, `timeout`(300), `lazy`, **`trust: full|untrusted`** — untrusted 서버의 쓰기 가능 도구는 승인 필요(`readOnlyHint` 는 힌트일 뿐). `${VAR}` 참조는 프로필의 비밀 범위에서 해석, 원격 url/headers 에서 변수가 없으면 fail-closed. `-t/--toolsets` 로 띄울 MCP 서버를 좁힘.
- **Orbit 매핑**: 최소 두뇌의 도구 정의(OpenAI function 모양). Orbit 이 자체 좁은 MCP 서버(예: "영수증 읽기/카드 제안" 전용)를 Hermes 에 `trust: untrusted` 로 붙이는 길.
- **판정: adapt** — 레지스트리 모양(이름·스키마·핸들러·가용성 검사)은 단순 객체 맵으로 채택. `dispatch` 의 "예외 → 오류 문자열" 과 "스키마 검증 후 등록"도 채택. MCP 클라이언트 자체는 skip(의존성·표면적 큼) — 대신 Orbit 이 **MCP 서버 쪽**(읽기 위주 좁은 도구)을 제공하는 건 후속 검토.
- **함정**: 결과 크기 상한(`max_result_size_chars`)이 없으면 컨텍스트 폭발 → 필수. 도구 결과에 비밀이 섞이면 영속 기록에 남음 → 기록 전 마스킹(Orbit 의 기존 `secrets.ts` 재사용).

### F14. 위임(delegate_task)과 서브에이전트 생명주기 API

- **무엇을 하나**: 부모 에이전트가 자식 에이전트(격리 컨텍스트)에게 일감을 맡기고 요약 결과만 받는다. 플러그인용으로 불투명 핸들 + 상태머신 공개 API 도 있다.
- **구현** [관찰] `tools/delegate_tool*.py`, `tools/AGENTS.md`, `website/docs/developer-guide/subagent-lifecycle-api.md`, `agent/subagent_lifecycle.py`:
  - 단일/배치(기본 동시 3), 역할 `leaf`(기본)/`orchestrator`(`orchestrator_enabled` 필요, `max_spawn_depth` 기본 2 — `delegate_tool.py:226-243,516-519`).
  - `DELEGATE_BLOCKED_TOOLS` = delegate_task, clarify, memory, send_message, cronjob_manage, start_chat (`:54`). 자식은 부모가 없는 도구를 얻지 못함(툴셋 교집합).
  - 자식의 첫 user 턴 = goal, 시스템 프롬프트 = 컨텍스트 + 작업 경로 + `_COMPLETION_INSTRUCTIONS`(짧은 결과 요약 지시). 정체 감지: idle 15주기×30초, 도구 중 40주기. 출력 스키마 위반은 결과를 보존하되 `schema_valid:false`.
  - 백그라운드 위임은 프로세스 로컬 — 재시작을 넘기는 작업은 cron/칸반 필요.
  - 생명주기 API: `SubagentLaunchRequest{goal, context, role, model, provider, allowed_toolsets, correlation_id,…}` → 직렬화 가능한 불투명 핸들(위조 핸들은 `UNKNOWN_HANDLE`), 상태 `PENDING, STARTING, RUNNING, SUCCEEDED, FAILED, INTERRUPTED, CANCEL_REQUESTED, CANCELLED, UNKNOWN`, `cancel` 은 협조적. **종료 결과는 불변, 32k 자 상한, 결과 해시 포함, 대화 기록은 제외.** 요청 검증은 fail-closed. 결과는 프로세스 안에서 1시간 보관, 재시작 후 `reconnect` 는 `RECONNECT_UNAVAILABLE`.
- **Orbit 매핑**: ORB-12(에이전트 위임) 설계와 거의 1:1. "후보 고정(worktree)·중단/권한" ↔ 격리 컨텍스트, 도구 교집합, 협조적 취소, 불변 결과.
- **판정: adopt (상태머신·불변 결과·권한 교집합) / skip (깊이 2 오케스트레이터 중첩)** — 중첩 위임은 Orbit 초기 범위 밖. 상태 열거 9개는 Orbit 에서 `UNKNOWN` 을 명시 상태로 유지(복구 불가 = HOLD). 핸들은 위조 방지용 불투명 값(서명 또는 랜덤 id + 서버측 표).
- **함정**: 결과 보관이 인메모리 1시간뿐이라 재시작에 약함 → Orbit 은 `node:sqlite` 에 영속(대장). 자식 요약 32k 상한은 좋은 기본값이나 "요약 = 증거 아님"을 카드에 명시.

### F15. 승인 계층 — 바닥(floor)을 우회보다 먼저

- **무엇을 하나**: 위험 명령 실행 전 승인 판단을 여러 층으로 나누고, 어떤 모드로도 못 푸는 "바닥"을 맨 앞에 둔다.
- **구현** [관찰] `tools/approval.py`, `tools/approval_floors.py` (`approval.py:1036-1057`):
  1. 하드라인 차단 목록(yolo 나 mode off 로도 못 풂)
  2. `approvals.deny` fnmatch 글롭 — 난독화 해제한 명령 변형들에 대해 대조, 문서상 "yolo 여도 never"
  3. 런타임 자기 보호(에이전트가 자기 인터프리터·venv 삭제 불가)
  4. yolo / `approvals.mode: off` 우회
  5. 세션·허용 목록 캐시
  6. 현재 컨텍스트 분기 — 대화형이면 프롬프트, **무인(single_query, cron, 무인 플랫폼)은 `single_query_mode`/`cron_mode`/`unattended_mode`(deny|approve, 기본 deny)로 결정적 처리.**
  - 모드: `approvals.mode: smart`(보조 LLM 위험 검사) | `manual` | `off`.
  - **임베디드(라이브러리) 사용에서 승인 컨텍스트가 없으면 위험 명령을 경고만 하고 자동 승인(fail-open)** — `approval.py:994` 주변, `fail_closed_when_no_human` 옵션(`:950-958`)을 켜야 막힘.
- **Orbit 매핑**: ORB-12 의 "권한" + 결정 카드의 "사람이 터미널에서" 규칙. 두뇌가 실행하려는 명령에 대해 Orbit 이 가질 층.
- **판정: adopt (층 순서 원칙) / adapt (구현)** — "우회 스위치보다 앞에 바닥을 둔다", "무인 기본 deny", "패턴은 난독화 해제 후 대조"를 채택. smart(LLM 승인)은 skip — LLM 이 LLM 의 위험을 판정하는 건 Orbit 의 "AI 출력을 실행하지 않는다" 원칙과 어긋남. 임베디드 fail-open 은 반면교사: **Orbit 은 승인 컨텍스트 없으면 거절이 기본.**
- **함정**: 문서(`SECURITY.md` §2.2)가 스스로 "적대적 LLM 에 대한 유일한 보안 경계는 OS" 라고 인정 — 글롭·패턴은 우회 가능. Orbit 도 "명령 승인"을 방어선으로 약속하면 안 되고, worktree 격리 + 환경 스크러빙 + OS 샌드박스(가능한 곳)를 같이 말해야 한다.

### F16. 환경 스크러빙 2단 · 비밀 범위 · 리댁션

- **무엇을 하나**: 도구가 띄우는 자식 프로세스 환경에서 비밀을 벗긴다.
- **구현** [관찰] `tools/environments/local.py:317-350` (`hermes_subprocess_env`, `_scrub_credentials`, `build_subprocess_env`):
  - 1단(항상 제거): 봇·GitHub·인프라 비밀. 2단(기본 제거, `inherit_credentials=True` 면 통과): 프로바이더·도구 자격 증명.
  - 이름은 대소문자 접어서 비교(Windows 환경변수는 대소문자 무구분).
  - 통과는 opt-in(`terminal.env_passthrough`), 명시 덮어쓰기는 `_HERMES_FORCE_` 접두사. 라우팅된 프로필은 런치 프로필 잔여물도 제거.
  - `agent/secret_scope.py::get_secret` 은 멀티플렉스 모드에서 범위 밖이면 `UnscopedSecretError`(fail-closed). `agent/redact.py` 는 영속 오류 텍스트와 도구 미리보기에 **강제 적용**.
  - 프로필 = 격리된 Hermes 홈. **같은 `HERMES_HOME` 을 두 프로세스가 공유하면 기억 쓰기가 오염**된다는 경고.
- **Orbit 매핑**: Orbit 규칙 "검사 자식 프로세스에 토큰류 환경변수를 안 넘긴다"의 상위 호환 참고 — 이미 `src/runner` 에 있음.
- **판정: adopt (대소문자 접기·허용 목록 방식)** — Orbit 은 차단 목록이 아니라 **허용 목록(allowlist) 환경**이 더 fail-closed. Hermes 는 차단 목록 + 통과 opt-in 혼합이라 새 비밀 이름이 생기면 샐 수 있음 → 반면교사. Windows 대소문자 접기는 Orbit 에 이미 필요한 항목인지 `src/runner` 에서 재확인 권장.
- **함정**: 어댑터가 Hermes 자식에게 프로바이더 키를 줘야 하는 모순(두뇌는 키가 필요) → 키는 **그 두뇌 하나가 쓸 키 하나만**, 전용 `HERMES_HOME/.env` 에 두고 Orbit 의 다른 비밀은 일절 안 넘김. 키 파일 자체의 보관·권한은 사용자가 만든다(Claude 는 토큰을 만들거나 입력하지 않음).

### F17. ESTOP — 비상정지 파일

- **무엇을 하나**: `$HERMES_HOME/ESTOP` 파일이 있으면 **새 일**만 멈춘다(재개 가능). 파일이 손상됐거나 읽을 수 없어도 정지 상태로 본다.
- **구현** [관찰] `agent/estop.py:1-72` — `SENTINEL_NAME = "ESTOP"`, `is_engaged()` 는 어떤 후보 경로든 존재하면 참이고 stat 오류도 참(fail safe, `:52-53`), `engage()` 는 멱등, 부분 파일도 정지로 침(`:65-72`). 프로필 경로와 플릿 루트 둘 다 확인. gastown(MIT)에서 이식했다고 주석.
- **Orbit 매핑**: Paperclip 에서 가져오는 하트비트·예산과 짝 — 담당 에이전트 전체 일시정지 스위치. fail-closed 철학과 일치.
- **판정: adopt** — 구현이 파일 존재 검사 하나라 의존성 0 에 딱 맞는다. 정지 해제는 사람이 터미널에서(접수≠적용과 같은 결). 이미 실행 중인 일은 협조적으로 끝나게 두는 의미론(새 일만 정지)도 같이.
- **함정**: 정지 중에도 **알림은 나가야** 한다(왜 멈췄는지). "새 일 정지"와 "읽기/알림 허용"의 경계를 분명히.

---

## 3. Hermes 를 외부에서 호출하는 방법 — 두뇌 어댑터 설계 근거

Orbit 의 "Hermes 두뇌 어댑터"가 쓸 수 있는 호출 경로를 모두 실제 코드로 확인했다. **결론: 기본은 경로 B(`hermes chat -q --format stream-json`), 승인 왕복이 꼭 필요하면 경로 C(ACP), 상주 데몬이면 경로 D(HTTP `/v1/runs`). 경로 A(`-z`)는 YOLO 이므로 기본 금지.**

### 경로 A. `hermes -z "<프롬프트>"` — 한 방 실행 [관찰] `hermes_cli/oneshot.py`

- stdout 에는 **최종 텍스트만**. 실행 중 stdout/stderr 는 devnull 로 돌림.
- **`HERMES_YOLO_MODE=1`, `HERMES_ACCEPT_HOOKS=1` 을 스스로 설정**(`oneshot.py:276-277`) → 하드라인·사용자 deny 글롭 외 **모든 위험 명령 승인 우회**.
- 플래그: `-m/--model`, `--provider`(`--model` 없이 쓰면 exit 2), `--reasoning`, `-t/--toolsets`, `-s/--skills`, `-r/--resume`, `--usage-file PATH`.
- `--usage-file` 은 **실패해도** JSON 을 씀: estimated_cost_usd, cost_status, 토큰 카운터, api_calls, model, provider, session_id, completed/partial/interrupted/failed, turn_exit_reason, 보조 호출 내역, total_including_auxiliary (`oneshot.py:26,215-324`).
- 종료 코드: 0 완료 / 2 실패·부분·예산·사용법 오류 / 130 중단 / 1 완료지만 텍스트 없음. `clarify` 콜백은 "기본값 골라서 진행".
- **판정: skip (기본 금지)** — YOLO 가 박혀 있어 Orbit 의 fail-closed 와 충돌. 단, `--usage-file` 아이디어(실패해도 사용량 JSON 남김)는 채택해 어댑터가 자체 기록.

### 경로 B. `hermes chat -q "<프롬프트>" --format stream-json` — 권장 기본 [관찰] `hermes_cli/_parser.py:264`, `hermes_cli/stream_json.py`, `hermes_cli/cli_single_query.py`

- 프롬프트는 `-q` 또는 `--query-file PATH|-`. JSONL 이벤트(각각 ms 단위 `timestamp`):
  - `{"type":"system","subtype":"init","model","session_id"}`
  - `{"type":"text","text"}` (스트림 델타)
  - `{"type":"tool_use","name","tool_call_id","input"}`
  - `{"type":"tool_result","name","tool_call_id","output"(5000자 상한),"duration_ms","is_error"}`
  - 마지막에 정확히 하나 `{"type":"result","session_id","exit_code","text","tokens":{input,output,total,cache_read,cache_write},"duration_ms","error"?}` — **중단(130)이어도 항상 emit**.
  - `session_id:` 줄과 진단은 stderr.
- 종료 코드: 0 / 1(실패·부분·예산·초기화 실패) / 130(중단). **75(EX_TEMPFAIL)와 78 은 칸반 워커 전용**(레이트리밋·터미널 프로바이더 오류).
- **승인**: `-q` 에서는 `HERMES_SINGLE_QUERY_SESSION=1` + `approvals.single_query_mode`(**기본 deny**)라서 위험 명령이 결정적으로 막히고 에이전트는 다른 길을 찾아야 한다(`tools/approval.py:606,993-995`).
- 그 밖의 플래그: `--max-turns N`, `--run-budget SECONDS`, `--source tool`, `--ignore-user-config`, `--ignore-rules`, `--safe-mode`, `--accept-hooks`, `--yolo`, `--checkpoints`, `-w/--worktree`, `--pass-session-id`, `--image`.
- TTY 가 있으면 `-q` 가 대화형 세션을 시드할 수 있다(`cli.py:859` `_should_seed_interactive`) — 비TTY 에서 답하고 종료하려면 `-Q`/`--oneshot` 필요 [관찰]. 칸반 디스패처는 `stdin=DEVNULL` 로 `chat -q` 를 띄워 쓴다(경로 E) [관찰] → Orbit 어댑터도 stdin 을 닫고 띄우면 되지만 **Windows 에서 동일한지는 [미확인]**.
- stream-json 이벤트 세트에는 추론(reasoning)·승인 이벤트가 없음 [관찰].
- **판정: adapt (기본 경로)** — 어댑터는 JSONL 을 줄 단위 파싱하고, **판정은 `result` 레코드 + (Orbit 쪽 검증) 으로 하며 종료 코드만 믿지 않는다**(Orbit 규칙 "종료 코드 0 만으로 통과로 치지 않는다"). `result` 가 없으면 HOLD("읽지 못한 답").
- **함정**:
  1. **비TTY 에서 `-m`/`--provider` 를 명시하면 `_confirm_startup_expensive_model_override`(`hermes_cli/main.py:1189`)가 입력 단가 $20/M·출력 $100/M 초과 모델이나 데이터 학습 티어를 exit 1 로 거절**(`security.allow_data_training_tiers_noninteractive` 가 true 가 아니면, `:1238-1256`). 모델은 CLI 플래그가 아니라 **config.yaml 에 쓰면 이 가드를 피한다** — 어댑터가 전용 config 를 생성하는 이유.
  2. 설정 파싱 불가 시 비대화형은 exit 2 로 fail-closed(`_guard_noninteractive_user_config`).
  3. `--safe-mode`/`--ignore-user-config`/`--ignore-rules` 로 격리해도 `.env` 의 자격 증명은 로드된다.

### 경로 C. ACP 서버 `hermes acp` — 건건이 승인 왕복 [관찰] `acp_adapter/server.py`, `website/docs/developer-guide/acp-internals.md`

- stdio JSON-RPC. 선택 extra `[acp]` 설치 필요. 메서드: initialize, authenticate, new_session, load_session, resume_session, fork_session, list_sessions, cancel, prompt, set_session_model, set_session_mode, set_config_option. **stdout 은 와이어 전용, 로그는 stderr.**
- `session/request_permission` 선택지 `allow_once, allow_session, allow_always, deny, deny_always` → Hermes 의 once/session/always/deny. 타임아웃(`approvals.timeout` 기본 300초)이면 deny.
- 대기열 프롬프트, 프롬프트 텍스트 안의 슬래시 명령, `interrupted_prompt` 리다이렉트 지원.
- **ACP 만이 명령 단위 승인 왕복을 진짜로 제공**하는 모드.
- **판정: adapt (선택 경로)** — Orbit 이 "카드로 승인" 흐름을 두뇌 명령 단위로 확장하려면 이 경로. 어댑터는 Node 에서 NDJSON 클라이언트를 직접 구현(F9 와 같은 규격). 승인 요청이 오면 **기본 답은 deny/cancel**, 사람 카드가 접수·적용된 경우만 allow_once.
- **함정**: `[acp]` extra 설치가 폐쇄망에서 어떻게 되는지 [미확인].

### 경로 D. HTTP API 서버 (OpenAI 호환 + `/v1/runs`) — 상주 데몬용 [관찰] `gateway/platforms/api_server*.py`, `website/docs/user-guide/features/api-server.md`

- 게이트웨이에서 `API_SERVER_ENABLED` 로 켬, 기본 `127.0.0.1:8642`, **bearer `API_SERVER_KEY` 필수**.
- 엔드포인트: `/v1/chat/completions`, `/v1/responses`, `/v1/runs`(202 + run_id), `GET /v1/runs/{id}`, `/events`(SSE), `/approval`, `/steer`, `/stop`, `/v1/capabilities`, `/api/sessions/...`. 실행 상태: completed, failed, cancelled, interrupted(게이트웨이 종료).
- **`Idempotency-Key` 헤더**: 내구성 SQLite 저장소(`gateway/platforms/api_server_run_idempotency.py`) — (scope, key) 유일 행을 `BEGIN IMMEDIATE` 로 삽입, 지문은 HMAC 으로 비교, 24시간 보관, 같은 키에 다른 페이로드면 409.
- 동시 실행 상한 기본 10(초과 429). 이벤트: message.interim, tool.started/completed(미리보기 ≤500자, 강제 비밀 리댁션), subagent.start/complete, approval.request. `unattended_mode` 기본 deny. 프로필별 bearer 키 `/p/<profile>/`.
- **판정: adapt (후순위)** — 어댑터가 Hermes 를 장기 상주 프로세스로 둘 때 유용. 특히 **멱등 키 저장소 패턴**은 Orbit 의 일감 집행(트래커 일감을 두 번 집지 않기, 하트비트 재시도)에 `node:sqlite` 로 그대로 가져올 가치가 있어 단독 채택(StructuredOutput 의 "멱등 키 저장소" 항목 참조).
- **함정**: 게이트웨이를 띄우면 메신저 플랫폼 코드까지 같이 올라온다 — Orbit 이 "메신저 켜고 끄는 부품"을 따로 가질 계획이라 중복·충돌 가능.

### 경로 E. 칸반 디스패처가 쓰는 스폰 방식 — 프로덕션 오케스트레이터 사례 [관찰] `hermes_cli/kanban_db_dispatch.py:2574-2956`

- 워커 실행: `hermes -p <profile> --cli --accept-hooks [--skills X] [-m model --provider P] [--reasoning L] [--toolsets a,b] chat -q "work kanban task <id>"` — `stdin=DEVNULL`, stdout/stderr 를 append 모드 로그 파일로, `start_new_session=True`, `cwd` 는 작업 공간(`:2749-2751,2956`).
- 환경은 `build_subprocess_env(scrub_secrets=...)` + `HERMES_HOME`, `HERMES_KANBAN_TASK`(`:2885`), `HERMES_KANBAN_WORKSPACE`, `HERMES_KANBAN_RUN_ID`, `HERMES_KANBAN_CLAIM_LOCK`, `HERMES_KANBAN_DB`, `TERMINAL_CWD`, `HERMES_SESSION_SOURCE=kanban`.
- **바이너리 해석 순서**: `$HERMES_BIN` → `sys.executable -m hermes_cli.main` → `which hermes`. **모듈 형식이 PATH 보다 앞서는 이유는 심어진 shim 방어**(#111569) (`:2574-2588`).
- 종료 계약: 워커는 **종료 도구 호출**(`kanban_complete` / `kanban_block(kind: dependency|needs_input|capability|transient)` / `kanban_request_review`)로 끝나야 하고, 아니면 깨끗한 종료여도 "프로토콜 위반".
- `kanban_complete` 는 summary, metadata, `created_cards`(커널이 id 를 검증 — 가짜 id 면 완료 차단), `artifacts`(경로가 실제 존재해야 함)를 싣는다.
- 연속 실패 2회면 blocked, 레이트리밋 재큐 쿨다운 300초(`:81`), 재스폰 방지(최근 1시간 내 성공, PR URL 이 코멘트에 있으면 24시간), 종료 트레일러 `[kanban-worker-exit] rc=<code>` 를 stderr 에 기록. 프로토콜 위반은 별도 연속 카운터(`:921-937`)로 다른 실패와 독립.
- `HERMES_QUIET_TURN_REPORT_FILE`: 원자적 JSON `{pid, exit_code, error, reply}` 를 쓰는 "턴 보고 파일"로, 스포너가 **턴만 제한**하고 끝나지 않는 턴만 죽일 수 있게 한다(`run_reported_turn` 패턴).
- **판정: adopt (패턴 전체)** — Orbit 의 담당 에이전트가 Hermes 를 포함한 두뇌를 띄울 때 이 8가지를 그대로 따른다: ① stdin 닫기 ② 새 세션 그룹(종료 시 트리 kill) ③ 로그 파일 append ④ 모듈형/절대경로 바이너리 해석(PATH 의존 금지) ⑤ 종료 트레일러 ⑥ 턴 보고 파일 ⑦ 종료 도구 계약 + 커널(Orbit) 검증 ⑧ 연속 실패 상한 + 레이트리밋 쿨다운.
- **함정**: `kanban_complete` 의 "커널이 클레임을 검증한다"가 핵심 — 두뇌가 말한 산출물은 **Orbit 이 git 으로 다시 확인**(변경된 tree 해시, 파일 존재)해야 하며 두뇌 보고를 증거로 쓰면 안 된다.

### 경로 F. 기타 (요약)

- **TUI 게이트웨이 JSON-RPC**(`tui_gateway/server.py`, `ws.py`): prompt.submit, session.create/resume/interrupt/steer/compress/branch 등. 서버→클라 요청(approval, clarify, sudo, secret)은 클라가 `client.capabilities {server_requests:true}` 를 보내지 않으면 즉시 실패. 계약은 Pydantic `extra="forbid"`. **판정: skip** — UI 용.
- **파이썬 인프로세스** `from run_agent import AIAgent`: PyPI 휠 없음, 소스 체크아웃 + `source ./activate` 필요, 승인 컨텍스트 없으면 위험 명령 **자동 승인(fail-open)**. **판정: skip** — 런타임 의존성(파이썬)·fail-open.
- **`hermes mcp serve`**(`mcp_serve.py`): **에이전트 실행기가 아니라 메신저 게이트웨이 브리지**(conversations_list, messages_read, messages_send, permissions_respond 등 10개 도구, `state.db` mtime 폴링, `mcp` 패키지 필요). 두뇌 어댑터 경로로 오해하기 쉬운 함정. **판정: skip(두뇌용으로는)**; 메신저 레인(hm-gateway)에서 별도 검토.

### 3.7 어댑터 권장 설계 요약 [제안]

1. Orbit 소유의 전용 `HERMES_HOME`(프로젝트별 또는 실행별)을 생성. 안에 생성한 `config.yaml`(모델은 여기에 → 비싼 모델 가드 회피, `approvals.deny` 글롭, `single_query_mode: deny`, 좁힌 toolsets, 필요 시 MCP 서버 `trust: untrusted`)과, 이 두뇌가 쓸 키 하나만 든 `.env`. **같은 HERMES_HOME 을 두 프로세스가 공유하지 않는다.**
2. 격리된 git worktree 를 `cwd` 로. 입력은 `--query-file -`(stdin 으로 프롬프트 전달 후 닫기)로 길이·인코딩 문제 회피 [추정].
3. 환경: 허용 목록(PATH 류 + 그 키 하나 + HERMES_HOME). Orbit/GitHub/호스트 토큰은 절대 안 넘김.
4. 실행: `hermes chat -q ... --format stream-json --max-turns N --run-budget S`(+ Orbit 자체 벽시계 kill), 새 세션 그룹, 로그 append.
5. 파싱: JSONL → 내부 이벤트로 정규화. `result` 없음 / JSON 깨짐 / 종료코드 비정상 = HOLD. **tool_use 서명으로 F5 반복 감시**를 바깥에서 수행.
6. 산출물 검증: 두뇌가 만든 변경은 worktree 의 `git diff`/tree 해시로 Orbit 이 직접 읽어 후보로 고정(ORB-12), 이후 검사 러너(ORB-3)와 리뷰(ORB-13) 경로를 그대로 탄다. 두뇌 보고 텍스트는 카드의 "두뇌 주장" 칸에만.
7. 사용량: `result.tokens` 를 기록하고 단가표로 `estimated`/`unknown` 상태를 붙인다. `unknown` 은 한도 판정에서 HOLD.

---

## 4. Orbit 최소 두뇌 설계 권고 [제안]

두뇌 칸 규격(모든 두뇌 공통, 의존성 0):

```
BrainRequest  { runId, workdir(worktree), prompt, allowedTools[], limits{maxTurns, wallClockMs, maxCostUsd?}, envAllowlist }
BrainEvent    { kind: text|tool_use|tool_result|usage|diag, ... }   // stream
BrainResult   { exitReason(닫힌 유니온), claimedDone, finalText, usage{tokens, costStatus}, claimedArtifacts[], diagnostics }
```

최소 두뇌 루프(의사 흐름):

1. 메시지 = system(안정) + user(목표). **시스템 프롬프트는 실행 중 불변.**
2. 반복 예산 + 벽시계 확인 → ESTOP 확인(새 호출 전).
3. LLM 호출(트랜스포트 정규화) → 실패면 분류기 → {재시도, 압축, 폴백(허용 목록), HOLD}.
4. `tool_calls` 면: 검증 사다리(F3) → **의도 기록(F4)** → 승인 층(F15) → 실행(독립 호출만 병렬, 상한 8) → 결과 마스킹·크기 상한 → 결과 기록 → 반복 가드(F5).
5. 글이면: 정지 게이트(F6) = Orbit 검사 러너로 영수증 → 실패 시 구조화 재촉 ≤N → 아니면 종료.
6. 종료 사유를 닫힌 유니온으로 결과에 담고, `claimedDone` ≠ 판정.

범위 밖으로 둘 것: 오케스트레이터 중첩, 키 풀, 보조 LLM 승인(smart), 메신저, 40개 프로파일, 플러그인 레지스트리.

---

## 5. 데이터 모델 요약

- 메시지: `{role: system|user|assistant|tool, content, tool_calls[]?, tool_call_id?, finish_reason?, 플래그(_*_synthetic)}` — 합성 행은 플래그로 구분(F6).
- `ToolCall{id, name, arguments(JSON 문자열), provider_data}`, `NormalizedResponse{content, tool_calls, finish_reason, reasoning, usage, provider_data}`, `Usage`(`agent/transports/types.py:16,46,61`).
- `ToolEntry{name, toolset, schema, handler, check_fn, requires_env, is_async, max_result_size_chars, dynamic_schema_overrides}`(`tools/registry.py`).
- `ProviderProfile`(`providers/base.py:42`), `ClassifiedError{reason, retryable, should_compress, should_rotate_credential, should_fallback}`(`agent/error_classifier.py:70`), `CostResult{amount_usd|None, status, source, label, notes}`(`agent/usage_pricing.py`).
- 턴 결과 사전(F2), `IterationBudget{max, used, lock}`(`agent/iteration_budget.py:25`), `ToolCallGuardrailController` 설정 6개 임계값(`tool_guardrails.py:124-129`).
- 서브에이전트: `SubagentLaunchRequest`, 불투명 핸들, 상태 9종(F14).
- 칸반 워커: `kanban_complete{summary, metadata, created_cards, artifacts}`, `kanban_block{kind}`, 턴 보고 `{pid, exit_code, error, reply}`, 멱등 행 `{scope, idempotency_key, fingerprint, run_id, status_json, owner_pid, owner_started, retention_until}`(`api_server_run_idempotency.py:22-34`).
- stream-json 이벤트 5종(system/text/tool_use/tool_result/result)과 `--usage-file` JSON(경로 A·B).

---

## 6. 함정 · 문서화된 문제 (Hermes 가 겪은 것)

1. `-z` 는 YOLO 모드 자동 ON(`oneshot.py:276-277`) — 비대화형 자동화에서 가장 위험한 기본값.
2. 비TTY 에서 모델/프로바이더 override 시 고가 모델·데이터 학습 티어가 exit 1 로 거절(`main.py:1189-1256`).
3. 임베디드 라이브러리 모드에서 승인 컨텍스트 없으면 위험 명령이 경고만 하고 자동 승인(fail-open, `approval.py:994`).
4. 요약 모델 컨텍스트가 메인보다 작으면 중간 대화가 조용히 소실(압축 문서).
5. 키 로테이션 시 프로바이더 프롬프트 캐시 리셋.
6. 같은 `HERMES_HOME` 공유 시 기억 쓰기 오염.
7. `turn_exit_reason` 이 한때 `unknown/retryable=True` 로 뭉개짐(`turn_finalizer.py:579` 인근 주석).
8. 일찍 포기를 유발한다는 이유로 컨텍스트 압력 중간 경고 제거(`turn_iteration_prep.py`).
9. 심어진 `hermes` shim 방어 — PATH 보다 모듈 형식 우선(#111569).
10. 백그라운드 위임이 프로세스 로컬이라 재시작에 약함(생명주기 API 의 `RECONNECT_UNAVAILABLE`).
11. 달러 하드 예산 부재 — 비용 한도는 호출자가 집행해야 함.
12. Windows: 셸 명령은 **Git Bash 필수**(MinGit 불가), UTF-8 stdio shim, `os.kill(pid, 0)` 금지(`website/docs/user-guide/windows-native.md`).
13. 설치는 네트워크 필요(uv, Python 3.14, 패키지 매니저). 지원되는 휠/sdist 없음 — 폐쇄망 설치 경로 문서 없음.
14. `hermes mcp serve` 를 에이전트 실행기로 오해하기 쉬움(실제는 메신저 브리지).
15. 보안 문서가 스스로 인정: 적대적 LLM 에 대한 유일한 경계는 OS, 승인·리댁션·허용 목록은 휴리스틱(`SECURITY.md` §2.2).

---

## 7. 열린 질문 [미확인]

1. 폐쇄망·오프라인 설치: Python 3.14·uv·패키지 매니저 의존. `pm.build_env --offline`/`--cache` 가 존재하나 전체 오프라인 설치 절차는 문서화 안 됨 → 통합 때 실측.
2. Windows 에서 `hermes chat -q --format stream-json` 이 비TTY 로 동일하게 동작하는가(Git Bash 의존 포함)? stream-json 에는 추론·승인 이벤트가 없다 — 진단이 충분한가?
3. `approvals.deny` 글롭 + `single_query_mode: deny` 만으로 충분한가, 아니면 Windows 에서도 OS 샌드박스가 필수인가?
4. ACP `session/update` 변형 전체와 `[acp]` extra 의 폐쇄망 설치.
5. `DEFAULT_MAX_ITERATIONS=250`(`delegate_tool.py:105`) 대 "서브에이전트 기본 50" 문서의 실제 적용 경로.
6. Hermes 라이선스·버전 정책(이번 레인에서 보지 않음) — 어댑터가 외부 도구로 호출만 하는 구조라도 확인 필요.
7. 문서가 말하는 비TTY 에서 `-q` 가 답하고 종료하는 정확한 조건(`-Q` vs `--oneshot` vs 단순 비TTY)은 코드(`cli.py:859`)와 칸반 사례로 추정했을 뿐 직접 실행하지 않음.
8. `fs/read_text_file` 경로 검증이 심볼릭 링크·정션 탈출을 막는지.
9. 다른 레인과의 경계: cron/칸반 상세는 hm-exec/스케줄 레인, 게이트웨이는 hm-gateway, 스킬 자동 생성은 hm-skills 가 다룬다(여기서는 호출 방식과 종료 계약만).

---

## 8. 증거 색인 (핵심)

| 주제 | 위치 |
|---|---|
| 루프 본체 / 단계 상태 | `agent/conversation_loop.py:1709`, `:1381`, `:1476`, `:1497`, `:1649`, `:1813` |
| 반복 예산 | `agent/iteration_budget.py:25-42`, `agent/turn_tool_round.py:197-200`, `agent/turn_finalizer.py:124-171` |
| 완료 정의·결과 사전 | `agent/turn_finalizer.py:579-598`, `:687-721`, `:727` |
| 저장 후 실행 | `agent/turn_tool_round.py:147,171` |
| 도구 검증 | `agent/turn_tool_validation.py` |
| 가드레일 | `agent/tool_guardrails.py:62,85-97,124-129,174,307,420,623` |
| 정지 게이트 | `agent/turn_stop_gates.py:105-177`, `agent/turn_final_response.py:1-80` |
| 오류 분류 | `agent/error_classifier.py:34,70-84,460-489` |
| 프로바이더 | `providers/base.py:42,65,111,195,203`, `agent/transports/base.py:12-40`, `agent/transports/types.py:16,46,61`, `agent/model_metadata.py:272` |
| ACP 클라이언트 | `agent/copilot_acp_client.py:50,80-108,250-276,351,406` |
| 비용 | `agent/usage_pricing.py:58,576,678-692` |
| 압축 | `agent/context_compressor.py:792`, `website/docs/developer-guide/context-compression-and-caching.md` |
| 승인 | `tools/approval.py:606,950-958,993-995,1036-1057` |
| 환경 스크러빙 | `tools/environments/local.py:317-350` |
| ESTOP | `agent/estop.py:1-72` |
| 위임 | `tools/delegate_tool.py:54,105,226-243,516`, `agent/subagent_lifecycle.py` |
| 호출 경로 A | `hermes_cli/oneshot.py:5,26,215-324` |
| 호출 경로 B | `hermes_cli/_parser.py:264`, `hermes_cli/stream_json.py`, `hermes_cli/cli_single_query.py`, `cli.py:859`, `hermes_cli/main.py:1189-1256,1786` |
| 호출 경로 C | `acp_adapter/server.py`, `website/docs/developer-guide/acp-internals.md` |
| 호출 경로 D | `gateway/platforms/api_server*.py`, `gateway/platforms/api_server_run_idempotency.py:22-34` |
| 호출 경로 E | `hermes_cli/kanban_db_dispatch.py:81,921-937,2574-2588,2749-2751,2885,2956` |
| 보안 / Windows | `SECURITY.md` §2.2, `website/docs/user-guide/security.md`, `website/docs/user-guide/windows-native.md` |
