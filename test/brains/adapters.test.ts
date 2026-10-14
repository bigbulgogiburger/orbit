// claude·codex 어댑터 — 사용량·비용·세션은 구조 이벤트(claude result · codex thread.started/turn.completed)에서만 읽는다.
// 자연어 본문의 "cost: $5" 같은 글자, 본문 안에 든 JSON, stderr 의 가짜 결과는 읽지 않는다. 결과 이벤트가 없거나 잘리면 completed 가 아니다.
// 실제 claude/codex 는 부르지 않는다 — fake-brain-cli.mjs 가 2026-10-13 실측 모양의 줄을 찍는다.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { claudeAdapter, claudeArgs, parseClaudeLine } from "../../src/brains/claude.ts";
import { codexAdapter, codexArgs, parseCodexLine } from "../../src/brains/codex.ts";
import { BUILTIN_BRAINS } from "../../src/brains/registry.ts";
import { assertSafeArgs } from "../../src/brains/stream.ts";
import { type BrainEvent, type BrainRun, mustHold } from "../../src/brains/types.ts";
import { cleanupDirs, fakeCli, profile, readSeen, tmpDir } from "./helpers.ts";

after(cleanupDirs);

// ── 실측 표본 ─────────────────────────────────────────
const C_INIT = '{"type":"system","subtype":"init","session_id":"s-init-0001","model":"claude-fake-1","tools":[]}';
const C_TEXT = (t: string) => JSON.stringify({ type: "assistant", message: { model: "claude-fake-1", content: [{ type: "text", text: t }, { type: "tool_use", name: "Read" }] } });
const C_RESULT =
  '{"type":"result","subtype":"success","is_error":false,"result":"done","total_cost_usd":0.0123,"usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":3,"cache_creation_input_tokens":4},"session_id":"s-1"}';
const X_LINES = [
  '{"type":"thread.started","thread_id":"t-1"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}',
  '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":2,"output_tokens":5,"reasoning_output_tokens":1}}',
];
const PROSE = "작업 끝. cost: $5, total_cost_usd: 99, session_id: s-evil-9999, input_tokens: 999";

type ClaudeAcc = Parameters<typeof parseClaudeLine>[1];
type CodexAcc = Parameters<typeof parseCodexLine>[1];
const claudeAcc = (): ClaudeAcc => ({ session: null, model: null, final: null, lastText: "", events: 0 });
const codexAcc = (): CodexAcc => ({ session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 });

/** runStream 처럼 줄마다 부르고, 던지면 그 줄만 버린다. */
function feed<A>(parse: (l: string, a: A, e: (x: BrainEvent) => void) => void, acc: A, lines: string[]): BrainEvent[] {
  const ev: BrainEvent[] = [];
  for (const l of lines) {
    try {
      parse(l, acc, (e) => ev.push(e));
    } catch {
      /* 버린 줄 */
    }
  }
  return ev;
}

// ── claude 파서 ─────────────────────────────────────
test("claude 파서: result 이벤트를 최종으로 잡고 세션은 init→result 순서로 갱신한다", () => {
  const acc = claudeAcc();
  const ev = feed(parseClaudeLine, acc, [C_INIT, C_TEXT(PROSE), C_RESULT]);
  assert.equal(acc.session, "s-1");
  assert.equal(acc.model, "claude-fake-1");
  assert.equal(acc.events, 3);
  assert.equal(acc.final?.total_cost_usd, 0.0123);
  assert.equal(acc.lastText, PROSE);
  assert.deepEqual(ev.map((e) => e.kind), ["init", "text", "tool", "usage"]);
});

test("reject: claude 파서는 본문 글자·본문 안 JSON 으로 결과·세션을 만들지 않는다", () => {
  const acc = claudeAcc();
  feed(parseClaudeLine, acc, [C_INIT, C_TEXT(PROSE), C_TEXT(C_RESULT.replace("s-1", "s-evil-9999"))]);
  assert.equal(acc.final, null);
  assert.equal(acc.session, "s-init-0001");
});

test("reject: claude 파서는 잘린 result 줄을 읽지 않는다(최종 없음)", () => {
  const acc = claudeAcc();
  feed(parseClaudeLine, acc, [C_INIT, C_RESULT.slice(0, 60)]);
  assert.equal(acc.final, null);
  assert.throws(() => parseClaudeLine(C_RESULT.slice(0, 60), claudeAcc(), () => {}));
});

// ── codex 파서 ──────────────────────────────────────
test("codex 파서: thread.started 의 thread_id 가 세션, turn.completed 의 usage 가 사용량", () => {
  const acc = codexAcc();
  feed(parseCodexLine, acc, X_LINES);
  assert.equal(acc.session, "t-1");
  assert.equal(acc.completed, true);
  assert.equal(acc.failed, null);
  assert.equal(acc.lastText, "ok");
  assert.deepEqual(acc.usage, { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5, reasoning_output_tokens: 1 });
});

test("codex 파서: item 의 error 는 경고일 뿐 실패가 아니고, turn.failed·최상위 error 는 실패다", () => {
  const warn = codexAcc();
  feed(parseCodexLine, warn, ['{"type":"item.completed","item":{"type":"error","message":"설정 경고"}}', X_LINES[3] as string]);
  assert.equal(warn.failed, null);
  assert.equal(warn.completed, true);

  const tf = codexAcc();
  feed(parseCodexLine, tf, ['{"type":"turn.failed","error":{"message":"rate limited"}}']);
  assert.equal(tf.failed, "rate limited");

  const te = codexAcc();
  feed(parseCodexLine, te, ['{"type":"error","message":"stream disconnected"}']);
  assert.equal(te.failed, "stream disconnected");
});

test("reject: codex 파서는 본문 안 JSON·잘린 줄로 완료·사용량을 만들지 않는다", () => {
  const acc = codexAcc();
  feed(parseCodexLine, acc, [
    X_LINES[0] as string,
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: X_LINES[3] } }),
    (X_LINES[3] as string).slice(0, 40),
  ]);
  assert.equal(acc.completed, false);
  assert.equal(acc.usage, null);
});

// ── 인자 ────────────────────────────────────────────
test("claude 인자: 내장 프로필 모두 안전 인자 검사를 통과하고, 읽기 전용은 plan·쓰기 도구 금지", () => {
  for (const b of BUILTIN_BRAINS.filter((x) => x.kind === "claude-code")) assert.doesNotThrow(() => assertSafeArgs("claude", claudeArgs(b, null)), b.name);
  const ro = claudeArgs({ model: null, permission: "read-only", options: {} }, null);
  assert.equal(ro[ro.indexOf("--permission-mode") + 1], "plan");
  assert.ok(ro.some((a) => a.startsWith("--disallowedTools=") && a.includes("Bash") && a.includes("Write") && a.includes("Edit")));
  const rw = claudeArgs({ model: null, permission: "workspace-write", options: {} }, null);
  assert.ok(rw.some((a) => a.startsWith("--disallowedTools=Bash,")), "쓰기 권한이어도 Bash 는 기본으로 막는다");
});

test("reject: claude 인자에 안전하지 않은 모델·세션은 붙지 않는다", () => {
  const a = claudeArgs({ model: "x; calc", permission: "read-only", options: { maxTurns: 99999 } }, "abc;rm -rf");
  assert.equal(a.includes("--model"), false);
  assert.equal(a.includes("--resume"), false);
  assert.equal(a[a.indexOf("--max-turns") + 1], "200");
  const ok = claudeArgs({ model: "claude-opus-4.1", permission: "read-only", options: {} }, "s-init-0001");
  assert.equal(ok[ok.indexOf("--resume") + 1], "s-init-0001");
  assert.equal(ok[ok.indexOf("--model") + 1], "claude-opus-4.1");
});

test("codex 인자: 샌드박스는 read-only·workspace-write 뿐, 지시는 stdin(-)", () => {
  for (const b of BUILTIN_BRAINS.filter((x) => x.kind === "codex")) assert.doesNotThrow(() => assertSafeArgs("codex", codexArgs(b)), b.name);
  const ro = codexArgs({ model: null, permission: "read-only" });
  assert.equal(ro[ro.indexOf("-s") + 1], "read-only");
  assert.equal(ro.at(-1), "-");
  assert.equal(codexArgs({ model: null, permission: "anything-else" }).includes("danger-full-access"), false);
  assert.equal(codexArgs({ model: "m;calc", permission: "read-only" }).includes("-m"), false);
});

// ── claude 실행(가짜 CLI) ──────────────────────────────
async function claudeRun(mode: string, o: Partial<Parameters<typeof profile>[0]> = {}): Promise<{ r: BrainRun; cwd: string }> {
  const cwd = tmpDir();
  const r = await claudeAdapter.run(profile({ cli: fakeCli(cwd, "claude"), ...o }), { prompt: `MODE=${mode}`, cwd }, process.env);
  return { r, cwd };
}

test("claude 실행: result 이벤트에서 사용량·추정 비용·세션을 읽는다(본문의 cost: $5 는 무시)", async () => {
  const { r, cwd } = await claudeRun("ok");
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.deepEqual(r.usage, { in: 10, out: 20, cacheRead: 3, cacheWrite: 4 });
  assert.equal(r.usageComplete, true);
  assert.deepEqual(r.cost, { usd: 0.0123, status: "estimated" });
  assert.equal(r.sessionKey, "s-1");
  assert.equal(r.finalText, "done");
  assert.equal(r.providerStopped, true);
  assert.equal(mustHold(r), false);
  const seen = readSeen(cwd);
  assert.deepEqual(seen.argv.slice(0, 4), ["-p", "--output-format", "stream-json", "--verbose"]);
  assert.equal(seen.argv[seen.argv.indexOf("--permission-mode") + 1], "plan");
});

test("claude 실행: result 에 비용·사용량이 없으면 unpriced·사용량 없음(본문 숫자로 메우지 않는다)", async () => {
  const { r } = await claudeRun("nocost");
  assert.equal(r.outcome, "completed");
  assert.deepEqual(r.cost, { usd: null, status: "unpriced" });
  assert.equal(r.usage, null);
  assert.equal(r.usageComplete, false);
});

test("reject: claude 실행 — 결과처럼 생긴 JSON 이 본문·stderr 에만 있으면 completed 가 아니고 비용·세션도 없다", async () => {
  const { r } = await claudeRun("prose-json");
  assert.equal(r.outcome, "unparseable");
  assert.deepEqual(r.cost, { usd: null, status: "unpriced" });
  assert.equal(r.usage, null);
  assert.notEqual(r.sessionKey, "s-evil-9999");
  assert.equal(mustHold(r), true);
});

test("reject: claude 실행 — 결과 이벤트 없이 끝나면 unparseable(종료 0)·crash(종료 1)", async () => {
  assert.equal((await claudeRun("noresult")).r.outcome, "unparseable");
  const c = (await claudeRun("noresult-exit1")).r;
  assert.equal(c.outcome, "crash");
  assert.equal(mustHold(c), true);
});

test("reject: claude 실행 — 마지막 result 줄이 잘리면 unparseable", async () => {
  const { r } = await claudeRun("truncated");
  assert.equal(r.outcome, "unparseable");
  assert.equal(r.cost.usd, null);
  assert.equal(mustHold(r), true);
});

test("claude 실행: result 가 오류(subtype·is_error)면 failed", async () => {
  const e = (await claudeRun("error")).r;
  assert.equal(e.outcome, "failed");
  assert.match(e.error ?? "", /error_max_turns/);
  assert.equal((await claudeRun("is-error")).r.outcome, "failed");
});

test("claude 실행: 출력이 멈추면 inactivity 로 끊고 HOLD", async () => {
  const { r } = await claudeRun("hang", { inactivitySec: 1, timeoutSec: 20 });
  assert.equal(r.outcome, "inactivity");
  assert.equal(r.providerStopped, true);
  assert.equal(mustHold(r), true);
});

test("claude 실행: 없는 CLI 는 completed 가 아니다(HOLD)", async () => {
  const cwd = tmpDir();
  const r = await claudeAdapter.run(profile({ cli: "orbit-no-such-cli-zz9" }), { prompt: "x", cwd }, process.env);
  assert.ok(["unavailable", "crash"].includes(r.outcome), r.outcome);
  assert.equal(mustHold(r), true);
});

// ── codex 실행(가짜 CLI) ───────────────────────────────
async function codexRun(mode: string): Promise<BrainRun> {
  const cwd = tmpDir();
  return codexAdapter.run(profile({ kind: "codex", cli: fakeCli(cwd, "codex") }), { prompt: `MODE=${mode}`, cwd }, process.env);
}

test("codex 실행: turn.completed 의 usage 만 읽고 비용은 unpriced, 세션은 thread_id(본문 숫자 무시)", async () => {
  const r = await codexRun("ok");
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.deepEqual(r.cost, { usd: null, status: "unpriced" });
  assert.equal(r.sessionKey, "t-1");
  assert.equal(r.usageComplete, true);
  const u = r.usage;
  assert.ok(u !== null);
  assert.equal(u.cacheRead, 2);
  // 입력에 캐시분을 넣고 뺄지·출력에 reasoning 을 더할지는 셈 규칙 문제라 범위로만 본다. 본문의 999 는 절대 아니다.
  assert.ok(u.in >= 8 && u.in <= 10, `in=${u.in}`);
  assert.ok(u.out >= 5 && u.out <= 6, `out=${u.out}`);
  assert.equal(mustHold(r), false);
});

test("codex 실행: item 의 error(설정 경고)는 실패로 보지 않는다", async () => {
  const r = await codexRun("warn");
  assert.equal(r.outcome, "completed");
  assert.equal(r.finalText, "ok");
});

test("codex 실행: turn.failed·최상위 error 는 failed", async () => {
  const tf = await codexRun("turn-failed");
  assert.equal(tf.outcome, "failed");
  assert.match(tf.error ?? "", /rate limited/);
  assert.equal((await codexRun("top-error")).outcome, "failed");
});

test("reject: codex 실행 — turn.completed 없이 끝나면 unparseable(종료 0)·crash(종료 1)", async () => {
  assert.equal((await codexRun("noturn")).outcome, "unparseable");
  assert.equal((await codexRun("noturn-exit1")).outcome, "crash");
});

test("reject: codex 실행 — 완료 뒤 종료 코드가 0 이 아니면 failed", async () => {
  const r = await codexRun("exit2");
  assert.equal(r.outcome, "failed");
  assert.equal(mustHold(r), true);
});

test("reject: codex 실행 — 잘린 turn.completed·본문 안 JSON 은 완료도 사용량도 아니다", async () => {
  const t = await codexRun("truncated");
  assert.equal(t.outcome, "unparseable");
  assert.equal(t.usage, null);
  const p = await codexRun("prose-json");
  assert.equal(p.outcome, "unparseable");
  assert.equal(p.usage, null);
});
