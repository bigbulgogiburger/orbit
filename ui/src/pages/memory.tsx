// 기억 - 프로젝트마다 쌓이는 기억 서랍(원본은 파일, 검색 색인은 언제든 다시 만드는 사본). 검색·메모·인계 문서.
// 검색은 늘 한 프로젝트 범위. 3글자 미만 낱말도 찾고(LIKE), 상한(50건·최근 5000줄)에 닿으면 "일부만 찾음"을 보인다.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { keepDefaultProject } from "@/lib/project-pick";
import { FileClock, NotebookPen, RefreshCw, Search } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, CodeHint, EmptyState, ErrorState, Field, FormActions, IdChip, ListGroup, ListRow, NeedButtons, Notice, PageHeader, Section, Shimmer, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { NEED_PROJECT } from "@/lib/empty";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { collapseWorkTitle } from "@/lib/work-title";
import { useQueryState } from "@/hooks/use-route";
import { api, enc, post } from "@/lib/api";
import type { ToneName } from "@/lib/labels";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import { firstWhy, overSizeWhy } from "@/lib/form-why";
import { WHY_VIEWER } from "@/lib/permissions";
import { memoryBodyView, nextSteps } from "@/lib/plain";
import { localizeTimes } from "@/lib/format";
import { outcomeLabel, reviewBadge, runMemoryBodyView } from "@/lib/run-text";

type MemoryKind = "fact" | "decision" | "failure" | "handoff" | "note" | "run";
type Memory = { id: string; projectId: string; kind: MemoryKind; title: string; body: string; ref: string | null; workItemId: string | null; at: string };
type SearchResult = { results: Memory[]; truncated: boolean; mode: "fts" | "like" | "recent"; index: "ok" | "rebuilt" | "stale"; staleReason: string | null; terms: string[] };
type Handoff = { scope: "project" | "work"; targetId: string; projectId: string; latest: Memory | null; versions: number; maxBytes: number };

const KIND: Record<MemoryKind, { label: string; sym: string; tone: ToneName }> = {
  run: { label: "실행", sym: "●", tone: "muted" },
  failure: { label: "실패", sym: "✕", tone: "bad" },
  decision: { label: "결정", sym: "✓", tone: "ok" },
  handoff: { label: "handoff 문서", sym: "→", tone: "warn" },
  note: { label: "메모", sym: "✎", tone: "muted" },
  fact: { label: "사실", sym: "◆", tone: "brand" },
};
const KIND_ORDER: MemoryKind[] = ["failure", "decision", "run", "note", "fact", "handoff"];
const MODE_TEXT: Record<SearchResult["mode"], string> = {
  fts: "전문 검색(3글자 조각)",
  like: "짧은 낱말 검색 · 최근 5000줄",
  recent: "최근 메모리",
};

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;

function KindBadge({ k }: { k: MemoryKind }) {
  const m = KIND[k];
  return (
    <Tone tone={m.tone} className="h-5 px-2 text-xs">
      <span aria-hidden="true">{m.sym}</span>
      {m.label}
    </Tone>
  );
}

/** 메모리의 첫 줄은 저장할 때 쓴 구조화된 머리다. 리뷰 결과는 요약 본문의 단어로 추측하지 않는다. */
function completedReview(m: Memory): string | null {
  if (m.kind !== "run") return null;
  const match = /^종류: (?:AI 리뷰|review)(?: · |\r?\n)상태: (?:성공|succeeded)(?=$| · |\r?\n)(?:(?: · |\r?\n)결과: ([^·\r\n]+))?/.exec(m.body);
  if (match === null) return null;
  const outcome = match[1]?.trim() ?? "";
  const key = outcome === "지적 없음" ? "NO_FINDINGS" : outcome === "지적 있음" ? "FINDINGS" : outcome === "오래됨" ? "STALE" : outcome;
  return reviewBadge({ kind: "review", status: "succeeded", outcome: key }, "");
}

function ResultRow({ m, review }: { m: Memory; review: string | null }) {
  const dir = useDir();
  const [open, setOpen] = useState(false);
  // '결과: admission:BUDGET_HARD' 는 화면에서만 문장으로 - 코드는 작은 표지, 예산이면 「예산 보기」(ORB-314 K-50)
  const runKind = m.kind === "run" || (m.kind === "failure" && m.ref !== null) ? m.kind : null;
  const view = runKind === null ? { ...memoryBodyView(m.body), hashes: [] } : runMemoryBodyView(m.body, runKind);
  const commit = review === null ? null : view.hashes.find(hash => hash.label === "커밋")?.value;
  const savedTitle = runKind === "failure" ? m.title.replace(/( 원인: )(host-unconfirmed)$/, (_, prefix: string, code: string) => prefix + outcomeLabel(code)) : m.title;
  // id 를 지운 뒤 빈 꼬리표 '리뷰:' 줄은 통째로 뺀다(ORB-536-7) - 검사 기록 · 카드 꼬리표는 그대로.
  const title = review !== null ? collapseWorkTitle(dir.work.find((work) => work.id === m.workItemId)?.title ?? "검토한 변경") : runKind === "run" ? localizeTimes(view.text).replace(/\brev-[a-zA-Z0-9-]+\b|\b[0-9a-f]{40,64}\b/g, "").replace(/\r?\n리뷰:[ ,]*(?=\r?\n|$)/g, "").replace(/(종류|상태|결과): /g, "").replace(/\s*\n\s*/g, " · ") : savedTitle;
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-10 cursor-pointer list-none"><ListRow title={title || "실행 기록"} badges={review === null ? <KindBadge k={m.kind} /> : <StateBadge k={review} text={review === "NO_FINDINGS" ? "지적 없음" : undefined} />} time={<When iso={m.at} className="text-xs" />}
        meta={review !== null && commit ? <CodeHint code={commit.slice(0, 12)} title="검토한 커밋" /> : review !== null && m.workItemId === null ? dir.projectOf(m.projectId)?.name : undefined} /></summary>
      {open && <div className="space-y-2 border-t border-border p-3 text-xs text-muted-foreground">
      {m.body !== "" && <div className="whitespace-pre-wrap break-words text-[13px] leading-[18px]">{localizeTimes(view.text)}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {nextSteps(view.code, m.projectId).map((x) => (
          <a key={x.href} href={x.href} className="font-medium text-primary hover:underline">
            {x.text}
          </a>
        ))}
        <CodeHint code={view.code} />
        {view.hashes.map(({ label, value }, i) => <CodeHint key={i} code={value.slice(0, 12)} title={`${label} ${value}`} />)}
        {m.ref && <IdChip id={m.ref} max="12rem" className="min-h-6" />}
        {m.workItemId && (
          <a href={`#/work/${enc(m.workItemId)}`} className="hover:text-foreground hover:underline">
            이슈 보기
          </a>
        )}
      </div>
      </div>}
    </details>
  );
}

function SearchPanel({ projectId, readOnly }: { projectId: string; readOnly: boolean }) {
  // 검색어·종류는 주소에 남긴다 - 결과의 「일감 보기」 뒤 뒤로가기로 돌아와도 같은 결과(ORB-262).
  const [q, setQ] = useQueryState("q", "");
  const [draft, setDraft] = useState(q);
  const [kindRaw, setKindRaw] = useQueryState("kind", "");
  const kind: MemoryKind | "" = (KIND_ORDER as readonly string[]).includes(kindRaw) ? (kindRaw as MemoryKind) : "";
  const setKind = (k: MemoryKind | "") => setKindRaw(k);
  const res = useApi<SearchResult>(`/api/memory?projectId=${enc(projectId)}&q=${enc(q)}${kind === "" ? "" : `&kind=${enc(kind)}`}`);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQ(draft.trim());
  };
  const r = res.data;
  const filtered = q !== "" || kind !== "";
  const any = useApi<SearchResult>(filtered && r?.results.length === 0 && !res.error ? `/api/memory?projectId=${enc(projectId)}&q=` : null);
  const rows = r?.results.map((m) => ({ m, review: completedReview(m) }));
  return (
    <Section
      title="메모리 찾기"
      action={
        <ActionButton
          size="sm"
          variant="ghost"
          className="rounded-md text-muted-foreground"
          disabled={readOnly}
          disabledReason={WHY_VIEWER}
          freeze={() => projectId}
          onAct={(pid) => post("/api/memory/reindex", { projectId: pid })}
          ok="파일에서 색인을 다시 만들었어요"
          after={res.reload}
        >
          <RefreshCw /> 색인 다시 만들기
        </ActionButton>
      }
      bodyClassName="space-y-3"
    >
      <form onSubmit={submit} className="flex min-w-0 gap-2" role="search">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="예: 결제 실패" aria-label="찾을 낱말" className="min-w-0 flex-1" maxLength={400} />
        <Button type="submit" keepOnSessionChange variant="outline" className="shrink-0 rounded-md">
          <Search /> 찾기
        </Button>
      </form>
      <div className="flex max-w-full gap-1.5 overflow-x-auto border-b border-border" role="group" aria-label="종류로 거르기">
        <button type="button" onClick={() => setKind("")} aria-pressed={kind === ""} className={cn("min-h-8 shrink-0 whitespace-nowrap border-b-2 px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", kind === "" ? "border-primary text-foreground" : "border-transparent hover:bg-muted")}>
          전부
        </button>
        {KIND_ORDER.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            aria-pressed={kind === k}
            className={cn("min-h-8 shrink-0 whitespace-nowrap border-b-2 px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", kind === k ? "border-primary text-foreground" : "border-transparent hover:bg-muted")}
          >
            <span aria-hidden="true">{KIND[k].sym} </span>
            {KIND[k].label}
          </button>
        ))}
      </div>
      {res.error ? (
        <ErrorState error={res.error} onRetry={res.reload} />
      ) : !r ? (
        <div className="space-y-2" aria-busy="true" aria-label="찾는 중">
          <Shimmer className="h-14" />
          <Shimmer className="h-14" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Tone tone="muted" className="h-5 text-xs">
              {MODE_TEXT[r.mode]}
            </Tone>
            <span className="tnum">{r.results.length}건</span>
          </div>
          {r.index === "rebuilt" && (
            <Notice tone="info" icon={<RefreshCw className="size-4" />}>
              <b>색인을 다시 만들었어요</b>(fts_stale) - 원본 파일과 달라서 파일에서 새로 읽었어요. {r.staleReason ?? ""}
            </Notice>
          )}
          {r.index === "stale" && (
            <Notice tone="bad" icon={<span aria-hidden="true">!</span>}>
              <b>색인이 낡았어요</b> - 검색이 일부만 될 수 있어요. {r.staleReason ?? ""}
            </Notice>
          )}
          {r.truncated && (
            <Notice tone="warn" icon={<span aria-hidden="true">✂</span>}>
              <b>일부만 찾았어요</b> - 상한(50건 · 짧은 낱말은 최근 5000줄)에 닿았어요. 없는 게 아니라 다 못 본 거예요. 낱말을 더 넣어 좁혀 보세요.
            </Notice>
          )}
          {r.results.length === 0 ? (
            filtered && (any.error !== null || any.data?.results.length !== 0) ? (
              <EmptyState onClearFilters={() => { setQ(""); setDraft(""); setKind(""); }} compact />
            ) : (
              <EmptyState compact title="아직 메모리가 없어요 - 메모를 남기거나 에이전트에게 일을 위임해 보세요" />
            )
          ) : (
            <>
              {rows?.some(({ review }) => review !== null) && <p className="text-xs text-muted-foreground">AI 리뷰 결과는 승인이 아니에요.</p>}
              <ListGroup aria-label="메모리">
                {rows?.map(({ m, review }) => <ResultRow key={m.id} m={m} review={review} />)}
              </ListGroup>
            </>
          )}
        </>
      )}
    </Section>
  );
}

function HandoffPanel({ projectId, readOnly }: { projectId: string; readOnly: boolean }) {
  const dir = useDir();
  const [workId, setWorkId] = useState("");
  const items = dir.work.filter((w) => w.projectId === projectId && w.status !== "done" && w.status !== "cancelled").slice(0, 60);
  const path = workId === "" ? `/api/handoff/project/${enc(projectId)}` : `/api/handoff/work/${enc(workId)}`;
  const h = useApi<Handoff>(path);
  const [text, setText] = useState("");
  // base: 글 칸에 불러온 판의 id. 보낼 때 이 id 를 baseId 로 보낸다 - 그 사이 다른 사람이 새 판을 쓰면 서버가 409 로 막는다.
  const [base, setBase] = useState<{ path: string; id: string; body: string } | null>(null);
  const loaded = h.data !== undefined && h.data !== null;
  const latestId = h.data?.latest?.id ?? "";
  const latestBody = h.data?.latest?.body ?? "";
  const dirty = base !== null && text !== base.body;
  const take = (p: string, id: string, body: string) => {
    setBase({ path: p, id, body });
    setText(body);
  };
  // 대상이 바뀌면 그 대상의 최신 판으로 맞춘다(쓰던 글을 다른 대상에 남기지 않게). 같은 대상에서 새 판이 오면 고치던 글이 없을 때만 맞춘다.
  useEffect(() => {
    if (!loaded) return;
    if (base !== null && base.path === path && (dirty || base.id === latestId)) return;
    take(path, latestId, latestBody);
  }, [path, loaded, latestId, latestBody, base, dirty]);
  const behind = base !== null && base.path === path && base.id !== latestId;
  const max = h.data?.maxBytes ?? 24 * 1024;
  const size = bytesOf(text);
  const over = size > max;
  return (
    <Section variant="boxed" title="handoff 문서" description="다음 사람·모델에게 이어받을 일을 남겨요. 고치면 새 판이 쌓이고 최신 판만 모델 지시에 붙어요.">
      <div className="space-y-3">
        <Field label="handoff 문서 대상" htmlFor="handoff-target"><NativeSelect id="handoff-target" value={workId} onChange={(e) => setWorkId(e.target.value)} aria-label="handoff 문서 대상" className="w-full">
          <NativeSelectOption value="">프로젝트 전체</NativeSelectOption>
          {items.map((w) => (
            <NativeSelectOption key={w.id} value={w.id}>
              이슈 · {collapseWorkTitle(w.title)}
            </NativeSelectOption>
          ))}
        </NativeSelect></Field>
        {h.error ? (
          <ErrorState error={h.error} onRetry={h.reload} />
        ) : !h.data ? (
          <Shimmer className="h-32" />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <FileClock className="size-3.5" aria-hidden="true" />
              {h.data.latest === null ? <span>아직 없어요 - 첫 판을 써 보세요</span> : <span className="tnum">판 {h.data.versions}개 · 최신</span>}
              {h.data.latest && <When iso={h.data.latest.at} />}
            </div>
            {behind && (
              <Notice tone="warn" icon={<FileClock className="size-4" />}>
                <b>그 사이 새 판이 생겼어요</b> - 고치던 글은 그대로 두었어요. 그냥 남기면 막혀요(겹쳐 쓰지 않게).{" "}
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => take(path, latestId, latestBody)}>
                  새 판 불러오기
                </button>
              </Notice>
            )}
            <Field label="handoff 문서" htmlFor="handoff-text"><Textarea id="handoff-text" value={text} onChange={(e) => setText(e.target.value)} rows={8} placeholder={"1. 지금 어디까지 했는지\n2. 다음에 할 일\n3. 조심할 것"} aria-label="handoff 문서" className="max-h-96 min-h-40 font-mono text-[13px]" readOnly={readOnly} /></Field>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={cn("tnum text-xs", over ? "font-semibold text-bad" : "text-muted-foreground")}>
                {(size / 1024).toFixed(1)} / {(max / 1024).toFixed(0)}KB
              </span>
              <ActionButton
                size="sm"
                variant="outline"
                className="rounded-md"
                disabled={readOnly || over || text.trim() === "" || text === latestBody}
                disabledReason={firstWhy([readOnly, WHY_VIEWER], overSizeWhy(size, max / 1024), [text.trim() === "", "handoff 문서를 입력해 주세요"], [text === latestBody, "최신 판과 같아요 - 고친 뒤 남길 수 있어요"])}
                freeze={() => ({ path, body: text, baseId: base?.path === path ? base.id : latestId })}
                onAct={(f) => api<Handoff>("PUT", f.path, { body: f.body, baseId: f.baseId }).then((r) => ({ r, path: f.path }))}
                ok="새 판으로 남겼어요"
                after={({ r, path: p }) => {
                  // 내가 남긴 판을 기준으로 삼는다(아니면 내 판을 "그 사이 생긴 새 판"으로 잘못 본다).
                  if (r.latest !== null) take(p, r.latest.id, r.latest.body);
                  h.reload();
                  bumpChange();
                }}
              >
                새 판으로 남기기
              </ActionButton>
            </div>
          </>
        )}
      </div>
    </Section>
  );
}

type NoteDraft = { title: string; body: string; kind: "note" | "fact" };
const EMPTY_NOTE: NoteDraft = { title: "", body: "", kind: "note" };

/** 새 메모 칸 - 쓰던 글은 부모(MemoryPage)가 들고 있다. 칸을 닫았다 열어도 글이 남는다(남기면 비운다). */
function NotePanel({ projectId, readOnly, draft, onDraft, onSaved }: { projectId: string; readOnly: boolean; draft: NoteDraft; onDraft: (d: NoteDraft) => void; onSaved: () => void }) {
  const { title, body, kind } = draft;
  const setTitle = (v: string) => onDraft({ ...draft, title: v });
  const setBody = (v: string) => onDraft({ ...draft, body: v });
  const setKind = (v: NoteDraft["kind"]) => onDraft({ ...draft, kind: v });
  return (
    <Section variant="boxed" title="새 메모" id="memo-new" description="사람이 아는 사실·함정을 남겨요.">
      <div className="space-y-2.5">
        <div className="flex min-w-0 gap-2">
          <Field label="종류" htmlFor="memo-kind"><NativeSelect id="memo-kind" value={kind} onChange={(e) => setKind(e.target.value === "fact" ? "fact" : "note")} aria-label="종류" className="shrink-0">
            <NativeSelectOption value="note">메모</NativeSelectOption>
            <NativeSelectOption value="fact">사실</NativeSelectOption>
          </NativeSelect></Field>
          <Field label="제목" htmlFor="memo-title" required className="min-w-0 flex-1"><Input id="memo-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="메모 제목" maxLength={200} className="min-w-0" readOnly={readOnly} /></Field>
        </div>
        <Field label="내용" htmlFor="memo-body" help="토큰 모양(GitHub·GitLab·AWS 키 등)과 Orbit 환경 변수의 비밀 값만 저장 전에 가려요. 비밀번호 같은 다른 비밀은 적지 마세요."><Textarea id="memo-body" value={body} onChange={(e) => setBody(e.target.value)} rows={3} aria-label="메모 내용" className="max-h-64" readOnly={readOnly} /></Field>
        <FormActions>
          <ActionButton
            size="sm"
            className="rounded-md"
            disabled={readOnly || title.trim() === ""}
            disabledReason={readOnly ? WHY_VIEWER : "제목을 적어 주세요"}
            freeze={() => ({ projectId, title: title.trim(), body, kind })}
            onAct={(f) => post("/api/memory", f)}
            ok="남겼어요"
            after={() => {
              onDraft(EMPTY_NOTE); // 남긴 글은 비운다
              onSaved();
            }}
          >
            <NotebookPen /> 남기기
          </ActionButton>
        </FormActions>
      </div>
    </Section>
  );
}

export function MemoryPage({ presetProject }: { presetProject: string }) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const readOnly = session?.person.role === "viewer";
  // 고른 프로젝트는 주소(?project=)에 남긴다 - 뒤로가기로 돌아와도 같은 서랍(ORB-262).
  const [pickedRaw, setPicked] = useQueryState("project", "");
  const picked = pickedRaw || presetProject;
  const projects = dir.projects;
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, projects.map((p) => p.id));
  const projectId = picked !== "" && projects.some((p) => p.id === picked) ? picked : defaultProject.current;
  const [nonce, setNonce] = useState(0);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState<NoteDraft>(EMPTY_NOTE); // 칸을 닫아도 쓰던 글은 남는다(O3b-9)
  return (
    <div className="space-y-7">
      <PageHeader
        title="메모리"
        description="프로젝트에 쌓인 실행 요약·결정·메모를 찾아봐요."
        actions={
          projects.length > 0 && (
            <>
              <NativeSelect value={projectId} onChange={(e) => setPicked(e.target.value)} aria-label="프로젝트" className="max-w-[16rem]">
                {projects.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <Button size="sm" variant={noteOpen ? "outline" : "default"} disabled={readOnly} aria-expanded={noteOpen} onClick={() => { const open = !noteOpen; setNoteOpen((v) => !v); if (open) requestAnimationFrame(() => jumpToForm("memo-new")); }}>
                <NotebookPen /> {noteOpen ? "메모 닫기" : "메모 남기기"}
              </Button>
              <Why why={readOnly ? WHY_VIEWER : null} />
            </>
          )
        }
      />
      {dir.attention?.summary.estop === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">검색과 기록 기준</summary><Why why="원본은 이 PC의 파일이에요. 검색 색인은 파일에서 다시 만들 수 있어요. 짧은 낱말도 찾고 큰따옴표로 묶으면 붙은 구절로 찾아요." /></details>
      {!dir.ready ? (
        <Shimmer className="h-64" />
      ) : projectId === "" ? (
        <div className="surface">
          <EmptyState
            title="메모리를 쌓을 프로젝트가 없어요"
            hint="프로젝트를 만들면 그 프로젝트의 메모리 서랍이 생겨요."
            action={<NeedButtons actions={NEED_PROJECT.actions} size="default" />}
          />
        </div>
      ) : (
        <div className="space-y-7">
          {noteOpen && <NotePanel projectId={projectId} readOnly={readOnly} draft={note} onDraft={setNote} onSaved={() => { setNonce((n) => n + 1); setNoteOpen(false); }} />}
          <div key={`${projectId}:${nonce}`} className="min-w-0">
            <SearchPanel projectId={projectId} readOnly={readOnly} />
          </div>
          <HandoffPanel key={projectId} projectId={projectId} readOnly={readOnly} />
        </div>
      )}
    </div>
  );
}
