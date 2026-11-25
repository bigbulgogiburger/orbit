import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { AgentsError, BUILTIN_AGENTS, REVIEW_ENTRY, commandLineOf, loadAgents, parseAgents, pickAgent } from "../../src/runner/agents.ts";
import { cleanupAll, tmp } from "./helpers.ts";

after(cleanupAll);

const file = (agents: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ schemaVersion: 0, agents, ...extra });
const ok = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ cli: "codex", argv: ["exec", "--sandbox", "read-only"], ...extra });

test("정상: 모든 칸을 적은 프로파일을 읽는다(기본값은 채운다)", () => {
  const a = parseAgents(file({ mine: ok({ model: "gpt-x.1", env: ["MY_KEY"], timeoutSec: 120 }), plain: { cli: "claude" } }, { default: "mine" }));
  assert.equal(a.defaultName, "mine");
  const mine = a.agents.find((x) => x.name === "mine");
  assert.deepEqual(mine, { name: "mine", cli: "codex", argv: ["exec", "--sandbox", "read-only"], model: "gpt-x.1", env: ["MY_KEY"], timeoutSec: 120, output: "text" });
  const plain = a.agents.find((x) => x.name === "plain");
  assert.deepEqual(plain, { name: "plain", cli: "claude", argv: [], model: null, env: [], timeoutSec: 600, output: "text" });
});

test("내장 프로파일(codex·claude)도 같은 안전 검사를 통과한다", () => {
  const all = Object.fromEntries(Object.entries(BUILTIN_AGENTS).map(([name, p]) => [name, { cli: p.cli, argv: p.argv, env: p.env, timeoutSec: p.timeoutSec, output: p.output }]));
  const parsed = parseAgents(file(all));
  assert.deepEqual(parsed.agents.map((a) => a.name).sort(), ["claude", "codex"]);
  assert.deepEqual(Object.fromEntries(parsed.agents.map((a) => [a.name, a.output])), { claude: "claude-json", codex: "codex-jsonl" });
});

test("내장 프로파일: 읽기 전용 플래그는 그대로 두고 구조화 출력 플래그만 더한다(사용량을 알려고)", () => {
  const { codex, claude } = BUILTIN_AGENTS;
  assert.ok(codex !== undefined && claude !== undefined);
  assert.equal(codex.output, "codex-jsonl");
  assert.deepEqual(codex.argv, ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check"]);
  assert.equal(claude.output, "claude-json");
  // 보이는 도구는 Read 하나(#42). 사용자 계정 도구를 싣지 않는 --restricted·--strict-mcp-config 는 리뷰가 부를 때 늘 앞에 붙인다(review-isolation.test.ts - #42 r3)
  assert.deepEqual(claude.argv, ["--tools=Read", "--allowedTools=Read", "--disallowedTools=Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch", "--output-format", "json", "-p"]);
  assert.equal(claude.argv.at(-1), "-p", "첫 마디(프롬프트)가 -p 바로 뒤에 붙는다");
});

test("output: 적지 않으면 평문(text), text·claude-json·codex-jsonl 는 받는다", () => {
  for (const output of ["text", "claude-json", "codex-jsonl"]) assert.equal(parseAgents(file({ a: ok({ output }) })).agents[0]?.output, output);
  assert.equal(parseAgents(file({ a: ok() })).agents[0]?.output, "text", "모양을 모르면 평문 - 사용량은 모름");
});

test("reject: 모르는 output 값은 거절한다(모르는 모양에서 사용량을 지어내지 않게)", () => {
  for (const output of ["json", "jsonl", "TEXT", "claude", "stream-json", "", 1, true, ["text"]]) {
    assert.throws(() => parseAgents(file({ a: ok({ output }) })), AgentsError, JSON.stringify(output));
  }
});

test("reject: 모르는 키·틀린 모양은 통째로 거절한다", () => {
  const bad: [string, string][] = [
    ["JSON 아님", "not json"],
    ["배열", "[]"],
    ["schemaVersion 1", JSON.stringify({ schemaVersion: 1, agents: { a: ok() } })],
    ["모르는 최상위 키", file({ a: ok() }, { extra: 1 })],
    ["agents 가 배열", file([ok()])],
    ["에이전트 0개", file({})],
    ["대문자 이름", file({ Codex: ok() })],
    ["모르는 프로파일 키", file({ a: ok({ shell: "bash" }) })],
    ["cli 없음", file({ a: { argv: [] } })],
    ["default 가 없는 이름", file({ a: ok() }, { default: "b" })],
    ["argv 가 배열 아님", file({ a: ok({ argv: "exec" }) })],
    ["argv 33개", file({ a: ok({ argv: Array.from({ length: 33 }, () => "x") }) })],
    ["model 이상함", file({ a: ok({ model: "a b;c" }) })],
    ["env 소문자", file({ a: ok({ env: ["my_key"] }) })],
    ["env 9개", file({ a: ok({ env: Array.from({ length: 9 }, (_, i) => `K${i}`) }) })],
    ["env 호스트 토큰", file({ a: ok({ env: ["GITHUB_TOKEN"] }) })],
    ["env Orbit 토큰", file({ a: ok({ env: ["ORBIT_SESSION"] }) })],
    ["env 모르는 비밀", file({ a: ok({ env: ["MY_SERVICE_TOKEN"] }) })],
    ["timeout 너무 짧음", file({ a: ok({ timeoutSec: 1 }) })],
    ["timeout 너무 김", file({ a: ok({ timeoutSec: 99999 }) })],
    ["timeout 소수", file({ a: ok({ timeoutSec: 30.5 }) })],
  ];
  for (const [name, text] of bad) assert.throws(() => parseAgents(text), AgentsError, name);
});

test("reject: 셸 메타문자·따옴표·줄바꿈이 든 명령 조각은 거절한다(명령 주입 차단)", () => {
  const evil = ["a;b", "a&b", "a|b", "a`b`", "$(x)", "${X}", 'a"b', "a'b", "a%PATH%", "a^b", "a>b", "a<b", "a!b", "a(b)", "a\nb", "a\tb", "~/x", "a\\"];
  for (const e of evil) {
    assert.throws(() => parseAgents(file({ a: ok({ argv: [e] }) })), AgentsError, `argv ${JSON.stringify(e)}`);
    assert.throws(() => parseAgents(file({ a: { cli: e } })), AgentsError, `cli ${JSON.stringify(e)}`);
  }
});

test("reject: cli 는 이름만(PATH) 또는 절대 경로 - 상대 경로·옵션 모양은 거절한다", () => {
  for (const cli of ["./codex", "bin/codex", "..\\codex", "-codex", "-p"]) assert.throws(() => parseAgents(file({ a: { cli } })), AgentsError, cli);
  parseAgents(file({ a: { cli: "codex" } }));
  parseAgents(file({ a: { cli: process.platform === "win32" ? "C:\\Program Files\\x\\codex.exe" : "/usr/bin/codex" } }));
});

test("명령줄: Windows 는 공백이 든 조각만 큰따옴표로, POSIX 는 모든 조각을 작은따옴표로 감싸고 마지막에 고정 첫 마디를 붙인다", () => {
  const a = parseAgents(file({ a: { cli: "codex", argv: ["exec", "--sandbox", "read-only", "back\\slash"] } })).agents[0];
  assert.ok(a !== undefined);
  // 플랫폼을 인자로 받아 어느 OS 에서도 두 갈래를 모두 시험한다.
  assert.equal(commandLineOf(a, "win32"), `codex exec --sandbox read-only back\\slash "${REVIEW_ENTRY}"`);
  assert.equal(commandLineOf(a, "linux"), `'codex' 'exec' '--sandbox' 'read-only' 'back\\slash' '${REVIEW_ENTRY}'`);
  const weak = { ...a, argv: ["-c", "windows.sandbox=unelevated", ...a.argv] };
  assert.equal(commandLineOf(weak, "win32"), `codex -c windows.sandbox=unelevated exec --sandbox read-only back\\slash "${REVIEW_ENTRY}"`);
  assert.equal(commandLineOf(weak, "linux"), `'codex' '-c' 'windows.sandbox=unelevated' 'exec' '--sandbox' 'read-only' 'back\\slash' '${REVIEW_ENTRY}'`);
  const spaced = parseAgents(file({ a: { cli: process.platform === "win32" ? "C:\\Program Files\\x\\codex.exe" : "/opt/my tools/codex" } })).agents[0];
  assert.ok(spaced !== undefined);
  assert.match(commandLineOf(spaced, "win32"), /^"[^"]+codex(\.exe)?" "Read the file prompt\.md/);
  assert.match(commandLineOf(spaced, "linux"), /^'[^']+codex(\.exe)?' 'Read the file prompt\.md/);
  // 첫 마디는 diff·이슈 글이 들어갈 자리가 없다 - 고정 문장이다.
  assert.equal(/[;&|`$"%^<>]/.test(REVIEW_ENTRY), false);
});

test("loadAgents: 설정 파일이 없으면 내장 둘, 있으면 같은 이름은 설정이 이긴다, 틀리면 던진다", () => {
  const home = tmp("orbit-home-");
  const none = loadAgents(home);
  assert.deepEqual([...none.byName.keys()].sort(), ["claude", "codex"]);
  assert.equal(none.defaultName, "codex");

  writeFileSync(join(home, "agents.json"), file({ codex: { cli: "mycodex", argv: ["run"] }, extra: { cli: "node" } }, { default: "extra" }));
  const merged = loadAgents(home);
  assert.equal(merged.byName.get("codex")?.cli, "mycodex");
  assert.equal(merged.byName.get("claude")?.cli, "claude");
  assert.equal(merged.defaultName, "extra");
  assert.equal(pickAgent(merged, undefined)?.name, "extra");
  assert.equal(pickAgent(merged, "claude")?.name, "claude");
  assert.equal(pickAgent(merged, "nope"), undefined);

  writeFileSync(join(home, "agents.json"), file({ a: ok({ argv: ["a;b"] }) }));
  assert.throws(() => loadAgents(home), AgentsError);
});
