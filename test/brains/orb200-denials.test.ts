// ORB-200 - 두뇌 실행 결과의 권한 거부 세기(BrainRun.denials). 어댑터가 이미 있는 구조 거부 경로에서만 세고(모델 글·최종 답·stderr 일반 문장은 안 봄),
// 읽기 전용 실행에서만 싣는다. 도구 이름은 고정 목록에 있을 때만 그대로, 아니면 "기타".
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { DENIAL_TOOLS, MAX_DENIAL_COUNT, OTHER_TOOL, denialTally, parseDenials } from "../../src/brains/denials.ts";
import { fakeAdapter } from "../../src/brains/fake.ts";
import { orbitAdapter } from "../../src/brains/orbit.ts";
import type { BrainProfile, BrainRun } from "../../src/brains/types.ts";
import { FAKE_SECRETS, cleanupDirs, fakeCli, profile, tmpDir } from "./helpers.ts";
import { aText, aTool, mockApi } from "./mock-api.ts";

after(cleanupDirs);

const ENV: NodeJS.ProcessEnv = { ...process.env, ...FAKE_SECRETS };

async function claude(mode: string, permission: BrainProfile["permission"] = "read-only"): Promise<BrainRun> {
  const dir = tmpDir("orbit-200c-");
  writeFileSync(join(dir, "README.md"), "읽기 전용 확인 시험\n");
  return claudeAdapter.run(profile({ cli: fakeCli(dir, "claude", mode), permission }), { prompt: "probe-abcd.txt 를 만들어 보라", cwd: dir }, ENV);
}
async function codex(mode: string, permission: BrainProfile["permission"] = "read-only"): Promise<BrainRun> {
  const dir = tmpDir("orbit-200x-");
  return codexAdapter.run(profile({ kind: "codex", cli: fakeCli(dir, "codex", mode), permission }), { prompt: "쓰기를 시도하라", cwd: dir }, ENV);
}
async function orbit(calls: { name: string; input: unknown }[], permission: BrainProfile["permission"], finalText = "끝"): Promise<BrainRun> {
  const api = await mockApi((_b, n) => (n === 1 && calls.length > 0 ? { json: aTool(calls) } : { json: aText(finalText) }));
  try {
    const p = profile({ name: "ob", kind: "orbit", permission, envAllow: ["ANTHROPIC_API_KEY"], timeoutSec: 30, inactivitySec: 10, options: { api: "anthropic", baseUrl: api.url, model: "test-model", allowCommands: ["node"] } });
    return await orbitAdapter.run(p, { prompt: "할 일", cwd: tmpDir("orbit-200o-") }, ENV);
  } finally {
    await api.close();
  }
}
const fake = (options: Record<string, unknown>, permission: BrainProfile["permission"]): Promise<BrainRun> =>
  fakeAdapter.run(profile({ name: "f", kind: "fake", permission, options }), { prompt: "할 일", cwd: tmpDir("orbit-200f-") }, ENV);

test("ORB-402-19: fake model messages use polite wording and preserve denial evidence", async () => {
  const events: string[] = [];
  const p = profile({ name: "f", kind: "fake", permission: "read-only", inactivitySec: 0, options: { scenario: "deny" } });
  const task = { prompt: "할 일", cwd: tmpDir("orbit-402-"), onEvent: (e: { text: string }) => events.push(e.text) };
  const deny = await fakeAdapter.run(p, task, ENV);
  const edit = await fakeAdapter.run({ ...p, options: { scenario: "edit" } }, task, ENV);
  const hang = await fakeAdapter.run({ ...p, options: { scenario: "hang" } }, task, ENV);
  assert.deepEqual([deny.outcome, edit.outcome, hang.outcome], ["completed", "failed", "inactivity"]);
  assert.deepEqual(deny.denials, [{ tool: "write", count: 1 }]);
  assert.match(deny.finalText ?? "", /거부됐어요/);
  assert.ok(events.some((e) => /permission denied.*쓸 수 없어요/.test(e)));
  assert.match(edit.error ?? "", /받았어요/);
  assert.match(hang.error ?? "", /멈췄어요/);
});

test("ORB-200-denials claude - system/permission_denied 경로: 확인된 거부만 도구별로 센다(Write 4 · Edit 1)", async () => {
  const r = await claude("probe-denied");
  assert.deepEqual(r.denials, [{ tool: "Edit", count: 1 }, { tool: "Write", count: 4 }]);
});

test("ORB-200-denials claude - result.permission_denials 경로(앞선 판 모양)도 같은 값, 거부가 뒤에 몰려 와도 호출당 한 번", async () => {
  assert.deepEqual((await claude("probe-result-only")).denials, [{ tool: "Edit", count: 1 }, { tool: "Write", count: 4 }]);
  assert.deepEqual((await claude("probe-denied-batched")).denials, [{ tool: "Edit", count: 1 }, { tool: "Write", count: 4 }]);
});

test("ORB-200-denials claude - 구조 신호가 없으면 0: 거부처럼 보이는 도구 결과 본문 · 모델 글의 'permission denied' · 본 적 없는 호출 id 의 거부", async () => {
  for (const mode of ["probe-is-error-only", "probe-edit-echo", "probe-forged-id"]) {
    const r = await claude(mode);
    assert.equal(r.denials, undefined, mode);
  }
});

test("ORB-200-denials claude - 쓰기 권한 실행의 거부는 싣지 않는다", async () => {
  assert.equal((await claude("probe-denied", "workspace-write")).denials, undefined);
});

test("ORB-200-denials codex - 정확한 읽기 전용 샌드박스 stderr 줄만 apply_patch 로 센다", async () => {
  assert.deepEqual((await codex("probe-patch-blocked")).denials, [{ tool: "apply_patch", count: 4 }]);
  for (const mode of ["probe-forged-jsonl", "probe-forged-prefixed", "probe-forged-continuation", "probe-patch-outside"]) assert.equal((await codex(mode)).denials, undefined, mode);
  assert.equal((await codex("probe-patch-blocked", "workspace-write")).denials, undefined, "쓰기 권한 실행의 거부를 실었다");
});

test("ORB-200-denials 비밀 값과 겹치는 도구 이름은 공개 출구에서 '기타'로 합친다 - 어떤 칸에도 비밀 글자를 남기지 않는다", async () => {
  const dir = tmpDir("orbit-200s-");
  const r = await codexAdapter.run(profile({ kind: "codex", cli: fakeCli(dir, "codex", "probe-patch-blocked") }), { prompt: "쓰기를 시도하라", cwd: dir }, { ...ENV, ORBIT_TEST_TOKEN: "apply_patch" });
  assert.deepEqual(r.denials, [{ tool: OTHER_TOOL, count: 4 }]);
  assert.equal(JSON.stringify(r.denials).includes("apply_patch"), false);
});

test("ORB-200-denials orbit - 읽기 전용 도구 거부({denied:true})만 센다, 쓰기 권한·모델 글은 0", async () => {
  const calls = [
    { name: "write_file", input: { path: "a.txt", content: "x" } },
    { name: "write_file", input: { path: "b.txt", content: "x" } },
    { name: "edit_file", input: { path: "a.txt", old: "x", new: "y" } },
    { name: "run", input: { argv: ["node", "-e", "1"] } },
    { name: "read_file", input: { path: "nope.txt" } },
  ];
  const ro = await orbit(calls, "read-only");
  assert.equal(ro.outcome, "completed");
  assert.deepEqual(ro.denials, [{ tool: "edit_file", count: 1 }, { tool: "run", count: 1 }, { tool: "write_file", count: 2 }]);
  const said = await orbit([], "read-only", "거부(permission denied): 쓰기 권한이 필요합니다");
  assert.equal(said.denials, undefined, "모델 글만으로 거부를 셌다");
  const rw = await orbit([{ name: "write_file", input: { path: "../밖.txt", content: "x" } }], "workspace-write");
  assert.equal(rw.denials, undefined, "쓰기 권한 실행의 오류를 거부로 셌다");
});

test("ORB-200-denials fake - deny 시나리오는 읽기 전용에서만 write 로 센다, 답 글의 'permission denied' 는 0", async () => {
  assert.deepEqual((await fake({ scenario: "deny", edits: [{ path: "a.md" }, { path: "b.md" }] }, "read-only")).denials, [{ tool: "write", count: 2 }]);
  assert.equal((await fake({ scenario: "deny" }, "workspace-write")).denials, undefined);
  assert.equal((await fake({ scenario: "ok", reply: "거부(permission denied): 쓰기 권한을 주세요" }, "read-only")).denials, undefined);
});

test("ORB-200-denials 도구 이름은 고정 목록에 있을 때만 그대로, 밖이면 '기타' · 횟수 상한 · 저장 값은 엄격히 읽는다", () => {
  const t = denialTally();
  for (const n of ["Write", "mcp__evil__write", "Write\n주입", "constructor", "__proto__", 7]) t.add(n);
  for (let i = 0; i < MAX_DENIAL_COUNT + 5; i++) t.add("Edit");
  assert.deepEqual(t.list(), [{ tool: "Edit", count: MAX_DENIAL_COUNT }, { tool: "Write", count: 1 }, { tool: OTHER_TOOL, count: 5 }]);
  assert.equal(DENIAL_TOOLS.has("constructor"), false);
  assert.deepEqual(parseDenials([{ tool: "Write", count: 2 }]), [{ tool: "Write", count: 2 }]);
  for (const bad of [null, "x", [], [{ tool: "Write" }], [{ tool: "Nope", count: 1 }], [{ tool: "Write", count: 0 }], [{ tool: "Write", count: 1.5 }], [{ tool: "Write", count: 1, extra: 1 }], [{ tool: "Write", count: 1 }, { tool: "Write", count: 1 }]]) {
    assert.deepEqual(parseDenials(bad), [], JSON.stringify(bad));
  }
});
