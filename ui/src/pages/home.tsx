// 홈 — 인사·오늘 요약·궤도 그림, 그 아래 담당 에이전트들이 올리는 소식 피드.
// 피드 맨 위는 "나를 기다리는 것"(결정·적용 대기·빈틈·막힘·경보 — /api/attention), 그 아래는 알림·실행 소식이 시간순.
// 결정 자체는 카드를 끝까지 본 화면에서만 한다(본 화면 해시) — 피드 카드는 그 화면으로 데려간다.
import { useMemo, useState } from "react";
import { useQueryState } from "@/hooks/use-route";
import { ArrowRight, Bell, CheckCheck, CircleAlert, FolderGit2, Gavel, Sparkles, TriangleAlert, Zap } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActionButton, AgentEmpty, EmptyState, IdChip, Notice, StateBadge, Tone, When, Why, WRAP_TABS } from "@/components/common";
import { quietLead } from "@/lib/empty";
import { FirstSetup, OperatingSetup } from "@/components/first-setup";
import { Mascot } from "@/components/mascot";
import { OrbitHero } from "@/components/orbit-hero";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir, type Directory } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { post } from "@/lib/api";
import { greeting, localizeTimes } from "@/lib/format";
import { showFirstSetup } from "@/lib/setup";
import { agentIdOfHref, inAppHref } from "@/lib/route";
import { ANSWER, ATTENTION, MODE, SEVERITY, type ToneName } from "@/lib/labels";
import { staleTextKnown } from "@/lib/decision";
import { codeIn, hideCodes, runKindLabel, runLine, runNewsTitle } from "@/lib/run-text";
import { type EstopCtx, liftSteps, nextSteps, titledByWhy, type NextStep } from "@/lib/plain";
import { feedMotion, repeatsAuthor } from "@/lib/feed-motion";
import { NOTE_PAGE, canLoadMoreNotes, notesQuery } from "@/lib/note-page";
import { bumpChange, openCreate, sessionChangeStore, sessionStore, useStore } from "@/lib/store";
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
  verb: string;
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
  return hideCodes(i.why);
}

/** 피드의 '나를 기다리는 것' 줄을 종류별로 — 요약 칩과 탭이 같은 수를 보인다. */
export function feedCounts(feed: readonly Pick<FeedItem, "attKind">[]): Record<AttentionItem["kind"], number> {
  const c: Record<AttentionItem["kind"], number> = { decide: 0, apply: 0, gap: 0, blocked: 0, alert: 0 };
  for (const x of feed) if (x.attKind !== undefined) c[x.attKind] += 1;
  return c;
}

function buildFeed(dir: Directory, notes: Notification[], estop?: EstopCtx): FeedItem[] {
  const att = dir.attention?.items ?? [];
  const monitoringHrefs = new Set([...dir.work, ...(dir.monitoringWork ?? [])].filter((w) => w.externalRef?.startsWith("observe:")).map((w) => `#/work/${encodeURIComponent(w.id)}`));
  // 읽지 않은 경고 알림은 /api/attention 에도 들어온다 — 알림 칸에서 한 번만 보이게 겹친 줄은 뺀다(같은 알림 id 로 — 빈 본문의 이유 줄은 서버가 쉬운 말로 채워 글자로는 못 가른다, ORB-324).
  const noteIds = new Set(notes.map((n) => n.id));
  const items: FeedItem[] = att
    .filter((i) => !monitoringHrefs.has(i.href))
    .filter((i) => i.notificationId === undefined || !noteIds.has(i.notificationId))
    .map((i: AttentionItem, idx) => {
      const meta = ATTENTION[i.kind]!;
      const href = inAppHref(i.href);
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
        ...(() => {
          // 실행 보류의 사유 코드(admission:no_isolated_executor·BUDGET_HARD: …) — 표지와 다음 길(ORB-291)
          const code = i.run ? (runLine(i.run).reasonCode ?? codeIn(i.run.outcome) ?? codeIn(i.run.error)) : codeIn(i.why);
          return { code, steps: stepsOf(code, i.projectId, href, estop) };
        })(),
        verb: i.href.startsWith("#/work/") ? "이슈 보기" : i.href.startsWith("#/agents/") ? "에이전트 보기" : meta.verb,
      } satisfies FeedItem;
    });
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
      verb: "열어 보기",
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
      tone: r.status === "running" ? "info" : r.status === "succeeded" ? "ok" : r.status === "failed" ? "bad" : "muted",
      at: r.endedAt ?? r.startedAt,
      author: agent ? { kind: "agent", agent } : { kind: "system" },
      projectId: r.projectId,
      title: runNewsTitle(what, r.status),
      body: line.reason ? `${line.text} - ${line.reason}` : line.text,
      href: r.agentId ? `#/agents/${encodeURIComponent(r.agentId)}` : "#/runs",
      verb: r.agentId ? "에이전트 보기" : "실행 기록",
      run: r,
    });
  }
  const news = items.filter((i) => i.group === "news").sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...items.filter((i) => i.group === "attention"), ...news];
}

const STRIPE: Record<ToneName, string> = {
  brand: "before:bg-primary",
  warn: "before:bg-warn",
  bad: "before:bg-bad",
  ok: "before:bg-ok",
  info: "before:bg-info",
  muted: "before:bg-border",
};

const authorKey = (it: FeedItem): string => (it.author.kind === "agent" ? it.author.agent.id : it.author.kind === "person" ? `person:${it.author.id}` : "system");

/** still: 오브를 움직이지 않는다 · repeat: 앞 카드와 같은 에이전트라 표정 없이(ORB-266 S024). */
function FeedCard({ item, still = false, repeat = false }: { item: FeedItem; still?: boolean; repeat?: boolean }) {
  const dir = useDir();
  const canChange = usePermit().why("change") === null; // viewer 는 읽음 표시도 못 바꾼다(서버가 막음, ORB-244)
  const project = dir.projectOf(item.projectId);
  const a = item.author;
  const mood = a.kind === "agent" ? dir.moodOf(a.agent) : "idle";
  const face = repeat ? "idle" : mood;
  return (
    <article
      className={cn(
        "surface lift relative flex gap-3.5 overflow-hidden p-4 pl-5 before:absolute before:inset-y-3 before:left-0 before:w-1 before:rounded-r-full sm:gap-4 sm:px-5 sm:pl-6",
        STRIPE[item.tone],
      )}
    >
      <div className={cn("shrink-0 pt-0.5", still && "mascot-still")}>{a.kind === "agent" ? <Mascot look={a.agent.look} seed={a.agent.id} mood={face} size={42} /> : a.kind === "person" ? <span aria-hidden="true" className="flex size-[42px] items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{a.name.slice(0, 2).toUpperCase()}</span> : <Mascot seed="orbit" system size={42} />}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-[13px] font-semibold">{a.kind === "agent" ? a.agent.name : a.kind === "person" ? `${a.name} 님` : "Orbit"}</span>
          {a.kind === "agent" && <span className="text-muted-foreground">{MOOD_TEXT[mood]}</span>}
          {project && (
            <a href={`#/projects/${encodeURIComponent(project.id)}`} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-muted-foreground hover:text-foreground">
              <FolderGit2 className="size-3" aria-hidden="true" />
              {project.name}
            </a>
          )}
          {item.at && <When iso={item.at} className="text-xs" />}
          <span className="ml-auto flex items-center gap-1.5">
            {item.unread && <span className="size-2 rounded-full bg-primary" aria-label="읽지 않음" />}
            {item.run ? <StateBadge k={item.run.status} /> : <Tone tone={item.tone}>{item.sym && <span aria-hidden="true">{item.sym}</span>}{item.label}</Tone>}
          </span>
        </div>
        <h3 className="mt-1.5 text-[15px] leading-snug font-semibold text-pretty">{item.title}</h3>
        {item.body && <p className="mt-1 line-clamp-3 text-sm text-pretty text-muted-foreground">{localizeTimes(item.body)}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {item.href && (
            <Button asChild size="sm" variant={item.group === "attention" && item.filter === "decide" ? "default" : "secondary"} className="rounded-full">
              <a href={item.href}>
                {item.verb}
                <ArrowRight data-icon="inline-end" />
              </a>
            </Button>
          )}
          {canChange && item.unread && item.notificationId && (
            <ActionButton size="sm" variant="ghost" className="rounded-full" onAct={() => post(`/api/notifications/${encodeURIComponent(item.notificationId!)}/read`, {})} after={bumpChange}>
              <CheckCheck /> 읽음
            </ActionButton>
          )}
          {item.steps?.map((x) => (
            <Button key={x.href} asChild size="sm" variant="outline" className="rounded-full">
              <a href={x.href}>{x.text}</a>
            </Button>
          ))}
          {item.code && <span className="font-mono text-[11px] text-muted-foreground/70">{item.code}</span>}
          {item.run && item.run.costUsd !== null && <span className="tnum text-xs text-muted-foreground">비용 ${item.run.costUsd.toFixed(4)}</span>}
          {item.run && <IdChip id={item.run.id} max="7rem" />}
        </div>
      </div>
    </article>
  );
}

function SummaryPill({ icon: I, n, label, tone, active, onClick }: { icon: typeof Gavel; n: number; label: string; tone: ToneName; active?: boolean; onClick?: () => void }) {
  const toneCls: Record<ToneName, string> = {
    brand: "text-primary bg-secondary",
    bad: "text-bad bg-bad-soft",
    warn: "text-warn bg-warn-soft",
    info: "text-info bg-info-soft",
    ok: "text-ok bg-ok-soft",
    muted: "text-muted-foreground bg-muted",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-2xl border border-transparent bg-card/80 py-2 pr-4 pl-2 text-left shadow-[var(--shadow-soft)] ring-1 ring-[var(--surface-ring)] backdrop-blur transition-all hover:-translate-y-0.5",
        n === 0 && "opacity-70",
        active && "ring-2 ring-primary/50",
      )}
    >
      <span className={cn("flex size-9 items-center justify-center rounded-xl", toneCls[n > 0 ? tone : "muted"])}>
        <I className="size-[18px]" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="tnum text-lg font-bold">{n}</span>
        {/* 좁은 폭(360 두 칸 격자)에서는 띄어쓰기에서 접는다 — nowrap 이면 '막힘·빈틈 15 · 경보 55' 가 칩 테두리 밖으로 나갔다(ORB-325 2) */}
        <span className="text-[11px] break-keep text-muted-foreground sm:whitespace-nowrap">{label}</span>
      </span>
    </button>
  );
}

const FILTERS = ["all", "decide", "alert", "run", "notice"] as const;
type Filter = (typeof FILTERS)[number];

export function HomePage() {
  const dir = useDir();
  const permit = usePermit();
  const session = useStore(sessionStore);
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
  const shown = filter === "all" ? feed : feed.filter((f) => f.filter === filter);
  const authors = shown.map(authorKey);
  const motion = feedMotion(authors);
  const count = (f: Filter) => feed.filter((x) => x.filter === f).length;
  const unread = (notes.data?.notifications ?? []).filter((n) => n.readAt === null).length;
  // 요약 칩 수는 탭과 같은 피드에서 센다 — 알림 칸과 겹쳐 빠진 경보까지 /api/attention 수로 세면 칩(66)과 탭(50)이 달랐다(ORB-317 Z-12).
  const c = feedCounts(feed); // GUARD:orb317-chip-feed
  const total = att?.items.length ?? 0;
  const crew = dir.agents.filter((a) => a.status !== "retired");
  const monitoringCount = dir.workCounts?.monitoring ?? dir.work.filter((w) => w.externalRef?.startsWith("observe:") && w.status !== "done" && w.status !== "cancelled").length;
  // 다른 탭에서 로그인이 바뀌었으면 옛 이름으로 인사하지 않는다(ORB-245).
  const changed = useStore(sessionChangeStore) !== null;
  const name = session?.person.name ?? "";
  const loading = !dir.ready || att === undefined;
  const feedLoading = loading || ((feedRuns.loading || notes.loading) && shown.length === 0);
  const feedError = feedRuns.error ?? notes.error;

  return (
    <div className="space-y-8">
      <section className="relative overflow-hidden rounded-[24px] bg-card/60 p-6 shadow-[var(--shadow-soft)] ring-1 ring-[var(--surface-ring)] backdrop-blur-sm sm:p-8" aria-labelledby="hello">
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full bg-[radial-gradient(circle,rgb(255_111_181/0.18),transparent_65%)]" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-10 size-72 rounded-full bg-[radial-gradient(circle,rgb(124_92_255/0.16),transparent_65%)]" />
        <div className="relative flex flex-col-reverse items-center gap-6 md:flex-row md:items-center md:justify-between">
          <div className="w-full min-w-0 md:max-w-xl">
            <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1 text-xs font-semibold text-secondary-foreground">
              <Sparkles className="size-3.5" aria-hidden="true" /> 오늘의 궤도
            </p>
            <h1 id="hello" className="text-[26px] leading-tight font-extrabold tracking-tight text-balance sm:text-[32px]">
              {changed ? <>{greeting()} - 로그인 {IDENTITY_CHECK}</> : <>{greeting()}, <span className="text-brand">{name}</span>님</>}
            </h1>
            <p className="mt-2 text-sm text-pretty text-muted-foreground sm:text-[15px]">
              {loading
                ? "에이전트들 소식을 모으는 중이에요…"
                : total === 0
                  ? quietLead(dir.agents.length)
                  : `사람이 볼 일이 ${total}건 있어요 - 위에서부터 차례로 보면 돼요.`}
              {!loading && (
                <span className="mt-1 block text-xs">
                  프로젝트 {att?.summary.projects ?? 0}개 · 담당 에이전트 {att?.summary.agents ?? 0}명
                </span>
              )}
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap">
              <SummaryPill icon={Gavel} n={c.decide + c.apply} label={`결정 ${c.decide} · 적용 대기 ${c.apply}`} tone="brand" active={filter === "decide"} onClick={() => setFilter(filter === "decide" ? "all" : "decide")} />
              {/* 막힘·빈틈·경보는 피드에서 한 거르기('막힘·경보' 탭)라 칩도 하나 — 따로 두면 하나를 눌러도 둘 다 눌린 모양이 됐다(ORB-301). */}
              <SummaryPill icon={c.alert > 0 ? CircleAlert : TriangleAlert} n={c.gap + c.blocked + c.alert} label={`막힘·미확인 항목 ${c.gap + c.blocked} · 알림 ${c.alert}`} tone={c.alert > 0 ? "bad" : "warn"} active={filter === "alert"} onClick={() => setFilter(filter === "alert" ? "all" : "alert")} />
              <SummaryPill icon={Zap} n={att?.summary.running ?? 0} label="일하는 중" tone="info" active={filter === "run"} onClick={() => setFilter(filter === "run" ? "all" : "run")} />
            </div>
          </div>
          <div className="hidden sm:block">
            <OrbitHero me={name || "나"} agents={crew} moodOf={dir.moodOf} size={252} />
          </div>
          <div className="sm:hidden">
            <OrbitHero me={name || "나"} agents={crew} moodOf={dir.moodOf} size={200} />
          </div>
        </div>
      </section>

      {showFirstSetup(dir) && <FirstSetup />}
      {dir.ready && !showFirstSetup(dir) && dir.projects.some((p) => !p.archived && p.mode === "sm") && <OperatingSetup />}
      {monitoringCount > 0 && (
        <section className="surface flex flex-wrap items-center justify-between gap-3 p-4" aria-label="모니터링 이슈">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">모니터링 이슈 {monitoringCount}개</h2>
            <p className="mt-1 text-xs text-muted-foreground">이슈 상세의 「상태 바꾸기」에서 완료 또는 취소하면 닫혀요.</p>
          </div>
          <Button asChild size="sm" className="rounded-full"><a href="#/work?monitoring=1">이슈에서 보기</a></Button>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
        <section aria-labelledby="feed-title" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 id="feed-title" className="text-lg font-bold">
              에이전트 소식
            </h2>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {liveChannels.length > 0 && (
                <span className="tnum text-xs text-muted-foreground" title="켜진 알림 채널을 합친 오늘 알림 발송 수와 상한이에요">
                  오늘 알림 발송 {liveChannels.reduce((n, c) => n + c.today.nonUrgentSent, 0)}/{liveChannels.reduce((n, c) => n + c.today.cap, 0)}
                </span>
              )}
              {unread > 0 && permit.why("change") === null && (
                <ActionButton size="sm" variant="ghost" className="rounded-full" onAct={() => post("/api/notifications/all/read", {})} after={() => {
                  bumpChange();
                  notes.reload();
                }} ok="모두 읽음으로 표시했어요">
                  <Bell /> 모두 읽음 <span className="tnum text-muted-foreground">{unread}</span>
                </ActionButton>
              )}
            </div>
          </div>
          <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)} className="mb-4">
            <TabsList className={WRAP_TABS}>
              <TabsTrigger value="all">전체 {feed.length}</TabsTrigger>
              <TabsTrigger value="decide">결정 {count("decide")}</TabsTrigger>
              <TabsTrigger value="alert">막힘·알림 {count("alert")}</TabsTrigger>
              <TabsTrigger value="notice">알림 {count("notice")}</TabsTrigger>
              <TabsTrigger value="run">Run 기록 {count("run")}</TabsTrigger>
            </TabsList>
          </Tabs>
          {feedRuns.error && <Notice tone="bad">실행 기록을 읽지 못했어요.
            <Button size="sm" variant="ghost" aria-label="실행 기록 다시 시도" onClick={feedRuns.reload}>다시 시도</Button>
          </Notice>}
          {notes.error && <Notice tone="bad">알림을 읽지 못했어요.
            <Button size="sm" variant="ghost" aria-label="알림 다시 시도" onClick={notes.reload}>다시 시도</Button>
          </Notice>}
          {feedLoading ? (
            <div className="space-y-3" aria-busy={true}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="surface flex gap-4 p-5">
                  <div className="shimmer size-11 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <div className="shimmer h-3 w-40 rounded" />
                    <div className="shimmer h-4 w-3/4 rounded" />
                    <div className="shimmer h-3 w-1/2 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : feedError && shown.length === 0 ? null : (att?.summary.projects ?? 0) === 0 && feed.length === 0 ? (
            <div className="surface">
              <EmptyState
                title="아직 프로젝트가 없어요"
                hint="저장소를 붙이면 담당 에이전트가 새 변경·이슈·기한을 지켜보고, 사람이 볼 일만 여기로 가져와요."
                action={
                  permit.canCreate("repo") ? (
                    <Button className="rounded-full" onClick={() => openCreate("repo")}>
                      <FolderGit2 /> 저장소 붙이기
                    </Button>
                  ) : (
                    <Why why={permit.whyCreate("repo")} />
                  )
                }
              />
            </div>
          ) : shown.length === 0 ? (
            <div className="surface">
              <EmptyState title={filter === "all" ? "지금은 할 일이 없어요" : "이 칸은 비어 있어요"} hint="에이전트가 깨진 검사·멈춘 실행·만료·예산·SLA 를 여기에 알려요." />
            </div>
          ) : (
            <div className="stagger space-y-3">
              {shown.map((it, i) => (
                <FeedCard key={it.key} item={it} still={!motion[i]} repeat={repeatsAuthor(authors, i)} />
              ))}
            </div>
          )}
          {canLoadMoreNotes(notes.data?.notifications.length ?? 0, noteLimit) && (
            <div className="mt-3 flex justify-center">
              <Button type="button" variant="ghost" size="sm" className="rounded-full" data-testid="feed-more" onClick={() => setNoteLimit((n) => n + NOTE_PAGE)}>
                알림 {NOTE_PAGE}건 더 보기
              </Button>
            </div>
          )}
        </section>

        <aside className="min-w-0 space-y-6" aria-label="사이드 패널">
          <section className="surface p-5" aria-labelledby="crew-title">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="crew-title" className="text-[15px] font-semibold">
                담당 에이전트
              </h2>
              <a href="#/org" className="text-xs text-muted-foreground hover:text-foreground">
                조직도 →
              </a>
            </div>
            {crew.length === 0 ? (
              <AgentEmpty why={permit.whyCreate("agent")} />
            ) : (
              <ul className="grid grid-cols-2 gap-2">
                {crew.slice(0, 8).map((a) => {
                  const mood = dir.moodOf(a);
                  return (
                    <li key={a.id}>
                      <a href={`#/agents/${encodeURIComponent(a.id)}`} className="flex flex-col items-center gap-1 rounded-2xl bg-muted/50 px-2 py-3 text-center transition-colors hover:bg-accent">
                        <Mascot look={a.look} seed={a.id} mood={mood} size={44} />
                        <span className="w-full truncate text-[13px] font-semibold" title={a.name}>{a.name}</span>
                        <span className="w-full truncate text-[11px] text-muted-foreground" title={MOOD_TEXT[mood]}>{MOOD_TEXT[mood]}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section className="surface p-5" aria-labelledby="proj-title">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="proj-title" className="text-[15px] font-semibold">
                프로젝트
              </h2>
              <a href="#/projects" className="text-xs text-muted-foreground hover:text-foreground">
                모두 →
              </a>
            </div>
            {dir.projects.length === 0 ? (
              <p className="text-sm text-muted-foreground">아직 없어요.</p>
            ) : (
              <ul className="space-y-1">
                {dir.projects.slice(0, 6).map((p) => {
                  const lead = dir.leadOf(p.id);
                  const open = (att?.items ?? []).filter((i) => i.projectId === p.id).length;
                  return (
                    <li key={p.id}>
                      <a href={`#/projects/${encodeURIComponent(p.id)}`} className="flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors hover:bg-muted">
                        {lead ? <Mascot look={lead.look} seed={lead.id} mood={dir.moodOf(lead)} size={30} /> : <span className="flex size-[30px] items-center justify-center rounded-full bg-muted"><FolderGit2 className="size-4 text-muted-foreground" /></span>}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium" title={p.name}>{p.name}</span>
                          <span className="block truncate text-[11px] text-muted-foreground" title={`${MODE[p.mode] ?? p.mode} · 저장소 ${p.repos.length}`}>
                            {MODE[p.mode] ?? p.mode} · 저장소 {p.repos.length}
                          </span>
                        </span>
                        {open > 0 && <Tone tone="brand">{open}</Tone>}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
