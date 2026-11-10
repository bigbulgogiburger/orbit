// 머지 게이트 서랍 — 사람 검토 기록·AI 지적 처리(고쳤음·수용)·병합 관측. <git 공통 폴더>/orbit/{human-reviews,resolutions,merges}
// 한 번 쓰면 덮어쓰지 않는다(배타 생성). 읽을 때 계약 검사기로 확인하고, 읽지 못한 파일은 숨기지 않고 invalid 로 알린다(게이트는 그걸 보류로 친다).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { HumanReview, MergeObservation } from "../contract/types.ts";
import { parseHumanReview, parseMergeObservation } from "../contract/validate.ts";
import { exclusiveWrite, isSafeName } from "../runner/fsx.ts";
import { commonDirAsync, tryGitAsync } from "../runner/git.ts";
import { type Store, storeFor } from "../runner/store.ts";

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const dirOf = (store: Store, name: "human-reviews" | "merges"): string => join(store.dir, name);

function safe(name: string, what: string): string {
  if (!isSafeName(name)) throw new Error(`${what} 가 파일 이름으로 안전하지 않다: ${name}`);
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

// ── 사람 검토 기록(계약 HumanReview) ──

/** 사람 검토 기록을 남긴다. 같은 id 가 이미 있으면 false(덮어쓰지 않는다). */
export function saveHumanReview(store: Store, review: HumanReview): boolean {
  parseHumanReview(review);
  return exclusiveWrite(join(dirOf(store, "human-reviews"), `${safe(review.subject.tree, "tree")}-${safe(review.id, "검토 id")}.json`), jsonText(review));
}

export function loadHumanReviews(store: Store): { reviews: HumanReview[]; invalid: string[] } {
  const r = loadAll(dirOf(store, "human-reviews"), parseHumanReview);
  return { reviews: r.items, invalid: r.invalid };
}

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
 * 이 head 를 이 가지에 합친 Orbit 병합 기록 — 화면용이고 판정에는 쓰지 않는다. 못 찾거나 못 읽으면 null(화면은 보류 그대로).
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
