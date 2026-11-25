// 출처별 근거(ORB-5) - 범위(head·base) 하나를 두고 누가 무엇을 말했는지 나눠 보인다: 호스트 보고 · 이 PC 직접 검사 · AI 제안 · 사람 결정.
// 이 판은 읽기만 한다(효력 없음). 승인 효력은 적용된 카드 답만이고(머지 게이트), 호스트 "성공"·AI "지적 없음"은 승인이 아니다.
//  · 미입증 주장: 호스트가 성공이라 했지만 Orbit 이 확인하지 못한 것 - 계약 판정(judgeEvidence)의 이유를 사람 말로.
//  · 빠졌을 수 있는 것: 호스트 검사 없음·도는 중·결과 모름·필수 검사 목록 안 읽음·직접 검사 없음·AI 리뷰 없음·적용된 결정 없음·head 없음·PR head 바뀜.
import { judgeEvidence } from "../contract/judge.ts";
import type { CheckReceipt, Current, HoldReason } from "../contract/types.ts";
import type { App } from "../core/app.ts";
import { resolveCommitAsync as resolveCommit, treeOfAsync as treeOf } from "../runner/git.ts";
import { STATUS_NAME } from "../runner/status.ts";
import { type HeadMatch, type HostChange, externalOfMatches, hostChangesOfHead } from "../tracker/hostchange.ts";
import { type CardState } from "./gitcards.ts";
import { cardStateOff } from "./offload.ts";

/** 호스트 보고를 두고 Orbit 이 확인하지 못한 것 - 계약 판정 이유 → 사람 말(호스트 보고용). */
const HOST_UNPROVEN: Partial<Record<HoldReason, string>> = {
  OTHER_TREE: "이 PC 의 코드와 맞춰 보지 못했어요",
  POLICY_UNPROTECTED: "어떤 검사 규칙으로 돌았는지 몰라요",
  IDENTITY_UNVERIFIED: "누가 어디서 돌렸는지 확인하지 못했어요",
  NO_REPORT_OR_ZERO_RUN: "몇 개가 실제로 돌고 몇 개를 건너뛰었는지 몰라요",
  MASKED_FAILURE: "가려진 실패가 없는지 몰라요",
  DIRTY_WORKTREE: "깨끗한 사본에서 돌았는지 몰라요",
  STALE: "이 PC 의 검사 규칙과 같은 기준인지 몰라요",
};
const RESULT_TEXT: Readonly<Record<CheckReceipt["result"], string>> = { passed: "성공", failed: "실패", "not-run": "안 돎", unknown: "모름" };

export type HostEvidenceView = {
  changeId: string;
  display: string;
  name: string;
  /** github check-run · github commit-status · gitlab commit-status · gitlab pipeline */
  tool: string;
  result: CheckReceipt["result"];
  resultText: string;
  at: string;
  /** 성공이라 했어도 확인하지 못한 것(사람 말). */
  unproven: string[];
};
export type HostChangeLink = {
  id: string;
  display: string;
  url: string | null;
  title: string;
  state: HostChange["state"];
  status: HostChange["status"];
  message: string;
  fetchedAt: string;
  /** 이 범위의 head 가 그 변경의 지금 head 인가(아니면 밀려난 옛 head). */
  current: boolean;
  headNow: string | null;
};

export type Provenance = {
  available: boolean;
  reason?: string;
  head?: string;
  base?: string;
  tree?: string;
  host: { changes: HostChangeLink[]; evidence: HostEvidenceView[] };
  /** 이 범위의 head 를 바깥 코드로 만드는 변경(검사 문과 같은 규칙 - 서버가 판정) - 없으면 null. */
  external: HostChangeLink | null;
  self: { state: string; label: string; receiptId: string | null; reasons: string[]; counts: string | null } | null;
  ai: { state: string; label: string; reviewId: string | null; total: number; requiredOpen: number; reason: string | null } | null;
  human: { applied: { version: number; answer: string | null; answeredBy: string | null } | null; pendingAnswers: number; latestState: string | null } | null;
  /** 카드 판(직접 검사·AI·결정)을 못 만든 까닭 - 정책을 못 읽음 등. */
  cardReason: string | null;
  unproven: string[];
  missing: string[];
};

const toolOf = (r: CheckReceipt): string => (r.adapter === undefined || r.adapter === null ? "?" : `${r.adapter.host} ${r.adapter.tool}`);
const short = (s: string): string => s.slice(0, 12);

/** 같은 저장소 판정은 hostChangesOfHead 가 했다 - 판정에는 그 보고의 저장소 이름표를 그대로 쓴다. */
function evidenceViews(hc: HostChange, current: Current): HostEvidenceView[] {
  return hc.evidence.map((r) => {
    const reasons = r.result === "passed" ? judgeEvidence(r, { ...current, repo: r.subject.repo }).reasons : [];
    return {
      changeId: hc.id,
      display: hc.display,
      name: r.scope[0] ?? "(이름 없음)",
      tool: toolOf(r),
      result: r.result,
      resultText: RESULT_TEXT[r.result],
      at: r.at,
      unproven: [...new Set(reasons.flatMap((x) => (HOST_UNPROVEN[x] === undefined ? [] : [HOST_UNPROVEN[x] as string])))],
    };
  });
}

/** 바깥 변경 하나만 두고 본 빈틈(호스트 쪽) - head 가 이 PC 에 없어도 쓸 수 있다. */
export function hostGaps(hc: HostChange): string[] {
  const out: string[] = [];
  if (hc.status !== "ok") out.push(`${hc.display} 을 마지막에 읽지 못했어요 - ${hc.message}`);
  if (hc.head === null) out.push(`${hc.display}: 호스트가 head 커밋을 알려 주지 않았어요`);
  else if (hc.bound === null) out.push(`${hc.display}: ${hc.unbound ?? "이 PC 에 묶지 못했어요"}${hc.fetchHint === null ? "" : ` - 직접 받으려면: ${hc.fetchHint}`}`);
  if (hc.evidence.length === 0) out.push(`${hc.display}: 호스트 검사 보고가 없어요`);
  const running = hc.evidence.filter((r) => r.result === "unknown").map((r) => r.scope[0] ?? "?");
  if (running.length > 0) out.push(`${hc.display}: 아직 도는 중이거나 결과를 모르는 호스트 검사 - ${running.join(", ")}`);
  const notRun = hc.evidence.filter((r) => r.result === "not-run").map((r) => r.scope[0] ?? "?");
  if (notRun.length > 0) out.push(`${hc.display}: 건너뛰었거나 취소돼서 돌지 않은 호스트 검사 - ${notRun.join(", ")}`);
  // 호스트의 필수 검사 목록(보호 규칙)은 읽지 않는다 - 요구되는 검사가 여기 다 있는지는 모른다.
  out.push(`${hc.display}: merge에 필요한 검사 목록은 읽지 않았어요. 이 기록에 필요한 검사가 다 있는지 몰라요.`);
  for (const n of hc.notes) out.push(`${hc.display}: ${n}`);
  if (hc.crossRepo === true) out.push(`${hc.display}: 다른 저장소(fork)에서 온 변경이에요 - 이 PC 에서 돌리려면 사람이 확인해야 해요`);
  return out;
}

/**
 * 범위 하나의 출처별 근거. head·base 는 검사·카드와 같은 규칙(safeRev)으로 받은 값. 카드 판은 일꾼 스레드에서(cardStateOff),
 * 호스트 보고는 사람이 받은 바깥 변경 중 이 저장소의 이 head(커밋 또는 같은 tree)를 가진 것에서.
 */
export async function provenanceOf(app: App, path: string, repoRoot: string, head?: string, base?: string): Promise<Provenance> {
  const empty: Provenance = { available: false, host: { changes: [], evidence: [] }, external: null, self: null, ai: null, human: null, cardReason: null, unproven: [], missing: [] };
  const cs: CardState = await cardStateOff(app, path, head, base);
  let headCommit: string;
  let tree: string;
  let baseCommit: string | undefined;
  if (cs.available && cs.head !== undefined && cs.view !== undefined) {
    headCommit = cs.head;
    tree = cs.view.tree;
    baseCommit = cs.base;
  } else {
    // 카드 판을 못 만들었어도(정책을 못 읽음 등) 호스트 보고는 보인다 - head 만 이 PC 에서 읽는다.
    const c = (await resolveCommit(path, head ?? "HEAD"));
    if (c === null) return { ...empty, reason: cs.reason ?? `head 를 찾지 못했어요: ${head ?? "HEAD"}` };
    headCommit = c;
    tree = (await treeOf(path, c));
  }
  const matches: HeadMatch[] = (await hostChangesOfHead(app, { repoRoot, commit: headCommit, tree }));
  const ext = (await externalOfMatches(app, { repoRoot, commit: headCommit, tree }, matches));
  const current = (fp: string): Current => ({
    repo: { rootCommit: "", localName: "", hostUrl: null }, // 보고마다 그 보고의 이름표로 바꿔 판정한다(evidenceViews)
    baseCommit: baseCommit ?? "unknown",
    headTree: tree,
    headCommits: [headCommit],
    resultTree: tree,
    patchId: "unknown",
    policyFingerprint: fp,
    diffFingerprint: "none",
    instructionsFingerprint: "none",
  });
  const cur = current(cs.view?.policy.fingerprint ?? "unknown");
  const evidence: HostEvidenceView[] = [];
  const unproven: string[] = [];
  const missing: string[] = [];
  for (const m of matches) {
    if (!m.current) {
      missing.push(`여기 나온 커밋은 ${m.change.display}의 이전 커밋이에요. ${m.change.head === null ? "현재 커밋을 확인하지 못했어요." : `현재 커밋은 ${short(m.change.head)}이에요.`} GitHub·GitLab 기록은 이 범위에 쓰지 않아요.`);
      continue;
    }
    const views = evidenceViews(m.change, cur);
    evidence.push(...views);
    for (const v of views) if (v.result === "passed") unproven.push(`${v.display} · ${v.name}: 호스트는 성공이라 했지만 확인하지 못했어요 - ${v.unproven.join(" · ")}`);
    const failed = views.filter((v) => v.result === "failed").map((v) => v.name);
    if (failed.length > 0) missing.push(`${m.change.display}: 호스트가 실패라고 보고한 검사 - ${failed.join(", ")}`);
    missing.push(...hostGaps(m.change));
  }
  if (matches.length === 0) missing.push("이 범위에는 GitHub·GitLab에서 받은 변경(PR·MR)이 없어요.");

  let self: Provenance["self"] = null;
  let ai: Provenance["ai"] = null;
  let human: Provenance["human"] = null;
  if (cs.available && cs.view !== undefined) {
    const v = cs.view;
    self = { state: v.checks.state, label: v.checks.label, receiptId: v.checks.receiptId, reasons: v.checks.reasons, counts: v.checks.counts };
    if (v.checks.state === "NOT_RUN" && v.checks.receiptId === null) missing.push("이 PC 직접 검사 없음 - 이 범위를 Orbit 이 직접 검사한 검사 기록이 없어요");
    else if (v.checks.state !== "PASS") missing.push(`이 PC 직접 검사가 통과가 아니에요: ${STATUS_NAME[v.checks.state]}${v.checks.reasons.length === 0 ? "" : ` (${v.checks.reasons.join(", ")})`}`);
    ai = { state: v.ai.state, label: v.ai.label, reviewId: v.ai.reviewId, total: v.ai.total, requiredOpen: v.ai.requiredOpen, reason: v.ai.reason };
    if (v.ai.reviewId === null) missing.push("AI 리뷰 없음 - 이 범위의 로컬 AI 리뷰가 없어요. AI 리뷰가 있어도 승인은 아니에요");
    else if (v.ai.state === "FAILED" || v.ai.state === "STALE" || v.ai.state === "UNKNOWN") missing.push(`AI 리뷰를 쓸 수 없어요: ${v.ai.label}`);
    const versions = cs.versions ?? [];
    const applied = versions.filter((x) => x.applied && x.fresh).sort((a, b) => b.version - a.version)[0];
    human = {
      applied: applied === undefined ? null : { version: applied.version, answer: applied.answer, answeredBy: applied.answeredBy },
      pendingAnswers: versions.filter((x) => x.answer !== null && !x.applied).length,
      latestState: versions.find((x) => x.version === cs.latest)?.state ?? null,
    };
    if (applied === undefined) missing.push(human.pendingAnswers > 0 ? "적용된 사람 결정 없음 - 접수된 답은 적용 전이라 효력이 없어요" : "적용된 사람 결정 없음 - 이 범위의 결정 카드 답이 없어요");
  } else missing.push(`직접 검사·AI 리뷰·사람 결정을 볼 수 없어요 - ${cs.reason ?? "카드 판을 만들지 못했어요"}`);

  const links: HostChangeLink[] = matches.map((m) => ({ id: m.change.id, display: m.change.display, url: m.change.url, title: m.change.title, state: m.change.state, status: m.change.status, message: m.change.message, fetchedAt: m.change.fetchedAt, current: m.current, headNow: m.change.head }));
  return {
    available: true,
    head: headCommit,
    ...(baseCommit === undefined ? {} : { base: baseCommit }),
    tree,
    host: { changes: links, evidence },
    external: ext === null ? null : (links.find((l) => l.id === ext.id) ?? null),
    self,
    ai,
    human,
    cardReason: cs.available ? null : (cs.reason ?? null),
    unproven,
    missing,
  };
}
