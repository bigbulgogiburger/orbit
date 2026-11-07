# ORB-149 개발 가이드 — 위임이 고른 리뷰 프로필의 최신 리뷰를 카드·게이트가 '오래됨'으로 보는 문제

> **한 줄로(ELI5)**: 리뷰는 "claude 선생님"이 했는데 채점표(카드·머지 게이트)는 늘 "codex 선생님" 이름으로 확인해서, 방금 받은 리뷰를 "옛날 거"라고 본다. 이름을 따로 말하지 않으면 **이 변경의 리뷰를 실제로 한 선생님**으로 확인하게 바꾼다. 그리고 카드가 **다른 변경**의 리뷰를 보고 흔들리지 않게 한다.
>
> 고칠 곳은 `src/runner/`(카드·프로필 고르기)와 `src/merge/gate.ts`(게이트) 두 층뿐이다. 계약(`src/contract/`)·화면(`ui/`)·웹 라우트는 그대로 둔다. 웹·위임·감시 가지는 모두 이름 없이 `assessCard`·`judgeGate` 를 부르므로 이 두 곳을 고치면 같이 고쳐진다.

## 요구

| # | 요구(검증 가능한 문장) | 근거 | DoD |
|---|---|---|---|
| R1 | 프로필 이름 없이 부른 카드 발급(`issueGitCard` → `assessCard(ctx, home)`)은 **이 변경(changeId)의 리뷰 중 `subject.instructionsFingerprint` 가 지금 설정된 프로필(내장 + `agents.json`) 하나와 같은 가장 최근 리뷰**의 프로필로 최신 여부를 본다. 기본 `codex` 이고 `claude` 로 만든 최신 리뷰면 카드 AI 상태는 `[오래됨]` 이 아니고 AI 관련 빈틈이 없다. | ORB-149 수정 방향 1 · 확정 결정 1 · 수정 방향 6(a) | D2, D6 |
| R2 | 이름 없는 화면 카드(GET `/card`)·화면 머지 게이트(GET `/merge-gate`)·병합(POST `/merge`)도 R1 과 같은 규칙을 쓴다. 이름 없는 게이트는 `STALE` 이 아니고, 카드 승인을 적용한 뒤 `PASS` 다. | ORB-149 수정 방향 1 · 확정 결정 1 · 수정 방향 6(b) | D2, D6 |
| R3 | 이 변경의 리뷰 중 지문이 지금 설정된 프로필과 맞는 것이 없으면 기본 프로필로 본다. `claude` 프로필 설정(argv 등)을 바꾸면 옛 `claude` 리뷰는 다시 `STALE_INSTRUCTIONS` 다(fail-closed). | 수정 방향 1 · 확정 결정 4 · 수정 방향 6(c) | D5 |
| R4 | 이름을 명시하면(CLI `--agent`, API `agent`) 그 프로필만으로 최신 여부를 본다 — 지금 동작 그대로. `--agent codex` 이면 `claude` 리뷰는 여전히 오래됨이고, 모르는 이름은 지금처럼 `BAD_INPUT`(게이트)·`[알 수 없음]`(카드). | 수정 방향 2 · 확정 결정 1 · 수정 방향 6(d) | D5 |
| R5 | 고른 프로필이 아닌 **다른 설정된 프로필**로 봤을 때 최신인 이 변경의 리뷰에 열린 필수 지적이 있으면 가리지 않는다 — 게이트는 blocker `OTHER_PROFILE_FINDING_OPEN` 으로 보류하고 `evidence.openFindings` 에 그 지적을 보이며, 카드는 빈틈 한 줄로 보인다. 이름을 명시한 경로에도 똑같이 적용한다(보류만 늘린다). | 수정 방향 4 · 확정 결정 2 · 수정 방향 6(e) | D2, D8, D9 |
| R6 | 카드의 AI 상태·사유·`reviewId` 는 같은 저장소 identity 의 이 변경 리뷰가 하나라도 있으면 그 리뷰만 보고 정한다. 하나도 없으면 기존처럼 저장소 전체 리뷰로 상태를 계산한다. 프로필 선택·다른 프로필 열린 지적과 게이트의 선택 입력도 같은 identity 의 이 변경 리뷰만 본다. 검사 영수증 계산은 main 그대로다. | 수정 방향 5 · 확정 결정 5 · 후속 결정 3 · 리뷰 BLOCK 보완 | D2, D3, D7, D15, D16, D17 |
| R7 | 자기 리뷰가 있는 카드 X 는 그 리뷰가 fresh 또는 설정 변경으로 STALE 인 두 경우 모두, 다른 변경 Y 의 더 새 리뷰·검사 기록이 생겨도 `ai`(state·staleReason·reviewId)·`viewHash` 가 그대로다. 검사는 main 기준으로 X 의 최신 영수증을 사용한다. | ORB-149 추가 관측 · 수정 방향 6(f) · 후속 결정 3 | D2, D7, D15 |
| R8 | 고른 프로필 이름을 **게이트 근거에만** 더한다: `GateEvidence.ai.profile`(string 또는 null). 카드 화면(`CardView`)에는 넣지 않는다 — 넣으면 영향 없는 모든 카드의 `viewHash` 가 업그레이드 뒤 한 번씩 바뀌어 진행 중 승인이 `VIEW_CHANGED` 로 튕긴다. 화면(ui/)은 이 칸을 쓰지 않는다. | 확정 결정 3 (오케스트레이터 검토 2026-11-08: 카드 화면 해시 안정) | D2 |
| R9 | 회귀 시험 6종(R1~R7 의 a~f)이 있고, 각 핵심 줄에 위반을 넣으면 시험이 빨개진다 — (c) 설정 바뀐 옛 리뷰가 되살아나는 fail-open(카드·게이트)과 (d) 이름 명시를 무시하는 것도 주입으로 확인한다. | 수정 방향 6 · CLAUDE.md "테스트를 약하게 고쳐 초록 금지" · plan 검증 BLOCK(R8 c·d) 보완 | D2, D6~D9, D12~D14 |
| R12 | 고르기는 **성공한 리뷰를 먼저** 본다: 이 변경의 리뷰 중 지문이 설정된 프로필과 맞는 `succeeded` 리뷰가 있으면 그중 가장 최근 것의 프로필, 없을 때만 상태와 무관하게 맞는 가장 최근 리뷰의 프로필 — 나중의 실패·미실행이 앞의 유효한 성공을 가리지 않는다(`reviewStatusOf` 와 같은 원칙). | 오케스트레이터 검토 2026-11-08 · `src/runner/review-status.ts` reviewStatusOf 주석 | D2 |
| R10 | 실환경 재측정: U40-H09 에서 카드 승인 접수 → 적용 뒤 화면 게이트가 `STALE` 이 아니어서 병합 단추가 열린다. U40-B01/G04/N06 카드 표시가 `[오래됨]` 이 아니다. | 이슈 현상·영향 TC | D11 |
| R11 | 계약(`src/contract/`)·판정 기본값 `"HOLD"`·화면 소스(`ui/`)·빌드 결과(`web/`)는 바뀌지 않는다. | 수정 방향 3 · 확정 결정 3 · 범위 밖 | D10 |
| R13 | git 호출을 늘리지 않는다. rev-list·lineage·검사 기록 필터는 제거하고, 자기 리뷰가 없는 새 변경의 STALE 표시는 기존 동작을 유지한다. amend 뒤 새 커밋과 카드 화면·발급 warm 계산의 git 9회 상한 시험을 그대로 통과한다. | 후속 결정 3 · 기존 card·request-git 시험 유지 | D3 |
| R14 | 같은 root/base/tree 의 다른 worktree 를 다른 이름으로 승인하면 changeId 는 같아도 저장소 identity 는 다르다. 그 worktree 의 더 새 다른 프로필 리뷰는 원래 카드의 ai·viewHash 와 게이트 verdict·ai.profile 을 바꾸지 않는다. 선택 전에 `sameRepo` 로 rootCommit·localName 을 함께 확인한다. | Codex 리뷰 MAJOR BLOCK · 후속 지시 3 | D2, D16, D17 |

## 결정 기록: 기존 시험과 충돌 → 설계 변경(2026-11-08 오케스트레이터 무인)

- 최초 R6 의 changeId 전용 상태 계산은 `test/runner/card.test.ts:139`·`test/runner/request-git.test.ts:105` 의 같은 가지 새 커밋 뒤 `STALE` 기대와 충돌했다. 결정 1 은 카드 상태에 같은 가지 앞 커밋 기록을 포함하고 검사 영수증에도 같은 범위를 적용하기로 했다(아래 결정 3 으로 철회).
- 당시 실제 계약에서 리뷰의 커밋 필드는 `subject.headCommit`, 검사 영수증은 `subject.commit` 이어 공통 필터에서 구분했다. 이 필터와 그에 맞춘 D7 변경도 결정 3 으로 철회한다.
- 기존 D13 의 `name ?? matched` 순서 교환은 명시 이름이 있으면 matched 가 비어 있어 동등 변이였다. 명시 이름을 제거하는 주입으로 바꾸고, 카드·게이트 시험은 기본과 다른 이름의 명시 선택도 단언한다.
- **결정 3 — 이 변경 리뷰 먼저(2026-11-08 오케스트레이터 무인)**: 결정 1 의 rev-list 는 amend 전 기록을 놓쳐 `card.test.ts:138` 에서 NOT_RUN 을 보였고, 추가 git 호출로 `request-git.test.ts:34·43` 의 9회 상한을 깨므로 버린다. 검사 영수증 계산은 main 으로 되돌린다. AI 상태만 자기 리뷰가 있으면 그 목록, 없으면 저장소 전체 목록을 사용한다. 프로필 선택·다른 프로필 지적·게이트는 changeId 범위를 유지한다.
- lineage 시험과 기존 D15 를 제거한다. D7 은 원래 changeId 필터 주입으로 복원하고, 새 D15 는 자기 리뷰 우선 선택을 없애 own-first·card change 시험의 단언 실패를 확인한다. 기존 시험은 수정하지 않는다.
- **Codex 리뷰 BLOCK 보완(2026-11-08, 후속 지시 3)**: `feat-ORB-149-codex-20261107T193842Z.md` 의 MAJOR 는 같은 커밋을 공유하는 다른 저장소 identity 의 리뷰가 프로필 선택을 바꾸는 결함이다. changeId 는 root/base/tree 만으로 같아지지만 계약의 저장소 identity 는 localName 도 구분한다. 카드·게이트의 changeReviews 에 `sameRepo(r.subject.repo, ctx.repo)` 를 추가하고 실제 두 worktree 의 별도 이름 승인으로 RED 를 재현한다. D16·D17 은 각각 저장소 거르기를 제거해 게이트·카드 회귀 시험의 단언 실패를 확인한다. 스테이징한 내용은 보존한다.

## 범위 밖

- 리뷰 프로필을 화면에서 고르는 칸(부수 Minor 로 따로) — 확정 결정 3
- 계약 판정 규칙·판정 기본값 `HOLD` 변경, `src/contract/` 파일 변경 — 수정 방향 3
- 화면(`ui/`) 소스 변경과 그에 따른 `web/` 재빌드 — 확정 결정 3
- 리뷰 지문 계산(`instructionsFingerprint`) 규칙 변경 — 원인 항목은 규칙이 아니라 "고르는 쪽"을 고치라고 함
- 이슈에 적히지 않은 CLI `review status` 류(`src/cli/main.ts` L264-277)의 이름 없는 경로 — 이번에는 그대로 둔다(필요하면 따로 이슈)
- 웹 라우트(`src/web/api/core.ts`·`merge.ts`)·`offload.ts`·`gitcards.ts`·`delegate.ts` 의 시그니처 변경 — 모두 이름 없이 `assessCard`·`judgeGate` 를 지나므로 고칠 필요가 없다
- 이 변경에 리뷰가 하나도 없을 때의 STALE 사유·reviewId 는 저장소 최신 리뷰(다른 변경일 수 있음)를 따른다 — 그 상태는 늘 보류이고, 위임 리뷰가 생기면 이 변경 리뷰만 본다.

## 설계

### 0. 왜 runner·merge 안에서 고르나
확정 결정 3 의 "고르는 일은 runner·merge 바깥"은 **계약 바깥**이라는 뜻으로 읽는다(계약은 `Current.instructionsFingerprint` 를 바깥에서 받아 비교만 한다). 카드 발급·화면 카드·접수(`answerGitCard`)·적용(`applyGitCard`)·감시 가지·위임이 모두 `assessCard(ctx, home)` 를 이름 없이 부르고, 화면 게이트·병합은 `judgeGate(app, req)` 를 부른다. 고르는 규칙을 이 두 함수 안에 두면 **발급·접수·적용이 같은 프로필을 고르므로** 그 사이 `viewHash` 가 어긋나지 않는다(VIEW_CHANGED 재발 방지). 웹 층에서 이름을 계산해 넘기면 호출처 여섯 곳이 따로 맞아야 해서 더 위험하다.

### 1. 새 모듈 `src/runner/review-profile.ts`(새 파일)
기존 패턴(`pickAgent(loadAgents(home), name)` → `reviewCurrent(ctx, profile, diff)`)을 그대로 두고, `pickAgent` 앞에 한 단계를 끼운다.

```ts
export type ReviewProfileChoice = { profile: AgentProfile | undefined; name: string; how: "named" | "matched" | "default" };

/** 이름이 있으면 그 프로필만. 없으면 이 변경의 리뷰 중 지문이 지금 설정된 프로필 하나와 같은 가장 최근 리뷰의 프로필, 없으면 기본. */
export function chooseReviewProfile(agents: Agents, name: string | undefined, changeReviews: readonly AiReview[]): ReviewProfileChoice {
  const matched = name === undefined ? matchedProfileName(agents, changeReviews) : undefined; // GUARD:orb149-pick
  const chosen = name ?? matched ?? agents.defaultName; // GUARD:orb149-named
  return { profile: agents.byName.get(chosen), name: chosen, how: name !== undefined ? "named" : matched !== undefined ? "matched" : "default" };
}

/** 고른 프로필이 아닌 설정된 프로필로 봤을 때 최신인 리뷰들의 열린 필수 지적. reviews 에는 withResolutions 를 먼저 겹친다. */
export function otherProfileOpenFindings(agents: Agents, chosenName: string, changeReviews: readonly AiReview[], current: Current):
  { profile: string; reviewId: string; findingId: string; text: string }[]
```

- `matchedProfileName`: `agents.byName` 을 돌며 `instructionsFingerprint(p)` → 이름 목록 지도를 만든다. 리뷰를 `newestFirst`(at 내림차순, 같으면 id 내림차순 — `review-status.ts` 의 것을 `export` 해서 같이 쓴다)로 훑어 **지문에 맞는 이름이 정확히 하나**인 첫 리뷰의 이름을 돌려준다. 둘 이상이면(지문에 이름이 들어가 사실상 없음) 그 리뷰는 건너뛴다. 없으면 `undefined` → 기본(R3, fail-closed).
- 훑는 순서는 **`succeeded` 리뷰 먼저, 그다음 나머지**(R12) — 나중의 실패·미실행 리뷰가 앞의 유효한 성공 리뷰의 프로필 선택을 가리지 않는다. 최신·성공 판정 자체는 그대로 `liveReviewStatusOf`·계약이 한다.
- 고른 프로필의 **지금 설정**으로 `reviewCurrent(ctx, profile, diff)` 를 만든다 — 리뷰 기록의 지문을 현재값으로 쓰지 않는다(그러면 설정이 바뀐 옛 리뷰가 되살아난다). 카드·게이트의 그 줄에 `// GUARD:orb149-cur`(카드)·`// GUARD:orb149-gate-cur`(게이트) 표지를 단다.
- 카드(`assessCard`)와 게이트 모두 이 변경의 리뷰 목록을 **`changeReviews`** 라는 이름의 지역 상수로 둔다(D12·D14 주입 프로브가 이 이름을 쓴다). `reviewCurrent(...)` 호출은 그 표지 줄 안에 한 줄로 둔다.
- `otherProfileOpenFindings`: `chosenName` 을 뺀 프로필마다 `{ ...current, instructionsFingerprint: instructionsFingerprint(p) }` 를 만들고, `sameRepo` 이고 `freshnessOf(r, cur_p).fresh` 인 리뷰의 `required && resolution === null` 지적을 모은다(reviewId·findingId 로 중복 제거). `freshnessOf`·`sameRepo` 는 계약에서 **읽기만** 한다.
- 지문 계산이 던지면 호출처의 기존 `try` 가 받는다(카드: `[알 수 없음]`, 게이트: notes + `"unknown"` 지문).

### 2. `src/runner/card.ts` — `assessCard`
- `const changeReviews = reviews.reviews.filter((r) => r.changeId === changeId && sameRepo(r.subject.repo, ctx.repo)); // GUARD:orb149-change` 는 프로필 선택과 다른 프로필 열린 필수 지적에 쓴다. changeId 가 같은 다른 저장소 identity 는 제외한다.
- `const statusReviews = changeReviews.length > 0 ? changeReviews : reviews.reviews; // GUARD:orb149-own` — 자기 리뷰가 하나라도 있으면 그 목록이 상태 입력이다.
- 검사 상태·선택 영수증 계산은 main 그대로 저장소 전체 영수증에 기존 최신성 판정을 적용한다. rev-list·lineage·ours 는 사용하지 않는다(추가 git 호출 없음).
- `pickAgent(loadAgents(home), agentName)` → `chooseReviewProfile(agents, agentName, changeReviews)`. `profile === undefined` 이면 지금처럼 `[알 수 없음]`(R4).
- `liveReviewStatusOf(withResolutions(statusReviews, resolutions.items), cur)` — 자기 리뷰 우선, 없을 때만 기존 저장소 전체 리뷰(R6·R13).
- `const otherOpen = otherProfileOpenFindings(agents, choice.name, withResolutions(changeReviews, resolutions.items), cur);`
- AI switch 다음에 `if (otherOpen.length > 0) gaps.push(\`다른 리뷰 프로필(${이름들})의 최신 리뷰에 열린 필수 지적 ${n}건 — 리뷰어를 바꿔도 가려지지 않는다\`); // GUARD:orb149-other-gap` (R5). 추천은 기존 규칙대로 빈틈 → 보류.
- `CardView` 는 모양을 바꾸지 않는다(R8) — 영향 없는 카드의 `viewHash` 를 지킨다. 이 결함에 걸린 카드만 AI 상태가 `[오래됨]`→`[지적]` 등으로 바뀌어 한 번 새 버전이 필요하다(리스크 참고).
- `const cur = reviewCurrent(ctx, choice.profile, ctx.diff); // GUARD:orb149-cur` — 고른 프로필의 지금 설정으로만 현재값을 만든다.

### 3. `src/merge/gate.ts` — `judgeGate`
- `change = changeOf(ctx)` 와 `reviews = loadReviews(ctx.store)` 를 지문 계산 `try` **위로** 올린다(순서만 바꿈, 값은 같다).
- `const changeReviews = reviews.reviews.filter((r) => r.changeId === change.id && sameRepo(r.subject.repo, ctx.repo)); // GUARD:orb149-gate-change` 를 `chooseReviewProfile(agents, req.agent, changeReviews)` 에 넘긴다. 모르는 이름이면 지금처럼 `BAD_INPUT`(R4), 기본도 없으면 지금 notes 문구.
- `aiReviews` 를 만든 뒤 `const otherOpen = agents === undefined ? [] : otherProfileOpenFindings(agents, choice.name, mine(aiReviews), current);` 그리고
  `if (otherOpen.length > 0) blockers.push({ code: "OTHER_PROFILE_FINDING_OPEN", message: \`다른 리뷰 프로필(...)의 최신 리뷰에 열린 필수 지적이 ${n}건 있어요 — '고쳤음' 또는 '수용'으로 처리하세요\` }); // GUARD:orb149-other` (R5). blocker 는 `verdict` 계산 **전에** 넣는다 → `blockers.length === 0` 조건으로 PASS 가 막힌다.
- `evidence.openFindings` 에 `otherOpen` 을 (중복 없이) 덧붙여 화면의 "처리" 단추가 그대로 쓰이게 한다. 상한 20 유지.
- `const rc = reviewCurrent(ctx, profile, ctx.diff); // GUARD:orb149-gate-cur` — 고른 프로필의 지금 설정으로만.
- `GateEvidence.ai` 에 `profile: string | null` 추가(R8). `gateHash` 는 이미 `ai: [diff, instructions]`·`blockers` 를 담으므로 고른 프로필·새 blocker 가 바뀌면 해시도 바뀐다 — GET `/merge-gate` 와 POST `/merge` 가 같은 함수라 같은 값을 고른다.
- 계약 입력(`MergeGateInput.aiReviews`)은 지금처럼 **저장소 전체** `aiReviews` 를 넣는다(계약 동작 불변). 거르기는 고르기·화면 요약·다른 프로필 지적에만 쓴다.

### 4. 손대지 않는 곳(그래도 고쳐지는 경로)
`src/web/gitcards.ts`(cardState·assessFor·issueGitCard·answerGitCard·applyGitCard), `src/web/api/core.ts` GET `/card`, `src/web/api/merge.ts`, `src/web/offload.ts`, `src/web/attention.ts`, `src/web/provenance.ts`, `src/delegate/delegate.ts`, `src/cli/card.ts`·`src/cli/merge.ts` — 모두 위 두 함수를 지난다. CLI `--agent` 와 `gitcards.cardState(..., reviewBrain)` 의 이름 명시 경로는 R4 대로 그 이름만 쓴다.

### 5. 시험(새 파일 2개, 시험 이름은 모두 `ORB-149` 로 시작)
준비: `cardScenario({ review: "none" })` 사본에 `agents.json` 을 `{ agents: { codex: 가짜 clean, claude: 가짜 clean }, default: "codex" }` 로 다시 써서 내장 이름을 덮는다(`loadAgents` 는 agents.json 이 내장을 덮음). `runReview({ ..., agent: "claude" })` 로 리뷰를 만든다. 필수 지적은 가짜 에이전트 `required-only` 모드.

`test/runner/review-profile.test.ts`
- `ORB-149 pick` — `chooseReviewProfile` 단위: 이름 있음 → named, 맞는 리뷰 → matched(가장 최근), 맞는 것 없음·빈 목록 → default, 이름 명시면 리뷰를 보지 않음.
- `ORB-149 card matched` (a) — 이름 없는 `assessCard`: `ai.state !== "STALE"`, AI 빈틈 없음, `ai.reviewId` 가 claude 리뷰 id. 뒤에 같은 변경의 claude **실패** 리뷰를 하나 더 만들어도(가짜 에이전트 실패 모드) 앞의 codex·claude 성공 선택이 가려지지 않는다(R12).
- `ORB-149 reject config` (c) — claude argv 를 바꾼 뒤 이름 없는 카드: `STALE` · `STALE_INSTRUCTIONS`.
- `ORB-149 reject named` (d) — `assessCard(ctx, home, "codex")`: `STALE` · `STALE_INSTRUCTIONS`; 기본과 다른 `"claude"` 명시는 최신·그 리뷰 id, 모르는 이름 → `UNKNOWN`.
- `ORB-149 card other` (e) — codex `required-only` 리뷰 먼저, claude clean 리뷰 나중 → 카드 빈틈에 "다른 리뷰 프로필" 줄, 추천 `hold`.
- `ORB-149 card own-first` — 자기 리뷰가 설정 변경으로 STALE 인 X 에 더 새 Y 리뷰가 생겨도 reviewId·staleReason 이 X 리뷰 것이다.
- `ORB-149 card change` (f) — 자기 리뷰가 fresh 인 경우와 설정 변경으로 STALE 인 경우를 각각 만든다. base 에서 갈라진 다른 Y 에 더 새 리뷰·검사를 남겨도 X 의 ai·viewHash 는 그대로다.
- `ORB-149 card other repo` — 같은 커밋의 두 번째 worktree 를 다른 이름으로 승인하고 더 새 Claude 리뷰를 남긴다. changeId·root·head 는 같고 localName 은 다름을 확인한 뒤 원래 Codex 카드의 ai·viewHash 가 그대로인지 단언한다.

`test/merge/gate-profile.test.ts`
- `ORB-149 gate matched` (b) — 이름 없는 `mergeGate`: `reasons` 에 `STALE` 없음, `evidence.ai.profile === "claude"`; `decide(w, "approve")` 뒤 `verdict === "PASS"`.
- `ORB-149 gate other` (e) — codex 필수 지적 + claude clean + 카드 적용 → `HOLD`, blocker `OTHER_PROFILE_FINDING_OPEN`, `evidence.openFindings` 에 그 지적.
- `ORB-149 reject named gate` (d) — `agent: "codex"` → `reasons` 에 `STALE`; 기본과 다른 `agent: "claude"` → 최신·승인 적용 뒤 PASS; `agent: "nope"` → `BAD_INPUT`.
- `ORB-149 reject config gate` (c) — claude 리뷰 뒤 claude argv 를 바꾸고 카드 승인을 적용해도 이름 없는 게이트는 `STALE`·`HOLD`(PASS 가 아님).
- `ORB-149 gate other repo` — Codex 리뷰·적용된 승인으로 PASS 인 원래 저장소에, 같은 커밋·다른 이름 worktree 의 새 Claude 리뷰가 추가돼도 verdict·ai.profile 을 유지한다.

## 작업 항목

레인 1개(`review-profile`, opus). 카드와 게이트가 같은 헬퍼를 쓰고 시험이 둘을 함께 재므로 나누지 않는다.

| # | 구성 요소 | 파일 | 경계 |
|---|---|---|---|
| W1 | `newestFirst` export | `src/runner/review-status.ts` | W2 가 부른다 |
| W2 | `chooseReviewProfile`·`otherProfileOpenFindings` (+ `GUARD:orb149-pick`) | `src/runner/review-profile.ts`(새) | **부르는 쪽** W3·W4 / **받는 쪽** `agents.ts`(loadAgents)·`review-parse.ts`(instructionsFingerprint)·계약 `freshness.ts`(읽기만) |
| W3 | 카드: 자기 리뷰 우선 상태 · 프로필 고르기 · 다른 프로필 빈틈 (+ `GUARD:orb149-change`·`GUARD:orb149-own`·`GUARD:orb149-other-gap`), 검사·화면 모양 유지 | `src/runner/card.ts` | W2 를 부른다. `gitcards.ts`·`cli/card.ts`·`delegate.ts` 가 이 함수를 받는다(변경 없음) |
| W4 | 게이트: 읽기 순서 이동 · 프로필 고르기 · `OTHER_PROFILE_FINDING_OPEN` · openFindings · `evidence.ai.profile` (+ `GUARD:orb149-other`) | `src/merge/gate.ts` | W2 를 부른다. `merge.ts`(mergeNow)·`web/api/merge.ts`·`offload.ts` 가 받는다(변경 없음) |
| W5 | 회귀 시험 | `test/runner/review-profile.test.ts`(새) · `test/merge/gate-profile.test.ts`(새) | `test/runner/helpers.ts`·`test/merge/helpers.ts` 를 그대로 쓴다(고치지 않음) |

순서: W1 → W2 → W5 의 `ORB-149 pick` → W3 + 카드 시험 → W4 + 게이트 시험 → 영향 시험 → 위반 주입 10종. 전량(D4)은 오케스트레이터 게이트에서만 실행한다.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | ORB-149 새 시험(카드·게이트 a~f, pick·own-first·other repo) 통과 | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-149" test/runner/review-profile.test.ts test/merge/gate-profile.test.ts \| awk …` | `Tests N passed, 0 failed`, N ≥ 16 | 아니오 |
| D3 | 영향 받는 기존 시험 회귀 없음 | `npx tsx --test --test-reporter=tap test/runner/card.test.ts test/runner/cli-card.test.ts test/runner/review-status.test.ts test/merge/gate.test.ts test/merge/gate-findings.test.ts test/merge/gate-decisions.test.ts test/merge/gate-targets.test.ts test/merge/api.test.ts test/web/gitcards.test.ts test/delegate/start-card.test.ts test/runner/request-git.test.ts \| awk …` | `Tests N passed, 0 failed`, N ≥ 70 | 아니오 |
| D4 | 전체 시험 통과 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/**/*.test.ts" \| awk …` | `Tests N passed, 0 failed`, N ≥ 1700 | 아니오 |
| D5 | (거부) 설정 바뀐 리뷰·`--agent codex` 명시는 여전히 오래됨, 모르는 이름은 BAD_INPUT/UNKNOWN | `--test-name-pattern="ORB-149 reject"` 두 파일 | `Tests N passed, 0 failed`, N ≥ 4 | 아니오 |
| D6 | (위반 주입) 이름 없을 때 고르기를 끄면(`name === undefined ?` → `false ?`) ORB-149 시험이 실패 | 사본 복구 방식 sed 주입 | `INJECTION_FIRED` | 아니오 |
| D7 | (위반 주입) 카드의 changeId 거르기를 없애면 `ORB-149 card change` 가 실패 | `GUARD:orb149-change` 줄의 `r.changeId === changeId` 를 `true` 로 sed 주입 · 사본 복구 | `INJECTION_FIRED` | 아니오 |
| D8 | (위반 주입) 게이트의 다른 프로필 blocker 를 끄면 `ORB-149 gate other` 가 실패 | 사본 복구 방식 sed 주입 | `INJECTION_FIRED` | 아니오 |
| D9 | (위반 주입) 카드의 다른 프로필 빈틈을 끄면 `ORB-149 card other` 가 실패 | 사본 복구 방식 sed 주입 | `INJECTION_FIRED` | 아니오 |
| D10 | 계약·화면·빌드 결과 불변 | `git diff --quiet main -- src/contract ui web && echo SCOPE_OK` | `SCOPE_OK` | 아니오 |
| D11 | U40-H09 재측정: 실제 두뇌(리드 reviewBrain=claude)로 위임 → 카드 승인 접수·적용 → 화면 게이트가 STALE 아님·병합 단추 열림, B01/G04/N06 카드 `[오래됨]` 아님 | — | 사람이 화면에서 확인 | 예 |
| D12 | (위반 주입 · fail-open) 카드가 리뷰 기록의 지문을 현재값으로 쓰게 하면 `ORB-149 reject config` 가 실패 | `GUARD:orb149-cur` 줄의 현재값에 `instructionsFingerprint: changeReviews[0]?.subject.instructionsFingerprint` 를 덮어쓰는 sed 주입 · 사본 복구 | `INJECTION_FIRED` | 아니오 |
| D13 | (위반 주입) 명시 이름을 버리면 기본과 다른 명시 프로필을 단언하는 `ORB-149 reject named` 가 실패 | `GUARD:orb149-named` 줄의 `name ?? matched ?? ` 를 `matched ?? ` 로 sed 주입 · 사본 복구 | `INJECTION_FIRED` | 아니오 |
| D14 | (위반 주입 · fail-open) 게이트가 리뷰 기록의 지문을 현재값으로 쓰게 하면 `ORB-149 reject config gate` 가 실패 | `GUARD:orb149-gate-cur` 줄 sed 주입 · 사본 복구 | `INJECTION_FIRED` | 아니오 |
| D15 | (위반 주입) 자기 리뷰 우선 선택을 없애면 `ORB-149 card own-first`·`ORB-149 card change` 가 실패 | `GUARD:orb149-own` 줄의 `changeReviews.length > 0 ? changeReviews : reviews.reviews` 를 `reviews.reviews` 로 sed 주입 · 사본 복구, cmp 로 변경 확인 | `INJECTION_FIRED` | 아니오 |
| D16 | (위반 주입) 게이트 선택 입력의 저장소 거르기를 없애면 `ORB-149 gate other repo` 가 실패 | `GUARD:orb149-gate-change` 줄의 ` && sameRepo(r.subject.repo, ctx.repo)` 제거 · 사본 복구, cmp 로 변경 확인 | `INJECTION_FIRED` | 아니오 |
| D17 | (위반 주입) 카드 선택 입력의 저장소 거르기를 없애면 `ORB-149 card other repo` 가 실패 | `GUARD:orb149-change` 줄의 ` && sameRepo(r.subject.repo, ctx.repo)` 제거 · 사본 복구, cmp 로 변경 확인 | `INJECTION_FIRED` | 아니오 |

정확한 프로브 문자열은 사이드카 `.claude/runtime/issues/feat-ORB-149.plan.json` 의 `dod` 가 원본이다. 이전 후속 지시에서 승인한 D3·D7·D13·D15 프로브는 유지한다. 이번 `orb149-dod-patch.json` 은 변경·신규 항목인 D2·D16·D17 만 담는다.

## 리스크

| 리스크 | 왜 비싼가 | 완화 |
|---|---|---|
| 리뷰어를 바꿔 깨끗한 리뷰로 필수 지적을 덮는 길이 생김 | 게이트가 PASS 로 잘못 열리면 되돌릴 수 없는 머지 | R5: 다른 설정된 프로필로 최신인 리뷰의 열린 필수 지적을 blocker·빈틈으로 보임(이름 명시 경로 포함). D8·D9 위반 주입으로 고정 |
| 설정이 바뀐 옛 리뷰가 "맞는 프로필"로 되살아남 | 낡은 리뷰로 PASS | 지문 완전 일치만 맞음으로 친다(이름·cli·argv·model·output·지침 해시). 맞는 게 없으면 기본 → 오래됨. D5(`reject config`)로 고정 |
| 발급·접수·적용이 서로 다른 프로필을 골라 `VIEW_CHANGED` 재발 | 사람이 승인을 못 함 | 고르기를 `assessCard`·`judgeGate` 안 한 곳에 두고 입력은 이 변경 리뷰만 → 결정적. D7(card change) |
| 이 결함에 걸린 열린 카드의 `viewHash` 가 업그레이드 뒤 한 번 바뀜(AI 상태 `[오래됨]`→`[지적]` 등) | 진행 중이던 승인이 409 로 한 번 튕김 | 카드 화면 모양은 그대로라 영향 없는 카드는 안 바뀐다(R8). 걸린 카드는 기존 흐름(새 카드 버전 받기)으로 회복. 완료 보고에 한 줄 알림 |
| 다른 프로필 지적 때문에 이름 명시 경로(`--agent`)도 보류가 늘어남 | R4 "지금 동작 유지"와 어긋나 보일 수 있음 | 최신 여부 판정은 그대로이고 **보류만** 늘어난다(fail-closed). 가이드·PR 본문에 명시 |
| 프로필마다 지문을 계산하는 비용 | 화면 게이트·카드 응답 지연 | 설정된 프로필 수(보통 2~5개)만큼 해시 한 번 — 무시할 수준. 무거운 계산은 이미 offload 일꾼에서 돈다 |
| 계약·HOLD 기본값을 건드릴 유혹 | D7 프로브·host-neutral 시험 위반 | 계약은 `freshnessOf`·`sameRepo` 읽기만. D10 으로 `src/contract`·`ui`·`web` diff 0 확인 |
| 이 변경에 리뷰가 하나도 없을 때의 STALE 사유·reviewId 는 저장소 최신 리뷰(다른 변경일 수 있음)를 따름 | 보류 카드의 사유·식별자가 다른 변경의 리뷰로 바뀔 수 있음 | 그 상태는 늘 보류이고, 위임 리뷰가 생기면 이 변경 리뷰만 본다. 이 제한은 이번 범위 밖이다(결정 3). |
| 같은 changeId 를 다른 저장소 identity 와 공유함 | 다른 프로필이 선택돼 원래 PASS 가 HOLD 로 바뀔 수 있음 | 프로필 선택 전에 changeId 와 sameRepo 를 함께 거른다. 실제 worktree 회귀 시험과 D16·D17 로 고정한다(R14). |
