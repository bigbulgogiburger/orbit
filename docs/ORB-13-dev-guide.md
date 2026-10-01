# ORB-13 개발 가이드 — [0a-2] 읽기 전용 로컬 AI 리뷰 지적·무지적·미실행/오래됨 계약

> **한 줄로(ELI5)**: 고정한 변경(base→head 의 diff)을 **내 PC 의 AI 에게 읽기만 시켜서** 의견을 받아 적는다. AI 에게는 **저장소를 주지 않고** "diff 가 적힌 종이 한 장"만 빈 방에서 준다. 받은 답은 **읽기만** 하고 절대 실행하지 않는다. 결과는 `지적 있음 / 지적 없음 / 미실행(이유) / 실패·중단 / 오래됨` 다섯 칸 중 하나이고, **"지적 없음"은 승인도 통과도 아니다.**
>
> 계약 v0(ORB-11)의 `AiReview`·`freshnessOf`·`judgeEvidence`(`AI_NOT_APPROVAL`·`REQUIRED_FINDING_OPEN`)를 **그대로 쓰고** 계약 파일은 건드리지 않는다. 이 이슈는 그 양식을 실제 에이전트 CLI 호출로 채운다. ORB-3 의 임시 폴더·저장 서랍·프로세스 실행 구조를 재사용한다.
>
> 설계 갈림길은 사용자가 "제품 개발은 묻지 말고 진행"이라고 해서 **권장안으로 정하고 상태 JSON 에 `(독단·권장안)` 으로 기록**했다.

## 확정한 결정

| # | 결정 | 고른 쪽 | 이유 |
|---|---|---|---|
| 1 | "읽기 전용"을 보장하는 법 | 에이전트는 **저장소가 아닌 빈 임시 폴더**에서 `prompt.md`(고정 지침 + 고정 diff) 한 장만 보고 돌린다. 환경변수는 허용 목록(+ 에이전트가 명시한 이름)만, 출력은 **해석만 하고 실행하지 않는다**. 에이전트 프로파일에는 읽기 전용 플래그도 건다(깊은 방어) | 저장소를 쥐여 주고 플래그에 기대면 head 가 심은 `CLAUDE.md`·`.claude/settings`·훅이 에이전트를 조종하거나 우리 PC 에서 실행될 수 있다. 저장소를 안 주면 수정·push·코멘트가 구조적으로 불가능하다. 단점(주변 코드 맥락 없음)은 diff 에 충분한 맥락 줄을 넣어 줄이고, 파일 맥락 리뷰는 뒤 이슈 |
| 2 | 에이전트 지정 | `<설정 폴더>/agents.json` + 내장 프로파일 `codex`·`claude`. 프로파일 = `cli`·`argv`·`model`·`env`(명시 통과 이름)·`timeoutSec`. 명령줄은 **안전 문자 화이트리스트**로만 만들고 셸 메타문자·따옴표는 거부 | 웹 요청·이슈 텍스트로 셸 명령을 만들지 않는다(ORB-12 연결). `.cmd` 로 설치되는 Windows CLI 때문에 셸을 쓰되 인자는 사용자 설정 상수만 |
| 3 | 프롬프트 전달 | `prompt.md` 파일 + 짧은 고정 첫 줄("`prompt.md` 를 읽고 따르라, JSON 만 답하라")을 마지막 인자로. diff 본문은 argv·stdin 에 넣지 않는다 | Windows 인자 길이 한계, Codex 의 stdin 대기 결함 회피 |
| 4 | 답의 약속 | 에이전트는 `{"findings":[{"required":true\|false,"text":"…"}]}` 만 답한다. **정해진 JSON 하나만** 읽고, 못 읽으면 `failed` — 읽지 못한 답을 "지적 없음"으로 보지 않는다 | `{"findings":[]}` 를 **명시적으로** 받았을 때만 "지적 없음" |
| 5 | 기록 | 계약 `AiReview` 그대로. `<git 공통 폴더>/orbit/reviews/<tree>-<id>.json`, 원본 출력은 `logs/<id>.txt`(가림 후). 실패·중단·미실행의 사유는 `notRunReason` 에 적는다 | ORB-3 서랍 규칙과 같다 |
| 6 | 지문 | `diffFingerprint` = `sha256:` + 고정 diff(`git diff --binary --full-index --no-ext-diff --no-textconv base head`)의 sha256. `instructionsFingerprint` = `sha256:` + (고정 지침 + 프로파일 이름·argv·model)의 sha256 | base·head·tree·diff·지침·에이전트 설정이 바뀌면 지적·무지적 모두 오래됨 |
| 7 | CLI | `orbit review run --agent <이름>` · `orbit review status` · `orbit review list`. 종료 코드 0 = 리뷰가 끝나 기록됨(지적 있든 없든) · 1 = 안 끝남(실패·중단·미실행) · 2 = 시작 못 함(승인 안 됨·에이전트 설정 오류) · 64 = 사용법. status 는 최신 유효 리뷰가 `지적 없음`일 때만 0 | 지적 없음이 PASS 처럼 읽히지 않게 상태 글자에 "(승인 아님)" 을 붙인다 |
| 8 | 크기 한계 | diff 가 400,000 자를 넘으면 `not-run`(사유: 너무 큼), 비어 있으면 `not-run`(사유: 변경 없음). 잘라서 리뷰하지 않는다 | 일부만 본 리뷰가 전체의 "지적 없음"이 되는 길 차단 |

덧붙인 설계 판단(묻지 않고 정함):
- **에이전트가 없거나 못 시작하면 `not-run`(사유)**, 시간이 넘으면 `aborted`, 종료 코드 0 이 아니거나 출력이 상한을 넘거나 해석 실패면 `failed`. 어느 것도 "지적 없음"이 아니다.
- **AI 출력의 명령·패치는 실행하지 않는다.** 출력은 JSON 으로 읽어 `text` 문자열로만 저장한다. 지적 텍스트에 셸 명령이나 diff 가 있어도 어디서도 실행·적용하지 않는다. 시험으로 부작용이 없음을 확인한다.
- **비밀**: 에이전트 환경은 ORB-3 의 허용 목록(`childEnv`)이다. 인증이 환경변수(`ANTHROPIC_API_KEY` 등)인 에이전트는 프로파일의 `env` 에 이름을 적어야 넘어간다(명시 선택). 저장하는 로그·`notRunReason`·지적 텍스트는 값 가리기를 거친다.
- **같은 OS 사용자 권한**: 에이전트 CLI 는 사용자가 고른 신뢰된 도구다. 샌드박스가 아니다 — 격리(프로세스 그룹·쓰기 금지 파일시스템)는 ORB-12 범위다. 우리가 주는 보장은 "저장소를 주지 않음 · 출력을 실행하지 않음 · 기록을 정직하게 남김"이다.

## 요구

| # | 요구(검증 가능한 문장) | DoD |
|---|---|---|
| R1 | 에이전트는 저장소 밖 빈 임시 폴더에서 `prompt.md` 만 놓고 돌고(작업 폴더·`.git` 접근 없음), 끝나면 폴더가 지워진다. 사용자의 작업 폴더·index·HEAD 는 리뷰 전후로 같다 | D4 |
| R2 | 에이전트 환경변수는 허용 목록 + 프로파일이 명시한 이름뿐이다. 토큰류 이름은 프로파일이 적지 않으면 새지 않는다 | D4, D2 |
| R3 | 에이전트 프로파일은 엄격히 검사한다(모르는 키·셸 메타문자·긴 argv·잘못된 이름 거부). 설정 파일이 틀리면 리뷰를 시작하지 않는다 | D2 |
| R4 | 답은 정해진 JSON 하나만 읽는다. 앞뒤 설명·여러 JSON·모양이 틀린 필드·너무 많은 지적·빈 지적 텍스트는 `failed`(지적 없음 아님). 코드 펜스(```json) 안의 JSON 하나는 읽는다 | D3 |
| R5 | 상태 5갈래: `지적`(필수 지적 있음/없음 표시) · `지적 없음`(승인 아님) · `미실행`(사유) · `실패·중단` · `오래됨`. 지적 없음 라벨에 "(승인 아님)" 이 붙고 PASS 표시는 어디에도 없다 | D5 |
| R6 | tree·diff 지문·지침 지문(프로파일의 이름·명령·인자·모델 포함)이 바뀌면 지적·무지적 모두 오래됨(`STALE_TREE`·`STALE_DIFF`·`STALE_INSTRUCTIONS`)이다. 다른 tree 의 지적은 현재 tree 의 근거로 쓰이지 않는다. 같은 tree·같은 diff 에서 base 커밋이 옮겨지거나 amend 되어도 내용이 같으니 오래됨이 아니고, 시간 제한·환경변수 이름은 지문에 넣지 않는다(계약 v0 의 신선도 규칙을 그대로 쓴다) | D5 |
| R7 | AI 출력에 든 셸 명령·diff 패치는 실행·적용되지 않는다(표식 파일이 생기지 않고 작업 폴더가 그대로) | D4 |
| R8 | 계약 판정: 지적 없음 리뷰만으로는 `judgeEvidence`·`judgeMergeGate` 가 PASS 를 주지 않고(`AI_NOT_APPROVAL`), 열린 필수 지적은 `REQUIRED_FINDING_OPEN` 이다 | D6 |
| R9 | 에이전트 미설치·시작 실패는 `not-run`(사유), 시간 초과는 `aborted`, 비정상 종료·출력 상한·해석 실패는 `failed` — 모두 기록되고 어느 것도 지적 없음이 아니다 | D4 |
| R10 | 런타임 의존성 0, 계약 파일(`src/contract/**`) 무수정, 새 코드는 지울 수 있는 문법만(`erasableSyntaxOnly`) | D1, D7 |

## 범위 밖

- 에이전트에게 저장소 파일 맥락(worktree 읽기)을 주는 것, 리뷰 지적을 결정 카드로 올리는 것(ORB-6), 지적에 `resolution`(fixed·accepted)을 다는 절차(ORB-6), 에이전트 위임·편집(ORB-12), 머지 게이트 연결(ORB-15), 실제 모델·인증 실측(내장 프로파일 플래그는 기본값이며 사용자가 `agents.json` 으로 덮어쓴다).
- 프롬프트 인젝션 방어 — diff 가 지침을 뒤집으려 해도 최악은 "잘못된 지적/지적 없음"이고, 그것이 승인이 되는 길은 계약이 막는다(`AI_NOT_APPROVAL`).
- `docs/planning/decisions.md` 수정.

## 설계

### 파일

| 파일 | 내용 |
|---|---|
| `src/runner/proc.ts` | (ORB-3 에서 옮김) 셸 명령 실행·시간 제한·출력 상한·프로세스 트리 종료. 제한 시간 뒤 `KILL_GRACE_MS` 안에 close 가 안 오면 파이프를 끊고 돌려준다(남은 자식이 파이프를 쥐어도 반드시 반환) |
| `src/runner/change.ts` | (ORB-3 에서 옮김) `changeOf(ctx)` — 영수증·리뷰가 가리킬 최소 변경 기록 |
| `src/runner/agents.ts` | 에이전트 프로파일 형식·엄격 검사(`parseAgents`)·내장 `codex`·`claude`·`loadAgents`·명령줄 만들기 |
| `src/runner/review-parse.ts` | 고정 지침·`prompt.md` 만들기·지침 지문·답 해석(`parseReviewOutput`) |
| `src/runner/review.ts` | `runReview` — 컨텍스트 → diff → 빈 임시 폴더 → 에이전트 실행 → 해석 → `AiReview` 기록 |
| `src/runner/review-status.ts` | `reviewStatusOf` — 리뷰들 + 현재 값 → 지적/지적 없음/미실행/실패/오래됨 |
| `src/runner/store.ts` | `reviews/` 서랍 + `saveReview`·`loadReviews` 추가 |
| `src/runner/context.ts` | `buildCurrent` 가 diff·지침 지문을 받을 수 있게 확장 |
| `src/cli/main.ts` | `orbit review run\|status\|list` |
| `src/runner/secrets.ts`·`src/runner/git.ts` | 값 가리기가 JSON 이스케이프 모양(8겹까지, 깊은 겹 폭주 상한 `max(1MiB, 값 길이×4)`)도 가림 · patch-id diff 도 `--no-ext-diff --no-textconv` |
| `test/runner/fake-agent.mjs` | 시험용 가짜 에이전트(모드별로 답·종료·행·연결 생성을 흉내) — 테스트 파일이 아니라서 돌지 않는다 |

### 흐름 (`runReview`)

1. 컨텍스트 읽기(승인한 repo 만; base·head). 에이전트 설정을 읽고 이름으로 찾는다(없으면 거절, 기록 없음).
2. 고정 diff 를 만든다. 비었거나 너무 크면 `not-run` 기록으로 끝.
3. 에이전트 CLI 가 PATH 에 있는지 본다. 없으면 `not-run`(사유).
4. 빈 임시 폴더에 `prompt.md` 를 쓰고, 그 폴더를 cwd 로 에이전트를 돌린다(허용 목록 환경, 시간 제한, 출력 상한).
5. 결과를 상태로 나눈다(`succeeded`·`failed`·`aborted`·`not-run`). 출력은 `parseReviewOutput` 으로만 읽는다.
6. `AiReview` 를 계약 검사기로 검증해 `reviews/` 에 쓰고, 가린 원본 출력은 `logs/` 에 쓴다. 임시 폴더는 반드시 지운다.

## DoD (프로브)

| id | 확인할 것 | 프로브 | 사람 확인 |
|---|---|---|---|
| D1 | 타입 검사 통과 | `npx tsc` | 아니오 |
| D2 | 에이전트 프로파일 엄격 검사: 통과 + `reject:` 거부 | `agents.test.ts`(7) | 아니오 |
| D3 | 답 해석: 정상·지적 없음·모양 틀림·여러 JSON·상한 | `review-parse.test.ts`(8) | 아니오 |
| D4 | 실제 git + 가짜 에이전트로 리뷰 실행·기록: 읽기 전용·출력 실행 안 함·사유별 상태·정리 | `review.test.ts`(19) | 아니오 |
| D5 | 상태 판정·신선도: 지적·무지적·미실행·실패·오래됨 | `review-status.test.ts`(10) | 아니오 |
| D6 | 계약 연결: 지적 없음만으로 PASS 불가·열린 필수 지적 | `review-judge.test.ts`(5) | 아니오 |
| D7 | 런타임 의존성 0 · 계약 파일 무수정 | `package.json`·`git diff` 확인 | 아니오 |
| D8 | CLI 종료 코드·출력·JSON·제어 문자 정리·사용법 오류 | `cli-review.test.ts`(8) | 아니오 |
| D9 | **위반 주입**: `review.ts` 의 "해석 실패 → failed" 를 "지적 없음 성공"으로 바꾸면 해석 실패 테스트가 실패한다(사본 복구) | `node -e` 사본 치환 probe | 아니오 |
| D10 | 전체 테스트(291건) | `tsx --test "test/**/*.test.ts"` | 아니오 |
| D11 | Codex 1라운드 지적 재현: 설정의 diff·textconv 프로그램 미실행·JSON 이스케이프된 비밀 가림(8겹까지)·성공 우선 상태(저장된 기록 둘)·변경 ID 독립 계산·CLI 경로가 파일일 때만·시간 제한 유예 | `review-hardening.test.ts`(7) + `proc.test.ts`(2) | 아니오 |

## 리스크

- 내장 프로파일(`codex`·`claude`)의 읽기 전용 플래그는 CLI 버전마다 다를 수 있다. 실측 없이 기본값으로 두고, 틀리면 사용자가 `agents.json` 으로 덮어쓴다. 우리 보장은 플래그가 아니라 구조(저장소를 주지 않음 + 출력 비실행)다.
- Windows 에서 `.cmd` 로 깔린 CLI 를 셸로 실행하므로 인자 화이트리스트를 지킨다(따옴표·`%`·`^`·`&` 등 거부).
- 에이전트 출력이 JSON 약속을 안 지키면 `failed` 가 늘 수 있다 — 정직한 실패가 거짓 "지적 없음"보다 낫다.
