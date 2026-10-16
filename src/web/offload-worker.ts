// 일꾼 스레드(ORB-48, offload.ts) — 웹의 무거운 읽기를 데몬 이벤트 루프 밖에서 같은 함수로 돈다.
// 받는 것: 설정 폴더·시계 값·저장소 경로·범위. DB 는 열지 않는다(카드 화면·머지 게이트 판정은 DB 를 쓰지 않는다 — 게이트의 프로젝트 저장소 목록은 받아 온다).
import { parentPort } from "node:worker_threads";
import type { App } from "../core/app.ts";
import { mergeGate } from "../merge/gate.ts";
import { cardState } from "./gitcards.ts";
import { type Reply, type Task, errorReply } from "./offload.ts";

/** 이 일에 필요한 것만 있는 앱 — db·bus 는 없다(쓰면 바로 실패해 드러난다). */
const appOf = (home: string, nowMs: number): App => ({ home, now: () => new Date(nowMs), env: process.env, bootId: "offload" }) as unknown as App;

parentPort?.on("message", (t: Task) => {
  let reply: Reply;
  try {
    const app = appOf(t.home, t.nowMs);
    const value = t.kind === "card" ? cardState(app, t.path, t.head, t.base, t.reviewBrain) : mergeGate(app, t.req);
    reply = { id: t.id, ok: true, value };
  } catch (e) {
    reply = errorReply(t.id, e);
  }
  parentPort?.postMessage(reply);
});
