import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("ORB-346 source creation and settings share labelled metric fields and CSRF API", () => {
  const component = readFileSync(new URL("../../ui/src/components/observe-metrics.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  const wizard = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  for (const label of ["CPU %", "메모리 %", "디스크 %", "지속 분", "SSH 수치 감시 켜기"]) assert.ok(component.includes(label));
  assert.match(component, /enabled: true, cpuPercent: 90, memoryPercent: 90/);
  assert.match(component, /diskPercent: 90, durationMinutes: 5/);
  assert.match(component, /api<\{ metrics\?: MetricConfig \}>\("PATCH", [^\n]*, \{ metrics: value \}\)/);
  assert.match(component, /<Field key=\{key\} label=\{label\} htmlFor=\{htmlFor\}[\s\S]*?<Input \{\.\.\.fieldAria\(htmlFor, \{ help: hint, error: errors\[key\] \}\)\} type="number"/);
  assert.match(wizard, /<MetricFields value=\{metrics\} wizardIds=\{fid\}/);
  assert.match(page, /<MetricSettings sourceId=\{source.id\}/);
  assert.match(page, /s\.connection.kind === "ssh" && <MetricSummary/);
  assert.match(wizard, /await waitForRead\(\(\) => api\("PATCH", sourcePath\(id\), \{\s*log, sudo: f\.sudo === "on", metrics/);
  assert.match(wizard, /Object.assign\(invalid, metricWizardErrors\(metrics\)\)/);
  assert.doesNotMatch(component, /fetch\(|—|dangerouslySetInnerHTML/);
});
