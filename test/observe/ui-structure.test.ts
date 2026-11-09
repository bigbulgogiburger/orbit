import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("R1-6 observation UI is separate and its conditions fit readable lines", () => {
  const page = new URL("../../ui/src/pages/observe.tsx", import.meta.url);
  assert.ok(existsSync(page), "observation UI needs its own source file");
  const ui = readFileSync(page, "utf8");
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(work, /function (?:ObservePage|AddSource|SourceSettings|ObservationNote)\(/);
  const lines = ui.split(/\r?\n/).filter(l => l.trim());
  assert.ok(Math.max(...lines.map(l => l.length)) <= 120);
  assert.ok(lines.reduce((n, l) => n + l.length, 0) / lines.length <= 60);
});

test("ORB-182-ui readable badge carries a symbol and the note explains the one-time run", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  assert.match(ui, /<span aria-hidden="true">✓<\/span> 읽었어요/);
  assert.match(ui, /적용 뒤 카드의 '한 번 실행' 을 눌러야 실행돼요/);
});
