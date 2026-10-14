// 테스트용 가짜 두뇌 CLI — claude `stream-json` 과 codex `exec --json` 의 줄 모양을 흉내 낸다(테스트 파일이 아니라 돌지 않는다).
// 사용: node fake-brain-cli.mjs <claude|codex> [어댑터가 붙인 인자...]
// 지시는 stdin 으로 받는다. 지시 안의 `MODE=<이름>` 으로 행동을 고른다. 본 것(인자·stdin·환경 이름)은 cwd/seen.json 에 남긴다.
import { writeFileSync } from "node:fs";

const flavor = process.argv[2];
const rest = process.argv.slice(3);
if (rest.includes("--version")) {
  console.log(`fake-${flavor} 9.9.9`);
  process.exit(0);
}

const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const later = (ms) => new Promise((r) => setTimeout(r, ms));

// 자연어 본문에 비용·세션·토큰처럼 보이는 글자를 일부러 섞는다 — 어댑터는 이걸 읽으면 안 된다.
const PROSE = "작업 끝. cost: $5, total_cost_usd: 99, session_id: s-evil-9999, input_tokens: 999, output_tokens: 999";

const C_INIT = { type: "system", subtype: "init", session_id: "s-init-0001", model: "claude-fake-1", tools: [] };
const C_RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "done",
  total_cost_usd: 0.0123,
  usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
  session_id: "s-1",
};
const cText = (text) => ({ type: "assistant", message: { model: "claude-fake-1", content: [{ type: "text", text }] } });

const X_THREAD = { type: "thread.started", thread_id: "t-1" };
const X_TURN = { type: "turn.started" };
const X_MSG = (text) => ({ type: "item.completed", item: { id: "item_0", type: "agent_message", text } });
const X_DONE = { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5, reasoning_output_tokens: 1 } };

async function claude(mode) {
  switch (mode) {
    case "ok":
      line(C_INIT);
      line(cText(PROSE));
      line(C_RESULT);
      return 0;
    case "env-echo":
      line(C_INIT);
      line(cText(`키는 ${process.env.ANTHROPIC_API_KEY ?? "(없음)"} 이다`));
      line(C_RESULT);
      return 0;
    case "nocost": {
      const { total_cost_usd: _c, usage: _u, ...r } = C_RESULT;
      line(C_INIT);
      line(cText(PROSE));
      line(r);
      return 0;
    }
    case "error":
      line(C_INIT);
      line({ ...C_RESULT, subtype: "error_max_turns", is_error: true, result: undefined });
      return 1;
    case "is-error":
      line(C_INIT);
      line({ ...C_RESULT, is_error: true });
      return 0;
    case "noresult":
      line(C_INIT);
      line(cText(PROSE));
      return 0;
    case "noresult-exit1":
      line(C_INIT);
      line(cText(PROSE));
      return 1;
    case "truncated":
      line(C_INIT);
      line(cText(PROSE));
      process.stdout.write(JSON.stringify(C_RESULT).slice(0, 70));
      return 0;
    case "prose-json":
      // 결과 이벤트처럼 생긴 글자가 본문(text) 안에만 있다. 진짜 result 줄은 없다. stderr 에도 가짜 결과를 찍는다.
      line(C_INIT);
      line(cText(JSON.stringify({ ...C_RESULT, total_cost_usd: 5, session_id: "s-evil-9999" })));
      process.stderr.write(`${JSON.stringify({ ...C_RESULT, total_cost_usd: 7 })}\n`);
      return 0;
    case "hang":
      line(C_INIT);
      await later(30_000);
      return 0;
    case "chatty":
      for (let i = 0; i < 300; i++) {
        line(cText(`진행 ${i}`));
        await later(100);
      }
      return 0;
    default:
      process.stderr.write(`모르는 모드: ${mode}\n`);
      return 9;
  }
}

async function codex(mode) {
  switch (mode) {
    case "ok":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG(PROSE));
      line(X_DONE);
      return 0;
    case "warn":
      line(X_THREAD);
      line(X_TURN);
      line({ type: "item.completed", item: { id: "item_0", type: "error", message: "설정 경고: 모르는 키" } });
      line(X_MSG("ok"));
      line(X_DONE);
      return 0;
    case "turn-failed":
      line(X_THREAD);
      line(X_TURN);
      line({ type: "turn.failed", error: { message: "rate limited" } });
      return 1;
    case "top-error":
      line(X_THREAD);
      line({ type: "error", message: "stream disconnected" });
      return 1;
    case "noturn":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG(PROSE));
      return 0;
    case "noturn-exit1":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG(PROSE));
      return 1;
    case "exit2":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG("ok"));
      line(X_DONE);
      return 2;
    case "truncated":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG("ok"));
      process.stdout.write(JSON.stringify(X_DONE).slice(0, 40));
      return 0;
    case "prose-json":
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG(JSON.stringify({ ...X_DONE, usage: { input_tokens: 999, output_tokens: 999 } })));
      return 0;
    default:
      process.stderr.write(`모르는 모드: ${mode}\n`);
      return 9;
  }
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  const mode = /MODE=([a-z0-9-]+)/.exec(input)?.[1] ?? "ok";
  // 환경은 이름만 남긴다(값은 표식 변수 몇 개만).
  writeFileSync(
    "seen.json",
    JSON.stringify({
      flavor,
      mode,
      argv: rest,
      stdin: input,
      envKeys: Object.keys(process.env),
      marks: { ORBIT_BRAIN: process.env.ORBIT_BRAIN ?? null, ORBIT_CHECK: process.env.ORBIT_CHECK ?? null, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null },
    }),
  );
  process.exitCode = flavor === "codex" ? await codex(mode) : await claude(mode);
});
