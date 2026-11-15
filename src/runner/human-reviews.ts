// 사람 검토 기록(계약 HumanReview) 서랍 — <git 공통 폴더>/orbit/human-reviews. 머지 게이트와 결정 카드가 같은 기록을 본다(ORB-252),
// 그래서 runner 에 둔다(의존 방향 merge → runner). 한 번 쓰면 덮어쓰지 않고, 읽지 못한 파일은 invalid 로 알린다.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { HumanReview } from "../contract/types.ts";
import { parseHumanReview } from "../contract/validate.ts";
import { exclusiveWrite, isSafeName } from "./fsx.ts";
import type { Store } from "./store.ts";

const dirOf = (store: Store): string => join(store.dir, "human-reviews");

function safe(name: string, what: string): string {
  if (!isSafeName(name)) throw new Error(`${what} 가 파일 이름으로 안전하지 않아요: ${name}`);
  return name;
}

/** 사람 검토 기록을 남긴다. 같은 id 가 이미 있으면 false(덮어쓰지 않는다). */
export function saveHumanReview(store: Store, review: HumanReview): boolean {
  parseHumanReview(review);
  return exclusiveWrite(join(dirOf(store), `${safe(review.subject.tree, "tree")}-${safe(review.id, "검토 id")}.json`), `${JSON.stringify(review, null, 2)}\n`);
}

export function loadHumanReviews(store: Store): { reviews: HumanReview[]; invalid: string[] } {
  const out: { reviews: HumanReview[]; invalid: string[] } = { reviews: [], invalid: [] };
  const dir = dirOf(store);
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue; // 쓰다 만 임시 파일(.tmp-*)·표식(.claim)은 무시
    try {
      out.reviews.push(parseHumanReview(JSON.parse(readFileSync(join(dir, name), "utf8"))));
    } catch {
      out.invalid.push(name);
    }
  }
  return out;
}
