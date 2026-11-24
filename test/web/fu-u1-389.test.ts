import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-389: raw schedule and command values have descriptive titles", () => {
  const page = ui("pages/heartbeat.tsx");
  assert.match(page, /code=\{r\.schedule\} title="[^"]*일정[^"]*"/);
  assert.match(page, /code=\{r\.command\} title="[^"]*명령[^"]*"/);
});

test("ORB-389: failed clarification links depend on context and unsupported outcomes do not guess", () => {
  const page = ui("pages/runs.tsx");
  assert.match(page, /r\.status === "failed" && r\.outcome === "rejected"/);
  assert.match(page, /다른 모델 확인하기/);
  assert.match(page, /에이전트 대화 보기/);
  assert.match(page, /reasonCode \?\? line\.code \?\? admission/);
});

test("ORB-389: the common worktree warning retains the permission warning", () => {
  // ORB-432 F3: 고지는 실행 기록에서 빠지고 착수 카드 · 이슈 위임 칸 · 첫 세팅에 한 말씨로 - 그 말이 권한 경고를 그대로 담는다
  const runText = ui("lib/run-text.ts");
  assert.match(runText, /export const SANDBOX_TEXT = "작업 폴더\(worktree\)는 보안 샌드박스가 아니에요\. 모델은 내 계정 권한으로 돌아요\.";/);
  assert.match(ui("pages/work.tsx"), /\{SANDBOX_TEXT\}/);
  assert.match(ui("components/first-setup.tsx"), /\$\{SANDBOX_TEXT\}/);
  assert.match(ui("pages/runs.tsx"), /const line = runLine\(r, estop\?\.now\);/);
});

test("ORB-389: the viewer empty budget points to an authorized action", () => {
  assert.match(ui("pages/budget.tsx"), /!canEdit \? "예산 한도가 필요하면 전체 owner 에게 설정을 부탁해 주세요\."/);
});
