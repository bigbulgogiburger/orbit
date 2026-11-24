import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/run-test-shard.mjs", import.meta.url));
const FLAKY = "[흔들림] 다시 돌려 통과:";
const FAILURE = "첫 번째 실패 " + "가".repeat(220);

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "orb424 shard "));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const log = join(dir, "flaky.jsonl");
  mkdirSync(join(dir, "test"));

  return {
    dir,
    log,
    file(name: string, mode: "pass" | "once" | "fail" | "exit") {
      writeFileSync(join(dir, "test", `${name}.test.ts`), `
        import assert from "node:assert/strict";
        import { appendFileSync, existsSync } from "node:fs";
        import test from "node:test";
        enum Fixture { name = ${JSON.stringify(name)} }
        const marker = Fixture.name + ".runs";
        const first = !existsSync(marker);
        appendFileSync(marker, "run\\n");
        ${mode === "exit" ? "if (first) process.exit(1);" : ""}
        for (const suffix of ["first test", "second test"]) {
          test(Fixture.name + " " + suffix, () => {
            assert.ok(!(${mode === "once" ? "first" : mode === "fail"}), ${JSON.stringify(FAILURE)});
          });
        }
      `);
    },
    runs(name: string) {
      return readFileSync(join(dir, `${name}.runs`), "utf8").trim().split("\n").length;
    },
    run(options: { noRetry?: boolean; preload?: string; defaultLog?: boolean } = {}) {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      delete env.ORBIT_TEST_NO_RETRY;
      delete env.ORBIT_FLAKY_LOG;
      if (options.noRetry) env.ORBIT_TEST_NO_RETRY = "1";
      if (!options.defaultLog) env.ORBIT_FLAKY_LOG = log;
      env.npm_lifecycle_event = "test:s5";

      const flags = options.preload ? ["--require", options.preload] : [];
      const r = spawnSync(process.execPath, [...flags, SCRIPT, "test/**/*.test.ts"], {
        cwd: dir, env, encoding: "utf8", windowsHide: true,
      });
      assert.ifError(r.error);
      assert.equal(r.signal, null, r.stderr);
      return r;
    },
  };
}

test("ORB-424: 모두 통과하면 처음 실행만 하고 흔들림을 남기지 않는다", (t) => {
  const f = fixture(t);
  f.file("pass", "pass");
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok \d+ - pass first test$/m);
  assert.equal(f.runs("pass"), 1);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});

test("ORB-424: 첫 실패 파일만 한 번 더 실행하고 첫 시험 이름과 실패를 JSONL에 덧붙인다", (t) => {
  const f = fixture(t);
  f.file("flaky", "once");
  f.file("pass", "pass");
  writeFileSync(f.log, '{"previous":true}\n');
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^not ok \d+ - flaky first test$/m);
  assert.match(r.stdout, /^ok \d+ - flaky first test$/m);
  assert.equal(r.stdout.trimEnd().split("\n").at(-1), `${FLAKY} test/flaky.test.ts - flaky first test`);
  assert.equal(f.runs("flaky"), 2);
  assert.equal(f.runs("pass"), 1);
  const [previous, line, ...tail] = readFileSync(f.log, "utf8").trimEnd().split("\n");
  assert.equal(previous, '{"previous":true}');
  assert.ok(line);
  assert.deepEqual(tail, []);
  const row = JSON.parse(line);
  assert.equal(new Date(row.at).toISOString(), row.at);
  assert.equal(row.shard, "test:s5");
  assert.equal(row.file, "test/flaky.test.ts");
  assert.equal(row.test, "flaky first test");
  assert.equal(row.error, FAILURE.slice(0, 200));
});

test("ORB-424: 실패 파일이 정확히 세 개면 각각 한 번 실행하고 기본 경로에 세 줄 남긴다", (t) => {
  const f = fixture(t);
  for (const file of ["one", "two", "three"]) f.file(file, "once");
  const r = f.run({ defaultLog: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.split(FLAKY).length - 1, 3);
  const rows = readFileSync(join(f.dir, ".claude", "runtime", "flaky-tests.jsonl"), "utf8")
    .trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.file).sort(), ["test/one.test.ts", "test/three.test.ts", "test/two.test.ts"]);
  for (const file of ["one", "two", "three"]) assert.equal(f.runs(file), 2);
});

test("ORB-424: 재실행에도 실패하면 한 번으로 끝나고 흔들림을 남기지 않는다", (t) => {
  const f = fixture(t);
  f.file("always", "fail");
  f.file("flaky", "once");
  const r = f.run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(f.runs("always"), 2);
  assert.equal(f.runs("flaky"), 2);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});

test("ORB-424: 실패 파일이 네 개면 어느 파일도 다시 실행하지 않는다", (t) => {
  const f = fixture(t);
  const files = ["one", "two", "three", "four"];
  for (const file of files) f.file(file, "once");
  const r = f.run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const file of files) assert.equal(f.runs(file), 1);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});

test("ORB-424: ORBIT_TEST_NO_RETRY=1이면 실패 파일을 다시 실행하지 않는다", (t) => {
  const f = fixture(t);
  f.file("flaky", "once");
  const r = f.run({ noRetry: true });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(f.runs("flaky"), 1);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});

test("ORB-424: reporter 결과를 읽지 못하면 실패 파일을 다시 실행하지 않는다", (t) => {
  const f = fixture(t);
  f.file("flaky", "once");
  const preload = join(f.dir, "unreadable-report.cjs");
  writeFileSync(preload, `
    const fs = require("node:fs");
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (typeof file === "string" && require("node:path").basename(file) === "failures.json") {
        throw Object.assign(new Error("report unavailable"), { code: "ENOENT" });
      }
      return read.call(this, file, ...args);
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const r = f.run({ preload });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^not ok \d+ - flaky first test$/m);
  assert.equal(f.runs("flaky"), 1);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});

test("ORB-424: 완료 보고 없이 종료한 파일이 있으면 알려진 실패도 다시 실행하지 않는다", (t) => {
  const f = fixture(t);
  f.file("abrupt", "exit");
  f.file("flaky", "once");
  const r = f.run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(f.runs("abrupt"), 1);
  assert.equal(f.runs("flaky"), 1);
  assert.ok(!r.stdout.includes(FLAKY));
  assert.ok(!existsSync(f.log));
});
