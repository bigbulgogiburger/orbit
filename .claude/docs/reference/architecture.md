# 아키텍처

> 참조 시점: `src/` 에 파일을 추가하거나, 계약 위에 기록 저장·화면·머지 명령을 얹을 때(ORB-3·6·12~15), 뼈대에 기능 모듈을 끼울 때(ORB-27~33)
> 갱신 트리거: `src/` 에 새 디렉토리·모듈이 생길 때, 계약 파일 사이 import 방향이 바뀔 때, 끼우는 지점(hook)이 늘거나 바뀔 때

## 개요
- 스캔 경로: `src/contract/*.ts`, `src/runner/*.ts`, `src/cli/*.ts`(결정 카드 포함), `src/{core,org,brains,approvals,notify,web,daemon}/*.ts`(ORB-27 뼈대), `src/version.ts`, `package.json`, `tsconfig.json`, `docs/planning/debate/consensus-v0.5.md`, `docs/planning/spec-v0.6.md`
- 코드는 세 층이다. **계약 v0**(`src/contract/`)는 기록을 디스크에 쓰지 않고, git 을 실행하지 않고, 네트워크를 쓰지 않는 순수 함수 묶음이다(시계도 모른다). 그 바깥에 **검사 러너·CLI**(`src/runner/`·`src/cli/`, ORB-3)가 git·프로세스·파일을 만지며 계약 양식을 채운다 — 자세한 규칙은 [runner.md](runner.md). 맨 위에 **뼈대**(ORB-27, 명세 v0.6)가 제어면 DB·조직·두뇌 칸·승인 카드·알림·웹·데몬을 얹고, 러너는 함수로 다시 쓴다.
- 변경(change)의 주소는 **저장소 identity(루트 커밋 + 로컬 이름) + base/head commit + head tree** 다. 호스트 번호(PR·MR)는 선택 칸 `adapter` 에만 있다.
- 증거 세 종류를 섞지 않는다: 로컬 검사 기록(자기 신고) / 로컬 AI 리뷰(제안, "지적 없음" ≠ 승인) / 사람 결정. 호스트 CI 는 선택 원천(`host-reported`).

## 아키텍처
```mermaid
graph LR
  types[types.ts] --> validate[validate.ts]
  adapter[adapter.ts] --> types
  adv[adapter-validate.ts] --> validate
  types --> freshness[freshness.ts]
  freshness --> judge[judge.ts]
  types --> judge
```

| 파일 | 책임 | 공개 API |
|------|------|---------|
| `src/contract/types.ts` | 양식 전부, `PROVENANCE_LABEL`(이름표 5개 표시 문구), `HoldReason`·`StaleReason` | 타입, `PROVENANCE_LABEL` |
| `src/contract/adapter.ts` | 호스트 전용 칸 `HostChangeRef`·`HostEvidenceRef`(PRTruth 포함)·`HostAnswerRef` | 타입 |
| `src/contract/adapter-validate.ts` | 호스트 칸 검사 규칙을 **데이터 표**로 | `*_REF_VARIANTS` |
| `src/contract/validate.ts` | 입력 `unknown` → 타입 붙은 값, 실패 시 `ContractError(path)` | `parseChange` 외 6개, `isOid`·`isIso` |
| `src/contract/freshness.ts` | 기록이 아직 유효한가, head 관측 | `observeHead`, `freshnessOf`, `sameRepo` |
| `src/contract/judge.ts` | 도장 판정(기본 HOLD) | `judgeEvidence`, `judgeMergeGate` |
| `src/runner/*.ts` | 승인 repo·정책·임시 worktree 검사·TAP 해석·영수증 저장·상태 판정·비밀 가리기, 로컬 AI 리뷰(에이전트 프로파일·답 해석·기록·상태). 계약을 **가져다 쓰기만** 하고 고치지 않는다 | `runCheck`, `statusOf`, `parsePolicy`, `runReview`, `reviewStatusOf` 외 |
| `src/runner/decisions.ts`·`card.ts` | 결정 카드(ORB-6): 증거에서 카드 화면을 만들고 답을 접수·적용하는 상태기계, 서랍 `.git/orbit/decisions/`. 계약 `DecisionEvent`·`freshnessOf` 를 그대로 쓴다 | `issueCard`, `receiveAnswer`, `applyAnswer`, `loadEffectiveDecisionEvents`, `assessCard` |
| `src/cli/main.ts`·`card.ts`·`common.ts` | `orbit repo·policy·check·review·card` 명령과 종료 코드(0·1·2·64). `bin/orbit.mjs` 가 개발 사본에선 `src/cli/run.ts` 를 타입 지우기로, 배포본에선 `dist/cli/run.js` 를 실행(Node 22.13 미만 거절) | `main(argv, io)` |

## 뼈대 모듈 (ORB-27, 명세 v0.6 §3)
| 경로 | 책임 | 공개 API(대표) |
|------|------|---------|
| `src/core/db.ts` | `ORBIT_HOME/orbit.db`(node:sqlite, WAL). 모듈마다 `migrate(db, 모듈, 단계)` — 단계는 덧붙이기만. `tx` = `BEGIN IMMEDIATE`(중첩은 바깥에 합침) | `openDb`, `migrate`, `tx`, `all`·`one`·`run` |
| `src/core/app.ts` | 앱 문맥 `App {home, db, env, now, bus, bootId}` — 전역 상태 없음, **시계는 `now` 하나로 주입** | `makeApp`, `newId` |
| `src/core/bus.ts`·`audit.ts`·`errors.ts` | events 표(SSE·Last-Event-ID, 내용 안 실음) · 감사 기록(트리거로 UPDATE·DELETE 거절) · `OrbitError` 코드 → HTTP/종료 코드 | `Bus`, `audit`, `OrbitError`, `HTTP_OF` |
| `src/core/hooks.ts` | 끼우는 지점(아래 표) | `admit`, `contextFor`, `emitRunEnded`, `workerOf`, `runTickTasks` |
| `src/org/*` | 사람·프로젝트(저장소 0~N, `project_repos`)·구성원(`canApprove`)·에이전트(프로젝트당 lead 1, reportsTo 순환 거절, version CAS)·목표·일감(조건부 UPDATE 체크아웃, 전이 표)·run(임대·`reapRuns`) | `createProject`, `createAgent`, `checkoutWork`, `startRun`·`endRun` |
| `src/brains/*` | 두뇌 칸 규격(`BrainProfile`·`BrainRun`·`BrainProbe`, `mustHold`), 내장·사용자 프로필(화이트리스트 검사), 자식 환경 `brainEnv`(허용 목록 + envAllow 이름), claude-code·codex·hermes·orbit·fake 어댑터(hermes·orbit 은 ORB-33) | `runBrain`, `probeBrain`, `registerAdapter` |
| `src/approvals/*` | git 밖 결정 카드 — viewHash 묶음·접수 ≠ 적용·적용 직전 `staleReason`·기한(`App.now`)·효력은 적용된 답만. `kinds.ts` 에 `unattended-local` | `issueApproval`, `receiveApproval`, `applyApproval`, `approvedFor` |
| `src/notify/notify.ts` | 알림(dedupe_key 한 번만)·배송 기록 | `notify`, `registerDeliverer` |
| `src/web/*` + `web/` | 루프백 서버(Host 421·세션 401·CSRF/Origin/Sec-Fetch-Site 403·JSON 아닌 본문 415·CSP), 한 번 쓰는 로그인 토큰(해시만) → 메모리 세션, `/api/*` 라우터, `/api/events` SSE, "지금 할 일"(`attention.ts`), git 카드 웹 답(`gitcards.ts`) | `startWeb`, `route` |
| `src/daemon/*` | `orbit up` 단일 데몬(웹 + 서비스, `daemon.json`·`daemon.stop`), 시작 때 run 회수·만료 카드 정리 | `startDaemon`, `registerService` |
| `src/cli/daemon.ts`·`org.ts`·`registry.ts` | `up·open·down·status`, `project·person·agent·goal·work·brain`, 명령 등록부 | `registerCommand` |

### 끼우는 지점(hook) — 기능 모듈은 서로 부르지 않고 여기에 등록한다
| 지점 | 등록 | 규칙 |
|------|------|------|
| 입장 검사 | `registerAdmission` → `admit` | 위임·자동 검사 전 모두 통과. 막거나 던지면 HOLD(예산·무인 실행 조건·ESTOP) |
| 맥락 | `registerContext(name, order, fn)` → `contextFor` | 24KB 상한, 넘치면 자르고 표시(기억·스킬·인계 문서) |
| run 끝 | `onRunEnded` ← `endRun` | 듣는 쪽 오류는 run 결과를 바꾸지 않음(비용 원장·기억·스킬 제안) |
| 일꾼 · 틱 작업 | `registerWorker` · `registerTickTask` | 하트비트가 부른다. 틱 작업은 무비용, 서로 실패를 막지 않음 |
| 창구 · 서비스 · 명령 · API · 승인 종류 · 두뇌 | `registerDeliverer` · `registerService` · `registerCommand` · `route` · `registerApprovalKind` · `registerAdapter` | hook·창구·서비스·명령은 같은 이름을 두 번 등록하면 오류. 새 모듈은 `web/routes.ts`·`daemon/index.ts`·`cli/commands.ts`·`brains/index.ts` 에 import 한 줄만 더한다 |

### v0.6 제어면(ORB-27 뼈대 + 3단 + 4단)
데몬(`orbit up`)이 sqlite(`node:sqlite`) 하나와 127.0.0.1 웹을 띄운다. 모듈은 **서로 import 하지 않고** `src/core/hooks.ts` 의 끼우는 지점에 import 시점에 등록한다 — 입장 검사 `registerAdmission`(필수 목록 `REQUIRED_ADMISSIONS`, 하나라도 없으면 `ADMISSION_MISSING` 으로 막힘), 맥락 `registerContext`(`contextFor` 가 `[자료]` 울타리로 감쌈), run 끝 `onRunEnded`, 일꾼 `registerWorker`, 틱 작업 `registerTickTask`. 등록 목록은 `src/web/routes.ts`(API)·`src/cli/commands.ts`(CLI)·`src/daemon/index.ts`(서비스) 에 import 한 줄씩.

- codex 두뇌의 Windows 샌드박스는 `windowsSandbox=user`(기본, 사용자 설정 그대로)·`unelevated` 중 고른다. unelevated는 격리 약함으로 화면·doctor·run에 표시하며 Orbit 격리 실행 장소나 읽기 전용 증명으로 치지 않는다. AI 리뷰는 별도의 `agents.json` 프로필이다(`runner.md`, ORB-89).

| 모듈 | 책임 |
|------|------|
| `src/core/` | DB·마이그레이션·감사(덧붙이기만)·이벤트 버스(SSE 원천)·오류·끼우는 지점·바깥 주소 평문 http 규칙(`url.ts` — https 기본, 이 PC 안 http 허용, 그 밖은 항목의 `allowPlainHttp` 명시만. 창구·GitLab 트래커·orbit 두뇌 `baseUrl` 이 함께 씀, #41) |
| `src/vault/` (#109) | `app.vault`: 공용 `status/set/get/delete`, 시험은 메모리 금고 주입. Windows CurrentUser DPAPI 암호문(홈의 vault/, 사용자 전용 ACL)·macOS security -i·Linux secret-tool. 값은 OS 도구 stdin 으로만, 허용 목록 환경·고정 실패 문장·실패 시 저장 거절. ref 는 소문자·숫자·/_-, 160자 이하. 메모리 금고는 자동 대체 저장소가 아님. 한 금고의 OS 도구 호출은 한 줄로 세우고(DPAPI 파일 겹침은 스크립트가 다시 시도), 작업·자기 시험이 실패하면 `VAULT_FAIL_HOLD_MS`(30초) 동안 닫혔다가(줄 서 있던 작업도 자식 0) status 자기 시험으로 회복(#113 — DPAPI 덮어쓰기 백업 경로는 `[NullString]::Value`) |
| `src/org/` | 프로젝트·사람(전체 역할 + 프로젝트 구성원 역할)·담당 에이전트·목표·일감(체크아웃 원자성·version CAS)·run(회수) |
| `src/brains/` | 두뇌 칸(claude-code·codex·hermes·orbit·fake): 명령줄 안전·env 허용 목록·결과 없는 실행은 HOLD. 띄우는 길(`stream.ts` `launchOf`): `.exe`·Windows 밖은 셸 없이 argv 배열(한글·공백 인자 가능, 셸 메타·따옴표·WorstFit 글자 금지), `.cmd`·`.bat` 은 cmd.exe(ASCII 안전 문자만) — 둘 다 작업 개체 상자 안, 지문·검진의 `which` 도 같은 규칙(현재 폴더·확장자 없는 sh 래퍼 제외). 사용량은 입력·출력 토큰이 없으면 0 이 아니라 모름(claude 는 `modelUsage` 합과 칸마다 큰 쪽). claude·codex 검진은 찾은 실행 파일의 `--version` 이 실패하면 fail(`NOT_RUNNABLE` — 고장 난 래퍼). CLI 두뇌 검진(probe)은 async — `--version` 을 `versionOfAsync` 로 물어 웹 요청(확인 시험·검진 단추) 안에서 이벤트 루프를 막지 않는다. 사용자 계정 도구는 싣지 않는다: claude 는 두 모드 모두 `--restricted`(설정 파일의 허용 규칙·훅·env·플러그인 안 읽음)·`--strict-mcp-config`·`--tools`(쓰기 = Read·Grep·Glob·Edit·Write, allowBash 면 Bash), codex 는 `codexIsolation`(이 판에 있는 apps·plugins·browser·computer 기능 `--disable` 뒤의 `codex mcp list --json` 에서 **켜진** 서버만 하나씩 `-c mcp_servers.<이름>.enabled=false` — 이미 꺼진 플러그인 서버까지 끄면 transport 없는 설정이라 codex 가 거절한다(#42 실측), 다시 읽어 남은 서버가 있거나 못 읽으면 HOLD. codex 샌드박스가 명령을 띄우지 못한 run(`CreateProcessWithLogonW` — 관리형 Windows PC 에서 간헐적, 2026-10-15 실측 1385)은 끝났다고 해도 failed + Orbit 밖 이유. AI 리뷰 에이전트도 같은 격리(runner.md) — `--ignore-user-config` 는 Windows 샌드박스 설정까지 버려서 쓰지 않음). `orbit` 은 Messages/OpenAI 호환 API 를 부르는 작은 도구 루프(작업공간 안 도구만, 응답 16MB 상한, OpenAI 공식 주소는 `max_completion_tokens`·기본 상한 16384 · 기본 reasoning_effort 로는 도구를 못 쓴다고 그 칸을 짚어 거절하면(gpt-6-luna 실측) 사람이 값을 적지 않았을 때만 그 턴을 `none` 으로 한 번 다시 보낸다(`options.reasoningEffort` 로 적을 수 있음) · 요청을 보낸 뒤 그 턴 사용량을 읽기 전에 끝나면(연결 끊김·시간 초과·중단·깨진 응답) 사용량 모름 — 공급자가 거절한 4xx·5xx 턴은 처리 안 된 것으로 본다), `hermes` 는 승인 우회 플래그 금지·비용 늘 unpriced·한글 경로는 셸 없는 길이면 그대로, `.cmd` 면 `--in .`+상대 경로(안 되면 HOLD). 읽기 전용 확인 시험(`readonly-probe.ts`: 증명됨·실패·증명 못 함 — 두뇌 화면 "읽기 전용 확인"·`POST /api/brains/:name/readonly-probe`(전체 owner, 입장 검사 review·human, 두뇌 이름 붙은 manual run 으로 예산 원장), `GET /api/brains` 의 `readOnly`(마지막 결과·current — 지문은 `fingerprintOfAsync` 로 이벤트 루프를 막지 않고 같은 실행 파일은 동시에 한 번만 묻는다), 진행 중인 확인은 데몬 서비스 `readonly-probe` 에 묶여 내려갈 때 중단 신호 → 끝 기록 뒤에 DB 가 닫힘(내려가는 중 새 확인은 HOLD), 두뇌를 부르지 않은 확인은 원장에 none(가격 모름 아님), 프로필 지문에 묶임 — 지문에는 인자·증거를 다루는 Orbit 소스 해시와 래퍼 대상·그 package.json 정체도 든다(래퍼가 부르는 스크립트를 끝까지 따라감 — `launchChain`, 32개 상한, Windows 의 확장자 생략 호출은 PATHEXT 로 붙여 있는 파일도 대상. `#!` 는 확장자 없는 셸 스크립트만 래퍼로 읽는다 — `#!/usr/bin/env node` 로 시작하는 .js(npm 의 codex.js)는 프로그램이라 그 파일 정체가 열쇠. 버전 글자가 같아도 대상만 바뀌면 낡음. 스크립트가 아닌 대상(.js)이 불러오는 모듈은 안 따라가고 package.json 정체만), `--version` 은 그 정체가 같을 때만 캐시 — 래퍼 안의 부르는 파일 모양 글자는 따옴표 유무와 상관없이 열쇠에 넣고, 상대 경로·풀지 못한 변수면 대상을 다 알 수 없어 지문에 한 번뿐인 글자를 넣는다(그 증명은 효력이 없고 `--version` 도 안 띄움)). 증거는 구조 필드만: claude 는 `system/permission_denied`·`result.permission_denials`(읽기 전용 = `--tools=Read,Grep,Glob,Write,Edit` · 허용은 읽기 도구만 · `dontAsk` · `--restricted` · `--strict-mcp-config` · `--setting-sources user` — 저장소·사용자의 `.claude/settings.json` allow·훅·env 를 읽지 않는다), codex 는 stderr 의 "patch rejected: writing is blocked by read-only sandbox" 줄 전체(JSONL 에 없음 — 0.162.1 실측, 여러 줄 메시지가 하나라도 있으면 0 — 패치 기대 줄로 꾸민 줄 차단). 한계: codex 증거는 codex 로그 모양에 기대고(바뀌면 증명 못 함), 모델 글자를 한 줄 머리 메시지에 줄바꿈째 싣는 다른 길이 있으면 흉내 낼 수 있다. |
| `src/approvals/` | git 밖 승인 카드: 발급·접수·**적용**(효력은 적용된 카드만)·만료·낡음. 종류는 `registerApprovalKind` |
| `src/notify/` | 알림(커밋된 뒤에만 배송, dedupeKey) |
| `src/web/` | 로컬 HTTP(로그인 토큰·세션·CSRF·Host·CSP·SSE)·API(`api/*.ts`). 권한: 프로젝트에 묶인 일은 `canApprove`, 프로젝트 설정·자동 실행 켜기는 `canManageProject`(`mustManage`), 이 PC 전체 설정은 전체 owner(`mustOwner`) — `test/web/authz.test.ts` |
| `src/daemon/` | `orbit up/down/status`, 서비스 목록 |
| `src/heartbeat/` (#28) | 한 틱 `reconcile`: 회수 → 재시도 → 변화 감지·일감 집기·루틴 → 틱 작업 → 프로젝트 잠금·실행. ESTOP·무인 실행 조건(`unattended`: 격리 실행 장소 또는 적용된 무인 로컬 허용 카드) 입장 검사. 자동 착수 위임은 종료 훅으로 원래 claimed wake를 닫고 일시 실패를 재시도·소진 카드로 잇는다. checkout/finish 두 번만 오른 판은 같은 pickupVersion으로 센다(#67). 건너뛴 예약은 같은 시도·계보로 재개하고, 연결 전 끊김은 run의 wakeId로 먼저 복원한다. 후보 성공만 실패 횟수를 지우며 모르는 종료는 결정 카드로 멈춘다(#67 r1). 막힘 카드는 hold 감사 번호·run 사건마다 새로 내고, 옛 답은 재사용하지 않으며 다른 경로로 푼 사건은 만료한다(#67 r2) |
| `src/budget/` (#29) | 비용 원장·예산 입장 검사(미설정은 통과 아님 D-025, 가격 모름·정산 안 됨은 막힘)·한도 올리기 카드. 리뷰 run·위임 안 리뷰의 토큰은 리뷰 에이전트 구조화 출력에서(runner.md "AI 리뷰" 사용량) |
| `src/delegate/` (#12) | 위임: 후보 worktree(저장소 밖 `<ORBIT_HOME>/worktrees/<run>` — `.git` 안이면 Claude Code 가 쓰기를 거절)에서 두뇌 실행 → 후보 커밋 → 검사·리뷰·결정 카드. 착수 카드(`delegate-start`)·대기열·하트비트 일꾼. 자동 집기의 wakeId·시작 전 workVersion을 run에 묶고 종료 때 retryable 여부를 남겨 `core/hooks.ts`의 onRunEnded로 알린다(#67, 모듈 간 직접 import 없음). 작업공간은 git 이 아니라 fs 로 먼저 지우고(링크·junction 은 따라가지 않음 — `git worktree remove --force` 는 Windows 에서 안의 junction 을 따라가 바깥을 지웠다) `worktree prune` 으로 등록을 지운다. 흐름이 치우지 못하고 끝난 위임(데몬 강제 종료 → orphaned)의 worktree 는 틱 작업 `delegate-leftovers` 가 치운다 — DB 에 있는 끝난 위임 run 의 자리만, Windows 는 자리 이름이 바뀔 때만(어느 프로세스가 현재 폴더로 쓰면 안 바뀜 = 두뇌 자식이 살아 있음), 다른 OS 는 지우지 않고 감사에 남김, 틱마다 3자리(#64) |
| `src/memory/`·`src/skills/` (#30·132·136) | 기억(FTS·결정 기억·인계 문서, 비밀 가리기 먼저)·스킬 폴더 꾸러미(`package.ts`: Agent Skills 규격 — YAML/옛 JSON SKILL.md(license·metadata·allowed-tools 보관만) + 아무 파일·폴더, `skillFileRole` 로 skill·evals·reference·code·asset·other 를 가름, 글/경로/한도/비밀/lstat 검사·전체 해시·원자 저장). 제안 폴더는 `_proposed/<id>/`(옛 `<id>.md` 읽기 호환), `skill-activate` 카드 적용 때 기준·제안 꾸러미를 재확인해 같은 바이트만 켠다. 한 장 해시는 옛 SHA 유지. 요약 run 은 한 장을 같은 제안 함수로 넘긴다. 두뇌에는 전문·목록·한도 내 reference 역할 글만 자료로, code·asset·other 는 목록만 주고 어떤 파일도 실행하지 않는다. 색인 stale 동안 결정 기억은 두뇌 입력에서 빼고 이유를 자료 블록에 남기며, 메모·실패 기억·인계 문서는 기존 경로를 유지한다(#73). 결정 효력 재확인은 DB 쓰기·감사·사건 없이 같은 대상의 새 판만 읽고 approvals의 기한 순수 함수(App.now·정각 포함)를 재사용한다. 기한 안 open·answered는 승인·거절 모두 옛 결정을 가리고, 기한 지난 미적용 새 판은 가리지 않으며 적용된 새 판은 기한과 무관하다(#74). |
| `src/merge/` (#15) | 로컬 머지 게이트(위 runner.md "연결") |
| `src/sism/` (#31) | SI/SM: 고객사·SLA(틱 알림)·요청·공수(확정 카드 `time-confirm`, 자기 공수는 자기가 확정하지 않음)·월간 보고서 |
| `src/exec/` (#33·#41) | 실행 장소 local·ssh·docker: 감싸개(`registerCheckWrapper`·`registerLocationWrapper` — 두뇌 쪽은 start·stage·wrap·finish)·장소 이름 검사·검진(doctor). 두뇌가 도는 곳은 두뇌 프로필의 location, 검사 자리는 프로젝트의 장소. docker 는 `.git` 울타리(seal: 넘기기 전 gitdir 한 줄 파일만, 끝난 뒤 그대로인지 — `.git` 이 아예 없는 빈 작업공간은 두뇌만 받고 끝난 뒤 새로 생겼으면 불신)·이름 붙인 컨테이너를 끝나면 지움·엔진은 늘 `--context`(없으면 default, 원격 엔진 context 는 HOLD — 이름 있는 파이프는 `\\.\pipe` 만 이 PC)·검사는 늘 `--network none`, 두뇌만 `brainNetwork: bridge` 를 켤 수 있음(모델 키 이름만 `-e`, 목록·검진·감사에 보임)·hermes 지시 파일은 그 파일만 든 폴더를 `/orbit-q` 로 읽기 전용. ssh 는 세션(`ssh.ts`)이 원격 base 확인→원격 worktree→지시 파일 stdin(새 0700 폴더 안 `dd`)→두뇌→패치 받아 후보 index 로→원격 정리(worktree 자리는 만들기 전에 비어 있어야 한다 — 이미 있으면 쓰지도 지우지도 않는 HOLD. 이 확인은 자리를 예약하지 않는다: 확인과 만들기 사이에 같은 이름을 만드는 쪽은 remoteRoot 에 쓸 수 있는 원격 사용자, 곧 이미 그 저장소를 맘대로 할 수 있는 쪽으로 보고 막지 않는다(그 경쟁 뒤 만들기가 끊기면 그것까지 지울 수 있다). 만들기가 장소 고장으로 끝나면 이번 run 이 만든 것은 지우되 cleaned=false: ssh 를 끊어도 원격 git 은 계속 돌아 늦게 만들 수 있고, 작업 폴더 없이 잠긴 관리 항목은 목록에 안 보여 확인할 수 없다, #60) — 위임은 따로 알 것 없이 runBrain 으로 이 길을 탄다(고장·무응답은 장소 고장, base 없음·패치 상한은 사람이 볼 HOLD). ssh 앞머리는 늘 BatchMode·`ForwardAgent=no`·`ForwardX11=no`·`ClearAllForwardings=yes`(원격 두뇌가 이 PC 의 agent·포트로 거꾸로 닿지 않게). 격리로 치는 것은 docker 뿐. 남은 한계: 두뇌 건강검진은 이 PC 의 CLI 를 본다(원격·이미지 안 CLI 는 실행 때 확인), ssh 는 ssh-agent 환경(`SSH_AUTH_SOCK`)을 넘기지 않음(Windows 는 기본 agent 파이프로 됨)·`.git` 이 없는 빈 작업공간은 ssh 에서 HOLD, 원격 docker 엔진은 쓰지 않음(docker cp 길 없음), 구독 로그인(파일 자격 증명)은 컨테이너 안에 없음(claude 는 `CLAUDE_CODE_OAUTH_TOKEN` 을 envAllow + bridge 로 넘길 수 있음) |
| `src/gateway/` (#32) | 알림 창구 telegram·slack·webhook: 배송기 "gateway"(데몬만 보냄, CLI 알림은 틱이 30분 안의 것만 이어 보냄)·비긴급 하루 상한 묶음("attention" 틱)·telegram 버튼 답(보류만). 비밀은 환경변수 이름만, 전체 owner 가 아니면 webhook 주소는 호스트만. 평문 http 는 창구 `allowPlainHttp`(전체 owner)로만 — 꺼진 채 저장된 http 는 보내지 않고 failed+이유·목록 "막힘". 429 는 retry_after·Retry-After 10초 이하면 한 번만 다시(Bot API·Slack 문서 대조 `docs/research/gateway-api-check-2026-10-15.md`) |
| `src/tracker/` (#32) | 외부 트래커 GitHub Issues(gh 또는 OS 금고 토큰)·GitLab(none·금고 토큰·환경변수 이름)·Jira Cloud(금고 이메일/API 토큰 또는 환경변수 이름). 비밀 정하기·바꾸기·지우기는 전체 owner 만 → 일감. 제목·본문·외부 상태는 트래커가 원본(읽기만), Orbit 은 실행 칸만. 댓글은 사람이 누를 때만, 사람이 만드는 일감의 출처는 늘 local. GitLab: 번호는 iid 만(없으면 건너뜀), 페이지는 오프셋 대신 updated_at keyset(+한 순간 100개 넘으면 created_at 창, 창 안에서 멈추면 창 위치까지 cursor 에)·끝까지 읽은 다음은 cursor−5분 겹침, 평문 http 는 `allowPlainHttp`(토큰 걸린 트래커는 전체 owner) |
| `src/tracker/hostchange.ts` · `src/web/provenance.ts` (#5) | 바깥 변경(PR·MR) — 사람이 고른 하나를 그 트래커 저장소에서만 읽기로 받아(본문·댓글 안 읽음, git 으로 안 받아 옴) 이 PC git 객체(merge-base·head·tree)에 묶는다. 호스트 검사는 `CheckReceipt`(host-reported)로 그 줄에만 — 증거·머지 게이트 밖. 본 head 는 모두 바깥 코드: 검사는 사람이 그 커밋을 믿을 때만(`web/gitcards.ts` `externalGate` — 웹·CLI 공용), 하트비트·정기 점검·위임은 hooks `externalHeadOf`(hostchange 가 등록)로 건너뜀/HOLD. 출처 판(`GET …/repos/:root/provenance`)이 호스트 보고·직접 검사·AI·적용된 결정을 나누고 미입증 주장·빠졌을 수 있는 것을 보인다 |
| `ui/` → `web/` | React + shadcn 화면 소스 → 빌드 결과(`web/.build-stamp` 가 소스·결과 해시를 묶음, `npm --prefix ui run verify`) |

## 핵심 패턴
호스트 이름을 모르는 검사기 — `validate.ts` 는 표만 읽는다:
```ts
// src/contract/adapter-validate.ts
export const CHANGE_REF_VARIANTS: readonly Variant[] = [
  { tag: { host: "github" }, fields: { repo: "string", pullRequest: "int" } },
  { tag: { host: "gitlab" }, fields: { apiVersion: GITLAB_API, project: "string", mergeRequestIid: "int|unknown" } },
];
```
새 호스트를 붙일 때(예: Bitbucket)는 `adapter.ts` 타입 + `adapter-validate.ts` 표 한 줄씩만 늘린다. 핵심 4개 파일은 건드리지 않는다.

선택 기준:
- 호스트에서만 의미 있는 값 → `adapter.ts`(+ 표)
- 어느 환경에서나 의미 있는 값 → `types.ts`, 호스트가 안 주면 `"unknown"`
- 해당 없는 칸 → `null` (`"unknown"` 과 다르다)

## 의존성 & 관계
- import 는 확장자 포함(`./types.ts`), `allowImportingTsExtensions`. 실행은 둘로 나뉜다:
  - **개발 실행**: 빌드 산출물 없이 돈다 — 테스트는 `tsx`(`npm test`), CLI 는 `bin/orbit.mjs` 가 `src/cli/run.ts` 를 Node 타입 지우기로 바로 돌린다. 타입 검사는 `tsconfig.json`(`noEmit`)
  - **배포 빌드**: `npm run build`(`tsc -p tsconfig.build.json`, `rewriteRelativeImportExtensions`)가 `dist/` JS 를 만들고, `src/` 가 없는 배포본(`npm pack` → `npx ./orbit-*.tgz up`)에선 `bin/orbit.mjs` 가 `dist/cli/run.js` 를 실행한다
- 뒤 이슈가 얹히는 자리:
  - ORB-3(완료): git 을 실행해 tree OID·`git patch-id --verbatim`·루트 커밋을 구해 `Change`·`Current` 를 채우고, `CheckReceipt` 를 `.git/orbit/receipts/` 에 저장한다
  - ORB-6(완료): 결정 카드·접수/적용 상태기계를 같은 서랍(`.git/orbit/decisions/`)에 저장, 중복 거부·tree 만료. 게이트 입력은 `loadEffectiveDecisionEvents`(적용된 답만)
  - ORB-13(완료): 고정 diff 를 에이전트 CLI 에 읽기만 시켜 `AiReview` 를 `.git/orbit/reviews/` 에 저장하고 `reviewStatusOf` 로 상태를 낸다 / ORB-12: 위임한 에이전트 결과를 `CheckReceipt` 로
  - ORB-14·27(완료): `PROVENANCE_LABEL` 로 이름표 표시, 결정 카드 상태기계를 웹 답에 재사용(`gitcards.ts`) / ORB-15(3단): `judgeMergeGate` 로 머지 명령 fail-closed 강제, `MergeObservation` 기록(`.git/orbit/merges/`), AI 지적 `resolution` 기록
  - 명세 v0.6 이슈(완료): ORB-28 하트비트(`registerService`·`registerTickTask`·ESTOP·무인 실행 조건) · ORB-12 위임(`registerWorker`) · ORB-29 예산(`registerAdmission`·`onRunEnded`·승인 종류) · ORB-30 기억·스킬(`registerContext`) · ORB-31 SI/SM · ORB-32 창구(`registerDeliverer`) · ORB-33 실행 장소·hermes·orbit 두뇌(`registerAdapter`)·트래커

## 변경 시 주의사항

- 스킬 만들기(ORB-133): `skills/draft-format.ts`는 두뇌 JSON·질문·시험·채점 검사를, `skills/drafts.ts`는 파일 원본과 목록·반복·제안을, `skills/draft-runs.ts`는 빈 임시 폴더의 읽기 전용 호출·입장·중단·종료 대기를 맡는다. `skill-build`·`skill-test`·`skill-grade`는 각각 자기 run·비용 원장을 갖는다. `core/hooks.ts`의 `skillDraft` 표식으로 `review/human` 호출에도 ESTOP을 적용한다. 원본은 `skills/_drafts/<id>/chat.jsonl`과 반복별 꾸러미·시험·채점·의견 파일이고 DB `skill_drafts`는 목록·상태·점유다. `web/api/skills.ts`는 기존 결정 권한을 공유하며, `ui/src/pages/skill-draft.tsx`는 대화·질문·초안/시험/평가·의견·제안과 SSE 재조회를 연결한다. scripts·assets는 목록만 주입하며 채점은 승인 효력이 없다. runs 4단계는 표 재작성으로 CHECK를 넓힌다.
- NEVER 핵심 4파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어 — `test/contract/host-neutral.test.ts` 정규식 `/pull.?request|check.?run|reaction|merge.?request|\bPR\b|\bMR\b/i`
- NEVER 필드 이름을 조용히 바꾸지 않는다 — 모든 기록에 `schemaVersion: 0`, 모르는 키는 거부. 바꾸면 fixture·`docs/contract-v0.md`·dev-guide 를 같이 고친다
- NEVER 계약 안에서 파일·git·네트워크를 부르지 않는다 — 그건 바깥 층(`src/runner/`)의 일
- NEVER 계약에 벽시계·git 밖 결정을 넣지 않는다 — 시간 기한은 `App.now` 를 받는 바깥 모듈, git 밖 결정은 `src/approvals`(명세 v0.6 G1·G2)
- NEVER 뒤 이슈의 기능 모듈(하트비트·위임·예산·기억·스킬·창구…)끼리 직접 불러 묶지 않는다 — `core/hooks.ts` 등 등록부를 거친다(병렬 레인이 같은 파일을 고치지 않게)
- 사이드이펙트: `types.ts` 변경은 `validate.ts`(스펙 객체)·fixture 3건·`helpers.ts` 기준 입력에 동시에 퍼진다

## 운영 관측 모듈 (ORB-52)

group.ts의 messageLines가 원천별 메시지 경계를 정한다. journalctl 고정 명령은 `--output=json --all --utc`이며 MESSAGE(문자열·UTF-8 바이트 배열·중복 필드 배열)를 읽고 __REALTIME_TIMESTAMP의 마이크로초를 별도로 보존한다. JSON이 아닌 줄은 원문으로 남긴다. Docker의 전송 시각만 떼며 tail·CloudWatch 본문은 그대로다. JSON 구조를 읽은 뒤 문자열 값만 가리고, 진단은 알려진 필드만 검증·보관한다. 공개 두뇌 출력은 기존 가림을 유지하고 진단 내부에서만 원문 콜백을 사용한다. 개별 금고 조회 실패는 secretPresent:null과 고정 이유 코드로 표시하며 인증을 확인하지 못한 작업은 막는다.

`src/observe/` 는 프로젝트별 SSH·CloudWatch 원천, 고정 명령/POSIX 인용, 사람의 서버 지문 확인, 원천별 SSH 절대 경로와 sudo -n, 공통 OS 금고(app.vault), 일감 지문 묶음, 진단 및 적용된 행동 카드를 맡는다. 표는 observe_sources·observe_incidents·observe_actions·observe_diagnostics·observe_executions 다. 로그는 가린 뒤 총 50줄·8,000자 조각만 남긴다. 전체 owner 만 원천·자격·행동 틀을 정한다. 설정과 비밀 요청은 분리하고 ref 는 observe/<sourceId>/<field> 이다. 작업마다 자격값을 한 번 읽어 인증과 가림에 같이 쓴다. 원천 제거 시 금고 항목도 지우고 실패는 감사·경고로 남긴다.

기능 모듈 연결은 core/hooks 의 admission(observe·observe-diagnose·observe-action), registerTickTask, registerContext, operationsBrain/operationsWake 를 거친다. brains/operations.ts 가 빈 폴더의 읽기 전용 두뇌를 제공하고 heartbeat/gates.ts 가 wake 점유를 제공한다. 일감 checkout 과 진단 UNIQUE 색인으로 한 담당만 진단한다. budget 은 refs.observe manual run 을 예약·정산한다. D-024 는 진단 두뇌에 적용하며 고정 읽기는 코드 실행 없는 변화 감지다. ESTOP 은 관측의 사람 버튼도 막는다.

credentials.ts 의 한 번용 named pipe/개인 Unix socket 은 로컬 인증 전달용이고, 바깥 통신은 transport.ts 의 사용자가 정한 SSH 대상과 CloudWatch 리전 logs(aws CLI)뿐이다. 금고는 src/vault/ 의 공통 Vault 를 사용한다. 관측 ACL·ASKPASS 컴파일과 DPAPI PowerShell 자식은 Orbit 홈 아래 개인 임시 cwd 및 명시적인 캐시 경로를 사용한다. 웹·데몬·CLI 등록 목록에 모듈을 연결한다. 화면은 ui/src/pages/observe.tsx 의 ObservePage/ObservationNote, components/observe-secrets.tsx 의 비밀 있음/없음·변경·지우기와 승인 화면을 사용한다.
