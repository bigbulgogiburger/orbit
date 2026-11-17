// 저장소 경로 칸 아래에 펼치는 폴더 찾기(ORB-217) — 서버가 이 PC 의 폴더를 한 층씩 읽어 준다(전체 owner 만).
import { useRef, useState } from "react";
import { ArrowUp, Folder, FolderGit2, FolderSearch, HardDrive } from "lucide-react";
import { Tone } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { get } from "@/lib/api";
import { foldersUrl, latestGate } from "@/lib/folders";
import type { FolderList } from "@/lib/types";

export function FolderPicker({ value, onPick }: { value: string; onPick: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<FolderList | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 마지막에 보낸 요청의 답만 반영한다 — 늦게 온 이전 답이 지금 목록을 덮지 않게.
  const gate = useRef(latestGate()).current;

  const load = async (path: string | null, showHidden = hidden) => {
    const seq = gate.start();
    setBusy(true);
    setError("");
    try {
      const next = await get<FolderList>(foldersUrl(path, showHidden));
      if (gate.isLatest(seq)) setList(next);
    } catch (e) {
      if (gate.isLatest(seq)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gate.isLatest(seq)) setBusy(false);
    }
  };
  const pick = (path: string) => {
    onPick(path);
    setOpen(false);
  };

  if (!open)
    return (
      <Button
        type="button" size="sm" variant="outline" className="w-fit rounded-full"
        onClick={() => {
          setOpen(true);
          // 칸에 적어 둔 경로가 있으면 거기서, 없으면 홈에서 시작한다.
          void load(value.trim() === "" ? null : value.trim());
        }}
      >
        <FolderSearch aria-hidden="true" /> 폴더 찾기
      </Button>
    );

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-muted/40 p-3" aria-busy={busy}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" className="rounded-full" disabled={busy || !list?.parent} onClick={() => void load(list?.parent ?? null)}>
          <ArrowUp aria-hidden="true" /> 위로
        </Button>
        <Button type="button" size="sm" variant="ghost" className="rounded-full" disabled={busy} onClick={() => void load(null)}>
          홈
        </Button>
        {list?.roots.map((r) => (
          <Button key={r} type="button" size="sm" variant="ghost" className="rounded-full" disabled={busy} onClick={() => void load(r)}>
            <HardDrive aria-hidden="true" /> {r}
          </Button>
        ))}
        <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            checked={hidden}
            disabled={busy}
            onCheckedChange={(c) => {
              setHidden(c === true);
              void load(list?.path ?? null, c === true);
            }}
          />
          숨김 폴더 보기
        </label>
      </div>
      {list && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* 깊은 경로는 앞을 줄이고 끝(지금 폴더 이름)을 보인다(ORB-248) — 줄 방향만 오른쪽에서, 경로 글자는 왼→오 그대로 */}
          <code dir="rtl" className="min-w-0 flex-1 truncate text-left text-xs" title={list.path}><bdi dir="ltr">{list.path}</bdi></code>
          {list.isRepo && <Tone tone="ok">git 저장소</Tone>}
          <Button type="button" size="sm" className="rounded-full" disabled={busy} onClick={() => pick(list.path)}>
            이 폴더 고르기
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-xs break-words text-bad">{error}</p>}
      {list && (
        <ul className="max-h-64 min-w-0 overflow-y-auto rounded-xl bg-background">
          {list.entries.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">안에 폴더가 없어요</li>}
          {list.entries.map((e) => (
            <li key={e.path} className="flex min-w-0 items-center gap-1">
              <button
                type="button" disabled={busy}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                onClick={() => void load(e.path)}
              >
                {e.repo ? <FolderGit2 className="size-4 shrink-0 text-ok" aria-hidden="true" /> : <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <span className="min-w-0 truncate" title={e.name}>{e.name}</span>
                {e.repo && <span className="sr-only">(git 저장소)</span>}
              </button>
              {e.repo && (
                <Button type="button" size="sm" variant="outline" className="mr-2 h-7 rounded-full" disabled={busy} onClick={() => pick(e.path)}>
                  고르기
                </Button>
              )}
            </li>
          ))}
          {list.truncated && <li className="px-3 py-2 text-xs text-muted-foreground">폴더가 많아 앞의 300개만 보여요 - 경로를 직접 적어도 돼요</li>}
        </ul>
      )}
      <Button type="button" size="sm" variant="ghost" className="w-fit rounded-full" onClick={() => setOpen(false)}>
        닫기
      </Button>
    </div>
  );
}
