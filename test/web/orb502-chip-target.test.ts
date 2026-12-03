import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";

test("192px 먼저 표지에서 제목만 줄이고 외 개수는 그대로 그린다", () => {
  const title = "먼저 끝내야 하는 이슈의 아주 긴 제목".repeat(5);
  const render = activityRender(0, {
    components: ["work-wait"],
    mocks: { "@/hooks/use-directory": { useDir: () => ({ work: [] }) } },
  });
  const html = render("WaitChip", { w: { dependsOn: ["first", "second", "third"] },
    known: [{ id: "first", title, status: "todo" }], className: "max-w-48 truncate" }).replaceAll("<!-- -->", "");
  const chip = html.match(/^<span [^>]*class="([^"]+)"[^>]*>([\s\S]*)<\/span>$/);
  assert.ok(chip);
  assert.match(chip[1]!, /\bmax-w-48\b/);
  assert.doesNotMatch(chip[1]!, /\btruncate\b|\boverflow-hidden\b/);
  assert.match(chip[2]!, new RegExp(`<span class="[^"]*\\btruncate\\b[^"]*" title="${title}">${title}</span>\\s*<span class="[^"]*\\bshrink-0\\b[^"]*"> 외 2개</span>`));
});

test("merge 승인만 적용하는 글자형 버튼은 24×24px 이상이다", () => {
  const label = "merge는 나중에 · 승인만 적용해 두기";
  const repo = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8");
  assert.ok(repo.includes(`applyOnly={mergeAnswer && (canAnswer || applyTarget) ? choice("approve", "${label}"`));
  const render = activityRender(0, { components: ["one-act"], mocks: { "@/lib/store": { useStore: () => null } } });
  const primary = { label: "merge", plan: [{ step: "receive", text: "접수" }, { step: "apply", text: "적용" }], action: {} };
  const html = render("OneAct", { viewHash: "read-hash", primary, applyOnly: { ...primary, label } });
  const button = html.match(new RegExp(`<button ([^>]+)>${label}</button>`));
  assert.ok(button);
  assert.match(button[1]!, /data-variant="link"/);
  assert.match(button[1]!, /\btext-xs\b/);
  assert.match(button[1]!, /\bmin-h-6\b/);
  assert.match(button[1]!, /\bmin-w-6\b/);
});
