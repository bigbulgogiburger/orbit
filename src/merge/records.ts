// 머지 게이트 서랍 — 사람 검토 기록·AI 지적 처리(고쳤음·수용)·병합 관측. <git 공통 폴더>/orbit/{human-reviews,resolutions,merges}
// 한 번 쓰면 덮어쓰지 않는다(배타 생성). 읽을 때 계약 검사기로 확인하고, 읽지 못한 파일은 숨기지 않고 invalid 로 알린다(게이트는 그걸 보류로 친다).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AiReview, HumanReview, MergeObservation, Resolution } from "../contract/types.ts";
import { isIso, parseHumanReview, parseMergeObservation } from "../contract/validate.ts";
import { exclusiveWrite, isSafeName } from "../runner/fsx.ts";
import type { Store } from "../runner/store.ts";

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const dirOf = (store: Store, name: "human-reviews" | "resolutions" | "merges"): string => join(store.dir, name);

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

// ── AI 지적 처리 ──
// AI 리뷰 기록은 AI 가 쓴 그대로 둔다. 사람이 "고쳤음·수용" 으로 처리한 것은 별도 기록이고, 게이트에 넣기 직전에 겹쳐 본다.

export type ResolutionRecord = {
  schemaVersion: 0;
  reviewId: string;
  findingId: string;
  resolution: Resolution;
  by: { name: string; identityVerified: boolean };
  at: string;
};

export function parseResolution(v: unknown): ResolutionRecord {
  const o = v as Record<string, unknown>;
  const keys = ["schemaVersion", "reviewId", "findingId", "resolution", "by", "at"];
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new Error("처리 기록이 객체가 아니다");
  if (Object.keys(o).length !== keys.length || !keys.every((k) => Object.hasOwn(o, k))) throw new Error("처리 기록 칸이 틀렸다");
  const res = o.resolution as Record<string, unknown> | null;
  const by = o.by as Record<string, unknown> | null;
  if (
    o.schemaVersion !== 0 ||
    typeof o.reviewId !== "string" ||
    !isSafeName(o.reviewId) ||
    typeof o.findingId !== "string" ||
    !isSafeName(o.findingId) ||
    typeof res !== "object" ||
    res === null ||
    Object.keys(res).length !== 2 ||
    (res.kind !== "fixed" && res.kind !== "accepted") ||
    typeof res.reason !== "string" ||
    res.reason === "" ||
    typeof by !== "object" ||
    by === null ||
    Object.keys(by).length !== 2 ||
    typeof by.name !== "string" ||
    by.name === "" ||
    typeof by.identityVerified !== "boolean" ||
    !isIso(o.at)
  ) {
    throw new Error("처리 기록 모양이 틀렸다");
  }
  return v as ResolutionRecord;
}

/** 지적 하나의 처리를 남긴다. 이미 처리된 지적이면 false(먼저 남긴 처리가 이긴다 — 덮어쓰지 않는다). */
export function saveResolution(store: Store, rec: ResolutionRecord): boolean {
  parseResolution(rec);
  return exclusiveWrite(join(dirOf(store, "resolutions"), `${safe(rec.reviewId, "리뷰 id")}.${safe(rec.findingId, "지적 id")}.json`), jsonText(rec));
}

export function loadResolutions(store: Store): { items: ResolutionRecord[]; invalid: string[] } {
  return loadAll(dirOf(store, "resolutions"), parseResolution);
}

/** AI 리뷰의 아직 열린 지적에 사람의 처리를 겹친다. 신원이 확인된 처리만 쓴다(원본 기록은 바꾸지 않는다). */
export function withResolutions(reviews: readonly AiReview[], items: readonly ResolutionRecord[]): AiReview[] {
  const byKey = new Map<string, Resolution>();
  for (const x of items) if (x.by.identityVerified === true) byKey.set(`${x.reviewId}\u0000${x.findingId}`, x.resolution);
  return reviews.map((r) => ({
    ...r,
    findings: r.findings.map((f) => (f.resolution !== null ? f : { ...f, resolution: byKey.get(`${r.id}\u0000${f.id}`) ?? null })),
  }));
}

// ── 병합 관측(계약 MergeObservation) ──

export function saveMergeObservation(store: Store, obs: MergeObservation): boolean {
  parseMergeObservation(obs);
  return exclusiveWrite(join(dirOf(store, "merges"), `${safe(obs.newOid, "커밋")}.json`), jsonText(obs));
}

export function loadMergeObservations(store: Store): { items: MergeObservation[]; invalid: string[] } {
  return loadAll(dirOf(store, "merges"), parseMergeObservation);
}
