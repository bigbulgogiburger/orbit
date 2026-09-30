// 핵심 계약 파일에는 호스트 이름이 없고, adapter.ts 에만 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HOST_WORDS = /pull.?request|check.?run|reaction|merge.?request|\bPR\b|\bMR\b/gi;
const read = (name: string) => readFileSync(new URL(`../../src/contract/${name}`, import.meta.url), "utf8");

test("핵심 계약 파일(types·validate·freshness·judge)에 호스트 단어가 0건", () => {
  for (const name of ["types.ts", "validate.ts", "freshness.ts", "judge.ts"]) {
    assert.deepEqual(read(name).match(HOST_WORDS) ?? [], [], name);
  }
});

test("adapter.ts 에는 호스트 단어가 있다", () => {
  assert.ok((read("adapter.ts").match(HOST_WORDS) ?? []).length > 0);
});
