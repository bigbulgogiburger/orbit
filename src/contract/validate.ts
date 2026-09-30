// 계약 기록 검사기. 외부 라이브러리 없이 직접 검사한다.
// 모든 객체에서 모르는 키는 거부한다(score·grade 같은 칸이 들어오면 실패).
import {
  ANSWER_REF_VARIANTS,
  CHANGE_REF_VARIANTS,
  EVIDENCE_REF_VARIANTS,
  type FieldRule,
  type Variant,
} from "./adapter-validate.ts";
import type {
  AiReview,
  Change,
  CheckReceipt,
  DecisionEvent,
  HumanReview,
  MergeGateInput,
  MergeObservation,
  Provenance,
  StaleReason,
} from "./types.ts";

/** 검사 실패. `path` 는 칸 경로(예: "checks[0].subject.tree"), 최상위는 "". */
export class ContractError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(path === "" ? message : `${path}: ${message}`);
    this.name = "ContractError";
    this.path = path;
  }
}

// ── 작은 검사 함수 ──

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export const isOid = (v: unknown): v is string => typeof v === "string" && OID_RE.test(v);
export const isIso = (v: unknown): v is string =>
  typeof v === "string" && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));
export const isUnknown = (v: unknown): v is "unknown" => v === "unknown";
export const isOrUnknown = <T>(v: unknown, is: (x: unknown) => x is T): v is T | "unknown" => isUnknown(v) || is(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isInt(v) && v >= 0;

// ── 칸 검사기 조합 ──

type Check = (v: unknown, path: string) => void;

const at = (path: string, key: string | number): string =>
  typeof key === "number" ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`;

function fail(path: string, message: string): never {
  throw new ContractError(path, message);
}

function show(v: unknown): string {
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

const is =
  (pred: (v: unknown) => boolean, what: string): Check =>
  (v, p) => {
    if (!pred(v)) fail(p, `${what} 이어야 함, 받은 값 ${show(v)}`);
  };

const oid = is(isOid, "OID(40·64자 소문자 hex)");
const oidOrUnknown = is((v) => isOrUnknown(v, isOid), "OID 또는 \"unknown\"");
const text = is(isText, "빈 문자열이 아닌 문자열");
const str = is((v) => typeof v === "string", "문자열");
const bool = is((v) => typeof v === "boolean", "boolean");
const boolOrUnknown = is((v) => typeof v === "boolean" || isUnknown(v), "boolean 또는 \"unknown\"");
const count = is(isCount, "0 이상 정수");
const intOrUnknown = is((v) => isOrUnknown(v, isInt), "정수 또는 \"unknown\"");
const countOrUnknown = is((v) => isOrUnknown(v, isCount), "0 이상 정수 또는 \"unknown\"");
const iso = is(isIso, "ISO 8601 시각");
const isoOrUnknown = is((v) => isOrUnknown(v, isIso), "ISO 8601 시각 또는 \"unknown\"");
const sha256OrNull = is((v) => v === null || (typeof v === "string" && SHA256_RE.test(v)), "sha256(64자 소문자 hex) 또는 null");
const schemaVersion = is((v) => v === 0, "schemaVersion 0");

const oneOf = (values: readonly unknown[]): Check => is((v) => values.includes(v), `${values.join(" | ")} 중 하나`);
const nullOr =
  (c: Check): Check =>
  (v, p) => {
    if (v !== null) c(v, p);
  };
const orUnknown =
  (c: Check): Check =>
  (v, p) => {
    if (!isUnknown(v)) c(v, p);
  };

const list =
  (c: Check, minLength = 0): Check =>
  (v, p) => {
    if (!Array.isArray(v)) fail(p, "배열이어야 함");
    if (v.length < minLength) fail(p, `최소 ${minLength}개 필요`);
    v.forEach((x, i) => c(x, at(p, i)));
  };

function asObject(v: unknown, p: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(p, "객체여야 함");
  return v as Record<string, unknown>;
}

/** 허용 키 = spec 키. 모르는 키·빠진 키 모두 거부. */
const obj =
  (spec: Readonly<Record<string, Check>>): Check =>
  (v, p) => {
    const o = asObject(v, p);
    for (const k of Object.keys(o)) if (!Object.hasOwn(spec, k)) fail(at(p, k), "모르는 키");
    for (const [k, c] of Object.entries(spec)) {
      if (!Object.hasOwn(o, k)) fail(at(p, k), "빠진 칸");
      c(o[k], at(p, k));
    }
  };

// ── adapter 칸: adapter-validate.ts 표대로 ──

function ruleCheck(rule: FieldRule): Check {
  if (typeof rule !== "string") return oneOf(rule);
  switch (rule) {
    case "string":
      return str;
    case "int":
      return count;
    case "int|unknown":
      return countOrUnknown;
    case "string|null":
      return nullOr(str);
    case "iso|unknown":
      return isoOrUnknown;
  }
}

const hostRef =
  (variants: readonly Variant[]): Check =>
  (v, p) => {
    const o = asObject(v, p);
    const hosts = variants.map((x) => x.tag.host);
    if (!hosts.includes(o.host as string)) fail(at(p, "host"), `없는 host ${show(o.host)}`);
    const match = variants.find((x) => Object.entries(x.tag).every(([k, val]) => o[k] === val));
    if (match === undefined) {
      const sub = Object.keys(variants[0]?.tag ?? {}).find((k) => k !== "host") ?? "host";
      fail(at(p, sub), `host ${show(o.host)} 에 없는 값 ${show(o[sub])}`);
    }
    const spec: Record<string, Check> = {};
    for (const [k, val] of Object.entries(match.tag)) spec[k] = oneOf([val]);
    for (const [k, rule] of Object.entries(match.fields)) spec[k] = ruleCheck(rule);
    obj(spec)(o, p);
  };

// ── 기록별 검사기 ──

const PROVENANCES: readonly Provenance[] = ["self-reported", "host-reported", "ai-suggested", "human-decision", "unverified"];
const STALE_REASONS: readonly StaleReason[] = [
  "STALE_TREE",
  "STALE_POLICY",
  "STALE_DIFF",
  "STALE_INSTRUCTIONS",
  "STALE_PATCH",
  "STALE_CARD",
  "STALE_UNKNOWN",
];

const repo = obj({ rootCommit: oid, localName: text, hostUrl: nullOr(text) });
const resolution = obj({ kind: oneOf(["fixed", "accepted"]), reason: text });

const change = obj({
  schemaVersion,
  id: text,
  repo,
  kind: oneOf(["local-review-request", "host-change"]),
  base: obj({ commit: oid, tree: oid }),
  head: obj({ tree: oid, commits: list(oid, 1) }),
  patchId: text,
  adapter: nullOr(hostRef(CHANGE_REF_VARIANTS)),
});

const checkReceiptShape = obj({
  schemaVersion,
  id: text,
  changeId: text,
  provenance: oneOf(["self-reported", "host-reported"]),
  subject: obj({ repo, commit: oid, tree: oidOrUnknown }),
  policy: obj({
    fingerprint: text,
    source: oneOf(["protected-base", "user-pinned", "head", "unknown"]),
    protection: oneOf(["host-enforced", "server-hook", "tool-path", "none", "unknown"]),
    minRun: count,
    maxSkipped: count,
  }),
  scope: list(text),
  commands: list(obj({ cmd: text, toolVersion: text, exitCode: intOrUnknown })),
  report: obj({
    format: oneOf(["tap", "junit", "none", "unknown"]),
    parsed: boolOrUnknown,
    sha256: sha256OrNull,
    counts: orUnknown(obj({ run: count, passed: count, failed: count, skipped: count })),
  }),
  maskedFailures: countOrUnknown,
  worktree: obj({ clean: boolOrUnknown, strayPaths: list(text) }),
  runner: obj({ identityVerified: boolOrUnknown }),
  result: oneOf(["passed", "failed", "not-run", "unknown"]),
  at: iso,
  adapter: nullOr(hostRef(EVIDENCE_REF_VARIANTS)),
});

const checkReceipt: Check = (v, p) => {
  checkReceiptShape(v, p);
  const r = v as CheckReceipt;
  // 호스트 증거는 늘 host-reported 로만 들어온다(adapter.ts).
  if (r.adapter !== null && r.provenance !== "host-reported") {
    fail(at(p, "provenance"), "adapter 가 있으면 \"host-reported\" 여야 함");
  }
};

const aiReview = obj({
  schemaVersion,
  id: text,
  changeId: text,
  provenance: oneOf(["ai-suggested"]),
  subject: obj({
    repo,
    baseCommit: oid,
    headCommit: oid,
    tree: oid,
    diffFingerprint: text,
    instructionsFingerprint: text,
  }),
  agent: nullOr(obj({ cli: text, model: text })),
  status: oneOf(["succeeded", "failed", "aborted", "not-run"]),
  notRunReason: nullOr(str),
  findings: list(obj({ id: text, required: bool, text: str, resolution: nullOr(resolution) })),
  at: iso,
});

const reviewSubject = obj({
  repo,
  baseCommit: oid,
  headCommit: oid,
  tree: oid,
  patchId: text,
  policyFingerprint: text,
});

const humanReview = obj({
  schemaVersion,
  id: text,
  changeId: text,
  provenance: oneOf(["human-decision"]),
  reviewer: obj({ name: text, selfReview: bool, identityVerified: boolOrUnknown }),
  subject: reviewSubject,
  checkedScope: text,
  checkReceiptIds: list(text),
  findings: list(obj({ text: str, resolution })),
  verdict: oneOf(["approve", "reject"]),
  at: iso,
});

const DECISION_BY_TYPE: Readonly<Record<string, Check>> = {
  "card-issued": obj({
    schemaVersion,
    type: oneOf(["card-issued"]),
    cardId: text,
    cardVersion: count,
    target: reviewSubject,
    question: text,
    options: list(text),
    at: iso,
  }),
  "answer-received": obj({
    schemaVersion,
    type: oneOf(["answer-received"]),
    cardId: text,
    cardVersion: count,
    target: reviewSubject,
    answer: text,
    by: obj({ name: text, identityVerified: boolOrUnknown }),
    channel: oneOf(["web", "cli", "host"]),
    at: iso,
    adapter: nullOr(hostRef(ANSWER_REF_VARIANTS)),
  }),
  "answer-applied": obj({
    schemaVersion,
    type: oneOf(["answer-applied"]),
    cardId: text,
    cardVersion: count,
    target: reviewSubject,
    at: iso,
  }),
  expired: obj({
    schemaVersion,
    type: oneOf(["expired"]),
    cardId: text,
    cardVersion: count,
    reason: oneOf(STALE_REASONS),
    at: iso,
  }),
};

const decisionEvent: Check = (v, p) => {
  const o = asObject(v, p);
  const c = typeof o.type === "string" && Object.hasOwn(DECISION_BY_TYPE, o.type) ? DECISION_BY_TYPE[o.type] : undefined;
  if (c === undefined) fail(at(p, "type"), `${Object.keys(DECISION_BY_TYPE).join(" | ")} 중 하나여야 함, 받은 값 ${show(o.type)}`);
  c(v, p);
};

const current = obj({
  repo,
  baseCommit: oid,
  headTree: oid,
  headCommits: list(oid),
  resultTree: oid,
  patchId: text,
  policyFingerprint: text,
  diffFingerprint: text,
  instructionsFingerprint: text,
});

const mergeGateInput = obj({
  schemaVersion,
  change,
  current,
  targetRef: text,
  expectedTargetOid: oid,
  requiredScopes: list(text),
  checks: list(checkReceipt),
  aiReviews: list(aiReview),
  humanReviews: list(humanReview),
  decisions: list(decisionEvent),
});

const mergeObservation = obj({
  schemaVersion,
  changeId: text,
  repo,
  targetRef: text,
  oldOid: oid,
  newOid: oid,
  mergedTree: oidOrUnknown,
  via: oneOf(["orbit-merge", "direct-git", "host", "unknown"]),
  provenance: oneOf(PROVENANCES),
  at: iso,
  adapter: nullOr(hostRef(CHANGE_REF_VARIANTS)),
});

// ── 공개 parse 함수: 입력 unknown → 성공하면 같은 값에 타입을 붙여 반환, 실패하면 ContractError ──

export function parseChange(v: unknown): Change {
  change(v, "");
  return v as Change;
}
export function parseCheckReceipt(v: unknown): CheckReceipt {
  checkReceipt(v, "");
  return v as CheckReceipt;
}
export function parseAiReview(v: unknown): AiReview {
  aiReview(v, "");
  return v as AiReview;
}
export function parseHumanReview(v: unknown): HumanReview {
  humanReview(v, "");
  return v as HumanReview;
}
export function parseDecisionEvent(v: unknown): DecisionEvent {
  decisionEvent(v, "");
  return v as DecisionEvent;
}
export function parseMergeGateInput(v: unknown): MergeGateInput {
  mergeGateInput(v, "");
  return v as MergeGateInput;
}
export function parseMergeObservation(v: unknown): MergeObservation {
  mergeObservation(v, "");
  return v as MergeObservation;
}
