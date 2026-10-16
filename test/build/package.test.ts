// 배포 묶음(npm pack) 모양 — package.json files 가 가리키는 원본이 저장소에 있다(ORB-48: README.md 가 빠져 있었다).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { files: string[]; dependencies?: Record<string, string> };

test("package.json files 의 항목이 저장소에 있다 — dist/ 는 prepack(빌드)이 만든다", () => {
  const missing = pkg.files.filter((f) => f !== "dist/" && !existsSync(new URL(`../../${f}`, import.meta.url)));
  assert.deepEqual(missing, []);
  assert.ok(pkg.files.includes("README.md"), "묶음에 README.md 가 들어가야 한다");
});

test("런타임 의존성은 0 이다", () => {
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
});
