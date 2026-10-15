# orbit-now — Orbit 자기 자신의 현재 구현·명세 정리 (2026-10-13)

> 레인 목적: 새 방향(brief 6항목)을 붙이기 전에 **이미 있는 부품·데이터 형식·저장 위치·남은 이슈·부딪히는 기존 결정·붙일 이음매**를 한 곳에 모은다.
> 대상 repo `<orbit>` 는 읽기만 했다(빌드·테스트 실행 없음). 예외 1건: 내 PC 의 Node 가 `node:sqlite`+FTS5 를 갖췄는지만 scratchpad 의 별도 스크립트로 확인했다(10장).

## 0. 읽는 법

- **[관찰]** 코드·문서에 그대로 있음(근거 `파일:줄`). **[추론]** 읽고 내가 이어 붙인 판단. **[모름]** 확인 못 함.
- 근거의 `줄` 은 2026-10-13 작업 사본 기준(브랜치 `feat/ORB-6`, 커밋 `da2b977`, 작업 트리 깨끗).
- 약칭: `DE:` = `docs/planning/decisions.md`, `CV5:` = `docs/planning/debate/consensus-v0.5.md`, `RN:` = `.claude/docs/reference/runner.md`, `AR:` = `.claude/docs/reference/architecture.md`, `DC:` = `.claude/docs/reference/domain-contract.md`, `TS:` = `.claude/docs/reference/testing.md`, `PL:` = `docs/planning/orbit-plan-v0.2.md`, `BT:` = `docs/data-boundary/boundary-table.md`.
- verdict 뜻(기존 부품 기준): **adopt** = 새 방향이 거의 그대로 위에 얹힘 / **adapt** = 확장·변경이 필요 / **skip** = 새 방향에서 안 쓰거나 후순위.

---

## 1. 한눈에

| 항목 | 내용 | 근거 |
|---|---|---|
| 정체 | Node 22 + TypeScript 7 ESM, **런타임 의존성 0**(devDependencies 3개: `@types/node`·`tsx`·`typescript`) | `package.json:17-21` |
| 단계 | 0a-2(호스트 독립 로컬 세로 흐름) 진행 중. 합의안 v0.5(2026-09-30)가 현행 기획 | `CLAUDE.md` Project Overview, `CV5:1-30` |
| 코드 규모 [관찰] | `src/` 약 3.8천 줄(계약 963 · 러너 2,382 · CLI 489), 테스트 약 5.9천 줄 (`wc -l`). 테스트 350건(2026-10-01 기준, ORB-6 반영 전후 불명) | `TS:8` |
| 완료 이슈 | ORB-2(0a-1 실험)·3(검사 러너)·4(status 게시, 닫음)·9(경계표)·11(계약)·13(AI 리뷰) | `gh issue list` |
| 코드는 있으나 **main 에 아직 없음** | ORB-6(결정 카드): 커밋 `da2b977`(2026-10-02)이 `feat/ORB-6` 에만 있고 origin 에 push 흔적·PR 없음. 이슈 #6 은 OPEN·`in-progress` | `git branch -a`, `gh pr list` |
| 아직 없음 | ORB-12 위임, ORB-14 localhost 웹, ORB-15 머지 게이트, ORB-10 통합 판정, 1a(ORB-5·7·16), 1b(ORB-8·17·18) | `gh issue view` |
| 실제 저장소 데이터 | 이 PC 에 `.git/orbit/` 도, `%APPDATA%\orbit` 도 **아직 없음** → 아래 JSON 모양은 코드·fixture 에서 도출 | `ls` 결과 |
| 계약에만 있고 러너가 안 쓰는 것 | `HumanReview`, `MergeObservation`, `judgeMergeGate` 호출(결정 카드·AI 리뷰 테스트 제외) — `src/runner`·`src/cli` 어디서도 부르지 않음 [관찰: grep] | `src/**` grep |
| 네트워크 | `src/` 에 `fetch`·`http`·`net` 사용 **0건**. 외부 프로세스는 `spawn`(git·검사 명령·에이전트 CLI)뿐 | grep |
| 스케줄러·타이머 | `src/runner/proc.ts:42-51` 의 명령 제한시간 타이머뿐. **상주 프로세스·주기 실행 없음** — 모든 명령이 한 번 돌고 끝나는 CLI(`src/cli/main.ts:50`) | grep |

---

## 2. 저장 위치 지도 (어디에 무엇이 남나)

| 위치 | 담는 것 | 누가 쓰나 | 근거 |
|---|---|---|---|
| **`ORBIT_HOME`** = `%APPDATA%\orbit`(Windows) / `$XDG_CONFIG_HOME/orbit` / `~/.config/orbit`, `ORBIT_HOME` 환경변수가 이김(절대 경로만) | 내가 정한 것 | `home.ts` | `src/runner/home.ts:6-19` |
| `ORBIT_HOME/config.json` | 승인한 repo 목록 `{schemaVersion:0, repos:[{rootCommit, localName, path, hostUrl, approvedAt}]}` | `orbit repo add` | `src/runner/repos.ts:8-9,68-85` |
| `ORBIT_HOME/pins/<rootCommit>.json` | 사용자가 고정한 정책 파일 **원문 그대로** | `orbit policy pin` | `src/runner/policy.ts:102,136-140` |
| `ORBIT_HOME/agents.json` | AI 리뷰 에이전트 프로파일(내장 `codex`·`claude` 위에 덮어씀) | 사용자가 직접 | `src/runner/agents.ts:21,110-121` |
| 저장소 안 `.orbit/policy.json` | 검사 규칙표. **base 커밋의 것만** 읽음(head 의 것은 무시) | 개발자 | `src/runner/policy.ts:8,119` |
| **`<git 공통 폴더>/orbit/`**(= `.git/orbit/`, worktree 들이 공유) | 증거 서랍 | 러너 | `src/runner/store.ts:9-14` |
| ↳ `receipts/<tree>-<rcpt-…>.json` | `CheckReceipt` | `orbit check run` | `store.ts:23-29` |
| ↳ `reviews/<tree>-<rev-…>.json` | `AiReview` | `orbit review run` | `store.ts:48-53` |
| ↳ `changes/<chg-…>.json` | 최소 `Change`(영수증·리뷰가 가리킬 변경) | 위 둘이 부수적으로 | `store.ts:72-77`, `src/runner/change.ts:6-19` |
| ↳ `logs/<영수증/리뷰 id>.txt` | 비밀 가린 원본 출력 | 위 둘 | `store.ts:79-84` |
| ↳ `decisions/<card-…>/v<N>.{view,issued,answer,applied,expired}.json` (+ `.claim`, `.tmp-*`) | 결정 카드 서랍 | `orbit card …` | `src/runner/decisions.ts:63-66` |
| 임시 책상 `os.tmpdir()/orbit-check-*`, `orbit-review-*` | 검사용 worktree / 에이전트용 빈 폴더 | 끝나면 지움 | `check.ts:98`, `review.ts:129` |

**[관찰] 핵심 성질**: 증거(영수증·리뷰·카드)는 **저장소별**(`.git/orbit`)이고, 사용자 설정은 **PC 전체**(`ORBIT_HOME`)다. 프로젝트·담당 에이전트·일감·예산·기억 같은 **저장소를 가로지르는 것**을 담을 자리는 아직 없다(`OrbitConfig` 는 `repos[]` 뿐: `repos.ts:9`).

**[관찰] 쓰기 규칙**: 한 번 쓴 이벤트·기록은 덮어쓰지 않는다. `atomicWrite`(임시 파일→rename, `fsx.ts:6-17`)와 `exclusiveWrite`(임시 파일→**하드 링크**로 "이미 있으면 거절", 링크 불가 파일시스템이면 `<대상>.claim` 표식을 `wx` 로 만든 뒤 rename, `fsx.ts:26-50`). 잠금 파일·DB 없음. 동시성 보증은 전부 "이미 있으면 false" 한 가지에서 나온다.

---

## 3. 데이터 형식 (공개 계약 + 러너가 실제로 채우는 값)

### 3.0 계약 원칙 [관찰]
- 모든 기록에 `schemaVersion: 0`, **모르는 키·빠진 키 모두 거부**(`src/contract/validate.ts:108-118`), 점수·등급 칸 없음, `"unknown"`(물어봤는데 안 알려 줌) ≠ `null`(해당 없음) (`types.ts:7-10`, `docs/contract-v0.md:10-21`).
- 타입은 별칭·리터럴 유니온·평범한 객체만(클래스·enum 금지). 예외는 `ContractError`(`validate.ts:23-30`).
- 호스트 단어(PR·check run·reaction·MR 등)는 `adapter.ts`·`adapter-validate.ts` 에만. `host-neutral.test.ts` 정규식이 막음(`AR:60`).
- 출처 이름표 5개: `self-reported`·`host-reported`·`ai-suggested`·`human-decision`·`unverified` (`types.ts:12-20`).

### 3.1 Change (`changes/<chg-…>.json`)
```jsonc
{ "schemaVersion": 0,
  "id": "chg-<sha256(루트\n base\n headTree)[:16]>",      // change.ts:9-11 — base 가 id 에 들어간다
  "repo": { "rootCommit": "<40|64 hex>", "localName": "orbit", "hostUrl": null },
  "kind": "local-review-request",                          // 러너는 이것만 만든다. "host-change" 는 계약에만 있음
  "base": { "commit": "<oid>", "tree": "<oid>" },
  "head": { "tree": "<oid>", "commits": ["<oid>"] },       // 같은 tree 로 본 커밋들, 마지막이 최신
  "patchId": "<git patch-id --verbatim> | unknown",
  "adapter": null }
```

### 3.2 CheckReceipt (`receipts/…json`) — `check.ts:189-210` 가 채우는 값
```jsonc
{ "schemaVersion": 0, "id": "rcpt-20261013083000-a1b2c3", "changeId": "chg-…",
  "provenance": "self-reported",
  "subject": { "repo": {…}, "commit": "<head>", "tree": "<head tree>" },
  "policy": { "fingerprint": "blob:<oid> | sha256:<hex>", "source": "protected-base | user-pinned",
              "protection": "tool-path", "minRun": 1, "maxSkipped": 0 },     // policy.ts:104-106
  "scope": ["typecheck", "test", "borrow:node_modules"],                      // 명령 이름 + 연결한 폴더
  "commands": [{ "cmd": "<비밀 가림>", "toolVersion": "npm 10.x | unknown", "exitCode": 0 | "unknown" }],
  "report": { "format": "tap", "parsed": true, "sha256": "<가린 TAP 의 sha256> | null",
              "counts": { "run": 3, "passed": 3, "failed": 0, "skipped": 0 } | "unknown" },
  "maskedFailures": 0 | "unknown",                                            // 종료코드 0 인데 실패 테스트 수
  "worktree": { "clean": true, "strayPaths": [] },                            // 낯선 파일(연결 폴더 제외)
  "runner": { "identityVerified": true },                                     // 검사 전·후 임시 책상 HEAD tree == 영수증 tree
  "result": "passed | failed | unknown | not-run", "at": "<ISO>", "adapter": null }
```
- `result` 기본값은 `"failed"`; 증거가 명시적으로 갖춰질 때만 `"passed"` (`check.ts:181-185`). `unknown`=미검증(0으로 끝났지만 TAP 못 읽음·최소 실행 수 미달·건너뜀 초과·HEAD 이동).
- `format` 은 TAP 을 못 읽어도 `"tap"` 으로 적고 `parsed:false`·`counts:"unknown"` 으로 표현(`check.ts:198-203`). 계약 fixture 의 `fingerprint` 에는 접두사가 없지만 러너는 `blob:`/`sha256:` 접두사를 붙인다(`policy.ts:114,124`).

### 3.3 AiReview (`reviews/…json`) — `review.ts:164-182`
```jsonc
{ "schemaVersion": 0, "id": "rev-20261013083000-a1b2c3", "changeId": "chg-…", "provenance": "ai-suggested",
  "subject": { "repo": {…}, "baseCommit": "…", "headCommit": "…", "tree": "…",
               "diffFingerprint": "sha256:<고정 diff>", "instructionsFingerprint": "sha256:<지침+프로파일>" },
  "agent": { "cli": "codex", "model": "unknown | 설정값" },
  "status": "succeeded | failed | aborted | not-run", "notRunReason": null | "…(비밀 가림)",
  "findings": [{ "id": "f1", "required": true, "text": "…", "resolution": null }],   // resolution: {kind:"fixed|accepted", reason} 를 다는 절차는 아직 없음
  "at": "<ISO>" }
```
- 에이전트의 답 약속: `{"findings":[{"required":bool,"text":str}]}` **하나의 JSON** 만(코드 펜스 하나 허용), 키 중복·여분 키·50개 초과·4000자 초과는 `failed` (`src/runner/review-parse.ts:7-8,42-105`).

### 3.4 결정 카드 서랍 (`decisions/card-<sha256(changeId)[:12]>/`)
- `v<N>.view.json` = `{ "hash": "sha256:…", "view": CardView }` — **사람이 본 화면**과 그 해시(`decisions.ts:40,205`).
- `v<N>.issued.json` = `card-issued` 이벤트: `question` 은 현재 한 가지 `"이 변경을 머지해도 되는지 정해 주세요"`, `options` = `["approve","reject","hold"]` (`card.ts:145`, `decisions.ts:19`).
- `v<N>.answer.json` = `answer-received`(`answer`, `by:{name,identityVerified}`, `channel:"web|cli|host"`, `adapter`), `v<N>.applied.json` = `answer-applied`, `v<N>.expired.json` = `expired`(`reason: StaleReason`).
- `DecisionTarget` = `{repo, baseCommit, headCommit, tree, patchId, policyFingerprint}` — **전부 git 값** (`types.ts:131-138`).
- `CardView` 필드(`card.ts:17-35`): `cardId, changeId, question, repo, base, head(해시에서 제외), tree, patchId, policy{source,fingerprint}, checks{state,label,receiptId,reasons[],staleReason,counts}, ai{state,label,reviewId,total,requiredOpen,staleReason,reason,findings[≤10]}, checkedScope[], gaps[], options[{answer,label,effect}], recommend{answer,reason}`. 해시는 `JSON.stringify({...view, head:""})` 의 sha256 — 시각처럼 변하는 값을 넣지 않는다(`card.ts:48-50`, `RN:125`).
- 상태 글자: `[열림]·[접수됨·적용 전]·[적용됨]·[만료]·[대체됨]` (`decisions.ts:54-61`).

### 3.5 계약에만 있는 것
- `HumanReview`(`types.ts:100-119`): reviewer{name,selfReview,identityVerified}, subject{…patchId, policyFingerprint}, checkedScope, checkReceiptIds[], findings[], verdict approve|reject. 만드는 코드 **없음**.
- `MergeGateInput`(`types.ts:183-194`): change, current, targetRef, expectedTargetOid, requiredScopes[], checks[], aiReviews[], humanReviews[], decisions[]. `MergeObservation`(`types.ts:196-208`): oldOid/newOid/mergedTree/via(`orbit-merge|direct-git|host|unknown`). 만드는 코드 **없음**(ORB-15).
- `HoldReason` 16종(초록 승격 금지 9 + `AI_REVIEW_FAILED·REQUIRED_FINDING_OPEN·REJECTED·RECHECK_REQUIRED·TARGET_MOVED·NO_REVIEW·NO_APPROVAL`) (`types.ts:210-228`), `StaleReason` 7종(`types.ts:121-129`).

### 3.6 설정 파일 모양
- `agents.json` (`agents.ts:85-105`): `{schemaVersion:0, agents:{<name>:{cli, argv[≤32], model|null, env[≤8 대문자], timeoutSec 10..3600}}, default}`. 에이전트 1~16개, 모르는 키 거부. 인자는 `[A-Za-z0-9_@+=:,./\\ -]{1,200}` 만(셸 메타문자·따옴표 거부, `agents.ts:25`), `cli` 는 PATH 이름 또는 절대 경로.
- `.orbit/policy.json` (`policy.ts:50-93`): `{schemaVersion:0, commands:[{name,run(한 줄≤500자),report:"tap|none"}](1~8, tap 정확히 1개), minRun≥1, maxSkipped≥0, timeoutSec(기본 900), borrow[≤8 폴더 한 단계]}`.

---

## 4. 기존 부품별 절

각 절: **무엇을 하나 / 메커니즘 / 공개 함수 / 근거 / 새 방향과의 관계 / 판정 / 함정**.

### P1. 계약 v0 — 양식·검사기 (`src/contract/types.ts`, `validate.ts`, `adapter*.ts`)
- **무엇**: git 객체로 주소를 잡는 기록 양식과, 외부 라이브러리 없이 직접 짠 엄격 검사기.
- **메커니즘**: `obj(spec)` 조합기 하나로 모든 기록을 검사(모르는 키·빠진 칸 거부, 경로가 붙는 `ContractError`) (`validate.ts:103-118`). 호스트 칸은 **데이터 표**(`CHANGE_REF_VARIANTS`·`EVIDENCE_REF_VARIANTS`·`ANSWER_REF_VARIANTS`)로 검사 — 호스트를 늘릴 때 표 한 줄만 추가(`adapter-validate.ts:13-34`, `AR:44`).
- **공개 함수**: `parseChange·parseCheckReceipt·parseAiReview·parseHumanReview·parseDecisionEvent·parseMergeGateInput·parseMergeObservation`(`validate.ts:352-379`), `isOid·isIso`.
- **새 방향 관계**: 새 기록 종류(Task·Project·AgentRun·Budget·SkillProposal·Memory)가 모두 이 틀(schemaVersion·엄격 검사·`unknown`)을 따라야 "같은 영수증·결정 카드" 규격과 어울린다. 단 `DecisionTarget` 이 git 전용이라(아래 P9) git 아닌 결정은 **계약 변경**이 필요하다.
- **판정**: adapt. **함정**: 필드 하나를 바꾸면 fixture 3건·`helpers.ts`·`docs/contract-v0.md`·dev-guide 가 같이 흔들린다(`AR:63`). `channel` 이 `"web"|"cli"|"host"` 닫힌 집합이라 메신저 답을 받으려면 계약을 고쳐야 한다(`types.ts:159`, `validate.ts:282`).

### P2. 유효기간 (`src/contract/freshness.ts`)
- **무엇**: "이 기록이 아직 유효한가". 만료는 **시간이 아니라 내용(tree·diff·지침·정책·patch-id·카드 버전) 기준**.
- **메커니즘**: 기록 종류별 비교 쌍 표. 검사 기록 = `[tree vs resultTree, 정책 지문]`, AI 리뷰 = `[tree vs headTree, diff 지문, 지침 지문]`, 사람 검토·결정 답 = `[patchId, 정책 지문, (base 가 그대로면) tree, 카드 버전]` (`freshness.ts:33-69`). 저장소 identity 다르면 `STALE_TREE`, 비교값에 `"unknown"` 있으면 `STALE_UNKNOWN`. `observeHead` 는 같은 tree 의 새 커밋을 `head.commits` 끝에 붙임(`freshness.ts:10-15`).
- **새 방향 관계**: "tree·정책이 바뀌면 옛 답 만료"를 SI/SM 의 **정책 변경·스킬 변경·예산 변경**에도 쓰려면 비교 대상이 git 값에서 일반 "내용 지문"으로 넓어져야 한다. **SLA 같은 시간 기반 만료는 이 모듈에 개념이 없다**(시각은 최신 답 고르기 순서에만 쓰임: `judge.ts:148`).
- **판정**: adopt(원리) / adapt(대상 일반화·시간 축 별도). **함정**: 새 만료 이유를 `StaleReason` 에 넣으면 `STALE_REASONS`(`validate.ts:158-166`)·`DecisionEvent.expired.reason` 검사까지 같이 고쳐야 한다.

### P3. 도장 판정 (`src/contract/judge.ts`)
- **무엇**: fail-closed 판정. 기본 `"HOLD"`, 모든 조건이 명시적으로 참일 때만 `"PASS"`.
- **메커니즘**: `verdictOf(found)` 는 `found` 가 비었을 때만 PASS (`judge.ts:26-30`, 문자열 `"HOLD"` 는 D7 위반 주입 프로브가 찾는다). `judgeEvidence`(검사 기록 하나: ①~⑥,⑧,⑨, `judge.ts:33-83`)와 `judgeMergeGate`(승인·리뷰·검사 종합, `judge.ts:98-216`). 답은 발급된 최신 카드 버전·같은 대상·미만료·신선일 때만 유효, **카드별 가장 늦은 유효 답 하나**만 승인으로 씀(`judge.ts:119-148`). 거절은 같은 이름의 더 늦은 신원확인 승인만 뒤집음(`judge.ts:166-176`).
- **중요한 틈 [관찰]**: 판정은 `answer-received` 를 승인으로 읽고 `answer-applied` 는 **읽지 않는다**. 그래서 "접수≠적용"은 입력을 만드는 쪽(`loadEffectiveDecisionEvents`)이 걸러서 지킨다(`decisions.ts:348-353`, `RN:106`). 게이트 입력은 반드시 이 함수로 만들어야 한다.
- **새 방향 관계**: 통합 판정(brief 6의 마지막 단계)·머지 게이트·"예산 소진=HOLD" 같은 새 규칙이 모두 이 틀에서 "HoldReason 한 줄 + 불변식 테스트 + 반례 테스트"로 늘어난다. 허용 승인자(조직도)·예산·SLA 를 판정에 넣을 자리는 **없다** — `MergeGateInput` 에 칸이 없다.
- **판정**: adopt. **함정**: 새 HoldReason 을 넣으면 `REASON_ORDER`(`judge.ts:7-24`)·`HoldReason` 타입·invariants 단독 깨뜨리기·counterexamples 공격 시나리오(`TS:83`)를 함께 늘려야 한다.

### P4. 승인 repo 목록·설정 폴더 (`repos.ts`, `home.ts`, `context.ts`)
- **무엇**: 정책 명령은 곧 "내 PC 에서 실행되는 코드"라서 **승인한 repo 에서만** 돌린다. 저장소 identity = 루트 커밋 OID(가장 오래된 루트, 동률이면 작은 OID: `git.ts:66-76`) + 로컬 이름.
- **메커니즘**: `approveRepo`(`repos.ts:68-85`)가 config 를 원자적으로 갱신, `findApproved` 는 rootCommit **와** 정규화한 경로가 모두 같아야 승인(`repos.ts:87-90`). `readContext`(`context.ts:30-82`)가 toplevel→head 커밋→루트·tree→승인 확인→base(기본 origin/HEAD→main→master의 merge-base, 못 찾으면 head 를 base 로 쓰고 `baseFallback`)→patch-id 를 모아 `RepoContext` 를 만든다.
- **새 방향 관계**: "프로젝트마다 담당 에이전트"의 **프로젝트 대장**이 자라날 자리. 단 **프로젝트 ≠ repo** 일 수 있다(SI/SM 고객 프로젝트가 repo 여러 개 — [모름], 11장 질문 1). `OrbitConfig` 에 `projects[]`·`agents[]` 를 더하거나 새 파일을 둔다.
- **판정**: adapt. **함정**: `NO_BASE` — 기본 base 를 못 찾았는데 정책이 base 에서 오면 head 의 정책을 보호된 정책으로 승격하지 않고 거절(`context.ts:88-94`). 담당 에이전트가 새 브랜치를 자동 감시할 때 base 결정 규칙을 프로젝트 설정으로 고정하지 않으면 거절이 잦다.

### P5. 정책 해석 (`policy.ts`)
- **무엇**: 검사 규칙표를 **head 가 못 고치게** 읽는다.
- **메커니즘**: 우선순위 `사용자 고정본(pins/<root>.json) > base 커밋의 .orbit/policy.json`, 읽은 쪽이 틀렸으면 다른 쪽으로 넘어가지 않고 `BAD_POLICY`(닫힌 채 실패), 둘 다 없으면 `NO_POLICY`(`policy.ts:109-128`). 지문: base=`blob:<oid>`, 고정=`sha256:<바이트>`. `headChangesPolicy` 는 head 가 정책을 바꿨는지 **알려 주기만** 한다(`policy.ts:131-133`). `contract.protection` 은 항상 `"tool-path"`.
- **새 방향 관계**: 프로젝트별 정책(고객마다 다른 검사/허용 두뇌/예산)의 모델. 정책이 바뀌면 지문이 바뀌어 **기존 검사·결정 전부 만료**되는 성질(`STALE_POLICY`)을 예산·허용 두뇌에도 그대로 쓰고 싶다면 그 값도 "정책 지문"에 넣어야 한다 — 현재 지문은 검사 파일 하나의 해시다.
- **판정**: adopt(원리)/adapt(범위). **함정**: 새 정책 키를 넣으면 `parsePolicy` 가 모르는 키를 거부하므로(`policy.ts:58`) 오래된 base 의 정책 파일과 새 러너가 어긋난다 — `schemaVersion` 올리는 절차 필요.

### P6. 검사 러너 (`check.ts`, `proc.ts`, `links.ts`, `tap.ts`, `git.ts`)
- **무엇**: 확정 head 커밋을 임시 worktree 에 꺼내 정책대로 직접 돌리고 `CheckReceipt` 한 장을 남김. **종료 코드 0 을 성공으로 치지 않는다**.
- **메커니즘** (`check.ts:77-242`): ① 컨텍스트→정책→변경 기록 ② `git worktree add --detach`(훅 끔 `core.hooksPath=<빈 폴더>`) ③ `borrow` 폴더(`node_modules`)를 junction 으로 연결하고 전후 지문 저장 ④ 허용 목록 환경(`childEnv`)으로 명령을 **셸**로 실행(`proc.ts:40` `spawn(cmd,{shell:true})`) ⑤ 끝난 뒤 HEAD/tree 재확인·`git status --ignore-submodules=none`(낯선 파일)·연결 폴더 지문 비교 ⑥ TAP 은 **원본 stdout** 으로 해석(`# tests = pass+fail+cancelled+skipped+todo` 검증, 요약 중복·불일치·`not ok` 모순이면 읽지 못함: `tap.ts:9-41`), 저장·해시는 가린 텍스트 ⑦ 변경 기록→로그→영수증 순서로 **영수증은 마지막에** 확정 ⑧ 모든 연결을 먼저 끊고 못 끊으면 **아무것도 재귀 삭제하지 않음**(`check.ts:248-268`, `links.ts:11-46`).
- **새 방향 관계**: "새 변경 자동 검사"(brief 2)의 실행 본체. 읽을 곳: 이미 `status.ts statusOf` 가 "이 tree·정책에 최신 영수증이 있나"를 알려 주므로 **중복 실행 억제**의 근거가 된다. 실행 장소(Docker·SSH, brief 4)를 붙이려면 `runCommand`(로컬 spawn)와 worktree 만들기(`check.ts:106`)·junction 연결(`check.ts:113-121`)이 모두 **로컬 파일시스템 가정**이라 추상화가 필요하다.
- **판정**: adopt(자동 검사에 그대로) / adapt(실행 장소 추상화). **함정**: `head 코드를 사용자 권한으로 실행`한다(`RN:114`, `DE:276`). 자동(무인) 실행 대상이 외부 작성 커밋이면 사실상 원격 코드 실행 — 6장 충돌 #B2.

### P7. 비밀·환경 (`secrets.ts`)
- **무엇**: 비밀은 환경변수로만 읽고, 자식 프로세스엔 허용 목록만, 로그엔 값을 남기지 않는다.
- **메커니즘**: `ENV_ALLOW` 27개(PATH·TEMP·HOME·USERPROFILE·APPDATA …: `secrets.ts:5-33`) ∩ ¬`SECRET_NAME` 정규식(TOKEN·SECRET·PASSW·API_KEY·AUTH·`_URL`/`_DSN` 등: `secrets.ts:36-37`)만 통과, `ORBIT_CHECK=1` 표식(`:45-57`). `maskSecrets` 는 값의 JSON 이스케이프 변형을 **8겹**까지 가리고 토큰 모양(ghp_·sk-·AKIA·Bearer …)도 가림(`:68-103`). `readSecret(name)` 은 **`ORBIT_[A-Z0-9_]+` 이름만** 읽는다(`:106-110`). 러너의 `git` 호출도 같은 허용 환경(`git.ts:23-35`).
- **새 방향 관계**: LLM API 키·메신저 봇 토큰·SSH 키·Docker 소켓은 모두 "자식 프로세스에 안 넘길 비밀"이다. 두뇌 칸에서 API 키를 넘기는 유일한 문은 에이전트 프로파일의 `env` 이름 목록(`review.ts:89-100`)이고, Orbit 자체가 읽는 문은 `readSecret("ORBIT_…")` 뿐이다.
- **판정**: adopt. **함정**: 메신저 토큰이 로그·영수증·카드·FTS 기억에 새지 않게 모든 새 저장 경로가 `maskSecrets` 를 거쳐야 한다(`RN:74` "원본에서 파생한 문장을 저장할 때는 늘 가린다").

### P8. 저장소 서랍 (`store.ts`, `fsx.ts`)
- **무엇**: 쓰기 전에 계약 검사기로 검증, 읽을 때 깨진 파일은 **숨기지 않고** `invalid` 로 알림(`store.ts:31-46,55-70`).
- **메커니즘**: 파일명 안전 검사 `isSafeName`(`fsx.ts:53`), 서랍마다 JSON 파일 1개=기록 1개, 목록은 디렉터리 정렬 읽기. **인덱스·질의 없음**.
- **새 방향 관계**: 월간 보고서·SLA·기억 검색·여러 프로젝트 한눈 목록은 "여러 서랍을 가로질러 묻기"가 필요한데 파일 스캔뿐이다. [추론] 기록의 원본은 지금의 JSON 서랍으로 두고, `node:sqlite` 를 **다시 만들 수 있는 읽기용 색인**으로 두면 fail-closed 성질(손상 카드 제외 등)을 안 건드린다.
- **판정**: adapt. **함정**: SQLite 를 원본으로 삼으면 "한 번 쓴 이벤트는 덮어쓰이지 않는다/배타 생성/손상은 숨기지 않는다" 성질을 DB 제약으로 다시 증명해야 한다.

### P9. 결정 카드·접수/적용 상태기계 (`decisions.ts`, `card.ts`, `cli/card.ts`) — ORB-6
- **무엇**: 변경 하나당 카드 하나(카드 id=`card-`+sha256(changeId)[:12], `decisions.ts:21`)를 **증거에서 그때그때 만들어** 사람이 `approve|reject|hold` 로 답. 접수(`answer-received`)와 적용(`answer-applied`)이 **별도 이벤트**.
- **메커니즘**:
  - 발급 `issueCard`(`decisions.ts:187-210`): view 파일을 배타 생성한 쪽이 버전 번호를 차지, issued 이벤트를 마지막에 씀. 같은 화면·같은 내용이면 새 버전 안 만듦(`same`), 멈춘 발급은 같은 화면이면 이어서 끝냄, 충돌 시 8번까지 재시도 → `CONFLICT`.
  - 접수 `receiveAnswer`(`:274-303`) 순서: 카드·버전 → 최신 버전(`NOT_LATEST`) → 만료(`EXPIRED`) → 대상 최신(`STALE`, 만료 이벤트 기록) → **본 화면 해시**(`VIEW_CHANGED`) → 선택지(`BAD_ANSWER`) → 배타 쓰기(`ALREADY_ANSWERED`) → 쓴 뒤 새 버전 나왔는지 재확인.
  - 적용 `applyAnswer`(`:313-346`): 접수된 답을 **다시** 최신성 조회, 유효할 때만 별도 이벤트. 이미 적용한 답도 대상이 바뀌었으면 `STALE`.
  - 만료는 **게으르게**: `show·answer·apply` 때 `expireIfStale`(`:235-245`)이 기록 — 상주 감시 프로세스 없음(`docs/ORB-6-dev-guide.md` 결정 7).
  - 손상: 못 읽은 파일·고아 이벤트·폴더 아닌 항목은 그 카드를 `invalid` 로 올리고 **움직이지 않음**(`CORRUPT`, 종료 2), 게이트 입력에서 **통째로 제외**(`loadEffectiveDecisionEvents`, `decisions.ts:354-372`).
  - 신원: 터미널(stdin·stdout 둘 다 TTY)에서 직접 친 답만 `identityVerified:true`; 비대화형은 `--unverified` 없이 거절(`cli/card.ts:53-56,154`, `cli/run.ts:9`). 누구인지는 `--by` > `git config user.name` > `USERNAME/USER` (`cli/card.ts:145-151`).
  - 추천은 규칙 기반(검사 실패·열린 필수 지적→reject, 빈틈→hold, 아니면 approve 가능 + "AI 지적 없음은 승인 근거 아님": `card.ts:134-139`).
- **공개 함수**: `issueCard·receiveAnswer·applyAnswer·expireIfStale·freshnessOfVersion·loadCard·cardStateOf·listCardIds·loadDecisionEvents·loadEffectiveDecisionEvents·targetOf·cardIdOf`, `assessCard·renderCard·viewHash`.
- **새 방향 관계**: 새 방향의 거의 모든 "사람 부르기"(막힘·예산 소진·스킬 활성화·예산 증액·SLA 예외)가 이 상태기계 위에 **카드 종류를 늘려서** 얹혀야 같은 규격이 된다. 지금은 **카드 종류가 "머지 결정" 하나**(질문 문자열·옵션 상수: `card.ts:37-41,145`)이고 카드 id 가 변경 id 에서 파생되어 **변경 하나에 카드 하나**다. 대상(`DecisionTarget`)이 git 값뿐이라 git 변경이 아닌 결정은 표현 못 한다.
- **판정**: adapt. **함정**: ① `cardId` 가 `changeId`(base 포함, `change.ts:9-11`)에서 오므로 base 가 움직이면 **다른 카드**가 발급된다 — 옛 카드의 승인은 계약상 patch-id 로 게이트에서 살아남을 수 있어(결정 5) 두 카드가 공존한다 [추론: ORB-15 에서 확인 필요]. ② 다시 읽은 뒤~쓰기 사이의 틈은 서랍 단위 잠금이 없어 남는다(`docs/ORB-6-dev-guide.md` 결정 14, 리스크). ③ 다른 프로세스 동시 답 테스트는 타이밍 의존 연기 시험이고 결정적 보증은 배타 생성 단위 시험뿐.

### P10. 에이전트 프로파일 (`agents.ts`) — "두뇌 칸"의 현재 모양
- **무엇**: AI 리뷰를 맡길 CLI 를 이름·명령줄·모델·통과 환경변수·제한시간으로 정의.
- **메커니즘**: `AgentProfile{name, cli, argv[], model|null, env[], timeoutSec}`(`agents.ts:6-17`). 내장 `codex`(`exec --sandbox read-only --skip-git-repo-check`), `claude`(`--allowedTools=Read --disallowedTools=Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch -p`) (`:31-40`) — **읽기 전용 플래그는 CLI 버전마다 다를 수 있어 실측 안 한 기본값**(`RN:140`). 명령줄은 `[cli, ...argv, REVIEW_ENTRY]` 를 OS 별로 인용해 이은 한 줄(`:129-137`); `REVIEW_ENTRY` 는 고정 문장("Read the file prompt.md … Reply with only the JSON object it asks for."). 설정이 틀리면 **통째로 거절**(`parseAgents`). `pickAgent(name ?? default)`.
- **새 방향 관계**: 두뇌 칸의 **씨앗**이다. 지금은 (a) `cli` 만 있어 "프로세스 하나 띄우기" 방식뿐이고, (b) 리뷰 전용(읽기 지침 고정)이며, (c) 호출 규격이 "prompt.md 읽고 JSON 하나 답해라"라서 Hermes/임의 LLM/API 직접 호출은 **프로파일 종류(kind)** 가 하나 더 필요하다. 결과가 `AiReview`·카드로 같은 규격에 합쳐진다는 점은 이미 성립(`review-parse.ts:76-105` 가 두뇌와 무관한 JSON 계약).
- **판정**: adapt. **함정**: 지침 지문이 `{INSTRUCTIONS, REVIEW_ENTRY, name, cli, argv, model}` 해시(`review-parse.ts:33-35`)라 두뇌 종류·엔드포인트·스킬 묶음이 바뀌면 지문에 넣지 않는 한 옛 리뷰가 **오래됨 처리되지 않는다**.

### P11. 읽기 전용 AI 리뷰 (`review.ts`, `review-parse.ts`, `review-status.ts`) — ORB-13
- **무엇**: 고정 diff(`git diff --binary --full-index --no-ext-diff --no-textconv base head`)를 에이전트에게 **읽기만** 시켜 `AiReview` 로 기록. "지적 없음"은 승인이 아니다.
- **메커니즘**: 읽기 전용을 **플래그가 아니라 구조로** — 에이전트는 **저장소가 아닌 빈 임시 폴더**에서 `prompt.md` 한 장만 보고(`review.ts:129-133`), 환경은 허용 목록+프로파일이 적은 이름뿐(`:89-100`), 출력은 **읽기만 하고 실행·적용 안 함**. 상태 기본값 `"failed"`(`:108`): `not-run`(diff 없음/너무 큼 400,000자/CLI 없음/시작 못 함) · `aborted`(시간 초과) · `failed`(비정상 종료·출력 상한 4MiB·해석 실패) · `succeeded`(`{"findings":[]}` 를 명시적으로 받았을 때만 "지적 없음"). `reviewStatusOf`(`review-status.ts:43-65`)는 신선한 리뷰 중 **성공한 최신**을 우선(나중의 실패가 앞의 유효한 성공을 가리지 않게), 라벨 `[지적 없음 · 승인 아님]`.
- **공개 함수**: `runReview·reviewCurrent·reviewStatusOf·parseReviewOutput·buildPrompt·instructionsFingerprint`.
- **새 방향 관계**: "새 변경 자동 검사·리뷰"의 리뷰 본체이자 두뇌 칸 규격의 **출구 규격**(`{"findings":[…]}`). 비용·사용량 칸이 없다(`AiReview` 에 usage 없음). `INSTRUCTIONS` 상수(`review-parse.ts:10-25`)가 지금 Orbit 의 유일한 "스킬"이며, 스킬 자동 개선(brief 4)이 건드릴 자리이자 `instructionsFingerprint` 를 통해 **옛 리뷰를 자동 만료**시키는 이미 있는 장치다.
- **판정**: adopt(출구 규격·상태 기계) / adapt(실행부 `review.ts:124-150` 를 두뇌 종류별로 분기). **함정**: ① 에이전트에게 `HOME/USERPROFILE/APPDATA` 를 준다(자기 인증 파일 때문) → 전역 CLI 설정까지는 격리 안 됨(`RN:140`). ② 저장소 맥락 없는 diff 만 보는 리뷰라 품질 한계(범위 밖 명시). ③ `reviewCurrent`(diff·지침 지문을 채움)와 `buildCurrent`(`"none"` 으로 채움, `context.ts:107-108`)를 혼동하면 ORB-15 에서 모든 AI 리뷰가 `STALE_DIFF` 로 보인다(fail-closed 지만 혼란) [추론].

### P12. 상태 판정기 (`status.ts`)
- 영수증들+현재 값 → `PASS|HOLD|FAILED|UNVERIFIED|NOT_RUN|STALE` (`status.ts:37-62`). 통과 표시는 `judgeEvidence` 가 PASS 일 때만. 글자 라벨 `[통과]` 등(색에 기대지 않음, D-022).
- **새 방향 관계**: 담당 에이전트 대장의 "프로젝트별 상태 기호"를 만들 재료. 판정: adopt.

### P13. CLI (`src/cli/main.ts`, `card.ts`, `common.ts`, `bin/orbit.mjs`)
- **무엇**: `orbit repo add|list`, `policy pin|show`, `check run|status|list`, `review run|status|list`, `card issue|show|list|answer|apply`. 종료 코드 0 통과·1 통과 아님·2 시작 못 함·64 사용법 (`common.ts:2`). 옵션 파서 직접 구현: 같은 옵션 두 번 거절·값 자리에 다음 옵션 못 먹음(`common.ts:12-37`). 런처 `bin/orbit.mjs` 는 `node --experimental-strip-types --disable-warning=ExperimentalWarning src/cli/run.ts` 를 spawn(tsx 불필요, `erasableSyntaxOnly`).
- **새 방향 관계**: 새 그룹(`project`·`agent`·`task`·`heartbeat/daemon`·`budget`·`web`·`gateway`·`skill`)을 같은 틀로 추가. `Io{out,err,cwd,env,now,interactive}` 가 이미 테스트 주입 가능 구조. `main()` 은 **한 번 돌고 끝나는** 함수라 상주 루프는 별도 진입점이 필요.
- **판정**: adapt. **함정**: JSON 출력 모양이 명령마다 손으로 조립(`show()`)돼 있어 새 명령이 늘면 스키마 없이 흩어짐.

### P14. 호스트 어댑터 칸 (`adapter.ts`, `adapter-validate.ts`)
- GitHub(PR·check-run·PRTruth·comment·reaction)·GitLab(MR·pipeline·commit-status·note, API v3/v4/unknown)을 **판별 유니온 + 검사 규칙 표**로(`adapter.ts:7-33`, `adapter-validate.ts:13-34`). PRTruth 는 GitHub 전용 **선택** 증거, 늘 `host-reported`, 혼자서 PASS 불가.
- **새 방향 관계**: 트래커 일감(Jira·GitHub Issues·GitLab Issues)을 **TaskRef 어댑터 표**로 모델링하면 같은 패턴을 재사용. PRTruth 어댑터는 새 방향과 무관 → skip.
- **판정**: adopt(패턴) / skip(PRTruth). **함정**: 구버전 GitLab 의 API 가용성은 [모름](1a probe 대기, ORB-16).

### P15. 데이터 경계표 (`docs/data-boundary/boundary-table.md` + `test/docs/boundary-table.test.ts`)
- **무엇**: 누가 보고·어디에 남고·열쇠는 누가 갖는지 공개 표(v1, 태그+sha256 고정). 로컬 웹·CLI, 에이전트→모델 제공자, GitHub·GitLab 투영, 조직 TLS 검사 장비 4구역. "아직 없는 주체: 중계 서버, Telegram — 만들기 전 이 표를 먼저 갱신"(`BT:100-107`).
- **갱신 규칙**(`BT:131-137`): 구현이 표와 달라지면 **표를 먼저** 고치고 새 태그·새 sha256 으로 다시 고정, 새 주체는 만들기 전에 행을 넣는다.
- **새 방향 관계**: **새 방향의 거의 모든 항목이 이 표의 새 행을 요구한다** — Orbit 자체 LLM API 호출(`BT:67` "Orbit 이 모델 API 키를 받거나 보관할지는 아직 정하지 않았다"), 메신저 게이트웨이, Docker/SSH, 기억 저장소, 고객 데이터 노출 수준. 테스트가 금지어(회사·고객명·장비명·PC 실측값)를 린트한다(`boundary-table.test.ts:245-246` 정규식에 회사명·고객명·장비명 같은 단어) — **SI/SM 시나리오의 고객사 이름을 공개 문서에 쓰면 테스트가 실패**한다.
- **판정**: adapt. **함정**: 표를 고치는 PR 은 사람이 전문을 읽는 절차까지 포함(`CLAUDE.md` Key Rules).

### P16. 테스트·DoD 문화
- `node:test`+`tsx`. 규칙: 기준 PASS 입력에서 한 칸만 깨뜨리는 불변식, 반례 테스트 삭제 금지, `reject:` 접두 거부 케이스 하한, **위반 주입**(`"HOLD"`→`"PASS"`, `result="failed"`→`"passed"`가 테스트를 깨는지), **약화 사본 대조**(고친 줄 하나씩 되돌려 대응 테스트가 실패하는지: ORB-3 14곳, ORB-6 41곳+) (`TS:62-76`).
- **새 방향 관계**: 새 모듈(하트비트·예산·메신저)도 같은 방식의 "fail-closed 증명"이 DoD 가 되어야 한다. 가짜 에이전트(`test/runner/fake-agent.mjs` 모드 20여 종)와 시나리오 헬퍼(`helpers.ts:130-145 cardScenario`)가 통합 판정(ORB-10)과 가짜 두뇌 테스트의 재료.
- **판정**: adopt.

### P17. (미구현) ORB-12 감독 에이전트 위임
- 이슈 범위: 작업 입력(저장소·설명·base·허용 파일/행동·에이전트 CLI) 고정, **doctor**(CLI·버전·인증·네트워크·전송 대상), 별도 worktree 편집·중단·자식 프로세스 종료, 사용자 변경 확인→후보 commit/tree 고정(미추적/미커밋 혼입 시 영수증 거부), 에이전트 없을 때 사람 변경 경로. 인수: 셸 명령 조립 금지·격리 미확인 시 무인 실행 거부·에이전트 없는 환경 완주.
- **새 방향 관계**: **두뇌 칸·담당 에이전트·실행 장소가 이 이슈를 흡수/재정의**한다. 쓰기 가능한 두뇌는 리뷰 프로파일(`REVIEW_ENTRY` 읽기 지침)과 다른 호출 규격이 필요. 판정: adapt(범위 재정의 필요).

### P18. (미구현) ORB-14 localhost 웹
- 범위: 번들 정적 자산, 루프백 바인딩·Host 허용 목록, 일회성 페어링 비밀→세션(HttpOnly·SameSite=Strict), 비안전 메서드+Origin/Host+CSRF, CORS 닫음, CSP, CLI 와 같은 상태기계. 인수: 외부 요청 0건·비인증/교차 출처/잘못된 Host 거부·웹과 CLI 동시 답에서 한 건만 접수 (`CV5:77-87`).
- **새 방향 관계**: 새 방향 6항목에서 **웹이 2단계 병렬**로 이동. 웹 세션이 `identityVerified` 의 새 근거가 된다(지금은 TTY 뿐). 하트비트 상태·예산·담당 에이전트 대장을 보여 줄 화면. 판정: adopt(설계 그대로)/adapt(보여 줄 대상 증가).

### P19. (미구현) ORB-15 로컬 머지 게이트
- 범위: git 만 환경의 로컬 review request, **Orbit 머지 명령**(목표 ref 예상 OID·base/head/tree·diff·정책·기록 버전 재조회 후 판정), 결과 tree 가 바뀌는 병합 재판정, 훅은 보조, 공유 bare repo 서버 측 pre-receive 예제, 신뢰 표시. 인수: 오래된/거절된/미해결 기록으로 머지 거부·사람 검토 기록 형식 빠지면 거부·보호 없는 저장소를 '강제됨' 으로 표시 금지.
- **재료는 이미 있다**: `judgeMergeGate`, `loadReceipts`, `loadReviews`, `loadEffectiveDecisionEvents`, `reviewCurrent`. **없는 것**: `HumanReview` 만드는 절차, AI 지적 `resolution`(fixed|accepted) 다는 절차(`RN:110`), `MergeObservation` 기록, `requiredScopes` 출처(정책 명령 이름으로 추정 [모름]).
- **판정**: adopt.

### P20. (미구현) ORB-10 통합 판정
- ORB-3~6 산출물을 같은 head·tree·정책·근거 계약으로 통합, 재현 목록(최종 편집 뒤 재실행·head/tree 일치·정책/head 변경의 오래됨·실패/미실행·카드 만료/중복·접수/적용). 후행: 1a ORB-7. 판정: adapt(새 방향의 "통합 판정"과 합쳐짐).

---

## 5. 남은 이슈 범위 (gh issue list --state all, 2026-10-13)

| # | 제목 | 상태 | 새 방향과의 관계 |
|---|---|---|---|
| 1 | [0a] 반증 시험과 차이분 시제품 (에픽) | OPEN | 종료 판정 묶음 |
| 2 | [0a-1] PRTruth 대 Checks | CLOSED | 결과: PRTruth 5/7·Checks 4/7 둘 다 불합격(`CV5:5`) |
| 3 | [0a-2] 고정 tree 로컬 검사·E1/E2 영수증 | CLOSED(PR #23) | P6 |
| 4 | [0a-2] commit status 게시 | CLOSED(합의안 v0.5 로 제외) | — |
| 5 | [1a] git 범위·GitHub PR·구버전 GitLab MR 입력 | OPEN | 호스트 어댑터 |
| 6 | [0a-2] 결정 카드·중복 거부·tree 만료·접수/적용 | OPEN(`in-progress`, 코드는 `feat/ORB-6` 에만) | P9. 이슈 본문 일부가 GitHub 카드 전제 그대로(배너로 격하 표기) |
| 7 | [1a] GitHub·구버전 GitLab 에서 Action 없이 로컬 AI 리뷰·검사·결정 | OPEN | 본문에 Telegram·중계 전제 잔존 |
| 8 | [1b] 네 환경·에이전트 유무·오프라인 설치/효용 | OPEN | 하위 이슈는 1a 실측 뒤 |
| 9 | [0a] 데이터 경계표 | CLOSED(PR #22) | P15 |
| 10 | [0a-2] git만·인터넷 차단 웹+CLI·위임/대체·AI 리뷰·E1/E2 통합 판정 | OPEN | P20 |
| 11 | [0a-2] git 객체 중심 계약 | CLOSED(PR #20) | P1~P3 |
| 12 | [0a-2] 감독 에이전트 위임·worktree 후보 고정·중단/권한 | OPEN | P17 — 두뇌 칸/실행 장소가 흡수 |
| 13 | [0a-2] 읽기 전용 로컬 AI 리뷰 | CLOSED(PR #24) | P11 |
| 14 | [0a-2] 번들 localhost 웹과 세션 인증·CSRF/Host 거부 | OPEN | P18 |
| 15 | [0a-2] 로컬 머지 게이트 | OPEN | P19 |
| 16 | [1a] GitLab 버전 감지·v3/v4 capability probe | OPEN | 호스트 어댑터 |
| 17 | [1b] 외부 인터넷 없는 배포물 설치·doctor·무텔레메트리 | OPEN | **새 방향의 외부 연결 부품(LLM API·메신저)이 "0건" 인수조건과 충돌 가능** |
| 18 | [1b] 실제 구버전 자체 설치 GitLab 접근과 네 환경 합격 | OPEN | 환경 접근 [모름] |

**[관찰] 이슈에 없는 것**(새 방향이 전부 신규): 프로젝트 대장·담당 에이전트·일감 저장소·하트비트·예산·조직도/목표·기억·스킬·메신저·실행 장소·Hermes 두뇌·SI/SM 시나리오. 기존 이슈 순서(메모리의 "다음: 12·14→6→15→10", `CV5:107-114` 슬라이스 표)에 이 항목들을 끼우려면 이슈 재편과 합의안 개정이 필요하다.

---

## 6. 새 방향(brief 6항목) × 부딪히는 기존 결정

범례 — **충돌**: 문장을 그대로 두면 새 방향을 못 한다(개정 필요). **조건부**: 조건을 걸면 양립. **정합**: 오히려 뒷받침. 결정 문서는 사용자 승인 없이 못 고친다(`CLAUDE.md` Key Rules) — 아래는 **개정 후보 목록**이지 수정이 아니다. 개정 표기는 "YYYY-MM-DD 변경" 덧붙임이고 원문은 남긴다.

### A. 두뇌 끼우는 칸 (brief 1: claude-code·codex CLI / Hermes+아무 LLM / Orbit 자체 최소 두뇌(LLM API 직접))

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| A1 | D-005 (`DE:156`, v0.4) | "에이전트를 직접 만들지 않는 원칙은 유지한다." | **충돌** | "자체 최소 두뇌"를 *도구 사용·파일 수정·재시도가 없는 단발 호출*로 한정하면 D-005 원문(`DE:161` "에이전트의 두뇌(도구 사용·파일 수정·재시도)를 직접 만들지 않는다")의 괄호 정의와 양립. 개정 문구 필요 |
| A2 | D-005 (`DE:166`) | "모델은 Claude·OpenAI 계열로 한정된다. 다른 모델이 꼭 필요해지면 그때 자체 두뇌를 더한다." | **정합(문을 열어 둠)** | 'Hermes+아무 LLM' 이 곧 "다른 모델" 조건. 승인 후 개정 근거로 인용 가능 |
| A3 | D-005 v0.5 (`DE:154`) | "MVP 러너는 사용자가 선택한 기존 에이전트 CLI에 로컬 작업을 맡기고 …" | 조건부 | CLI 두뇌는 이대로. 비-CLI 두뇌 추가는 "MVP" 범위 해석을 넓히는 개정 |
| A4 | D-003 (`DE:125`, `DE:113`) | "Orbit은 로그인 토큰을 읽거나 저장하거나 중계하지 않는다." / "Orbit은 로그인을 제공하거나 토큰을 저장하지 않는다(원칙 유지)." | **조건부** | LLM API 키는 `ORBIT_…` **환경변수로만**(`secrets.ts:106-110`), 파일 저장·중계 금지면 양립. `BT:67` 이 이미 "Orbit 이 모델 API 키를 받거나 보관할지는 아직 정하지 않았다" 로 열어 둠 |
| A5 | D-008 v0.5 (`DE:244`) | "에이전트 CLI가 코드/프롬프트를 외부 모델 또는 사내 프록시에 보낼 수 있음을 실행 전에 밝히고 전송 대상·허용 여부를 진단한다." | 조건부 | Orbit 이 직접 보내는 주체가 되므로 doctor 진단·**프로젝트별 허용 두뇌 목록** 필요. 기본값 규칙 `DE:255` "회사 프로젝트는 숨김" 을 두뇌 선택에도 적용 |
| A6 | 합의안 2장 원칙 5 (`CV5:29`) | "기본 흐름과 설치는 외부 네트워크를 요구하지 않는다 … 호스트 어댑터·에이전트의 허용된 통신(외부 모델·사내 프록시 등)은 선택이며, 실행 전에 전송 대상을 진단·고지한다." | 정합 | 두뇌 칸이 *선택*이고 로컬 엔드포인트(자체 호스팅 LLM)를 허용하면 폐쇄망과 양립 |
| A7 | D-009 v0.5 (`DE:274`) / 합의안 5장 (`CV5:74`) | "리뷰 에이전트는 읽기 전용이며 push/게시/승인은 못 한다." | 정합(단 도구 쓰는 Hermes 는 별도) | API 두뇌는 구조적으로 읽기 전용. **도구를 쓰는 에이전트형 두뇌(Hermes)** 는 CLI 와 같은 격리 요구(저장소 안 줌 or 격리 실행) 적용 |
| A8 | CLAUDE.md Key Rules "런타임 의존성 0" | — | 조건부 | `fetch` 직접 호출은 OK, SDK 도입 금지 |

### B. 프로젝트마다 담당 에이전트 (brief 2: 자동 검사·리뷰 / 트래커 일감 위임 / 알림 / 정기 점검)

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| B1 | D-007 v0.3 (`DE:221-222`) | "일을 시작시키는 것은 두 가지뿐이다: 권한자(GitHub triage 이상)의 라벨·배정, 또는 연결된 본인의 폰 맡기기." / "외부인이 쓴 이슈는 자동으로 시작하지 않는다." | **충돌** (트래커 일감 *자동 집어* 위임) | "권한자가 담당 에이전트에게 배정한 일감만"으로 한정하는 개정 + `DE:217` "외부 PR·댓글은 작업 명령이 아니라 비신뢰 자료다" 유지 |
| B2 | D-009 v0.1 보강 (`DE:276`) + 합의안 9장 "뺀다" (`CV5:119`) | "러너 밖 PR의 코드는 로컬에서 실행하지 않는다 … 로컬 게이트도 head 코드를 사용자 권한으로 실행하기 때문이다." / "격리 없는 무인 실행 · 외부 PR/MR 코드 자동 실행 · 자동 push·머지·배포" | **충돌** (하트비트가 새 커밋을 자동 검사) | 자동 검사 대상을 *사용자 본인이 만든 로컬 브랜치/커밋*으로 한정하거나 격리 실행(Docker) 뒤에서만 허용. 근거 [관찰]: 정책 명령은 셸로, head 코드를 실행(`RN:114`, `proc.ts:40`) |
| B3 | D-009 v0.3 (`DE:290`) | "무인 실행은 에이전트 종류가 아니라, 시험으로 확인된 격리가 있을 때만 연다. 격리가 없으면 PC 앞 감독 모드만 쓴다." | **충돌** (무인 위임) | 격리 진단(ORB-12/1b)이 선행. `DE:279` "감독 실행은 되지만 무인 자격은 없다" 가 이 PC 의 현재 실측 |
| B4 | 합의안 9장 "나중" (`CV5:120`) | "무인 에이전트 · 자동 이슈 수집 · … · 자동 착수 조절." | **충돌** | 합의안 개정 사항(사용자 승인) |
| B5 | D-019 v0.4 (`DE:550-551`), v0.5 (`DE:547`) | "자동 착수 조절은 실제 검토 대기와 잘못된 지연을 측정한 뒤에 연다." / "근거: 수요를 재기 전에 스케줄러를 만들면 1인 개발의 구현 범위가 커진다." / "묶음 알림과 자동 착수 조절은 실제 검토 대기 데이터 뒤에 판단한다." | **충돌** (하트비트=스케줄러) | 하트비트를 "감시·알림(착수는 사람)"으로 먼저 좁히고, 자동 착수/예산 연동은 데이터 쌓인 뒤로 — 또는 D-019 개정 |
| B6 | D-002 v0.5 (`DE:89`) / D-004 (`DE:148`) | "확인 범위와 빈틈이 붙은 결정은 로컬 웹·CLI의 한 행동 목록에 나온다." / "(보고는 조용히, 결정만 호출)" | 조건부 | 막힘·만료·빌드깨짐·예산소진 *알림*을 **결정 카드 종류**(조치 필요) 또는 **조용한 묶음(digest)** 으로 분류. 호출 수 상한(`DE:555`)에 포함 |
| B7 | D-004 v0.3 (`DE:136`) | "프로젝트별 에이전트 방은 뒤로 미룬 후보로 옮긴다." | 정합 | 이번 방향이 그 후보를 되살림. 개정 근거로 인용 |
| B8 | 합의안 6장 (`CV5:84`) | "웹은 작업 시작·중단, 후보 검사·리뷰 요청, 결정 입력만 한다. 임의 셸·임의 경로 실행 API 는 없다." | 정합 | 하트비트 제어 API 도 같은 제한 |
| B9 | ORB-6 설계 결정 7 (`docs/ORB-6-dev-guide.md`) | "기록은 접근할 때 게으르게 하고 … 별도 감시 프로세스 없이도 옛 답이 효력을 못 가진다" | 정합 | 하트비트는 *만료를 일찍 알리는* 용도일 뿐 효력은 계속 판정 시점이 정함 → 데몬이 죽어도 안전(fail-closed) |

### C. Paperclip 에서 (brief 3: 하트비트, 예산·비용 한도, 조직도·역할, 목표→일감)

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| C1 | (하트비트) | B5 와 같음 | 충돌 | B5 |
| C2 | D-005 (`DE:165`) | "Orbit은 모델 사용량을 대신 내거나 되팔지 않는다(D-003 근거와 같음)." | 정합 | 예산은 *기록·한도*이지 대납이 아님. 단 D-019 "예산"은 **사람 주의력 호출 수**(`DE:555` "하루 비긴급 호출 상한")이고 비용 예산과 이름이 같아 혼동 위험 → 용어 분리 |
| C3 | 계약 `AiReview` (`types.ts:80-98`) | — | 조건부 | 사용량(usage) 칸 없음. CLI 두뇌는 사용량을 안 알려 줄 수 있음 → `"unknown"` 규칙 + *예산 미상=멈춤*(fail-closed). 계약 변경 없이 `logs/` 옆 별도 장부로 시작 가능 [추론] |
| C4 | D-001 v0.5 (`DE:77`) | "설계 기준은 독립 개발자와 소규모 팀이다. 첫 검증은 단일 설치·단일 결정 작성자로 좁히되 GitHub 계정을 전제하지 않는다." | **충돌** (조직도·역할=여러 결정 작성자) | D-001 개정. 근거: `PL:34` "팀원 누구나 승인, 세부 권한은 과도하게 확장하지 않음", 반대로 `PL:440` "팀 권한의 복잡한 계층화"는 첫 버전에서 하지 않을 것 |
| C5 | D-001 (`DE:83`) | "팀 기능과 공용 QA 조율은 첫 버전의 차별점이 아니다." | 충돌 | 〃 |
| C6 | 계약 신원 (`types.ts:105,158`, `cli/card.ts:145-151`) | — | 조건부 | 신원은 `name`(+TTY 확인)뿐, **역할/허용 승인자 개념 없음**. 판정은 이름이 같은지만 봄(`judge.ts:166-176`). 이음매는 `loadEffectiveDecisionEvents`(권한 없는 승인 걸러내기)가 가장 안전 [추론] |
| C7 | D-007 v0.5 (`DE:213`) | "업무 원본은 기존 트래커가 있으면 거기에 두고, 없으면 사용자가 로컬에서 지정한 git 범위다." | **충돌** (Orbit 자체 *일감 저장소*) | 원문 `DE:226` "트래커가 없는 프로젝트만 Orbit 기본 목록이 원본이다" 로 되돌리는 개정. `DE:234` "원본은 정보 종류마다 하나다 … 트래커에는 요약과 링크만 남긴다" → 일감 저장소는 트래커 내용을 복제하지 않고 *링크+Orbit 실행 상태*만 |

### D. Hermes 에서 (brief 4: 메신저 게이트웨이, 프로젝트별 기억(node:sqlite FTS), 스킬 자동 생성·개선, 여러 실행 장소)

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| D1 | D-004 v0.5 (`DE:132`) / D-016 v0.5 (`DE:457`) | "메신저·폰·푸시는 MVP 검증 뒤로 미룬다." / "텔레그램은 후속이다." | **충돌** | "켜고 끄는 부품, 기본 꺼짐"으로 두면 폐쇄망 요구와 양립. 개정 필요 |
| D2 | D-003 (`DE:115,118`) | "러너는 메신저에 직접 붙지 않고, Orbit 중계에만 바깥 방향으로 연결한다." / "이 PC의 회사망이 텔레그램을 막는다(… 실측)" | 조건부 | 중계 없는 직접 붙임이면 D-003 v0.3 문장 개정. 회사망 차단은 이 PC 한정 실측 |
| D3 | 합의안 9장 (`CV5:120`) + 경계표 (`BT:100-105`, `BT:137`) | "Cloudflare 중계·텔레그램·폰·원격 접근 …" / "아직 없는 주체 … 만들기 전 이 표를 먼저 갱신" | **절차 충돌** | 코드 전에 경계표 새 행+새 태그·sha256 |
| D4 | D-008 v0.3 (`DE:254-257`) | "메신저 노출은 숨김 / 제목 / 요약+버튼 세 단계다." / "버튼은 영향이 낮은 답만 받는다 … '접수'와 '적용'을 구분한다." / "머지·배포는 웹이나 GitHub에서 다시 확인한다." | 정합 | 메신저 답은 `identityVerified` 기본 미확인 → 머지 승인으로는 `IDENTITY_UNVERIFIED` 보류(`judge.ts:181-183`)가 설계 의도와 일치 |
| D5 | 계약 `channel` (`types.ts:159`) | `"web" \| "cli" \| "host"` | 조건부 | 메신저 채널값 추가 = 계약 변경(`validate.ts:282` 동반) |
| D6 | D-011 v0.5 (`DE:333`) | "MVP 기억은 로컬 결정 이벤트와 현재 유효한 결정 조회까지만 둔다. 위키·기기 간 암호화 동기화는 후속이다." | **충돌** (FTS 기억) | 개정 필요. 원형(`DE:346`)은 "Karpathy식 LLM 위키 … 목차(index.md), 추가만 하는 기록(log.md) … 폴더 자체를 git으로 버전 관리" — **파일 위키 vs SQLite** 선택이 열려 있음 |
| D7 | D-011 v0.3 (`DE:337-340`) | "같은 프로젝트의 다음 작업에는 현재 유효한 결정만 넘긴다. / 일회성 답은 규칙으로 자동 승격하지 않는다. / … 기억은 종류(선호·결정·관측)와 출처·범위·재검토 조건을 가진다." | 정합 | 기억 레코드 모델(종류·출처·범위·재검토 조건)의 이미 정해진 틀 |
| D8 | D-020 (`DE:587`) | "다른 프로젝트의 결정은 넘기지 않는다(1b 종료 조건: 넘어간 사례 0건)." | 정합(필수 제약) | FTS 검색은 **프로젝트 경계 필터가 구조적으로 강제**돼야 함 — SI/SM 고객 간 누설 방지 |
| D9 | D-011 (`DE:348`) | "repo의 CLAUDE.md·AGENTS.md는 Orbit이 건드리지 않는다." | 정합(제약) | 스킬/기억 주입은 repo 파일 수정이 아니라 *러너가 에이전트에 전달*하는 방식으로 |
| D10 | D-006 (`DE:200`) / D-014 (`DE:416`) | "안내 = 범용 스킬 한 벌 … 러너가 각 에이전트가 읽는 자리에 넣어 준다." / "caseworker의 다음 큰 버전이 Orbit의 범용 스킬(SKILL.md)이 된다." | 정합 | 스킬 묶음 개념은 이미 있음. *자동 생성·개선*이 신규 |
| D11 | 합의안 9장 "뺀다" (`CV5:119`), `RN:130` | "AI 출력 자동 실행·게시" / "NEVER AI 출력(지적 텍스트의 명령·패치)을 실행·적용하지 않는다" | **조건부** | 스킬 *제안*=데이터 저장, **활성화는 사람 승인(결정 카드)** 후에만 → 양립. 활성 스킬 해시를 `instructionsFingerprint` 에 넣으면 옛 리뷰가 자동 만료 |
| D12 | D-009 v0.3 (`DE:293-294`), v0.5 (`DE:274`) | "Windows에서는 WSL2를 먼저 시험한다. Codex elevated 샌드박스와 컨테이너도 같은 시험을 통과하면 자격을 준다." / "격리 진단은 1b로 앞당긴다. WSL2·컨테이너 실행 지원의 범위는 진단 결과를 보고 정한다." / "worktree는 보안 샌드박스가 아니므로 … 무인 권한은 격리 검증 뒤에 연다." | **정합(시기만 앞당김)** | Docker 실행 장소는 격리 진단의 산물. 단 `DE:433` "WSL은 켜져 있지만(기본 버전 2) 설치된 배포판이 없다. Docker는 없다." — **이 회사 PC 에선 Docker 시험 불가** [관찰] |
| D13 | D-003 v0.1 (`DE:117`) | "Orbit은 에이전트 실행을 호스팅하지 않는다." | 조건부 | SSH/Docker "실행 장소"는 *사용자 소유 장소에 보내 실행*이므로 호스팅은 아님. 단 원격 비밀(SSH 키·Docker 소켓) 보관 방침이 D-003 "토큰 저장 안 함"과 부딪힘 |

### E. 첫 대표 시나리오: SI/SM 팀 (brief 5)

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| E1 | D-001 (`DE:80`) | "검토한 대안: 개발 대행·SI 팀(Claude 권장안), 웹·앱·API 운영 제품팀" | 이력 | 최초에 Claude 가 권장했으나 사용자가 1인 개발자를 고름. 이번이 그 선택의 사용자 번복 — D-001 개정으로 기록 |
| E2 | D-001 v0.5 (`DE:77`) | "단일 설치·단일 결정 작성자" | 충돌 | C4 |
| E3 | D-015 v0.3 (`DE:429`) | "회사 Jira·Jenkins·Linear 연동은 고정 2단계가 아니라 후속 후보로 둔다." | 조건부 | SM 의 장애/변경 요청 입력은 대개 트래커. 트래커 어댑터가 *없는* 상태(1a 도 GitHub·GitLab 만) — 일감 입력은 수동/파일 입력부터 |
| E4 | 계약 만료 규칙 (`DC:12` 결정 1) | "만료는 **내용(tree) 기준**" | 개념 공백 | **SLA 는 시간 기반**. 현재 시간 기반 만료·기한 개념은 어디에도 없음(시각은 최신 답 고르기에만: `judge.ts:148`) |
| E5 | D-020 (`DE:587`) | "다른 프로젝트의 결정은 넘기지 않는다" | 정합(핵심 제약) | 고객 간 데이터 분리. 보고서·기억·메신저 어디서든 |
| E6 | D-008 v0.3 (`DE:255`) | "기본값: 개인 프로젝트는 … 요약+버튼, 회사 프로젝트는 숨김." | 정합 | 프로젝트별 노출 수준·허용 두뇌 = 고객 계약 비밀 대응 |
| E7 | D-021 (`DE:591`, `DE:598`) | "사람 시간·도구 전환은 기술 통계로만 남긴다." | 조건부 | "공수(투입 시간)" 집계는 새 개념. 측정 단위·누가 입력하는지 정의 필요 |
| E8 | 경계표 금지어 (`boundary-table.test.ts:245-246`) | 회사명·고객명·장비명 같은 단어 | 절차 | 공개 repo 문서·테스트에 고객/회사명 금지 → 시나리오 문서는 비공개 위치나 일반명사로 |

### F. 순서·범위 (brief 6)

| # | 결정(위치) | 인용 | 정도 | 해소 방향 |
|---|---|---|---|---|
| F1 | D-017 v0.5 (`DE:474`) | "0a-2에서 로컬 웹+CLI·감독 위임·읽기 전용 AI 리뷰·직접 검사·결정을 완주하고, 1a에서 GitHub/구버전 GitLab을 어댑터로, 1b에서 네 환경·에이전트 유무·오프라인 설치를 실증한다." | **충돌** | 새 기반(대장·일감·하트비트·예산·기억·스킬·메신저·실행장소·Hermes)이 이 단계표에 없음 → 슬라이스 개정 |
| F2 | 합의안 8장 슬라이스 (`CV5:112`) | 0a-2 종료조건: "인터넷 차단 git repo 에서 사람 변경을 고정 tree 로 검사 … 머지 시도 거부, 결과 tree 가 바뀌는 병합 경로의 재판정을 재현" | 조건부 | 종료조건 자체는 유지 가능, 도달 경로가 바뀜 |
| F3 | D-021 v0.5 (`DE:591`) | "0a-2는 Action 없이 E1·E2·정상 대조군과 AI 리뷰의 지적/무지적/미실행을 로컬에서 반증한다." | 정합(제약) | 범위를 늘려도 반증 시험이 약해지면 안 됨 |
| F4 | 시장 지도 (`docs/research/market-map.md:34,42`) | "범용 러너 자체는 차별점이 아니다." / "Orbit이 세션 관리로 경쟁하면 안 된다." | 경고 | 담당 에이전트·하트비트는 세션 관리로 흘러가기 쉬움. 차별점=증거 범위·빈틈이 붙은 *효력 있는 결정* 을 유지 |
| F5 | D-023 (`DE:645`) | "Orbit은 가칭이다. 첫 공개(1b) 전에 새 이름을 확정한다." | 무관(주의) | 같은 이름 제품 constellation-works/orbit 존재 |
| F6 | D-012 v0.5 (`DE:355`) | "MVP 는 자동 머지·배포를 하지 않는다." | 정합 | SM 의 변경 요청 반영도 이 선 유지 |

**요약 [추론]**: 직접 개정이 필요한 결정은 **D-001·D-003(일부)·D-004·D-005·D-007·D-009(무인/자동 검사 범위)·D-011·D-016·D-017·D-019**, 합의안 9장의 "뺀다/나중" 목록, 경계표 전면 갱신. 그대로 지키면 새 방향의 안전장치가 되는 것: **D-006·D-008·D-009(격리 선행)·D-012·D-018·D-020(프로젝트 간 누설 0)·D-021**.

---

## 7. 이음매 지도 — 새 방향을 어디에 붙이나

| 새 방향 | 붙일 자리 (모듈·함수) | 이유·근거 | 새로 필요한 것 |
|---|---|---|---|
| **두뇌 칸** | `agents.ts` `AgentProfile`(6-17)·`parseOne`(55-80)·`commandLineOf`(135-137) + `review.ts` 실행 블록(124-150) | 지금 "프로세스 하나 띄워 `CommandResult` 받기" 한 곳(`runCommand`, `proc.ts:4,28`)에 결합. 두뇌 종류별 실행기를 같은 `CommandResult` 모양으로 돌려주면 뒤(해석→`AiReview`→카드)는 그대로 | `kind: "cli"\|"api"\|…` 필드, `BrainRunner` 인터페이스, 비밀 주입 규칙, 쓰기용(위임) 호출 규격 |
| 〃 지문 | `review-parse.ts:33-35 instructionsFingerprint` | 두뇌 종류·엔드포인트·모델·스킬 묶음이 지문에 들어가야 변경 시 옛 리뷰가 자동 `STALE_INSTRUCTIONS` | 지문 입력 확장 |
| 〃 결과 규격 | `review-parse.ts:76-105 parseReviewOutput` | 두뇌와 무관한 `{"findings":[…]}` — 모든 두뇌가 이 출구를 맞추면 "같은 영수증·결정 카드" | 위임(편집) 결과의 출구 규격은 별도(ORB-12) |
| **담당 에이전트·프로젝트 대장** | `repos.ts` `OrbitConfig`(9)·`approveRepo`(68-85) 또는 `ORBIT_HOME` 새 파일 | 승인 repo(rootCommit) 가 이미 프로젝트 키 후보 | `projects[]`·`agents[]`, 프로젝트=여러 repo 가능성 |
| **자동 검사·리뷰 파이프라인** | `readContext`→`runCheck`→`runReview`→`assessCard`→`issueCard` | 이미 한 줄로 이어진 체인. 멱등성: `changeOf` id(`change.ts:9`)=루트·base·head tree, `statusOf`/`reviewStatusOf` 로 "이미 최신 근거 있음" 판정, `issueCard` 는 같은 화면이면 `same`(`decisions.ts:203`) | 새 head 감지(트리거), 단일 비행 보증(`exclusiveWrite` `.claim` 활용 가능: `fsx.ts:26-50`) |
| **하트비트** | 새 상주 진입점(예: `src/cli` 신규 그룹 + 신규 모듈). `main()`(`main.ts:50`)은 일회성 | 지금 상주 코드 0. 틱에서 `listCardIds`+`expireIfStale`(`decisions.ts:73,235`)로 만료를 *일찍* 기록하는 것은 안전(게으른 만료와 같은 함수) | 틱 스케줄·종료 처리(Windows 자식 정리: `proc.ts:10-21 killTree`), 상태 파일 |
| **일감 저장소** | 새 서랍(`store.ts:9-14` 와 같은 규칙) + 어댑터 표 패턴(`adapter-validate.ts:13-34`) | `Change` 는 "git 범위" 단위 — 그 위의 Task(출처: 트래커 링크/로컬)가 연결 | `Task` 양식(schemaVersion·엄격 검사), `TaskRef` 어댑터 표 |
| **예산** | `proc.ts` 결과·`review.ts` 로그 옆 별도 장부 | `AiReview`/`CommandResult` 에 사용량 칸 없음 → 계약 변경 없이 시작 가능 [추론] | 단위(토큰/호출/시간/원) 결정, `"unknown"`=멈춤 규칙, `HoldReason` 추가 여부 |
| **조직도·역할** | `decisions.ts loadEffectiveDecisionEvents`(354-372) 또는 접수 전 검사(`receiveAnswer` 앞) | 이미 "적용된 답만" 거르는 곳 — "허용 승인자만" 걸러내기를 같은 자리에서(계약 무수정) [추론] | 명단 파일, 신원 증명(웹 세션 ORB-14) |
| **웹(ORB-14)** | `receiveAnswer`/`applyAnswer`/`assessCard` 그대로 호출, `Io.interactive`(`common.ts:5`) 자리에 세션 신원 | `RN:118` 이 이미 이 용도로 설계 | HTTP 서버·세션·CSRF — 의존성 0 이므로 `node:http` |
| **머지 게이트(ORB-15)** | `judgeMergeGate` + `loadReceipts·loadReviews·loadEffectiveDecisionEvents` + `reviewCurrent` | 입력 재료 전부 존재 | `HumanReview` 생성, `resolution` 다는 절차, `MergeObservation`, `requiredScopes` 출처 |
| **스킬** | `review-parse.ts INSTRUCTIONS`(10-25) → 외부 스킬 파일 로딩, 활성화 = 카드 | 지금 유일한 "스킬"이 코드 상수. 지문으로 만료 연동 | 스킬 상태(제안→승인→활성), 카드 종류 "skill-activation", **git 이 아닌 대상** 표현 |
| **기억(FTS)** | 새 모듈 + `ORBIT_HOME` 또는 프로젝트 서랍 | 10장 실측: 이 PC 에서 `node:sqlite` FTS5·trigram 동작 | 색인=파생물(재생성 가능), 프로젝트 필터 강제, 마스킹 후 저장 |
| **메신저 게이트웨이** | 새 모듈: 보내기(카드→`renderCard` 변형, 노출 수준 3단계) + 받기(→`receiveAnswer`, `channel` 신규, `identityVerified:false`) | `renderCard`(`card.ts:173-205`)가 이미 "고정 순서 글" 투영 | 계약 `channel` 확장, 경계표 새 행, 토큰=`ORBIT_…` 환경변수 |
| **실행 장소(Docker·SSH)** | `proc.ts runCommand`·`check.ts:98-130`(worktree 만들기·junction·명령 실행·재확인) | 현재 전부 로컬 가정 | `Executor` 인터페이스(준비→실행→결과→정리), 원격에서 tree 동일성 재확인(`identityVerified`), 비밀 전달 규칙 |
| **통합 판정(ORB-10)** | `test/runner/helpers.ts cardScenario`(130-145)·`fake-agent.mjs` | 통합 시나리오 재료 | 가짜 Hermes/API 두뇌 모드, 시간 흐름 주입(`now`) |

---

## 8. 새 방향이 지켜야 할 불변식 (CLAUDE.md Key Rules + 코드에서 확인)

1. **판정 기본값 HOLD, `unknown`≠PASS** — 새 규칙·새 상태 경로의 기본값은 닫힘(`failed`/`HOLD`). (`judge.ts:27`, `check.ts:182`, `review.ts:108`)
2. **접수≠적용** — 접수만 된 답을 게이트 입력에 넣지 않는다. 비대화형 CLI 가 신원 확인됨으로 접수하지 못하게. 답 파일 덮어쓰기 금지. (`RN:121-125`)
3. **정책은 head 에서 읽지 않는다** — base 또는 사용자 고정본. 읽은 쪽이 틀리면 다른 쪽으로 넘어가지 않음. (`policy.ts:109-128`)
4. **비밀을 자식 프로세스에 안 넘긴다** — 허용 목록 환경 + 이름 거름 + 값 가리기. Orbit 이 읽는 비밀은 `ORBIT_…` 환경변수뿐. (`secrets.ts`)
5. **AI 출력은 실행·적용하지 않는다**, 읽지 못한 답/미실행/너무 큰 diff 를 "지적 없음"으로 기록하지 않는다. (`RN:130-131`)
6. **손상은 숨기지 않는다** — 읽지 못한 카드는 통째로 게이트에서 빠진다.
7. **런타임 의존성 0, 계약에 클래스·enum 금지, 지울 수 있는 문법만(`erasableSyntaxOnly`)** — 런처가 타입 지우기만으로 실행. (`build-config.md`)
8. **계약 핵심 4파일에 호스트 단어 금지**, 카드·상태기계 코드에는 주석에도 호스트 단어 금지(테스트가 전문 검사). (`RN:122`)
9. **`decisions.md` 는 사용자 승인 없이 못 고친다**, main 직접 커밋 금지, 테스트를 약하게 고쳐 초록 만들기 금지.

---

## 9. 함정·관찰 모음 (코드와 문서 사이)

1. **[관찰] ORB-6 은 main 에 없다.** CLAUDE.md·`RN`·`AR` 은 ORB-6 을 "있다"로 서술하지만 코드는 `feat/ORB-6` 한 커밋에만. 새 작업의 기준 브랜치를 정하기 전에 ORB-6 머지 여부를 확인해야 한다.
2. **[관찰] 계약의 `judgeMergeGate` 는 러너·CLI 어디서도 호출되지 않는다**(테스트 제외). 즉 "머지 게이트 fail-closed" 는 *순수 함수 수준에서만* 증명돼 있고 *제품 수준*에서는 ORB-15 대기.
3. **[관찰] 카드 종류는 "머지 결정" 하나**(`card.ts:145`, ORB-6 가이드 "범위 밖": 카드 종류 확장). 카드 id 는 변경 id 에서 파생(`decisions.ts:21`) → 변경이 아닌 대상은 id 규칙부터 새로 필요.
4. **[관찰] `DecisionTarget`·`Subject`·`Current` 모두 git 전용**. 새 방향의 비-git 결정(예산 증액·스킬 활성·SLA 예외)을 같은 `DecisionEvent` 로 담으려면 `target` 일반화(계약 변경, `schemaVersion` 처리)가 불가피하다. 우회로 "가짜 변경"을 만들면 `freshnessOf` 의 의미가 흐려진다.
5. **[관찰] 시간 기반 개념 부재**: 만료=내용, 최신 답=`Date.parse(at)` 비교(`judge.ts:148,169,171`). 여러 머신(SSH 실행 장소)이 끼면 시계 어긋남이 "가장 늦은 답"을 바꿀 수 있다 [추론].
6. **[관찰] `agents.json` 은 엄격 거부형**이라 새 키(kind 등)를 추가하면 옛 러너가 설정 전체를 거절한다(`agents.ts:58,85-105`) — 버전 올리는 절차 필요.
7. **[관찰] 내장 `codex`·`claude` 프로파일의 읽기 전용 플래그는 실측 안 한 기본값**(`RN:140`). 두뇌 칸을 넓히면 "읽기 전용"의 근거는 플래그가 아니라 *저장소를 안 주는 구조*여야 한다.
8. **[관찰] 자동 검사의 위험은 `정책 명령 = head 코드 실행`**(`RN:114`). 하트비트가 팀원 커밋(fetch)을 검사하면 무인 원격 코드 실행.
9. **[관찰] 하드 링크 실패 폴백**(`.claim` 표식)이 있다 — 표식만 남고 대상이 없으면 "이미 처리 중"으로 영구 거절(수동으로 표식 삭제 안내). 상주 데몬이 쓰다 죽으면 같은 상태가 생길 수 있다.
10. **[관찰] 경계표 린트가 회사명 등 단어를 막는다** — SI/SM 대표 시나리오의 실제 고객명을 공개 문서에 넣지 말 것.
11. **[관찰] 이슈 본문 중 #6·#7·#10 에 GitHub 카드·Telegram·중계 전제가 남아 있다**(v0.5 재편 배너로 "격하" 표기). 새 방향 이슈를 만들 때 그대로 복사하면 옛 전제가 되살아난다.
12. **[관찰] 문서 우선순위**: `decisions.md` > `orbit-plan-v0.2.md`(`DE:4`). 기획서 v0.2 는 클라우드 웹 전제(Jenkins QA 배포 대기열 등)라 이미 다수 대체됐다 — 예산·상태 축 표(`PL:359,361-388`)처럼 *재사용 가능한 부분만* 참고.
13. **[추론] cardId 가 base 를 포함한 changeId 에서 오므로** base 이동 후엔 새 카드가 생기고 옛 카드의 승인은 patch-id 규칙(결정 5)으로 게이트에서 살아남는다. 의도라면 문서화, 아니라면 ORB-15 에서 정리.

---

## 10. 실측 메모 — `node:sqlite` (기억 FTS 후보)

내 PC Node `v22.23.3` 에서 scratchpad 스크립트로 확인(대상 repo 코드 아님):
- `import { DatabaseSync } from "node:sqlite"` → **플래그 없이 동작**, `sqlite_version() = 3.51.3`, 출력에 `ExperimentalWarning: SQLite is an experimental feature …` (런처가 이미 `--disable-warning=ExperimentalWarning` 을 줌: `bin/orbit.mjs:7`).
- `fts5` 가상 테이블 생성·`MATCH` OK(`unicode61`), **`tokenize='trigram'` 도 OK**(한글 부분 문자열 `'장애대'` 검색 가능).
- **[모름]**: ① 플래그 없이 쓸 수 있는 **최소 Node 22.x 버전**(`package.json` 의 `engines.node >=22` 는 이를 보장하지 않을 수 있음) ② 다른 OS/Node 빌드에서도 FTS5·trigram 이 켜져 있는지 ③ 실험 API 라 마이너 업데이트에서 바뀔 가능성.

---

## 11. 열린 질문 / 모름

1. **프로젝트 = repo 인가?** SI/SM 고객 프로젝트는 repo 여러 개일 수 있다. 현재 키는 `RepoIdentity`(루트 커밋). 프로젝트 대장은 repo 묶음을 허용해야 하는가?
2. **계약 v1 이냐, 새 이벤트 계열이냐?** 비-git 결정을 `DecisionEvent` 의 `target` 일반화(계약 변경)로 풀지, 별도 이벤트 계열(계약 무수정)로 풀지.
3. **하트비트의 거처**: `orbit web serve` 프로세스 안인가, 별도 `orbit daemon` 인가. 둘 다 Windows 에서 자식 프로세스 정리(`taskkill /T /F`)·재시작 안전성을 새로 설계해야 한다. 합의안 6장은 "매 실행 일회성 페어링 비밀"을 전제한다(`CV5:81`).
4. **예산의 단위와 출처**: 토큰? 호출 수? 시간? 돈? CLI 두뇌는 사용량을 안 알려 줄 수 있다 → "unknown=멈춤" 이 현실적인지.
5. **자동 검사의 신뢰 경계**: 어떤 커밋을 자동 검사해도 되나(사용자 본인 로컬 브랜치만? 특정 작성자? 격리 실행 후에만?).
6. **SLA·공수·월간 보고의 진짜 데이터 원천**: 트래커(Jira 등)에서 읽나, Orbit 에 입력하나. 트래커 어댑터는 현재 0개.
7. **허용 승인자 모델**: 이름 문자열 기반 신원(`by.name`)으로 조직도를 감당할 수 있나(웹 세션 ORB-14 의존).
8. **메신저 직접 연결의 위치**: 중계 서버 없이 러너가 직접 붙는 모델(D-003 v0.3 문장과 상충)로 가는가. 이 회사망은 텔레그램 차단(2026-09-30 실측, `DE:118`) → 다른 메신저 후보 [모름].
9. **Docker/SSH 실측 불가 환경**: 이 PC 에는 Docker 없음(`DE:433`) → 실행 장소 검증을 어디서 하나(다른 PC? 가짜 실행기?).
10. **Orbit 내부 가이드 갱신 부담**: `CLAUDE.md`·reference 5종·경계표·계약 해설·dev-guide 가 서로 인용하므로 새 부품마다 동기 갱신 필요(`TS`/`RN` "갱신 트리거").
11. **ORB-6 머지 전에 새 작업을 시작하는가**(9장 #1).

---

## 12. 부록 — 공개 함수 한눈 목록

| 모듈 | 공개 |
|---|---|
| `contract/validate` | `parseChange·parseCheckReceipt·parseAiReview·parseHumanReview·parseDecisionEvent·parseMergeGateInput·parseMergeObservation·ContractError·isOid·isIso` |
| `contract/freshness` | `observeHead·freshnessOf·sameRepo` |
| `contract/judge` | `judgeEvidence·judgeMergeGate` |
| `runner/git` | `git·tryGit·toplevel·commonDir·resolveCommit·treeOf·rootCommit·blobOid·blobText·patchIdOf·diffOf·remoteUrl·defaultBase·sha256` |
| `runner/repos·home·context` | `approveRepo·readConfig·findApproved·identityOf·orbitHome·readContext·resolvePolicyFor·buildCurrent` |
| `runner/policy` | `parsePolicy·resolvePolicy·pinPolicy·headChangesPolicy·pinPath·POLICY_PATH` |
| `runner/check·status·tap·links·proc` | `runCheck·statusOf·parseTap·removeLinks·snapshotDir·diffSnapshots·runCommand` |
| `runner/secrets` | `childEnv·secretValues·maskSecrets·readSecret·isSecretName·ENV_ALLOW` |
| `runner/store·fsx·change` | `storeFor·saveReceipt·loadReceipts·saveReview·loadReviews·saveChange·saveLog·atomicWrite·exclusiveWrite·isSafeName·changeOf` |
| `runner/agents·review·review-parse·review-status` | `parseAgents·loadAgents·pickAgent·commandLineOf·BUILTIN_AGENTS·REVIEW_ENTRY·runReview·reviewCurrent·buildPrompt·parseReviewOutput·instructionsFingerprint·reviewStatusOf` |
| `runner/decisions·card` | `issueCard·receiveAnswer·applyAnswer·expireIfStale·freshnessOfVersion·loadCard·listCardIds·cardStateOf·loadDecisionEvents·loadEffectiveDecisionEvents·cardIdOf·targetOf·ANSWERS·assessCard·renderCard·viewHash` |
| `cli` | `main(argv, io)`, `cardMain`, `parseArgs`, `EXIT`, `Io{out,err,cwd,env,now,interactive}` |

### 근거 색인 (주요 문서)
- 결정: `docs/planning/decisions.md` (D-001~D-023, 상단 개정 절 6-73)
- 현행 기획: `docs/planning/debate/consensus-v0.5.md` (2장 원칙 19-30, 4장 머지 게이트 46-67, 5장 위임 69-75, 6장 웹 77-87, 8장 슬라이스 107-114, 9장 범위 116-120, 13장 미해결 191-200)
- 이슈 가이드: `docs/ORB-3-dev-guide.md`, `ORB-6-dev-guide.md`, `ORB-11-dev-guide.md`, `ORB-13-dev-guide.md` (결정 표·DoD·리스크)
- 참조: `.claude/docs/reference/{runner,architecture,domain-contract,testing,workflow,build-config}.md`
- 계약 해설(사람용): `docs/contract-v0.md`; 데이터 경계표: `docs/data-boundary/boundary-table.md`
- 시장·기획 배경: `docs/research/market-map.md`, `docs/research/dots-benchmark.md`, `docs/planning/orbit-plan-v0.2.md`(재사용 가능 부분: 상태 축 표 361-388, 구현 구조 390-405, 우선순위/하지 않을 것 407-441)
