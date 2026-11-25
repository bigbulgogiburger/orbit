// orbit card - 결정 카드 발급·보기·목록·답·적용. 접수(answer)와 적용(apply)은 따로다.
// 종료 코드: 0 끝남 · 1 규칙상 못 함(오래됨·이미 처리됨·화면 바뀜…) · 2 시작 못 함(승인 안 된 저장소·정책 없음·카드 없음) · 64 사용법.
import { resolve } from "node:path";
import { type Assessment, type CardProgress, assessCard, prepareCardAssessment, renderCard } from "../runner/card.ts";
import { contextApproved, readContext } from "../runner/context.ts";
import {
  ANSWERS,
  CARD_STATE_LABEL,
  VIEW_CHANGED_MESSAGE,
  type CardRecord,
  applyAnswer,
  cardStateOf,
  expireIfStale,
  freshnessOfVersion,
  issueCard,
  listCardIds,
  loadCard,
  receiveAnswer,
} from "../runner/decisions.ts";
import { tryGit } from "../runner/git.ts";
import { EXIT, type Io, UsageError, humanAtTerminal, oneLine, parseArgs, repoRefusalText, short, str } from "./common.ts";

const SUBS = ["issue", "show", "list", "answer", "apply"] as const;

export async function cardMain(sub: string | undefined, rest: readonly string[], io: Io, home: string, now: () => Date): Promise<number> {
  if (sub === undefined || !(SUBS as readonly string[]).includes(sub)) throw new UsageError(`모르는 명령: card ${sub ?? ""}`.trim());
  const common = ["repo", "base", "head", "agent"];
  const spec =
    sub === "issue"
      ? { values: common, bools: ["renew", "json"], maxPos: 0 }
      : sub === "answer"
        ? { values: [...common, "card", "version", "by"], bools: ["unverified", "json"], maxPos: 1 }
        : sub === "list"
          ? { values: common, bools: ["json"], maxPos: 0 }
          : { values: [...common, "card", "version"], bools: ["json"], maxPos: 0 };
  const p = parseArgs(rest, spec);
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const refuse = (message: string, code: number = EXIT.refused): number => {
    io.err(`${repoRefusalText(message, resolve(io.cwd, str(p.flags.repo) ?? "."))}\n`);
    return code;
  };

  let answerName = "";
  if (sub === "answer") {
    answerName = p.pos[0] ?? "";
    if (!(ANSWERS as readonly string[]).includes(answerName)) throw new UsageError(`답은 ${ANSWERS.join(" · ")} 중 하나여야 한다: ${answerName === "" ? "(없음)" : answerName}`);
  }
  const versionFlag = str(p.flags.version);
  if (versionFlag !== undefined && !/^[1-9][0-9]{0,8}$/.test(versionFlag)) throw new UsageError(`--version 은 1 이상의 정수여야 한다: ${versionFlag}`);

  // 답은 터미널에서 사람이 직접 칠 때만 신원 확인됨으로 접수한다. 파이프·에이전트가 돌린 명령은 접수하지 않는다(--unverified 로만 신원 미확인 접수).
  const verified = humanAtTerminal(io);
  if (sub === "answer" && !verified && p.flags.unverified !== true) {
    return refuse("거절됨(NOT_INTERACTIVE): 답은 사람이 터미널에서 직접 해야 해요. 파이프나 에이전트가 돌린 명령은 받지 않아요. 도구나 시험용이면 --unverified 를 주세요. 신원을 확인하지 않은 답은 머지 게이트가 보류해요");
  }

  const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
  const read = (await readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head), includeDiff: true }));
  if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
  const ctx = read.ctx;

  /** 카드 파일이 손상돼 있으면 믿고 보이거나 움직이지 않고 알린다(fail-closed, 종료 2). */
  const corrupt = (cardId: string, invalid: readonly string[]): number => {
    if (json) io.out(`${JSON.stringify({ outcome: "refused", code: "CORRUPT", cardId, invalid }, null, 2)}\n`);
    else io.err([`거절됨(CORRUPT): 카드 ${cardId} [손상] - 읽지 못한 파일이 있어 믿고 쓰지 않는다`, ...invalid.map((f) => `  - ${oneLine(f)}`)].join("\n") + "\n");
    return EXIT.refused;
  };

  if (sub === "list") {
    const rows = listCardIds(ctx.store).flatMap((id) => {
      const rec = loadCard(ctx.store, id);
      if (rec === null) return [];
      const state = rec.latest === 0 ? null : cardStateOf(rec, rec.latest);
      const v = rec.versions.find((x) => x.version === rec.latest);
      return [{ cardId: id, version: rec.latest, state, answer: v?.answer?.answer ?? null, applied: v?.applied !== null && v?.applied !== undefined, expiredReason: v?.expired?.reason ?? null, corrupt: rec.invalid.length > 0, invalid: rec.invalid, incomplete: rec.incomplete.map((x) => x.version) }];
    });
    const label = (r: (typeof rows)[number]): string => (r.corrupt ? "[손상]" : r.state === null ? "[발급 전]" : CARD_STATE_LABEL[r.state]);
    show({ cards: rows }, rows.length === 0 ? "카드가 없다" : rows.map((r) => `${r.cardId}  v${r.version}  ${label(r)}${r.answer !== null ? `  접수 ${r.answer}` : ""}${r.applied ? "  적용됨" : ""}${r.expiredReason !== null ? `  만료 ${r.expiredReason}` : ""}${r.corrupt ? `  읽지 못한 파일 ${r.invalid.length}건` : ""}${r.incomplete.length > 0 ? `  발급 미완 v${r.incomplete.join(",v")}` : ""}`).join("\n"));
    const broken = rows.filter((r) => r.corrupt);
    if (broken.length > 0) {
      io.err(`알림: 손상된 카드 ${broken.length}개가 있다 - ${broken.flatMap((r) => r.invalid).slice(0, 5).map(oneLine).join(", ")}\n`);
      return EXIT.refused;
    }
    return EXIT.ok;
  }

  const assessed = (await assessCard(ctx, home, str(p.flags.agent)));
  if (!assessed.ok) return refuse(`거절됨(${assessed.code}): ${assessed.message}`);
  const { view, hash, current, target } = assessed;
  const cardId = str(p.flags.card) ?? assessed.cardId;

  /** 마지막 await 뒤의 동기 구간에서 증거를 다시 읽고 바로 접수·적용한다. */
  const reread = async (): Promise<(() => Assessment | null) | null> => {
    const again = (await readContext({ repoDir, home, base: str(p.flags.base), head: str(p.flags.head), includeDiff: true }));
    if (!again.ok) return null;
    const assess = await prepareCardAssessment(again.ctx, home, str(p.flags.agent));
    return () => contextApproved(again.ctx, home) ? assess() : null;
  };

  const viewChanged = (): number => {
    show({ outcome: "refused", code: "VIEW_CHANGED", reason: null, message: VIEW_CHANGED_MESSAGE, seenViewHash: hash }, `거절됨(VIEW_CHANGED): ${VIEW_CHANGED_MESSAGE}`);
    return EXIT.notPass;
  };

  const progressOf = (rec: CardRecord, version: number): CardProgress => {
    const v = rec.versions.find((x) => x.version === version);
    return { version, state: cardStateOf(rec, version), fresh: freshnessOfVersion(rec, version, current), answer: v?.answer ?? null, applied: v?.applied ?? null, expiredReason: v?.expired?.reason ?? null };
  };

  if (sub === "issue") {
    if (!contextApproved(ctx, home)) return refuse("거절됨(NOT_APPROVED): 저장소 승인이 철회됐다");
    const r = issueCard(ctx.store, { cardId, target, question: view.question, options: view.options.map((o) => o.answer), viewHash: hash, view, renew: p.flags.renew === true, now: now() });
    if (r.kind === "refused") return refuse(`거절됨(${r.code}): ${r.message}`);
    const rec = loadCard(ctx.store, cardId);
    show(
      { outcome: r.kind, cardId, version: r.version, viewHash: hash, recommend: view.recommend, gaps: view.gaps },
      [`${r.kind === "issued" ? "카드를 발급했다" : "같은 화면의 카드가 이미 있다"}: ${cardId} v${r.version}`, ...(rec === null ? [] : [renderCard(view, progressOf(rec, r.version))]), `다음: 터미널에서 orbit card answer <approve|reject|hold> 를 직접 쳐 주세요`].join("\n"),
    );
    return EXIT.ok;
  }

  // show·answer·apply 는 먼저 대상이 바뀌었는지 보고 만료를 기록한다.
  expireIfStale(ctx.store, cardId, current, now());
  const rec = loadCard(ctx.store, cardId);
  if (rec !== null && rec.invalid.length > 0) return corrupt(cardId, rec.invalid);
  const pendingNote = rec !== null && rec.incomplete.length > 0 ? `알림: 발급이 끝나지 않은 버전 v${rec.incomplete.map((x) => x.version).join(",v")} 가 있다 - orbit card issue 로 마저 끝내세요` : null;

  if (sub === "show") {
    if (rec === null || rec.versions.length === 0) {
      show({ cardId, issued: false, view, viewHash: hash, incomplete: rec?.incomplete.map((x) => x.version) ?? [] }, [`카드가 아직 발급되지 않았어요. 아래는 지금 증거로 만든 미리보기예요. 발급하려면 orbit card issue 를 쳐 주세요`, renderCard(view, { version: 0, state: "OPEN", fresh: { fresh: true }, answer: null, applied: null, expiredReason: null }), ...(pendingNote === null ? [] : [pendingNote])].join("\n"));
      return EXIT.ok;
    }
    const version = versionFlag === undefined ? rec.latest : Number(versionFlag);
    if (!rec.versions.some((x) => x.version === version)) return refuse(`거절됨(NO_VERSION): 그런 카드 버전이 없다: ${cardId} v${version}`);
    const stored = rec.versions.find((x) => x.version === version)?.stored;
    const changed = stored !== null && stored !== undefined && stored.hash !== hash;
    show(
      { cardId, version, state: cardStateOf(rec, version), view, viewHash: hash, issuedViewHash: stored?.hash ?? null, viewChangedSinceIssue: changed, invalid: rec.invalid, incomplete: rec.incomplete.map((x) => x.version) },
      [renderCard(view, progressOf(rec, version)), ...(changed ? ["알림: 발급 때 화면과 지금 증거가 달라서 이 버전에는 답할 수 없어요. orbit card issue 로 새 버전을 받으세요"] : []), ...(pendingNote === null ? [] : [pendingNote])].join("\n"),
    );
    return EXIT.ok;
  }

  if (rec === null || rec.versions.length === 0) return refuse(`거절됨(NO_CARD): 카드가 없다: ${cardId} - 먼저 orbit card issue`);
  const version = versionFlag === undefined ? rec.latest : Number(versionFlag);

  if (sub === "answer") {
    // 사람이 답하기 전에 같은 화면을 본다 - 이 화면의 해시를 "본 화면"으로 접수 조건에 쓴다.
    if (!json) io.out(`${renderCard(view, progressOf(rec, version))}\n`);
    let name = str(p.flags.by);
    if (name === undefined) {
      const g = tryGit(ctx.top, ["config", "user.name"]);
      name = g.status === 0 ? g.stdout.trim() : "";
    }
    if (name === undefined || name === "") name = io.env.USERNAME ?? io.env.USER ?? "";
    if (name === "") throw new UsageError("답한 사람의 이름을 알 수 없다 - --by 로 알려 주세요");
    name = name.trim();
    if (!/^[^\u0000-\u001f\u007f-\u009f]{1,100}$/.test(name)) throw new UsageError("답한 사람의 이름은 제어 문자 없는 1~100자여야 한다 - --by 로 알려 주세요");
    const identityVerified = verified && p.flags.unverified !== true;
    // 화면을 보여 주는 사이 변경·정책이 바뀌었을 수 있다 - 접수 직전에 다시 읽은 값으로 최신성을 본다. 못 읽으면 접수하지 않는다.
    const assess = await reread();
    const latest = assess?.() ?? null;
    if (latest === null || !latest.ok) return refuse("거절됨(NOT_READABLE): 접수하기 직전에 변경을 다시 읽지 못했다 - 저장소·정책 상태를 확인하세요");
    if (freshnessOfVersion(rec, version, latest.current).fresh && latest.hash !== hash) return viewChanged(); // GUARD:orb79-r1-cli-view
    const r = receiveAnswer(ctx.store, { cardId, version, answer: answerName, by: { name, identityVerified }, channel: "cli", current: latest.current, seenViewHash: hash, now: now() });
    if (!r.ok) {
      show({ outcome: "refused", code: r.code, reason: r.reason ?? null, message: r.message, seenViewHash: hash }, `거절됨(${r.code}): ${r.message}`);
      return r.code === "NO_CARD" || r.code === "NO_VERSION" || r.code === "CORRUPT" ? EXIT.refused : EXIT.notPass;
    }
    const note = "이것은 접수일 뿐이에요. 적용할 때 최신인지 다시 확인한 뒤에 효력이 생겨요: orbit card apply";
    show(
      { outcome: "received", cardId, version, answer: r.event.answer, by: r.event.by, at: r.event.at, seenViewHash: hash, view, note },
      [`접수했다: ${r.event.answer} (${name}, 신원 ${identityVerified ? "확인됨" : "확인 안 됨"})`, ...(identityVerified ? [] : ["신원을 확인하지 않은 답이라 머지 게이트가 보류해요"]), note].join("\n"),
    );
    return EXIT.ok;
  }

  // apply - 적용 직전에도 대상을 다시 읽는다.
  const assess = await reread();
  const latest = assess?.() ?? null;
  if (latest === null || !latest.ok) return refuse("거절됨(NOT_READABLE): 적용하기 직전에 변경을 다시 읽지 못했다 - 저장소·정책 상태를 확인하세요");
  if (freshnessOfVersion(rec, version, latest.current).fresh && latest.hash !== hash) return viewChanged(); // GUARD:orb79-r1-cli-apply
  const r = applyAnswer(ctx.store, { cardId, version, current: latest.current, now: now() });
  if (!r.ok) {
    show({ outcome: "refused", code: r.code, reason: r.reason ?? null, message: r.message }, `거절됨(${r.code}): ${r.message}`);
    return r.code === "NO_CARD" || r.code === "NO_VERSION" || r.code === "CORRUPT" ? EXIT.refused : EXIT.notPass;
  }
  show({ outcome: r.already ? "already-applied" : "applied", cardId, version, at: r.event.at }, `${r.already ? "이미 적용돼 있다" : "적용했다"}: ${cardId} v${version} (${short(r.event.target.tree)})`);
  return EXIT.ok;
}
