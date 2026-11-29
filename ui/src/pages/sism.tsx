// SI/SM - 고객사 운영 묶음. 하위 탭(주소 #/sism?tab=…): 요청(SLA 기한·임박·위반) · 고객사(계약·SLA·프로젝트 잇기) · SLA 정책 · 공수(확정 카드) · 보고서(미리보기·내려받기).
// 규칙: 서버 글은 React 텍스트로만 · 지우기는 확인창 · 공수 합계는 확정 기록만(미확정은 추정으로 따로) · 시각은 UTC 기준이라고 적는다.
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { keepDefaultProject } from "@/lib/project-pick";
import { CalendarClock, ChevronDown, Download, FileText, Handshake, Link2, Plus, Receipt, ShieldCheck, Siren, Timer, Trash2, Wrench } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, EmptyState, ErrorState, FormActions, IdChip, NeedButtons, ProjectNeed, Notice, PageHeader, PageSkeleton, ListGroup, ListRow, ListSkeleton, Field, fieldAria, Section, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { SpecForm, type FormValues } from "@/components/spec-form";
import { useApi, type ApiState } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { go, useQueryState } from "@/hooks/use-route";
import { api, enc, get, post } from "@/lib/api";
import { PRIORITY, WORK, WORK_KIND, cardTitleText, type ToneName } from "@/lib/labels";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import { firstWhy } from "@/lib/form-why";
import { localStamp } from "@/lib/format";
import { focusSection } from "@/lib/focus-section";
import { josa } from "@/lib/plain";

// ── 서버가 돌려주는 모양(src/sism 에서 화면에 필요한 만큼) ──
type Target = { respondMin: number; resolveMin: number };
type Policy = { id: string; name: string; targets: Record<string, Target>; businessHours: boolean; bizStartHour: number; bizEndHour: number; utcOffsetMin: number; version: number };
type Customer = { id: string; name: string; contractStart: string | null; contractEnd: string | null; contact: string; slaPolicyId: string | null; slaPolicyName: string | null; note: string; projects: { id: string; name: string }[]; version: number };
type SlaState = "none" | "ok" | "warn" | "breach" | "met" | "missed" | "closed";
type SmRequest = {
  workItemId: string;
  projectId: string;
  projectName: string;
  customerName: string | null;
  title: string;
  kind: string;
  priority: string;
  status: string;
  reporter: string;
  receivedAt: string;
  respondBy: string | null;
  resolveBy: string | null;
  respondedAt: string | null;
  resolvedAt: string | null;
  respond: SlaState;
  resolve: SlaState;
  contractNote: string | null;
};
type ReportItem = Pick<SmRequest, "workItemId" | "title" | "kind" | "priority" | "status" | "receivedAt" | "respondBy" | "respondedAt" | "respond" | "resolveBy" | "resolvedAt" | "resolve" | "contractNote">;
type TimeEntry = {
  id: string;
  projectId: string;
  projectName: string;
  personId: string;
  personName: string;
  minutes: number;
  date: string;
  note: string;
  status: "claimed" | "confirmed";
  confirmedByName: string | null;
  confirmedAt: string | null;
  corrects: string | null;
  correctedBy: string | null;
  version: number;
};
type PersonTime = { personId: string; name: string; confirmedMinutes: number; claimedMinutes: number; mm: number };
type TimeSummary = { month: string; mmHours: number; confirmedMinutes: number; confirmedCount: number; mm: number; claimedMinutes: number; claimedCount: number; pendingCorrections: number; byPerson: PersonTime[] };
type Rate = { met: number; missed: number; pending: number; noDeadline: number; closed: number; rate: number | null };
type Report = {
  customer: { id: string; name: string; contractStart: string | null; contractEnd: string | null };
  month: string;
  generatedAt: string;
  projects: { id: string; name: string }[];
  requests: { total: number; counted: number; countsTruncated: boolean; byKind: Record<string, number>; byPriority: Record<string, number>; open: number; cancelled: number; outOfContract: number; items: ReportItem[]; itemsTruncated: boolean };
  sla: { respond: Rate; resolve: Rate };
  avg: { respondMinutes: number | null; respondedCount: number; resolveMinutes: number | null; resolvedCount: number };
  changes: { resolvedChangeRequests: number; runs: { runId: string; commit: string | null; receiptIds: string[]; cardIds: string[] }[]; approvals: { id: string; kind: string; title: string }[]; note: string };
  time: TimeSummary;
  cost: { available: boolean; note: string; knownUsd: number; reported: { count: number; usd: number }; estimated: { count: number; usd: number }; unpriced: { count: number }; subscription: { count: number } };
};
type ReportFile = { filename: string; contentType: string; body: string };

// ── 작은 도우미 ──
const PRIOS = ["P1", "P2", "P3", "P4"] as const;
const SM_KIND: [string, string][] = [
  ["incident", "장애"],
  ["change", "변경"],
  ["inquiry", "문의"],
];
const SLA: Record<SlaState, { sym: string; text: string; tone: ToneName }> = {
  none: { sym: "-", text: "기한 없음", tone: "muted" },
  ok: { sym: "◯", text: "여유", tone: "info" },
  warn: { sym: "▲", text: "임박(75%)", tone: "warn" },
  breach: { sym: "■", text: "넘김", tone: "bad" },
  met: { sym: "✓", text: "지킴", tone: "ok" },
  missed: { sym: "✕", text: "늦음", tone: "bad" },
  closed: { sym: "-", text: "취소", tone: "muted" },
};

export function fmtMin(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "없음";
  const m = Math.round(n);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}분`;
  return r === 0 ? `${h}시간` : `${h}시간 ${r}분`;
}
const pct = (r: Rate) => (r.rate === null ? "해당 없음" : `${(r.rate * 100).toFixed(1)}%`);
const thisMonth = () => new Date().toISOString().slice(0, 7);
const today = () => new Date().toISOString().slice(0, 10);
const offsetText = (m: number) => {
  const sign = m < 0 ? "-" : "+";
  const a = Math.abs(m);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 === 0 ? "" : `:${String(a % 60).padStart(2, "0")}`}`;
};
const refresh = () => bumpChange();

/** 기한이 하나도 없는 열린 요청의 이유(ORB-273 - 4초 알림만 있었다). 서버 판정과 같은 갈래: 고객사 없음 / 고객사 SLA 정책 없음. */
// 보고서 줄은 고객사 안의 줄이라 customerName 이 없다(undefined) - 그때는 고객사가 있는 것으로 본다.
export function noSlaWhy(r: { respond: string; resolve: string; customerName?: string | null }): string | null {
  if (r.respond !== "none" || r.resolve !== "none") return null;
  return r.customerName === null ? "고객사에 연결하지 않은 프로젝트라 SLA 기한을 계산하지 않았어요 -" : "이 고객사의 SLA 정책이 없거나 이 우선순위 시한이 없어 기한을 계산하지 않았어요 -";
}

/** 펼친 칸의 기한 표지 - 상대 시간(29분 뒤) 옆에 실제 시각도 글자로 둔다(#484). 끝난 기한은 끝낸 시각, 기한은 '…까지'. */
function SlaBadge({ state, deadline, at }: { state: SlaState; deadline: string | null; at?: string | null }) {
  const s = SLA[state];
  const done = state === "met" || state === "missed";
  const shown = done ? at ?? null : deadline !== null && state !== "closed" ? deadline : null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Tone tone={s.tone} className="h-5 px-2 text-xs" title={s.text}>
        <span aria-hidden="true">{s.sym}</span>
        {s.text}
      </Tone>
      {shown !== null && <When iso={shown} className="text-xs" />}
      {shown !== null && <span className="tnum whitespace-nowrap text-xs text-muted-foreground">{done ? localStamp(shown) : `${localStamp(shown)}까지`}</span>}
    </span>
  );
}

function PriorityChip({ p }: { p: string }) {
  return (
    <Tone tone={PRIORITY[p]?.tone ?? "muted"} className="h-5 px-1.5 font-mono text-xs" title={`${p} ${PRIORITY[p]?.text ?? ""}`}>
      {p}
    </Tone>
  );
}

function Kpi({ label, value, hint, tone = "muted", icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: ToneName; icon?: ReactNode }) {
  return (
    <div className="surface flex min-w-0 flex-col gap-1 p-4">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className={cn("tnum text-2xl font-semibold tracking-tight", tone === "bad" && "text-bad", tone === "warn" && "text-warn", tone === "ok" && "text-ok")}>{value}</span>
      {hint && <span className="text-xs text-pretty text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** 서버가 만든 문서 본문을 파일로 저장한다(HTML 로 화면에 넣지 않는다). */
function saveFile(f: ReportFile) {
  const url = URL.createObjectURL(new Blob([f.body], { type: f.contentType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = f.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type TabKey = "requests" | "customers" | "sla" | "time" | "report";
const TABS: { key: TabKey; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { key: "requests", label: "요청", icon: Siren },
  { key: "customers", label: "고객사", icon: Handshake },
  { key: "sla", label: "SLA", icon: ShieldCheck },
  { key: "time", label: "공수", icon: Timer },
  { key: "report", label: "보고서", icon: FileText },
];

export function SismPage({ tab }: { tab: string }) {
  const [addRequest, setAddRequest] = useState(0);
  const [add, setAdd] = useQueryState("add", "");
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const t: TabKey = TABS.some((x) => x.key === tab) ? (tab as TabKey) : "requests";
  const ps = useApi<{ policies: Policy[] }>("/api/sla-policies");
  const cs = useApi<{ customers: Customer[] }>("/api/customers");
  const canAdd = t !== "report" && (owner || t === "requests" || t === "time");
  const adding = canAdd && (addRequest > 0 || (t === "sla" && add === "1"));
  const policyCount = ps.error ? undefined : ps.data?.policies.length;
  const needsSla = adding && t === "customers" && policyCount === 0;
  const formReady = t === "customers" ? policyCount !== undefined && !!cs.data && !cs.error : t !== "sla" || policyCount !== undefined;
  const focusId = needsSla ? "sism-need-sla" : adding && formReady ? `sism-add-${t}` : null;
  useEffect(() => {
    if (focusId === "sism-need-sla") focusSection(focusId);
    else if (focusId) jumpToForm(focusId);
  }, [focusId, addRequest]);
  const closeForm = () => {
    setAddRequest(0);
    if (add) setAdd("");
  };
  return (
    <div className="space-y-7">
      <PageHeader
        title="SI/SM"
        description="고객 요청을 받고 SLA 기한과 공수를 관리해요."
        actions={canAdd ? <>
          <Button variant={needsSla ? "outline" : "default"} onClick={() => setAddRequest((n) => n + 1)}><Plus />{t === "requests" ? "요청 받기" : t === "customers" ? "고객사 추가" : t === "sla" ? "정책 추가" : "공수 입력"}</Button>
          {needsSla && <Notice action={<Button asChild size="sm"><a id="sism-need-sla" href="#/sism?tab=sla&add=1">SLA 정책 추가</a></Button>}>
            먼저 SLA 정책을 추가해 주세요.
          </Notice>}
        </> : undefined}
      />
      <details className="text-[13px] text-muted-foreground"><summary className="min-h-6 cursor-pointer">SLA와 공수 계산 안내</summary><p>기한의 75%가 지나면 임박으로 표시해요. 공수는 확정 카드에 답하고 적용해야 합계에 들어가요.</p></details>
      <nav aria-label="SI/SM 화면" className="flex max-w-full overflow-x-auto border-b border-border">
          {TABS.map((x) => {
            const I = x.icon;
            return (
              <a key={x.key} href={`#/sism?tab=${enc(x.key)}`} onClick={() => setAddRequest(0)} aria-current={t === x.key ? "page" : undefined} className={cn("flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 min-h-8 px-2 py-1 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3", t === x.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                <I className="size-3.5" /> {x.label}
              </a>
            );
          })}
      </nav>
      <SetupGuide ps={ps} cs={cs} />
      {t === "requests" && <RequestsTab adding={adding} onDone={closeForm} />}
      {t === "customers" && <CustomersTab ps={ps} cs={cs} adding={adding && !needsSla} onDone={closeForm} />}
      {t === "sla" && <SlaTab ps={ps} adding={adding} onDone={closeForm} />}
      {t === "time" && <TimeTab adding={adding} onDone={closeForm} />}
      {t === "report" && <ReportTab />}
    </div>
  );
}

type PolicyRead = ApiState<{ policies: Policy[] }>;
type CustomerRead = ApiState<{ customers: Customer[] }>;

function SetupGuide({ ps, cs }: { ps: PolicyRead; cs: CustomerRead }) {
  const dir = useDir();
  if (ps.error || cs.error) return <ErrorState error={ps.error ?? cs.error!} onRetry={() => { ps.reload(); cs.reload(); }} />;
  if (!ps.data || !cs.data || !dir.ready) return null;
  const steps = [
    { label: "SLA 정책 추가", tab: "sla", done: ps.data.policies.length > 0 },
    { label: "고객사 추가", tab: "customers", done: cs.data.customers.length > 0 },
    { label: "프로젝트 연결", tab: "customers", done: dir.projects.some((p) => p.customerId !== null) },
    { label: "요청 받기", tab: "requests", done: false },
  ];
  const current = steps.findIndex((s) => !s.done);
  if (current === 3) return null;
  return (
    <Section title="처음 사용하는 순서" description="정책을 추가하고 고객사와 프로젝트를 연결하면 요청에 SLA 기한이 붙어요.">
      <ol className="grid gap-2 sm:grid-cols-4">
        {steps.map((s, i) => <li key={s.label}><a href={`#/sism?tab=${s.tab}`} aria-current={i === current ? "step" : undefined} className={cn("block rounded-lg border px-3 py-2 text-sm", i === current && "border-primary bg-primary/5 font-semibold text-primary")}><span aria-hidden="true">{s.done ? "✓ " : `${i + 1}. `}</span>{s.label}{i === current && <span className="block text-xs">여기부터 시작해 주세요</span>}</a></li>)}
      </ol>
    </Section>
  );
}

// ── 요청 ──

function RequestsTab({ adding, onDone }: { adding: boolean; onDone: () => void }) {
  const dir = useDir();
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, dir.projects.map((p) => p.id));
  const [all, setAll] = useState(false);
  const q = useApi<{ requests: SmRequest[] }>(all ? "/api/sism/requests" : "/api/sism/requests?open=1");
  const projectOpts: [string, string][] = dir.projects.map((p) => [p.id, p.name]);
  const form =
    projectOpts.length === 0 ? (
      <EmptyState
        compact
        title="먼저 프로젝트가 필요해요"
        hint="운영(SM) 프로젝트를 만들고 고객사에 연결해 주세요. 저장소를 붙여 만든 프로젝트도 돼요."
        action={<NeedButtons actions={[{ label: "운영(SM) 프로젝트 만들기", create: "project", preset: { mode: "sm" } }, { label: "저장소 붙이기", create: "repo" }]} />}
      />
    ) : (
      <SpecForm
        columns={2}
        submitLabel="요청 받기"
        fields={[
          { name: "title", label: "제목", required: true, wide: true, placeholder: "예: 주문 화면이 열리지 않아요" },
          { name: "projectId", label: "프로젝트", type: "select", options: projectOpts, value: defaultProject.current },
          { name: "kind", label: "종류", type: "select", options: SM_KIND, value: "incident" },
          { name: "priority", label: "우선순위", type: "select", options: PRIOS.map((p): [string, string] => [p, `${p} ${PRIORITY[p]?.text ?? ""}`]), value: "P3" },
          { name: "reporter", label: "요청한 사람(선택)", placeholder: "고객사 담당자 이름" },
          { name: "body", label: "내용", type: "textarea" },
        ]}
        onSubmit={async (v: FormValues) => {
          const r = await post<{ item: { id: string }; warnings: string[]; slaComputed?: boolean }>("/api/sism/requests", v);
          if (r.slaComputed === true) toast("요청을 받았어요 - SLA 기한을 계산했어요", "ok");
          else toast("요청을 받았어요", "info");
          for (const w of r.warnings) toast(w, "warn");
          refresh();
          onDone();
        }}
      />
    );
  return (
    <div className="space-y-7">
      <Section
        title={all ? "모든 요청" : "열린 요청"}
        description="응답·해결 가운데 더 급한 기한을 먼저 보여요."
        action={
          <div role="group" aria-label="상태 필터" className="flex gap-1">
            <Button size="sm" variant={all ? "ghost" : "secondary"} className="rounded-md" aria-pressed={!all} onClick={() => setAll(false)}>열림</Button>
            <Button size="sm" variant={all ? "secondary" : "ghost"} className="rounded-md" aria-pressed={all} onClick={() => setAll(true)}>전체</Button>
          </div>
        }
       
      >
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.reload} />
        ) : !q.data ? (
          <ListSkeleton rows={4} />
        ) : q.data.requests.length === 0 ? (
          <EmptyState compact title="열린 요청이 없어요 - 고객사가 평온해요" hint={projectOpts.length === 0 ? "먼저 프로젝트를 만들면 장애·변경·문의를 받아 기한을 지켜봐요." : "장애·변경·문의를 받으면 여기서 기한을 지켜봐요. 요청은 위의 「요청 받기」를 눌러 적어요."} />
        ) : (
          <ListGroup>
            {q.data.requests.map((r) => (
              <RequestRow key={r.workItemId} r={r} full />
            ))}
          </ListGroup>
        )}
      </Section>
      {adding && <Section variant="boxed" id="sism-add-requests" title="새 요청">{form}</Section>}
    </div>
  );
}

/** 요청 한 줄. full 이면 고객사·프로젝트·요청자와 "응답함" 버튼까지(보고서 미리보기에서는 읽기만). */
function RequestRow({ r, full }: { r: ReportItem & Partial<Pick<SmRequest, "customerName" | "projectName" | "reporter" | "projectId">>; full?: boolean }) {
  const closed = r.status === "done" || r.status === "cancelled";
  const deadlines = [
    { label: "응답", state: r.respond, deadline: r.respondBy, at: r.respondedAt },
    { label: "해결", state: r.resolve, deadline: r.resolveBy, at: r.resolvedAt },
  ];
  // 줄에는 더 급한 기한 하나 - 이미 어긴 기한(늦음)이 아직 여유 있는 기한보다 먼저 보인다
  const rank: Record<SlaState, number> = { breach: 0, warn: 1, missed: 2, ok: 3, met: 4, none: 5, closed: 6 };
  const urgent = [...deadlines].sort((a, b) => rank[a.state] - rank[b.state] || (Date.parse(a.deadline ?? "") || Infinity) - (Date.parse(b.deadline ?? "") || Infinity))[0]!;
  const sla = SLA[urgent.state];
  const noSla = noSlaWhy(r);
  const [open, setOpen] = useState(false);
  const detailId = useId();
  // 줄은 이슈로 가는 링크 하나, 펼치기는 링크 밖 형제 버튼(aria-expanded) - summary 안에 링크·버튼을 겹쳐 넣지 않는다.
  // 표지는 셋까지: 우선순위 · 기한(SLA 가 없으면 'SLA 없음') · 상태(계약 기간 밖이면 그 경고가 상태 자리를 쓰고 상태는 펼친 칸에)
  return (
    <div className="min-w-0">
      <ListRow
        href={`#/work/${enc(r.workItemId)}`}
        title={r.title}
        // 요청 종류(장애·변경·문의)는 전체 목록에서도 보인다(main 과 같음 - RV3-M6)
        meta={full ? `${WORK_KIND[r.kind] ?? r.kind} · ${r.customerName ?? "고객사 없음"}` : WORK_KIND[r.kind] ?? r.kind}
        badges={<><PriorityChip p={r.priority} />{noSla ? <Tone tone="warn" title={noSla.replace(/ -$/, "")}>▲ SLA 없음</Tone> : <Tone tone={sla.tone}>{sla.sym} {urgent.label} {sla.text}{urgent.deadline && !["none", "closed", "met", "missed"].includes(urgent.state) && <When iso={urgent.deadline} />}</Tone>}{r.contractNote ? <Tone tone="warn" title={`계약 기간 밖: ${r.contractNote}`}>▲ 계약 기간 밖</Tone> : <StateBadge k={r.status} table={WORK} />}</>}
        action={
          <Button size="icon-sm" variant="ghost" aria-expanded={open} aria-controls={detailId} aria-label={`${r.title} 기한 자세히`} onClick={() => setOpen((v) => !v)}>
            <ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} aria-hidden="true" />
          </Button>
        }
      />
      {full && r.respondedAt === null && !closed && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
          <ActionButton size="sm" variant="outline" aria-label={`응답함 - ${r.title} 첫 응답`}
            confirmTitle="첫 응답을 기록할까요?" confirm={`'${r.title}' 에 지금 시각을 첫 응답으로 남겨요. 첫 응답은 되돌릴 수 없고 SLA 응답 판정에 쓰여요.`} confirmLabel="응답함"
            onAct={() => post<{ already: boolean }>(`/api/work/${enc(r.workItemId)}/respond`, {})} ok={(x) => x.already ? "이미 응답한 요청이에요" : "첫 응답을 기록했어요"} after={refresh}>응답함</ActionButton>
        </div>
      )}
      <div id={detailId} hidden={!open} className="space-y-2 border-t border-border p-3 text-xs">
        {deadlines.map((d) => <div key={d.label} className="flex flex-wrap items-center gap-2"><span>{d.label}</span><SlaBadge state={d.state} deadline={d.deadline} at={d.at} /></div>)}
        {r.contractNote && <div className="flex flex-wrap items-center gap-2"><span>상태</span><StateBadge k={r.status} table={WORK} /></div>}
        {full && <p className="break-words">{r.projectName}{r.reporter ? ` · 요청한 사람 ${r.reporter}` : ""}</p>}
        {noSlaWhy(r) && <p>{noSlaWhy(r)} <a href={`#/sism?tab=customers${r.projectId ? `&project=${enc(r.projectId)}` : ""}`} className="inline-flex min-h-6 items-center text-primary hover:underline">{r.customerName === null ? "고객사 연결" : "고객사 SLA 정책 정하기"}</a></p>}
        {r.contractNote && <p className="text-warn">계약 기간 밖: {r.contractNote}</p>}
      </div>
    </div>
  );
}

// ── 고객사 ──

function CustomersTab({ ps, cs, adding, onDone }: { ps: PolicyRead; cs: CustomerRead; adding: boolean; onDone: () => void }) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const err = cs.error ?? ps.error;
  if (err) return <ErrorState error={err} onRetry={() => (cs.reload(), ps.reload())} />;
  if (!cs.data || !ps.data) return <PageSkeleton />;
  const customers = cs.data.customers;
  const policyOpts: [string, string][] = ps.data.policies.map((p): [string, string] => [p.id, p.name]);
  return (
    <div className="space-y-7">
      <Section title="고객사" description="계약 기간 밖에 받은 요청은 받되 경고해요(날짜는 UTC 기준).">
        {customers.length === 0 ? (
          <EmptyState compact title="고객사가 아직 없어요" hint={owner ? "위의 「고객사 추가」를 눌러 고객사를 추가하고 SLA 정책을 연결해 주세요." : "고객사는 이 PC 의 전체 owner 가 추가해요."} />
        ) : (
          <ListGroup>
            {customers.map((c) => (
              <details key={c.id} className="min-w-0"><summary className="min-h-10 cursor-pointer list-none"><ListRow title={c.name} meta={c.contact || "담당자 없음"} badges={<Tone tone={c.slaPolicyName ? "info" : "warn"}>{c.slaPolicyName ? `✓ ${c.slaPolicyName}` : "▲ SLA 없음"}</Tone>} /></summary><div className="space-y-3 border-t border-border p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <b className="min-w-0 truncate text-sm" title={c.name}>{c.name}</b>
                  <Tone tone={c.slaPolicyName ? "info" : "warn"} className="h-5 px-2 text-xs">
                    <ShieldCheck className="size-3" aria-hidden="true" /> {c.slaPolicyName ?? "SLA 없음"}
                  </Tone>
                  <span className="ml-auto flex items-center gap-1.5">
                    <IdChip id={c.id} max="7rem" />
                    {owner && (
                      <ActionButton
                        size="icon-sm"
                        variant="ghost"
                        title="지우기"
                        danger
                        confirmTitle={`${c.name}${josa(c.name, "을", "를")} 지울까요?`}
                        confirm="연결된 프로젝트나 받은 요청이 있으면 지우지 않아요(보고서가 이 고객사를 가리켜요)."
                        confirmLabel="지우기"
                        onAct={() => api("DELETE", `/api/customers/${enc(c.id)}`, {})}
                        ok="지웠어요"
                        after={refresh}
                      >
                        <Trash2 />
                        <span className="sr-only">지우기</span>
                      </ActionButton>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock className="size-3.5" aria-hidden="true" />
                    {c.contractStart === null && c.contractEnd === null ? "계약 기간 미등록" : `${c.contractStart ?? "?"} ~ ${c.contractEnd ?? "?"}`}
                  </span>
                  {c.contact && <span>담당 {c.contact}</span>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c.projects.length === 0 ? (
                    <span className="text-xs text-muted-foreground">연결된 프로젝트 없음</span>
                  ) : (
                    c.projects.map((p) => (
                      <a key={p.id} href={`#/projects/${enc(p.id)}`} className="rounded-md bg-muted px-2.5 py-0.5 text-xs hover:bg-muted/70">
                        {p.name}
                      </a>
                    ))
                  )}
                </div>
                {c.note && <p className="text-xs whitespace-pre-wrap text-muted-foreground">{c.note}</p>}
              </div></details>
            ))}
          </ListGroup>
        )}
      </Section>
      <div className="space-y-7">
        <LinkProject customers={customers} projects={dir.projects.map((p) => ({ id: p.id, name: p.name, customerId: p.customerId }))} />
        {owner && adding ? (
          <Section variant="boxed" id="sism-add-customers" title="새 고객사">
            <SpecForm
              submitLabel="추가"
              fields={[
                { name: "name", label: "이름", required: true },
                { name: "contractStart", label: "계약 시작일(선택)", placeholder: "2026-01-01", mono: true },
                { name: "contractEnd", label: "계약 종료일(선택)", placeholder: "2026-12-31", mono: true },
                { name: "contact", label: "담당자(선택)" },
                { name: "slaPolicyId", label: "SLA 정책", type: "select", required: true, options: policyOpts, value: ps.data.policies[0]?.id ?? "" },
                { name: "note", label: "메모(선택)", type: "textarea" },
              ]}
              onSubmit={async (v) => {
                await post("/api/customers", v);
                toast("고객사를 추가했어요", "ok");
                refresh();
                onDone();
              }}
            />
          </Section>
        ) : (
          <Why why={owner ? null : "고객사·SLA 정책은 전체 owner 만 추가하고 고쳐요."} />
        )}
      </div>
    </div>
  );
}

function LinkProject({ customers, projects }: { customers: Customer[]; projects: { id: string; name: string; customerId: string | null }[] }) {
  // 요청 줄의 「고객사에 잇기」가 주소에 실어 온 프로젝트를 골라 둔다(ORB-292 S49).
  const [pid, setPid] = useQueryState("project", "");
  const [cid, setCid] = useState("");
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, projects.map((p) => p.id));
  const project = projects.find((p) => p.id === pid) ?? projects.find((p) => p.id === defaultProject.current);
  const current = customers.find((c) => c.id === project?.customerId);
  // 할 일이 없으면 주 버튼을 끈다(ORB-265) - 끊을 고객사가 없는데 「끊기」, 이미 이은 고객사에 「잇기」
  const linkWhy = firstWhy([project === undefined, "프로젝트를 골라 주세요"], [cid === "" && !project?.customerId, "해제할 고객사가 없어요 - 연결할 고객사를 골라 주세요"], [cid !== "" && cid === project?.customerId, "이미 이 고객사에 연결되어 있어요"]);
  return (
    <Section title="프로젝트 연결" description="프로젝트를 고객사에 연결하면 그 프로젝트의 요청에 고객사 SLA 가 붙어요. 프로젝트 owner 만 바꿔요.">
      {projects.length === 0 ? (
        <ProjectNeed />
      ) : (
        <div className="flex flex-col gap-3">
          <Field label="프로젝트" htmlFor="sism-link-project"><NativeSelect {...fieldAria("sism-link-project")} aria-label="프로젝트" value={project?.id ?? ""} onChange={(e) => setPid(e.target.value)} className="w-full">
            {projects.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect></Field>
          <p className="text-xs text-muted-foreground">지금: {current?.name ?? "고객사 없음"}</p>
          <Field label="고객사" htmlFor="sism-link-customer"><NativeSelect {...fieldAria("sism-link-customer")} aria-label="고객사" value={cid} onChange={(e) => setCid(e.target.value)} className="w-full">
            <NativeSelectOption value="">고객사 연결 해제</NativeSelectOption>
            {customers.map((c) => (
              <NativeSelectOption key={c.id} value={c.id}>
                {c.name}
              </NativeSelectOption>
            ))}
          </NativeSelect></Field>
          <ActionButton
            className="rounded-md"
            disabled={linkWhy !== null}
            disabledReason={linkWhy}
            freeze={() => ({ projectId: project?.id ?? "", customerId: cid })}
            confirmTitle={cid === "" ? `${project?.name ?? ""}의 고객사 연결을 해제할까요?` : `${project?.name ?? ""}${josa(project?.name ?? "", "을", "를")} ${customers.find((c) => c.id === cid)?.name ?? ""} 에 연결할까요?`}
            confirm="앞으로 받는 요청의 SLA 기한이 바뀌어요. 이미 받은 요청의 기한은 그대로예요."
            confirmLabel={cid === "" ? "연결 해제" : "연결"}
            onAct={(f) => api("PUT", `/api/sism/projects/${enc(f.projectId)}/customer`, { customerId: f.customerId === "" ? null : f.customerId })}
            ok={cid === "" ? "고객사 연결을 해제했어요" : "고객사에 연결했어요"}
            after={refresh}
          >
            <Link2 /> {cid === "" ? "연결 해제" : "연결"}
          </ActionButton>
        </div>
      )}
    </Section>
  );
}

// ── SLA 정책 ──

const DEFAULT_TARGETS: Record<string, [number, number]> = { P1: [30, 240], P2: [60, 480], P3: [240, 1440], P4: [480, 4320] };
/** 우선순위마다 폼 칸 이름(응답·해결). */
const TARGET_FIELDS = PRIOS.map((p) => ({ p, respond: `${p}r`, resolve: `${p}s` }));

function SlaTab({ ps, adding, onDone }: { ps: PolicyRead; adding: boolean; onDone: () => void }) {
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  if (ps.error) return <ErrorState error={ps.error} onRetry={ps.reload} />;
  if (!ps.data) return <PageSkeleton />;
  const policies = ps.data.policies;
  const fields = TARGET_FIELDS.flatMap((f) => {
    const d = DEFAULT_TARGETS[f.p] ?? [60, 480];
    const respond = { name: f.respond, label: `${f.p} 응답(분)`, type: "number" as const, value: String(d[0]), required: true };
    const resolve = { name: f.resolve, label: `${f.p} 해결(분)`, type: "number" as const, value: String(d[1]), required: true };
    return [respond, resolve];
  });
  return (
    <div className="space-y-7">
      <Section title="SLA 정책" description="우선순위마다 응답·해결 시한이에요. 정책을 바꿔도 이미 받은 요청의 기한은 그대로예요.">
        {policies.length === 0 ? (
          <EmptyState compact title="SLA 정책이 없어요" hint="정책이 없으면 요청에 기한이 붙지 않아요." />
        ) : (
          <ListGroup>
            {policies.map((p) => (
              <details key={p.id} className="min-w-0"><summary className="min-h-10 cursor-pointer list-none"><ListRow title={p.name} meta={p.businessHours ? `업무 시간 월~금 ${p.bizStartHour}~${p.bizEndHour}시` : "24시간 계산"} /></summary><div className="space-y-3 border-t border-border p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <b className="min-w-0 truncate" title={p.name}>{p.name}</b>
                  <Tone tone={p.businessHours ? "info" : "muted"} className="h-5 px-2 text-xs">
                    {p.businessHours ? `업무 시간 월~금 ${p.bizStartHour}~${p.bizEndHour}시 (${offsetText(p.utcOffsetMin)})` : "24시간 계산"}
                  </Tone>
                  <span className="ml-auto flex items-center gap-1.5">
                    <IdChip id={p.id} max="7rem" />
                    {owner && (
                      <ActionButton
                        size="icon-sm"
                        variant="ghost"
                        title="지우기"
                        danger
                        confirmTitle={`'${p.name}' 정책을 지울까요?`}
                        confirm="이 정책을 쓰는 고객사가 있으면 지우지 않아요."
                        confirmLabel="지우기"
                        onAct={() => api("DELETE", `/api/sla-policies/${enc(p.id)}`, {})}
                        ok="지웠어요"
                        after={refresh}
                      >
                        <Trash2 />
                        <span className="sr-only">지우기</span>
                      </ActionButton>
                    )}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {PRIOS.map((k) => (
                    <div key={k} className="rounded-lg bg-muted/50 px-2.5 py-2 text-xs">
                      <PriorityChip p={k} />
                      <div className="mt-1 tnum">응답 {fmtMin(p.targets[k]?.respondMin)}</div>
                      <div className="tnum text-muted-foreground">해결 {fmtMin(p.targets[k]?.resolveMin)}</div>
                    </div>
                  ))}
                </div>
              </div></details>
            ))}
          </ListGroup>
        )}
      </Section>
      {owner && adding ? (
        <Section variant="boxed" id="sism-add-sla" title="새 SLA 정책">
          <SpecForm
            columns={2}
            submitLabel="추가"
            fields={[
              { name: "name", label: "이름", required: true, wide: true },
              ...fields,
              { name: "businessHours", label: "업무 시간으로만 세기(월~금)", type: "checkbox", value: false, hint: "주말과 업무 시간 밖은 세지 않아요. 공휴일은 따로 빼지 않아요." },
              { name: "bizStartHour", label: "업무 시작(시)", type: "number", value: "9" },
              { name: "bizEndHour", label: "업무 끝(시)", type: "number", value: "18" },
              {
                name: "utcOffsetMin",
                label: "시간대",
                type: "select",
                wide: true,
                value: "540",
                options: [
                  ["540", "UTC+9 (한국·일본)"],
                  ["480", "UTC+8"],
                  ["420", "UTC+7"],
                  ["0", "UTC"],
                  ["60", "UTC+1"],
                  ["-300", "UTC-5"],
                  ["-480", "UTC-8"],
                ],
              },
            ]}
            onSubmit={async (v) => {
              const targets: Record<string, Target> = {};
              for (const f of TARGET_FIELDS) targets[f.p] = { respondMin: Number(v[f.respond]), resolveMin: Number(v[f.resolve]) };
              await post("/api/sla-policies", { name: v.name, targets, businessHours: v.businessHours === true, bizStartHour: v.bizStartHour, bizEndHour: v.bizEndHour, utcOffsetMin: Number(v.utcOffsetMin) });
              toast("SLA 정책을 추가했어요", "ok");
              refresh();
              onDone();
            }}
          />
        </Section>
      ) : (
        <Why why={owner ? null : "SLA 정책은 전체 owner 만 추가하고 고쳐요."} />
      )}
    </div>
  );
}

// ── 공수 ──

function TimeTab({ adding, onDone }: { adding: boolean; onDone: () => void }) {
  const dir = useDir();
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, dir.projects.map((p) => p.id));
  // 고른 프로젝트·달은 주소에 남긴다 - 다른 탭에 갔다가 뒤로가기로 돌아와도 그대로(ORB-262).
  const [projectId, setProjectId] = useQueryState("project", "");
  const [month, setMonth] = useQueryState("month", thisMonth());
  const [fixing, setFixing] = useState<TimeEntry | null>(null);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const path = validMonth ? `/api/time-entries?month=${enc(month)}${projectId ? `&projectId=${enc(projectId)}` : ""}` : null;
  const q = useApi<{ month: string; entries: TimeEntry[]; summary: TimeSummary }>(path);
  const projectOpts: [string, string][] = dir.projects.map((p) => [p.id, p.name]);
  const s = q.data?.summary;
  const confirmWhy = firstWhy([projectId === "", "프로젝트를 고르면 그 프로젝트의 미확정 공수로 카드를 받아요"], [!validMonth, "달을 YYYY-MM 으로 골라 주세요"], [s === undefined, "공수를 읽는 중이에요"], [(s?.claimedCount ?? 0) === 0, "확정할 공수가 없어요 - 이 달에 미확정 기록이 없어요"]);
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center gap-2">
        <Field label="프로젝트" htmlFor="sism-time-project"><NativeSelect {...fieldAria("sism-time-project")} aria-label="프로젝트" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-52 max-w-full" size="sm">
          <NativeSelectOption value="">모든 프로젝트</NativeSelectOption>
          {projectOpts.map(([id, name]) => (
            <NativeSelectOption key={id} value={id}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect></Field>
        <Input type="month" aria-label="달" value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 w-40 font-mono text-[13px]" />
        {/* 꺼진 이유는 버튼 아래 오른쪽(#316 규칙) - 버튼 홀로 ml-auto 였을 때 이유 줄이 왼쪽 거르기 칸 아래로 갔다(ORB-325 6) */}
        <FormActions className="ml-auto">
          <ActionButton
            size="sm"
            className="rounded-md"
            disabled={confirmWhy !== null}
            disabledReason={confirmWhy}
            confirmTitle="공수 확정 카드를 받을까요?"
            confirm="이 프로젝트·달의 미확정 공수를 한 장의 카드로 묶어요. 카드에 보인 기록만 확정되고, 카드를 받은 뒤 기록을 고치면 카드는 낡아서 만료돼요. 확정은 승인 카드에서 답하고 적용해야 돼요."
            confirmLabel="카드 받기"
            onAct={() => post<{ id: string; status?: string }>("/api/sism/time-confirm", { projectId, month })}
            ok={(a) => (a.status === "open" ? "카드를 받았어요 - 승인 카드에서 답하고 적용해 주세요" : { text: "이미 답이 접수된 카드예요 - 승인 카드에서 확인해 주세요", tone: "info" })}
            after={(a) => go(`#/approvals/${enc(a.id)}`)}
          >
            <Receipt /> 확정 카드 받기
          </ActionButton>
        </FormActions>
      </div>
      {!validMonth ? (
        <Notice tone="warn">달은 YYYY-MM 으로 골라 주세요.</Notice>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.reload} />
      ) : !q.data || !s ? (
        <PageSkeleton />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Kpi label="확정 공수" icon={<ShieldCheck className="size-3.5" />} tone="ok" value={fmtMin(s.confirmedMinutes)} hint={`${s.mm} M/M · 1 M/M = ${s.mmHours}시간 · ${s.confirmedCount}건`} />
            <Kpi label="미확정(추정)" icon={<Timer className="size-3.5" />} tone={s.claimedCount > 0 ? "warn" : "muted"} value={fmtMin(s.claimedMinutes)} hint={`${s.claimedCount}건 - 합계·M/M 에 넣지 않아요`} />
            <Kpi label="정정 대기" icon={<Wrench className="size-3.5" />} value={`${s.pendingCorrections}건`} hint="확정되면 원래 기록 대신 정정 값을 세요" />
          </div>
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Section title={`${q.data.month} 기록`} description="확정한 기록은 고칠 수 없어요 - 바로잡을 땐 정정 기록을 새로 써요.">
              {q.data.entries.length === 0 ? (
                <EmptyState compact title="이 달에 적은 공수가 없어요" />
              ) : (
                <ListGroup>
                  {q.data.entries.map((e) => (
                    <div key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg px-3 py-2.5">
                      <span className="tnum w-24 shrink-0 font-mono text-xs text-muted-foreground">{e.date}</span>
                      <b className="tnum shrink-0 text-sm">{fmtMin(e.minutes)}</b>
                      <span className="min-w-0 truncate text-sm" title={e.personName}>{e.personName}</span>
                      <span className="hidden min-w-0 truncate text-xs text-muted-foreground md:inline" title={e.projectName}>{e.projectName}</span>
                      {e.note && <span className="min-w-0 grow basis-48 whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]" title={e.note}>{e.note}</span>}
                      <span className="ml-auto flex shrink-0 items-center gap-1.5">
                        {e.corrects && (
                          <Tone tone="info" className="h-5 px-2 text-xs" title="원래 공수 기록을 정정했어요">
                            ↺ 정정
                          </Tone>
                        )}
                        {e.status === "confirmed" ? (
                          <Tone tone="ok" className="h-5 px-2 text-xs" title={e.confirmedByName ? `${e.confirmedByName} 님이 확정` : "확정"}>
                            ✓ 확정{e.confirmedByName ? ` · ${e.confirmedByName}` : ""}
                          </Tone>
                        ) : (
                          <Tone tone="warn" className="h-5 px-2 text-xs">
                            ◇ 미확정
                          </Tone>
                        )}
                        {e.correctedBy && (
                          <Tone tone="muted" className="h-5 px-2 text-xs">
                            정정됨
                          </Tone>
                        )}
                        {e.status === "confirmed" && !e.correctedBy && (
                          <Button size="sm" variant="outline" className="rounded-md" onClick={() => setFixing(e)}>
                            정정
                          </Button>
                        )}
                        {e.status === "claimed" && (
                          <ActionButton
                            size="icon-sm"
                            variant="ghost"
                            title="지우기"
                            danger
                            confirmTitle="이 미확정 공수를 지울까요?"
                            confirm={`${e.date} · ${e.personName} · ${fmtMin(e.minutes)} - 이 기록을 묶은 확정 카드가 있으면 그 카드는 낡아서 만료돼요.`}
                            confirmLabel="지우기"
                            onAct={() => api("DELETE", `/api/time-entries/${enc(e.id)}`, {})}
                            ok="지웠어요"
                            after={refresh}
                          >
                            <Trash2 />
                            <span className="sr-only">지우기</span>
                          </ActionButton>
                        )}
                      </span>
                    </div>
                  ))}
                </ListGroup>
              )}
            </Section>
            <div className="space-y-7">
              {adding && <Section variant="boxed" id="sism-add-time" title="새 공수 기록">
                {projectOpts.length === 0 ? (
                  <ProjectNeed />
                ) : (
                  <SpecForm
                    submitLabel="입력"
                    fields={[
                      { name: "projectId", label: "프로젝트", type: "select", options: projectOpts, value: projectId || defaultProject.current },
                      { name: "minutes", label: "공수(분)", type: "number", required: true, hint: "예: 1시간 30분 = 90 · 하루 최대 1440" },
                      { name: "date", label: "날짜(UTC 기준)", value: today(), mono: true, placeholder: "YYYY-MM-DD", hint: "날짜는 UTC 기준이에요 - 한국 시각 오전 9시 전이면 어제 날짜가 채워져요. 보고서·고객사 탭과 같은 기준이에요." },
                      { name: "note", label: "메모(선택)" },
                    ]}
                    onSubmit={async (v) => {
                      await post("/api/time-entries", v);
                      toast("적었어요 - 아직 미확정이에요", "ok");
                      refresh();
                      onDone();
                    }}
                  />
                )}
              </Section>}
              {s.byPerson.length > 0 && (
                <Section title="사람별">
                  <ListGroup>
                    {s.byPerson.map((p) => (
                      <div key={p.personId} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span>
                        <span className="tnum">{fmtMin(p.confirmedMinutes)}</span>
                        <span className="tnum w-16 text-right text-xs text-muted-foreground">{p.mm} M/M</span>
                        {p.claimedMinutes > 0 && <span className="tnum text-xs text-warn">+{fmtMin(p.claimedMinutes)} 추정</span>}
                      </div>
                    ))}
                  </ListGroup>
                </Section>
              )}
            </div>
          </div>
        </>
      )}
      <Dialog open={fixing !== null} onOpenChange={(o) => !o && setFixing(null)}>
        <DialogContent>
          {fixing && (
            <>
              <DialogHeader>
                <DialogTitle>정정 기록 쓰기</DialogTitle>
                <DialogDescription className="text-pretty">
                  {fixing.date} · {fixing.personName} · {fmtMin(fixing.minutes)}{josa(fmtMin(fixing.minutes), "을", "를")} 바로잡아요. 원래 기록은 그대로 남고, 정정 기록이 확정되면 원래 값 대신 세요. 0 이면 원래 기록이 없던 것으로 쳐요.
                </DialogDescription>
              </DialogHeader>
              <SpecForm
                submitLabel="정정 기록 쓰기"
                fields={[
                  { name: "minutes", label: "바른 공수(분)", type: "number", required: true, value: String(fixing.minutes) },
                  { name: "note", label: "왜 고치나요(선택)" },
                ]}
                onSubmit={async (v) => {
                  await post(`/api/time-entries/${enc(fixing.id)}/correct`, v);
                  toast("정정 기록을 썼어요 - 확정 카드로 확정해 주세요", "ok");
                  setFixing(null);
                  refresh();
                }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── 보고서 ──

function RateCard({ label, r }: { label: string; r: Rate }) {
  const tone: ToneName = r.rate === null ? "muted" : r.rate >= 0.95 ? "ok" : r.rate >= 0.8 ? "warn" : "bad";
  return <Kpi label={label} tone={tone} value={pct(r)} hint={`지킴 ${r.met} · 놓침 ${r.missed} · 진행 중 ${r.pending} · 기한 없음 ${r.noDeadline} (분모 밖)`} />;
}

function ReportTab() {
  const cs = useApi<{ customers: Customer[] }>("/api/customers");
  const [customerId, setCustomerId] = useState("");
  const [month, setMonth] = useState(thisMonth);
  const customers = cs.data?.customers ?? [];
  const cid = customerId || (customers[0]?.id ?? "");
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const base = cid && validMonth ? `/api/sism/report?customerId=${enc(cid)}&month=${enc(month)}` : null;
  const reportWhy = firstWhy([!cid, "고객사를 골라 주세요"], [!validMonth, "달을 YYYY-MM 으로 골라 주세요"]);
  const q = useApi<{ report: Report }>(base);
  const download = (format: "html" | "md") => async () => {
    if (base === null) throw new Error("고객사와 달을 골라 주세요");
    const r = await get<{ file: ReportFile }>(`${base}&format=${format}`);
    saveFile(r.file);
    return r.file;
  };
  if (cs.error) return <ErrorState error={cs.error} onRetry={cs.reload} />;
  if (!cs.data) return <PageSkeleton />;
  if (customers.length === 0)
    return (
      <div className="surface">
        <EmptyState title="보고서를 만들 고객사가 없어요" hint="고객사 탭에서 고객사를 추가하고 프로젝트를 연결해 주세요." action={<Button className="rounded-md" onClick={() => go("#/sism?tab=customers")}><Plus /> 고객사로</Button>} />
      </div>
    );
  const r = q.data?.report;
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center gap-2">
        <Field label="고객사" htmlFor="sism-report-customer"><NativeSelect {...fieldAria("sism-report-customer")} aria-label="고객사" value={cid} onChange={(e) => setCustomerId(e.target.value)} className="w-56 max-w-full" size="sm">
          {customers.map((c) => (
            <NativeSelectOption key={c.id} value={c.id}>
              {c.name}
            </NativeSelectOption>
          ))}
        </NativeSelect></Field>
        <Input type="month" aria-label="달" value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 w-40 font-mono text-[13px]" />
        <span className="ml-auto flex flex-wrap gap-2">
          <ActionButton size="sm" variant="outline" className="rounded-md" disabled={reportWhy !== null} onAct={download("html")} ok={(f) => `내려받았어요: ${f.filename}`}>
            <Download /> HTML(인쇄용)
          </ActionButton>
          <ActionButton size="sm" variant="outline" className="rounded-md" disabled={reportWhy !== null} onAct={download("md")} ok={(f) => `내려받았어요: ${f.filename}`}>
            <Download /> Markdown
          </ActionButton>
        </span>
        <Why why={reportWhy} className="basis-full text-right" />
      </div>
      {!validMonth ? (
        <Notice tone="warn">달은 YYYY-MM 으로 골라 주세요.</Notice>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.reload} />
      ) : !r ? (
        <PageSkeleton />
      ) : (
        <ReportView r={r} />
      )}
    </div>
  );
}

function ReportView({ r }: { r: Report }) {
  const t = r.time;
  return (
    <div className="space-y-7">
      <p className="text-sm text-muted-foreground">
        <b>{r.customer.name}</b> · {r.month} 월간 운영 보고서 미리보기예요. 모든 날짜·시각과 달의 경계는 <b>UTC</b> 기준이에요.
      </p>
      {r.requests.countsTruncated && (
        <Notice tone="warn">
          요청이 많아 앞의 {r.requests.counted}건만 셌어요 - 종류·우선순위·준수율·평균은 이 {r.requests.counted}건의 숫자예요(전체 {r.requests.total}건).
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="받은 요청" value={`${r.requests.total}건`} hint={`열림 ${r.requests.open} · 취소 ${r.requests.cancelled}${r.requests.outOfContract > 0 ? ` · 계약 밖 ${r.requests.outOfContract}` : ""}`} />
        <RateCard label="응답 준수율" r={r.sla.respond} />
        <RateCard label="해결 준수율" r={r.sla.resolve} />
        <Kpi label="확정 공수" tone="ok" value={`${t.mm} M/M`} hint={`${fmtMin(t.confirmedMinutes)} 확정 · 미확정(추정) ${fmtMin(t.claimedMinutes)} 따로`} />
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section title="요청 건수">
          <div className="grid grid-cols-3 gap-2">
            {SM_KIND.map(([k, label]) => (
              <div key={k} className="rounded-lg bg-muted/50 px-3 py-2">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="tnum text-base font-semibold">{r.requests.byKind[k] ?? 0}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {PRIOS.map((p) => (
              <span key={p} className="inline-flex items-center gap-1.5 text-sm">
                <PriorityChip p={p} />
                <span className="tnum">{r.requests.byPriority[p] ?? 0}</span>
              </span>
            ))}
          </div>
        </Section>
        <Section title="평균 시간">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <div className="text-xs text-muted-foreground">평균 응답 ({r.avg.respondedCount}건)</div>
              <div className="tnum text-base font-semibold">{fmtMin(r.avg.respondMinutes)}</div>
            </div>
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <div className="text-xs text-muted-foreground">평균 해결 ({r.avg.resolvedCount}건)</div>
              <div className="tnum text-base font-semibold">{fmtMin(r.avg.resolveMinutes)}</div>
            </div>
          </div>
        </Section>
        <Section title="공수" description={`1 M/M = ${t.mmHours}시간 · 합계는 확정 기록만`}>
          {t.byPerson.length === 0 ? (
            <p className="text-sm text-muted-foreground">이 달 공수가 없어요.</p>
          ) : (
            <ListGroup className="text-sm">
              {t.byPerson.map((p) => (
                <div key={p.personId} className="flex items-center gap-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span>
                  <span className="tnum">{fmtMin(p.confirmedMinutes)}</span>
                  <span className="tnum w-16 text-right text-xs text-muted-foreground">{p.mm} M/M</span>
                  {p.claimedMinutes > 0 && <span className="tnum text-xs text-warn">+{fmtMin(p.claimedMinutes)} 추정</span>}
                </div>
              ))}
            </ListGroup>
          )}
          {t.pendingCorrections > 0 && <p className="mt-2 text-xs text-warn">아직 확정되지 않은 정정 기록 {t.pendingCorrections}건</p>}
        </Section>
        <Section title="비용">
          {r.cost.available ? (
            <ul className="space-y-1 text-sm">
              <li className="flex justify-between">
                <span>금액을 아는 합계</span>
                <b className="tnum">${r.cost.knownUsd.toFixed(2)}</b>
              </li>
              <li className="flex justify-between text-muted-foreground">
                <span>보고됨 {r.cost.reported.count} · 추정 {r.cost.estimated.count}</span>
              </li>
              <li className="flex justify-between text-muted-foreground">
                <span>가격 모름 {r.cost.unpriced.count}건 · 구독 {r.cost.subscription.count}건(금액 따로)</span>
              </li>
            </ul>
          ) : null}
          <p className="mt-1 text-xs text-muted-foreground">{r.cost.note}</p>
        </Section>
      </div>
      <Section title="처리한 변경" description={r.changes.note}>
        <p className="text-sm">이 달에 끝낸 변경 요청 {r.changes.resolvedChangeRequests}건</p>
        {r.changes.runs.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {r.changes.runs.map((x) => (
              <li key={x.runId} className="flex flex-wrap items-center gap-1.5 text-xs">
                <IdChip id={x.runId} />
                {x.commit && <IdChip id={x.commit} max="6rem" />}
                {x.receiptIds.map((id) => (
                  <IdChip key={id} id={id} />
                ))}
                {x.cardIds.map((id) => (
                  <IdChip key={id} id={id} />
                ))}
              </li>
            ))}
          </ul>
        )}
        {r.changes.approvals.length > 0 && (
          <ul className="mt-2 space-y-1">
            {r.changes.approvals.map((a) => (
              <li key={a.id}>
                <a href={`#/approvals/${enc(a.id)}`} className="text-sm hover:underline">
                  {cardTitleText(a.title)}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="요청 목록">
        {r.requests.items.length === 0 ? (
          <EmptyState compact title="이 달에 받은 요청이 없어요" />
        ) : (
          <ListGroup>
            {r.requests.items.map((x) => (
              <RequestRow key={x.workItemId} r={x} />
            ))}
          </ListGroup>
        )}
        {r.requests.itemsTruncated && <p className="px-3 pt-2 text-xs text-muted-foreground">앞의 {r.requests.items.length}건만 보여요{r.requests.countsTruncated ? "" : "(합계는 전부)"}.</p>}
      </Section>
    </div>
  );
}
