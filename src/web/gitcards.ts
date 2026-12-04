// git 결정 카드(계약 v0)를 웹에서 - CLI `orbit card` 와 같은 함수·같은 규칙(접수 ≠ 적용, 본 화면 해시, 접수·적용 직전 재확인).
// 웹 세션 사람은 터미널이 만든 한 번 쓰는 토큰으로 들어왔으므로 신원 확인됨(channel "web")으로 접수한다.
import { recordCodexTrust } from "../brains/codex-trust.ts";
import type { App } from "../core/app.ts";
import { assertActive, runForApp } from "../core/drain.ts";
import { audit } from "../core/audit.ts";
import { all, one, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { type HeadRef, admit, checkWrapperFor, externalHeadOf } from "../core/hooks.ts";
import { loadMergeObservations } from "../merge/records.ts";
import { rememberGitDecision } from "../memory/memory.ts";
import { type Person, canApprove, getProject, projectOfRepo } from "../org/projects.ts";
import { endRun, startRun, touchRun } from "../org/runs.ts";
import { ensureOrg } from "../org/schema.ts";
import { type Assessment, type CardView, assessCard, prepareCardAssessment, prepareCardEvidence } from "../runner/card.ts";
import { runCheck } from "../runner/check.ts";
import { type CheckLog, readCheckLog } from "../runner/check-log.ts";
import { type RepoContext, contextApproved, readContext } from "../runner/context.ts";
import { ANSWERS, VIEW_CHANGED_MESSAGE, type CardRecord, applyAnswer, cardStateOf, expireIfStale, freshnessOfVersion, issueCard, listCardIds, loadCard, receiveAnswer } from "../runner/decisions.ts";
import { loadAgents, pickAgent } from "../runner/agents.ts";
import { type ReviewExecution, type ReviewOptions, reviewRunInfo, runReview } from "../runner/review.ts";
import { type ReviewSpend, UNKNOWN_SPEND } from "../runner/review-output.ts";
import { isAncestor, repoTargetOf, targetRefOf } from "../merge/gate.ts";
import { resolveCommitAsync } from "../runner/git.ts";
import { normalizePath } from "../runner/repos.ts";
import { cardStateStamp } from "./card-state-stamp.ts";
import { assessOff, readContextOff } from "./offload.ts";

const REV = /^[A-Za-z0-9._/-]{1,100}$/;

export function repoOf(app: App, projectId: string, rootCommit: string): { path: string; name: string } {
  const p = getProject(app, projectId);
  const r = p.repos.find((x) => x.rootCommit === rootCommit);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "이 프로젝트에 붙은 저장소가 아니에요");
  return r;
}

export function safeRev(v: unknown): string | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v !== "string") throw new OrbitError("BAD_INPUT", "리비전 이름은 글자여야 해요");
  if (!REV.test(v) || v.startsWith("-") || v.includes("..")) throw new OrbitError("BAD_INPUT", "리비전 이름이 안전하지 않아요");
  return v;
}

async function ctxOf(app: App, path: string, head?: string, base?: string): Promise<RepoContext> {
  const r = (await readContext({ repoDir: path, home: app.home, head, base, includeDiff: true }));
  if (!r.ok && r.code === "UNAVAILABLE") throw new OrbitError(r.code, r.message);
  if (!r.ok) throw new OrbitError(r.code === "NOT_APPROVED" ? "FORBIDDEN" : "BAD_INPUT", r.message);
  return r.ctx;
}

const reread = async (app: App, path: string, head?: string, base?: string): Promise<RepoContext | null> => {
  const r = (await readContext({ repoDir: path, home: app.home, head, base, includeDiff: true }));
  if (!r.ok) return null;
  return r.ctx;
};

export type CardState = {
  available: boolean;
  reason?: string;
  code?: string;
  cardId?: string;
  view?: CardView;
  viewHash?: string;
  head?: string;
  /** 이 변경의 base 커밋 - head 와 같으면 빈 변경(결정할 것이 없다). */
  base?: string;
  versions?: { version: number; state: string; answer: string | null; answeredBy: string | null; /** 답한 사람의 신원이 확인됐는가 - 답이 없거나 모르면 false. */ identityVerified: boolean; applied: boolean; expiredReason: string | null; fresh: boolean; staleReason: string | null; issuedViewHash: string | null; issuedAt?: string; answeredAt?: string }[];
  latest?: number;
  invalid?: string[];
  /** 같은 저장소의 다른 변경(다른 base·tree)의 카드 - 읽기만 한다. 이 변경에는 효력이 없다. */
  others?: { cardId: string; version: number; state: string; answer: string | null; tree: string; head: string; base: string; at: string }[];
};

const ATTENTION_CARD_LIMIT = 32;
const attentionCards = new Map<string, { stamp: string; state: CardState }>();

export async function cardState(app: App, path: string, head?: string, base?: string, reviewBrain?: string, reuse = false): Promise<CardState> {
  let ctx: RepoContext;
  try {
    ctx = (await ctxOf(app, path, head, base)); // GUARD:orb79-live-request
  } catch (e) {
    return { available: false, reason: (e as Error).message, code: (e as OrbitError).code };
  }
  const { policy, calculate } = await prepareCardEvidence(ctx, app.home, reviewBrain);
  const key = reuse ? JSON.stringify([app.home, path, head, base, reviewBrain]) : null;
  const stamp = reuse && policy !== null ? cardStateStamp(ctx, app.home, policy, reviewBrain) : null;
  if (key !== null) {
    const memo = attentionCards.get(key);
    if (stamp !== null && memo?.stamp === stamp) return memo.state;
    attentionCards.delete(key);
  }
  const a = calculate();
  if (!a.ok) return { available: false, reason: a.message, code: a.code };
  expireIfStale(ctx.store, a.cardId, a.current, app.now());
  const rec: CardRecord | null = loadCard(ctx.store, a.cardId);
  const versions = (rec?.versions ?? []).map((v) => {
    const fr = freshnessOfVersion(rec as CardRecord, v.version, a.current);
    return {
      version: v.version,
      state: cardStateOf(rec as CardRecord, v.version),
      answer: v.answer?.answer ?? null,
      answeredBy: v.answer?.by.name ?? null,
      identityVerified: v.answer?.by.identityVerified === true,
      applied: v.applied !== null,
      expiredReason: v.expired?.reason ?? null,
      fresh: fr.fresh,
      staleReason: fr.fresh ? null : fr.reason,
      issuedViewHash: v.stored?.hash ?? null,
      issuedAt: v.issued.at,
      answeredAt: v.answer?.at,
    };
  });
  // 다른 변경의 카드는 만료를 기록하지 않는다 - 다른 가지(branch)의 살아 있는 카드를 이 화면이 만료시키면 안 된다.
  const others = listCardIds(ctx.store)
    .filter((id) => id !== a.cardId)
    .flatMap((id) => {
      const r = loadCard(ctx.store, id);
      const v = r?.versions.find((x) => x.version === r.latest);
      if (r === null || v === undefined) return [];
      return [{ cardId: id, version: v.version, state: cardStateOf(r, v.version), answer: v.answer?.answer ?? null, tree: v.issued.target.tree, head: v.issued.target.headCommit, base: v.issued.target.baseCommit, at: v.issued.at }];
    })
    .sort((x, y) => (x.at < y.at ? 1 : -1))
    .slice(0, 20);
  const state: CardState = { available: true, cardId: a.cardId, view: a.view, viewHash: a.hash, head: ctx.headCommit, base: ctx.baseCommit, versions, latest: rec?.latest ?? 0, invalid: rec?.invalid ?? [], others };
  if (key !== null && stamp !== null && policy !== null && a.invalid.length === 0 && state.invalid?.length === 0
    && stamp === cardStateStamp(ctx, app.home, policy, reviewBrain)) {
    attentionCards.set(key, { stamp, state });
    if (attentionCards.size > ATTENTION_CARD_LIMIT) {
      const oldest = attentionCards.keys().next().value;
      if (oldest !== undefined) attentionCards.delete(oldest);
    }
  }
  return state;
}

/**
 * 검사 영수증 하나의 로그와 실패한 테스트 이름(ORB-253) - 읽기만. 이 저장소의 영수증이 아니면 NOT_FOUND.
 * 로그는 검사가 쓸 때 이미 비밀을 가렸다. 저장소 승인이 철회됐으면 읽지 않는다(readContext 가 막는다).
 */
export async function checkLogOf(app: App, path: string, receiptId: string): Promise<CheckLog> {
  const ctx = await ctxOf(app, path);
  const r = await readCheckLog(ctx.store, ctx.repo.rootCommit, receiptId);
  if (r === null) throw new OrbitError("NOT_FOUND", "이 저장소의 검사 기록이 아니에요");
  return r;
}

/** 카드를 낼 지금 증거 - 비동기 Git으로 맥락 읽기 + 카드 화면 만들기. 일꾼 스레드도 이 함수를 돈다(#55). */
export async function assessFor(app: App, path: string, head?: string, base?: string): Promise<{ ctx: RepoContext; a: Assessment }> {
  const ctx = (await ctxOf(app, path, head, base));
  return { ctx, a: (await assessCard(ctx, app.home)) };
}

/**
 * 기본 대상 가지(이 저장소의 기본 브랜치, 프로젝트가 없으면 main·master)에 이미 합친 변경인가 - 카드의 단위는 (base, head) 범위다.
 * 같은 범위를 그 가지에 합친 기록이 있거나, head·base 를 안 줘 빈 변경이 됐는데 head 가 그 가지에 이미 들어 있으면 참.
 * 다른 base 로 고른 범위(release 승격 등)와 다른 가지에만 합친 변경은 막지 않는다. 발급을 막기만 하므로 통과로 가는 길이 생기지 않는다. 모르면 막지 않는다.
 */
async function mergedIntoDefault(app: App, ctx: RepoContext, a: Assessment): Promise<boolean> {
  const items = loadMergeObservations(ctx.store).items;
  if (items.length === 0) return false; // 합친 기록이 없으면 git 을 더 띄우지 않는다(warm 발급의 git 횟수 상한)
  // 이 저장소가 붙은 프로젝트가 있으면 그 저장소의 기본 브랜치(#470, 머지 게이트의 기본 대상과 같다). 이름은 저장할 때 모양을 검사했다.
  const project = projectOfRepo(app, ctx.repo.rootCommit);
  const own = project === null ? undefined : repoTargetOf(app, project.id, ctx.repo.rootCommit);
  const ref = own ?? await targetRefOf(ctx.top, undefined);
  const merges = items.filter((o) => o.targetRef === ref);
  if (merges.length === 0) return false;
  if (a.ok && merges.some((o) => o.changeId === a.changeId)) return true;
  if (ctx.headCommit !== ctx.baseCommit || ctx.baseFallback) return false;
  const tip = await resolveCommitAsync(ctx.top, ref);
  return tip !== null && (await isAncestor(ctx.top, ctx.headCommit, tip)) === true;
}

type Issued = { kind: string; version: number; cardId: string; head: string; base: string };

/**
 * 카드 · 검사 기록 · 리뷰 알림에 달 프로젝트 번호(#433) - 이 저장소를 보이는 프로젝트가 하나로 확인될 때만. 모르면 번호 없이(화면은 모든 저장소 화면에서 다시 읽는다).
 * 한 첫 커밋은 한 프로젝트에만 붙는다(project_repos 기본 키). 같은 폴더가 다른 첫 커밋으로 다른 프로젝트에도 붙어 있으면 그 화면도 이 폴더를 읽으니 모름으로 둔다.
 * 알림의 덧붙임일 뿐이라 읽지 못해도 쓰기를 실패시키지 않는다(모름).
 */
function noticeProjectOf(app: App, ctx: RepoContext): string | undefined {
  try {
    const key = normalizePath(ctx.top);
    const rows = all<{ project_id: string; root_commit: string; path: string }>(app.db, "SELECT project_id, root_commit, path FROM project_repos");
    const ids = new Set(rows.filter((r) => r.root_commit === ctx.repo.rootCommit || normalizePath(r.path) === key).map((r) => r.project_id));
    return ids.size === 1 ? [...ids][0] : undefined;
  } catch {
    return undefined;
  }
}

function issueAssessed(app: App, actor: string, { ctx, a }: { ctx: RepoContext; a: Assessment }, renew: boolean, merged: boolean): Issued {
  if (!a.ok) throw new OrbitError("HOLD", `카드를 만들 수 없어요(${a.code}): ${a.message}`);
  if (merged) throw new OrbitError("CONFLICT", "이미 합친 변경이에요 - 새 카드를 낼 수 없어요"); // GUARD:orb187-merged-target
  const r = issueCard(ctx.store, { cardId: a.cardId, target: a.target, question: a.view.question, options: a.view.options.map((x) => x.answer), viewHash: a.hash, view: a.view, renew, now: app.now() });
  if (r.kind === "refused") throw new OrbitError("CONFLICT", `${r.code}: ${r.message}`);
  audit(app, actor, "card.issue", a.cardId, { version: r.version, kind: r.kind });
  app.bus.emit("card", { id: a.cardId, projectId: noticeProjectOf(app, ctx) });
  return { kind: r.kind, version: r.version, cardId: a.cardId, head: ctx.headCommit, base: ctx.baseCommit };
}

export async function issueGitCard(app: App, path: string, actor: string, o: { head?: string; base?: string; renew?: boolean; beforeWrite?: () => void } = {}): Promise<Issued> {
  const assessed = await assessFor(app, path, o.head, o.base);
  const merged = await mergedIntoDefault(app, assessed.ctx, assessed.a); // GUARD:orb187-no-await-after-recheck - 아래 재확인 뒤로는 await 를 두지 않는다
  assertActive(app);
  if (!contextApproved(assessed.ctx, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
  o.beforeWrite?.();
  return issueAssessed(app, actor, assessed, o.renew === true, merged);
}

/** issueGitCard 와 같되 증거 읽기는 일꾼 스레드에서(#55) - 데몬의 위임·하트비트·웹이 쓴다. 발급(쓰기)은 이 스레드에서 한다. */
export async function issueGitCardOff(app: App, path: string, actor: string, o: { head?: string; base?: string; renew?: boolean; beforeWrite?: () => void } = {}): Promise<Issued> {
  const assessed = await assessOff(app, path, o.head, o.base);
  const merged = await mergedIntoDefault(app, assessed.ctx, assessed.a); // GUARD:orb187-no-await-after-recheck - 아래 재확인 뒤로는 await 를 두지 않는다
  assertActive(app);
  if (!contextApproved(assessed.ctx, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
  o.beforeWrite?.();
  return issueAssessed(app, actor, assessed, o.renew === true, merged);
}

/**
 * 사람이 화면에서 본 카드가 지금 이 변경의 카드인지 - 다른 변경(다른 base·tree)의 카드를 보고 누른 답·적용이 지금 카드에 붙지 않게.
 * 웹은 카드 id 를 늘 보낸다(없으면 거절, 다르면 409).
 */
function sameCard(seen: unknown, current: string): void {
  if (typeof seen !== "string" || seen === "") throw new OrbitError("BAD_INPUT", "화면에서 본 카드 id(cardId)가 없어요");
  if (seen !== current) throw new OrbitError("CONFLICT", "STALE_CARD: 화면에서 본 카드가 지금 이 변경의 카드와 달라요 - 새로 고쳐 다시 확인하세요");
}

export async function answerGitCard(app: App, projectId: string, path: string, person: Person, o: { answer: unknown; seenViewHash: unknown; cardId: unknown; version?: unknown; head?: string; base?: string }): Promise<{ cardId: string; version: number; answer: string }> {
  if (typeof o.answer !== "string" || !(ANSWERS as readonly string[]).includes(o.answer)) throw new OrbitError("BAD_INPUT", `답은 ${ANSWERS.join("·")} 중 하나`);
  if (typeof o.seenViewHash !== "string") throw new OrbitError("BAD_INPUT", "본 화면 해시가 없어요");
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정을 할 수 없어요`);
  const ctx = (await ctxOf(app, path, o.head, o.base));
  const a = (await assessCard(ctx, app.home));
  if (!a.ok) throw new OrbitError("HOLD", a.message);
  sameCard(o.cardId, a.cardId);
  const rec = loadCard(ctx.store, a.cardId);
  if (rec === null || rec.versions.length === 0) throw new OrbitError("NOT_FOUND", "카드가 아직 발급되지 않았어요");
  // CLI 처럼 지금 다시 만든 화면이 사람이 본 화면과 같아야 한다 - 그새 근거(검사·AI 지적·사람의 처리)가 바뀌었으면 옛 화면을 보고 누른 답이다.
  if (o.seenViewHash !== a.hash) throw new OrbitError("CONFLICT", `VIEW_CHANGED: ${VIEW_CHANGED_MESSAGE}`);
  const version = typeof o.version === "number" ? o.version : rec.latest;
  const latest = (await reread(app, path, o.head, o.base));
  if (latest === null) throw new OrbitError("HOLD", "접수 직전에 변경을 다시 읽지 못했어요");
  const assess = await prepareCardAssessment(latest, app.home);
  const final = assess();
  if (!final.ok) throw new OrbitError("HOLD", final.message);
  sameCard(o.cardId, final.cardId);
  if (o.seenViewHash !== final.hash) throw new OrbitError("CONFLICT", `VIEW_CHANGED: ${VIEW_CHANGED_MESSAGE}`); // GUARD:orb79-r1-web-answer
  assertActive(app);
  repoOf(app, projectId, latest.repo.rootCommit);
  if (!contextApproved(latest, app.home) || !canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", "접수 직전에 저장소 승인 또는 결정 권한이 바뀌었어요");
  const r = receiveAnswer(ctx.store, { cardId: a.cardId, version, answer: o.answer, by: { name: person.name, identityVerified: true }, channel: "web", current: final.current, seenViewHash: o.seenViewHash, now: app.now() });
  if (!r.ok) throw new OrbitError("CONFLICT", `${r.code}: ${r.message}`);
  audit(app, `person:${person.id}`, "card.answer", a.cardId, { version, answer: o.answer });
  app.bus.emit("card", { id: a.cardId, projectId });
  return { cardId: a.cardId, version, answer: o.answer };
}

export async function applyGitCard(app: App, projectId: string, path: string, actor: string, o: { cardId: unknown; version: unknown; head?: string; base?: string; beforeWrite?: () => void }): Promise<{ cardId: string; version: number; already: boolean }> {
  // 적용은 화면에서 본 카드·버전 그대로만 - 빠지면 "지금 최신"으로 넘겨짚지 않는다.
  if (typeof o.version !== "number" || !Number.isInteger(o.version) || o.version < 1) throw new OrbitError("BAD_INPUT", "적용할 카드 버전(version)이 없어요");
  const ctx = (await ctxOf(app, path, o.head, o.base));
  const a = (await assessCard(ctx, app.home));
  if (!a.ok) throw new OrbitError("HOLD", a.message);
  sameCard(o.cardId, a.cardId);
  const rec = loadCard(ctx.store, a.cardId);
  if (rec === null || rec.versions.length === 0) throw new OrbitError("NOT_FOUND", "카드가 아직 발급되지 않았어요");
  const version = o.version;
  const latest = (await reread(app, path, o.head, o.base));
  if (latest === null) throw new OrbitError("HOLD", "적용 직전에 변경을 다시 읽지 못했어요");
  const assess = await prepareCardAssessment(latest, app.home);
  assertActive(app);
  repoOf(app, projectId, latest.repo.rootCommit);
  if (!contextApproved(latest, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
  o.beforeWrite?.();
  const final = assess();
  if (!final.ok) throw new OrbitError("HOLD", final.message);
  if (freshnessOfVersion(rec, version, final.current).fresh && final.hash !== a.hash) throw new OrbitError("CONFLICT", `VIEW_CHANGED: ${VIEW_CHANGED_MESSAGE}`); // GUARD:orb79-r1-web-apply
  const r = applyAnswer(ctx.store, { cardId: a.cardId, version, current: final.current, now: app.now() });
  if (!r.ok) throw new OrbitError("CONFLICT", `${r.code}: ${r.message}`);
  audit(app, actor, "card.apply", a.cardId, { version });
  try {
    // 적용된 결정을 그 프로젝트 메모리에 결정 기억 한 줄로(ORB-535, 같은 카드 버전은 한 번만). 못 남겨도 적용 응답은 그대로 - CLI 적용과 함께 틱 수집이 다시 본다.
    const v = loadCard(ctx.store, a.cardId)?.versions.find((x) => x.version === version);
    if (v !== undefined && v.answer !== null && v.applied !== null) {
      const root = latest.repo.rootCommit;
      rememberGitDecision(app, {
        projectId,
        repoRoot: root,
        repoName: repoOf(app, projectId, root).name,
        cardId: a.cardId,
        version,
        answer: v.answer.answer,
        by: v.answer.by.name,
        appliedAt: v.applied.at,
        target: { baseCommit: v.applied.target.baseCommit, headCommit: v.applied.target.headCommit, tree: v.applied.target.tree },
      });
    }
  } catch {
    /* 기억을 못 남겨도 적용은 끝났다 */
  }
  app.bus.emit("card", { id: a.cardId, projectId });
  return { cardId: a.cardId, version, already: r.already };
}

/** 사람이 준 신뢰 값 - 확인한 head 커밋(40자). 없으면 null, 다른 꼴이면 BAD_INPUT(아무 값이나 "믿음"으로 받지 않는다). */
export function trustHeadOf(v: unknown): string | null {
  if (v === undefined || v === null || v === false) return null;
  if (typeof v === "string" && /^[0-9a-f]{40}$/.test(v)) return v;
  throw new OrbitError("BAD_INPUT", "trustExternal 에는 확인한 head 커밋(40자 16진수)을 주세요");
}

/**
 * 검사 앞의 바깥 코드 문(ORB-5) - head 가 사람이 받은 바깥 변경(PR·MR)의 코드면, 사람이 그 head 커밋을 보고 이 PC 에서 돌려도 된다고 확인했을 때
 * (trust = 확인한 head 커밋), 그리고 검사가 실제로 쓸 커밋이 바로 그 커밋일 때만 연다 - 확인 창을 보는 사이 가지가 움직이면 새 커밋은 다시 묻는다.
 * 확인은 감사 hostchange.trust(그 head·tree)로 남는다. 웹 검사와 CLI 검사가 같은 문을 쓴다.
 */
export function externalGate(app: App, actor: string, trust: string | null, where: string): (h: HeadRef) => Promise<{ code: "EXTERNAL_HEAD"; message: string } | null> {
  return async (h) => {
    const ext = (await externalHeadOf(app, h));
    if (ext === null) return null;
    if (trust !== h.commit)
      return {
        code: "EXTERNAL_HEAD",
        message:
          trust === null
            ? `이 head(${h.commit.slice(0, 12)})는 바깥 변경 ${ext.display} 의 코드예요 - 사람이 그 head 를 읽고 이 PC 에서 돌려도 된다고 확인할 때만 검사해요(화면의 확인 창 · CLI --trust-external ${h.commit}). 자동 검사는 바깥 코드를 돌리지 않아요. 이미 머지된 변경이면 base branch 를 받아 온 뒤 그 바깥 변경을 '다시 읽기' 하세요`
            : `확인한 head(${trust.slice(0, 12)})와 지금 검사할 head(${h.commit.slice(0, 12)})가 달라요 - 바깥 변경 ${ext.display} 의 코드라 그 head 를 다시 확인해야 검사해요`,
      };
    audit(app, actor, "hostchange.trust", ext.id, { where, repoRoot: h.repoRoot, commit: h.commit, tree: h.tree });
    return null;
  };
}

/**
 * 사람이 누른 검사 - 저장소 코드를 내 권한으로 실행한다(사람이 직접 고른 행동). 그 저장소 프로젝트의 실행 장소가 docker 면 컨테이너 안에서 돈다(ORB-33).
 * head 가 바깥 변경의 코드면 trustExternal(확인한 그 head 커밋)이 있어야 돈다(externalGate) - 하트비트 자동 검사는 이 확인을 줄 수 없어 늘 거절된다(합의안: 외부 PR/MR 코드 자동 실행 금지).
 */
export async function checkNow(app: App, path: string, actor: string, o: { head?: string; base?: string; trustExternal?: string | null } = {}): Promise<{ outcome: string; status?: string; receiptId?: string; message?: string; code?: string }> {
  assertActive(app);
  ensureOrg(app);
  const ctx = await runForApp(app, () => ctxOf(app, path, o.head, o.base));
  const key = normalizePath(ctx.top);
  const owner = one<{ project_id: string; path: string }>(app.db, "SELECT project_id, path FROM project_repos WHERE root_commit = ?", ctx.repo.rootCommit);
  if (owner === undefined || normalizePath(owner.path) !== key) throw new OrbitError("HOLD", "검사할 저장소의 프로젝트를 하나로 확인하지 못했어요 - 실행하지 않아요");
  const wrap = checkWrapperFor(app, owner.project_id);
  await runForApp(app, () => wrap?.prepare?.());
  const r = await runForApp(app, () => runCheck({ repoDir: ctx.top, home: app.home, env: app.env, app, head: o.head, base: o.base, now: app.now, wrap, admit: externalGate(app, actor, o.trustExternal ?? null, "web"), readContext: (c) => readContextOff(app, c) }));
  audit(app, actor, "check.run", path, { outcome: r.kind });
  app.bus.emit("receipt", { projectId: noticeProjectOf(app, ctx) });
  if (r.kind === "refused") return { outcome: "refused", code: r.code, message: `${r.code}: ${r.message}` };
  return { outcome: "receipt", status: r.status.state, receiptId: r.receipt.id };
}

/**
 * AI 리뷰를 run(kind review)으로 남기며 돌린다 - 리뷰 에이전트를 부르는 일이라 입장 검사(ESTOP·예산)를 먼저 통과해야 하고,
 * 끝나면 예산 원장에 한 run 으로 잡힌다(사용량을 모르면 토큰·금액 예산은 "모름" - 0 으로 치지 않는다). 막히면 리뷰하지 않고 held 를 돌려준다.
 * 에이전트를 부르지 않고 끝난 리뷰(거절·not-run)는 run 을 held 로 닫는다 - 예산 원장이 "두뇌를 안 부름"으로 보고 횟수를 세지 않는다.
 */
export async function reviewAsRun(
  app: App,
  path: string,
  actor: string,
  o: { agent?: string; head?: string; base?: string; trigger: "human" | "auto"; projectId: string; agentId?: string | null; refs?: Record<string, unknown> },
): Promise<{ outcome: string; state?: string; reviewId?: string; reviewStatus?: string; message?: string; code?: string; runId?: string }> {
  assertActive(app);
  // 임대는 리뷰 에이전트의 제한 시간 + 여유 - 짧으면 도는 중에 회수돼 예산 자리를 놓친다. 설정을 못 읽으면 최대(3600초)로 둔다.
  let timeoutSec = 3600;
  try {
    timeoutSec = pickAgent(loadAgents(app.home), o.agent)?.timeoutSec ?? 3600;
  } catch {
    /* 설정 오류는 리뷰가 거절로 알려 준다 */
  }
  // 입장 검사와 run 만들기는 한 덩어리(BEGIN IMMEDIATE)다 - 다른 실행(데몬·CLI)이 그 사이에 들어와 같은 예산 자리를 함께 차지하지 않게(Codex r2).
  const started = tx(app.db, () => {
    const adm = admit(app, { kind: "review", trigger: o.trigger, agentId: o.agentId ?? null, projectId: o.projectId });
    return adm.ok ? { adm, run: startRun(app, { kind: "review", agentId: o.agentId ?? null, projectId: o.projectId, leaseSec: timeoutSec + 300, refs: o.refs ?? {} }) } : { adm, run: null };
  });
  const adm = started.adm;
  if (!adm.ok || started.run === null) return { outcome: "held", code: adm.ok ? "ADMISSION_ERROR" : adm.code, message: adm.ok ? "run 을 만들지 못했어요" : `${adm.code}: ${adm.reason}` };
  const r0 = started.run;
  try {
    const { spend, execution, reviewReason, ...r } = await reviewNow(app, path, actor, { agent: o.agent, head: o.head, base: o.base, runId: r0.id, onExecution: (execution) => touchRun(app, r0.id, { refs: reviewRunInfo({ execution }) }) });
    const failed = r.reviewStatus === "failed" || r.reviewStatus === "aborted";
    // 리뷰 기록에서 이미 가린 이유만 기존 오류 길이 상한 안에서 옮긴다(원래 출력을 다시 읽지 않는다).
    const reason = failed ? (reviewReason ?? "").slice(0, 300) : null;
    // 에이전트를 부른 리뷰는 구조화 출력에서 읽은 사용량을 두뇌 위임 run 과 같은 칸(usage·costUsd·costStatus)에 남긴다 - 모르면 null(원장 usage_known=0).
    const used = spend ?? UNKNOWN_SPEND;
    endRun(
      app,
      r0.id,
      r.reviewId === undefined
        ? { status: "held", outcome: "review-refused", summary: "AI 리뷰를 하지 못했어요(에이전트를 부르지 않음)", error: (r.message ?? "").slice(0, 300) }
        : r.reviewStatus === "not-run"
          ? { status: "held", outcome: "review-not-run", summary: "AI 리뷰를 돌리지 않았어요(에이전트를 부르지 않음)", refs: { ...(o.refs ?? {}), ...reviewRunInfo({ execution }), reviewIds: [r.reviewId] } }
          : {
              status: failed ? "failed" : "succeeded",
              outcome: failed ? "FAILED" : r.state ?? "review",
              summary: failed ? "AI 리뷰 실패" : "AI 리뷰",
              error: reason,
              usage: used.usage,
              costUsd: used.usd,
              costStatus: used.costStatus,
              refs: { ...(o.refs ?? {}), ...reviewRunInfo({ execution }), reviewIds: [r.reviewId], usageComplete: used.usage !== null },
            },
    );
    return { ...r, runId: r0.id, ...(failed ? { message: reason ?? "" } : {}) };
  } catch (e) {
    endRun(app, r0.id, { status: "failed", outcome: "review-error", summary: "AI 리뷰 중 오류", error: String((e as Error).message ?? e).slice(0, 300) });
    throw e;
  }
}

export async function reviewNow(
  app: App,
  path: string,
  actor: string,
  o: { agent?: string; head?: string; base?: string; onExecution?: ReviewOptions["onExecution"]; runId?: string } = {},
): Promise<{ outcome: string; state?: string; reviewId?: string; reviewStatus?: string; reviewReason?: string | null; message?: string; spend?: ReviewSpend | null; execution?: ReviewExecution }> {
  let seen: RepoContext | undefined; // 알림의 프로젝트 번호에만 쓴다(#433) - 리뷰가 읽은 문맥 그대로
  const r = await runForApp(app, () => runReview({ repoDir: path, home: app.home, env: app.env, agent: o.agent, head: o.head, base: o.base, now: app.now, readContext: async (c) => { const x = await readContextOff(app, c); if (x.ok) seen = x.ctx; return x; }, onExecution: o.onExecution, onCodexTrust: (notice) => recordCodexTrust(app, notice, o.runId) }));
  audit(app, actor, "review.run", path, { outcome: r.kind });
  app.bus.emit("review", { projectId: seen === undefined ? undefined : noticeProjectOf(app, seen) });
  if (r.kind === "refused") return { outcome: "refused", message: `${r.code}: ${r.message}` };
  return { outcome: "review", state: r.status.state, reviewId: r.review.id, reviewStatus: r.review.status, reviewReason: r.review.notRunReason, spend: r.spend, execution: r.execution };
}
