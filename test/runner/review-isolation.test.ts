// 리뷰 에이전트 격리(#42) — 사용자 계정 도구(MCP 서버·앱·플러그인·브라우저 기능)를 리뷰 에이전트에게 싣지 않는다. 두뇌 칸과 같은 규칙이다.
// codex 는 이 판의 목록을 읽어 끄고 다시 읽어 확인한다 — 확인하지 못하면 부르지 않는다(reject:). claude 는 --restricted·--strict-mcp-config 를 늘 붙인다.
// 이 앞 인자는 지침 지문에 들지 않는다(사용자 MCP 서버 목록이 바뀌었다고 리뷰가 오래됨이 되지 않게).
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { BUILTIN_AGENTS, CLAUDE_REVIEW_ISOLATION, REVIEW_ENTRY, agentFamily, commandLineOf, loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { type ReviewOutcome, runReview } from "../../src/runner/review.ts";
import { instructionsFingerprint } from "../../src/runner/review-parse.ts";
import { CLAUDE_SAMPLE, CODEX_SAMPLE, cleanupAll, commit, initRepo, tmp } from "./helpers.ts";

after(cleanupAll);

const FAKE = fileURLToPath(new URL("./fake-agent-family.mjs", import.meta.url));
const CODEX_ARGV = [...(BUILTIN_AGENTS.codex?.argv ?? [])];

/** 이름이 claude·codex 인 가짜 CLI(fake-agent-family.mjs) — 그 폴더가 설정(cfg.json)·기록(seen.json) 자리다. */
function fakeFamily(flavor: "claude" | "codex", cfg: Record<string, unknown>): { cli: string; dir: string } {
  const dir = tmp(`orbit-fam-${flavor}-`);
  writeFileSync(join(dir, "cfg.json"), JSON.stringify({ out: flavor === "codex" ? CODEX_SAMPLE : CLAUDE_SAMPLE, ...cfg }));
  if (process.platform === "win32") {
    const cli = join(dir, `${flavor}.cmd`);
    writeFileSync(cli, `@"${process.execPath}" "${FAKE}" "${dir}" %*\r\n`);
    return { cli, dir };
  }
  const cli = join(dir, flavor);
  writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "${dir}" "$@"\n`);
  chmodSync(cli, 0o755);
  return { cli, dir };
}

type Scenario = { dir: string; base: string; head: string; home: string };

function scenario(profile: Record<string, unknown>): Scenario {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { x: profile }, default: "x" }));
  return { dir, base, head, home };
}

const go = (s: Scenario): Promise<ReviewOutcome> => runReview({ repoDir: s.dir, home: s.home, env: { ...process.env }, base: s.base, head: s.head });

function reviewOf(o: ReviewOutcome) {
  assert.equal(o.kind, "review", o.kind === "refused" ? `${o.code}: ${o.message}` : "");
  if (o.kind !== "review") throw new Error("unreachable");
  return o;
}

const seen = (dir: string): string[] => JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as string[];

test("codex 리뷰 에이전트: 사용자 MCP 서버를 하나씩 끄고 이 판에 있는 앱·플러그인·컴퓨터 제어를 끈 뒤 부른다 - 끈 인자는 지침 지문에 들지 않는다", async () => {
  // code-review 는 꺼진 채 보이는 플러그인 서버(설정 파일에 없음) — 이것까지 -c 로 끄면 실제 codex 는 설정을 거절한다(2026-10-15 실측).
  const f = fakeFamily("codex", { servers: ["gh", "mail"], pluginOff: ["code-review"], features: ["apps", "plugins", "computer_use", "shell_tool"] });
  const s = scenario({ cli: f.cli, argv: CODEX_ARGV, output: "codex-jsonl" });
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  const argv = seen(f.dir);
  const ex = argv.indexOf("exec");
  assert.ok(ex > 0, "격리 인자가 exec 앞에 없다");
  const head = argv.slice(0, ex).join(" ");
  for (const n of ["gh", "mail"]) assert.ok(head.includes(`-c mcp_servers.${n}.enabled=false`), `MCP 서버 ${n} 를 켠 채로 불렀다`);
  for (const x of ["apps", "plugins", "computer_use"]) assert.ok(head.includes(`--disable ${x}`), `${x} 를 켠 채로 불렀다`);
  assert.equal(head.includes("shell_tool"), false, "끌 목록에 없는 기능을 껐다");
  assert.equal(head.includes("code-review"), false, "이미 꺼진 서버를 -c 로 건드렸다(실제 codex 는 거절한다)");
  assert.deepEqual(argv.slice(ex, ex + CODEX_ARGV.length), CODEX_ARGV, "프로파일 인자가 그대로 뒤에 와야 한다");
  const profile = pickAgent(loadAgents(s.home), "x");
  assert.ok(profile !== undefined);
  assert.equal(argv.at(-1), REVIEW_ENTRY);
  assert.equal(readFileSync(o.logPath, "utf8").split("\n").find((line) => line.startsWith("$ ")), `$ ${commandLineOf({ ...profile, argv: argv.slice(0, -1) }, process.platform)}`);
  assert.equal(o.review.subject.instructionsFingerprint, instructionsFingerprint(profile), "사용자 MCP 목록이 지침 지문에 들었다");
});

test("ORB89 r2: agents.json 의 unelevated 한 쌍은 safeArg 를 통과하고 격리 인자 뒤·exec 앞의 전역 옵션으로 실행된다", async () => {
  const f = fakeFamily("codex", { servers: ["gh"], features: ["apps", "plugins"] });
  const mine = ["-c", "windows.sandbox=unelevated", ...CODEX_ARGV];
  const s = scenario({ cli: f.cli, argv: mine, output: "codex-jsonl" });
  const parsed = pickAgent(loadAgents(s.home), "x");
  assert.ok(parsed);
  assert.deepEqual(parsed?.argv, mine, "프로필의 safeArg 검사가 안내한 인자를 거절했다");
  const o = reviewOf(await go(s));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  const argv = seen(f.dir), exec = argv.indexOf("exec"), pair = argv.indexOf("windows.sandbox=unelevated");
  assert.deepEqual(argv.slice(exec - 2, exec), ["-c", "windows.sandbox=unelevated"]);
  assert.equal(argv.filter((a) => a === "windows.sandbox=unelevated").length, 1);
  assert.equal(pair, exec - 1);
  const isolation = argv.slice(0, exec - 2);
  assert.deepEqual(isolation, ["-c", "mcp_servers.gh.enabled=false", "--disable", "apps", "--disable", "plugins"]);
  assert.deepEqual(argv.slice(exec, exec + CODEX_ARGV.length), CODEX_ARGV, "읽기 전용·JSON 인자가 바뀌었다");
  assert.equal(argv.at(-1), REVIEW_ENTRY);
  assert.equal(readFileSync(o.logPath, "utf8").split("\n").find((line) => line.startsWith("$ ")), `$ ${commandLineOf({ ...parsed, argv: argv.slice(0, -1) }, process.platform)}`);
});

test("ORB89 r2 reject: unelevated 예외는 맨 앞의 고정 한 쌍뿐 - 다른 값·표기·중복·추가 설정으로 격리를 풀 수 없다", async () => {
  const prefix = ["-c", "windows.sandbox=unelevated"];
  for (const argv of [
    ["-c", "windows.sandbox=elevated", ...CODEX_ARGV],
    ["-c", "windows.sandbox=disabled", ...CODEX_ARGV],
    ["--config", "windows.sandbox=unelevated", ...CODEX_ARGV],
    ["-cwindows.sandbox=unelevated", ...CODEX_ARGV],
    [...CODEX_ARGV, ...prefix],
    [...prefix, ...prefix, ...CODEX_ARGV],
    [...prefix, "-c", "mcp_servers.gh.enabled=true", ...CODEX_ARGV],
    [...prefix, "--enable", "apps", ...CODEX_ARGV],
    [...prefix, ...CODEX_ARGV, "--add-dir", "C:/somewhere"],
  ]) {
    const f = fakeFamily("codex", { servers: ["gh"], features: ["apps"] });
    const o = reviewOf(await go(scenario({ cli: f.cli, argv, output: "codex-jsonl" })));
    assert.equal(o.review.status, "not-run", argv.join(" "));
    assert.equal(existsSync(join(f.dir, "seen.json")), false, argv.join(" "));
  }
});

test("reject: codex 의 MCP 목록을 못 읽거나, 끄기가 먹지 않거나, 서버 이름이 이상하면 리뷰 에이전트를 부르지 않는다(not-run, 사용량 없음)", async () => {
  for (const cfg of [{ failMcp: true, servers: ["gh"] }, { ignoreOverrides: true, servers: ["gh"] }, { servers: ["a;b"] }]) {
    const f = fakeFamily("codex", { features: ["apps"], ...cfg });
    const o = reviewOf(await go(scenario({ cli: f.cli, argv: CODEX_ARGV, output: "codex-jsonl" })));
    assert.equal(o.review.status, "not-run", JSON.stringify(cfg));
    assert.match(o.review.notRunReason ?? "", /사용자 계정 도구를 끄지 못해/, JSON.stringify(cfg));
    assert.equal(o.spend, null, `부르지 않았는데 사용량이 있다: ${JSON.stringify(cfg)}`);
    assert.equal(existsSync(join(f.dir, "seen.json")), false, `리뷰 에이전트를 불렀다: ${JSON.stringify(cfg)}`);
  }
});

test("claude 리뷰 에이전트: 설정 파일의 허용 규칙·훅·플러그인과 사용자 MCP 서버를 싣지 않는 인자를 늘 앞에 붙인다 - 내장은 Read 하나만 보인다", async () => {
  const mine = ["--output-format", "json", "-p"];
  const f = fakeFamily("claude", {});
  const o = reviewOf(await go(scenario({ cli: f.cli, argv: mine, output: "claude-json" })));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  assert.deepEqual(seen(f.dir).slice(0, CLAUDE_REVIEW_ISOLATION.length + mine.length), [...CLAUDE_REVIEW_ISOLATION, ...mine]);

  // 내장 프로파일도 같은 길 — 앞 인자 + 보이는 도구 Read 하나.
  const builtin = BUILTIN_AGENTS.claude?.argv ?? [];
  const b = fakeFamily("claude", {});
  reviewOf(await go(scenario({ cli: b.cli, argv: [...builtin], output: "claude-json" })));
  assert.deepEqual(seen(b.dir).slice(0, CLAUDE_REVIEW_ISOLATION.length + builtin.length), [...CLAUDE_REVIEW_ISOLATION, ...builtin]);
  assert.ok(builtin.includes("--tools=Read"), "내장 claude 에 --tools=Read 가 없다");
  assert.equal(builtin.some((a) => a.startsWith("--mcp-config")), false);
});

test("reject: 격리 글자가 프로파일의 다른 옵션 값이어도(--append-system-prompt --restricted) 이미 격리됐다고 보지 않고 앞에 붙인다(#42 Codex r3)", async () => {
  const mine = ["--append-system-prompt", "--restricted", "--output-format", "json", "-p"];
  const f = fakeFamily("claude", {});
  const o = reviewOf(await go(scenario({ cli: f.cli, argv: mine, output: "claude-json" })));
  assert.equal(o.review.status, "succeeded", o.review.notRunReason ?? "");
  assert.deepEqual(seen(f.dir).slice(0, CLAUDE_REVIEW_ISOLATION.length + mine.length), [...CLAUDE_REVIEW_ISOLATION, ...mine], "값으로 쓰인 --restricted 를 격리로 보고 앞 인자를 뺐다");

  const g = fakeFamily("claude", {});
  reviewOf(await go(scenario({ cli: g.cli, argv: ["--strict-mcp-config", "--restricted", "--output-format", "json", "-p"], output: "claude-json" })));
  assert.deepEqual(seen(g.dir).slice(0, CLAUDE_REVIEW_ISOLATION.length), [...CLAUDE_REVIEW_ISOLATION], "프로파일에 같은 글자가 있다고 앞 인자를 뺐다");
});

test("agentFamily: 실행 파일 이름(경로·확장자·대소문자 무시)으로만 집안을 본다 - 다른 CLI 는 끄는 법을 모른다(null)", () => {
  const cases: [string, "claude" | "codex" | null][] = [
    ["codex", "codex"],
    ["C:\\x\\Codex.CMD", "codex"],
    ["/usr/local/bin/codex", "codex"],
    ["claude.exe", "claude"],
    ["C:\\Program Files\\nodejs\\claude.cmd", "claude"],
    ["node", null],
    ["mycodex", null],
    ["codex-wrapper", null],
    ["claude.sh", null],
  ];
  for (const [cli, want] of cases) assert.equal(agentFamily(cli), want, cli);
});

test("reject: 프로파일 인자가 끈 설정·도구를 다시 켜거나 폴더를 넓힐 수 있으면(codex -c·--config·--enable·-p·--cd, claude --mcp-config·--settings·--add-dir) 리뷰 에이전트를 부르지 않는다(#42 Codex r2)", async () => {
  const cases: ["claude" | "codex", string[]][] = [
    ["codex", ["-c", "mcp_servers.gh.enabled=true", ...CODEX_ARGV]],
    ["codex", ["--config=mcp_servers.gh.enabled=true", ...CODEX_ARGV]],
    ["codex", ["--enable", "apps", ...CODEX_ARGV]],
    ["codex", [...CODEX_ARGV, "-p", "loose"]],
    ["codex", [...CODEX_ARGV, "--cd", "C:/somewhere"]],
    ["claude", ["--mcp-config", "x.json", "--output-format", "json", "-p"]],
    ["claude", ["--settings=s.json", "--output-format", "json", "-p"]],
    ["claude", ["--add-dir", "C:/somewhere", "--output-format", "json", "-p"]],
  ];
  for (const [flavor, argv] of cases) {
    const f = fakeFamily(flavor, { servers: ["gh"], features: ["apps"] });
    const o = reviewOf(await go(scenario({ cli: f.cli, argv, output: flavor === "codex" ? "codex-jsonl" : "claude-json" })));
    assert.equal(o.review.status, "not-run", argv.join(" "));
    assert.match(o.review.notRunReason ?? "", /프로파일 인자/, argv.join(" "));
    assert.equal(o.spend, null);
    assert.equal(existsSync(join(f.dir, "seen.json")), false, `격리를 되돌릴 수 있는 인자로 불렀다: ${argv.join(" ")}`);
  }
  // 비슷하지만 다른 인자는 막지 않는다(--strict-mcp-config 는 끄는 쪽, -m 은 모델).
  const ok = fakeFamily("claude", {});
  assert.equal(reviewOf(await go(scenario({ cli: ok.cli, argv: ["--strict-mcp-config", "--output-format", "json", "-p"], output: "claude-json" }))).review.status, "succeeded");
});
