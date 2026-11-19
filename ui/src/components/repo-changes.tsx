import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ListGroup, ListSkeleton, Section } from "@/components/common";
import { Button } from "@/components/ui/button";
import { get, enc } from "@/lib/api";
import { visibleDiffText } from "@/lib/plain";

export type FilePatch = { text: string; binary: boolean; truncated: boolean };
export type ChangedFile = { path: string; added: number; deleted: number; binary: boolean; kind: "added" | "deleted" | "modified"; patch?: FilePatch };
export type Changes = { files: ChangedFile[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };

function Patch({ patch, path }: { patch: FilePatch; path: string }) {
  if (patch.binary) return <p className="px-3 py-2 text-[13px] text-muted-foreground">이진 파일이라 내용을 보이지 않아요</p>;
  return <>
    <div tabIndex={0} role="region" aria-label={`${visibleDiffText(path, false)} 바뀐 줄`} className="min-w-0 max-w-full overflow-x-auto border-t border-border outline-offset-2">
      <pre className="w-max min-w-full py-2 font-mono text-[13px] leading-[18px]">{visibleDiffText(patch.text).split("\n").map((line, i) => <div key={i} className={line.startsWith("+") ? "bg-ok-soft px-3" : line.startsWith("-") ? "bg-bad-soft px-3" : line.startsWith("@@") ? "px-3 text-muted-foreground" : "px-3"}>{line || " "}</div>)}</pre>
    </div>
    {patch.truncated && <p className="px-3 py-2 text-[13px] text-warn">잘렸어요 - 전체는 아래 명령을 복사해 터미널에서 봐요.</p>}
  </>;
}

/** SSE·답 접수·적용과 독립된 불변 커밋 읽기. 같은 범위는 이 화면에서 한 번만 읽는다. */
export function RepoChanges({ base, head, from, onSummary }: { base: string; head?: string; from?: string; onSummary?: (totals: Changes["totals"] | null) => void }) {
  const valid = (v?: string) => typeof v === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
  const url = valid(head) && valid(from) ? `${base}/changes?base=${from}&head=${head}` : null;
  const cache = useRef(new Map<string, Promise<Changes>>());
  const [result, setResult] = useState<{ url: string | null; data?: Changes; failed?: boolean }>({ url: null });
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [patches, setPatches] = useState<Record<string, FilePatch | "loading" | "failed">>({});
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  const scope = useRef(url);
  scope.current = url;
  useEffect(() => {
    if (url === null) return;
    let live = true;
    setExpanded({}); setPatches({}); setMore(false);
    let request = cache.current.get(url);
    if (!request) { request = get<Changes>(url); cache.current.set(url, request); }
    while (cache.current.size > 8) cache.current.delete(cache.current.keys().next().value!);
    request.then(data => { if (live) setResult({ url, data }); }, () => { if (live) setResult({ url, failed: true }); });
    return () => { live = false; };
  }, [url, retry]);
  const data = result.url === url ? result.data : undefined;
  useEffect(() => { onSummary?.(data?.totals ?? null); }, [data, onSummary]);
  const failed = result.url === url && result.failed;
  const small = data !== undefined && !data.truncated && data.totals.files <= 5 && data.totals.added + data.totals.deleted <= 80;
  const command = `git diff ${from?.slice(0, 12)}..${head?.slice(0, 12)}`;
  const loadPatch = (file: ChangedFile) => {
    if (!url || patches[file.path] === "loading") return;
    setPatches(p => ({ ...p, [file.path]: "loading" }));
    const requestedUrl = url;
    void get<FilePatch>(`${base}/changes/patch?base=${from}&head=${head}&path=${enc(file.path)}`).then(
      patch => { if (scope.current === requestedUrl) setPatches(p => ({ ...p, [file.path]: patch })); },
      () => { if (scope.current === requestedUrl) setPatches(p => ({ ...p, [file.path]: "failed" })); },
    );
  };
  return <Section title="무엇이 바뀌었나" description="판정은 아래 검사 기록과 카드로 해요.">
    {url === null ? <p className="text-sm text-muted-foreground">변경 범위를 확인하지 못했어요.</p> : failed ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">바뀐 파일을 읽지 못했어요 <Button variant="outline" size="sm" onClick={() => { cache.current.delete(url); setResult({ url }); setRetry(n => n + 1); }}>다시 읽기</Button></div> : !data ? <ListSkeleton rows={3} /> : <>
      <p className="tnum mb-3 text-sm">파일 {data.totals.files}개 · +{data.totals.added} −{data.totals.deleted}</p>
      <ListGroup empty="이 범위에는 바뀐 파일이 없어요">
        {data.files.slice(0, more ? undefined : 20).map(file => {
          const open = expanded[file.path] ?? (small && file.patch !== undefined);
          const patch = file.patch ?? patches[file.path];
          return <div key={file.path} className="min-w-0">
            <button type="button" aria-expanded={open} onClick={() => { setExpanded(p => ({ ...p, [file.path]: !open })); if (!open && !patch) loadPatch(file); }} className="flex min-h-10 w-full min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted">
              {open ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
              <span className="flex min-w-0 flex-1 font-mono text-xs" title={visibleDiffText(file.path, false)}><span className="truncate" title={visibleDiffText(file.path, false)}>{visibleDiffText(file.path, false).slice(0, -16)}</span><span className="shrink-0">{visibleDiffText(file.path, false).slice(-16)}</span></span>
              <span className="tnum shrink-0 text-xs">+{file.added} −{file.deleted}</span>
              <span className="text-xs text-muted-foreground">{file.binary ? "이진" : file.kind === "added" ? "새로" : file.kind === "deleted" ? "지움" : "고침"}</span>
            </button>
            {open && (typeof patch === "object" ? <Patch patch={patch} path={file.path} /> : patch === "failed" ? <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">내용을 읽지 못했어요 <Button size="sm" variant="outline" onClick={() => loadPatch(file)}>다시 읽기</Button></div> : <ListSkeleton rows={2} />)}
          </div>;
        })}
      </ListGroup>
      {data.files.length > 20 && <Button variant="outline" size="sm" className="mt-2" onClick={() => setMore(v => !v)}>{more ? "접기" : "더 보기"}</Button>}
      {data.truncated && <p className="mt-2 text-[13px] text-warn">파일 목록이 잘렸어요 - 전체는 터미널에서 봐요.</p>}
      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-muted-foreground"><span>전체 내용은 터미널에서 봐요.</span><code className="min-w-0 break-all font-mono text-xs">{command}</code><Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(command).then(() => setCopied(true), () => setCopied(false)); }}>{copied ? "복사했어요" : "명령 복사"}</Button></div>
    </>}
  </Section>;
}
