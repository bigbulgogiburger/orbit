# 배포 - 적용된 카드로 Jenkins 한 번 (ORB-168)

> 참조 시점: `src/deploy/`·`src/web/api/deploy.ts`·`src/observe/deploy-tunnel.ts`·`ui/src/components/deploy*.tsx`·`ui/src/lib/deploy-*.ts` 를 고치거나, 배포 대상·금고·카드·기대 commit·조정·잠금 해제 흐름을 바꿀 때, `test/deploy/`·`test/web/*deploy*` 시험을 더할 때
> 갱신 트리거: 배포 상태(`Deployment.status`)·API 길·운반(https·ssh-tunnel) 종류가 늘 때, 운반 정체(transport identity) 해시 재료가 바뀔 때, 카드 발급 요청 칸(`expectedCommit` 등)·금고 읽기 방식(`getMany`)·가림 글(`***`·`PARAMETER_UNVERIFIED`)이 바뀔 때, D-012 가 다시 바뀔 때

## 목차
- [개요](#개요) · [흐름](#흐름) · [카드 발급의 기대 commit (#434)](#카드-발급의-기대-commit-434) · [대상 목록과 금고 읽기 (#435)](#대상-목록과-금고-읽기-435)
- [저장소와 배포 순서 (ORB-475)](#저장소와-배포-순서-orb-475)
- [규칙 값 속 토큰 (ORB-412)](#규칙-값-속-토큰-orb-412) · [job 확인·지문·실패 원인](#job-확인지문실패-원인) · [고르는 기준](#고르는-기준)
- [모듈 경계](#모듈-경계-구-architecturemd) · [SSH 공급자](#ssh-공급자-구-observemd) · [금고·비밀](#금고비밀-구-secretsmd) · [API](#api-구-web-apimd) · [시험](#시험-구-testingmd) · [변경 시 주의사항](#변경-시-주의사항)

## 개요
- 스캔 경로: `src/deploy/*.ts`(12개, 1,578줄 - 줄이 길다. `types`·`store`·`credentials`·`parameter-secrets`·`card`·`operations`·`jenkins`·`job-config`·`failure`·`transport`·`service`·`index`), `src/web/api/deploy.ts`, `src/observe/deploy-tunnel.ts`, `src/core/hooks.ts`(`REQUIRED_ADMISSIONS.deploy`·`deployTunnelProvider`·`registerStartupRecovery`), `test/deploy/`(27개 - 시험 24·도우미 2(`helpers`·`ssh-helpers`)·`mutations.probe.ts` + `fixtures/` 4개), `test/web/` 에서 이름에 deploy 가 든 시험 5개(그 밖 `orb221-222-ui`·`orb233-ui` 등도 배포 화면을 본다), `docs/ORB-168-dev-guide.md`
- 화면: `ui/src/components/deploy.tsx`(대상 목록·카드 받기·진행)·`deploy-wizard.tsx`(연결 마법사, ORB-431), 글은 `ui/src/lib/deploy-text.ts`·`deploy-guide.ts`·`deploy-rules-help.ts`·`deploy-wizard.ts`
- 결정 근거: D-012(2026-11-08 변경 - Orbit 이 배포를 직접 한 번 보낸다, 사용자 승인)
- 한 줄: 사람이 **적용한** 배포 카드 하나 = Jenkins job POST 한 번. 응답이 사라지면 다시 보내지 않고 `unknown`(HOLD) → GET 조회로만 맞춘다
- 상태: `reserved → queued → running → succeeded | failed | aborted`, 그 밖 `unknown`(보냈는지 모름)·`held`. HTTP 200 도 "배포 완료"가 아니다 - 앱 검증(`appVerification`)은 따로
- 고지 문구 `DEPLOY_GAPS`(`src/deploy/types.ts`): config.xml 밖 스크립트·의존성 내용은 확인 못 함, Jenkins·클라우드 과금은 Orbit 원장 밖

## 흐름
```mermaid
graph LR
  draft[대상 초안<br/>createTarget] --> secret[금고 입력<br/>deploy/id/username·token]
  secret --> verify[대상 확인<br/>config.xml · ExtendedRead]
  verify --> head[지금 commit 보기<br/>GET targets/:id/head]
  head --> card[카드 발급<br/>requestCard · expectedCommit · commit/tree 고정]
  card --> apply[사람이 적용<br/>execute - 원장 확정 뒤 POST 1번]
  apply --> track[queue → build 추적<br/>trackBackground · SSE]
  apply -.응답 소실.-> unknown[unknown 잠금]
  unknown --> reconcile[GET 조정 reconcile]
  unknown --> release[owner 명시 해제 release-lock]
```
- 입장 검사: `REQUIRED_ADMISSIONS.deploy = ["estop"]`(`src/core/hooks.ts:70`, GUARD:deploy-required). 배포는 두뇌를 부르지 않아 예산 입장을 받지 않는다(ORB-235) - 배포 run(`refs.deploy` manual run)은 예산 원장·미정산에 넣지 않는다(`src/budget/ledger.ts:59` GUARD:deploy-budgeted, `src/budget/budget.ts:609` GUARD:deploy-budget)
- 대상 변경·금고 변경은 기존 카드를 낡게 한다(`cardStale`). 적용 직전 `finalGit` 으로 commit/tree 를 다시 본다
- 대상 확인(`verifyTarget` → `Jenkins.inspect` → `jobChecks`)은 조건 목록(`JobCheck` - 필수: 문자열 파라미터 2개, 권장: Git 이 `ORBIT_COMMIT` 사용·artifact 보관·`repository-access`)을 낸다. 필수가 빠지면 `RESERVED_PARAMETER_UNDECLARED` 의 `detail.checks` 에 **빠진 것 전부**, 권장은 확인 실패로 만들지 않고 XML 구조(Freestyle Branch Specifier·Archive 목록)로만 본다 - Pipeline 스크립트는 해석하지 않아 `unknown`(ORB-221). 화면 문장·Jenkins 준비 안내는 `ui/src/lib/deploy-guide.ts`
- 대상 이름은 같은 프로젝트 안에서 유일(공백·대소문자 무시, 꺼진 대상 포함 - 만들기·이름 바꾸기에서 `CONFLICT`). "끄기"는 `PATCH {archived:true|false}`(전체 owner, 진행 중·결과 모름 배포 잠금 그대로) - 꺼진 대상은 확인(`TARGET_ARCHIVED`)·카드를 받지 않고 지우지 않는다. 켜진 대상엔 `archived` 칸이 없다(옛 대상 정체 해시 보존, ORB-222)
- 기본 배포 대상은 프로젝트마다 하나, 표 `deploy_defaults`(대상 칸 아님 - 대상 해시 보존). `PUT /api/deploy/default` 전체 owner, 켜지고 확인된 대상만(`TARGET_NOT_READY`). 끄기·삭제 때 빠지고(감사 이유), 확인 필요면 응답 `defaultTargetId` 에서만 빠진다. 카드 받기 폼은 `pickTarget` - 기본 → 하나뿐이면 그것 → 그 밖엔 비움(ORB-233)
- 완전 삭제(`DELETE /api/deploy/targets/:id?version=`, 전체 owner)는 **한 번도 쓰이지 않은 대상만**(`targetUsed` - `deploy_intents`·`deployments` 에 이 대상 줄 0). 트랜잭션에서 확인 뒤 `deleting` 표시(판 올림·사용 끔) → 금고 `deploy/<id>/username·token` 지움(`serialTarget` 으로 같은 대상 금고 쓰기와 한 줄) → 줄 지움. 금고 실패면 "지우는 중"으로 남고 다시 지우기로 이어 간다 - 쓰인 대상은 `TARGET_USED`(끄기만, 이력 보존)

## 카드 발급의 기대 commit (#434)
카드 받기 요청은 사람이 화면에서 본 온전한 commit id 를 `expectedCommit` 으로 꼭 싣는다. 서버는 그 순간 배포 branch 의 commit 과 다르면 멈추고 **아무것도 쓰지 않는다**(카드·`deploy_intents`·감사·이벤트·대상 줄·버스 알림 0 - `test/deploy/orb434-expected-commit.test.ts` 의 `writes()` 자).
```ts
// src/deploy/card.ts:58 assertExpectedCommit - 없거나 모양이 틀리면 400, 다르면 409
if (typeof expected !== "string" || !COMMIT_ID.test(expected)) throw new OrbitError("BAD_INPUT", "배포할 commit 을 확인하지 못했어요. ...", { field: "expectedCommit" });
if (current !== expected) throw commitChanged(expected, current); // HOLD "COMMIT_CHANGED: ..." + detail {expectedCommit, currentCommit}
```
- 세 번 본다: Jenkins 에 묻기 전(`src/deploy/operations.ts:133` requestCard), git·기록을 읽은 뒤(`card.ts:133`·`:136`), 쓰기 트랜잭션 바로 앞(`card.ts:160`). 순서는 모양(BAD_INPUT) → `COMMIT_CHANGED` → `COMMIT_NOT_ON_REMOTE` - 본 것이 낡았다는 것이 먼저. branch 를 못 읽으면 `COMMIT_UNVERIFIED`
- 예전 지문 옮기기(ORB-297 `legacyPinMigration`, `operations.ts:43`)도 카드 쓰기 트랜잭션 맨 앞의 `beforeWrite`(`card.ts:162`)에서만 저장한다 - 멈출 때는 정말 0건
- 화면이 보여 줄 commit 은 `GET /api/deploy/targets/:id/head?root=&branch=&remote=`(`src/web/api/deploy.ts:109`, 쓰기 없음, 발급과 같은 `canApprove`) - 발급 때 고정할 바로 그 값(`gitSnapshot`, 원격 추적 branch 에 들어 있음까지)
- 화면(`ui/src/components/deploy.tsx:202`~`:218`): 일반 양식은 처음 읽은 commit 을 그 주소에 고정(pin)하고, 다시 읽은 값이 다르면 「그 사이 커밋이 바뀌었어요(앞 → 뒤)」로 제출을 끈다. 「새 커밋으로 다시 확인」을 눌러야 새 값을 보낸다. 대상·저장소·branch·원격을 바꾸면 고정을 비우고, 읽는 중·읽기 실패에는 카드 받기와 「이대로 다시 확인하고 카드 받기」를 끈다. 「이어서 배포」는 합친 commit 을 보내고, 409 면 같은 요청을 되풀이하지 않고 그 자리 발급을 끈 뒤 「배포 칸으로」를 준다(`commitChanged`, `deploy.tsx:327`). 글은 `COMMIT_CHANGED_TEXT`(`ui/src/lib/deploy-text.ts:6`). 자세한 화면 규칙은 ui.md "배포 화면"

## 저장소와 배포 순서 (ORB-475)

- 대상의 `repoRoot`는 이 프로젝트에 붙인 저장소의 루트 commit이고, `after`는 먼저 배포할 대상 ID다. 둘 다 선택이다. 값이 없으면 칸을 빼서 옛 대상의 해시를 유지한다. 저장할 때 새로 고른 저장소와 대상을 확인하고 자기 자신이나 고리를 거절한다. 앞 단계와 뒤에 이어진 가장 긴 줄을 합쳐 20단계를 넘으면 저장을 거절한다.
- `src/deploy/card.ts`의 `orderSteps` 하나로 카드 발급, head 읽기, 카드가 낡았는지 확인하는 길을 판정한다. 발급과 head는 `orderView`에서 비동기로, 적용·실행 직전의 `cardStale`은 `orderViewSync`에서 동기로 구동한다. 발급이 순서 때문에 막히면 카드를 쓰기 전에 409 HOLD와 `detail.order`를 돌려준다.
- `after` 줄 전체를 맨 앞부터 최대 20단계 확인한다. 앞 대상의 저장소가 같거나 비어 있으면 같은 저장소의 같은 commit이 그 대상에 `succeeded`여야 한다. 앞 대상의 저장소가 다르고 이 commit이 그 저장소의 앞 이슈에 기대면, 해당 저장소에서 가장 최근에 성공한 배포 commit 하나에 앞 이슈가 모두 실렸는지 본다. 앞 이슈의 위임 commit 기록이 100개를 넘으면 `ORDER_UNKNOWN`으로 멈춘다.
- 다른 저장소의 선행 배포 성공 근거는 기록된 위임 commit의 조상 관계나 같은 변경의 `patch-id`(작성자 시각이 같은 commit 끼리만 비교)로 확인한다. 옮길 수 있는 `orbit/<이슈>` branch 끝은 근거로 쓰지 않는다. 그래서 작성자 시각을 바꾼 rebase · amend 로 다시 만든 commit 은 배포가 성공해도 근거가 되지 않고 HOLD 로 남는다(더 막는 쪽, 알려진 한계).
- 성공 기록은 배포 때 저장한 Jenkins 주소·job과 연결 정체가 현재 대상과 같을 때만 쓴다. 쓰기 직전에도 이 정체를 확인한다. 이름·켜짐·순서 칸만 바꿔도 같은 연결의 성공 기록은 쓸 수 있다.
- 카드 발급의 마지막 쓰기 구간에서 기다리는 이슈, 앞 대상의 설정, 판정에 쓴 성공 배포 행을 다시 읽는다. 값이 바뀌었거나 읽지 못하면 `ORDER_UNKNOWN`으로 멈추고 카드와 intent를 쓰지 않는다. 이때 순서 확인용 Git 명령은 다시 부르지 않는다.
- `GET /api/deploy/targets/:id/head`는 `after`가 있거나 순서가 막혔을 때 `order`를 싣는다. 그 밖에는 `commit`과 `tree`만 돌려준다. `chain`은 단계마다 `targetId`·`name`·`state`(`succeeded`·`none`·`missing`·`unavailable`·`unknown`)를 담는다. `none`은 다른 저장소 단계에서 기대는 앞 이슈가 없어 통과했다는 뜻이다. `hold`는 처음 막힌 코드 또는 `null`이고, 해당할 때 `reason`·`holdTargetId`·`holdWorkId`가 붙는다. head는 읽기 전용이다.

| HOLD 코드 | 뜻 |
|-----------|----|
| `TARGET_REPO_MISMATCH` | 요청의 저장소가 대상에 정한 저장소와 다르다. |
| `ORDER_WAITING` | 이 commit에 실린 이슈가 아직 끝나지 않은 앞 이슈를 기다린다. |
| `ORDER_UNKNOWN` | Git 등에서 이슈와 commit의 연결이나 앞 대상의 배포를 확인하지 못했다. |
| `AFTER_TARGET_UNAVAILABLE` | 앞 대상이나 그 저장소를 쓸 수 없거나, 줄이 고리이거나 상한을 넘었다. |
| `AFTER_NOT_DEPLOYED` | 앞 대상에 같은 commit 또는 필요한 앞 이슈가 성공한 배포에 실리지 않았다. 앞 이슈에 위임 commit 기록이 없어도 이 코드로 멈춘다. |

- 전체 owner가 보내는 `PATCH /api/deploy/targets/:id`의 본문이 `version`과 순서 칸(`repoRoot`, `after`)뿐이면 Jenkins 확인(`configHash`)을 유지한다. `null`이나 빈 문자열로 해당 칸을 지운다. 진행 중이거나 결과를 모르는 배포로 설정이 잠겨 있으면 순서 변경도 막힌다. 순서가 바뀌면 대상 해시가 달라져 열린 카드는 `SETTINGS_CHANGED`로 낡는다.
- 순서는 위임 기록에 연결된 commit만 확인한다. Orbit 밖에서 만든 branch, squash, author 시각을 바꾼 rebase의 결과는 연결 근거가 사라지면 검사에 걸리지 않는다. 다른 저장소의 앞 이슈에 위임 기록이 없으면 배포를 확인할 수 없어 HOLD다. 배포 대상 순서는 화면에서 설정하고, 단계마다 사람이 카드를 적용한다.

## 대상 목록과 금고 읽기 (#435)
- 목록(`GET /api/deploy/targets`, `src/web/api/deploy.ts:16`)은 모든 대상의 금고 칸을 **금고 호출 한 번**에 읽는다(`targetSecretSnapshots`, `src/deploy/credentials.ts:116` → `app.vault.getMany`, `src/vault/index.ts:24`). Windows(DPAPI)는 PowerShell 한 번, 다른 OS 는 같은 길로 하나씩 읽고 항목 사이마다 멈춤을 본다. 측정: 대상 2개 4.9~5.6s → 1.2~1.6s
- 읽는 동안 대상 줄을 이름 순서로 모두 잡는다(`serialTargets`, `credentials.ts:25`) - 토큰 바꾸기가 사이에 끼어 옛 토큰이 가려지지 않은 채 나가지 않게. 대상 줄(JSON)은 금고를 읽은 **뒤에** 읽는다
- 요청한 쪽이 끊기면(`Ctx.clientGone`, `src/web/server.ts:344` - F5·60초 한도) 새 금고 읽기를 시작하지 않고 `UNAVAILABLE` 로 끝낸다. 잘린 목록은 돌려주지 않는다(#429 FIN5, `test/deploy/fin5-targets-gone.test.ts`). 화면 한도는 `DEPLOY_TARGETS_LIMIT_MS = 60_000`(`ui/src/hooks/use-api.ts:94`, 8초 뒤 「아직 읽고 있어요」 `DEPLOY_TARGETS_SLOW_MS`. 60초 근거는 그 주석의 "금고 한 번 15초 × 대상 2개 읽기 4번" - #435 전 하나씩 읽던 때 셈)
- 칸마다 값·없음(`null`)·**못 읽음(`undefined`)** 을 따로 둔다. 못 읽음을 없음으로 바꾸지 않는다 - `presence` 는 `true|false|null`(확인 불가)
- 쓰기 길(토큰 넣기·지우기·대상 고치기)은 `targetSecretSnapshot`(`credentials.ts:142`)으로 `get` 을 하나씩 부른다. 한 칸이라도 못 읽으면 금고가 30초 닫히고(`VAULT_FAIL_HOLD_MS`, `src/vault/index.ts:171`) 그 쓰기는 `holdVaultCheck()`(`credentials.ts:163`) HOLD 다. 칸 단위로 느슨한 것은 읽기만 하는 목록뿐
- 토큰을 못 읽은 대상은 어느 값이 토큰과 같은지 모르니 고정값·선택값을 **모두** `PARAMETER_UNVERIFIED`("(토큰을 확인하지 못해 가렸어요)", `src/deploy/parameter-secrets.ts:11`)로 가리고 `parametersHidden: "token-unverified"` 를 붙인다(`shownTarget`, `credentials.ts:304`). 고칠 때 이 글이 돌아오면 그 자리 옛 값을 그대로 둔다(금고가 돌아온 뒤에도, `restoreMaskedParameters`). 화면은 대상 줄·카드 받기 양식에 「토큰을 확인하지 못해 값을 가렸어요. 잠시 뒤 다시 열어 주세요.」를 보이고, 양식은 값 칸을 그리지 않고 제출을 끈다(`deploy.tsx:216`)
- 화면 전체가 배포 대상 주소마다 한 상태를 같이 쓴다(`useSharedApi`, `ui/src/hooks/use-api.ts:265`). 다시 읽기 신호는 `deployChange` - 목록을 바꿀 수 없는 주제만 든 알림 묶음은 건너뛰고 모르는 주제는 읽는다(`createQuietScope`, `ui/src/lib/store.ts:125`, #436)

## 규칙 값 속 토큰 (ORB-412)
- 고정값·선택값(`fixed`·`enum`)에는 Jenkins 토큰을 넣지 못한다(`assertPublicParameters`, `credentials.ts:175` - BAD_INPUT). 대상 만들기는 새 id 라 금고 없이 토큰 모양만 본다, 고치기는 지금 토큰의 모든 꼴과 대조(금고 못 읽으면 HOLD), 토큰 넣기는 새 토큰의 모든 꼴과 지금 규칙을 대조, 카드 발급은 다시 `SECRET_IN_CARD`(`card.ts:146`)
- 값을 모를 때의 토큰 모양은 v2 생성 토큰 꼴(`11` + 16진 32자)만 본다(`looksLikeJenkinsToken`, `parameter-secrets.ts:5`) - 옛 토큰과 MD5 체크섬은 같은 꼴이라 32자 체크섬은 통과. 아는 토큰은 32자 이상이면 포함 검사, 짧으면 같음 검사(`matchesJenkinsToken`). 사용자 이름이 지워지고 토큰만 남아도 Basic 꼴(`base64(?:token)`)을 찾는다(`containsBasicToken`)
- 화면·API 에는 토큰과 같은 값을 `***`(`PARAMETER_MASK`)로 가린다(`publicTarget`). 고칠 때 `***` 가 돌아오면 가렸던 자리만 옛 값으로 되돌린다 - 공개 값 `***` 은 그대로(ORB-412). 선택값 일부를 가렸으면 가린 줄을 그대로 두거나 모두 실제 값으로 다시 넣어야 한다
- 진행 중·결과 모름(`settingsLocked`) 대상에서 규칙과 겹친 토큰도 바꾸거나 지울 수 있다(GET 조정을 살리려고). 그 자리는 서버 전용 `retiredTokenSlots`(`types.ts`, `publicTarget` 이 지움)에 남겨 계속 가리고, 감사에는 "옛 토큰이 규칙에 남음" 만 적는다

## job 확인·지문·실패 원인
- 지문은 job **정의**만(맨 위 칸별 `configParts`, 빌드가 다시 쓰는 `actions` 는 뺌, `src/deploy/job-config.ts:16`). 바뀌면 바뀐 칸 이름과 함께 `STALE_JOB_CONFIG`(`sameJobConfig`, `operations.ts:34`, ORB-232). config.xml 을 못 읽으면(ExtendedRead 없음, 403) 파라미터 이름만 확인하고 `configUnread` 로 진행하며 카드 본문에 그 사실을 적는다(ORB-235, GUARD:orb235-unread·orb235-unread-card). 칸 정보 없는 옛 지문은 job 이 그대로면 첫 카드에서 새 지문으로 한 번 옮긴다(ORB-297)
- 마지막 확인 결과는 표 `deploy_verifications`(대상 칸 아님, 이유는 오류 코드만)에 남아 목록 `lastVerify` 로 보인다(ORB-273, `src/deploy/store.ts:32`)
- 연결 마법사(ORB-431)는 `POST /verify {version, preview:true}` 로 저장 없이 단계 결과(`verification.steps` - reach·auth·job·parameters)·job 파라미터 정의·`configHash` 를 받고, 보낼 값을 저장한 뒤 `{version, expectedConfigHash}` 로 같은 job 설정인지 확인하며 켠다(다르면 `STALE_JOB_CONFIG`). preview 는 `deploy_verifications` 에 남기지 않는다. 비밀 같은 이름의 Jenkins 파라미터는 값을 보이지 않는다(`SECRET_PARAMETER`, `job-config.ts:131`)
- 실패한 빌드는 `consoleText` 를 읽어 원인 종류만 남긴다 - 256KB 를 넘거나 200 이 아니면 분류하지 않고 버린다(`src/deploy/jenkins.ts:51`, `failureKind` - `repository-access`·`build-script`·`unknown`, `src/deploy/failure.ts:13`, ORB-356). 콘솔 원문은 저장하지 않고 지시·승인으로 쓰지 않는다. 읽을 때도 `failure.kind` 는 세 값 밖이면 `unknown` 으로 좁힌다(`classificationOnly`, `src/deploy/store.ts:196`). Jenkins 빌드 주소(`jenkinsBuildUrl`)는 https 대상만 남긴다 - ssh 터널의 loopback 주소는 남기지 않는다(`jenkins.ts:190`). 저장소 키 설정 길은 github.com·gitlab.com 만(`deployKeySettings`). 카드 근거에는 같은 tree 의 검사·리뷰·적용 결정을 읽기 전용으로 붙인다(`readDeployEvidence`, `card.ts:139` - 효력 없음)

## 고르는 기준
- 결과 모름(`unknown`)일 때: 같은 job 정체면 → GET 조정(`reconcile`, 프로젝트 `canApprove`, 자격만 바뀐 같은 서버도 가능) / 운반 정체가 바뀌었거나 조회할 수 없으면 → 전체 owner 의 명시 해제(`release-lock`, Jenkins I/O 없음)
- 대상을 치울 때: 한 번도 안 쓴 대상이면 → 완전 삭제(`DELETE`) / 카드·배포 기록이 있으면 → 끄기(`archived`, 이력 보존)
- commit 막힘: 발급 때 사람이 본 것과 다르면 → `COMMIT_CHANGED`(카드 안 생김, commit 다시 읽고 받기) / 발급 뒤 적용 때 branch 가 움직였으면 → `STALE_COMMIT`(카드 낡음, 새 카드) / 원격 추적 branch 에 없으면 → `COMMIT_NOT_ON_REMOTE`(push 또는 `git fetch`)
- 금고 읽기: 읽기만 하는 목록이면 → `targetSecretSnapshots`(한 번에, 칸 단위 확인 불가는 가림으로) / 쓰기 길이면 → `targetSecretSnapshot`(하나씩, 못 읽으면 HOLD)
- 가림 글: 토큰과 같은 값이면 → `***` / 토큰을 못 읽었으면 → `PARAMETER_UNVERIFIED`(전부). 둘을 섞지 않는다 - `***` 은 공개 값일 수도 있다

## 모듈 경계 (구 architecture.md)
src/deploy/는 대상·금고 ref·카드·원자적 소비·표준 Jenkins REST를 담당한다. 기능 모듈 간 import 대신 core/hooks의 deploy admission(estop 만 - ORB-235 로 budget 을 뺐다)과 deployTunnelProvider를 사용한다(카드에 예산 판을 묶던 deployBudgetRevision 은 ORB-235 로 사라졌고, 옛 카드의 `DeployIntent.budgetRevision` 칸만 남아 묶지 않는다). budget은 배포 run(refs.deploy manual run)을 원장·미정산에 넣지 않고, ORB-235 이전 옛 배포 원장 줄은 덧붙인 고침으로 "쓴 것 없음"이 된다(`src/budget/ledger.ts:171` GUARD:orb235-old-deploy-rows). observe/deploy-tunnel은 SSH 원천과 자격을 공급하고 runner/owned-process가 argv 프로세스를 소유한다. core의 startup recovery 등록(`src/deploy/service.ts`)은 daemon 자리 잠금 뒤 일반 run 회수보다 먼저 호출하며 POST를 재생하지 않는다. 웹 등록은 web/routes.ts, 복구 등록은 daemon/index.ts, doctor는 공개 대상/ref 상태만 읽는다.

deployTunnelProvider의 identity는 SSH peer/실행 경로·고정 호스트 키/지문만 해시하고 자격은 제외한다. snapshot은 카드 신선도와 터널 준비를 위해 자격 판도 포함한다. deploy는 identity와 원격 loopback 포트(HTTPS는 origin)를 대상 확인·카드·소비 기록에 고정한다(`transportIdentity`, `src/deploy/store.ts:120`). 연결 전과 각 인증 요청 직전에 현재 정체를 비교하고, 달라지면 TRANSPORT_IDENTITY_CHANGED/HOLD·unknown 잠금 유지다. 자격만 교체한 같은 서버의 GET 조정은 가능하다.

## SSH 공급자 (구 observe.md)
observe/deploy-tunnel.ts는 core/hooks에 같은 프로젝트의 등록 SSH 원천 조회/일회용 터널을 등록한다. 기존 로그 읽기·행동 카드와 별개이며 AWS 관측 권한을 배포 권한으로 쓰지 않는다. 명시적 host/port/user·고정 host key·현재 자격만 사용하고 alias/포워딩 금지는 HOLD다. -N/-L·전용 known_hosts·ExitOnForwardFailure를 고정하며(`sshTunnelArgs`, `src/observe/deploy-tunnel.ts:31`) 읽기의 ClearAllForwardings=yes는 사용하지 않는다. Jenkins 토큰은 이 공급자가 읽지 않는다. SSH 자격은 기존 금고/ASKPASS 경계만 사용하고 이번 터널 종료와 개인 파일 정리를 확인한다.

hooks identity는 sourceId·프로젝트·SSH 실행 경로·host/port/user·확인한 host key/지문을 해시하며(`tunnelIdentity`, `deploy-tunnel.ts:25`) SSH auth/금고 판·로그 설정은 제외한다. 기존 snapshot은 자격 판도 포함해 준비 중 변경을 감지한다. confirmHost로 새 키를 승인해도 이미 소비한 배포의 identity는 그대로다. deploy는 매 인증 요청 전에 이를 비교하므로 바뀐 원천으로 Jenkins Basic을 보내지 않는다.

## 금고·비밀 (구 secrets.md)
deploy/<targetId>/username·token은 app.vault.set/get/getMany/delete로만 저장·조회한다. 금고 구현(vault/index.ts)에는 #435 로 여러 칸 읽기 `getMany` 를 더했다(칸마다 값·없음·못 읽음, 줄 수·순번·모양이 어긋나면 통째 실패 - fail-closed). 읽은 값은 그 요청 결과에만 담고 다음 호출까지 붙잡지 않는다. 금고 전용 OS 도구 stdin/stdout은 D-003의 기존 한정 예외이며, 이를 두뇌·검사·리뷰·SSH/ASKPASS·터널·정리 자식으로 넓히지 않는다. Jenkins Basic은 Orbit의 HTTP 헤더에서만 만들고 URL/query/쿠키/crumb fallback은 없다. 공개 오류는 고정 코드이며 request/response/Error 객체를 직렬화하지 않는다. 시험은 금고 도구/모의 Authorization 양성 대조와 DB/WAL/SHM·감사·카드·run·SSE·다른 자식의 원문/Basic 0을 구별한다.

배포 카드 저장 전에는 문자열 값만 검사한다(JSON 키 제외). 토큰 원문·base64(token)·username:token·base64(username:token)와 각 URL 표현을 차단/가림 목록에 둔다(`credentialForms`, `credentials.ts:74`). 공개 사용자 이름 자체는 카드 차단 목록에서 빼되 로그 가림에는 남긴다. root 같은 이름이나 토큰과 같은 JSON 키만으로 정상 발급을 막지 않는다. 규칙 값 속 토큰은 위 [ORB-412](#규칙-값-속-토큰-orb-412).

운반 정체 해시는 HTTPS origin 또는 SSH peer·고정 키/지문·원격 loopback 포트에 묶고 Jenkins username/token·SSH auth/금고 판을 넣지 않는다. 모든 인증 GET/POST는 현재 정체와 고정 값을 보내기 직전에 비교한다. 관측에서 새 키를 확인했어도 기존 배포의 고정 값이 바뀌지 않으며, 불일치는 인증 요청 없이 TRANSPORT_IDENTITY_CHANGED/HOLD로 남긴다.

## API (구 web-api.md)
web/api/deploy.ts에 15개 route가 있다: targets GET/POST, targets/:id PATCH/DELETE, default PUT, /verify POST, /secret PUT/DELETE, /cards POST, /head GET(#434), deployments GET, deployments/:id GET, cards/:id/apply POST, deployments/:id/reconcile POST, deployments/:id/release-lock POST. 대상/금고/verify·기본 대상·완전 삭제·명시적 잠금 해제는 전체 owner, 발급/head/적용/GET 조정은 해당 프로젝트 canApprove다. 목록은 해당 프로젝트 구성원 또는 전체 owner만 읽는다. 새 요청의 actor/project는 저장된 카드와 세션에서 정한다.

요청 칸: cards 는 root·branch·remote·parameters·reason·evidence·**expectedCommit(필수)** 만 받는다(모르는 칸은 400). verify 는 version·preview·expectedConfigHash(`sha256:` 64자), secret PUT 은 field·value·version(선택 - 주면 판을 대조하고 새 판을 돌려줌). 목록 응답 줄에는 `settingsLocked`·`openCards`·`used`·`transportIdentityChanged`·`lastVerify`·`secrets`(있음/없음/null)·`credentialRefs`(이름만)·`parametersHidden` 이 붙는다.

진행/불명 배포가 있으면 대상의 settingsLocked가 true이며 설정 저장은 TARGET_SETTINGS_LOCKED로 거절한다. 자격 교체는 가능하고, 조정은 소비 때의 인증 판과 무관한 jobIdentity를 확인한 뒤 현재 금고 자격으로 GET한다. release-lock은 acknowledgeUnknown=true·seenUpdatedAt·살아 있는 웹 세션을 요구하고 Jenkins I/O 없이 unknown 이력과 lockReleased(by/at), 감사만 남긴다. 해제 뒤 늦은 기록도 성공으로 바꾸거나 잠금을 되살리지 않는다.

대상 목록의 transportIdentityChanged는 운반 정체 변경/검증 불가를 나타낸다. HTTPS origin 또는 SSH peer·확인한 키/지문·원격 loopback 포트가 고정 값과 다르면 연결 전·각 인증 요청 직전에 TRANSPORT_IDENTITY_CHANGED/HOLD(한국어 안내)로 거절한다. 카드 발급/대상 확인도 같은 잠금을 우회하지 못한다. unknown은 owner의 명시적 확인 해제로만 풀고, 이후 연결 설정 저장→대상 확인→새 카드 순서로 새 운반을 고정한다. Jenkins username/token·SSH auth 교체는 운반 정체에서 제외한다.

적용 body는 version·seenViewHash만 받는다. Ctx.assertSessionLive가 실제 Sessions를 비동기 준비 뒤 다시 검사한다. 일반 approvals apply는 승인 기록만 적용하고 전송하지 않는다. 전용 적용은 원장을 확정한 뒤 한 번 전송하며 HTTP 200 응답의 상태도 배포 완료를 뜻하지 않는다. 진행은 trackBackground/SSE로 추적한다. 대상 변경/금고 변경은 기존 카드를 낡게 한다. 초안→금고 입력→대상 확인(config.xml/ExtendedRead) 순서다.

- 화면(`ui/src/components/deploy.tsx`·`deploy-wizard.tsx`)은 [ui/.claude/docs/reference/ui.md](../../../ui/.claude/docs/reference/ui.md) "배포 화면"

## 시험 (구 testing.md)
test/deploy/admission.test.ts는 예산이 없거나 다 써도 배포가 막히지 않고 ESTOP 은 human/auto 모두 막으며, 배포 run 은 원장·미정산·실행 횟수에 들지 않고 ORB-235 이전 옛 배포 원장 줄이 고쳐지는 것을 검사한다. core.test.ts는 실제 loopback 모의 Jenkins의 POST 수·queue/build·SHA·응답 소실을 검사한다. persistence.test.ts는 파일 DB와 별도 프로세스의 소비 전송 경계 사망·재시작·DB/WAL/SHM 비밀 0을 검사한다. transport/tunnel은 TLS 거절·SSH 고정 옵션/자식 경계·listener/수명 종료를 검사한다. test/web/deploy.test.ts는 별도 시험 CA로 실제 HTTPS와 실제 세션 서버를 연결한다. 모의 서버/사망 실행기는 test/deploy/fixtures에만 있다(`crash`·`owned-parent`·`preview`·`web-flow`).

이슈별 시험: `orb221-222`(job 조건·끄기·삭제), `orb233-default-target`, `orb235-unlimit`(예산 없이 배포·지문 정의만·ExtendedRead 없음), `orb297-legacy-pin`, `orb356-evidence`·`orb356-failure`, `orb412-target-secrets`(규칙 속 토큰), `orb431-connect-steps`(마법사 단계·preview), `orb434-expected-commit`(쓰기 0건 자 `writes()`), `orb435-list-batch`(가짜 금고로 금고 호출 수 1 세기)·`orb435-review-fix`(끊김·쓰기 HOLD·전부 가림), `fin5-targets-gone`(끊긴 요청은 남은 금고를 안 읽음). 화면 쪽은 `test/web/bm-da-deploy.test.ts`(카드 받기 양식·pin·409 다음 길)·`fu2c-deploy-signal.test.ts`(deployChange)·`orb223-deploy-text.test.ts`·`deploy-r2.test.ts`. 금고 `getMany` 는 `test/vault/orb435-get-many.test.ts`.

변이 실행기는 test/deploy/mutations.probe.ts다. 기본 npm test의 test/**/*.test.ts에 포함되지 않는 이름을 유지한다. 실행 명령은 아래이며, 다른 시험·npm test·게이트·빌드와 겹치지 않게 단독 실행한다.
```bash
npx tsx --test --test-reporter=tap test/deploy/mutations.probe.ts
```
제품 원본 바이트를 메모리에 보관하고 한 의미 변이씩 적용해 해당 시험의 not ok/ERR_ASSERTION·실패 종료 코드 1을 요구한 뒤 finally에서 바이트/hash를 복원한다. 강제 중단은 피하고, 중단됐다면 소스 복원 여부부터 확인한다. 타입/문법/import/실행기 오류·timeout은 RED 증거가 아니다. package-boundary는 기본 시험에서 이 실행기가 제외되는 파일명도 검사한다. 실제 tarball/source 결속은 오케스트레이터의 패키징 증거가 필요하다. #412·#434·#435 의 새 길(`card.ts` 기대 commit·`credentials.ts` 가림·`getMany`)에는 아직 변이 프로브가 없다 - 이슈별 시험만 지킨다.

review-r1.test.ts는 POST 접수 뒤 조회 실패의 unknown 잠금, queue 만료 시 build 탐색과 정상 대기의 구별, GET 조정, 토큰 원문·base64·URL 표현의 카드 저장 차단, 공개 사용자 이름과 JSON 필드명 오탐을 검사한다. review-r2.test.ts는 자격 교체 뒤 같은 job GET, 과거 원장의 검증된 job 정체 보강, 정상 대기·취소·가상 시계 상한을 확인한다. test/web/deploy-r2.test.ts는 진행 대상 설정 거절·owner의 명시적 unknown 확인 해제·감사·웹 신뢰·늦은 조회에도 이력 보존을 확인한다.

review-r3.test.ts는 실제 confirmHost로 호스트 키를 교체한 뒤 조정/카드/대상 확인/최초 POST의 연결·인증 0, HTTPS origin 변경 잠금, 같은 서버의 자격 교체 조정, 준비 중·마지막 콜백·queue/build 사이의 정체 변경을 검사한다. SSH 공급자의 open만 모의 터널로 대체하고 제품 HTTP 클라이언트와 실제 loopback 모의 Jenkins를 연결한다. 5개 R3 의미 변이를 더해 총 42개 프로브(변이 41개 + 프로브 찾기 1개)를 단독 실행하며 자식별 상한은 300초(HTTPS 웹 시험 내부 자식 180초)다. 중첩 timeout은 RED가 아니며 비교 제거는 실제 연결/인증 수 단언을 빨갛게 해야 한다.

## 변경 시 주의사항
- NEVER 적용되지 않은·낡은 배포 카드로, 또는 같은 카드로 두 번 보내지 않는다 - 소비는 원자적, 시작 복구도 POST 를 재생하지 않는다
- NEVER 응답이 사라진 POST 를 다시 보내지 않는다 - `unknown` 잠금 뒤 GET 조정(`reconcile`) 또는 owner 의 명시 해제(`releaseUnknown`)만
- NEVER `expectedCommit` 이 없거나 다를 때 서버가 지금 commit 으로 채워 발급하지 않는다 - 400/409 HOLD 이고 쓰기 0건. 화면도 다시 읽은 commit 을 말없이 갈아 끼우지 않는다(#434)
- NEVER 금고를 못 읽은 칸을 "없음"으로 다루지 않는다 - 목록은 확인 불가·전부 가림(`PARAMETER_UNVERIFIED`), 쓰기 길은 HOLD(#435)
- NEVER 고정값·선택값에 Jenkins 토큰을 두거나, 가렸던 자리에 돌아온 가림 글(`***`·`PARAMETER_UNVERIFIED`)을 실제 값으로 저장·전송하지 않는다 - 원래 공개 값 `***` 은 예외(ORB-412·#435)
- NEVER Jenkins 토큰을 금고 ref 밖(DB·감사·카드·run·SSE·URL·query·쿠키·다른 자식)에 두거나 인증 머리 밖으로 내지 않는다
- NEVER 운반 정체가 바뀌었거나 확인할 수 없는데 인증 요청을 보내지 않는다 - `TRANSPORT_IDENTITY_CHANGED`/HOLD
- NEVER AWS·관측 읽기 권한을 배포 권한으로 쓰지 않는다 · 배포 모듈에서 관측·예산 모듈을 직접 import 하지 않는다(`core/hooks.ts` 공급자만)
- NEVER 배포 입장에 예산을 다시 넣거나 배포 run 을 예산 원장에 넣지 않는다 - 배포는 두뇌를 부르지 않는다(ORB-235). ESTOP 은 그대로 막는다
- NEVER `mutations.probe.ts` 를 `*.test.ts` 로 이름 바꾸거나 다른 시험·게이트와 겹쳐 돌리지 않는다
- 관련: [secrets.md](secrets.md) 금고 일반 · [observe.md](observe.md) SSH 원천 · [web-api.md](web-api.md) 권한 표 · [testing.md](testing.md)
