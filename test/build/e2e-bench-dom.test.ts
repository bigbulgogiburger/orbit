import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

const moduleUrl = new URL("../../e2e/bench/bin/dom-rules.mjs", import.meta.url).href;
const rect = { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 };
const viewport = { left: 0, top: 0, right: 200, bottom: 200 };

test("form names use referenced and associated labels", async () => {
  const { createDomRules, browserDomSource } = await import(moduleUrl);
  const { elementName } = createDomRules();
  assert.equal(elementName({ labels: ["  저장소   경로 "], placeholder: "입력" }), "저장소 경로");
  assert.equal(elementName({ labelledBy: ["새", "이름"], ariaLabel: "옛 이름", labels: ["연결"] }), "새 이름");
  assert.equal(elementName({ labelledBy: [" "], labels: ["연결"] }), "연결");
  assert.equal(elementName({ placeholder: "힌트" }, false), "");
  assert.equal(elementName({ placeholder: "힌트" }), "힌트");
  const dom = runInNewContext(browserDomSource);
  const el = {
    getAttribute: (attr: string) => attr === "aria-labelledby" ? "caption" : null,
    ownerDocument: { getElementById: () => ({ innerText: "", textContent: "참조한 이름" }) },
    matches: () => true,
    labels: [{ innerText: "연결한 이름" }],
  };
  assert.equal(dom.nameOf(el), "참조한 이름");
  assert.equal(dom.nameOf({ ...el, getAttribute: () => null }), "연결한 이름");
});

test("truncation counts visible clipping and skips closed or hidden content", async () => {
  const { createDomRules } = await import(moduleUrl);
  const { truncationKind } = createDomRules();
  const clipped = { rect, style: { overflowX: "hidden" }, scrollWidth: 50, clientWidth: 40 };
  assert.equal(truncationKind(clipped), "잘림");
  assert.equal(truncationKind({ ...clipped, style: { ...clipped.style, textOverflow: "ellipsis" } }), "말줄임");
  assert.equal(truncationKind({ ...clipped, ancestors: [{ closedDetails: true }] }), null);
  assert.equal(truncationKind({ ...clipped, ancestors: [{ closedDetails: true, inSummary: true }] }), "잘림");
  assert.equal(truncationKind({ ...clipped, hidden: true }), null);
  assert.equal(truncationKind({ ...clipped, ancestors: [{ hidden: true }] }), null);
  assert.equal(truncationKind({ ...clipped, style: { ...clipped.style, display: "none" } }), null);
  assert.equal(truncationKind({ ...clipped, ancestors: [{ style: { display: "none" } }] }), null);
});

test("overlap hit testing samples only the area visible inside scroll containers", async () => {
  const { createDomRules } = await import(moduleUrl);
  const { overlapPoint } = createDomRules();
  assert.deepEqual(overlapPoint(rect, viewport), { x: 20, y: 10 });
  const clip = { rect: { left: 0, top: 24, right: 40, bottom: 90 }, style: { overflowY: "auto" } };
  assert.equal(overlapPoint(rect, viewport, [clip]), null);
  const partial = { ...clip, rect: { ...clip.rect, top: 15 } };
  assert.deepEqual(overlapPoint(rect, viewport, [partial]), { x: 20, y: 17.5 });
  assert.equal(overlapPoint(rect, viewport, [partial, clip]), null);
});
