// 위임 run의 후보 commit과 M1 이슈 의존을 머지·배포 판정에서 함께 읽는다.
import { type App } from "../core/app.ts";
import { orbitAuthMasker } from "../core/auth-secrets.ts";
import { all } from "../core/db.ts";
import { type GitOptions, type GitResult, tryGit, tryGitAsync } from "../runner/git.ts";
import { ensureRuns } from "./runs.ts";
import { ensureOrg } from "./schema.ts";
import { type WorkStatus, getWork, waitingOn } from "./work.ts";

export type IssueCommits = { workId: string; title: string; status: WorkStatus; commits: string[] };
export type OrderWait = IssueCommits & { waiting: { id: string; title: string; status: WorkStatus }[] };

export function repoIssues(app: App, projectId: string, repoRoot: string): IssueCommits[] {
  ensureOrg(app);
  ensureRuns(app);
  const rows = all<{ id: string; title: string; status: WorkStatus; candidate_oid: string }>(app.db, `
    SELECT w.id, w.title, w.status, json_extract(r.refs, '$.commit') AS candidate_oid
    FROM runs r JOIN work_items w ON w.id = r.work_item_id AND w.project_id = r.project_id
    WHERE r.project_id = ? AND r.kind = 'delegate'
      AND json_extract(r.refs, '$.repoRoot') = ?
      AND json_type(r.refs, '$.commit') = 'text' AND candidate_oid <> ''
    GROUP BY w.id, candidate_oid ORDER BY w.id, min(r.rowid)
  `, projectId, repoRoot);
  if (rows.length === 0) return [];
  const mask = orbitAuthMasker(app);
  const issues = new Map<string, IssueCommits>();
  for (const row of rows) {
    let issue = issues.get(row.id);
    if (issue === undefined) {
      issue = { workId: row.id, title: mask(row.title), status: row.status, commits: [] };
      issues.set(row.id, issue);
    }
    issue.commits.push(row.candidate_oid);
  }
  return [...issues.values()];
}

export function orderWaits(app: App, projectId: string, repoRoot: string): OrderWait[] {
  return repoIssues(app, projectId, repoRoot).flatMap((item) => {
    const work = getWork(app, item.workId);
    if (work.dependsOn.length === 0) return [];
    const waiting = waitingOn(app, work);
    return waiting.length === 0 ? [] : [{ ...item, waiting }];
  });
}

export function waitText(waiting: readonly { title: string }[]): string {
  // 위임에서 쓰는 한 줄과 같은 길이와 제어문자 규칙.
  const title = waiting[0]?.title
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]+/g, " ")
    .replace(/[ \t]+/g, " ").trim().slice(0, 120);
  return "먼저 끝나야 할 이슈가 있어요" + (title === undefined ? "" : `: ${title}${waiting.length > 1 ? ` 외 ${waiting.length - 1}개` : ""}`);
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MAX_COMMITS = 100;
const MAX_HISTORY = 20_000;
export const exceedsCommitLimit = (item: { commits: readonly string[] }): boolean => item.commits.length > MAX_COMMITS;
const ancestorArgs = (a: string, b: string) => ["merge-base", "--is-ancestor", a, b];
const ancestorResult = ({ status }: GitResult) => status === 0 ? true : status === 1 ? false : null;

export function isAncestorSync(top: string, a: string, b: string): boolean | null {
  return OID.test(a) && OID.test(b) ? ancestorResult(tryGit(top, ancestorArgs(a, b))) : null;
}

type GitRead<T> = Generator<[args: string[], opts?: GitOptions], T, GitResult>;
/** 성공 근거를 확인할 때는 움직일 수 있는 Orbit branch 판정을 건너뛴다. */
export type CarriedOptions = { proof?: boolean };

// 두 실행 방식은 같은 판정과 git 인자를 공유한다. 일꾼에서는 비동기, 카드의 낡음 확인에서는 동기.
export async function carried<T extends { commits: string[] }>(top: string, items: readonly T[], head: string, since: string | null, options?: CarriedOptions): Promise<T[] | null> {
  const read = carriedReads(items, head, since, options);
  let next = read.next();
  while (!next.done) next = read.next(await tryGitAsync(top, ...next.value));
  return next.value;
}

export function carriedSync<T extends { commits: string[] }>(top: string, items: readonly T[], head: string, since: string | null, options?: CarriedOptions): T[] | null {
  const read = carriedReads(items, head, since, options);
  let next = read.next();
  while (!next.done) next = read.next(tryGit(top, ...next.value));
  return next.value;
}

function* commitObjects(oids: string[]): GitRead<Set<string> | null> {
  if (!oids.every((oid) => OID.test(oid))) return null;
  const r = yield [["cat-file", "--batch-check=%(objectname) %(objecttype)"], { input: oids.join("\n") + "\n" }];
  if (r.status !== 0 || r.stderr.trim() !== "") return null;
  const lines = r.stdout.trim().split(/\r?\n/);
  if (lines.length !== oids.length) return null;
  const commits = new Set<string>();
  for (const [i, oid] of oids.entries()) {
    if (lines[i] === `${oid} commit`) commits.add(oid);
    else if (![`${oid} missing`, `${oid} blob`, `${oid} tree`, `${oid} tag`].includes(lines[i]!)) return null;
  }
  return commits;
}

function* patchId(commit: string): GitRead<string | null> {
  const diff = yield [["show", "--format=", "--no-show-signature", "--no-notes", "--no-ext-diff", "--no-textconv",
    "--no-color", "--no-renames", "--binary", "--full-index", commit, "--"]];
  if (diff.status !== 0) return null;
  if (diff.stdout === "") return "";
  const r = yield [["patch-id", "--stable"], { input: diff.stdout }];
  return r.status === 0 ? (r.stdout.trim().split(/\s+/)[0] ?? "") : null;
}

function* matchingPatches(commits: string[], head: string, since: string | null): GitRead<Set<string> | null> {
  const matches = new Set<string>();
  if (commits.length === 0) return matches;
  const dates = new Map<string, number>();
  let earliest = Infinity;
  for (const oid of commits) {
    const r = yield [["show", "--no-patch", "--no-show-signature", "--no-notes", "--format=%at", oid, "--"]];
    const date = r.stdout.trim();
    if (r.status !== 0 || !/^\d+$/.test(date)) return null;
    const at = Number(date);
    dates.set(oid, at);
    earliest = Math.min(earliest, at);
  }

  // Git의 날짜 필터는 committer 시각을 쓴다. author 시각 일치는 아래에서 따로 확인한다.
  const cutoff = Math.max(0, earliest - 86_400);
  const filter = `--since-as-filter=@${cutoff}`;
  const range = since === null ? head : `${since}..${head}`;
  const log = ["log", "--no-merges", "--no-show-signature", "--no-notes", "--no-decorate", "--no-patch", `--max-count=${MAX_HISTORY + 1}`];
  let history = yield [[...log, "--format=%H %at", filter, range, "--"]];
  const oldGit = history.status !== 0 && history.status !== null && history.stderr.includes(filter);
  if (oldGit) history = yield [[...log, "--format=%H %at %ct", range, "--"]];
  if (history.status !== 0) return null;
  const lines = history.stdout.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length > MAX_HISTORY) return null;
  const byDate = new Map<number, string[]>();
  for (const line of lines) {
    const [oid, author, committer] = line.split(" ");
    if (oid === undefined || !OID.test(oid) || author === undefined || !/^\d+$/.test(author)) return null;
    if (oldGit) {
      if (committer === undefined || !/^\d+$/.test(committer)) return null;
      if (Number(committer) < cutoff) continue;
    }
    const at = Number(author);
    const sameDate = byDate.get(at) ?? [];
    sameDate.push(oid);
    byDate.set(at, sameDate);
  }

  const patches = new Map<string, string>();
  for (const [oid, date] of dates) {
    const candidates = byDate.get(date);
    if (candidates === undefined) continue;
    const want = yield* patchId(oid);
    if (want === null) return null;
    if (want === "") continue;
    for (const candidate of candidates) {
      let actual = patches.get(candidate);
      if (actual === undefined) {
        const patch = yield* patchId(candidate);
        if (patch === null) return null;
        actual = patch;
        patches.set(candidate, patch);
      }
      if (actual === want) {
        matches.add(oid);
        break;
      }
    }
  }
  return matches;
}

function* carriedReads<T extends { commits: string[] }>(items: readonly T[], head: string, since: string | null, { proof = false }: CarriedOptions = {}): GitRead<T[] | null> {
  const candidates = items.filter((item) => item.commits.length > 0);
  if (candidates.length === 0) return [];
  const matched = new Set(candidates.filter(exceedsCommitLimit));
  const remaining = () => candidates.filter((item) => !matched.has(item));
  const recorded = [...new Set(remaining().flatMap((item) => item.commits))];
  const objects = yield* commitObjects([...new Set([...recorded, head, ...(since === null ? [] : [since])])]);
  if (objects === null || !objects.has(head) || (since !== null && !objects.has(since))) return null;

  if (since !== null) {
    const already = ancestorResult(yield [ancestorArgs(head, since)]);
    if (already === null) return null;
    if (already) return candidates.filter((item) => matched.has(item));
  }

  const newAncestors = new Set<string>();
  for (const oid of recorded.filter((oid) => objects.has(oid))) {
    const onHead = ancestorResult(yield [ancestorArgs(oid, head)]);
    if (onHead === null) return null;
    if (!onHead) continue;
    const already = since === null ? false : ancestorResult(yield [ancestorArgs(oid, since)]);
    if (already === null) return null;
    if (!already) newAncestors.add(oid);
  }
  for (const item of remaining()) {
    if (item.commits.some((oid) => newAncestors.has(oid))) matched.add(item);
  }

  const branches = proof ? [] : remaining().flatMap((item) => "workId" in item && typeof item.workId === "string"
    ? [{ item, ref: `refs/heads/orbit/${item.workId}` }] : []);
  if (branches.length > 0) {
    const refs = yield [["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/orbit"]];
    if (refs.status !== 0 || refs.stderr.trim() !== "") return null;
    const atHead = new Set(refs.stdout.trim().split(/\r?\n/).filter((line) => line.startsWith(head + " ")).map((line) => line.slice(head.length + 1)));
    for (const { item, ref } of branches) {
      if (atHead.has(ref)) matched.add(item);
    }
  }

  const unmatched = remaining();
  const patches = yield* matchingPatches([...new Set(unmatched.flatMap((item) => item.commits).filter((oid) => objects.has(oid)))], head, since);
  if (patches === null) return null;
  for (const item of unmatched) {
    if (item.commits.some((oid) => patches.has(oid))) matched.add(item);
  }
  return candidates.filter((item) => matched.has(item));
}
