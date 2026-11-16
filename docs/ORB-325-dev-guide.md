# ORB-325 — 보기 전용·결정 계정 하트비트 머리 무너짐(Major) 외 좁은 폭 넘침·잘림·이유 줄 자리(UAT46)

UAT46(빌드 58b56b3) 측정·재확인에서 나온 같은 뿌리 결함 11항목. 최신 origin/main 58b56b3 에서 시작.

## 먼저 최신 main 에서 재현 (58b56b3)

11항목 모두 코드에서 그대로 확인했다 — 다른 묶음이 이미 고친 것 없음.

| # | 현상 | 원인(코드) |
|---|---|---|
| 1 (Major) | viewer·approver 하트비트 머리 제목·부제가 5~124px 로 눌림 | `components/common.tsx PageHeader` 단추 묶음이 `shrink-0` 이고 폭 상한이 없다. 머리 단추 묶음(`FormActions`) 안의 꺼진 이유 줄(p)은 `basis-full` 이지만 그 글의 한 줄 길이가 묶음의 max-content 폭이 되어, 묶음이 이유 문장 길이만큼 넓어지고 제목 칸(`min-w-0`)이 0 가까이 밀린다. owner 는 이유 줄이 없어 정상 |
| 2 | 홈 요약 칩 부제가 360 폭에서 칩 테두리 밖으로 | `SummaryPill` 부제 `whitespace-nowrap` — 두 칸 격자에서 접을 수 없다 |
| 3 | 실행 기록 360 '일감 대화 · 보류' 줄 이유 문장이 9px('예' 한 글자) | 머리 줄이 `truncate` 한 줄이고, 대화 턴 보류는 이유가 머리 글(text)에 들어 있다(`run-text.ts` 대화 보류 분기는 reason 을 비움) — 곁의 `BUDGET_HARD` 표지(shrink-0)에 밀림 |
| 4·5 | 예산 사건 이름 'uat-budg…'·'전체 · 실…', 풍선은 이름만 | 이름 칸 `min-w-0 flex-1 truncate`(기준 폭 0) — 카드 링크·표지가 붙은 줄에서만 좁아짐 |
| 6 | SI/SM 공수 탭 꺼진 「확정 카드 받기」 이유가 왼쪽 거르기 칸 아래 | 단추가 홀로 `ml-auto` — `ActionButton` 의 이유 줄(p)이 바깥 flex-wrap 의 새 줄 왼쪽으로 |
| 7 | 만들기 창 '설명해서 만들기' 꺼진 「대화 시작」 이유가 창 왼쪽 끝 | 단추 줄이 `FormActions` 아닌 `div justify-end` — 이유 p 가 text-align start |
| 8 | 실행 장소 docker 양식 예시 'node:22-bookw'·'비우면 default(' 잘림 | 340px 곁 칸에서 `SpecForm columns={2}` — 칸이 약 140px. 게다가 고정폭 글꼴 |
| 9 | 트래커 '바깥 변경(PR)' 자리표시 글이 고정폭 | `host-changes.tsx` 입력칸 `font-mono` 가 placeholder 에도 |
| 10 | 일감 화면 부제가 세 줄, 셋째 줄 첫머리 '·끝내요.' | 1번과 같은 뿌리 — 머리 단추 묶음 안 「새 일감」 꺼진 이유 줄(p)이 같은 flex 줄에 붙어 묶음을 넓힘 |
| 11 | 스킬 켜기 카드 SKILL.md 미리보기 인라인 코드 백틱이 글자로 | `lib/markdown.ts inlineParts` 가 굵게만 해석 |

## 결정 (unattended — 이슈 '원인·수정 방향' 그대로)

1. **머리 틀 한 곳에서** — `PageHeader` 단추 묶음에 폭 상한 `lg:max-w-[min(36rem,55%)]`(일감 화면 거르기 두 칸 + 보기 전환 + 새 일감 ≈ 530px 이 한 줄에 드는 폭), 제목 칸 `lg:flex-1`(남은 폭을 다 씀 — 최소 45%). 묶음 바로 아래 이유 줄(p)은 `order-last basis-full text-right` 로 단추들 아래 오른쪽 한 줄(#316 규칙). 화면마다 따로 고치지 않는다 — 하트비트·일감 둘 다 이 한 곳으로 풀린다(10번 포함).
2. 홈 칩 부제: 좁은 폭에서는 `break-keep`(띄어쓰기에서 접음), `sm` 이상에서만 `whitespace-nowrap`. 칩·글 칸에 `min-w-0`.
3. 실행 기록 줄: `runHeadWraps(r)`(보류·실패·중단) 이면 머리 글을 말줄임 대신 접는다 — `flex-[1_1_12rem]`(남은 폭이 12rem 보다 좁으면 다음 줄로 넓게) + 머리 줄 `flex-wrap`. 성공 줄의 긴 요약은 한 줄 말줄임 그대로. 저장된 옛 요약 글은 바꾸지 않는다(틀만).
4. 예산 사건 이름: 말줄임 없이 `flex-[1_1_12rem] break-keep [overflow-wrap:anywhere]` — 잘리지 않으니 풍선(title)은 뺐다(지표까지 본문에 다 보임).
5. SI/SM 「확정 카드 받기」: `FormActions className="ml-auto"` 로 감쌈 — 이유가 단추 아래 오른쪽.
6. 만들기 창 「대화 시작」: `FormActions`(양식 탭과 같은 틀).
7. 실행 장소 새 장소 양식(docker·ssh 둘 다): 한 열. `SpecForm` 의 고정폭 칸은 `placeholder:font-sans` — 한국어 예시는 비례 글꼴, 값만 고정폭. 트래커 PR 칸도 같게.
8. Markdown 인라인 코드: 짝이 맞는 `` `글` `` 만 `<code>`(코드 안 별표는 굵게 아님), 짝 없는 백틱은 글자 그대로. 모든 글은 React 가 이스케이프(HTML 없음). 굵게 범위는 코드 칸을 가린 글에서 찾는다 — 굵게 안의 코드(`**필수 `name` 값**`)는 굵은 코드(Codex r1 MINOR 확정·고침).

## UAT46 사람별·여정·마지막 레인 댓글 (2항목) — 같은 가지에서 함께

| # | 현상 | 처리 |
|---|---|---|
| 1 | viewer·approver 1440 하트비트 머리 부제가 이유 줄 두 개에 밀려 230px 기둥으로 6줄 | 위 결정 1(머리 틀 폭 상한·제목 flex-1) 그대로 — 하트비트 머리가 PageHeader actions 로 단추·이유를 넘기는 것을 시험으로 고정 |
| 2 | 두뇌 화면 「두뇌 더하기」 꺼진 이유가 본문 왼쪽 끝(머리 밖 `<p>`), aria-describedby 없음 | 이유를 머리 actions 안 `Why id="brain-add-why"` 로 — 머리 틀의 이유 줄 규칙으로 단추 아래 오른쪽, 단추가 그 줄을 가리킴 |

## 기존 시험을 바꾼 것 (약화 아님 — 이 이슈가 바꾼 모양에 맞춤)

- `orb295-shape` J-36·S17: 머리 단추 묶음 클래스 단언을 새 문자열로 — 단추 32px 맞춤(`*:data-[slot=button]:h-8 …:gap-1`)·`shrink-0 flex-wrap` 단언은 그대로, 폭 상한까지 더 봄.
- `orb195-ui` 두뇌 화면 흉내 틀에 `Why` 부품(이유 없으면 안 그림)을 더함 — 머리 이유 줄이 새로 쓰는 부품이라 없으면 글이 안 그려짐. '이유 한 줄이 보인다' 단언은 그대로.
- 실행 줄은 `cn` 없이 삼항 클래스 — `run-error`·`run-isolation-warning`·`orb255-run-text` 흉내 틀이 `@/lib/utils` 를 주지 않아서(시험 틀은 고치지 않음).

## 시험

- 새 `test/web/orb325-frame.test.ts`(11건 — 댓글 1·2 두 건 포함, 처음 9건 — 1·10, 2, 3, 4·5, 6, 7, 8, 8·9) + `orb208-prose.test.ts` 에 11번 그리기 시험 1건.
- 위반 주입 12개 확인(되돌리면 실패, 끝나고 원래대로): 묶음 폭 상한 빼기 · 제목 flex-1 빼기 · 이유 줄 규칙 빼기 · 칩 nowrap 되돌림 · `runHeadWraps` 늘 false · 사건 이름 truncate 되돌림 · SI/SM FormActions 빼기 · 만들기 창 div 되돌림 · 실행 장소 두 열 되돌림 · SpecForm placeholder 비례 빼기 · 트래커 placeholder 비례 빼기 · 인라인 코드 해석 빼기.
- 바뀐 파일을 읽는 화면 시험 67개 파일을 한 파일씩(측정 중 — 동시 실행 금지): 통과 780건, 실패 0(`cn` 흉내 틀 문제를 소스에서 풀고 다시 돈 4파일 포함). `ui-bundle`(화면 도장)은 web/ 다시 빌드 전이라 묶음 차례에.
- 화면 타입 검사(`ui` tsc) 통과.
- Codex r1: MINOR 1건(굵게 안 인라인 코드) 확정 → 고침, 시험에 그 경우를 더함(굵게 해석 빼기·코드 가림 빼기 위반 주입 2개로 빨개짐 확인).

## 사람 확인 (묶음 차례 — web/ 다시 빌드 뒤 Aside)

- 측정 중이라 web/ 을 다시 빌드하지 않았다(지시서 2026-11-16 UAT46 절) → 실제 화면 확인은 묶음 차례에: viewer·approver·owner × 1280·360 하트비트 머리(제목이 한 줄 폭을 되찾는지, 이유 줄이 단추 아래 오른쪽), 홈 칩 360 라이트·다크, 실행 기록 360 보류 줄, 예산 사건 1280, SI/SM 공수, 만들기 창 설명 탭, 실행 장소 새 장소, 트래커 PR 칸, 일감 부제(fresh), 스킬 카드 미리보기.
