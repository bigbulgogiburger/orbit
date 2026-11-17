// orbit 자체 두뇌 — 모의 API(127.0.0.1, 포트 0)로 도구 루프·작업공간 울타리·run 허용 목록·반복 가드·maxTurns·오류 갈래·사용량·키 가리기·중단을 본다.
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { orbitAdapter, orbitConfig, priceOf } from "../../src/brains/orbit.ts";
import { type ToolContext, callTool, resolveInside } from "../../src/brains/orbit-tools.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { type BrainEvent, type BrainProfile, type BrainRun, mustHold } from "../../src/brains/types.ts";
import { FAKE_SECRETS, cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { listAudit } from "../../src/core/audit.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { type MockApi, type MockReply, aText, aTool, lastToolResults, mockApi, oText, oTool } from "./mock-api.ts";

after(cleanupDirs);
after(cleanup); // 평문 http 시험이 만든 메모리 앱(임시 home)

const KEY = FAKE_SECRETS.ANTHROPIC_API_KEY as string;
const OKEY = FAKE_SECRETS.OPENAI_API_KEY as string;
const ENV: NodeJS.ProcessEnv = { ...process.env, ...FAKE_SECRETS };

const op = (api: MockApi, o: Partial<BrainProfile> = {}, options: Record<string, unknown> = {}): BrainProfile =>
  profile({ name: "ob", kind: "orbit", permission: "workspace-write", envAllow: ["ANTHROPIC_API_KEY"], timeoutSec: 30, inactivitySec: 10, options: { api: "anthropic", baseUrl: api.url, model: "test-model", ...options }, ...o });

async function go(script: (body: Record<string, unknown>, n: number) => MockReply, o: Partial<BrainProfile> = {}, options: Record<string, unknown> = {}, cwd = tmpDir("orbit-ob-")) {
  const api = await mockApi(script);
  const ev: BrainEvent[] = [];
  try {
    const r = await orbitAdapter.run(op(api, o, options), { prompt: "할 일", cwd, onEvent: (e) => ev.push(e) }, ENV);
    return { r, api, ev, cwd };
  } finally {
    await api.close();
  }
}

const noKey = (r: BrainRun, ev: BrainEvent[] = []): void => {
  for (const k of [KEY, OKEY]) {
    assert.equal(r.log.includes(k), false, "로그에 키");
    assert.equal((r.error ?? "").includes(k), false, "오류에 키");
    assert.equal(r.finalText.includes(k), false, "최종 답에 키");
    assert.equal(ev.some((e) => e.text.includes(k)), false, "이벤트에 키");
  }
};

// ── 도구 루프 ───────────────────────────────────────
test("orbit(anthropic): 파일을 쓰고·읽고·고친 뒤 최종 답 → completed, 키는 헤더로만, 사용량은 합산", async () => {
  const { r, api, ev, cwd } = await go((_b, n) => {
    if (n === 1) return { json: aTool([{ name: "write_file", input: { path: "src/a.txt", content: "hi there" } }]) };
    if (n === 2) return { json: aTool([{ name: "read_file", input: { path: "src/a.txt" } }]) };
    if (n === 3) return { json: aTool([{ name: "edit_file", input: { path: "src/a.txt", old: "hi", new: "hello" } }]) };
    return { json: aText("다 했다", { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }) };
  });
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.equal(mustHold(r), false);
  assert.equal(r.finalText, "다 했다");
  assert.equal(readFileSync(join(cwd, "src", "a.txt"), "utf8"), "hello there");
  assert.equal(api.calls.length, 4);
  const c0 = api.calls[0];
  assert.ok(c0 !== undefined);
  assert.equal(c0.path, "/v1/messages");
  assert.equal(c0.headers["x-api-key"], KEY);
  assert.ok(typeof c0.headers["anthropic-version"] === "string");
  assert.equal(c0.body.model, "test-model");
  assert.deepEqual((c0.body.tools as { name: string }[]).map((t) => t.name), ["read_file", "list_dir", "grep", "write_file", "edit_file"], "허용 명령이 없으면 run 도구는 없다");
  const read = lastToolResults(api.calls[2]?.body ?? {});
  assert.equal(read[0]?.content, "hi there");
  assert.equal(read[0]?.is_error, false);
  assert.deepEqual(r.usage, { in: 37, out: 18, cacheRead: 2, cacheWrite: 1 });
  assert.equal(r.usageComplete, true);
  assert.deepEqual(r.cost, { usd: null, status: "unpriced" }, "단가가 없으면 unpriced");
  assert.equal(r.providerStopped, true);
  assert.equal(r.model, "mock-claude");
  assert.ok(ev.some((e) => e.kind === "tool" && e.text.startsWith("write_file src/a.txt")));
  noKey(r, ev);
});

test("orbit(openai 호환): Bearer 키·/v1/chat/completions·tool 메시지, prompt_tokens 에서 캐시분을 뺀다", async () => {
  const dir = tmpDir("orbit-ob-");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "x.md"), "결제 실패 원인\n다른 줄\n");
  const api = await mockApi((_b, n) => (n === 1 ? { json: oTool([{ name: "list_dir", input: {} }, { name: "grep", input: { pattern: "결제", path: "docs" } }]) } : { json: oText("찾았다") }));
  try {
    const p = op(api, { envAllow: ["OPENAI_API_KEY"] }, { api: "openai", baseUrl: `${api.url}/v1/` });
    const r = await orbitAdapter.run(p, { prompt: "찾아", cwd: dir }, ENV);
    assert.equal(r.outcome, "completed", r.error ?? "");
    assert.equal(api.calls[0]?.path, "/v1/chat/completions", "baseUrl 끝의 /v1 은 겹치지 않는다");
    assert.equal(api.calls[0]?.headers.authorization, `Bearer ${OKEY}`);
    const msgs = api.calls[1]?.body.messages as { role: string; tool_call_id?: string; content: string }[];
    const tools = msgs.filter((m) => m.role === "tool");
    assert.deepEqual(tools.map((m) => m.tool_call_id), ["call_0", "call_1"]);
    assert.match(tools[0]?.content ?? "", /docs\//);
    assert.match(tools[1]?.content ?? "", /x\.md:1: 결제 실패 원인/);
    assert.deepEqual(r.usage, { in: 40, out: 8, cacheRead: 20, cacheWrite: 0 });
    assert.equal(api.calls[0]?.body.max_tokens, 4096, "호환 서버에는 max_tokens");
    assert.equal("max_completion_tokens" in (api.calls[0]?.body ?? {}), false);
    noKey(r);
  } finally {
    await api.close();
  }
});

test("orbit 모델(openai): OpenAI 공식 주소는 max_completion_tokens 로 상한을 보낸다(추론 모델은 max_tokens 를 거절 - 2026-10-15 실측)", () => {
  const base = { model: "gpt-6-luna", envAllow: ["OPENAI_API_KEY"] };
  const off = orbitConfig({ ...base, options: { api: "openai" } });
  assert.ok(!("error" in off), JSON.stringify(off));
  assert.equal(off.tokenField, "max_completion_tokens");
  assert.equal(off.maxTokens, 16_384, "추론 토큰이 상한에 들어가므로 기본 상한을 넉넉히");
  const explicit = orbitConfig({ ...base, options: { api: "openai", baseUrl: "https://API.OpenAI.com/v1", maxTokens: 900 } });
  assert.ok(!("error" in explicit) && explicit.tokenField === "max_completion_tokens" && explicit.maxTokens === 900);
  for (const options of [{ api: "openai", baseUrl: "http://127.0.0.1:8000" }, { api: "openai", baseUrl: "https://api.openai.com.evil.test" }, { api: "anthropic" }]) {
    const c = orbitConfig({ model: "m", envAllow: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"], options });
    assert.ok(!("error" in c) && c.tokenField === "max_tokens" && c.maxTokens === 4096, JSON.stringify(options));
  }
});

test("orbit 모델(openai): 기본 reasoning_effort 로는 도구를 못 쓴다고 거절하면(param reasoning_effort) 그 턴을 none 으로 한 번만 다시 보낸다 - 적은 값은 바꾸지 않는다(2026-10-15 실측 gpt-6-luna)", async () => {
  const reject = { status: 400, json: { error: { message: "Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.", type: "invalid_request_error", param: "reasoning_effort", code: null } } } as MockReply;
  const oa: [Partial<BrainProfile>, Record<string, unknown>] = [{ envAllow: ["OPENAI_API_KEY"] }, { api: "openai" }];
  const ok = await go((b, n) => (n === 1 && !("reasoning_effort" in b) ? reject : { json: oText("끝") }), ...oa);
  assert.equal(ok.r.outcome, "completed", ok.r.error ?? "");
  assert.equal(ok.api.calls.length, 2);
  assert.equal("reasoning_effort" in (ok.api.calls[0]?.body ?? {}), false, "적지 않았으면 처음엔 보내지 않는다");
  assert.equal(ok.api.calls[1]?.body.reasoning_effort, "none");
  assert.ok(ok.ev.some((e) => e.kind === "other" && e.text.includes("reasoning_effort=none")));
  assert.equal(ok.r.usageComplete, true, "거절된 턴은 처리 안 된 것 - 다시 보낸 턴의 사용량으로 다 안다");

  // 다시 보낸 요청은 같은 턴이다 — maxTurns 1 이어도 끝난다.
  const one = await go((b, n) => (n === 1 && !("reasoning_effort" in b) ? reject : { json: oText("끝") }), oa[0], { api: "openai", maxTurns: 1 });
  assert.equal(one.r.outcome, "completed", `다시 보낸 요청을 새 턴으로 셌다: ${one.r.error ?? ""}`);
  // 공급자 쪽 오류(5xx)는 같은 칸을 짚어도 다시 보내지 않는다.
  const five = await go(() => ({ ...reject, status: 503 }), ...oa);
  assert.equal(five.api.calls.length, 1, "5xx 를 고칠 수 있는 거절로 보고 다시 보냈다");
  // 다시 보내도 거절하면 한 번만 — 끝없이 되풀이하지 않는다.
  const again = await go(() => reject, ...oa);
  assert.equal(again.r.outcome, "failed");
  assert.equal(again.api.calls.length, 2, "같은 거절을 두 번 넘게 다시 보냈다");
  // 다른 칸을 짚은 거절·사람이 적은 값은 다시 보내지 않는다.
  const other = await go(() => ({ status: 400, json: { error: { message: "bad", param: "messages" } } }), ...oa);
  assert.equal(other.api.calls.length, 1);
  const set = await go(() => reject, oa[0], { api: "openai", reasoningEffort: "high" });
  assert.equal(set.api.calls.length, 1, "사람이 적은 reasoningEffort 를 바꿔 다시 보냈다");
  assert.equal(set.api.calls[0]?.body.reasoning_effort, "high");
  assert.ok("error" in orbitConfig({ model: "m", envAllow: ["ANTHROPIC_API_KEY"], options: { reasoningEffort: "low" } }), "anthropic 에 reasoningEffort");
  assert.ok("error" in orbitConfig({ model: "m", envAllow: ["OPENAI_API_KEY"], options: { api: "openai", reasoningEffort: "max" } }), "모르는 값");
});

// ── 작업공간 울타리 ─────────────────────────────────
test("reject: 작업공간 탈출(../·절대 경로·.git·대소문자·대체 스트림·짧은 이름·링크)은 도구가 거절하고 밖에는 아무것도 생기지 않는다", async () => {
  const root = tmpDir("orbit-ob-root-");
  const cwd = join(root, "ws");
  const outside = join(root, "outside");
  mkdirSync(cwd);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "밖의 비밀");
  mkdirSync(join(cwd, ".git"));
  symlinkSync(outside, join(cwd, "link"), process.platform === "win32" ? "junction" : "dir");
  const bad = [
    { name: "write_file", input: { path: "../evil.txt", content: "x" } },
    { name: "write_file", input: { path: join(root, "abs.txt"), content: "x" } },
    { name: "write_file", input: { path: "a/../../evil2.txt", content: "x" } },
    { name: "write_file", input: { path: ".git/config", content: "x" } },
    { name: "write_file", input: { path: ".GIT/hooks/pre-commit", content: "x" } },
    { name: "write_file", input: { path: ".git./x", content: "x" } },
    { name: "write_file", input: { path: "GIT~1/x", content: "x" } },
    { name: "write_file", input: { path: "a.txt:stream", content: "x" } },
    { name: "write_file", input: { path: "link/planted.txt", content: "x" } },
    { name: "read_file", input: { path: "link/secret.txt" } },
    { name: "read_file", input: { path: "../outside/secret.txt" } },
    { name: "list_dir", input: { path: "link" } },
    { name: "list_dir", input: { path: ".." } },
    { name: "grep", input: { pattern: "비밀", path: "link" } },
    { name: "edit_file", input: { path: "link/secret.txt", old: "밖", new: "안" } },
  ];
  const { r, api } = await go((_b, n) => (n > 1 ? { json: aText("못 했다") } : { json: aTool(bad) }), {}, {}, cwd);
  assert.equal(r.outcome, "completed", r.error ?? "");
  const res = lastToolResults(api.calls[1]?.body ?? {});
  assert.equal(res.length, bad.length);
  for (const [i, x] of res.entries()) assert.equal(x.is_error, true, `${JSON.stringify(bad[i])} 가 거절되지 않았다: ${x.content}`);
  for (const f of ["evil.txt", "abs.txt", "evil2.txt"]) assert.equal(existsSync(join(root, f)), false, f);
  assert.equal(existsSync(join(outside, "planted.txt")), false);
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "밖의 비밀");
  // Windows 에서는 GIT~1 이 실제로 .git 을 가리킨다(8.3 짧은 이름) — .git 안이 비어 있어야 한다.
  assert.deepEqual(readdirSync(join(cwd, ".git")), [], ".git 안에 무언가 쓰였다");
  // 경로 해석기 자체도 같은 판정
  assert.equal(resolveInside(cwd, "ok/new.txt", "write"), join(cwd, "ok", "new.txt"));
  assert.equal(resolveInside(cwd, ".", "dir"), cwd);
  assert.equal(resolveInside(cwd, "", "file"), null);
});

test("run 허용 목록: 목록에 있는 명령만 셸 없이 돌고, 그 명령에는 모델 키를 넘기지 않는다", async () => {
  const script = "console.log('key=' + (process.env.ANTHROPIC_API_KEY ?? 'none'))";
  const { r, api } = await go(
    (_b, n) =>
      n === 1
        ? { json: aTool([{ name: "run", input: { argv: ["node", "-e", script] } }, { name: "run", input: { argv: ["git", "status"] } }, { name: "run", input: { argv: ["node; calc"] } }]) }
        : { json: aText("끝") },
    {},
    { allowCommands: ["node"] },
  );
  assert.equal(r.outcome, "completed", r.error ?? "");
  const res = lastToolResults(api.calls[1]?.body ?? {});
  assert.equal(res[0]?.is_error, false, res[0]?.content ?? "");
  assert.match(res[0]?.content ?? "", /종료 코드 0[\s\S]*key=none/);
  assert.equal(res[1]?.is_error, true);
  assert.match(res[1]?.content ?? "", /허용되지 않은 명령/);
  assert.equal(res[2]?.is_error, true);
  assert.ok((api.calls[0]?.body.tools as { name: string }[]).some((t) => t.name === "run"));
});

test("reject: 허용 명령이 없으면 run 은 없는 도구이고, 읽기 전용이면 쓰기·run 은 '거부(permission denied)' - 파일은 그대로", async () => {
  const cwd = tmpDir("orbit-ob-");
  writeFileSync(join(cwd, "keep.txt"), "원본");
  const calls = [
    { name: "write_file", input: { path: "new.txt", content: "x" } },
    { name: "edit_file", input: { path: "keep.txt", old: "원본", new: "바뀜" } },
    { name: "run", input: { argv: ["node", "-e", "1"] } },
    { name: "read_file", input: { path: "keep.txt" } },
  ];
  const { r, ev, api } = await go((_b, n) => (n === 1 ? { json: aTool(calls) } : { json: aText("읽기만 했다") }), { permission: "read-only" }, { allowCommands: ["node"] }, cwd);
  assert.equal(r.outcome, "completed");
  const res = lastToolResults(api.calls[1]?.body ?? {});
  assert.deepEqual(res.map((x) => x.is_error), [true, true, true, false]);
  assert.match(res[0]?.content ?? "", /permission denied/);
  assert.equal(res[3]?.content, "원본");
  assert.equal(existsSync(join(cwd, "new.txt")), false);
  assert.equal(readFileSync(join(cwd, "keep.txt"), "utf8"), "원본");
  assert.ok(ev.some((e) => e.kind === "error" && /permission denied/.test(e.text)), "거부가 오류 이벤트로 보여야 한다(음성 프로브 증거)");

  const none = await go((_b, n) => (n === 1 ? { json: aTool([{ name: "run", input: { argv: ["node", "-e", "1"] } }]) } : { json: aText("끝") }));
  assert.equal((none.api.calls[0]?.body.tools as { name: string }[]).some((t) => t.name === "run"), false);
  assert.match(lastToolResults(none.api.calls[1]?.body ?? {})[0]?.content ?? "", /run 도구가 없다/);
});

// ── run 의 남은 자손·도구 울타리(리뷰에서 더함) ─────────
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const tctx = (cwd: string, o: Partial<ToolContext> = {}): ToolContext => ({ cwd, readOnly: false, allowCommands: ["node"], env: childEnv(process.env), runTimeoutSec: 30, ...o });

test("run: 명령이 남긴 손주 프로세스(분리된 것 포함)까지 끊고 없음을 확인한다 - 모델이 끝난 뒤 작업공간을 고치는 프로세스가 남지 않는다", async () => {
  const cwd = tmpDir("orbit-ob-");
  // Windows 는 분리(detached)된 손주도 작업 개체 상자 안에 든다. POSIX 는 같은 프로세스 그룹에 남은 손주를 끊는다(새 세션으로 분리하면 그룹 밖 — stream.ts 와 같은 한계).
  const detached = process.platform === "win32";
  // 손주는 0.1초마다 tick.txt 를 고친다(시험이 실패해도 6초 뒤 스스로 끝난다).
  const grand = "let n=0;setInterval(()=>require('fs').writeFileSync('tick.txt',String(++n)),100);setTimeout(()=>process.exit(0),6000)";
  const script = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore',detached:${detached}}).unref();setTimeout(()=>{},700)`;
  const { r, api } = await go((_b, n) => (n === 1 ? { json: aTool([{ name: "run", input: { argv: ["node", "-e", script] } }]) } : { json: aText("끝") }), {}, { allowCommands: ["node"] }, cwd);
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.equal(r.providerStopped, true);
  assert.match(lastToolResults(api.calls[1]?.body ?? {})[0]?.content ?? "", /^종료 코드 0\n/);
  assert.ok(existsSync(join(cwd, "tick.txt")), "손주가 돌기는 했다");
  const before = readFileSync(join(cwd, "tick.txt"), "utf8");
  await sleep(800);
  assert.equal(readFileSync(join(cwd, "tick.txt"), "utf8"), before, "모델이 끝난 뒤에도 손주가 작업공간을 계속 고친다");
});

test("reject: (Windows) 작업 개체 상자를 못 만들면 명령은 돌아도 멈춤 확인을 못 한 것(orphan → 공급자 멈춤 unknown → HOLD)", { skip: process.platform !== "win32" }, async () => {
  const cwd = tmpDir("orbit-ob-");
  const r = await callTool(tctx(cwd, { jobShell: join(cwd, "no-such-powershell.exe") }), "run", { argv: ["node", "-e", "console.log('hi')"] });
  assert.equal(r.orphan, true, r.output);
  assert.match(r.output, /작업 개체를 만들지 못했다/);
  assert.match(r.output, /멈췄는지 확인하지 못했다/);
  assert.match(r.output, /hi/);
  const ok = await callTool(tctx(cwd), "run", { argv: ["node", "-e", "console.log('hi')"] });
  assert.equal(ok.ok, true, ok.output);
  assert.equal(ok.orphan, undefined, "상자가 있으면 멈춤을 확인한다");
});

test("reject: grep 은 하드 링크 파일(밖의 파일과 내용을 나눠 씀)을 읽지 않는다 - read_file 과 같은 규칙", async () => {
  const root = tmpDir("orbit-ob-root-");
  const cwd = join(root, "ws");
  mkdirSync(cwd);
  writeFileSync(join(root, "outside.txt"), "밖비밀줄 하나\n");
  linkSync(join(root, "outside.txt"), join(cwd, "hl.txt"));
  writeFileSync(join(cwd, "plain.txt"), "밖비밀줄 아님\n");
  const g = await callTool(tctx(cwd), "grep", { pattern: "밖비밀줄" });
  assert.equal(g.ok, true, g.output);
  assert.match(g.output, /plain\.txt:1:/);
  assert.equal(g.output.includes("hl.txt"), false, g.output);
  assert.equal(g.output.includes("하나"), false, "하드 링크로 밖의 내용을 읽었다");
  assert.equal((await callTool(tctx(cwd), "grep", { pattern: "밖", path: "hl.txt" })).ok, false);
  assert.equal((await callTool(tctx(cwd), "read_file", { path: "hl.txt" })).ok, false);
});

test("ORB-234 orbit 도구 없는 대화(noTools): 요청에 tools 칸이 없고, 공급자가 그래도 도구를 부르면 실행·결과 전송 없이 failed(HOLD)", async () => {
  for (const api of ["anthropic", "openai"] as const) {
    const cwd = tmpDir("orbit-ob-notools-");
    writeFileSync(join(cwd, "secret.txt"), "LOCAL_SENTINEL_ORB234");
    const call = [{ name: "read_file", input: { path: "secret.txt" } }];
    const o: Partial<BrainProfile> = api === "openai" ? { envAllow: ["OPENAI_API_KEY"], permission: "read-only" } : { permission: "read-only" };
    const opts: Record<string, unknown> = api === "openai" ? { api: "openai", noTools: true } : { noTools: true };
    const { r, api: m, ev } = await go(() => ({ json: api === "openai" ? oTool(call) : aTool(call) }), o, opts, cwd);
    assert.equal(m.calls.length, 1, `${api}: 도구 결과를 담은 두 번째 요청이 없다`);
    assert.equal(Object.hasOwn(m.calls[0]!.body, "tools"), false, `${api}: tools 칸을 아예 보내지 않는다`);
    assert.equal(r.outcome, "failed", api);
    assert.equal(mustHold(r), true);
    assert.ok(ev.some((e) => e.kind === "tool" && e.text === "read_file"), `${api}: 도구 흔적은 남겨 호출측이 결과를 버리게 한다`);
    assert.equal(JSON.stringify(m.calls).includes("LOCAL_SENTINEL_ORB234"), false, `${api}: 파일 내용이 밖으로 나가지 않는다`);
    assert.equal(r.finalText, "");
  }
});

test("ORB-234 orbit noTools 가 아니면 예전처럼 도구를 보내고 실행한다", async () => {
  const { r, api } = await go((_b, n) => (n === 1 ? { json: aTool([{ name: "list_dir", input: { path: "." } }]) } : { json: aText("끝") }));
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.equal(api.calls.length, 2);
  assert.ok(Array.isArray(api.calls[0]!.body.tools));
});

test("reject: 길이 상한에서 잘린 응답의 도구 호출은 실행하지 않는다(unparseable) - 반만 온 내용을 쓰지 않는다", async () => {
  const cutA = { ...aTool([{ name: "write_file", input: { path: "half.txt", content: "반만 온" } }]), stop_reason: "max_tokens" };
  const a = await go(() => ({ json: cutA }));
  assert.equal(a.r.outcome, "unparseable");
  assert.equal(mustHold(a.r), true);
  assert.match(a.r.error ?? "", /잘려/);
  assert.equal(existsSync(join(a.cwd, "half.txt")), false, "잘린 도구 호출을 실행했다");
  const o = oTool([{ name: "write_file", input: { path: "half.txt", content: "반만 온" } }]);
  const cutO = { ...o, choices: [{ ...o.choices[0], finish_reason: "length" }] };
  const b = await go(() => ({ json: cutO }), { envAllow: ["OPENAI_API_KEY"] }, { api: "openai" });
  assert.equal(b.r.outcome, "unparseable");
  assert.equal(existsSync(join(b.cwd, "half.txt")), false, "잘린 도구 호출을 실행했다(openai)");
});

test("reject: 모양이 깨진 도구 호출을 버리고 '최종 답'으로 완료 치지 않는다(unparseable)", async () => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const replies: [string, unknown, Partial<BrainProfile>, Record<string, unknown>][] = [
    ["anthropic: id 없는 tool_use + 글", { type: "message", model: "m", content: [{ type: "text", text: "다 했다" }, { type: "tool_use", name: "write_file", input: { path: "x.txt", content: "x" } }], stop_reason: "tool_use", usage }, {}, {}],
    ["anthropic: id 없는 tool_use + 글(stop_reason end_turn)", { type: "message", model: "m", content: [{ type: "text", text: "다 했다" }, { type: "tool_use", name: "write_file", input: {} }], stop_reason: "end_turn", usage }, {}, {}],
    ["anthropic: stop_reason tool_use 인데 도구 호출 없음", { type: "message", model: "m", content: [{ type: "text", text: "다 했다" }], stop_reason: "tool_use", usage }, {}, {}],
    [
      "openai: id 가 글이 아닌 tool_call + 글",
      { model: "g", choices: [{ index: 0, message: { role: "assistant", content: "다 했다", tool_calls: [{ id: 5, type: "function", function: { name: "write_file", arguments: "{}" } }] }, finish_reason: "tool_calls" }] },
      { envAllow: ["OPENAI_API_KEY"] },
      { api: "openai" },
    ],
    ["openai: finish_reason tool_calls 인데 도구 호출 없음", { model: "g", choices: [{ index: 0, message: { role: "assistant", content: "다 했다" }, finish_reason: "tool_calls" }] }, { envAllow: ["OPENAI_API_KEY"] }, { api: "openai" }],
  ];
  for (const [what, json, o, options] of replies) {
    const { r } = await go(() => ({ json }), o, options);
    assert.equal(r.outcome, "unparseable", what);
    assert.equal(mustHold(r), true, what);
  }
});

test("reject: OpenAI 의 호출과 종료 이유가 어긋나면(호출 + stop · 옛 function_call) 도구를 실행하지도 completed 로 치지도 않는다(unparseable)", async () => {
  const oa = { envAllow: ["OPENAI_API_KEY"] };
  const callStop = (() => {
    const j = oTool([{ name: "write_file", input: { path: "x.txt", content: "써졌다" } }]);
    return { ...j, choices: [{ ...j.choices[0], finish_reason: "stop" }] };
  })();
  const legacy = (finish: string) => ({ id: "c3", model: "mock-gpt", choices: [{ index: 0, message: { role: "assistant", content: "끝", function_call: { name: "write_file", arguments: JSON.stringify({ path: "x.txt", content: "써졌다" }) } }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  for (const [what, json] of [
    ["tool_calls + finish_reason stop", callStop],
    ["function_call + finish_reason function_call", legacy("function_call")],
    ["function_call + finish_reason stop", legacy("stop")],
  ] as [string, unknown][]) {
    // 두 번째 답은 최종 글 — 첫 답을 실행해 버리면 그다음 completed 가 된다.
    const { r, cwd } = await go((_b, n) => ({ json: n === 1 ? json : oText("끝") }), oa, { api: "openai" });
    assert.equal(r.outcome, "unparseable", what);
    assert.equal(existsSync(join(cwd, "x.txt")), false, `${what}: 어긋난 답의 도구 호출을 실행했다`);
  }
  // 대조군: 맞는 짝(tool_calls + tool_calls)은 실행하고 다음 답에서 completed.
  const { r, cwd } = await go((_b, n) => ({ json: n === 1 ? oTool([{ name: "write_file", input: { path: "x.txt", content: "써졌다" } }]) : oText("끝") }), oa, { api: "openai" });
  assert.equal(r.outcome, "completed");
  assert.equal(readFileSync(join(cwd, "x.txt"), "utf8"), "써졌다");
});

// ── 가드 ────────────────────────────────────────────
test("reject: 같은 도구·같은 인자 3번 연속이면 failed(반복)", async () => {
  const { r, api } = await go(() => ({ json: aTool([{ name: "list_dir", input: { path: "." } }]) }));
  assert.equal(r.outcome, "failed");
  assert.match(r.error ?? "", /반복/);
  assert.equal(api.calls.length, 3);
  assert.equal(mustHold(r), true);
});

test("reject: maxTurns 를 넘으면 failed", async () => {
  const { r, api } = await go((_b, n) => ({ json: aTool([{ name: "list_dir", input: { path: n % 2 === 0 ? "." : "" } }]) }), {}, { maxTurns: 2 });
  assert.equal(r.outcome, "failed");
  assert.match(r.error ?? "", /maxTurns\(2\)/);
  assert.equal(api.calls.length, 2);
});

test("reject: 도구 호출도 최종 답도 없거나·길이 상한에서 잘리거나·JSON 이 아니면 unparseable", async () => {
  const cases: MockReply[] = [
    { json: { type: "message", content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 0 } } },
    { json: aText("   ") },
    { json: aText("반쯤 쓰다 만 답", undefined, "max_tokens") },
    { raw: "<html>proxy</html>" },
    { json: { error: "모양이 다름" } },
  ];
  for (const c of cases) {
    const { r } = await go(() => c);
    assert.equal(r.outcome, "unparseable", JSON.stringify(c).slice(0, 80));
    assert.equal(mustHold(r), true);
  }
});

// ── 오류 갈래 ───────────────────────────────────────
test("reject: API 4xx 는 failed(auth·bad_request), 5xx·429·연결 오류는 failed(transient) - 오류 본문의 키는 가린다", async () => {
  const want: [number, string][] = [
    [401, "auth"],
    [403, "auth"],
    [400, "bad_request"],
    [404, "bad_request"],
    [429, "transient"],
    [500, "transient"],
    [503, "transient"],
  ];
  for (const [status, fam] of want) {
    const { r, ev } = await go(() => ({ status, json: { error: { message: `bad key ${KEY}` } } }));
    assert.equal(r.outcome, "failed", String(status));
    assert.equal(r.errorFamily, fam, String(status));
    assert.match(r.error ?? "", new RegExp(String(status)));
    noKey(r, ev);
  }
  const api = await mockApi(() => ({ json: aText("x") }));
  await api.close(); // 닫힌 포트 — 연결 거부
  const r = await orbitAdapter.run(op(api), { prompt: "x", cwd: tmpDir() }, ENV);
  assert.equal(r.outcome, "failed");
  assert.equal(r.errorFamily, "transient");
  assert.match(r.error ?? "", /연결 오류/);
});

// ── 사용량·비용 ─────────────────────────────────────
test("usage 합산·비용: 단가가 있으면 estimated, 없거나 모르는 칸이 있으면 unpriced(0 원이 아니다)", async () => {
  const two = (n: number): MockReply => (n === 1 ? { json: aTool([{ name: "list_dir", input: {} }], { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 500 }) } : { json: aText("끝", { input_tokens: 2000, output_tokens: 200 }) });
  const priced = await go((_b, n) => two(n), {}, { pricing: { inPerM: 3, outPerM: 15, cacheReadPerM: 0.3 } });
  assert.deepEqual(priced.r.usage, { in: 3000, out: 300, cacheRead: 500, cacheWrite: 0 });
  assert.equal(priced.r.cost.status, "estimated");
  assert.ok(Math.abs((priced.r.cost.usd ?? -1) - (3000 * 3 + 300 * 15 + 500 * 0.3) / 1e6) < 1e-12);
  const noRate = await go((_b, n) => two(n), {}, { pricing: { inPerM: 3, outPerM: 15 } });
  assert.deepEqual(noRate.r.cost, { usd: null, status: "unpriced" }, "캐시 읽기 단가가 없는데 캐시를 읽었다");
  const label = await go((_b, n) => two(n), {}, { pricing: "metered" });
  assert.deepEqual(label.r.cost, { usd: null, status: "unpriced" }, "값 매기는 방식 글만으로는 금액을 모른다");
  const missing = await go(() => ({ json: aText("끝", null) }), {}, { pricing: { inPerM: 3, outPerM: 15 } });
  assert.equal(missing.r.usage, null);
  assert.equal(missing.r.usageComplete, false);
  assert.deepEqual(missing.r.cost, { usd: null, status: "unpriced" });
  assert.deepEqual(priceOf({ in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, false, { inPerM: 1, outPerM: 1 }), { usd: null, status: "unpriced" }, "사용량을 다 모르면 추정하지 않는다");
});

// ── 키 가리기 ───────────────────────────────────────
test("reject: 키는 로그·이벤트·최종 답·도구 결과 어디에도 남지 않는다(파일에 든 키도 모델로 보내기 전에 가린다)", async () => {
  const cwd = tmpDir("orbit-ob-");
  writeFileSync(join(cwd, "leak.txt"), `ANTHROPIC_API_KEY=${KEY}\n`);
  const { r, api, ev } = await go((_b, n) => (n === 1 ? { json: aTool([{ name: "read_file", input: { path: "leak.txt" } }]) } : { json: aText(`키는 ${KEY} 다`) }), {}, {}, cwd);
  assert.equal(r.outcome, "completed");
  assert.equal(JSON.stringify(api.calls[1]?.body ?? {}).includes(KEY), false, "도구 결과에 키가 실려 모델로 갔다");
  assert.match(lastToolResults(api.calls[1]?.body ?? {})[0]?.content ?? "", /\*\*\*/);
  assert.match(r.finalText, /\*\*\*/);
  noKey(r, ev);
  assert.equal(api.calls.length, 2);
});

// ── 중단·무응답 ─────────────────────────────────────
test("중단(AbortSignal) → cancelled, 공급자 멈춤 확인됨(우리 프로세스 안)", async () => {
  const api = await mockApi(() => ({ hang: true }));
  try {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const t0 = Date.now();
    const r = await orbitAdapter.run(op(api), { prompt: "x", cwd: tmpDir(), signal: ac.signal }, ENV);
    assert.equal(r.outcome, "cancelled");
    assert.equal(r.providerStopped, true);
    assert.equal(mustHold(r), true);
    assert.ok(Date.now() - t0 < 5000);
  } finally {
    await api.close();
  }
});

test("API 가 답하지 않으면 inactivity(HOLD)", async () => {
  const { r } = await go(() => ({ hang: true }), { inactivitySec: 1 });
  assert.equal(r.outcome, "inactivity");
  assert.equal(mustHold(r), true);
});

// ── 설정·건강검진 ───────────────────────────────────
test("reject: 설정 오류(모델 없음·키 이름이 envAllow 밖·모델 키 목록 밖·키 값 없음·이상한 주소·경로 명령)는 요청 없이 unavailable", async () => {
  const api = await mockApi(() => ({ json: aText("x") }));
  try {
    const cases: [Partial<BrainProfile>, Record<string, unknown>, NodeJS.ProcessEnv][] = [
      [{}, { model: undefined }, ENV],
      [{ envAllow: [] }, {}, ENV],
      [{ envAllow: ["MY_KEY"] }, { keyEnv: "MY_KEY" }, { ...ENV, MY_KEY: "abcdefgh" }],
      [{}, {}, { ...ENV, ANTHROPIC_API_KEY: "" }],
      [{}, { baseUrl: "ftp://127.0.0.1/" }, ENV],
      [{}, { baseUrl: "http://user:pw@127.0.0.1/" }, ENV],
      [{}, { allowCommands: ["C:\\tools\\node.exe"] }, ENV],
      [{}, { api: "gemini" }, ENV],
      [{}, { pricing: { inPerM: -1, outPerM: 1 } }, ENV],
    ];
    for (const [o, options, env] of cases) {
      const r = await orbitAdapter.run(op(api, o, options), { prompt: "x", cwd: tmpDir() }, env);
      assert.equal(r.outcome, "unavailable", JSON.stringify(options));
    }
    assert.equal(api.calls.length, 0, "설정이 틀렸는데 API 를 불렀다");
  } finally {
    await api.close();
  }
});

test("orbit probe: 모델·키가 있으면 pass(이 PC 서버면 외부 전송 아님), 키가 없거나 모델이 없으면 fail", async () => {
  const api = await mockApi(() => ({ json: aText("x") }));
  await api.close();
  const ok = await orbitAdapter.probe(op(api), ENV);
  assert.equal(ok.status, "pass", JSON.stringify(ok.checks));
  assert.ok(ok.checks.some((c) => c.code === "NETWORK" && c.level === "info"));
  const ext = await orbitAdapter.probe(op(api, {}, { baseUrl: "https://llm.example.invalid" }), ENV);
  assert.ok(ext.checks.some((c) => c.code === "NETWORK" && c.level === "warn" && c.message.includes("llm.example.invalid")));
  // 이 PC 밖 평문 http 는 허락(allowPlainHttp) 없이는 설정 오류(fail) — 허락하면 통과하되 검진이 warn 으로 경고한다(6단 #41).
  const plain = await orbitAdapter.probe(op(api, {}, { baseUrl: "http://10.0.0.5:8000" }), ENV);
  assert.equal(plain.status, "fail", "허락 없는 평문 http 를 통과로 봤다");
  assert.ok(plain.checks.some((c) => c.code === "PLAIN_HTTP" && c.level === "error"));
  const allowed = await orbitAdapter.probe(op(api, {}, { baseUrl: "http://10.0.0.5:8000", allowPlainHttp: true }), ENV);
  assert.equal(allowed.status, "warn");
  assert.ok(allowed.checks.some((c) => c.code === "PLAIN_HTTP" && c.level === "warn"));
  assert.equal(ok.checks.some((c) => c.code === "PLAIN_HTTP"), false, "이 PC 안(127.0.0.1) http 에 평문 경고를 냈다");
  const nokey = await orbitAdapter.probe(op(api), { ...ENV, ANTHROPIC_API_KEY: undefined });
  assert.equal(nokey.status, "fail");
  assert.ok(nokey.checks.some((c) => c.code === "NO_KEY"));
  for (const c of nokey.checks) assert.equal(c.message.includes(KEY), false);
  // 내장 orbit 프로필은 모델 이름이 없다(하드코딩하지 않는다) — 사람이 적기 전에는 fail.
  assert.ok("error" in orbitConfig({ model: null, envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic" } }));
});

test("reject: 모델 API 응답 본문이 상한(16MB)을 넘으면 읽기를 멈추고 failed - 데몬 메모리를 다 쓰지 않는다", async () => {
  const { r } = await go(() => ({ raw: "x".repeat(17 * 1024 * 1024) }));
  assert.equal(r.outcome, "failed");
  assert.match(r.error ?? "", /너무 커요/);
});

test("reject: 깨진 tool_calls(목록 아님)·모르는/없는 종료 이유·호출과 어긋난 종료 이유는 최종 글이 있어도 completed 가 아니다(unparseable)", async () => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const ou = { prompt_tokens: 1, completion_tokens: 1 };
  const oa: [Partial<BrainProfile>, Record<string, unknown>] = [{ envAllow: ["OPENAI_API_KEY"] }, { api: "openai" }];
  const replies: [string, unknown, Partial<BrainProfile>, Record<string, unknown>][] = [
    ["openai: tool_calls 가 목록이 아님", { model: "g", choices: [{ index: 0, message: { role: "assistant", content: "partial", tool_calls: { invalid: true } }, finish_reason: "stop" }], usage: ou }, ...oa],
    ["openai: finish_reason 없음", { model: "g", choices: [{ index: 0, message: { role: "assistant", content: "partial" } }], usage: ou }, ...oa],
    ["openai: finish_reason content_filter", { model: "g", choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "content_filter" }], usage: ou }, ...oa],
    ["anthropic: 모르는 stop_reason", { type: "message", model: "m", content: [{ type: "text", text: "partial" }], stop_reason: "something_new", usage }, {}, {}],
    ["anthropic: stop_reason 없음", { type: "message", model: "m", content: [{ type: "text", text: "partial" }], usage }, {}, {}],
    ["anthropic: tool_use 블록인데 stop_reason end_turn", { type: "message", model: "m", content: [{ type: "tool_use", id: "t1", name: "list_dir", input: {} }], stop_reason: "end_turn", usage }, {}, {}],
  ];
  for (const [what, json, o, options] of replies) {
    const { r } = await go(() => ({ json }), o, options);
    assert.equal(r.outcome, "unparseable", what);
    assert.equal(mustHold(r), true, what);
  }
});

test("reject: 셀 수 없는 사용량(usage:{}·글자·음수)은 0 토큰·0원이 아니라 '모름' - 단가가 있어도 unpriced", async () => {
  const pricing = { pricing: { inPerM: 3, outPerM: 15 } };
  for (const [what, json, o, options] of [
    ["anthropic usage:{}", aText("끝", {} as never), {}, pricing],
    ["anthropic 글자 토큰", aText("끝", { input_tokens: "10" as never, output_tokens: 5 }), {}, pricing],
    ["anthropic 음수 캐시", aText("끝", { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: -1 }), {}, pricing],
    ["openai usage:{}", { ...oText("끝"), usage: {} }, { envAllow: ["OPENAI_API_KEY"] }, { api: "openai", ...pricing }],
    ...(["broken", [], false, 3] as unknown[]).map((d) => [`openai prompt_tokens_details ${JSON.stringify(d)}`, { ...oText("끝"), usage: { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: d } }, { envAllow: ["OPENAI_API_KEY"] }, { api: "openai", ...pricing }]),
    ["openai cached_tokens 글자", { ...oText("끝"), usage: { prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: "2" } } }, { envAllow: ["OPENAI_API_KEY"] }, { api: "openai", ...pricing }],
  ] as [string, unknown, Partial<BrainProfile>, Record<string, unknown>][]) {
    const { r } = await go(() => ({ json }), o, options);
    assert.equal(r.outcome, "completed", what);
    assert.equal(r.usageComplete, false, `${what}: 모르는 사용량을 다 안다고 했다`);
    assert.deepEqual(r.cost, { usd: null, status: "unpriced" }, `${what}: 모르는 사용량을 0원으로 쳤다`);
  }
});

test("reject: 이 PC 밖 평문 http baseUrl 은 options.allowPlainHttp 없이 API 를 부르지 않는다(unavailable·이유) - 켜면 부르고, 저장 감사에 평문 http 가 남는다", async () => {
  const api = await mockApi(() => ({ json: aText("끝") }));
  // ::ffff:127.0.0.1 은 규칙상 이 PC 밖(엄격)이지만 실제로는 이 모의 서버로 간다.
  const outside = api.url.replace("://127.0.0.1:", "://[::ffff:127.0.0.1]:");
  try {
    const blocked = await orbitAdapter.run(op(api, {}, { baseUrl: outside }), { prompt: "x", cwd: tmpDir() }, ENV);
    assert.equal(blocked.outcome, "unavailable");
    assert.match(blocked.error ?? "", /평문 http/);
    assert.equal(api.calls.length, 0, "허락 없는 평문 http 로 키를 실어 불렀다");
    for (const bad of ["true", 1]) assert.equal((await orbitAdapter.run(op(api, {}, { baseUrl: outside, allowPlainHttp: bad }), { prompt: "x", cwd: tmpDir() }, ENV)).outcome, "unavailable", String(bad));
    const ok = await orbitAdapter.run(op(api, {}, { baseUrl: outside, allowPlainHttp: true }), { prompt: "x", cwd: tmpDir() }, ENV);
    assert.equal(ok.outcome, "completed", ok.error ?? "");
    assert.equal(api.calls.length, 1);
  } finally {
    await api.close();
  }
  const app = memApp();
  saveBrain(app, { name: "closed-llm", kind: "orbit", envAllow: ["ANTHROPIC_API_KEY"], model: "m", options: { baseUrl: "http://llm.closed.test", allowPlainHttp: true } }, "person:test");
  assert.equal((listAudit(app, { subject: "closed-llm" }).find((e) => e.action === "brain.save")?.detail as { plainHttp?: boolean }).plainHttp, true, "평문 http 허용이 감사에 남지 않았다");
});

test("reject: 여러 턴 중 요청을 보낸 뒤 응답을 잃으면(깨진 JSON·모양 모름·응답 없음) 앞 턴 사용량만으로 '다 앎'이 아니다 - 공급자가 거절한 턴(4xx)은 앞 턴 그대로(#42 Codex r1)", async () => {
  const pricing = { pricing: { inPerM: 3, outPerM: 15 } };
  const first = { json: aTool([{ name: "list_dir", input: { path: "." } }], { input_tokens: 10, output_tokens: 20 }) };
  for (const [what, second] of [
    ["깨진 JSON", { raw: "{not json" }],
    ["모양 모름", { json: { nope: true } }],
    ["응답 없음(비활동)", { hang: true }],
  ] as [string, MockReply][]) {
    const { r } = await go((_b, n) => (n === 1 ? first : second), { inactivitySec: 1 }, pricing);
    assert.notEqual(r.outcome, "completed", what);
    assert.deepEqual(r.usage, { in: 10, out: 20, cacheRead: 0, cacheWrite: 0 }, what);
    assert.equal(r.usageComplete, false, `${what}: 응답을 잃은 턴이 있는데 사용량을 다 안다고 했다`);
    assert.deepEqual(r.cost, { usd: null, status: "unpriced" }, `${what}: 일부 토큰만으로 금액을 추정했다`);
  }
  for (const rejected of [{ status: 400, json: { error: "bad" } }, { status: 500, raw: "x".repeat(17 * 1024 * 1024) }] as MockReply[]) {
    const { r } = await go((_b, n) => (n === 1 ? first : rejected), {}, pricing);
    assert.equal(r.outcome, "failed");
    assert.equal(r.usageComplete, true, `공급자가 거절한 턴(${rejected.status}, 본문 ${(rejected.raw ?? "").length}자)까지 모름으로 치면 앞 턴의 아는 사용량을 버린다`);
  }
});
