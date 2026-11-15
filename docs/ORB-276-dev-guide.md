# ORB-276 옛 탭 입력 보존 — 띠가 뜨기 전에 온 다른 사람 응답이 작성 중인 폼을 지움

## 요구
#245(PR #275)에서 옛 탭은 '다른 탭에서 로그인이 바뀌었어요' 띠를 띄우고 쓰기를 막아요. 띠가 뜬 뒤에는 읽기 결과도 넣지 않아요(`useApi`).
그런데 띠가 뜨기 **전에** 온 응답(창 초점이 돌아오기 전 SSE 다시 읽기 등)은 새 쿠키(새 사람) 기준이라, 권한 값이나 403 때문에 작성 중인 폼(배포 대상 편집 등)이 사라질 수 있었어요.

## 확인한 것과 결정 (무인 — 이슈 '작업 범위' 두 길 중, `(unattended)`)
- 이슈의 두 길(응답마다 `readFor` 싣기 / 다른 사람 응답이면 띠 먼저)을 한 번에: 응답 **본문**마다 칸을 더하는 대신, 서버가 로그인한 모든 API 응답(성공·거절 모두)에 머리말 `X-Orbit-Person`(사람 id 를 `encodeURIComponent`, 비밀 값 없음)을 싣고, 화면 `api()` 한 곳이 받은 즉시 검사해요. 끝점마다 고치지 않아도 되고 새 끝점도 자동으로 덮여요.
- 이 탭 사람(`sessionStore`)과 다르면 그 자리에서 띠를 먼저 띄우고(`showForeignReader` — 이름을 아직 몰라 일반 문구, 세션을 다시 읽어 이름을 채움), 그 응답은 `SESSION_CHANGED` 오류로 버려요. 띠가 먼저 뜨므로 `useApi` 의 기존 검사(띠가 떠 있으면 넣지 않음)가 결과를 넣지 않아요 — 권한 값이 바뀌거나 403 으로 폼이 닫히지 않아요.
- 판단하지 않는 경우: 이 탭 사람을 아직 모름(첫 세션 읽기 전), 머리말이 없음(로그인 확인 전에 끝난 401·종료 중 503 — 401 은 로그인 화면 길 그대로).
- 세션 다시 읽기(`readSession` = `GET /api/session`)만 이 검사를 건너뛰어요 — 그것으로 바뀐 사람을 알아내니까요. 새 세션·CSRF 는 여전히 이 탭에 받아들이지 않아요(ORB-245 규칙 그대로).
- 같은 사람이 다시 로그인한 경우는 사람 id 가 같아 응답을 받아요(권한이 같아 폼이 사라지지 않음). 띠는 기존 길(초점 복귀·SESSION_CHANGED)로 떠요.
- 기존 `/api/projects` 의 `rolesFor`·`rolesForMe` 는 그대로 둬요(이중 안전).

## 손댄 파일
- 서버: `src/web/server.ts`(로그인한 API 응답에 `X-Orbit-Person`)
- 화면: `ui/src/lib/api.ts`(`setReaderBlock`·`readSession`·`api(…, { anyReader })`), `ui/src/lib/session-change.ts`(`foreignReader`·`showForeignReader`), `ui/src/main.tsx`(연결 값 `sessionDeps` 하나로, `setReaderBlock(blockForeignReader)`), `web/` 다시 빌드
- 시험: `test/web/orb276-foreign-reader.test.ts`(새 4건), `test/web/orb245-session-change.test.ts`(main.tsx 연결 모양 시험을 `sessionDeps`·`readSession` 으로 — 새 세션을 받아들이면 실패하는 검사는 그대로)

## DoD
- [x] 재현에서 탭 A 의 폼과 적던 값이 남고 띠가 뜬다 — 브라우저: 탭 A 주인이 「연결 설정 바꾸기」에 Jenkins 주소를 적음 → 탭 B 보는 이로 로그인 → 다른 세션에서 변경을 일으켜 탭 A 가 다시 읽음(보는 이 기준 403 두 건) → 폼 열린 채, 적던 값 그대로, 띠 "다른 탭에서 보는이 님으로 로그인했어요". 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o276/o276-after-reread.png`
- [x] 다른 사람 응답으로 화면 권한 값이 바뀌지 않는다는 회귀 시험 — `orb276-foreign-reader` 3번째 시험(200·403 모두). 약화 사본: `api()` 의 버리기 줄을 빼면 실패, 서버 머리말을 빼면 실패, main.tsx 가 새 세션을 받아들이면 ORB-245 시험 실패
