// 지금 어느 저장소·어느 커밋을 보고 있는지 git 에서 읽는다. 승인한 repo 가 아니면 여기서 거절한다.
import { basename } from "node:path";
import type { Current, RepoIdentity } from "../contract/types.ts";
import { type GitError, commonDir, defaultBase, diffOf, patchIdOf, resolveCommit, rootCommit, toplevel, treeOf, tryGit } from "./git.ts";
import { type PolicyResolution, resolvePolicy } from "./policy.ts";
import { type ApprovedRepo, findApproved, identityOf, readConfig } from "./repos.ts";
import { type Store, storeFor } from "./store.ts";

export type ContextCode = "NOT_A_REPO" | "NOT_APPROVED" | "BAD_REV";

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
  /** 위 경우 true — head 가 곧 base 라서 head 의 정책을 "보호된 base 정책"으로 믿을 수 없다. */
  baseFallback: boolean;
  patchId: string;
  /** 같은 계산의 카드/리뷰 지문에만 넘기는 고정 OID diff. 요청 사이에는 보관하지 않는다. */
  diff?: string | null;
};

export type ContextResult = { ok: true; ctx: RepoContext } | { ok: false; code: ContextCode; message: string };

export type ContextOptions = { repoDir: string; home: string; base?: string; head?: string; includeDiff?: boolean };

export function readContext(opts: ContextOptions): ContextResult {
  let top: string;
  try {
    top = toplevel(opts.repoDir);
  } catch {
    return { ok: false, code: "NOT_A_REPO", message: `git 저장소가 아니다: ${opts.repoDir}` };
  }
  const headCommit = resolveCommit(top, opts.head ?? "HEAD");
  if (headCommit === null) return { ok: false, code: "BAD_REV", message: `검사할 head 를 찾지 못했다: ${opts.head ?? "HEAD"}` };

  let root: string;
  let headTree: string;
  try {
    root = rootCommit(top, headCommit);
    headTree = treeOf(top, headCommit);
  } catch (e) {
    return { ok: false, code: "BAD_REV", message: (e as GitError).message };
  }

  const approved = findApproved(readConfig(opts.home), root, top);
  if (approved === undefined) {
    return { ok: false, code: "NOT_APPROVED", message: `승인하지 않은 저장소다. 먼저 'orbit repo add' 로 승인해 주세요: ${basename(top)}` };
  }

  let baseCommit: string;
  let baseNote: string | null = null;
  let baseFallback = false;
  if (opts.base !== undefined) {
    const b = resolveCommit(top, opts.base);
    if (b === null) return { ok: false, code: "BAD_REV", message: `base 를 찾지 못했다: ${opts.base}` };
    baseCommit = b;
  } else {
    const found = defaultBase(top, headCommit);
    baseCommit = found ?? headCommit;
    if (found === null) baseNote = "기본 base(main·master)를 못 찾아 head 를 base 로 썼다";
    baseFallback = found === null;
  }
  const store = storeFor(commonDir(top));
  const diff = diffOf(top, baseCommit, headCommit);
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
      patchId: patchIdOf(top, baseCommit, headCommit, diff),
      ...(opts.includeDiff === true ? { diff } : {}),
    },
  };
}

/**
 * 정책을 읽는다(고정본 > base). 기본 base 를 못 찾아 head 가 base 를 대신한 경우 head 의 정책을 보호된 정책으로 승격하지 않고
 * NO_BASE 로 거절한다 — 사용자 고정본이 있으면 base 가 정책에 쓰이지 않으니 그대로 통과한다.
 */
export function resolvePolicyFor(ctx: RepoContext, home: string): PolicyResolution {
  const r = resolvePolicy({ repoDir: ctx.top, home, rootCommit: ctx.repo.rootCommit, baseCommit: ctx.baseCommit });
  if (r.ok && r.value.contract.source === "protected-base" && ctx.baseFallback) {
    return { ok: false, code: "NO_BASE", message: "기본 base(main·master)를 못 찾았다. --base 로 알려 주거나 정책을 'orbit policy pin' 으로 고정해 주세요" };
  }
  return r;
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
