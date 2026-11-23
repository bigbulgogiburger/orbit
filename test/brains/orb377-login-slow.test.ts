import assert from "node:assert/strict";
import { after, test } from "node:test";
import { lastProbeOf, probeBrain, probeTicket, recordProbe, saveBrain } from "../../src/brains/index.ts";
import { LOGIN_LIMITS, loginStatus } from "../../src/brains/login.ts";
import type { BrainProbe } from "../../src/brains/types.ts";
import { cleanupDirs } from "./helpers.ts";
import { modelFixture, productionApp } from "./orb195-helpers.ts";

after(cleanupDirs);

const statusCalls = (cli: ReturnType<typeof modelFixture>): number => cli.traces().filter((t) => t.args.includes("status")).length;
/** 가짜 CLI 가 n 번째 로그인 확인을 시작할 때까지 - 그 확인은 아직 답하지 않았다(지연 중). */
async function untilStatusCalls(cli: ReturnType<typeof modelFixture>, n: number): Promise<void> {
  for (const end = Date.now() + 30_000; statusCalls(cli) < n; await new Promise((r) => setTimeout(r, 50))) {
    if (Date.now() > end) throw new Error(`로그인 확인 ${n} 번째가 30초 안에 시작하지 않았다`);
  }
}

// #377: 바쁜 PC 에서 로그인 확인 명령이 3초를 넘겨(실측 1.9~5.5초) 로그인된 CLI 가 '확인하지 못했어요'로 보였다.
test("ORB-377 slow login check: a logged-in CLI that answers after 3 seconds is still logged in", async () => {
  assert.equal(LOGIN_LIMITS.timeoutSec, 10, "기본 상한은 10초(실측 최대 5.5초의 두 배 가까이)");
  for (const kind of ["claude-code", "codex"] as const) {
    const cli = modelFixture(kind, "slow");
    const app = productionApp();
    try {
      const p = saveBrain(app, { name: "subscription", kind, cli: cli.cli, auth: { mode: "cli-login" } }, "test");
      const r = await probeBrain(app, p, true);
      assert.equal(r.login?.status, "logged-in", `${kind}: 3초 넘게 걸린 로그인 확인을 모름으로 보았다`);
      assert.equal(r.status, "pass");
      assert.equal((await loginStatus(p, app.env)).status, "logged-in", `${kind}: 모델 찾기 쪽 확인도 같은 상한을 써야 한다`);
    } finally { app.db.close(); }
  }
});

test("ORB-377 slow login check: past the limit it stays unknown (warn, never pass), runs once, and says why with the next step", async () => {
  const before = LOGIN_LIMITS.timeoutSec;
  LOGIN_LIMITS.timeoutSec = 1;
  const cli = modelFixture("claude-code", "slow");
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    const r = await probeBrain(app, p, true);
    assert.equal(r.login?.status, "unknown");
    assert.equal(r.login?.authMethod, null);
    assert.equal(r.status, "warn", "늦은 답을 통과로 보았다");
    // 1 이하: 바쁜 Windows 에서는 CLI 가 흔적을 남기기 전에 상한이 끝날 수 있다 - 다시 돌리면 2 가 된다.
    assert.ok(statusCalls(cli) <= 1, "시간 초과 뒤 같은 확인을 다시 돌렸다(한 번만)");
    const check = r.checks.find((c) => c.code === "CLI_LOGIN");
    assert.equal(check?.level, "warn");
    assert.match(check?.message ?? "", /로그인 확인이 1초 안에 끝나지 않아 로그인 상태를 확인하지 못했어요/);
    assert.match(check?.message ?? "", /잠시 뒤 다시 확인해 주세요/);
  } finally {
    LOGIN_LIMITS.timeoutSec = before;
    app.db.close();
  }
});

test("ORB-377 a broken answer (not slow) keeps the plain unknown text", async () => {
  const cli = modelFixture("claude-code", "bad");
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    const r = await probeBrain(app, p, true);
    assert.equal(r.login?.status, "unknown");
    assert.equal(r.checks.find((c) => c.code === "CLI_LOGIN")?.message, "CLI 로그인 상태를 확인하지 못했어요");
  } finally { app.db.close(); }
});

// RVL BLOCKER: 설치 검사만 끝난 '통과'가 로그인 확인을 기다리는 동안 기억에 들어가, 같은 모델의 다른 호출(위임·실행)이 그것을 읽었다.
test("ORB-377 while a login check is still running, another caller never reads the install-only pass", async () => {
  const cli = modelFixture("claude-code");
  cli.setLogin("out", 5000);
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    let firstDone = false;
    const first = probeBrain(app, p, true).finally(() => { firstDone = true; });
    await untilStatusCalls(cli, 1); // 설치 검사는 끝났고 로그인 확인은 아직 답하지 않았다
    assert.equal(firstDone, false, "시험 전제: 첫 확인이 로그인 답을 기다리는 동안 다른 호출이 들어와야 한다");
    const meanwhile = await probeBrain(app, p);
    assert.notEqual(meanwhile.status, "pass", "로그인을 확인하지 않은 '통과'를 다른 호출이 읽었다");
    assert.equal(meanwhile.login?.status, "logged-out");
    assert.equal((await first).status, "fail");
  } finally { app.db.close(); }
});

// RVL MAJOR: 같은 모델의 확인이 겹치면 먼저 시작해 늦게 끝난 확인이 더 새 결과를 덮었다.
test("ORB-377 overlapping checks: the later-started check wins, even when the earlier one finishes last", async () => {
  const cli = modelFixture("claude-code");
  cli.setLogin("out", 8000);
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    let earlyDone = false;
    const early = probeBrain(app, p, true).finally(() => { earlyDone = true; });
    await untilStatusCalls(cli, 1);
    cli.setLogin("in", 0); // 그 사이 터미널에서 로그인했다
    const late = await probeBrain(app, p, true);
    assert.equal(late.status, "pass");
    assert.equal(earlyDone, false, "시험 전제: 먼저 시작한 확인이 나중 확인보다 늦게 끝나야 한다");
    assert.equal((await early).status, "fail", "먼저 시작한 확인은 시작할 때의 답(로그인 안 됨)");
    const calls = statusCalls(cli);
    const cached = await probeBrain(app, p);
    assert.equal(cached.login?.status, "logged-in", "먼저 시작해 늦게 끝난 확인이 기억을 덮었다");
    assert.equal(statusCalls(cli), calls, "10분 안의 일반 조회는 기억한 결과를 써야 한다(로그인 확인을 다시 띄웠다)");
  } finally { app.db.close(); }
});

// RVO MAJOR: 시각으로 앞뒤를 가리면 PC 시계를 뒤로 고친 뒤 먼저 시작한 확인의 옛 답이 기억을 덮고, 시계가 따라오면 다시 유효해졌다.
test("ORB-377 overlapping checks: the later-started check still wins after the clock is moved back", async () => {
  const cli = modelFixture("claude-code");
  cli.setLogin("out", 8000);
  let clock = Date.parse("2026-11-23T14:05:00Z");
  const app = productionApp({ now: () => new Date(clock) });
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    let earlyDone = false;
    const early = probeBrain(app, p, true).finally(() => { earlyDone = true; }); // 14:05 시작 - 로그인 안 됨
    await untilStatusCalls(cli, 1);
    clock = Date.parse("2026-11-23T14:00:00Z"); // PC 시각을 뒤로 고쳤다
    cli.setLogin("in", 0); // 그 사이 터미널에서 로그인했다
    assert.equal((await probeBrain(app, p, true)).status, "pass");
    assert.equal(earlyDone, false, "시험 전제: 먼저 시작한 확인이 나중 확인보다 늦게 끝나야 한다");
    assert.equal((await early).status, "fail");
    clock = Date.parse("2026-11-23T14:05:01Z"); // 시계가 먼저 시작한 확인의 시각을 지났다
    const calls = statusCalls(cli);
    const cached = await probeBrain(app, p);
    assert.equal(cached.login?.status, "logged-in", "시계를 뒤로 고친 뒤 먼저 시작한 확인의 옛 답이 되살아났다");
    assert.equal(statusCalls(cli), calls, "10분 안의 일반 조회는 기억한 결과를 써야 한다");
  } finally { app.db.close(); }
});

test("ORB-377 overlapping checks: the remembered last check (screen) keeps the later-started result", () => {
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: "claude", auth: { mode: "cli-login" } }, "test");
    const earlyTicket = probeTicket(app, p.name);
    const lateTicket = probeTicket(app, p.name);
    const at = app.now().toISOString();
    const pass: BrainProbe = { status: "pass", checks: [], version: "1", at, login: { status: "logged-in", authMethod: "claude.ai" } };
    const warn: BrainProbe = { status: "warn", checks: [], version: "1", at, login: { status: "unknown", authMethod: null } };
    assert.equal(recordProbe(app, p, pass, lateTicket), true);
    assert.equal(recordProbe(app, p, warn, earlyTicket), false, "먼저 시작한 확인이 늦게 끝나 더 새 결과를 덮었다");
    assert.equal(lastProbeOf(app, p, undefined)?.status, "pass");
  } finally { app.db.close(); }
});
