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
