// 위쪽 막대 — 사이드바 접기 · 지금 화면 이름 · ⌘K 찾기 · 실시간 연결 · 새로 만들기 · 테마.
import { Fragment, useEffect, useRef, useState } from "react";
import { Bot, FolderGit2, FolderPlus, ListTodo, Monitor, Moon, Plus, Search, Sun, Target } from "lucide-react";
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
  const text = on ? (flash ? "방금 갱신" : "실시간") : live === "connecting" ? "연결 중" : "다시 연결 중";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="status"
          aria-live="polite"
          tabIndex={0}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-xs font-semibold whitespace-nowrap transition-colors",
            on ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn",
          )}
        >
          <span className="relative flex size-2" aria-hidden="true">
            {on && <span className="live-ping absolute inline-flex size-full rounded-full bg-ok" />}
            <span className={cn("relative inline-flex size-2 rounded-full", on ? "bg-ok" : "bg-warn")} />
          </span>
          <span className="hidden sm:inline">{text}</span>
          <span className="sr-only sm:hidden">{text}</span>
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
        <Button variant="ghost" size="icon-sm" aria-label="테마 바꾸기" className="rounded-full">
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

// 할 수 없는 만들기는 메뉴에서 숨긴다(ORB-244, lib/permissions — ⌘K·만들기 창과 같은 판단). 하나도 없으면 단추도 숨긴다.
const NEW_ITEMS: { what: "work" | "repo" | "project" | "agent" | "goal"; label: string; icon: typeof Plus; sep?: boolean }[] = [
  { what: "work", label: "이슈", icon: ListTodo },
  { what: "repo", label: "저장소 붙이기", icon: FolderGit2 },
  { what: "project", label: "프로젝트", icon: FolderPlus },
  { what: "agent", label: "에이전트", icon: Bot, sep: true },
  { what: "goal", label: "목표", icon: Target },
];

function NewMenu() {
  const permit = usePermit();
  const items = NEW_ITEMS.filter((it) => permit.canCreate(it.what));
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="rounded-full bg-brand text-white shadow-[0_6px_18px_-6px_rgb(124_92_255/0.7)] hover:opacity-95" aria-label="새로 만들기">
          <Plus />
          <span className="hidden sm:inline">새로 만들기</span>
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ title }: { title: string }) {
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border/60 bg-background/70 px-3 backdrop-blur-xl sm:px-4 md:rounded-t-[inherit]">
      <SidebarTrigger className="rounded-full" aria-label="메뉴 열고 닫기" />
      <div className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
      <div className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>{title}</div>
      <button
        type="button"
        onClick={() => setPalette(true)}
        className="hidden h-9 w-64 items-center gap-2 rounded-full border border-border bg-card/80 px-3.5 text-sm text-muted-foreground shadow-xs transition-colors hover:border-primary/40 hover:text-foreground md:flex lg:w-80"
        aria-label="찾기와 명령 열기"
      >
        <Search className="size-4" />
        <span className="min-w-0 flex-1 truncate text-left">찾기 · 이동 · 명령</span>
        <Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd>
      </button>
      <Button variant="ghost" size="icon-sm" className="rounded-full md:hidden" aria-label="찾기와 명령 열기" onClick={() => setPalette(true)}>
        <Search />
      </Button>
      <LivePill />
      <NewMenu />
      <ThemeMenu />
    </header>
  );
}
