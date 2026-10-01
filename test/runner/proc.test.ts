// 셸 명령 실행(proc.ts) — 제한 시간이 지나면 파이프를 쥔 자식이 남아 있어도 반드시 돌려준다.
import assert from "node:assert/strict";
import test from "node:test";
import { KILL_GRACE_MS, runCommand } from "../../src/runner/proc.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { FAKE_AGENT } from "./helpers.ts";

// 남은 자식이 작업 폴더를 8초 쥐고 있으므로 지워질 임시 폴더가 아니라 현재 폴더에서 돌린다.
const run = (mode: string, timeoutSec: number) => runCommand(`node "${FAKE_AGENT}" ${mode}`, process.cwd(), childEnv(process.env), timeoutSec, 1_000_000);

test("제한 시간 + 유예가 지나면 파이프를 쥔 자식이 남아 있어도 timedOut 으로 돌려준다(그때까지의 출력은 남긴다)", async () => {
  const started = Date.now();
  const r = await run("orphan", 1);
  const took = Date.now() - started;
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, "unknown");
  assert.match(r.stdout, /findings/);
  // 자식은 8초를 산다 — 유예가 없으면 8초 가까이 돌아오지 않는다.
  assert.ok(took < 1000 + KILL_GRACE_MS + 3000, `돌아오는 데 ${took}ms 걸렸다`);
});

test("대조: 평범한 명령은 기다림 없이 끝나고 timedOut 이 아니다", async () => {
  const started = Date.now();
  const r = await run("clean", 30);
  assert.equal(r.timedOut, false);
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /findings/);
  assert.ok(Date.now() - started < 10_000);
});
