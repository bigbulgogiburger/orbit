// 로그인 전 화면 글(ORB-258) — 로그인 안내와 '이미 쓴 링크' 안내가 같은 말·같은 명령 표기를 쓰게 한 곳에 둔다.
// 서버는 어느 방식(npx·전역)으로 설치했는지 모르므로 명령은 하나(npx orbit open)로 보이고, 전역 설치는 한 줄 설명만.
// React 없는 순수 값(시험이 직접 import).

/** 터미널에 칠 명령 — 화면에 보이는 명령 표기는 이것 하나. */
export const OPEN_CMD = "npx orbit open";
/** 전역 설치(npm i -g)한 사람에게 — 같은 명령의 짧은 꼴. */
export const GLOBAL_NOTE = "Orbit 을 전역으로 설치했다면 orbit open 만 쳐도 돼요.";

export const LOGIN_TITLE = "에이전트들이 문 앞에서 기다려요";
export const LOGIN_BODY = "터미널에서 아래 명령을 실행하면 여기로 들어와요. 한 번 쓰는 링크이고 10분 동안만 열려요.";

/** 쓰는 중에 로그인(세션)이 끝나 이 화면으로 왔을 때 한 줄(ORB-296 S21) — 첫 방문과 같은 화면이라 왜 왔는지 알 수 없었다. */
export const SESSION_ENDED_NOTE = "로그인이 끝났어요 — 아래 명령으로 새 링크를 받아 다시 열어 주세요.";

export const USED_LINK_TITLE = "이 링크는 이미 썼거나 맞지 않아요";
export const USED_LINK_BODY = "로그인 링크는 한 번만 쓸 수 있고 10분 동안만 열려요. 터미널에서 아래 명령으로 새 링크를 받아 주세요.";
export const SIGNED_IN_NOTE = "이 브라우저는 이미 로그인돼 있어요 — 새 링크 없이 홈으로 가도 돼요.";

/** 서버가 쓴(또는 틀린) 로그인 링크에 앱 화면을 401 로 돌려준 자리 — 주소 경로가 /login 이다. */
export const isLoginPath = (pathname: string): boolean => pathname === "/login";
