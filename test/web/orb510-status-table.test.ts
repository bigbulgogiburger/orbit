import assert from "node:assert/strict";
import test from "node:test";
import { absTime } from "../../ui/src/lib/format.ts";
import { SHARED_STATUS, STATE, WORK, enabledStatus } from "../../ui/src/lib/labels.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-12-03T09:59:00Z");
const render = activityRender(now, {
  components: ["common", "status-icon", "ui/tooltip"],
  wrapper: "TooltipProvider",
  mocks: { "@/hooks/use-api": { useNow: () => now } },
});

test("ORB-510 공용 표지에서 같은 기호를 두 상태에 쓰지 않아요", () => {
  const symbols = Object.values(SHARED_STATUS).map(({ sym }) => sym);
  assert.equal(new Set(symbols).size, symbols.length);
  assert.deepEqual(SHARED_STATUS.held, { sym: "◇", text: "보류", tone: "warn" });
  assert.deepEqual(SHARED_STATUS.failed, { sym: "✕", text: "실패", tone: "bad" });
  assert.deepEqual(SHARED_STATUS.done, { sym: "✓", text: "완료", tone: "ok" });
  assert.equal(SHARED_STATUS.rejected.text, "거절했어요");
  assert.notEqual(SHARED_STATUS.rejected.sym, SHARED_STATUS.failed.sym);
  assert.deepEqual(SHARED_STATUS[enabledStatus(true)], { sym: "●", text: "켜짐", tone: "ok" });
  assert.deepEqual(SHARED_STATUS[enabledStatus(false)], { sym: "○", text: "꺼짐", tone: "muted" });
  assert.deepEqual(STATE.HOLD, SHARED_STATUS.held);
  assert.deepEqual(STATE.failed, SHARED_STATUS.failed);
  assert.deepEqual(WORK.done, SHARED_STATUS.done);
});

test("ORB-510 승인 카드의 실제 거절 표지와 실패 표지는 기호가 달라요", () => {
  const rejected = cardBadge({ status: "applied", answer: "reject" });
  assert.deepEqual(rejected, SHARED_STATUS.rejected);
  assert.notEqual(rejected?.sym, SHARED_STATUS.failed.sym);
  assert.deepEqual(cardBadge({ status: "applied", answer: "reject", options: [{ answer: "reject", label: "그대로 두기" }] }),
    { ...SHARED_STATUS.rejected, text: "적용됨 · 그대로 두기" });
});

test("ORB-510 쉬는 중 표지는 상태 띠와 목록에서 같은 글·색·기호로 보여요", () => {
  const props = { state: "idle", table: SHARED_STATUS, children: "새 실행을 기다려요." };
  for (const html of [render("StatusStrip", props), render("StateBadge", { k: props.state, table: props.table })]) {
    assert.match(html, /class="[^"]*bg-muted text-muted-foreground[^"]*"[^>]*><span aria-hidden="true">⏸<\/span>쉬는 중/);
  }
  assert.match(render("StatusIcon", { status: "idle" }), /<span[^>]*text-muted-foreground[^>]*aria-hidden="true">⏸<\/span>/);
});

test("ORB-510 When은 상대 시각을 보이고 title에 날짜와 시각을 모두 담아요", () => {
  const iso = "2026-12-03T09:56:00Z";
  const html = render("When", { iso, prefix: "접수 " });
  assert.ok(html.includes(`title="${absTime(iso)}"`), html);
  assert.match(html, /<time\b[^>]*dateTime="2026-12-03T09:56:00Z"[^>]*>접수 3분 전<\/time>/i);
  assert.match(html, /tabindex="0"/);
});

test("ORB-510 When은 시각이 없거나 잘못되면 날짜 없이 모름을 보여요", () => {
  for (const iso of [undefined, null, "", "not-a-time"]) {
    const html = render("When", { iso, prefix: "적용 " });
    assert.match(html, />적용 모름<\/span>/, String(iso));
    assert.doesNotMatch(html, /<time\b|dateTime=|title=|not-a-time/i);
  }
});
