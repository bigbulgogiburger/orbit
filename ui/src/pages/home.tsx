// 홈: 머리글과 거르기 → 지금 일하는 중 → 결정과 막힘 → 세팅 → 에이전트 소식. 프로젝트는 곁칸에 둔다.
// 결정 자체는 카드를 끝까지 본 화면에서만 한다(본 화면 해시) - 줄은 그 화면으로 데려갈 뿐, 홈에서 바로 답하는 버튼은 없다.
// 읽는 중·못 읽음을 0·"없어요"로 그리지 않는다(숫자는 자리 표시·"-", 목록은 ListSkeleton·ErrorState).
import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useQueryState } from "@/hooks/use-route";
import { Bell, CheckCheck, FolderGit2, GitMerge, Rocket, Server, Sparkles, Stamp, Stethoscope, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActionButton, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, ListSkeleton, Notice, PageHeader, Section, StateBadge, Tone, When, Why, WRAP_TABS } from "@/components/common";
import { HOME_QUIET, homeQueueHeading, homeQuiet, homeWaitingCount, monitoringRows, unknownWorkOrigin } from "@/lib/empty";
import { FirstSetup, HomeAgentEmpty, OperatingSetup, SetupDone } from "@/components/first-setup";
import { LiveBand } from "@/components/live-band";
import { Mascot } from "@/components/mascot";
import { WaitChip } from "@/components/work-wait";
import { useActivity } from "@/hooks/use-activity";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir, type Directory } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { post } from "@/lib/api";
import { localizeTimes } from "@/lib/format";
import { setupDone, showFirstSetup } from "@/lib/setup";
import { agentIdOfHref, inAppHref, parseHash, safeDecode, withQuery } from "@/lib/route";
import { ATTENTION, noticeText, recommendLine, SEVERITY, SHARED_STATUS, STATE, type StateMeta, type ToneName } from "@/lib/labels";
import { collapseWorkTitle } from "@/lib/work-title";
import { cardTitleView, startCardTitleText } from "@/lib/card-text";
import { staleTextKnown } from "@/lib/decision";
import { CHECK_WHEN_CLASS, appendRunReason, candidateText, checkWhen, codeIn, hideCodes, isCode, runBadge, runCostText, runKindLabel, runLine, runNewsTitle, statusOnlyText, storedReasonText } from "@/lib/run-text";
import { holdText } from "@/pages/org";
import { type EstopCtx, josa, liftSteps, nextSteps, titledByWhy, type NextStep } from "@/lib/plain";
import { feedMotion, repeatsAuthor } from "@/lib/feed-motion";
import { NOTE_PAGE, canLoadMoreNotes, notesQuery } from "@/lib/note-page";
import { bumpChange, failToast, openCreate, sessionChangeStore, toast, useStore } from "@/lib/store";
import { IDENTITY_CHECK } from "@/lib/session-change";
import type { Agent, Approval, AttentionItem, Notification, Run } from "@/lib/types";

type Author = { kind: "agent"; agent: Agent } | { kind: "person"; id: string; name: string } | { kind: "system" };
type FeedItem = {
  key: string;
  group: "attention" | "news";
  filter: "decide" | "alert" | "run" | "notice";
  label: string;
  /** 표지 기호(ORB-314) - 색만으로 뜻을 나르지 않는다. */
  sym?: string;
  tone: ToneName;
  at: string | null;
  author: Author;
  projectId: string | null;
  title: string;
  body: string;
  href: string | null;
  unread?: boolean;
  notificationId?: string;
  /** 나를 기다리는 것 줄의 종류 - 요약 칩이 탭과 같은 피드에서 센다(ORB-317 Z-12). */
  attKind?: AttentionItem["kind"];
  decisionKind?: "merge" | "deploy" | "server" | "skill" | "approval";
  run?: Run;
  runState?: string;
  detail?: string;
  /** 막힘 사유 코드(작은 표지)와 그 사유를 풀러 가는 길(ORB-291) - 본문에는 코드를 두지 않는다. */
  code?: string | null;
  steps?: NextStep[];
};

/** 사유 코드의 다음 길 - 이미 큰 버튼(href)으로 가는 곳은 빼고. */
const stepsOf = (code: string | null, projectId: string | null, href: string | null, estop?: EstopCtx): NextStep[] => liftSteps(nextSteps(code, projectId), estop).filter((x) => x.href !== href);

const DAY = 24 * 3600 * 1000;

function authorFor(dir: Directory, projectId: string | null, href: string | null, by?: string): Author {
  // 카드를 낸 이를 서버가 알려 주면 그대로 - 사람이 받은 배포 카드를 리드가 낸 것처럼 보이지 않게(ORB-326 덧붙임 1)
  const who = by ? dir.actor(by) : null; // GUARD:orb326-feed-by
  if (who?.kind === "person" && who.id) return { kind: "person", id: who.id, name: who.name };
  if (who?.kind === "system") return { kind: "system" }; // Orbit 이 낸 카드(두뇌 권한 요청 등)를 리드가 낸 것처럼 보이지 않게(Codex 델타)
  if (who?.kind === "agent" && who.id) {
    const ag = dir.agentOf(who.id);
    if (ag) return { kind: "agent", agent: ag };
  }
  const agentId = agentIdOfHref(href);
  const byHref = agentId !== null ? dir.agentOf(agentId) : undefined;
  if (byHref) return { kind: "agent", agent: byHref };
  const lead = dir.leadOf(projectId);
  return lead ? { kind: "agent", agent: lead } : { kind: "system" };
}

/** 경보 카드 제목 - run 경보는 'run delegate' 대신 종류 이름(맡기기·배포·관측 읽기…). */
function attentionTitle(i: AttentionItem): string {
  if (!i.run) return startCardTitleText(i.title, i.titleIssue); // 승인 카드 제목은 목록 · 상세와 같은 글로(ORB-436) · 시작 카드는 서버가 실은 이슈 구간만 접는다(ORB-519)
  return `${runKindLabel(i.run)} 실행${i.run.brain ? ` · ${i.run.brain}` : ""}`;
}

function attentionHoldCodes(i: AttentionItem): string[] | null {
  const prefix = "멈춤: ";
  return i.kind === "blocked" && i.notificationId === undefined && i.why.startsWith(prefix) && parseHash(i.href).name === "agent"
    ? i.why.slice(prefix.length).split(", ")
    : null;
}

/** 경보 카드 본문 - 결과 코드(rejected·unreadable)·낡음 코드(STALE_UNKNOWN)를 본문에 두지 않는다(ORB-255 Z-24). */
function attentionBody(i: AttentionItem, line = i.run ? runLine(i.run) : undefined): string {
  // 예산 미설정 경보(#/budget)는 서버 글이 이미 이유 + 할 일이다
  if (i.run && line && i.href !== "#/budget") {
    // 줄 글이 상태 한마디뿐이면 앞머리를 붙이지 않는다 - 「실패: 실패했어요」(#436)
    return appendRunReason(statusOnlyText(line.text) ? line.text : `${i.run.status === "failed" ? "실패" : "보류"}: ${line.text}`, line.reason);
  }
  if (i.code !== undefined) {
    const t = staleTextKnown(i.code);
    return t === null ? hideCodes(i.why) : `${t} - 옛 카드가 만료돼 새 카드가 필요해요`;
  }
  const holds = attentionHoldCodes(i);
  if (holds !== null) return [...new Set(holds.map(holdText))].join(". ");
  return hideCodes(i.why);
}

/** 피드의 '나를 기다리는 것' 줄을 종류별로 - 요약 칩과 탭이 같은 수를 보인다. */
export function feedCounts(feed: readonly Pick<FeedItem, "attKind">[]): Record<AttentionItem["kind"], number> {
  const c: Record<AttentionItem["kind"], number> = { decide: 0, apply: 0, gap: 0, blocked: 0, alert: 0 };
  for (const x of feed) if (x.attKind !== undefined) c[x.attKind] += 1;
  return c;
}

type MonitoringDirectory = Pick<Directory, "monitoringWork" | "monitoringError">;
const workHref = (id: string): string => `#/work/${encodeURIComponent(id)}`;

function monitoringGroupRows(dir: MonitoringDirectory, waiting: readonly AttentionItem[]) {
  const unknown = new Set(waiting.filter(unknownWorkOrigin).map((item) => item.href));
  const loaded = dir.monitoringError ? undefined : dir.monitoringWork?.filter((w) => !unknown.has(workHref(w.id)));
  const m = loaded === undefined ? null : monitoringRows(loaded);
  const loadedHrefs = new Set((loaded ?? []).map((w) => workHref(w.id)));
  const missing = waiting.filter((item) => item.workOrigin === "monitoring" && !loadedHrefs.has(item.href));
  return { m, missing };
}

/** 피드가 빼는 줄의 기준. 화면에서 같은 모니터링 이슈나 같은 알림을 다시 보이지 않는다. */
function feedSkips(dir: MonitoringDirectory, items: readonly AttentionItem[], notes: readonly Pick<Notification, "id">[]) {
  const { m, missing } = monitoringGroupRows(dir, items);
  const monitoringHrefs = new Set([...(m?.rows ?? []).map((w) => workHref(w.id)), ...missing.map((i) => i.href)]);
  // 읽지 않은 경고 알림은 /api/attention 에도 들어온다 - 알림 칸에서 한 번만 보이게 겹친 줄은 뺀다(같은 알림 id 로 - 빈 본문의 이유 줄은 서버가 쉬운 말로 채워 글자로는 못 가른다, ORB-324).
  const noteIds = new Set(notes.map((n) => n.id));
  return { monitoringHrefs, noteIds };
}

/**
 * 피드에서 뺀 '나를 기다리는 것' 줄 수(리뷰 H-2·H-3) - 서버가 볼 일이라고 한 줄이 다른 칸에 있으니 '없어요'라고 하지 않는다.
 * buildFeed 와 같은 기준·같은 차례(모니터링 먼저). 숫자 칩은 그대로 피드에서 센다(ORB-317).
 */
export function hiddenAttention(dir: Pick<Directory, "attention"> & MonitoringDirectory, notes: readonly Pick<Notification, "id">[]): { monitoring: number; notes: number } {
  const items = dir.attention?.items ?? [];
  const { monitoringHrefs, noteIds } = feedSkips(dir, items, notes);
  const h = { monitoring: 0, notes: 0 };
  for (const i of items) {
    if (i.workOrigin === "monitoring" || monitoringHrefs.has(i.href)) h.monitoring += 1;
    else if (i.notificationId !== undefined && noteIds.has(i.notificationId)) h.notes += 1;
  }
  return h;
}

/** 뺀 줄이 어디에 있는지 한 줄 - 없으면 null. 에이전트 소식이 지금 안 보이는 거르기면 '아래'라고 하지 않는다. */
export function hiddenWhere(h: { monitoring: number; notes: number }, newsShown: boolean): string | null {
  const parts: string[] = [];
  if (h.notes > 0) parts.push(newsShown ? `알림 ${h.notes}건은 아래 에이전트 소식에` : `알림 ${h.notes}건은 에이전트 소식의 알림 칸에`);
  if (h.monitoring > 0) parts.push("모니터링 이슈는 아래 '모니터링이 만든 이슈'에");
  return parts.length === 0 ? null : `${parts.join(", ")} 있어요.`;
}

function attentionFeedItem(i: AttentionItem, idx: number, dir: Directory, estop?: EstopCtx): FeedItem {
  const meta = ATTENTION[i.kind]!;
  const href = inAppHref(i.href);
  // 실행 보류의 사유 코드는 표지와 다음 길에 쓴다(ORB-291).
  const line = i.run ? runLine(i.run, estop?.now) : undefined;
  const code = i.run ? (line?.reasonCode ?? codeIn(i.run.outcome) ?? codeIn(i.run.error)) : (attentionHoldCodes(i)?.find(isCode) ?? codeIn(i.why));
  const decision = i.kind === "decide" || i.kind === "apply";
  const route = decision && href ? parseHash(href) : null;
  const kind = route?.name === "approval" ? i.cardKind : null;
  const title = attentionTitle(i);
  const body = recommendLine(attentionBody(i, line));
  return {
    key: `att-${idx}-${i.href}`,
    group: "attention",
    filter: decision ? "decide" : "alert",
    attKind: i.kind,
    label: meta.label,
    sym: meta.sym,
    tone: meta.tone,
    at: i.at,
    author: authorFor(dir, i.projectId, href, i.by ?? (i.agentId ? `agent:${i.agentId}` : undefined)),
    projectId: i.projectId,
    ...(decision ? { title, body } : titledByWhy(title, body, dir.projectOf(i.projectId)?.name)),
    decisionKind: !decision ? undefined : route?.name === "repo" ? "merge" : kind === "deploy" ? "deploy"
      : kind === "observe-action" ? "server" : kind === "skill-activate" ? "skill" : "approval",
    href,
    notificationId: i.notificationId,
    detail: line?.detail,
    code,
    steps: withObserveStep(stepsOf(code, i.projectId, href, estop), i.run, href),
  };
}

/**
 * 서버를 읽지 못한 모니터링 실행(읽기 · 연결 확인) - 풀러 가는 곳은 모니터링의 서버 목록이다(#436: 「에이전트 보기」뿐이었다).
 * 그 목록이 서버마다 이유와 「이어서 붙이기」 등 다음 행동을 보인다. ?source= 는 명령 템플릿 화면이라 쓰지 않는다.
 */
function withObserveStep(steps: NextStep[], run: AttentionItem["run"], href: string | null): NextStep[] {
  if (run?.refs.observe !== true || typeof run.refs.sourceId !== "string" || (run.status !== "failed" && run.status !== "held")) return steps;
  return href === "#/observe" || steps.some((x) => x.href === "#/observe") ? steps : [...steps, { text: "모니터링에서 서버 확인하기", href: "#/observe" }];
}

/**
 * 승인 카드 새 알림의 제목(ORB-537-4) - 같은 id 의 열린 · 답한 카드가 디렉터리에 있고 알림 제목이 그 카드 제목과 글자까지 같을 때만
 * 카드 제목 표시(cardTitleView - 서버가 실은 이슈 구간만 접는다)로 바꾼다. 맞지 않거나 카드가 없으면 원문 표 그대로(#519 R7 짐작 금지).
 */
function noticeCardTitle(n: Notification, approvals: readonly Approval[] | undefined): string | null {
  if (n.kind !== "approval.new" || !n.ref?.startsWith("#/approvals/")) return null;
  const id = safeDecode(n.ref.slice("#/approvals/".length));
  if (id === null) return null;
  const card = approvals?.find((a) => a.id === id);
  if (!card || (n.title !== `승인 카드: ${card.title}` && n.title !== `결정 카드: ${card.title}`)) return null; // GUARD:orb537-notice-fold
  return `승인 카드: ${cardTitleView(card)}`;
}

function feedNotice(n: Notification, approvals?: readonly Approval[]): { title: string; body: string; href?: string } {
  const copy = noticeText(n);
  const first = copy.body.split("\n")[0] ?? "";
  let body = storedReasonText(first);
  switch (n.kind) {
    case "approval.new":
      return { title: noticeCardTitle(n, approvals) ?? copy.title, body };
    case "delegate.ready":
      return { title: copy.title.replace(/^후보가 준비됐어요: /, "변경이 준비됐어요: "), body: candidateText(body) };
    case "delegate.held":
      body = body.replace(/^사전 검사에서 막혔어요 - /, "시작 전 확인에서 멈췄어요. ")
        .replace(/^모델이 일을 마치지 못했어요\([a-z-]+\)(?: - |$)/, "모델이 일을 마치지 못했어요. ")
        .replace(/모두 멈춤 중이에요 - 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않아요$/, "모두 멈춤 중이에요. 하트비트에서 상태를 확인해 주세요.");
      break;
    case "heartbeat.watch":
      return { title: copy.title.replace(/: 변경 감지 - 무인 검사 조건이 없어 검사하지 않았어요$/, ": 새 커밋을 봤어요. 무인 실행 조건이 없어 검사는 사람이 시작해요.")
        .replace(/: 변경 감지 - 자동 검사를 시작하지 않았어요$/, ": 새 커밋을 봤어요. 자동 검사는 시작하지 않았어요."), body };
    case "heartbeat.estop":
      if (copy.title === "모두 멈춤(ESTOP) - 새 자동 실행을 시작하지 않아요") {
        return { title: "모두 멈춤을 켰어요. 새 자동 실행을 시작하지 않아요.", body };
      }
      break;
    case "heartbeat.reaped":
      if (copy.title === "실행 하나가 끝을 알리지 못하고 사라졌어요") {
        const runId = /^\S+ run (run-[a-z0-9-]+) [—-] 결과를 믿지 않아요\(실패로 닫음\)\.$/.exec(first)?.[1];
        return { title: "실행이 끝났다는 신호 없이 멈췄어요.", body: "결과는 쓰지 않고 실패로 닫았어요.",
          href: runId ? `#/runs?run=${encodeURIComponent(runId)}` : undefined };
      }
      // ref 가 실행 목록(#/runs)뿐이던 판의 알림도 서버가 남긴 dedupeKey(hb:reaped:<run id>)로 그 실행을 연다(#436 가 19)
      if (n.ref === "#/runs" && n.dedupeKey?.startsWith("hb:reaped:") && n.dedupeKey.length > "hb:reaped:".length) {
        return { title: copy.title, body, href: `#/runs?run=${encodeURIComponent(n.dedupeKey.slice("hb:reaped:".length))}` };
      }
      break;
    case "tracker.sync":
      if (first === "GitLab 에 연결하지 못했어요") body = "GitLab에 연결하지 못했어요. 트래커 화면에서 주소와 연결 상태를 확인해 주세요.";
      break;
  }
  return { title: copy.title, body };
}

function buildFeed(dir: Directory, notes: Notification[], estop?: EstopCtx): FeedItem[] {
  const att = dir.attention?.items ?? [];
  const { monitoringHrefs, noteIds } = feedSkips(dir, att, notes);
  const items = att
    .filter((i) => i.workOrigin !== "monitoring" && !unknownWorkOrigin(i))
    .filter((i) => i.notificationId === undefined || (!monitoringHrefs.has(i.href) && !noteIds.has(i.notificationId)))
    .map((i, idx) => attentionFeedItem(i, idx, dir, estop));
  for (const n of notes) {
    if (n.ref && monitoringHrefs.has(n.ref)) continue;
    const sev = SEVERITY[n.severity]!;
    const copy = feedNotice(n, dir.approvals);
    const href = copy.href ?? inAppHref(n.ref);
    const steps = stepsOf(n.code ?? codeIn(n.body), n.projectId, href, estop);
    if (n.kind === "tracker.sync" && href === "#/trackers" && n.severity === "warn") steps.push({ text: "트래커 보기", href });
    items.push({
      key: `n-${n.id}`,
      group: "news",
      filter: "notice",
      label: `알림 · ${sev.text}`,
      sym: sev.sym,
      tone: sev.tone,
      at: n.at,
      author: authorFor(dir, n.projectId, href),
      projectId: n.projectId,
      title: copy.title,
      body: copy.body,
      href,
      code: n.code ?? codeIn(n.body),
      steps,
      unread: n.readAt === null,
      notificationId: n.id,
    });
  }
  const now = Date.now();
  for (const r of dir.runs.filter((r) => !(r.status === "succeeded" && r.refs.observe === true && r.refs.operation === "read")).slice(0, 25)) {
    // 하루 안에 실패·보류한 실행은 이미 "나를 기다리는 것"(경보)에 있다.
    if ((r.status === "failed" || r.status === "held") && now - Date.parse(r.endedAt ?? r.startedAt) < DAY) continue;
    const agent = dir.agentOf(r.agentId);
    const what = runKindLabel(r);
    const line = runLine(r, estop?.now); // 결과 코드(unreadable·JENKINS_FAILURE…)를 본문에 그대로 두지 않는다(ORB-255)
    const runState = runBadge(r, line.text);
    items.push({
      key: `r-${r.id}`,
      group: "news",
      filter: "run",
      label: r.status === "running" ? "일하는 중" : "실행 결과",
      tone: STATE[runState]?.tone ?? "muted",
      at: r.endedAt ?? r.startedAt,
      author: agent ? { kind: "agent", agent } : { kind: "system" },
      projectId: r.projectId,
      title: runNewsTitle(what, r.status),
      body: statusOnlyText(line.text) ? (line.reason ?? "") : appendRunReason(line.text, line.reason),
      href: r.agentId ? `#/agents/${encodeURIComponent(r.agentId)}` : "#/runs",
      run: r,
      runState,
      detail: line.detail,
    });
  }
  const news = items.filter((i) => i.group === "news").sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...items.filter((i) => i.group === "attention"), ...news];
}

const authorKey = (it: FeedItem): string => (it.author.kind === "agent" ? it.author.agent.id : it.author.kind === "person" ? `person:${it.author.id}` : "system");

/** 줄의 상태 표지 하나 - 결정 줄은 승인 카드 화면과 같은 말(lib/labels STATE 의 "결정 대기"·"접수됨 · 적용 대기"), 실행 줄은 실행 상태, 나머지는 소식 표지. */
function RowBadge({ item }: { item: FeedItem }) {
  if (item.attKind === "decide") return <StateBadge k="open" />;
  if (item.attKind === "apply") return <StateBadge k="answered" />;
  if (item.runState) return <><StateBadge k={item.runState} />{item.run && checkWhen(item.run) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(item.run)}</span>}</>;
  return <Tone tone={item.tone}>{item.sym && <span aria-hidden="true">{item.sym}</span>}{item.label}</Tone>;
}

/**
 * 피드 한 줄(ORB-363 - 150px 카드에서 목록 줄로). 줄 전체가 그 일을 처리하는 화면으로 가는 링크 하나이고, 줄마다 채운 버튼을 두지 않는다.
 * 앞: 누가 묻는지(오브 20px·사람) · 제목 / 덧붙임: 누가 · 프로젝트 · 왜 지금인지(말줄임 + title) / 오른쪽: 표지 하나 + 원인 코드 + 시각.
 * 줄 안에 누르는 것을 넣지 않는다: 알림 「읽음」은 줄 끝 버튼 하나(action), 사유 코드의 다음 길(ORB-291)은 줄 바로 아래 형제 줄.
 * still·repeat 는 오브 표정 규칙(ORB-266 S024). wrap: 가리면 안 되는 제목(결정·막힘 줄)은 자르지 않고 줄바꿈한다(J6-1).
 */
function FeedCard({ item, still = false, repeat = false, wrap = false }: { item: FeedItem; still?: boolean; repeat?: boolean; wrap?: boolean }) {
  const dir = useDir();
  const canChange = usePermit().why("change") === null; // viewer 는 읽음 표시도 못 바꾼다(서버가 막음, ORB-244)
  const project = dir.projectOf(item.projectId);
  const a = item.author;
  const mood = a.kind === "agent" ? dir.moodOf(a.agent) : "idle";
  const face = repeat && mood !== "loading" && mood !== "unknown" ? "idle" : mood;
  const who = a.kind === "agent" ? a.agent.name : a.kind === "person" ? `${a.name} 님` : "Orbit";
  // 서버 제목이 이미 "프로젝트 · …" 로 시작하면 덧붙임에서 프로젝트를 되풀이하지 않는다
  const where = project && !item.title.startsWith(project.name) ? project.name : null;
  // 실행 비용은 문장이 아니라 덧붙임 끝 작은 글(값이 있을 때만, 예전 글 그대로) - 원장 줄이 구독이면 금액 대신 '구독'(ORB-539)
  const runCost = item.run ? runCostText(item.run, (n) => `$${n.toFixed(4)}`) : null;
  const cost = runCost === null ? null : `비용 ${runCost}`;
  const metaText = [who, where, item.body ? localizeTimes(item.body) : null, cost].filter(Boolean).join(" · ") + (item.detail ? `\n${item.detail}` : "");
  const canRead = Boolean(canChange && item.unread && item.notificationId);
  return (
    <div>
      <ListRow
        href={item.href ?? undefined}
        icon={
          <span className={cn("shrink-0", still && "mascot-still")} title={a.kind === "agent" ? `${who} · ${MOOD_TEXT[mood]}` : who}>
            {a.kind === "agent" ? <Mascot look={a.agent.look} seed={a.agent.id} mood={face} size={20} /> : a.kind === "person" ? <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">{a.name.slice(0, 1).toUpperCase()}</span> : <Mascot seed="orbit" system size={20} />}
          </span>
        }
        title={item.title}
        wrapTitle={wrap || canRead}
        meta={
          <span className={wrap ? "line-clamp-2 break-words" : "block truncate"} title={metaText}>
            {who}
            {where && <> · {where}</>}
            {item.body && <> · {localizeTimes(item.body)}</>}
            {cost && <> · <span className="tnum">{cost}</span></>}
          </span>
        }
        badges={
          <>
            {item.unread && <span className="size-2 rounded-full bg-primary" aria-label="읽지 않음" />}
            <RowBadge item={item} />
            <CodeHint code={item.code} />
          </>
        }
        time={item.at ? <When iso={item.at} /> : undefined}
        action={
          canRead || item.run ? (
            <>
              {/* 실행 번호는 줄 링크 밖 줄 끝 칩(눌러 복사, 전체 값은 title) - 링크 안에 버튼을 넣지 않는다 */}
              {item.run && <IdChip id={item.run.id} max="6rem" />}
              {canRead && (
                <ActionButton size="sm" variant="ghost" onAct={() => post(`/api/notifications/${encodeURIComponent(item.notificationId!)}/read`, {})} after={bumpChange}>
                  <CheckCheck /> 읽음
                </ActionButton>
              )}
            </>
          ) : undefined
        }
      />
      {item.steps && item.steps.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-1 px-3 pb-2 pl-10 text-[13px] leading-[18px]">
          {item.steps?.map((x) => (
            <a key={x.href} href={x.href} className="text-primary underline-offset-2 hover:underline">
              {x.text}
            </a>
          ))}
        </p>
      )}
    </div>
  );
}

const decisionIcons = { merge: GitMerge, deploy: Rocket, server: Server, skill: Sparkles, approval: Stamp };
const queueStates: Record<string, StateMeta> = {
  open: SHARED_STATUS.open,
  answered: SHARED_STATUS.answered,
  blocked: SHARED_STATUS.blocked,
  gap: { sym: "△", text: "미확인 항목", tone: "warn" },
  alert: { sym: "!", text: "알림", tone: "muted" },
};
const blockDestinations: Record<string, string> = {
  budget: "예산 정하기", workItem: "이슈 보기", agent: "에이전트 보기", repo: "변경 보기",
  approval: "승인 카드 보기", exec: "실행 환경 보기", heartbeat: "하트비트 보기", now: "알림 보기", runs: "실행 기록 보기",
};

function queueAction(item: FeedItem): NextStep | undefined {
  if (item.attKind === "decide" || item.attKind === "apply") {
    return item.href ? { href: item.href, text: item.attKind === "decide" ? "정하기" : "이어서 적용" } : undefined;
  }
  return item.steps?.[0] ?? (item.href ? { href: item.href, text: blockDestinations[parseHash(item.href).name] ?? "확인하기" } : undefined);
}

/** 홈 막힘 줄에서 아는 프로젝트 이름을 앞에서 떼고 이슈 제목의 자리표만 접어요(#524 K3). */
const foldBlockedTitle = (title: string, projectName: string | undefined): string => {
  if (!projectName) return title;
  const prefix = projectName + " · ";
  return title.startsWith(prefix) ? prefix + collapseWorkTitle(title.slice(prefix.length)) : title;
};

// 결정 대기 표지는 다른 화면과 같은 공용 표 한 꼴(#525-1) - 둥근 테두리 · 보라 바탕을 따로 붙이지 않는다
function QueueBadge({ state, text }: { state: string; text?: string }) {
  return <StateBadge k={state} table={queueStates} text={text} />;
}

function DecisionRow({ item, primary = false, readOnly = false }: { item: FeedItem; primary?: boolean; readOnly?: boolean }) {
  const dir = useDir();
  const kind = item.decisionKind;
  const Icon = kind ? decisionIcons[kind] : TriangleAlert;
  const state = item.attKind === "decide" ? "open" : item.attKind === "apply" ? "answered" : item.attKind ?? "alert";
  const action = readOnly ? (item.href ? { href: item.href, text: "보기" } : undefined) : queueAction(item);
  const author = item.author;
  const who = author.kind === "agent" ? author.agent.name : author.kind === "person" ? `${author.name} 님` : "Orbit";
  const project = dir.projectOf(item.projectId)?.name;
  const question = kind === "merge" && item.body === "이 변경을 merge 할지 정해 주세요";
  const title = question ? `‘${item.title}’${josa(item.title, "을", "를")} merge 할까요?` : item.title;
  const body = question ? "" : item.body;
  const recommendation = body === "추천: 승인";
  return <div className="d-row" data-queue-kind={item.attKind}>
    <span className="d-kind" title={kind === "merge" ? "merge 결정" : kind ? "승인 카드" : undefined}>
      <Icon className="size-4" aria-hidden="true" />
      {kind && <span className="sr-only">{kind === "merge" ? "merge 결정" : "승인 카드"}</span>}
    </span>
    <span className="d-title">{title}</span>
    <span className="d-meta">
      <span className="inline-flex min-w-0 items-center gap-1 text-foreground">
        {author.kind === "agent" ? <Mascot look={author.agent.look} seed={author.agent.id} size={18} />
          : author.kind === "person" ? <span className="avatar-sm" aria-hidden="true">{who.slice(0, 1)}</span>
            : <Mascot seed="orbit" system size={18} />}
        {who}
      </span>
      {project && !item.title.startsWith(project) && <span>{project}</span>}
      {recommendation ? <span className="text-ok">✓ 추천 승인</span> : body && <span title={item.detail}>{localizeTimes(body)}</span>}
    </span>
    <div className="d-end">
      <span className="d-status">
        <QueueBadge state={state} />{item.at && <When iso={item.at} />}<CodeHint code={item.code} />
      </span>
      {action && <Button asChild size="sm" variant={primary ? "default" : "outline"} className="queue-action">
        <a href={action.href} aria-label={`${title} ${action.text}`} data-queue-action={item.attKind}>{action.text}</a>
      </Button>}
    </div>
  </div>;
}

/**
 * 줄 목록 - 같은 에이전트가 이어지면 첫 줄만 표정, 움직이는 오브는 위에서 몇 개만(ORB-266).
 * 컴포넌트가 아니라 줄 배열을 돌려준다 - ListGroup 이 줄 수를 세어 빈 묶음(empty)을 가르기 때문.
 */
function feedRows(items: readonly FeedItem[], wrap = false) {
  const authors = items.map(authorKey);
  const motion = feedMotion(authors);
  return items.map((it, i) => <FeedCard key={it.key} item={it} still={!motion[i]} repeat={repeatsAuthor(authors, i)} wrap={wrap} />);
}

/** 프로젝트 상세도 홈과 같은 결정 줄과 배치를 쓴다. */
export function decisionRows(items: readonly AttentionItem[], dir: Directory, estop?: EstopCtx) {
  const feed = items.map((item, i) => attentionFeedItem(item, i, dir, estop));
  return orderedDecisions(feed).map(item => <DecisionRow key={item.key} item={item} />);
}

function orderedDecisions(feed: readonly FeedItem[]) {
  return [...feed.filter((x) => x.attKind === "decide"), ...feed.filter((x) => x.attKind === "apply")];
}

const FILTERS = ["all", "decide", "alert", "run", "notice"] as const;
type Filter = (typeof FILTERS)[number];

/**
 * 숫자 하나 + 거르기(ORB-363). 링크 주소는 그 거르기(?feed=)라 새 탭에서도 같은 묶음이 열리고, 이 화면 안에서 누르면 주소를 바꾸며(뒤로 가기 때 기억, ORB-262)
 * 그 묶음만 보인다 - 다시 누르면 전체로. 숫자는 Stat 규칙: 읽는 중 자리 표시, 못 읽으면 "-".
 */
function FeedChip({ f, filter, setFilter, label, value, symbol }: { f: Filter; filter: Filter; setFilter: (f: Filter) => void; label: string; value: number | null | undefined; symbol: string }) {
  const on = filter === f;
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; // 새 탭으로 여는 것은 그대로
    e.preventDefault();
    setFilter(on ? "all" : f);
  };
  return (
    <a className="home-chip" role="button" data-feed={f} aria-pressed={on} href={withQuery("#/", { feed: on ? null : f })} onClick={go}
      onKeyDown={e => { if (e.key === " ") { e.preventDefault(); setFilter(on ? "all" : f); } }}>
      <span className="home-chip-symbol" aria-hidden="true">{symbol}</span>{" "}{label}{" "}
      {value === undefined ? <span className="h-3 w-3 rounded-sm bg-muted" aria-label="읽는 중" />
        : <span className="tnum font-semibold" aria-label={value === null ? "확인 못 함" : undefined}>{value ?? "-"}</span>}
    </a>
  );
}

function HomeSetup({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  if (!collapsed) return children;
  return <details className="home-setup">
    <summary><Stethoscope className="size-4 shrink-0" aria-hidden="true" /><span>세팅을 이어서 할 수 있어요.</span><span className="home-setup-link">이어서 하기</span></summary>
    <div className="space-y-3">{children}</div>
  </details>;
}

/** 모니터링이 만든 열린 이슈. 별도 목록에서 빠진 대기열 이슈도 링크를 남긴다. */
function MonitoringGroup({ waiting }: { waiting: readonly AttentionItem[] }) {
  const dir = useDir();
  const { m, missing } = monitoringGroupRows(dir, waiting);
  const problem = dir.monitoringError ? <>
    확인하지 못했어요.{" "}
    <button type="button" onClick={dir.reloadMonitoring} className="inline-flex min-h-6 items-center text-primary underline-offset-2 hover:underline">다시 읽기</button>
  </> : null;
  const knownCount = missing.length === 0 && dir.countReady?.work !== false ? dir.workCounts?.monitoring : undefined;
  const count = m === null ? knownCount : m.total + missing.length;
  if (missing.length === 0 && !problem && (m === null ? count === undefined : count === 0)) return null;
  return (
    <div className="space-y-1.5">
      <ListGroup
        title="모니터링이 만든 이슈"
        count={count}
        action={<a href="#/work?monitoring=1" className="text-xs text-primary underline-offset-2 hover:underline">모두 보기</a>}
        empty={m === null ? problem ?? <ListSkeleton rows={3} /> : undefined}
      >
        {m?.rows.map((w) => (
          <ListRow
            key={w.id}
            href={workHref(w.id)}
            icon={<TriangleAlert className="size-4" aria-hidden="true" />}
            tone="warn"
            title={collapseWorkTitle(w.title)}
            wrapTitle
            meta={[dir.projectOf(w.projectId)?.name, w.assigneeAgentId ? dir.agentOf(w.assigneeAgentId)?.name : undefined].filter(Boolean).join(" · ") || undefined}
            // 기다리는 이슈의 작은 표지(#471) - 앞 이슈가 없으면 칸을 비운다(지금과 같게)
            badges={(m.judged && w.assigneeAgentId === null) || (w.dependsOn?.length ?? 0) > 0
              ? <>{m.judged && w.assigneeAgentId === null && <Tone tone="muted">담당 없음</Tone>}<WaitChip w={w} className="max-w-48 truncate" /></> : undefined}
            time={<When iso={w.createdAt} />}
          />
        ))}
        {missing.map((i) => <ListRow key={i.href} href={i.href} title={foldBlockedTitle(i.title, i.projectId ? dir.projectOf(i.projectId)?.name : undefined)} meta={i.why} wrapTitle tone="warn" time={i.at ? <When iso={i.at} /> : undefined} />)}
      </ListGroup>
      {missing.length > 0 && problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {((m?.total ?? 0) + missing.length > 0) && <p className="text-xs text-pretty text-muted-foreground">이슈 상세의 「상태 바꾸기」에서 완료 또는 취소하면 닫혀요.</p>}
    </div>
  );
}

function ReadAllButton({ unread, reload }: { unread: number; reload: () => void }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const markAll = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await post("/api/notifications/all/read", {});
      toast("모두 읽음으로 표시했어요", "ok");
      bumpChange();
      reload();
    } catch (error) {
      failToast(error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <Button type="button" size="sm" variant="ghost" aria-busy={busy || undefined} aria-disabled={busy || undefined}
    aria-label={busy ? "읽음으로 표시하는 중" : `모두 읽음 (${unread}건)`} onClick={markAll}>
    <Bell /> {busy ? "표시하는 중…" : <>모두 읽음 <span className="tnum text-muted-foreground">{unread}</span></>}
  </Button>;
}

export function HomePage() {
  const dir = useDir();
  const permit = usePermit();
  const activity = useActivity();
  const [noteLimit, setNoteLimit] = useState(NOTE_PAGE);
  const notes = useApi<{ notifications: Notification[] }>(notesQuery(noteLimit));
  const feedRuns = useApi<{ runs: Run[] }>("/api/runs?limit=60&hide=observe-read-succeeded");
  // 활동 줄의 끝난 표지를 실행 기록 줄(runBadge)과 같게 - 위임 후보 · 리뷰는 kind · refs 로 검사 · 리뷰 결과를 읽는다(ORB-536-1)
  const outcomes = useMemo(() => new Map(feedRuns.data?.runs.map(({ id, kind, status, refs, outcome, summary, error }) => [id, { kind, status, refs, outcome, summary, error }])), [feedRuns.data]);
  const channels = useApi<{ channels: { enabled: boolean; today: { nonUrgentSent: number; cap: number } }[] }>("/api/channels");
  const liveChannels = channels.data?.channels.filter((c) => c.enabled) ?? [];
  // 고른 탭은 주소(?feed=)에 남긴다 - 「열어 보기」 뒤 뒤로가기로 돌아와도 같은 탭(ORB-262).
  const [feedRaw, setFeed] = useQueryState("feed", "all");
  const filter: Filter = (FILTERS as readonly string[]).includes(feedRaw) ? (feedRaw as Filter) : "all";
  const setFilter = (f: Filter) => setFeed(f);
  const att = dir.attention;
  const estop = permit.estop; // 모두 멈춤 맥락(ORB-324) - 지난 멈춤은 그때 일로, 풀 수 없는 사람에겐 '풀기' 길 없음
  const feed = useMemo(() => buildFeed({ ...dir, runs: feedRuns.data?.runs ?? [] }, notes.data?.notifications ?? [], estop), [dir, feedRuns.data, notes.data, estop?.now, estop?.canLift]); // eslint-disable-line react-hooks/exhaustive-deps
  // 요약 수는 목록과 같은 피드에서 센다 - 알림 칸과 겹쳐 빠진 경보까지 /api/attention 수로 세면 칩(66)과 탭(50)이 달랐다(ORB-317 Z-12).
  const waitingFeed = feed.filter((x) => x.notificationId === undefined);
  const c = feedCounts(waitingFeed); // GUARD:orb317-chip-feed
  // 결정 묶음은 일의 순서대로: 결정 대기 → 접수됨 · 적용 대기. 막힘 묶음은 서버 순서 그대로.
  const decideRows = orderedDecisions(feed);
  const blockedRows = waitingFeed.filter((x) => x.group === "attention" && x.filter === "alert");
  const alertRows = feed.filter((x) => x.group === "attention" && x.notificationId !== undefined);
  const news = feed.filter((x) => x.group === "news");
  const shownNews = filter === "notice" || filter === "run" ? news.filter((x) => x.filter === filter) : news;
  const unread = (notes.data?.notifications ?? []).filter((n) => n.readAt === null).length;
  // 다른 탭에서 로그인이 바뀌었으면 옛 수를 보여 주지 않는다(ORB-245).
  const changed = useStore(sessionChangeStore) !== null;
  // 기다리는 일: 읽는 중(자리 표시) · 못 읽음("-"·ErrorState) · 읽음을 가른다 - 모름을 0 으로 그리지 않는다.
  // 한 번 읽은 목록을 다시 읽지 못하면(attentionStale) 그 목록을 지금 상태로 말하지 않는다 - 프로젝트·에이전트 화면과 같이 못 읽음으로 다룬다(RV3-B5)
  const attFailed = (att === undefined && dir.attentionError != null) || (att !== undefined && dir.attentionStale === true);
  const attLoading = att === undefined && !attFailed;
  const num = (n: number): number | null | undefined => (changed || attFailed ? null : attLoading ? undefined : n);
  const waitingItems = changed || attFailed ? [] : att?.items ?? [];
  const readOnlyDecisions = changed || attFailed ? [] : att?.readOnlyDecisions ?? [];
  const unknownRows = waitingItems.filter(unknownWorkOrigin).map((i, idx) => attentionFeedItem(i, idx, dir, estop));
  const waiting = decideRows.length + blockedRows.length + alertRows.length + unknownRows.length;
  const waitingCount = homeWaitingCount(waitingItems);
  const monitoringPending = dir.monitoringWork === undefined && !dir.monitoringError;
  const monitoringFailed = dir.monitoringError != null;
  const waitingKnown = !changed && !attLoading && !attFailed;
  const flagged = c.gap + c.blocked + c.alert;
  const blockedCount = unknownRows.length > 0 ? null : num(flagged);
  // 피드에서 뺀 줄(모니터링 이슈·알림과 겹친 경고)이 있으면 '지금 기다리는 일이 없어요' 대신 어디에 있는지 말한다(리뷰 H-2·H-3)
  const hidden = hiddenAttention(dir, notes.data?.notifications ?? []);
  const showNews = filter === "all" || filter === "notice" || filter === "run";
  const where = hiddenWhere(hidden, showNews && filter !== "run"); // 알림 줄은 Run 기록 거르기에서는 아래에 보이지 않는다
  // 기다리는 일이 0건이어도 사람·에이전트·프로젝트 목록을 아직 못 읽었으면 "없어요"·"프로젝트가 없어요"를 단정하지 않는다(읽는 중으로 둔다)
  const emptyUnconfirmed = waiting === 0 && where === null;
  const queueLoading = attLoading || (!attFailed && waiting === 0 && (!dir.ready || (where === null && monitoringPending)));
  const waitingNote = waitingKnown && waitingCount === 0
    ? (unknownRows.length > 0 ? "출처를 확인하지 못한 이슈가 있어요." : where ?? (waiting > 0 ? "확인이 필요한 알림이 있어요." : null))
    : null;
  const first = showFirstSetup(dir);
  const done = setupDone(dir);
  const operating = dir.ready && !first && dir.projects.some((p) => !p.archived && p.mode === "sm");
  const activeAgents = dir.agents.filter((a) => a.status !== "retired");
  const agentWhy = permit.whyCreate("agent");
  const brains = useApi<unknown>(first || done || operating || (dir.ready && activeAgents.length === 0 && agentWhy === null) ? "/api/brains" : null);
  const liveProjects = dir.projects.filter((p) => !p.archived).length;
  const quiet = homeQuiet({ firstSetup: first, setupDone: done, projects: liveProjects, workLoaded: dir.workLoaded === true, work: dir.work.length });
  const showQueue = filter === "all" || filter === "decide" || filter === "alert";
  const showDecisions = filter !== "alert";
  const showBlockers = filter !== "decide";
  const queueRows = [...showDecisions ? decideRows : [], ...showBlockers ? [...blockedRows, ...alertRows, ...unknownRows] : []];
  const primaryRow = queueRows.find(item => queueAction(item) !== undefined);
  const queueLinks = new Map<string, string>();
  for (const item of queueRows) {
    for (const step of item.steps?.slice(1) ?? []) queueLinks.set(step.href, step.text);
    if (item.steps?.length && item.href && !queueLinks.has(item.href)) {
      queueLinks.set(item.href, blockDestinations[parseHash(item.href).name] ?? "관련 화면 보기");
    }
  }
  const waitingRows = (items: readonly FeedItem[]) => items.map(item => <DecisionRow key={item.key} item={item} primary={item === primaryRow} />);
  const showBand = filter === "all" || filter === "run";
  const running = activity.runs.filter(r => r.status === "running");
  const activityLoading = activity.loading && activity.data === undefined;
  const activityKnown = !changed && activity.connected && !activityLoading && !activity.error;
  const workers = new Set<string>();
  const workersByProject = new Map<string, Set<string>>();
  const projectsWithUnknownWorker = new Set<string>();
  for (const run of running) {
    if (run.agent) workers.add(run.agent.id);
    if (run.project && !run.agent) projectsWithUnknownWorker.add(run.project.id);
    if (run.project && run.agent) {
      const projectWorkers = workersByProject.get(run.project.id) ?? new Set<string>();
      projectWorkers.add(run.agent.id);
      workersByProject.set(run.project.id, projectWorkers);
    }
  }
  const runningCount = activityKnown && running.every(r => r.agent !== null) ? workers.size : activityLoading && !changed ? undefined : null;
  const collapsedSetup = running.length > 0 || decideRows.length > 0;
  const decisionsByProject = new Map<string, number>();
  for (const row of decideRows) {
    if (row.projectId) decisionsByProject.set(row.projectId, (decisionsByProject.get(row.projectId) ?? 0) + 1);
  }
  const heading = homeQueueHeading(decideRows.length, flagged);
  const activitySummary = runningCount === undefined ? "에이전트 활동을 읽는 중이에요."
    : runningCount === null ? "에이전트 활동을 확인하지 못했어요."
      : runningCount === 0 ? "지금 일하는 에이전트는 없어요." : `에이전트 ${runningCount}명이 일하는 중이에요.`;
  const feedLoading = (feedRuns.loading || notes.loading) && shownNews.length === 0;
  const feedError = feedRuns.error ?? notes.error;
  const newsCount = (f: "notice" | "run") => news.filter((x) => x.filter === f).length;
  const tabCount = (n: number) => (feedLoading || n === 0 ? null : <span className="tnum text-subtle-foreground">{n}</span>);

  return (
    <div className="home-page space-y-6 sm:space-y-7">
      <div className="space-y-4">
        <PageHeader
          title={changed ? <>로그인 {IDENTITY_CHECK}</> : attFailed || (emptyUnconfirmed && monitoringFailed) ? "기다리는 일을 확인하지 못했어요"
            : queueLoading ? "기다리는 일을 확인하는 중이에요"
              : heading.count === null && waitingNote !== null ? "확인할 일이 있어요"
                : <>{heading.text}{heading.count !== null && <span className={cn("tnum", decideRows.length > 0 && "text-primary")}>{heading.count}건</span>}{heading.tail}</>}
          description={changed ? undefined : attFailed || (emptyUnconfirmed && monitoringFailed) ? "기다리는 일을 확인하지 못했어요. 다시 읽어 주세요."
            : queueLoading ? "기다리는 일을 확인하는 중이에요." : waitingNote ?? <>{activitySummary}{flagged > 0 && <> 막혔거나 확인할 일이 {flagged}건 있어요.</>}</>}
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label="홈 거르기">
          <FeedChip f="decide" filter={filter} setFilter={setFilter} label="결정" value={num(c.decide + c.apply)} symbol={SHARED_STATUS.open.sym} />
          <FeedChip f="alert" filter={filter} setFilter={setFilter} label="막힘·확인" value={blockedCount} symbol={SHARED_STATUS.blocked.sym} />
          <FeedChip f="run" filter={filter} setFilter={setFilter} label="일하는 중" value={runningCount} symbol={SHARED_STATUS.running.sym} />
        </div>
      </div>

      {showBand && !changed && <LiveBand runs={activity.runs} connected={activity.connected} disconnected={activity.disconnected}
        loading={activityLoading} error={Boolean(activity.error)} onRetry={activity.reload} outcomes={outcomes} />}

      <div className="home-cols">
        <div className="min-w-0 space-y-6 sm:space-y-7">
          {showQueue && (
            <section aria-labelledby="wait-title" className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 id="wait-title" className="text-base font-semibold tracking-[-0.01em]">
                  나를 기다리는 것
                </h2>
                {waitingKnown && <span className="tnum text-xs text-subtle-foreground" aria-label={`기다리는 일 ${waitingCount}건`}>{waitingCount}</span>}
                {filter !== "all" && (
                  <button type="button" onClick={() => setFilter("all")} className="text-xs text-primary underline-offset-2 hover:underline">
                    {filter === "decide" ? "결정만 보는 중" : "막힘·확인 필요만 보는 중"} · 모두 보기
                  </button>
                )}
              </div>
              {changed ? null : queueLoading ? (
                <ListSkeleton rows={5} />
              ) : attFailed ? (
                <ErrorState error={dir.attentionError ?? new Error("기다리는 일을 새로 읽지 못했어요")} onRetry={dir.reloadAttention} />
              ) : waiting === 0 && filter === "all" ? (
                quiet === "no-project" ? (
                  <div className="surface">
                    <EmptyState
                      title="아직 프로젝트가 없어요"
                      hint="저장소를 붙이면 담당 에이전트가 새 변경·이슈·기한을 지켜보고, 확인할 일만 여기로 가져와요."
                      action={
                        permit.canCreate("repo") ? (
                          <Button onClick={() => openCreate("repo")}>
                            <FolderGit2 /> 저장소 붙이기
                          </Button>
                        ) : (
                          <Why why={permit.whyCreate("repo")} />
                        )
                      }
                    />
                  </div>
                ) : monitoringFailed || where !== null ? null : quiet === "none" ? (
                  <p className="text-[13px] leading-[18px] text-muted-foreground">대기열이 비었어요. <a href="#/work" className="inline-flex min-h-6 items-center text-primary hover:underline">이슈 보기</a></p>
                ) : (
                  // 뺀 줄이 있으면 '지금 기다리는 일이 없어요' 큰 빈 상태를 그리지 않는다 - 어디에 있는지는 머리글이 한 번 말한다(리뷰 H-3)
                  <div className="surface">
                    <EmptyState
                      compact
                      title={HOME_QUIET[quiet].title}
                      hint={HOME_QUIET[quiet].hint}
                      action={
                        <Button asChild>
                          <a href="#/work">이슈 보기</a>
                        </Button>
                      }
                    />
                  </div>
                )
              ) : (
                <>
                  {showDecisions && (
                    <ListGroup title="결정" count={decideRows.length} action={decideRows.length > 0 ? <span className="flex flex-wrap justify-end gap-1 tnum">
                      {c.decide > 0 && <QueueBadge state="open" text={`결정 대기 ${c.decide}`} />}
                      {c.apply > 0 && <QueueBadge state="answered" text={`적용 대기 ${c.apply}`} />}
                    </span> : undefined} empty={filter === "decide" ? "기다리는 결정이 없어요." : undefined}>
                      {waitingRows(decideRows)}
                    </ListGroup>
                  )}
                  {showBlockers && (
                    // 걸러 낸 화면에서도 뺀 줄(막힌 모니터링 이슈·급한 알림)이 있으면 '막힌 일이 없어요'라고 하지 않는다(리뷰 H-2)
                    <ListGroup title="막힘·확인 필요" count={waitingKnown ? blockedRows.length : undefined}
                      action={c.gap + c.alert > 0 ? <span className="tnum text-xs text-muted-foreground">막힘 {c.blocked} · 미확인 {c.gap} · 경고 {c.alert}</span> : undefined}
                      empty={filter === "alert" && waitingKnown && alertRows.length === 0 && unknownRows.length === 0 && !monitoringFailed && !monitoringPending ? (where ?? "막힌 일이 없어요.") : undefined}>
                      {waitingRows(blockedRows)}
                    </ListGroup>
                  )}
                  {showBlockers && alertRows.length > 0 && <ListGroup title="확인이 필요한 알림">{waitingRows(alertRows)}</ListGroup>}
                  {showBlockers && unknownRows.length > 0 && <ListGroup title="출처 확인이 필요한 이슈">{waitingRows(unknownRows)}</ListGroup>}
                  {queueLinks.size > 0 && <nav aria-label="막힌 일을 풀 다른 길" className="flex flex-wrap gap-x-3 gap-y-2 text-xs text-primary">
                    {[...queueLinks].map(([href, label]) => <a key={href} href={href} className="hover:underline">{label}</a>)}
                  </nav>}
                </>
              )}
              {/* 모니터링이 만든 이슈는 거르기와 상관없이 보인다(기준선의 띠처럼, 리뷰 H-2) */}
              <MonitoringGroup waiting={waitingItems} />
            </section>
          )}
          {!showQueue && <MonitoringGroup waiting={waitingItems} />}
          {showQueue && showDecisions && readOnlyDecisions.length > 0 && (
            <ListGroup title="볼 수 있는 결정" count={readOnlyDecisions.length}>
              {readOnlyDecisions.map((item, index) => {
                const row = attentionFeedItem(item, index, dir, estop);
                return <DecisionRow key={row.key} item={row} readOnly />;
              })}
            </ListGroup>
          )}

          {filter === "all" && !changed && <>
            {(first || done) && <HomeSetup collapsed={collapsedSetup}>
              {first && <FirstSetup brains={brains} />}
              {done && <SetupDone brains={brains} />}
            </HomeSetup>}
            {operating && <OperatingSetup brains={brains} collapsed={collapsedSetup} />}
          </>}

          {showNews && (
            <section aria-labelledby="feed-title" className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 id="feed-title" className="text-base font-semibold tracking-[-0.01em]">
                  에이전트 소식
                </h2>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {liveChannels.length > 0 && (
                    <span className="tnum text-xs text-subtle-foreground" title="켜진 알림 채널을 합친 오늘 알림 발송 수와 상한이에요">
                      오늘 알림 발송 {liveChannels.reduce((n, c) => n + c.today.nonUrgentSent, 0)}/{liveChannels.reduce((n, c) => n + c.today.cap, 0)}
                    </span>
                  )}
                  {!changed && unread > 0 && permit.why("change") === null && <ReadAllButton unread={unread} reload={notes.reload} />}
                </div>
              </div>
              <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
                <TabsList className={WRAP_TABS}>
                  <TabsTrigger value="all">전체 {tabCount(news.length)}</TabsTrigger>
                  <TabsTrigger value="notice">알림 {tabCount(newsCount("notice"))}</TabsTrigger>
                  <TabsTrigger value="run">실행 기록 {tabCount(newsCount("run"))}</TabsTrigger>
                </TabsList>
              </Tabs>
              {feedRuns.error && <Notice tone="bad">실행 기록을 읽지 못했어요.
                <Button size="sm" variant="ghost" aria-label="실행 기록 다시 시도" onClick={feedRuns.reload}>다시 시도</Button>
              </Notice>}
              {notes.error && <Notice tone="bad">알림을 읽지 못했어요.
                <Button size="sm" variant="ghost" aria-label="알림 다시 시도" onClick={notes.reload}>다시 시도</Button>
              </Notice>}
              {feedLoading ? (
                <ListSkeleton rows={4} />
              ) : feedError && shownNews.length === 0 ? null : (
                <ListGroup aria-label="에이전트 소식" empty={filter === "all" ? "아직 소식이 없어요. 에이전트가 일하거나 알림이 오면 여기에 쌓여요." : "이 칸은 비어 있어요."}>
                  {feedRows(shownNews)}
                </ListGroup>
              )}
              {canLoadMoreNotes(notes.data?.notifications.length ?? 0, noteLimit) && (
                <div className="flex justify-center">
                  <Button type="button" variant="ghost" size="sm" data-testid="feed-more" onClick={() => setNoteLimit((n) => n + NOTE_PAGE)}>
                    알림 {NOTE_PAGE}건 더 보기
                  </Button>
                </div>
              )}
            </section>
          )}
        </div>

        {filter === "all" && !changed && <aside className="min-w-0" aria-label="사이드 패널">
          <Section id="proj-title" title="프로젝트" action={<a href="#/projects" className="text-xs text-muted-foreground hover:text-foreground">모두 →</a>}>
            {!dir.ready ? (
              dir.readyError ? <ErrorState error={dir.readyError} onRetry={dir.reloadDirectory} /> : <ListGroup><ListSkeleton rows={3} /></ListGroup>
            ) : dir.projects.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">아직 없어요.</p>
            ) : (
              <ListGroup>
                {dir.projects.slice(0, 6).map((p) => {
                  const lead = dir.leadOf(p.id);
                  const decisions = waitingKnown ? decisionsByProject.get(p.id) ?? 0 : "-";
                  const projectWorkers = activityKnown && !projectsWithUnknownWorker.has(p.id) ? workersByProject.get(p.id)?.size ?? 0 : "-";
                  return (
                    <ListRow
                      key={p.id}
                      href={`#/projects/${encodeURIComponent(p.id)}`}
                      icon={lead ? <Mascot look={lead.look} seed={lead.id} size={24} /> : <FolderGit2 className="size-4 text-muted-foreground" aria-hidden="true" />}
                      title={p.name}
                      wrapTitle
                      twoLine
                      meta={<span className="break-words">담당 {lead?.name ?? "없음"} · 결정 {decisions} · 일하는 중 {projectWorkers}</span>}
                    />
                  );
                })}
              </ListGroup>
            )}
          </Section>
          {dir.ready && activeAgents.length === 0 && <div className="surface mt-3 px-3 py-1"><HomeAgentEmpty brains={brains} why={agentWhy} /></div>}
        </aside>}
      </div>
    </div>
  );
}
