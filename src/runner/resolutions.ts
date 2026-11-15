// AI 지적 처리 기록 — 사람이 "고쳤음·수용" 으로 처리한 것. <git 공통 폴더>/orbit/resolutions/<리뷰 id>.<지적 id>.json
// AI 리뷰 기록은 AI 가 쓴 그대로 둔다. 처리는 별도 기록이고, 읽는 쪽(머지 게이트·결정 카드·리뷰 상태)이 쓰기 직전에 겹쳐 본다 —
// 셋이 같은 기준이어야 게이트는 처리됐다는데 카드는 열려 있다고 하는 어긋남이 없다. 한 번 쓰면 덮어쓰지 않는다(배타 생성).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AiReview, Resolution } from "../contract/types.ts";
import { isIso } from "../contract/validate.ts";
import { exclusiveWrite, isSafeName } from "./fsx.ts";
import type { Store } from "./store.ts";

export type ResolutionRecord = {
  schemaVersion: 0;
  reviewId: string;
  findingId: string;
  resolution: Resolution;
  by: { name: string; identityVerified: boolean };
  at: string;
};

const dirOf = (store: Store): string => join(store.dir, "resolutions");

function safe(name: string, what: string): string {
  if (!isSafeName(name)) throw new Error(`${what} 가 파일 이름으로 안전하지 않아요: ${name}`);
  return name;
}

export function parseResolution(v: unknown): ResolutionRecord {
  const o = v as Record<string, unknown>;
  const keys = ["schemaVersion", "reviewId", "findingId", "resolution", "by", "at"];
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new Error("처리 기록이 객체가 아니에요");
  if (Object.keys(o).length !== keys.length || !keys.every((k) => Object.hasOwn(o, k))) throw new Error("처리 기록 칸이 틀렸어요");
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
    throw new Error("처리 기록 모양이 틀렸어요");
  }
  return v as ResolutionRecord;
}

/** 지적 하나의 처리를 남긴다. 이미 처리된 지적이면 false(먼저 남긴 처리가 이긴다 — 덮어쓰지 않는다). */
export function saveResolution(store: Store, rec: ResolutionRecord): boolean {
  parseResolution(rec);
  return exclusiveWrite(join(dirOf(store), `${safe(rec.reviewId, "리뷰 id")}.${safe(rec.findingId, "지적 id")}.json`), `${JSON.stringify(rec, null, 2)}\n`);
}

/** 처리 기록을 전부 읽는다. 못 읽은 파일 이름은 숨기지 않고 invalid 로(읽는 쪽이 보류·빈틈으로 친다). */
export function loadResolutions(store: Store): { items: ResolutionRecord[]; invalid: string[] } {
  const out: { items: ResolutionRecord[]; invalid: string[] } = { items: [], invalid: [] };
  const dir = dirOf(store);
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue; // 쓰다 만 임시 파일(.tmp-*)·표식(.claim)은 무시
    try {
      out.items.push(parseResolution(JSON.parse(readFileSync(join(dir, name), "utf8"))));
    } catch {
      out.invalid.push(name);
    }
  }
  return out;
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
