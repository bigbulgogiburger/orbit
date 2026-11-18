import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("ORB-346 source creation and settings share labelled metric fields and CSRF API", () => {
  const component = readFileSync(new URL("../../ui/src/components/observe-metrics.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  for (const label of ["CPU %", "메모리 %", "디스크 %", "지속 분", "SSH 수치 감시 켜기"]) assert.ok(component.includes(label));
  assert.match(component, /enabled: true, cpuPercent: 90, memoryPercent: 90/);
  assert.match(component, /diskPercent: 90, durationMinutes: 5/);
  assert.match(component, /api\("PATCH"/);
  assert.match(component, /<label[\s\S]*?<Input type="number"/);
  assert.match(page, /f\.kind === "ssh" && <MetricFields/);
  assert.match(page, /<MetricSettings sourceId=\{source.id\}/);
  assert.match(page, /s\.connection.kind === "ssh" && <MetricSummary/);
  assert.match(page, /f.kind === "ssh" \? \{ metrics \}/);
  assert.doesNotMatch(component, /fetch\(|—|dangerouslySetInnerHTML/);
});
