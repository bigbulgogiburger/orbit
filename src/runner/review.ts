// 로컬 AI 리뷰 - 고정한 diff 를 에이전트 CLI 에게 읽기만 시키고, 답을 계약 AiReview 한 장으로 남긴다.
// 읽기 전용을 "플래그를 믿는 것"이 아니라 구조로 보장한다: 에이전트에게는 저장소를 주지 않고, 저장소 밖 빈 임시 폴더에
// prompt.md 한 장만 둔다. 답은 JSON 으로 읽기만 하고 어디서도 실행·적용하지 않는다. 읽지 못한 답은 "지적 없음"이 아니라 실패다.
// 사용량(토큰·금액)은 프로파일의 구조화 출력(claude-json·codex-jsonl - review-output.ts)에서만 읽는다. 평문(text)이면 모름이다.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AiReview, Current } from "../contract/types.ts";
import { codexIsolation } from "../brains/codex.ts";
import { watchCodexTrust } from "../brains/codex-trust.ts";
import { CODEX_WEAK_ISOLATION } from "../brains/types.ts";
import { type AgentProfile, CLAUDE_REVIEW_ISOLATION, agentFamily, commandLineOf, loadAgents, pickAgent, usesUnelevatedSandbox } from "./agents.ts";
import { changeOf } from "./change.ts";
import { type ContextCode, type ContextOptions, type ContextResult, type RepoContext, buildCurrent, readContext } from "./context.ts";
import { diffOfAsync, sha256 } from "./git.ts";
import { runCommand } from "./proc.ts";
import { workSignal } from "../core/drain.ts";
import { type ReviewSpend, UNKNOWN_SPEND, readStructuredOutput } from "./review-output.ts";
import { buildPrompt, instructionsFingerprint, parseReviewOutput } from "./review-parse.ts";
import { type ReviewStatus, reviewStatusOf } from "./review-status.ts";
import { childEnv, forwardBlockReason, outputMasker, maskTruncatedOutput, secretValues, subscriptionTokenAllowed } from "./secrets.ts";
import { saveChange, saveLog, saveReview } from "./store.ts";

export const DEFAULT_MAX_DIFF = 400_000;
const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;

/** 러너 실행 당시의 주의 표시. 저장 계약 AiReview 의 일부가 아니다. */
export type ReviewExecution = { windowsSandbox: "unelevated"; isolationWarning: string };

export type ReviewOptions = {
  repoDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  /** 에이전트 이름(없으면 설정의 기본). */
  agent?: string;
  base?: string;
  head?: string;
  now?: () => Date;
  /** 이 길이(문자)를 넘는 diff 는 리뷰하지 않는다(일부만 본 리뷰가 전체의 "지적 없음"이 되지 않게). */
  maxDiffChars?: number;
  /** 에이전트 stdout·stderr 각각을 이 크기까지만 모은다. 넘으면 실패로 기록한다. */
  maxOutputBytes?: number;
  /** 저장소 맥락 읽기 - 데몬은 같은 함수를 일꾼 스레드에서 돌려 넘긴다(#55). 없으면 여기서 readContext. */
  readContext?: (o: ContextOptions) => ContextResult | Promise<ContextResult>;
  /** 실제 호출에 적용한 약한 격리를 먼저 남긴다(뒤의 기록 저장이 실패해도 run 에서 사라지지 않게). */
  onExecution?: (execution: ReviewExecution) => void;
  /** 리뷰 명령의 첫 표준 출력을 확인한 뒤 부른다. */
  onOutput?: () => void;
  onCodexTrust?: (notice: string) => unknown;
};

export type ReviewRefusalCode = ContextCode | "BAD_AGENTS" | "UNKNOWN_AGENT" | "SECRET_METADATA";

export type ReviewOutcome =
  | { kind: "refused"; code: ReviewRefusalCode; message: string }
  /** spend: 에이전트를 부른 리뷰의 사용량(구조화 출력에서만 - 모르면 usage null), 부르지 않았으면 null. */
  | { kind: "review"; review: AiReview; execution?: ReviewExecution; status: ReviewStatus; reviewPath: string; logPath: string; notes: string[]; spend: ReviewSpend | null };

/** 완료한 리뷰의 실행 당시 주의 표시를 감싼 run 으로 옮긴다. 두뇌 자체의 선택값은 덮어쓰지 않는다. */
export const reviewRunInfo = (review: { execution?: ReviewExecution }): { reviewWindowsSandbox?: "unelevated"; reviewIsolationWarning?: string } =>
  review.execution === undefined ? {} : { reviewWindowsSandbox: review.execution.windowsSandbox, reviewIsolationWarning: review.execution.isolationWarning };

/** 로그·CLI 에 보이는 사용량 한 줄. */
export function spendText(s: ReviewSpend | null): string {
  if (s === null) return "에이전트를 부르지 않음";
  const u = s.usage;
  const tokens = u === null ? "토큰 모름(구조화 출력이 아니거나 읽지 못함)" : `토큰 입력 ${u.in} · 출력 ${u.out} · 캐시 읽기 ${u.cacheRead} · 캐시 쓰기 ${u.cacheWrite}`;
  return `${tokens} · ${s.usd === null ? "금액 모름" : `추정 $${s.usd.toFixed(4)}`}`;
}

const diffFingerprintOf = (diff: string | null): string => (diff === null ? "unknown" : `sha256:${sha256(diff)}`);

/** 지금 값(리뷰가 오래됐는지 판정할 때 쓴다). diff·지침 지문을 실제 값으로 채운다. diff 를 이미 (같은 범위로 지금) 읽었으면 그 값을 준다. */
export async function reviewCurrent(ctx: RepoContext, profile: AgentProfile, diff?: string | null): Promise<Current> {
  return currentForDiff(ctx, profile, diff === undefined ? await diffOfAsync(ctx.top, ctx.baseCommit, ctx.headCommit) : diff);
}

/** 준비가 끝난 diff로 지문을 만든다. 기록을 읽은 뒤 새 비동기 틈을 열지 않는다. */
export function currentForDiff(ctx: RepoContext, profile: AgentProfile, diff: string | null): Current {
  return {
    ...buildCurrent(ctx, "none"),
    diffFingerprint: diffFingerprintOf(diff),
    instructionsFingerprint: instructionsFingerprint(profile),
  };
}

/** PATH 에 그 CLI 가 있는가 - 이벤트 루프를 막지 않는다(#55, Windows `where` 는 수백 ms). */
async function cliExists(cli: string, env: Record<string, string>): Promise<boolean> {
  const signal = workSignal();
  signal?.throwIfAborted();
  if (isAbsolute(cli)) {
    try {
      return statSync(cli).isFile();
    } catch {
      return false;
    }
  }
  return new Promise((res) => {
    execFile(process.platform === "win32" ? "where" : "which", [cli], { env, signal, encoding: "utf8", windowsHide: true }, (err) => res(err === null));
  });
}

/**
 * 리뷰 에이전트에게 사용자 계정 도구를 싣지 않는 앞 인자(#42) - 두뇌 칸과 같은 규칙. claude 는 CLAUDE_REVIEW_ISOLATION, codex 는 사용자 MCP 서버·앱·플러그인·
 * 브라우저 기능을 이 판에서 확인해 끈다(codexIsolation - 꺼진 게 확인되지 않으면 부르지 않는다). 다른 CLI 는 Orbit 이 끄는 법을 모른다(프로파일 주인의 몫).
 * 지침 지문에는 넣지 않는다 - 사용자 MCP 서버 목록이 바뀌었다고 리뷰가 오래됨이 되지 않게.
 */
async function isolationArgs(p: AgentProfile, cwd: string, env: Record<string, string>): Promise<{ args: string[] } | { hold: string }> {
  const family = agentFamily(p.cli);
  if (family === null) return { args: [] };
  // 프로파일 인자는 앞 인자 뒤에 오므로 같은 설정을 다시 켤 수 있다(#42 Codex r2: `-c mcp_servers.x.enabled=true` 가 앞의 끄기를 이겼다) -
  // 설정·도구·폴더를 바꾸는 인자가 있으면 부르지 않는다.
  // ORB-89: 사용자 계정 도구를 다시 켜지 않는 Windows 샌드박스 선택 한 쌍만, 전역 옵션 자리(프로파일 맨 앞)에 허용한다.
  const guarded = usesUnelevatedSandbox(p) ? p.argv.slice(2) : p.argv;
  const bad = guarded.find((a) => REOPEN_FLAGS[family].some((f) => a === f || a.startsWith(`${f}=`) || (/^-[A-Za-z]$/.test(f) && a.startsWith(f))));
  if (bad !== undefined) return { hold: `프로파일 인자 ${bad} 가 Orbit 이 끈 설정·도구를 다시 켜거나 폴더를 넓힐 수 있어요 - agents.json 에서 빼세요` };
  // 프로파일에 같은 글자가 있어도 늘 붙인다 - 다른 옵션의 값일 수 있다(#42 Codex r3: `--append-system-prompt --restricted` 는 격리가 아니다). 두 번 적어도 claude 는 받는다(2026-10-15 실측).
  if (family === "claude") return { args: [...CLAUDE_REVIEW_ISOLATION] };
  return codexIsolation(p.cli, cwd, env);
}

/** 집안별로, 프로파일에 있으면 격리를 되돌릴 수 있는 인자(설정 덮어쓰기·설정 묶음·기능 켜기·MCP·플러그인·다른 폴더). `=` 붙은 꼴·짧은 플래그에 값을 붙인 꼴도 잡는다. */
const REOPEN_FLAGS: Readonly<Record<"claude" | "codex", readonly string[]>> = {
  claude: ["--mcp-config", "--settings", "--setting-sources", "--plugin-dir", "--add-dir"],
  codex: ["-c", "--config", "--enable", "-p", "--profile", "-C", "--cd", "--add-dir"],
};

function newReviewId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return `rev-${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function runReview(opts: ReviewOptions): Promise<ReviewOutcome> {
  workSignal()?.throwIfAborted();
  const parentSecrets = secretValues(opts.env);
  const maskParent = outputMasker(parentSecrets);
  const now = opts.now ?? (() => new Date());
  const read = await (opts.readContext ?? readContext)({ repoDir: opts.repoDir, home: opts.home, base: opts.base, head: opts.head });
  if (!read.ok) return { kind: "refused", code: read.code, message: maskParent(read.message) };
  const ctx = read.ctx;

  let profile: AgentProfile | undefined;
  try {
    profile = pickAgent(loadAgents(opts.home), opts.agent);
  } catch (e) {
    return { kind: "refused", code: "BAD_AGENTS", message: maskParent((e as Error).message) };
  }
  if (profile === undefined) return { kind: "refused", code: "UNKNOWN_AGENT", message: maskParent(`모르는 에이전트: ${opts.agent ?? "(기본)"}. agents.json 에 적거나 codex·claude 를 쓰세요`) };

  const notes: string[] = [];
  if (ctx.baseNote !== null) notes.push(ctx.baseNote);

  // 에이전트에게는 허용 목록 환경만 준다. 인증 키 같은 것은 프로파일이 이름을 적었을 때만 넘어간다.
  const env = childEnv(opts.env);
  const passed: string[] = [];
  for (const name of profile.env) {
    if (forwardBlockReason(name) !== null && !subscriptionTokenAllowed(name, { cli: profile.cli })) continue;
    const key = Object.keys(opts.env).find((k) => k.toUpperCase() === name);
    const value = key === undefined ? undefined : opts.env[key];
    if (value !== undefined) {
      env[name] = value;
      passed.push(value);
    }
  }
  const secrets = [...parentSecrets, ...passed.filter((v) => v.length >= 4)];
  const mask = outputMasker(secrets);
  const secretMetadata = (): ReviewOutcome => ({ kind: "refused", code: "SECRET_METADATA", message: "리뷰 식별자·저장 경로가 비밀과 겹쳐 기록하지 않았어요" });
  // 정체성과 파일 경로는 치환하면 다른 대상을 가리킨다. 기록을 만들기 전에 멈춘다.
  const control = [ctx.top, ...Object.values(ctx.store), ...Object.values(ctx.repo).filter((v): v is string => typeof v === "string"), ctx.baseCommit, ctx.headCommit, ctx.headTree, ctx.patchId];
  if (control.some((s) => mask(s) !== s)) return secretMetadata();

  const diff = await diffOfAsync(ctx.top, ctx.baseCommit, ctx.headCommit);
  const diffFingerprint = diffFingerprintOf(diff);
  // 식별자·지문·실제 저장 경로는 모두 호출 전에 확정한다. 호출 뒤 미호출 거절로 바꾸면 사용량이 사라진다.
  const at = now();
  const id = newReviewId(at);
  const change = (await changeOf(ctx));
  const fingerprint = instructionsFingerprint(profile);
  const recordControl = [id, change.id, change.base.tree, at.toISOString(), diffFingerprint, fingerprint,
    join(ctx.store.reviews, `${ctx.headTree}-${id}.json`), join(ctx.store.logs, `${id}.txt`), join(ctx.store.changes, `${change.id}.json`)];
  if (recordControl.some((s) => mask(s) !== s)) return secretMetadata();
  const maxDiff = opts.maxDiffChars ?? DEFAULT_MAX_DIFF;
  let commandLine = commandLineOf(profile);

  let status: AiReview["status"] = "failed";
  let reason: string | null = null;
  let findings: { required: boolean; text: string }[] = [];
  let stdout = "";
  let stderr = "";
  let exitText = "실행 안 함";
  let spend: ReviewSpend | null = null;
  let execution: ReviewExecution | undefined;

  if (diff === null) {
    status = "not-run";
    reason = "고정 diff 를 만들지 못했어요";
  } else if (diff === "") {
    status = "not-run";
    reason = ctx.baseFallback ? "비교할 base 를 못 찾았어요(--base 로 알려 주세요)" : "변경이 없어요(base 와 head 의 내용이 같아요)";
  } else if (diff.length > maxDiff) {
    status = "not-run";
    reason = `diff 가 너무 커서 리뷰하지 않았어요(${diff.length}자 > ${maxDiff}자)`;
  } else if (!(await cliExists(profile.cli, childEnv(opts.env)))) {
    status = "not-run";
    reason = `에이전트 CLI 를 찾지 못했어요: ${profile.cli}`;
  } else {
    // 저장소가 아닌 빈 임시 폴더 - 에이전트는 prompt.md 한 장만 본다.
    const dir = mkdtempSync(join(tmpdir(), "orbit-review-"));
    try {
      writeFileSync(join(dir, "prompt.md"), buildPrompt(diff));
      const iso = await isolationArgs(profile, dir, env);
      if ("hold" in iso) {
        status = "not-run";
        reason = `에이전트의 사용자 계정 도구를 끄지 못해 부르지 않았어요: ${iso.hold}`;
      } else {
        if (usesUnelevatedSandbox(profile)) {
          execution = { windowsSandbox: "unelevated", isolationWarning: CODEX_WEAK_ISOLATION };
          opts.onExecution?.(execution);
        }
        commandLine = commandLineOf({ ...profile, argv: [...iso.args, ...profile.argv] });
        const execute = () => runCommand(commandLine, dir, env, profile.timeoutSec, opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT, opts.onOutput === undefined ? {} : { onFirstStdout: opts.onOutput });
        const r = agentFamily(profile.cli) === "codex" ? await watchCodexTrust(env, dir, execute, (notice) => { notes.push(notice); return opts.onCodexTrust?.(notice); }) : await execute();
        stdout = r.truncated ? maskTruncatedOutput(r.stdout, secrets) : r.stdout;
        const collectedStderr = r.truncated ? maskTruncatedOutput(r.stderr, secrets) : r.stderr;
        stderr = r.note === undefined ? collectedStderr : `${collectedStderr}\n[orbit] ${r.note}\n`;
        exitText = `${r.exitCode}${r.timedOut ? " (시간 초과)" : ""}${r.truncated ? " (출력이 잘림)" : ""}`;
        // 구조화 출력은 끝까지 다 받았을 때만 읽는다(시간 초과·잘림이면 사용량도 모름). 평문 프로파일은 사용량을 모른다.
        const structured = profile.output !== "text" && r.started && !r.timedOut && !r.truncated ? readStructuredOutput(profile.output, stdout, mask) : null;
        if (r.started) spend = structured?.spend ?? UNKNOWN_SPEND;
        if (!r.started) {
          status = "not-run";
          reason = "에이전트를 시작하지 못했어요";
        } else if (r.timedOut) {
          status = "aborted";
          reason = `제한 시간(${profile.timeoutSec}초)을 넘겨 중단했어요`;
        } else if (r.exitCode !== 0) reason = `에이전트가 종료 코드 ${r.exitCode} 로 끝났어요`;
        else if (r.truncated) reason = "에이전트 출력이 상한을 넘었어요. 그래서 뒤쪽 답을 믿을 수 없어요";
        else if (structured !== null && !structured.ok) reason = `답을 읽지 못했어요: ${structured.reason}`;
        else {
          const parsed = parseReviewOutput(structured === null ? stdout : structured.text);
          if (parsed.ok) {
            status = "succeeded";
            findings = parsed.findings;
          } else reason = `답을 읽지 못했어요: ${parsed.reason}`;
        }
      }
    } finally {
      // 에이전트가 폴더 안에 만든 연결(junction)은 따라가지 않고 연결만 지워진다(Node 의 재귀 삭제) - 시험으로 고정했다.
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        notes.push(`정리 못 함: ${dir} - ${(e as Error).message}`);
      }
    }
  }

  const review: AiReview = {
    schemaVersion: 0,
    id,
    changeId: change.id,
    provenance: "ai-suggested",
    subject: {
      repo: ctx.repo,
      baseCommit: ctx.baseCommit,
      headCommit: ctx.headCommit,
      tree: ctx.headTree,
      diffFingerprint,
      instructionsFingerprint: fingerprint,
    },
    agent: { cli: mask(profile.cli), model: mask(profile.model ?? "unknown") },
    status,
    notRunReason: reason === null ? null : mask(reason),
    findings: findings.map((f, i) => ({ id: `f${i + 1}`, required: f.required, text: mask(f.text), resolution: null })),
    at: at.toISOString(),
  };

  const logLines = [
    `AI 리뷰 ${id}`,
    `저장소 ${ctx.repo.localName} 루트 ${ctx.repo.rootCommit}`,
    `base ${ctx.baseCommit} head ${ctx.headCommit} tree ${ctx.headTree}`,
    `에이전트 ${profile.name} (${profile.cli}) 모델 ${profile.model ?? "unknown"}`,
    `상태 ${status}${reason === null ? "" : ` - ${mask(reason)}`}`,
    `답 모양 ${profile.output} · 사용량 ${spendText(spend)}`,
    ...notes.map((note) => mask(note)),
    "",
    `$ ${mask(commandLine)}`,
    `종료 코드: ${exitText}`,
    "--- stdout ---",
    mask(stdout),
    "--- stderr ---",
    mask(stderr),
    "",
  ];

  // 기록은 마지막에 확정한다 - 로그를 못 쓰면 리뷰 기록이 남지 않게.
  saveChange(ctx.store, change);
  const logPath = saveLog(ctx.store, id, mask(`${logLines.join("\n")}\n`));
  const reviewPath = saveReview(ctx.store, review);
  // 지금 값은 기록을 확정한 뒤 다시 읽는다(전처럼) - 다만 이벤트 루프를 막지 않고.
  const current = (await reviewCurrent(ctx, profile, await diffOfAsync(ctx.top, ctx.baseCommit, ctx.headCommit)));
  return { kind: "review", review, ...(execution === undefined ? {} : { execution }), status: reviewStatusOf([review], current), reviewPath, logPath, notes: notes.map(mask), spend };
}
