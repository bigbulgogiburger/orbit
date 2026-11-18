// Read-only deployment context. These summaries never enter a gate or confer approval.
import { opendir, open } from "node:fs/promises";
import { join } from "node:path";
import type { RepoIdentity } from "../contract/types.ts";
import { sameRepo } from "../contract/freshness.ts";
import { parseAiReview, parseCheckReceipt, parseDecisionEvent } from "../contract/validate.ts";
import type { Store } from "./store.ts";

/** Bounded asynchronous reads keep the web event loop free and omit unreadable evidence. */
export async function readDeployEvidence(store: Store, repo: RepoIdentity, tree: string): Promise<string> {
  let unread = 0, entriesSeen = 0;
  const names = async (dir: string): Promise<string[]> => {
    const result: string[] = [];
    if (entriesSeen >= 1500) { unread++; return result; }
    try {
      const entries = await opendir(dir);
      for await (const entry of entries) {
        if (++entriesSeen > 1500 || result.length >= 500) { unread++; break; }
        if (!entry.isSymbolicLink()) result.push(entry.name);
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread++; }
    return result.sort();
  };
  let bytes = 0;
  const read = async (path: string): Promise<unknown> => {
    if (bytes >= 4 * 1024 * 1024) throw new Error("evidence limit");
    const file = await open(path, "r");
    try {
      // Read at most one extra byte to detect oversize records, including concurrent growth.
      const buffer = Buffer.alloc(64 * 1024 + 1);
      const n = (await file.read(buffer, 0, buffer.length, 0)).bytesRead;
      bytes += n;
      if (n > 64 * 1024 || bytes > 4 * 1024 * 1024) throw new Error("evidence limit");
      return JSON.parse(buffer.subarray(0, n).toString("utf8"));
    } finally { await file.close(); }
  };
  const matches = (subject: { repo: RepoIdentity; tree: string }): boolean => sameRepo(subject.repo, repo) && subject.tree === tree;
  const checks: Record<string, number> = {};
  let ai = 0, aiFailed = 0, findings = 0, decisions = 0, approved = 0, rejected = 0;
  for (const name of await names(store.receipts)) {
    if (!name.endsWith(".json")) continue;
    try { const r = parseCheckReceipt(await read(join(store.receipts, name))); if (matches(r.subject)) checks[r.result] = (checks[r.result] ?? 0) + 1; } catch { unread++; }
  }
  for (const name of await names(store.reviews)) {
    if (!name.endsWith(".json")) continue;
    try { const r = parseAiReview(await read(join(store.reviews, name))); if (matches(r.subject)) { ai++; if (r.status !== "succeeded") aiFailed++; findings += r.findings.length; } } catch { unread++; }
  }
  for (const cardId of await names(store.decisions)) {
    const dir = join(store.decisions, cardId);
    for (const name of await names(dir)) {
      const m = /^v([1-9][0-9]*)\.applied\.json$/.exec(name);
      if (!m) continue;
      try {
        const applied = parseDecisionEvent(await read(join(dir, name)));
        const issued = parseDecisionEvent(await read(join(dir, `v${m[1]}.issued.json`)));
        const answer = parseDecisionEvent(await read(join(dir, `v${m[1]}.answer.json`)));
        if (applied.type !== "answer-applied" || issued.type !== "card-issued" || answer.type !== "answer-received" ||
          [applied, issued, answer].some(e => e.cardId !== cardId || e.cardVersion !== Number(m[1])) ||
          JSON.stringify(applied.target) !== JSON.stringify(issued.target) || JSON.stringify(answer.target) !== JSON.stringify(issued.target)) { unread++; continue; }
        if (matches(applied.target)) { decisions++; if (answer.answer === "approve") approved++; if (answer.answer === "reject") rejected++; }
      } catch { unread++; }
    }
  }
  const total = Object.values(checks).reduce((a, b) => a + b, 0);
  return ["같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):",
    total ? `검사 ${total}건(통과 ${checks.passed ?? 0}, 실패 ${checks.failed ?? 0}, 미실행 ${checks["not-run"] ?? 0}, 모름 ${checks.unknown ?? 0})` : "검사 기록 없음",
    ai ? `AI 리뷰 ${ai}건(실패·중단·미실행 ${aiFailed}, 지적 ${findings}건, 지적 없음도 승인이 아니에요)` : "AI 리뷰 기록 없음",
    decisions ? `적용된 머지 결정 기록 ${decisions}건(승인 ${approved}, 거절 ${rejected}, 그 밖 ${decisions - approved - rejected}; 과거 자료, 현재 효력은 다시 확인해야 해요)` : "적용된 머지 결정 기록 없음",
    ...(unread ? ["읽지 못한 기록이 있어요. 연결된 기록이 전부라고 확인할 수 없어요."] : [])].join("\n");
}
