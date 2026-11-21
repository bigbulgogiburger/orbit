import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-386: the result group is separate from the independent observation filter", () => {
  const page = ui("pages/runs.tsx");
  assert.match(page, /role="group" aria-label="실행 결과"[^>]*>[\s\S]*?>전체 결과<\/FilterChip>[\s\S]*?>실패·보류만<\/FilterChip>\s*<\/div>\s*<label/);
  assert.match(page, /<Checkbox checked=\{filter\.hideObserveReads\}/);
});

test("ORB-386: reindex stays visible next to search, handoff is a separate section", () => {
  const page = ui("pages/memory.tsx");
  assert.match(page, /title="메모리 찾기"\s*action=\{\s*<ActionButton[\s\S]*?after=\{res\.reload\}[\s\S]*?> 색인 다시 만들기\s*<\/ActionButton>/);
  assert.match(page, /<SearchPanel projectId=\{projectId\} readOnly=\{readOnly\} \/>\s*<\/div>\s*<HandoffPanel key=\{projectId\}/);
});
