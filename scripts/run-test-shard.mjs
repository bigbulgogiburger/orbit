import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const patterns = process.argv.slice(2);
const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));
const reporter = new URL("./test-shard-reporter.mjs", import.meta.url).href;

function readReport(path) {
  try {
    const report = JSON.parse(readFileSync(path, "utf8"));
    if (typeof report?.success === "boolean"
      && Array.isArray(report.passed)
      && Array.isArray(report.failures)
      && report.failures.every((row) => typeof row?.file === "string" && isAbsolute(row.file)
        && typeof row.test === "string" && typeof row.error === "string")
      && new Set(report.failures.map((row) => row.file)).size === report.failures.length) {
      return report;
    }
  } catch {
    // 파일이 없거나 덜 쓰였으면 실패 파일 목록을 확정할 수 없다.
  }
  return null;
}

function runShard() {
  if (patterns.length === 0) {
    console.error("사용법: node scripts/run-test-shard.mjs <시험 파일 패턴…>");
    return 1;
  }

  const temp = mkdtempSync(join(tmpdir(), "orbit-test-shard-"));
  const reportPath = join(temp, "failures.json");
  const standardReporter = process.stdout.isTTY ? "spec" : "tap";
  function run(concurrency, files) {
    rmSync(reportPath, { force: true });
    return spawnSync(process.execPath, [tsx, "--test", `--test-concurrency=${concurrency}`,
      `--test-reporter=${standardReporter}`, "--test-reporter-destination=stdout",
      `--test-reporter=${reporter}`, `--test-reporter-destination=${reportPath}`, "--", ...files],
    { stdio: "inherit", windowsHide: true });
  }

  try {
    const first = run(4, patterns);
    if (first.status === 0 && !first.error) return 0;
    if (first.status !== 1 || first.error || process.env.ORBIT_TEST_NO_RETRY === "1") return 1;

    const report = readReport(reportPath);
    if (!report || report.success || report.failures.length === 0 || report.failures.length > 3) return 1;

    let allPassed = true;
    for (const { file } of report.failures) {
      const retry = run(1, [file]);
      const completed = retry.status === 0 && !retry.error && readReport(reportPath);
      if (!completed?.success || !completed.passed.includes(file)) allPassed = false;
    }
    if (!allPassed) return 1;

    const at = new Date().toISOString();
    const shard = process.env.npm_lifecycle_event ?? patterns.join(" ");
    const rows = report.failures.map(({ file, test, error }) => ({
      at, shard, file: relative(process.cwd(), file).split(sep).join("/"), test, error,
    }));
    const log = process.env.ORBIT_FLAKY_LOG || ".claude/runtime/flaky-tests.jsonl";
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(log, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    for (const { file, test } of rows) {
      console.log(`[흔들림] 다시 돌려 통과: ${file} - ${test}`.replace(/[\r\n]/g, " "));
    }
    return 0;
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

try {
  process.exitCode = runShard();
} catch (error) {
  console.error(`[시험 조각] ${error.message}`);
  process.exitCode = 1;
}
