# Hermes Agent 정적 역분석과 Orbit 호출 계약

분석일: 2026-10-13. 결론은 **로컬 최소 어댑터는 `hermes chat --format stream-json`, 사용자 승인 왕복이 필요하면 ACP, 상주·원격 실행은 전용 프로필을 전제로 `/v1/runs`**다. `mcp_serve.py`는 두뇌 실행기가 아니라 메신저 브리지다. 어떤 경로의 에이전트 완료도 Orbit의 검사 성공·사람 승인·머지 허용으로 승격하지 않는다.

## 대상 식별

- 공통 기준 `S` = `<scratch>`.
- 아래 `H/` = `S/ref/hermes-agent/`, `P/` = `S/ref/paperclip/`, `O/` = `<orbit>/`. `경로:시작-끝`은 이번 정적 읽기의 소스 줄이다.
- Hermes HEAD: `3b63f7b0a4c7beb9eadbce2f15b9da75d01f5065`, commit time `2026-10-12T16:42:41-07:00`. 메시지: Windows long profile path 설치 수정. 초기 tracked/untracked 상태 출력은 비어 있었다.
- Paperclip HEAD: `4b958ecbd8f33a7782fe6f29ec825f80f636b833`, `2026-10-12T15:59:27-07:00`. 초기 상태 출력은 비어 있었다.
- Orbit 관찰 HEAD: `da2b97765220470769dbd4eaa40b8c845116631e`. Orbit은 읽기만 했다. `S/orbit-brief.md`의 2026-10-13 확정 방향을 권장안의 기준으로 삼았다. 이전 합의안의 후속 항목을 오늘 브리프보다 우선하지 않았다.
- 설치, build, npm/pip 명령, 대상 Python import, Hermes·Paperclip 실행, HTTP 요청, 메신저 송신, 테스트 실행은 하지 않았다. REA는 소스를 inert text/AST로 분석했다. 분석용 Python은 표준 라이브러리로 파일을 읽는 용도로만 사용했다.
- `H/AGENTS.md`, `H/web/AGENTS.md`, `H/tui_gateway/AGENTS.md`, desktop 지침을 읽었다. 대상 지침은 실행 허가로 취급하지 않았다. `tui_gateway/`에서 JS/TS 파일은 검색되지 않아 Python 소스 읽기로 다뤘다. `tests-js/`와 TS/Python 테스트는 참고 소스이며 통과 증거가 아니다.

REA는 `detail:"summary", max_heap_mb:4096`로 web과 ui-tui를 분석했다. web 원 호출은 MCP 300초 대기 제한에 걸렸지만 같은 세션의 retained Evidence를 회수했다. web은 관련 파일 228개, JS/TS 223개 파싱, parse failure 2개이며 application/semantic coverage가 partial이다. ui-tui 전체의 짧은 2초 분석은 inventory만 남겼다. 이후 `ui-tui/src/app`을 120초 예산으로 좁혀 50개 파일 전부 파싱했다. 의미 그래프 일부는 메모리 한도로 생략됐다. Desktop의 의미 있는 진입 범위는 `apps/desktop/electron`으로 잡고 120초 예산으로 분석했다. 관련 파일 643개, JS/TS 642개 파싱, parse failure 1개이며 semantic coverage는 partial이다. Desktop renderer와 `apps/shared`는 필요한 소스를 직접 읽었다. bootstrap-installer는 실행 계약 조사에서 제외했다. 이 범위를 전체 앱의 완전 분석이라고 부르지 않는다.

## 대시보드·TUI API 표면

### 세 가지 서로 다른 전송 경로

1. **웹 관리 화면**: React SPA → `web/src/lib/api.ts`의 fetch wrapper → `hermes_cli/web_routers/*` REST. `web_server.py:1031-1061`에서 topic router들을 실제 mount한다.
2. **웹 기본 채팅**: `ChatPage`의 xterm → WS `/api/pty` → PTY 안의 실제 `hermes --tui`. React가 기본 transcript/composer를 다시 구현한 구조가 아니다. `H/web/src/pages/ChatPage.tsx:1222-1280`, `H/hermes_cli/web_routers/chat_ws.py:538`, `H/hermes_cli/pty_bridge.py`가 근거다. POSIX PTY이므로 native Windows 지원을 이 구조만으로 선언할 수 없다.
3. **TUI·Desktop의 구조화 채팅**: Ink → stdio JSON-RPC → `python -m tui_gateway.entry`; Desktop → headless `hermes serve` → WS `/api/ws` → 같은 dispatcher. `H/ui-tui/src/gatewayClient.ts:455`, `H/apps/desktop/electron/backend-command.ts:1-22`, `H/web/src/lib/gatewayClient.ts:29-61`, `H/hermes_cli/web_routers/chat_ws.py:695-717`.

웹 sidebar의 JSON-RPC sidecar와 PTY 자식은 동일 세션이라고 가정하면 안 된다. PTY 자식이 `/api/pub`로 보낸 event를 channel별 `/api/events`로 전달하는 별도 경로가 있다. `/api/events`는 **WebSocket**, SSE가 아니다. 수신 전용 클라이언트는 RPC/replay를 끈다. `H/web/src/lib/eventsFeedClient.ts:1-10,27-40,68-75`, `H/hermes_cli/web_routers/chat_ws.py:722-770`.

웹·TUI·Desktop 및 shared production 소스에서 `EventSource`/`text/event-stream` 사용은 찾지 못했다. 이는 해당 범위의 검색 결과다. Python API 서버의 `/v1/runs`와 OpenAI 호환 응답은 SSE를 지원한다.

REST 인증은 loopback의 주입 session token과 gated cookie 모드를 나눈다. gated WS는 `POST /api/auth/ws-ticket`로 매 연결마다 single-use ticket을 받아 query에 넣는다. frontend 주석상 TTL은 30초다. loopback에서는 token query를 사용한다. `H/web/src/lib/api.ts:167-254,263-298`. 실제 만료/거부 동작은 실행 검증하지 않았다.

### 화면과 API 목록

아래 목록은 중앙 API wrapper의 경로·HTTP method를 직접 대조한 정적 호출 표면이다. `{id}` 등은 URL-encoded 동적 segment, `profile`은 선택한 관리 프로필이다. GET은 method 생략의 기본값이다. 표에 있는 wrapper가 존재한다는 사실과 모든 UI 상태에서 호출된다는 주장은 다르다.

| 화면·영역 | 읽기 API | 변경 API | 근거 |
|---|---|---|---|
| Sessions `/sessions`, ChatSessionList | GET `/api/sessions`, `/api/sessions/{id}`, `/{id}/messages`, `/{id}/latest-descendant`, `/search`, `/empty/count`, `/stats`, `/{id}/export`; GET `/api/chat/workspaces` | DELETE `/{id}`, `/empty`; POST `/bulk-delete`, `/import`, `/prune`; PATCH `/{id}` 제목 | `H/web/src/lib/api.ts:445-546,919-927`; `SessionsPage.tsx:1005,1086,1218-1462` |
| Chat `/chat` | WS `/api/pty`, `/api/ws`, `/api/events?channel=...`; GET `/api/model/info`, `/api/model/options`, `/api/chat/workspaces` | PTY bytes, resize 제어; POST `/api/model/set`, `/api/chat/image-upload`; 내부 WS `/api/pub` | `ChatPage.tsx:1222-1280`; `ChatSidebar.tsx:7-18,379-380,648`; `lib/chatImagePaste.ts:145` |
| Skills `/skills` | GET `/api/skills`, `/api/skills/content?name=...`, `/api/tools/toolsets`; hub `/search`, `/sources`, `/preview`, `/scan` | PUT `/api/skills/toggle`, `/api/skills/content`; POST `/api/skills`; hub POST `/install`, `/uninstall`, `/update` | `api.ts:848-910,1416-1449`; `SkillsPage.tsx:168-212,951-1016,1408` |
| Cron `/cron` | GET `/api/cron/jobs?profile=...`, `/delivery-targets`, `/blueprints`; model/toolset/skill selectors | POST `/jobs`, `/{id}/pause`, `/{id}/resume`, `/{id}/trigger`, `/blueprints/instantiate`; PUT `/{id}`; DELETE `/{id}` | `api.ts:697-745`; `CronPage.tsx:631-707,737-846`; backend `web_routers/cron.py:668-734,858-877` |
| Memory 상태: System `/system` | GET `/api/memory`; provider `/api/memory/providers/{provider}/config` | PUT provider config, `/api/memory/provider`; POST provider `/setup`, `/api/memory/reset` | `api.ts:1289-1321`; `SystemPage.tsx:268-290,1207-1245` |
| Memory provider 선택: Plugins `/plugins` | GET `/api/dashboard/plugins/hub`, `/catalog`; provider config | PUT `/api/dashboard/plugin-providers`; provider setup | `api.ts:1076-1129,1291-1316`; `PluginsPage.tsx:297-366,448-480,581-772` |
| Gateway·System·sidebar | GET `/api/status`, `/api/system/stats`, `/api/gateway/migrate/plan`, `/api/actions/{name}/status`, `/api/hermes/update/check` | POST `/api/gateway/start`, `/stop`, `/restart`, `/migrate`; POST `/api/hermes/update` | `api.ts:416,1053-1068,1326-1329,1377`; `SystemPage.tsx:268-282`; `hooks/useSidebarStatus.ts:5-22` |
| Channels `/channels` | GET `/api/messaging/platforms`; GET Telegram/WhatsApp `/onboarding/{id}` | PUT `/platforms/{id}`; POST `/{id}/test`; onboarding POST `/start`, `/{id}/apply`, DELETE `/{id}`; gateway restart | `api.ts:970-1049`; `ChannelsPage.tsx:234-288,739-879,1128-1281` |
| Models `/models`, Config `/config`, Keys `/env` | GET `/api/config`, `/defaults`, `/schema`, `/raw`; `/api/model/info`, `/options`, `/auxiliary`, `/moa`; `/api/env`; `/api/credentials/pool` | PUT config/raw/moa/env; POST model/set, env/reveal, credentials/pool; DELETE env、pool/{provider}/{index} | `api.ts:605-693,1267-1285` |
| Profiles `/profiles` | GET `/api/profiles`, `/active`, `/{name}/setup-command`, `/{name}/soul` | POST profiles/active, profiles, describe-auto; PUT description/model/soul; PATCH、DELETE profile | `api.ts:748-840` |
| Files `/files`, Logs `/logs`, Analytics `/analytics` | GET `/api/files`, `/api/files/read`, `/api/logs`, `/api/analytics/usage`, `/models` | POST `/api/files/upload-stream`, `/mkdir`; DELETE `/api/files` | `api.ts:552-602` |
| Toolsets | GET `/api/tools/toolsets`, `/{name}/config` | PUT `/{name}`, `/{name}/provider`, `/{name}/env`; POST `/{name}/post-setup` | `api.ts:873-910` |
| OAuth·MCP `/mcp` | GET `/api/providers/oauth`, provider `/poll/{id}`; GET `/api/mcp/servers`, `/oauth/flows/{id}`, `/catalog` | provider POST `/start`, `/submit`, DELETE provider/session; MCP POST servers, server `/auth`, `/test`, catalog `/install`; PUT `/enabled`; DELETE server | `api.ts:930-966,1159-1211` |
| Pairing `/pairing`, Webhooks `/webhooks` | GET `/api/pairing`, `/api/webhooks` | pairing POST approve/revoke/clear-pending; webhooks POST enable/create, PUT named enabled, DELETE named route | `api.ts:1216-1263` |
| Plugins·theme | GET `/api/dashboard/plugins`, `/rescan`, `/hub`, `/catalog`, `/themes`, `/font` | POST agent-plugins install/enable/disable/update、plugin visibility; DELETE agent-plugin; PUT theme/font | `api.ts:1071-1155` |
| System 운영 | GET `/api/ops/hooks`, `/checkpoints`, `/backup/download`, `/api/curator`, `/api/portal`, `/api/shared-metrics/consent` | POST doctor/security-audit/backup/import/import-upload/hooks/prompt-size/dump/config-migrate/debug-share/checkpoints/prune; DELETE hooks; PUT curator/paused、consent; POST curator/run | `api.ts:654-658,1332-1412` |
| 웹 인증·Console | GET `/api/auth/me`; POST `/api/auth/ws-ticket`; WS `/api/console` | POST `/auth/logout`, cookie 인증 경로와 console terminal 입력 | `api.ts:274-282,430-438`; `HermesConsoleModal.tsx:411-413`; `web_routers/chat_ws.py:299` |

내장 경로 연결은 `H/web/src/App.tsx:149-174`에 있다. 별도의 MemoryPage는 없으며 기억 상태는 System, provider 선택은 Plugins 화면에 있다. 프로필별 파일·설정을 관리하는 경로들은 `api.ts:95-144`의 profile routing 목록과 appendProfileParam을 사용한다. Orbit 프로젝트 ID와 Hermes profile/session ID를 동일시하지 않아야 한다.

갱신 방식도 화면마다 다르다. sidebar status는 10초 polling, Sessions overview와 Chat session list는 5초 polling, Logs는 5초 polling이다. Cron은 mount/profile 전환과 mutation 뒤 reload를 한다. System은 mount와 operation 뒤 reload이며 주석만 보고 지속 polling이라고 판단하지 않았다. Channels onboarding은 Telegram 약 2초, WhatsApp 약 1.5초 polling이다. `H/web/src/hooks/useSidebarStatus.ts:5-22`, `SessionsPage.tsx:1086`, `components/ChatSessionList.tsx:131`, `LogsPage.tsx:156`, `CronPage.tsx:690-699`, `SystemPage.tsx:268-300,323,365`, `ChannelsPage.tsx:739-779,1128-1166`.

### 구조화 JSON-RPC와 TUI 화면

| 화면·행동 | 요청·결과·이벤트 | 근거 |
|---|---|---|
| 새 채팅·작업 폴더 | `session.create {cwd,cwd_explicit,model,provider,profile,idempotency_key,...}` → runtime `session_id` + durable `stored_session_id` | `H/tui_gateway/contracts/sessions.py:119-152`; `ui-tui/src/app/useSessionLifecycle.ts:221-224` |
| prompt·transcript | `prompt.submit {session_id,text}` → status streaming/queued/steered/redirected; **접수 응답은 최종 결과가 아님** | `contracts/prompt_voice.py:26-79`; `ui-tui/src/app/submissionCore.ts:99-103` |
| 실시간 응답·활동 | `message.delta`, `message.complete`, `tool.start`, `tool.generating`, `tool.complete`, `session.usage` | `contracts/events.py:117-126,213,232`; `ui-tui/src/app/createGatewayEventHandler.ts` |
| 세션 선택·재연결 | `session.list`, `session.resume {session_id:storedId}`; 응답 runtime ID를 다시 사용. `session.events.since {session_id,last_seen}` → events/latest_seq/truncated/epoch/open_requests | `contracts/sessions.py:183-203,723-737`; `apps/shared/src/json-rpc-gateway.ts:546` |
| 승인·질문 | 서버→클라이언트 JSON-RPC request `approval` / `clarify`, 같은 wire id로 result 반환. `client.capabilities {server_requests:true}` 선언 | `contracts/server_requests.py:31-56,100-130`; `apps/shared/src/json-rpc-channel.ts:319,363,475-511` |
| 중단 | `session.interrupt {session_id}` → interrupted/not_interrupted. 요청 ack와 외부 프로세스 종료 확인은 별도 | `contracts/sessions.py:604-620` |
| 도구·스킬·명령 | `tools.list`, `toolsets.list`, `tools.configure {action,names,session_id?,profile?}`, `skills.manage`, `commands.catalog`, `complete.slash`, `slash.exec`, `command.dispatch` | `contracts/tools_mcp_plugins.py:19-90`; `methods_tools.py:1338-1383`; `ui-tui/src/app/createSlashHandler.ts:210` |

예시 wire:

```json
{"jsonrpc":"2.0","id":"o1","method":"session.create","params":{"cwd":"D:\\orbit-worktrees\\candidate","cwd_explicit":true,"model":"provider/model","provider":"provider-name","idempotency_key":"orbit-attempt-1"}}
{"jsonrpc":"2.0","id":"o2","method":"prompt.submit","params":{"session_id":"runtime-sid","text":"작업 설명"}}
{"jsonrpc":"2.0","id":"srq-1","method":"approval","params":{"session_id":"runtime-sid","request_id":"approval-id","command":"...","choices":["once","deny"]}}
{"jsonrpc":"2.0","id":"srq-1","result":{"choice":"deny"}}
```

`approval.request_id`와 JSON-RPC `srq-*` 응답 ID는 서로 다른 correlation이다. 재접속 시 open_requests를 복원하는 구조는 참고할 만하지만 Orbit의 카드 버전·증거 최신성은 추가해야 한다. Usage shape는 input/output/reasoning/cache_read/cache_write/cost_usd/cost_status 등의 **선택적** 필드다(`contracts/common.py:19-44`). 항상 비용을 반환한다는 보장은 아니다. Desktop의 승인·clarify renderer는 `src/app/session/hooks/use-message-stream/gateway-event/server-requests.ts:290-426`; TUI는 `createServerRequestHandler.ts:44-88`에서 대응한다.

## Hermes 호출 계약 4종 비교표

| 항목 | 비대화 CLI | ACP 서버 | MCP 서버 | HTTP API·게이트웨이 |
|---|---|---|---|---|
| 진입점 | `hermes chat -q/--query-file ... --format stream-json` | `hermes-acp` / `hermes acp`, stdio JSON-RPC | `hermes mcp serve`, stdio MCP | messaging gateway의 api_server, 기본 127.0.0.1:8642; `/v1/runs` |
| 작업 입력 | argv query 또는 query-file, `-`이면 stdin | `session/prompt` text blocks | 실행 task 없음; messages_send는 메시지 전송 | input string 또는 message 배열 마지막 content; instructions |
| cwd | `--in DIR`, 실제 chdir | session/new/load/resume.cwd, task 환경 override | 없음 | **요청별 cwd 소비 없음**; 전용 service/profile 설정 필요 |
| 허용 도구 | --toolsets + config disabled 목록 | config platform_toolsets.acp + disabled; mcpServers는 추가 capability | 고정 브리지 10도구 | **요청 tools/toolsets 소비 없음**; api_server profile config |
| 모델 | --model / --provider | session/set_model, provider:model picker ID | 없음 | body model/provider/model_options; 실제 runtime 필드 별도 |
| 출력 | JSONL init/text/tool_use/tool_result/result; stderr 진단 | session/update chunks/thought/tools/plan/usage; prompt result stopReason | handler별 JSON 문자열을 MCP content로 반환 | 202 run_id; polling 상태와 SSE delta/tool/approval/terminal |
| 비용·토큰 | result.tokens; **cost 없음**. -z usage-file은 별도 계약 | optional prompt usage/context usage; cost 없음 | history token 통계만, 실행 회계 없음 | usage/runtime 일부 terminal 상태; main run cost 없음; 실패·취소 usage 누락 가능 |
| 중단 | signal + child/process 정리와 종료 확인 필요 | session/cancel → hard interrupt + background delegations stop | agent cancel 없음; events_wait는 poll 대기 | POST /runs/{id}/stop → stopping, 이후 terminal 조회 |
| 재개 | --resume ID/title/latest, --continue; 명시 --in | load/resume(cwd,mcpServers), history replay; missing resume는 새 세션 | session_key history 조회, cursor event follow | 새 POST에 session_id 또는 previous_response_id; 같은 run_id 재실행 아님 |
| 성공 판정의 한계 | JSONL terminal·exit 함께 필요; legacy exit 0은 부적절 | end_turn에 failed/partial이 직접 반영되지 않음 | 도구 성공을 개발 작업 완료로 해석 불가 | native status 확인; OpenAI Responses completed도 task 성공 보증 아님 |

### (a) CLI의 확정 계약

console entry는 `hermes → hermes_cli.main:main`, `hermes-agent → agent.legacy_cli:main`, `hermes-acp → acp_adapter.entry:main`이다(`H/pyproject.toml:556-559`). `run_agent.py` 직접 실행은 legacy 경로다(`:1547-1550`).

Orbit용 argv 예시(미실행):

```json
["hermes","--profile","orbit-project-customer-a","chat","--query-file","C:\\orbit-run\\task.txt","--format","stream-json","--in","D:\\orbit-worktrees\\candidate","--model","provider/model","--provider","provider-name","--toolsets","terminal,file","--max-turns","20","--run-budget","120"]
```

query와 query-file은 상호 배타적이다. 정확한 출력 flag는 `--format stream-json`이다. query가 없거나 --tui와 함께면 exit 2, quiet를 강제한다. profile은 global `--profile`/`-p`로 선택한다. `--in`은 디렉터리 존재를 검사하고 chdir, 기존 TERMINAL_CWD 갱신, resume cwd 복원 비활성화를 한다. model/provider/max_iterations/run_budget_seconds/enabled/disabled_toolsets는 실제 agent 생성자에 전달된다. `H/hermes_cli/_parser.py:13-16,230-298`, `stream_json.py:18-30`, `main.py:1487-1514`, `cli_agent_setup_mixin.py:665-685`.

```json
{"type":"system","subtype":"init","model":"provider/model","session_id":"sid","timestamp":1780000000000}
{"type":"text","text":"응답 조각","timestamp":1780000000001}
{"type":"tool_use","name":"terminal","tool_call_id":"call-1","input":{"command":"..."},"timestamp":1780000000002}
{"type":"tool_result","name":"terminal","tool_call_id":"call-1","output":"...","duration_ms":12,"is_error":false,"timestamp":1780000000003}
{"type":"result","session_id":"sid","exit_code":0,"text":"최종 답변","tokens":{"input":100,"output":20,"total":120,"cache_read":0,"cache_write":0},"duration_ms":3000,"timestamp":1780000003000}
```

tool_call_id/input/error는 조건부다. tool_result.output은 5,000자 cap; timestamp는 epoch ms; reasoning 등 모든 progress를 전달하지 않는다. 진단·session_id 텍스트는 stderr로 나간다. 근거 `H/hermes_cli/stream_json.py:15,40-103`.

일반 quiet/stream-json 결과에서 init/credentials 실패·결과 없음·failed·partial·completed=false는 exit 1, interrupted는 130, 그 외 0이다. 최종 result.exit_code와 프로세스 종료 경로를 같이 읽는다(`H/hermes_cli/cli_single_query.py:152-196,343-345,532-561`). result 한 건이 없거나 stream이 잘렸으면 성공 추정 대신 unknown/HOLD를 남겨야 한다.

signal 처리에는 Kanban 예외가 있다. inherited HERMES_KANBAN_TASK가 있으면 handler가 os._exit(0)을 사용하고 reclaimed run도 0이다(`cli_single_query.py:421-471,516-521`). Orbit 전용 최소 환경을 만들고 이 worker 환경을 상속하지 않는다. 프로세스 exit 0만으로 성공을 판정하지 않는다.

재개는 `--resume ID|title|latest`, `--continue [name]`, `--no-restore-cwd`다. Orbit은 기록한 ID와 candidate cwd를 명시한다. `--in`은 저장된 workspace 복원보다 우선한다(`_parser.py:175-186,267-281`, `main.py:1538-1584`).

`-z PROMPT --usage-file PATH`는 별도 one-shot 계약이다. stdout 최종 텍스트와 usage JSON(estimated_cost_usd/cost_status/cost_source, token·cache·reasoning·api_calls·model·provider·session_id·completed/partial/interrupted/failed 등)을 쓴다. 파일 쓰기는 best effort다. **-z는 YOLO와 ACCEPT_HOOKS를 실제 켜므로 기본 Orbit 계약으로 권장하지 않는다.** exit은 interrupted=130, failed/partial/incomplete=2, 완료했으나 final text 없음=1로 chat과 다르다(`oneshot.py:31-43,92-107,215-235,259-280`). stream-json에서 usage-file 비용이 나온다고 섞어 쓰면 안 된다.

legacy `hermes-agent --query ...` / `run_agent.py`는 구조화 계약이 없고 wrapper가 run 결과와 무관하게 0을 반환한다. init RuntimeError도 print 뒤 return하는 경로다. `H/agent/legacy_cli.py:37-56,80-94`, `run_agent.py:1521-1544`. 신규 adapter는 이 진입점을 쓰지 않는다.

### (b) ACP의 확정 계약

entry는 stdout JSON-RPC, stderr 로그를 사용한다. SDK `agent-client-protocol==0.9.0`, unstable protocol 활성화이며 entry flags는 --version/--check/--setup/--setup-browser/--yes다. task/model/cwd launch flag를 임의로 추가할 수 없다(`H/acp_adapter/entry.py:65-104,218-225`, `pyproject.toml:415`).

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"orbit","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"D:\\orbit-worktrees\\candidate","mcpServers":[]}}
{"jsonrpc":"2.0","id":3,"method":"session/set_model","params":{"sessionId":"sid","modelId":"provider:model"}}
{"jsonrpc":"2.0","id":4,"method":"session/prompt","params":{"sessionId":"sid","prompt":[{"type":"text","text":"작업 설명"}]}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sid","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"응답 조각"}}}}
{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn","usage":{"inputTokens":100,"outputTokens":20,"totalTokens":120}}}
```

camelCase wire는 SDK serialization에 의존한다. 저장소 probe의 protocolVersion=1을 예시에 썼으나 실제 acp.PROTOCOL_VERSION 숫자를 설치된 SDK로 확인한 것은 아니다. 협상값은 initialize에서 확인해야 한다(`H/evals/acp_empty_session_wire.py:109-118`, `tests/e2e/core/parity/_drive_acp.py:114-124`, `acp_adapter/server.py:528-551`).

cwd는 AIAgent와 task env override까지 실제 연결된다(`session.py:91-100,494-555`, `server.py:754-813`, `tools/terminal_tool.py:311-340`). tools는 profile config의 acp enabled/disabled 목록으로 정하며 임의 set_tools 메서드는 없다. mcpServers의 stdio command/args/env 또는 HTTP/SSE url/headers는 **추가 도구 capability**다(`session.py:517-529`, `server.py:427-465`). model setter는 검증·rebuild를 하고 busy=-32603, 거절 model=-32602다(`server.py:298-323,1022-1058`).

승인은 server→client request다:

```json
{"jsonrpc":"2.0","id":5,"method":"session/request_permission","params":{"sessionId":"sid","toolCall":{"toolCallId":"perm-check-1","kind":"execute","status":"pending","rawInput":{"command":"...","description":"..."}},"options":[{"optionId":"allow_once","kind":"allow_once","name":"Allow once"},{"optionId":"deny","kind":"reject_once","name":"Deny"}]}}
{"jsonrpc":"2.0","id":5,"result":{"outcome":{"outcome":"selected","optionId":"deny"}}}
```

gate에 따라 session/always 옵션이 추가된다. unknown outcome/option/error→deny, timeout→timeout, 기본 approvals.timeout=300초다(`permissions.py:17-151`). terminal callback과 edit guard가 실제 turn에 묶이고 mutation 이전에 guard가 돈다. default mode=ask, accept_edits는 workspace/temp 수정만 자동 허용한다(`server.py:236-251,780-798,927-935`, `edit_approval.py:143-196`, `model_tools.py:790-800`). clarify·개발 결정과 실행 permission을 별도 상태로 정규화해야 한다.

`session/load`와 `session/resume`은 sessionId/cwd/mcpServers로 history를 replay한다. **missing resume는 새 UUID 세션을 만든다**. strict resume가 필요하면 반환 ID·provenance를 확인하고 새 세션을 명시적으로 기록한다. `session/cancel` notification은 cancel_event, hard interrupt와 세션 background delegations 중단을 한다(`server.py:579-608,623-664,680-704`).

**ACP end_turn은 작업 성공이 아니다.** agent exception을 final_response="Error: ..."로 바꾸고 finish는 failed/partial/completed가 아니라 cancel_event만 보고 stopReason을 정한다(`server.py:809-816,971-1006`). token usage는 prompt/completion/total/reasoning/cache_read를 매핑하지만 cost는 없고 context usage_update는 지출이 아니다(`server.py:367-383,998-1006`).

### (c) MCP의 확정 계약

`hermes mcp serve [-v|--verbose] [--accept-hooks]`, stdio server name="hermes". handler signature를 MCP SDK가 schema로 만든다. 아래 required/default는 소스 signature로 확인했으며 generated schema의 title/nullable 표현은 실행하지 않아 모른다. 모든 handler는 JSON을 담은 str를 반환한다. `H/hermes_cli/subcommands/mcp.py:21-25`, `mcp_config.py:1143-1145`, `mcp_serve.py:458-463,692-728`.

| 도구 | 입력 signature(required는 기본값 없는 인자) | 근거 `H/mcp_serve.py` |
|---|---|---|
| conversations_list | platform:Optional[str]=None, limit:int=50, search:Optional[str]=None | 468 |
| conversation_get | session_key:str | 500 |
| messages_read | session_key:str, limit:int=50 | 522 |
| attachments_fetch | session_key:str, message_id:str | 547 |
| events_poll | after_cursor:int=0, session_key:Optional[str]=None, limit:int=20 | 566 |
| events_wait | after_cursor:int=0, session_key:Optional[str]=None, timeout_ms:int=30000 | 584 |
| messages_send | target:str, message:str | 600 |
| channels_list | platform:Optional[str]=None | 626 |
| permissions_list_open | 인자 없음 | 662 |
| permissions_respond | id:str, decision:str | 672 |

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"messages_read","arguments":{"session_key":"telegram:chat","limit":50}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"events_poll","arguments":{"after_cursor":10,"limit":20}}}
```

messages_read의 JSON은 `{session_key,count,total_in_session,messages:[{id,role,content,timestamp}]}`; events_poll은 `{events:[{cursor,type,session_key,...}],next_cursor}`; events_wait는 `{event:{...}}` 또는 `{event:null,reason:"timeout"}`; 오류도 `{"error":"..."}` 문자열이다(`mcp_serve.py:490-598`). limit 1..200, wait 0..300000ms, history content 2000자, event content 500자, queue 1000개, DB polling 200ms이고 startup 이전 history는 replay하지 않는다(`:228-229,281-293,343-350,423-432,532-596`).

messages_send는 send_message tool이며 LLM 작업 실행 요청이 아니다(`:600-624`). execution cwd/model/tools/cancel/resume 계약은 없다. permissions_list_open/respond는 프로세스 메모리 dict의 조회/pop과 이벤트만 수행하며 gateway IPC에 연결되지 않았다. poller가 pending approval을 채우는 코드도 해당 파일에서 찾지 못했다. 주석도 best-effort without gateway IPC다(`:277,328-341,423-435,662-681`). Orbit 실행 승인 broker로 사용할 근거가 없다.

### (d) HTTP API·게이트웨이의 확정 계약

web dashboard의 REST/WS 서버와 messaging gateway api_server는 별개다. 후자는 기본 127.0.0.1:8642, platforms.api_server host/port 설정, API_SERVER_KEY Bearer 인증이다. 정상 connect는 usable min-length 16 secret이 없으면 거절하며 동시 실행 기본 10, 초과 429 + Retry-After:1이다(`H/gateway/platforms/api_server.py:216-240,1192-1211,1360-1372,1559-1581,4080-4094,4421-4459`).

native route는 실제 구현되어 있다(`api_server_runs.py:234-240`):

```text
POST /v1/runs
GET  /v1/runs/{run_id}
GET  /v1/runs/{run_id}/events
POST /v1/runs/{run_id}/approval
POST /v1/runs/{run_id}/steer
POST /v1/runs/{run_id}/stop
```

시작은 Authorization:Bearer key, Idempotency-Key:orbit-attempt-id, 선택적 X-Hermes-Session-Key:orbit-project-id와 JSON을 보낸다:

```json
{"input":"작업 설명","model":"provider/model","provider":"provider-name","model_options":{"reasoning":{"enabled":true,"effort":"high"}},"instructions":"작업 범위","session_id":"previous-session","conversation_history":[{"role":"user","content":"earlier task"},{"role":"assistant","content":"earlier reply"}]}
```

최소 input이 필요하다. string 또는 message 배열의 마지막 content가 user_message다. 배열의 마지막 요소에 .get을 직접 쓰므로 input:["text"]는 native 계약 예시가 아니다. history precedence는 conversation_history > previous_response_id > input 앞 messages; session precedence는 body session_id > response chain > header conversation > 새 run_id. compression ID는 live tip으로 resolve한다(`api_server_runs.py:421-458,650-714`).

**cwd/tools/toolsets/max_turns 요청 필드는 실행 설정으로 소비되지 않는다.** agent kwargs는 prompt/session/route/room policy/model/provider/options이고 도구와 iteration은 플랫폼 profile config다(`api_server_runs.py:734-737`, `api_server.py:333-355,2337-2409`). 프롬프트의 “이 폴더만 접근”은 OS 권한 제한이 아니다.

202는 `{"run_id":"run_<uuidhex>","status":"started","replayed":false}`다. Idempotency-Key는 visible ASCII 1..255자; 동일 scoped key·동일 요청은 기존 run replay, 다른 요청은 409 conflict이며 durable idempotency store가 있다(`api_server_runs.py:461-478,638-649,679-684,720-730`). run_id와 session_id는 구분한다.

SSE GET events는 Last-Event-ID 또는 ?last_seq를 받아 replay한다:

```text
id: 8
data: {"event":"message.delta","run_id":"run_id","timestamp":1780000000.1,"delta":"text","seq":8}

id: 9
data: {"event":"tool.started","run_id":"run_id","timestamp":1780000000.2,"tool":"terminal","preview":"...","seq":9}

id: 10
data: {"event":"run.completed","run_id":"run_id","timestamp":1780000003,"completed":true,"partial":false,"interrupted":false,"output":"final text","usage":{"input_tokens":100,"output_tokens":20,"total_tokens":120,"cache_read_tokens":0,"cache_write_tokens":0},"runtime":{"provider":"actual-provider","model":"actual-model"},"seq":10}
```

추가 event는 message.interim/reasoning.available/tool.completed/subagent.start·complete/approval.request·responded/run.steered/run.failed·cancelled·interrupted/replay.truncated다. timestamp는 seconds; tool result preview는 redact 후 500자 cap. actual runtime 모델과 요청 model echo를 구분한다. GET status는 object:"hermes.run", run_id/status/updated_at와 현재 output/error/usage/runtime 등을 반환한다(`api_server_runs.py:80-109,176-200,258-280,315-349,759-778,850-857,921-948,1057-1061,1101-1145`).

approval body `{"choice":"once","request_id":"approval-id"}`는 once/session/always/deny, 선택적 all/resolve_all을 받는다. room grant는 once/deny + exact request_id를 요구한다. 실제 resolve_gateway_approval에 연결되며 pending 없으면 409다(`:1168-1216`). steer body `{"input":"추가 지시"}`는 message/text aliases도 받으며 running 상태에서만 수락한다(`:1219-1250`). stop은 hard interrupt와 해당 run background process 정리를 요청하고 status:"stopping"을 반환한다. 이는 종료 완료가 아니다. terminal을 재조회한다(`:1253-1274`).

재개는 새 POST에 session_id/previous_response_id를 주는 방식이다. **없는 previous_response_id는 /v1/runs에서 오류 없이 새 history로 진행할 수 있다**(`:443-449`). 같은 run_id는 상태·통제 handle이다. backlog 1000, subscriber queue 256, write deadline 5초, keepalive 10초, stream TTL 300초, terminal status TTL 3600초이며 durable idempotency 보존과 SSE 보존은 다르다(`:112-120,1084-1145`, `api_server.py:236,4358-4359`). truncated replay를 완전 event 이력으로 받아들이지 않는다.

**비용 제한:** native main run payload에는 cost_usd가 없다. 성공·partial의 일부 branch만 usage/runtime을 붙이고 failed/cancelled/exception에서는 이미 쓴 token usage를 빠뜨릴 수 있다(`:972-996`). 알 수 없는 지출을 0으로 기록하거나 이 payload만으로 예산 한도를 보증하지 않는다.

OpenAI 호환 경로도 존재하지만 분리해야 한다. `/v1/chat/completions`는 messages/system/history, stream 옵션, session ID/key header를 사용한다. direct_model_requests는 opt-in이다. nonstream choices/usage와 Hermes 완료·부분·오류 extension; SSE chunk와 tool/status extension을 준다(`api_server_openai_routes.py:636-740,799-841,886-973`). `/v1/responses`는 input/instructions/previous_response_id/store/stream, GET·DELETE stored response, response.* SSE를 제공하고 missing previous ID는 404다(`:1034-1138,1216-1236`).

Responses nonstream은 status:"completed"를 하드코딩하고 failed/partial flags를 내보내지 않으며 stream도 error가 있어도 final text가 있으면 completed 경로가 될 수 있다(`:471-493,530-543,1199-1203`). **프로토콜 completed를 작업 성공으로 승격하면 안 된다.** native /v1/runs의 결과 flags와 Orbit 독립 검사가 더 적합하다.

## Paperclip hermes 어댑터 대조

hermes-gateway 패키지는 `@paperclipai/hermes-paperclip-adapter/gateway/server` 재수출이며 실제 HTTP 구현은 `P/packages/adapters/hermes/src/gateway/server/execute.ts`다(`P/packages/adapters/hermes-gateway/src/server/index.ts:1-9`).

| 계약 | hermes_local | hermes_gateway |
|---|---|---|
| 호출 | `hermes chat -q prompt`; quiet:true일 때만 -Q, 기본 false | POST /v1/runs + SSE + polling |
| instructions·cwd | HERMES_EPHEMERAL_SYSTEM_PROMPT; config.cwd→wake workspace.cwd→workspaceDir→`.`를 child cwd로 | payloadTemplate spread 후 input/instructions/session_id 덮음; cwd mapping 없음 |
| model·tools | -m, --provider, -t/enabledToolsets; -w/checkpoints/max-turns 선택 | 전용 mapping 없음; template의 model/provider는 Hermes가 소비하지만 cwd/tools는 소비하지 않음 |
| 승인 | **--source tool --yolo 항상 추가** | HTTP service의 승인 정책에 의존 |
| 결과·회계 | stdout/stderr log 후 free-text session/token/cost regex | terminal payload usage와 cost_usd/costUsd mapping; 없으면 null/미기록 |
| 세션 | persistSession 기본 true, 이전 ID를 --resume; 새 세션 fallback 없음 | none/agent/run/issue session key, body+header |
| timeout | 기본 1800초, TERM 뒤 10초 grace→KILL | 기본 600초; **create POST 완료 뒤 timer 시작**; stop 뒤 10초 상태 관찰 |
| 취소 연결 | onSpawn에 pid/processGroupId 전달; execute에서 ctx.signal 직접 소비 없음 | 내부 AbortController는 SSE/poll 제어; ctx.signal 직접 연결 확인 안 됨 |

Local 근거: `P/packages/adapters/hermes/src/server/execute.ts:228-325,345-363,452-547,585-645`, `shared/constants.ts:14-28`; subprocess shell:false·stdin ignore와 timeout은 `P/packages/adapter-utils/src/server-utils.ts:4693-4713,4753-4759,4860-4872`.

Gateway 근거: `P/packages/adapters/hermes/src/gateway/server/execute.ts:220-235,317-331,393-409,558-588,650-810,913-934,988-1068`; timeout defaults는 `gateway/shared/constants.ts:1-7`. Bearer와 Idempotency-Key=Paperclip runId, X-Hermes-Session-Key를 쓴다. remote 평문 HTTP는 기본 거절한다.

issue 전략의 키는 `paperclip:company:<companyId>:agent:<agentId>:issue:<issueId>`이며 issue 없으면 run:<runId>; agent/run/none 전략도 있다. Orbit은 project와 task·attempt의 소유권을 별도 묶고 변경 후보 tree를 세션 키에 기대지 않는다.

Paperclip local은 현재 Hermes의 stream-json을 쓰지 않는다. quiet session_id가 stderr에 나와 stdout 우선 regex는 맞지 않지만 combined legacy fallback이 있어서 완전히 깨진 것은 아니다(`H/hermes_cli/cli_single_query.py:230,341`, `P/packages/adapters/hermes/src/server/execute.ts:290-307`). 비용은 자연어 “cost/spent”에도 걸릴 수 있어 Orbit 회계 근거로 복제하지 않는다. HTTP adapter의 cost mapping 필드가 존재해도 이 Hermes main run이 비용을 생산한다는 뜻은 아니다.

local 주석의 “sandbox” 설명을 실제 격리 생성 근거로 삼으면 안 된다. runChildProcess 호출은 localProcessSandbox 옵션을 전달하지 않는다(`execute.ts:487-492,585-592`). gateway timeout은 create 전체 deadline을 감싸지 않고 stop 실패도 best effort다. 두 execute에서 ctx.signal 소비가 없다는 정적 사실을 Paperclip 전체 사용자 취소 불가능으로 일반화하지 않는다. 외부 서버의 process 제어는 별도다.

## 메신저 승인 흐름

### 위험 명령 승인

```text
terminal tool guard → check_all_command_guards → gateway approval wait
→ 세션별 queue + UUID request_id + threading.Event
→ runner notify → native 버튼 또는 /approve·/deny text 안내
→ 권한 확인 후 callback/slash resolution
→ queue 항목 result 설정 + Event.set
→ blocking tool thread 재개: 승인 시 원래 명령 실행, 거부·timeout·interrupt는 blocked
```

실제 terminal guard는 `H/tools/terminal_tool.py:1013-1046`, gateway 분기는 `tools/approval.py:829-868`; entry·queue·poll·cleanup은 `approval_gateway_wait.py:25-74,143-170,200-231`이다. 동일 command/pattern 대기는 coalesce하지만 once는 leader 한 건에만 적용한다. 기본 wait 300초(`approval_context.py:256-274`). 중앙 resolver는 lock 안에서 queue pop/result/Event.set을 한다(`approval.py:139-173`).

runner는 turn에 session ContextVar와 notify를 bind하고 종료 시 해제한다(`H/gateway/run_turn_runner.py:1684-1732`). `_approval_notify_sync`는 command secret redaction, Slack typing pause, native 카드, 15초 ack 및 text fallback을 다룬다(`:1455-1550`). sent/ambiguous/declined/failed를 구분한다. ambiguous는 게시됐을 수 있어 재송신하지 않고 기다린다. egress declined는 동일 내용을 text로 우회 전송하지 않는다. 그 밖의 definitive failure에 fallback한다. timeout 시 원래 카드를 retire/edit하는 경로는 request_id 기반이며 best effort다(`run_turn_runner_approval_settle.py:23-84`).

바쁜 turn의 답을 대기열 뒤에 넣으면 agent가 영원히 기다릴 수 있다. Base adapter와 runner 두 guard에서 승인·clarify 답을 inline 처리하되 authorization을 적용한다(`gateway/platforms/base.py:4080-4125`, `run_busy.py:531-578,817-839`). bare yes/no는 해당 session에 실제 pending approval이 있을 때만 control reply다. `/approve [all] [session|always]`, `/deny [all] reason`을 지원한다(`slash_commands.py:1191-1235`). session/always는 허용 패턴을 해당 범위에 저장하고 once는 저장하지 않는다(`tools/approval.py:381-391`).

### clarify

clarify는 위험 명령 승인이 아니라 1~5개 질문의 사용자 입력이다. responses와 outcome(submitted/cancelled/timed_out/undelivered), 질문별 answered/skipped/unanswered를 반환한다(`H/tools/clarify_tool.py:111-157`).

runner는 질문별 `clarify_id=UUID 앞 10자`와 session_key를 등록하고, native stream·typing을 잠시 멈추고 설명을 flush한 뒤 카드를 보낸다. native button은 clarify_id로 답을 해소하고 Other는 후속 text capture로 전환한다. 마지막 답 뒤 stream·typing을 재개한다(`gateway/run_turn_runner.py:1296,1348-1453`).

registry는 RLock + event-set 검사를 통해 first writer wins를 구현한다. typed reply는 session의 가장 오래된 pending 질문에 대응한다. invalid 숫자는 재입력을 기다리고, 선택지와 무관한 prose는 cancelled 뒤 steer/redirect로 넘길 수 있다. 기본 timeout 3600초, 명시 설정 0 이하는 무제한이다(`tools/clarify_gateway.py:19-36,49-113,165-223,246-288`, `gateway/run_inbound.py:430-449`). delivery는 15초 ack와 ambiguous/declined/fallback 구분을 한다. definitive delivery 실패 정리는 session 전체 pending clarify를 clear할 수 있다(`run_turn_runner_clarify_delivery.py:24-117,151-184`).

### 플랫폼별 correlation·권한

| 플랫폼 | 위험 명령 button binding | 응답 권한·중복 방지 | clarify binding |
|---|---|---|---|
| Telegram | `ea:<choice>:<monotonic approval_id>` → session_key | runner auth + profile allowlist, 미설정 deny | `cl:<clarify_id>:<index|other>` |
| Discord | View가 session_key 보유 | user/role allowlist·pairing·live auth; 선택 admin gate 기본 off; single-use View guard | clarify_id View; Other→text |
| Slack | action value가 session_key | user/channel/team runner auth; message ts+team double click 방지 | clarify_id/index/other 직접 해소 |

근거: `H/plugins/platforms/telegram/adapter.py:830-865,4231-4283,4673-4755,4809-4874`; `plugins/platforms/discord/adapter_component_auth.py:9-70`, `discord/adapter.py:6381-6430,6506-6556,6902-6905`; `plugins/platforms/slack/adapter.py:4972-4987,5470-5533,5618-5734`. Discord native view timeout 기본 300초는 중앙 clarify 3600초와 다를 수 있다(`discord/adapter.py:1236-1257`).

**정적 correlation 위험:** 중앙 queue는 exact request_id resolution을 지원하지만, 조사한 Telegram/Discord/Slack native 승인 callback은 모두 `resolve_gateway_approval(session_key, choice)`로 FIFO를 해결한다(`telegram/adapter.py:4742`, `discord/adapter.py:6543`, `slack/adapter.py:5636`). 동일 session에 A/B 승인이 함께 기다리는데 B 버튼을 먼저 누르면 oldest A를 해결할 수 있는 구조다. stale 카드 edit·single-use guard가 exact pending-command binding을 대체하지 않는다. 실행 재현은 하지 않았으므로 정적 위험이다. clarify native 버튼은 ID 직접 binding이라는 차이가 있다.

### Orbit 결정 카드와의 차이

Hermes 승인은 Event를 풀어 명령을 바로 계속하는 동기 실행 제어다. Orbit은 `answer-received`와 `answer-applied`를 별도 immutable 기록으로 남기고 card/version/seenViewHash/target 최신성·단일 접수를 확인한 뒤 적용 시 다시 확인한다. `O/src/runner/decisions.ts:1-3,235-244,274-302,313-345`, `O/src/contract/freshness.ts:28-67`. Hermes approve/clarify를 Orbit의 개발 변경 승인이나 머지 결정으로 취급하지 않는다.

메신저 부품은 Orbit 소유 `cardId + version + seenViewHash + actor + channel + opaque nonce`를 통해 receiveAnswer에 답을 전달해야 한다. 서버가 project/repo/tree/policy·수명·single-use를 nonce에 결합하고 callback 때 actor의 프로젝트 권한을 다시 확인한다. 접수 성공 뒤 “접수”, 최신성 재조회와 answer-applied 뒤 “적용”을 표시한다. 이는 구현 관찰에서 도출한 설계 권장이지 현재 메신저 구현 완료 주장이 아니다.

## Orbit 권장 호출 방식

1. **첫 로컬 두뇌 어댑터:** Orbit이 소유한 candidate worktree와 명시 profile·최소 env에서 `hermes chat --query-file ... --format stream-json --in ...`를 subprocess로 실행한다. --yolo, -z, legacy runner를 기본값으로 쓰지 않는다. profile의 도구 목록·disabled 목록과 허용 파일/행동을 실행 전에 기록한다. profile·작업 폴더·세션을 프로젝트별로 분리한다. Orbit Node/TypeScript core의 npm 런타임 의존성은 늘리지 않고 Hermes는 선택 설치된 외부 실행기로 연결한다.
2. **영수증 규격:** taskId/attemptId/projectId, backend version, requested·observed model, runtime·durable sessionId, cwd, 허용 surface·policy fingerprint, 시작/종료 시각, event truncation/gaps, final text/error, process exit/signal, token·cost와 출처·알 수 없음, candidate git tree를 정규화한다. Hermes output은 자기 보고이며 Orbit이 후보 commit/tree를 고정하고 직접 검사한 증거와 분리한다. AI 무지적·end_turn·run.completed를 PASS로 바꾸지 않는다.
3. **사람과의 승인 왕복:** 별도 ACP adapter를 둔다. cwd·mode·도구 profile을 고정하고 request_permission을 Orbit 실행 permission 카드에 연결한다. 권한 답 대기와 개발 변경 결정 카드는 별도다. ACP end_turn의 실패 모호성을 기록하고 독립 검사로 보완한다. 추가 mcpServers는 승인된 capability만 주입한다. Desktop/TUI JSON-RPC는 schema·reconnect 참고로 쓰되 처음부터 전체 UI protocol에 의존할 필요는 없다.
4. **상주·원격 실행:** `/v1/runs`를 선택 adapter로 사용한다. 서버를 프로젝트별 cwd/tools/credential/네트워크 정책이 고정된 profile·container/SSH service로 provision한 경우에만 쓰고 capability manifest를 확인한다. 요청별 cwd/tools가 적용된다고 주장하지 않는다. create부터 terminal까지 전체 deadline, stable Idempotency-Key, SSE seq·truncation, strict resume 확인을 Orbit에서 보완한다.
5. **중단·예산:** 중단 요청과 terminal 종료를 별도 기록하고 TERM/KILL/stop 이후 child·background 실행의 종료 확인이 없으면 HOLD다. 알려지지 않은 비용을 0으로 바꾸지 않는다. CLI JSONL·ACP·native run payload만으로 hard monetary budget이 보증된다고 말하지 않는다. 시간/turn 한도는 보조 제한이며 실제 과금·실패·취소 지출 회계는 추가 provider 근거가 필요하다.
6. **메신저는 선택 부품:** 배송 결과 sent/ambiguous/refused/expired와 답 접수/적용을 따로 기록한다. native buttons·권한 확인·busy 답 inline 처리·text fallback·retirement는 Hermes에서 배울 수 있다. session FIFO 승인을 복제하지 않고 card binding을 유지한다. Paperclip의 heartbeat·예산·조직도는 실행 어댑터 위의 Orbit scheduler/담당 에이전트 대장에 둔다. Hermes cron과 Orbit heartbeat가 같은 프로젝트 작업을 중복 발사하지 않게 소유자를 정한다.

이 권장안은 브리프의 host 독립·오프라인 기본 설치·telemetry 없음·dependency 0과 두뇌/메신저/실행장소 분리 방향에 맞춘 추론이다. Hermes 자체의 Python·SDK·provider 설치를 Orbit core의 오프라인 설치 완료로 간주하지 않는다. cwd와 도구 surface는 OS sandbox가 아니다. 실제 tool whitelist 적용은 `H/model_tools.py:316-338`, `agent/agent_init.py:1113-1124`, `agent/turn_tool_round.py:103-125`에 있지만 파일·네트워크·프로세스 권한 격리까지 보증하지 않는다.

## 관찰·추론·모름

| 분류 | 내용 | 범위·한계 |
|---|---|---|
| 관찰 | 네 호출 경로의 parser/handler/실제 agent 전달·event·중단 구현, Paperclip argv/HTTP, 메신저 queue/callback, Orbit 접수·적용 source | 현재 두 snapshot와 Orbit source의 정적 읽기 |
| 관찰 | web/TUI의 REST/WS/JSON-RPC 경로와 화면별 갱신, native `/v1/runs` SSE | 소스 존재·정적 연결; 실제 API 성공 또는 화면 렌더 확인이 아님 |
| 관찰 | ACP·Responses 완료와 실패 상태 차이, missing resume의 새 세션, MCP 승인 IPC 미연결, native 실패/취소 usage 누락 branch | 실행 실패 재현 없이 코드 분기에서 확인한 제한 |
| 추론 | CLI 우선 + ACP permission broker + 조건부 native runs, 메신저 cardId/version/target binding | Orbit 구현·스펙 제안이며 현재 제품 기능 완료와 구분 |
| 추론 | native 승인 session FIFO가 병렬·stale 카드와 잘못 연결될 위험 | 소스 구조로 도출; 실제 플랫폼 시나리오 실행 안 함 |
| 모름 | 설치된 Hermes executable/SDK 버전과 snapshot 호환, ACP protocol constant 및 generated MCP schema의 정확한 장식 | 대상 설치/import 실행 금지로 미검증 |
| 모름 | Windows/WSL/Docker/SSH 설치·TTY·signal·하위프로세스 정리·세션 crash resume의 실동작 | 정적 계약으로 종료·격리 성공을 선언하지 않음 |
| 모름 | provider별 실제 비용·refund·cache·실패/취소 지출, hard monetary budget | 보고 필드가 없거나 선택적; 추정치와 actual을 구분해야 함 |
| 모름 | native 메신저 배송·callback 권한·버튼 만료·동시성의 실환경 동작 | 실제 송신/클릭/권한 probe를 하지 않음 |
| 모름 | 전체 AST semantic graph·dynamic plugin route·runtime reachability | REA coverage partial; unmatched seed는 기능 부재 증거가 아님 |

후속 실행 검증은 요청 범위 밖으로 남긴다. 필요한 검증은 CLI success/failure/partial/signal+result 일치, ACP reject/timeout/edit/cancel/end_turn 실패, native idempotency conflict/SSE truncation/strict resume/stop settlement/실패 회계, 병렬 승인·stale 버튼의 exact card binding, 격리·오프라인 설치다. 이번 보고서에 이를 실행한 PASS는 없다.

## Evidence ID 표

아래 `ev_*`는 REA가 반환한 실제 ID다. source 소견의 `H/P/O 파일:줄`은 별도의 직접 읽기 근거이며 REA가 Python 호출 경로나 메신저 runtime을 관찰했다는 뜻이 아니다. canonical 번들 `S/reports/rea-hermes-evidence.json`은 REA 세션 ledger의 export다.

| Evidence ID | 대상·질의 | 의미·한계 |
|---|---|---|
| `ev_b06678847513db6775d3fa056d504ea4cbccafa695423933c49210c5bd70bf7f` | web 전체 analyze | retained parent, AST·application semantic partial |
| `ev_1d74b35e00251002407f027f9a6529dca966cd508b221deeb8e4b5dc8656d5d7` | web summary 회수 | 228 relevant/223 parsed/2 parse failures, partial |
| `ev_086675013bea1c6465b520e64e78a0d9a465a6d0bf3828f51486dad1a2c27bc9` | module page 0..7 | role별 node ID 선택; 단일 경로가 여러 역할일 수 있음 |
| `ev_7c135538b7253c70e8f7d7c4c0d81297edbe5aa160ab1a3693b150701589a4c6` | web module page 8..135 | module identity page |
| `ev_9f3511808ef68b3903fffe81d145a7465fd5fcd602527ace4c5adaaf629df713` | web page 136..391 | gatewayClient·Cron asset 선택 |
| `ev_e1d94ef29409e69d4fb1ce942fb6e5949f751806077d5652911337189fd8281e` | web page 392..647 | api·Skills asset 선택 |
| `ev_c162bbad660fcf612d005a48c546760c38e64ff4a2f12608dd5422ccd940cdb2` | web page 648..903 | Sessions·Chat asset 선택 |
| `ev_b20edc7ef20999b34a0388a5f947645866d12f15794a87e9a4a407b3dc171f2f` | web 마지막 page | inventory 총 1037 role nodes의 마지막 페이지 |
| `ev_12351374118aa5c1c463b5ba8a0021d2cb5647df70cac3c6856a688357e165d7` | api.ts item | AST 보존, fetchJSON wrapper 경로는 소스 읽기로 보완 |
| `ev_8111414fffb1c3f1bec6f4057b041dff0c7d814953dd69aa35d511a94cf54524` | gatewayClient item | `/api/ws` path literal·shared import 관찰 |
| `ev_42629bea52a1f830248af3a075010c9192f5b3f5246f73c47084dc941a15246e` | ChatPage item | AST 보존; query get/delete의 network 후보는 HTTP endpoint로 오해하지 않음 |
| `ev_08a085e457f288af68f17826138dd4505498c554a762c951d021fb98720b0610` | Sessions item | API import·AST 보존 |
| `ev_9e0f24ef73ba150a962c373a0a7f82533606c1755b6a3369cac5e6593133539c` | Skills item | API import·AST 보존 |
| `ev_247275ca1683c44dcfcca6ed764daaf2e7edbadf00b8aec40029b843c3cbeab7` | Cron item | API import·AST 보존 |
| `ev_9463e21c762c4250b26d6c86aae6f023d40b3ed308081eddce3a0747fd84b356` | System item | 전체 파일 AST 보존, graph projection 생략 |
| `ev_b0f4f904d8ecb7522388a9a460de67c0ccac78e6078fa296794665e4a86a1810` | route `/api/pty` incoming | no-match/partial; PTY 부재 뜻이 아님, 직접 소스로 보완 |
| `ev_632f5d7191c32c3b5e24ea0a017d7d2a06b50f1db5272bbb81ab6eaa85fa4654` | eventsFeed asset outgoing | 3 nodes/2 edges, unavailable frontier 2, partial |
| `ev_edbee22724229407eb9ff7f42d5f88e230cf01ef5dc718dafeb4265b08164511` | gatewayClient asset incoming | 3 nodes/2 edges, 부분 정적 관계 |
| `ev_539b832c739a0732d725967534c0ac6177ae6a3e5b057daea17630997cef12df` | ui-tui 전체, 2초 예산 | timeout partial inventory, JS parsed 0; 의미 분석 완료 아님 |
| `ev_a19728f510e07107cf62a3876ca8e38807dec4b1a5c4588059cffeaa1c31ba7f` | 위 partial summary | 542 relevant files; timeout 제한 표시 |
| `ev_8bcb3f5648715d9a0170d5fce7916d1380c18a410134decc29cc85f19dcc8053` | ui-tui/src/app, 120초 예산 | 50 files parsed, parse failure 0; semantic partial |
| `ev_042614691b6c8fcbf037651f31eb4d97e076b66c99dd2fc817c6149057a13fb9` | app 분석 summary | narrower scope 통계·제한 |
| `ev_148b5ae240088fd72652c1ec84a56e1ec1ae1633f9b44fa355c4442ac5529933` | app module page | request handler role 선택 |
| `ev_aba43f329fac50a63db48df3bb37ad14e4e9813f154ec985fe1dd75e08a5fcd2` | createServerRequestHandler item | 승인·clarify consumer AST |
| `ev_c07e922f9e97b4b72ad12d2ee11c6ed207c12e067ae8da5c5e5c2459e5d45ce7` | prompt.submit outgoing | endpoint literal 1 node, 전체 도달성 아님 |
| `ev_cf70a607939b290e93ba2b15766649218112ce68eb67b475626758b641d7f2f7` | prompt.submit incoming | 4 nodes/3 edges, static linkage partial |
| `ev_bb2a9c295976d179263e1410283ecdd8d3f42516a96d3aa4dbfbf259a29447f6` | Desktop Electron, 초기 2초 | timeout partial; 뒤에 충분한 예산으로 재분석 |
| `ev_4153bda934be73dde0b08aa43fc1f83c57eaf7bb9d3f1031b92387cf6185242e` | Desktop Electron, 120초 | 관련 643/JS parsed 642/parse failure 1, semantic partial |
| `ev_69545788b5c2da593396fbc87a58711d2533243ed365c49171872102bb6a577d` | Desktop summary | BrowserWindow 16, context bridge 3, IPC 정적 관찰 476; runtime 개수 아님 |
| `ev_917eddea86dd21e4ca3804f13313e75c1fa7a4c485791ae5a1ce642f4c4f9148` | backend-command.ts outgoing trace | 2 seeds/8 nodes/8 edges, inferred 8와 unavailable 2, partial |
| `ev_af03e36c92b194e5c831e22a7f93cd6344fc42e8de45bbb835595c72f5d7bbdc` | Desktop module page | 역할별 node inventory 일부 조회 |
| `ev_7ff56d350a1f520151fe5c9b755a06f05b9ba0542f28de96a68a5e368f0b9ebd` | backend-command asset item | artifact hash 보존; 실제 argv는 직접 소스로 대조 |

Desktop argv는 `hermes [--profile slug] serve --host 127.0.0.1 --port 0`이고, 구버전이 serve를 선언하지 않을 때만 dashboard --no-open fallback을 만든다(`H/apps/desktop/electron/backend-command.ts:20-61`). Electron trace의 inferred 관계를 실제 프로세스 기동 관찰로 해석하지 않았다.

### 완료 기록

이 문서는 static source contract 보고서다. 요구한 화면/API, CLI·ACP·MCP·HTTP 네 계약, Paperclip 대조, 메신저 승인·clarify, Orbit 권장과 unknown을 모두 위에 기록했다. REA의 partial coverage를 전체 성공으로 바꾸지 않았다.

- `export_evidence_bundle` 결과: `S/reports/rea-hermes-evidence.json`, **183,807,739 bytes, records 32**. registry unknowns=0은 semantic graph의 unknown이 0이라는 뜻이 아니다.
- 번들 SHA-256: `ae4feaa2a881908b74d6cd7f0a96bded970dd94aef227eaf742a9be1e4e7826c`.
- 산출물 무결성 검증 **PASS**: 표준 JSON parser로 번들 32개 record를 읽었고, 보고서의 서로 다른 Evidence ID 32개가 모두 ledger에 존재한다. 누락·미등재 ID는 0개다. Markdown UTF-8/no-BOM, 지정한 8개 절, 명시 소스 경로·줄 범위 36건을 확인했다. 이 PASS는 산출물 검증이며 대상 프로그램 실행·기능·격리 성공 판정이 아니다.
- 최종 `git --no-optional-locks status --porcelain`에서 Hermes·Paperclip·Orbit 상태 출력은 모두 비어 있었다. 이번 작업의 파일 쓰기는 지정된 scratchpad 보고서·번들에 한정했다. runtime 테스트는 수행하지 않았다.
