import { workListCapped } from "./goal-work.ts";
import { WORK } from "./labels.ts";
import type { Repo, WorkItem } from "./types.ts";
import { repoNameOf, subIssueBody, waitRemaining, type WaitRef } from "./work-links.ts";

type ProgressRepo = Pick<Repo, "rootCommit" | "name">;
export type ProgressRef = WaitRef & Pick<WorkItem, "dependsOn">;
type ProgressItem = ProgressRef & Pick<WorkItem, "repoRoot">;
type ProgressState = "done" | "active" | "waiting" | "blocked" | "unknown";
type ProgressRow = {
  id: string;
  title: string;
  number: string;
  state: ProgressState;
  workStatus?: string;
  waitingOn?: { id: string; title: string; remaining: number };
  unreadId?: string;
  predecessorsUnknown?: boolean;
  needsRepo: boolean;
};
type ProgressGroup = { key: string; name: string; number: string; state: ProgressState; rows: ProgressRow[] };
export type RepoProgressTable = { groups: ProgressGroup[]; truncated: boolean };

export const PROGRESS_STATUS = {
  done: { symbol: "✓", label: "끝남", tone: "ok", rank: 0 },
  active: { symbol: "●", label: "진행 중", tone: "info", rank: 1 },
  waiting: { symbol: "❗", label: "기다림", tone: "warn", rank: 2 },
  blocked: { symbol: "■", label: "막힘", tone: "bad", rank: 3 },
  unknown: { symbol: "?", label: "확인 못 함", tone: "warn", rank: 4 },
} as const;

const EXTERNAL_LIMIT = 20;

/** null은 상한을 넘겨 외부 이슈를 읽지 않는 경우다. */
export function externalProgressIds(items: readonly ProgressItem[]): string[] | null {
  const siblings = new Set(items.map((w) => w.id));
  const ids = new Set<string>();
  for (const w of items) {
    if (!Array.isArray(w.dependsOn)) continue;
    for (const id of w.dependsOn) {
      if (siblings.has(id)) continue;
      ids.add(id);
      if (ids.size > EXTERNAL_LIMIT) return null;
    }
  }
  return [...ids];
}

const CIRCLED_NUMBERS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const numberOf = (depth: number | null): string =>
  depth === null ? "?" : CIRCLED_NUMBERS[depth - 1] ?? `(${depth})`;

/** 층을 알 수 없을 때는 고리(null)와 읽지 못한 앞 관계(undefined)를 구분한다. */
function depthsFor(items: ReadonlyMap<string, ProgressRef>) {
  const depths = new Map<string, number | null | undefined>();
  function depthOf(id: string): number | null | undefined {
    if (depths.has(id)) return depths.get(id);
    depths.set(id, null);
    const deps = items.get(id)?.dependsOn;
    if (!Array.isArray(deps)) {
      depths.set(id, undefined);
      return undefined;
    }
    let depth: number | undefined = 1;
    for (const dep of deps) {
      if (!items.has(dep)) continue;
      const previous = depthOf(dep);
      if (previous === null) return null;
      if (previous === undefined) depth = undefined;
      else if (depth !== undefined) depth = Math.max(depth, previous + 1);
    }
    depths.set(id, depth);
    return depth;
  }
  return depthOf;
}

function progressRow(w: ProgressItem, depth: number | null, known: ReadonlyMap<string, ProgressRef>, cycle: boolean): ProgressRow {
  const base = { id: w.id, title: w.title, number: numberOf(depth), needsRepo: !w.repoRoot };
  if (w.status === "done") return { ...base, state: "done" };
  const deps = Array.isArray(w.dependsOn) ? w.dependsOn : null;
  const waiting: ProgressRef[] = [];
  let unreadId: string | undefined;
  let unknown = 0;
  for (const id of deps ?? []) {
    const dep = known.get(id);
    if (!dep || !Object.hasOwn(WORK, dep.status)) {
      unreadId ??= id;
      unknown++;
    } else if (dep.status !== "done") {
      waiting.push(dep);
    }
  }
  const predecessorsUnknown = deps === null || unreadId !== undefined || cycle;
  const blocked = w.status === "blocked" || w.status === "cancelled";
  if (!blocked && (predecessorsUnknown || !Object.hasOwn(WORK, w.status))) return { ...base, state: "unknown", unreadId }; // GUARD:orb477-unknown
  const first = cycle ? undefined : waiting[0];
  const waitingOn = first && { id: first.id, title: first.title, remaining: waitRemaining(waiting.length, unknown) };
  if (blocked) return { ...base, state: "blocked", workStatus: w.status === "cancelled" ? "취소됨" : undefined, waitingOn, unreadId, predecessorsUnknown };
  if (waitingOn) return { ...base, state: "waiting", waitingOn };
  return { ...base, state: "active", workStatus: WORK[w.status]?.text };
}

export function repoProgress(items: readonly ProgressItem[], repos: readonly ProgressRepo[], opts: {
  external?: ReadonlyMap<string, ProgressRef>;
} = {}): RepoProgressTable | null {
  if (items.length === 0 || repos.length < 2) return null;

  const siblings = new Map(items.map((w) => [w.id, w]));
  const known = new Map([...(opts.external ?? []), ...siblings]);
  const siblingDepth = depthsFor(siblings);
  const knownDepth = opts.external?.size ? depthsFor(known) : siblingDepth;
  const truncated = workListCapped(items.length);
  const groups = new Map<string, ProgressGroup & { depth: number }>();
  const ordered = items.map((w) => ({ w, depth: siblingDepth(w.id) ?? null }))
    .sort((a, b) => (a.depth ?? Infinity) - (b.depth ?? Infinity));

  for (const { w, depth } of ordered) {
    const name = repoNameOf(repos, w.repoRoot);
    const key = name !== null ? `repo:${w.repoRoot}` : w.repoRoot ? "detached" : "unpicked";
    const row = progressRow(w, depth, known, knownDepth(w.id) === null);
    const summaryState = row.predecessorsUnknown ? "unknown" : row.state;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key, name: name ?? (w.repoRoot ? "붙어 있지 않은 저장소" : "저장소 고르지 않음"),
        number: row.number, depth: depth ?? Infinity, state: truncated ? "unknown" : summaryState, rows: [],
      };
      groups.set(key, group);
    }
    group.rows.push(row);
    if (!truncated && PROGRESS_STATUS[summaryState].rank > PROGRESS_STATUS[group.state].rank) group.state = summaryState;
  }
  return {
    truncated,
    groups: [...groups.values()].sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name, "ko")),
  };
}

export const ECM_CHANGE_LIMIT = 190;
export type EcmDraft = { change: string; providerRepo: string; consumerRepo: string };
export type EcmStep = { step: number; name: string; title: string; repoRoot: string; body: Record<string, unknown> };
type EcmStage = Pick<EcmStep, "step" | "name">;
type EcmMade = Pick<EcmStep, "step" | "title"> & { id: string };
type EcmCandidate = Pick<WorkItem, "id" | "title" | "parentId" | "status" | "repoRoot" | "dependsOn">;
type EcmReuseProblem = "parent" | "cancelled" | "repository" | "predecessor" | "predecessor-unknown";
export type EcmConflict = { step: number; id: string; reason: EcmReuseProblem | "unavailable" | "ambiguous" | "ambiguous-predecessor-unknown" };
export type EcmResult = { made: EcmMade[]; failed: (EcmStage & { error: unknown }) | null; skipped: EcmStage[] };

export function ecmStageLabel({ step, name }: EcmStage): string {
  return `${step}단계 ${name}`;
}

// 이슈 제목과 같은 금지 문자. paste-connect처럼 제어 문자 범주와 보이지 않는 글자의 번호를 살핀다.
const INVISIBLE_TITLE_POINTS = new Set([0x00ad, 0x115f, 0x1160, 0x180e, 0x200b, 0x200e, 0x200f, 0x3164, 0xfeff, 0xffa0]);
function hasTitleControl(title: string): boolean {
  return /\p{Cc}/u.test(title) || [...title].some((char) => {
    const code = char.charCodeAt(0);
    return INVISIBLE_TITLE_POINTS.has(code) || (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2064) || (code >= 0x2066 && code <= 0x206f);
  });
}

export function ecmPlan(parent: Pick<WorkItem, "id" | "projectId">, draft: EcmDraft, repos: readonly ProgressRepo[]): {
  steps: EcmStep[];
} | { error: string } {
  const change = draft.change.trim();
  if (change === "") return { error: "바꿀 것을 적어 주세요" };
  if (change.length > ECM_CHANGE_LIMIT) return { error: "바꿀 것은 190자까지 적을 수 있어요" };
  if (hasTitleControl(change)) return { error: "바꿀 것은 한 줄로 눈에 보이는 글자만 적어 주세요" };
  const provider = repos.length >= 2 ? draft.providerRepo : "";
  const consumer = repos.length >= 2 ? draft.consumerRepo : "";
  if ([provider, consumer].some((root) => root !== "" && repoNameOf(repos, root) === null)) {
    return { error: "프로젝트에 붙은 저장소를 다시 골라 주세요" };
  }
  return {
    steps: ["넓히기", "쓰는 쪽 옮기기", "옛 것 지우기"].map((name, i) => {
      const title = `${name}: ${change}`;
      const repoRoot = i === 1 ? consumer : provider;
      return { step: i + 1, name, title, repoRoot, body: subIssueBody(parent, { title, repoRoot, dependsOn: "" }) };
    }),
  };
}

function ecmReuseProblem(item: EcmCandidate, step: EcmStep, previousId: string | undefined): EcmReuseProblem | null {
  if (item.parentId !== step.body.parentId) return "parent";
  if (item.status === "cancelled") return "cancelled";
  if ((item.repoRoot ?? "") !== step.repoRoot) return "repository";
  const deps = item.dependsOn;
  if (!Array.isArray(deps)) return "predecessor-unknown";
  const linked = step.step === 1 ? deps.length === 0
    : previousId !== undefined && deps.length === 1 && deps[0] === previousId;
  if (!linked) return "predecessor";
  return null;
}

export function ecmExisting(
  steps: readonly EcmStep[],
  items: readonly EcmCandidate[],
  previousRun: readonly EcmMade[] = [],
): { made: EcmMade[]; conflicts: EcmConflict[] } {
  const made: EcmMade[] = [];
  const conflicts: EcmConflict[] = [];
  for (const step of steps) {
    const remembered = previousRun.find((item) => item.step === step.step);
    const previousId = made.find((item) => item.step === step.step - 1)?.id;
    const checked = items
      .filter((item) => remembered ? item.id === remembered.id : item.title === step.title)
      .map((item) => ({ id: item.id, title: item.title, problem: ecmReuseProblem(item, step, previousId) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const [first, second] = checked.filter((item) => item.problem === null);
    const [unknown, otherUnknown] = checked.filter((item) => item.problem === "predecessor-unknown");
    const rejected = unknown ?? checked[0];
    if (first && second) {
      conflicts.push({ step: step.step, id: first.id, reason: "ambiguous" });
    } else if (unknown && (first || otherUnknown)) {
      conflicts.push({ step: step.step, id: unknown.id, reason: "ambiguous-predecessor-unknown" });
    } else if (first) {
      made.push({ step: step.step, title: first.title, id: first.id });
    } else if (rejected?.problem) {
      conflicts.push({ step: step.step, id: rejected.id, reason: rejected.problem });
    } else if (remembered) {
      conflicts.push({ step: step.step, id: remembered.id, reason: "unavailable" });
    }
  }
  return { made, conflicts };
}

/** 실패하거나 응답을 읽지 못하면 다음에 필요한 id가 없으므로 그 자리에서 멈춘다. */
export async function ecmRun(
  steps: readonly EcmStep[],
  postWork: (body: Record<string, unknown>) => Promise<{ id: string; title?: string } | null>,
  done: readonly EcmMade[] = [],
): Promise<EcmResult> {
  const known = new Map(done.map((item) => [item.step, item]));
  const made = () => steps.flatMap(({ step }) => {
    const item = known.get(step);
    return item ? [item] : [];
  });
  const stageOf = ({ step, name }: EcmStep): EcmStage => ({ step, name });
  for (const [i, stage] of steps.entries()) {
    const { step, body } = stage;
    if (known.has(step)) continue;
    const previous = i > 0 ? known.get(steps[i - 1]!.step) : undefined;
    try {
      const work = await postWork(previous ? { ...body, dependsOn: [previous.id] } : body);
      if (typeof work?.id !== "string" || work.id.length === 0) throw new Error("만든 이슈 번호를 확인하지 못했어요");
      const savedTitle = typeof work.title === "string" && work.title.trim() !== "" ? work.title : ecmStageLabel(stage);
      known.set(step, { step, id: work.id, title: savedTitle });
    } catch (error) {
      const skipped = steps.slice(i + 1).filter((s) => !known.has(s.step)).map(stageOf);
      return { made: made(), failed: { ...stageOf(stage), error }, skipped };
    }
  }
  return { made: made(), failed: null, skipped: [] };
}
