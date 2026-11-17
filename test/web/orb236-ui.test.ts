// ORB-236 화면 — 트래커마다 "새 일감을 이 트래커에도 만들기" 스위치(확인 창, JQL 만 붙인 Jira 는 못 켬), Orbit 일감에 트래커에 만든 결과(만듦·못 만듦·모름).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EXPORT_SWITCH_HELP, exportLine, type WorkExport } from "../../ui/src/lib/tracker-export.ts";

const trackers = readFileSync(new URL("../../ui/src/pages/trackers.tsx", import.meta.url), "utf8");
const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
const e = (o: Partial<WorkExport>): WorkExport => ({ trackerId: "t", kind: "jira", display: "EX", status: "created", externalKey: "EX-7", url: "https://x.atlassian.net/browse/EX-7", reason: null, at: "2026-11-15T00:00:00Z", ...o });

test("ORB-236 결과 한 줄: 만듦만 초록·키, 못 만듦은 빨강·이유, 모름은 노랑(만듦으로 보이지 않음), 보내는 중", () => {
  assert.deepEqual(exportLine(e({})), { tone: "ok", text: "Jira EX 에 만듦 · EX-7" });
  assert.deepEqual(exportLine(e({ status: "failed", reason: "Jira 권한 없음(403)" })), { tone: "bad", text: "Jira EX 에 못 만듦 - Jira 권한 없음(403)" });
  const unknown = exportLine(e({ status: "unknown", reason: null }));
  assert.equal(unknown.tone, "warn");
  assert.doesNotMatch(unknown.text, /에 만듦/);
  assert.equal(exportLine(e({ status: "pending" })).tone, "muted");
});

test("ORB-236 스위치: 켜기는 확인 창, JQL 만 붙인 Jira 는 잠김, 설명에 '요약과 Orbit 링크만'", () => {
  const fn = trackers.slice(trackers.indexOf("function ExportSwitch("), trackers.indexOf("export function TrackerExports("));
  assert.match(fn, /const jqlOnly = t\.kind === "jira" && !t\.config\.projectKey;/);
  assert.match(fn, /disabled=\{jqlOnly \|\| ownerWhy !== null\}/);
  assert.match(fn, /\{ version: t\.version, exportNew: true \}\)\} confirmTitle=/);
  assert.match(fn, /\{ version: t\.version, exportNew: false \}/);
  assert.match(trackers, /<ExportSwitch t=\{t\} onChange=\{onChange\} \/>/);
  for (const must of ["요약과 Orbit 링크만", "로그 조각·이슈 본문은 보내지 않아요", "다시 나면 새로 만들지 않아요", "Orbit 이슈는 그대로"]) assert.ok(EXPORT_SWITCH_HELP.includes(must), must);
});

test("ORB-236 이슈 화면: Orbit 이슈에는 트래커에 만든 결과, 트래커에서 가져온 이슈에는 지금 표시 그대로 - 링크는 만듦·http(s) 주소만", () => {
  assert.match(work, /\{w\.source !== "local" \? <TrackerNote workId=\{w\.id\} \/> : <TrackerExports workId=\{w\.id\} \/>\}/);
  const fn = trackers.slice(trackers.indexOf("export function TrackerExports("), trackers.indexOf("function TrackerRow("));
  assert.match(fn, /if \(xs\.length === 0\) return null;/);
  assert.match(fn, /\{e\.status === "created" && isWebUrl\(e\.url\) && \(/);
});
