// 알림 창구(ORB-32) - 끼우는 지점에 등록만 한다(데몬 목록 src/daemon/index.ts 가 이 파일을 읽는다).
//  · 배송기 "gateway": notify 가 남긴 알림을 켜진 창구(telegram·slack·webhook)로 - 창구마다 결과를 기록
//  · 틱 작업 "attention": 오늘 비긴급 상한을 넘어 쌓인 묶음을 창구마다 하루 한 통으로(하트비트 틱이 부른다)
//  · 데몬 서비스 "telegram-poll": 켜진 telegram 창구가 있을 때만 버튼 답(보류)을 받는다
//  · 데몬 서비스 "gateway-send": 바깥 배송은 데몬만 - CLI 가 남긴 알림은 attention 틱이 이어 보낸다(sweepUnsent)
import { registerSecretValues, registerTickTask } from "../core/hooks.ts";
import { shuttingDown, trackBackground } from "../core/drain.ts";
import { registerService } from "../daemon/services.ts";
import { registerDeliverer } from "../notify/notify.ts";
import { flushDigests, gatewayDeliverer, gatewaySending, maskOut, setGatewaySending, sweepUnsent } from "./deliver.ts";
import { channelSecretValues, listChannels } from "./store.ts";
import { startTelegramPoll } from "./telegram.ts";

registerDeliverer("gateway", gatewayDeliverer);
registerSecretValues("gateway", channelSecretValues);

// 틱은 무비용·빨리 끝나야 한다 - 대기열 가져가기(DB)는 바로 하고, 바깥으로 보내는 일은 기다리지 않는다.
registerTickTask("attention", (app) => {
  // CLI 에서 돈 틱(orbit heartbeat tick 등)은 보내지 않는다 - 데몬이 이어 보낸다.
  if (!gatewaySending() || shuttingDown(app)) return;
  trackBackground(app, "gateway/digests", flushDigests(app).catch(() => {}));
  trackBackground(app, "gateway/unsent", sweepUnsent(app).catch(() => {}));
});

registerService({
  name: "gateway-send",
  start: () => {
    setGatewaySending(true);
    return () => setGatewaySending(false);
  },
});

registerService({
  name: "telegram-poll",
  start: (app) =>
    startTelegramPoll(app, {
      mask: (s) => maskOut(app, s),
      enabledIds: () => listChannels(app, { enabledOnly: true, kind: "telegram" }).map((c) => c.id),
    }),
});
