// 로컬 AI 리뷰 — 고정한 diff 를 에이전트 CLI 에게 읽기만 시키고, 답을 계약 AiReview 한 장으로 남긴다.
// 읽기 전용을 "플래그를 믿는 것"이 아니라 구조로 보장한다: 에이전트에게는 저장소를 주지 않고, 저장소 밖 빈 임시 폴더에
// prompt.md 한 장만 둔다. 답은 JSON 으로 읽기만 하고 어디서도 실행·적용하지 않는다. 읽지 못한 답은 "지적 없음"이 아니라 실패다.
// 사용량(토큰·금액)은 프로파일의 구조화 출력(claude-json·codex-jsonl — review-output.ts)에서만 읽는다. 평문(text)이면 모름이다.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AiReview, Current } from "../contract/types.ts";
import { type AgentProfile, commandLineOf, loadAgents, pickAgent } from "./agents.ts";
import { changeOf } from "./change.ts";
import { type ContextCode, type RepoContext, buildCurrent, readContext } from "./context.ts";
import { diffOf, sha256 } from "./git.ts";
import { runCommand } from "./proc.ts";
import { type ReviewSpend, UNKNOWN_SPEND, readStructuredOutput } from "./review-output.ts";
import { buildPrompt, instructionsFingerprint, parseReviewOutput } from "./review-parse.ts";
import { type ReviewStatus, reviewStatusOf } from "./review-status.ts";
import { childEnv, forwardBlockReason, maskSecrets, secretValues } from "./secrets.ts";
import { saveChange, saveLog, saveReview } from "./store.ts";

export const DEFAULT_MAX_DIFF = 400_000;
const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;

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
};

export type ReviewRefusalCode = ContextCode | "BAD_AGENTS" | "UNKNOWN_AGENT";

export type ReviewOutcome =
  | { kind: "refused"; code: ReviewRefusalCode; message: string }
  /** spend: 에이전트를 부른 리뷰의 사용량(구조화 출력에서만 — 모르면 usage null), 부르지 않았으면 null. */
  | { kind: "review"; review: AiReview; status: ReviewStatus; reviewPath: string; logPath: string; notes: string[]; spend: ReviewSpend | null };

/** 로그·CLI 에 보이는 사용량 한 줄. */
export function spendText(s: ReviewSpend | null): string {
  if (s === null) return "에이전트를 부르지 않음";
  const u = s.usage;
  const tokens = u === null ? "토큰 모름(구조화 출력이 아니거나 읽지 못함)" : `토큰 입력 ${u.in} · 출력 ${u.out} · 캐시 읽기 ${u.cacheRead} · 캐시 쓰기 ${u.cacheWrite}`;
  return `${tokens} · ${s.usd === null ? "금액 모름" : `추정 $${s.usd.toFixed(4)}`}`;
}

const diffFingerprintOf = (diff: string | null): string => (diff === null ? "unknown" : `sha256:${sha256(diff)}`);

/** 지금 값(리뷰가 오래됐는지 판정할 때 쓴다). diff·지침 지문을 실제 값으로 채운다. */
export function reviewCurrent(ctx: RepoContext, profile: AgentProfile): Current {
  return {
    ...buildCurrent(ctx, "none"),
    diffFingerprint: diffFingerprintOf(diffOf(ctx.top, ctx.baseCommit, ctx.headCommit)),
    instructionsFingerprint: instructionsFingerprint(profile),
  };
}

function cliExists(cli: string, env: Record<string, string>): boolean {
  if (isAbsolute(cli)) {
    try {
      return statSync(cli).isFile();
    } catch {
      return false;
    }
  }
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cli], { env, encoding: "utf8", windowsHide: true });
  return r.status === 0;
}

function newReviewId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return `rev-${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function runReview(opts: ReviewOptions): Promise<ReviewOutcome> {
  const now = opts.now ?? (() => new Date());
  const read = readContext({ repoDir: opts.repoDir, home: opts.home, base: opts.base, head: opts.head });
  if (!read.ok) return { kind: "refused", code: read.code, message: read.message };
  const ctx = read.ctx;

  let profile: AgentProfile | undefined;
  try {
    profile = pickAgent(loadAgents(opts.home), opts.agent);
  } catch (e) {
    return { kind: "refused", code: "BAD_AGENTS", message: (e as Error).message };
  }
  if (profile === undefined) return { kind: "refused", code: "UNKNOWN_AGENT", message: `모르는 에이전트: ${opts.agent ?? "(기본)"}. agents.json 에 적거나 codex·claude 를 쓰세요` };

  const notes: string[] = [];
  if (ctx.baseNote !== null) notes.push(ctx.baseNote);

  // 에이전트에게는 허용 목록 환경만 준다. 인증 키 같은 것은 프로파일이 이름을 적었을 때만 넘어간다.
  const env = childEnv(opts.env);
  const passed: string[] = [];
  for (const name of profile.env) {
    if (forwardBlockReason(name) !== null) continue;
    const key = Object.keys(opts.env).find((k) => k.toUpperCase() === name);
    const value = key === undefined ? undefined : opts.env[key];
    if (value !== undefined) {
      env[name] = value;
      passed.push(value);
    }
  }
  const secrets = [...secretValues(opts.env), ...passed.filter((v) => v.length >= 4)];
  const mask = (s: string): string => maskSecrets(s, secrets);

  const diff = diffOf(ctx.top, ctx.baseCommit, ctx.headCommit);
  const diffFingerprint = diffFingerprintOf(diff);
  const maxDiff = opts.maxDiffChars ?? DEFAULT_MAX_DIFF;
  const commandLine = commandLineOf(profile);

  let status: AiReview["status"] = "failed";
  let reason: string | null = null;
  let findings: { required: boolean; text: string }[] = [];
  let stdout = "";
  let stderr = "";
  let exitText = "실행 안 함";
  let spend: ReviewSpend | null = null;

  if (diff === null) {
    status = "not-run";
    reason = "고정 diff 를 만들지 못했다";
  } else if (diff === "") {
    status = "not-run";
    reason = ctx.baseFallback ? "비교할 base 를 못 찾았다(--base 로 알려 주세요)" : "변경이 없다(base 와 head 의 내용이 같다)";
  } else if (diff.length > maxDiff) {
    status = "not-run";
    reason = `diff 가 너무 커서 리뷰하지 않았다(${diff.length}자 > ${maxDiff}자)`;
  } else if (!cliExists(profile.cli, env)) {
    status = "not-run";
    reason = `에이전트 CLI 를 찾지 못했다: ${profile.cli}`;
  } else {
    // 저장소가 아닌 빈 임시 폴더 — 에이전트는 prompt.md 한 장만 본다.
    const dir = mkdtempSync(join(tmpdir(), "orbit-review-"));
    try {
      writeFileSync(join(dir, "prompt.md"), buildPrompt(diff));
      const r = await runCommand(commandLine, dir, env, profile.timeoutSec, opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT);
      stdout = r.stdout;
      stderr = r.stderr;
      exitText = `${r.exitCode}${r.timedOut ? " (시간 초과)" : ""}${r.truncated ? " (출력이 잘림)" : ""}`;
      // 구조화 출력은 끝까지 다 받았을 때만 읽는다(시간 초과·잘림이면 사용량도 모름). 평문 프로파일은 사용량을 모른다.
      const structured = profile.output !== "text" && r.started && !r.timedOut && !r.truncated ? readStructuredOutput(profile.output, r.stdout) : null;
      if (r.started) spend = structured?.spend ?? UNKNOWN_SPEND;
      if (!r.started) {
        status = "not-run";
        reason = "에이전트를 시작하지 못했다";
      } else if (r.timedOut) {
        status = "aborted";
        reason = `제한 시간(${profile.timeoutSec}초)을 넘겨 중단했다`;
      } else if (r.exitCode !== 0) reason = `에이전트가 종료 코드 ${r.exitCode} 로 끝났다`;
      else if (r.truncated) reason = "에이전트 출력이 상한을 넘었다(뒤쪽 답을 믿을 수 없다)";
      else if (structured !== null && !structured.ok) reason = `답을 읽지 못했다: ${structured.reason}`;
      else {
        const parsed = parseReviewOutput(structured === null ? r.stdout : structured.text);
        if (parsed.ok) {
          status = "succeeded";
          findings = parsed.findings;
        } else reason = `답을 읽지 못했다: ${parsed.reason}`;
      }
    } finally {
      // 에이전트가 폴더 안에 만든 연결(junction)은 따라가지 않고 연결만 지워진다(Node 의 재귀 삭제) — 시험으로 고정했다.
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        notes.push(`정리 못 함: ${dir} — ${(e as Error).message}`);
      }
    }
  }

  const at = now();
  const id = newReviewId(at);
  const change = changeOf(ctx);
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
      instructionsFingerprint: instructionsFingerprint(profile),
    },
    agent: { cli: profile.cli, model: profile.model ?? "unknown" },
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
    `상태 ${status}${reason === null ? "" : ` — ${mask(reason)}`}`,
    `답 모양 ${profile.output} · 사용량 ${spendText(spend)}`,
    "",
    `$ ${mask(commandLine)}`,
    `종료 코드: ${exitText}`,
    "--- stdout ---",
    mask(stdout),
    "--- stderr ---",
    mask(stderr),
    "",
  ];

  // 기록은 마지막에 확정한다 — 로그를 못 쓰면 리뷰 기록이 남지 않게.
  saveChange(ctx.store, change);
  const logPath = saveLog(ctx.store, id, `${logLines.join("\n")}\n`);
  const reviewPath = saveReview(ctx.store, review);
  const current = reviewCurrent(ctx, profile);
  return { kind: "review", review, status: reviewStatusOf([review], current), reviewPath, logPath, notes, spend };
}
