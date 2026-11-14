// 검사 영수증의 로그와 실패한 테스트 이름(ORB-253) — 화면이 "어느 테스트가 실패했는지·로그로 가는 길" 을 보이게.
// 로그는 검사가 쓸 때 이미 비밀을 가렸다(check.ts mask). 여기서는 읽기만 하고, 영수증 계약(해시·판정)은 건드리지 않는다.
import { createReadStream, existsSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isSafeName } from "./fsx.ts";
import { type Store, loadReceipts } from "./store.ts";

/** 화면에 보일 실패 이름 수 상한 · 로그 꼬리 상한(바이트). 큰 로그는 끝부분만(실패 요약은 보통 끝에 있다). */
export const MAX_FAILURES = 10;
export const MAX_LOG_BYTES = 64 * 1024;
/** 셀 실패 이름 수 상한 — 아주 큰 로그에서도 기억이 묶이게(넘으면 total 은 이 수에서 멈춘다). */
const MAX_COUNTED = 5000;

/** TAP 한 줄이 실패 줄이면 그 이름, 아니면 null. TODO·SKIP 지시어가 붙은 줄은 실패가 아니다. */
function failedName(line: string): string | null {
  // TAP 13: `not ok [번호] [- ]설명 [# 지시어]` — 번호·하이픈은 있어도 없어도 된다(parseTap 과 같은 범위)
  const m = /^\s*not ok\b(.*)$/.exec(line);
  if (m === null) return null;
  const rest = (m[1] ?? "").replace(/^\s+\d+/, "").replace(/^\s*-?\s*/, "");
  if (/#\s*(?:TODO|SKIP)\b/i.test(rest)) return null;
  return (rest.replace(/\s+#\s.*$/, "").trim() || "(이름 없는 테스트)").slice(0, 200);
}

/**
 * TAP 본문의 실패 줄(`not ok N - 이름`, 들여쓴 하위 테스트 포함)에서 이름을 모은다.
 * 같은 이름은 한 번만, 나온 순서대로 최대 MAX_FAILURES 개. total 은 중복을 뺀 전체 수.
 */
export function failedTestsOf(text: string): { names: string[]; total: number } {
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const n = failedName(line);
    if (n !== null && seen.size < MAX_COUNTED) seen.add(n);
  }
  const all = [...seen];
  return { names: all.slice(0, MAX_FAILURES), total: all.length };
}

/** 파일을 줄 단위로 흘려 읽으며 실패 이름을 센다 — 파일 전체를 기억에 올리지 않는다. */
async function failedTestsOfFile(file: string): Promise<{ names: string[]; total: number }> {
  const seen = new Set<string>();
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    const n = failedName(line);
    if (n !== null && seen.size < MAX_COUNTED) seen.add(n);
  }
  const all = [...seen];
  return { names: all.slice(0, MAX_FAILURES), total: all.length };
}

/** 파일 끝 maxBytes 바이트만 읽어 UTF-8 글자 경계에서 시작하는 글로. truncated: 앞을 잘랐는가. */
export async function tailOf(file: string, maxBytes = MAX_LOG_BYTES): Promise<{ text: string; truncated: boolean }> {
  const size = (await stat(file)).size;
  const start = Math.max(0, size - maxBytes);
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    let from = 0;
    // 잘린 자리가 여러 바이트 글자의 중간이면(이어지는 바이트 10xxxxxx) 다음 글자부터
    if (start > 0) while (from < bytesRead && (buf[from]! & 0xc0) === 0x80) from++;
    return { text: buf.subarray(from, bytesRead).toString("utf8"), truncated: start > 0 };
  } finally {
    await fh.close();
  }
}

export type CheckLog = { receiptId: string; result: string; failures: string[]; failureTotal: number; log: string; truncated: boolean };

/**
 * 이 저장소(rootCommit)의 영수증 하나의 로그. 영수증이 없거나 다른 저장소 것이면 null(있다고 말하지 않는다).
 * 로그 파일이 없으면 log 는 빈 글, 실패 이름도 없다. 큰 로그도 기억에 다 올리지 않는다(흘려 읽기 + 꼬리만).
 */
export async function readCheckLog(store: Store, rootCommit: string, receiptId: string): Promise<CheckLog | null> {
  if (!isSafeName(receiptId)) return null;
  const receipt = loadReceipts(store).receipts.find((r) => r.id === receiptId && r.subject.repo.rootCommit === rootCommit);
  if (receipt === undefined) return null;
  const file = join(store.logs, `${receiptId}.txt`);
  if (!existsSync(file)) return { receiptId, result: String(receipt.result), failures: [], failureTotal: 0, log: "", truncated: false };
  const [f, tail] = await Promise.all([failedTestsOfFile(file), tailOf(file)]);
  return { receiptId, result: String(receipt.result), failures: f.names, failureTotal: f.total, log: tail.text, truncated: tail.truncated };
}
