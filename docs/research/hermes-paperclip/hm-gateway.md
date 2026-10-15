# Hermes 메신저 게이트웨이·봇 모드·채널 역분석 (레인 hm-gateway)

조사 대상: `hermes-agent` 소스 사본(읽기 전용 열람, 설치·실행 없음). 아래 경로는 모두 그 repo 루트 기준이다.
표기: **[관찰]** 코드/문서에서 직접 확인 · **[추론]** 관찰에서 이끌어낸 해석 · **[모름]** 확인 못 함.
Orbit 쪽 근거는 `<orbit>` 읽기만 했다(`src/runner/decisions.ts`, `src/contract/types.ts`, `src/contract/judge.ts`, `src/cli/card.ts`).

---

## 0. 한눈에 보는 결론

1. Hermes 게이트웨이는 "20여 개 메신저를 같은 모양으로 꽂는 어댑터 층 + 한 개의 인바운드 관문 + 내구성 있는 아웃바운드 장부" 로 이루어진다. 크기(base.py 4933줄, run_inbound/authz/ledger 등)는 크지만, **Orbit 이 가져올 핵심은 숫자 몇 개와 순서 규칙**이다: 인증 순서, 승인 대기의 fail-closed, 전달 장부의 상태기계, 구독 커서 outbox, 전역 일시정지 파일.
2. **가장 중요한 대조점**: Hermes 의 채팅 승인은 "탭하면 곧바로 적용(resolve)" 이다. Orbit 은 **접수 ≠ 적용**(ORB-6)이고 답은 "본 화면 해시" 와 묶인다. 따라서 Hermes 의 승인 흐름을 그대로 가져오면 안 되고, "접수까지만 하는 버튼" 으로 바꿔야 한다. 이 변환이 이 레인의 가장 큰 설계 판단이다.
3. 메신저 쪽 신원은 본질적으로 약하다(ntfy 는 토픽 이름이 곧 신원). Hermes 도 이 점을 문서에 적어 두었다. Orbit 은 채팅 답을 기본 `identityVerified=false` 로 접수하고(머지 게이트가 보류), 페어링으로 묶인 허용 ID 일 때만 true 로 올리는 쪽이 계약과 맞다(제안 — decisions.md 사용자 승인 필요).
4. Hermes 가 겪은 버그 계열의 대부분은 두 가지로 모인다: (a) **한 프로세스가 여러 프로필/봇을 서빙할 때 환경·세션이 섞이는 문제**, (b) **재연결/감시자/전달 장부에서 "조용히 죽거나 중복·유실되는" 문제**. Orbit 은 (a) 를 "프로젝트별 상태를 명시 키로, 환경변수 차용 금지" 로, (b) 를 "상태기계 + 소유자 지문 + 가시 마커" 로 피할 수 있다.
5. 폐쇄망·호스트 독립 관점에서는 Telegram 류 클라우드 채널보다 **ntfy(자체 호스팅), webhook(HMAC), Mattermost 류 자체 호스팅 메신저** 가 우선이다. Hermes 에 ntfy·webhook 플러그인이 이미 있어 참고 가치가 크다.

---

## 1. 플랫폼 추상화 — 어댑터 계약

### 1.1 무엇인가
**[관찰]** `gateway/platforms/ADDING_A_PLATFORM.md` 가 두 경로를 문서화한다: (A) 플러그인 `plugins/platforms/<name>/{adapter.py,plugin.yaml}` + `ctx.register_platform()` — 코어 변경 0, (B) 내장 경로 16단계 체크리스트. 플러그인 디렉터리에는 telegram, discord, slack, matrix, mattermost, ntfy, email, sms, irc, line, feishu, wecom, dingtalk, teams, whatsapp 등 21개가 있다(`plugins/platforms/`). 웹훅(`gateway/platforms/webhook.py`)·API 서버·Signal 등은 내장이다.

필수 메서드: `connect()->bool`, `disconnect()`, `send(chat_id, text, ...)->SendResult`, `send_typing`, `send_image`, `get_chat_info`. 선택: 문서/음성/영상 전송, 그리고 **상호작용 메서드** `send_clarify`, `_send_exec_approval_prompt(ExecApprovalPrompt)`, `send_slash_confirm`, `send_model_picker`, `send_choice_picker`. 버튼을 지원하지 않는 플랫폼은 텍스트로 우아하게 후퇴한다.

### 1.2 메커니즘
- **기반 클래스** `BasePlatformAdapter(ABC)` (`gateway/platforms/base.py:1917`): 활성 세션 가드 `_active_sessions: dict[str, asyncio.Event]`, 대기 메시지 `_pending_messages`, 세션 태스크 `_session_tasks`, 능력 플래그(`supports_async_delivery`, `splits_long_messages`, `interactive_resume`, `typed_command_prefix`, `supports_code_blocks`) 를 가진다.
- **전송 결과** `SendResult{success, message_id, error, raw_response, retryable, retry_after, continuation_message_ids, error_kind}` (`base.py:1703`). 실패는 `classify_send_error()` (`base.py:1769`) 가 문자열/예외를 `SEND_ERROR_KINDS`(`base.py:1730`) 로 분류한다: `too_long, bad_format, forbidden, not_found, rate_limited, transient, unknown`. **[관찰]** 순서표의 첫 매치를 따르고, 분류 못 하면 `unknown`.
- **긴 FloodWait 처리**: 인라인 재시도 대기 상한 `_SEND_RETRY_INLINE_WAIT_CAP_SECS = 60` (`base.py:1724`). 그보다 긴 대기는 인라인으로 자지 않고 전달 장부가 소유한다(이슈 #91969: 인라인 슬립이 그 어댑터의 인바운드를 전부 멈추게 했다).
- **상태 게시**: `_mark_connected/_mark_degraded/_mark_disconnected/_set_fatal_error(code, message, retryable)` (`base.py:2205`) → `gateway.status.publish_runtime_status`. 치명 오류 통지는 분리·보호(detached + shielded) 태스크로 실행한다(#81335: disconnect 도중 취소돼 좀비 게이트웨이가 생겼다).
- **중복 봇 토큰 방지**: `_acquire_platform_lock(scope, identity, desc)` (`base.py:2254`). 같은 토큰으로 두 프로세스가 뜨면 충돌한다. `--replace` 때만 1회 인수.
- **어댑터 작성 규칙** (ADDING_A_PLATFORM.md): `build_source()` 로만 `SessionSource` 생성, 세션키는 헬퍼로만 만든다, **자기 메시지 필터**(루프 방지), `MessageDeduplicator`(재전달 ID 제거), 재연결은 지수 백오프 + 지터, `MAX_MESSAGE_LENGTH`.
- **레지스트리** `gateway/platform_registry.py` 는 지연 로딩, `gateway/config.py` 의 `Platform` enum 은 플러그인 이름을 동적 멤버로 받는다. `platforms.<name>.enabled: false` 가 .env 의 자격증명보다 우선한다(= 켜고 끄는 부품의 실체: 자격증명이 있어도 설정이 꺼 두면 안 뜬다).
- **버튼 콜백 규약**: `cl:<id>:<idx>`(질문), `ea:<choice>:<id>` / `appr:<id>:<choice>`(실행 승인), `sc:<choice>:<id>`(슬래시 확인). Telegram `callback_data` 는 64바이트 제한이라 긴 값은 서버 쪽 매핑(`_approval_state[approval_id] = session_key`) 으로 간접화한다 (`plugins/platforms/telegram/adapter.py:4231`).
- **게이트웨이 밖 전달**: 훅 `standalone_sender_fn` — 게이트웨이가 안 떠 있어도 cron 이 같은 채널에 직접 HTTP 로 보낼 수 있다(ntfy 문서가 "out-of-process cron 도 동작" 이라고 명시, `website/docs/user-guide/messaging/ntfy.md`).
- **릴레이(실험적)** `gateway/relay/` + `website/docs/developer-guide/relay-connector-contract.md`: 커넥터가 플랫폼 자격증명을 소유하고 게이트웨이는 아웃바운드 WebSocket 만 연다. `CapabilityDescriptor` 핸드셰이크(`contract_version`, `max_message_length`, `supports_edit`, `supported_ops[]`...) 를 받는다. 문서 상태: "EXPERIMENTAL, 추가만 허용(additive-only)". **[관찰]** 커넥터 본체(NousResearch/gateway-gateway)는 이 repo 에 없다 → 문서만 확인, 구현은 **[모름]**.

### 1.3 Orbit 대응
- 이미 있는 것: `src/contract/adapter.ts` 는 "호스트 전용 칸" 이라 호스트 어댑터(PR 등)용이다. **메신저 어댑터는 이것과 다른 축**이므로 별도 모듈(`src/gateway/` 가칭)로 두고 계약 코어(`types.ts`/`judge.ts`)에는 메신저 단어를 넣지 않아야 한다(`host-neutral.test.ts` 가 호스트 단어를 막는다 — 메신저 단어도 같은 정신으로 막는 편이 안전, **[추론]**).
- 최소 인터페이스 제안: `connect/disconnect/send/describe()`(능력: `buttons`, `edit`, `maxLen`, `threads`) + `SendResult{ok, retryable, retryAfterSec, errorKind}`. 오류 분류는 7종 그대로 쓰되 `forbidden/not_found` 를 "죽은 대상" 신호로 연결한다.
- 런타임 의존성 0 이므로 Telegram 등은 `fetch` 롱폴링 최소 어댑터, 첫 채널은 자체 호스팅 가능한 것(ntfy·webhook·Mattermost)부터. WebSocket 필요한 채널(Slack Socket Mode 등)은 Node 22 내장 WebSocket 클라이언트 가능 여부를 먼저 확인해야 한다 **[모름]**.
- 플러그인(임의 코드 로딩)은 **skip**: 승인 없이 코드를 실행하는 경로이고 Orbit 의 "비밀을 자식 프로세스에 안 넘김"과 충돌한다. 대신 내장 어댑터 목록 + 설정으로 켜고 끈다.

**차용 판정: adapt** (인터페이스·SendResult·오류 7종·능력 플래그·`enabled:false` 우선 규칙 / 플러그인 로더·릴레이는 제외)

---

## 2. 메시지 → 세션 매핑

### 2.1 메커니즘 [관찰]
- `SessionSource` (`gateway/session.py:66`): `platform, chat_id, chat_name, chat_type(dm|group|channel|thread|forum), user_id, user_name, thread_id, user_id_alt, scope_id(guild/workspace), parent_chat_id, message_id, role_authorized, profile, is_bot`.
- `build_session_key()` (`session.py:685`) = `agent:<ns>:<platform>:<chat_type>[:<scope>][:<chat_id>][:<thread>][:<user>]`. 네임스페이스 `<ns>` 는 기본 `main`, 프로필이면 프로필명(프로필 이름이 `main` 이면 `main~`).
  - DM: chat_id 로 격리. 그룹: `group_sessions_per_user=True` 면 참가자별로 쪼갠다. 스레드: 기본 공유(`thread_sessions_per_user=False`).
  - **규칙: 세션키를 손으로 만들지 말 것** — 릴레이 문서가 "Discord guild_id 를 틀리면 서버 두 곳이 한 세션으로 충돌한다 — 최고 위험(High)" 이라고 적고, 게이트웨이의 `build_session_key()` 를 커넥터가 따라야 하는 적합성 오라클로 지정한다 (`relay-connector-contract.md` "SessionSource discriminators per platform").
- `SessionEntry` (`session.py:482`): `session_key, session_id, origin, token/cost, suspended, resume_pending(523), resume_reason, active_turn_token/started_at(528), model_override(자격증명 제외 sanitize), transport_profile, prompt_pin, yolo`. 경로 traversal 검사 `_is_path_unsafe`.
- 세션은 시간 경과 자동 리셋이 없다: 문서가 "legacy session_reset 설정은 무시, `/new` 만 경계" 라고 말한다 **[관찰]**.
- SQLite 영속화 (`hermes_state_gateway.py`): `gateway_routing(scope, session_key, entry_json, updated_at)`, `sessions(... origin_json, transport_profile, handoff_*)`. `find_latest_gateway_session_for_peer` 는 **리셋 경계가 후보 활동 이후면 복구를 거부**하고 프로필 울타리를 친다. `find_orphaned_gateway_sessions` 는 애매하면 `adoptable=False` 로 **보고만** 하고 추측 입양하지 않는다.
- Telegram DM 토픽(`hermes_state_telegram.py`): `telegram_dm_topic_bindings(profile_name, chat_id[, thread_id] → session_id)`, session↔topic 1:1 UNIQUE, 세션 삭제 시 CASCADE, 사용자가 `/topic` 으로 명시 opt-in 해야 마이그레이션.
- 핸드오프 상태기계 `pending → running → completed | failed`: `claim_handoff` CAS, 오래된 `running` 은 `reclaim_stale_running_handoffs` 가 **재큐가 아니라 failed** 로 돌린다 — 이중 전달 위험을 피하려는 선택(코드 주석 근거).
- `rekey_profile_state / purge_profile_state`: 프로필 삭제 시 `delivery_obligations` 는 삭제 대신 `abandoned` 로 바꾼다(기록 보존).

### 2.2 Orbit 대응
Orbit 의 "세션" 에 해당하는 것은 채팅 대화가 아니라 **결정 카드(ORB-6) + 프로젝트 담당 에이전트의 작업 문맥**이다. 그러나 메신저에서 답이 들어올 때 "이 답이 어느 카드·어느 프로젝트에 대한 것인가" 를 정하는 규칙이 필요하고, 그 규칙은 단일 함수여야 한다.
- 제안 키: `orbit:<project>:<channelKind>:<chatType>[:<scope>][:<chatId>][:<thread>]` — 프로젝트를 네임스페이스로(Hermes 의 프로필 `<ns>` 에 해당). **키 생성 함수는 하나만**, 어댑터는 원시 필드만 넘긴다(Hermes 의 "세션키 수동 생성 금지" 교훈).
- `SessionSource` 의 `provenance` 성격 필드(`message_id`, 플랫폼 이벤트 ID)는 `AnswerEvent.adapter`(현재 `null` 로 기록, `src/runner/decisions.ts` 의 `answer-received` 이벤트) 칸에 넣을 수 있어 보인다 **[추론]**. 어댑터 객체 참조는 직렬화하지 않는다.
- 애매한 고아는 자동 입양하지 않는다 → Orbit 의 "접수만 하고 적용 안 한 답이 남은 카드" 에 같은 원칙: 자동 적용 금지, 보고만.

**차용 판정: adapt** (키 단일 함수·리셋 경계 울타리·고아 보고만 / 토픽 바인딩·세션 복구 전체는 제외)

---

## 3. 인바운드 파이프라인과 인증

### 3.1 관문 순서 [관찰]
`gateway/run_inbound.py::_hm_admit_event` (167~261) 의 순서:
1. 세션 변수 리셋(교차 세션 누출 방지) → 2. 프로필 신원 canonicalize(거부 라우트는 드롭) → 3. 무시 채널 → 4. 시작 복구 중이면 큐잉 → 5. `internal` 이벤트는 인증 우회 → 6. `pre_gateway_dispatch` 훅 → 7. `_is_user_authorized_for_source` → 8. 비인가: user_id 없으면 무시, **비인가 DM 은 `unauthorized_dm_behavior` 에 따라** `pair`(코드 발급) / `decline`(24h 1회 거절) / `ignore`(+ 소유자 home channel 에 1회 통지), 그룹은 무시 → 9. 봇 루프 가드.
`_handle_message` (1285~): estop 게이트(`_hm_estop_gate`, 인증 뒤에 배치) → 대기 중 응답 가로채기 → 실행 중이면 busy 경로 → idle 명령 → drain 게이트 → `_claim_active_session_slot`(`max_concurrent_sessions`) → `_AGENT_PENDING_SENTINEL`(await 사이 중복 에이전트 방지) → `_handle_message_with_agent`. finally 에서 turn marker/lease 해제(`run_generation` 가드).

**이중 가드**(문서 `website/docs/developer-guide/gateway-internals.md`, `gateway/AGENTS.md`): 가드 1 = 어댑터의 `_active_sessions/_pending_messages`, 가드 2 = 러너 `run_busy.py` 가 `/stop /new /queue /status /approve /deny` 를 가로챈다. **승인·제어 명령은 두 가드를 모두 우회해 인라인 디스패치**한다(백그라운드 태스크로 넘기면 경합). 코드 주석: "Pending exec approvals go through /approve and /deny only — no bare-text matching, or a conversational 'yes' would execute a dangerous command."

### 3.2 인가 판단 (`gateway/authz_mixin.py::_principal_authorized`, 629)
순서: webhook/`trusted_inbound` → 채팅 범위 grant(릴레이 upstream, 그룹 chat allowlist, `*_ALLOW_BOTS`) → **user_id 없으면 거부** → 플랫폼 allow-all → 역할 인증(`role_authorized is True`) → **PairingStore 승인** → env/config 허용목록(`*_ALLOWED_USERS`, 그룹 사용자/채팅 허용, `GATEWAY_ALLOWED_USERS`) → 허용목록이 전혀 없을 때 어댑터 자체 정책(`allowlist` 일 때만 신뢰, `open` 은 fail-open 이라 불신) → `GATEWAY_ALLOW_ALL_USERS` → **기본 거부**. 인식 가능한 예외 시 fail-closed.
- 허용목록 비교는 **ID 로만**(표시명은 공격자 제어라 비교 금지, #44729). 플랫폼별 별칭 정규화(WhatsApp phone/JID/LID, Nostr npub↔hex).
- 어댑터 쪽 `set_authorization_check` / `_is_sender_authorized` 는 **리터럴 bool 만 인정**하고 그 외 값은 unknown (`base.py:2406,2412`).

### 3.3 페어링 (`gateway/pairing.py`)
- 코드 8자(32자 비모호 알파벳 `ALPHABET`, `secrets.choice`), TTL 1시간(`CODE_TTL_SECONDS=3600`), 플랫폼당 대기 최대 3(`MAX_PENDING_PER_PLATFORM`), 사용자당 10분 1회(`RATE_LIMIT_SECONDS=600`), 5회 실패 시 1시간 락아웃(`LOCKOUT_SECONDS`, 628행).
- 코드는 **salt + SHA-256 해시만 저장**, 평문 레거시 항목은 무시 후 TTL 에 청소, 비교는 `compare_digest`, 0600 원자 쓰기. 파일: `{platform}-pending.json / -approved.json / _rate_limits.json / _declined.json`.
- **승인은 대역 외(CLI)**: `hermes pairing approve <platform> <code>`. 코드는 요청자에게 DM 으로 가고, 승인자는 로컬 CLI 를 가진 운영자 → 코드를 받은 사람 ≠ 승인하는 사람. 관리 UI 용 `approve_request(request_id)` 는 락아웃에 걸리지 않는다. 승인 시 허용목록 env 미러(`_sync_allowlist_add`), revoke 시 라이브 어댑터 스냅샷에서 즉시 제거(`_sync_live_adapter_allowlist_remove`).
- **[관찰·불일치]** gateway-internals 문서는 "Admin: /pair" 흐름을 말하지만, 코드에서 `/pair` 슬래시 명령은 찾지 못했다 → 문서 오류 가능.

### 3.4 슬래시 접근 정책 (`gateway/slash_access.py`)
`SlashAccessPolicy{enabled, admin_user_ids, user_allowed_commands}`. `allow_admin_from` 이 설정되지 않으면 게이팅이 비활성(하위 호환). 바닥 명령은 `help, whoami`. DM/그룹 스코프 분리. 프로필이 적재되지 않았으면 `_FAIL_CLOSED_POLICY`. 낯선 사람 표시명은 통지 전에 sanitize(멘션/링크 문자 제거, 64자), 소유자 통지는 (platform,user)당 프로세스당 1회, 캐시 상한 2048 (`gateway/run_inbound_unauthorized.py`).

### 3.5 봇 루프 가드 `gateway/bot_loop_guard.py` (존재 확인)
봇↔봇 대화를 대화당 예산 + 쿨다운으로 차단 — 구체 수치는 **[모름]**(파일 상세 미열람).

### 3.6 Orbit 대응
Orbit 에는 현재 "누가 보냈는가" 를 확인할 인바운드 채널이 CLI(TTY 확인, `src/cli/card.ts:53` `verified = io.interactive === true`)뿐이다. 메신저를 열면 새 신뢰 경계가 생긴다.
- **기본 거부 + ID 비교 + 페어링(대역 외 CLI 승인)** 은 그대로 가져온다. 허용목록의 ID 는 플랫폼 계정 ID 로, **표시명은 절대 비교하지 않는다**.
- 코드 저장은 해시 + 레이트리밋 + 락아웃 + TTL. 의존성 0 이므로 `node:crypto`(`randomInt`, `createHash`, `timingSafeEqual`) 로 충분.
- 어댑터가 "내가 알아서 허용" 이라 주장하는 값(`open`)은 불신: Orbit 의 `OrUnknown<boolean>`(`src/contract/types.ts:72,105,158`) 철학과 같다 → 리터럴 `true` 만 인정, 그 외는 unknown.
- `identityVerified` 매핑: 채팅 답은 **기본 false(unknown)**, 로컬 페어링으로 연결된 ID 에서 온 탭만 true 로 올리는 안을 권한다. 이때 `judge.ts:177-183` 은 승인이 있어도 `identityVerified === true` 인 것이 하나도 없으면 `IDENTITY_UNVERIFIED` 이유를 더해 보류시키고, 거절을 뒤집는 승인도 `identityVerified === true` 여야 한다(169-171) — 즉 신원 미확인 채팅 승인은 기존 판정 로직만으로 머지 게이트 보류가 된다 **[관찰]**. 단 `AnswerEvent.channel` 은 현재 `"web"|"cli"|"host"` (`types.ts:159`) 라서 `"chat"` 같은 값을 더하려면 **계약 변경 = 사용자 승인 대상** (CLAUDE.md 의 decisions.md 규칙 / 계약 파일 호스트 단어 금지 규칙과 함께 검토).

**차용 판정: adopt**(인증 순서·기본 거부·ID 비교·페어링 보안 수치) / `unauthorized_dm_behavior` 는 adapt(`pair`/`ignore` 두 가지면 충분)

---

## 4. 채팅에서 승인·확인 받기

### 4.1 에이전트 쪽 대기 [관찰]
`tools/approval.py`, `tools/approval_gateway_wait.py`:
- 에이전트 스레드가 `_ApprovalEntry`(threading.Event, `request_id`=uuid, 결과 `once|session|always|deny`, reason, cancelled, settle 훅) 를 `_gateway_queues[session_key]` 에 넣고 알림 콜백을 호출한 뒤 `_poll_event`(1초 슬라이스, 하트비트로 워치독 회피)로 블로킹한다. 기본 대기 `approvals.timeout` = 300초.
- **타임아웃·인터럽트·알림 실패 = 전부 deny (fail-closed)**. 프롬프트 마지막 줄에 "아무것도 안 하면 실행 안 됨" 을 적어 준다.
- `resolve_gateway_approval(session_key, choice, resolve_all, reason, request_id)` (`approval.py:139`): **락 하나 안에서 pop + 결과 확정**한다. 이유는 #112548 — 마감 직후 도착한 선택이 타임아웃 처리로 소실되던 경합.
- 같은 명령에 대한 동시 승인은 coalesce(대표(leader) 결정 채택, `once` 는 후속에게 재프롬프트). 거부가 연속되면 서킷브레이커(`denial_breaker_threshold` 기본 3, `approval.py:60-72`). YOLO 모드는 import 시점에 동결(`_YOLO_MODE_FROZEN`, `approval.py:46`)되어 스킬이 환경변수로 우회할 수 없다. 영구 허용목록은 프로필 홈별.

### 4.2 명령과 버튼
- `/approve [session|always|all]`, `/deny [all] [reason ≤280자]` (`gateway/slash_commands.py:1191,1210`). 기준은 **그 채팅의 session_key**. **[관찰·약점]** 승인자 = 요청자 검증이 없다 → 공유 그룹 세션에서는 허용 사용자 누구나 승인할 수 있다.
- 버튼: `ExecApprovalPrompt{chat_id, session_key, text, actions[(label, choice, style)], command, description, smart_denied}`. 선택지 집합 규칙 `_exec_approval_actions` — smart-deny 는 once/deny 만, always 는 session 없이 불가.
- Telegram 콜백(`plugins/platforms/telegram/adapter.py:4231,4718`): `callback_data = "ea:{choice}:{approval_id}"`. **버튼 탭도 인증 게이트를 통과**해야 한다: `_is_callback_user_authorized`(주입된 auth 체크 → 레거시 → env 허용목록 → 없으면 `GATEWAY_ALLOW_ALL_USERS` 만; fail-closed #24457). 그 후 상태를 **pop(1회성)**, **resolve 먼저·화면 갱신 나중**(`count==0` 이면 "Approved" 표시 금지 — 이미 deny/만료된 뒤의 낡은 탭이 거짓 성공을 보이던 회귀 #63501), 만료 토스트.
- `send_clarify`(`cl:`), `send_slash_confirm`(`sc:`): 같은 콜백 패턴. 릴레이는 `prompt_response{prompt_id, option_id}` 구조화 응답.

### 4.3 TUI 게이트웨이의 서버→클라이언트 요청 (`tui_gateway/server_requests.py`)
요청 ID `srq-<12hex>`, 종류 approval/clarify/sudo/secret. `send()` 가 블로킹, 타임아웃/취소 시 `request.cancel{id, method, reason}` **1회만** 발행, **늦은 응답은 폐기**. 재접속하면 `open_requests(sid)` 로 미응답 질문을 다시 보낸다. 클라이언트가 `client.capabilities{server_requests:true}` 를 광고하지 않으면 **즉시 실패**(전체 마감까지 기다리지 않음). 창이 소유한 요청은 모든 클라이언트가 4404 로 거부하면 즉시 종결. → ORB-14 localhost 웹에 그대로 쓸 만한 모양.

### 4.4 ACP 권한 (`acp_adapter/permissions.py`)
ACP `PermissionOption`(allow_once / allow_session / allow_always / deny / deny_always) ↔ Hermes once/session/always/deny. **모르는 option_id, 비-Allowed outcome, 실패 = deny.** 타임아웃은 `"timeout"` 으로 명시적 deny 와 구분. 기본 타임아웃을 `approvals.timeout` 에 맞춘 이유: 예전 하드코딩 60초가 호스트 카드 대기 중 스스로 deny 를 낳았다(#73403).

### 4.5 ESTOP (`agent/estop.py`)
`$HERMES_HOME/ESTOP` 센티널 파일. 내용은 JSON 선택, **파일이 깨져 있거나 stat 오류가 나도 engaged = fail-safe**. `/pause [reason|off]`, `hermes pause/resume`. **신규 작업만 정지**, 진행 중 작업은 유지. cron/칸반/하트비트/루프/신규 턴이 모두 확인한다. 제어성 명령과 진행 중 세션 응답은 통과(`_hm_estop_turn_allowed`).

### 4.6 Orbit 대응 (핵심 변환)
| Hermes | Orbit 에서의 모양 |
|---|---|
| 탭 = `resolve`(즉시 적용) | 탭 = `receiveAnswer` 접수만(`answer-received`). 적용은 `applyAnswer` 가 최신성 재확인 후 |
| `callback_data` 에 approval_id | 짧은 토큰 → 서버 쪽 매핑(`카드 id + 버전 + 본 화면 해시 앞부분`), 1회성, 만료 |
| 대기 타임아웃 = deny | 카드 만료(`expired` 이벤트) = 보류(HOLD). 타임아웃으로 승인이 되는 길은 없다 |
| 낡은 탭 거짓 성공 | `receiveAnswer` 가 이미 `NOT_LATEST/EXPIRED/STALE/VIEW_CHANGED/ALREADY_ANSWERED` 로 거절 — 그 거절 코드를 채팅 토스트로 그대로 보여 준다(거짓 "승인됨" 금지) |
| 텍스트 "yes" 금지, `/approve` 만 | 동일: 명시 명령 또는 버튼만, 자연어 매칭 금지 |
| 승인자 = 요청자 미검증 | Orbit 은 `AnswerEvent.by{name, identityVerified}` 를 이미 남기고 `judge.ts` 가 신원 미확인 승인을 보류시킨다. 사람 검토 기록에는 `reviewer.selfReview` 칸(`types.ts:105`)이 있어, 채팅 접수에도 같은 자기 승인 표시를 두는 확장을 검토할 수 있다 **[추론]** |
| ESTOP 센티널 | `~/.orbit/ESTOP` 류 파일, 깨져도 engaged, 신규 하트비트/위임만 멈춤 |

- **view hash 문제**: Orbit 의 `receiveAnswer` 는 `seenViewHash`(답하는 사람이 본 화면 해시)를 요구한다(`decisions.ts:274` 근방). 채팅 메시지에는 카드 전문을 못 담으므로 선택지는 둘 중 하나다. (A) 채팅 버튼은 "알림 + 딥링크(localhost 웹/CLI) + 안전한 답(보류)" 만 단일 탭으로 허용하고 approve 는 전문을 본 곳에서만, (B) 채팅 메시지 자체가 카드 요약의 해시를 보증하도록 렌더하고 탭이 그 해시를 실어 보낸다. (A) 가 "보지 않고 승인" 을 막는 Orbit 철학에 맞다 **[추론]** — 최종 결정은 사용자.
- 비대화형 CLI 가 신원 확인됨으로 접수하지 않는 규칙(CLAUDE.md Key Rules)의 연장선: 채팅 접수는 비대화형 경로이므로 페어링 전에는 `identityVerified` 를 true 로 올리지 않는다.

**차용 판정: adapt** (fail-closed·1회성 콜백·인증 게이트·resolve-먼저-렌더-나중·명시 명령·ESTOP·서버→클라 요청 재전달 / 즉시 적용 의미론·always/session 허용목록은 제외)

---

## 5. 에이전트가 먼저 말 거는 경로 (프로액티브)

### 5.1 원칙 [관찰]
`tools/send_message_tool.py` 의 주석: `send_message` 는 **의도적으로 모델 호출 도구로 등록하지 않는다** — 에이전트가 임의로 교차 플랫폼 발송을 하지 못하게. cron 전달, `hermes send` CLI, 칸반 notifier, 옵트인 MCP 만 helper 를 쓴다. 릴레이 egress 인가 가드는 fail-closed(가드 자체 오류 = 거부, ImportError 의 `.name` 정밀 판별).

### 5.2 전달 대상 라우터 (`gateway/delivery.py`)
`DeliveryTarget` 문법: `origin | local | <platform> | <platform>:<chat_id>[:<thread>]`. `unknown_platform` 은 LOCAL 로 오라우팅하지 않고 오류로 보고. 죽은 대상은 건너뛰고 자가 치유(`DeadTargetRegistry`, `gateway/dead_targets.py`; 차단/삭제 같은 whole-chat 사망은 재시도 안 함). 4000자 초과 비분할 어댑터는 전체 출력을 디스크에 저장하고 잘림 푸터를 단다. 조용 서술(`(silent)`, `🔇`)은 필터(cron 산출물 제외). `PartialDeliveryError`: 일부 전달 후 전체 재전송 금지.

### 5.3 cron 전달 (`cron/scheduler_delivery.py`)
- `deliver` = `origin`(잡 생성 시점에 캡처한 platform/chat/thread/user) | `local` | 플랫폼 home channel | 명시 | `all` | `bot-chat[:name]`. **`failure_deliver` 는 별도 레인**(`local` 로 옵트아웃).
- 순서: 라이브 어댑터 → 스탠드얼론 직접 API 전송 → (재연결 대기 시) ledger 에 failed 행으로 큐.
- **단일 초크포인트에서 비밀 redaction 후 전송** (`_redact_cron_payload`), 미디어 경로 정책, 미확인 전송 기록(`last_delivery_unverified`).
- "연속 가능 cron": 전달한 메시지를 대상 채팅 세션에 미러/시드해, 사용자가 답장하면 에이전트가 방금 보낸 것을 안다(`mirror_to_session`).
- 스케줄러 장치: 인액티비티 워치독 600s, **발화 전에 `next_run_at` 선진행(at-most-once)**, `pending_slot` + `occurrences.py` 복원, 홈별 tick lock, catch-up 창.

### 5.4 두 가지 전달 의미론 (대조) [관찰]
| | 게이트웨이 장부 `gateway/delivery_ledger.py` | cron 외부 워커 큐 `cron/delivery_queue.py` |
|---|---|---|
| 상태 | `pending → attempting → delivered \| failed \| abandoned` | `pending → delivering → delivered \| failed \| unknown \| suppressed` |
| 크래시 후 | pending 은 그대로 재전달, **attempting 은 가시 마커와 함께 재전달**("♻️ Recovered reply — ... may be a duplicate", 41행) | **게이트웨이가 정확히 1회 클레임, 클레임 후 사망하면 `unknown` 으로 표기하고 재시도 안 함 — "중복보다 유실이 안전"** |
| 재시도 | 최대 3회(`MAX_ATTEMPTS=3`, 33행), 24h 신선도, 보존 7일, 최대 500행(`_MAX_ROWS`, 36행) | 재시도 안 함(unknown) |
| 소유자 | `(pid, start-time fingerprint)` — PID 재사용 방어(258행), 부트 스윕이 죽은 소유자 행만 CAS 클레임 | `execution_id` 멱등키, 완료 행은 페이로드 제거 + 톰스톤 |
| 멱등 | `obligation_id = sha256(session_key|msg_ref|content)[:24]` | `execution_id` |
| 플러드 | `flood_control:<s>` → 플랫폼 대기 후 재시도, 일반 실패 백오프 30s/120s (`_RETRY_BACKOFF_SECONDS`, 60행) | — |
문서 표현: "honest at-least-once". 설정 `gateway.delivery_ledger`.
- 의도: **알림 종류에 따라 중복이 나은지 유실이 나은지가 다르다**. 대화 응답은 유실이 더 나쁘고(→ 마커 달고 재전달), 되돌릴 수 없는 외부 효과를 부르는 전달은 중복이 더 나쁘다(→ unknown).

### 5.5 칸반 notifier — 구독 + 커서 outbox (`hermes_cli/kanban_db_notify.py`, `gateway/kanban_watchers_notifier.py`)
- 테이블 `kanban_notify_subs`: PK(task, platform, chat, thread), `user_id, notifier_profile, delivery_mode(notify|notify+wake), delivery_metadata, last_event_id, last_ping_event_id`.
- **신규 구독은 `MAX(task_events.id)` 에서 시작** → 부팅 시 과거 이벤트 재생(알림 폭탄) 방지.
- `claim_unseen_events_for_sub` 가 `BEGIN IMMEDIATE` 안에서 **커서를 먼저 전진**시켜 동시 감시자 중 1명만 클레임. 전송 실패 시 `rewind_notify_cursor` 는 **CAS**(그 사이 다른 쪽이 더 앞으로 진행했으면 덮어쓰지 않음). `MAX_SEND_FAILURES=12`(≈60초) 넘으면 죽은 채팅 구독 제거. 구독은 task 가 archived 일 때만 제거.
- 사람에게 가는 사유 문장은 `redact_sensitive_text` + 로컬 경로를 `[local path]` 로 치환 + 160자 제한. 종료 이벤트 kinds: completed/blocked/gave_up/crashed/timed_out 등 + `diagnostic_event` 분류.

### 5.6 깨우기 (`gateway/wake.py`)
합성 `MessageEvent(internal=True)` + `admit_internal_event`. 핸들러가 None 을 돌려도 수락이 아니다 — `_gateway_accepted` 영수증이 있어야 하고, 거부되면 배치 형제 환불·시도 미소모. 푸시 불가 어댑터(api_server)는 인프로세스 자기 POST(+키 필수, 429 백오프 2/5/10s). **비동기 위임 완료는 새 user 프롬프트로 만들지 않고 DELIVERY 행만 영속** — 인간 확인 게이트 우회 방지(#85957). 합성/프로액티브 이벤트는 `allow_gateway_control=False` 라 슬래시 명령으로 해석되지 않는다 (`gateway/platforms/event.py`).

### 5.7 Orbit 대응
"담당 에이전트가 먼저 말 거는" 기능(막힘·만료·빌드깨짐·예산소진 알림, 정기 점검 보고)은 이 계층에 정확히 대응한다.
- **발송은 Orbit 코어만 한다**: 두뇌(claude-code/codex/Hermes)가 자기 판단으로 메신저에 보내는 도구를 주지 않는다. ORB-13 의 "AI 에게 저장소·토큰을 주지 않는다" 와 같은 선.
- 알림 종류별 정책: **결정 카드 요청 = at-least-once + 가시 마커**(카드는 최신성이 있으니 중복 발송은 무해, 유실이 치명적), **보고서·정기 점검 = 시도 제한 + 신선도 만료**, **외부 부작용을 동반하는 통보(예: 고객사 대상) = at-most-once(unknown)**.
- 장부는 `node:sqlite` 또는 기존 `store`(파일 기반, `src/runner/store.ts`)에 `obligation` 행: `{id=sha256(kind|ref|content)[:24], state, attempts, created_at, owner{pid,startFingerprint}, last_error_kind}`. `attempting` 은 전송 await **직전**에 기록(Hermes 규칙).
- 알림 구독은 칸반식 커서 outbox: 담당 에이전트의 이벤트 로그(`task_events` 에 해당)를 `last_event_id` 커서로 읽고, 신규 구독은 현재 최신에서 시작, 전송 실패 시 CAS rewind.
- 한 곳 redaction: `src/runner/secrets.ts` 의 가리기를 아웃바운드 단일 초크포인트에 연결(비밀·로컬 경로 치환).

**차용 판정: adopt**(send_message 비등록 원칙, 단일 초크포인트 redaction, 장부 상태기계, 두 의미론 구분) / **adapt**(구독 커서 outbox, 대상 문법, 죽은 대상 스킵) / skip(미러 시드, 합성 wake — Orbit 은 새 user 프롬프트 개념이 다름)

---

## 6. 여러 봇 / 프로필 / 라우팅

### 6.1 Bot Mode [관찰] (`website/docs/user-guide/bot-mode.md`)
- **Bot = 프로필** (새 프리미티브 없음). `~/.hermes/profiles/<name>/` 에 config·memory·skills·credentials·chat history 가 격리된다. 데스크톱 플러그인 UI 가 있고, 봇마다 영구 "Bot Chat"(제목이 정확히 `Bot Chat`).
- 루틴 = cron 잡 `[bot:<name>] <routine>`. 그룹 룸(2~6봇, 최대 3라운드·메시지 10개 캡, `@user` 로 사람에게 에스컬레이션 → "needs you" 배지, 내구 driver lease, 룸 상태 `shared-state.db`).
- **봇 간 메시지 `message_agent`** (fire-and-forget): 반환 `delivery_id`/`process_id`, `queued` = **내구 수락 ≠ 완료**. 타입 이유 코드: `provider_auth_or_access | provider_quota_limit | provider_rate_limit | provider_server_error | context_overflow | missing_config | model_unavailable | runtime_offline | queued_expired | delivery_timeout | target_busy | unknown`. 인증/쿼터/설정 오류는 자동 재시도 안 함, 재시도는 최대 1회·같은 세션.
- `hermes peer`: 다른 머신의 게이트웨이 API 서버 + 키로 호출, `--idempotency-key` 로 중복 실행 방지.
- 호스티드 룸 권한 이전은 운영자 절차(`groups.promote/demote`, epoch, 구 작성자 fence 선행 — 스플릿브레인 경고).
- **문서상 함정**: 헤드리스에서는 제목 + `ui_meta: hermes-bots` 마커 두 조건을 수동으로 충족해야 `message_agent` 가 노출된다.

### 6.2 멀티플렉싱 (`gateway.multiplex_profiles`, 기본 on)
한 프로세스가 모든 프로필을 서빙한다(프로필별 프로세스 모드는 retired, `gateway.standalone` 임시 shim). 핵심 구조 `gateway/session_identity.py::RoutingIdentity{transport_profile, runtime_profile, authorization_home, runtime_home, multiplexed, transport(weakref), transport_inferred}`:
- 인바운드 이벤트마다 **키 파생 전에 1회 canonicalize**. 미해결이면 `IdentityUnresolved` 로 **드롭** — 기본 `agent:main` 으로 폴스루 금지.
- `restore_identity`: 영속 `SessionEntry.transport_profile` 로 복원. intake 어댑터 vs delivery 어댑터 분리(`authz_mixin._intake_adapter_for/_delivery_adapter_for`) — 복원 소스에 수신 봇이 없으면 None 이며 **기본 봇으로 폴백 금지**.
- **멀티플렉스 시 프로필 범위 env 읽기는 fail-closed** (`agent/secret_scope.py`: `get_scoped_secret` / `platform_gate_env`). 스코프 미스는 default 반환, `os.environ` 차용 금지(#72348, #86905). 활동 단위(턴·콜백·퇴출·tick)마다 스코프 바인딩. 과거 버그: 퇴출이 기본 프로필 스코프로 flush 해서 보조 프로필의 기억이 기본 스토어에 기록됨.
- 토큰 락 `acquire_scoped_lock`: 중복 자격증명은 `fatal/duplicate_credential` 로 **중복된 쪽만 parking**.
- `gateway/AGENTS.md`: "Per-profile process assumptions are the bug class."
- 자식 프로세스는 `served_profile_child_env` / `build_subprocess_env` 로 스크럽된 env 만 받는다(다른 프로필 시크릿 미상속). 미디어 첨부 denylist 가 모든 프로필 홈의 `.env/auth.json/state.db` 를 포함.

### 6.3 프로필 라우팅 (`gateway/profile_routing.py`)
`ProfileRoute{name, platform, profile, guild_id, chat_id, thread_id, user_id, enabled, bot_profile}`. **AND 매칭**, 가산 구체성 점수(user 16, thread 8, chat 4, guild 2)로 정렬, 동점은 선언 순. `bot_profile` 은 공유 봇 DM 에서 chat_id == user_id 충돌을 막는다(#104933). 라우트가 **서빙되지 않는 프로필**을 가리키면 거부(기본 프로필 실행 금지). cron 은 route 된 chat_id/thread_id 로만 공유 봇에서 전송. **라우팅은 인증이 아니다**(허용목록 별도). YAML 정수 ID 는 문자열로 강제, float 은 경고. 프로필명은 path traversal 검증.

문서 `multi-profile-gateways.md`: 프로필별 격리표(시크릿·인가·슬래시 게이팅·세션 네임스페이스·로그·승인 always 허용목록·터미널 샌드박스), HTTP 접두사 `/p/<profile>/`, 단일 PID/락/`gateway_state.json`(code_sha/code_version 스탬프). 종료 코드 75(EX_TEMPFAIL: 재시도) / 78(영구 설정 오류). 생존 판정 = PID + 시작시각 지문.

### 6.4 Orbit 대응
Orbit 의 "프로젝트마다 담당 에이전트" = Hermes 의 "Bot = 프로필" 과 같은 모양이다.
- **프로젝트 = 라우트 대상 + 상태 네임스페이스**. 메신저 라우트 테이블: `{project, channel, chatId?, threadId?, userId?, enabled}`, 구체성 점수 정렬, 미서빙(미등록/비활성) 프로젝트로 가는 라우트는 거부하고 기본 프로젝트로 폴백하지 않는다. 라우팅은 인증이 아니다.
- **교훈 → 설계 규칙**: 상태 경로·시크릿은 항상 명시 키(`project`) 로 넘기고, 환경변수·모듈 전역으로 현재 프로젝트를 암시하지 않는다. ORB-3 의 "검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다" 와 같은 선이며, Hermes 의 `build_subprocess_env` 에 해당한다.
- 한 프로세스 N 프로젝트(멀티플렉싱)는 Orbit 에서도 자연스럽다(담당 에이전트 대장 하나). Python ContextVar 기반 스코프 바인딩은 skip — Node 에서는 **함수 인자로 `ProjectContext` 를 명시 전달**하는 쪽이 단순하고 안전하다 **[추론]**. 필요하면 `AsyncLocalStorage`(`node:async_hooks`) 는 최후 수단.
- 에이전트 간 룸·그룹 채팅·`message_agent`·`hermes peer` 는 이번 범위(첫 시나리오 SI/SM) 밖 → skip. 단 **타입 이유 코드**(`provider_auth_or_access` 등)는 담당 에이전트의 실패 보고 분류에 그대로 쓸 만하다(adopt): 인증/쿼터/설정 오류는 자동 재시도하지 않고 사람에게 알린다.

**차용 판정: adapt**(프로젝트 라우트 테이블·미서빙 거부·명시 키·이유 코드 / 멀티플렉스 스코프 구현·룸·peer 는 제외)

---

## 7. 재연결·오프라인·크래시 내구성

### 7.1 어댑터 재연결 [관찰] (`gateway/run_adapters.py`, `gateway/run.py:3237`)
- 연결 타임아웃 분리: Telegram 은 초기 캡, 이후 감시자가 전체 예산으로 재시도. `connect(is_reconnect)` 로 콜드 부팅과 재연결을 구분(오프라인 중 큐 보존, #46621).
- 어댑터 치명 오류 핸들러 `_handle_adapter_fatal_error_detached`: retryable 이면 **disconnect 하기 전에** `_failed_platforms` 큐에 넣는다(#80598 — 순서를 바꾸면 영영 재연결이 안 됐다).
- `_platform_reconnect_watcher`: 백오프 30s → 60s → ... **상한 5분**(`_reconnect_backoff`). 감시자 자체는 `_spawn_supervised`(`min(60, 2**attempt)`, 포기하면 슬로우 티어로 재생성 — #70344, #90386: 감시자가 죽어 영구 장애가 되던 문제).
- 장시간 실패는 `needs_attention` 플래그만 세운다. **[관찰·불일치]** 문서가 자동 서킷브레이커처럼 말하는 부분이 있으나 코드 주석은 "NOT a circuit breaker" 라고 명시한다.
- `/platform list|pause|resume` (`slash_commands.py:484`): 감시자 일시정지. `on_all_adapters_down` = `exit`(감독자 재시작) | `stay_alive`.
- 시작 시 토큰 락 충돌은 exit 78(EX_CONFIG) 로 감독자 재시작을 멈추고, 런타임 충돌은 retryable.

### 7.2 인바운드 중복 제거
Telegram `update_admission.py`: update 영수증(24h TTL, id 집합 ≤ 4096, 파일 `telegram_update_receipts_<bot_id>.json`). **숫자 워터마크 대신 집합**을 쓰는 이유 — Telegram `update_id` 가 재시작/재설정 후 임의로 리셋될 수 있다. "정확히 한 번" 은 약속하지 않는다. `/restart` 재전달은 `platform_update_id` 로 멱등 처리(`_is_stale_restart_redelivery`).

### 7.3 크래시 복구
`restart_interrupted` / `resume_pending` 세션 자동 재개(진행 중이던 턴만 1회; 응답이 완성됐는데 전송 전에 죽었으면 저장된 응답을 전달), `active_turn_token` 내구 마커, `.restart_failure_counts` 루프 가드 → 이후 `suspended`.

### 7.4 이벤트 재생 링 (`tui_gateway/event_replay.py`, 읽음)
모든 이벤트 프레임에 **세션별 단조 `seq`**, 세션별 링 버퍼(512개 AND 4 MiB), 프로세스 합계 64 MiB, 세션 최대 64개. 오래된 것부터 FIFO 퇴출하되 **seq/절단 워터마크는 유지**(#100122: 방문했던 세션이 seq 1 로 돌아가면 클라이언트의 `dispatchIfNewer` 가 재생·라이브 프레임을 조용히 버렸다). 크거나 보관 못 한 프레임은 `_replay_evicted_through[sid] = seq` 로 **절단 표시** → 클라이언트가 `is_truncated(sid, last_seen)` 로 갭을 알고 이력을 다시 가져온다. 프로세스 재시작은 `replay_epoch()`(uuid) 로 감지(seq 가 1 로 리셋되므로). 프레임은 저장 시점에 바이트로 얼려 이후 호출자 변이를 차단.

### 7.5 Orbit 대응
- 어댑터 상태기계: `connected / degraded / disconnected / fatal(code, retryable)` + 재연결 감시자(30s→상한 5m, 지터) + **감시자 자체의 감독**(죽으면 되살림). 종료 코드 규약(75 재시도 / 78 영구 설정 오류)은 Orbit CLI 의 기존 종료 코드(0·1·2·64)에 맞춰 재배치 필요 **[추론]**.
- 인바운드 영수증: 숫자 워터마크 금지 → 최근 N 개 ID 집합 + TTL (메신저가 ID 를 되돌릴 수 있다는 교훈).
- 크래시 후 재개는 skip: Orbit 은 "재개" 대신 **카드 재발급**(ORB-6 의 버전 개념)으로 해결.
- 이벤트 재생 링은 ORB-14(localhost 웹)에 직접 이식 가치: `seq + epoch + truncation watermark` 로 웹 재접속 시 놓친 카드/영수증 이벤트를 받는다. 알림 목록은 메모리 링이 아니라 장부(파일/SQLite)에서 복원하는 쪽이 더 안전 **[추론]**.
- 오프라인 중 도착하는 알림: Hermes 는 장부 `failed/pending` 을 재연결 후 재전달. Orbit 은 신선도 만료(카드 최신성 검사)와 결합 — 만료된 카드의 오래된 알림은 보내지 않고 "만료됨" 으로 닫는다(Hermes 에 없는 추가 규칙).

**차용 판정: adapt**

---

## 8. 외부 이벤트 입구 — 웹훅 어댑터 (폐쇄망·호스트 독립에 직결)

### 8.1 메커니즘 [관찰] (`gateway/platforms/webhook.py`, `webhook_coalesce.py`, `website/docs/user-guide/messaging/webhooks.md`)
- 경로 `POST /webhooks/<route>`, `GET /health`. 라우트는 설정 또는 `hermes webhook subscribe`(동적 구독, `~/.hermes/webhook_subscriptions.json`, stat 게이트 락프리 핫리로드, 직렬화된 원자 교체, 오래된 동시 갱신은 거절).
- **시크릿 필수**: 공백뿐인 값도 거부(`_is_usable_secret`). `INSECURE_NO_AUTH` 는 loopback 바인드에서만 허용 — 아니면 시작 실패(public footgun 조기 실패). 시작 시 검증 실패는 즉시 예외(오타 라우트가 조용히 통과하지 않게).
- 서명: GitHub `X-Hub-Signature-256`(HMAC), GitLab `X-Gitlab-Token`(평문 토큰 일치), Svix(`whsec_`, 비밀 회전 시 여러 서명 항목), 범용 HMAC V2 는 타임스탬프를 묶는다(모듈 docstring). 비교는 `compare_digest`.
- 보호선: 라우트당 분당 30건 고정 윈도우(`rate_limit`), 본문 1MB 상한(Content-Length 로 **읽기 전에** 거부 + 읽은 뒤 이중 확인), 멱등: 전달 ID(`X-GitHub-Delivery`, `svix-id`, `webhook-id`, `X-Request-ID`, 없으면 랜덤)를 (route, profile) 한정으로 1시간 캐시, 중복은 200 으로 조용히 건너뜀.
- 존재하지 않는 라우트와 **프로필 불일치는 같은 404**(라우트 바인딩 열거 방지). 비활성 라우트는 403.
- 처리 파이프라인: 인증 → 본문 → `events` 필터 → `filters`(선언적 필드 조건) → `script`(stdout JSON 으로 페이로드 교체, `[SILENT]`/비0 종료 = 무시) → 프롬프트 템플릿(`{pull_request.title}` 점 표기) → 멱등 → 에이전트 실행 / `deliver_only`(LLM 없이 템플릿 문장을 그대로 전달, 지연 1초 미만, 비용 0) / `cron_job`(기존 cron 잡을 이벤트로 발화, 202 accepted).
- **coalesce** (#92066): 같은 엔티티에서 연속 발생한 서로 다른 이벤트(PR 에 푸시 5번)를 그룹 키로 묶어 **마지막 하나만** 조용한 윈도우(기본 30초) 뒤에 디스패치, `max_wait_seconds`(기본 300초)로 굶김 방지. 오래된 head 는 대체(superseded). `deliver_only`·`cron_job` 과 배타.
- **"인증 ≠ 신뢰"** (문서 642행~): HMAC 은 *보낸 쪽*만 인증한다. PR 제목·커밋 메시지·이슈 본문은 제3자가 쓴 비신뢰 입력이며 블록리스트로 정화할 수 없다. 신뢰 경계는 **에이전트의 능력 표면**이다 → 샌드박스(Docker/SSH), 툴셋 축소, 파괴적 작업 승인 유지, 좁은 템플릿(`{__raw__}` 지양).
- 기본 웹훅 툴셋은 의도적으로 좁다(`web_search, web_extract, vision_analyze, clarify`). 라우트별 `toolsets` 는 **치환**(병합 아님)이고 **`hermes webhook subscribe` 가 받지 않는다 — 에이전트가 만든 구독이 스스로 `terminal` 을 부여하지 못하게** 수동 파일 편집만 허용. `toolsets_for_source` 는 호출자가 임의로 정할 수 있는 `chat_id` 가 아니라 **인증된 `user_id` (`webhook:{route}`)** 로 조회(GHSA-2fmg-cjqm-hhrj).

### 8.2 Orbit 대응
- 호스트 독립 아키텍처에서 "GitHub/구버전 GitLab/Jenkins 가 푸시했다" 를 알려 주는 가장 이식성 높은 입구가 웹훅이다. 단 Orbit 의 증거는 git 객체이므로 **웹훅 페이로드를 증거로 쓰지 않는다 — "git 을 다시 읽어라" 라는 힌트로만** 쓴다(fail-closed 와 정합 **[추론]**). 이러면 서명 검증이 뚫려도 최악이 "불필요한 재검사" 로 한정된다.
- 수신은 opt-in(기본 off)이고 loopback 우선, 내부망 바인딩은 명시 설정 + 시크릿 필수 + 본문 상한 + 레이트리밋 + 멱등. `node:http`·`node:crypto` 만으로 가능(의존성 0).
- **coalesce 는 Orbit 의 "새 변경 자동 검사" 에 정확히 필요**: 한 브랜치에 푸시가 연달아 오면 마지막 head 만 검사(카드도 head tree 에 묶여 있어 옛 head 는 어차피 만료).
- "툴셋은 사람만 올린다": 담당 에이전트가 자기 권한(위임 범위, 쓰기 가능 경로)을 스스로 넓히는 경로를 막는 규칙으로 일반화 — ORB-12(위임 worktree 고정·권한)와 직결.
- 템플릿 점 표기 + 선언적 filters + `deliver_only` (LLM 없는 통보)는 ORB 의 "월간 보고서/SLA 알림" 같은 **결정론적 통보**에 쓸 만하다.
- `script` 훅(임의 스크립트 실행)은 skip — Orbit 은 선언적 규칙만.

**차용 판정: adopt**(시크릿 필수·fail-fast·404 통일·레이트리밋·멱등·본문 상한·coalesce·"인증≠신뢰"·권한 자기승격 금지) / skip(script 훅, 동적 구독 CLI 의 에이전트 주도)

---

## 9. 첫 채널 후보 — ntfy (폐쇄망 친화) [관찰] (`website/docs/user-guide/messaging/ntfy.md`)

- HTTP pub/sub. 공개 `ntfy.sh` 도, 자체 호스팅도 된다. 어댑터는 `httpx` 만 사용(SDK·데몬·Node 불필요) → Orbit 에서는 `fetch` 로 대응 가능.
- **신원 모델**: ntfy 에는 인증된 사용자 신원이 없다. 메시지 `title` 은 발행자 제어라 인가에 쓰지 않는다. **토픽 이름 자체가 신원**이고 `NTFY_ALLOWED_USERS` 는 보통 토픽 이름 한 개다. 따라서 토픽을 아는 사람은 누구나 에이전트와 대화할 수 있다 → 신뢰 경계를 만들려면 (1) 자체 호스팅 + ACL, (2) 계정 토큰이 있는 예약 토픽, (3) 길고 추측 불가능한 토픽(로그·스크린샷으로 샘플 유출). 문서가 "민감 데이터는 접근 제어가 걸린 토픽이 아니면 넣지 말라" 고 명시.
- **아웃바운드 전용 모드**: 허용목록을 비워 두면 에이전트는 인바운드에 응답하지 않는다 — 휴대폰은 푸시만 받는 단방향.
- 설정: `NTFY_TOPIC`(수신), `NTFY_PUBLISH_TOPIC`(발신, 기본=수신), `NTFY_SERVER_URL`, `NTFY_TOKEN`(Bearer 또는 user:pass), `NTFY_MARKDOWN`(`X-Markdown`), `NTFY_HOME_CHANNEL`(cron 기본 대상). `standalone_sender_fn` 으로 게이트웨이 없이 `hermes send ntfy:<topic>` 가능.

**Orbit 대응**: 단방향 알림(아웃바운드 전용)은 승인 경로가 아니므로 위험이 가장 낮다 — **"알림만" 채널로 첫 구현**, 답을 받는 양방향은 신원 확인이 강한 채널(자체 호스팅 Mattermost 등) 또는 ntfy 의 인증 토큰 + 페어링 뒤로 미룬다. 사용자 환경에 Mattermost 연결이 있다는 점(도구 목록)은 사실이나 Orbit 제품 요구는 아니다 **[추론]**.

**차용 판정: adopt**(아웃바운드 전용 모드·토픽=신원 경고·표준 환경 변수 구성) — 양방향은 adapt

---

## 10. 채널 디렉터리·훅 (곁가지)

- `gateway/channel_directory.py`: 플랫폼별 도달 가능 채널/연락처 캐시. 시작 시 빌드, **5분마다 갱신**, `<HERMES_HOME>/channel_directory.json`. 사용자 별칭 오버레이 `channel_aliases.json`(재생성 파일을 손으로 고쳐도 덮이지 않게 매 빌드·로드 시 재적용, 첫 트래픽 전에도 이름 지정 가능). `_SKIP_SESSION_DISCOVERY = {local, api_server, webhook}`: 이 플랫폼의 과거 세션 출처는 **전송 대상이 되지 않는다**. Slack 갱신 실패는 (team, 오류) 당 1시간에 1회만 경고.
- `gateway/hooks.py`: `~/.hermes/hooks/<name>/{HOOK.yaml, handler.py}` 를 **임의 Python 으로 동적 로드**, 이벤트 `gateway:startup, session:start/end/reset, agent:start/step/end, command:*`. 오류가 파이프라인을 막지 않는다. 멀티플렉스 시 훅 디렉터리를 호출 시점의 프로필로 해석(수정 이력: 시작 프로필의 훅이 다른 프로필의 메시지에 실행되던 위험).
- Orbit: 별칭 오버레이는 adapt(채팅 ID → 사람이 읽는 이름), 훅은 **skip**(임의 코드 로딩; Orbit 은 선언적 구독 규칙만).

---

## 11. 데이터 모델 요약

| 엔티티 | 주요 필드 | 위치 |
|---|---|---|
| SessionSource | platform, chat_id, chat_type, user_id, thread_id, scope_id, profile, role_authorized, is_bot | `gateway/session.py:66` |
| SessionEntry | session_key, session_id, origin, suspended, resume_pending, active_turn_token, transport_profile, model_override | `gateway/session.py:482` |
| gateway_routing / sessions (SQLite) | scope, session_key, entry_json, origin_json, handoff_state/platform/error | `hermes_state_gateway.py` |
| gateway_heartbeats | backend_id, pid, started_at, last_heartbeat, profile, host | `hermes_state_gateway.py` |
| delivery_obligations | obligation_id, state(pending/attempting/delivered/failed/abandoned), attempts, owner(pid+start fingerprint), created_at | `gateway/delivery_ledger.py` |
| cron delivery queue | execution_id, state(pending/delivering/delivered/failed/unknown/suppressed) | `cron/delivery_queue.py` |
| kanban_notify_subs | task, platform, chat, thread, user_id, notifier_profile, delivery_mode, last_event_id | `hermes_cli/kanban_db_notify.py` |
| PairingStore 파일 | pending(해시 코드, TTL), approved(user_id, name), rate_limits, declined | `gateway/pairing.py` |
| PlatformConfig / HomeChannel / GatewayConfig | enabled, token, home_channel, channel_overrides, extra / unauthorized_dm_behavior, on_all_adapters_down, max_concurrent_sessions, multiplex_profiles | `gateway/config.py` |
| ProfileRoute | name, platform, profile, guild_id, chat_id, thread_id, user_id, enabled, bot_profile | `gateway/profile_routing.py` |
| ExecApprovalPrompt / _ApprovalEntry | chat_id, session_key, text, actions[], request_id, result, reason | `gateway/platforms/base_exec_approval.py`, `tools/approval.py` |
| SendResult | success, message_id, error, retryable, retry_after, error_kind | `base.py:1703` |
| 이벤트 재생 링 | seq, epoch, evicted_through, 바이트 상한 | `tui_gateway/event_replay.py` |
| SlashAccessPolicy | enabled, admin_user_ids, user_allowed_commands | `gateway/slash_access.py` |

Orbit 쪽 대응 필드(관찰): `AnswerEvent{schemaVersion, type, cardId, cardVersion, target, answer, by{name,identityVerified}, channel, at, adapter}` (`src/runner/decisions.ts`), `channel: "web"|"cli"|"host"` (`src/contract/types.ts:159`).

---

## 12. 함정·불일치 목록 (이슈·주석 근거)

1. 문서의 "Admin: /pair" 흐름 vs 코드의 CLI 승인(`/pair` 슬래시 명령 미발견) — 문서 불일치.
2. 문서가 말하는 자동 서킷브레이커 vs 코드 주석 "NOT a circuit breaker" (`needs_attention` 플래그만).
3. 승인자 = 요청자 미검증: 공유 그룹 세션에서 허용 사용자 누구나 `/approve`.
4. 낡은 탭이 "Approved" 거짓 성공을 보이던 회귀(#63501) → resolve 먼저, `count==0` 이면 성공 표시 금지.
5. 하드코딩 60초 타임아웃이 호스트 카드 대기 중 스스로 deny 를 만들던 문제(#73403).
6. 마감 직후 도착한 선택이 타임아웃으로 소실되던 경합(#112548) → pop + 결과 확정을 한 락 안에서.
7. 어댑터 치명 오류 핸들러가 disconnect 중 취소돼 좀비 게이트웨이(#81335), 재연결 큐 등록 순서 오류(#80598).
8. 재연결 감시자가 죽으면 영구 장애(#70344, #90386) → 감독 + 슬로우 티어 재생성.
9. 임시 env 탈취/기본 프로필 폴스루(#72348, #86905), 퇴출이 기본 스코프로 flush 해 기억 오염.
10. 긴 FloodWait 의 인라인 슬립이 어댑터 전체 인바운드를 멈춤(#91969).
11. 크래시 후 중복 전달 vs 유실 정책 충돌 — 장부는 at-least-once+마커, cron 큐는 at-most-once(unknown): 한 시스템 안에 두 의미론이 공존해 사용자가 혼동하기 쉽다.
12. 게이트웨이 시작 시 토큰 락 충돌이 감독자 재시작 루프를 일으킴 → exit 78 로 해결.
13. Telegram `update_id` 가 재시작 후 임의 리셋 → 숫자 워터마크 대신 ID 집합.
14. 재생 링 퇴출이 seq 카운터까지 지워 클라이언트가 이벤트를 조용히 버림(#100122).
15. ntfy: 토픽을 아는 누구나 인바운드 가능 — 신원 모델 자체가 약함(문서가 경고).
16. 웹훅: 비신뢰 페이로드 필드가 프롬프트에 들어가는 구조적 위험(문서가 "블록리스트로 불가" 라고 인정).
17. 에이전트 생성 웹훅 구독이 스스로 도구 권한을 올릴 수 있던 위험(GHSA-2fmg-cjqm-hhrj 계열) → CLI 에서 `toolsets` 플래그 제거, 조회 키를 인증된 user_id 로.
18. 문서 함정: 헤드리스 Bot Mode 에서 `message_agent` 노출 두 조건 수동 충족.
19. 프로세스 크기·복잡도(base.py 4933줄, 인바운드 파이프라인 단계가 많음) — 순서 하나를 바꾸면 인증 우회가 되는 구조이므로 단계 순서를 테스트로 고정할 필요(Orbit: 순서 검증 테스트).

---

## 13. 차용 요약 표

| # | 기능 | 판정 | Orbit 위치 |
|---|---|---|---|
| 1 | 어댑터 계약·SendResult·오류 7종·능력 플래그·`enabled:false` 우선 | adapt | 신규 `src/gateway/` |
| 2 | 임의 코드 플러그인·훅 로딩 | skip | — |
| 3 | 세션키 단일 함수 + provenance | adapt | 신규 + `AnswerEvent.adapter` |
| 4 | 인바운드 관문 순서 + 순서 고정 테스트 | adopt | 신규 |
| 5 | 허용목록(ID 비교) + 페어링(해시·TTL·락아웃·대역 외 승인) | adopt | 신규 + `src/cli` |
| 6 | 채팅 승인: fail-closed 대기·명시 명령·1회성 콜백 | adapt (접수≠적용) | `decisions.ts` 앞단 |
| 7 | 버튼 탭 인증 게이트 + 거짓 성공 금지 | adopt | 신규 어댑터 |
| 8 | 전달 장부 상태기계(attempting 마커·소유자 지문) | adopt | 신규 장부 |
| 9 | at-most-once(unknown) 전달 정책 | adapt | 외부 통보 전용 |
| 10 | 전달 대상 문법 + 죽은 대상 스킵 | adapt | 신규 |
| 11 | send_message 비등록 + 단일 초크포인트 redaction | adopt | `secrets.ts` 연결 |
| 12 | 구독 + 커서 outbox(CAS rewind, MAX_SEND_FAILURES) | adapt | 담당 에이전트 알림 |
| 13 | ESTOP 센티널(깨져도 engaged) | adopt | 신규 전역 일시정지 |
| 14 | 재연결 감시자 + 감독 + 종료 코드 | adapt | 신규 |
| 15 | 토큰 중복 락 | adopt | 신규 |
| 16 | 프로젝트 = 라우트 대상(구체성 점수·미서빙 거부) | adapt | 담당 에이전트 대장 |
| 17 | 멀티플렉스 env 스코프(ContextVar) | skip (명시 인자로 대체) | — |
| 18 | 타입 이유 코드 | adopt | 에이전트 실패 보고 |
| 19 | 이벤트 재생 링(seq·epoch·절단) + 서버→클라 요청 재전달 | adapt | ORB-14 |
| 20 | 웹훅 입구(HMAC·멱등·coalesce·인증≠신뢰·권한 자기승격 금지) | adopt | 신규 opt-in 입구 |
| 21 | ntfy 아웃바운드 전용 | adopt | 첫 채널 |
| 22 | 릴레이 커넥터·Bot Mode 그룹 룸·peer | skip | — |
| 23 | 크래시 후 세션 자동 재개 | skip (카드 재발급으로 대체) | ORB-6 |
| 24 | 인바운드 update 영수증(집합) | adapt | 신규 |

---

## 14. 열린 질문 / 확인하지 못한 것

- [모름] `gateway/status.py`(2151줄, scoped lock·runtime status), `control_socket.py`, `mirror.py`, `restart.py`, `lifecycle_ledger.py`, `session_recovery.py`, `hosted_room*` 는 열람하지 않았다.
- [모름] `bot_loop_guard.py` 의 수치(예산·쿨다운).
- [모름] `tui_gateway/server.py` WS 인증(토큰/Origin) 세부 — ORB-14 의 세션 인증·Host 거부에 참고할 수 있으나 이번엔 확인 못 함.
- [모름] Node 22 내장 WebSocket 클라이언트로 Slack/Mattermost 연결이 가능한지, Windows 에서 안정적인지.
- [모름] 한국 SI/SM 팀이 실제로 쓰는 메신저(카카오워크·네이버웍스·Teams·Slack·Mattermost) 중 우선순위 — 제품 방향이므로 사용자 결정.
- [결정 필요] `AnswerEvent.channel` 에 채팅 값을 추가하는 계약 변경과 `identityVerified` 승격 규칙은 `docs/planning/decisions.md` 사용자 승인 대상.
- [결정 필요] 채팅에서 approve 단일 탭을 허용할지(view hash 문제), 알림 + 딥링크로만 둘지.
- [추론 검증 필요] 웹훅을 "git 재조회 힌트" 로만 쓰는 설계가 폐쇄망에서 폴링 대비 어떤 이점이 있는지.
