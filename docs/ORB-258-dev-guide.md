# ORB-258 — 이미 쓴 로그인 링크가 흰 바탕 평문 · 명령 표기 두 가지

UAT43(맥) fresh 레인 A-02 Major + A-03 — 쓴 링크를 다시 열면 401 흰 바탕 평문 한 줄(습니다체, 다크 무시, 홈으로 가는 길 없음), 로그인 안내 화면은 본문 `orbit open` · 명령 상자 `$ npx orbit open` 으로 달랐다.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- **서버는 401 그대로, 본문은 앱 화면**: 쓴·틀린·지난 링크(`/login?t=…`, `t` 없음 포함)는 `web/index.html` 을 401 로 돌려준다(`sendUsedLink`, `Cache-Control: no-store`, 쿠키 없음). 같은 CSS·`theme-init.js`(첫 그림 전 다크)·CSP 를 그대로 쓰니 따로 만든 HTML 이 갈라질 일이 없다. 화면 빌드가 없으면 해요체 평문 한 줄(`USED_LINK_FALLBACK` — 인라인 스타일·스크립트 없음). 다시 로그인시키지 않는 것은 그대로.
- **화면**: `main.tsx` 가 경로 `/login` 을 보면 `history.replaceState` 로 주소의 링크 값(`?t=`)을 지우고(새로 고침하면 서버가 같은 안내) `UsedLinkScreen` 을 그린다 — 로그인 안내와 같은 틀(Shell·로고·마스코트·명령 상자·"내 PC 에서만"). `/api/session` 이 되면(이미 로그인된 브라우저) "이미 로그인돼 있어요" + 「홈으로」(`/`), 401 이면 홈 링크 없음. 세션·실시간 연결은 이 화면에서 열지 않는다.
- **명령 표기 하나**: 서버는 설치 방식(npx·전역)을 모르므로 화면의 명령은 `npx orbit open` 하나(`OPEN_CMD`, 명령 상자)로, 아래에 "전역으로 설치했다면 orbit open 만 쳐도 돼요" 한 줄(`GLOBAL_NOTE`). 로그인 안내 본문은 "아래 명령을 실행하면" 으로 상자를 가리킨다. 세션 없는 API 401 문구도 해요체 + `npx orbit open`. 글은 `ui/src/lib/login-text.ts` 한 곳.
- 링크 값·쿠키는 본문·로그·화면에 남기지 않는다(본문은 고정 index.html, 주소에서도 지움).

## 시험

- `test/web/orb258-used-link.test.ts`(5건) — **서버를 띄워** 쓴 링크·틀린 링크·빈 링크가 401 + index.html 그대로 + theme-init·CSS 링크 + 쿠키 없음 + 링크 값 없음 + 보안 머리, API 401 해요체, 로그인된 쿠키로 다시 열어도 새 쿠키 없음·기존 세션 유지 · 대체 본문 해요체·CSP · **login.tsx 를 실제로 그려** 제목·명령 한 번·세션 있을 때만 「홈으로」 · main.tsx replaceState·분기 · 화면 글의 `orbit open` 은 늘 `npx orbit open`(GLOBAL_NOTE 만 예외).

## 실제 화면 확인 (헤드리스 Chrome, 임시 홈)

- 링크 첫 사용 → 홈. 같은 링크를 로그인된 창에서 다시: 앱 모양 안내 + 「홈으로」, 주소는 `/login`(링크 값 없음), 1280 밝게·360 어둡게(배경 rgb(12,14,33)). 새 창(쿠키 없음)에서 다시: 같은 안내, 홈 링크 없음, 1280 어둡게·360 밝게. 새로 고침해도 같은 안내. 로그인 안내 화면 명령 상자 1개. 넘침 0.
- 스크린샷: `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui258/shots/*.png`(6장).
