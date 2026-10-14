// runBrain — 어댑터가 없으면 unavailable, 어댑터가 던지면 crash(둘 다 HOLD). 환경은 app.env 를 넘긴다.
// 이 파일은 hermes·orbit 종류에 시험 어댑터를 등록한다(프로세스마다 따로라 다른 테스트 파일에 번지지 않는다). 순서가 중요하다.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { type BrainKind, getBrain, mustHold, probeBrain, registerAdapter, runBrain } from "../../src/brains/index.ts";
import { cleanupDirs, memApp, tmpDir } from "./helpers.ts";

after(cleanupDirs);

test("어댑터가 없는 종류는 unavailable 이고 HOLD 다", async () => {
  const app = memApp();
  // 다섯 종류 모두 어댑터가 생겼다(hermes·orbit 은 ORB-33) — 어댑터 없는 길은 등록되지 않은 종류로 본다.
  const ghost = { ...getBrain(app, "fake"), name: "ghost", kind: "ghost" as unknown as BrainKind };
  const r = await runBrain(app, ghost, { prompt: "할 일", cwd: tmpDir() });
  assert.equal(r.outcome, "unavailable");
  assert.equal(mustHold(r), true);
  assert.match(r.error ?? "", /ghost/);
  assert.equal(r.usage, null);
  assert.equal(r.cost.usd, null);
});

test("건강검진을 못 넘는 hermes(실행 파일 없음)·내장 orbit(모델 이름 없음)은 돌지 않고 unavailable(HOLD)", async () => {
  const app = memApp();
  // 검진 결과는 프로필별로 10분 기억되므로, 뒤 시험이 쓰는 내장 hermes·orbit 이름은 여기서 검진하지 않는다(이름을 바꿔 쓴다).
  for (const p of [{ ...getBrain(app, "hermes"), name: "h-missing", cli: "orbit-no-such-hermes-zz9" }, { ...getBrain(app, "orbit"), name: "o-nomodel" }]) {
    const r = await runBrain(app, p, { prompt: "할 일", cwd: tmpDir() });
    assert.equal(r.outcome, "unavailable", p.name);
    assert.equal(mustHold(r), true, p.name);
    assert.match(r.error ?? "", /건강검진/, p.name);
    assert.equal(r.usage, null, p.name);
  }
});

test("내장 fake 두뇌는 등록돼 있어 실제로 돈다(작업공간에 파일을 쓴다)", async () => {
  const app = memApp();
  const cwd = tmpDir();
  const r = await runBrain(app, getBrain(app, "fake"), { prompt: "README 고치기", cwd });
  assert.equal(r.outcome, "completed");
  assert.equal(mustHold(r), false);
  assert.equal(existsSync(join(cwd, "ORBIT_FAKE.md")), true);
});

test("어댑터가 던지면 crash 로 바꾸고 멈췄는지 모른다(HOLD)", async () => {
  const app = memApp();
  registerAdapter({
    kind: "hermes",
    run: async () => {
      throw new Error("어댑터 폭발");
    },
    probe: () => ({ status: "pass", checks: [], version: null, at: "" }),
  });
  const r = await runBrain(app, getBrain(app, "hermes"), { prompt: "x", cwd: tmpDir() });
  assert.equal(r.outcome, "crash");
  assert.equal(r.providerStopped, "unknown");
  assert.equal(mustHold(r), true);
  assert.match(r.error ?? "", /어댑터 폭발/);
});

test("runBrain 은 process.env 가 아니라 app.env 를 어댑터에 준다", async () => {
  const seen: NodeJS.ProcessEnv[] = [];
  registerAdapter({
    kind: "orbit",
    run: async (_p, _t, env) => {
      seen.push(env);
      return { ...(await import("../../src/brains/types.ts")).emptyRun("failed", "시험"), providerStopped: true };
    },
    probe: () => ({ status: "pass", checks: [], version: null, at: "" }),
  });
  const env = { PATH: "/only/this", ORBIT_MARK: "app-env" };
  const app = memApp(env);
  const r = await runBrain(app, getBrain(app, "orbit"), { prompt: "x", cwd: tmpDir() });
  assert.equal(r.outcome, "failed");
  assert.equal(seen.length, 1);
  assert.equal(seen[0], env);
});

test("reject: 건강검진이 통과하지 않은 두뇌(실행 파일 없음)는 돌리지 않고 unavailable — 검진 결과는 10분만 믿는다", async () => {
  let t = Date.parse("2026-10-13T00:00:00.000Z");
  const app = memApp(process.env, () => new Date(t));
  const missing = { ...getBrain(app, "claude-code"), name: "gone", cli: join(tmpDir(), "no-such-claude.exe") };
  const r = await runBrain(app, missing, { prompt: "x", cwd: tmpDir() });
  assert.equal(r.outcome, "unavailable");
  assert.match(r.error ?? "", /건강검진/);
  assert.equal(mustHold(r), true);
  const first = await probeBrain(app, missing);
  t += 5 * 60 * 1000;
  assert.equal(await probeBrain(app, missing), first, "10분 안에는 같은 결과를 쓴다");
  t += 6 * 60 * 1000;
  assert.notEqual(await probeBrain(app, missing), first, "10분이 지나면 다시 검진한다");
});
