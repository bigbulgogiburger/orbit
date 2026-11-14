# ORB-244 권한 없는 사람에게 단추가 켜져 있던 문제 — 화면의 권한 판단을 한 곳으로

## 문제 (UAT43)
approver·viewer 에게 할 수 없는 일의 단추가 켜진 채 보이고, 끝까지 눌러야 403 으로 거절됐다. 같은 동작의 입구(첫 세팅·피드·⌘K·위 막대)가 서로 다른 판단을 썼다.

## 결정 (unattended — 이슈 권장안)
- 판단 한 곳: `ui/src/lib/permissions.ts`(순수 함수). 세션 역할 + 내 프로젝트 역할 → 동작(`change`·`owner`·`createProject`·`decide`·`manage`)별 `null`(가능) 또는 이유 한 줄. 서버 `server.ts` viewer 막기·`core.ts` `mustOwner`·`mustApprove`·`mustManage` 와 같은 표. 모름(역할 못 읽음)은 끔.
- 서버는 `GET /api/projects` 에 `myRoles`(로그인한 사람 자신의 구성원 역할만), 승인 카드 응답에 `answerBy`(approve·manage)를 덧붙인다. 권한·403 은 그대로. `mustManage(null)` 거절 문구만 "프로젝트를 정하지 않은 일(새 프로젝트로 붙이기 등)은 전체 owner 만 할 수 있어요 — owner 에게 부탁해 주세요".
- 메뉴(위 막대 새로 만들기·⌘K)는 할 수 없는 항목을 숨기고(하나도 없으면 단추도), 화면 단추는 꺼짐 + 눈에 보이는 이유 한 줄(`common.tsx` `Why`) 또는 숨김 + 이유. 만들기 창은 열려도 할 수 없으면 양식 대신 이유, 프로젝트 칸은 할 수 있는 프로젝트만(새 프로젝트로·전사는 전체 owner 만).
- 구성원 역할 이름 '프로젝트 owner(관리)'(`MEMBER_ROLE`), 승인 카드에 "답할 수 있는 사람"을 늘 보이고 적용 못 하는 이유도 한 줄로. 이미 배포된(또는 기록을 못 읽는) 배포 카드는 요청 단추 대신 상태 글.
- 첫 세팅은 원래 설계("전체 owner 가 아니면 상태와 이유만") 그대로 둔다.

## 바꾼 곳
- 판단: `ui/src/lib/permissions.ts`, `ui/src/hooks/use-permit.ts`, `lib/decision.ts` `decideWhy`(구성원 목록으로 — 저장소 화면)
- 입구: `topbar.tsx`·`command-palette.tsx`·`create-dialogs.tsx`·`home.tsx`·`projects.tsx`·`org.tsx`(만들기·멈추기·은퇴)·`brains.tsx`(연결 확인·읽기 전용 확인)·`repo.tsx`+`merge-gate.tsx`(검사·AI 리뷰·카드 받기·답·적용·지적 처리·사람 검토·병합)·`approvals.tsx`·`deploy.tsx`
- 서버: `src/org/projects.ts` `myRolesOf`, `src/approvals/approvals.ts` `answerByOf`, `src/web/api/core.ts`

## DoD
- [x] approver·viewer 로 위 목록 단추가 꺼짐+이유 또는 숨김 — `test/web/orb244-permissions.test.ts`(판단 표·메뉴·입구·서버 값·403 유지) + 기존 화면 시험의 소스 모양 검사를 새 판단에 맞춤(뜻은 유지·강화: viewer 연결 확인은 이제 꺼짐)
- [x] 같은 동작의 입구들이 같은 판단(usePermit) — 위 시험
- [x] 서버 403 그대로 — 위 시험의 `/api/repos`·`/api/agents` 403
- 화면 확인: 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4791) · Aside repl 로 approver(구성원 approver)·viewer 각 6화면 단추 상태를 읽음 — approver: 새로 만들기에 일감·프로젝트·목표만, 프로젝트 화면 저장소·에이전트·무인 실행 요청 꺼짐+"프로젝트 owner·전체 owner…부탁", 관리 카드 답 꺼짐+"답할 수 있는 사람: 이 프로젝트의 프로젝트 owner·전체 owner", 검사·AI 리뷰 켜짐(결정 권한 있음) · viewer: 새로 만들기 없음, 검사·AI 리뷰 꺼짐+"보기만 할 수 있는 계정이에요…" — 스크린샷 scratchpad `uat244/orb244-viewer-card.png`·`orb244-viewer-repo.png`(커밋 안 함)

## 묶음 1(ORB-233·236·244·245)에서 더 고친 것 (Codex 묶음 리뷰 R1)
- ORB-236 '새 일감을 트래커에도 만들기' 켜기·끄기도 같은 판단(`usePermit().why("owner")`)으로 — 전체 owner 가 아니면 꺼짐 + 이유 한 줄(서버 403 그대로).
- ORB-245 옛 탭: 옛 사람과 새 쿠키로 다시 읽은 내 프로젝트 역할이 섞이지 않게 — 서버 `GET /api/projects` 가 역할의 주인(`rolesFor`)을 싣고, `use-directory` 는 이 탭 사람 것일 때만 받는다(`rolesForMe`, 다르면 이전 값 유지 + 세션 다시 확인). (R4 에서 바로잡음: 처음엔 띠가 뜬 뒤에만 붙들었는데, 새 쿠키 응답이 띠보다 먼저 오면 섞였다 — 이제 응답 순서와 무관.) (R3 에서 바로잡음: 처음엔 `usePermit` 을 통째로 껐는데, 그러면 열린 만들기 창이 '할 수 없음' 으로 바뀌어 적던 값이 사라져 ORB-245 인수조건을 깼다.) 시험 `test/web/int-b1-integration.test.ts` ②.
- ORB-245 옛 탭(R5): 띠가 뜬 동안 모든 읽기(`useApi`)는 새 결과·오류를 넣지 않고 마지막에 본 값을 둔다 — 새 쿠키로 다시 읽은 배포 화면의 `canConfigure`·`canApprove`·403 때문에 작성 중인 배포 폼이 사라지지 않게(공통 한 곳). 띠가 뜨기 전에 도착한 응답까지 막지는 않는다 — 같은 사람이 탭을 바꾼 경우라 쓰기는 어차피 막히고 띠가 새로 고침을 안내한다(입력 보존 보강은 #245 후속 댓글). 시험 `test/web/use-api.test.ts` 마지막 건.
- 화면 확인(R1 시점): 2026-11-15 맥 · 묶음 가지 데몬(임시 홈, 127.0.0.1:4794) · Playwright 같은 브라우저 두 탭 — 탭 A owner 로 프로젝트 화면 → 탭 B 결재자 로그인 → 탭 A 초점 복귀: 띠 + 이유 "다른 탭에서 로그인이 바뀌었어요 — 새로 고침해 주세요" — 스크린샷 scratchpad `intb1/intb1-old-tab.png`(커밋 안 함)
- (Codex 묶음 리뷰 R2) 옛 탭 잠금을 화면마다가 아니라 **두 곳에서 한 번에**: 모든 실행 단추(`common.tsx` `ActionButton`)가 세션 변경 띠를 보고 바깥 단추와 **이미 열린 확인창의 실행**까지 끈다(이유는 단추 title). 그리고 `lib/api.ts` `setMutationBlock`(main.tsx 가 연결)이 옛 탭의 바꾸는 요청(POST·PUT·PATCH·DELETE)을 보내기 전에 `SESSION_CHANGED` 로 막는다 — 배포 화면처럼 서버 권한 값으로 켠 단추도 새지 않게. 읽기는 막지 않는다. 시험 `test/web/action-button.test.ts`(열린 확인창)·`int-b1-integration.test.ts` ③(요청), 둘 다 약화 사본에서 실패 확인. 화면 확인: 같은 흐름에서 조직도 화면 단추가 모두 꺼지거나 사라지고 띠의 「새로 고침」만 켜짐 — scratchpad `intb1/intb1-old-tab-org.png`
- (Codex 묶음 리뷰 R3) 일반 `Button` 제출 단추(배포 카드 받기·연결 정보 저장·비밀 저장 등)도: 공통 `components/ui/button.tsx` 가 옛 탭에서 `type="submit"` 단추를 끄고 이유를 title 로(읽기만 하는 찾기 폼은 `keepOnSessionChange`), `main.tsx` 가 문서 전체의 폼 제출(Enter 포함)을 화면 처리기 전에 막는다(`submitBlocked`, role=search 는 통과). 시험 ④(진짜 button.tsx), 약화 사본에서 실패 확인.
- 화면 확인(R3): 같은 흐름에서 탭 A 가 「새 프로젝트」 창에 이름을 적어 둔 채 탭 B 로그인 → 창은 그대로·적던 값 유지·창 안 띠·「만들기」 꺼짐(이유 title)·Enter 로도 안 만들어짐(서버에 프로젝트 없음 확인) — scratchpad `intb1/intb1-old-tab-dialog.png`
