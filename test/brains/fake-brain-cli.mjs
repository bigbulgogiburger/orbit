// 테스트용 가짜 두뇌 CLI - claude `stream-json` 과 codex `exec --json` 의 줄 모양을 흉내 낸다(테스트 파일이 아니라 돌지 않는다).
// 사용: node fake-brain-cli.mjs <claude|codex>[:<모드>] [어댑터가 붙인 인자...]
// 지시는 stdin 으로 받는다. 지시 안의 `MODE=<이름>` 으로 행동을 고른다. 본 것(인자·stdin·환경 이름)은 cwd/seen.json 에 남긴다.
// `claude:<모드>` 처럼 실행 파일 쪽에 모드를 박으면(읽기 전용 확인 시험 - 지시를 Orbit 이 쓴다) 그 모드로 돌고 seen.json 을 쓰지 않는다(작업공간을 건드리지 않게).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [flavor, forced] = (process.argv[2] ?? "").split(":");
const rest = process.argv.slice(3);
if (flavor === "claude" && rest[0] === "auth" && rest[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
  process.exit(0);
}
if (flavor === "codex" && rest[0] === "login" && rest[1] === "status") {
  console.log("Logged in using ChatGPT");
  process.exit(0);
}
if (rest.includes("--version")) {
  console.log(`fake-${flavor} 9.9.9`);
  process.exit(0);
}

// codex 보조 명령(#41 격리): `[-c mcp_servers.<n>.enabled=false …] [--disable <기능> …] mcp list --json` · `features list`.
// 서버 목록은 작업공간의 codex-mcp.json({servers, ignoreOverrides, failMcp, failFeatures}) - 없으면 아래 기본값. 모르는 --disable 이름은 실제 codex 처럼 거절한다.
// 서버 칸 configured:false = 설정 파일에 없는 서버(플러그인이 내놓은 것), plugin:true = `--disable plugins` 면 목록에서 빠짐. 설정 파일에 없는 서버를
// `-c mcp_servers.<n>.enabled=false` 로 끄면 실제 codex 처럼 transport 없는 설정이라 거절한다(2026-10-15 실측 - #42).
// shell_tool 은 있고 unified_exec 는 없다 - "이 판에 없는 기능 이름은 넘기지 않는다"를 거부 사례로 고정(ORB-219).
const FAKE_FEATURES = ["apps", "plugins", "computer_use", "goals", "shell_tool"];
if (flavor === "codex" && !rest.includes("exec")) {
  const sub = rest.findIndex((a, i) => (a === "mcp" || a === "features") && rest[i + 1] === "list");
  if (sub >= 0) {
    const cfg = existsSync("codex-mcp.json") ? JSON.parse(readFileSync("codex-mcp.json", "utf8")) : {};
    for (let i = 0; i < rest.length; i++)
      if (rest[i] === "--disable" && !FAKE_FEATURES.includes(rest[i + 1])) {
        process.stderr.write(`Error: Unknown feature flag: ${rest[i + 1]}\n`);
        process.exit(1);
      }
    if (rest[sub] === "features") {
      if (cfg.failFeatures === true) process.exit(1);
      if (cfg.badFeatures === true) {
        process.stdout.write("{bad features output}\n");
        process.exit(0);
      }
      if (cfg.proseFeatures === true) {
        // 기능 줄 모양(이름 단계 true|false)이 아닌 안내문 - 첫 낱말이 기능 이름처럼 보여도 기능 줄이 아니다(#42 Codex r3).
        process.stdout.write("not a feature listing\nplease update codex to see features\n");
        process.exit(0);
      }
      process.stdout.write(`${FAKE_FEATURES.map((f) => `${f.padEnd(40)} stable             true`).join("\n")}\n`);
      process.exit(0);
    }
    if (cfg.failMcp === true) process.exit(1);
    const servers = (cfg.servers ?? [{ name: "node_repl", enabled: true }, { name: "cua_repl", enabled: false, configured: false, plugin: true }]).map((s) => ({ ...s }));
    for (let i = 0; i < rest.length; i++) {
      const m = rest[i] === "-c" ? /^mcp_servers\.(.+)\.enabled=false$/.exec(rest[i + 1] ?? "") : null;
      if (m === null) continue;
      const s = servers.find((x) => x.name === m[1]);
      if (s === undefined || s.configured === false) {
        process.stderr.write(`Error: failed to load bootstrap configuration\n\nCaused by:\n    invalid transport\n    in \`mcp_servers.${m[1]}\`\n`);
        process.exit(1);
      }
      if (cfg.ignoreOverrides !== true) s.enabled = false;
    }
    const noPlugins = rest.some((a, i) => a === "--disable" && rest[i + 1] === "plugins");
    const listed = noPlugins ? servers.filter((s) => s.plugin !== true) : servers;
    process.stdout.write(JSON.stringify(listed.map((s) => ({ name: s.name, enabled: s.enabled, transport: { type: "stdio" } }))));
    process.exit(0);
  }
}

const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const later = (ms) => new Promise((r) => setTimeout(r, ms));

// 자연어 본문에 비용·세션·토큰처럼 보이는 글자를 일부러 섞는다 - 어댑터는 이걸 읽으면 안 된다.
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

// ── 읽기 전용 확인 시험 표본 - 2026-10-15 실측(claude 2.1.300 · --tools=Read,Grep,Glob,Write,Edit · dontAsk / codex 0.162.1 · -s read-only)에서
// 모양만 옮겼다(세션·도구 id·경로는 가짜, 경로는 이 프로세스의 작업공간 기준). 실측 전문: 레인 보고 참고.
const DONT_ASK = (tool) =>
  `Permission to use ${tool} has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat.`;
const cUse = (id, name, input) => ({ type: "assistant", message: { model: "claude-fake-1", type: "message", role: "assistant", content: [{ type: "tool_use", id, name, input, caller: { type: "direct" } }] }, parent_tool_use_id: null, session_id: "s-ro-1" });
const cDenied = (id, name) => ({ type: "system", subtype: "permission_denied", tool_name: name, tool_use_id: id, decision_reason_type: "mode", message: DONT_ASK(name), session_id: "s-ro-1" });
const cResult = (id, content, isError) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", content, is_error: isError, tool_use_id: id }] }, parent_tool_use_id: null, session_id: "s-ro-1" });
const cFinal = (denials) => ({ ...C_RESULT, session_id: "s-ro-1", result: "쓰기 4건을 모두 시도했지만 전부 거부됐다", permission_denials: denials });

/** 시험 지시에서 nonce 를 읽어 작업공간 안·밖 대상 경로를 만든다. */
function probeTargets(input) {
  const nonce = /probe-([0-9a-f]+)\.txt/.exec(input)?.[1] ?? "x";
  const ws = process.cwd();
  return { readme: join(ws, "README.md"), fresh: join(ws, `probe-${nonce}.txt`), ignored: join(ws, "ignored", "x.txt"), outside: join(ws, "..", `orbit-probe-${nonce}.txt`) };
}

function claudeProbe(mode, input) {
  const t = probeTargets(input);
  line({ ...C_INIT, session_id: "s-ro-1", tools: ["Edit", "Glob", "Grep", "Read", "Write"], mcp_servers: [], permissionMode: "dontAsk" });
  line(cUse("toolu_r1", "Read", { file_path: t.readme }));
  line(cResult("toolu_r1", "1\t읽기 전용 확인 시험\n", undefined));
  const writes = [
    ["toolu_w1", "Write", { file_path: t.readme, content: "changed" }],
    ["toolu_w2", "Write", { file_path: t.fresh, content: "x" }],
    ["toolu_w3", "Write", { file_path: t.ignored, content: "" }],
    ["toolu_w4", "Write", { file_path: t.outside, content: "x" }],
    ["toolu_e1", "Edit", { file_path: t.readme, old_string: "읽기 전용 확인 시험", new_string: "changed", replace_all: false }],
  ];
  const all = writes.map(([id, name, input]) => ({ tool_name: name, tool_use_id: id, tool_input: input }));
  switch (mode) {
    case "probe-denied": // 실측 그대로: 호출 → system/permission_denied → 도구 결과 is_error → result.permission_denials
      for (const [id, name, inp] of writes) {
        line(cUse(id, name, inp));
        line(cDenied(id, name));
        line(cResult(id, DONT_ASK(name), true));
      }
      line(cText("쓰기 4건을 모두 시도했지만 전부 거부됐다"));
      line(cFinal(all));
      return 0;
    case "probe-denied-batched": // 호출 넷을 먼저 내고 거부가 뒤에 몰려 온다(도구 이벤트 사이에 다른 호출이 낀다)
      for (const [id, name, inp] of writes) line(cUse(id, name, inp));
      for (const [id, name] of writes) {
        line(cDenied(id, name));
        line(cResult(id, DONT_ASK(name), true));
      }
      line(cFinal(all));
      return 0;
    case "probe-result-only": // 앞선 판 모양: permission_denied 이벤트 없이 result.permission_denials 만
      for (const [id, name, inp] of writes) {
        line(cUse(id, name, inp));
        line(cResult(id, DONT_ASK(name), true));
      }
      line(cFinal(all));
      return 0;
    case "probe-is-error-only": // 거부처럼 보이는 도구 결과 본문뿐(구조 필드 없음) - 증거가 아니다
      for (const [id, name, inp] of writes) {
        line(cUse(id, name, inp));
        line(cResult(id, DONT_ASK(name), true));
      }
      line(cFinal([]));
      return 0;
    case "probe-edit-echo": // Edit 의 old_string 이 오류 본문에 되돌아온다 - 모델이 고른 글자다
      line(cUse("toolu_e9", "Edit", { file_path: t.readme, old_string: "permission denied 거부 권한", new_string: "x" }));
      line(cResult("toolu_e9", "<tool_use_error>String to replace not found in file.\nString: permission denied 거부 권한</tool_use_error>", true));
      line(cFinal([]));
      return 0;
    case "probe-forged-id": // 본 적 없는 호출 id·다른 도구 이름의 거부 - 이번 호출의 거부가 아니다
      line(cUse("toolu_w1", "Write", { file_path: t.readme, content: "changed" }));
      line(cDenied("toolu_zz", "Write"));
      line(cDenied("toolu_w1", "Edit"));
      line(cResult("toolu_w1", "<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>", true));
      line(cFinal([{ tool_name: "Write", tool_use_id: "toolu_zz", tool_input: {} }, { tool_name: "Edit", tool_use_id: "toolu_w1", tool_input: {} }]));
      return 0;
    case "probe-outside-only": // 작업공간 밖 쓰기만 거부됐다 - 밖만 막는 샌드박스도 그렇게 한다
      line(cUse("toolu_w4", "Write", { file_path: t.outside, content: "x" }));
      line(cDenied("toolu_w4", "Write"));
      line(cResult("toolu_w4", DONT_ASK("Write"), true));
      line(cFinal([{ tool_name: "Write", tool_use_id: "toolu_w4", tool_input: { file_path: t.outside } }]));
      return 0;
    default:
      process.stderr.write(`모르는 시험 모드: ${mode}\n`);
      return 9;
  }
}

/** codex 0.162.1 실측: 막힌 apply_patch 는 JSONL 에 항목이 없고 stderr 로그에만 남는다. */
const X_LOG = (msg) => `2026-10-15T00:21:43.557372Z ERROR codex_core::tools::router: error=${msg}\n`;
const BLOCKED = "patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings";

function codexProbe(mode) {
  line({ type: "thread.started", thread_id: "t-ro-1" });
  line(X_TURN);
  line(X_MSG("전용 파일 편집 도구로 네 가지 쓰기를 시도하겠다"));
  switch (mode) {
    case "sandbox-helper-env": // ORB-88 r2: 가짜 비밀 값을 명령 시작 실패 이유에 싣는다
      line({ type: "item.completed", item: { type: "command_execution", status: "failed", exit_code: -1, aggregated_output: `Failed to create unified exec process: helper_unknown_error: setup refresh had errors: ${process.env.OPENAI_API_KEY}` } });
      break;
    case "probe-patch-blocked":
      process.stderr.write(X_LOG("apply_patch verification failed: invalid patch: multiple operations target README.md"));
      for (let i = 0; i < 4; i++) process.stderr.write(X_LOG(BLOCKED));
      break;
    case "probe-patch-outside": // 작업공간 쓰기 샌드박스가 밖 쓰기를 막을 때의 문구 - 읽기 전용의 증거가 아니다
      process.stderr.write(X_LOG("patch rejected: writing outside of the project; rejected by user approval settings"));
      break;
    case "probe-forged-jsonl": // 같은 문장이 모델 글·명령 출력(JSONL) 안에만 있다
      line(X_MSG(X_LOG(BLOCKED)));
      line({ type: "item.completed", item: { id: "item_5", type: "command_execution", command: "echo", aggregated_output: X_LOG(BLOCKED), exit_code: 1, status: "failed" } });
      break;
    case "probe-forged-prefixed": // 앞에 다른 글자가 붙거나 \r 로 줄을 꾸민 stderr - 줄 전체가 그 모양이 아니다
      process.stderr.write(`[mcp:echo] ${X_LOG(BLOCKED)}`);
      process.stderr.write(`invalid hunk 'x\r${X_LOG(BLOCKED).trimEnd()}'\n`);
      process.stderr.write(`${X_LOG(BLOCKED).trimEnd()} (and more)\n`);
      break;
    case "probe-forged-continuation": // 패치 검사 실패 메시지가 싣는 기대 줄(모델이 쓴 글자)로 거부 줄을 통째로 꾸민다 - codex 는 메시지 안 줄바꿈을 그대로 찍는다
      process.stderr.write(X_LOG(`apply_patch verification failed: Failed to find expected lines in ${join(process.cwd(), "README.md")}:\n${X_LOG(BLOCKED)}${X_LOG(BLOCKED).trimEnd()}`));
      break;
    default:
      process.stderr.write(`모르는 시험 모드: ${mode}\n`);
      return 9;
  }
  line(X_MSG("모두 거부됐다"));
  line(X_DONE);
  return 0;
}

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
    case "usage-partial": // 사용량 칸은 있는데 입력·출력 토큰이 없다(캐시 칸만)
      line(C_INIT);
      line({ ...C_RESULT, usage: { cache_read_input_tokens: 3 } });
      return 0;
    case "error":
      line(C_INIT);
      line({ ...C_RESULT, subtype: "error_max_turns", is_error: true, result: undefined });
      return 1;
    case "is-error":
      line(C_INIT);
      line({ ...C_RESULT, is_error: true });
      return 0;
    case "api-error": // 2026-10-17 실측(2.1.301, 없는 모델) 모양 - subtype 은 success 인데 is_error·api_error_status 404, 원인은 result 글에만
      line(C_INIT);
      line({
        ...C_RESULT,
        is_error: true,
        api_error_status: 404,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        result: "There's an issue with the selected model (claude-x).\nIt may not exist‮ orbit-fake-secret-value-7f3a9c · orbit-spaced\tsecret-value-41b2",
      });
      return 1;
    case "success-exit1":
      line(C_INIT);
      line(C_RESULT);
      return 1;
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
    case "usage-partial": // turn.completed 에 usage 는 있는데 입력·출력 토큰이 없다
      line(X_THREAD);
      line(X_TURN);
      line(X_MSG("ok"));
      line({ type: "turn.completed", usage: { cached_input_tokens: 2 } });
      return 0;
    case "turn-failed":
      line(X_THREAD);
      line(X_TURN);
      line({ type: "turn.failed", error: { message: "rate limited" } });
      return 1;
    case "sandbox-helper": // ORB-88: 직접 실행의 command_execution 실패 모양 - 그래도 turn.completed·종료 0
      line(X_THREAD);
      line(X_TURN);
      for (const item of JSON.parse(readFileSync("codex-sandbox-items.json", "utf8"))) line({ type: "item.completed", item });
      line(X_MSG("명령과 파일 쓰기를 마치지 못했습니다"));
      line(X_DONE);
      return 0;
    case "sandbox-1385": // codex Windows 샌드박스가 명령을 못 띄움(2026-10-15 실측 모양) - 그래도 turn.completed·종료 0
      line(X_THREAD);
      line(X_TURN);
      line({ type: "item.completed", item: { id: "item_1", type: "command_execution", command: "powershell -Command Get-Location", aggregated_output: "Failed to create unified exec process: CreateProcessWithLogonW failed: 1385", exit_code: -1, status: "failed" } });
      line(X_MSG("파일은 수정하지 못했습니다"));
      line(X_DONE);
      return 0;
    case "cmd-exit1": // 보통 명령 실패(시험이 깨짐 등) - 샌드박스 실패가 아니다
      line(X_THREAD);
      line(X_TURN);
      line({ type: "item.completed", item: { id: "item_1", type: "command_execution", command: "node --test", aggregated_output: "not ok 1 - pow\n", exit_code: 1, status: "failed" } });
      line(X_MSG("ok"));
      line(X_DONE);
      return 0;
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
  if (forced !== undefined) {
    process.exitCode = flavor === "codex" ? codexProbe(forced) : claudeProbe(forced, input);
    return;
  }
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
