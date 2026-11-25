// 시험 조각(ORB-196) - 게이트는 package.json 의 test:s1..test:s5 를 조각마다 따로 돈다. 조각 검사 스크립트가
// (가) 합집합 = test/**/*.test.ts 전체 (나) 겹침 0 을 보이고, 조각 하나가 빠지면 실패하는지 `npm test` 에서도 확인한다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPT = join(ROOT, "scripts", "check-test-shards.mjs");
const run = (args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8", windowsHide: true });

test("ORB-196-shards: 지금 조각들은 test/**/*.test.ts 전체를 겹침 없이 덮는다", () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /overlap=0 missing=0 outside=0/);
  assert.match(r.stdout, /^TEST_SHARDS_OK$/m);
});

test("ORB-196-shards: 조각에서 폴더 하나를 빼거나 두 조각에 겹치면 실패한다(시험이 조용히 빠지지 않게)", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const dir = mkdtempSync(join(tmpdir(), "orb196-shards-"));
  try {
    const drop = structuredClone(pkg);
    assert.ok(drop.scripts["test:s5"]?.includes(' "test/sism/**/*.test.ts"'), "시험 전제: s5 에 sism 패턴이 있다");
    drop.scripts["test:s5"] = drop.scripts["test:s5"]!.replace(' "test/sism/**/*.test.ts"', "");
    writeFileSync(join(dir, "drop.json"), JSON.stringify(drop));
    const r1 = run([join(dir, "drop.json"), ROOT]);
    assert.equal(r1.status, 1, r1.stdout + r1.stderr);
    assert.match(r1.stderr, /빠짐: test\/sism\//);

    const dup = structuredClone(pkg);
    dup.scripts["test:s5"] += ' "test/web/**/*.test.ts"';
    writeFileSync(join(dir, "dup.json"), JSON.stringify(dup));
    const r2 = run([join(dir, "dup.json"), ROOT]);
    assert.equal(r2.status, 1, r2.stdout + r2.stderr);
    assert.match(r2.stderr, /겹침: test\/web\//);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
