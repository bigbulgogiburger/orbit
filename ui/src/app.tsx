// 화면 뼈대 — 사이드바 + 위쪽 막대 + 본문(해시 길 → 페이지). 실시간: /api/events(SSE)가 "무엇이 바뀌었다"를 알리면 데이터 훅이 다시 읽는다.
import { useEffect, type ReactNode } from "react";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppSidebar, navLabelOf } from "@/components/app-sidebar";
import { CommandPalette } from "@/components/command-palette";
import { CreateDialogs } from "@/components/create-dialogs";
import { PageHeader } from "@/components/common";
import { DeployWizardPage } from "@/components/deploy-wizard";
import { ErrorBoundary } from "@/components/error-boundary";
import { SessionBanner } from "@/components/session-banner";
import { Toaster } from "@/components/toaster";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { DirectoryProvider } from "@/hooks/use-directory";
import { useRoute, type RouteMatch } from "@/hooks/use-route";
import { rangeProblemOf, repoRangeOf } from "@/lib/decision";
import { runFocusOf } from "@/lib/route";
import { restoreAgentChat } from "@/lib/store";
import { HomePage } from "@/pages/home";
import { ApprovalPage, ApprovalsPage } from "@/pages/approvals";
import { ProjectPage, ProjectsPage } from "@/pages/projects";
import { RepoPage } from "@/pages/repo";
import { branchOk } from "@/lib/deploy-text";
import { WorkItemPage, WorkPage } from "@/pages/work";
import { workFilterOf } from "@/lib/goal-work";
import { GoalsPage } from "@/pages/goals";
import { AgentPage, OrgPage } from "@/pages/org";
import { RunsPage } from "@/pages/runs";
import { HeartbeatPage } from "@/pages/heartbeat";
import { BrainsPage } from "@/pages/brains";
import { SettingsPage } from "@/pages/settings";
import { BudgetPage } from "@/pages/budget";
import { MemoryPage } from "@/pages/memory";
import { SkillDraftPage } from "@/pages/skill-draft";
import { SkillsPage } from "@/pages/skills";
import { SismPage } from "@/pages/sism";
import { ExecPage } from "@/pages/exec";
import { ExecAddPage } from "@/pages/exec-add";
import { ChannelsPage } from "@/pages/channels";
import { TrackersPage } from "@/pages/trackers";
import { ObservePage } from "@/pages/observe";
import { ObserveAddPage } from "@/pages/observe-wizard";
import { ObserveTemplatePage } from "@/pages/observe-template";

const TITLES: Record<string, string> = {
  observeAdd: "모니터링",
  execAdd: "실행 환경",
  home: "홈",
  approval: "승인 카드",
  project: "프로젝트",
  repo: "프로젝트",
  skillDraft: "스킬 만들기",
  workItem: "이슈",
  agent: "에이전트·조직도",
  notFound: "없는 화면",
};

function titleOf(r: RouteMatch): string {
  return TITLES[r.name] ?? navLabelOf(r.name) ?? "";
}

function NotFound() {
  return (
    <div className="space-y-7">
      <PageHeader title="없는 화면" description="주소가 바뀌었거나 지워진 대상일 수 있어요." />
      <Button asChild>
        <a href="#/">홈으로</a>
      </Button>
    </div>
  );
}

function pageOf(r: RouteMatch): ReactNode {
  const p = r.params;
  switch (r.name) {
    case "observe": return r.query.get("source")
      ? <ObserveTemplatePage sourceId={r.query.get("source")!} draftId={r.query.get("draft")} />
      : <ObservePage />;
    case "observeAdd": return <ObserveAddPage query={r.query} />;
    case "home":
      return <HomePage />;
    case "approvals":
      return <ApprovalsPage />;
    case "approval":
      return <ApprovalPage id={p.id!} />;
    case "projects":
      return <ProjectsPage />;
    case "project":
      return r.query.get("deploy") === "add"
        ? <DeployWizardPage projectId={p.id!} targetId={r.query.get("deployTarget")} requestedStep={r.query.get("step")} />
        : <ProjectPage id={p.id!} />;
    case "repo":
      return <RepoPage id={p.id!} root={p.root!} range={repoRangeOf(r.query.get("head"), r.query.get("base"))} rangeProblem={rangeProblemOf(r.query.get("head"), r.query.get("base"))} initialTarget={branchOk(r.query.get("target")) ? r.query.get("target")! : ""} />;
    case "work":
      return <WorkPage {...workFilterOf(r.query)} />;
    case "workItem":
      return <WorkItemPage id={p.id!} />;
    case "goals":
      return <GoalsPage />;
    case "org":
      return <OrgPage presetProject={r.query.get("project") ?? ""} />;
    case "agent":
      return <AgentPage id={p.id!} />;
    case "runs":
      return <RunsPage key={r.query.get("project") ?? ""} focus={runFocusOf(r.query)} project={r.query.get("project") ?? ""} />;
    case "heartbeat":
      return <HeartbeatPage />;
    case "brains":
      return <BrainsPage />;
    case "settings":
      return <SettingsPage />;
    case "budget":
      return <BudgetPage />;
    case "memory":
      return <MemoryPage presetProject={r.query.get("project") ?? ""} />;
    case "skillDraft":
      return <SkillDraftPage id={p.id!} iteration={r.query.get("iteration")} />;
    case "skills":
      return <SkillsPage />;
    case "sism":
      return <SismPage tab={r.query.get("tab") ?? ""} />;
    case "exec":
      return <ExecPage />;
    case "execAdd": return <ExecAddPage query={r.query} />;
    case "channels":
      return <ChannelsPage />;
    case "trackers":
      return <TrackersPage />;
    default:
      return <NotFound />;
  }
}

export function App() {
  const route = useRoute();
  const title = titleOf(route);
  useEffect(() => {
    let active = true;
    // 주소 값이 아니라 실제 hashchange를 기다린다. Dialog 닫힘 청취기 뒤에 연다.
    const changed = () => { void Promise.resolve().then(() => { if (active) restoreAgentChat(location.hash); }); };
    window.addEventListener("hashchange", changed);
    return () => {
      active = false;
      window.removeEventListener("hashchange", changed);
    };
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.page = route.name;
    const visibility = () => { root.dataset.pageHidden = String(document.hidden); };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      delete root.dataset.page;
      delete root.dataset.pageHidden;
    };
  }, [route.name]);
  useEffect(() => {
    document.title = title ? `${title} · Orbit` : "Orbit";
  }, [title]);
  // 화면이 바뀌면 본문 맨 위로, 포커스도 본문으로(키보드·화면 읽기 프로그램).
  useEffect(() => {
    const main = document.getElementById("view");
    main?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [route.path]);
  const viewKey = route.name === "observeAdd" || route.name === "execAdd" ? route.path
    : route.name === "project" && route.query.get("deploy") === "add" ? route.path + "?deploy=add"
    : route.path + "?" + route.query.toString();
  return (
    <TooltipProvider delayDuration={250}>
      <DirectoryProvider>
        <a
          href="#view"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById("view")?.focus();
          }}
          className="sr-only z-[200] rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          본문으로
        </a>
        <SidebarProvider>
          <AppSidebar />
          <SidebarInset className="min-w-0 overflow-x-clip">
            <SessionBanner />
            <Topbar title={title} />
            <main id="view" tabIndex={-1} className="relative z-[1] mx-auto w-full max-w-[1280px] flex-1 px-4 pt-6 pb-16 outline-none lg:px-6">
              <div key={viewKey}>
                <ErrorBoundary>{pageOf(route)}</ErrorBoundary>
              </div>
            </main>
          </SidebarInset>
        </SidebarProvider>
        <CommandPalette />
        <CreateDialogs />
        <Toaster />
      </DirectoryProvider>
    </TooltipProvider>
  );
}
