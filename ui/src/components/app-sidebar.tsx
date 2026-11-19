// 왼쪽 사이드바 — 묶음(오늘·일·조직·설정)과 개수 뱃지, 담당 에이전트 미니 목록, 내 정보.
// 좁은 화면(768px 아래)에서는 shadcn Sidebar 가 시트(Sheet)로 바뀐다.
import type { ComponentType, ReactNode } from "react";
import { Activity, Bot, BrainCircuit, FolderGit2, Headset, HeartPulse, History, House, ListTodo, Lock, NotebookPen, Send, Server, Sparkles, Stamp, Target, Users, Wallet } from "lucide-react";
import { Ticket } from "lucide-react";
import { cn } from "cn";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { OrbitLogo } from "@/components/brand";
import { Mascot, PersonAvatar } from "@/components/mascot";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { useApi } from "@/hooks/use-api";
import { useRoute } from "@/hooks/use-route";
import type { Agent, Approval, Attention, WorkItem } from "@/lib/types";
import { PERSON_ROLE } from "@/lib/labels";
import { sessionChangeStore, sessionStore, useStore } from "@/lib/store";
import { IDENTITY_CHECK } from "@/lib/session-change";

type Item = { key: string; label: string; href: string; icon: ComponentType<{ className?: string }>; routes: string[] };
type Group = { label: string; items: Item[] };

export const NAV: Group[] = [
  {
    label: "오늘",
    items: [
      { key: "home", label: "홈", href: "#/", icon: House, routes: ["home"] },
      { key: "approvals", label: "승인 카드", href: "#/approvals", icon: Stamp, routes: ["approvals", "approval"] },
    ],
  },
  {
    label: "일",
    items: [
      { key: "projects", label: "프로젝트", href: "#/projects", icon: FolderGit2, routes: ["projects", "project", "repo"] },
      { key: "work", label: "이슈", href: "#/work", icon: ListTodo, routes: ["work", "workItem"] },
      { key: "goals", label: "목표", href: "#/goals", icon: Target, routes: ["goals"] },
      { key: "sism", label: "SI/SM", href: "#/sism", icon: Headset, routes: ["sism"] },
      { key: "trackers", label: "트래커", href: "#/trackers", icon: Ticket, routes: ["trackers"] },
      { key: "observe", label: "모니터링", href: "#/observe", icon: Activity, routes: ["observe"] },
    ],
  },
  {
    label: "조직",
    items: [
      { key: "org", label: "에이전트·조직도", href: "#/org", icon: Bot, routes: ["org", "agent"] },
      { key: "runs", label: "실행 기록", href: "#/runs", icon: History, routes: ["runs"] },
      { key: "heartbeat", label: "하트비트", href: "#/heartbeat", icon: HeartPulse, routes: ["heartbeat"] },
      { key: "brains", label: "모델", href: "#/brains", icon: BrainCircuit, routes: ["brains"] },
      { key: "memory", label: "메모리", href: "#/memory", icon: NotebookPen, routes: ["memory"] },
      { key: "skills", label: "스킬", href: "#/skills", icon: Sparkles, routes: ["skills"] },
    ],
  },
  {
    label: "설정",
    items: [
      { key: "settings", label: "사람·기록", href: "#/settings", icon: Users, routes: ["settings"] },
      { key: "budget", label: "예산", href: "#/budget", icon: Wallet, routes: ["budget"] },
      { key: "exec", label: "실행 환경", href: "#/exec", icon: Server, routes: ["exec"] },
      { key: "channels", label: "알림 채널", href: "#/channels", icon: Send, routes: ["channels"] },
    ],
  },
];

export function navLabelOf(route: string): string {
  for (const g of NAV) for (const i of g.items) if (i.routes.includes(route)) return i.label;
  return "";
}

function Count({ n, tone, label }: { n: number | undefined; tone: "brand" | "muted"; label: string }) {
  if (n === undefined || n <= 0) return null;
  return (
    <SidebarMenuBadge
      aria-label={label}
      className={cn(
        "top-1.5! tnum rounded-sm px-1.5 text-xs font-medium",
        tone === "brand" && "bg-primary text-primary-foreground!",
        tone === "muted" && "text-subtle-foreground!",
      )}
    >
      {n}
    </SidebarMenuBadge>
  );
}

export function AppSidebar() {
  const route = useRoute();
  const dir = useDir();
  const session = useStore(sessionStore);
  const changed = useStore(sessionChangeStore) !== null;
  const { setOpenMobile, isMobile } = useSidebar();
  // Directory keeps old values on errors but does not expose their read status.
  // Count badges need the actual result so a failed refresh hides stale numbers too.
  const attention = useApi<Attention>("/api/attention");
  const approvals = useApi<{ approvals: Approval[] }>("/api/approvals?status=open&status=answered");
  const work = useApi<{ items: WorkItem[]; counts?: { open: number; blocked: number } }>("/api/work");
  const agents = useApi<{ agents: Agent[] }>("/api/agents?all=1");
  const att = attention.error === null && !changed ? attention.data : undefined;
  const approvalCount = approvals.error === null && !changed ? approvals.data?.approvals.length : undefined;
  const workData = work.error === null && !changed ? work.data : undefined;
  const blockedWork = workData?.counts?.blocked ?? workData?.items.filter((w) => w.status === "blocked").length;
  const openWork = workData?.counts?.open ?? workData?.items.filter((w) => w.status !== "done" && w.status !== "cancelled").length;
  const heldAgents = agents.error === null && !changed ? agents.data?.agents.filter((a) => a.status !== "retired" && a.holds.length > 0).length : undefined;
  const counts: Record<string, ReactNode> = {
    home: <Count n={att?.items.length} tone="brand" label={`볼 일 ${att?.items.length}건`} />,
    approvals: <Count n={approvalCount} tone="brand" label={`열린 승인 카드 ${approvalCount}장`} />,
    projects: <Count n={att?.summary.projects} tone="muted" label={`프로젝트 ${att?.summary.projects}개`} />,
    work: <Count n={openWork} tone="muted" label={`열린 이슈 ${openWork}건${blockedWork !== undefined && blockedWork > 0 ? ` · 막힌 이슈 ${blockedWork}건` : ""}`} />,
    org: <Count n={heldAgents} tone="muted" label={`멈춘 에이전트 ${heldAgents}`} />,
    runs: <Count n={att?.summary.running} tone="muted" label={`실행 중 ${att?.summary.running}건`} />,
  };
  const crew = dir.agents.filter((a) => a.status !== "retired").slice(0, 6);
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <Sidebar variant="inset" collapsible="icon" aria-label="주 메뉴">
      <SidebarHeader className="pt-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild className="h-auto min-h-10 py-1 hover:bg-transparent active:bg-transparent">
              <a href="#/" onClick={close} aria-label="Orbit 홈">
                <OrbitLogo size={32} />
                <span className="flex min-w-0 flex-col leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="text-base font-semibold tracking-[-0.01em]">Orbit</span>
                  <span className="truncate text-xs text-muted-foreground" title="내 프로젝트를 도는 에이전트들">내 프로젝트를 도는 에이전트들</span>
                </span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="thin-scroll">
        {NAV.map((g) => (
          <SidebarGroup key={g.label} className="py-1">
            <SidebarGroupLabel className="text-xs font-medium text-subtle-foreground">{g.label}</SidebarGroupLabel>
            <SidebarMenu>
              {g.items.map((it) => {
                const active = it.routes.includes(route.name);
                const I = it.icon;
                return (
                  <SidebarMenuItem key={it.key}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      tooltip={it.label}
                      className={cn(
                        "h-8 rounded-md text-[13px] font-medium",
                        active && "bg-sidebar-accent! text-sidebar-accent-foreground!",
                      )}
                    >
                      <a href={it.href} onClick={close} aria-current={active ? "page" : undefined}>
                        <I className={cn(active ? "text-sidebar-accent-foreground" : "text-muted-foreground")} />
                        <span>{it.label}</span>
                      </a>
                    </SidebarMenuButton>
                    {counts[it.key]}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
        {crew.length > 0 && (
          <SidebarGroup className="py-1 group-data-[collapsible=icon]:hidden">
            <SidebarGroupLabel className="text-xs font-medium text-subtle-foreground">담당 에이전트</SidebarGroupLabel>
            <ul className="flex flex-col gap-0.5">
              {crew.map((a) => {
                const mood = dir.moodOf(a);
                return (
                  <li key={a.id}>
                    <a
                      href={`#/agents/${encodeURIComponent(a.id)}`}
                      onClick={close}
                      className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] leading-[18px] transition-colors hover:bg-sidebar-accent"
                    >
                      <Mascot look={a.look} seed={a.id} mood={mood} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium" title={a.name}>{a.name}</span>
                        <span className="block truncate text-xs text-muted-foreground" title={MOOD_TEXT[mood]}>{MOOD_TEXT[mood]}</span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        {session && (
          <div className="flex items-center gap-2.5 p-2 group-data-[collapsible=icon]:p-0">
            {/* 다른 탭에서 로그인이 바뀌었으면 옛 이름·역할 대신 '확인 필요'(ORB-245) */}
            <PersonAvatar name={changed ? "?" : session.person.name} size={32} />
            <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
              <div className="truncate text-sm font-semibold" title={changed ? IDENTITY_CHECK : session.person.name}>{changed ? IDENTITY_CHECK : session.person.name}</div>
              <div className="truncate text-xs text-muted-foreground" title={changed ? "다른 탭에서 로그인이 바뀌었어요" : (PERSON_ROLE[session.person.role] ?? session.person.role)}>{changed ? "다른 탭에서 로그인이 바뀌었어요" : (PERSON_ROLE[session.person.role] ?? session.person.role)}</div>
            </div>
          </div>
        )}
        <p className="flex items-center gap-1.5 px-2 pb-1 text-xs text-subtle-foreground group-data-[collapsible=icon]:hidden">
          <Lock className="size-3" aria-hidden="true" />
          <span className="truncate">
            Orbit {session?.version ?? ""} · 이 PC 에서만 열려요
          </span>
        </p>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
