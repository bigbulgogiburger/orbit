// 홈 — "나를 기다리는 것" 대기열(ORB-363). 위에서 아래로: 머리(인사 + 기다리는 수) → 숫자 셋 → (필요할 때만) 첫 세팅·세팅 끝 안내·운영 세팅
// → 나를 기다리는 것(① 결정 ② 막힘·확인 필요, 줄 하나 = 그 일을 처리하는 화면으로 가는 링크 하나) → 모니터링이 만든 이슈 → 에이전트 소식(알림·Run 기록).
// 결정 자체는 카드를 끝까지 본 화면에서만 한다(본 화면 해시) — 줄은 그 화면으로 데려갈 뿐, 홈에서 바로 답하는 단추는 없다.
// 읽는 중·못 읽음을 0·"없어요"로 그리지 않는다(숫자는 자리 표시·"-", 목록은 ListSkeleton·ErrorState).
import { useMemo, useState, type MouseEvent } from "react";
import { useQueryState } from "@/hooks/use-route";
import { Bell, CheckCheck, FolderGit2, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActionButton, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, ListSkeleton, Notice, PageHeader, Section, Stat, StateBadge, Tone, When, Why, WRAP_TABS } from "@/components/common";
import { HOME_QUIET, homeLead, homeQuiet, homeWaitingCount, monitoringRows, unknownWorkOrigin } from "@/lib/empty";
import { FirstSetup, HomeAgentEmpty, OperatingSetup, SetupDone } from "@/components/first-setup";
import { Mascot } from "@/components/mascot";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir, type Directory } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { post } from "@/lib/api";
import { greeting, localizeTimes } from "@/lib/format";
import { setupDone, showFirstSetup } from "@/lib/setup";
import { agentIdOfHref, inAppHref, parseHash, withQuery } from "@/lib/route";
import { ANSWER, ATTENTION, MODE, SEVERITY, type ToneName } from "@/lib/labels";
import { staleTextKnown } from "@/lib/decision";
import { codeIn, hideCodes, isCode, reviewBadge, runKindLabel, runLine, runNewsTitle } from "@/lib/run-text";
import { holdText } from "@/pages/org";
import { type EstopCtx, liftSteps, nextSteps, titledByWhy, type NextStep } from "@/lib/plain";
import { feedMotion, repeatsAuthor } from "@/lib/feed-motion";
import { NOTE_PAGE, canLoadMoreNotes, notesQuery } from "@/lib/note-page";
import { bumpChange, openCreate, sessionChangeStore, useStore } from "@/lib/store";
import { IDENTITY_CHECK } from "@/lib/session-change";
import type { Agent, AttentionItem, Notification, Run } from "@/lib/types";

type Author = { kind: "agent"; agent: Agent } | { kind: "person"; id: string; name: string } | { kind: "system" };
type FeedItem = {
  key: string;
  group: "attention" | "news";
  filter: "decide" | "alert" | "run" | "notice";
  label: string;
  /** 표지 기호(ORB-314) — 색만으로 뜻을 나르지 않는다. */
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
  /** 나를 기다리는 것 줄의 종류 — 요약 칩이 탭과 같은 피드에서 센다(ORB-317 Z-12). */
  attKind?: AttentionItem["kind"];
  run?: Run;
  /** 막힘 사유 코드(작은 표지)와 그 사유를 풀러 가는 길(ORB-291) — 본문에는 코드를 두지 않는다. */
  code?: string | null;
  steps?: NextStep[];
};

/** 사유 코드의 다음 길 — 이미 큰 단추(href)로 가는 곳은 빼고. */
const stepsOf = (code: string | null, projectId: string | null, href: string | null, estop?: EstopCtx): NextStep[] => liftSteps(nextSteps(code, projectId), estop).filter((x) => x.href !== href);

const DAY = 24 * 3600 * 1000;

function authorFor(dir: Directory, projectId: string | null, href: string | null, by?: string): Author {
  // 카드를 낸 이를 서버가 알려 주면 그대로 — 사람이 받은 배포 카드를 리드가 낸 것처럼 보이지 않게(ORB-326 덧붙임 1)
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

/** 경보 카드 제목 — run 경보는 'run delegate' 대신 종류 이름(맡기기·배포·관측 읽기…). */
function attentionTitle(i: AttentionItem): string {
  if (!i.run) return i.title;
  return `${runKindLabel(i.run)} 실행${i.run.brain ? ` · ${i.run.brain}` : ""}`;
}

function attentionHoldCodes(i: AttentionItem): string[] | null {
  const prefix = "멈춤: ";
  return i.kind === "blocked" && i.notificationId === undefined && i.why.startsWith(prefix) && parseHash(i.href).name === "agent"
    ? i.why.slice(prefix.length).split(", ")
    : null;
}

/** 경보 카드 본문 — 결과 코드(rejected·unreadable)·낡음 코드(STALE_UNKNOWN)를 본문에 두지 않는다(ORB-255 Z-24). */
function attentionBody(i: AttentionItem, estopNow?: boolean): string {
  // 예산 미설정 경보(#/budget)는 서버 글이 이미 이유 + 할 일이다
  if (i.run && i.href !== "#/budget") {
    const l = runLine(i.run, estopNow);
    return `${i.run.status === "failed" ? "실패" : "보류"}: ${l.text}${l.reason ? ` - ${l.reason}` : ""}`;
  }
  if (i.code !== undefined) {
    const t = staleTextKnown(i.code);
    return t === null ? hideCodes(i.why) : `${t} - 옛 카드가 만료돼 새 카드가 필요해요`;
  }
  const holds = attentionHoldCodes(i);
  if (holds !== null) return [...new Set(holds.map(holdText))].join(". ");
  return hideCodes(i.why);
}

/** 피드의 '나를 기다리는 것' 줄을 종류별로 — 요약 칩과 탭이 같은 수를 보인다. */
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
  // 읽지 않은 경고 알림은 /api/attention 에도 들어온다 — 알림 칸에서 한 번만 보이게 겹친 줄은 뺀다(같은 알림 id 로 — 빈 본문의 이유 줄은 서버가 쉬운 말로 채워 글자로는 못 가른다, ORB-324).
  const noteIds = new Set(notes.map((n) => n.id));
  return { monitoringHrefs, noteIds };
}

/**
 * 피드에서 뺀 '나를 기다리는 것' 줄 수(리뷰 H-2·H-3) — 서버가 볼 일이라고 한 줄이 다른 칸에 있으니 '없어요'라고 하지 않는다.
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

/** 뺀 줄이 어디에 있는지 한 줄 — 없으면 null. 에이전트 소식이 지금 안 보이는 거르기면 '아래'라고 하지 않는다. */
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
  const code = i.run ? (runLine(i.run).reasonCode ?? codeIn(i.run.outcome) ?? codeIn(i.run.error)) : (attentionHoldCodes(i)?.find(isCode) ?? codeIn(i.why));
  return {
    key: `att-${idx}-${i.href}`,
    group: "attention",
    filter: i.kind === "decide" || i.kind === "apply" ? "decide" : "alert",
    attKind: i.kind,
    label: meta.label,
    sym: meta.sym,
    tone: meta.tone,
    at: i.at,
    author: authorFor(dir, i.projectId, href, i.by),
    projectId: i.projectId,
    ...titledByWhy(attentionTitle(i), attentionBody(i, estop?.now).replace(/^권장: (\w+)$/, (_, a: string) => `추천: ${ANSWER[a] ?? a}`), dir.projectOf(i.projectId)?.name),
    href,
    notificationId: i.notificationId,
    code,
    steps: stepsOf(code, i.projectId, href, estop),
  };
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
    const href = inAppHref(n.ref);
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
      title: n.title,
      body: hideCodes(n.body.split("\n")[0] ?? ""), // 코드 앞머리는 뗌(ORB-255) · 빈 본문에 종류 코드를 그리지 않음(ORB-314)
      href,
      code: n.code ?? codeIn(n.body),
      steps: stepsOf(n.code ?? codeIn(n.body), n.projectId, href, estop),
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
    items.push({
      key: `r-${r.id}`,
      group: "news",
      filter: "run",
      label: r.status === "running" ? "일하는 중" : "실행 결과",
      tone: r.status === "running" ? "info" : r.status === "succeeded" ? (reviewBadge(r, line.text) === null ? "ok" : "info") : r.status === "failed" ? "bad" : "muted",
      at: r.endedAt ?? r.startedAt,
      author: agent ? { kind: "agent", agent } : { kind: "system" },
      projectId: r.projectId,
      title: runNewsTitle(what, r.status),
      body: line.reason ? `${line.text} - ${line.reason}` : line.text,
      href: r.agentId ? `#/agents/${encodeURIComponent(r.agentId)}` : "#/runs",
      run: r,
    });
  }
  const news = items.filter((i) => i.group === "news").sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...items.filter((i) => i.group === "attention"), ...news];
}

const authorKey = (it: FeedItem): string => (it.author.kind === "agent" ? it.author.agent.id : it.author.kind === "person" ? `person:${it.author.id}` : "system");

/** 줄의 상태 표지 하나 — 결정 줄은 승인 카드 화면과 같은 말(lib/labels STATE 의 "결정 대기"·"접수됨 · 적용 대기"), 실행 줄은 실행 상태, 나머지는 소식 표지. */
function RowBadge({ item }: { item: FeedItem }) {
  if (item.attKind === "decide") return <StateBadge k="open" />;
  if (item.attKind === "apply") return <StateBadge k="answered" />;
  if (item.run) return <StateBadge k={reviewBadge(item.run, runLine(item.run).text) ?? item.run.status} />; // 끝난 AI 리뷰는 '성공'이 아니라 리뷰 결과로('지적 없음'은 승인이 아니다)
  return <Tone tone={item.tone}>{item.sym && <span aria-hidden="true">{item.sym}</span>}{item.label}</Tone>;
}

/**
 * 피드 한 줄(ORB-363 — 150px 카드에서 목록 줄로). 줄 전체가 그 일을 처리하는 화면으로 가는 링크 하나이고, 줄마다 채운 단추를 두지 않는다.
 * 앞: 누가 묻는지(오브 20px·사람) · 제목 / 덧붙임: 누가 · 프로젝트 · 왜 지금인지(말줄임 + title) / 오른쪽: 표지 하나 + 원인 코드 + 시각.
 * 줄 안에 누르는 것을 넣지 않는다: 알림 「읽음」은 줄 끝 단추 하나(action), 사유 코드의 다음 길(ORB-291)은 줄 바로 아래 형제 줄.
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
  // 실행 비용은 문장이 아니라 덧붙임 끝 작은 글(값이 있을 때만, 예전 글 그대로)
  const cost = item.run && item.run.costUsd !== null ? `비용 $${item.run.costUsd.toFixed(4)}` : null;
  const metaText = [who, where, item.body ? localizeTimes(item.body) : null, cost].filter(Boolean).join(" · ");
  const canRead = Boolean(canChange && item.unread && item.notificationId);
  const decisionRoute = item.filter === "decide" && item.href !== null ? parseHash(item.href).name : null;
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
            {decisionRoute === "repo" && <Tone tone="muted">merge 결정</Tone>}
            {decisionRoute === "approval" && <Tone tone="muted">승인 카드</Tone>}
            <RowBadge item={item} />
            <CodeHint code={item.code} />
          </>
        }
        time={item.at ? <When iso={item.at} /> : undefined}
        action={
          canRead || item.run ? (
            <>
              {/* 실행 번호는 줄 링크 밖 줄 끝 칩(눌러 복사, 전체 값은 title) — 링크 안에 단추를 넣지 않는다 */}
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

/**
 * 줄 목록 — 같은 에이전트가 이어지면 첫 줄만 표정, 움직이는 오브는 위에서 몇 개만(ORB-266).
 * 컴포넌트가 아니라 줄 배열을 돌려준다 — ListGroup 이 줄 수를 세어 빈 묶음(empty)을 가르기 때문.
 */
function feedRows(items: readonly FeedItem[], wrap = false) {
  const authors = items.map(authorKey);
  const motion = feedMotion(authors);
  return items.map((it, i) => <FeedCard key={it.key} item={it} still={!motion[i]} repeat={repeatsAuthor(authors, i)} wrap={wrap} />);
}

/** 프로젝트 상세도 홈과 같은 결정 줄과 배치를 쓴다. */
export function decisionRows(items: readonly AttentionItem[], dir: Directory, estop?: EstopCtx) {
  const feed = items.map((item, i) => attentionFeedItem(item, i, dir, estop));
  return feedRows(orderedDecisions(feed), true);
}

function orderedDecisions(feed: readonly FeedItem[]) {
  return [...feed.filter((x) => x.attKind === "decide"), ...feed.filter((x) => x.attKind === "apply")];
}

const FILTERS = ["all", "decide", "alert", "run", "notice"] as const;
type Filter = (typeof FILTERS)[number];

/**
 * 숫자 하나 + 거르기(ORB-363). 링크 주소는 그 거르기(?feed=)라 새 탭에서도 같은 묶음이 열리고, 이 화면 안에서 누르면 주소를 바꾸며(뒤로 가기 때 기억, ORB-262)
 * 그 묶음만 보인다 — 다시 누르면 전체로. 숫자는 Stat 규칙: 읽는 중 자리 표시, 못 읽으면 "-".
 */
function StatFilter({ f, filter, setFilter, label, value, hint }: { f: Filter; filter: Filter; setFilter: (f: Filter) => void; label: string; value: number | null | undefined; hint?: string }) {
  const on = filter === f;
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; // 새 탭으로 여는 것은 그대로
    e.preventDefault();
    setFilter(on ? "all" : f);
  };
  return (
    <div onClickCapture={go} className={cn("min-w-0 rounded-lg sm:w-44", on && "ring-2 ring-primary")}>
      <Stat className="h-full" label={<>{label}{on && <span className="sr-only"> - 지금 이것만 보는 중</span>}</>} value={value} hint={hint} href={withQuery("#/", { feed: on ? null : f })} />
    </div>
  );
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
            title={w.title}
            wrapTitle
            meta={[dir.projectOf(w.projectId)?.name, w.assigneeAgentId ? dir.agentOf(w.assigneeAgentId)?.name : undefined].filter(Boolean).join(" · ") || undefined}
            badges={m.judged && w.assigneeAgentId === null ? <Tone tone="muted">담당 없음</Tone> : undefined}
            time={<When iso={w.createdAt} />}
          />
        ))}
        {missing.map((i) => <ListRow key={i.href} href={i.href} title={i.title} meta={i.why} wrapTitle tone="warn" time={i.at ? <When iso={i.at} /> : undefined} />)}
      </ListGroup>
      {missing.length > 0 && problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {((m?.total ?? 0) + missing.length > 0) && <p className="text-xs text-pretty text-muted-foreground">이슈 상세의 「상태 바꾸기」에서 완료 또는 취소하면 닫혀요.</p>}
    </div>
  );
}

export function HomePage() {
  const dir = useDir();
  const permit = usePermit();
  const [noteLimit, setNoteLimit] = useState(NOTE_PAGE);
  const notes = useApi<{ notifications: Notification[] }>(notesQuery(noteLimit));
  const feedRuns = useApi<{ runs: Run[] }>("/api/runs?limit=60&hide=observe-read-succeeded");
  const channels = useApi<{ channels: { enabled: boolean; today: { nonUrgentSent: number; cap: number } }[] }>("/api/channels");
  const liveChannels = channels.data?.channels.filter((c) => c.enabled) ?? [];
  // 고른 탭은 주소(?feed=)에 남긴다 — 「열어 보기」 뒤 뒤로가기로 돌아와도 같은 탭(ORB-262).
  const [feedRaw, setFeed] = useQueryState("feed", "all");
  const filter: Filter = (FILTERS as readonly string[]).includes(feedRaw) ? (feedRaw as Filter) : "all";
  const setFilter = (f: Filter) => setFeed(f);
  const att = dir.attention;
  const estop = permit.estop; // 모두 멈춤 맥락(ORB-324) — 지난 멈춤은 그때 일로, 풀 수 없는 사람에겐 '풀기' 길 없음
  const feed = useMemo(() => buildFeed({ ...dir, runs: feedRuns.data?.runs ?? [] }, notes.data?.notifications ?? [], estop), [dir, feedRuns.data, notes.data, estop?.now, estop?.canLift]); // eslint-disable-line react-hooks/exhaustive-deps
  // 요약 수는 목록과 같은 피드에서 센다 — 알림 칸과 겹쳐 빠진 경보까지 /api/attention 수로 세면 칩(66)과 탭(50)이 달랐다(ORB-317 Z-12).
  const waitingFeed = feed.filter((x) => x.notificationId === undefined);
  const c = feedCounts(waitingFeed); // GUARD:orb317-chip-feed
  // 결정 묶음은 일의 순서대로: 결정 대기 → 접수됨 · 적용 대기. 막힘 묶음은 서버 순서 그대로.
  const decideRows = orderedDecisions(feed);
  const blockedRows = waitingFeed.filter((x) => x.group === "attention" && x.filter === "alert");
  const alertRows = feed.filter((x) => x.group === "attention" && x.notificationId !== undefined);
  const news = feed.filter((x) => x.group === "news");
  const shownNews = filter === "notice" || filter === "run" ? news.filter((x) => x.filter === filter) : news;
  const unread = (notes.data?.notifications ?? []).filter((n) => n.readAt === null).length;
  // 다른 탭에서 로그인이 바뀌었으면 옛 이름으로 인사하지 않는다(ORB-245).
  const changed = useStore(sessionChangeStore) !== null;
  // 기다리는 일: 읽는 중(자리 표시) · 못 읽음("-"·ErrorState) · 읽음을 가른다 — 모름을 0 으로 그리지 않는다.
  // 한 번 읽은 목록을 다시 읽지 못하면(attentionStale) 그 목록을 지금 상태로 말하지 않는다 - 프로젝트·에이전트 화면과 같이 못 읽음으로 다룬다(RV3-B5)
  const attFailed = (att === undefined && dir.attentionError != null) || (att !== undefined && dir.attentionStale === true);
  const attLoading = att === undefined && !attFailed;
  const num = (n: number): number | null | undefined => (changed || attFailed ? null : attLoading ? undefined : n);
  const waitingItems = attFailed ? [] : att?.items ?? [];
  const unknownRows = waitingItems.filter(unknownWorkOrigin).map((i, idx) => attentionFeedItem(i, idx, dir, estop));
  const waiting = decideRows.length + blockedRows.length + alertRows.length + unknownRows.length;
  const waitingCount = homeWaitingCount(waitingItems);
  const monitoringPending = dir.monitoringWork === undefined && !dir.monitoringError;
  const monitoringFailed = dir.monitoringError != null;
  const waitingKnown = !attLoading && !attFailed;
  const blockedCount = unknownRows.length > 0 ? null : num(c.gap + c.blocked + c.alert);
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
  const feedLoading = (feedRuns.loading || notes.loading) && shownNews.length === 0;
  const feedError = feedRuns.error ?? notes.error;
  const newsCount = (f: "notice" | "run") => news.filter((x) => x.filter === f).length;
  const tabCount = (n: number) => (feedLoading || n === 0 ? null : <span className="tnum text-subtle-foreground">{n}</span>);

  return (
    <div className="space-y-7">
      <PageHeader
        title="홈"
        description={
          <>
            {changed ? <>{greeting()} - 로그인 {IDENTITY_CHECK}</> : <>{greeting()}.</>}{" "}
            {changed ? null : (waitingNote ?? homeLead({ loading: queueLoading, failed: attFailed || (emptyUnconfirmed && monitoringFailed), total: waitingCount, agents: dir.agents.length }))}
          </>
        }
      />

      <div className="-mt-3 grid grid-cols-3 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="기다리는 일 요약">
        <StatFilter f="decide" filter={filter} setFilter={setFilter} label="결정" value={num(c.decide + c.apply)} hint={!changed && !attFailed && c.apply > 0 ? `적용 대기 ${c.apply}` : undefined} />
        {/* 막힘·빈틈·경보는 한 거르기(alert)라 숫자도 하나 — 따로 두면 하나를 눌러도 둘 다 눌린 모양이 됐다(ORB-301). */}
        <StatFilter f="alert" filter={filter} setFilter={setFilter} label="막힘·확인 필요" value={blockedCount} />
        <StatFilter f="run" filter={filter} setFilter={setFilter} label="실행 중" value={num(att?.summary.running ?? 0)} />
      </div>

      {first && <FirstSetup brains={brains} />}
      {done && <SetupDone brains={brains} />}
      {operating && <OperatingSetup brains={brains} />}

      <div className="grid gap-7 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-7">
          {showQueue && (
            <section aria-labelledby="wait-title" className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 id="wait-title" className="text-base font-semibold tracking-[-0.01em]">
                  나를 기다리는 것
                </h2>
                {filter !== "all" && (
                  <button type="button" onClick={() => setFilter("all")} className="text-xs text-primary underline-offset-2 hover:underline">
                    {filter === "decide" ? "결정만 보는 중" : "막힘·확인 필요만 보는 중"} · 모두 보기
                  </button>
                )}
              </div>
              {queueLoading ? (
                <ListSkeleton rows={5} />
              ) : attFailed ? (
                <ErrorState error={dir.attentionError ?? new Error("기다리는 일을 새로 읽지 못했어요")} onRetry={dir.reloadAttention} />
              ) : waiting === 0 && filter === "all" ? (
                quiet === "no-project" ? (
                  <div className="surface">
                    <EmptyState
                      title="아직 프로젝트가 없어요"
                      hint="저장소를 붙이면 담당 에이전트가 새 변경·이슈·기한을 지켜보고, 사람이 볼 일만 여기로 가져와요."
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
                  {filter !== "alert" && (
                    <ListGroup title="결정" count={decideRows.length} empty={filter === "decide" ? "기다리는 결정이 없어요." : undefined}>
                      {feedRows(decideRows, true)}
                    </ListGroup>
                  )}
                  {filter !== "decide" && (
                    // 걸러 낸 화면에서도 뺀 줄(막힌 모니터링 이슈·급한 알림)이 있으면 '막힌 일이 없어요'라고 하지 않는다(리뷰 H-2)
                    <ListGroup title="막힘·확인 필요" count={waitingKnown ? blockedRows.length : undefined} empty={filter === "alert" && waitingKnown && alertRows.length === 0 && unknownRows.length === 0 && !monitoringFailed && !monitoringPending ? (where ?? "막힌 일이 없어요.") : undefined}>
                      {feedRows(blockedRows, true)}
                    </ListGroup>
                  )}
                  {filter !== "decide" && alertRows.length > 0 && <ListGroup title="확인이 필요한 알림">{feedRows(alertRows, true)}</ListGroup>}
                  {filter !== "decide" && unknownRows.length > 0 && <ListGroup title="출처 확인이 필요한 이슈">{feedRows(unknownRows, true)}</ListGroup>}
                </>
              )}
              {/* 모니터링이 만든 이슈는 거르기와 상관없이 보인다(기준선의 띠처럼, 리뷰 H-2) */}
              <MonitoringGroup waiting={waitingItems} />
            </section>
          )}
          {!showQueue && <MonitoringGroup waiting={waitingItems} />}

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
                  {unread > 0 && permit.why("change") === null && (
                    <ActionButton size="sm" variant="ghost" onAct={() => post("/api/notifications/all/read", {})} after={() => {
                      bumpChange();
                      notes.reload();
                    }} ok="모두 읽음으로 표시했어요">
                      <Bell /> 모두 읽음 <span className="tnum text-muted-foreground">{unread}</span>
                    </ActionButton>
                  )}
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

        <aside className="min-w-0 space-y-6" aria-label="사이드 패널">
          <Section id="crew-title" title="담당 에이전트" action={<a href="#/org" className="text-xs text-muted-foreground hover:text-foreground">조직도 →</a>}>
            {/* 읽는 중에는 '없어요'를 단정하지 않는다 - 빈 상태가 잠깐 그려지면 그 안의 단추가 모델 목록을 한 번 더 읽었다 */}
            {!dir.ready ? (
              // 못 읽은 것은 읽는 중과 다르다 - 뼈대만 끝없이 남기지 않고 다시 읽는 길을 준다
              dir.readyError ? <ErrorState error={dir.readyError} onRetry={dir.reloadDirectory} /> : <ListGroup><ListSkeleton rows={3} /></ListGroup>
            ) : activeAgents.length === 0 ? (
              <div className="surface px-3 py-1">
                <HomeAgentEmpty brains={brains} why={agentWhy} />
              </div>
            ) : (
              <ListGroup>
                {activeAgents.slice(0, 8).map((a) => {
                  const mood = dir.moodOf(a);
                  return <ListRow key={a.id} href={`#/agents/${encodeURIComponent(a.id)}`} icon={<span className="mascot-still"><Mascot look={a.look} seed={a.id} mood={mood} size={20} /></span>} title={a.name} meta={MOOD_TEXT[mood]} />;
                })}
              </ListGroup>
            )}
          </Section>
          <Section id="proj-title" title="프로젝트" action={<a href="#/projects" className="text-xs text-muted-foreground hover:text-foreground">모두 →</a>}>
            {dir.projects.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">아직 없어요.</p>
            ) : (
              <ListGroup>
                {dir.projects.slice(0, 6).map((p) => {
                  const open = (att?.items ?? []).filter((i) => i.projectId === p.id).length;
                  return (
                    <ListRow
                      key={p.id}
                      href={`#/projects/${encodeURIComponent(p.id)}`}
                      icon={<FolderGit2 className="size-4 text-muted-foreground" aria-hidden="true" />}
                      title={p.name}
                      meta={`${MODE[p.mode] ?? p.mode} · 저장소 ${p.repos.length}`}
                      badges={open > 0 ? <Tone tone="brand">{open}</Tone> : undefined}
                    />
                  );
                })}
              </ListGroup>
            )}
          </Section>
        </aside>
      </div>
    </div>
  );
}
