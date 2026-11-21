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
  const page = ui("pages/runs.tsx");
  assert.match(page, /worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요/);
  assert.match(page, /r\.kind === "delegate" && typeof r\.summary === "string" && \(r\.summary === WORKTREE_NOTE \|\| r\.summary\.endsWith\(WORKTREE_SUFFIX\)\)/);
  assert.match(page, /<Notice tone="warn">\{WORKTREE_NOTE\}<\/Notice>/);
});

test("ORB-389: the viewer empty budget points to an authorized action", () => {
  assert.match(ui("pages/budget.tsx"), /!canEdit \? "예산 한도가 필요하면 전체 owner 에게 설정을 부탁해 주세요\."/);
});
