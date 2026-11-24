import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { CodeHint, ListGroup, ListSkeleton, Section } from "@/components/common";
import { Button } from "@/components/ui/button";
import { get, enc } from "@/lib/api";
import { visibleDiffText } from "@/lib/plain";

/** masked: 서버가 가린 본문 줄 수(있을 때만, #411). */
export type FilePatch = { text: string; binary: boolean; truncated: boolean; masked?: number };

/**
 * 붙여 넣을 명령에 넣어도 되는 경로만 큰따옴표로 감싸 돌려준다. 글자·숫자와 `. _ / @ + -`, 낱말 사이 띄어쓰기 한 칸만 든 경로예요.
 * 그 밖의 글자(따옴표·`& ; $ ( ) % !`·숨은 방향 글자·채움 문자 등)나 겹친 띄어쓰기가 있으면 null - 경로는 검토 중인 branch 에서 오므로
 * 어느 셸(bash·zsh·PowerShell·cmd)에 붙여 넣어도 명령이 되지 않게 아예 넣지 않는다(보안 점검 2026-11-23, RVQ).
 * 큰따옴표는 cmd 에서도 띄어쓰기를 묶고, 남은 글자는 어느 셸의 큰따옴표 안에서도 특별한 뜻이 없다. 화면에 보이는 글과 같은 경로만 넣는다.
 */
export const pathArg = (path: string): string | null =>
  /^[\p{L}\p{N}._/@+-]+(?: [\p{L}\p{N}._/@+-]+)*$/u.test(path) && !path.startsWith("-") && visibleDiffText(path, false) === path ? `"${path}"` : null;
/** hidden: 이름에 비밀 값이 들어 있어 서버가 이름을 가렸다 - 내용을 읽으러 가지 않는다. */
export type ChangedFile = { path: string; added: number; deleted: number; binary: boolean; kind: "added" | "deleted" | "modified"; hidden?: boolean; patch?: FilePatch };
export type Changes = { files: ChangedFile[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };

/**
 * 줄마다 '머리인가' - 덩이(diff --git)가 시작하면 머리, 그 덩이의 첫 @@ 부터 본문. 종류가 바뀐 파일은 git 이 '지움 + 새로 만듦' 두 덩이로 낸다.
 * 본문 줄은 늘 공백·+·-·\ 로 시작하므로 줄 맨 앞의 'diff --git ' 은 본문이 아니다. 본문 그리기와 권한·종류 읽기가 이 판정 하나를 같이 쓴다.
 */
function headFlags(lines: readonly string[]): boolean[] {
  let head = true;
  return lines.map((line) => {
    if (line.startsWith("diff --git ")) head = true;
    else if (line.startsWith("@@")) head = false;
    return head;
  });
}

/**
 * 파일 머리(diff --git · index · --- · +++)는 빼고 @@ 부터 보인다 - 파일 이름은 위 줄에 이미 있고, 머리의 --- · +++ 가 뺀 줄·더한 줄처럼 칠해지지 않게.
 * 덩이가 둘이면(종류가 바뀐 파일) 둘째 덩이의 머리도 뺀다. @@ 가 하나도 없으면(파일 속성만 바뀜 · 빈 파일) 빈 배열 - 그때는 그릴 줄이 없다고 말한다.
 */
export function patchBodyLines(text: string): string[] {
  const lines = text.split("\n");
  const head = headFlags(lines);
  return lines.filter((_, i) => !head[i]);
}

const MODE_LINE = /^(old mode|new mode|new file mode|deleted file mode) (\d{6})$/;
const MODE_KIND: Record<string, string> = { "100644": "보통 파일", "100755": "실행 파일", "120000": "심볼릭 링크", "160000": "submodule" };

/**
 * patch 머리에서 사람이 봐야 하는 것 하나 - 파일 권한·종류가 바뀐 것. 실행 권한이 생긴 변경(100644 → 100755)은 줄이 하나도 안 바뀌어도
 * 결정 전에 봐야 한다(리뷰 2차 PINT-1 - 머리를 통째로 숨기면서 이 줄까지 사라졌다). 새 보통 파일(100644)처럼 볼 것이 없으면 null.
 * text 는 사람 말, code 는 git 의 mode 원값(줄 끝 표지로).
 */
export function patchModeNote(text: string): { text: string; code: string } | null {
  const modes = new Map<string, string>();
  // 머리 줄만 읽는다. 종류가 바뀐 파일은 git 이 '지움 + 새로 만듦' 두 덩이로 내므로, 첫 덩이만이 아니라 덩이(diff --git)마다 머리를 본다
  const lines = text.split("\n");
  const head = headFlags(lines);
  lines.forEach((line, i) => {
    if (!head[i]) return;
    const m = MODE_LINE.exec(line);
    if (m && !modes.has(m[1]!)) modes.set(m[1]!, m[2]!);
  });
  const kind = (mode: string) => MODE_KIND[mode] ?? "알 수 없는 종류";
  const before = modes.get("old mode"), after = modes.get("new mode");
  if (before !== undefined && after !== undefined) return { text: `파일 권한이 바뀌었어요 - ${kind(before)} → ${kind(after)}`, code: `${before} → ${after}` };
  const added = modes.get("new file mode"), gone = modes.get("deleted file mode");
  // 지움과 새로 만듦이 한 patch 에 함께 있으면 종류가 바뀐 것이다(보통 파일 ↔ 심볼릭 링크 등) - 지운 파일로 말하지 않는다
  if (added !== undefined && gone !== undefined) return added === gone ? null : { text: `파일 종류가 바뀌었어요 - ${kind(gone)} → ${kind(added)}`, code: `${gone} → ${added}` };
  if (added !== undefined && added !== "100644") return { text: `새 파일의 종류 - ${kind(added)}`, code: added };
  if (gone !== undefined && gone !== "100644") return { text: `지운 파일의 종류 - ${kind(gone)}`, code: gone };
  return null;
}

function Patch({ patch, path, command }: { patch: FilePatch; path: string; command: string }) {
  const [copied, setCopied] = useState(false);
  if (patch.binary) return <p className="px-3 py-2 text-[13px] text-muted-foreground">이진 파일이라 내용을 보이지 않아요</p>;
  const lines = patchBodyLines(patch.text).map((line) =>
    line.startsWith("+") || line.startsWith("-") ? visibleDiffText(line, false) : visibleDiffText(line));
  // 잘린 patch 는 첫 @@ 앞에서 끊겼을 수 있다 - "바뀐 줄이 없어요"보다 잘렸다는 말이 먼저다.
  const cut = patch.truncated && <p className="px-3 py-2 text-[13px] text-warn">너무 커서 다 보이지 못했어요 - 터미널에서 git diff 로 봐요.</p>;
  const mode = patchModeNote(patch.text);
  // 서버가 가린 줄(비밀 또는 비밀인지 확인 못 한 줄)이 있으면 그 파일 칸에서 이유와 이 파일만 보는 명령을 말한다(#411).
  // 수는 서버가 가리기 전후를 견줘 센 것 - 원문에 '[가림' 글자가 있어도 세지 않는다.
  const arg = pathArg(path);
  const fileCommand = arg === null ? command : `${command} -- ${arg}`;
  const maskNote = (patch.masked ?? 0) > 0 && <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground" data-testid="patch-masked">
    <span>가린 줄 {patch.masked}개 - 비밀이거나 비밀인지 확인하지 못한 줄이라 이 화면에서만 숨겼어요. {arg === null ? "경로에 특수 문자가 있어 명령에는 넣지 않았어요. 전체 diff 에서 이 파일을 찾아 봐요." : "이 파일 전체는 터미널에서 봐요."}</span>
    <code className="min-w-0 break-all font-mono text-xs">{visibleDiffText(fileCommand, false)}</code>
    <Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(fileCommand).then(() => setCopied(true), () => setCopied(false)); }}>{copied ? "복사했어요" : "명령 복사"}</Button>
  </div>;
  const modeLine = mode && <p className="flex flex-wrap items-baseline gap-x-2 px-3 py-2 text-[13px] font-medium"><span>{mode.text}</span><CodeHint code={mode.code} title="git 파일 mode" /></p>;
  if (lines.length === 0) return patch.truncated ? <>{modeLine}{cut}</> : mode ? <>{modeLine}<p className="px-3 pb-2 text-[13px] text-muted-foreground">바뀐 줄은 없어요.</p></> : <p className="px-3 py-2 text-[13px] text-muted-foreground">바뀐 줄이 없어요 - 파일 속성만 바뀌었거나 빈 파일이에요</p>;
  return <>
    {modeLine}
    {maskNote}
    <div tabIndex={0} role="region" aria-label={`${visibleDiffText(path, false)} 바뀐 줄`} className="min-w-0 max-w-full overflow-x-auto border-t border-border outline-offset-2">
      <pre className="w-max min-w-full py-2 font-mono text-[13px] leading-[18px]">{lines.map((line, i) => <div key={i} className={line.startsWith("+") ? "bg-ok-soft px-3" : line.startsWith("-") ? "bg-bad-soft px-3" : line.startsWith("@@") ? "px-3 text-muted-foreground" : "px-3"}>{line || " "}</div>)}</pre>
    </div>
    {cut}
  </>;
}

/** SSE·답 접수·적용과 독립된 불변 커밋 읽기. 같은 범위는 이 화면에서 한 번만 읽는다. */
/** onSummary: 읽는 중 null, 못 읽음(범위가 틀림 포함) "failed", 읽었으면 합계 - 부르는 쪽이 실패를 진행 중으로 보이지 않게. */
export function RepoChanges({ base, head, from, onSummary }: { base: string; head?: string; from?: string; onSummary?: (totals: Changes["totals"] | "failed" | null) => void }) {
  const valid = (v?: string) => typeof v === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
  const url = valid(head) && valid(from) ? `${base}/changes?base=${from}&head=${head}` : null;
  const cache = useRef(new Map<string, Promise<Changes>>());
  const [result, setResult] = useState<{ url: string | null; data?: Changes; failed?: boolean }>({ url: null });
  const [retry, setRetry] = useState(0);
  // 키는 저장소가 준 경로다 - 보통 객체면 '__proto__'·'constructor' 가 상속값을 읽는다. Map 만 쓴다.
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [patches, setPatches] = useState<ReadonlyMap<string, FilePatch | "loading" | "failed">>(new Map());
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  const scope = useRef(url);
  scope.current = url;
  useEffect(() => {
    if (url === null) return;
    let live = true;
    setExpanded(new Map()); setPatches(new Map()); setMore(false);
    let request = cache.current.get(url);
    if (!request) { request = get<Changes>(url); cache.current.set(url, request); }
    while (cache.current.size > 8) cache.current.delete(cache.current.keys().next().value!);
    request.then(data => { if (live) setResult({ url, data }); }, () => { if (live) setResult({ url, failed: true }); });
    return () => { live = false; };
  }, [url, retry]);
  const data = result.url === url ? result.data : undefined;
  const failed = result.url === url && result.failed === true;
  const summary = url === null || failed ? "failed" : (data?.totals ?? null);
  useEffect(() => { onSummary?.(summary); }, [summary, onSummary]);
  const small = data !== undefined && !data.truncated && data.totals.files <= 5 && data.totals.added + data.totals.deleted <= 80;
  const command = `git diff ${from?.slice(0, 12)}..${head?.slice(0, 12)}`;
  const loadPatch = (file: ChangedFile) => {
    if (!url || patches.get(file.path) === "loading") return;
    setPatches(p => new Map(p).set(file.path, "loading"));
    const requestedUrl = url;
    void get<FilePatch>(`${base}/changes/patch?base=${from}&head=${head}&path=${enc(file.path)}`).then(
      patch => { if (scope.current === requestedUrl) setPatches(p => new Map(p).set(file.path, patch)); },
      () => { if (scope.current === requestedUrl) setPatches(p => new Map(p).set(file.path, "failed")); },
    );
  };
  return <Section title="무엇이 바뀌었나" description="판정은 아래 검사 기록과 카드로 해요.">
    <p className="mb-3 max-w-[72ch] text-[13px] text-muted-foreground">
      비밀이거나 비밀인지 확인하지 못한 줄은 이 화면에서만 가려요. 터미널의 <code>git diff</code>와 AI 리뷰의 diff 입력에는 원래 내용이 들어갈 수 있어요.
    </p>
    {url === null ? <p className="text-sm text-muted-foreground">변경 범위를 확인하지 못했어요.</p> : failed ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">바뀐 파일을 읽지 못했어요 <Button variant="outline" size="sm" onClick={() => { cache.current.delete(url); setResult({ url }); setRetry(n => n + 1); }}>다시 읽기</Button></div> : !data ? <ListSkeleton rows={3} /> : <>
      <p className="tnum mb-3 text-sm">파일 {data.totals.files}개 · +{data.totals.added} −{data.totals.deleted}</p>
      <ListGroup empty="이 범위에는 바뀐 파일이 없어요">
        {data.files.slice(0, more ? undefined : 20).map((file, index) => {
          // 가린 경로는 같은 이름으로 보일 수 있어 목록의 순번으로 구분한다.
          const rowKey = file.hidden ? `hidden:${index}:${file.path}` : `file:${file.path}`;
          const open = expanded.get(rowKey) ?? (small && file.patch !== undefined);
          const patch = file.patch ?? patches.get(file.path);
          return <div key={rowKey} className="min-w-0">
            <button type="button" aria-expanded={open} onClick={() => { setExpanded(p => new Map(p).set(rowKey, !open)); if (!open && !patch && !file.hidden) loadPatch(file); }} className="flex min-h-10 w-full min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted">
              {open ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
              <span className="flex min-w-0 flex-1 font-mono text-xs" title={visibleDiffText(file.path, false)}><span className="truncate" title={visibleDiffText(file.path, false)}>{visibleDiffText(file.path, false).slice(0, -16)}</span><span className="shrink-0">{visibleDiffText(file.path, false).slice(-16)}</span></span>
              <span className="tnum shrink-0 text-xs">+{file.added} −{file.deleted}</span>
              <span className="text-xs text-muted-foreground">{file.binary ? "이진" : file.kind === "added" ? "새로" : file.kind === "deleted" ? "지움" : "고침"}</span>
            </button>
            {open && (file.hidden ? <p className="px-3 py-2 text-[13px] text-muted-foreground">이름에 비밀 값이 들어 있어 이름과 내용을 가렸어요 - 터미널에서 git diff 로 봐요.</p> : typeof patch === "object" ? <Patch patch={patch} path={file.path} command={command} /> : patch === "failed" ? <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">내용을 읽지 못했어요 <Button size="sm" variant="outline" onClick={() => loadPatch(file)}>다시 읽기</Button></div> : <ListSkeleton rows={2} />)}
          </div>;
        })}
      </ListGroup>
      {data.files.length > 20 && <Button variant="outline" size="sm" className="mt-2" onClick={() => setMore(v => !v)}>{more ? "접기" : "더 보기"}</Button>}
      {data.truncated && <p className="mt-2 text-[13px] text-warn">파일 목록이 잘렸어요 - 전체는 터미널에서 봐요.</p>}
      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-muted-foreground"><span>전체 내용은 터미널에서 봐요.</span><code className="min-w-0 break-all font-mono text-xs">{command}</code><Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(command).then(() => setCopied(true), () => setCopied(false)); }}>{copied ? "복사했어요" : "명령 복사"}</Button></div>
    </>}
  </Section>;
}
