// 이슈의 저장소 · 먼저 끝나야 할 이슈 · 약속 메모 · 하위 이슈(#469~#473)와 저장소 기본 branch(#470) - 화면이 쓰는 순수 함수.
// 판정은 서버가 한다(위임 HOLD · 고리 거절). 여기서는 보이기와 보낼 본문만 만든다. 모르는 앞 이슈는 기다림으로 본다(통과 아님).
import type { Repo, WorkItem } from "./types.ts";
import { collapseWorkTitle } from "./work-title.ts";

/** 이 저장소에서 일할 branch - 서버 repoBranch 와 같은 차례: 저장소에 정한 것 → 프로젝트 감시 branch 첫째 → main. */
export function repoBranchOf(p: { watchBranches: readonly string[] }, repo: Pick<Repo, "baseBranch">): string {
  return repo.baseBranch ?? p.watchBranches[0] ?? "main";
}

/** 기본 branch 칸의 글 → 보낼 값. 비우면 null(감시 branch 를 따른다) - 빈 글("")은 서버가 거절하므로 보내지 않는다. */
export function branchInput(text: string): string | null {
  const t = text.trim();
  return t === "" ? null : t;
}

/** 저장소 이름 - 이 프로젝트에 붙은 저장소가 아니면 null. */
export function repoNameOf(repos: readonly Pick<Repo, "rootCommit" | "name">[], root: string | null | undefined): string | null {
  if (!root) return null;
  return repos.find((r) => r.rootCommit === root)?.name ?? null;
}

export type WaitRef = Pick<WorkItem, "id" | "title" | "status">;
/** waiting: 아직 끝나지 않은 앞 이슈(취소 포함), unknown: 목록에서 찾지 못한 앞 이슈 수. */
export type WaitMark = { waiting: { id: string; title: string }[]; unknown: number };

/**
 * 목록 줄의 기다림 표지 재료 - 목록 응답에는 앞 이슈 id 만 있다. 끝(done)만 풀린 것으로 본다(취소는 기다림).
 * 받은 목록에서 찾지 못한 앞 이슈는 모름이라 기다림으로 센다(거르기 · 상한 밖이어도 '기다리지 않음'으로 그리지 않는다).
 * 앞 이슈가 없거나 모두 끝났으면 null.
 */
export function waitMark(dependsOn: readonly string[] | undefined, known: readonly WaitRef[]): WaitMark | null {
  const deps = dependsOn ?? [];
  if (deps.length === 0) return null;
  const byId = new Map(known.map((x) => [x.id, x]));
  const out: WaitMark = { waiting: [], unknown: 0 };
  for (const id of deps) {
    const x = byId.get(id);
    if (x === undefined) out.unknown += 1;
    else if (x.status !== "done") out.waiting.push({ id: x.id, title: x.title });
  }
  return out.waiting.length + out.unknown === 0 ? null : out;
}

/** 표지 글 - "❗ 먼저: <제목>" (+ " 외 N개"). 하나도 찾지 못했으면 확인 못 했다고. */
export function waitText(m: WaitMark): string {
  const first = m.waiting[0];
  if (first === undefined) return "❗ 먼저 끝나야 할 이슈를 확인하지 못했어요";
  return `❗ 먼저: ${waitTitle(first.title, waitRemaining(m.waiting.length, m.unknown))}`;
}

/** 첫 제목 외에 남은 수. 읽지 못한 앞 이슈도 끝난 것으로 보지 않는다. */
export function waitRemaining(waiting: number, unknown: number): number {
  return waiting - 1 + unknown;
}

export function waitSuffix(remaining: number): string {
  return remaining > 0 ? ` 외 ${remaining}개` : "";
}

export function waitTitle(title: string, remaining: number): string {
  return collapseWorkTitle(title) + waitSuffix(remaining); // GUARD:orb524-fold
}

/** 이슈 화면의 저장소 · 앞 이슈 · 약속 메모 칸 값. */
export type WorkLinks = { repoRoot: string | null; dependsOn: string[]; promiseNote: string };

export function workLinksOf(w: Pick<WorkItem, "repoRoot" | "dependsOn" | "promiseNote">): WorkLinks {
  return { repoRoot: w.repoRoot ?? null, dependsOn: [...(w.dependsOn ?? [])], promiseNote: w.promiseNote ?? "" };
}

/**
 * 사람이 손댄 것만(#469 리뷰) - 손대지 않은 칸은 늘 지금 서버 값을 따른다. 앞 이슈는 더한 것 · 뺀 것만 적어,
 * 고치는 사이 다른 사람이 더한 앞 이슈를 지우지 않는다(메모만 고쳐도 앞 이슈 목록을 다시 보내던 문제).
 */
export type LinksEdit = { repoRoot?: string | null; promiseNote?: string; add: string[]; remove: string[] };
export const NO_LINKS_EDIT: LinksEdit = { add: [], remove: [] };

/** 화면에 보일 값 - 지금 서버 값(base) 위에 손댄 것을 얹는다. 앞 이슈는 서버 순서를 지키고 더한 것을 뒤에 붙인다. */
export function linksView(base: WorkLinks, e: LinksEdit): WorkLinks {
  return {
    repoRoot: e.repoRoot !== undefined ? e.repoRoot : base.repoRoot,
    promiseNote: e.promiseNote !== undefined ? e.promiseNote : base.promiseNote,
    dependsOn: [...base.dependsOn.filter((x) => !e.remove.includes(x)), ...e.add.filter((x) => !base.dependsOn.includes(x))],
  };
}

/**
 * 앞 이슈 더하기 · 빼기 - base 는 지금 서버 값(#469 리뷰 2차). 편집을 되돌리면 흔적을 남기지 않는다:
 * 서버에 없던 것을 더했다가 빼면 더하기 목록에서만 지우고(빼기 목록에 넣지 않는다 - 나중에 남이 같은 이슈를 더해도 지우지 않게),
 * 서버에 있던 것을 뺐다가 다시 더하면 빼기 목록에서만 지운다.
 */
export const addDep = (e: LinksEdit, id: string, base: Pick<WorkLinks, "dependsOn">): LinksEdit => ({
  ...e,
  add: base.dependsOn.includes(id) || e.add.includes(id) ? e.add : [...e.add, id],
  remove: e.remove.filter((x) => x !== id),
});
export const removeDep = (e: LinksEdit, id: string, base: Pick<WorkLinks, "dependsOn">): LinksEdit => ({
  ...e,
  add: e.add.filter((x) => x !== id),
  remove: !base.dependsOn.includes(id) || e.remove.includes(id) ? e.remove : [...e.remove, id],
});

/**
 * PATCH /api/work/:id 에 더할 칸 - 손대서 지금 서버 값과 달라진 칸만(트래커 이슈의 제목 · 본문은 건드리지 않는다). 바뀐 것이 없으면 null.
 * 앞 이슈는 통째 바꾸기라 지금 서버 값(base)에 더하고 뺀 목록을 보낸다 - 화면에 안 보이거나 그 사이 더해진 앞 이슈를 말없이 지우지 않는다.
 */
export function workLinksPatch(base: WorkLinks, e: LinksEdit): Partial<WorkLinks> | null {
  const view = linksView(base, e);
  const out: Partial<WorkLinks> = {};
  if (e.repoRoot !== undefined && (view.repoRoot ?? null) !== (base.repoRoot ?? null)) out.repoRoot = view.repoRoot ?? null;
  if (view.dependsOn.length !== base.dependsOn.length || view.dependsOn.some((x, i) => x !== base.dependsOn[i])) out.dependsOn = view.dependsOn;
  if (e.promiseNote !== undefined && view.promiseNote !== base.promiseNote) out.promiseNote = view.promiseNote;
  return Object.keys(out).length === 0 ? null : out;
}

/** 하위 이슈 만들기 본문 - 고르지 않은 칸은 넣지 않는다(서버가 옛 동작대로). */
export function subIssueBody(parent: Pick<WorkItem, "id" | "projectId">, form: { title: string; repoRoot: string; dependsOn: string }): Record<string, unknown> {
  return {
    projectId: parent.projectId,
    parentId: parent.id,
    title: form.title.trim(),
    ...(form.repoRoot !== "" ? { repoRoot: form.repoRoot } : {}),
    ...(form.dependsOn !== "" ? { dependsOn: [form.dependsOn] } : {}),
  };
}
