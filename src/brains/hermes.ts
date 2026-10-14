// hermes 두뇌 — `hermes [--profile <이름>] chat --query-file <임시 파일> --format stream-json --in <작업공간>`. stdin 은 닫는다.
// 이벤트(역분석 docs/research/hermes-paperclip/codex-rea-hermes.md): system/init → text·tool_use·tool_result → result(정확히 하나 — exit_code·text·tokens·error?).
// 권위는 result 하나와 프로세스 종료 코드를 함께 본다 — 둘 다 0 이고 error 가 없을 때만 completed. result 가 없거나 둘 이상이거나 잘리면 unparseable.
// `--yolo`·`-z`·`--accept-hooks` 는 어떤 설정으로도 붙지 않는다(승인 우회). 모델·프로바이더는 CLI 플래그로 주지 않는다 —
// 비TTY 에서 `-m` 은 비싼 모델 가드에 걸린다. 전용 HERMES_HOME(그 안 config.yaml)을 options.hermesHome 으로 가리킨다.
// 비용: stream-json 에는 금액이 없다 → 늘 unpriced(사용량은 result.tokens).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { brainEnv, maskFor } from "./env.ts";
import { SAFE_ARG, runStream, versionOf, which } from "./stream.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainEvent, type BrainProbe, type BrainProfile, type BrainRun, emptyRun } from "./types.ts";

const SESSION = /^[A-Za-z0-9_-]{4,80}$/;
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TOOLSET = /^[a-z][a-z0-9_-]{0,39}$/;
/** 어떤 경로로도 hermes 인자에 들어가면 안 되는 플래그(승인·훅 우회). 시험이 이 목록으로 막는다. */
export const HERMES_FORBIDDEN = ["--yolo", "-z", "--accept-hooks"] as const;

export type HermesOptions = { profile: string | null; hermesHome: string | null; maxTurns: number | null; runBudgetSec: number | null; toolsets: string[] };

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** profile.options 를 엄격히 읽는다. 모르는 모양이면 오류(돌리지 않는다). argv 는 `--profile <이름>` 하나만 받는다. */
export function hermesOptions(p: Pick<BrainProfile, "options">): HermesOptions | { error: string } {
  const o = p.options;
  let profile: string | null = null;
  if (o.argv !== undefined) {
    const a = o.argv;
    const okEmpty = Array.isArray(a) && a.length === 0;
    const okProfile = Array.isArray(a) && a.length === 2 && a[0] === "--profile" && typeof a[1] === "string" && PROFILE_NAME.test(a[1]);
    if (!okEmpty && !okProfile) return { error: "hermes 의 argv 는 [\"--profile\", \"<이름>\"] 만 받는다" };
    if (okProfile) profile = a[1] as string;
  }
  let hermesHome: string | null = null;
  if (o.hermesHome !== undefined) {
    if (typeof o.hermesHome !== "string" || !isAbsolute(o.hermesHome) || !SAFE_ARG.test(o.hermesHome)) return { error: "hermesHome 은 안전한 글자로 된 절대 경로여야 한다" };
    hermesHome = o.hermesHome;
  }
  if (o.maxTurns !== undefined && !isInt(o.maxTurns, 1, 200)) return { error: "maxTurns 는 1~200 정수" };
  if (o.runBudgetSec !== undefined && !isInt(o.runBudgetSec, 10, 14_400)) return { error: "runBudgetSec 는 10~14400 정수" };
  let toolsets: string[] = [];
  if (o.toolsets !== undefined) {
    if (!Array.isArray(o.toolsets) || o.toolsets.length > 20 || !o.toolsets.every((t) => typeof t === "string" && TOOLSET.test(t))) return { error: "toolsets 는 영어 소문자 이름 20개 이하 목록" };
    toolsets = o.toolsets as string[];
  }
  return { profile, hermesHome, maxTurns: (o.maxTurns as number | undefined) ?? null, runBudgetSec: (o.runBudgetSec as number | undefined) ?? null, toolsets };
}

/** 실제로 띄울 인자. 모델·프로바이더 플래그와 금지 플래그는 만들지 않는다. */
export function hermesArgs(o: HermesOptions, queryFile: string, cwd: string, resume: string | null | undefined): string[] {
  const args = o.profile === null ? [] : ["--profile", o.profile];
  args.push("chat", "--query-file", queryFile, "--format", "stream-json", "--in", cwd);
  if (o.maxTurns !== null) args.push("--max-turns", String(o.maxTurns));
  if (o.runBudgetSec !== null) args.push("--run-budget", String(o.runBudgetSec));
  if (o.toolsets.length > 0) args.push("--toolsets", o.toolsets.join(","));
  // `--resume` 은 ID 말고 `latest`(가장 최근 세션 — 다른 프로젝트 것일 수 있다)도 받는다 — 두뇌 출력에서 온 값이 그 글자면 이어 가지 않는다.
  if (resume !== null && resume !== undefined && SESSION.test(resume) && resume.toLowerCase() !== "latest") args.push("--resume", resume);
  return args;
}

type Acc = { session: string | null; model: string | null; results: Record<string, unknown>[]; text: string; events: number };

const short = (v: unknown, n: number): string => {
  let s: string;
  try {
    s = typeof v === "string" ? v : JSON.stringify(v) ?? "";
  } catch {
    s = "";
  }
  // 잘렸으면 표시한다 — 읽기 전용 확인 시험이 잘린 도구 이벤트(두뇌가 정한 글자를 다 볼 수 없음)를 증거로 치지 않게.
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

export function parseHermesLine(line: string, acc: Acc, emit: (e: BrainEvent) => void): void {
  const o = JSON.parse(line) as Record<string, unknown>;
  if (typeof o !== "object" || o === null) throw new Error("JSON 객체가 아니다");
  acc.events++;
  const at = new Date().toISOString();
  switch (o.type) {
    case "system":
      if (o.subtype === "init") {
        if (typeof o.session_id === "string") acc.session = o.session_id;
        if (typeof o.model === "string") acc.model = o.model;
        emit({ kind: "init", text: `session ${acc.session ?? "?"}`, at });
      } else emit({ kind: "other", text: `system ${short(o.subtype, 40)}`, at });
      break;
    case "text":
      if (typeof o.text === "string") {
        if (acc.text.length < 1_000_000) acc.text += o.text;
        emit({ kind: "text", text: o.text.slice(0, 2000), at });
      }
      break;
    case "tool_use":
      emit({ kind: "tool", text: `${short(o.name, 60) || "tool"} ${short(o.input, 200)}`.trim(), at });
      break;
    case "tool_result":
      if (o.is_error === true) emit({ kind: "error", text: `${short(o.name, 60) || "tool"}: ${short(o.output ?? o.error, 300)}`, at });
      else emit({ kind: "tool", text: `${short(o.name, 60) || "tool"} 결과`, at });
      break;
    case "result":
      acc.results.push(o);
      if (typeof o.session_id === "string") acc.session = o.session_id;
      emit({ kind: "usage", text: "result", at });
      break;
    default:
      emit({ kind: "other", text: short(o.type, 40) || "?", at });
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const hasError = (v: unknown): boolean => v !== undefined && v !== null && v !== "" && v !== false;

export const hermesAdapter: BrainAdapter = {
  kind: "hermes",
  async run(p, task, env): Promise<BrainRun> {
    const o = hermesOptions(p);
    if ("error" in o) return { ...emptyRun("unavailable", `hermes 설정이 틀렸다: ${o.error}`), providerStopped: true };
    const cli = p.cli ?? "hermes";
    const mask = maskFor(env);
    const childEnv = brainEnv(env, p);
    if (o.hermesHome !== null) childEnv.HERMES_HOME = o.hermesHome;
    // 지시는 인자가 아니라 임시 파일로 준다(길이·인코딩·명령줄 끼어들기 방지). 파일은 작업공간 밖 임시 폴더에 두고 끝나면 지운다.
    let dir: string;
    try {
      dir = mkdtempSync(join(tmpdir(), "orbit-hermes-"));
    } catch (e) {
      return { ...emptyRun("unavailable", `임시 폴더를 만들지 못했다: ${(e as Error).message}`), providerStopped: true };
    }
    const queryFile = join(dir, "task.txt");
    try {
      if (!SAFE_ARG.test(queryFile) || !SAFE_ARG.test(task.cwd)) return { ...emptyRun("unavailable", "임시 파일·작업공간 경로에 안전하지 않은 글자가 있다"), providerStopped: true };
      writeFileSync(queryFile, task.prompt, { encoding: "utf8", mode: 0o600 });
      const acc: Acc = { session: null, model: null, results: [], text: "", events: 0 };
      let raw = "";
      const r = await runStream({
        cli,
        args: hermesArgs(o, queryFile, task.cwd, task.resumeSession),
        cwd: task.cwd,
        env: childEnv,
        stdin: "", // 바로 닫는다 — hermes 가 대화형으로 기다리지 않게
        timeoutSec: p.timeoutSec,
        inactivitySec: p.inactivitySec,
        signal: task.signal,
        onSpawn: task.onSpawn,
        onLine: (l) => {
          if (raw.length < 2_000_000) raw += `${l}\n`;
          // 이벤트(화면·실행 기록으로 간다)에도 비밀 값을 가린다 — 도구 입력·출력에 키가 실려 올 수 있다.
          parseHermesLine(l, acc, (e) => task.onEvent?.({ ...e, text: mask(e.text) }));
        },
      });
      const log = mask(`${raw}\n--- stderr ---\n${r.stderr}`);
      if (!r.started) return emptyRun("unavailable", `hermes 를 실행하지 못했다: ${mask(r.stderr).slice(0, 300)}`, log);
      const f = acc.results.length === 1 ? (acc.results[0] as Record<string, unknown>) : null;
      const code = f !== null && typeof f.exit_code === "number" && Number.isInteger(f.exit_code) ? f.exit_code : null;
      const outcome: BrainRun["outcome"] =
        r.ended === "timeout" ? "timeout" : r.ended === "inactivity" ? "inactivity" : r.ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
          : f === null || code === null ? "unparseable" // result 가 없거나·둘 이상이거나·exit_code 가 없으면 읽지 못한 답
            : code === 130 || r.exitCode === 130 ? "cancelled"
              : code === 0 && r.exitCode === 0 && !hasError(f.error) ? "completed"
                : "failed";
      const t = (f?.tokens ?? null) as Record<string, unknown> | null;
      const usage = t === null || typeof t !== "object" ? null : { in: num(t.input), out: num(t.output), cacheRead: num(t.cache_read), cacheWrite: num(t.cache_write) };
      const why =
        acc.results.length > 1 ? `result 이벤트가 ${acc.results.length}개다(하나여야 한다)`
          : f === null ? "result 이벤트가 없다(잘렸거나 끝까지 못 갔다)"
            : code === null ? "result 에 exit_code 가 없다"
              : hasError(f.error) ? `hermes: ${short(f.error, 300)}`
                : `hermes: result.exit_code ${code} · 프로세스 종료 코드 ${String(r.exitCode)}`;
      return {
        outcome,
        exitCode: r.exitCode,
        signal: r.signal,
        finalText: mask(typeof f?.text === "string" ? f.text : acc.text),
        events: acc.events,
        usage,
        usageComplete: usage !== null,
        cost: { usd: null, status: "unpriced" },
        providerStopped: r.closed && r.treeStopped ? true : "unknown",
        sessionKey: acc.session,
        model: acc.model,
        error: outcome === "completed" ? null : r.ended !== "exit" ? `끝남: ${r.ended}` : mask(why),
        log,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  },
  probe(p, env): BrainProbe {
    const at = new Date().toISOString();
    const o = hermesOptions(p);
    if ("error" in o) return { status: "fail", checks: [{ code: "CONFIG", level: "error", message: `hermes 설정이 틀렸다: ${o.error}` }], version: null, at };
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "hermes";
    const path = which(cli, childEnv);
    if (path === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `${cli} 를 PATH 에서 찾지 못했다 (Hermes Agent 를 설치하세요 — Python 3.10+)` }], version: null, at };
    const version = versionOf(cli, childEnv);
    const checks: BrainProbe["checks"] = [
      { code: "INSTALLED", level: "info", message: `${cli} 설치됨: ${path}${version === null ? "" : ` (${version})`}` },
      { code: "CREDENTIALS", level: "warn", message: "hermes 는 자체 자격 증명(HERMES_HOME 의 .env 등)을 읽는다 — Orbit 이 넘기지 않은 키로도 모델을 부를 수 있다" },
      { code: "NETWORK", level: "warn", message: "이 두뇌는 hermes 설정의 모델 제공자로 작업 내용을 보낸다(외부 전송)" },
      { code: "COST", level: "info", message: "hermes stream-json 에는 금액이 없다 — 비용은 unpriced(토큰 수만)" },
    ];
    checks.push(
      o.hermesHome === null
        ? { code: "HOME", level: "warn", message: "전용 HERMES_HOME 이 없다 — 사용자 기본 설정(~/.hermes)을 그대로 쓴다. options.hermesHome 으로 Orbit 전용 폴더를 가리키세요" }
        : { code: "HOME", level: "info", message: `HERMES_HOME: ${o.hermesHome}${o.profile === null ? "" : ` · 프로필 ${o.profile}`}` },
    );
    if (p.model !== null) checks.push({ code: "MODEL", level: "warn", message: "모델은 CLI 플래그로 넘기지 않는다(비대화형 가드) — HERMES_HOME/config.yaml 에 적으세요. 프로필의 model 은 쓰이지 않는다" });
    if (p.permission === "read-only") checks.push({ code: "READ_ONLY", level: "warn", message: "hermes 의 읽기 전용은 HERMES_HOME 설정(toolsets·승인 규칙)에 달렸다 — 읽기 전용 확인 시험(음성 프로브)으로 증명하기 전에는 믿지 않는다" });
    return { status: version === null ? "warn" : "pass", checks, version, at };
  },
};
