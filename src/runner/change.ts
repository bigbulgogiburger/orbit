// 영수증·리뷰가 가리킬 변경 기록(정식 관리는 뒤 이슈 - 여기서는 최소 기록). id 는 루트 커밋·base 커밋·head tree 로 정해진다.
import type { Change } from "../contract/types.ts";
import type { RepoContext } from "./context.ts";
import { sha256, treeOfAsync as treeOf } from "./git.ts";

export async function changeOf(ctx: RepoContext): Promise<Change> {
  return {
    schemaVersion: 0,
    id: `chg-${sha256(`${ctx.repo.rootCommit}
${ctx.baseCommit}
${ctx.headTree}`).slice(0, 16)}`,
    repo: ctx.repo,
    kind: "local-review-request",
    base: { commit: ctx.baseCommit, tree: (await treeOf(ctx.top, ctx.baseCommit)) },
    head: { tree: ctx.headTree, commits: [ctx.headCommit] },
    patchId: ctx.patchId,
    adapter: null,
  };
}
