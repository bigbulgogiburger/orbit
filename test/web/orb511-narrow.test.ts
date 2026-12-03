import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";

const { createElement: h, Fragment } = createRequire(new URL("../../ui/package.json", import.meta.url))("react");
const render = activityRender(0, { components: ["common"] });

test("ORB-511 JSX 덧붙임에 폭을 주고 말줄임한 글의 전문을 남겨요", () => {
  const title = "아주긴이슈제목".repeat(30);
  const meta = "프로젝트 · 일반 이슈 · 담당자";
  const html = render("ListRow", { href: "#/work/w", title: h("span", null, title), titleText: title, meta: h(Fragment, null, meta), metaText: meta });
  assert.match(html, /data-list-row-text=""[^>]*sm:flex-wrap/);
  assert.match(html, /class="[^"]*\bblock\b[^"]*\bmin-w-0\b[^"]*\btruncate\b[^"]*" title="프로젝트 · 일반 이슈 · 담당자"/);
  assert.doesNotMatch(html, /sm:basis-0/);
  assert.ok(html.includes(`title="${title}"`));
});

test("ORB-511 전문을 받지 않은 JSX 덧붙임은 잘리지 않게 줄을 바꿔요", () => {
  const html = render("ListRow", { title: "짧은 제목", meta: h(Fragment, null, "아주긴보조정보".repeat(20)) });
  assert.match(html, /data-list-row-text=""[^>]*sm:flex-wrap/);
  assert.match(html, /\[overflow-wrap:anywhere\][^"]*"[^>]*>아주긴보조정보/);
  assert.doesNotMatch(html, /title="undefined"|sm:basis-0/);
  assert.doesNotMatch(render("ListRow", { title: "덧붙임 없음" }), /sm:flex-wrap|text-muted-foreground/);
});

test("ORB-511 감사 행은 복합 제목의 전문과 개별 이름의 전문을 모두 남겨요", () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  const name = "긴이름".repeat(75);
  const subject = "긴감사기록대상".repeat(75);
  const draw = activityRender(now, {
    source: 'export { SettingsPage } from "./src/pages/settings"; export { TooltipProvider } from "./src/components/ui/tooltip";',
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": {
        useNow: () => now,
        useApi: (path: string) => ({ data: path === "/api/people" ? { people: [{ id: "p", name, role: "viewer" }] } : {
          entries: [{ id: "a", actor: "person:p", action: "work.create", subject: "work-w", at: "2026-12-02T00:00:00Z" }],
        }, error: null }),
      },
      "@/hooks/use-directory": { useDir: () => ({ actor: () => ({ kind: "person", name }), agentOf: () => undefined, projectOf: () => undefined, work: [{ id: "work-w", title: subject }] }) },
      "@/lib/store": { useStore: () => ({ person: { id: "p", role: "viewer" } }) },
    },
  });
  const html = draw("SettingsPage", {});
  assert.ok(html.includes(`title="${name}"`));
  assert.ok(html.includes(`title="${subject}"`));
  assert.match(html, new RegExp(`title="${name} · [^"]+ · ${subject}"`));
  assert.match(html, /class="[^"]*\bflex\b[^"]*\bmax-w-full\b[^"]*\bflex-wrap\b[^"]*"><span[^>]*inline-flex/);
});
