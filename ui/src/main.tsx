// 진입점 - 세션을 읽고(401 이면 로그인 전 화면), 실시간 연결(/api/events SSE)을 열고, 화면을 그린다.
// /login 으로 왔으면 서버가 쓴(틀린) 로그인 링크에 이 앱을 401 로 돌려준 것 - 링크 값을 주소에서 지우고 '이미 쓴 링크' 화면(ORB-258).
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "./index.css";
import { App } from "./app";
import { LoginScreen, OfflineScreen, UsedLinkScreen } from "./pages/login";
import { isLoginPath } from "./lib/login-text";
import { ApiError, get, readSession, setCsrf, setMutationBlock, setOnSessionChanged, setOnUnauthed, setReaderBlock } from "./lib/api";
import { SESSION_CHANGED_REASON, checkSessionChange, foreignReader, showForeignReader, submitBlocked } from "./lib/session-change";
import { applyTheme, bumpChange, liveStore, runChangeStore, sessionChangeStore, sessionStore, toast } from "./lib/store";
import { bumpActivity, nextReadOrder } from "./hooks/use-api";
import type { SessionChange } from "./lib/session-change";
import type { Session } from "./lib/types";
import { installRequiredHint } from "./lib/required-hint";

applyTheme();
const usedLink = isLoginPath(location.pathname);
// 쓴 링크 값(?t=…)을 주소창·방문 기록 화면에 남기지 않는다. 새로 고침하면 서버가 같은 안내를 다시 준다.
if (usedLink) history.replaceState(null, "", "/login");
installRequiredHint();
const root: Root = createRoot(document.getElementById("root") as HTMLElement);
let es: EventSource | null = null;
/** 이 탭에서 한 번이라도 로그인된 화면을 그렸나 - 그 뒤의 401 은 '로그인이 끝났어요'(ORB-296 S21), 처음 401 은 첫 방문 안내. */
let signedInOnce = false;

function showLogin() {
  es?.close();
  es = null;
  root.render(<StrictMode>{usedLink ? <UsedLinkScreen signedIn={false} /> : <LoginScreen ended={signedInOnce} />}</StrictMode>);
}

function connect() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sessionCheck: ReturnType<typeof setTimeout> | undefined;
  let refreshAll = false;
  // 이 묶음의 알림(주제 · 프로젝트 번호) - 저장소 화면이 다른 프로젝트의 알림에는 다시 읽지 않게(#433). 못 읽은 알림이 있으면 null(모름).
  let notes: { topic: string; projectId: string | null }[] | null = [];
  es = new EventSource("/api/events");
  es.addEventListener("open", () => liveStore.set("on"));
  es.addEventListener("change", (event) => {
    let activityOnly = false;
    let note: { topic: string; projectId: string | null } | null = null;
    try {
      const change: unknown = JSON.parse(event.data);
      if (typeof change === "object" && change !== null && "topic" in change) {
        activityOnly = change.topic === "activity";
        const projectId = "projectId" in change && typeof change.projectId === "string" && change.projectId !== "" ? change.projectId : null;
        if (typeof change.topic === "string") note = { topic: change.topic, projectId };
        if (change.topic === "run") {
          const id = "id" in change && typeof change.id === "string" ? change.id : null;
          runChangeStore.set({ id, projectId, order: nextReadOrder() });
        }
      }
    } catch { /* 형식을 못 읽어도 아래 공통 다시 읽기는 계속한다. */ }
    // 첫 알림부터 250ms 동안 모은다. 다른 주제가 섞이면 활동까지 한 번에 다시 읽는다.
    refreshAll ||= !activityOnly;
    if (note === null) notes = null;
    else notes?.push(note);
    timer ??= setTimeout(() => {
      timer = undefined;
      const all = refreshAll;
      const batch = notes;
      refreshAll = false;
      notes = [];
      if (all) bumpChange(batch);
      else bumpActivity();
    }, 250);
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

/** 다른 탭에서 로그인이 바뀐 옛 탭의 폼 제출을 막는다(묶음 1) - 판단은 lib/session-change.ts. */
function blockStaleSubmit(e: Event): void {
  if (!submitBlocked(sessionChangeStore.get() !== null, e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  // 띠가 이미 보이면 같은 말을 알림으로 한 번 더 하지 않고 띠의 「새로 고침」으로 초점을 옮긴다(ORB-318 S003: 위 띠·창 안 띠·알림 세 번)
  const banner = visibleBannerButton();
  if (banner !== null) banner.focus();
  else toast(SESSION_CHANGED_REASON, "warn");
}
function visibleBannerButton(): HTMLElement | null {
  for (const b of Array.from(document.querySelectorAll<HTMLElement>("[data-session-banner] button"))) if (b.offsetParent !== null) return b;
  return null;
}

/** 다른 탭에서 로그인이 바뀌었는지 본다(ORB-245) - 판정·띠는 lib/session-change.ts, 새 세션은 받아들이지 않는다. */
const sessionDeps = { read: () => readSession<Session>(), current: () => sessionStore.get(), shown: () => sessionChangeStore.get() !== null, set: (c: SessionChange) => sessionChangeStore.set(c) };
const checkSession = (force: boolean) => checkSessionChange(force, sessionDeps);
/** 다른 사람 기준으로 만든 응답이면 띠를 먼저 띄우고 그 응답은 버린다(ORB-276). */
const blockForeignReader = (reader: string | null): string | null => {
  if (!foreignReader(sessionStore.get()?.person.id ?? null, reader)) return null;
  showForeignReader(sessionDeps);
  return SESSION_CHANGED_REASON;
};

async function start() {
  setOnUnauthed(showLogin);
  setOnSessionChanged(() => void checkSession(true));
  setMutationBlock(() => (sessionChangeStore.get() !== null ? SESSION_CHANGED_REASON : null));
  setReaderBlock(blockForeignReader);
  // 옛 탭의 폼 제출(Enter 포함)은 화면 처리기에 닿기 전에 막는다 - 읽기만 하는 찾기 폼(role=search)은 그대로.
  document.addEventListener("submit", (e) => blockStaleSubmit(e), true);
  // 창에 다시 초점이 오면(다른 탭에서 돌아오면) 사람이 바뀌었는지 한 번 본다.
  window.addEventListener("focus", () => void checkSession(false));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void checkSession(false);
  });
  let s: Session;
  try {
    s = await get<Session>("/api/session");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    root.render(<OfflineScreen message={e instanceof Error ? e.message : String(e)} />);
    return;
  }
  if (usedLink) {
    // 이미 로그인된 브라우저 - 다시 로그인시키지 않고 홈으로 가는 길만(세션·실시간 연결은 홈에서 연다)
    root.render(
      <StrictMode>
        <UsedLinkScreen signedIn />
      </StrictMode>,
    );
    return;
  }
  setCsrf(s.csrf);
  sessionStore.set(s);
  signedInOnce = true;
  connect();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
