# ORB-208 — 남은 화면 안내 다듬기 · 개발 가이드

조사 기준: 2026-11-13, `feat/ORB-208`, 기준 커밋 `02d9018`. 이 문서는 사용자가 승인한 구현 가이드예요. 구현·시험·빌드는 이 작업 폴더에서 하고, git add·커밋·push는 하지 않아요.
근거는 [이슈 #208 본문](https://github.com/bigbulgogiburger/orbit/issues/208), [UAT42 2회차 결과](https://github.com/bigbulgogiburger/orbit/issues/208#issuecomment-6801894232), `docs/next-steps.md` 3-3, `docs/ORB-206-dev-guide.md`, 이번 지시서의 사용자 결정이에요. 마지막 자동 착수 댓글은 시험 결과가 아니어서 2회차 결과 댓글을 기준으로 삼았어요.

## 요구

| id | 검증할 동작 | 근거 TC | DoD |
|---|---|---|---|
| R1 | 승인 요청 본문과 일감 상세 내용의 `##` 머리글·목록이 읽기 쉬운 구조로 보여요. 긴 요청은 본문을 내리기 전에도 답할 단추가 보여요. | K-06 | D1·D2 |
| R2 | 대화·실행 기록·일감의 맡기기 기록·권한 넓히기 본문에서 같은 일은 ‘맡기기’로 부르고 문장은 해요체로 써요. 원래 저장된 기록과 코드 이름은 바꾸지 않아요. | K-08 | D2 |
| R3 | 승인 요청의 주 단추 ‘승인’은 다른 답 단추의 오른쪽 끝에 있어요. 일감 목록의 기존 오른쪽 주 단추와 맞춰요. | K-11 | D2 |
| R4 | 서버가 같은 변경을 같은 대상 가지에 병합했다는 사실을 주면 결정 카드 머리글이 정확히 ‘병합됨’이에요. 모르면 기존 머리글이에요. 승인 효력이나 판정은 달라지지 않아요. | Q-15, 사용자 결정 2026-11-13 | D3 |
| R5 | 첫 세팅에 같은 종류 연결이 있으면 그 연결을 확인하게 안내해요. 새 연결은 권하지 않아요. 누르는 사이 같은 종류가 생겼거나 목록을 못 읽으면 만들지 않아요. | UAT1-07① | D4 |
| R6 | 홈의 장식과 쉬는 표정은 계속 움직이지 않아요. 숨긴 탭과 움직임 줄이기 설정에서는 계속 도는 움직임이 멈춰요. 실제 진행·오류를 알리는 글은 남아요. | UAT1-07② | D5 |
| R7 | 마지막 예산 막힘 이유는 말풍선과 입력 위 띠를 합쳐 한 번만 보여요. 예산 화면의 ‘대화로 돌아가기’로 출발한 같은 대화를 다시 열 수 있어요. | UAT2-01① | D6 |
| R8 | 쓰기가 거부된 실행은 연결된 권한 요청이 열림·답 접수·승인 적용·거절 적용 중 무엇인지 알려 줘요. 접수된 승인만으로 넓혀졌다고 하지 않아요. | UAT2-01② | D7 |
| R9 | 읽기 전용 확인에서 실행은 끝났지만 중단 여부를 모르면 그 이유를 알려 줘요. 금고 호출 실패는 금고 도구가 없는 경우와 다른 안내를 줘요. | UAT1-04의 확인 대상 두 줄 | D8 |
| R10 | 이전 PR의 권한 차단·Enter 전송·한국어 오류·예산 안내·다시 확인 중 표시를 유지해요. 서버 검사와 기존 시험은 약하게 바꾸지 않아요. | P-12·Q-04·O-12·L-12·K-09·K-10·M-07·Z-01 | D9~D13 |

## 범위 밖

- 대화 속 `이름=값` 가리기 확대, 에이전트 만들기 대화의 새로고침 뒤 자동 이어가기, 팀의 일감 대화 열람 범위, #178, ‘두뇌 → 모델 연결’ 용어 변경은 하지 않아요.
- 저장소 전체의 말투·용어를 치환하거나 과거 승인 본문·감사 기록을 다시 쓰지 않아요. `delegate` 같은 식별자·API·감사 kind는 그대로예요.
- `docs/planning/decisions.md`와 `docs/data-boundary/`는 수정하지 않아요. 새 승인 의미·자동 병합·자동 재전송·예산 우회·서버 권한 완화도 없어요.
- 본 저장소의 진행 중인 시험과 파일에는 손대지 않아요. 이 단계의 작업 폴더 밖 쓰기는 지시서가 지정한 B-REPORT.md뿐이에요. ui/node_modules 심볼릭 링크는 유지해요.

## 설계

### 조사로 확인한 현재 상태

| 확인한 곳 | 현재 코드와 해석 |
|---|---|
| `ui/src/components/common.tsx:499` | `Prose`는 줄바꿈만 보존하는 일반 글이에요. 승인 본문(`pages/approvals.tsx:150`)과 일감 내용(`pages/work.tsx:477`)이 이 부품을 써요. |
| `ui/src/pages/approvals.tsx:194` 부근 | 답 목록은 본문 아래이며 서버 옵션 순서대로 그려요. 앞선 PR의 `canAnswer`·`blockedAnswers`·`roleBlock`·본 화면 해시는 이미 있어요. |
| `ui/src/pages/repo.tsx:235` 부근 | 위 결정 카드는 `v.question`을 그대로 보여요. 아래 `MergeGatePanel`만 `mergedStateOf`로 병합 사실을 알아요. |
| `src/web/api/merge.ts:29` · `ui/src/lib/merge-gate.ts:77` 부근 | 서버는 해당 head·대상의 기록을 `mergedRecord`로 주며, 화면은 `ALREADY_MERGED`도 함께 확인해요. `test/web/orb194-server.test.ts:194` 이후가 다른 head·대상·기록 없음의 반례를 이미 다뤄요. |
| `ui/src/components/first-setup.tsx` · `ui/src/lib/setup.ts` | ‘이걸로 연결’은 이름 충돌과 `createOnly`를 지키지만 같은 종류의 다른 이름은 막지 않아요. 감지 결과와 기존 목록은 이미 읽고 있어요. |
| `ui/src/index.css:446` 이후 · `components/orbit-hero.tsx` | 쉬는 표정·궤도·별·가운데 빛이 무한으로 돌아요. `prefers-reduced-motion`은 이미 멈추도록 되어 있어요(543~560줄). `visibilitychange`에 따른 명시적 정지는 없어요. 33개와 CPU 10%는 UAT 기록이며 이번 단계의 재측정값은 아니에요. |
| `ui/src/components/clarify-chat.tsx:47` 이후 | 마지막 막힘 줄을 목록 안 `Prose`와 목록 밖 `Notice`에 함께 그려요. `test/web/orb206-ui.test.ts`도 현재 이 두 출력을 각각 요구해서 수정 대상이에요. |
| `src/approvals/brain-permission.ts:194` 부근 · `src/web/api/delegate.ts:55` 부근 | 근거 실행별 열린 요청만 찾아 `permissionRequestId`로 줘요. 닫히면 null이라 적용·거절을 구분할 수 없어요. 승인 답 접수와 적용은 다른 상태예요. |
| `src/brains/readonly-probe.ts:531` · `src/brains/types.ts:103` | `mustHold`는 `completed`라도 `providerStopped === "unknown"`이면 true인데 이유는 무조건 ‘끝까지 돌지 않았다’예요. 판정은 맞고 설명만 틀려요. |
| `src/vault/index.ts:19,42,176~211` | 15초 뒤 실패도 같은 `UNAVAILABLE`·503 안내로 모여요. 30초 닫힘과 재확인 경로가 이미 있어요. |

`git log --oneline 02d9018 -20`과 `git show f5ba487^2`를 확인했어요. PR #210의 실제 수정 커밋은 `1aa2a00`이에요. `git diff f5ba487^1 f5ba487^2 -- src/brains/readonly-probe.ts src/vault/index.ts`는 비어 있어 R9 두 건은 고쳐지지 않았어요. 반면 2회차에서 통과한 P-12·Q-04·O-12·L-12·K-10·M-07·K-09·Z-01은 해당 코드·시험이 있어서 다시 구현하지 않고 회귀로 지켜요.

### 본문·단추·말투

- 새 `ui/src/lib/markdown.ts`가 글을 머리글·문단·목록 블록으로만 나누고, 새 `ui/src/components/markdown.tsx`가 React 요소로 그려요. `#`~`######`, `-`·`*`·`+`, 번호 목록, 권한 본문에 이미 쓰는 두 칸 중첩 목록을 다뤄요. HTML·링크·이미지·미지원 구문은 글자 그대로예요. 새 의존성·HTML 삽입·외부 글꼴은 없어요. `common.tsx`의 `Prose`는 그대로 두고 승인 본문과 일감 내용 두 곳만 새 부품을 써요.
- 새 `ui/src/lib/approvals.ts`에는 답 옵션의 표시 순서만 둬요. 이미 발급된 본문 글자는 고쳐 쓰지 않아요. 옵션 사본에서 approve만 마지막으로 옮기고 다른 답의 상대 순서는 유지해요. 추천이 거절·보류여도 주 단추 위치는 같아요. 서버의 `a.options`·본문·`viewHash`는 건드리지 않아요.
- `pages/approvals.tsx`의 답 단추 묶음 하나를 긴 본문 위로 옮겨요. 좁은 화면은 한 열로 내려가되 승인은 마지막이에요. 권한 없는 이유·선택 설명·확인창·`freeze`·`changedSince`·`seenViewHash`·중복 클릭 방지를 그대로 둬요. 적용 단추도 위쪽 행동 영역의 오른쪽에 둬요.
- `pages/runs.tsx`에서는 실행 종류의 화면 이름만 로컬로 ‘맡기기’로 덮어써요. 공용 `labels.ts`를 바꿔 홈·다른 화면까지 한꺼번에 치환하지 않아요. `pages/work.tsx`의 관련 설명·멈추기 확인·‘위임 기록’은 ‘맡기기 기록’ 등으로 맞춰요. `lib/clarify.ts`의 해당 안내도 해요체로 맞춰요. 서버가 저장한 과거 실행 요약·사용자 글은 치환하지 않아요.
- `src/approvals/brain-permission.ts`의 `bodyOf`에서 새로 발급할 문장만 해요체로 고쳐요. 이미 발급된 요청의 본문은 **글자를 바꿔 보여 주지 않고** 저장된 그대로 보여 줘요(머리글·목록 구조만 그려요) — 사람이 본 글과 저장 본문이 달라지면 안 되기 때문이에요(오케스트레이터 결정 2026-11-13). 저장 본문·답 해시·권한 검사는 유지해요. `test/approvals/orb200-brain-permission.test.ts`의 ‘사라집니다/씁니다’ 두 기대는 새 문장으로 정확히 바꾸되 근거·인원·권한·상한 단언은 모두 남겨요.

### 병합 뒤 결정 카드

- `pages/repo.tsx`로 대상 선택 상태와 게이트 `useApi` 하나를 올리고 `components/merge-gate.tsx`가 그 결과·다시 읽기·대상 변경을 받아 쓰게 해요. 위 카드를 위해 같은 무거운 API를 한 번 더 부르지 않아요. 기존 `rangeUrl`·SSE 다시 읽기·`refreshing`을 따라요.
- `lib/merge-gate.ts`의 표시 도우미는 `mergedStateOf(g)`가 있고 게이트의 head·base가 현재 카드의 head·base와 맞을 때만 ‘병합됨’을 줘요. 현재 프로젝트·저장소·대상으로 조회한 응답이어야 해요. 다른 범위의 옛 응답, 읽는 중 값 없음, 오류, 기록 없음은 원래 `v.question`을 써요. 이전 범위의 성공 결과를 새 범위에 붙이지 않아요.
- 머리의 ‘왜 지금 물어요’도 ‘병합 결과’로 맞추고 서버의 commit·시각을 보여 줘요. 아래 추천·빈틈은 기존 카드 근거임을 설명하고 그대로 읽을 수 있게 둬요. `verdict`·`isEffective`·답 접수/적용 판정과 변경 단추의 역할 차단은 바꾸지 않아요. viewer도 서버의 사실은 읽되 행동 권한은 생기지 않아요.

### 첫 세팅과 홈 움직임

- `components/first-setup.tsx`와 `lib/setup.ts`에서 감지 종류와 이미 읽은 정상 두뇌 목록을 비교해요. 같은 종류가 하나라도 있으면 기존 이름들과 ‘연결 확인’을 보여 주고 그 종류의 ‘이걸로 연결’을 그리지 않아요. 여러 개면 사람이 고르게 하고 임의 연결을 기본값으로 바꾸지 않아요. 실패한 기존 연결도 새로 만들기로 덮지 않고 두뇌 설정으로 안내해요.
- 클릭 직전 목록을 다시 읽어서 같은 종류가 새로 생겼으면 POST하지 않고 목록 갱신을 안내해요. 목록 읽기 실패도 만들지 않아요. 다른 종류를 새로 만들 때의 `createOnly`·이름 충돌 처리·지문에 묶인 probe는 그대로예요. 에이전트 만들기 화면의 연결 정책까지 바꾸지 않아요.
- `app.tsx`에서 현재 화면과 `document.hidden`을 초기부터 문서 속성으로 반영하고 `visibilitychange`에서 갱신해요. 해제 때 청취기·속성을 정리해요. 타이머나 계속 도는 자바스크립트는 추가하지 않아요.
- `index.css`는 홈에서 궤도·반대 궤도·가운데 빛·별·장식 점과 idle/sleeping/retired 표정의 무한 애니메이션을 없애요. 이 장식 선택자들은 `orbit-hero.tsx`·`mascot.tsx`에 이미 있어 그 파일은 고치지 않아요. 실제 working/waiting/error 표정과 요청 대기 표시는 보이는 화면에서 유지해요. 숨긴 문서는 자손과 `::before`·`::after`까지 일시 정지해요. 기존 움직임 줄이기 규칙은 약하게 만들지 않아요.

### 예산 막힘 한 번 표시와 돌아오기

- `components/clarify-chat.tsx`와 `lib/clarify.ts`에서 열린 대화의 마지막 held 줄은 목록 안 말풍선 대신 목록 밖 띠 하나에만 보여 줘요. 지난 held 줄·읽기 전용 지난 대화는 기록으로 남겨요. ESTOP·모르는 코드도 이유를 지우지 않고, 예산 링크는 여전히 정확한 `BUDGET_UNSET`에만 있어요. 일반 실패 알림은 숨기지 않아요.
- `lib/store.ts`에 이번 예산 이동의 출발 주소·세션 id·목적·프로젝트·에이전트 id만 임시로 보관해요. `ClarifyChat`의 예산 링크에서 출발 대화를 기록하고 만들기 창을 닫아요. `pages/budget.tsx`는 이 정보가 있을 때 ‘대화로 돌아가기’를 보여 줘요. 예산 저장 성공 뒤에도 버튼이 남고, 예산을 정했다고 자동 전송·새 대화·맡기기를 하지 않아요.
- 일감 대화는 원래 에이전트 화면으로 돌아가 `work-chat.tsx`가 기존 목록과 선택한 같은 세션을 다시 읽어요. 만들기 대화는 `app.tsx`가 해시 이동이 끝난 뒤 `create-dialogs.tsx`를 열고 `agent-builder.tsx`에 이번 복귀의 세션 id를 전달해요. 기존 `GET /api/clarify/:id`를 써서 서버 권한과 목적을 다시 확인해요. 해시 이동 중 새 창이 곧바로 닫히는 경합도 시험해요.
- 복귀 정보는 성공적으로 복귀·다른 대화 시작·로그인 세션 변경 때 비워요. 주소는 기존 `inAppHref`로 검증하고 모르는 길·외부 주소·다른 세션으로의 복귀를 거절해요. localStorage·sessionStorage·DB·주소에 대화 내용을 저장하지 않아요. 새로고침하면 임시 정보가 없어져 새로고침 복원 기능으로 넓어지지 않아요. 권한이 없어졌거나 대화가 닫혔으면 서버 결과대로 안내하며 자동으로 다시 열지 않아요.

### 권한 요청의 닫힌 상태

- `src/approvals/brain-permission.ts`의 읽기 도우미를 근거 실행별 요청 상태 조회로 넓히고 `src/web/api/delegate.ts`가 `permissionRequest: {id,status,answer,appliedAt,effectLive}` 또는 null을 더해 줘요. 근거는 `payload.evidenceRunId`가 정확히 같은 요청뿐이에요. 본문·전체 payload·비밀은 새 응답에 싣지 않아요.
- 기존 `permissionRequestId`는 open/answered일 때만 id를 주는 계약을 유지해요. `test/web/orb207-denial.test.ts`의 닫힌 요청 id=null 단언을 지우지 않아요. 새 필드로만 닫힌 상태를 설명해요. 새 필드를 못 읽는 옛 응답·모르는 상태는 지금의 보수적인 안내를 써요.
- `pages/work.tsx`의 로컬 응답 형과 `lib/setup.ts`의 `writeDeniedNote`를 함께 맞춰요. 새 형의 쓰기 거부는 ‘이 실행에서 쓰기가 거부됐어요’라는 과거 사실로 써서 지금도 읽기 전용이라고 단정하지 않아요.

| 서버 사실 | 일감 줄의 안내 |
|---|---|
| open | 권한 넓히기 요청이 기다리고 있어요 + 요청 보기 |
| answered | 답이 접수됐고 적용 전이에요 + 요청 보기. approve여도 권한이 넓어졌다고 하지 않아요. |
| applied + approve + 적용 시각 | 권한 넓히기를 승인해 적용했어요 + 적용한 요청 보기 |
| 위 상태의 effectLive가 false 또는 확인 불가 | 적용 이력은 남기되 현재 권한은 두뇌 화면에서 확인하라고 알려 줘요. |
| applied + reject | 권한 넓히기를 거절했어요 + 요청 보기 |
| applied + hold | 보류로 닫혔어요. 권한은 넓히지 않았어요. |
| expired / superseded | 만료됐어요 / 다른 요청으로 바뀌었어요. 적용됨이라고 하지 않아요. |
| 없음·모르는 상태·빠진 필드 | 기존 안내예요. 다른 실행의 요청이나 모델 글에서 상태를 추측하지 않아요. |

### 확인 대상 두 줄의 보완

- `src/brains/readonly-probe.ts`는 기존 `mustHold` 분기는 유지해요. outcome이 completed인데 중단 확인이 unknown인 경우 ‘실행은 끝났지만 두뇌가 멈췄는지 확인하지 못해 읽기 전용을 증명하지 못했어요’로 구분해요. 다른 실패는 해당 outcome을 포함한 안내예요. 증명 못 함·실패·증명됨의 조건과 비밀 가림은 그대로예요.
- `src/vault/index.ts`는 도구를 찾지 못한 경우에는 설치/대체 인증 안내, 도구 호출 뒤 실패한 경우에는 ‘OS 비밀 금고의 응답이 늦거나 잠겨 있어 지금 작업을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요’라는 고정 안내를 줘요. 실패만 보고 정확한 원인을 단정하지 않아요. 시간 초과 전용 오류 종류를 추가하지 않고, 15초 호출 제한·30초 닫힘·자기 시험 복구·503·평문 대체 금지는 유지해요. 실패 응답의 stdout·stderr는 안내에 절대 섞지 않아요.

### 파일과 기존 패턴

위에 적은 파일만 고치고, 새 시험은 아래 DoD의 `test/web/orb208-*.test.ts` 8개예요. 화면 시험은 `test/web/orb206-ui.test.ts`처럼 `ui/src`를 읽고 가짜 요소 트리로 실행하거나 순수 함수를 직접 불러요. React 시험 환경이나 브라우저 시험 의존성을 추가하지 않아요. 서버 상태는 기존 `test/web/helpers.ts`의 임시 앱·메모리 DB·로그인으로 확인해요. 금고는 실제 OS 금고 대신 주입한 가짜 도구와 시계를 써요.
`ui/.claude/docs/reference/ui.md`에는 새 본문 표시·한 번 표시·복귀·게이트 공유 패턴을, `.claude/docs/reference/web-api.md`에는 새 표시용 응답 필드를 적어요. 가이드 확정 경로는 `docs/ORB-208-dev-guide.md`예요. 화면 결과는 구현 마지막에 빌드하고 `web/index.html`·`web/.build-stamp`와 빌드가 만든 해시 이름 자산을 같이 반영해요. 자산 이름은 빌드 전 모르므로 사이드카에는 대표 두 경로만 적어요.
한 레인(`opus`, 추가 worktree 없음)으로 진행해요. 본문·대화·`setup.ts`·앱 상태를 여러 요구가 함께 고치므로 레인을 나누면 같은 파일과 검증 순서를 조정해야 해요.

## 작업 항목

1. D1~D8의 실패를 재현하는 시험부터 추가해요. 현재 두 번 표시를 요구하는 `orb206-ui.test.ts`는 ‘보이는 이유 한 번·목록 밖 링크 하나·지난 기록 보존’으로 더 강하게 바꿔요. `orb200-brain-permission.test.ts`는 새 말투 기대 두 곳만 고쳐요.
2. 본문 부품·표시용 옵션 순서·답 단추 위치·지정한 글을 바꾸고 D1·D2로 확인해요.
3. 게이트 읽기를 공유하고 병합 사실에만 머리글을 바꿔 D3의 긍정·거부 사례를 확인해요.
4. 첫 세팅 재사용과 홈/숨긴 탭 움직임을 바꾸고 D4·D5로 확인해요.
5. 막힘 한 번 표시·두 대화의 예산 복귀를 잇고 D6으로 확인해요. 서버 API·예산 입장 조건은 고치지 않아요.
6. 권한 요청의 표시용 필드를 추가하고 닫힌 상태·접수/적용 차이를 D7로 확인해요.
7. 읽기 전용·금고 안내를 고치고 D8로 판정·비밀 보호·대기 시간의 회귀를 확인해요.
8. 참고 문서와 확정 가이드를 맞춘 뒤 D9·D10, UI 빌드·재현 D11, 실제 입력기 D12를 확인해요. 마지막 자동 확인은 D13의 `npm run test:s4` 전체예요. 실패하면 해당 파일만 재실행하고 새 변경·실패 없이 전체를 반복하지 않아요.

## DoD

아래는 구현 뒤 실행할 명령이에요. 실제 결과와 기존 실패 구분은 B-REPORT.md에 적어요. 모든 자동 프로브의 작업 위치는 저장소 루트(`cwd: null`)예요. 시험 출력(TAP)의 실패 0건과 건수 하한을 함께 보고, 로컬 검사 도구가 건수를 읽도록 `tests=N`도 출력하는 기존 감싸기 방식을 써요. 명령의 종료 코드도 그대로 전달해요.
현재 `test/web/**/*.test.ts`는 60개 파일이에요. 줄 시작의 `test(` 등록문은 588개이며 action-button +3, orb198-commit +1, review-redaction +46, review-run +3, run-error +2, run-isolation-warning +9, sidebar-focus +8, use-api +1을 펼치면 661건이에요. 이것은 코드에서 센 등록수이며 실제 시험 실행값은 아니에요. D13 하한은 기존 661건이고 새 시험이 더해져도 이 하한을 낮추지 않아요.

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 여부 |
|---|---|---|---|---|
| D1 | K-06: 승인 본문·일감 내용의 머리글과 중첩 목록을 그리며 HTML·이미지·바깥 자원을 실행하지 않아요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-prose.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 10건 이상 | 아니요 |
| D2 | K-06·K-08·K-11: 긴 본문 위에 답 단추가 있고 승인이 오른쪽 끝이에요. 지정한 화면 글만 해요체·맡기기로 바뀌며 본 화면 해시·권한 차단은 유지돼요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-actions-copy.test.ts','test/approvals/orb200-brain-permission.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 8건 이상 | 아니요 |
| D3 | Q-15: 같은 변경·대상에 대한 서버 병합 사실이 있을 때만 카드 머리가 병합됨이에요. 기록 없음·다른 범위·오류는 기존 표시이며 HOLD·효력·viewer 차단은 그대로예요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-merged-card.test.ts','test/web/orb194-server.test.ts','test/merge/ui.test.ts','test/merge/push-ui.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 12건 이상 | 아니요 |
| D4 | UAT1-07: 같은 종류 연결은 기존 연결 확인으로 안내해요. 누르는 사이 같은 종류가 생겨도 새 연결 POST는 0건이며 읽기 실패·viewer·이름 충돌도 기존 연결을 바꾸지 않아요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-setup-reuse.test.ts','test/web/orb196-setup.test.ts','test/web/orb196-setup-ui.test.ts','test/web/orb196-create-only.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 8건 이상 | 아니요 |
| D5 | UAT1-07: 홈 장식·쉬는 표정의 무한 움직임은 0개예요. 숨긴 탭은 의사 요소까지 일시 정지하고 움직임 줄이기 설정도 지켜요. 진행 상태 글과 필요한 진행 표시는 남아요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-motion.test.ts','test/web/orb-mascot.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 6건 이상 | 아니요 |
| D6 | UAT2-01①: 마지막 막힘 이유는 화면에 한 번만 보여요. 예산에서 같은 일감 대화 또는 만들기 대화로 돌아오며 새 대화·자동 재전송·권한 우회·새로고침 복원은 생기지 않아요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-budget-return.test.ts','test/web/orb206-ui.test.ts','test/web/orb198-ui.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 12건 이상 | 아니요 |
| D7 | UAT2-01②: 같은 근거 실행의 열림·접수·승인 적용·거절 적용·보류·만료·대체를 구분해요. 접수만 된 승인이나 다른 실행의 요청을 권한 적용으로 표시하지 않아요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-permission-state.test.ts','test/web/orb207-denial.test.ts','test/web/orb207-ui.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 16건 이상 | 아니요 |
| D8 | UAT1-04: completed+중단 확인 불가는 증명 못 함과 정확한 이유예요. 금고 도구 없음과 호출 실패를 구분하며 15초 제한·30초 닫힘·비밀 비노출은 유지돼요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-diagnostics.test.ts','test/brains/readonly-probe.test.ts','test/vault/vault.test.ts','test/vault/orb195-brain.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 10건 이상 | 아니요 |
| D9 | P-12·Q-04·O-12·L-12·K-09·K-10·M-07·Z-01: 이전 묶음의 권한·입력·안내 회귀와 서버 권한 검사·판정 불변식이 통과해요. | `node -e "const r=require('node:child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','--test-concurrency=4','test/web/orb208-ui.test.ts','test/web/orb200-ui.test.ts','test/web/authz.test.ts','test/contract/invariants.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exit(r.status??1)"` | `# fail 0` · 20건 이상 | 아니요 |
| D10 | 서버·시험·화면의 타입 검사가 통과해요. | `npm run typecheck && npm --prefix ui run typecheck && echo ORB208_TYPES_OK` | `ORB208_TYPES_OK` · 종료 0 | 아니요 |
| D11 | 화면 빌드와 재현 확인이 통과해요. web 결과는 빌드로만 만들어요. | `npm --prefix ui run build && npm --prefix ui run verify && echo ORB208_BUILD_OK` | `ORB208_BUILD_OK` · 종료 0 | 아니요 |
| D12 | 맥 한글 입력기로 두 대화 입력의 조합 중 Enter는 보내지 않고, 조합이 끝난 Enter는 한 번만 보내요. Shift+Enter는 줄바꿈이에요. Safari·Chrome에서 확인해요. | 없음 (`null`) | 실제 입력기에서 기재한 세 동작 | 예 |
| D13 | 마지막으로 npm run test:s4 전체가 실패 0건이고 기존 661건 이상이에요. 새 시험을 포함하며 기존 시험은 빠뜨리지 않아요. | `node -e "const r=require('node:child_process').spawnSync('npm',['run','test:s4'],{shell:true,encoding:'utf8',maxBuffer:64*1024*1024});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');const m=/^# tests ([0-9]+)/m.exec(r.stdout??'');console.log('tests='+(m?.[1]??''));process.exitCode=r.status??1"` | `# fail 0` · 661건 이상 | 아니요 |

새 시험의 최소 구성은 D1 10건(머리글·문단·세 종류 목록·중첩·빈 글·HTML·링크/이미지 문자 보존), D2 8건(긴 글 위 단추·approve 마지막·원본 순서 보존·추천과 독립·viewer/모름 차단·해시·기존/새 본문 말투·화면 한정 용어), D3 12건(병합 표시와 기록 없음·다른 head/base/대상·오류·늦은 응답·PASS만 있음·접수만 있음·효력 보존·viewer·단일 조회), D4 8건(기존 한 개·여러 개·실패 연결·없음·도중 생성·읽기 실패·충돌·viewer), D5 6건(홈 장식·쉼·작업 중·초기 숨김·변경/정리·움직임 줄이기), D6 12건(한 번 표시·과거/읽기 전용 보존·모르는 코드·링크 하나·두 목적 복귀·창 열기 경합·정보 비움·잘못된 길·권한 철회·자동 전송 없음·새로고침 정보 없음), D7 16건(상태 표 각 갈래·접수만 된 승인/거절·현재 효력 소멸·다른 근거 실행·옛 응답·모름·거부 없음·기존 필드 보존), D8 10건(completed/unknown·실패·증명 대조·도구 없음·실패/시간 초과·30초 닫힘·회복·503·비밀 비노출·판정 보존)으로 잡아요. 각 파일의 하한은 새 시험만으로도 채워요.

## 리스크

- 작은 화면 문제지만 예산 복귀는 만들기 창의 닫힘·재열림, 권한 상태는 서버 응답까지 걸쳐요. 복귀 정보는 한 칸만 두고 명시적 예산 왕복에만 써서 일반 대화 복원 기능으로 키우지 않아요. 로그인한 사람 정보가 바뀌면 즉시 비워요.
- 병합 표시를 위해 조회를 늘리면 #178 범위까지 커져요. 기존 요청 하나를 공유하고 현재 범위와 맞는지 검사해요. 카드 판정·게이트 입력·실효 승인 계산은 고치지 않아요.
- 과거 본문을 바꾸면 사람이 본 글·해시와 달라질 수 있어요. 저장 본문과 표시 글자는 그대로 두고 머리글·목록 구조만 그려요. 목록 파서는 HTML을 만들지 않으며 표·전체 마크다운 기능으로 확대하지 않아요.
- 적용 이력은 지금 권한과 다를 수 있어요. 과거 거부는 과거형으로 쓰고 적용 이력과 현재 효과를 구분해요. 다른 실행이나 프로필 이름만으로 승인됐다고 연결하지 않아요.
- 소스 기반 화면 시험은 실제 배치·GPU 사용량을 모두 증명하지 못해요. 다음 UAT에서 긴 본문·360px·다크 화면과 보이는/숨긴 탭을 실제 브라우저로 다시 확인하고 CPU는 같은 기기·자료·시간으로 비교해요. 이번 단계에서 33개 재측정이나 성능 개선을 주장하지 않아요. 자동으로 제어하기 어려운 실제 한글 입력기만 DoD의 사람 확인으로 남겨요.
- 검증은 이 작업 폴더에서 지정한 순서로 실행해요. 본 저장소의 진행 중인 시험에는 손대지 않고 기존 반례를 삭제하거나 하한을 낮추지 않아요. 최종 `npm run test:s4`만으로는 brains/vault/approvals 시험을 덮지 못하므로 D2·D8·D9의 별도 프로브도 필수예요.

2단계 검증 조건: `test:s4`의 기존 #212 실패는 `readonly-probe-api.test.ts` 3건, `ui-bundle.test.ts` 1건, `shutdown.test.ts` 1건, `offload-cancel-r1.test.ts` 1건이에요. 이 목록만 그대로 실패하고 다른 실패가 없으면 지시서 기준으로 통과해요. 시험 자체나 판정은 약하게 바꾸지 않아요. D13의 출력 감싸기는 큰 진단이 중간에 잘리지 않게 64MiB로 늘리고 process.exitCode로 출력을 모두 전달한 뒤 종료해요. D11은 실제 인덱스를 건드리지 않는 임시 인덱스에 승인된 새 UI 소스 세 개만 포함해 실행해요.

## 2026-11-16 최신 main(`588ab30`)에서 다시 확인 — 레인 A
#214(이 가이드의 구현)가 머지된 뒤 이슈만 열려 있었다. 그 뒤 들어온 묶음(#283~#306)이 되돌린 곳이 없는지 항목마다 다시 확인했다. **새로 고칠 것은 없었다.**

| 항목 | 결과 | 근거 |
|------|------|------|
| P-12·Q-04·O-12 권한 없는 사람의 버튼·안내 | 이미 고쳐짐(#210) — 이번엔 손대지 않음(레인 C #299 권한 단추와 겹치는 화면) | `orb208-ui` 12건 통과 |
| L-12·K-10·M-07·K-09·Z-01 | 이미 고쳐짐(#210, 2회차 P) | `orb208-ui`·`orb206-ui` 통과 |
| K-06 승인 본문·일감 내용의 `##`·목록 · 긴 요청의 답 단추 | 이미 고쳐짐(#214) | 가지 데몬 확인: 에이전트 25명 권한 넓히기 요청 — 머리글 '넓어지는 범위·근거 실행 기록·바뀌지 않는 것', 목록 30줄, `##` 원문 0, 답 단추는 본문 위(화면 402px) / 일감 '## 목표·## 범위' → 머리글·목록 5줄, 원문 0. `orb208-prose` 13건 |
| K-08 말투·'위임' | 이미 고쳐짐(#214, #291 '맡기기' 전체) | 권한 요청 화면 '위임' 0·'~니다' 0, 일감 화면 '위임' 0. `orb208-actions-copy` 10건·`orb200-brain-permission` 33건 |
| K-11 주 단추 위치 | 이미 고쳐짐(#214) | 답 단추 거절·보류·**승인**(맨 오른쪽, x 328→567→806) |
| Q-15 병합 뒤 카드 머리 | 이미 고쳐짐(#214 — 사용자 결정 '병합됨') | `orb208-merged-card` 12건 |
| UAT1-07① 첫 세팅이 같은 종류 연결을 또 권함 | 이미 고쳐짐(#214) | `orb208-setup-reuse` 8건 |
| UAT1-07② 홈 무한 애니메이션 33개 | 이미 고쳐짐(#214) | 가지 데몬의 쉬는 홈(일하는 에이전트 없음)에서 `document.getAnimations()` 중 무한 반복·실행 중 **0개** — 장식은 `animation: none`, 일하는 표정·로딩 표시는 의도대로 남는다(그때는 0이 아님). `orb208-motion` 6건 |
| UAT2-01① 예산 막힘 두 번 · 대화로 돌아가기 | 이미 고쳐짐(#214) | `orb208-budget-return` 25건 |
| UAT2-01② 권한 요청 닫힌 상태 | 이미 고쳐짐(#214) | `orb208-permission-state` 17건·`orb207-denial` 6건 |
| UAT1-04 읽기 전용 확인 이유·금고 호출 실패 안내 | 이미 고쳐짐(#214) | `orb208-diagnostics` 10건 |
| D12 맥 한글 입력기 조합 중 Enter | **사람 확인 남음** — 헤드리스·Aside 합성 키로는 입력기 조합을 재현할 수 없다 | UAT45 에서 Safari·Chrome 실제 입력기로 |

- 화면 확인: 2026-11-16 맥 · 이 가지 데몬(임시 홈, ORBIT_DEV=1, 127.0.0.1:4815) · Aside repl — 스크린샷 scratchpad `u208/orb208-{card,work}.jpg`(커밋 안 함). 데몬 내림
- 시험: 위 표의 ORB-208 시험 9개 + `orb206-ui`·`orb207-denial`·`orb200-brain-permission` 를 하나씩 돌려 158건 통과·실패 0
