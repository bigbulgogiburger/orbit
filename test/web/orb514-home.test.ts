import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { NETWORK_ERROR_TEXT } from "../../ui/src/lib/api.ts";
import { homeHtml, loose, src, type Node } from "./home-render.ts";

const unread = { id: "n1", kind: "test", severity: "info", title: "새 알림", body: "새 기록이에요", readAt: null, projectId: null, ref: null, at: "2026-12-03T01:00:00Z" };

test("R31 the home provides a toast-only read-all action and keeps permission and unread gating", () => {
  const draw = (opts: Parameters<typeof homeHtml>[1]) => homeHtml(Date.parse(unread.at), opts);
  assert.ok(draw({ notes: [unread] }).includes('aria-label="모두 읽음 (1건)"'));
  assert.doesNotMatch(draw({ notes: [{ ...unread, readAt: unread.at }] }), /모두 읽음/);
  assert.doesNotMatch(draw({ notes: [unread], viewer: true }), /모두 읽음/);
});

function markAll(post: (path: string) => Promise<unknown>) {
  const signals: Array<[string, ...unknown[]]> = [];
  const module = { exports: {} as { ReadAllButton: (props: object) => Node } };
  const mocks: Record<string, unknown> = {
    react: { useState: (value: unknown) => [value, () => {}], useRef: (value: unknown) => ({ current: value }) },
    "@/lib/api": { post },
    "@/lib/store": { toast: (...args: unknown[]) => signals.push(["toast", ...args]), failToast: (error: Error) => signals.push(["failure", error.message]), bumpChange: () => signals.push(["change"]) },
  };
  const source = src("pages/home.tsx") + "\nexport { ReadAllButton };";
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", jsx: (type: unknown, props: Node["props"], ...children: unknown[]) => ({ type, props, children }),
    require: (name: string) => mocks[name] ?? loose,
  });
  const button = module.exports.ReadAllButton({ unread: 1, reload: () => signals.push(["reload"]) });
  return { click: button.props.onClick as () => Promise<void>, signals };
}

test("R31 clicking twice while pending posts once and emits one success toast", async () => {
  let posts = 0;
  const { click, signals } = markAll(async path => { assert.equal(path, "/api/notifications/all/read"); posts++; return { changed: 1 }; });
  await Promise.all([click(), click()]);
  assert.equal(posts, 1);
  assert.deepEqual(signals.filter(([kind]) => kind === "toast"), [["toast", "모두 읽음으로 표시했어요", "ok"]]);
  assert.deepEqual(signals.filter(([kind]) => kind !== "toast"), [["change"], ["reload"]]);
});

test("R31 HOLD and a connection failure each emit one failure result and never refresh as success", async () => {
  for (const message of ["HOLD: 지금은 읽음으로 표시할 수 없어요", NETWORK_ERROR_TEXT]) {
    const { click, signals } = markAll(async () => { throw new Error(message); });
    await click();
    assert.deepEqual(signals, [["failure", message]]);
  }
});
