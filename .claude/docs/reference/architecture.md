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

| 모듈 | 책임 |
|------|------|
| `src/core/` | DB·마이그레이션·감사(덧붙이기만)·이벤트 버스(SSE 원천)·오류·끼우는 지점 |
| `src/org/` | 프로젝트·사람(전체 역할 + 프로젝트 구성원 역할)·담당 에이전트·목표·일감(체크아웃 원자성·version CAS)·run(회수) |
| `src/brains/` | 두뇌 칸(claude-code·codex·hermes·orbit·fake): 명령줄 안전·env 허용 목록·결과 없는 실행은 HOLD. `orbit` 은 Messages/OpenAI 호환 API 를 부르는 작은 도구 루프(작업공간 안 도구만, 응답 16MB 상한), `hermes` 는 승인 우회 플래그 금지·비용 늘 unpriced. 읽기 전용 확인 시험(`readonly-probe.ts`: 증명됨·실패·증명 못 함, 프로필 지문에 묶임) |
| `src/approvals/` | git 밖 승인 카드: 발급·접수·**적용**(효력은 적용된 카드만)·만료·낡음. 종류는 `registerApprovalKind` |
| `src/notify/` | 알림(커밋된 뒤에만 배송, dedupeKey) |
| `src/web/` | 로컬 HTTP(로그인 토큰·세션·CSRF·Host·CSP·SSE)·API(`api/*.ts`). 권한: 프로젝트에 묶인 일은 `canApprove`, 프로젝트 설정·자동 실행 켜기는 `canManageProject`(`mustManage`), 이 PC 전체 설정은 전체 owner(`mustOwner`) — `test/web/authz.test.ts` |
| `src/daemon/` | `orbit up/down/status`, 서비스 목록 |
| `src/heartbeat/` (#28) | 한 틱 `reconcile`: 회수 → 재시도 → 변화 감지·일감 집기·루틴 → 틱 작업 → 프로젝트 잠금·실행. ESTOP·무인 실행 조건(`unattended`: 격리 실행 장소 또는 적용된 무인 로컬 허용 카드) 입장 검사 |
| `src/budget/` (#29) | 비용 원장·예산 입장 검사(미설정은 통과 아님 D-025, 가격 모름·정산 안 됨은 막힘)·한도 올리기 카드 |
| `src/delegate/` (#12) | 위임: 후보 worktree 에서 두뇌 실행 → 후보 커밋 → 검사·리뷰·결정 카드. 착수 카드(`delegate-start`)·대기열·하트비트 일꾼 |
| `src/memory/`·`src/skills/` (#30) | 기억(FTS·결정 기억·인계 문서, 비밀 가리기 먼저)·스킬(제안·`skill-activate` 카드 적용으로만 켜짐·요약 run) |
| `src/merge/` (#15) | 로컬 머지 게이트(위 runner.md "연결") |
| `src/sism/` (#31) | SI/SM: 고객사·SLA(틱 알림)·요청·공수(확정 카드 `time-confirm`, 자기 공수는 자기가 확정하지 않음)·월간 보고서 |
| `src/exec/` (#33) | 실행 장소 local·ssh·docker: 감싸개(`registerCheckWrapper`·`registerLocationWrapper`)·장소 이름 검사·검진(doctor). docker 는 `.git` 울타리(seal: 넘기기 전 gitdir 한 줄 파일만, 끝난 뒤 그대로인지)·이름 붙인 컨테이너를 끝나면 지움. 격리로 치는 것은 docker 뿐 |
| `src/gateway/` (#32) | 알림 창구 telegram·slack·webhook: 배송기 "gateway"(데몬만 보냄, CLI 알림은 틱이 30분 안의 것만 이어 보냄)·비긴급 하루 상한 묶음("attention" 틱)·telegram 버튼 답(보류만). 비밀은 환경변수 이름만, 전체 owner 가 아니면 webhook 주소는 호스트만 |
| `src/tracker/` (#32) | 외부 트래커 GitHub Issues(gh 자체 인증)·GitLab(토큰 환경변수 이름 — 정하기·바꾸기는 전체 owner 만) → 일감. 제목·본문·외부 상태는 트래커가 원본(읽기만), Orbit 은 실행 칸만. 댓글은 사람이 누를 때만, 사람이 만드는 일감의 출처는 늘 local |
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
- NEVER 핵심 4파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어 — `test/contract/host-neutral.test.ts` 정규식 `/pull.?request|check.?run|reaction|merge.?request|\bPR\b|\bMR\b/i`
- NEVER 필드 이름을 조용히 바꾸지 않는다 — 모든 기록에 `schemaVersion: 0`, 모르는 키는 거부. 바꾸면 fixture·`docs/contract-v0.md`·dev-guide 를 같이 고친다
- NEVER 계약 안에서 파일·git·네트워크를 부르지 않는다 — 그건 바깥 층(`src/runner/`)의 일
- NEVER 계약에 벽시계·git 밖 결정을 넣지 않는다 — 시간 기한은 `App.now` 를 받는 바깥 모듈, git 밖 결정은 `src/approvals`(명세 v0.6 G1·G2)
- NEVER 뒤 이슈의 기능 모듈(하트비트·위임·예산·기억·스킬·창구…)끼리 직접 불러 묶지 않는다 — `core/hooks.ts` 등 등록부를 거친다(병렬 레인이 같은 파일을 고치지 않게)
- 사이드이펙트: `types.ts` 변경은 `validate.ts`(스펙 객체)·fixture 3건·`helpers.ts` 기준 입력에 동시에 퍼진다
