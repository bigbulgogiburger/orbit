# 검사 러너

> 참조 시점: `src/runner/`·`src/cli/`·`src/merge/`·`.orbit/policy.json` 을 고치거나, 영수증·정책·AI 리뷰·결정 카드·머지 게이트(판정 읽기 길 포함)·CLI 도움말 규칙을 바꿀 때
> 갱신 트리거: 정책 파일 모양·영수증 채우는 법·상태 판정·환경변수 허용 목록·에이전트 프로파일(`agents.json`)·AI 리뷰 답 약속·결정 카드 상태기계·접수 규칙·머지 판정의 git 질문 수·CLI 도움말 모양이 바뀔 때

## 목차
1. 개요 · 2. 아키텍처(파일 표) · 3. 고르는 기준 · 4. 핵심 패턴 · 5. AI 리뷰 · 6. 결정 카드 · 7. 머지 게이트 · CLI · 8. 의존성 & 관계(push) · 9. 변경 시 주의사항

## 개요
- 비밀·금고·자식 환경 규칙(ORB-109 금고 포함)은 [secrets.md](secrets.md). 요약: 트래커 인증은 `app.vault` 에 두고 DB 에는 ref 만, 모든 자식 환경은 `childEnv` 허용 목록(`forwardBlockReason` 규칙 그대로), 트래커 응답·저장·알림에는 그 트래커의 금고 값도 `outputMasker` 로 가린다. 실패 시 평문 대체 저장소는 없다
- 스캔 경로: `src/runner/*.ts`, `src/cli/*.ts`, `src/merge/*.ts`, `bin/orbit.mjs`, `.orbit/policy.json`, `docs/ORB-3-dev-guide.md`, `docs/ORB-13-dev-guide.md`, `docs/ORB-6-dev-guide.md`, `docs/ORB-79-dev-guide.md`
- 하는 일: 승인한 repo 의 확정한 **head 커밋**을 임시 worktree 에 꺼내 정책대로 `typecheck → test` 를 직접 돌리고, 계약 `CheckReceipt` 한 장을 `<git 공통 폴더>/orbit/receipts/` 에 남긴다. 영수증 판정·유효기간은 계약(`judgeEvidence`·`freshnessOf`)이 한다 - 러너는 계약 파일을 고치지 않는다.
- AI 리뷰(ORB-13): 고정 diff(base→head)를 내 PC 의 에이전트 CLI 에게 **읽기만** 시키고 계약 `AiReview` 한 장을 `<git 공통 폴더>/orbit/reviews/` 에 남긴다. 에이전트에게 저장소를 주지 않는다(아래 "AI 리뷰")
- 결정 카드(ORB-6): 변경 하나당 카드 하나를 증거(검사 영수증·AI 리뷰·신선도)에서 만들어 사람이 approve·reject·hold 로 답하게 하고, 답을 **접수**(받아 적음)와 **적용**(최신성 다시 확인)으로 나눠 `<git 공통 폴더>/orbit/decisions/` 에 계약 `DecisionEvent` 로 남긴다(아래 "결정 카드")
- 실행: `npm run orbit -- check run` · `npm run orbit -- review run --agent <이름>` · `npm run orbit -- card issue|show|answer|apply` · `npm run orbit -- merge gate` (= `node bin/orbit.mjs`, 타입 지우기만으로 `src/cli/run.ts` 실행, tsx 불필요)

## 아키텍처
```mermaid
graph LR
  main[cli/main.ts] --> check[check.ts]
  main --> status[status.ts]
  check --> ctx[context.ts] --> repos[repos.ts]
  check --> policy[policy.ts]
  check --> tap[tap.ts]
  check --> sec[secrets.ts]
  check --> store[store.ts]
  check --> proc[proc.ts]
  main --> review[review.ts]
  review --> agents[agents.ts]
  review --> rparse[review-parse.ts]
  review --> proc
  review --> ctx
  review --> store
  main --> rstatus[review-status.ts]
  status --> J[contract: judgeEvidence · freshnessOf]
  rstatus --> J
  check --> J
  gate[merge/gate.ts] --> ctx
  gate --> dec[decisions.ts · loadEffectiveDecisionEvents]
  gate --> JM[contract: judgeMergeGate]
```

| 파일 | 책임 |
|------|------|
| `git.ts` | `git` 을 셸 없이 인자 배열로 실행(허용 목록 환경 + `core.fsmonitor=false`, 동기 `tryGit`·비동기 `tryGitAsync` 가 같은 `invocation` 을 씀), 루트 커밋·tree·blob·patch-id·원격 주소(자격 정보 제거)·기본 base·고정 diff(`diffOf`·`diffOfAsync`). 비동기 길은 `timeoutSec` 을 받아 넘으면 트리를 끊고 `GitError.timedOut` 을 단다(#397) |
| `links.ts` | 연결(junction) 전부 끊기(`removeLinks`)·연결한 폴더의 전후 지문(`snapshotDir`·`diffSnapshots`) - 둘 다 비동기(폴더 전체를 훑는다) |
| `home.ts` | 설정 폴더: `ORBIT_HOME`(절대 경로만) > `%APPDATA%\orbit` > `$XDG_CONFIG_HOME/orbit` > `~/.config/orbit` |
| `repos.ts` | 승인 repo 목록(`config.json`). 승인 안 된 repo 에서는 명령을 안 돌린다 |
| `policy.ts` | `parsePolicy`(엄격) · `resolvePolicy`: **사용자 고정본 > base 커밋의 `.orbit/policy.json`**, head 는 안 읽음 |
| `tap.ts` | TAP 요약 해석: `tests = pass+fail+cancelled+skipped+todo`, 요약 없음·중복·불일치 → 읽지 못함 |
| `secrets.ts` | 환경변수 허용 목록·비밀 이름 거름·값 가리기·`readSecret`(`ORBIT_` 이름만) · 비밀 대입 키 문법 `SECRET_ASSIGNMENT_KEY`(로그·저장소 글 공용, #394) |
| `store.ts` | `receipts/`·`reviews/`·`changes/`·`logs/`, 쓰기 전 계약 검사기로 검증(`saveReview`·`loadReviews` 는 깨진 파일을 숨기지 않고 `invalid` 로 알림) |
| `context.ts` | 저장소·head·base·승인 항목을 읽어 `RepoContext`, 계약 `Current` 만들기, `resolvePolicyFor`(기본 base 를 못 찾았는데 정책이 base 에서 오면 `NO_BASE` 로 거절). 저장소 신원 질문(toplevel·루트 커밋)은 `REPO_IDENTITY_TIMEOUT_SEC`(15초) 상한, 넘으면 `UNAVAILABLE`("다시 읽어 주세요" - `NOT_A_REPO` 아님, #397) |
| `check.ts` | `runCheck`: worktree → 실행 → 낯선 파일 → 영수증 → 정리 |
| `check-log.ts` | 영수증 로그 꼬리(64KB)·실패 테스트 이름(10개) 읽기 `readCheckLog`(ORB-253). 읽기만, 영수증 해시·판정은 안 건드림 |
| `status.ts` | `statusOf`: 통과/보류/실패/미검증/미실행/오래됨. 표지 `STATUS_LABEL`(`[통과]`), 문장 속 낱말 `STATUS_NAME`(`통과`, ORB-327) |
| `proc.ts` | 셸 명령 실행: 제한 시간·출력 상한·프로세스 트리 종료(`runCommand`). 검사와 AI 리뷰가 같이 씀. 인자 배열 실행 `runArgv`(검사 감싸개 `check.ts`·push·변경 보기 `web/changes.ts`·`web/patch-secrets.ts`·실행 장소 ssh/docker·doctor·관측 PowerShell, `onStdout` 은 상한 넘는 바이트까지 받음 #394) |
| `change.ts` | `changeOf(ctx)`: 영수증·리뷰가 가리킬 최소 변경 기록(id = 루트·base·head tree) |
| `agents.ts` | 에이전트 프로파일: `agents.json` 엄격 검사(안전 문자 화이트리스트 `SAFE_ARG`)·답 모양 `output`·내장 `codex`·`claude`·명령줄 만들기 |
| `review-parse.ts` | 고정 지침·`prompt.md` 만들기·지침 지문·에이전트 답 해석(JSON 하나만) |
| `review-output.ts` | 구조화 출력 읽기(`claude-json`·`codex-jsonl`): 답 글 + 사용량(토큰·금액)을 CLI 구조에서만, 위임 run 에 리뷰 사용량 더하기(`addReviewSpend`) |
| `review.ts` | `runReview`: 컨텍스트 → diff → 빈 임시 폴더 → 에이전트 → 해석 → `AiReview` 기록 |
| `review-status.ts` | `reviewStatusOf`: 지적/지적 없음(승인 아님)/미실행/실패·중단/오래됨 |
| `review-profile.ts` | 카드·머지 게이트가 **이 변경의 리뷰**와 지금 설정으로 같은 프로필을 고름(`chooseReviewProfile`·`otherProfileOpenFindings`) - 다른 변경·저장소 리뷰에 흔들리지 않음 |
| `resolutions.ts` | AI 지적 처리 기록(fixed·accepted) `resolutions/<리뷰 id>.<지적 id>.json`, 배타 생성. `withResolutions` 로 읽는 쪽(게이트·카드·리뷰 상태)이 같은 기준으로 겹침 |
| `human-reviews.ts` | 사람 검토 기록(계약 `HumanReview`) 서랍 `human-reviews/`. 게이트와 카드가 같은 기록을 봄(ORB-252, 의존 방향 merge → runner) |
| `deploy-evidence.ts` | 배포 화면용 읽기 전용 요약(`readDeployEvidence`) - 게이트·승인에 안 들어감 → [deploy.md](deploy.md) |
| `tree-copy.ts` | 확정 commit 의 tree 를 원본 `.git` 을 안 건드리고 임시 폴더에 푸는 읽기 사본(`copyTree`, ORB-198) → [clarify.md](clarify.md) |
| `owned-process.ts` | 수명 있는 바깥 argv 프로세스(`startOwnedProcess`, 배포) → [deploy.md](deploy.md) |
| `powershell.ts` | PowerShell 자식 환경(`powershellEnv`, 관측) → [observe.md](observe.md)·[secrets.md](secrets.md) |
| `fsx.ts` | `exclusiveWrite`: 임시 파일 → 하드 링크로 **이미 있으면 거절**하는 배타 생성(링크가 안 되는 파일시스템이면 표식 파일 `<대상>.claim` 을 `wx` 로 만들고 완성본을 rename - 대상 이름에는 완성본만 나타난다) |
| `decisions.ts` | 결정 카드 서랍·상태기계: `issueCard`·`receiveAnswer`·`applyAnswer`·`expireIfStale`·`cardStateOf`·`loadDecisionEvents`(이력용)·`loadEffectiveDecisionEvents`(게이트 입력, 적용된 답만 - `src/runner/decisions.ts:355`) |
| `card.ts` | `assessCard`(검사·AI 리뷰·신선도로 `CardView`·추천·빈틈)·`viewHash`·`renderCard`(고정 순서 글). `prepareCardEvidence` 는 Git 준비 뒤 `{ policy, calculate }` 를 돌려줘 웹 attention 이 확인한 카드 상태를 다시 쓸 지문을 만든다(#371, `web/card-state-stamp.ts`) |
| `cli/common.ts` | CLI 공용 `EXIT`·`Io`(`interactive`)·`parseArgs`·`UsageError`·`missingArgument`(조사 맞춤, ORB-391)·`repoRefusalText`·`repoAddCommand`(저장소 거절 뒤 "다음:" 명령 안내) |
| `cli/main.ts` | 명령 분기·도움말(`START` 첫 화면 · `help all` · `help <묶음>`)·모르는 명령 안내(`unknownCommandText`, 비슷한 명령 3개까지) |
| `cli/card.ts` | `orbit card issue·show·list·answer·apply` |
| `merge/gate.ts` | `mergeGate`(읽기 길)·`judgeGate`(판정 + 쓴 범위)·`readRange`·`REASON_TEXT`·`reasonText` |
| `merge/merge.ts` | `mergeNow`(사람만, 저장소마다 한 번에 하나)·`recordHumanReview`·`resolveFinding` |
| `merge/records.ts` | 병합 관측 기록 `merges/`(`saveMergeObservation`·`loadMergeObservations`) + runner 의 사람 검토·처리 기록 다시 내보내기 |
| `merge/push.ts` | 병합 뒤 원격 push(ORB-199) - 아래 "의존성 & 관계" |

- 카드·게이트의 한 계산 안에서는 처음 해석한 OID와 diff를 patch-id·리뷰 지문에 공유한다(`includeDiff`). `readContext`·정책·`changeOf`·카드·게이트 계산은 Promise이며 호출부가 await한다. 승인과 base 고정 뒤 common-dir와 diff→patch-id만 겹친다. base 후보·외부 head·위임 입장은 기존 순서대로 처리한다. 요청 사이의 ref·HEAD·승인 설정·판정 캐시는 없고, 접수·적용·병합 직전 재검증은 각각 새로 읽는다(ORB-79, [설계·측정](../../../docs/ORB-79-dev-guide.md)).
- 머지 판정의 읽기 길(`mergeGate` - 화면 GET · `orbit merge gate`)만 범위에서 고정한 top · head · base OID 를 `readContext({ fixed })` 로 넘겨 같은 질문을 다시 하지 않고, 화면용 Git(`worktree list` → `status` · `for-each-ref`, 판정 값에 안 들어감)을 함께 띄운다. 대상 branch 는 지금처럼 두 번 읽는다(한 번으로 줄이면 사이에 옮겨진 대상을 놓친다). 쓰기 직전 판정(`merge.ts` 의 `judgeGate(app, req)`)은 넘기지 않아 질문 · 순서가 그대로다. 그래서 읽기 길은 쓰기 길보다 git 을 3번 덜 띄운다(시험 `test/merge/orb433-gate-reads.test.ts:103`, 커밋 실측 판정 한 번 16번 → 13번, 저장소 20개 판정 GET 가운데값 6.3초 → 5.2초, #433). 두 길의 값·판정 해시는 같다. 일꾼 줄 나누기는 [web-api.md](web-api.md), attention 다시 읽기 조건(`ATTENTION_QUIET_TOPICS`)은 [ui.md](../../../ui/.claude/docs/reference/ui.md)
```ts
// src/merge/gate.ts:214 - 읽기 길만 fixed 를 넘긴다
const read = (await readContext({ repoDir: top, home: app.home, head, base, includeDiff: true, ...(readOnly ? { fixed: { top, head, base } } : {}) }));
```

## 고르는 기준
| 상황 | 쓰는 것 |
|------|--------|
| 화면 GET · `orbit merge gate` 처럼 **보여 주기만** 할 때 | `mergeGate` = `judgeGate(app, req, true)` - 고정 OID 재사용, 화면용 Git 동시 |
| 병합·사람 검토 기록·지적 처리처럼 **쓰기 직전** 판정일 때 | `judgeGate(app, req)`(readOnly 끔, `merge.ts` `sameGate` 가 `gateHash` 대조) - 돌려준 `range` 를 그대로 쓰고 저장소를 다시 읽지 않는다 |
| 머지 게이트·승인 효력 입력일 때 | `loadEffectiveDecisionEvents` (적용된 답만, 손상 카드 통째 뺌) |
| 카드 이력·상태 표시일 때 | `loadDecisionEvents` (접수·적용·만료 전부) |
| 데몬·API·일꾼이 부르는 git 일 때 | `tryGitAsync`/`gitAsync`/`diffOfAsync` |
| 저장소 붙이기(`approveRepo`)·위임 `baseOf`·병합 마지막 보안 구간(`checkedOutAtSync`·`isCleanSync`)처럼 일부러 남긴 동기 자리일 때 | 동기 `tryGit` |
| 셸 명령(정책 명령·리뷰 CLI)일 때 | `runCommand` |
| 셸 없이 인자 배열(push·패치 바이트·ssh/docker·검사 감싸개)일 때 | `runArgv` |
| 검사·위임처럼 실행할 사본이 필요할 때 | `git worktree add --detach`(원본 `.git/worktrees` 에 씀) |
| 대화처럼 원본 `.git` 을 한 글자도 바꾸면 안 될 때 | `tree-copy.ts` `copyTree` |

## 핵심 패턴
영수증 결과는 기본 `"failed"` 이고, 증거가 명시적으로 갖춰질 때만 `"passed"` 가 된다(D8 이 이 줄을 바꿔 테스트가 잡는지 본다):
```ts
// src/runner/check.ts:248
let result: CheckReceipt["result"] = "failed";
if (executed.length === 0) result = "not-run";
else if (!failedEvidence && insufficient) result = "unknown";
else if (!failedEvidence && !insufficient) result = "passed";
```
- `failed`: 명령 실패·시간 초과 / 실패 테스트 / 가려진 실패(종료 코드 0 인데 실패) / 낯선 파일
- `unknown`(미검증): 모두 0 으로 끝났지만 TAP 을 못 읽었거나 최소 실행 수 미달·건너뜀 초과(E1)
- `not-run`: 어느 명령도 실행되지 못함. 영수증이 아예 없으면 `status` 가 `NOT_RUN`
- `runner.identityVerified` = 검사 **전과 후** 모두 임시 worktree 의 HEAD 커밋·tree 가 영수증과 같음. 검사 중 `git reset`·커밋으로 바뀌면 false + 낯선 파일 목록에 `(검사 중 HEAD 가 바뀜…)` (자기 신고, OS 계정 방어 아님)
- TAP 요약은 **원본 stdout** 으로 해석하고 저장(로그·`report.sha256`)만 값 가리기를 거친다 - 숫자 비밀 값(`SESSION_TOKEN_TTL=3600`)이 `# tests 3600` 을 `***` 로 바꿔 정상 검사를 거짓 미검증으로 만들지 않게. **원본에서 파생한 문장(해석 실패 사유 `tap.reason`)도 저장 전에 가린다** - 새로 원본에서 문장을 만들어 저장할 때는 반드시 `mask()` 를 거친다
- TAP 출력이 상한(기본 16MB, `DEFAULT_MAX_OUTPUT`)을 넘어 잘렸으면 읽지 못한 것으로 친다(앞쪽 통과 요약을 위조하고 뒤쪽 실패 요약을 밀어내는 길 차단). 안내 줄(`> test`)이 앞에 있어도 첫 `TAP version N` 줄부터 읽는다

### OpenAPI 계약 검사 예시 (ORB-477)

`.orbit/policy.json`의 `commands`에 아래 명령을 추가할 수 있다.

```json
{ "name": "contract", "run": "oasdiff breaking --config \"/absolute/path/to/trusted-oasdiff.yaml\" --fail-on ERR --allow-external-refs=false main:openapi.yaml openapi.yaml", "report": "none" }
```

- 도구는 직접 골라 설치한다. `main`을 로컬에 있는 merge 대상 branch 이름으로, 파일 경로를 저장소에 맞게 바꾼다. 첫 스펙은 그 branch의 현재 끝에서 읽고, 두 번째 스펙은 head 커밋의 임시 작업 사본에서 읽는다. Orbit 검사의 `--base` 커밋은 정책 명령에 전달되지 않으므로, 대상 branch에 깨는 변경이 이미 있으면 예시가 놓칠 수 있다. 검사 뒤 임시 작업 사본에 새 파일이나 수정한 파일을 남기지 않는다. [oasdiff Git 리비전](https://github.com/oasdiff/oasdiff/blob/main/docs/GIT-REVISION.md)
- 저장소 밖의 신뢰할 수 있는 위치에 내용이 `{}`인 YAML 파일을 미리 만들고, `--config` 뒤의 예시 경로를 그 파일의 절대 경로로 바꾼다. 경로를 감싼 큰따옴표의 JSON 이스케이프(`\"`)를 유지한다. `--config`는 작업 폴더의 기본 설정 탐색을 건너뛴다. 지정한 파일이 없거나 형식이 틀리면 검사가 실패한다. [oasdiff v1.18.1 설정 파일](https://github.com/oasdiff/oasdiff/blob/v1.18.1/docs/CONFIG-FILES.md)
- Windows에서는 C:/경로/oasdiff.yaml처럼 슬래시를 쓰거나 JSON에서 역슬래시를 두 번 써 주세요.
- `--allow-external-refs=false`로 스펙을 읽을 때 외부 참조를 끈다. 이 옵션은 oasdiff 1.18.1 이상에서 Git 기준 스펙에도 적용된다. 차단한 외부 참조가 있으면 검사가 실패한다. [공식 보안 공지](https://github.com/oasdiff/oasdiff/security/advisories/GHSA-2jcc-mxv7-p3f9) · [v1.18.1 릴리스 노트](https://github.com/oasdiff/oasdiff/releases/tag/v1.18.1)
- 기존 `report: "tap"` 명령을 정확히 하나 둔다. 계약 검사는 `report: "none"`으로 종료 코드만 읽는다. 예시에서는 확인된 호환성 파괴가 있을 때 `--fail-on ERR`로 실패한다. 실행 오류도 러너에 실패로 남는다. [oasdiff 호환성 검사](https://github.com/oasdiff/oasdiff/blob/main/docs/BREAKING-CHANGES.md)
- 3단계 제안은 사람이 확인한 뒤 기존 `POST /api/work`로 하위 이슈를 차례로 만들고, 받은 이슈 번호로 앞 관계를 잇는다.

## AI 리뷰 (ORB-13)
읽기 전용을 **플래그가 아니라 구조로** 보장한다 - 에이전트에게 저장소를 주지 않고, 답은 읽기만 하고 실행하지 않는다:
```ts
// src/runner/review.ts:187~242 - 에이전트는 빈 임시 폴더에서 prompt.md 한 장만 본다
let status: AiReview["status"] = "failed";   // D9 가 이 기본값을 succeeded 로 바꿔 해석 실패 테스트가 잡는지 본다
const dir = mkdtempSync(join(tmpdir(), "orbit-review-"));
writeFileSync(join(dir, "prompt.md"), buildPrompt(diff));
const execute = () => runCommand(commandLine, dir, env /* childEnv + 프로파일이 적은 이름만 */, profile.timeoutSec, opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT, opts.onOutput === undefined ? {} : { onFirstStdout: opts.onOutput });
const parsed = parseReviewOutput(structured === null ? stdout : structured.text);   // {"findings":[{"required":bool,"text":str}]} 하나만. 못 읽으면 failed
```
- 상태: `succeeded`(지적 있음/없음)·`failed`(비정상 종료·출력 상한·해석 실패)·`aborted`(시간 초과)·`not-run`(CLI 없음·빈 diff·너무 큰 diff). 사유는 `notRunReason`. **어느 것도 "지적 없음"으로 보지 않는다**
- 진행 단계(#375): 위임·일감의 "리뷰 중" 표시는 셸 시작이 아니라 **리뷰 명령의 첫 표준 출력**(`onOutput` → `runCommand` 의 `onFirstStdout`, 빈 줄은 안 셈)에서 남긴다. 실행이 불확실한 길의 비용은 모름
- 지문: `diffFingerprint` = 고정 diff(`--binary --full-index --no-ext-diff --no-textconv`)의 sha256, `instructionsFingerprint` = 지침 + 프로파일(이름·cli·argv·model, 평문이 아니면 `output`)의 sha256. 바뀌면 지적·무지적 모두 오래됨(#41 에서 내장 `claude`·`codex` 의 argv·output 이, #42 에서 내장 `claude` 의 argv 가 바뀌어, 그 전에 내장 프로파일로 한 리뷰는 업그레이드 뒤 오래됨 - 다시 리뷰한다). **오래됨 기준은 tree·diff 지문·지침 지문뿐**이다 - 같은 diff 에서 base 커밋이 옮겨지거나 amend 되어도, 시간 제한·환경변수 이름이 바뀌어도 오래됨이 아니다(계약 `freshnessOf` 와 같다)
- 상태 선택: 맞는(오래되지 않은) 리뷰 중 **성공한 최신**이 우선 - 나중의 실패가 앞의 유효한 성공을 가리지 않는다(계약 `aiOk` 와 같은 기준). 라벨에 통과·승인됨 말이 없고 지적 없음은 `[지적 없음 · 승인 아님]`
- 에이전트 지정: `<설정 폴더>/agents.json`(+ 내장 `codex`·`claude`, 같은 이름은 설정이 이김 - 내장을 덮어쓴 프로파일은 `output` 을 적어야 사용량을 안다). 명령줄 조각은 `[A-Za-z0-9_@+=:,./\\ -]`(1~200자, `agents.ts:34`) 만 허용하고 cli 는 이름 또는 절대 경로. 부모 환경은 `childEnv` 허용 목록만, 인증 키는 프로파일 `env` 에 이름을 적어야 간다(저장할 땐 가림)
- 사용자 계정 도구 끄기(#42): 리뷰 에이전트에게도 두뇌 칸과 같은 격리를 한다(`isolationArgs`). 실행 파일 이름(경로·확장자·대소문자 무시, `agentFamily`)이 `claude` 면 `--restricted`(설정 파일의 허용 규칙·훅·env·플러그인 안 읽음)·`--strict-mcp-config`(사용자 MCP 서버 안 실음)를 늘 앞에 붙이고(프로파일에 같은 글자가 있어도 - 다른 옵션의 값일 수 있다, #42 r3. 두 번 적어도 claude 는 받는다. 내장은 보이는 도구도 `--tools=Read` 하나), `codex` 면 부를 때마다 `codexIsolation`(`src/brains/codex.ts` - 이 판에 있는 apps·plugins·browser·computer 기능을 끈 뒤 켜진 사용자 MCP 서버만 하나씩 끄고 다시 읽어 확인. 2026-10-15 실측: 격리 없이 입력 53,842 토큰 → 격리 44,308, claude 는 init 의 도구 `Read` 하나·MCP 0·apiKeySource none)을 앞에 붙인다 - 확인 못 하면 에이전트를 부르지 않는다(not-run, 사용량 없음). 이 앞 인자는 지침 지문에 넣지 않는다(사용자 MCP 목록이 바뀌었다고 리뷰가 오래됨이 되지 않게). 프로파일 인자는 앞 인자 뒤에 와서 같은 설정을 다시 켤 수 있으므로, 격리를 되돌리거나 폴더를 넓히는 인자(`REOPEN_FLAGS`, `review.ts:125` - claude: `--mcp-config`·`--settings`·`--setting-sources`·`--plugin-dir`·`--add-dir` / codex: `-c`·`--config`·`--enable`·`-p`·`--profile`·`-C`·`--cd`·`--add-dir`, `=` 꼴 포함)가 있으면 부르지 않는다. 다른 이름의 CLI(래퍼 포함)는 Orbit 이 끄는 법을 몰라 프로파일 주인의 몫이다
- Windows elevated 샌드박스 준비가 실패하면 리뷰 에이전트 설정 `<ORBIT_HOME>/agents.json`(Windows 기본 `%APPDATA%/orbit/agents.json`)의 codex `argv` 맨 앞에 `["-c", "windows.sandbox=unelevated"]`를 넣을 수 있다(격리 약함, Orbit 격리 실행 장소로 치지 않음). 이 정확한 첫 한 쌍만 위 `-c` 차단의 예외이며, 실제 실행 순서는 `codex <isolationArgs> -c windows.sandbox=unelevated exec ...`다. 두뇌 칸 설정은 이 리뷰 프로필에 적용되지 않는다.
- 답 해석은 같은 객체에 같은 키가 두 번 나오면(`{"findings":[필수…],"findings":[]}`) 읽지 못한 답이다 - `JSON.parse` 는 뒤 값만 남겨 앞의 필수 지적이 조용히 사라진다
- 사용량(#41): 내장 프로파일은 구조화 출력이다 - `codex exec --json`(JSONL, 마지막 `agent_message` 가 답 글, `turn.completed.usage`)·`claude --output-format json`(결과 JSON 하나, `result` 가 답 글, `usage`·`total_cost_usd` 는 추정) - 2026-10-15 실측(codex-cli 0.162.1·Claude Code 2.1.300). 읽기 전용 플래그는 그대로다. `agents.json` 프로파일은 `output: "text"|"claude-json"|"codex-jsonl"`(안 적으면 text = 사용량 모름, 모르는 값은 거절). 구조화 출력이 깨지면(JSON 아님·결과 없음·실패 알림·잘림) "지적 없음"이 아니라 failed. 토큰은 필요한 칸이 모두 0 이상 정수일 때만 알고 아니면 모름(0 아님). 리뷰 run(`reviewAsRun`, `web/gitcards.ts`, kind review)은 두뇌 run 과 같은 칸(usage·costUsd·costStatus)에 남겨 원장 `usage_known=1`, 위임 안의 리뷰는 위임 run 사용량에 더한다(리뷰 쪽을 모르면 위임 run 전체가 모름). CLI `review run` 은 사용량 한 줄을 보인다(원장에는 안 남김 - run 이 아님)
- 종료 코드: `review run` 0 = 끝나 기록됨(지적 유무 무관) · 1 = 안 끝남, `review status` 0 = 최신 리뷰가 지적 없음일 때만, 2 = 시작 못 함, 64 = 사용법. AI 가 쓴 글은 터미널에 낼 때 제어 문자를 지운다

## 결정 카드 (ORB-6)
카드는 **저장하지 않고 증거에서 그때그때 만든다**. 발급 때 본 화면(view)과 그 sha256 만 서랍에 남겨, 답이 "무엇을 보고 한 것인지"를 묶는다:
```ts
// src/cli/card.ts - 답은 터미널에서 사람이 직접 칠 때만 신원 확인됨(D6 가 이 토큰을 true 로 바꿔 비대화형 거절 테스트가 잡는지 본다)
const verified = io.interactive === true;
// src/runner/decisions.ts:294 - 접수: 최신 버전·만료 아님·대상 최신·본 화면·선택지·아직 답 없음, 마지막은 배타 생성
if (!exclusiveWrite(fileOf(store, rec.cardId, v.version, "answer"), jsonText(event), o.link)) { /* return refuse("ALREADY_ANSWERED", …) */ }
```
- 저장: `decisions/<card-…>/v<N>.{view,issued,answer,applied,expired}.json`, 이벤트 파일은 읽을 때 `parseDecisionEvent` 로 검사. **손상은 숨기지 않는다** - 못 읽은 파일·발급 이벤트 없는 답·적용·만료·폴더 아닌 카드 항목은 그 카드 `invalid` 로 올라가고, 그 카드는 움직이지 않으며(`CORRUPT`, 종료 2) 게이트 입력에서 **통째로 빠진다**. 한 번 쓴 파일은 덮어쓰지 않는다(`.tmp-*`·`.claim` 은 손상이 아님)
- 발급 순서: view 를 배타 생성한 쪽이 버전 번호를 차지하고 issued 를 마지막에 쓴다. view 만 있는 버전(`rec.incomplete`)은 같은 화면이면 이어서 끝내고 다른 화면이면 건너뛴다. 충돌하면 8번까지(`ISSUE_TRIES`) 다시 읽어 판단(`CONFLICT`)
- 카드 id = `card-` + sha256(변경 id)[:12](`cardIdOf`). 상태: `[열림]`·`[접수됨·적용 전]`·`[적용됨]`·`[만료]`·`[대체됨]`. 화면 해시는 `head` 커밋을 뺀다(같은 tree 의 amend 는 같은 카드 버전)
- 접수 거절 코드: `NO_CARD` `CORRUPT` `NO_VERSION` `NOT_LATEST`(더 새 버전 있음 - 쓴 직후 새 버전이 나왔을 때도, 쓰기에서 졌을 때도). 적용 쓰기에서 졌는데 적용 이벤트가 안 읽히면 `IN_PROGRESS`(표식만 남음) `EXPIRED` `STALE`(대상이 바뀜 → `expired` 기록) `VIEW_CHANGED` `BAD_ANSWER` `ALREADY_ANSWERED`. 접수는 효력이 아니라 기록이다 - `applyAnswer` 가 최신성을 **다시** 조회해 별도 `answer-applied` 를 남기고, 아니면 `expired`. 이미 적용한 답도 지금 대상이 그대로일 때만 `already`, 바뀌었으면 `STALE`(만료를 새로 쓰지 않음). CLI 는 접수·적용 **직전에 변경·정책을 다시 읽는다**(`reread`) - 못 읽으면 거절(저장소 신원 확인이 15초를 넘으면 `UNAVAILABLE`, 종료 2, #397)
- **머지 게이트 입력은 `loadEffectiveDecisionEvents`** - 적용된 답만 넣는다(`v.answer !== null && v.applied !== null` 일 때만 `answer-received` 를 남김, `decisions.ts:355`). 계약 판정은 `answer-applied` 를 읽지 않아서 접수만 된 답이 승인으로 쓰이는 걸 이 걸러내기가 막는다. 입력을 만드는 쪽(ORB-15, `merge/gate.ts:384`)은 `loadDecisionEvents` 를 직접 쓰지 않는다
- 신원: 비대화형(파이프·에이전트가 돌린 명령)은 `--unverified` 없이는 접수 거절(`NOT_INTERACTIVE`, 종료 2). `--unverified` 접수는 `identityVerified: false` 라 계약 판정이 `IDENTITY_UNVERIFIED` 로 보류. 고의 가짜 TTY 는 위협 모델 밖(MINOR)
- 종료 코드: 0 끝남 · 1 규칙상 못 함(`STALE`·`ALREADY_ANSWERED`·`VIEW_CHANGED`·`NOT_LATEST`·`EXPIRED`·`NO_ANSWER`) · 2 시작 못 함(`NO_CARD`·`NO_VERSION`·`CORRUPT`·정책 없음·승인 안 된 저장소·`NOT_INTERACTIVE`·`UNAVAILABLE`) · 64 사용법. `show`·`answer`·`apply` 는 먼저 `expireIfStale` 로 게으르게 만료를 기록한다
- 카드의 AI 필수 지적 수는 머지 게이트처럼 **지금 값과 맞는 리뷰 전부**에서 센다(최신 리뷰 하나만 보면 앞선 열린 필수 지적이 깨끗한 새 리뷰에 가려진다)
- AI 지적의 `resolution`(fixed·accepted)은 `src/runner/resolutions.ts` 가 **따로 배타 생성 기록**으로 남기고(머지 게이트는 `src/merge/records.ts` 로 다시 내보내 씀) 판정 직전에 `withResolutions` 로 리뷰에 겹친다 - 리뷰 원본 파일은 고치지 않는다. 남기는 사람은 세션의 사람이거나 대화형 CLI 일 때만(신원 확인됨), 신원 미확인 처리 기록은 게이트가 쓰지 않는다. 열린 필수 지적이 있으면 카드가 reject 를 추천하고 게이트가 `REQUIRED_FINDING_OPEN` 으로 보류한다
- **사람 검토 기록(human-review, `runner/human-reviews.ts`)은 리뷰(②)를 대신할 뿐 승인(④)이 아니다** - 머지 게이트 PASS 는 계약 PASS + 적용된 결정 카드 승인의 효력 + 계약 밖 막힘 0개일 때만. 카드 답만 넣어 계약을 한 번 더 판정해 승인 칸을 따로 본다(`merge/gate.ts:420`, 남는 이유가 있으면 `NO_APPLIED_APPROVAL`)
- 사람 글 말투(#436): 서버·CLI·merge·push 의 사람용 글 대부분을 해요체로 고쳤다(전부는 아님 - 예: `cli/card.ts:112` "철회됐다"). 오류 코드·판정에 묶인 글은 그대로다. `gateHash`·push `viewHash` 는 이유 글을 담지 않아 이유 글을 고쳐도 해시가 안 바뀐다. 카드 `viewHash`(`card.ts:56`)는 화면 전체(선택지 `OPTIONS` 의 effect 글 포함, "…합니다")를 담으므로 그 글은 그대로 둔다 - 바꾸면 옛 카드가 `VIEW_CHANGED` 가 된다. 갈래표 `docs/research/ux-2026-11/ruler-copy-scope.json`, 시험 `test/web/orb340-terms.test.ts`

## 머지 게이트 · CLI

- 이슈 순서(ORB-474)는 `src/org/order.ts`에서 확인한다. `orderWaits`는 저장소별 위임 run과 기존 이슈 의존을 읽어 앞 이슈가 아직 `done`이 아닌 이슈를 찾는다. 웹 읽기에서는 서버가 그 목록을 일꾼에게 넘기고, 병합 직전에는 DB에서 새로 읽는다.
- `carried`는 위임 commit이 후보에 새로 들어왔는지 세 가지로 확인한다. 위임 commit이 후보와 같거나 후보의 조상인지, 후보가 `orbit/<이슈 ID>` branch의 끝인지, 같은 author 시각의 commit에 같은 변경 내용(`git patch-id --stable`)이 있는지 본다. 머지 대상 branch에 이미 들어간 조상 commit은 제외한다. 확인 결과가 `null`이면 `ORDER_UNKNOWN`으로 HOLD다. 기다리는 이슈를 실은 후보는 `ORDER_WAITING`으로 HOLD이고, CLI는 이유를, 화면은 앞 이슈 제목과 `#/work/<id>` 링크를 보여 준다.
- `gateHash`에는 막힘 정보 중 코드만 들어간다. 같은 코드에서 이유 문장이나 상세 정보만 바뀌면 해시는 같다. 앞 이슈를 끝내고 다시 판정해 막힘 코드가 사라지면 해시도 바뀐다.
- 병합은 저장소(git 공통 폴더 `range.ctx.store.dir`)마다 프로세스 안에서 한 번에 하나(`mergesInProgress`, `merge.ts:78~94`). 겹치면 `CONFLICT` + `MERGE_IN_PROGRESS: …` - 판정이 틀렸다는 뜻이 아니라 "끝난 뒤 다시 눌러 주세요"(#372, `test/merge/gate-targets.test.ts`). 여러 branch·연결 worktree 가 같은 저장소를 쓰므로 경로가 아니라 공통 폴더가 열쇠다
- CLI 도움말(#370): `orbit`·`orbit help` 는 처음 순서(`START`: up → open → 첫 세팅, doctor·down)만, 전체는 `orbit help all`, 묶음은 `orbit help <묶음>`·`orbit <묶음> --help`(`orbit help <모르는 낱말>` 은 종료 0 + 묶음 목록 `unknownGroupText`). 사용법 오류는 그 묶음 사용법만 보이고(전체 100줄 넘게 쏟으면 이유 줄이 밀림), 모르는 명령은 실제 도움말에서 뽑은 비슷한 명령(편집 거리 `min(3, ceil(글자 수/3))` 이하, 3개까지)을 붙인다. 묶음 이름만 치면 "뒤에 할 일을 적어 주세요" + 그 묶음 사용법. 전체 도움말 기준선은 `test/cli/fixtures` 로 지킨다(`test/cli/help.test.ts`·`unknown-command.test.ts`·`repo-guidance.test.ts`)
- 저장소 거절(`NOT_A_REPO`·`NOT_APPROVED`) 뒤에는 `repoRefusalText` 가 "다음:" 명령을 붙인다. Windows 는 세 셸(PowerShell·Git Bash·cmd)에서 같게 읽히는 큰따옴표 꼴(`WIN_DQ_SAFE`)이 아니면 PowerShell 꼴로 적고 그렇다고 밝힌다(안내 글일 뿐 실행하지 않음). JSON 출력과 저장 데이터는 안 바꾼다
```bash
npm run orbit -- help all          # 전체 명령
npm run orbit -- help card         # 묶음 하나
```

## 의존성 & 관계
- 종료 코드: 0 통과 · 1 통과 아님 · 2 실행·발행 못 함(거절 - 규칙이 거절한 값 `BAD_INPUT`·없는 대상·`UNAVAILABLE` 포함) · 64 사용법(모르는 명령·옵션, 빠진 인자, 파서가 아는 선택지 밖 값 `UsageError` - 저장소를 읽기 전에 먼저). `orbit <묶음> --help`·`orbit help <묶음>` 은 그 묶음 사용법만 0(별칭 `work-delegate` 는 `work delegate` 줄)
- 정책 명령은 셸로 실행한다(Windows 의 `npm.cmd`). 샌드박스가 아니다 - 같은 OS 사용자 권한. 그래서 ① 승인한 repo 만 ② 정책은 head 가 아닌 base·고정본 ③ 외부 PR 코드는 돌리지 않는다(격리는 ORB-12)
- 임시 책상: `git worktree add --detach`(훅 끔) + 정책 `borrow` 폴더(`node_modules`)를 junction 으로 연결. 끝나면 worktree **전체를 훑어 모든 연결(검사 대상이 이름을 바꾼 것 포함)을 먼저 끊고** 지운다. **연결을 하나라도 못 끊었으면 아무것도 재귀 삭제하지 않고** 남기며 notes 로 알린다(원본 폴더 보호). 정리 실패는 예외가 아니라 notes(`정리 못 함: …`)다
- 연결한 폴더는 막을 수 없어서 **전후 파일 지문(경로·크기·시각, 최상위 도구 캐시 폴더 `TOOL_CACHE_DIRS` = `.cache`·`.vite`·`.vite-temp`·`.tmp`·`.turbo`·`.parcel-cache` 제외)을 비교**하고, 바뀌었으면 낯선 파일로 적고 `failed` 로 만든다(복구는 못 한다). 서브모듈 변경은 `git status --ignore-submodules=none` 으로 head 의 `ignore = all` 을 무시하고 잡는다
- 영수증은 **마지막에** 확정한다: 변경 기록 → 로그 → 영수증 순서라 로그 저장이 실패하면 통과 영수증이 남지 않는다
- 연결: 웹(ORB-14·27)이 같은 상태기계(`decisions.ts`)를 웹 답으로 쓴다(세션 인증으로 `identityVerified`) / 로컬 머지 게이트(ORB-15, `src/merge/`)가 영수증·AI 리뷰(+ 처리 기록)·사람 검토·`loadEffectiveDecisionEvents` 를 `judgeMergeGate` 에 넣고, 판정 해시(`gateHash`)를 본 사람만 병합한다 - 병합은 임시 worktree 의 `merge --no-ff`(훅 끔) 뒤 결과 tree·부모를 확인하고 `update-ref <ref> <new> <old>`(CAS)로만 대상 branch 를 옮긴다. 자동 머지는 없다
- 병합 뒤 원격 push(ORB-199, D-029, `src/merge/push.ts`): Orbit 병합 기록(`merges/`, `via: orbit-merge`)의 결과 commit 을, 대상 브랜치 끝이 그것과 같고 같은 프로젝트·commit 의 감사 `merge.run`(판정 해시 포함)이 있을 때만 올린다. 어디로는 upstream(`branch.<b>.remote`·`merge`) 또는 하나뿐인 원격의 같은 이름 - 요청에서 원격·브랜치·옵션을 받지 않고 git 설정을 바꾸지 않는다. `ls-remote` 로 **push 주소**의 원격 끝을 읽어 내 commit 의 조상이 아니면 `REMOTE_AHEAD`. 원격 읽기·push 는 일회용 원격 이름(자식 환경 `GIT_CONFIG_*` 로 검증한 push 주소 하나만, git 2.31+)으로만 부르고, push 직전에 무엇·어디로를 다시 계산해 다르면 거절한다(R1). 게이트 통과 근거는 `hasAudit`(조건 조회). 미리 보기(`previewPush`)의 `viewHash`(원격 이름·가린 push 주소·원격 브랜치·commit·원격 끝) 가 다시 계산한 것과 같을 때만 `git push --porcelain --no-follow-tags --recurse-submodules=no <원격> <sha>:refs/heads/<b>` 를 `runArgv` 60초 상한으로(넘으면 `PUSH_TIMEOUT`, 성공 아님). 성공은 종료 0 + porcelain 줄의 flag(공백·`*`·`=`)일 때만. 감사 `merge.push`·`merge.push.refused`(코드). 같은 저장소 동시 push 는 프로세스 안에서만 막는다. 시험 관측 `pushSpawns`
- push 의 자식 git 은 기존 `invocation()` 환경(허용 목록·`GIT_TERMINAL_PROMPT=0`)에 `SSH_AUTH_SOCK` 하나만 더한다(secrets.md) - `GIT_ASKPASS`·`SSH_ASKPASS`·`GIT_SSH_COMMAND` 는 넘기지 않는다. 저장소 훅은 끈다(R2 - `-c core.hooksPath=<빈 폴더>`, 병합과 같은 방식). 미리 보기·CLI 에 "저장소의 pre-push 훅은 실행하지 않아요"
- push 구조(R3 - 목록이 아니라 구조): **네트워크 git(`ls-remote`·`push`)은 Orbit 이 만든 깨끗한 임시 bare 저장소에서 돈다**(`withCleanRepo` - 객체는 `objects/info/alternates` 에 실제 저장소 객체 폴더 절대 경로 한 줄로 빌림, 끝나면 성공·실패·시간 초과 모두 지움). 그래서 실제 저장소의 `.git/config`·worktree 설정·훅·`info/` 를 push 하는 git 이 읽지 않는다 - 저장소가 정한 서명 프로그램(`gpg.program`+`push.gpgSign`)·ssh 명령·자격 증명 도우미·주소 바꾸기·프록시·include 가 닿지 않는다. 사용자 전역·시스템 설정은 그대로 쓰인다. 실제 저장소에서는 네트워크 없는 읽기만(`invocation()` 길) 하고 아무것도 쓰지 않는다. 사전 검사(`readFacts`, 미리 보기·push 직전 둘 다): 설정은 `git config --list -z --show-scope` 를 `parseScopedConfigZ` 로 읽어 범위 판정을 git 에 맡긴다(못 읽으면 `REPO_CONFIG_UNREADABLE`) · 얕은·부분 복제(`--is-shallow-repository`, 저장소 범위 `extensions.partialclone`·`remote.*.promisor`·`partialclonefilter`)는 `REPO_SHAPE_UNSUPPORTED` · 저장소 범위 `url.*.insteadof`·`pushinsteadof` 는 늘 `REPO_CONFIG_UNSAFE`(사람이 본 주소가 눈에 안 띄게 바뀐 것일 수 있음) · 인증·연결을 바꾸는 저장소 범위 키(`REPO_ADVISORY` - `core.sshcommand`·`credential.*`·`http.*` 프록시·인증서·`remote.*.receivepack` 등)도 `REPO_CONFIG_UNSAFE` 로 미리 안내하지만 이것은 **안내일 뿐 보안 경계가 아니다 - 목록에서 빠진 키가 있어도 위험해지지 않는다(그 설정이 안 쓰일 뿐)** · 전역 insteadOf 가 이미 푼 주소에 또 걸리면 `PUSH_URL_UNCLEAR`. git-lfs 는 원격 끝을 읽은 뒤 **올릴 범위**로 판단(`lfsInUse`): 올릴 commit·원격 끝 tree 의 모든 `.gitattributes`, `info/attributes`, `<원격 끝>..<sha>`(원격 끝이 없으면 전체 이력)에서 `.gitattributes` 를 건드린 commit 의 새·옛 내용(`rev-list --full-history` + `diff-tree -m --root`, 상한 200) 중 `filter=lfs` 가 있으면 `LFS_NOT_SUPPORTED`. `.git/lfs`·`lfs.storage`·전역 `filter.lfs.*` 로는 판정하지 않는다. 한계: `.gitattributes` 없이 `info/attributes`·전역 attributes 로만 LFS 를 쓴 과거 이력은 못 잡는다
- push 호환(R4 - 실제 저장소 ↔ 임시 저장소 차이): **형식을 정하는 값은 맞추고, 프로그램 실행·목적지·인증을 바꾸는 값은 가져오지 않는다.** 임시 저장소는 실제 저장소의 객체 형식(`rev-parse --show-object-format`, sha1·sha256)으로 만든다 · Windows 는 `core.longpaths=true` · 상대 로컬 경로 원격(`../r.git`)은 git 이 쓰는 기준(저장소 최상위)으로 절대 경로를 만들어 고정하고 미리 보기·지문·감사에도 그 경로(`pinLocalPath`, 판정은 플랫폼을 인자로 - Windows 만 드라이브 경로·`\`·드라이브 상대 `C:x`(거절) 를 따로 보고, POSIX 의 `C:/x` 는 git 처럼 scp 꼴 원격 · `host:path`·`user@host:path` 는 양쪽 원격) · 모르는 `extensions.*`(허용: objectformat·worktreeconfig·relativeworktrees·refstorage·preciousobjects·noop)·`info/grafts` 는 `REPO_SHAPE_UNSUPPORTED`. LFS 판정의 기준은 **올릴 범위의 blob 가운데 LFS 포인터(1024B 이하 `POINTER_MAX`, **어느 줄이든**(앞뒤 공백·CR 무시) `version https://git-lfs.github.com/spec/`·옛 hawser 로 시작하는 줄과 `oid sha256:<64hex>` 줄 - git-lfs 가 읽는 비정규 포인터까지 넉넉하게, 잘못 잡으면 거절일 뿐이라 그쪽을 고름)가 있는가**(`rangeHasLfsPointer` - `rev-list --objects` → `cat-file --batch-check` → 작은 blob 만 `--batch`, 표준 입력, 객체 50만(`MAX_SCAN_OBJECTS`)·60초 상한, 넘거나 못 읽으면 `LFS_UNVERIFIED` 거절). 어떤 속성 경로(`.gitattributes`·`info/attributes`·`core.attributesFile`)로 LFS 를 썼든 같다. R3 의 속성 파일 검사는 앞의 빠른 사전 거절로 남김
- push 거부 사유(R4b): porcelain 줄의 flag `!` 는 요약 칸의 사유로 나눈다 - `non-fast-forward`·`fetch first`·`stale info` 만 `REMOTE_AHEAD`("원격이 앞서 있어요"), 그 밖(`[remote rejected]` - 보호 브랜치·pre-receive 훅 등)은 `REMOTE_REJECTED`("원격이 push 를 거부했어요: " + 가린 사유 한 줄, `maskedShort`). 화면·CLI 는 코드별 표 없이 서버 글을 그대로 그린다
- push 는 새 바깥 길 - `test/build/egress.test.ts` 의 git 네트워크 표(`GIT_NETWORK`)·`orbit doctor` 바깥 목록("git push(병합 결과 올리기)")·README 에 적혀 있다(셋 중 하나라도 빠지면 그 시험이 실패)

## 변경 시 주의사항
- NEVER 원격 push 를 자동 실행·두뇌·하트비트·위임에서 부르지 않는다(`core/hooks.ts` 등록 금지) · 강제·삭제·태그·mirror 인자를 넣지 않는다 · 원격 주소의 자격 정보·git 출력을 가리지 않고 쓰지 않는다
- NEVER 사람 검토 기록·AI "지적 없음"을 병합 승인으로 치지 않는다 - 승인은 적용된 결정 카드 답만(`src/merge/gate.ts` 의 카드 단독 재판정, `NO_APPLIED_APPROVAL`). 판정 해시를 본 뒤 저장소를 다시 읽어 다른 커밋에 기록·병합하지 않는다(`judgeGate` 가 판정에 쓴 범위를 돌려준다)
- NEVER 쓰기 직전 판정(`mergeNow`·`recordHumanReview`)에 `readOnly`·`fixed` 를 켜지 않는다 - 읽기 길의 git 줄이기는 보여 주기 전용이다. 대상 branch 두 번 읽기를 한 번으로 줄이지 않는다(사이에 옮겨진 대상을 놓친다, #433). 판정 값을 요청 사이에 기억하지 않는다
- NEVER 접수만 된 답(`answer-received` 만 있고 `answer-applied` 없음)을 머지 게이트 입력에 넣지 않는다 - `loadEffectiveDecisionEvents`. 접수와 적용을 합치지 않는다(합치면 접수~적용 사이 push 가 막히지 않는다)
- NEVER 손상된 카드(`invalid`)의 이벤트를 게이트 입력에 일부라도 남기지 않는다 - 읽지 못한 새 버전이 옛 승인을 무효로 한 것일 수 있다. 손상을 미발급·`NO_CARD` 로 둘러대지 않는다. 카드·상태기계 코드에 호스트 단어를 주석에도 쓰지 않는다(시험이 파일 전문을 본다)
- NEVER 결정 답 파일을 덮어쓰지 않는다 - `exclusiveWrite` 로만 만들고 `rename` 으로 바꾸지 않는다(동시 답은 한 건). 접수 거절은 아무것도 쓰지 않는다(만료 기록 제외)
- NEVER 비대화형 CLI 가 `identityVerified: true` 로 답을 접수하게 하지 않는다 - `io.interactive` 는 `process.stdin·stdout isTTY` 에서만 온다. 시험 도구는 `--unverified`
- NEVER 카드 화면 해시에 시각·head 커밋처럼 매번 바뀌는 값을 넣지 않는다(옛 카드·답이 곧바로 `VIEW_CHANGED` 가 된다). 같은 까닭으로 카드 `viewHash` 에 든 글(`OPTIONS` 등)을 말투 손질로 바꾸지 않는다(#436). AI 가 쓴 지적 글은 카드에 싣기 전 제어 문자를 지운다
- NEVER 저장소 신원 확인 시간 초과(`GitError.timedOut`)를 `NOT_A_REPO`·`BAD_REV` 로 바꾸지 않는다 - 모름이라 `UNAVAILABLE`(다시 읽기)이다(#397)
- NEVER AI 리뷰 에이전트에게 저장소(작업 폴더·`.git`)·부모의 토큰 환경변수를 주지 않는다 - 빈 임시 폴더 + `prompt.md` 한 장 + 허용 목록 환경
- NEVER 러너가 부르는 `git diff` 에서 `--no-ext-diff --no-textconv` 를 빼지 않는다 - `patchIdOf`(readContext 가 부름)·`diffOf` 모두. 저장소 설정의 `diff.external`·`diff.<드라이버>.textconv` 프로그램이 리뷰·검사 준비 중에 실행된다(`review-hardening.test.ts` 가 대조까지 막는다)
- NEVER 값 가리기를 원문 문자열 치환만으로 하지 않는다 - 에이전트 답이 JSON 이라 값의 JSON 이스케이프 모양(`"` → `\"`, 중첩될수록 백슬래시가 불어난다)이 로그·중첩 지적에 남는다. `maskSecrets` 가 8겹(`MAX_ESCAPE_DEPTH`)까지 변형을 가린다(깊은 겹의 폭주만 `max(1MiB, 값 길이×4)` 상한으로 막고, 0~2겹은 값이 길어도 버리지 않는다) - 9겹 이상 중첩은 일부러 짜야 나오는 우회라 한계다
- 가림 범위: 원래 비밀 값(위 이스케이프 겹 포함)이 Orbit 자신의 정리·자르기로 노출되지 않게 한다. 정리 앞뒤로 가리고 자르기는 마지막에 하며, 이미 수집 상한에서 잘린 끝의 비밀 접두부도 4자 이상이면 가린다.
- 저장 로그는 줄·JSON 필드로 나누지 않고 원문 전체를 가린다. 모델·도구가 공백·탭·줄바꿈을 바꾸거나 일부만 쓰기·base64·뒤집기 등으로 변형한 값은 일반적으로 보장하지 않는다. 단, Orbit의 정리가 원래 비밀 값을 정확히 되살리면 다시 가린다.
- NEVER 시간 제한 처리를 `close` 이벤트만 기다리게 되돌리지 않는다 - 부모가 먼저 끝나고 자식이 파이프를 쥐면 영원히 안 돌아온다. `KILL_GRACE_MS`(2초) 뒤 파이프를 끊고 반환한다(`proc.test.ts`)
- NEVER AI 출력(지적 텍스트의 명령·패치)을 실행·적용하지 않는다 - 문자열로만 저장하고, 터미널에 낼 때 제어 문자를 지운다
- NEVER 읽지 못한 AI 답·미실행·너무 큰 diff 를 "지적 없음"으로 기록하지 않는다 - `failed`·`not-run` 이다. 새 상태 경로를 만들 때 기본값은 `failed` 다
- NEVER `agents.json` 조각에 셸 메타문자·따옴표를 허용하지 않는다(웹·이슈 글이 명령에 끼는 길). 한 줄도 바깥 글로 명령줄을 만들지 않는다
- NEVER 정책을 head 에서 읽지 않는다 - `resolvePolicy` 는 base blob·고정본만. 읽은 쪽이 틀렸으면 다른 쪽으로 넘어가지 않고 닫힌 채로 실패(`BAD_POLICY`)
- NEVER 검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다 - 허용 목록 + `*TOKEN*`·`*SECRET*`·`*PASSPHRASE*`·`*_URL`·`*_DSN` 등 거름. **러너의 git 호출도 같은 허용 목록 환경**으로 돌린다(head 가 저장소 설정에 심은 `core.fsmonitor` 같은 프로그램이 부모 비밀을 받지 않게). 로그·영수증 `cmd`·낯선 파일 이름도 값 가리기를 거친다(4자 이상 `MIN_SECRET_LENGTH`. 숫자만 된 값도 가린다 - `true`·`false`·`none` 류 낱말만 제외). 비밀 이름 패턴은 `AUTH` 를 잡되 `GIT_AUTHOR_*` 는 빼고 `AUTHORIZATION` 은 잡는다
- NEVER 데몬이 부르는 실행 경로(검사·리뷰·위임·정기 점검·ssh/docker 장소)에 무거운 동기 git·폴더 훑기를 다시 넣지 않는다 - worktree add·remove·prune·status 훑기·diff·add·commit·apply·ls-files·`log -- 파일` 은 `tryGitAsync`/`gitAsync`/`diffOfAsync`, 연결 끊기·지문·비밀 훑기 파일 읽기는 `fs/promises`, 맥락·정책·변경·카드·게이트는 비동기 Git으로 읽는다. `readContextOff`·`issueGitCardOff`는 일꾼에서 같은 Promise 계산을 await하고, 일꾼 실패 시의 inline 대체 경로도 비동기다. 발급 쓰기는 데몬 스레드에 남는다(ORB-79). 동기 git 이 이어지는 동안 데몬 전체(다른 요청·SSE·하트비트)가 몇 초~십수 초 멈췄다(#55 - `gitSpawns.sync` 로 막는 시험: `test/runner/async-git`·`test/delegate/async-git`·`test/heartbeat/watch`·`routines`·`test/exec/run`·`remote`·`test/web/gitcards`). 두 길의 인자·환경 규칙은 `invocation` 하나뿐이다 - 비동기 길만 따로 고치지 않는다. 그래서 `CheckWrap`·실행 장소 감싸개(`LocationWrapper`)는 Promise 를 돌려준다(docker 봉인이 git 목록을 읽는다). docker context 엔진 확인은 `CheckWrap.prepare`(비동기, 감싸개를 고른 트랜잭션 밖 - 부르지 않아도 첫 명령 전에 같은 확인, #59). 일부러 남긴 동기: 저장소 붙이기(`approveRepo`), 위임 기본 branch 선택(`baseOf`)·감시/정기 점검의 짧은 branch 질의. 정책 blob과 위임의 고정 base 객체 확인은 비동기다. 시간 초과·중단 때 트리를 끊는 `taskkill` 은 띄우고 기다리지 않는다(`killTree` - 러너·두뇌, #59). 대신 유예가 지나도 끊기가 끝난 뒤에 돌려주고(장소 정리가 살아 있는 클라이언트보다 먼저 돌지 않게), `runArgv` 는 끊은 자식이 끝났는지 모르면 `UNCONFIRMED_KILL_NOTE` 를 붙여 감싼 검사가 그것을 실행 장소 문제로 친다(정리는 시도하되 믿지 않음, #59 r3). Windows 는 프로세스를 만드는 순간(`spawn`)도 막힌다 - 비동기 API 로도 못 없앤다(보안 프로그램 부하에서 1.85초 실측)
- NEVER git 읽기마다 다른 프로세스(작업 개체 보조 PowerShell·node 실행기)를 더 띄우지 않는다 - `tryGitAsync` 는 git 하나만 띄운다. #79 가 읽기마다 작업 개체를 두자 실제 데몬의 카드·출처·게이트가 두 배 가까이 느려졌다(ORB-176, UAT40 7회차). 취소(데몬 종료) 때는 트리를 끊되(Windows `taskkill /T`, POSIX 프로세스 그룹), Windows 는 전체 종료를 증명하지 못하므로 `GIT_STOP_UNCONFIRMED`(모름)으로 끝낸다 - 확인됨으로 바꾸지 않는다(`git-direct-r176`·`git-cancel-r2`)
- NEVER 기본 base 를 못 찾았을 때 head 를 base 삼아 그 정책을 `protected-base` 로 쓰지 않는다 - `NO_BASE`(`--base` 를 주거나 정책 고정)
- 병합의 마지막 gateHash 확인 뒤에는 기존처럼 작업공간·tip·청결을 동기로 확인하고 권한/승인을 다시 본 즉시 ref 쓰기를 시작한다(ORB-79). 이 보안 구간에 새 await를 넣어 마지막 판정·청결·권한 사이를 벌리지 않는다. 카드/게이트 읽기 계산의 비동기 경로와 구분한다.
- NEVER 같은 CLI 옵션을 두 번 받지 않는다·값 자리에 다음 옵션을 먹지 않는다(`--base` 두 번으로 정책 기준 바꾸기 차단)
- NEVER 종료 코드 0 만으로 `passed` 를 만들지 않는다 - TAP 요약·최소 실행·건너뜀·가려진 실패·낯선 파일을 함께 본다
- NEVER `rmSync(recursive)` 를 연결(junction)이 남은 폴더에 쓰지 않는다
- NEVER git 이 replace refs 를 따르게 하지 않는다 - `tryGit` 환경의 `GIT_NO_REPLACE_OBJECTS=1` 을 빼면 같은 커밋 id 가 판정·검사·리뷰·병합마다 다른 트리를 보일 수 있다(`git-memo.test.ts` replace 반례). 검사·두뇌·보조 자식도 `childEnv` 로 같은 값을 받는다 - 빼면 검사 명령 안의 git 이 바꿔치기한 내용을 읽고 원래 tree 에 통과 영수증이 붙는다(`check.test.ts` replace 반례, Codex r10)
- 한계: Orbit 의 판정은 저장소의 **실제 git 객체** 기준이다 - 사람이 Orbit 밖에서 replace refs 를 따르는 git 으로 직접 병합(`git merge`)한 결과까지는 보장하지 않는다(Orbit 이 하는 병합은 ORB-15 로컬 머지 게이트)
- NEVER git 답 기억(`remembered`)을 그래프·ref·설정에 따라 바뀌는 질문(루트 커밋·merge-base·HEAD·이름 리비전·diff)으로 넓히지 않는다 - 객체 id 로만 묻는 트리·경로 blob·blob 내용만, 바이트 상한 안에서(Codex r9). `readContext({ fixed })` 는 기억이 아니라 **같은 계산 안에서** 방금 고정한 답을 넘기는 것이다 - 요청 사이로 넘기지 않는다(#433)
- 새 문법은 타입 지우기만으로 돌아야 한다(`erasableSyntaxOnly`) - enum·namespace·파라미터 프로퍼티 금지(런처가 `--experimental-strip-types` 로 실행)
- AI 리뷰 한계: 에이전트 CLI 는 사용자가 고른 신뢰된 도구이며 샌드박스가 아니다(같은 OS 사용자 권한). 에이전트도 `HOME`·`USERPROFILE`·`APPDATA` 를 받으므로(자기 인증 파일 `~/.codex`·`~/.claude` 가 필요) 사용자 전역 git·CLI 설정까지 격리되지는 않는다. 검사 러너가 임시 worktree 를 만들 때는 저장소·전역 설정에 정의된 필터 드라이버(`filter.<이름>.smudge`, 예: git-lfs)가 체크아웃 중 실행된다(실측) - git 에 일괄 끄는 스위치가 없고 설정 정의는 사용자 몫이라 한계로 둔다. 우리 보장은 "저장소를 안 줌 · 출력을 실행 안 함 · 정직한 기록" - 쓰기 금지 격리는 ORB-12. 내장 프로파일의 읽기 전용 플래그는 CLI 버전마다 다를 수 있어 실측하지 않은 기본값이다(구조화 출력 모양만 실측). claude 리뷰의 토큰은 `usage` 와 `modelUsage`(보조 모델·하위 에이전트 몫) 합 중 칸마다 큰 쪽이고, `modelUsage` 모양이 이상하거나 답 글이 있는데 입력·출력이 0 이면 모름이다(실측 판에서는 둘이 같았다). 두 칸 모두에 빠진 호출까지는 알 수 없다. 두뇌 칸(`src/brains/claude.ts`)은 아직 `usage` 만 센다
- 두뇌·리뷰·실행 장소의 저장·표시·반환 진단 출구는 알려진 비밀과 기존 JSON 이스케이프 모양의 12자 이상 연속 조각도 가린다. Orbit 수집 상한의 기존 4자 경계 규칙은 유지하며, 그 밖의 12자 미만 조각은 알려진 한계다(12자 미만 비밀은 전체 일치만 가림).
- 범위 밖: 같은 모델·도구에게 그쪽이 보낸 글을 되돌리는 `tool_result` 등은 새 수신자가 없으므로 이 출구 정책의 대상이 아니다.
- 한계: `.npmrc` 같은 파일에 든 토큰은 환경변수가 아니라 가릴 수 없다 · 정상 종료한 명령이 남긴 detached 자식 프로세스는 정리하지 않는다(끝난 뒤 PID 로 죽이면 재사용된 남의 프로세스를 죽일 수 있다) - 그 자식이 **검사가 끝난 뒤** 연결한 폴더를 고치면 탐지하지 못한다(격리·프로세스 그룹은 ORB-12) · 도구 캐시 폴더(`TOOL_CACHE_DIRS`) 안의 변경은 탐지하지 않는다(거짓 실패를 막으려는 선택, 캐시 속 실행 파일을 고의로 바꾸는 것은 못 잡는다) - Windows 에서 임시 폴더를 쥐고 있으면 `정리 못 함` 알림이 뜬다 · 정책 명령은 같은 OS 사용자 권한(샌드박스 아님)
