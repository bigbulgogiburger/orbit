# ORB-317 — 작은 말 결함: 조사·같은 말 두 번·상황과 안 맞는 안내·다음 길 (UAT45)

13자리의 글·안내·다음 길을 고친다. 판정(HOLD·STALE·적용된 답만 효력)·권한은 그대로 — 말과 길만 바꾼다.

## 원인 (코드 확인 — 최신 main 9104fff)
- 1·2 승인 카드 접수 확인창(`ui/src/pages/approvals.tsx`)이 공통 안내 '…적용할 때 조건을 다시 확인해요.' 뒤에 선택지 효과 '접수한 뒤 적용할 때 조건을 다시 확인하고…'를 그대로 붙였다. 보류에도 같은 안내가 붙었다.
- 3 병합 확인창은 `ActionButton`(common.tsx) 의 승인 카드용 고정 문구 '카드가 바뀌었어요 — 닫고 새 내용을 확인하세요.'를 썼다.
- 4·5·6 조사 고정: `ui/src/lib/check-help.ts` '…policy.json 를', `src/skills/summary.ts` '…v${version} 을', `ui/src/pages/trackers.tsx` '${t.display} 를'.
- 7 `src/deploy/jenkins.ts` 가 running 으로 바꿀 때 이유(QUEUE_WAITING)를 그대로 두었다.
- 8 `ui/src/components/deploy.tsx` 배포 대상 칸 맨 위 빈 상태가 켜진 대상 수만 보고 '아직 배포 대상이 없어요'.
- 9 홈 요약 칩은 `/api/attention` counts, 탭은 피드 개수 — 알림 칸과 겹쳐 피드에서 뺀 경보까지 칩이 셌다.
- 10 실행 기록 머리 '✕ 실패 N' 은 지금 거르기로 읽은 줄 안의 수인데 범위를 말하지 않았다.
- 11 적용 직전 확인에 걸린 만료 거절('…바뀌었어요')이 버전 충돌 글 꼴에 걸려 「새로 읽기」가 붙었다. 스킬 카드 만료 줄에도 다시 제안할 길이 없었다.
- 12 시험 문장 저장 → 새 반복으로 편집기가 다시 그려져 저장 단추가 사라짐 → 단추 초점 되돌리기(`actionFocusReturn`)가 같은 칸의 첫 단추('초안' 탭)로 초점을 옮김 → Radix 탭은 초점만으로 바뀌는 자동 방식이라 '초안'으로 돌아갔다(ORB-295 의 탭 기억은 맞게 있었다).
- 13 옛 빌드가 `deployments.data.appVerification` 에 저장한 '… · 실측 대기'를 화면이 그대로 그렸다.

## 결정 (unattended — 이슈 본문 '수정 방향' 그대로)
1. 접수 확인창 본문은 `receiptConfirmText(answer, effect)`(card-text.ts) 하나 — 효과 글이 이미 '다시 확인/다시 보고'를 말하면 공통 안내에서 그 말을 빼고, 보류는 효과 글만.
2. `ActionButton` 에 `staleNote` — 병합은 `gateChangedText(g)`: '병합 판정이 바뀌었어요 — <그 사이 대상 가지가 움직였어요 | 보류 이유 첫 줄 | 판정을 새로 했어요>. 닫고 바뀐 판정을 확인해 주세요.' 기본 문구도 '확인해 주세요'.
3. 조사는 도우미(`josa` — 화면 plain.ts, 서버 core/josa.ts, 영문은 읽는 소리).
4. 배포: 서버가 running 이 되면 이유 `BUILD_RUNNING`('Jenkins 가 빌드를 돌리고 있어요.'), 옛 기록(running + QUEUE_WAITING)은 화면이 상태 기준 글로. 빈 상태는 `deployTargetsEmpty(꺼진 수, 설정 권한)` — 꺼진 대상이 있으면 '켜진 배포 대상이 없어요 — 아래 '꺼진 대상 N개'에서 다시 켜고…'. 옛 '· 실측 대기'는 `appVerificationText` 가 뗀다(저장된 기록은 고치지 않음).
5. 홈 칩은 탭과 같은 피드에서 센다(`feedCounts` — 피드 줄에 `attKind`). 실행 기록 머리 '✕ 실패 N · 보이는 M건 중'.
6. 서버 만료 거절에 `detail { expired: true, kind }`(projectId·version 은 싣지 않음 — 다른 길로 새지 않게). 화면 `errorNext` 는 만료면 「새로 읽기」를 붙이지 않고, 스킬 켜기 카드는 「스킬 화면에서 다시 제안」(#/skills). 카드 만료 줄(`endedCardView`)도 같은 길.
7. 스킬 만들기 탭은 `activationMode="manual"` — 클릭·Enter 로만 바뀌고 초점만으로는 안 바뀐다.

## DoD
- D1 타입 검사(BE·화면) · D2 새 시험 `test/web/orb317-small-words` + 건드린 기존 시험 · D3 위반 주입: 고친 자리를 되돌리면 ORB-317 시험이 실패 · D4 web/ 다시 빌드는 묶음 차례 때(측정 중이라 이번 커밋엔 빌드 없음) · D5 샤드 배정 · D6 결정 문서·공개 경계표 안 건드림

## 확인 기록
- 재현 안 됨 항목: 없음 — 13자리 모두 최신 main 코드에서 원인 확인(위 '원인').
- 기존 시험 도구를 넓힌 곳: `test/deploy/helpers.ts` 가짜 Jenkins 에 `buildingPolls`(빌드 api 를 처음 N번 building:true 로 — 기본 0 이라 다른 시험은 그대로).
- 기존 시험 중 배선 단언을 새 꼴로 바꾼 곳(뜻은 그대로): `orb247-empty`(빈 상태 글이 `deployTargetsEmpty` 로 — 대상이 정말 없을 때의 글은 empty.ts 에서 확인) · `orb254-card-shape`(확인창이 `receiptConfirmText` — 그 안에서 `effectText` 를 지나는지와 답 셋의 출력에 '니다'가 없는지 실제 함수로 확인) · `orb295-shape`(탭 줄 끝에 `activationMode="manual"` 허용 — 수동 활성 자체는 `orb317-small-words` 가 요구). 시험 도구: `orb184-185-ui` 모듈 표에 진짜 `appVerificationText`.
- 시험: 새 `orb317-small-words` 9건. 건드린 범위 125개 파일을 하나씩 돌려 통과 1515건 — 실패는 위 네 파일(배선 글자·시험 도구, 고친 뒤 38·7·5·8건 초록)과 `ui-bundle`(측정 중이라 web/ 빌드 전 — 묶음 차례 때 빌드) 뿐.
- 위반 주입(D3): ① 실행 중 이유 되돌리기 ② 접수 확인창 '다시 확인' 두 번 ③ 만료 다음 길 빼기 ④ 병합 이유 빼기 ⑤ 꺼진 대상 빈 상태 빼기 ⑥ 탭 수동 활성 빼기 — 여섯 다 `orb317-small-words` 실패(종료 1), 사본 복구.
- 리뷰: Codex r1 MAJOR 1(web/ 을 다시 빌드하지 않아 제공되는 화면에 수정이 안 들어감) → 기각: 지휘자 지시(UAT45 측정 중이라 web/ 다시 빌드는 묶음 차례 때 — D4)이고, push 전 전량 게이트의 `ui-bundle` 이 빌드 없이는 막는다. 코드 결함 아님 → 델타 d1.
