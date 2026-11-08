// 일꾼 스레드(ORB-48, offload.ts) — 웹의 무거운 읽기를 데몬 이벤트 루프 밖에서 같은 함수로 돈다.
// 받는 것: 설정 폴더·시계 값·저장소 경로·범위. DB 는 열지 않는다(카드 화면·머지 게이트 판정은 DB 를 쓰지 않는다 — 게이트의 프로젝트 저장소 목록은 받아 온다).
import { parentPort } from "node:worker_threads";
import type { App } from "../core/app.ts";
import { beginShutdown, runForApp, shutdownSignal } from "../core/drain.ts";
import { gitStopConfirmed } from "../runner/git.ts";
import { type Reply, type Task, errorReply, inline } from "./offload.ts";

/** 이 일에 필요한 것만 있는 앱 — db·bus 는 없다(쓰면 바로 실패해 드러난다). */
const appOf = (home: string, nowMs: number): App => ({ home, now: () => new Date(nowMs), env: process.env, bootId: "offload" }) as unknown as App;

// 같은 worker의 작업은 순서대로 끝낸다. async handler만 쓰면 여러 카드 계산이 겹친다.
let queue = Promise.resolve();
let closing = false, confirmed = true;
const apps = new Set<App>();
parentPort?.on("message", (t: Task | { control: "stop" }) => {
  if ("control" in t) {
    closing = true;
    for (const app of apps) beginShutdown(app);
    // inline이 Git의 트리 종료·close 확인까지 기다린 뒤에만 부모에게 정리 결과를 알린다.
    void queue.then(() => parentPort?.postMessage({ control: "stopped", confirmed }));
    return;
  }
  const app = appOf(t.home, t.nowMs);
  apps.add(app);
  if (closing) beginShutdown(app);
  queue = queue.then(async () => {
    let reply: Reply;
    try {
      const value = await runForApp(app, () => inline(app, t)); // GUARD:orb79-r1-worker-signal
      reply = { id: t.id, ok: true, value };
    } catch (e) {
      reply = errorReply(t.id, e);
    }
    const stopConfirmed = gitStopConfirmed(shutdownSignal(app));
    confirmed &&= stopConfirmed;
    apps.delete(app);
    if (!closing) parentPort?.postMessage({ ...reply, stopConfirmed });
  });
});
