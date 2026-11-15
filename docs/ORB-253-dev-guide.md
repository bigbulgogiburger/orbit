# ORB-253 검사가 막히거나 실패했을 때 다음 길

## 요구
UAT43 gates·fresh 레인(E-02·E-26·E-13). 검사가 실패했을 때 어느 테스트가 실패했는지 보여야 해요. 정책이 없는 저장소에서는 무엇을 하면 되는지 알려 줘야 해요. 검사 전 '검토함'은 미리 꺼 두고, 게이트 이유마다 푸는 길을 보여요.

## 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 실패 이름은 영수증 로그(검사가 이미 가린 것)의 TAP `not ok` 줄에서 뽑아요. 하위 테스트도 포함하고, TODO·SKIP 은 빼요. 같은 이름은 한 번만 세고 최대 10개, 로그는 끝 64KB 만 보여요. 영수증 계약(해시·판정)은 건드리지 않고 읽기만 해요.
- 새 읽기 길 `GET /api/projects/:id/repos/:root/checks/:receipt` 는 카드와 같은 권한이에요. 이 저장소 영수증이 아니면 NOT_FOUND 로 답해요.
- 최신 검사가 실패면 게이트 NO_EVIDENCE 의 글만 "검사가 실패했어요 — 고친 뒤 다시 검사해 주세요"로 바꿔요. 코드·판정·해시 입력은 그대로예요.
- 정책 없음: 원문 코드 대신 할 일 세 단계와 가장 작은 예시(복사 단추)를 보여요. Orbit 이 저장소에 파일을 쓰지는 않아요. 문서 링크는 넣지 않았어요 — 저장소가 비공개라 화면 안 예시로 대신했어요(unattended).
- 홈 소식: 정책 없음은 쉬운 말로 보여요. 프로젝트 이름과 저장소 이름이 같으면 제목에 한 번만 써요.
- 카드 빈틈 글은 화면에서만 「검사 실행」 단추 기준으로 보여요. 카드 화면 해시는 서버 글 그대로라 바꾸지 않아요.
- '검토함'은 최신 검사 영수증이 없거나 오래됐으면 꺼요. 서버도 똑같이 거절해요. 거절 기록은 그대로 둬요.
- 게이트 이유 줄마다 푸는 길을 둬요: 검사 실행·AI 리뷰는 머리 단추와 같은 단추, 결정 카드로는 위 카드로 옮겨 가는 단추예요. 모르는 이유에는 길을 지어내지 않아요. 병합이 꺼졌으면 그 이유를 글로도 보여요.

## 손댄 파일
- 서버: `src/runner/check-log.ts`(새), `src/web/gitcards.ts` `checkLogOf`, `src/web/api/core.ts`, `src/merge/gate.ts` `CHECK_FAILED_TEXT`, `src/web/attention.ts`
- 화면: `ui/src/lib/check-help.ts`(새), `ui/src/components/check-help.tsx`(새), `ui/src/components/merge-gate.tsx`, `ui/src/pages/repo.tsx`, `web/` 다시 빌드
- 시험: `test/web/orb253-check-help.test.ts`(새 9건). 기존 시험은 바뀐 동작에 맞춰 고쳤어요: `attention.test.ts`(정책 없음 글), `repo-actions.test.ts`(mock), `ui-bundle.test.ts`(게이트 패널 props)

## DoD
- [x] 실패한 검사에서 실패 테스트 이름이 보인다 — TAP 고정 자료 화면 시험 + 실제 영수증 로그
- [x] 정책 없음 화면에 예시·다음 길이 있다
- [x] 검사 전 검토 단추가 꺼지고 이유가 보인다
- 화면 확인(브라우저, 실제 데몬): 실패한 저장소에서 실패 테스트 3개·로그 보기·이유별 단추·병합 꺼짐 이유 → `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o253/o253-failed-check.png`. 정책 없는 저장소의 안내·예시 → `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o253/o253-no-policy.png`. 알림 "검사 못 함 — 이 저장소에는 검사 규칙(.orbit/policy.json)이 없어요…"와 홈 소식의 쉬운 말도 확인했어요.
