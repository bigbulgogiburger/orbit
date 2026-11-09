// 진입점 — 세션을 읽고(401 이면 로그인 전 화면), 실시간 연결(/api/events SSE)을 열고, 화면을 그린다.
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "./index.css";
import { App } from "./app";
import { LoginScreen, OfflineScreen } from "./pages/login";
import { ApiError, get, setCsrf, setOnUnauthed } from "./lib/api";
import { applyTheme, bumpChange, liveStore, sessionStore } from "./lib/store";
import type { Session } from "./lib/types";

applyTheme();
const root: Root = createRoot(document.getElementById("root") as HTMLElement);
let es: EventSource | null = null;

function showLogin() {
  es?.close();
  es = null;
  root.render(
    <StrictMode>
      <LoginScreen />
    </StrictMode>,
  );
}

function connect() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sessionCheck: ReturnType<typeof setTimeout> | undefined;
  es = new EventSource("/api/events");
  es.addEventListener("open", () => liveStore.set("on"));
  es.addEventListener("change", () => {
    // 여러 변경이 한꺼번에 와도 한 번만 다시 읽는다.
    clearTimeout(timer);
    timer = setTimeout(bumpChange, 250);
  });
  es.addEventListener("error", () => {
    liveStore.set("off");
    // 세션이 끝났으면 '다시 연결 중'에 멈추지 않게 5초 뒤 한 번 확인한다. 401 은 api.ts 가 showLogin 으로 보내고, 데몬이 꺼진 네트워크 오류는 그대로 둔다.
    if (sessionCheck !== undefined) return;
    sessionCheck = setTimeout(() => {
      sessionCheck = undefined;
      if (es !== null) void get<Session>("/api/session").catch(() => {});
    }, 5000);
  });
}

async function start() {
  setOnUnauthed(showLogin);
  let s: Session;
  try {
    s = await get<Session>("/api/session");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    root.render(<OfflineScreen message={e instanceof Error ? e.message : String(e)} />);
    return;
  }
  setCsrf(s.csrf);
  sessionStore.set(s);
  connect();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
