// 지금 어느 저장소·어느 커밋을 보고 있는지 git 에서 읽는다. 승인한 repo 가 아니면 여기서 거절한다.
import { basename } from "node:path";
import type { Current, RepoIdentity } from "../contract/types.ts";
import { GitError, REPO_IDENTITY_TIMEOUT_SEC, commonDirAsync as commonDir, defaultBaseAsync as defaultBase, diffOfAsync as diffOf, patchIdOfAsync as patchIdOf, resolveCommitAsync as resolveCommit, rootCommitAsync as rootCommit, toplevelAsync as toplevel, treeOfAsync as treeOf, tryGit } from "./git.ts";
import { type PolicyResolution, resolvePolicy } from "./policy.ts";
import { type ApprovedRepo, findApproved, identityOf, readConfig } from "./repos.ts";
import { type Store, storeFor } from "./store.ts";

export type ContextCode = "NOT_A_REPO" | "NOT_APPROVED" | "BAD_REV" | "UNAVAILABLE";

export type RepoContext = {
  top: string;
  store: Store;
  approved: ApprovedRepo;
  repo: RepoIdentity;
  headCommit: string;
  headTree: string;
  baseCommit: string;
  /** base 를 따로 안 줬고 기본 base 도 못 찾아 head 를 base 로 쓴 경우의 안내. */
  baseNote: string | null;
  /** 위 경우 true - head 가 곧 base 라서 head 의 정책을 "보호된 base 정책"으로 믿을 수 없다. */
  baseFallback: boolean;
  patchId: string;
  /** 같은 계산의 카드/리뷰 지문에만 넘기는 고정 OID diff. 요청 사이에는 보관하지 않는다. */
  diff?: string | null;
};

export type ContextResult = { ok: true; ctx: RepoContext } | { ok: false; code: ContextCode; message: string };

/**
 * fixed: 같은 계산이 방금 고정한 답 - repoDir 의 toplevel, 그 저장소에서 해석한 head · base 커밋 OID(#433, 판정 읽기 길만).
 * 주면 그 세 질문(경로 → toplevel, OID → 같은 OID)을 다시 하지 않는다. ref 는 다시 읽지 않던 것이라 결과가 같다.
 * 쓰기 직전 판정 · 검사 · 리뷰 · 카드는 넘기지 않는다(지금과 같은 길). 요청 사이로 넘기지 않는다.
 */
export type ContextOptions = { repoDir: string; home: string; base?: string; head?: string; includeDiff?: boolean; fixed?: { top: string; head: string; base: string } };

const repoUnconfirmed = { ok: false, code: "UNAVAILABLE", message: "저장소를 확인하지 못했어요 - 다시 읽어 주세요" } as const;

export async function readContext(opts: ContextOptions): Promise<ContextResult> {
  let top: string;
  try {
    top = opts.fixed?.top ?? await toplevel(opts.repoDir, REPO_IDENTITY_TIMEOUT_SEC);
  } catch (e) {
    if (e instanceof GitError && e.timedOut) return repoUnconfirmed;
    return { ok: false, code: "NOT_A_REPO", message: `git 저장소가 아니에요: ${opts.repoDir}` };
  }
  const headCommit = opts.fixed?.head ?? (await resolveCommit(top, opts.head ?? "HEAD"));
  if (headCommit === null) return { ok: false, code: "BAD_REV", message: `검사할 head 를 찾지 못했어요: ${opts.head ?? "HEAD"}` };

  let root: string;
  let headTree: string;
  try {
    root = await rootCommit(top, headCommit, REPO_IDENTITY_TIMEOUT_SEC);
    headTree = (await treeOf(top, headCommit));
  } catch (e) {
    if (e instanceof GitError && e.timedOut) return repoUnconfirmed;
    return { ok: false, code: "BAD_REV", message: (e as GitError).message };
  }

  const approved = findApproved(readConfig(opts.home), root, top); // GUARD:orb79-live-request
  if (approved === undefined) {
    return { ok: false, code: "NOT_APPROVED", message: `승인하지 않은 저장소예요. 먼저 'orbit repo add' 로 승인해 주세요: ${basename(top)}` };
  }

  let baseCommit: string;
  let baseNote: string | null = null;
  let baseFallback = false;
  if (opts.base !== undefined) {
    const b = opts.fixed?.base ?? (await resolveCommit(top, opts.base));
    if (b === null) return { ok: false, code: "BAD_REV", message: `base 를 찾지 못했어요: ${opts.base}` };
    baseCommit = b;
  } else {
    const found = (await defaultBase(top, headCommit));
    baseCommit = found ?? headCommit;
    if (found === null) baseNote = "기본 base(main·master)를 못 찾아 head 를 base 로 썼어요";
    baseFallback = found === null;
  }
  // 승인과 OID 고정 뒤 독립인 위치 질문과 diff→patch 사슬만 겹친다.
  const [location, patch] = await Promise.allSettled([commonDir(top), (async () => { // GUARD:orb79-independent-group
    const diff = await diffOf(top, baseCommit, headCommit); // GUARD:orb79-fixed-oids
    return { diff, patchId: await patchIdOf(top, baseCommit, headCommit, diff) }; // GUARD:orb79-share-diff
  })()]);
  if (location.status === "rejected") throw location.reason;
  if (patch.status === "rejected") throw patch.reason;
  const store = storeFor(location.value);
  const { diff, patchId } = patch.value;
  return {
    ok: true,
    ctx: {
      top,
      store,
      approved,
      repo: identityOf(approved),
      headCommit,
      headTree,
      baseCommit,
      baseNote,
      baseFallback,
      patchId,
      ...(opts.includeDiff === true ? { diff } : {}),
    },
  };
}

/**
 * 정책을 읽는다(고정본 > base). 기본 base 를 못 찾아 head 가 base 를 대신한 경우 head 의 정책을 보호된 정책으로 승격하지 않고
 * NO_BASE 로 거절한다 - 사용자 고정본이 있으면 base 가 정책에 쓰이지 않으니 그대로 통과한다.
 */
export async function resolvePolicyFor(ctx: RepoContext, home: string): Promise<PolicyResolution> {
  const r = (await resolvePolicy({ repoDir: ctx.top, home, rootCommit: ctx.repo.rootCommit, baseCommit: ctx.baseCommit }));
  if (r.ok && r.value.contract.source === "protected-base" && ctx.baseFallback) {
    return { ok: false, code: "NO_BASE", message: "기본 base(main·master)를 못 찾았어요. --base 로 알려 주거나 정책을 'orbit policy pin' 으로 고정해 주세요" };
  }
  return r;
}

/** 비동기 준비 뒤 쓰기 직전에 승인 철회를 다시 확인한다. ref/OID는 다시 해석하지 않는다. */
export function contextApproved(ctx: RepoContext, home: string): boolean {
  return findApproved(readConfig(home), ctx.repo.rootCommit, ctx.top) !== undefined;
}

/** 영수증 신선도·판정에 쓸 현재 값. 로컬 검사는 head tree 를 그대로 검사하므로 합친 결과 tree = head tree 다. */
export function buildCurrent(ctx: RepoContext, policyFingerprint: string): Current {
  return {
    repo: ctx.repo,
    baseCommit: ctx.baseCommit,
    headTree: ctx.headTree,
    headCommits: [ctx.headCommit],
    resultTree: ctx.headTree,
    patchId: ctx.patchId,
    policyFingerprint,
    diffFingerprint: "none",
    instructionsFingerprint: "none",
  };
}

export const hasGitHead = (dir: string): boolean => tryGit(dir, ["rev-parse", "--verify", "--quiet", "HEAD"]).status === 0;
