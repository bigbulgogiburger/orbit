import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { STATE, WORK } from "../../ui/src/lib/labels.ts";

test("ORB-390: cancelled and unchecked labels keep their meanings and share a quiet circle", () => {
  assert.deepEqual(STATE.cancelled, { sym: "○", text: "취소", tone: "muted" });
  assert.deepEqual(WORK.cancelled, STATE.cancelled);
  assert.notEqual(WORK.backlog?.sym, WORK.cancelled?.sym);
  const common = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
  assert.match(common, /table === WORK && k !== "cancelled" \? <WorkIcon/);
  const brains = readFileSync(new URL("../../ui/src/pages/brains.tsx", import.meta.url), "utf8");
  assert.match(brains, /if \(s === null\) return <Tone tone="muted"><span aria-hidden="true">○<\/span> 읽기 전용 확인 안 함/);
});
