# ORB-206 · ORB-207 · ORB-208 — UAT42 1차 결함 수정

UAT42 1회차(에픽 #193 새 기능, 빌드 `e147003`, 111 TC)에서 확정한 결함을 고친다. 부모 이슈 #205.
동작(서버 검사·fail-closed)은 전부 통과했고, 고칠 것은 **막혔을 때 화면이 이유와 다음 길을 알려 주지 않는 곳**이다.

## 무엇을 고치나

| 결함 | 등급 | 현상 | 고친 뒤 |
|---|---|---|---|
| UAT1-01 (#206) | Major | 예산을 안 정한 채 에이전트와 대화하면 "멈췄어요(BUDGET_UNSET) — 모두 멈춤(ESTOP)·예산을 확인…"만 두 번 보인다 | 거절 코드별 글 + 예산 미설정이면 대화창에 '지금 정하기' |
| UAT1-02 (#207) | Major | 쓰기가 거부된 위임의 일감 화면에 "바뀐 파일이 없어요"만 보인다 | "쓰기가 거부됐어요(읽기 전용 연결)" + 그 실행을 근거로 한 권한 넓히기 요청 링크 |
| UAT1-03 (#208) | Minor · 등급1 TC | 권한 없는 사람에게 push·권한 적용 버튼이 눌리고, viewer 대화에 안내가 없다 | 버튼을 끄고 이유 한 줄 |
| UAT1-04 (#208) | Minor · 등급1 TC | 영어 `Failed to fetch` · 예산 칸 안내가 툴팁에만 · 지원 끝난 두뇌의 이유가 안 보임 | 한국어 안내가 눈에 보인다 |
| UAT1-05 일부 (#208) | Minor | 대화 입력에서 Enter 로 안 보내진다 | Enter 전송 · Shift+Enter 줄바꿈 · 안내 한 줄 |
| UAT1-06 일부 (#208) | Minor | 게이트가 다시 읽는 동안 표시가 없다 | '다시 확인 중' 표시 |

## 바꾸는 곳

| 영역 | 파일 | 하는 일 |
|---|---|---|
| 대화 막힘 글 | `src/clarify/engine.ts`(`held`) · `src/clarify/store.ts`(대화 줄 모양) · `ui/src/lib/clarify.ts` · `ui/src/components/clarify-chat.tsx` | 대화 줄에 거절 코드(`code`)를 싣고 코드별 글을 쓴다. 화면은 코드가 `BUDGET_UNSET` 일 때만 `#/budget` 링크를 그린다 |
| 일감 위임 기록 | `src/web/api/delegate.ts`(일감 상세의 runs) · `src/approvals/brain-permission.ts`(읽기 도우미) · `ui/src/pages/work.tsx` | run 의 `refs.permissionDenials`(쓰기 도구 거부)가 있으면 그 사실을, 그 run 을 근거로 한 **열린** 권한 넓히기 요청이 있으면 그 id 를 준다 |
| 권한 없는 사람 | `ui/src/components/merge-gate.tsx`(`PushBox`) · 승인 요청 상세 · `ui/src/components/work-chat.tsx` | 세션의 역할로 버튼을 끄고 이유를 붙인다 |
| 안내 글 | `ui/src/lib/api.ts` · `ui/src/components/first-setup.tsx` · 에이전트 상세(`ui/src/pages/org.tsx`) | 네트워크 오류 글 · 예산 칸 아래 안내 · 지원 끝난 두뇌 이유 |
| 대화 입력 | `ui/src/components/clarify-chat.tsx` · `work-chat.tsx` | Enter 전송(한글 조합 중에는 보내지 않는다) |
| 게이트 표시 | `ui/src/hooks/use-api.ts` · `ui/src/components/merge-gate.tsx` | 다시 읽는 중임을 알린다 |

## 지키는 것 (바꾸지 않는다)

- **fail-closed**: 예산 미설정·ESTOP·한도 초과는 여전히 막힌다. 글과 링크만 바뀐다. 모르는 거절 코드는 지금의 일반 글 그대로다.
- **서버 검사가 주인**: 화면에서 버튼을 꺼도 서버의 403·409 는 그대로 둔다. 화면의 역할 판단은 표시용이다.
- **근거는 구조 신호만**: 쓰기 거부 표시는 서버가 센 `permissionDenials` 로만 한다. 모델이 쓴 글·로그를 읽어 판단하지 않는다.
- **접수 ≠ 적용**: 권한 넓히기 요청 링크는 길만 준다. 권한은 전체 owner 가 적용한 답으로만 바뀐다.
- 대화 줄에 싣는 `code` 는 입장 거절 코드 이름뿐이다(비밀·경로·모델 글 없음).

## 범위 밖 (이번에 하지 않는다)

- 병합이 끝난 변경의 결정 카드 머리 바꾸기 — 사람 결정 대기
- 승인 요청 본문·일감 내용의 마크다운 머리글 그리기, 답 버튼 위치, 말투·용어 통일
- 첫 세팅 카드가 같은 종류 연결을 또 권하는 것, 홈 화면 애니메이션
- 금고 시간 초과 문구, 읽기 전용 확인의 "(completed)" 문구
- 에이전트 만들기 대화의 새로 고침 뒤 잇기(ORB-197 가이드의 알려진 한계)

## 확인 방법

- 결함마다 "다시 나면 빨개지는" 시험: 서버 `test/clarify/orb206-hold.test.ts` · `test/web/orb207-denial.test.ts`, 화면 `test/web/orb206-ui.test.ts`·`orb207-ui.test.ts`·`orb208-ui.test.ts`(화면 시험은 React 없이 `ui/src` 를 읽는다)
- 화면 소스를 고쳤으니 `web/` 를 다시 빌드해 같이 커밋한다
- 마지막 확인은 UAT42 2회차: Z-03 · Z-04 · N-09 · P-12 · O-12 · L-12 · K-09 · K-10 · M-07 · Q-04(부수)
