// ORB-241 - codex 카드의 'Windows 샌드박스' 칸은 Orbit 이 Windows 에서 돌 때만 보인다(서버가 platform 을 준다). 선택지는 쉬운 말,
// 이미 '격리 약함'으로 저장된 두뇌는 어느 OS 에서든 경고 표지가 보인다(숨겨서 모르게 하지 않는다).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { addPerson } from "../../src/org/projects.ts";
import { WINDOWS_SANDBOX_HINT, WINDOWS_SANDBOX_OPTIONS, showWindowsSandbox } from "../../ui/src/lib/brains.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("ORB-241 the brains list tells which OS Orbit runs on", async () => {
  const app = memApp();
  const ws = await serve(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const o = client(ws, await login(app, ws, owner.id));
  const r = await o.get("/api/brains");
  assert.equal(r.status, 200);
  assert.equal((r.json as { platform: string }).platform, process.platform);
});

test("ORB-241 the sandbox field shows only on Windows; mac, linux and unknown hide it", () => {
  assert.equal(showWindowsSandbox("win32"), true);
  for (const p of ["darwin", "linux", "freebsd", undefined, ""]) assert.equal(showWindowsSandbox(p), false, String(p));
});

test("ORB-241 choices are plain Korean and say what changes; the weak-isolation chip does not depend on the OS", () => {
  assert.deepEqual(WINDOWS_SANDBOX_OPTIONS.map(([v]) => v), ["user", "unelevated"], "저장 값은 그대로");
  for (const [, label] of WINDOWS_SANDBOX_OPTIONS) {
    assert.doesNotMatch(label, /unelevated/i, "영어 원문이 보인다");
    assert.match(label, /[가-힣]/);
  }
  assert.match(WINDOWS_SANDBOX_OPTIONS[1]![1], /격리 약함/);
  assert.match(WINDOWS_SANDBOX_HINT, /Windows/);
  assert.match(WINDOWS_SANDBOX_HINT, /격리 실행 환경으로 치지 않아요/);
  const src = readFileSync(new URL("../../ui/src/pages/brains.tsx", import.meta.url), "utf8");
  assert.match(src, /\{b\.kind === "codex" && showWindowsSandbox\(platform\) && \(/, "고르기 칸이 OS 와 상관없이 보인다");
  assert.match(src, /\{WINDOWS_SANDBOX_OPTIONS\.map\(\(\[v, label\]\) => <NativeSelectOption key=\{v\} value=\{v\}>\{label\}<\/NativeSelectOption>\)\}/); // ORB-525 공용 고르기 상자
  assert.doesNotMatch(src, /<(?:option|NativeSelectOption) value="unelevated">unelevated<\/(?:option|NativeSelectOption)>/);
  // 표지는 platform 조건 없이 저장 값만 본다.
  assert.match(src, /\{b\.kind === "codex" && b\.windowsSandbox === "unelevated" && <Tone tone="warn">/);
  assert.match(src, /platform=\{q\.data\?\.platform\}/);
});
