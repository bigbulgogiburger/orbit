import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { STATE, TONE_SYMBOL } from "../../ui/src/lib/labels.ts";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-402 6·41: the copy chip exposes the full ID in the DOM", () => {
  const chip = ui("components/common.tsx").split("export function When")[0]!;
  assert.match(chip, /<button[\s\S]*?title=\{id\}[\s\S]*?data-copy-chip/);
  assert.match(chip, /clipboard\.writeText\(id\)/);
});

test("ORB-402 39·42: both goal links have 24px targets and ordinary link color", () => {
  const links = [...ui("pages/goals.tsx").matchAll(/<a [^\n]+workListHref[^\n]+className=[^\n]+title=[^\n]+/g)];
  assert.equal(links.length, 2);
  for (const [link] of links) {
    assert.match(link, /min-h-6/);
    assert.doesNotMatch(link, /text-bad/);
  }
});

test("ORB-402 10·24: observation reads use a checked filter beside the exclusive results", () => {
  const page = ui("pages/runs.tsx");
  assert.match(page, /<Checkbox checked=\{filter\.hideObserveReads\} onCheckedChange=\{\(checked\) => set\(\{ hideObserveReads: checked === true \}\)\}/);
  assert.match(page, /모니터링 정기 읽기 숨기기/);
  assert.doesNotMatch(page, /<FilterChip[^\n]+hideObserveReads/);
});

test("ORB-402 4: filter audit records before pagination and keep the limit at 20 per page", () => {
  const page = ui("pages/settings.tsx");
  assert.match(page, /const AUDIT_PAGE = 20/);
  assert.match(page, /entries\.filter\(/);
  assert.match(page, /entries\.slice\(0, auditLimit\)/);
  assert.match(page, /setAuditLimit\(auditLimit \+ AUDIT_PAGE\)/);
  assert.match(page, /aria-label="감사 기록 종류"/);
});

test("ORB-402 3·14·20·28·29·30·35·40: targets, wrapping, alignment and warning symbols", () => {
  assert.match(ui("pages/heartbeat.tsx"), /min-h-6[^\n]+무인 실행 허용 요청/);
  assert.match(ui("components/common.tsx"), /<dd className="min-w-0 break-keep \[overflow-wrap:anywhere\]">/);
  assert.equal(TONE_SYMBOL.warn, "▲");
  assert.equal(STATE.HOLD?.sym, "◇");
  assert.match(ui("pages/sism.tsx"), /<nav aria-label="SI\/SM 화면"[^>]*overflow-x-auto/);
  assert.match(ui("pages/memory.tsx"), /overflow-x-auto[^\n]+aria-label="종류로 거르기"/);
  assert.match(ui("index.css"), /scrollbar-gutter: stable/);
  assert.match(ui("components/common.tsx"), /<header[^>]*lg:items-start/);
  assert.match(ui("components/common.tsx"), /<div className="min-w-0 flex-\[1_1_8rem\] sm:basis-56">/);
  assert.match(ui("components/ui/tabs.tsx"), /data-slot="tabs-content"[\s\S]*?focus-visible:ring-2/);
});

test("ORB-402 47: the shared empty state owns clear-filter copy and control", () => {
  const common = ui("components/common.tsx");
  assert.match(common, /onClearFilters[\s\S]*조건에 맞는 것이 없어요[\s\S]*onClick=\{onClearFilters\}[^<]*>거르기 풀기/);
  for (const page of ["runs", "memory", "skills"]) {
    const source = ui(`pages/${page}.tsx`);
    assert.match(source, /<EmptyState onClearFilters=/);
    assert.doesNotMatch(source, />거르기 풀기<|title="조건에 맞는 것이 없어요"/);
  }
});

test("ORB-402 37: page-wide execution guidance follows the heading", () => {
  const page = ui("pages/exec.tsx").split("export function ExecPage")[1]!;
  assert.match(page, /<PageHeader[\s\S]*?\/>\s*<details[^>]*>\s*<summary[^>]*>자동 실행 조건<\/summary>\s*<ul[^>]*>\{EXEC_AUTO_NOTE\.map/);
});
