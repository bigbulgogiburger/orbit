// ORB-89: 선택값·argv·감사·진단·증명 지문·실행 기록을 같은 계약으로 확인한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { codexArgs, codexSandboxFailure, codexAdapter } from "../../src/brains/codex.ts";
import { getBrain, parseProfile, saveBrain } from "../../src/brains/index.ts";
import { fingerprintOf, readOnlyStatus, readOnlyVerified } from "../../src/brains/readonly-probe.ts";
import { listAudit } from "../../src/core/audit.ts";
import { doctorReport, doctorText } from "../../src/cli/doctor.ts";
import { cleanupDirs, fakeCli, memApp, profile, readSeen, tmpDir } from "./helpers.ts";
import { withoutPath } from "../helpers/env.ts";

after(cleanupDirs);
const input = (extra: Record<string, unknown> = {}) => ({ name: "win-codex", kind: "codex", ...extra });

test("ORB89: 기본·이전 저장 프로필은 그대로 읽고 argv 는 한 글자도 바뀌지 않는다", () => {
  const app = memApp();
  const old = saveBrain(app, input(), "test");
  assert.equal(getBrain(app, old.name).windowsSandbox, undefined);
  for (const permission of ["read-only", "workspace-write"] as const) {
    for (const model of [null, "gpt-6.1-sol"]) {
      const expected = ["exec", "--json", "--skip-git-repo-check", "-s", permission, ...(model ? ["-m", model] : []), "-"];
      assert.deepEqual(codexArgs({ model, permission }), expected);
      assert.deepEqual(codexArgs({ model, permission, windowsSandbox: "user" }), expected);
      assert.deepEqual(codexArgs({ model, permission, windowsSandbox: "unelevated" }), ["-c", "windows.sandbox=unelevated", ...expected]);
    }
  }
  app.db.close();
});

test("ORB89: 리터럴 두 값만 받고 다른 두뇌에는 user 도 거절한다", () => {
  for (const windowsSandbox of ["user", "unelevated"]) assert.equal(parseProfile(input({ windowsSandbox })).windowsSandbox, windowsSandbox);
  for (const windowsSandbox of [null, "", "elevated", "danger-full-access", "unelevated -s danger-full-access", true, 0, [], {}]) {
    assert.throws(() => parseProfile(input({ windowsSandbox })), /Windows 샌드박스/);
  }
  for (const kind of ["claude-code", "hermes", "orbit", "fake"]) {
    for (const windowsSandbox of ["user", "unelevated"]) assert.throws(() => parseProfile(input({ kind, windowsSandbox })), /codex/);
  }
});

test("ORB89: 저장·목록에 선택값을 남기고 감사에는 이전 값과 새 값을 남긴다", () => {
  const app = memApp();
  saveBrain(app, input(), "owner");
  saveBrain(app, input({ windowsSandbox: "unelevated" }), "owner");
  assert.equal(getBrain(app, "win-codex").windowsSandbox, "unelevated");
  const rows = listAudit(app, { limit: 10 }).filter((x) => x.action === "brain.save");
  assert.deepEqual((rows[0]?.detail as Record<string, unknown>).windowsSandbox, { before: "user", after: "unelevated" });
  saveBrain(app, input({ windowsSandbox: "user" }), "owner");
  assert.deepEqual((listAudit(app, { limit: 1 })[0]?.detail as Record<string, unknown>).windowsSandbox, { before: "unelevated", after: "user" });
  app.db.close();
});

test("ORB89: doctor 에 격리 약함을 글자로 보이고 기본 프로필에는 붙이지 않는다", async () => {
  const app = memApp(withoutPath({}));
  app.home = tmpDir();
  saveBrain(app, input({ windowsSandbox: "unelevated" }), "test");
  const report = await doctorReport(app, app.home, app.env);
  assert.match(doctorText(report), /격리 약함\(관리자 설정 없는 codex Windows 샌드박스\)/);
  assert.equal(report.items.find((x) => x.name === "codex")?.detail.includes("격리 약함"), false);
  app.db.close();
});

test("ORB89: Windows 선택 변경은 읽기 전용 증명을 주지 않으며 기존 proved 지문을 낡게 한다", async () => {
  const app = memApp();
  const p = saveBrain(app, input({ cli: fakeCli(tmpDir(), "codex", "readonly-blocked") }), "test");
  const before = fingerprintOf(app, p);
  assert.equal(fingerprintOf(app, { ...p, windowsSandbox: "user" }), before);
  assert.equal(readOnlyVerified(app, p.name), false);
  // 이미 확인된 기록의 지문만 재사용한다. 실행 증명 자체를 이 테스트가 주장하지 않는다.
  await readOnlyStatus(app, p.name);
  app.db.prepare("INSERT INTO brain_readonly_probes(profile,fingerprint,verdict,ok,reasons,at) VALUES (?,?, 'proved',1,'[]',?)").run(p.name, before, app.now().toISOString());
  assert.equal(readOnlyVerified(app, p.name), true);
  saveBrain(app, input({ cli: p.cli, windowsSandbox: "unelevated" }), "test");
  assert.notEqual(fingerprintOf(app, getBrain(app, p.name)), before);
  assert.equal(readOnlyVerified(app, p.name), false);
  assert.equal((await readOnlyStatus(app, p.name))?.current, false);
  saveBrain(app, input({ cli: p.cli, windowsSandbox: "user" }), "test");
  assert.equal(readOnlyVerified(app, p.name), true, "원래 지문과 맞는 기존 증명만 다시 쓴다");
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM brain_readonly_probes").get()?.n, 1, "선택 변경이 새 증명을 만들었다");
  saveBrain(app, { ...input({ windowsSandbox: "unelevated" }), name: "new-codex" }, "test");
  assert.equal(readOnlyVerified(app, "new-codex"), false, "선택만으로 증명이 생겼다");
  app.db.close();
});

test("ORB89: 실제 어댑터 argv 에 선택한 상수 한 쌍만 붙이고 기존 금지 플래그는 없다", async () => {
  const cwd = tmpDir();
  const p = profile({ kind: "codex", cli: fakeCli(cwd, "codex"), windowsSandbox: "unelevated" });
  await codexAdapter.run(p, { prompt: "clean", cwd }, process.env);
  const args = readSeen(cwd).argv;
  assert.equal(args.filter((x) => x === "windows.sandbox=unelevated").length, 1);
  assert.equal(args[args.indexOf("windows.sandbox=unelevated") - 1], "-c");
  assert.equal(args.some((x) => /dangerously|danger-full-access|yolo|full-auto|approve-for-me/.test(x)), false);
  assert.equal(args[args.indexOf("-s") + 1], "read-only");
});

test("ORB89: #88 두 실패 갈래가 Orbit 의 선택 칸과 격리 약함을 안내한다", () => {
  for (const aggregated_output of ["Failed to create unified exec process: helper_unknown_error: setup refresh had errors", "Failed to create unified exec process: CreateProcessWithLogonW failed: 1385"]) {
    const message = codexSandboxFailure({ type: "command_execution", status: "failed", exit_code: -1, aggregated_output }, (s) => s);
    assert.match(message ?? "", /Orbit 두뇌 설정.*Windows 샌드박스.*unelevated.*격리 약함/);
  }
});

test("ORB89: 화면에 선택 칸과 목록·run 격리 약함 표시가 있다", () => {
  const brains = readFileSync(new URL("../../ui/src/pages/brains.tsx", import.meta.url), "utf8");
  const runs = readFileSync(new URL("../../ui/src/pages/runs.tsx", import.meta.url), "utf8");
  assert.match(brains, /Windows 샌드박스/);
  assert.match(brains, /unelevated/);
  assert.match(brains, /격리 약함/);
  assert.match(runs, /brainIsolationWarning/);
});
