// 유효기간 — 기록마다 "이게 바뀌면 다시 찍어라" 목록이 다르다.
// 검사 기록: 결과 tree·정책 / AI 리뷰: head tree·diff·지침 / 사람 검토·결정: patch-id·정책·카드 버전.
// 사람 검토·결정은 base 가 움직였을 때만 tree 대신 patch-id 로 잇는다(결정 5). base 가 그대로면 head tree 도 같아야 한다(결정 1).
import type { AiReview, Change, CheckReceipt, Current, DecisionEvent, Freshness, HumanReview, Oid, RepoIdentity, StaleReason } from "./types.ts";

export type FreshnessRecord = CheckReceipt | AiReview | HumanReview | DecisionEvent;
export type FreshnessOptions = { latestCardVersion?: number };

/** head 를 새로 관측했다. tree 같으면 커밋만 이어 붙이고(amend 등), 다르면 head 를 새로 잡는다. 원본은 바꾸지 않는다. */
export function observeHead(change: Change, commit: Oid, tree: Oid): Change {
  if (change.head.tree !== tree) return { ...change, head: { tree, commits: [commit] } };
  // 이미 본 커밋을 다시 관측하면 끝으로 옮긴다 — 마지막이 최신이다.
  const rest = change.head.commits.filter((c) => c !== commit);
  return { ...change, head: { tree, commits: [...rest, commit] } };
}

type Pair = readonly [recorded: string | number, now: string | number, reason: StaleReason];

/** 저장소 identity 는 루트 커밋 + 로컬 이름(결정 2). 호스트 주소는 비교하지 않는다. */
export function sameRepo(a: RepoIdentity, b: RepoIdentity): boolean {
  return a.rootCommit === b.rootCommit && a.localName === b.localName;
}

function compare(repo: RepoIdentity, current: Current, pairs: readonly Pair[]): Freshness {
  // 다른 저장소의 기록이면 내용이 다른 것으로 본다.
  if (!sameRepo(repo, current.repo)) return { fresh: false, reason: "STALE_TREE" };
  // 모르는 값과 비교하면 유효하다고 말할 수 없다.
  if (pairs.some(([a, b]) => a === "unknown" || b === "unknown")) return { fresh: false, reason: "STALE_UNKNOWN" };
  for (const [a, b, reason] of pairs) if (a !== b) return { fresh: false, reason };
  return { fresh: true };
}

export function freshnessOf(record: FreshnessRecord, current: Current, opts: FreshnessOptions = {}): Freshness {
  if ("provenance" in record) {
    switch (record.provenance) {
      case "self-reported":
      case "host-reported":
        return compare(record.subject.repo, current, [
          [record.subject.tree, current.resultTree, "STALE_TREE"],
          [record.policy.fingerprint, current.policyFingerprint, "STALE_POLICY"],
        ]);
      case "ai-suggested":
        return compare(record.subject.repo, current, [
          [record.subject.tree, current.headTree, "STALE_TREE"],
          [record.subject.diffFingerprint, current.diffFingerprint, "STALE_DIFF"],
          [record.subject.instructionsFingerprint, current.instructionsFingerprint, "STALE_INSTRUCTIONS"],
        ]);
      case "human-decision":
        return compare(record.subject.repo, current, approvalPairs(record.subject, current));
    }
    // 타입 밖 이름표 — 유효하다고 말할 수 없다.
    return { fresh: false, reason: "STALE_UNKNOWN" };
  }
  // 만료 이벤트 자체는 유효한 승인이 아니다.
  if (record.type === "expired") return { fresh: false, reason: record.reason };
  const pairs = approvalPairs(record.target, current);
  if (opts.latestCardVersion !== undefined) pairs.push([record.cardVersion, opts.latestCardVersion, "STALE_CARD"]);
  return compare(record.target.repo, current, pairs);
}

/** 사람 승인의 비교 목록. base 가 그대로인데 tree 가 다르면 patch-id 가 같아도 만료다. */
function approvalPairs(t: { baseCommit: Oid; tree: Oid; patchId: string; policyFingerprint: string }, current: Current): Pair[] {
  const pairs: Pair[] = [
    [t.patchId, current.patchId, "STALE_PATCH"],
    [t.policyFingerprint, current.policyFingerprint, "STALE_POLICY"],
  ];
  if (t.baseCommit === current.baseCommit) pairs.push([t.tree, current.headTree, "STALE_TREE"]);
  return pairs;
}
