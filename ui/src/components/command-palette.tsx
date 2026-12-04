// ⌘K(Ctrl+K) 명령 팔레트 - 화면 이동, 프로젝트·저장소·에이전트·일감·승인 카드 찾기, 자주 하는 동작.
import { useEffect } from "react";
import { Bell, Bot, FolderGit2, FolderPlus, GitBranch, ListTodo, Monitor, Moon, Plus, Stamp, Sun, Target, UserPlus, BrainCircuit } from "lucide-react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import { NAV } from "@/components/app-sidebar";
import { Mascot } from "@/components/mascot";
import { useDir } from "@/hooks/use-directory";
import { collapseWorkTitle } from "@/lib/work-title";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { post } from "@/lib/api";
import { STATE } from "@/lib/labels";
import { cardTitleView } from "@/lib/card-text";
import { WorkIcon } from "@/components/status-icon";
import { bumpChange, openCreate, paletteReturnTo, paletteStore, setPalette, setTheme, toast, useStore } from "@/lib/store";
import { focusBack } from "@/lib/focus-return";

export function CommandPalette() {
  const open = useStore(paletteStore);
  const dir = useDir();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPalette(!paletteStore.get());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const close = () => setPalette(false);
  const run = (f: () => void) => () => {
    close();
    f();
  };
  // 만들기·바꾸기 동작은 할 수 있는 것만 보인다(ORB-244, 위 막대·만들기 창과 같은 판단).
  const permit = usePermit();
  const can = permit.canCreate;
  const deployable = dir.projects.filter((p) => !p.archived && permit.why("decide", p.id) === null);

  return (
    <CommandDialog open={open} onOpenChange={(v) => setPalette(v)} onCloseAutoFocus={(e) => { if (focusBack(paletteReturnTo(), document)) e.preventDefault(); }} title="찾기와 명령" description="화면 이동, 프로젝트·에이전트·이슈 찾기, 자주 하는 동작" className="sm:max-w-xl">
      <Command loop className="rounded-none bg-transparent">
        <CommandInput aria-label="화면·프로젝트·에이전트·이슈 찾기" placeholder="무엇을 찾을까요? 화면·프로젝트·에이전트·이슈…" />
        <CommandList className="thin-scroll max-h-[min(60vh,460px)] p-1">
          <CommandEmpty>
            <div className="flex flex-col items-center gap-2 py-4">
              <Mascot seed="search" mood="waiting" size={48} />
              <span>찾는 것이 없어요</span>
            </div>
          </CommandEmpty>
          <CommandGroup heading="이동">
            {NAV.flatMap((g) => g.items).map((it) => {
              const I = it.icon;
              return (
                <CommandItem key={it.key} value={`이동 ${it.label} ${it.key}`} onSelect={run(() => go(it.href))}>
                  <I /> {it.label}
                </CommandItem>
              );
            })}
          </CommandGroup>
          <CommandSeparator />
          {deployable.length > 0 && <CommandGroup heading="배포">
            {deployable.map((p) => <CommandItem key={`deploy-${p.id}`} value={`배포 deployment ${p.name} ${p.id}`} onSelect={run(() => go(`#/projects/${encodeURIComponent(p.id)}?deploy=1`))}>
              <FolderGit2 /> <span className="truncate">{p.name} 배포</span>
            </CommandItem>)}
          </CommandGroup>}
          <CommandGroup heading="동작">
            {can("work") && (
              <CommandItem value="동작 새 이슈 만들기 work" onSelect={run(() => openCreate("work"))}>
                <ListTodo /> 새 이슈 만들기
                <CommandShortcut>
                  <Plus className="size-3" />
                </CommandShortcut>
              </CommandItem>
            )}
            {can("repo") && (
              <CommandItem value="동작 저장소 붙이기 repo" onSelect={run(() => openCreate("repo"))}>
                <FolderGit2 /> 저장소 붙이기
              </CommandItem>
            )}
            {can("project") && (
              <CommandItem value="동작 새 프로젝트 만들기 project" onSelect={run(() => openCreate("project"))}>
                <FolderPlus /> 새 프로젝트 만들기
              </CommandItem>
            )}
            {can("agent") && (
              <CommandItem value="동작 에이전트 만들기 agent" onSelect={run(() => openCreate("agent"))}>
                <Bot /> 에이전트 만들기
              </CommandItem>
            )}
            {can("goal") && (
              <CommandItem value="동작 목표 만들기 goal" onSelect={run(() => openCreate("goal"))}>
                <Target /> 목표 만들기
              </CommandItem>
            )}
            {can("brain") && (
              <CommandItem value="동작 모델 추가 brain" onSelect={run(() => openCreate("brain"))}>
                <BrainCircuit /> 모델 추가
              </CommandItem>
            )}
            {can("person") && (
              <CommandItem value="동작 사람 추가 person" onSelect={run(() => openCreate("person"))}>
                <UserPlus /> 사람 추가
              </CommandItem>
            )}
            {permit.why("change") === null && (
            <CommandItem
              value="동작 알림 모두 읽음"
              onSelect={run(() => {
                post("/api/notifications/all/read", {}).then(
                  () => {
                    toast("알림을 모두 읽음으로 표시했어요", "ok");
                    bumpChange();
                  },
                  (e: Error) => toast(e.message, "bad"),
                );
              })}
            >
              <Bell /> 알림 모두 읽음
            </CommandItem>
            )}
            {/* 검색값에는 보이는 이름을 그대로 넣고 동의어를 덧붙인다(ORB-267) - '어두운 테마'로도 찾아진다. 보이는 이름은 위 막대 메뉴의 THEME_LABEL(store.ts)과 같은 말(ORB-315) */}
            <CommandItem value="동작 밝은 테마 밝게 light" onSelect={run(() => setTheme("light"))}>
              <Sun /> 밝은 테마
            </CommandItem>
            <CommandItem value="동작 어두운 테마 어둡게 dark" onSelect={run(() => setTheme("dark"))}>
              <Moon /> 어두운 테마
            </CommandItem>
            <CommandItem value="동작 시스템 테마 따라가기 system" onSelect={run(() => setTheme("system"))}>
              <Monitor /> 시스템 테마 따라가기
            </CommandItem>
          </CommandGroup>
          {dir.approvals.length > 0 && (
            <CommandGroup heading="열린 승인 카드">
              {dir.approvals.map((a) => (
                <CommandItem key={a.id} value={`승인 ${a.title} ${a.kind} ${a.id}`} onSelect={run(() => go(`#/approvals/${encodeURIComponent(a.id)}`))}>
                  <Stamp />
                  <span className="truncate" title={cardTitleView(a)}>{cardTitleView(a)}</span>
                  <CommandShortcut>{STATE[a.status]?.text}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {dir.projects.length > 0 && (
            <CommandGroup heading="프로젝트 · 저장소">
              {dir.projects.flatMap((p) => [
                <CommandItem key={p.id} value={`프로젝트 ${p.name} ${p.id}`} onSelect={run(() => go(`#/projects/${encodeURIComponent(p.id)}`))}>
                  <FolderGit2 />
                  <span className="truncate" title={p.name}>{p.name}</span>
                  <CommandShortcut>프로젝트</CommandShortcut>
                </CommandItem>,
                ...p.repos.map((r) => (
                  <CommandItem
                    key={`${p.id}-${r.rootCommit}`}
                    value={`저장소 ${p.name} ${r.name} ${r.path} ${r.rootCommit}`}
                    onSelect={run(() => go(`#/projects/${encodeURIComponent(p.id)}/repos/${encodeURIComponent(r.rootCommit)}`))}
                  >
                    <GitBranch />
                    <span className="truncate">
                      {p.name} / {r.name}
                    </span>
                    <CommandShortcut>변경 보기</CommandShortcut>
                  </CommandItem>
                )),
              ])}
            </CommandGroup>
          )}
          {dir.agents.length > 0 && (
            <CommandGroup heading="에이전트">
              {dir.agents.map((a) => (
                <CommandItem key={a.id} value={`에이전트 ${a.name} ${a.title} ${a.id}`} onSelect={run(() => go(`#/agents/${encodeURIComponent(a.id)}`))}>
                  <Mascot look={a.look} seed={a.id} mood={dir.moodOf(a)} size={20} />
                  <span className="truncate" title={a.name}>{a.name}</span>
                  {a.title && <span className="truncate text-xs text-muted-foreground" title={a.title}>{a.title}</span>}
                  <CommandShortcut>{STATE[a.status]?.text}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {dir.work.length > 0 && (
            <CommandGroup heading="이슈">
              {dir.work.slice(0, 200).map((w) => (
                <CommandItem key={w.id} value={`이슈 ${w.title} ${w.priority} ${w.id}`} onSelect={run(() => go(`#/work/${encodeURIComponent(w.id)}`))}>
                  <WorkIcon status={w.status} />
                  <span className="truncate" title={collapseWorkTitle(w.title)}>{collapseWorkTitle(w.title)}</span>
                  <CommandShortcut>{w.priority}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
