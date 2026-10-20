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
