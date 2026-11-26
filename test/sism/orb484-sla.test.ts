// #484 7번 - SLA 임박(75%) 지점은 초 단위로 센다. 분으로 버리면 2분 시한의 임박이 1분(50%)에 온다(UAT48 S-23).
import assert from "node:assert/strict";
import test from "node:test";
import { listNotifications } from "../../src/notify/notify.ts";
import { createSlaPolicy, getRequest, slaTick, submitRequest, updateCustomer } from "../../src/sism/index.ts";
import { STD_TARGETS, world } from "./helpers.ts";

test("#484 2분 응답 시한의 임박 지점은 1분 30초(75%) - 1분이나 1분 29초에는 아직 여유", () => {
  const w = world();
  updateCustomer(w.app, w.customer.id, w.customer.version, { slaPolicyId: null }, "test");
  const short = createSlaPolicy(w.app, { name: "짧은 시한", targets: { ...STD_TARGETS, P1: { respondMin: 2, resolveMin: 4 } } }, "test");
  updateCustomer(w.app, w.customer.id, w.customer.version + 1, { slaPolicyId: short.id }, "test");
  const at = w.clock.now().getTime();
  const r = submitRequest(w.app, { projectId: w.project.id, kind: "incident", priority: "P1", title: "짧은 기한" }, "test");
  assert.equal(r.request.respondWarnAt, new Date(at + 90_000).toISOString(), "응답 2분의 75% = 90초");
  assert.equal(r.request.resolveWarnAt, new Date(at + 180_000).toISOString(), "해결 4분의 75% = 180초");

  w.clock.advance(60);
  assert.equal(getRequest(w.app, r.item.id).respond, "ok", "1분(50%)은 아직 여유");
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 0 }, "1분에 임박 알림을 내지 않는다");
  w.clock.advance(29);
  assert.equal(getRequest(w.app, r.item.id).respond, "ok", "89초도 아직 여유");
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 0, breached: 0 });
  w.clock.advance(1);
  assert.equal(getRequest(w.app, r.item.id).respond, "warn", "90초(75%)부터 임박");
  assert.deepEqual(slaTick(w.app, w.clock.now()), { warned: 1, breached: 0 });
  assert.equal(listNotifications(w.app, { limit: 50 }).filter((n) => n.kind === "sla.warn").length, 1);
});
