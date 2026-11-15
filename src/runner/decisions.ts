// 결정 서랍 — 카드 발급·답 접수·적용·만료. <git 공통 폴더>/orbit/decisions/<카드 id>/v<N>.{view,issued,answer,applied,expired}.json
// 접수(answer-received)와 적용(answer-applied)은 별도 이벤트다. 이벤트 파일은 한 번 쓰면 덮어쓰지 않아(배타적 생성) 같은 카드 버전의
// 답은 웹·CLI 가 동시에 와도 한 건만 남는다. 모양은 계약 DecisionEvent 이고 읽을 때마다 계약 검사기로 확인한다.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import type { Current, DecisionEvent, DecisionTarget, StaleReason } from "../contract/types.ts";
import { parseDecisionEvent } from "../contract/validate.ts";
import { exclusiveWrite, isSafeName } from "./fsx.ts";
import type { Store } from "./store.ts";

export type IssuedEvent = Extract<DecisionEvent, { type: "card-issued" }>;
export type AnswerEvent = Extract<DecisionEvent, { type: "answer-received" }>;
export type AppliedEvent = Extract<DecisionEvent, { type: "answer-applied" }>;
export type ExpiredEvent = Extract<DecisionEvent, { type: "expired" }>;

/** 카드 선택지. 계약(judge)이 아는 답은 approve·reject 뿐이고 hold(보류)는 승인도 거절도 아니다. */
export const ANSWERS = ["approve", "reject", "hold"] as const;

export const cardIdOf = (changeId: string): string => `card-${createHash("sha256").update(changeId).digest("hex").slice(0, 12)}`;

/** 지금 값에서 카드·답이 가리킬 대상. */
export function targetOf(current: Current): DecisionTarget {
  return {
    repo: current.repo,
    baseCommit: current.baseCommit,
    headCommit: current.headCommits[current.headCommits.length - 1] as string,
    tree: current.headTree,
    patchId: current.patchId,
    policyFingerprint: current.policyFingerprint,
  };
}

/** 같은 내용의 대상인가. 커밋이 달라도(amend) tree·patch-id·정책·base 가 같으면 같은 대상이다(계약 결정 1). */
function sameContent(a: DecisionTarget, b: DecisionTarget): boolean {
  return sameRepo(a.repo, b.repo) && a.baseCommit === b.baseCommit && a.tree === b.tree && a.patchId === b.patchId && a.policyFingerprint === b.policyFingerprint;
}

export type StoredView = { hash: string; view: unknown };
export type CardVersion = { version: number; stored: StoredView | null; issued: IssuedEvent; answer: AnswerEvent | null; applied: AppliedEvent | null; expired: ExpiredEvent | null };
export type CardRecord = {
  cardId: string;
  versions: CardVersion[];
  latest: number;
  /** 서랍에 있는데 읽거나 검사하지 못한 파일(발급 이벤트 없는 답·적용·만료 포함). 하나라도 있으면 카드를 믿고 움직이지 않는다. */
  invalid: string[];
  /** 파일이 있었던 가장 큰 버전 번호(깨진 것 포함). */
  maxSeen: number;
  /** 화면 파일만 있고 발급 이벤트가 아직 없는 버전(발급하다 멈췄거나 다른 쪽이 발급 중). 최신 버전보다 큰 것만. */
  incomplete: { version: number; hash: string }[];
};

export type CardState = "OPEN" | "ANSWERED" | "APPLIED" | "EXPIRED" | "SUPERSEDED";
export const CARD_STATE_LABEL: Readonly<Record<CardState, string>> = {
  OPEN: "[열림]",
  ANSWERED: "[접수됨·적용 전]",
  APPLIED: "[적용됨]",
  EXPIRED: "[만료]",
  SUPERSEDED: "[대체됨]",
};

const FILE_RE = /^v(\d+)\.(view|issued|answer|applied|expired)\.json$/;
const EVENT_TYPE = { issued: "card-issued", answer: "answer-received", applied: "answer-applied", expired: "expired" } as const;
const fileOf = (store: Store, cardId: string, version: number, kind: "view" | "issued" | "answer" | "applied" | "expired"): string => join(store.decisions, cardId, `v${version}.${kind}.json`);
const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

function safeCardId(cardId: string): string {
  if (!isSafeName(cardId)) throw new Error(`카드 id 가 파일 이름으로 안전하지 않아요: ${cardId}`);
  return cardId;
}

export function listCardIds(store: Store): string[] {
  if (!existsSync(store.decisions)) return [];
  return readdirSync(store.decisions)
    .filter((n) => isSafeName(n) && existsSync(join(store.decisions, n)))
    .sort();
}

/** 카드 하나의 모든 버전·이벤트를 읽는다. 카드가 없으면 null. */
export function loadCard(store: Store, cardId: string): CardRecord | null {
  if (!isSafeName(cardId)) return null;
  const dir = join(store.decisions, cardId);
  if (!existsSync(dir)) return null;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    // 카드 이름 자리에 폴더가 아닌 것이 있다 — 이 카드만 손상으로 알리고 다른 카드는 계속 읽는다.
    return { cardId, versions: [], latest: 0, invalid: [`${cardId} (카드 폴더를 읽지 못했어요)`], maxSeen: 0, incomplete: [] };
  }
  type Slot = { stored?: StoredView; issued?: IssuedEvent; issuedSeen?: boolean; answer?: AnswerEvent; applied?: AppliedEvent; expired?: ExpiredEvent };
  const slots = new Map<number, Slot>();
  const invalid: string[] = [];
  let maxSeen = 0;
  for (const name of names) {
    const m = FILE_RE.exec(name);
    if (m === null) continue; // 쓰다 만 임시 파일(.tmp-*)·표식(.claim)은 무시한다.
    const version = Number(m[1]);
    const kind = m[2] as "view" | "issued" | "answer" | "applied" | "expired";
    maxSeen = Math.max(maxSeen, version);
    const slot = slots.get(version) ?? {};
    slots.set(version, slot);
    if (kind === "issued") slot.issuedSeen = true;
    try {
      const raw: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (kind === "view") {
        const o = raw as { hash?: unknown; view?: unknown };
        if (typeof o !== "object" || o === null || typeof o.hash !== "string" || !("view" in o)) throw new Error("화면 파일 모양이 틀렸어요");
        slot.stored = { hash: o.hash, view: o.view };
        continue;
      }
      const ev = parseDecisionEvent(raw);
      if (ev.type !== EVENT_TYPE[kind] || ev.cardId !== cardId || ev.cardVersion !== version) throw new Error("파일 이름과 이벤트 내용이 달라요");
      (slot as Record<string, unknown>)[kind] = ev;
    } catch {
      invalid.push(`${cardId}/${name}`);
    }
  }
  const versions: CardVersion[] = [];
  const pending: { version: number; hash: string }[] = [];
  for (const [version, s] of [...slots.entries()].sort((a, b) => a[0] - b[0])) {
    if (s.issued === undefined) {
      if (s.issuedSeen === true) continue; // 발급 이벤트 파일이 있는데 못 읽었다 — 이미 invalid 에 올랐다.
      // 발급 이벤트 파일이 아예 없다: 짝 없는 답·적용·만료는 숨기지 않고 손상으로 알린다. 화면만 있으면 발급하다 멈춘 버전이다.
      const orphans = (["answer", "applied", "expired"] as const).filter((k) => s[k] !== undefined);
      for (const k of orphans) invalid.push(`${cardId}/v${version}.${k}.json (발급 이벤트가 없어요)`);
      if (orphans.length === 0 && s.stored !== undefined) pending.push({ version, hash: s.stored.hash });
      continue;
    }
    versions.push({ version, stored: s.stored ?? null, issued: s.issued, answer: s.answer ?? null, applied: s.applied ?? null, expired: s.expired ?? null });
  }
  const latest = versions.length > 0 ? (versions[versions.length - 1] as CardVersion).version : 0;
  return { cardId, versions, latest, invalid, maxSeen, incomplete: pending.filter((p) => p.version > latest) };
}

export function cardStateOf(rec: CardRecord, version: number): CardState {
  const v = rec.versions.find((x) => x.version === version);
  if (v === undefined) return "EXPIRED";
  if (version < rec.latest) return "SUPERSEDED";
  if (v.expired !== null) return "EXPIRED";
  if (v.applied !== null) return "APPLIED";
  if (v.answer !== null) return "ANSWERED";
  return "OPEN";
}

/** 이력용: 모든 카드의 발급·접수·적용·만료 이벤트 전부. 읽지 못한 파일은 따로 알린다. **머지 게이트 입력으로 쓰지 않는다** — 그건 loadEffectiveDecisionEvents. */
export function loadDecisionEvents(store: Store): { events: DecisionEvent[]; invalid: string[] } {
  const events: DecisionEvent[] = [];
  const invalid: string[] = [];
  for (const id of listCardIds(store)) {
    const rec = loadCard(store, id);
    if (rec === null) continue;
    invalid.push(...rec.invalid);
    for (const v of rec.versions) {
      events.push(v.issued);
      if (v.answer !== null) events.push(v.answer);
      if (v.applied !== null) events.push(v.applied);
      if (v.expired !== null) events.push(v.expired);
    }
  }
  return { events, invalid };
}

// ── 발급 ──

export type IssueOptions = {
  cardId: string;
  target: DecisionTarget;
  question: string;
  options: readonly string[];
  /** 사람이 보게 될 화면과 그 해시. 해시가 같고 대상이 같으면 새 버전을 만들지 않는다. */
  viewHash: string;
  view: unknown;
  renew: boolean;
  now: Date;
};
export type IssueResult = { kind: "issued" | "same"; version: number } | { kind: "refused"; code: "CORRUPT" | "CONFLICT"; message: string };

const ISSUE_TRIES = 8;

/**
 * 카드 버전을 발급한다. 버전 번호는 화면 파일(view)을 배타적으로 만든 쪽이 차지하고, 발급 이벤트(issued)를 마지막에 배타적으로 쓴다.
 * 화면만 있고 발급 이벤트가 없는 버전(발급하다 멈췄거나 다른 쪽이 같은 순간 발급 중)은 같은 화면이면 이어서 끝내고, 다른 화면이면 건너뛴다.
 * 번호나 이벤트를 다른 쪽이 먼저 차지하면 다시 읽어 판단한다(제한 횟수).
 */
export function issueCard(store: Store, o: IssueOptions): IssueResult {
  const cardId = safeCardId(o.cardId);
  const writeIssued = (version: number): boolean => {
    const issued: IssuedEvent = { schemaVersion: 0, type: "card-issued", cardId, cardVersion: version, target: o.target, question: o.question, options: [...o.options], at: o.now.toISOString() };
    parseDecisionEvent(issued);
    return exclusiveWrite(fileOf(store, cardId, version, "issued"), jsonText(issued));
  };
  for (let attempt = 0; attempt < ISSUE_TRIES; attempt++) {
    const rec = loadCard(store, cardId);
    if (rec !== null && rec.invalid.length > 0) return { kind: "refused", code: "CORRUPT", message: `카드 파일이 깨져 있어 새로 발급하지 않아요: ${rec.invalid.join(", ")}` };
    const pending = rec?.incomplete[rec.incomplete.length - 1];
    if (rec !== null && pending !== undefined && pending.hash === o.viewHash) {
      if (writeIssued(pending.version)) return { kind: "issued", version: pending.version };
      continue; // 다른 쪽이 먼저 끝냈다 — 다시 읽고 판단한다.
    }
    const last = rec !== null && rec.versions.length > 0 ? (rec.versions[rec.versions.length - 1] as CardVersion) : undefined;
    if (last !== undefined && !o.renew && last.expired === null && last.stored?.hash === o.viewHash && sameContent(last.issued.target, o.target)) return { kind: "same", version: last.version };
    const next = Math.max(last?.version ?? 0, rec?.maxSeen ?? 0) + 1;
    if (!exclusiveWrite(fileOf(store, cardId, next, "view"), jsonText({ hash: o.viewHash, view: o.view } satisfies StoredView))) continue; // 그 번호를 다른 쪽이 먼저 차지했다.
    writeIssued(next); // 이미 있으면 다른 쪽이 우리 화면을 보고 이어서 끝낸 것 — 같은 내용이다.
    return { kind: "issued", version: next };
  }
  return { kind: "refused", code: "CONFLICT", message: "다른 발급과 계속 부딪혀 끝내지 못했어요. 잠시 뒤 다시 해 주세요" };
}

// ── 만료 ──

function writeExpired(store: Store, cardId: string, version: number, reason: StaleReason, now: Date): ExpiredEvent {
  const ev: ExpiredEvent = { schemaVersion: 0, type: "expired", cardId, cardVersion: version, reason, at: now.toISOString() };
  parseDecisionEvent(ev);
  exclusiveWrite(fileOf(store, cardId, version, "expired"), jsonText(ev)); // 이미 있으면 먼저 쓴 것이 남는다.
  return ev;
}

/** 카드 버전의 대상이 지금도 최신인지 계약 규칙(freshnessOf)으로 본다. 답이 달렸다고 가정한 가상의 접수 이벤트로 비교한다. */
function targetFreshness(v: CardVersion, latest: number, current: Current, by: AnswerEvent["by"] = { name: "-", identityVerified: "unknown" }) {
  const probe: AnswerEvent = { schemaVersion: 0, type: "answer-received", cardId: v.issued.cardId, cardVersion: v.version, target: v.issued.target, answer: "hold", by, channel: "cli", at: v.issued.at, adapter: null };
  return freshnessOf(probe, current, { latestCardVersion: latest });
}

/** 카드 버전의 대상이 지금도 최신인가(화면에 [최신]/[오래됨]을 보이려고). 이 함수는 아무것도 쓰지 않는다. */
export function freshnessOfVersion(rec: CardRecord, version: number, current: Current): { fresh: true } | { fresh: false; reason: StaleReason } {
  const v = rec.versions.find((x) => x.version === version);
  if (v === undefined) return { fresh: false, reason: "STALE_CARD" };
  return targetFreshness(v, rec.latest, current);
}

/** 열려 있거나 접수된 최신 카드 버전의 대상이 바뀌었으면 만료 이벤트를 남긴다. 만료 이유를 돌려주고, 멀쩡하면 null. */
export function expireIfStale(store: Store, cardId: string, current: Current, now: Date): StaleReason | null {
  const rec = loadCard(store, cardId);
  if (rec === null || rec.invalid.length > 0) return null;
  const v = rec.versions.find((x) => x.version === rec.latest);
  if (v === undefined) return null;
  if (v.expired !== null) return v.expired.reason;
  if (v.applied !== null) return null; // 적용이 끝난 결정은 그 시점의 기록이다 — 판정은 judgeMergeGate 가 지금 값으로 다시 한다.
  const f = targetFreshness(v, rec.latest, current);
  if (f.fresh) return null;
  return writeExpired(store, cardId, v.version, f.reason, now).reason;
}

// ── 접수 ──

export type ReceiveCode = "NO_CARD" | "NO_VERSION" | "CORRUPT" | "NOT_LATEST" | "EXPIRED" | "STALE" | "VIEW_CHANGED" | "BAD_ANSWER" | "ALREADY_ANSWERED";
export const VIEW_CHANGED_MESSAGE = "답하는 사람이 본 화면이 발급 때 화면과 달라요(그새 검사·AI 리뷰 같은 증거가 바뀜). 새 카드 버전을 발급받아 다시 보세요";
export type Refusal = { ok: false; code: ReceiveCode; message: string; reason?: StaleReason };

export type ReceiveOptions = {
  cardId: string;
  version: number;
  answer: string;
  by: AnswerEvent["by"];
  channel: AnswerEvent["channel"];
  current: Current;
  /** 답하는 사람이 본 화면의 해시. */
  seenViewHash: string;
  now: Date;
  /** 시험용: 확인을 마친 뒤 기록하기 직전에 불린다 — 그 사이에 끼어드는 일(새 버전 발급 등)을 흉내낸다. */
  beforeWrite?: () => void;
  /** 시험용: 하드 링크가 안 되는 파일시스템을 흉내낸다(exclusiveWrite 의 link). */
  link?: Parameters<typeof exclusiveWrite>[2];
};

const refuse = (code: ReceiveCode, message: string, reason?: StaleReason): Refusal => (reason === undefined ? { ok: false, code, message } : { ok: false, code, message, reason });

/**
 * 답을 접수한다 — 순서: 카드·버전 → 최신 버전 → 만료 → 대상 최신 → 본 화면 → 선택지 → 배타적 기록(한 건만).
 * 거절이면 아무 답도 쓰지 않는다(대상이 바뀐 경우의 만료 기록만 남는다).
 */
export function receiveAnswer(store: Store, o: ReceiveOptions): { ok: true; event: AnswerEvent } | Refusal {
  const rec = loadCard(store, safeCardId(o.cardId));
  if (rec === null) return refuse("NO_CARD", `카드가 없어요: ${o.cardId}`);
  if (rec.invalid.length > 0) return refuse("CORRUPT", `카드 파일이 깨져 있어 답을 받지 않아요: ${rec.invalid.join(", ")}`);
  const v = rec.versions.find((x) => x.version === o.version);
  if (v === undefined) return refuse("NO_VERSION", `그런 카드 버전이 없어요: ${o.cardId} v${o.version}`);
  if (v.version < rec.latest) return refuse("NOT_LATEST", `더 새 카드 버전(v${rec.latest})이 있어요. 옛 버전 v${v.version} 에는 답할 수 없어요`, "STALE_CARD");
  if (v.expired !== null) return refuse("EXPIRED", `이 카드 버전은 이미 만료됐어요(${v.expired.reason}). 새 버전을 발급받아 주세요`, v.expired.reason);
  const f = targetFreshness(v, rec.latest, o.current, o.by);
  if (!f.fresh) {
    writeExpired(store, rec.cardId, v.version, f.reason, o.now);
    return refuse("STALE", `카드를 발급한 뒤 변경이 바뀌었어요(${f.reason}). 새 버전을 발급받아 주세요`, f.reason);
  }
  if (v.stored === null || v.stored.hash !== o.seenViewHash) return refuse("VIEW_CHANGED", VIEW_CHANGED_MESSAGE);
  if (!v.issued.options.includes(o.answer)) return refuse("BAD_ANSWER", `선택지에 없는 답이에요: ${o.answer} (선택지: ${v.issued.options.join(", ")})`);
  if (v.answer !== null) return refuse("ALREADY_ANSWERED", "이 카드 버전은 이미 처리됐어요(답이 한 건 있어요). 마음을 바꾸려면 새 버전을 발급받아 주세요");
  const event: AnswerEvent = { schemaVersion: 0, type: "answer-received", cardId: rec.cardId, cardVersion: v.version, target: v.issued.target, answer: o.answer, by: o.by, channel: o.channel, at: o.now.toISOString(), adapter: null };
  parseDecisionEvent(event);
  o.beforeWrite?.();
  if (!exclusiveWrite(fileOf(store, rec.cardId, v.version, "answer"), jsonText(event), o.link)) {
    const seen = loadCard(store, rec.cardId)?.versions.find((x) => x.version === v.version)?.answer;
    return refuse("ALREADY_ANSWERED", seen === undefined || seen === null ? "이 카드 버전은 이미 처리 중이에요(접수하다 멈춘 표식 .claim 이 남았을 수 있어요)" : "이 카드 버전은 방금 다른 쪽에서 먼저 처리됐어요(이미 처리됨)");
  }
  // 확인과 기록 사이에 새 카드 버전이 나왔을 수 있다 — 기록은 대체된 버전의 이력으로 남고 게이트는 무시하지만, 호출자에게는 정직하게 알린다.
  const after = loadCard(store, rec.cardId);
  if (after !== null && after.latest > v.version) {
    return refuse("NOT_LATEST", `접수하는 사이 더 새 카드 버전(v${after.latest})이 발급됐어요. 이 답은 대체된 v${v.version} 의 기록으로만 남고 효력이 없어요. 새 버전에서 다시 정해 주세요`, "STALE_CARD");
  }
  return { ok: true, event };
}

// ── 적용 ──

export type ApplyCode = "NO_CARD" | "NO_VERSION" | "CORRUPT" | "NOT_LATEST" | "EXPIRED" | "STALE" | "NO_ANSWER" | "IN_PROGRESS";
export type ApplyRefusal = { ok: false; code: ApplyCode; message: string; reason?: StaleReason };

/** 접수된 답을 다시 최신성 조회한 뒤 적용한다. 같은 답의 적용을 또 해도 한 건이다(already). */
export type ApplyOptions = { cardId: string; version: number; current: Current; now: Date; /** 시험용(ReceiveOptions 와 같다). */ beforeWrite?: () => void; link?: Parameters<typeof exclusiveWrite>[2] };

export function applyAnswer(store: Store, o: ApplyOptions): { ok: true; event: AppliedEvent; already: boolean } | ApplyRefusal {
  const rec = loadCard(store, safeCardId(o.cardId));
  const no = (code: ApplyCode, message: string, reason?: StaleReason): ApplyRefusal => (reason === undefined ? { ok: false, code, message } : { ok: false, code, message, reason });
  if (rec === null) return no("NO_CARD", `카드가 없어요: ${o.cardId}`);
  if (rec.invalid.length > 0) return no("CORRUPT", `카드 파일이 깨져 있어 적용하지 않아요: ${rec.invalid.join(", ")}`);
  const v = rec.versions.find((x) => x.version === o.version);
  if (v === undefined) return no("NO_VERSION", `그런 카드 버전이 없어요: ${o.cardId} v${o.version}`);
  if (v.version < rec.latest) return no("NOT_LATEST", `더 새 카드 버전(v${rec.latest})이 있어요. 옛 버전은 적용할 수 없어요`, "STALE_CARD");
  if (v.answer === null) return no("NO_ANSWER", "접수된 답이 없어요. 먼저 답해 주세요");
  const f = freshnessOf(v.answer, o.current, { latestCardVersion: rec.latest });
  if (v.applied !== null) {
    // 이미 적용한 답도 지금 대상이 그대로일 때만 "적용돼 있다"고 말한다. 적용 기록은 그 시점의 이력으로 남긴다(판정은 게이트가 지금 값으로 다시 한다).
    if (!f.fresh) return no("STALE", `적용은 했지만 그 뒤 변경이 바뀌어 지금은 효력이 없어요(${f.reason}). 새 카드 버전에서 다시 정해 주세요`, f.reason);
    return { ok: true, event: v.applied, already: true };
  }
  if (v.expired !== null) return no("EXPIRED", `이미 만료된 카드예요(${v.expired.reason})`, v.expired.reason);
  if (!f.fresh) {
    writeExpired(store, rec.cardId, v.version, f.reason, o.now);
    return no("STALE", `접수한 뒤 변경이 바뀌어 적용하지 않아요(${f.reason})`, f.reason);
  }
  const event: AppliedEvent = { schemaVersion: 0, type: "answer-applied", cardId: rec.cardId, cardVersion: v.version, target: v.answer.target, at: o.now.toISOString() };
  parseDecisionEvent(event);
  o.beforeWrite?.();
  const wrote = exclusiveWrite(fileOf(store, rec.cardId, v.version, "applied"), jsonText(event), o.link);
  // 쓰기에서 졌으면 다른 쪽이 쓴 적용 이벤트를 따른다. 읽히지 않으면(적용하다 멈춘 표식만 남음) 적용된 것이 아니다.
  const stored = wrote ? event : (loadCard(store, rec.cardId)?.versions.find((x) => x.version === v.version)?.applied ?? null);
  if (stored === null) return no("IN_PROGRESS", "이 카드 버전은 다른 쪽이 적용하는 중이거나 적용하다 멈췄어요(.claim 표식이 남았을 수 있어요) — 잠시 뒤 다시 하고, 계속이면 표식 파일을 지우세요");
  // 쓴 뒤 새 카드 버전이 나왔는지 다시 본다(쓰기에 이겼든 졌든) — 기록은 대체된 버전의 이력으로 남고 게이트는 무시하지만 호출자에게는 정직하게 알린다.
  const after = loadCard(store, rec.cardId);
  if (after !== null && after.latest > v.version) {
    return no("NOT_LATEST", `적용하는 사이 더 새 카드 버전(v${after.latest})이 발급됐어요. 이 적용은 대체된 v${v.version} 의 기록으로만 남고 효력이 없어요`, "STALE_CARD");
  }
  return { ok: true, event: stored, already: !wrote };
}

/**
 * 머지 게이트에 넣을 결정 이벤트 — 적용된 답만 승인 후보가 된다. 접수만 되고 적용되지 않은 답은 뺀다(적용 전에는 효력이 없다).
 * 발급·적용·만료 이벤트는 그대로 둔다. 계약의 judgeMergeGate 는 접수된 답을 승인으로 읽으므로, 적용 규칙은 입력을 거르는 이쪽에서 지킨다.
 * 손상된 파일이 하나라도 있는 카드는 **통째로 뺀다**(fail-closed) — 읽지 못한 새 버전이 옛 승인을 무효로 한 것일 수 있어서, 옛 승인만 남겨 PASS 가 되게 하지 않는다.
 * 뺀 카드의 읽지 못한 파일은 invalid 로 알린다(호출자가 사람에게 보여야 한다).
 */
export function loadEffectiveDecisionEvents(store: Store): { events: DecisionEvent[]; invalid: string[] } {
  const events: DecisionEvent[] = [];
  const invalid: string[] = [];
  for (const id of listCardIds(store)) {
    const rec = loadCard(store, id);
    if (rec === null) continue;
    if (rec.invalid.length > 0) {
      invalid.push(...rec.invalid);
      continue;
    }
    for (const v of rec.versions) {
      events.push(v.issued);
      if (v.answer !== null && v.applied !== null) events.push(v.answer);
      if (v.applied !== null) events.push(v.applied);
      if (v.expired !== null) events.push(v.expired);
    }
  }
  return { events, invalid };
}
