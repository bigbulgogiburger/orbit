# ORB-245 같은 브라우저에서 다시 로그인한 뒤의 옛 탭

## 문제 (UAT43)
같은 브라우저에서 다시 로그인하면 쿠키가 탭끼리 공유돼, 먼저 열어 둔 탭이 옛 사람·역할을 보이면서 읽기는 새 사람으로 나가고, 바꾸는 요청은 모두 403 "CSRF 토큰이 맞지 않는다" 원문으로 막혔다.

## 결정 (unattended — 이슈 권장안)
- 서버(`src/web/server.ts`): CSRF 불일치를 403 그대로 두고 코드만 `SESSION_CHANGED`, 문구 "다른 탭에서 로그인이 바뀌었어요 — 새로 고침해 주세요"(`SESSION_CHANGED_TEXT`). 비밀 값·용어 없음.
- 화면: `lib/api.ts` 가 그 코드를 받으면 알림 함수를 부르고, `main.tsx` `checkSession` 이 `/api/session` 을 다시 읽어 사람이 바뀌었는지(또는 같은 사람의 새 세션인지) `lib/session-change.ts` `sessionChangeOf` 로 판정한다. 창에 초점이 돌아올 때(focus·visibilitychange)도 같은 확인. 새 세션을 조용히 받아들이지 않는다(새 CSRF 를 쓰지 않음).
- 바뀌었으면 `sessionChangeStore` → 위쪽 띠 `components/session-banner.tsx`("다른 탭에서 ○○ 님으로 로그인했어요 …" + 「새로 고침」, 저절로 새로 고치지 않음 — 적던 값 유지). 사이드바 신원·홈 인사는 옛 이름 대신 "확인 필요".
- (Codex R1) 띠는 모달 덮개(z-50) 위 `z-[60]`·포인터 받음, 만들기 창(모달) 안에도 같은 띠(`SessionBanner inline`) — 모달이 바깥 포커스를 막아도 새로 고침에 닿게. 다시 읽기 판정은 `checkSessionChange`(lib, 실제로 돌리는 시험).

## DoD
- [x] 다른 탭에서 다시 로그인한 뒤 옛 탭에서 저장 → 한국어 띠 + 새로 고침 단추, 값 유지 — `test/web/orb245-session-change.test.ts`(api 처리·연결 소스) + 화면 확인
- [x] 옛 탭이 새 사람 신원을 옛 이름으로 보이지 않는다 — 같은 시험(사이드바·홈 "확인 필요")
- [x] 서버 응답 코드 시험(문구에 비밀 없음) — 같은 시험(옛 CSRF·새 쿠키 → 403 SESSION_CHANGED, 응답에 CSRF·쿠키 값 없음, 프로젝트 안 생김)
- 화면 확인: 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4792) · Playwright 같은 브라우저 두 탭 — 탭 A approver 로그인 → 탭 B owner 로그인 → 탭 A 에서 새 프로젝트 저장: 띠 "다른 탭에서 pyeondohun 님으로 로그인했어요 …「새로 고침」", 알림 "다른 탭에서 로그인이 바뀌었어요 — 새로 고침해 주세요", 사이드바 "확인 필요", 이름 칸 값 그대로. 저장 없이 초점만 돌아와도 띠가 뜸 — 스크린샷 scratchpad `uat244/orb245-old-tab.png`(커밋 안 함)
