import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-402 승인 카드의 프로젝트 링크는 최소 24px이고 말줄임 칩은 전체 값을 제공한다", () => {
  const s = read("pages/approvals.tsx");
  assert.match(s, /title=\{project.name\} className="[^"]*min-h-6[^"]*min-w-6/);
  for (const value of ["a.id", "a.cardId", "a.viewHash"]) {
    assert.ok(s.includes(`title={${value}}><IdChip id={${value}}`));
  }
  assert.match(s, /max-w-\[72ch\] space-y-4 text-sm/);
});

test("ORB-402 프로젝트 결정의 부제가 항상 제목 아래에 있고 두 줄에 56px을 쓴다", () => {
  const s = read("pages/projects.tsx");
  assert.match(s, /기다리는 결정" count=\{decisions.length\} className="[^"]*min-h-14[^"]*py-2[^"]*flex-col/);
});

test("ORB-402 소스를 못 찾은 명령 템플릿 화면에는 제목과 돌아갈 링크가 있다", () => {
  const s = read("pages/observe-template.tsx");
  assert.match(s, /<PageHeader title="명령 템플릿"[^\n]+\s+<StatusStrip tone="warn" label="확인 못 함"/);
  assert.match(s, /href="#\/observe">모니터링으로 돌아가기/);
});
