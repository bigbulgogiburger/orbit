// 증거 서랍: <git 공통 폴더>/orbit/{receipts,reviews,changes,logs,decisions}. 작업 폴더를 더럽히지 않고 worktree 들이 함께 쓴다.
// 쓰기 전에 계약 검사기로 한 번 더 확인한다(틀린 기록이 서랍에 들어가지 않게).
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AiReview, Change, CheckReceipt } from "../contract/types.ts";
import { parseAiReview, parseChange, parseCheckReceipt } from "../contract/validate.ts";
import { atomicWrite, isSafeName } from "./fsx.ts";

export type Store = { dir: string; receipts: string; reviews: string; changes: string; logs: string; decisions: string };

export function storeFor(commonDir: string): Store {
  const dir = join(commonDir, "orbit");
  return { dir, receipts: join(dir, "receipts"), reviews: join(dir, "reviews"), changes: join(dir, "changes"), logs: join(dir, "logs"), decisions: join(dir, "decisions") };
}

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

function safe(name: string, what: string): string {
  if (!isSafeName(name)) throw new Error(`${what} 가 파일 이름으로 안전하지 않아요: ${name}`);
  return name;
}

export function saveReceipt(store: Store, receipt: CheckReceipt): string {
  parseCheckReceipt(receipt);
  const tree = receipt.subject.tree === "unknown" ? "unknown" : receipt.subject.tree;
  const file = join(store.receipts, `${safe(tree, "tree")}-${safe(receipt.id, "검사 기록 id")}.json`);
  atomicWrite(file, jsonText(receipt));
  return file;
}

export type LoadedReceipts = { receipts: CheckReceipt[]; invalid: string[] };

/** 서랍의 영수증을 전부 읽는다. 읽거나 검사에 실패한 파일은 숨기지 않고 이름을 따로 알린다. */
export function loadReceipts(store: Store): LoadedReceipts {
  const out: LoadedReceipts = { receipts: [], invalid: [] };
  if (!existsSync(store.receipts)) return out;
  for (const name of readdirSync(store.receipts).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      out.receipts.push(parseCheckReceipt(JSON.parse(readFileSync(join(store.receipts, name), "utf8"))));
    } catch {
      out.invalid.push(name);
    }
  }
  return out;
}

export function saveReview(store: Store, review: AiReview): string {
  parseAiReview(review);
  const file = join(store.reviews, `${safe(review.subject.tree, "tree")}-${safe(review.id, "리뷰 id")}.json`);
  atomicWrite(file, jsonText(review));
  return file;
}

export type LoadedReviews = { reviews: AiReview[]; invalid: string[] };

/** 서랍의 AI 리뷰를 전부 읽는다. 읽거나 검사에 실패한 파일은 숨기지 않고 이름을 따로 알린다. */
export function loadReviews(store: Store): LoadedReviews {
  const out: LoadedReviews = { reviews: [], invalid: [] };
  if (!existsSync(store.reviews)) return out;
  for (const name of readdirSync(store.reviews).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      out.reviews.push(parseAiReview(JSON.parse(readFileSync(join(store.reviews, name), "utf8"))));
    } catch {
      out.invalid.push(name);
    }
  }
  return out;
}

export function saveChange(store: Store, change: Change): string {
  parseChange(change);
  const file = join(store.changes, `${safe(change.id, "변경 id")}.json`);
  atomicWrite(file, jsonText(change));
  return file;
}

export function saveLog(store: Store, id: string, text: string): string {
  mkdirSync(store.logs, { recursive: true });
  const file = join(store.logs, `${safe(id, "검사 기록 id")}.txt`);
  atomicWrite(file, text);
  return file;
}
