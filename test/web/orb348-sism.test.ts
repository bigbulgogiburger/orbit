import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ui = readFileSync(new URL("../../ui/src/pages/sism.tsx", import.meta.url), "utf8");

test("ORB-348 SI/SM sections use navigation links with a visible current page", () => {
  assert.match(ui, /<nav aria-label="SI\/SM 화면"/);
  assert.match(ui, /aria-current=\{t === x.key \? "page" : undefined\}/);
  assert.match(ui, /border-b-2/);
});

test("ORB-348 first-use guide orders policy, customer, project connection and request", () => {
  assert.match(ui, /function SetupGuide/);
  assert.match(ui, /SLA 정책 추가[\s\S]*고객사 추가[\s\S]*프로젝트 연결[\s\S]*요청 받기/);
  assert.match(ui, /<ol/);
  assert.match(ui, /policies.length === 0/);
  assert.match(ui, /먼저 SLA 정책을 추가해 주세요/);
});

test("ORB-348 request status filter shows selected value and uses standard business terms", () => {
  assert.match(ui, /aria-label="상태 필터"/);
  assert.match(ui, /aria-pressed=\{!all\}/);
  assert.match(ui, /aria-pressed=\{all\}/);
  for (const old of ["끝난 것도", "열린 것만", "계약 끝난 날", "고객사 더하기", "정책 더하기", "프로젝트 잇기", "공수 적기", "이어져 있어요", "고객사 없음 - 끊기"]) {
    assert.ok(!ui.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n").includes(old), old);
  }
});
