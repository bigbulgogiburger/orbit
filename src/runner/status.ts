// 영수증들 + 현재 값 → 지금 이 변경의 검사 상태. 통과 표시는 judgeEvidence 가 PASS 일 때만이다.
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import { judgeEvidence } from "../contract/judge.ts";
import type { CheckReceipt, Current, HoldReason, StaleReason } from "../contract/types.ts";

export type StatusState = "PASS" | "HOLD" | "FAILED" | "UNVERIFIED" | "NOT_RUN" | "STALE";

export type Status = {
  state: StatusState;
  /** 글자 + 괄호(색에 기대지 않는다). */
  label: string;
  reasons: HoldReason[];
  staleReason: StaleReason | null;
  receiptId: string | null;
};

export const STATUS_LABEL: Readonly<Record<StatusState, string>> = {
  PASS: "[통과]",
  HOLD: "[보류]",
  FAILED: "[실패]",
  UNVERIFIED: "[미검증]",
  NOT_RUN: "[미실행]",
  STALE: "[오래됨]",
};

/** 문장 속 검사 이름 — 꺾쇠 표지([통과]) 없이 낱말만(ORB-327). 실행 요약·알림·출처별 근거처럼 글 안에 넣을 때 쓴다. */
export const STATUS_NAME: Readonly<Record<StatusState, string>> = {
  PASS: "통과",
  HOLD: "보류",
  FAILED: "실패",
  UNVERIFIED: "미검증",
  NOT_RUN: "미실행",
  STALE: "오래됨",
};

const make = (state: StatusState, extra: Partial<Omit<Status, "state" | "label">> = {}): Status => ({
  state,
  label: STATUS_LABEL[state],
  reasons: [],
  staleReason: null,
  receiptId: null,
  ...extra,
});

const newestFirst = (a: CheckReceipt, b: CheckReceipt): number => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

export function statusOf(receipts: readonly CheckReceipt[], current: Current): Status {
  const mine = receipts.filter((r) => sameRepo(r.subject.repo, current.repo)).sort(newestFirst);
  const fresh = mine.filter((r) => freshnessOf(r, current).fresh);
  const latest = fresh[0];
  if (latest !== undefined) {
    const verdict = judgeEvidence(latest, current);
    switch (latest.result) {
      case "passed":
        return verdict.verdict === "PASS"
          ? make("PASS", { receiptId: latest.id })
          : make("HOLD", { receiptId: latest.id, reasons: verdict.reasons });
      case "failed":
        // 실패 영수증의 '통과 증거 없음'(NO_EVIDENCE)은 실패 자체를 다시 말할 뿐 — '실패 (NO_EVIDENCE)'처럼 증거가 없는 것으로 읽히지 않게 뺀다(ORB-318 T036).
        return make("FAILED", { receiptId: latest.id, reasons: verdict.reasons.filter((r) => r !== "NO_EVIDENCE") });
      case "unknown":
        return make("UNVERIFIED", { receiptId: latest.id, reasons: verdict.reasons });
      case "not-run":
        return make("NOT_RUN", { receiptId: latest.id, reasons: verdict.reasons });
    }
  }
  const old = mine[0];
  if (old !== undefined) {
    const f = freshnessOf(old, current);
    return make("STALE", { receiptId: old.id, staleReason: f.fresh ? null : f.reason });
  }
  return make("NOT_RUN");
}
