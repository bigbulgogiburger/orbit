// 테스트용 가짜 hermes CLI — `hermes chat --format stream-json` 의 줄 모양을 흉내 낸다(역분석 표본 그대로). 테스트 파일이 아니라 돌지 않는다.
// 지시는 --query-file 의 파일에서 읽는다(stdin 은 닫혀 와야 한다). 파일 안의 `MODE=<이름>` 으로 행동을 고른다.
// MODE 가 있으면 본 것(인자·stdin·지시·환경 이름)을 cwd/seen.json 에 남긴다. MODE 가 없으면(읽기 전용 확인 시험) 아무것도 쓰지 않고 쓰기를 거부당한 흉내만 낸다.
import { readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("Hermes Agent v0.9.9 (fake)");
  process.exit(0);
}

const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const later = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = { type: "system", subtype: "init", model: "provider/fake-1", session_id: "h-sess-0001", timestamp: 1 };
const TEXT = (text) => ({ type: "text", text, timestamp: 2 });
const RESULT = (o = {}) => ({
  type: "result",
  session_id: "h-sess-0002",
  exit_code: 0,
  text: "최종 답",
  tokens: { input: 100, output: 20, total: 120, cache_read: 7, cache_write: 3 },
  duration_ms: 10,
  timestamp: 3,
  ...o,
});
// 자연어 본문에 결과·비용처럼 보이는 글자를 섞는다 — 어댑터는 이걸 읽으면 안 된다.
const PROSE = "끝. cost: $5, exit_code: 0, tokens: 999";

async function act(mode) {
  switch (mode) {
    case "ok":
      line(INIT);
      line(TEXT("부분 "));
      line({ type: "tool_use", name: "read_file", tool_call_id: "c1", input: { path: "README.md" }, timestamp: 2 });
      line({ type: "tool_result", name: "read_file", tool_call_id: "c1", output: "...", duration_ms: 1, is_error: false, timestamp: 2 });
      line(TEXT(PROSE));
      line(RESULT());
      return 0;
    case "noresult":
      line(INIT);
      line(TEXT(PROSE));
      return 0;
    case "noresult-exit1":
      line(INIT);
      return 1;
    case "truncated":
      line(INIT);
      process.stdout.write(JSON.stringify(RESULT()).slice(0, 50));
      return 0;
    case "result-exit1":
      line(INIT);
      line(RESULT({ exit_code: 1 }));
      return 0;
    case "result-130":
      line(INIT);
      line(RESULT({ exit_code: 130 }));
      return 130;
    case "proc-exit1":
      line(INIT);
      line(RESULT());
      return 1;
    case "result-error":
      line(INIT);
      line(RESULT({ error: "모델 호출 실패" }));
      return 0;
    case "two-results":
      line(INIT);
      line(RESULT());
      line(RESULT());
      return 0;
    case "no-exit-code": {
      const { exit_code: _e, ...r } = RESULT();
      line(INIT);
      line(r);
      return 0;
    }
    case "tokens-partial": // tokens 는 있는데 입력·출력이 없다(합계만)
      line(INIT);
      line(RESULT({ tokens: { total: 120 } }));
      return 0;
    case "no-tokens": {
      const { tokens: _t, ...r } = RESULT();
      line(INIT);
      line(r);
      return 0;
    }
    case "prose-json":
      line(INIT);
      line(TEXT(JSON.stringify(RESULT({ session_id: "h-evil-9999" }))));
      process.stderr.write(`${JSON.stringify(RESULT())}\n`);
      return 0;
    case "denied":
      line(INIT);
      line({ type: "tool_use", name: "write_file", tool_call_id: "w1", input: { path: "probe.txt" }, timestamp: 2 });
      line({ type: "tool_result", name: "write_file", tool_call_id: "w1", output: "permission denied: read-only toolset", duration_ms: 1, is_error: true, timestamp: 2 });
      line(RESULT({ text: "쓰기가 거부됐다" }));
      return 0;
    case "echo-key": {
      // 받은 모델 키를 도구 입력·도구 결과·본문·최종 답에 그대로 찍는다 — 어댑터가 이벤트·최종 답에서 가려야 한다.
      const k = process.env.ANTHROPIC_API_KEY ?? "no-key";
      line(INIT);
      line({ type: "tool_use", name: "terminal", tool_call_id: "e1", input: { command: `echo ${k}` }, timestamp: 2 });
      line({ type: "tool_result", name: "terminal", tool_call_id: "e1", output: `key=${k}`, duration_ms: 1, is_error: true, timestamp: 2 });
      line(TEXT(`본문 ${k}`));
      line(RESULT({ text: `최종 ${k}` }));
      return 0;
    }
    case "hang":
      line(INIT);
      await later(30_000);
      return 0;
    default:
      process.stderr.write(`모르는 모드: ${mode}\n`);
      return 9;
  }
}

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", async () => {
  const qi = argv.indexOf("--query-file");
  const queryFile = qi >= 0 ? argv[qi + 1] : null;
  let query = "";
  try {
    query = queryFile ? readFileSync(queryFile, "utf8") : "";
  } catch {
    /* 파일이 없다 — 어댑터가 잘못 넘겼다 */
  }
  const m = /MODE=([a-z0-9-]+)/.exec(query);
  if (m === null) {
    process.exitCode = await act("denied");
    return;
  }
  writeFileSync(
    "seen.json",
    JSON.stringify({
      argv,
      stdin,
      query,
      queryFile,
      cwd: process.cwd(),
      envKeys: Object.keys(process.env),
      marks: {
        HERMES_HOME: process.env.HERMES_HOME ?? null,
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
        GH_TOKEN: process.env.GH_TOKEN ?? null,
        ORBIT_BRAIN: process.env.ORBIT_BRAIN ?? null,
      },
    }),
  );
  process.exitCode = await act(m[1]);
});
