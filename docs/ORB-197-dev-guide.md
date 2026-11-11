# ORB-197 개발 가이드 — 설명하면 만들어지는 에이전트(되묻기 대화)

에픽 #193 의 둘째 조각. 사람이 "어떤 에이전트가 필요한지" 적으면, 도구를 끈 두뇌가 필요한 것만 되묻고(최대 20번) 초안을 낸다. 사람은 초안으로 채워진 양식을 고쳐 **기존 [만들기]** 로 저장한다.

## 무엇이 바뀌나
| 층 | 파일 | 바뀜 |
|----|------|------|
| 예산 | `src/budget/ledger.ts` · `budget.ts` · `src/core/hooks.ts` | 원장 `counts_run`(덧붙인 마이그레이션), 대화의 이어지는 턴은 runs "+1" 만 뺌(`conversationContinues`), `AdmissionRequest.clarify` |
| 되묻기 | `src/clarify/` (새) | `format`·`purposes`·`store`(표 `clarify_sessions`)·`engine` |
| API | `src/web/api/clarify.ts` (새) · `src/web/routes.ts` | `/api/clarify` 7개 길 |
| 화면 | `ui/src/lib/clarify.ts`·`components/clarify-chat.tsx`·`components/agent-builder.tsx` (새), `create-dialogs.tsx`·`spec-form.tsx`·`pages/org.tsx`·`pages/runs.tsx`·`pages/home.tsx`·`lib/api.ts` | 두 길 만들기·고급 설정 접힘·지침 고치기·run 종류 글·`put` |
| 시험 | `test/clarify/*` · `test/web/orb197-*` · `test/web/authz.test.ts`(ORB-197 블록) · `package.json` `test:s5` | |

## 확정된 갈림길
- **G1 = A** 턴마다 run, 실행 횟수만 대화 하나를 1번. 서버가 같은 tx 에서 `charged_run` 을 읽고 그 run 이 정말 1번으로 정산됐을 때만 "+1" 을 뺀다. 첫 run 이 none 이면 다음 턴이 1번. 나머지 검사(ESTOP·HARD·토큰/금액·미정산·미설정)는 그대로, 사용 ≥ 한도면 막힌다. 추가만 트리거는 건드리지 않았다.
- **G2** 입장은 기존 `admit({kind:"review", trigger:"human", skillDraft:true})` 재사용, run 은 `manual` + `refs.clarify:{id,purpose,turn}`, 입장은 시작·두뇌 직전·끝난 뒤 세 번.
- **G3 = A** 되묻기 두뇌는 claude-code(개발 모드 fake)만. codex·orbit 은 HOLD.
- **G4** 초안에 권한·스위치·두뇌·보고 대상 키 없음 — 모르는 키는 형식 오류 → 서버 대체 초안. 양식 스위치는 늘 꺼짐.
- **G5** 표 하나 `clarify_sessions`. **G6** 첫 두뇌 호출에서 1번.

## 시험 돌리기(새 파일만)
```bash
npx tsx --test --test-concurrency=1 test/clarify/*.test.ts test/web/orb197-*.test.ts
npx tsx --test --test-concurrency=1 --test-name-pattern="ORB-197" test/web/authz.test.ts
```

## 받아들인 위험
- **예산 창을 넘긴 대화**: 실행 횟수 1번은 대화의 첫 두뇌 호출 run 이 맡는다. 대화가 하루·한 달 창을 넘겨 이어지면 뒤 창의 턴은 실행 0번으로 세어진다(토큰·시간·금액은 턴마다 그 창에 그대로 들어간다).
- **두뇌 글의 `***` 거절**: 실행 결과에서 이미 가려진 비밀 자리(`***`)가 있는 두뇌 글은 받지 않는다. 마크다운 구분선·굵은 기울임처럼 `***` 를 쓴 정상 글도 형식 오류로 보고 서버 대체 질문·초안으로 빠진다.
- **열린 대화 다시 잇기 없음**: 화면은 `/close` 를 부르지 않고, 창을 닫으면 열린 대화를 다시 이어 갈 길이 없다(목록 API 는 있다). 남은 대화는 `open` 으로 남지만 실행·비용은 생기지 않는다.

## 남은 것
- 실제 Claude Code 로 도는 대화는 UAT 에서 확인한다(지시문이 실제 모델에서 JSON 한 덩어리로 돌아오는지, 도구 이벤트가 0 인지).
- #198 일감 대화: `purposes.ts` 에 `work` 설정 하나, `tools:"repo-read"` 는 읽기 전용 증명이 붙은 뒤에만.
