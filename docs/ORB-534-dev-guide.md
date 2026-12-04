# ORB-534 · 535 · 538 · 539 dev guide (UAT49 3회차 서버 묶음, 레인 fix-server)

근거: GitHub 이슈 #534 · #535 · #538 · #539 본문, `D:/orbit-uat49/runs/2026-12-04-uat3/work/audit-notes.md` 「감사 판단」 절.

## 요구

- R1 (ORB-534) 모델이 뜨기 전(격리 준비 · 프로세스 시작 전)에 사람이 「멈추기」를 누르면 run 은 `cancelled`(이유 "시작 전")로 끝나고, 요약에 영어 원문이 없고, 이슈는 하트비트가 다시 집지 않는다.
- R2 (ORB-534) 데몬 종료 신호로 같은 자리가 끊기면 지금처럼 다시 집힌다(#522 - 사람 멈춤 감사 줄이 없으면 `stoppedByPerson` false).
- R3 (ORB-535) **적용된** git 결정 카드(card-*)는 웹으로 적용했든 CLI `orbit card apply` 로 적용했든 그 프로젝트 메모리에 결정 기억 한 줄로 남는다(같은 카드 버전은 한 번만). 접수만 된 답은 남지 않는다. 본문은 카드 id · 버전 · 답 · 답한 사람 · 적용 시각 · 저장소 이름 · base/head/tree 짧은 해시만으로 만들고(카드 질문 · 커밋 제목 · AI 지적 원문 복사 없음), 저장 전에 가림(maskFor · maskOrbitAuth)을 거친다. 승인 카드와 같은 요약 표식(DECISION_SUMMARY_V1)을 붙여 표식 없는 git 결정 줄은 주입하지 않는다.
- R4 (ORB-535) 결정 기억을 두뇌 지시문에 넣기 직전 그 카드의 효력을 다시 본다 - 그 버전이 지금도 적용됨(대체 · 만료 아님) · 서랍 손상 없음 · 답이 승인 · 그 변경이 프로젝트의 기본 브랜치에 합쳐졌음 · 저장소가 지금도 그 프로젝트에 붙어 있음. 하나라도 아니거나 모르면 넣지 않는다. 다른 프로젝트로 넘어가지 않는다.
- R5 (ORB-538) 감사 기록 화면에서 종류(이슈 기록 등)를 고르면 서버가 그 종류로 걸러 주고, 「더 보기」로 하루 전 줄까지 끝까지 닿는다(최근 80건 창에 갇히지 않음).
- R6 (ORB-538) 만들기 창에서 「닫기」를 확인하면 그 되묻기 대화가 DB 에 `closed` 로 남고 `clarify.close` 감사 줄이 1개 생긴다. 모델이 답하는 중이면 답이 끝나는 대로 닫힌다(열린 채 남지 않는다).
- R7 (ORB-539) 값 매기는 방식을 정하지 않은 모델은 인증이 이 PC 로그인이면 구독(subscription_included), API 키(vault-key · env)면 쓴 만큼(metered)으로 원장에 남는다. 정해 둔 값(options.pricing 글)이 있으면 그것이 이긴다. 옛 원장 줄은 다시 쓰지 않는다.
- R9 (ORB-539) 홈 「지금 · 방금 끝난 일」 실행 줄은 원장 줄이 구독인 run 의 비용을 '$금액' 이 아니라 '구독' 으로 보인다(금액 0 도 아님). 서버 `/api/runs` 가 run 마다 원장 상태(`costLedger`, 원장 줄이 없으면 칸 없음)를 싣는다.
- R8 (ORB-539) 모델 화면(목록 · 추가/고치기 창)에서 지금 적용되는 값 매기는 방식이 보이고 고칠 수 있다. 고르지 않으면 저장하지 않아 인증을 바꿀 때 기본이 따라온다. orbit 의 단가 객체는 덮지 않는다.

## 결정과 가정

- (가정, issue-set 에 기록) 534 조건은 감사 판단 절 그대로 `c.signal.aborted && br.providerStopped === true` → `cancelled("시작 전")`. 기존 `outcome === "cancelled"` 갈래("모델 실행 중")를 삼키지 않게 그 줄 **뒤**, 두 갈래 사이에 둔다.
- (가정) 535 수집 원천 둘: ① 웹 `applyGitCard` 적용 성공 직후 바로 남긴다(try, 실패해도 적용 응답 그대로) ② 메모리 틱 작업이 프로젝트마다 붙은 저장소 서랍을 **비동기**(commonDirAsync, 경로별 기억)로 읽어 아직 안 본 APPLIED 카드 버전을 남긴다 - CLI 적용을 덮는다. API 처리 · 지시문 만들기(동기) 경로에서는 git 을 띄우지 않는다. 중복은 `memory_seen` 합성 키 `git:<root>:<cardId>:v<n>` 로 막는다(마이그레이션 없음).
- (가정) 535 효력: 카드 id 가 (root, base, tree) 마다 달라 새 커밋은 새 카드가 되고 옛 카드는 서랍에 APPLIED 로 남는다 - 서랍만으로는 "새 커밋으로 낡음" 을 못 본다. 그래서 **승인 + 그 변경(changeId)이 기본 브랜치에 합쳐진 기록(merge observation)이 있을 때만** 주입한다. 합치기 전 승인은 git 없이 신선함을 못 보므로 넣지 않는다(fail-closed). 기억 줄(화면 「✓ 결정」)은 거절 · 보류 적용도 남긴다(승인 카드와 같다).
- 535 효력 판정은 메모리가 머지 기록을 직접 import 하지 않고 `core/hooks.ts` 의 공급자 하나짜리 hook(`registerGitDecisionLive`)으로 묻는다. 공급자는 `merge/records.ts`. 비어 있으면 false(효력 없음).
- (가정) 538 busy 중 닫기: 서버가 닫기 요청을 기억하고(새 마이그레이션 단계, 덧붙이기만) 점유가 풀리는 **모든 길**에서 닫는다 - 차례가 끝나 `release` 할 때, 그리고 주인 pid 가 죽어 `getSession`/`loadSession` 이 점유를 되찾을 때(`src/clarify/store.ts` 되찾기 UPDATE). 닫힘 + `clarify.close` 감사는 한 번만(조건부 UPDATE 가 바꾼 줄 1 일 때만 감사). 확인 없이 닫히는 깨끗한 창은 이어 하기 대상이라 닫지 않는다.
- (가정) 539 기본값은 읽을 때(`pricingOf`) 적용 - live 의 기존 프로필에도 새 run 부터 먹는다. 인증 판정은 `brains/auth.ts` `authOf`.
- 틀렸을 때: 535 효력 규칙이 너무 엄격하면 합치기 전 승인이 주입되지 않을 뿐(기억 줄은 보임). 539 기본이 틀리면 원장 표지만 바뀐다(금액 합계에서 구독은 이미 따로).

## 범위 밖

- 저장소 승인 철회(contextApproved false)를 git 결정의 '철회' 로 보는 것 - 지시문 만들기가 동기라 저장소 승인 파일을 읽지 않는다(효력 판정은 합쳐짐 · 적용됨 · 승인 · 프로젝트 소속으로 닫는다).
- 옛 감사 · 옛 원장 줄 다시 쓰기.
- 예산 화면 문구 · 화면 말 묶음(#536 · #537, 레인 fix-ui).

## 설계

레인 ↔ 이슈(워크플로 레인, 한 작업트리, 파일 겹침 없음):
- `orb-534` ↔ ORB-534: `src/delegate/delegate.ts` mustHold 갈래 + `test/delegate/orb534-stop-before-model.test.ts`.
- `orb-535` ↔ ORB-535: `src/memory/memory.ts`(`rememberGitDecision` · 틱 수집 `collectGitDecisions` · `decisionStillEffective` git 갈래 · `memoryContext` 본문 갈래) · `src/web/gitcards.ts`(`applyGitCard` 끝에서 부름) · `src/core/hooks.ts`(hook) · `src/merge/records.ts`(공급자) + `test/memory/orb535-git-decisions.test.ts`.
- `orb-538` ↔ ORB-538: `src/core/audit.ts` `listAudit` · `src/web/api/core.ts` `/api/audit`(서버는 `prefixes` 로 전체 감사의 동작 앞부분 목록도 준다 - 화면 종류 목록은 첫 쪽 entries 가 아니라 이것으로, 한 이름에 여러 접두가 묶이는 '기타 기록' 은 그 접두들을 쉼표로 함께 보낸다) · `src/clarify/engine.ts`·`store.ts`(닫기 요청) · `ui/src/pages/settings.tsx` · `ui/src/components/create-dialogs.tsx` · `agent-builder.tsx` · `ui/src/lib/store.ts`·`confirm.ts` + 시험.
- `orb-539` ↔ ORB-539: `src/brains/pricing.ts`(새, 순수 - node 모듈 import 없음, 인증 방식은 인자로 받음) · `src/budget/ledger.ts` `pricingOf` · `ui/src/components/brain-dialog.tsx` · `ui/src/lib/brains.ts` · `ui/src/lib/types.ts`(Run 에 `costLedger?`) · 모델 목록 화면 · `ui/src/pages/home.tsx` 비용 덧붙임 · `ui/src/pages/runs.tsx`(줄 비용과 머리 합계 - 구독 run 은 '
- 드라이버(이음매): `src/web/api/core.ts` `/api/runs` 가 run 마다 원장 상태를 싣는다(레인 538 이 같은 파일의 감사 경로를 고치므로 레인이 끝난 뒤 드라이버가).

함정: 화면 소스를 고친 커밋에는 `web/` 재빌드가 같이 들어가야 한다(turn 이 orbit 일 때만 빌드). 서버 판정 · viewHash · 오류 코드 글은 바꾸지 않는다. 긴 줄표 금지. 감사 detail 에 원문 금지.

## DoD

- D1 (R1) 준비 단계 abort(unavailable + providerStopped true) 위임이 cancelled · 영어 원문 없음 · 사람 멈춤이면 다시 안 집힘 - 갈래 되돌리면 빨강.
- D2 (R2) 데몬 종료로 끊긴 같은 경우는 다시 집힘.
- D3 (R3, R4) 웹 적용 · 틱 수집(CLI 적용 흉내: 서랍에 직접 applyAnswer) 둘 다 기억 한 줄(한 번만) · 본문에 카드 질문 · 가린 비밀 원문 없음 · 적용 승인 + 합쳐진 git 카드는 주입됨, 접수만 · 대체 · 만료 · 손상 · 안 합쳐짐 · 거절 · 다른 프로젝트 · 저장소 떨어짐은 주입 안 됨 - 수집 · 주입 갈래를 되돌리면 빨강.
- D4 (R5) 감사 API prefix 거르기 + before 커서가 빠짐 · 겹침 없이 끝(next null)까지, 화면은 그 API 를 쓴다.
- D5 (R6) 확인 닫기가 서버 닫기를 부르고(화면 시험은 D4 파일), busy 중 요청은 차례 끝 · 죽은 주인 되찾기 두 길 모두에서 closed + 감사 정확히 1줄, busy 중 닫기 요청은 차례 끝에 closed + 감사 1줄.
- D9 (R9) 홈 실행 줄: costLedger 가 subscription 이면 '구독', 아니면 '$금액' - 서버 `/api/runs` 가 원장 상태를 싣는다.
- D6 (R7) 기본 pricing: cli-login → subscription, 키 → metered, 정한 값 우선, 단가 객체 보존.
- D7 (R8) 화면 pricing 칸: 고르지 않으면 저장 안 함, 고르면 모든 인증 갈래에서 살아남음, 단가 객체 보존.
- D8 (R5, R6, R8) 사람 확인: 실제 화면(임시 홈 데몬)에서 감사 거르기 더 보기 · 대화 닫기 · 모델 값 매기는 방식 칸.

## 리스크

- 535 공급자 hook 이 데몬에서 등록되지 않으면 git 결정은 늘 주입 안 됨(안전 쪽). 시험이 등록 경로를 import 로 확인.
- 538 마이그레이션은 덧붙이기만. 되돌리기 비싸다 - 칸 하나(nullable)만.
- 539 기본값 변경으로 claude-code · codex 를 쓰는 기존 원장 시험의 기대가 바뀔 수 있다 - 바뀐 시험은 PR 에 이유와 함께.
 합계에서 빼고 '구독 n건' 따로) · `ui/src/pages/org.tsx` 비용 줄 + 시험. 서버 usd 합계는 이미 구독을 뺀다.
- 드라이버(이음매): `src/web/api/core.ts` `/api/runs` 가 run 마다 원장 상태를 싣는다(레인 538 이 같은 파일의 감사 경로를 고치므로 레인이 끝난 뒤 드라이버가).

함정: 화면 소스를 고친 커밋에는 `web/` 재빌드가 같이 들어가야 한다(turn 이 orbit 일 때만 빌드). 서버 판정 · viewHash · 오류 코드 글은 바꾸지 않는다. 긴 줄표 금지. 감사 detail 에 원문 금지.

## DoD

- D1 (R1) 준비 단계 abort(unavailable + providerStopped true) 위임이 cancelled · 영어 원문 없음 · 사람 멈춤이면 다시 안 집힘 - 갈래 되돌리면 빨강.
- D2 (R2) 데몬 종료로 끊긴 같은 경우는 다시 집힘.
- D3 (R3, R4) 웹 적용 · 틱 수집(CLI 적용 흉내: 서랍에 직접 applyAnswer) 둘 다 기억 한 줄(한 번만) · 본문에 카드 질문 · 가린 비밀 원문 없음 · 적용 승인 + 합쳐진 git 카드는 주입됨, 접수만 · 대체 · 만료 · 손상 · 안 합쳐짐 · 거절 · 다른 프로젝트 · 저장소 떨어짐은 주입 안 됨 - 수집 · 주입 갈래를 되돌리면 빨강.
- D4 (R5) 감사 API prefix 거르기 + before 커서가 빠짐 · 겹침 없이 끝(next null)까지, 화면은 그 API 를 쓴다.
- D5 (R6) 확인 닫기가 서버 닫기를 부르고(화면 시험은 D4 파일), busy 중 요청은 차례 끝 · 죽은 주인 되찾기 두 길 모두에서 closed + 감사 정확히 1줄, busy 중 닫기 요청은 차례 끝에 closed + 감사 1줄.
- D9 (R9) 홈 실행 줄: costLedger 가 subscription 이면 '구독', 아니면 '$금액' - 서버 `/api/runs` 가 원장 상태를 싣는다.
- D6 (R7) 기본 pricing: cli-login → subscription, 키 → metered, 정한 값 우선, 단가 객체 보존.
- D7 (R8) 화면 pricing 칸: 고르지 않으면 저장 안 함, 고르면 모든 인증 갈래에서 살아남음, 단가 객체 보존.
- D8 (R5, R6, R8) 사람 확인: 실제 화면(임시 홈 데몬)에서 감사 거르기 더 보기 · 대화 닫기 · 모델 값 매기는 방식 칸.

## 리스크

- 535 공급자 hook 이 데몬에서 등록되지 않으면 git 결정은 늘 주입 안 됨(안전 쪽). 시험이 등록 경로를 import 로 확인.
- 538 마이그레이션은 덧붙이기만. 되돌리기 비싸다 - 칸 하나(nullable)만.
- 539 기본값 변경으로 claude-code · codex 를 쓰는 기존 원장 시험의 기대가 바뀔 수 있다 - 바뀐 시험은 PR 에 이유와 함께.
