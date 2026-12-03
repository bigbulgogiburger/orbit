import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { waitMark, waitText } from "../../ui/src/lib/work-links.ts";
import { repoProgress } from "../../ui/src/lib/work-progress.ts";
import { activityRender } from "../helpers/activity-render.ts";

test("형제 밖 앞 이슈가 21개라 읽지 않아도 막힘 줄은 목록 표지와 같은 수를 보여 준다", () => {
  const repos = [{ rootCommit: "a", name: "결제" }, { rootCommit: "b", name: "주문" }];
  const first = { id: "prior", title: "앞 작업", status: "todo", repoRoot: "a", dependsOn: [] };
  const cancelled = { ...first, id: "cancelled", status: "cancelled" };
  const done = { ...first, id: "done", status: "done" };
  const missing = Array.from({ length: 21 }, (_, index) => `outside-${index}`);
  const blocked = { ...first, id: "blocked", title: "막힌 작업", status: "blocked", repoRoot: "b",
    dependsOn: [...missing.slice(0, 17), done.id, first.id, cancelled.id] };
  // 한 이슈의 앞 이슈 상한은 20개이고, 외부 읽기 상한은 하위 이슈 목록 전체에 적용돼요.
  const other = { ...first, id: "other", title: "다른 작업", dependsOn: missing.slice(17) };
  const items = [first, cancelled, done, blocked, other];
  const mark = waitMark(blocked.dependsOn, items);
  assert.ok(mark);
  const listText = waitText(mark);
  assert.equal(listText, "❗ 먼저: 앞 작업 외 18개");

  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  const render = activityRender(0, {
    source: `${work}\nexport { ProgressTable };`,
    mocks: { "@/lib/store": { useStore: () => null } },
  });
  const html = render("ProgressTable", { table: repoProgress(items, repos), onReload() {} }).replaceAll("<!-- -->", "");
  const group = html.split("주문</h4>")[1]?.split("</ul>")[0] ?? "";
  assert.match(group, /확인 못 함/);
  assert.match(group, /막힘/);
  assert.match(group, /앞 이슈는 확인하지 못했어요/);
  const link = group.match(/<a href="#\/work\/prior"[^>]*>([^<]+)<\/a>/);
  assert.equal(`❗ 먼저: ${link?.[1]}`, listText);
});
