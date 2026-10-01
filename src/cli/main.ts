// orbit 명령 — 승인한 repo 에서 확정한 변경을 직접 검사하고 영수증을 남기고, 읽기 전용 AI 리뷰를 받는다.
// 종료 코드: 0 통과 · 1 통과 아님 · 2 실행·발행 못 함 · 64 사용법 오류.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildCurrent, readContext, resolvePolicyFor } from "../runner/context.ts";
import { loadAgents, pickAgent } from "../runner/agents.ts";
import { runCheck } from "../runner/check.ts";
import { GitError } from "../runner/git.ts";
import { orbitHome } from "../runner/home.ts";
import { PolicyError, headChangesPolicy, pinPolicy } from "../runner/policy.ts";
import { ConfigError, approveRepo, readConfig } from "../runner/repos.ts";
import { STATUS_LABEL, statusOf } from "../runner/status.ts";
import { reviewCurrent, runReview } from "../runner/review.ts";
import { reviewStatusOf } from "../runner/review-status.ts";
import { loadReceipts, loadReviews } from "../runner/store.ts";
import { freshnessOf, sameRepo } from "../contract/freshness.ts";

export const EXIT = { ok: 0, notPass: 1, refused: 2, usage: 64 } as const;

export type Io = { out: (s: string) => void; err: (s: string) => void; cwd: string; env: NodeJS.ProcessEnv; now?: () => Date };

class UsageError extends Error {}

const USAGE = `orbit — 확정한 변경을 내 PC 에서 직접 검사하고 영수증을 남깁니다.

  orbit repo add [경로] [--name 이름]            저장소를 승인합니다(승인한 저장소에서만 검사 명령을 돌립니다)
  orbit repo list [--json]                       승인한 저장소 목록
  orbit policy pin <파일> [--repo 경로]          정책(검사 규칙표)을 내 PC 에 고정합니다
  orbit policy show [--repo 경로] [--base 리비전] [--json]
  orbit check run [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit check status [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit check list [--repo 경로] [--json]
  orbit review run [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]
                                                 고정한 diff 를 내 PC 의 AI 에게 읽기만 시킵니다(저장소는 주지 않습니다)
  orbit review status [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit review list [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]

종료 코드: 0 통과 · 1 통과 아님 · 2 실행·발행 못 함 · 64 사용법 오류
  review run: 0 = 리뷰가 끝나 기록됨(지적이 있든 없든) · 1 = 안 끝남(실패·중단·미실행)
  review status: 0 = 최신 리뷰가 "지적 없음"일 때만(승인이 아닙니다) · 1 = 그 밖의 모든 상태
`;

type Parsed = { pos: string[]; flags: Record<string, string | true> };
type Spec = { values: readonly string[]; bools: readonly string[]; maxPos: number };

function parseArgs(args: readonly string[], spec: Spec): Parsed {
  const out: Parsed = { pos: [], flags: {} };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      out.pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    // 같은 옵션을 두 번 주면 어느 쪽이 맞는지 알 수 없다 — 조용히 덮어쓰지 않고 거절한다(예: --base 두 번으로 정책 기준을 바꾸는 길 차단).
    if ((spec.bools.includes(name) || spec.values.includes(name)) && Object.hasOwn(out.flags, name)) throw new UsageError(`--${name} 를 두 번 줬다`);
    if (spec.bools.includes(name)) {
      if (eq !== -1) throw new UsageError(`--${name} 에는 값이 없다`);
      out.flags[name] = true;
    } else if (spec.values.includes(name)) {
      const v = eq !== -1 ? a.slice(eq + 1) : args[++i];
      if (v === undefined || v === "") throw new UsageError(`--${name} 값이 없다`);
      // 다음 옵션을 값으로 먹지 않는다. 값이 -- 로 시작해야 하면 --${name}=값 꼴로 쓴다.
      if (eq === -1 && v.startsWith("--")) throw new UsageError(`--${name} 값이 없다(다음 옵션 ${v} 이 따라온다)`);
      out.flags[name] = v;
    } else throw new UsageError(`모르는 옵션: ${a}`);
  }
  if (out.pos.length > spec.maxPos) throw new UsageError(`필요 없는 인자: ${out.pos.slice(spec.maxPos).join(" ")}`);
  return out;
}

const str = (v: string | true | undefined): string | undefined => (typeof v === "string" ? v : undefined);
const short = (s: string): string => s.slice(0, 12);
// AI 가 쓴 글에 든 제어 문자·이스케이프 시퀀스가 터미널을 흔들지 못하게 한 줄로 만든다.
const oneLine = (s: string, max = 300): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);

export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [group, sub, ...rest] = argv;
  if (group === undefined || group === "help" || group === "--help" || group === "-h") {
    io.out(USAGE);
    return EXIT.ok;
  }
  try {
    const home = orbitHome(io.env);
    const now = io.now ?? (() => new Date());
    const show = (json: boolean, value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);

    if (group === "repo" && sub === "add") {
      const p = parseArgs(rest, { values: ["name"], bools: ["json"], maxPos: 1 });
      const entry = approveRepo({ home, repoDir: resolve(io.cwd, p.pos[0] ?? "."), name: str(p.flags.name), now: now() });
      show(p.flags.json === true, { approved: entry }, `승인했다: ${entry.localName} (루트 ${short(entry.rootCommit)}, ${entry.path})`);
      return EXIT.ok;
    }
    if (group === "repo" && sub === "list") {
      const p = parseArgs(rest, { values: [], bools: ["json"], maxPos: 0 });
      const repos = readConfig(home).repos;
      show(p.flags.json === true, { repos }, repos.length === 0 ? "승인한 저장소가 없다" : repos.map((r) => `${r.localName}  ${r.path}  루트 ${short(r.rootCommit)}`).join("\n"));
      return EXIT.ok;
    }

    if (group === "policy" || group === "check") {
      const spec: Spec =
        group === "policy" && sub === "pin"
          ? { values: ["repo"], bools: [], maxPos: 1 }
          : { values: ["repo", "base", "head"], bools: ["json"], maxPos: 0 };
      if (!(group === "policy" ? ["pin", "show"] : ["run", "status", "list"]).includes(sub ?? "")) throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
      const p = parseArgs(rest, spec);
      const json = p.flags.json === true;
      const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
      const refuse = (message: string): number => {
        io.err(`${message}\n`);
        return EXIT.refused;
      };

      if (group === "check" && sub === "run") {
        const o = await runCheck({ repoDir, home, env: io.env, base: str(p.flags.base), head: str(p.flags.head), now: io.now });
        if (o.kind === "refused") return refuse(`거절됨(${o.code}): ${o.message}`);
        const r = o.receipt;
        const c = r.report.counts;
        const lines = [
          `${o.status.label} 검사 끝 — 영수증 ${r.id}`,
          `  검사한 것: head ${short(r.subject.commit)} · tree ${short(r.subject.tree)}`,
          `  규칙: ${r.policy.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 정책"} (${r.policy.fingerprint.slice(0, 19)})`,
          `  결과: ${r.result} · 테스트 ${c === "unknown" ? "수를 읽지 못함" : `${c.run}개 중 통과 ${c.passed} · 실패 ${c.failed} · 건너뜀 ${c.skipped}`}`,
          ...(r.worktree.strayPaths.length > 0 ? [`  낯선 파일: ${r.worktree.strayPaths.join(", ")}`] : []),
          ...(o.verdict.reasons.length > 0 ? [`  이유: ${o.verdict.reasons.join(", ")}`] : []),
          ...o.notes.map((n) => `  알림: ${n}`),
          `  영수증 ${o.receiptPath}`,
        ];
        show(json, { outcome: "receipt", receiptId: r.id, result: r.result, state: o.status.state, verdict: o.verdict, notes: o.notes, receiptPath: o.receiptPath, logPath: o.logPath }, lines.join("\n"));
        return o.status.state === "PASS" ? EXIT.ok : EXIT.notPass;
      }

      const read = readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head) });
      if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
      const ctx = read.ctx;

      if (group === "policy" && sub === "pin") {
        const file = p.pos[0];
        if (file === undefined) throw new UsageError("고정할 정책 파일을 알려 주세요");
        const fp = pinPolicy(home, ctx.repo.rootCommit, readFileSync(resolve(io.cwd, file), "utf8"));
        show(false, null, `정책을 고정했다: ${fp}`);
        return EXIT.ok;
      }

      const resolved = resolvePolicyFor(ctx, home);
      if (!resolved.ok) return refuse(`${resolved.code}: ${resolved.message}`);
      const { file: pf, contract } = resolved.value;
      const current = buildCurrent(ctx, contract.fingerprint);

      if (group === "policy" && sub === "show") {
        const headChanged = contract.source === "protected-base" && headChangesPolicy(ctx.top, ctx.baseCommit, ctx.headCommit);
        show(
          json,
          { source: contract.source, fingerprint: contract.fingerprint, protection: contract.protection, policy: pf, headChangesPolicy: headChanged },
          [
            `정책 출처: ${contract.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 .orbit/policy.json"}`,
            `지문: ${contract.fingerprint}`,
            ...pf.commands.map((c) => `  - ${c.name}: ${c.run}${c.report === "tap" ? "  (TAP 보고)" : ""}`),
            `최소 실행 ${pf.minRun} · 건너뜀 허용 ${pf.maxSkipped} · 제한 시간 ${pf.timeoutSec}초 · 연결 ${pf.borrow.join(", ") || "없음"}`,
            ...(headChanged ? ["알림: head 가 정책 파일을 바꿨다(적용되지 않음)"] : []),
          ].join("\n"),
        );
        return EXIT.ok;
      }

      const loaded = loadReceipts(ctx.store);
      if (group === "check" && sub === "status") {
        const s = statusOf(loaded.receipts, current);
        show(
          json,
          { state: s.state, label: s.label, reasons: s.reasons, staleReason: s.staleReason, receiptId: s.receiptId, head: ctx.headCommit, tree: ctx.headTree, policy: { source: contract.source, fingerprint: contract.fingerprint }, invalidReceipts: loaded.invalid },
          [
            `${s.label} tree ${short(ctx.headTree)}`,
            ...(s.staleReason !== null ? [`  오래된 이유: ${s.staleReason}`] : []),
            ...(s.reasons.length > 0 ? [`  이유: ${s.reasons.join(", ")}`] : []),
            ...(s.receiptId !== null ? [`  영수증: ${s.receiptId}`] : []),
            ...(loaded.invalid.length > 0 ? [`  읽지 못한 영수증: ${loaded.invalid.join(", ")}`] : []),
          ].join("\n"),
        );
        return s.state === "PASS" ? EXIT.ok : EXIT.notPass;
      }

      // check list
      const mine = loaded.receipts.filter((r) => sameRepo(r.subject.repo, ctx.repo)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      const rows = mine.map((r) => {
        const f = freshnessOf(r, current);
        return { id: r.id, at: r.at, result: r.result, tree: r.subject.tree, fresh: f.fresh, staleReason: f.fresh ? null : f.reason };
      });
      show(json, { receipts: rows, invalidReceipts: loaded.invalid }, rows.length === 0 ? "영수증이 없다" : rows.map((r) => `${r.id}  ${r.result}  tree ${short(r.tree)}  ${r.fresh ? "최신" : `오래됨(${r.staleReason})`}`).join("\n"));
      return EXIT.ok;
    }
    if (group === "review") {
      if (!["run", "status", "list"].includes(sub ?? "")) throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
      const p = parseArgs(rest, { values: ["repo", "base", "head", "agent"], bools: ["json"], maxPos: 0 });
      const json = p.flags.json === true;
      const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
      const refuse = (message: string): number => {
        io.err(`${message}\n`);
        return EXIT.refused;
      };

      if (sub === "run") {
        const o = await runReview({ repoDir, home, env: io.env, agent: str(p.flags.agent), base: str(p.flags.base), head: str(p.flags.head), now: io.now });
        if (o.kind === "refused") return refuse(`거절됨(${o.code}): ${o.message}`);
        const r = o.review;
        const lines = [
          `${o.status.label} AI 리뷰 끝 — 기록 ${r.id}`,
          `  에이전트: ${r.agent?.cli ?? "?"} (모델 ${r.agent?.model ?? "unknown"})`,
          `  본 것: base ${short(r.subject.baseCommit)} · head ${short(r.subject.headCommit)} · tree ${short(r.subject.tree)} · diff ${r.subject.diffFingerprint.slice(0, 19)}`,
          `  상태: ${r.status}${r.notRunReason !== null ? ` — ${oneLine(r.notRunReason)}` : ""}`,
          ...(r.status === "succeeded" && r.findings.length === 0 ? ["  지적 없음 — 이것은 승인이나 통과가 아닙니다(사람 검토와 검사 영수증은 따로 필요합니다)"] : []),
          ...(r.findings.length > 0
            ? [`  지적 ${r.findings.length}개 (필수 ${o.status.findings.requiredOpen}개 열림)`, ...r.findings.map((f) => `   - ${f.id} ${f.required ? "[필수]" : "[제안]"} ${oneLine(f.text)}`)]
            : []),
          ...o.notes.map((n) => `  알림: ${oneLine(n)}`),
          `  기록 ${o.reviewPath}`,
        ];
        show(json, { outcome: "review", reviewId: r.id, status: r.status, state: o.status.state, reason: r.notRunReason, findings: r.findings, notes: o.notes, reviewPath: o.reviewPath, logPath: o.logPath }, lines.join("\n"));
        return r.status === "succeeded" ? EXIT.ok : EXIT.notPass;
      }

      const read = readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head) });
      if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
      const ctx = read.ctx;
      let profile: ReturnType<typeof pickAgent>;
      try {
        profile = pickAgent(loadAgents(home), str(p.flags.agent));
      } catch (e) {
        return refuse(`거절됨(BAD_AGENTS): ${(e as Error).message}`);
      }
      if (profile === undefined) return refuse(`거절됨(UNKNOWN_AGENT): 모르는 에이전트: ${str(p.flags.agent) ?? "(기본)"}`);
      const current = reviewCurrent(ctx, profile);
      const loaded = loadReviews(ctx.store);

      if (sub === "status") {
        const s = reviewStatusOf(loaded.reviews, current);
        show(
          json,
          { state: s.state, label: s.label, reviewId: s.reviewId, staleReason: s.staleReason, reason: s.reason, findings: s.findings, head: ctx.headCommit, tree: ctx.headTree, agent: profile.name, invalidReviews: loaded.invalid },
          [
            `${s.label} tree ${short(ctx.headTree)} (에이전트 ${profile.name})`,
            ...(s.state === "NO_FINDINGS" ? ["  지적 없음은 승인이나 통과가 아닙니다"] : []),
            ...(s.state === "FINDINGS" ? [`  지적 ${s.findings.total}개 (필수 ${s.findings.requiredOpen}개 열림)`] : []),
            ...(s.staleReason !== null ? [`  오래된 이유: ${s.staleReason}`] : []),
            ...(s.reason !== null ? [`  사유: ${oneLine(s.reason)}`] : []),
            ...(s.reviewId !== null ? [`  리뷰: ${s.reviewId}`] : []),
            ...(loaded.invalid.length > 0 ? [`  읽지 못한 리뷰: ${loaded.invalid.join(", ")}`] : []),
          ].join("\n"),
        );
        return s.state === "NO_FINDINGS" ? EXIT.ok : EXIT.notPass;
      }

      // review list
      const mine = loaded.reviews.filter((r) => sameRepo(r.subject.repo, ctx.repo)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      const rows = mine.map((r) => {
        const f = freshnessOf(r, current);
        return { id: r.id, at: r.at, status: r.status, findings: r.findings.length, tree: r.subject.tree, fresh: f.fresh, staleReason: f.fresh ? null : f.reason };
      });
      show(
        json,
        { reviews: rows, invalidReviews: loaded.invalid },
        rows.length === 0 ? "AI 리뷰가 없다" : rows.map((r) => `${r.id}  ${r.status}  지적 ${r.findings}  tree ${short(r.tree)}  ${r.fresh ? "최신" : `오래됨(${r.staleReason})`}`).join("\n"),
      );
      return EXIT.ok;
    }
    throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`${e.message}\n\n${USAGE}`);
      return EXIT.usage;
    }
    if (e instanceof GitError || e instanceof ConfigError || e instanceof PolicyError || e instanceof Error) {
      io.err(`실패: ${e.message}\n`);
      return EXIT.refused;
    }
    throw e;
  }
}

export { STATUS_LABEL };
