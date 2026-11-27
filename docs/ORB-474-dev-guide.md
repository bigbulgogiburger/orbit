# MSA M2 순서 · 서비스 지도 개발 가이드 (#474 #475 #476, 에픽 #468)

기획: `docs/planning/msa-v1.md` M2 항목 6·7·8. M1(#469~#473, PR #485, `docs/ORB-469-dev-guide.md`)이 만든 `work_items.repo_root` · `project_repos.base_branch` · `work_deps` · `waitingOn()` · 하위 이슈 · 약속 메모를 그대로 쓴다.
확정 결정(2026-11-27, 뒤집지 않음): Q1 프로젝트 하나 + 저장소 여럿 · Q2 순서는 강제 HOLD(경고만 아님) · Q3 저장소 안 `.orbit/service.json` + 화면 표(없으면 빈칸) · Q4 `after` 는 같은 저장소면 같은 commit 이 앞 대상에 succeeded, 다른 저장소면 앞 이슈 묶음 배포 완료, 환경 표지는 범위 밖 · Q5 배포 단계는 고정이 아니다(대상 0개 · 1개 · dev→qa→stage→live 모두, 대상마다 after 하나, 뒤 대상 카드는 줄의 조상 대상 전부를 확인) · Q6 완전 배선(서버 판정 · API · 화면 · CLI 출력 · 문서가 끝에서 끝으로 이어짐, 반쪽 금지)과 편의(설정 안 하면 지금과 같음, HOLD 는 이유 + 다음에 누를 것, 넣을 칸 최소) · Q7 저장소별 담당 에이전트 칸을 새로 둔다(안 고르면 지금과 같음, 사고 이슈 배정 순서: 소스에 직접 정한 담당 → 그 저장소 담당 → 지금 규칙).

## 요구

| id | 요구(검증 가능한 문장) | 근거 |
|----|------|------|
| R1 | 머지 게이트는 후보가 닫는 이슈의 앞 이슈들이 done 인지 확인한다. 하나라도 done 이 아니면 HOLD 하고 이유를 남긴다. | ORB-474 할 일 · Q2 |
| R2 | 앞 이슈가 열린 상태(done 아님)에서 후보를 머지하려 하면 결과는 HOLD 다. | ORB-474 인수조건 |
| R3 | 순서 위반은 경고만 내지 않고 머지와 배포 모두를 막는다(강제). | ORB-474 · Q2 |
| R4 | 배포 대상에 repoRoot(그 대상의 저장소)를 붙이고, 배포 카드는 그 저장소 commit 만 받는다. 다른 저장소 commit 은 거절한다. | ORB-475 할 일 · msa-v1 M2-7 |
| R5 | 배포 대상에 after(먼저 배포할 대상)를 둘 수 있다. | ORB-475 할 일 · Q4 |
| R6 | 화면에서 다른 저장소(예: 화면 저장소) commit 을 결제 job 에 고를 수 없다. | ORB-475 인수조건 |
| R7 | 앞 대상(결제)이 이 묶음을 아직 배포하지 않았으면 뒤 대상(주문) 배포 카드는 HOLD 다. | ORB-475 인수조건 |
| R8 | after 가 같은 저장소 대상이면, 같은 commit 이 앞 대상(예: QA)에 succeeded 여야 뒤 대상(운영) 카드 발급·적용이 풀린다. 아니면 HOLD. | ORB-475 범위 추가 · Q4 |
| R9 | after 가 다른 저장소 대상이면, 앞 대상에 같은 묶음(앞 이슈의 commit) 배포가 끝나야 한다. 아니면 HOLD. | ORB-475 범위 추가 · Q4 |
| R10 | QA 와 운영을 별도 배포 대상으로 나눠 둘 수 있고, 운영의 after 를 QA 로 두면 QA 에서 succeeded 된 commit 만 운영에 올라간다. 환경 이름·라벨·색은 범위 밖. | 사용자 질문 · ORB-475 · Q4 |
| R11 | 저장소 안 `.orbit/service.json` `{ name, provides, consumes, deployTarget? }` 을 읽는다. 파일이 없어도 동작한다. | ORB-476 할 일 · msa-v1 M2-8 |
| R12 | 프로젝트 화면에 저장소별 서비스 표를 보여 준다. service.json 이 없는 저장소는 빈칸. | ORB-476 할 일 · Q3 |
| R13 | 모니터링 소스에 '서비스(저장소)' 칸을 두고, 서비스를 고른 소스에서 생긴 사고 이슈에는 그 저장소가 붙는다. | ORB-476 할 일 · 인수조건 |
| R14 | 프로젝트 저장소마다 담당 에이전트를 둘 수 있고(선택), 저장소가 붙은 사고 이슈는 소스에 직접 정한 담당이 없으면 그 저장소 담당에게 간다. 저장소 담당이 없거나 일할 수 없는 상태면 지금 규칙(리드 직속)으로 간다. | ORB-476 할 일 · msa-v1 M2-8 · Q7 |
| R21 | 이미 만들어 둔 모니터링 소스(종류 · 설정 상태와 상관없이)의 서비스(저장소)를 화면에서 바꾸고 비울 수 있다. | Q6 · 반증 2 |
| R23 | 모니터링 화면이 보여 주는 소스 담당(목록의 배정 표시 · 진단의 담당)은 실제 사고 이슈 배정과 같은 규칙 · 같은 결과다. | Q7 · 반증 2-1 |
| R24 | 서비스를 고른 소스에서 이미 있던 사고가 다시 나면, 그 사고 이슈의 저장소 칸이 비어 있고 아직 열려 있을 때 저장소가 붙는다(이미 정해진 저장소 · 담당은 바꾸지 않는다). | ORB-476 인수조건 · 반증 2-4 |
| R25 | 순서 확인 때문에 처음 배포하는 대상 · commit 이 많이 쌓인 대상이 풀 수 없는 HOLD 에 빠지지 않는다. | Q5 · Q6 · 반증 2-3 |
| R22 | 후보 commit 이 rebase · cherry-pick 되어 commit id 가 바뀌어도 순서 검사가 그 이슈를 찾는다(후보 branch 이름 · 같은 변경 내용). 확인할 commit 이 상한을 넘으면 모름(HOLD)이다. | ORB-474 지킬 것 · 반증 4 |
| R15 | 서비스 지도 파일은 저장소의 확정 tree(git 객체)에서 읽고 작업 사본 파일을 믿지 않는다. | ORB-476 지킬 것 · 계약 v0 |
| R17 | 배포 단계 줄은 모양이 자유다. 배포 대상이 0개인 프로젝트 · after 없는 대상은 지금과 똑같이 동작한다(새로 묻거나 막는 것 없음). 줄이 길면(dev → qa → stage → live) 뒤 대상 카드는 바로 앞 대상만이 아니라 **줄의 조상 대상 전부**에서 조건이 맞아야 풀린다. 한 대상의 after 는 하나, 한 대상을 after 로 두는 대상은 여럿일 수 있다. | Q5 |
| R18 | 머지 판정이 순서로 HOLD 일 때 화면에 기다리는 앞 이슈의 제목과 그 이슈로 가는 링크가 보이고, CLI 판정 출력에도 같은 이유가 나온다. | Q6 |
| R19 | 배포 화면에서 대상의 단계 줄과 지금 commit 이 각 앞 대상에 성공했는지가 보이고, 순서로 HOLD 면 먼저 배포할 대상 이름과 그 대상의 카드 받기로 가는 버튼이 있다. | Q6 |
| R20 | 프로젝트 화면 서비스 표가 비어 있으면 `.orbit/service.json` 예시와 넣는 법을 보여 주고, deployTarget 이름이 같은 프로젝트 배포 대상 이름과 같으면 그 대상으로 이어 준다(다르면 글자 그대로). | Q6 |
| R16 | M1 이 만든 repo_root · base_branch · work_deps · 하위 이슈 · 약속 메모를 재사용하고 다시 만들지 않는다. | ORB-474 본문 · M1 |

## 범위 밖
- 배포 대상의 환경 표지(QA·운영 라벨·색) - Q4 에서 범위 밖으로 확정.
- 서버 쪽 서비스 카탈로그 - 서비스 지도는 저장소 안 파일 하나(msa-v1 A6).
- M1 의 저장소 칸 · 의존 표 · 하위 이슈 · 약속 메모 다시 만들기.
- 앞 대상 배포 뒤 뒤 대상을 자동으로 이어 보내기(D-012: 적용된 웹 카드 한 장에 Jenkins 한 번, 자동 배포 없음). 순서는 HOLD 로만 강제한다.
- 자동 머지 허용·금지 정책 변경, 계약 게이트(OpenAPI diff, msa-v1 A7 2단계).
- Orbit 밖에서 손으로 여러 commit 을 뭉개고(squash) 내용까지 고친 변경을 이슈와 잇는 것 - 이을 근거가 없어 순서 검사 없이 지금처럼 판정된다(남는 한계, 승인 요약에 올림).

## 설계

### 사용자 질문에 대한 답 (QA · live 를 나눠 배포할 수 있나)
지금도 된다. 배포 대상은 프로젝트마다 여러 개 만들 수 있고(이름만 프로젝트 안에서 유일), 대상마다 Jenkins 주소 · job · 금고 자격(`deploy/<targetId>/…`) · 진행 중 배포 잠금이 따로다. 그래서 "QA" 대상과 "운영" 대상을 각각 만들어 다른 job(또는 같은 job 에 고정 파라미터만 다르게)으로 보낼 수 있다. 지금 없는 것은 둘 사이의 순서다. 이번 #475 의 `after` 로 운영 대상의 after 를 QA 대상으로 두면, QA 에 succeeded 된 그 commit 만 운영 카드가 발급·적용된다(QA → 운영 승격). QA·운영 라벨·색은 이번 범위가 아니다.

### 모듈 경계
- merge · deploy · observe 는 서로 import 하지 않는다(지금처럼). 셋 다 이미 `src/org/*` 를 직접 import 하므로 이슈 상태 · 의존은 hooks 없이 org 에서 읽는다(`gate.ts` → `org/projects.ts`, `card.ts` → `org/projects.ts`, `group.ts` → `org/work.ts` 선례).
- 머지·배포가 함께 쓰는 "후보 commit → 이슈" 연결은 새 공용 파일 `src/org/order.ts` 하나에 둔다(Phase 0).

### Phase 0 공용 계약 - `src/org/order.ts` (새 파일)
후보와 이슈를 잇는 유일한 근거는 위임 run 기록이다: `runs.kind = 'delegate'` · `work_item_id` · `refs.repoRoot` · `refs.commit`(`delegate.ts` 가 후보 브랜치 `orbit/<workId>` 에 만든 commit). 브랜치 이름 · 커밋 본문 `Refs` 는 쓰지 않는다(사람이 고칠 수 있고 호스트 독립이 약하다).
```ts
export type IssueCommits = { workId: string; title: string; status: WorkStatus; commits: string[] };     // commits: 그 저장소에서 위임 run 이 만든 후보 commit(중복 없이, 전부 - 보강 3)
export type OrderWait = IssueCommits & { waiting: { id: string; title: string; status: WorkStatus }[] }; // waiting = M1 waitingOn(app, w)
export function repoIssues(app: App, projectId: string, repoRoot: string): IssueCommits[];             // 이 저장소에 후보 commit 이 있는 이슈 전부
export function orderWaits(app: App, projectId: string, repoRoot: string): OrderWait[];               // 그중 waitingOn 이 비지 않은 이슈만
export function waitText(waiting: readonly { title: string }[]): string;                              // "먼저 끝나야 할 이슈가 있어요: <제목> 외 N개" (delegate.ts:96 와 같은 글)
export async function carried<T extends { commits: string[] }>(top: string, items: readonly T[], head: string, since: string | null): Promise<T[] | null>;
// head 가 가져오는 이슈: commits 중 하나라도 head 의 조상이고(같음 포함) since 의 조상은 아닌 것. git 확인이 하나라도 실패하면 null(모름).
export function carriedSync<T extends { commits: string[] }>(top: string, items: readonly T[], head: string, since: string | null): T[] | null; // 같은 판정의 동기판(gate.ts isClean/isCleanSync 패턴)
export function isAncestorSync(top: string, a: string, b: string): boolean | null;                       // 다른 저장소 after 판정용. 실패면 null
```
- 동기판이 있는 까닭: 배포 `cardStale` 과 승인 kind 의 `apply` 콜백이 동기다. `issueCard`(async)는 `carried`, `cardStale`(sync)은 `carriedSync` · `isAncestorSync` 를 쓴다.
- git 비용: items 가 비면 git 을 한 번도 부르지 않는다. 먼저 DB 로 거르고(기다리는 이슈 · after 가 있는 대상만) 그 뒤에만 조상 판정을 한다. 의존 없는 프로젝트 · after 없는 대상은 git 호출이 지금과 같다(`cardStale` 은 목록 읽기에서도 돈다 - orb433 · orb435 읽기 시험).
- "끝남" = status `done` 만(M1 `waitingOn` 그대로, 취소·모름은 통과 아님).
- `carried` 는 조상 판정(`git merge-base --is-ancestor`)이다. 같음만 보면 후보 위에 사람이 commit 하나만 얹어도 빠져나간다 - 그래서 조상으로 본다.
- `src/org/order.ts` 는 `runner/git.ts` 의 `tryGitAsync` 를 쓴다(`org/projects.ts` 가 이미 runner 를 import 하는 선례).
- 화면 타입은 Phase 0 에 없다: 화면 `DeployTarget` 은 서버 `src/deploy/types.ts` 의 `Target` 을 그대로 가져오므로 레인 orb-475 가 서버 칸만 더하면 되고, 모니터링 소스 화면 타입은 `ui/src/pages/observe.tsx` 안에 있어 레인 orb-476 이 고친다.

### #474 머지 순서 - `src/merge/gate.ts`, `src/web/offload.ts`, `ui/src/lib/merge-gate.ts`
- `GateRequest` 에 `orderWaits?: Readonly<Record<string, readonly OrderWait[]>>`(저장소 루트 커밋 → 기다리는 이슈)를 더한다. `projectRepos` 와 같은 방식: **서버가 DB 에서 읽어 넣고 요청 본문에서 받지 않는다.** `mergeGateOff`(offload.ts)가 일꾼에 보내기 전에 `orderWaits(app, projectId, root)` 로 채운다. 일꾼 밖(`merge.ts` 의 `judgeGate`, CLI `mergeGate`)에서는 안 주면 `judgeGate` 가 그 자리에서 읽는다 - 쓰기 길(병합)은 늘 새로 읽는다.
- offload 는 판정 전이라 어느 저장소인지 모르므로 프로젝트 저장소 전부의 orderWaits 를 `{ [root]: OrderWait[] }` 로 넘기고, judgeGate 는 `readRange` 가 고른 저장소의 루트 커밋(`ctx.repo.rootCommit`) 것만 쓴다(일꾼에 DB 를 열지 않는다). 그 root 키가 없으면 빈 목록이 아니라 모름으로 본다.
- `judgeGate` 안, 합친 결과 tree 계산 뒤 · `gateHash` 계산 전에: `carried(ctx.top, waits, ctx.headCommit, targetTip)` 가
  - 비지 않으면 blocker `{ code: "ORDER_WAITING", message: waitText(첫 이슈의 waiting) }` 한 줄. 이 push 는 한 줄로 쓰고 줄 끝에 `// GUARD:orb474-order` 표지를 단다.
  - null(git 확인 실패)이면 blocker `{ code: "ORDER_UNKNOWN", message: "먼저 끝나야 할 이슈가 있는지 확인하지 못했어요 - 다시 판정해 주세요" }`(모름은 통과 아님).
  - 빈 배열이면 아무것도 더하지 않는다.
- verdict 는 지금 식(`blockers.length === 0` 일 때만 PASS) 그대로라 HOLD 가 된다. 계약 `judgeMergeGate`(순수 함수)와 `HoldReason` 은 바꾸지 않는다 - 게이트 밖 막힘(blocker)으로 둔다(ALREADY_MERGED · CONFLICT 와 같은 패턴).
- `gateHash` 는 blocker **코드만** 담으므로(지금 식) 이유 글은 해시에 안 들어간다. 앞 이슈가 다시 열리면 코드가 생겨 해시가 바뀌어 사람이 본 PASS 로 병합할 수 없다. 옛 데이터(위임 run 이 없는 후보, 의존이 없는 이슈)는 blocker 가 없어 해시도 지금과 같다.
- 화면: `ui/src/lib/merge-gate.ts` 의 이유 표에 `ORDER_WAITING` · `ORDER_UNKNOWN` 화면 글(해요체)을 더하고, 서버 글을 그대로 보여 주는 길이면 표만 더한다. 고치는 길은 "이슈 화면에서 앞 이슈를 끝내 주세요".

### #475 배포 대상 ↔ 저장소 · 먼저 배포할 대상 - `src/deploy/*`, `src/web/api/deploy.ts`, 배포 화면
**대상 칸** (`src/deploy/types.ts` `TargetSpec`): `repoRoot?: string` · `after?: string`(앞 대상 id). 값이 없으면 **칸 자체가 없다**(null 도 두지 않음) - `targetHash = hash({...t, tunnel})` 이 JSON 전체라 칸이 없어야 옛 대상 해시 · 열린 카드가 그대로다(ORB-222 `archived` 칸과 같은 방식).
- `parseSpec`(store.ts): `only` 목록에 `repoRoot` · `after` 추가. 결과 객체에 값이 있을 때만 조건부로 넣는다(`...(x ? { repoRoot: x } : {})`).
- 검사 `assertOrder(app, spec, selfId?)`(store.ts): repoRoot 는 그 프로젝트 저장소 루트 커밋 중 하나(아니면 BAD_INPUT "이 프로젝트에 붙은 저장소가 아니에요"). after 는 같은 프로젝트 대상 · 자기 자신 금지 · 지우는 중(deleting) 금지 · after 사슬을 따라가 고리면 BAD_INPUT "먼저 배포할 대상이 서로 기다려요"(사슬 최대 20). 꺼진(archived) 대상을 after 로 고르는 것은 저장 때 거절.
- 만들기(`createTarget`, credentials.ts)와 PATCH(`/api/deploy/targets/:id`)에서 같은 검사. PATCH 일반 분기의 `const {…,...spec}=t` 구조 분해에서 `repoRoot` · `after` 도 빼고(빼지 않으면 parseSpec 의 `only` 가 거절), 순서 칸만 바꾸는 요청 `{version, repoRoot?, after?}` 은 별도 분기로 받아 Jenkins 확인(configHash)을 지우지 않는다. `null` · `""` 는 비우기 = `delete t.repoRoot` / `delete t.after`(Object.assign 으로는 지워지지 않는다). 설정 잠금(`settingsLocked`) 중이면 지금처럼 거절. 감사에는 칸 이름만.
- 대상이 지워지면(deleteTarget) 그 대상을 after 로 둔 대상은 그대로 두고 카드에서 `AFTER_TARGET_UNAVAILABLE` 로 HOLD 된다(조용히 풀지 않는다).

**카드 발급 · 적용** (`src/deploy/card.ts`): 새 함수 `orderHold(app, t, i): Promise<string | null>` 가 HOLD 코드를 돌려준다. `issueCard` 에서 `gitSnapshot` 뒤 · 카드 쓰기(`tx`) 전에 부르고, 막히면 `fail(code + ": " + 문장)` - **쓰기 0건**(#434 `writes()` 자로 확인). `cardStale` 에도 넣어 적용(apply) · 실행(execute) 직전에 다시 본다. 요청 칸 허용 목록(`only(input, …)`)은 늘리지 않는다 - 저장소는 대상 쪽 칸이다.
1. `TARGET_REPO_MISMATCH`: `t.repoRoot` 가 있고 `input.root !== t.repoRoot` (R4). 옛 대상(칸 없음)은 지금처럼 프로젝트 저장소 아무거나.
2. `ORDER_WAITING`: `carried(repo, orderWaits(app, projectId, root), commit, 이 대상에 마지막으로 succeeded 된 commit 또는 null)` 이 비지 않으면(R3, 배포 쪽). null 이면 `ORDER_UNKNOWN`.
3. `t.after` 가 있으면 앞 대상 A 를 읽는다. 없음 · archived · deleting · 다른 프로젝트면 `AFTER_TARGET_UNAVAILABLE`.
   - 같은 저장소 규칙(R8)은 A.repoRoot 가 없거나 이 카드의 root 와 같을 때 쓴다: A 에 `status === "succeeded"` 이고 그 intent 의 `root === i.root` · `commit === i.commit` 인 배포가 있어야 한다. 저장소 하나인 프로젝트의 QA → 운영(R10)은 repoRoot 를 정하지 않아도 이 규칙으로 동작한다. 배포 기록(`deployments`)에는 commit 이 없으므로 `deploy_intents` 를 `Deployment.id === deploymentId` 로 잇는다. 없으면 `AFTER_NOT_DEPLOYED`.
   - 다른 저장소(R9, A.repoRoot 가 있고 이 카드의 root 와 다를 때) - **묶음 키 = 이슈 의존(work_deps)**: 이 commit 이 실은 이슈 가운데 A 저장소 이슈에 기대는 것을 찾고, 기대는 앞 이슈 D 마다 D 가 A 의 succeeded 배포 commit 에 실려 있어야 한다(`carriedSync` - 조상 · branch 이름 · 같은 변경 내용). 위임 commit 이 없는 D 는 확인할 근거가 없어 HOLD(`AFTER_NOT_DEPLOYED`). 모은 D 가 하나도 없으면 이 단계는 막지 않는다. 자세한 규칙은 「보강 3」 의 "다른 저장소 after 의 앞 이슈".
   - A 의 배포가 `unknown` · `queued` · `running` · `reserved` · `held` · `failed` · `aborted` 는 모두 succeeded 가 아니다 - HOLD.
- `cardStale` 이 돌려주는 코드는 `staleCode` 규칙 그대로 대문자 코드. 사람 글은 화면 표(`ui/src/lib/deploy-text.ts`)에서만 정한다.
- 카드 본문: after 가 있을 때만 줄 하나 "먼저 배포할 대상: <A 이름> (같은 commit 이 그 대상에 성공해야 해요)" / 다른 저장소면 "(앞 이슈의 commit 이 그 대상에 배포돼야 해요)". 본문은 발급 때 고정이라 옛 카드 viewHash 는 바뀌지 않는다. 기존 줄 글은 고치지 않는다.
- D-012 그대로: 앞 대상 배포를 자동으로 이어 보내지 않는다. 사람이 대상마다 카드를 적용한다.

**화면** (`ui/src/components/deploy.tsx`, `ui/src/components/deploy-wizard.tsx`, `ui/src/lib/deploy-text.ts`):
- 대상 설정에 「저장소」(프로젝트 저장소 + "정하지 않음") · 「먼저 배포할 대상」(같은 프로젝트의 켜진 다른 대상 + "없음") 고르기.
- `RequestCard`: 대상에 repoRoot 가 있으면 저장소 고르기에 그 저장소만 보이고 고정(R6). 대상 줄에 "먼저: <앞 대상 이름>".
- 새 코드(`TARGET_REPO_MISMATCH` · `AFTER_NOT_DEPLOYED` · `AFTER_TARGET_UNAVAILABLE` · `ORDER_WAITING`/`ORDER_UNKNOWN`) 화면 글을 표에 더한다. 예: "운영보다 먼저 배포할 대상(QA)에 이 commit 이 아직 성공하지 않았어요 - 먼저 그 대상에 배포해 주세요".

### #476 서비스 지도 · 모니터링 소스와 서비스 연결
**읽기** - 새 파일 `src/org/service-map.ts`:
```ts
export type ServiceRow = { root: string; repoName: string; branch: string; commit: string | null;
  service: { name: string; provides: string[]; consumes: string[]; deployTarget?: string } | null; problem: string | null };
export function serviceMap(app: App, projectId: string): ServiceRow[];
```
- 저장소마다 `repoBranch(p, repo)` 의 끝 commit(`resolveCommit(path, "refs/heads/<branch>")`)을 고정하고, `blobOid(path, commit, ".orbit/service.json")` → `blobText` 로 **git 객체에서** 읽는다. 작업 사본 파일은 열지 않는다(R15, `runner/git.ts` 의 정책 읽기와 같은 방식).
- 크기 상한 16KB, JSON 모양 검사: name 은 1~80자 글자, provides · consumes 는 글자 배열(각 최대 50개 · 200자), deployTarget 은 선택 글자. 다른 칸은 무시.
- 파일 없음 → `service: null, problem: null`(빈칸). 깨짐 · 너무 큼 · 모양 틀림 → `service: null, problem: "서비스 지도 파일을 읽지 못했어요"` 같은 짧은 글, **던지지 않는다**. branch 를 못 찾으면 `commit: null`.
- 웹: `GET /api/projects/:id/services` (`src/web/api/core.ts`) - 권한은 `GET /api/projects/:id` 와 같은 읽기 검사. deployTarget 은 글자 그대로 보여 주고 배포 대상과 이름으로 잇지 않는다(표시만).

**소스 칸** (`src/observe/types.ts`, `src/observe/store.ts`): `Source` 는 `data` JSON 칸에 있으므로 **DB 이관 없이** `repoRoot?: string` 을 더한다(값이 없으면 칸 없음 = 옛 소스 그대로).
- 만들기 `only([...])`(store.ts:141 근처)와 설정 바꾸기 `only([...])`(store.ts:382 근처, 그리고 setupPending 이 아닌 일반 수정 길이 있으면 거기도)에 `repoRoot` 추가. 값은 그 프로젝트 저장소 루트 커밋 중 하나(아니면 BAD_INPUT), `null`·`""` 은 비우기(`delete`).
- 비밀은 건드리지 않는다(금고 ref 규칙 그대로).

**사고 이슈** (`src/observe/group.ts` 새 이슈 만들기 분기, 지금 364줄 근처): `createWork(..., repoRoot: s.repoRoot)` 를 더한다(R13). 소스의 repoRoot 가 그 사이 프로젝트에서 떨어졌으면 `createWork` 가 BAD_INPUT 을 던지므로, 만들기 전에 프로젝트 저장소인지 보고 아니면 repoRoot 없이 만든다 - **사고 이슈를 잃지 않는다**(이유는 `routeReason` 에 한 줄 덧붙임). 이슈 제목 · 지문 · 조각 · 외부 ref 는 바꾸지 않는다. 이미 있는 사고가 다시 나는 분기는 그 이슈가 열려 있고 저장소 칸이 비어 있을 때만 저장소를 붙인다(「보강 3」 R24).
- R14 "저장소 담당": 저장소별 담당 에이전트 칸을 새로 둔다(Q7) - 아래 「보강 2」 의 "저장소별 담당 에이전트" 를 따른다.

**화면**: 프로젝트 화면(`ui/src/pages/projects.tsx`)에 「서비스」 표(저장소 · 서비스 이름 · 제공 · 사용 · 배포 대상 · 읽은 commit 7자, 파일 없으면 빈칸 "-", problem 이면 그 글). 모니터링 소스 설정(`ui/src/pages/observe.tsx` · `ui/src/pages/observe-wizard.tsx`)에 「서비스(저장소)」 고르기(서비스 이름이 있으면 "<서비스> (<저장소>)", 없으면 저장소 이름, "정하지 않음").

### 보강 - Q5 · Q6 (위 절과 어긋나면 이 절이 우선)
**단계 줄 전체 확인 (R17, 레인 orb-475)**
- `orderHold` 의 3번은 바로 앞 대상 하나가 아니라 after 사슬을 끝까지 따라간다(최대 20, 넘거나 고리면 `AFTER_TARGET_UNAVAILABLE`). 사슬의 대상 A 마다 같은 규칙을 적용한다: A.repoRoot 가 없거나 카드의 root 와 같으면 같은 root · commit 의 succeeded 배포가 A 에 있어야 하고, 다르면 다른 저장소 규칙(앞 이슈 commit 이 A 의 succeeded 배포 commit 의 조상). 하나라도 아니면 HOLD, 코드는 처음 걸린 것.
- 줄을 나중에 고쳐 생긴 빈틈(예: qa 에 이미 성공한 commit 인데 뒤에 dev 를 qa 의 after 로 넣음)도 HOLD 다. 푸는 길은 그 대상에 배포하는 것 하나다.
- 대상 0개 · after 없는 대상 · 저장소 하나인 프로젝트는 git · DB 읽기가 지금과 같다(시험으로 고정).
- 읽기 전용 줄 상태 `orderView(app, t, root, commit)`(card.ts) → `{ chain: [{ targetId, name, state: "succeeded" | "missing" | "unavailable" | "unknown" }], hold: code | null, holdTargetId?: string }`. 사슬은 맨 앞 대상부터 이 대상 바로 앞까지. `GET /api/deploy/targets/:id/head` 응답에 `order` 칸으로 싣고(after 없으면 칸 없음, 쓰기 0건), `issueCard` 가 순서로 막힐 때 오류 detail 에도 같은 것을 싣는다. 판정은 `orderHold` 하나가 하고 `orderView` 는 같은 함수의 결과를 풀어 보여 줄 뿐이다(두 벌 판정 금지).

**머지 HOLD 를 화면에서 바로 풀 수 있게 (R18, 레인 orb-474)**
- `GateBlocker` 에 선택 칸 `detail?: { workId: string; waiting: { id: string; title: string }[] }` 를 더하고 `ORDER_WAITING` 에만 싣는다. `gateHash` 재료는 지금처럼 코드만(detail · message 는 넣지 않는다 - 시험으로 고정). 제목은 M1 `waitingOn` 이 주는 가려진 제목 그대로.
- 머지 판정을 보여 주는 화면(merge-gate.ts 를 쓰는 컴포넌트)에서 `ORDER_WAITING` 줄 아래에 기다리는 이슈마다 제목 + 이슈 화면 링크(실제 해시 길은 코드에서 확인)를 그린다. 앞 이슈가 done 이 되면 다시 판정했을 때 풀린다(SSE 다시 읽기 길 그대로).
- CLI `orbit merge gate` 출력은 blocker message 를 이미 찍는지 확인하고, 찍지 않으면 찍게 한다.
- 화면 시험 `test/web/orb474-merge-order-ui.test.ts`.

**배포 줄을 화면에서 (R19, 레인 orb-475)**
- 대상 목록 줄: after 가 있으면 "먼저: <앞 대상 이름>" 과 사슬 전체를 한 줄로(`dev → qa → 운영`).
- 카드 받기(`RequestCard`): head 를 읽은 뒤 `order.chain` 을 단계 표지로(`dev ✓ → qa 아직 → 운영`), `order.hold` 가 있으면 받기 버튼 대신 이유 한 줄 + 「<막힌 대상 이름>에 먼저 배포」 버튼(그 대상의 카드 받기를 연다). 색만으로 구분하지 않는다.
- 대상 만들기 · 고치기: 저장소가 하나뿐인 프로젝트에서는 「저장소」 칸을 보이지 않고(자동), 다른 대상이 없으면 「먼저 배포할 대상」 칸도 보이지 않는다. 고르기는 목록에서만(직접 타이핑 없음).

**서비스 표 (R20, 레인 orb-476)**
- 표가 비었을 때(모든 저장소에 파일 없음) 빈 상태 글 + 복사할 수 있는 `.orbit/service.json` 예시 + "이 파일을 저장소의 기본 branch 에 넣으면 여기에 보여요".
- `GET /api/projects/:id/services` 줄에 `deployTargetId?: string`(같은 프로젝트의 켜진 대상 중 이름이 같은 것, 공백 · 대소문자 무시 - org 가 deploy 모듈을 import 하지 않게 web api 층에서 붙인다). 있으면 화면에서 그 대상으로 가는 링크, 없으면 글자 그대로.
- 사고 이슈 화면에는 M1 이 만든 저장소 표시가 그대로 보인다(새로 만들지 않고 실제 화면 확인만, D13).

**문서 (드라이버 · 합친 뒤)**: `docs/planning/msa-v1.md` 6절 M2 에 "구현됨 + 단계 줄 모양" 반영, 참조 문서 셋, `docs/next-steps.md`.

### 보강 2 - 반증 반영 (2026-11-27, 위 절과 어긋나면 이 절이 우선)
**후보 → 이슈 연결을 셋으로 (R22, Phase 0 · 레인 orb-474)**
`carried` / `carriedSync` 는 이슈 하나를 아래 셋 중 하나라도 맞으면 "실려 있음"으로 본다. 반환 모양은 그대로(T[] | null).
1. 조상: 위임 run 의 commit 이 head 의 조상(같음 포함)이고 since 의 조상은 아니다. commit 객체가 저장소에 없으면(`git cat-file -e` 실패) 조상일 수 없으므로 이 항목은 아님으로 본다(오류가 아니다).
2. 후보 branch 이름: head 가 `refs/heads/orbit/<workId>` 의 끝 commit 과 같다(위임이 만드는 branch 이름 - `delegate.ts` 의 `orbit/${workId}`). rebase 해도 이름이 남는다.
3. 같은 변경 내용: since..head 의 commit 들(병합 commit 제외) 가운데 위임 commit 과 author 시각이 같고 `git patch-id --stable` 도 같은 것이 있다. 위임 commit 객체가 없으면 이 항목은 건너뛴다.
- 3번의 범위 · 상한은 「보강 3」 의 "같은 변경 내용 찾기를 싸고 막히지 않게" 를 따른다(author 시각으로 먼저 거름, 줄 상한 20000).
- 그 밖의 git 실패(저장소를 못 읽음 등)는 지금 설계대로 null.
- 시험(D2): rebase 한 후보(같은 내용, 다른 commit id) · 다른 branch 로 cherry-pick 한 후보 · 후보 branch 를 다른 내용으로 다시 쓴 뒤 그 branch 끝 → 모두 잡힘. 상한 초과 → null. 위임 commit 객체가 없는 이슈 → 조상 · 변경 내용으로는 안 잡히고 오류도 아님.
- 남는 한계: Orbit 밖에서 손으로 squash 하고 내용까지 고친 변경(범위 밖에 적음).

**다른 저장소 after 의 앞 이슈 고르기 (R9 보강, 레인 orb-475)**
- 앞 이슈 D 의 저장소는 `work_items.repo_root` 가 아니라 `repoIssues(app, projectId, A.repoRoot)`(위임 run 의 `refs.repoRoot`)에 그 이슈가 있는지로 본다. repo_root 칸이 빈 앞 이슈가 조용히 빠지지 않게.
- 배포 쪽 `since`("이 대상에 마지막으로 succeeded 된 commit")는 **같은 root 의 배포에서만** 고른다. 저장소를 정하지 않은 옛 대상이 다른 저장소를 배포한 기록 때문에 거짓 HOLD 가 나지 않게.

**머지 이유 줄에 detail 싣기 (R18 보강, 레인 orb-474)**
- 서버 `explainOf`(gate.ts)가 blocker 의 `detail` 을 explain 행에 옮긴다(선택 칸). 화면 `ui/src/components/merge-gate.tsx` 가 그 행 아래에 기다리는 이슈 링크를 그린다. 이 파일은 레인 orb-474 소유.
- CLI 는 `src/cli/merge.ts` render 가 이미 explain 의 code · text 를 찍는다 - 고치지 않고 시험 한 줄로 고정한다(ORDER_WAITING 글이 출력에 있음).

**이미 있는 소스의 서비스 바꾸기 (R21, 레인 orb-476)**
- 새 길 `PUT /api/observe/sources/:id/service` 본문 `{ repoRoot: string | null }` - 소스 종류(ssh · cloudwatch · cli-template)와 설정 상태(setupPending 여부)에 상관없이 받는다. 권한은 소스 설정 바꾸기와 같은 검사. 값은 그 프로젝트 저장소 루트 commit 중 하나, null · "" 은 비우기(`delete`). 감사에는 칸 이름만. `configureSsh` 의 `only` 목록은 건드리지 않는다.
- 화면: 소스 설정(이미 있는 소스)과 만들기 마법사 둘 다에서 고른다. 만들기는 지금 만들기 입력에 `repoRoot` 를 더한다.
- 시험(D8): 설정이 끝난 ssh 소스 · cloudwatch 소스의 서비스를 바꾸고 비우기, 프로젝트 밖 저장소 거절.

**저장소별 담당 에이전트 (R14 · Q7, 레인 orb-476)**
- `project_repos.agent_id`(선택, NULL = 없음) - DB 이관 한 건(M1 이 `base_branch` 를 더한 방식 그대로, `src/org/schema.ts`). 읽기 · 쓰기는 `src/org/projects.ts` 의 저장소 칸 고치는 함수(M1 `base_branch` 고치기와 같은 길 · 같은 권한)에 더한다. 같은 프로젝트에 속한 에이전트만, 비우기는 NULL.
- `routeAgent(app, projectId, sourceAgentId?, repoRoot?)`(observe/group.ts): ① 소스에 직접 정한 담당이 일할 수 있으면 그 담당(지금과 같은 글) → ② repoRoot 가 있고 그 저장소 담당이 일할 수 있으면 그 담당, 이유 "저장소 <이름> 담당 <에이전트>에게 배정했어요" → ③ 지금 규칙 그대로. repoRoot 가 없거나 저장소 담당이 없으면 결과와 이유 글이 지금과 글자까지 같다(시험으로 고정).
- 화면: 프로젝트 화면 저장소 줄(또는 서비스 표의 저장소 줄)에 「담당 에이전트」 고르기("정하지 않음" 기본). 사고 이슈의 배정 이유(`routeReason`)는 지금 보이는 자리에 그대로 보인다.
- 시험(D8): 저장소 담당이 있는 저장소의 소스 사고 → 그 담당 · 소스에 직접 정한 담당이 있으면 소스 담당이 우선 · 저장소 담당이 꺼져 있으면 지금 규칙 · 저장소 담당 없는 옛 데이터는 결과와 이유 글이 지금과 같음. 그리고 약화 확인: ②를 지우면 시험이 깨진다.

### 보강 3 - 반증 2회차 반영 (2026-11-27, 앞의 모든 절보다 우선)
**같은 변경 내용 찾기를 싸고 막히지 않게 (R22 · R25, Phase 0)** - 「보강 2」 의 3번(같은 변경 내용)과 그 아래 "200 commit" 줄을 이것으로 바꾼다.
- rebase · cherry-pick 은 author 시각을 그대로 둔다. 그래서 diff 를 전부 훑지 않고 author 시각으로 먼저 거른다.
  1. items 의 위임 commit X 마다(객체가 있을 때만) author 시각 `%at` 을 읽는다. 하나도 없으면 3번은 건너뛴다(아님).
  2. `git log --no-merges --format=%H %at --since-as-filter=<가장 이른 %at - 하루> <since>..<head>`(since 가 null 이면 `<head>`)로 줄만 읽는다(diff 없음). 줄이 20000 을 넘으면 null(모름). **`--since` 는 쓰지 않는다** - 더 오래된 commit 을 만나면 거기서 멈춰 그 뒤의 새 commit 을 놓친다(통과로 샌다). `--since-as-filter` 는 범위를 끝까지 보고 날짜로만 거른다(git 2.37 이상). git 이 이 인자를 모르면(옛 git) 날짜 인자 없이 `--max-count=20001` 로 읽어 코드에서 committer 시각으로 거르고, 20000 을 넘으면 null. 시험(D2): 오래된 날짜의 commit 뒤에 있는 rebase 사본도 잡힘.
  3. 그 줄 가운데 `%at` 이 X 의 것과 **같은** commit 만 `git patch-id --stable` 을 구해 X 의 것과 견준다. 같으면 실려 있음.
- 처음 배포하는 대상(since 없음)이나 이력이 긴 저장소도 2번이 "가장 이른 위임 commit 뒤"로 줄어들어 상한에 걸리지 않는다. 상한 초과(null → ORDER_UNKNOWN)는 기다리는 이슈가 20000 commit 넘게 묵은 경우뿐이고, 그때 푸는 길은 그 앞 이슈를 끝내는 것이다(items 가 비면 git 을 부르지 않는다).
- 남는 한계에 더함: author 시각까지 바꾼 rebase(`--ignore-date` · `--reset-author`).
- `IssueCommits.commits` 는 "최대 20" 이 아니라 그 이슈의 위임 run 이 그 저장소에 남긴 commit 전부(중복 없이)다. 100 을 넘으면 그 이슈를 실은 것으로 본다(모름을 통과로 두지 않는다 - 판정은 기다림/HOLD 쪽).
- `orderWaits` 는 이슈 자신의 상태와 상관없이 `waitingOn` 이 비지 않은 이슈 전부다(자신은 done 인데 앞 이슈가 다시 열렸거나 취소된 경우 포함 - A3 "취소는 통과가 아니다"). 머지 쪽은 since 가 대상 branch 끝이라 이미 합쳐진 이슈는 빠지고, 배포 쪽은 since 가 그 대상의 마지막 성공 commit 이라 이미 배포된 이슈는 빠진다. 새 대상의 첫 배포(since 없음)는 그런 옛 이슈를 실으면 HOLD 가 맞고, 화면 글이 그 이슈 이름과 푸는 길(앞 이슈를 끝내거나 그 이슈의 「먼저」 를 빼기)을 말한다. 끝난 이슈의 「먼저」 를 뺄 수 없게 되어 있으면 레인이 보고서에 적는다(풀 길이 없는 HOLD 는 만들지 않는다). 시험(D2 · D5)으로 고정.
- 읽기 길 비용: `cardStale` 은 목록 읽기에서도 돈다. 그래서 git 을 부르기 전에 DB 로 거른다 - 기다리는 이슈가 0 이고 after 가 없으면 git 호출 0(지금과 같음, 시험으로 고정).

**다른 저장소 after 의 앞 이슈 (R9, 레인 orb-475)** - 「#475」 3번의 다른 저장소 항목과 「보강 2」 의 해당 항목을 이것으로 바꾼다.
- 이 commit 이 실은 이슈 = `carried(repo, 후보, commit, since)`. 후보는 `repoIssues(app, projectId, root)` 가운데 **앞 저장소 A.repoRoot 의 이슈에 기대는 것만**(DB 로 먼저 거른다).
- 앞 이슈 D 가 A 저장소 것인지는 둘 중 하나로 본다: `work_items.repo_root === A.repoRoot` 이거나 `repoIssues(app, projectId, A.repoRoot)` 에 D 가 있다.
- D 마다: D 가 A 의 succeeded 배포 commit 에 실려 있어야 한다 = `carriedSync(A 저장소, [D], 그 배포 commit, null)` 이 비지 않음(조상 · branch 이름 · 같은 변경 내용 - 앞 저장소가 Orbit 밖에서 rebase 로 합쳐져도 풀린다). A 의 succeeded 배포 가운데 하나라도 맞으면 된다(최근 50건까지, 넘으면 최근 50건만 보고 없으면 HOLD).
- D 가 A 저장소 이슈인데 **위임 commit 이 하나도 없으면**(사람이 직접 고친 이슈) 확인할 근거가 없으므로 HOLD(`AFTER_NOT_DEPLOYED`)다. 통과로 두지 않는다. 화면 글이 이유와 푸는 길(앞 대상 순서를 잠깐 비우기)을 말한다. 승인 요약의 "남는 한계"에 올린다.
- 모은 D 가 0개(이 배포가 A 저장소 이슈에 기대지 않음)면 이 대상 단계는 막지 않는다(지금 설계 그대로).

**사고 이슈 담당 표시를 실제와 같게 (R23, 레인 orb-476)**
- `routeAgent` 를 부르는 세 곳 모두 소스의 `repoRoot` 를 넘긴다: 새 사고 이슈 만들기(group.ts collect) · 소스 목록의 배정 표시(`src/web/api/observe.ts` 의 assignment) · 진단의 담당 대체(`src/observe/operations.ts` diagnose). `src/observe/operations.ts` 는 레인 orb-476 소유.
- 시험(D8): 저장소 담당이 있는 소스에서 목록의 배정 표시 · 진단 담당 · 실제 새 사고 이슈 담당 셋이 같은 에이전트다.

**다시 난 사고에 저장소 붙이기 (R24, 레인 orb-476)** - 「#476 사고 이슈」 의 "이미 있는 사고가 다시 나는 분기는 repoRoot 를 바꾸지 않는다" 를 이것으로 바꾼다.
- 다시 난 사고의 이슈가 아직 열려 있고(done · 취소가 아님) 저장소 칸이 비어 있으며 소스에 repoRoot 가 있으면(프로젝트 저장소일 때) 저장소를 붙인다. M1 의 저장소 칸 고치기 규칙(`org/work.ts`)을 그대로 따르고, 그 규칙이 거절하면 붙이지 않고 넘어간다(사고 기록은 그대로 이어진다).
- 그 이슈에 담당이 없을 때만 위 순서로 담당을 정한다. 이미 정해진 저장소 · 담당은 바꾸지 않는다.
- 시험(D8): 서비스를 나중에 고른 소스에서 같은 오류가 다시 남 → 열린 사고 이슈에 저장소가 붙음 · 저장소가 이미 있는 이슈는 그대로 · 끝난 이슈는 그대로.

**그 밖 (반증 2회차 메모)**
- `ui/src/lib/one-act-card.ts` 의 머지 HOLD 한 줄은 글만 보여 준다(이유 글에 앞 이슈 제목이 들어 있다). 링크는 `merge-gate.tsx` 한 곳.
- CLI(Q6): `src/cli/observe.ts` 의 소스 만들기 명령에 서비스(저장소) 인자를 지금 명령 모양대로 더한다(레인 orb-476). 배포 대상은 CLI 가 없어 화면이 유일한 길이다(새 CLI 를 만들지 않는다).
- D3 는 `ORDER_UNKNOWN`(확인 실패) 사례를 꼭 따로 둔다. 약화 사본(D4)이 지우는 줄에 두 코드의 push 가 모두 들어가게 같은 표지를 단다.

### 보강 4 - 배정 순서 바꿈 (2026-11-27 사용자 결정, 앞의 모든 절보다 우선)
- 사고 이슈 담당 순서는 **① 그 저장소 담당(정해져 있고 일할 수 있을 때) → ② 소스 담당 → ③ 지금 규칙(리드 직속)** 이다. 소스는 만들 때 담당이 꼭 있어서 "소스 담당 먼저" 면 저장소 담당 칸이 거의 쓰이지 않았다.
- 저장소 담당이 없거나 일할 수 없으면 결과와 이유 글이 지금과 글자까지 같다(시험으로 고정). 목록의 배정 표시 · 진단 담당 · 실제 배정은 같은 함수 하나를 쓴다(R23 그대로).
- 클라우드 소스(CloudWatch · 명령 템플릿)를 만드는 화면에도 「서비스(저장소)」 고르기를 둔다(R13 · R21 완전 배선).
- 새 길 셋의 권한 거절을 `test/web/authz.test.ts` 표에도 더한다.

### 공통 지킬 것
- HOLD 기본 · 모름은 통과 아님(위 ORDER_UNKNOWN). 효력은 적용된 카드 답만 - 배포 순서는 succeeded 배포 기록(적용된 카드로 보낸 것)만 본다.
- 런타임 의존성 0 · 호스트 독립(git 객체와 Orbit DB 만) · 비밀은 이름/금고 ref 만.
- 화면 글 해요체 · 긴 줄표(U+2014) 금지 · 「버튼」. 카드 viewHash 에 든 기존 글 · 오류 코드는 말투로 바꾸지 않는다.
- 화면 소스를 고치면 `web/` 재빌드를 같은 커밋에(드라이버가 합친 뒤 한 번).
- 테스트를 약하게 고쳐 초록 만들기 금지. 새 동작마다 시험, 고친 것을 되돌리면 깨지는지 확인.

### 보강 5 - 리뷰 1회차 반영 (2026-11-27, 위 절과 어긋나면 이 절이 우선)
- **다른 저장소 after 의 근거는 "지금 올라가 있는 것" 하나**: 앞 대상에서 그 저장소(root)의 **가장 최근 succeeded 배포 commit 하나**에 앞 이슈가 실렸는지만 본다(「보강 3」 의 최근 50건을 대신한다). 까닭: 예전에 실렸더라도 지금 다른 commit 이 올라가 있으면 앞 이슈는 그 환경에 없다. 더 엄격한 쪽이고, 낡음 확인(동기)의 git 호출 수가 이슈 수에만 비례한다.
- **commit 기록이 상한(100)을 넘는 앞 이슈**는 배포 쪽에서 "실렸다" 로 치지 않는다. 확인 못 함(`ORDER_UNKNOWN`, HOLD)이다. 머지 게이트의 동작(상한 넘으면 HOLD 쪽)은 그대로.
- **발급 도중 바뀐 순서 상태**: 순서 판정에 쓴 DB 근거(기다리는 이슈와 상태 · after 줄 대상들의 상태 · 판정에 쓴 성공 배포 행)를 마지막 쓰기 트랜잭션 안에서 git 없이 다시 읽어, 달라졌으면 쓰지 않고 HOLD 한다.

## 작업 항목

레인 ↔ 이슈:
- `orb-474` ↔ ORB-474 (머지 게이트 순서 HOLD)
- `orb-475` ↔ ORB-475 (배포 대상 저장소 · after · 배포 쪽 순서 HOLD, 배포 화면)
- `orb-476` ↔ ORB-476 (서비스 지도 읽기 · 모니터링 소스 서비스 칸 · 프로젝트 화면 표)
- 묶은 레인 없음. 세 레인은 같은 작업트리에서 동시에 돌고 파일이 겹치지 않는다.

### Phase 0 - 메인이 먼저 구현하고 커밋
- `src/org/order.ts`: `repoIssues` · `orderWaits` · `waitText` · `carried` · `carriedSync` · `isAncestorSync`(위 계약 그대로) + 시험 `test/org/orb474-order.test.ts`(조상 판정 · 후보 위 commit 하나 더 얹어도 잡힘 · 취소 앞 이슈는 기다림 · git 실패면 null · 위임 run 없는 저장소는 빈 배열).
- 레인 경계: 레인 `orb-474` 는 `orderWaits` · `waitText` · `carried` 를 부르고, 레인 `orb-475` 는 `repoIssues` · `orderWaits` · `carried`(발급) · `carriedSync` · `isAncestorSync`(낡음 확인)를 부른다. 레인 `orb-476` 은 Phase 0 를 쓰지 않는다.

### 레인 orb-474 (opus)
- `src/web/offload.ts` `mergeGateOff`: 프로젝트 저장소별 `orderWaits` 를 채워 `GateRequest.orderWaits` 로 넘김(받는 쪽: `judgeGate`).
- `src/merge/gate.ts`: `GateRequest` 칸 · 일꾼 밖이면 직접 읽기 · `ORDER_WAITING` / `ORDER_UNKNOWN` blocker(해시 계산 전, `// GUARD:orb474-order`).
- `ui/src/lib/merge-gate.ts`: 두 코드의 화면 글.
- 시험 `test/merge/orb474-merge-order.test.ts` · `test/web/orb474-merge-order-ui.test.ts`.

### 레인 orb-475 (opus)
- `src/deploy/types.ts` · `src/deploy/store.ts`(`parseSpec` · `assertOrder`) · `src/deploy/credentials.ts`(`createTarget`) · `src/web/api/deploy.ts`(PATCH 분기).
- `src/deploy/card.ts`: `orderHold` 를 `issueCard`(쓰기 전) · `cardStale` 에서 부름, 카드 본문 줄.
- 화면: `ui/src/components/deploy.tsx` · `ui/src/components/deploy-wizard.tsx` · `ui/src/lib/deploy-text.ts`.
- 시험 `test/deploy/orb475-target-order.test.ts` · `test/web/orb475-deploy-ui.test.ts`.

### 레인 orb-476 (opus)
- `src/org/service-map.ts`(새) · `src/web/api/core.ts`(`GET /api/projects/:id/services`).
- `src/observe/types.ts` · `src/observe/store.ts`(소스 칸) · `src/observe/group.ts`(사고 이슈 repoRoot) · `src/web/api/observe.ts`(입력 칸을 넘기는 길이 있으면).
- 화면: `ui/src/pages/projects.tsx` · `ui/src/pages/observe.tsx` · `ui/src/pages/observe-wizard.tsx`.
- 시험 `test/org/orb476-service-map.test.ts` · `test/observe/orb476-service-repo.test.ts` · `test/web/orb476-service-ui.test.ts`.

### 합친 뒤 (드라이버)
- `npm --prefix ui run build` 로 `web/` 재빌드 한 번, 말투 · 낱말 시험, `test:s2` 회귀, 타입 검사, 순서 막힘 약화 사본 확인(D4 - `gate.ts` 를 잠깐 바꾸므로 레인이 함께 도는 동안에는 하지 않는다).
- 참조 문서: `.claude/docs/reference/deploy.md`(repoRoot · after 칸, 새 HOLD 코드), `.claude/docs/reference/observe.md`(소스 repoRoot), `.claude/docs/reference/runner.md`(머지 게이트 ORDER_* blocker).

## DoD

| id | 확인할 것 | 사람 확인 |
|----|-----------|-----------|
| D1 | (R1, R4, R11) 타입 검사가 합친 트리에서 통과한다 | 아니오 |
| D2 | (R16, R3, R22, R25) Phase 0 공용 계약: 후보 commit 에서 이슈를 조상 판정 · 후보 branch 이름 · 같은 변경 내용(author 시각으로 거른 뒤 patch-id)으로 찾고(rebase · cherry-pick 한 후보도 잡힘), since 가 없고 이력이 긴 저장소에서도 모름이 되지 않고, 줄 상한을 넘으면 모름, 취소된 앞 이슈도 기다림으로 보고, git 실패는 모름으로 돌려주고, items 가 비면 git 을 부르지 않는다 | 아니오 |
| D3 | (R1, R2, R3, R18, R22) 머지 게이트: 앞 이슈가 열린 후보는 HOLD + 이유 + detail(기다리는 이슈 id · 제목)이 explain 행에 실림, 후보 위에 commit 을 더 얹어도 HOLD(거부), rebase 한 후보도 HOLD(거부), 앞 이슈가 done 이면 그 막힘이 사라지고 gateHash 가 바뀜, detail · message 를 바꿔도 gateHash 는 같음, 확인 실패는 HOLD, 위임 기록 없는 옛 후보는 지금과 같은 판정, CLI 판정 출력에 이유 글이 있음 | 아니오 |
| D4 | (R1, R3) 순서 막힘 줄을 지운 약화 사본에서는 D3 시험이 깨진다 | 아니오 |
| D5 | (R3, R4, R5, R6, R7, R8, R9, R17, R19, R25) 배포 대상 순서: 다른 저장소 commit 카드는 거절되고 쓰기 0건(거부), after 고리 · 자기 자신 · 다른 프로젝트 대상은 저장 거절, QA 에 같은 commit 이 succeeded 전이면 운영 카드 발급·적용 HOLD(unknown 포함), dev → qa → 운영 줄에서 qa 만 성공하고 dev 가 빠지면 운영 HOLD(줄 전체), 다른 저장소 앞 이슈 commit 이 앞 대상에 배포 전이면 HOLD, 위임 commit 이 없는 다른 저장소 앞 이슈는 HOLD(거부), 기다리는 이슈를 실은 commit 카드는 HOLD, 처음 배포하는 대상 · 이력이 긴 저장소도 기다리는 이슈를 싣지 않았으면 발급됨, head 읽기의 order 칸이 줄 상태를 돌려주고 쓰기 0건, after 없는 대상 · 대상 하나인 프로젝트는 지금과 같은 응답과 git 호출 수, repoRoot · after 없는 옛 대상의 targetHash 는 바뀌지 않음 | 아니오 |
| D6 | (R6, R10, R19) 배포 화면: 저장소가 정해진 대상의 카드 요청에서 다른 저장소를 고를 수 없고, 대상 설정에 저장소 · 먼저 배포할 대상 고르기가 있고(저장소 하나 · 다른 대상 없음이면 칸을 숨김), 카드 받기에 단계 줄 표지와 막혔을 때 먼저 배포할 대상으로 가는 버튼이 있고, 새 HOLD 코드의 화면 글이 있다 | 아니오 |
| D7 | (R11, R12, R15) 서비스 지도: 확정 commit 의 git 객체에서 읽고(작업 사본만 바꾼 파일은 무시), 파일 없음은 빈칸, 깨진 JSON · 너무 큰 파일은 던지지 않고 problem 줄(거부) | 아니오 |
| D8 | (R13, R14, R21, R23, R24) 모니터링 소스: 서비스(저장소)를 고른 소스의 새 사고 이슈에 repoRoot 가 붙고, 담당은 소스에 직접 정한 담당 → 저장소 담당 → 지금 규칙 순서(저장소 담당 없는 옛 데이터는 결과와 이유 글이 지금과 같음), 목록의 배정 표시 · 진단 담당 · 실제 배정이 같은 에이전트, 다시 난 사고의 열린 이슈에 빈 저장소 칸이 채워지고 이미 있는 저장소 · 담당 · 끝난 이슈는 그대로, 설정이 끝난 ssh 소스 · cloudwatch 소스의 서비스를 바꾸고 비울 수 있음, 프로젝트 밖 저장소 · 프로젝트 밖 에이전트 입력은 거절(거부), 저장소가 떨어진 소스도 사고 이슈는 만들어짐, 칸 없는 옛 소스는 지금처럼 | 아니오 |
| D9 | (R12, R13, R14, R20, R21) 화면: 프로젝트 화면 서비스 표(빈 상태의 예시 파일 안내 · 배포 대상 링크 · 저장소 담당 에이전트 고르기 포함)와 소스 만들기 · 이미 있는 소스 설정의 서비스(저장소) 고르기 | 아니오 |
| D10 | (R16) M1 의 work_deps · repo_root · base_branch 를 다시 만드는 DB 이관이 없다(새 이관은 project_repos.agent_id 한 건뿐) | 아니오 |
| D11 | (R6, R12) 화면 재빌드 결과 `web/` 가 소스와 맞고, 화면 · 서버 글에 긴 줄표 · 옛 억지 낱말이 없다 | 아니오 |
| D12 | (R3, R13) 머지 · 배포 · 관측 묶음(s2) 기존 시험이 깨지지 않는다 | 아니오 |
| D13 | (R10, R7, R17, R18, R19, R20) 실제 화면에서 dev · qa · 운영 세 대상을 줄로 만들고, 앞 대상 성공 전 뒤 대상 카드가 읽기 쉬운 이유 · 다음 버튼과 함께 막히고 성공 뒤 풀리는지, 순서로 막힌 머지 판정에서 앞 이슈 링크로 가서 끝낸 뒤 풀리는지, 서비스 표 · 소스의 서비스 고르기 · 사고 이슈의 저장소가 이어지는지 사람이 본다 | 예 |
| D14 | (R18) 머지 화면: ORDER_WAITING 줄에 기다리는 이슈 제목과 이슈 화면 링크를 그리고 ORDER_UNKNOWN 은 다시 판정 안내를 그린다 | 아니오 |

## 리스크
- **후보 → 이슈 연결을 위임 run 기록에만 기댄다.** 사람이 위임 없이 만든 브랜치는 이슈와 이어지지 않아 순서 검사를 받지 않는다(옛 동작과 같음). "이슈와 이어지지 않음 = 지금처럼, 확인 실패 = HOLD" 는 이 계획의 가정이다 - 승인 때 사람이 확인해 주세요. 완화: 조상 판정이라 위임 후보 위에 commit 을 더 얹거나 다른 브랜치로 옮겨도 그 commit 을 싣는 한 잡힌다. 나중에 브랜치 이름 · 커밋 본문 연결을 더할 수 있게 `order.ts` 한 곳에 모았다.
- **다른 저장소 after 의 묶음 키(R9) = 이슈 의존(가정 - 승인 요약에 올림).** 이 배포가 앞 저장소 이슈에 기대지 않으면(모은 앞 이슈가 0개) after 단계는 막지 않는다. 막으면 의존 없는 모든 결제 배포가 주문 배포를 기다리게 되어서다. 되돌리기 비싼 결정이라 리스크로 올린다 - 승인 때 확인. 확인 실패 · 앞 대상 저장소 모름은 HOLD.
- **다른 저장소 앞 이슈에 위임 commit 기록이 없을 때.** 앞 이슈가 done 이어도 그 저장소에서 위임 run 이 commit 을 남기지 않았으면(사람이 직접 고친 이슈) 앞 대상 배포를 확인할 수 없어 HOLD(`AFTER_NOT_DEPLOYED`)다. 푸는 길: 그 앞 대상의 after 를 잠깐 비우거나, 앞 이슈를 위임으로 처리한다. 화면 글이 이 길을 말한다.
- **대상 정체 해시.** repoRoot · after 를 null 로 두면 옛 대상 해시가 모두 바뀌어 열린 카드가 낡는다. 완화: 칸 없음 규칙 + D5 의 옛 대상 해시 고정 시험.
- **after 를 바꾸면 해시가 바뀐다.** 그 대상의 열린 카드는 SETTINGS_CHANGED 로 낡는다(의도된 fail-closed). 설정 잠금 중에는 바꿀 수 없다.
- **gateHash.** 이유 글이 아니라 코드만 들어가므로 말투를 바꿔도 해시가 흔들리지 않는다. 새 코드는 옛 후보에 생기지 않아 옛 해시가 유지된다.
- **일꾼 스레드.** 판정 일꾼은 DB 를 못 읽는다. offload 는 늘 채워 보내고, judgeGate 는 칸이 없으면 DB 에서 읽되 그 읽기가 실패하면(일꾼 안 등) ORDER_UNKNOWN(HOLD) 으로 둬 빠뜨림이 통과로 새지 않게 한다.
- **서비스 지도.** branch 끝 commit 을 읽으므로 아직 병합 안 된 변경의 service.json 은 안 보인다(의도). 큰 · 깨진 파일은 problem 줄로만.
- **R14 저장소 담당 칸.** DB 이관 한 건(`project_repos.agent_id`)이 생긴다. NULL 기본이라 옛 데이터 동작은 같다. 에이전트가 프로젝트에서 빠지면 그 칸이 낡을 수 있으니 배정 때 일할 수 있는지 다시 본다(아니면 지금 규칙).
- **화면 시험이 소스 글자를 읽는다.** `deploy.tsx` · `projects.tsx` · `observe.tsx` 를 바꾸기 전에 `grep -rl` 로 닿는 기존 시험을 먼저 확인.
