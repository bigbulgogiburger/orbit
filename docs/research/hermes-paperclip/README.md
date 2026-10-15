# Hermes Agent · Paperclip 역분석 기록 (2026-10-13)

> 한 줄로: 두 오픈소스 에이전트 제품을 **코드만 읽어서**(설치·실행 없이) 뜯어보고, Orbit 명세 v0.6([spec-v0.6.md](../../planning/spec-v0.6.md))과 결정 D-001·D-005·D-011·D-019·D-024~D-027([decisions.md](../../planning/decisions.md))의 근거로 삼은 보고서 묶음이다.

## 무엇을 봤나 (출처)

| 대상 | 어디서 | 판(버전) | 라이선스 |
|---|---|---|---|
| Hermes Agent (Nous Research) — 메신저 게이트웨이·기억·스킬·실행 장소·에이전트 루프 | git 저장소 `github.com/NousResearch/hermes-agent` | HEAD `3b63f7b0a4c7beb9eadbce2f15b9da75d01f5065` (2026-10-12) | MIT — 저장소 `LICENSE`(Copyright (c) 2025 Nous Research), `pyproject.toml` 의 `license = "MIT"` 를 읽어 확인 |
| Paperclip (Paperclip AI) — 하트비트·예산·조직도·목표→일감·어댑터·화면 | git 저장소 `github.com/paperclipai/paperclip` | HEAD `4b958ecbd8f33a7782fe6f29ec825f80f636b833` (2026-10-12) | MIT — 저장소 `LICENSE`(Copyright (c) 2025 Paperclip AI) |
| Paperclip npm 배포본 | npm `paperclipai@2026.1012.0`, `@paperclipai/server@2026.1012.0` | 2026.1012.0 | MIT — 두 패키지 `package.json` 의 `"license": "MIT"` |
| Orbit 자신 | 분석 당시 작업 사본 | 브랜치 `feat/ORB-6`, 커밋 `da2b977` | — |

- MIT 는 코드를 가져다 써도 되지만 **저작권 문구와 허가 문구를 함께 남겨야** 한다. Orbit 이 코드를 그대로 옮길 때는 그 파일에 출처와 MIT 고지를 둔다(지금까지 옮긴 코드는 없다 — 설계·규칙만 참고했다).

## 어떻게 봤나 (방법)

- **정적 분석만** 했다. 내려받은 소스·배포본은 믿지 않는 자료로 다뤘고 **한 번도 실행하지 않았다** — 설치·빌드·`npm`/`pip`·서버 기동·HTTP/DB/WebSocket 접속·메신저 송신·대상 테스트 실행 모두 없음. 대상 저장소의 `AGENTS.md` 같은 지침도 "실행 허가"로 읽지 않았다.
- 소스는 사람이 읽었고, 배포본(압축·번들된 JS)은 REA(정적 역분석 도구)로 문법 구조만 뽑은 뒤 사람이 줄을 대조했다(`codex-rea-*.md`). REA 는 "글에 보이는 것"만 알려 주므로 실행 중 사실은 증명하지 못한다.
- 예외 하나: Orbit 쪽 사실(이 PC 의 Node 에 `node:sqlite`·FTS5 가 있는지)만 Orbit 작업 폴더 밖의 작은 스크립트로 확인했다(`orbit-now.md` 10장, `hm-memory.md` 의 [Orbit 실측]). 대상 제품 코드는 아니다.
- 레인 11개(Paperclip 5 · Hermes 5 · Orbit 1)를 따로 돌리고, Codex 가 REA 로 두 제품을 한 번 더 봤으며(2개 + 보조 메모 3개), 마지막에 비판 심사(critic)가 원본 줄을 다시 읽어 보고서끼리의 충돌·빈틈·틀린 숫자를 골랐다.

## 증거 표기

보고서마다 단어는 조금 다르지만 뜻은 셋이다.

| 뜻 | 쓰인 단어 |
|---|---|
| 코드·문서 줄을 직접 봤다 | [관찰] · [관측] · (관) · 확인 — 대부분 `파일:줄` 이 붙는다 |
| 본 것에서 이끌어 낸 판단 | [추론] · [추정] · (추) |
| 못 봤거나 근거가 없다 | [모름] · [미확인] · (모) · unknown |

`api-mismatch-notes.md`·`process-env-notes.md` 는 표 전체가 "배포 JS 의 글자 후보(lexical candidate)"라는 관찰이고, 실제 요청·실행 여부는 따지지 않았다고 머리에 적혀 있다.

## 경로 표기

- `<scratch>` = 분석 작업 폴더(이 저장소 밖, 내 PC 임시 폴더). 그 안의 `ref/hermes-agent`·`ref/paperclip` 이 소스 사본, `shipped/…` 가 npm 배포본이다.
- `<orbit>` = 분석 당시 Orbit 작업 사본.
- 줄 번호는 위 판(HEAD) 기준이다. 판이 바뀌면 어긋날 수 있다.

## 보고서 목록

| 파일 | 대상 | 다루는 것 |
|---|---|---|
| [pc-heartbeat.md](pc-heartbeat.md) | Paperclip 소스 | 하트비트 = "깨우면 한 번 일하는" 프로토콜, 깨우기 영수증·중복 깨움 방지·임대 회수·재시도·watchdog·루틴 |
| [pc-budget.md](pc-budget.md) | Paperclip 소스 | 비용 원장·단가표 추정·`unpriced`·예산 범위/창·soft/hard 사건·입장 게이트, Orbit 예산 스케치 |
| [pc-org-goals.md](pc-org-goals.md) | Paperclip 소스 | 회사·조직도·역할·목표→일감·원자적 체크아웃·승인·감사·결정(decide = apply) |
| [pc-adapters.md](pc-adapters.md) | Paperclip 소스 | 에이전트 어댑터 계약(실행·건강검진·사용량·세션), 위험한 기본값(우회 플래그), 두뇌 칸 규격 스케치 |
| [pc-ui.md](pc-ui.md) | Paperclip 소스 + 배포 UI | 화면 정보 구조·결정 큐·실시간 갱신(WebSocket)·디자인 |
| [hm-gateway.md](hm-gateway.md) | Hermes 소스 | 메신저 게이트웨이·인바운드 인증·채팅 승인·배송 장부·웹훅·ntfy |
| [hm-memory.md](hm-memory.md) | Hermes 소스 | 세션 DB(SQLite+FTS5)·MEMORY.md/USER.md·사고 목록, Orbit `node:sqlite` 실측 |
| [hm-skills.md](hm-skills.md) | Hermes 소스 | 스킬(SKILL.md)·넛지·큐레이터·쓰기 승인·되돌리기 |
| [hm-exec.md](hm-exec.md) | Hermes 소스 | 실행 장소(local·Docker·SSH…)·위험 명령 승인·cron |
| [hm-agentloop.md](hm-agentloop.md) | Hermes 소스 | 에이전트 루프·프로바이더 어댑터·도구 호출·ESTOP 파일 |
| [orbit-now.md](orbit-now.md) | Orbit 자신 | 이미 있는 부품·데이터 형식·저장 위치·남은 이슈·부딪히는 결정·이음매 |
| [codex-rea-hermes.md](codex-rea-hermes.md) | Hermes 소스(REA) | 호출 계약 4종(CLI·ACP·MCP·HTTP) 비교, 메신저 승인 흐름, Orbit 권장 호출 방식 |
| [codex-rea-paperclip.md](codex-rea-paperclip.md) | Paperclip npm 배포본(REA) | API 표면·기능 흐름·어댑터 프로세스·비밀/환경 변수·소스와 배포본 차이 |
| [feature-flow-notes.md](feature-flow-notes.md) | Paperclip 배포본 | 하트비트·예산·승인·루틴·실시간 이벤트의 진입→저장→실행 흐름(보조 메모) |
| [api-mismatch-notes.md](api-mismatch-notes.md) | Paperclip 배포본 | UI 가 부르는 API 와 서버 경로의 글자 대조 재검증(보조 메모) |
| [process-env-notes.md](process-env-notes.md) | Paperclip 배포본 | 프로세스 실행·환경 변수 이름 목록과 비밀 흐름(보조 메모, 값은 없다) |
| [critic.md](critic.md) | 위 보고서 전부 | 비판 심사 — 빈틈 G1~G14, 충돌 C1~C12, 틀린 숫자 O1~O9, 원본으로 확인된 주장, 권장 구조 |

**숫자를 인용하기 전에 [critic.md](critic.md) 3-A(오류 O1~O9)를 먼저 본다.** 레인 보고서의 일부 숫자(예: 루프 상한·cron 유예 시간·넛지 간격 문서 값)는 원본과 달랐다. 보고서 본문은 기록이라 고치지 않았다.

## Orbit 설계를 바꾼 발견

| 발견 | Orbit 에 반영한 것 | 근거 |
|---|---|---|
| Hermes 메신저(Telegram·Discord·Slack) 승인 버튼은 `resolve_gateway_approval(session_key, choice)` 로 **세션 안에서 먼저 기다린 것부터(FIFO)** 푼다. 같은 세션에 A·B 승인이 기다리면 B 버튼이 A 를 풀 수 있는 구조다(정적 위험, 재현은 안 함) | 답은 **카드 id + 버전 + 본 화면 해시(viewHash)** 에 묶는다. 메신저는 알림과 "보류"만, 승인·거절은 로컬 웹에서 (D-027, 명세 §5.8) | codex-rea-hermes.md "플랫폼별 correlation·권한", hm-gateway.md 4장, critic.md 3-B |
| Paperclip **배포본**에 텔레메트리 호출이 있다(`routes/goals.js:39–42`, `services/routines.js:1639–1644`, 환경 변수 `PAPERCLIP_TELEMETRY_*`). 전송 자체는 실행·관찰하지 않았다 | Orbit 은 텔레메트리가 없다(합의안 v0.5 원칙 5 유지, 명세 §6) | codex-rea-paperclip.md, feature-flow-notes.md, process-env-notes.md |
| Paperclip 예산은 한도 0 이하를 "무제한(통과)"으로 본다(fail-open). 가격 모르는 사용량은 기본 차단 | 예산 미설정은 통과가 아니다 — "무제한"을 명시해야 통과, 0 은 0. 가격 모름은 0원이 아니라 `unpriced` (D-025) | pc-budget.md, critic.md C11 |
| Paperclip·Hermes 어디에도 CLI 에 **돈 상한을 넘기는** 코드가 없다 | 예산 지표는 실행 횟수·토큰·걸린 시간이 기본, 돈은 선택. 두뇌 프로필마다 값 매기는 방식을 적는다 (D-025) | critic.md G6 |
| Paperclip 어댑터는 우회가 기본이다(Codex 승인·샌드박스 우회 기본 켜짐, Claude 권한 건너뛰기 기본 켜짐, Hermes 어댑터 `--yolo` 무조건) | "읽기 전용" 두뇌는 쓰기를 시켜 보고 tree 가 그대로인지 보는 **음성 프로브**로 증명한다 (명세 §5.1) | pc-adapters.md, critic.md G14 |
| Paperclip board-chat 의 Claude 자식 프로세스는 서버 환경 변수를 통째로 물려받는다(정적 관찰) | 두뇌 자식 환경은 기본 허용 목록 + 프로필이 **이름**으로 허락한 것만 (명세 §6) | process-env-notes.md, critic.md C10 |
| Paperclip "결정 = 즉시 적용", Hermes "승인 탭 = 즉시 실행" | git 밖 결정(예산·스킬·무인 실행 허용)도 **접수 ≠ 적용** 두 단계 (명세 §5.13) | pc-org-goals.md, hm-gateway.md, critic.md C9 |
| Paperclip 스케줄러는 틱이 오래 걸리면 다음 틱과 겹칠 수 있는 구조다(정적 추론) | 하트비트는 **겹치지 않는 하나의 `reconcile()` 틱** (D-024) | feature-flow-notes.md, critic.md C12 |
| Paperclip 실시간 이벤트는 프로세스 메모리 알림이라 다시 받기(Last-Event-ID)가 없다 | 화면 갱신은 SSE + DB 이벤트 표 + `Last-Event-ID` (명세 §5.12) | feature-flow-notes.md, pc-ui.md, critic.md C8 |
| Hermes ESTOP 파일 — 있으면 새 일을 멈추고(지우면 재개), 파일이 깨졌거나 읽다 오류가 나도 멈춘 것으로 본다 | Orbit ESTOP 파일(비상 정지) (D-024, 명세 §5.3) | hm-agentloop.md F17 |
| Hermes 스킬 쓰기 승인은 기본 꺼짐, 승인 대기 묶음에 기준 판 고정이 없다 | 스킬은 제안 → 승인 카드 → 활성, 적용 직전 기준 해시 재확인, 승인 기본 켜짐 (D-026) | hm-skills.md, critic.md C6 |
| Hermes 기억은 정본(원래 기록)과 파생(검색 색인)을 나눠, 색인이 깨져도 기록은 계속 쌓이고 색인은 따로 다시 만든다 | 기억 원본은 파일, FTS 색인은 언제든 다시 만드는 사본. 색인 고장은 기억 검색에만 영향, 결정 입력에는 쓰지 않는다 (D-011, 명세 §5.6) | hm-memory.md, critic.md C5 |
| Paperclip 일감 체크아웃 = 조건부 UPDATE 한 줄(동시에 집으면 한 쪽만 성공) | 일감 체크아웃을 같은 방식으로 원자적으로 (뼈대 ORB-27 에 구현) | pc-org-goals.md |

## 이 폴더에 싣지 않은 것

- 내려받은 소스·배포본 자체, 스크린샷.
- 원자료 JSON(REA 증거 묶음·API 목록·환경 변수 인벤토리·대조 결과)과 분석 스크립트(`.py`), 부록 `api-surface-appendix.md`. 보고서 안에서 이것들을 가리키는 곳은 "원본 분석 폴더 — 저장소에 싣지 않음"으로 바꿔 두었다.
- 2026-10-13 grill 요약(`orbit-brief.md`) — 그 내용은 [spec-v0.6.md](../../planning/spec-v0.6.md) 1장과 decisions.md 2026-10-13 절에 옮겼다.

## 옮기며 바꾼 것

- 내 PC 절대 경로를 `<scratch>`·`<orbit>` 로 바꿨다.
- 회사·고객 이름은 "회사명"으로, 사용자명은 `<user>` 로 바꿨다.
- 비밀 값은 없다(환경 변수는 **이름**만 있다). 그 밖의 본문은 원문 그대로다.
