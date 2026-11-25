// 에이전트 프로파일 - 로컬 AI 리뷰를 맡길 CLI. 명령줄은 안전 문자 화이트리스트로만 만든다:
// 웹 요청·이슈 텍스트·diff 같은 바깥 글이 셸 명령에 끼어들 수 없다(셸은 Windows 의 `.cmd` 설치 때문에 쓴다).
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { forwardBlockReason, subscriptionTokenAllowed } from "./secrets.ts";

export type AgentProfile = {
  name: string;
  /** 실행 파일 이름(PATH 에서 찾음) 또는 절대 경로. */
  cli: string;
  /** 고정 인자들. 마지막에 `REVIEW_ENTRY` 한 줄이 붙는다. */
  argv: string[];
  /** 리뷰에 기록할 모델 이름(CLI 가 알려 주지 않으므로 설정한 값). 모르면 null. */
  model: string | null;
  /** 부모 환경에서 에이전트에게 명시적으로 넘길 변수 이름(인증 키 등). 기본은 하나도 안 넘긴다. */
  env: string[];
  timeoutSec: number;
  /**
   * 답을 어떤 모양으로 읽는가. text = stdout 전체가 답(사용량 모름) · claude-json = `claude --output-format json` 결과 JSON 하나 ·
   * codex-jsonl = `codex exec --json` 이벤트 줄들. 토큰·금액은 구조화 출력에서만 읽는다(자연어에서 긁지 않는다).
   */
  output: AgentOutput;
};

export const AGENT_OUTPUTS = ["text", "claude-json", "codex-jsonl"] as const;
export type AgentOutput = (typeof AGENT_OUTPUTS)[number];

export class AgentsError extends Error {}

export const AGENTS_FILE = "agents.json";

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
// 따옴표·% ^ & | < > ` $ ; ( ) ! 줄바꿈은 없다 - cmd.exe 와 sh 어느 쪽에서도 메타문자가 되지 않는 글자만.
const SAFE_ARG = /^[A-Za-z0-9_@+=:,./\\ -]{1,200}$/;
const BARE_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * 내장 프로파일. 읽기 전용 플래그는 기본값일 뿐이다(CLI 버전마다 다를 수 있다) - 틀리면 agents.json 으로 같은 이름을 덮어쓴다.
 * 구조화 출력 플래그(`--json`·`--output-format json`)는 사용량(토큰)을 알려고 붙인다 - 읽기 전용 플래그는 그대로다.
 * 2026-10-15 실측: codex-cli 0.162.1 `exec --json` · Claude Code 2.1.300 `--output-format json`(빈 임시 폴더 + prompt.md, 둘 다 종료 0).
 * claude 는 보이는 도구를 Read 하나로 줄이고(--tools) 사용자 계정 도구를 싣지 않는다(CLAUDE_REVIEW_ISOLATION) - codex 의 격리는 부를 때마다 이 판에서 확인한다(review.ts, #42).
 */
export const BUILTIN_AGENTS: Readonly<Record<string, Omit<AgentProfile, "name">>> = {
  codex: { cli: "codex", argv: ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check"], model: null, env: [], timeoutSec: 900, output: "codex-jsonl" },
  claude: {
    cli: "claude",
    argv: ["--tools=Read", "--allowedTools=Read", "--disallowedTools=Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch", "--output-format", "json", "-p"],
    model: null,
    env: [],
    timeoutSec: 900,
    output: "claude-json",
  },
};

/**
 * claude 리뷰 에이전트에 늘 붙이는 인자(#42) - 설정 파일의 허용 규칙·훅·env·플러그인(--restricted)과 사용자 MCP 서버(--strict-mcp-config, 메일·트래커처럼
 * 사용자 계정으로 바깥에 닿는 도구)를 싣지 않는다. 두뇌 칸과 같은 규칙(src/brains/claude.ts). 프로파일에 같은 글자가 있어도 늘 앞에 붙인다 - 다른 옵션의
 * 값일 수 있어서다(#42 Codex r3). 그래서 내장 프로파일 argv 에는 적지 않는다.
 */
export const CLAUDE_REVIEW_ISOLATION = ["--restricted", "--strict-mcp-config"] as const;

/** 실행 파일 이름으로 본 에이전트 집안 - Orbit 이 사용자 계정 도구를 끄는 법을 아는 CLI 만. 다른 CLI 는 프로파일 주인의 몫이다. */
export function agentFamily(cli: string): "claude" | "codex" | null {
  const base = (cli.split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  return base === "claude" ? "claude" : base === "codex" ? "codex" : null;
}

/** 리뷰 실행기가 허용하는 Windows 샌드박스 선택 - 정확한 첫 한 쌍만 해당한다. */
export const usesUnelevatedSandbox = (p: AgentProfile): boolean => agentFamily(p.cli) === "codex" && p.argv[0] === "-c" && p.argv[1] === "windows.sandbox=unelevated";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new AgentsError(`${where}: 모르는 키 ${k}`);
}

function safeArg(v: unknown, where: string): string {
  if (typeof v !== "string" || !SAFE_ARG.test(v) || v.endsWith("\\")) {
    throw new AgentsError(`${where}: 안전하지 않은 인자예요. 영문과 숫자, 공백, 기호 _ @ + = : , . / \\ - 만 200자까지 쓸 수 있어요. 백슬래시로 끝나면 안 돼요`);
  }
  return v;
}

function parseOne(name: string, v: unknown): AgentProfile {
  const where = `agents.${name}`;
  if (!isObj(v)) throw new AgentsError(`${where}: 객체여야 해요`);
  onlyKeys(v, ["cli", "argv", "model", "env", "timeoutSec", "output"], where);
  const cli = safeArg(v.cli, `${where}.cli`);
  if (cli.startsWith("-")) throw new AgentsError(`${where}.cli: -로 시작할 수 없어요`);
  if (/[\\/]/.test(cli) ? !isAbsolute(cli) : !BARE_COMMAND.test(cli)) {
    throw new AgentsError(`${where}.cli: 이름만(PATH 에서 찾음) 또는 절대 경로여야 해요`);
  }
  const argvIn = v.argv ?? [];
  if (!Array.isArray(argvIn) || argvIn.length > 32) throw new AgentsError(`${where}.argv: 32개까지의 문자열 배열이어야 해요`);
  const argv = argvIn.map((a, i) => safeArg(a, `${where}.argv[${i}]`));
  const model = v.model ?? null;
  if (model !== null && (typeof model !== "string" || !MODEL.test(model))) throw new AgentsError(`${where}.model: 안전한 모델 이름이어야 해요`);
  const envIn = v.env ?? [];
  if (!Array.isArray(envIn) || envIn.length > 8) throw new AgentsError(`${where}.env: 변수 이름 배열(최대 8개)이어야 해요`);
  const env = envIn.map((n, i) => {
    if (typeof n !== "string" || !ENV_NAME.test(n)) throw new AgentsError(`${where}.env[${i}]: 대문자 변수 이름이어야 해요`);
    const blocked = forwardBlockReason(n);
    if (blocked !== null && !subscriptionTokenAllowed(n, { cli })) throw new AgentsError(`${where}.env[${i}]: ${blocked}`);
    return n;
  });
  const timeoutSec = v.timeoutSec ?? 600;
  if (typeof timeoutSec !== "number" || !Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 3600) {
    throw new AgentsError(`${where}.timeoutSec: 10~3600 사이 정수여야 해요`);
  }
  // 모양을 적지 않으면 평문(text) - 모르는 모양에서 사용량을 지어내지 않는다. 모르는 값은 거절한다.
  const output = v.output ?? "text";
  if (typeof output !== "string" || !(AGENT_OUTPUTS as readonly string[]).includes(output)) throw new AgentsError(`${where}.output: ${AGENT_OUTPUTS.join("·")} 중 하나여야 해요`);
  return { name, cli, argv, model: model as string | null, env, timeoutSec, output: output as AgentOutput };
}

export type AgentsFile = { agents: AgentProfile[]; defaultName: string | null };

/** agents.json 을 엄격히 읽는다. 모르는 키·안전하지 않은 값이 하나라도 있으면 통째로 거절한다. */
export function parseAgents(text: string): AgentsFile {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new AgentsError(`${AGENTS_FILE} 가 JSON 이 아니에요: ${(e as Error).message}`);
  }
  if (!isObj(v)) throw new AgentsError(`${AGENTS_FILE}: 객체여야 해요`);
  onlyKeys(v, ["schemaVersion", "agents", "default"], AGENTS_FILE);
  if (v.schemaVersion !== 0) throw new AgentsError(`${AGENTS_FILE}: schemaVersion 은 0 이어야 해요`);
  if (!isObj(v.agents)) throw new AgentsError(`${AGENTS_FILE}: agents 는 객체여야 해요`);
  const names = Object.keys(v.agents);
  if (names.length < 1 || names.length > 16) throw new AgentsError(`${AGENTS_FILE}: 에이전트는 1~16개여야 해요`);
  const agents = names.map((n) => {
    if (!NAME.test(n)) throw new AgentsError(`${AGENTS_FILE}: 에이전트 이름이 올바르지 않아요: ${n}`);
    return parseOne(n, (v.agents as Record<string, unknown>)[n]);
  });
  const def = v.default ?? null;
  if (def !== null && (typeof def !== "string" || !names.includes(def))) throw new AgentsError(`${AGENTS_FILE}: default 는 agents 안의 이름이어야 해요`);
  return { agents, defaultName: def as string | null };
}

export type Agents = { byName: Map<string, AgentProfile>; defaultName: string };

/** 내장 프로파일 + 설정 폴더의 agents.json(같은 이름이면 설정이 이긴다). 설정 파일이 틀렸으면 던진다. */
export function loadAgents(home: string): Agents {
  const byName = new Map<string, AgentProfile>();
  for (const [name, p] of Object.entries(BUILTIN_AGENTS)) byName.set(name, { name, ...p, argv: [...p.argv], env: [...p.env] });
  let defaultName = "codex";
  const file = join(home, AGENTS_FILE);
  if (existsSync(file)) {
    const parsed = parseAgents(readFileSync(file, "utf8"));
    for (const a of parsed.agents) byName.set(a.name, a);
    if (parsed.defaultName !== null) defaultName = parsed.defaultName;
  }
  return { byName, defaultName };
}

/** 사람이 읽는 에이전트 이름이 가리키는 프로파일. 이름을 안 주면 기본. */
export function pickAgent(agents: Agents, name: string | undefined): AgentProfile | undefined {
  return agents.byName.get(name ?? agents.defaultName);
}

/** 에이전트에게 주는 첫 마디 - 고정 문장이다(diff·이슈 글은 들어가지 않는다). */
export const REVIEW_ENTRY = "Read the file prompt.md in the current directory and follow it exactly. Reply with only the JSON object it asks for.";

// Windows(cmd): 공백이 있을 때만 큰따옴표. POSIX(sh): 작은따옴표로 모두 감싼다 - 화이트리스트에 작은따옴표가 없고, 백슬래시도 글자 그대로 남는다.
const quote = (a: string, win: boolean): string => (win ? (a.includes(" ") ? `"${a}"` : a) : `'${a}'`);

/** 셸에 넘길 한 줄. 모든 조각이 위 화이트리스트를 통과했으므로 메타문자가 없다. */
export function commandLineOf(p: AgentProfile, platform: NodeJS.Platform = process.platform): string {
  return [p.cli, ...p.argv, REVIEW_ENTRY].map((a) => quote(a, platform === "win32")).join(" ");
}
