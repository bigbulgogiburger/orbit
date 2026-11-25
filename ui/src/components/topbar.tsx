// 위쪽 막대 - 사이드바 접기 · 지금 화면 이름 · ⌘K 찾기 · 실시간 연결 · 새로 만들기 · 테마.
import { Fragment, useEffect, useRef, useState } from "react";
import { Bot, FolderGit2, FolderPlus, ListTodo, Monitor, Moon, Plus, Rocket, Search, Sun, Target } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { usePermit } from "@/hooks/use-permit";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { deployFormHref } from "@/lib/deploy-guide";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { changeStore, liveStore, openCreate, setPalette, setTheme, THEME_LABEL, themeStore, useStore, type Theme } from "@/lib/store";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function LivePill() {
  const live = useStore(liveStore);
  const tick = useStore(changeStore);
  const [flash, setFlash] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 1200);
    return () => clearTimeout(t);
  }, [tick]);
  const on = live === "on";
  const text = on ? (flash ? "방금 갱신" : "실시간") : live === "connecting" ? "연결 중" : "끊김";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="status"
          aria-live="polite"
          tabIndex={0}
          className={cn(
            "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors",
            on ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn",
          )}
        >
          <span className="relative flex size-2" aria-hidden="true">
            <span className={cn("relative inline-flex size-2 rounded-full", on ? "bg-ok" : "bg-warn")} />
          </span>
          <span className={on ? "hidden sm:inline" : undefined}>{text}</span>
          {on && <span className="sr-only sm:hidden">{text}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent>{on ? "변경이 생기면 화면이 바로 바뀌어요" : "데몬과 다시 이어지는 중이에요"}</TooltipContent>
    </Tooltip>
  );
}

const THEME_ITEMS: { t: Theme; label: string; icon: typeof Sun }[] = [
  { t: "system", label: THEME_LABEL.system, icon: Monitor },
  { t: "light", label: THEME_LABEL.light, icon: Sun },
  { t: "dark", label: THEME_LABEL.dark, icon: Moon },
];

function ThemeMenu() {
  const theme = useStore(themeStore);
  const Cur = theme === "light" ? Sun : theme === "dark" ? Moon : Monitor;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="테마 바꾸기">
          <Cur />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>테마</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
          {THEME_ITEMS.map(({ t, label, icon: I }) => (
            <DropdownMenuRadioItem key={t} value={t}>
              <I />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// 할 수 없는 만들기는 메뉴에서 숨긴다(ORB-244, lib/permissions - ⌘K·만들기 창과 같은 판단). 하나도 없으면 버튼도 숨긴다.
const NEW_ITEMS: { what: "work" | "repo" | "project" | "agent" | "goal"; label: string; icon: typeof Plus; sep?: boolean }[] = [
  { what: "work", label: "이슈", icon: ListTodo },
  { what: "repo", label: "저장소 붙이기", icon: FolderGit2 },
  { what: "project", label: "프로젝트", icon: FolderPlus },
  { what: "agent", label: "에이전트", icon: Bot, sep: true },
  { what: "goal", label: "목표", icon: Target },
];

function NewMenu() {
  const permit = usePermit();
  const dir = useDir();
  const items = NEW_ITEMS.filter((it) => permit.canCreate(it.what));
  // 배포 요청도 여기서 시작한다(r1 J7-1: 홈에 배포로 가는 길이 없어 '새로 만들기'를 열어 봤다). ⌘K 의 '배포'와 같은 곳 - 그 프로젝트 화면의 배포 양식.
  // 결정 권한이 있는 프로젝트만. 다섯 개가 넘으면 ⌘K 에서 고르게 한다(메뉴가 길어지지 않게).
  const deployable = dir.projects.filter((p) => !p.archived && permit.why("decide", p.id) === null);
  if (items.length === 0 && deployable.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="h-8" aria-label="새로 만들기">
          <Plus />
          <span className="hidden lg:inline">새로 만들기</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {items.map(({ what, label, icon: I, sep }, i) => (
          <Fragment key={what}>
            {sep && i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => openCreate(what)}>
              <I /> {label}
            </DropdownMenuItem>
          </Fragment>
        ))}
        {deployable.length > 0 && items.length > 0 && <DropdownMenuSeparator />}
        {deployable.length > 5 ? (
          <DropdownMenuItem onSelect={() => setPalette(true)}>
            <Rocket /> 배포 - 프로젝트 고르기
          </DropdownMenuItem>
        ) : deployable.map((p) => (
          <DropdownMenuItem key={`deploy-${p.id}`} onSelect={() => go(deployFormHref(p.id))}>
            <Rocket /> <span className="truncate" title={`${p.name} 배포`}>{p.name} 배포</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ title }: { title: string }) {
  return (
    <header className="sticky top-0 z-30 flex min-h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-3 sm:px-4 md:rounded-t-[inherit]">
      <SidebarTrigger aria-label="메뉴 열고 닫기" />
      <div className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm font-semibold md:min-w-fit md:shrink-0" title={title}>{title}</div>
      <button
        type="button"
        onClick={() => setPalette(true)}
        className="hidden h-8 min-w-0 w-64 shrink items-center gap-2 overflow-hidden rounded-md border border-input bg-card px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:flex lg:w-80"
        aria-label="찾기와 명령 열기"
      >
        <Search className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">찾기 · 이동 · 명령</span>
        <Kbd className="hidden xl:inline-flex">{isMac ? "⌘" : "Ctrl"} K</Kbd>
      </button>
      <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="찾기와 명령 열기" onClick={() => setPalette(true)}>
        <Search />
      </Button>
      <LivePill />
      <NewMenu />
      <ThemeMenu />
    </header>
  );
}
