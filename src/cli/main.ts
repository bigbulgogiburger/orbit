// orbit 명령 - 승인한 repo 에서 확정한 변경을 직접 검사하고 영수증을 남기고, 읽기 전용 AI 리뷰를 받는다.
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
import { reviewCurrent, runReview, spendText } from "../runner/review.ts";
import { loadResolutions, withResolutions } from "../runner/resolutions.ts";
import { liveReviewStatusOf } from "../runner/review-status.ts";
import { loadReceipts, loadReviews } from "../runner/store.ts";
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import { EXIT, type Io, UsageError, type Spec, oneLine, parseArgs, repoRefusalText, short, str } from "./common.ts";
import { cardMain } from "./card.ts";
import { cliExternalFence } from "./hostchange.ts";
import { DAEMON_USAGE, daemonMain } from "./daemon.ts";
import { ORG_GROUPS, ORG_USAGE, orgMain } from "./org.ts";
import "./commands.ts";
import { commandOf, extraUsage } from "./registry.ts";
import { VERSION } from "../version.ts";

export { EXIT };
export type { Io };

const USAGE = `orbit - 확정한 변경을 내 PC 에서 직접 검사하고 검사 기록을 남겨요.

${DAEMON_USAGE}
${ORG_USAGE}

  orbit repo add [경로] [--name 이름]            저장소를 승인해요. 승인한 저장소에서만 검사 명령을 돌려요
  orbit repo list [--json]                       승인한 저장소 목록
  orbit policy pin <파일> [--repo 경로]          정책(검사 규칙표)을 내 PC 에 고정해요
  orbit policy show [--repo 경로] [--base 리비전] [--json]
  orbit check run [--repo 경로] [--base 리비전] [--head 리비전] [--trust-external 커밋] [--json]
        (--trust-external <head 커밋 40자>: head 가 받은 바깥 변경(PR·MR)의 코드일 때, 그 커밋을 읽고 이 PC 에서 돌려도 된다는 사람의 확인 - 없거나 커밋이 다르면 돌리지 않아요)
  orbit check status [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit check list [--repo 경로] [--json]
  orbit review run [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]
                                                 고정한 diff 를 내 PC 의 AI 에게 읽기만 시켜요. 저장소는 주지 않아요
  orbit review status [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit review list [--agent 이름] [--repo 경로] [--base 리비전] [--head 리비전] [--json]
  orbit card issue [--renew] [--repo 경로] [--base 리비전] [--head 리비전] [--agent 이름] [--json]
                                                 결정 카드를 발급해요. 증거가 달라졌거나 --renew 를 주면 새 버전을 만들어요
  orbit card show [--card 아이디] [--version N] [같은 옵션]    카드를 같은 순서의 화면으로 봐요
  orbit card list [--repo 경로] [--json]
  orbit card answer <approve|reject|hold> [--card 아이디] [--version N] [--by 이름] [--unverified]
                                                 답을 접수해요. 터미널에서 직접 쳐야 해요. 파이프나 에이전트는 --unverified 로만 접수하고, 신원 미확인으로 남겨요
  orbit card apply [--card 아이디] [--version N]  접수한 답을 적용해요. 적용하기 직전에 최신인지 다시 확인해요
  orbit --version                                버전을 보여요. -v 나 version 도 같아요

종료 코드: 0 통과 · 1 통과 아님 · 2 실행·발행 못 함(규칙이 거절한 값·없는 대상 포함) · 64 사용법 오류(모르는 명령·옵션, 빠진 인자, 정해진 선택지 밖 옵션 값)
  review run: 0 = 리뷰가 끝나 기록됨(지적이 있든 없든) · 1 = 안 끝남(실패·중단·미실행)
  review status: 0 = 최신 리뷰가 "지적 없음"일 때만(승인이 아니에요) · 1 = 그 밖의 모든 상태
  card: 0 = 끝남(발급·접수·적용) · 1 = 규칙상 못 함(오래됨·이미 처리됨·화면 바뀜) · 2 = 시작 못 함(승인 안 된 저장소·정책 없음·카드 없음)
`;

/** 기본 사용법 + 기능 모듈이 등록한 명령 묶음. */
const usage = (): string => {
  const extra = extraUsage();
  return extra === "" ? USAGE : USAGE.replace(`${ORG_USAGE}\n`, `${ORG_USAGE}\n${extra}\n`);
};

const START = `orbit - 내 PC에서 도는 에이전트 관제 화면이에요. 확인이 필요한 결정만 사람에게 와요.

처음이면
  1. orbit up       Orbit을 띄워요. 뒤에서 돌리려면 orbit up --detach를 써요.
  2. orbit open     브라우저에서 화면을 열어요.
  3. 화면의 첫 세팅에서 프로젝트와 저장소, 모델, 에이전트를 연결해요.

  orbit doctor     이 PC의 준비 상태를 봐요.
  orbit down       Orbit을 내려요.
전체 명령은 orbit help all 로, 묶음별 명령은 orbit help <묶음> 으로 봐요. 예: orbit help card
`;

/** 한 명령 묶음의 사용법 - 그 묶음 줄·이어지는 들여쓴 줄(8칸 이상 - 옵션 풀이 줄 포함)·종료 코드 줄. 그런 묶음이 없으면 null. */
function groupUsage(group: string): string | null {
  const lines = usage().split("\n");
  const mine: string[] = [];
  // 등록부의 "<묶음>-<하위>" 별칭(work-delegate)은 사용법에 "work delegate" 로 적혀 있다 - 등록된 이름만(repo-add 같은 없는 이름은 64).
  const head = commandOf(group) !== undefined ? group.replace(/-/g, " ") : group;
  let inGroup = false;
  for (const l of lines) {
    if (l.startsWith("  orbit ")) inGroup = l.startsWith(`  orbit ${head} `) || l === `  orbit ${head}`;
    else if (!/^ {8,}\S/.test(l)) inGroup = false;
    if (inGroup) mine.push(l);
  }
  if (mine.length === 0) return null;
  const exits = lines.filter((l) => l.startsWith("종료 코드:") || l.startsWith(`  ${group}: `) || (l.startsWith(`  ${group} `) && /^ {2}[a-z]+ [a-z]+: /.test(l)));
  return `${[...mine, "", ...exits].join("\n")}\n`;
}

/** 모르는 명령은 한 곳에서 짧게 안내해요. 후보는 실제 도움말에서만 가져와요. */
function commandNames(): string[] {
  return usage().split("\n").filter((line) => line.startsWith("  orbit ")).flatMap((line) => {
    const syntax = line.slice("  orbit ".length).split(/ {2,}/)[0]!
      .replace(/<[^>]*>|\[[^\]]*\]/g, "").replace(/\s+/g, " ").replace(/ \|/g, "|").trim();
    const names = /^[a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)*)*/.exec(syntax)?.[0];
    return names === undefined ? [] : names.split(" ").reduce<string[]>((prefixes, word) =>
      prefixes.flatMap((prefix) => word.split("|").map((w) => `${prefix} ${w}`.trim())), [""]);
  });
}

function unknownCommandText(message: string, argv: readonly string[]): string {
  const group = argv[0] ?? "";
  const grouped = groupUsage(group) !== null;
  const commands = commandNames();
  const needle = oneLine(grouped ? argv.slice(1).join(" ") : group, 80);
  const candidates = [...new Set(commands.map((c) => grouped ? c.startsWith(`${group} `) ? c.slice(group.length + 1) : "" : c.split(" ")[0]!))].filter(Boolean);
  const suggestions = candidates.map((c) => ({ command: c, distance: editDistance(needle, c) }))
    .filter((c) => needle !== "" && c.distance <= Math.min(3, Math.ceil(needle.length / 3)))
    .sort((a, b) => a.distance - b.distance || a.command.localeCompare(b.command)).slice(0, 3);
  return [oneLine(message), ...(suggestions.length === 0 ? [] : [`비슷한 명령: ${suggestions.map((c) => `orbit ${grouped ? `${group} ` : ""}${c.command}`).join(" · ")}`]),
    grouped ? `묶음 명령: orbit help ${group}` : "전체 명령: orbit help all"].join("\n") + "\n";
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + (a[i] === b[j] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** `orbit help <모르는 낱말>` - 도움말 요청이라 종료 0(기준선과 같음), 그런 묶음이 없다는 말과 묶음 목록. */
function unknownGroupText(word: string): string {
  const groups = [...new Set(commandNames().map((c) => c.split(" ")[0]!))].filter((g) => groupUsage(g) !== null);
  return `"${oneLine(word, 80)}" 라는 명령 묶음은 없어요\n묶음: ${groups.join(" · ")}\n묶음별: orbit help <묶음> · 전체 명령: orbit help all\n`;
}

export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [group, sub, ...rest] = argv;
  if (group === undefined || group === "help" || group === "--help" || group === "-h") {
    // help·--help·-h 는 뒤 낱말까지 같은 결과 - all 이면 전체, 묶음이면 그 묶음, 모르는 낱말이면 묶음 목록(모두 0).
    if (sub === "all" || sub === "--all") io.out(usage());
    else if (sub !== undefined) io.out(groupUsage(sub) ?? unknownGroupText(sub));
    else io.out(START);
    return EXIT.ok;
  }
  // 버전은 홀로만 - 뒤에 무엇이 붙으면(--help 포함) 사용법 오류다.
  if (group === "--version" || group === "-v" || group === "version") {
    if (sub !== undefined) {
      io.err(`orbit ${group} 뒤에는 아무것도 붙일 수 없어요: ${argv.join(" ")}\n\n${usage()}`);
      return EXIT.usage;
    }
    io.out(`${VERSION}\n`);
    return EXIT.ok;
  }
  // `orbit <묶음> --help` - 값이 -- 로 시작하면 --이름=값 꼴이라(parseArgs) 홀로 선 --help 는 늘 도움말 요청이다.
  if (sub === "--help" || sub === "-h" || sub === "help" || rest.includes("--help")) {
    const text = groupUsage(group);
    if (text !== null) {
      io.out(text);
      return EXIT.ok;
    }
  }
  try {
    const home = orbitHome(io.env);
    const now = io.now ?? (() => new Date());
    const show = (json: boolean, value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);

    if (group === "repo" && sub === "add") {
      const p = parseArgs(rest, { values: ["name"], bools: ["json"], maxPos: 1 });
      const entry = approveRepo({ home, repoDir: resolve(io.cwd, p.pos[0] ?? "."), name: str(p.flags.name), now: now() });
      show(p.flags.json === true, { approved: entry }, `저장소를 승인했어요: ${entry.localName}, 루트 커밋 ${short(entry.rootCommit)}, 경로 ${entry.path}`);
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
          : group === "check" && sub === "run"
            ? { values: ["repo", "base", "head", "trust-external"], bools: ["json"], maxPos: 0 }
            : { values: ["repo", "base", "head"], bools: ["json"], maxPos: 0 };
      if (!(group === "policy" ? ["pin", "show"] : ["run", "status", "list"]).includes(sub ?? "")) throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
      const p = parseArgs(rest, spec);
      // 빠진 인자는 저장소를 읽기 전에 알린다 - 저장소 밖에서 쳐도 "저장소 아님" 보다 사용법이 먼저다.
      const pinFile = p.pos[0];
      if (group === "policy" && sub === "pin" && pinFile === undefined) throw new UsageError("고정할 정책 파일을 알려 주세요");
      const json = p.flags.json === true;
      const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
      const refuse = (message: string): number => {
        io.err(`${repoRefusalText(message, repoDir)}\n`);
        return EXIT.refused;
      };

      if (group === "check" && sub === "run") {
        const trust = str(p.flags["trust-external"]) ?? null;
        if (trust !== null && !/^[0-9a-f]{40}$/.test(trust)) throw new UsageError("--trust-external 에는 확인한 head 커밋(40자 16진수)을 주세요");
        const fence = cliExternalFence(home, io.env, trust);
        let o: Awaited<ReturnType<typeof runCheck>>;
        try {
          o = await runCheck({ repoDir, home, env: io.env, app: fence.app, base: str(p.flags.base), head: str(p.flags.head), now: io.now, admit: fence.admit });
        } finally {
          fence.close();
        }
        if (o.kind === "refused") return refuse(`거절됨(${o.code}): ${o.message}`);
        const r = o.receipt;
        const c = r.report.counts;
        const lines = [
          `${o.status.label} 검사 끝 - 검사 기록 ${r.id}`,
          `  검사한 것: head ${short(r.subject.commit)} · tree ${short(r.subject.tree)}`,
          `  규칙: ${r.policy.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 정책"} (${r.policy.fingerprint.slice(0, 19)})`,
          `  결과: ${r.result} · 테스트 ${c === "unknown" ? "수를 읽지 못함" : `${c.run}개 중 통과 ${c.passed} · 실패 ${c.failed} · 건너뜀 ${c.skipped}`}`,
          ...(r.worktree.strayPaths.length > 0 ? [`  낯선 파일: ${r.worktree.strayPaths.join(", ")}`] : []),
          ...(o.verdict.reasons.length > 0 ? [`  이유: ${o.verdict.reasons.join(", ")}`] : []),
          ...o.notes.map((n) => `  알림: ${n}`),
          `  검사 기록 ${o.receiptPath}`,
        ];
        show(json, { outcome: "receipt", receiptId: r.id, result: r.result, state: o.status.state, verdict: o.verdict, notes: o.notes, receiptPath: o.receiptPath, logPath: o.logPath }, lines.join("\n"));
        return o.status.state === "PASS" ? EXIT.ok : EXIT.notPass;
      }

      const read = (await readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head) }));
      if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
      const ctx = read.ctx;

      if (group === "policy" && sub === "pin" && pinFile !== undefined) {
        const fp = pinPolicy(home, ctx.repo.rootCommit, readFileSync(resolve(io.cwd, pinFile), "utf8"));
        show(false, null, `정책을 고정했다: ${fp}`);
        return EXIT.ok;
      }

      const resolved = (await resolvePolicyFor(ctx, home));
      if (!resolved.ok) return refuse(`${resolved.code}: ${resolved.message}`);
      const { file: pf, contract } = resolved.value;
      const current = buildCurrent(ctx, contract.fingerprint);

      if (group === "policy" && sub === "show") {
        const headChanged = contract.source === "protected-base" && (await headChangesPolicy(ctx.top, ctx.baseCommit, ctx.headCommit));
        show(
          json,
          { source: contract.source, fingerprint: contract.fingerprint, protection: contract.protection, policy: pf, headChangesPolicy: headChanged },
          [
            `정책 출처: ${contract.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 .orbit/policy.json"}`,
            `지문: ${contract.fingerprint}`,
            ...pf.commands.map((c) => `  - ${c.name}: ${c.run}${c.report === "tap" ? "  (TAP 보고)" : ""}`),
            `최소 실행 ${pf.minRun} · 건너뜀 허용 ${pf.maxSkipped} · 제한 시간 ${pf.timeoutSec}초 · 연결 ${pf.borrow.join(", ") || "없음"}`,
            ...(headChanged ? ["알림: head 가 정책 파일을 바꿨어요. 바뀐 정책은 적용하지 않아요"] : []),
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
            ...(s.receiptId !== null ? [`  검사 기록: ${s.receiptId}`] : []),
            ...(loaded.invalid.length > 0 ? [`  읽지 못한 검사 기록: ${loaded.invalid.join(", ")}`] : []),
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
      show(json, { receipts: rows, invalidReceipts: loaded.invalid }, rows.length === 0 ? "검사 기록이 없다" : rows.map((r) => `${r.id}  ${r.result}  tree ${short(r.tree)}  ${r.fresh ? "최신" : `오래됨(${r.staleReason})`}`).join("\n"));
      return EXIT.ok;
    }
    if (group === "review") {
      if (!["run", "status", "list"].includes(sub ?? "")) throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
      const p = parseArgs(rest, { values: ["repo", "base", "head", "agent"], bools: ["json"], maxPos: 0 });
      const json = p.flags.json === true;
      const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
      const refuse = (message: string): number => {
        io.err(`${repoRefusalText(message, repoDir)}\n`);
        return EXIT.refused;
      };

      if (sub === "run") {
        const o = await runReview({ repoDir, home, env: io.env, agent: str(p.flags.agent), base: str(p.flags.base), head: str(p.flags.head), now: io.now });
        if (o.kind === "refused") return refuse(`거절됨(${o.code}): ${o.message}`);
        const r = o.review;
        const lines = [
          `${o.status.label} AI 리뷰 끝 - 기록 ${r.id}`,
          `  에이전트: ${r.agent?.cli ?? "?"} (모델 ${r.agent?.model ?? "unknown"})`,
          ...(o.execution === undefined ? [] : [`  주의: ${oneLine(o.execution.isolationWarning)}`]),
          `  본 것: base ${short(r.subject.baseCommit)} · head ${short(r.subject.headCommit)} · tree ${short(r.subject.tree)} · diff ${r.subject.diffFingerprint.slice(0, 19)}`,
          `  상태: ${r.status}${r.notRunReason !== null ? ` - ${oneLine(r.notRunReason)}` : ""}`,
          ...(r.status === "succeeded" && r.findings.length === 0 ? ["  지적 없음 - 승인이나 통과가 아니에요. 사람 검토와 검사 기록이 따로 있어야 해요"] : []),
          ...(r.findings.length > 0
            ? [`  지적 ${r.findings.length}개 (필수 ${o.status.findings.requiredOpen}개 열림)`, ...r.findings.map((f) => `   - ${f.id} ${f.required ? "[필수]" : "[제안]"} ${oneLine(f.text)}`)]
            : []),
          ...o.notes.map((n) => `  알림: ${oneLine(n)}`),
          `  사용량: ${spendText(o.spend)}`,
          `  기록 ${o.reviewPath}`,
        ];
        show(json, { outcome: "review", reviewId: r.id, status: r.status, state: o.status.state, reason: r.notRunReason, findings: r.findings, notes: o.notes, spend: o.spend, reviewPath: o.reviewPath, logPath: o.logPath, ...(o.execution === undefined ? {} : { execution: o.execution }) }, lines.join("\n"));
        return r.status === "succeeded" ? EXIT.ok : EXIT.notPass;
      }

      const read = (await readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head) }));
      if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
      const ctx = read.ctx;
      let profile: ReturnType<typeof pickAgent>;
      try {
        profile = pickAgent(loadAgents(home), str(p.flags.agent));
      } catch (e) {
        return refuse(`거절됨(BAD_AGENTS): ${(e as Error).message}`);
      }
      if (profile === undefined) return refuse(`거절됨(UNKNOWN_AGENT): 모르는 에이전트: ${str(p.flags.agent) ?? "(기본)"}`);
      const current = (await reviewCurrent(ctx, profile));
      const loaded = loadReviews(ctx.store);

      if (sub === "status") {
        // 머지 게이트·결정 카드와 같은 기준 - 맞는 리뷰 전부에 사람의 처리(고쳤음·수용)를 겹쳐 센다. 읽지 못한 처리 기록이 있으면 통과(0)로 끝내지 않는다.
        const resolutions = loadResolutions(ctx.store);
        const s = liveReviewStatusOf(withResolutions(loaded.reviews, resolutions.items), current);
        show(
          json,
          { state: s.state, label: s.label, reviewId: s.reviewId, staleReason: s.staleReason, reason: s.reason, findings: s.findings, head: ctx.headCommit, tree: ctx.headTree, agent: profile.name, invalidReviews: loaded.invalid, invalidResolutions: resolutions.invalid },
          [
            `${s.label} tree ${short(ctx.headTree)}`,
            `  에이전트: ${profile.name}`,
            ...(s.state === "NO_FINDINGS" ? ["  지적 없음은 승인이나 통과가 아니에요"] : []),
            ...(s.state === "FINDINGS" ? [`  지적 ${s.findings.total}개 (필수 ${s.findings.requiredOpen}개 열림)`] : []),
            ...(s.staleReason !== null ? [`  오래된 이유: ${s.staleReason}`] : []),
            ...(s.reason !== null ? [`  사유: ${oneLine(s.reason)}`] : []),
            ...(s.reviewId !== null ? [`  리뷰: ${s.reviewId}`] : []),
            ...(loaded.invalid.length > 0 ? [`  읽지 못한 리뷰: ${loaded.invalid.join(", ")}`] : []),
            ...(resolutions.invalid.length > 0 ? [`  읽지 못한 처리 기록: ${resolutions.invalid.join(", ")}`] : []),
          ].join("\n"),
        );
        return s.state === "NO_FINDINGS" && resolutions.invalid.length === 0 ? EXIT.ok : EXIT.notPass;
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
    if (group === "card") return await cardMain(sub, rest, io, home, now);
    if (group === "up" || group === "open" || group === "down" || group === "status") return await daemonMain(group, sub === undefined ? [] : [sub, ...rest], io, home);
    if ((ORG_GROUPS as readonly string[]).includes(group)) return await orgMain(group as (typeof ORG_GROUPS)[number], sub, rest, io, home);
    const extra = commandOf(group);
    if (extra !== undefined) return await extra.run(sub, rest, io, home);
    throw new UsageError(`모르는 명령: ${argv.join(" ")}`);
  } catch (e) {
    if (e instanceof UsageError) {
      const subs = commandNames().filter((c) => c.startsWith(`${group} `)).map((c) => c.split(" ")[1]!);
      const unknown = e.message.startsWith("모르는 명령:") || (sub !== undefined && !sub.startsWith("-") && subs.length > 0 && !subs.includes(sub));
      // 사용법은 그 묶음 것만 보인다 - 전체(100줄 넘음)를 쏟으면 위의 이유 한 줄이 화면 밖으로 밀린다(ORB-370). 묶음을 모르면 전체.
      const mine = group === undefined ? null : groupUsage(group);
      // 묶음 이름만 쳤다(orbit memory) - 모르는 명령이 아니라 '무엇을 할지'가 빠진 것이다. 그 묶음에서 할 수 있는 것을 바로 보인다.
      if (sub === undefined && mine !== null) io.err(`${e.message.startsWith("모르는 명령:") ? `orbit ${group} 뒤에 할 일을 적어 주세요.` : e.message}\n\n${mine}`);
      else io.err(unknown ? unknownCommandText(group === "brain" ? "모르는 명령: 모델 명령을 확인해 주세요" : `모르는 명령: ${argv.join(" ")}`, argv) : `${e.message}\n\n${mine ?? usage()}`);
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
