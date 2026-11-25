// 데몬 서비스 "heartbeat" - orbit up 데몬 안에서 정해진 간격(기본 30초, ORBIT_TICK_SEC, 최소 5초)으로 틱을 돈다.
import type { App } from "../core/app.ts";
import { registerService } from "../daemon/services.ts";
import { startLoop } from "./loop.ts";
import { tickIntervalSec } from "../core/tick.ts";

export { DEFAULT_TICK_SEC, MIN_TICK_SEC, tickIntervalSec } from "../core/tick.ts";

registerService({
  name: "heartbeat",
  start: (app: App) => {
    const loop = startLoop(app, tickIntervalSec(app.env) * 1000);
    return () => loop.stop();
  },
});
