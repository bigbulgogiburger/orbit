// hermes 두뇌 — `hermes [--profile <이름>] chat --query-file <임시 파일> --format stream-json --in <작업공간>`. stdin 은 닫는다.
// 이벤트(역분석 docs/research/hermes-paperclip/codex-rea-hermes.md): system/init → text·tool_use·tool_result → result(정확히 하나 — exit_code·text·tokens·error?).
// 권위는 result 하나와 프로세스 종료 코드를 함께 본다 — 둘 다 0 이고 error 가 없을 때만 completed. result 가 없거나 둘 이상이거나 잘리면 unparseable.
// `--yolo`·`-z`·`--accept-hooks` 는 어떤 설정으로도 붙지 않는다(승인 우회). 모델·프로바이더는 CLI 플래그로 주지 않는다 —
// 비TTY 에서 `-m` 은 비싼 모델 가드에 걸린다. 전용 HERMES_HOME(그 안 config.yaml)을 options.hermesHome 으로 가리킨다.
// 비용: stream-json 에는 금액이 없다 → 늘 unpriced(사용량은 result.tokens).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { brainEnv } from "./env.ts";
import { maskSecrets, maskTruncatedOutput, secretValues } from "../runner/secrets.ts";
import { brainEvents, brainOutput, cutEvidence, publicBrainProbe, publicBrainRun } from "./output.ts";
import { DIRECT_ARG, SAFE_ARG, insideCommandWrap, launchOf, runStream, versionOfAsync, which } from "./stream.ts";
import { type BrainAdapter, stageForLocation } from "./registry.ts";
import { type BrainEvidence, type BrainEvent, type BrainProbe, type BrainProfile, type BrainRun, emptyRun } from "./types.ts";

// 첫 글자는 영문·숫자 — 세션 자리로 `--accept-hooks`·`--yolo…` 같은 플래그가 들어오지 못하게.
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{3,79}$/;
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
    // 인자가 아니라 환경(HERMES_HOME)으로 간다 — 한글 사용자 폴더도 받되 따옴표·셸 특수 문자·제어 문자는 받지 않는다.
    if (typeof o.hermesHome !== "string" || !isAbsolute(o.hermesHome) || !DIRECT_ARG.test(o.hermesHome)) return { error: "hermesHome 은 절대 경로여야 하고 따옴표·셸 특수 문자는 쓸 수 없다" };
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

/** 실제로 띄울 인자. 모델·프로바이더 플래그와 금지 플래그는 만들지 않는다. queryFile·cwd 는 hermesPaths 가 고른 글자(절대·상대·`.`)다. */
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

const shellSafe = (a: string): boolean => SAFE_ARG.test(a) && !a.endsWith("\\");
const directSafe = (a: string): boolean => DIRECT_ARG.test(a) && !a.endsWith("\\");

/**
 * 지시 파일·작업공간을 hermes 인자로 어떻게 적을지 고른다(한글·공백 경로 — Windows 사용자 이름·폴더).
 *  · 실행 장소 감싸개(docker·ssh) 안: 지금처럼 절대 경로를 안전 문자(ASCII)로만 — 장소가 경로를 그쪽 것으로 바꿔 끼운다.
 *  · 셸 없이 띄울 때(.exe·Windows 밖): 절대 경로 그대로 — 한글·공백은 되고 셸 메타문자·따옴표는 안 된다.
 *  · cmd.exe 로 띄울 때(.cmd·.bat 래퍼): 인자는 ASCII 안전 문자만. 작업공간이 안 되면 `--in .`(작업공간은 띄울 때의 현재 폴더로 준다),
 *    지시 파일은 절대 경로가 안 되면 작업공간 기준 상대 경로(한글 사용자 폴더처럼 앞부분이 같으면 나머지가 ASCII 다). 둘 다 안 되면 HOLD(이유를 정확히).
 *    8.3 짧은 이름은 쓰지 않는다 — 한국어 로캘은 짧은 이름에도 한글이 남는다(2026-10-15 실측: `한글 시험` → `한글시~1`).
 */
export function hermesPaths(cli: string, env: Record<string, string>, queryFile: string, cwd: string, wrapped = insideCommandWrap(), mask: (s: string) => string = (s) => s): { query: string; in: string } | { hold: string } {
  if (wrapped) return shellSafe(queryFile) && shellSafe(cwd) ? { query: queryFile, in: cwd } : { hold: "임시 파일·작업공간 경로에 안전하지 않은 글자가 있다(실행 장소로 넘기는 경로는 ASCII 안전 문자만)" };
  if (launchOf(cli, env).mode === "direct") {
    if (!directSafe(cwd)) return { hold: mask(`작업공간 경로에 따옴표·셸 특수 문자(% & ( ) ! 등)가 있어 hermes 에 넘길 수 없다: ${cwd}`).slice(-200) };
    if (!directSafe(queryFile)) return { hold: mask(`임시 폴더(TEMP) 경로에 따옴표·셸 특수 문자(% & ( ) ! 등)가 있어 지시 파일을 넘길 수 없다: ${queryFile}`).slice(-200) };
    return { query: queryFile, in: cwd };
  }
  const rel = relative(cwd, queryFile);
  const query = shellSafe(queryFile) ? queryFile : !isAbsolute(rel) && shellSafe(rel) ? rel : null;
  if (query === null)
    return {
      hold:
        "hermes 실행 파일이 .cmd·.bat 래퍼라 cmd.exe 로 띄워야 해서 인자에 한글 같은 ASCII 밖 글자를 넣을 수 없는데, 지시 파일의 임시 폴더(TEMP)를 작업공간 기준 상대 경로로도 ASCII 로 적을 수 없다 — " +
        "hermes 를 .exe 로 설치(pip·uv·pipx)하거나 TEMP·TMP 를 ASCII 폴더로 바꾸세요",
    };
  return { query, in: shellSafe(cwd) ? cwd : "." };
}

type Acc = { session: string | null; model: string | null; results: Record<string, unknown>[]; text: string; events: number; textTruncated?: boolean };

const render = (v: unknown): string => {
  try {
    return typeof v === "string" ? v : JSON.stringify(v) ?? "";
  } catch {
    return "";
  }
};

export function parseHermesLine(line: string, acc: Acc, emit: (e: BrainEvent) => void, mask: (s: string) => string = (s) => s, evidence?: (e: BrainEvidence) => void): void {
  const publish = brainEvents(emit, mask, evidence);
  emit = publish;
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
      } else {
        const raw = cutEvidence(render(o.subtype), 40);
        publish({ kind: "other", text: cutEvidence(mask(`system ${render(o.subtype)}`), 47).rawText, at }, { ...raw, rawText: `system ${raw.rawText}` });
      }
      break;
    case "text":
      if (typeof o.text === "string") {
        if (acc.text.length < 1_000_000) acc.text += o.text;
        else acc.textTruncated = true;
        publish({ kind: "text", text: mask(o.text).slice(0, 2000), at }, cutEvidence(o.text, 2000));
      }
      break;
    case "tool_use": {
      const name = cutEvidence(render(o.name), 60), input = cutEvidence(render(o.input), 200);
      publish({ kind: "tool", text: cutEvidence(mask(`${render(o.name) || "tool"} ${render(o.input)}`).trim(), Math.min((render(o.name) || "tool").length, 60) + 201).rawText, at },
        { rawText: `${name.rawText || "tool"} ${input.rawText}`.trim(), truncated: name.truncated || input.truncated });
      break;
    }
    case "tool_result": {
      const name = cutEvidence(render(o.name), 60), output = cutEvidence(render(o.output ?? o.error), 300);
      if (o.is_error === true) publish({ kind: "error", text: cutEvidence(mask(`${render(o.name) || "tool"}: ${render(o.output ?? o.error)}`), Math.min((render(o.name) || "tool").length, 60) + 302).rawText, at },
        { rawText: `${name.rawText || "tool"}: ${output.rawText}`, truncated: name.truncated || output.truncated });
      else publish({ kind: "tool", text: cutEvidence(mask(`${render(o.name) || "tool"} 결과`), 63).rawText, at },
        { rawText: `${name.rawText || "tool"} 결과`, truncated: name.truncated });
      break;
    }
    case "result":
      acc.results.push(o);
      if (typeof o.session_id === "string") acc.session = o.session_id;
      emit({ kind: "usage", text: "result", at });
      break;
    default: {
      const raw = cutEvidence(render(o.type), 40);
      publish({ kind: "other", text: cutEvidence(mask(render(o.type)), 40).rawText || "?", at }, { ...raw, rawText: raw.rawText || "?" });
    }
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** 토큰 수로 읽을 수 있는 값인가 — 입력·출력 토큰이 없으면 사용량을 0 으로 지어내지 않고 "모름"(null)으로 둔다(예산은 모름을 통과로 보지 않는다). */
const known = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;
const hasError = (v: unknown): boolean => v !== undefined && v !== null && v !== "" && v !== false;

export const hermesAdapter: BrainAdapter = {
  kind: "hermes",
  run: publicBrainRun(async (p, task, env): Promise<BrainRun> => {
    const o = hermesOptions(p);
    if ("error" in o) return { ...emptyRun("unavailable", `hermes 설정이 틀렸다: ${o.error}`), providerStopped: true };
    const cli = p.cli ?? "hermes";
    const secrets = secretValues(env);
    const mask = (s: string): string => maskSecrets(s, secrets);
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
      const at = hermesPaths(cli, childEnv, queryFile, task.cwd, insideCommandWrap(), mask);
      if ("hold" in at) return { ...emptyRun("unavailable", at.hold), providerStopped: true };
      writeFileSync(queryFile, task.prompt, { encoding: "utf8", mode: 0o600 });
      // 실행 장소(docker·ssh)에서 돌면 지시 파일을 그쪽에서 읽을 수 있는 경로로 옮긴다(#41). 이 PC 면 그대로.
      let queryArg: string;
      try {
        queryArg = await stageForLocation(at.query);
      } catch (e) {
        return { ...emptyRun("unavailable", `지시 파일을 실행 장소로 옮기지 못했다: ${(e as Error).message}`), providerStopped: true };
      }
      const acc: Acc = { session: null, model: null, results: [], text: "", events: 0 };
      const output = brainOutput(secrets);
      const r = await runStream({
        cli,
        args: hermesArgs(o, queryArg, at.in, task.resumeSession),
        cwd: task.cwd,
        env: childEnv,
        stdin: "", // 바로 닫는다 — hermes 가 대화형으로 기다리지 않게
        timeoutSec: p.timeoutSec,
        inactivitySec: p.inactivitySec,
        signal: task.signal,
        onSpawn: task.onSpawn,
        onOutput: output.onOutput,
        onLine: (l) => {
          // 이벤트(화면·실행 기록으로 간다)에도 비밀 값을 가린다 — 도구 입력·출력에 키가 실려 올 수 있다.
          parseHermesLine(l, acc, (e) => task.onEvent?.(e), mask, task.onEvidence);
        },
      });
      const log = output.log(r);
      const stderr = output.stderr(r);
      if (!r.started) return emptyRun("unavailable", mask(`hermes 를 실행하지 못했다: ${stderr}`).slice(0, 340), log);
      const f = acc.results.length === 1 ? (acc.results[0] as Record<string, unknown>) : null;
      const code = f !== null && typeof f.exit_code === "number" && Number.isInteger(f.exit_code) ? f.exit_code : null;
      const outcome: BrainRun["outcome"] =
        r.ended === "timeout" ? "timeout" : r.ended === "inactivity" ? "inactivity" : r.ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
          : f === null || code === null ? "unparseable" // result 가 없거나·둘 이상이거나·exit_code 가 없으면 읽지 못한 답
            : code === 130 || r.exitCode === 130 ? "cancelled"
              : code === 0 && r.exitCode === 0 && !hasError(f.error) ? "completed"
                : "failed";
      const t = (f?.tokens ?? null) as Record<string, unknown> | null;
      const usage = t === null || typeof t !== "object" || !known(t.input) || !known(t.output) ? null : { in: num(t.input), out: num(t.output), cacheRead: num(t.cache_read), cacheWrite: num(t.cache_write) };
      const why =
        acc.results.length > 1 ? `result 이벤트가 ${acc.results.length}개다(하나여야 한다)`
          : f === null ? "result 이벤트가 없다(잘렸거나 끝까지 못 갔다)"
            : code === null ? "result 에 exit_code 가 없다"
              : hasError(f.error) ? cutEvidence(mask(`hermes: ${render(f.error)}`), 308).rawText
                : `hermes: result.exit_code ${code} · 프로세스 종료 코드 ${String(r.exitCode)}`;
      task.onFinalText?.(typeof f?.text === "string" ? f.text : acc.text);
      return {
        outcome,
        exitCode: r.exitCode,
        signal: r.signal,
        finalText: typeof f?.text === "string" ? mask(f.text) : acc.textTruncated ? maskTruncatedOutput(acc.text, secrets) : mask(acc.text),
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
  }),
  probe: publicBrainProbe(async (p, env): Promise<BrainProbe> => {
    const secrets = secretValues(env);
    const at = new Date().toISOString();
    const o = hermesOptions(p);
    if ("error" in o) return { status: "fail", checks: [{ code: "CONFIG", level: "error", message: `hermes 설정이 틀렸다: ${o.error}` }], version: null, at };
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "hermes";
    const path = which(cli, childEnv);
    if (path === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `PATH 에서 ${cli} 실행 파일을 찾지 못했어요 (Hermes Agent 를 설치하세요 — Python 3.10+)` }], version: null, at };
    const version = await versionOfAsync(cli, childEnv, (s) => maskSecrets(s, secrets));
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
  }),
};
