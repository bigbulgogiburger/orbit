# 아키텍처

> 참조 시점: `src/` 에 파일·모듈을 추가하거나, 계약 위에 기록 저장·화면·머지 명령을 얹을 때, 뼈대에 기능 모듈을 끼울 때(hooks), 어느 문서를 읽을지 모를 때
> 갱신 트리거: `src/` 에 새 디렉토리·모듈이 생길 때, 계약 파일 사이 import 방향이 바뀔 때, 끼우는 지점(hook)이 늘거나 바뀔 때, 등록 목록 파일(`web/routes.ts`·`daemon/index.ts`·`cli/commands.ts`·`brains/index.ts`)에 줄이 늘 때

## 개요
- 스캔 경로: `src/*/`(24개 모듈, `.ts` 약 44K 줄 - 2026-11-26 `find src -name '*.ts' -exec cat {} + | wc -l`), `src/version.ts`, `bin/orbit.mjs`, `package.json`, `tsconfig*.json`, `docs/planning/spec-v0.6.md`, `docs/planning/debate/consensus-v0.5.md`
- 큰 모듈(줄 수): `web` 4.8K · `brains` 4.6K · `runner` 4.3K · `observe` 3.9K · `tracker` 3.1K · `cli` 2.8K. 가장 작은 것은 `notify` 189 · `vault` 295 · `daemon` 307
- 세 층이다
  1. **계약 v0**(`src/contract/`) - 디스크·git·네트워크·시계를 모르는 순수 함수 → [domain-contract.md](domain-contract.md)
  2. **검사 러너·CLI**(`src/runner/`·`src/cli/`, ORB-3·6·13) - git·프로세스·파일을 만지며 계약 양식을 채운다 → [runner.md](runner.md)
  3. **v0.6 제어면**(ORB-27 뼈대 + 3단·4단·5단) - 데몬·sqlite·127.0.0.1 웹·조직·두뇌·승인 카드·기능 모듈. 러너는 함수로 다시 쓴다
- 변경(change)의 주소는 **저장소 identity(루트 커밋 + 로컬 이름) + base/head commit + head tree**. 호스트 번호(PR·MR)는 선택 칸 `adapter` 에만
- 증거 세 종류를 섞지 않는다: 로컬 검사 기록(자기 신고) / 로컬 AI 리뷰(제안, "지적 없음" ≠ 승인) / 사람 결정. 호스트 CI 는 선택 원천(`host-reported`)

## 계약 파일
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
| `src/contract/types.ts` | 양식 전부, `PROVENANCE_LABEL`(이름표 5개), `HoldReason`·`StaleReason` | 타입, `PROVENANCE_LABEL` |
| `src/contract/adapter.ts` | 호스트 전용 칸 `HostChangeRef`·`HostEvidenceRef`(PRTruth 포함)·`HostAnswerRef` | 타입 |
| `src/contract/adapter-validate.ts` | 호스트 칸 검사 규칙을 **데이터 표**로 | `*_REF_VARIANTS` |
| `src/contract/validate.ts` | `unknown` → 타입 붙은 값, 실패 시 `ContractError(path)` | `parseChange` 외 6개, `isOid`·`isIso` |
| `src/contract/freshness.ts` | 기록이 아직 유효한가, head 관측 | `observeHead`, `freshnessOf`, `sameRepo` |
| `src/contract/judge.ts` | 도장 판정(기본 HOLD) | `judgeEvidence`, `judgeMergeGate` |

## 모듈 지도
AI 영역(`brains`·`exec`·`clarify`·`skills`·`memory`·`delegate`·`heartbeat`)의 규칙 요약은 [src/brains/CLAUDE.md](../../../src/brains/CLAUDE.md)(ADR-0003).

| 모듈 | 책임 (대표 API) | 자세히 |
|------|-----------------|--------|
| `runner/` | 승인 repo·정책·임시 worktree 검사·TAP·영수증·상태·비밀 가리기, AI 리뷰, 결정 카드(`.git/orbit/{receipts,reviews,decisions}/`) - 계약을 가져다 쓰기만 | [runner.md](runner.md) |
| `cli/` | `orbit` 명령 등록부(`registerCommand`, `registry.ts`, 진입 `main(argv, io)`)·종료 코드 0·1·2·64. `main.ts`·`card.ts`·`common.ts`(repo·policy·check·review·card), `daemon.ts`(up·open·down·status), `org.ts`(project·person·agent·goal·work·brain), v0.6 `heartbeat·budget·memory·skill·merge·sm·exec·channel·tracker·change·observe·doctor`·`work delegate`(등록 이름 `work-delegate`). `bin/orbit.mjs` 가 개발 사본은 `src/cli/run.ts` 를 타입 지우기로, 배포본은 `dist/cli/run.js`(Node 22.13 미만 거절) | [runner.md](runner.md) |
| `core/` | `db.ts`(`openDb`, `ORBIT_HOME/orbit.db`, WAL, 모듈별 `migrate(db, 모듈, 단계)` 덧붙이기만 `db.ts:70`, `tx` = `BEGIN IMMEDIATE` `db.ts:134`)·`app.ts`(`makeApp`·`newId`, `App {home, db, env, now, bus, bootId}` - 전역 상태 없음, 시계는 `now` 하나)·`bus.ts`(`Bus`, events 표·SSE·Last-Event-ID, 내용 안 실음)·`audit.ts`(UPDATE·DELETE 거절 트리거)·`errors.ts`(`OrbitError` → `HTTP_OF`/종료 코드)·`hooks.ts`·`url.ts`(https 기본, 이 PC 안 http 허용, 그 밖은 `allowPlainHttp` 명시만 - 창구·GitLab 트래커·orbit 두뇌 `baseUrl` 이 함께 씀, #41)·`drain.ts`(종료 때 DB 를 다시 쓸 수 있는 비동기 일을 5초까지 기다림 `runForApp`·`assertActive`)·`tick.ts`(틱 간격 `ORBIT_TICK_SEC`, 기본 30초·최소 5초 - 하트비트·관측이 함께 씀, #340 묶음)·`josa.ts`(조사 고르기, 화면 `ui/src/lib/plain.ts` 와 같은 답, #293)·`orb-look.ts`(오브 모양 자료 검사, 서버·화면 공용)·`activity-types.ts`(실행 활동 자료형·bus 주제 `activity`, #430)·`auth-secrets.ts`(Orbit 로그인 링크·세션 쿠키·CSRF 이름과 가리기 `maskOrbitAuth`, #413) | 아래 hooks · [secrets.md](secrets.md) |
| `org/` | 사람(전체 역할 + 프로젝트 구성원 역할)·프로젝트(저장소 0~N, `project_repos`)·담당 에이전트(프로젝트당 lead 1, reportsTo 순환 거절, version CAS)·목표·일감(조건부 UPDATE 체크아웃, 전이 표)·run(임대·`reapRuns` - 끝난 run 이 쥔 체크아웃은 시작·다음 틱에 풀어 줌 #400, 실행 기록은 쪽 넘김 #395)·실행 활동 기록 `run-activity.ts`(#430) - `createProject`·`createAgent`·`checkoutWork`·`startRun`·`endRun` · MSA(#469~#473): 이슈 저장소 `repo_root`, 저장소 기본 branch `base_branch`(`repoBranch` = 저장소에 정한 것 → 감시 branch 첫째 → main), 먼저 끝나야 할 이슈 `work_deps`(같은 프로젝트·20개·고리 거절, `waitingOn` = done 이 아닌 앞 이슈 - 취소도 기다림), 약속 메모 `promise_note`(2000자), 하위 이슈 `GET /api/work?parentId=` | [web-api.md](web-api.md) 권한 |
| `src/org/order.ts` · `src/org/service-map.ts` | 순서 검사는 merge·deploy → org 방향으로 공유한다. 서비스 지도는 org에서 Git 객체를 읽고, 웹 API가 배포 대상 링크를 붙인다. | [runner.md](runner.md) · [deploy.md](deploy.md) · [observe.md](observe.md) |
| `brains/` | 두뇌 칸 claude-code·codex·orbit(개발 모드만 fake), 격리·env·읽기 전용 확인, 모니터링 두뇌 `operations.ts`(hooks `registerOpsBrain`), 직접 모델 주소 검사 `address.ts`(#412), 도구 이름 → 활동 종류 `activity.ts`(경로만, 명령 인자는 안 실음, #430) | [brains.md](brains.md) |
| `exec/` | 실행 장소 local·ssh·docker, `.git` 울타리, 서버 연결 마법사의 미리 보기·호스트 키 고정 `ssh-preview.ts`·`ssh-pin.ts`(#431) | [brains.md](brains.md) |
| `approvals/` | git 밖 승인 카드 - viewHash 묶음·접수 ≠ 적용·적용 직전 `staleReason`·기한(`App.now`)·효력은 적용된 답만. 종류는 `registerApprovalKind`(`kinds.ts` 의 `unattended-local` 등) - `issueApproval`·`receiveApproval`·`applyApproval`·`approvedFor` | - |
| `notify/` | 알림(커밋된 뒤에만 배송, dedupeKey 한 번만)·배송 기록 - `notify`·`registerDeliverer` | - |
| `web/` + `ui/`→`web/` | 루프백 서버·세션·CSRF·API(`web/api/*.ts` 17개)·SSE(서버) / React 화면 소스 `ui/`. 11-16 뒤 더한 파일: 결정 화면의 바뀐 파일 요약 `changes.ts`(참고 자료, 판정에 안 씀 #366)·검증된 카드 상태 재사용 `card-state-stamp.ts`(#371)·모니터링 범위·결정 시각 `attention-times.ts`(#373)·patch 안 비밀 가림 `patch-secrets.ts`(#394). 그 앞(11-14)의 폴더 찾기 `folders.ts`(#217) | [web-api.md](web-api.md) · [ui.md](../../../ui/.claude/docs/reference/ui.md) |
| `daemon/` | `orbit up/down/status` 단일 데몬(`daemon.json`·`daemon.stop`), 시작 때 run 회수·만료 카드 정리·`runStartupRecoveries`(`daemon.ts:158`), 서비스 목록 - `startDaemon`·`registerService`(`services.ts:9`) | - |
| `vault/` (#109) | `app.vault` OS 금고(DPAPI·keychain·secret-service) | [secrets.md](secrets.md) |
| `heartbeat/` (#28) | 틱 `reconcile`·ESTOP·무인 실행 조건·자동 착수 재시도 | 아래 |
| `budget/` (#29) | 비용 원장·예산 입장 검사(미설정은 통과 아님 D-025, 가격 모름·정산 안 됨은 막힘)·한도 올리기 카드. 리뷰 토큰은 리뷰 에이전트 구조화 출력에서 | - |
| `delegate/` (#12) | 위임: 후보 worktree → 두뇌 → 후보 커밋 → 검사·리뷰·결정 카드 | 아래 |
| `memory/` (#30) | 기억(FTS·결정 기억·인계 문서, 비밀 가리기 먼저) | 아래 |
| `skills/` (#30·132·133·136) | 스킬 꾸러미·승인 카드·주입·만들기 대화(시험·채점) | [skills.md](skills.md) |
| `clarify/` (#197) | 되묻기 대화(에이전트 만들기 - 도구 0개 두뇌가 최대 20번 되묻고 초안, 저장은 화면의 기존 `POST /api/agents`)·표 `clarify_sessions` | [clarify.md](clarify.md) |
| `merge/` (#15) | 로컬 머지 게이트 | [runner.md](runner.md) "연결" |
| `sism/` (#31) | SI/SM: 고객사·SLA(틱 알림)·요청·공수(확정 카드 `time-confirm`, 자기 공수는 자기가 확정하지 않음)·월간 보고서 | - |
| `gateway/` (#32) | 알림 창구 telegram·slack·webhook. 창구 비밀 값을 hooks `registerSecretValues("gateway")` 로 내놓아 검사·관측 로그에서 가린다(#415) | 아래 |
| `tracker/` (#32·#5) | 외부 트래커 GitHub·GitLab·Jira, 바깥 변경(PR·MR). 읽기 끊김 한 번 재시도 `http.ts`(#380) | 아래 |
| `observe/` (#52) | 서버 관측(ssh·CloudWatch) → 일감·진단·카드. CPU·메모리·디스크 임계값 `metrics.ts`(#346), 연결 마법사 단계 확인 `probe.ts`·붙여 넣은 키 파일 `key-file.ts`(#431), 배포 터널 공급 `deploy-tunnel.ts` | [observe.md](observe.md) |
| `deploy/` (#168) | 적용된 배포 카드로 Jenkins job 한 번 - 대상·금고 ref·원자적 소비·unknown 조정 | [deploy.md](deploy.md) |

## 끼우는 지점(hook) - 기능 모듈은 서로 부르지 않고 여기에 등록한다
`src/core/hooks.ts` 의 부르는 쪽 API: `admit`·`contextFor`·`emitRunEnded`·`workerOf`·`runTickTasks`·`externalHeadOf`·`registeredSecretValues`·`awaitPending`·`runStartupRecoveries`.

| 지점 | 등록 | 규칙 |
|------|------|------|
| 입장 검사 | `registerAdmission`(`hooks.ts:60`) → `admit`(`:99`) | 모르는 일 종류·시작 주체는 `ADMISSION_BAD_KIND`. 필수 목록 `REQUIRED_ADMISSIONS`(`:69`) 중 하나라도 없으면 `ADMISSION_MISSING`, 막거나 던지면 HOLD. 종류마다 필수가 다르다 - delegate·observe-diagnose = estop·unattended·budget, watch·routine = estop·unattended, review·observe·observe-action·orb-look = estop·budget, **deploy = estop 만**(두뇌 예산을 받지 않음, #235) |
| 바깥 head | `registerExternalHead` → `externalHeadOf` | 결과를 await한다. 객체·tree·로컬 통합 확인은 기존 순서대로, 모름은 자동 실행을 허용하는 답이 아님(ORB-79) |
| 맥락 | `registerContext(name, order, fn)` → `contextFor`(`:145`) | 24KB 상한, 넘치면 자르고 표시, `[자료]` 울타리(기억·스킬·인계 문서·관측). 울타리는 본문의 가장 긴 백틱 줄기보다 하나 길게 |
| run 끝 | `onRunEnded` ← `endRun` | 듣는 쪽 오류는 run 결과를 바꾸지 않음(비용 원장·기억·스킬 제안·자동 위임 재시도) |
| 일꾼 · 틱 작업 | `registerWorker` · `registerTickTask` | 하트비트가 부른다. 틱 작업은 무비용, 서로 실패를 막지 않음 |
| 기다릴 일 | `registerPending` → `awaitPending` | 이 프로세스가 띄우고 안 기다린 일(위임·스킬 요약·스킬/관측 템플릿 초안·되묻기). CLI `orbit heartbeat tick` 이 DB 를 닫기 전에 기다린다 - 안 그러면 도중에 끊겨 orphaned |
| 비밀 값 | `registerSecretValues(name, fn)`(`:52`) → `registeredSecretValues(app)` | 가리기 전용 값 목록(#415). 검사 러너·루틴·관측이 `secretValues(env, …)` 에 더한다. 지금은 gateway 하나 |
| 시작 복구 | `registerStartupRecovery`(`:348`) → `runStartupRecoveries` | 데몬 시작 때 한 번. deploy = 앞 부팅의 안 끝난 배포를 `unknown`(`DAEMON_RESTARTED_NO_REPOST`, 다시 안 보냄), tracker-export = `sending` 을 `unknown` 으로·`pending` 은 이어 보냄 |
| git 결정 효력 | `registerGitDecisionLive` → `gitDecisionLive(app, {projectId, repoRoot, cardId, version})` | 공급자 `merge/records.ts`(동기, 서랍만 읽음). 그 저장소가 그 프로젝트에 붙어 있고 · 카드 손상 없음 · 그 버전 APPLIED + 승인 · 그 변경이 기본 대상에 합쳐진 기록이 있고 · merge 틱(`merge-decision-reach`, `refreshGitDecisionReach`)이 그 합친 커밋이 지금 대상 branch 끝의 조상이라고 확인했을 때만 true(지시문 길은 ref 파일로 끝만 대조 - 확인 전 · 끝이 움직임 · 모름은 false, ORB-542). 비면 false(효력 없음, #535) |
| 새 일감 내보내기 | `registerWorkExporter` ← `exportNewWork(app, workId, "observe"|"chat")` | 일감을 만든 덩어리 안에서 부른다 - 트래커가 pending 줄만 적고 바깥 요청은 `afterCommit` 뒤(ORB-236). 등록 없으면 아무것도 안 함 |
| 공급자 하나짜리 | `registerCheckWrapper`·`registerLocationCheck`(exec, ORB-33)·`registerLocationEngine`(exec, #301) · `registerOpsBrain`(brains)·`registerOpsWake`(heartbeat) · `registerDeployTunnel`(observe → deploy) · `registerBrainLookup`(brains, `hasBrain`) | 두 번 등록하면 던진다 - 단 `registerBrainLookup`(`hooks.ts:9`)만 덮어쓴다. 등록이 없으면 "기능 없음"으로 읽는다 - 감싸개 없음 = 이 PC 검사(격리 아님이라 무인 실행이 안 열림), 엔진 검진 없음 = `null`(모름) |
| 창구 · 서비스 · 명령 · API · 승인 종류 · 두뇌 | `registerDeliverer`(`notify/notify.ts:97`) · `registerService`(`daemon/services.ts:9`) · `registerCommand`(`cli/registry.ts:12`) · `route`(`web/router.ts:24`) · `registerApprovalKind`(`approvals/approvals.ts:79`) · `registerAdapter`(`brains/registry.ts:31`) | 같은 이름 두 번 등록은 오류. 새 모듈은 아래 목록 파일에 import 한 줄만 |

등록 목록 파일(2026-11-26 기준):
- `web/routes.ts` - API 17개(core·heartbeat·budget·delegate·memory·skills·merge·sism·exec·gateway·tracker·observe·observe-templates·deploy·clarify·folders·activity)
- `daemon/index.ts` - 서비스 5개(heartbeat/service·gateway·brains/readonly-probe·observe·deploy/service)
- `cli/commands.ts` - 명령 묶음 12개(heartbeat·budget·work-delegate·memory+skill·merge·sm·exec·channel·tracker·change·doctor·observe). repo·policy·check·review·card·daemon·org 는 `cli/main.ts` 가 직접 가른다
- `brains/index.ts` - 어댑터 4개(claude·codex·fake·orbit) + `operations.ts` + `registerBrainLookup`

선택 기준:
- 여러 모듈이 같은 지점에 붙을 때(입장·맥락·run 끝·틱·비밀 값) → 이름 있는 Map 등록(`once` 로 같은 이름 거절)
- 공급자가 하나뿐일 때(검사 감싸개·모니터링 두뇌·배포 터널) → 단일 변수 등록, 두 번째는 던진다
- 한 모듈이 다른 기능 모듈의 함수를 불러야 할 때 → import 하지 말고 위 둘 중 하나로 hooks 에 지점을 새로 만든다(예: deploy 가 observe 의 ssh 터널을 쓰는 `DeployTunnel`)

```ts
// src/gateway/index.ts:15 - 창구가 자기 비밀 값을 가리기 목록에 더한다(검사·관측 로그가 몰라도 됨)
registerSecretValues("gateway", channelSecretValues);
```

## 모듈별 메모 (따로 문서가 없는 것)
- **heartbeat** - 한 틱: 회수 → 재시도 → 변화 감지·일감 집기·루틴 → 틱 작업 → 프로젝트 잠금·실행. 자동 착수 위임은 종료 훅으로 원래 claimed wake 를 닫고 일시 실패를 재시도·소진 카드로 잇는다. checkout/finish 두 번만 오른 판은 같은 pickupVersion 으로 센다(#67). 건너뛴 예약은 같은 시도·계보로 재개하고, 연결 전 끊김은 run 의 wakeId 로 먼저 복원. 후보 성공만 실패 횟수를 지우며 모르는 종료는 결정 카드로 멈춘다(#67 r1). 막힘 카드는 hold 감사 번호·run 사건마다 새로 내고, 옛 답은 재사용하지 않으며 다른 경로로 푼 사건은 만료(#67 r2). 자동 집기는 기다리는 이슈와 저장소를 못 정하는 이슈(여럿인데 미정)를 건너뛰고 이유를 `skip_reason` `waiting_on`·`repo_unset` 으로 남긴다(`pickup-scope.ts` `pickupBlocked`, #469·#471 - 실패로 세지 않음). 감시는 저장소마다 `repoBranch` 를 보고 못 찾으면 `branchMissing`(바뀔 때만 알림, #470)
- **delegate** - 후보 worktree 는 저장소 밖 `<ORBIT_HOME>/worktrees/<run>`(`.git` 안이면 Claude Code 가 쓰기를 거절). 착수 카드 `delegate-start`(읽을 때도 낡음을 봐 바로 만료 - 답 버튼이 남지 않음, `expireWhenStale`, #289. 모니터링 재읽기가 횟수만 바꿔 오른 판은 낡음이 아니다 - payload `recountRev` 와 `recount_rev` 차이로, 같은 카드 · 거절 존중 · 적용 카드는 지금 판으로 시작, #529. 기본 브랜치 이름도 payload `baseRef` 로 묶어 같은 커밋의 다른 브랜치로 바꾸면 적용 · 틱 시작 모두 낡음, 칸 없는 옛 카드는 이름을 안 봄, #545)·대기열·하트비트 일꾼. 대화 「위임」(`web/api/clarify.ts` commit)은 이슈를 만드는 덩어리 안에서 `heartbeat_meta` 에 `pickup-starting:<이슈>`(10분 기한) 표지를 달고 `beginDelegate` 가 끝나면 지운다 - 그 사이 `nextPickup` · `pickupAhead` · `pickupStatus` 가 그 이슈를 빼 시작 카드 · 알림이 나지 않는다(#546). 자동 집기의 wakeId·시작 전 workVersion 을 run 에 묶고 종료 때 retryable 여부를 남겨 onRunEnded 로 알린다(#67). 작업공간은 git 이 아니라 fs 로 먼저 지우고(링크·junction 은 안 따라감 - `git worktree remove --force` 는 Windows 에서 안의 junction 을 따라가 바깥을 지웠다) `worktree prune` 으로 등록을 지운다. 데몬 강제 종료로 orphaned 된 위임 worktree 는 틱 작업 `delegate-leftovers` 가 치운다 - DB 에 있는 끝난 위임 run 의 자리만, Windows 는 자리 이름이 바뀔 때만(어느 프로세스가 현재 폴더로 쓰면 안 바뀜 = 두뇌 자식이 살아 있음), 다른 OS 는 지우지 않고 감사에 남김, 틱마다 3자리(#64). 진행 단계(brain·check·review·card)는 실제 근거(답 검사·리뷰 자식 시작)가 있을 때만 기록하고, 리뷰가 꺼져 있으면 리뷰 단계를 건너뛴다(#375). MSA(#469·#471·#473): 저장소가 여럿인데 이슈 저장소가 없으면 HOLD `REPO_UNSET`, 앞 이슈가 done 이 아니면 위임·착수 카드 HOLD(적용된 착수 카드는 소진하지 않고 남아 앞 이슈가 끝나면 다음 틱에 시작), 지시문에 끝난 앞 이슈마다 `## 앞 이슈에서 바뀐 것`(약속 메모·커밋 범위·바뀐 파일 30개·run 요약 5줄, 자료 울타리 · 가림 뒤)
- **memory** - 색인 stale 동안 결정 기억은 두뇌 입력에서 빼고 이유를 자료 블록에 남기며, 메모·실패 기억·인계 문서는 기존 경로 유지(#73). 결정 효력 재확인은 DB 쓰기·감사·사건 없이 같은 대상의 새 판만 읽고 approvals 의 기한 순수 함수(App.now·정각 포함)를 재사용. 기한 안 open·answered 는 승인·거절 모두 옛 결정을 가리고, 기한 지난 미적용 새 판은 가리지 않으며 적용된 새 판은 기한과 무관(#74). git 결정 카드(card-*)도 결정 기억이 된다(#535) - 웹 적용 직후 바로, CLI 적용은 메모리 틱이 저장소 서랍을 비동기로 읽어 모은다(`memory_seen` 키 `git:<root>:<cardId>:v<n>`, 본문은 id·답·사람·해시 요약뿐). 주입 직전 `gitDecisionLive` 로 다시 본다
- **gateway** - 배송기 "gateway"(데몬만 보냄, CLI 알림은 틱이 30분 안의 것만 이어 보냄)·비긴급 하루 상한 묶음("attention" 틱)·telegram 버튼 답(보류만). 비밀은 환경변수 이름만, 전체 owner 가 아니면 webhook 주소는 호스트만. 평문 http 는 창구 `allowPlainHttp`(전체 owner)로만 - 꺼진 채 저장된 http 는 보내지 않고 failed+이유·목록 "막힘". 429 는 retry_after·Retry-After 10초 이하면 한 번만 다시(`docs/research/gateway-api-check-2026-10-15.md`)
- **tracker** - GitHub Issues(gh 또는 OS 금고 토큰)·GitLab(none·금고 토큰·환경변수 이름)·Jira Cloud(금고 이메일/API 토큰 또는 환경변수 이름). 제목·본문·외부 상태는 트래커가 원본(읽기만), Orbit 은 실행 칸만. 댓글은 사람이 누를 때만, 사람이 만드는 일감의 출처는 늘 local. 새 일감 내보내기(ORB-236, `tracker/export.ts`): 연결 스위치 `exportNew`(기본 꺼짐·전체 owner) - 관측 새 사건·만들기 대화 일감만, 글은 요약+Orbit 링크(daemon.json 의 127.0.0.1 주소를 알 때만 전체 주소), 쓰기 경로 고정 하나씩, `tracker_exports`(pending→sending→created|failed|unknown, 모름은 다시 안 보냄), 내보낸 이슈는 가져오기에서 건너뜀(같은 프로젝트·`target_key` - Jira 는 사이트 단위). GitLab: 번호는 iid 만(없으면 건너뜀), 페이지는 updated_at keyset(+한 순간 100개 넘으면 created_at 창, 창 안에서 멈추면 창 위치까지 cursor 에)·끝까지 읽은 다음은 cursor−5분 겹침, 평문 http 는 `allowPlainHttp`(토큰 걸린 트래커는 전체 owner). 바깥 `fetch` 는 어댑터 파일(github·gitlab·jira) 안에서만 부르고, 응답 머리 전에 소켓이 끊긴 GET·HEAD 만 `retryTrackerRead`(`tracker/http.ts`)로 한 번 더 보낸다 - 쓰기·시간 초과·취소는 다시 안 보냄(#380). 이슈는 만들어졌는데 주소를 확인 못 하면 만든 사실·바깥 키만 남기고 주소는 버린다(#413). 가져온 이슈 본문의 Orbit 로그인 링크·쿠키는 가린다(#413·#415)
- **바깥 변경** (`tracker/hostchange.ts`·`web/provenance.ts`, #5) - 사람이 고른 PR·MR 하나를 그 트래커 저장소에서만 읽기로 받아(본문·댓글 안 읽음, git 으로 안 받아 옴) 이 PC git 객체(merge-base·head·tree)에 묶는다. 호스트 검사는 `CheckReceipt`(host-reported)로 그 줄에만 - 증거·머지 게이트 밖. 본 head 는 모두 바깥 코드: 검사는 사람이 그 커밋을 믿을 때만 - 웹 `trustExternal`·CLI `--trust-external <커밋>`, 검사할 커밋이 바로 그 커밋일 때만(`web/gitcards.ts` `externalGate`), 하트비트 자동 검사·정기 점검은 hooks `externalHeadOf` 로 `skipped(external_head)`, 위임은 HOLD. 호스트 보고(check run·status·pipeline)는 그 변경 줄에만, 호스트에는 읽기만. 출처 판(`GET …/repos/:root/provenance`)이 호스트 보고·직접 검사·AI·적용된 결정을 나누고 미입증 주장·빠졌을 수 있는 것을 보인다
- **실행 활동** (#430) - 두뇌 사건 → `brains/activity.ts`(도구 이름을 read·write·command·tool 로, 대상은 전용 경로 칸만) → `org/run-activity.ts` `recordRunActivity`(DB 아닌 프로세스 메모리에만 run 당 50줄, 알림은 1초에 한 번, 모델 글은 버림, 위임 run 의 경로만 남기고 Orbit 로그인 값이 섞이면 대상 버림) → bus 주제 `activity`(내용 없이 run id·프로젝트만) → `GET /api/activity`(지금 도는 run + 2분 안에 끝난 run, owner 가 아니면 구성원인 프로젝트만). SSE 는 그 사람 범위의 알림만 보낸다(`web/server.ts:438`)
- **Orbit 인증 값 가리기** (#413) - 로그인 링크(`/login?t=`)·세션 쿠키(`orbit_sid_*`)·CSRF 머리 이름은 `core/auth-secrets.ts` 한 곳. 웹 서버가 살아 있는 세션 값을 `registerSessionSecrets` 로 알리고, 옛 일감·대화·승인 요약·알림을 **읽을 때** `maskOrbitAuth` 로 가린다(저장 행은 그대로, 새 카드 입력은 해시 전에 가림). 자세히 [secrets.md](secrets.md)
- **merge** (#372) - 머지 쓰기는 서버 프로세스 안에서 git common dir 마다 한 줄로 세운다. 바쁜 저장소는 지금 판정을 무효로 보지 않고 다른 머지가 도는 중이라고 알린다. 판정 읽기 git 실행은 16 → 13번(#433)

## 핵심 패턴
호스트 이름을 모르는 검사기 - `validate.ts` 는 표만 읽는다:
```ts
// src/contract/adapter-validate.ts
export const CHANGE_REF_VARIANTS: readonly Variant[] = [
  { tag: { host: "github" }, fields: { repo: "string", pullRequest: "int" } },
  { tag: { host: "gitlab" }, fields: { apiVersion: GITLAB_API, project: "string", mergeRequestIid: "int|unknown" } },
];
```
새 호스트(예: Bitbucket)는 `adapter.ts` 타입 + `adapter-validate.ts` 표 한 줄씩만. 핵심 4파일은 건드리지 않는다.

선택 기준:
- 호스트에서만 의미 있는 값 → `adapter.ts`(+ 표)
- 어느 환경에서나 의미 있는 값 → `types.ts`, 호스트가 안 주면 `"unknown"`
- 해당 없는 칸 → `null` (`"unknown"` 과 다르다)

## 의존성 & 관계
- import 는 확장자 포함(`./types.ts`, `allowImportingTsExtensions`). 개발 실행은 빌드 없이(테스트 `tsx`, CLI 타입 지우기), 배포는 `npm run build` → `dist/` - [build-config.md](build-config.md)
- 이슈 연결 이력: ORB-3 검사 영수증 · ORB-6 결정 카드(게이트 입력 `loadEffectiveDecisionEvents`) · ORB-13 AI 리뷰 · ORB-14·27 이름표·웹 답(`gitcards.ts`) · ORB-15 머지 게이트(`MergeObservation` `.git/orbit/merges/`, AI 지적 `resolution`) · ORB-28 하트비트 · ORB-12 위임 · ORB-29 예산 · ORB-30 기억·스킬 · ORB-31 SI/SM · ORB-32 창구·트래커 · ORB-33 실행 장소·hermes·orbit 두뇌 · ORB-52 관측 · ORB-109 금고 · ORB-130~140 스킬 만들기 · ORB-168 배포 · ORB-197 되묻기 · ORB-236 새 일감 내보내기 · ORB-413·415 비밀 가림 · ORB-430 실행 활동 · ORB-431 연결 마법사

## 변경 시 주의사항
- NEVER 핵심 4파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어 - `test/contract/host-neutral.test.ts:6` `HOST_WORDS = /pull.?request|check.?run|reaction|merge.?request|\bPR\b|\bMR\b/gi`
- NEVER 필드 이름을 조용히 바꾸지 않는다 - 모든 기록에 `schemaVersion: 0`, 모르는 키는 거부. 바꾸면 fixture·`docs/contract-v0.md`·dev-guide 를 같이 고친다
- NEVER 계약 안에서 파일·git·네트워크를 부르지 않는다 - 바깥 층(`src/runner/`)의 일
- NEVER 계약에 벽시계·git 밖 결정을 넣지 않는다 - 시간 기한은 `App.now` 를 받는 바깥 모듈, git 밖 결정은 `src/approvals`(명세 v0.6 G1·G2)
- NEVER 기능 모듈(하트비트·위임·예산·기억·스킬·창구·관측…)끼리 직접 import 하지 않는다 - `core/hooks.ts` 등 등록부를 거친다(병렬 레인이 같은 파일을 고치지 않게)
- NEVER DB 마이그레이션 단계를 고치지 않는다 - 덧붙이기만(CHECK 를 넓힐 때는 표 재작성 단계를 새로, 예: runs 4단계)
- NEVER 공급자 하나짜리 hook 이 비었을 때 "통과"로 읽지 않는다 - 감싸개 없음은 격리 아님, 엔진 검진 없음은 모름(`null`), 필수 입장 검사 없음은 막힘
- NEVER 비밀 가리기에 쓸 값을 모듈끼리 직접 가져오지 않는다 - `registerSecretValues` 로 내놓고 `registeredSecretValues(app)` 로 읽는다(#415)
- 화면에 닿는 서버 글(OrbitError·이유·알림)은 해요체, 긴 줄표 대신 `-`(#432·#436, `test/web/orb260-tone.test.ts`·`orb432-long-dash.test.ts`)
- 사이드이펙트: `types.ts` 변경은 `validate.ts`(스펙 객체)·fixture 3건·`helpers.ts` 기준 입력에 동시에 퍼진다

## 배포 모듈 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험
