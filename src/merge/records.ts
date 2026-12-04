// 머지 게이트 서랍 - 사람 검토 기록·AI 지적 처리(고쳤음·수용)·병합 관측. <git 공통 폴더>/orbit/{human-reviews,resolutions,merges}(앞의 둘은 runner 에서 다시 내보냄)
// 한 번 쓰면 덮어쓰지 않는다(배타 생성). 읽을 때 계약 검사기로 확인하고, 읽지 못한 파일은 숨기지 않고 invalid 로 알린다(게이트는 그걸 보류로 친다).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { MergeObservation } from "../contract/types.ts";
import { parseMergeObservation } from "../contract/validate.ts";
import type { App } from "../core/app.ts";
import { registerGitDecisionLive } from "../core/hooks.ts";
import { getProject, repoBranch } from "../org/projects.ts";
import { cardIdOf, cardStateOf, loadCard } from "../runner/decisions.ts";
import { exclusiveWrite, isSafeName } from "../runner/fsx.ts";
import { commonDir, commonDirAsync, tryGitAsync } from "../runner/git.ts";
import { type Store, storeFor } from "../runner/store.ts";

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const dirOf = (store: Store, name: "merges"): string => join(store.dir, name);

function safe(name: string, what: string): string {
  if (!isSafeName(name)) throw new Error(`${what} 가 파일 이름으로 안전하지 않아요: ${name}`);
  return name;
}

/** 폴더의 .json 을 전부 읽어 parse 한다. 못 읽은 파일 이름은 invalid 로. */
function loadAll<T>(dir: string, parse: (v: unknown) => T): { items: T[]; invalid: string[] } {
  const out: { items: T[]; invalid: string[] } = { items: [], invalid: [] };
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue; // 쓰다 만 임시 파일(.tmp-*)·표식(.claim)은 무시
    try {
      out.items.push(parse(JSON.parse(readFileSync(join(dir, name), "utf8"))));
    } catch {
      out.invalid.push(name);
    }
  }
  return out;
}

// ── 사람 검토 기록 ── 결정 카드도 같은 기록을 보므로 runner 에 둔다(ORB-252, 의존 방향 merge → runner).
export { loadHumanReviews, saveHumanReview } from "../runner/human-reviews.ts";

// ── AI 지적 처리 ── 결정 카드·리뷰 상태(runner)도 같은 기록을 겹쳐 보므로 runner 에 둔다(의존 방향 merge → runner).
export { type ResolutionRecord, loadResolutions, parseResolution, saveResolution, withResolutions } from "../runner/resolutions.ts";

// ── 병합 관측(계약 MergeObservation) ──

export function saveMergeObservation(store: Store, obs: MergeObservation): boolean {
  parseMergeObservation(obs);
  return exclusiveWrite(join(dirOf(store, "merges"), `${safe(obs.newOid, "커밋")}.json`), jsonText(obs));
}

export function loadMergeObservations(store: Store): { items: MergeObservation[]; invalid: string[] } {
  return loadAll(dirOf(store, "merges"), parseMergeObservation);
}

const MERGED_LOOKUP = 100;

/**
 * 이 head 를 이 가지에 합친 Orbit 병합 기록 - 화면용이고 판정에는 쓰지 않는다. 못 찾거나 못 읽으면 null(화면은 보류 그대로).
 * 기록에는 head 가 없고 변경 id 는 base 에 따라 달라지므로(병합 뒤 기본 범위의 base 는 head 자신), 병합 커밋의 부모로 잇는다: 첫째 = 병합 전 끝, 둘째 = 이 head(--no-ff).
 */
export async function mergedRecordOf(path: string, root: string, head: string, targetRef: string): Promise<{ targetRef: string; newOid: string; at: string } | null> {
  try {
    const items = loadMergeObservations(storeFor(await commonDirAsync(path)))
      .items.filter((m) => m.repo.rootCommit === root && m.targetRef === targetRef)
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, MERGED_LOOKUP);
    if (items.length === 0) return null;
    const r = await tryGitAsync(path, ["rev-list", "--no-walk", "--parents", ...new Set(items.map((m) => m.newOid))]);
    if (r.status !== 0) return null;
    const parents = new Map(r.stdout.split("\n").map((l) => l.trim().split(" ")).map(([c, ...p]) => [c, p]));
    const m = items.find((x) => parents.get(x.newOid)?.[0] === x.oldOid && parents.get(x.newOid)?.[1] === head);
    return m === undefined ? null : { targetRef: m.targetRef, newOid: m.newOid, at: m.at };
  } catch {
    return null;
  }
}

// ── git 결정 카드의 효력(ORB-535) - 메모리가 git 결정 기억을 지시문에 넣기 직전에 core/hooks.ts gitDecisionLive 로 묻는다. ──

/** 저장소 폴더 → git 공통 폴더. 지시문 만들기가 동기라 동기 git 을 쓰므로 폴더마다 한 번만 묻고 기억한다(실패는 기억하지 않는다). */
const commonDirs = new Map<string, string>();
function commonDirOnce(path: string): string {
  const known = commonDirs.get(path);
  if (known !== undefined) return known;
  const dir = commonDir(path);
  commonDirs.set(path, dir);
  return dir;
}

/**
 * 이 git 결정이 지금도 효력이 있는가 - 하나라도 아니거나 모르면 false.
 *  · 저장소가 지금도 그 프로젝트에 붙어 있다 · 서랍에 손상 파일이 없다 · 그 버전이 지금 적용됨(대체 · 만료 아님)이고 답이 승인이다
 *  · 그 변경(카드 id = cardIdOf(변경 id))을 이 저장소의 기본 대상 branch 에 합친 기록이 있다 - 카드 id 는 (base, tree) 마다 달라
 *    서랍만으로는 새 커밋으로 낡았는지 못 보므로, 합치기 전 승인은 넣지 않는다.
 * 기본 대상은 머지 게이트(gate.ts targetRefOf)와 같은 규칙 - 저장소에 기본 브랜치를 정했으면 그 branch, 아니면 main 이 있으면 main, 없을 때만 master
 * (gate.ts 를 import 하면 gate → records → gate 순환이라 같은 규칙을 여기서 쓴다).
 */
/** 공통 폴더에 그 branch ref 가 있는가 - 낱개 ref 파일 또는 packed-refs 한 줄(git 을 띄우지 않는다). 못 읽으면 없음. */
function refExists(common: string, ref: string): boolean {
  if (existsSync(join(common, ...ref.split("/")))) return true;
  try {
    return readFileSync(join(common, "packed-refs"), "utf8").split(/\r?\n/).some((l) => /^[0-9a-f]{40,64} /.test(l) && l.slice(l.indexOf(" ") + 1) === ref);
  } catch {
    return false;
  }
}

function gitDecisionStillLive(app: App, q: { projectId: string; repoRoot: string; cardId: string; version: number }): boolean {
  const p = getProject(app, q.projectId);
  const repo = p.repos.find((r) => r.rootCommit === q.repoRoot);
  if (repo === undefined) return false;
  const store = storeFor(commonDirOnce(repo.path));
  const rec = loadCard(store, q.cardId);
  if (rec === null || rec.invalid.length > 0) return false;
  if (cardStateOf(rec, q.version) !== "APPLIED") return false;
  const v = rec.versions.find((x) => x.version === q.version);
  if (v === undefined || v.applied === null || v.answer?.answer !== "approve") return false;
  if (v.issued.target.repo.rootCommit !== q.repoRoot) return false;
  // 기본 브랜치를 정하지 않았으면 머지 게이트(gate.ts targetRefOf)처럼 main 이 있으면 main, 없을 때만 master - 둘 다 받지 않는다(Codex r1).
  // 지시문 만들기 길이라 git 을 띄우지 않고 공통 폴더의 ref 파일 · packed-refs 만 읽는다(Codex d1).
  const common = commonDirOnce(repo.path);
  // reftable 저장소는 ref 를 파일로 읽을 수 없다 - 기본 대상을 모르면 효력 없음(지시문에 넣지 않는다, Codex d2).
  if (repo.baseBranch === null && existsSync(join(common, "reftable"))) return false;
  const target = repo.baseBranch !== null ? `refs/heads/${repoBranch(p, repo)}` : refExists(common, "refs/heads/main") ? "refs/heads/main" : refExists(common, "refs/heads/master") ? "refs/heads/master" : "refs/heads/main";
  return loadMergeObservations(store).items.some((o) => o.repo.rootCommit === q.repoRoot && o.targetRef === target && cardIdOf(o.changeId) === q.cardId);
}

registerGitDecisionLive((app, q) => {
  try {
    return gitDecisionStillLive(app, q);
  } catch {
    return false;
  }
});
