// 스킬 꾸러미 - SKILL.md + 참고 글·코드·양식. 제안 → 카드 적용 → 활성. 파일은 자료이며 실행하지 않는다.
// 켜기는 이 화면에 없다 - 승인 카드 화면에서 답·적용한다(적용할 때 기준 판·제안 바이트를 다시 확인).
import { DraftLauncher, DraftList } from "./skill-draft";
import { Fragment, useId, useRef, useState } from "react";
import { keepDefaultProject, skillScopeValue } from "@/lib/project-pick";
import { ArrowRight, ChevronDown, Eye, Sparkles, Undo2, Wand2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, Actor, CodeHint, EmptyState, ErrorState, Field, IdChip, ListGroup, ListRow, Notice, PageHeader, PageSkeleton, PowerActionButton, Section, Shimmer, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { REJECTED_NOTE, SKILL_STATE, cardBadge, skillStateOf, skillTabOf } from "@/lib/skills";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { hideCodes } from "@/lib/run-text";
import { collapseWorkTitle } from "@/lib/work-title";
import { heldToast, nextSteps, skillSummaryReason } from "@/lib/plain";
import { absTime } from "@/lib/format";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import { firstWhy, overSizeWhy } from "@/lib/form-why";
import { WHY_VIEWER } from "@/lib/permissions";
import type { Run } from "@/lib/types";

type SkillStatus = "proposed" | "active" | "retired";
type Card = { id: string; status: string; answer: string | null; answeredByName: string | null; expiredReason: string | null; version: number };
type Skill = {
  id: string;
  name: string;
  version: number;
  status: SkillStatus;
  scope: "global" | "project";
  projectId: string | null;
  description: string;
  proposalHash: string;
  baseHash: string | null;
  sourceRunId: string | null;
  revertOf: string | null;
  createdBy: string;
  at: string;
  activatedAt: string | null;
  retiredAt: string | null;
  card: Card | null;
  size: number | null;
};
type Request = { status: "queued" | "running" | "done" | "held" | "failed"; reason: string | null; skillId: string | null; summaryRunId: string | null; trigger: string; attempts: number };
type Candidate = { run: Run; request: Request | null };
type Proposal = { skill: Skill; approval: { id: string }; reused: boolean };
type SkillFile = { path: string; content: string; size: number; sha256: string; role: string };

const STATUS = SKILL_STATE;
const TABS: SkillStatus[] = ["active", "proposed", "retired"];
/** 거르기 없이 빈 탭의 말(탭마다) */
const EMPTY_TAB: Record<SkillStatus, string> = { active: "켜진 스킬이 없어요", proposed: "기다리는 제안이 없어요", retired: "꺼진 스킬이 없어요" };
// 상태 표지는 색만으로 말하지 않는다 - 기호 + 글(다른 화면의 상태 표지와 같은 기호)
const REQUEST_TEXT: Record<Request["status"], { sym: string; label: string; tone: "info" | "warn" | "ok" | "bad" }> = {
  queued: { sym: "◌", label: "자동 요약 대기", tone: "info" },
  running: { sym: "●", label: "요약 중", tone: "info" },
  done: { sym: "✓", label: "제안함", tone: "ok" },
  held: { sym: "■", label: "막힘", tone: "warn" },
  failed: { sym: "✕", label: "실패", tone: "bad" },
};
const TEMPLATE = '---\nname: my-skill\ndescription: 한 줄 설명\n---\n1. 첫 단계\n2. 다음 단계\n';

function SkillBody({ id }: { id: string }) {
  const q = useApi<{ text: string | null; files: SkillFile[]; hashOk: boolean }>(`/api/skills/${enc(id)}`);
  const [selected, setSelected] = useState("SKILL.md");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Shimmer className="h-24" />;
  const file = q.data.files.find((f) => f.path === selected);
  const script = file?.role === "code";
  return (
    <div className="space-y-2">
      {!q.data.hashOk && (
        <Notice tone="bad" icon={<span aria-hidden="true">!</span>}>
          <b>꾸러미가 기록된 해시와 달라요</b> - 누가 바깥에서 고쳤거나 없어요. 이 본문은 모델 지시에 붙지 않아요.
        </Notice>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <nav aria-label="스킬 파일 나무" className="min-w-0">
          <ul className="space-y-1">
            {q.data.files.map((f) => (
              <li key={f.path}>
                <button type="button" onClick={() => setSelected(f.path)} aria-current={selected === f.path ? "true" : undefined} className={cn("flex w-full min-w-0 items-center gap-1 rounded-lg p-2 text-left text-xs hover:bg-muted", selected === f.path && "bg-muted ring-1 ring-border")}>
                  <span className="min-w-0 truncate font-mono" title={f.path}>{f.path}</span>
                  <span className="ml-1 shrink-0 whitespace-nowrap text-muted-foreground">{f.size}바이트</span>
                  {f.role === "code" && <Tone tone="warn" className="ml-1 h-5 px-1 text-xs">실행 코드</Tone>}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-2" aria-label="선택한 파일 미리보기">
          {script && <Notice tone="warn">실행 코드 - Orbit 은 실행하지 않아요. 내용을 읽고 사용할지는 사람이 정해요.</Notice>}
          {file && <p className="font-mono text-xs break-all">{file.path} · {file.sha256}</p>}
          <pre className="max-h-96 overflow-auto rounded-lg bg-muted/60 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{file?.content ?? "(파일을 읽지 못했어요)"}</pre>
        </div>
      </div>
    </div>
  );
}

function SkillRow({ s, readOnly, onChange }: { s: Skill; readOnly: boolean; onChange: () => void }) {
  const dir = useDir();
  const [open, setOpen] = useState(false);
  const state = skillStateOf(s);
  const st = SKILL_STATE[state];
  const badge = cardBadge(s.card && { ...s.card, kind: "skill-activate" });
  const project = dir.projectOf(s.projectId);
  const cardExpired = s.status === "proposed" && s.card !== null && (s.card.status === "expired" || s.card.status === "superseded");
  const detailId = useId();
  const active = s.status === "active";
  const retire = {
    disabled: readOnly,
    disabledReason: WHY_VIEWER,
    freeze: () => ({ id: s.id, status: s.status }),
    changed: (f: Pick<Skill, "status">) => f.status !== s.status,
    onAct: (f: Pick<Skill, "id" | "status">) => post(`/api/skills/${enc(f.id)}/retire`, { status: f.status }),
    confirmTitle: active ? "이 스킬을 끌까요?" : "이 제안을 거둘까요?",
    confirm: active ? `${s.name} v${s.version} 을 꺼요. 다음 모델 지시부터 붙지 않아요. 나중에 '되돌리기'로 다시 제안할 수 있어요.` : `${s.name} v${s.version} 제안을 거둬요. 열린 카드는 적용할 때 낡음으로 만료돼요.`,
    confirmLabel: active ? "끄기" : "거두기",
    ok: active ? "껐어요" : "거뒀어요",
    after: onChange,
  };
  // 줄은 ListRow 하나, 펼치기는 그 밖의 형제 버튼(aria-expanded) - summary 안에 끄기·거두기·되돌리기 버튼을 겹쳐 넣지 않는다(sism.tsx 와 같은 틀).
  // 카드 표지·만료 경고·거절 안내는 접힌 줄에서도 보인다. 펼치면 본문(설명·파일)만 더 보인다.
  return (
    <div className="min-w-0">
      <ListRow className="list-row-stack-sm" icon={<Eye className="size-4" />} title={s.name} wrapTitle meta={<span className="inline-flex flex-wrap items-center gap-2">v{s.version} · {s.scope === "global" ? "전체" : project?.name ?? "프로젝트"} · {s.size === null ? "크기 확인 못 함" : `${(s.size / 1024).toFixed(1)}KB`}</span>}
        badges={<><Tone tone={st.tone}><span aria-hidden="true">{st.sym}</span>{st.label}</Tone>
          {active && s.card && (badge ? <Tone tone={badge.tone}>{badge.sym} {badge.text}</Tone> : <StateBadge k={s.card.status} />)}
          {s.card && <a href={`#/approvals/${enc(s.card.id)}`} className="inline-flex min-h-6 shrink-0 items-center gap-1 text-xs whitespace-nowrap text-primary underline">{active ? "승인 카드 보기" : <>{badge ? <Tone tone={badge.tone}>{badge.sym} {badge.text}</Tone> : <StateBadge k={s.card.status} />} 카드</>} <ArrowRight className="size-3" /></a>}</>}
        time={active ? <time dateTime={s.activatedAt ?? s.at}>{absTime(s.activatedAt ?? s.at)}</time> : <When iso={s.activatedAt ?? s.at} className="text-xs" />}
        action={<div className="flex flex-wrap items-center justify-end gap-2">

        {s.status !== "retired" && state !== "rejected" && (active
          ? <PowerActionButton {...retire} enabled />
          : <ActionButton {...retire} size="sm" variant="outline">거두기</ActionButton>)}
        {s.status === "retired" && s.activatedAt !== null && (
          <ActionButton
            size="sm"
            variant="outline"
            className="rounded-md"
            disabled={readOnly}
            disabledReason={WHY_VIEWER}
            freeze={() => s.id}
            onAct={(id) => post<Proposal>(`/api/skills/${enc(id)}/revert`, {})}
            confirmTitle="이 판으로 되돌릴까요?"
            confirm={`${s.name} v${s.version} 의 글을 그대로 새 판으로 제안해요. 승인 카드를 적용해야 켜져요.`}
            confirmLabel="새 판으로 제안"
            ok={(r) => `v${r.skill.version} 로 제안했어요 - 카드를 적용하면 켜져요`}
            after={onChange}
          >
            <Undo2 /> 되돌리기
          </ActionButton>
        )}
        <Button size="sm" variant="ghost" className="rounded-md" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((v) => !v)}>
          <ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} aria-hidden="true" /> {open ? "본문 닫기" : "본문 보기"}
        </Button>
      </div>} />
      {state === "rejected" && (
        <div className="px-3 pb-2">
          <Notice tone="warn" icon={<span aria-hidden="true">{SKILL_STATE.rejected.sym}</span>}>{REJECTED_NOTE}</Notice>
        </div>
      )}
      {cardExpired && (
        <div className="px-3 pb-2">
          <Notice tone="warn" icon={<span aria-hidden="true">↻</span>}>
            카드가 만료됐어요 - {s.card?.expiredReason ?? ""}. 켜려면 다시 제안하세요.
          </Notice>
        </div>
      )}
      {/* 본문(파일 읽기)과 고치기 대화는 펼쳤을 때만 그린다 - 줄마다 /api/skills/:id 를 읽지 않게 */}
      <div id={detailId} hidden={!open}>
        {s.status === "active" && open && <DraftLauncher targetSkillId={s.id} readOnly={readOnly} isOwner={false} />}
        {open && (
          <div className="space-y-2 border-t border-border p-3">
            <p className="text-sm">{s.description}</p><Actor actor={s.createdBy} size={20} />{s.sourceRunId && <IdChip id={s.sourceRunId} />}{s.revertOf && <span className="text-xs">옛 판 되돌리기</span>}
            <SkillBody id={s.id} />
          </div>
        )}
      </div>
    </div>
  );
}

function ProposeForm({ readOnly, isOwner, onDone }: { readOnly: boolean; isOwner: boolean; onDone: () => void }) {
  const dir = useDir();
  const [target, setTarget] = useState("");
  const [text, setText] = useState(TEMPLATE);
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, dir.projects.map((p) => p.id));
  // 칸에 보이는 값 = 상태 값(ORB-312 6) - 프로젝트가 없으면 owner 의 기본은 '전체'다(전에는 '전체'가 보이는데 상태는 빈 프로젝트라 꺼졌다).
  const value = skillScopeValue(target, defaultProject.current, isOwner);
  const projectId = value !== "global" ? value : "";
  const scope = value === "global" ? "global" : "project";
  const size = new TextEncoder().encode(text).length;
  // 꺼진 「제안하기」의 이유(ORB-265) - 보기 전용·크기·범위
  const proposeWhy = firstWhy([readOnly, WHY_VIEWER], overSizeWhy(size, 24), [scope === "project" && projectId === "", isOwner ? "범위를 골라 주세요 - 프로젝트가 없으면 '전체'를 고르거나 프로젝트를 먼저 만들어 주세요" : "스킬을 둘 프로젝트가 없어요 - 프로젝트를 먼저 만들어 주세요(전체 범위는 owner 만)"]);
  return (
    <Section title="직접 제안하기" description="이름·한 줄 설명 아래에 절차를 적어요.">
      <div className="space-y-2.5">
        <Field label="범위" htmlFor="propose-scope"><NativeSelect id="propose-scope" value={value} onChange={(e) => setTarget(e.target.value)} aria-label="스킬 범위" className="w-full">
          {value === "" && (
            <NativeSelectOption value="" disabled>
              고를 수 있는 범위가 없어요
            </NativeSelectOption>
          )}
          {dir.projects.map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              프로젝트 · {p.name}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value="global" disabled={!isOwner}>
            전체(모든 프로젝트){isOwner ? "" : " - owner 만"}
          </NativeSelectOption>
        </NativeSelect></Field>
        <Field label="스킬 내용" htmlFor="skill-text" help="승인 카드에 답하고 적용해야 켜져요."><Textarea id="skill-text" value={text} onChange={(e) => setText(e.target.value)} rows={9} className="max-h-[28rem] min-h-44 font-mono text-xs" readOnly={readOnly} spellCheck={false} /></Field>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={cn("tnum text-xs", size > 24 * 1024 ? "font-semibold text-bad" : "text-muted-foreground")}>{(size / 1024).toFixed(1)} / 24KB</span>
          <ActionButton
            size="sm"
            className="rounded-md"
            disabled={proposeWhy !== null}
            disabledReason={proposeWhy}
            freeze={() => ({ scope, projectId: scope === "project" ? projectId : null, text })}
            onAct={(f) => post<Proposal>("/api/skills", f)}
            ok={(r) => (r.reused ? "같은 제안이 이미 있어요 - 그 카드로 가요" : `v${r.skill.version} 을 제안했어요 - 카드를 적용하면 켜져요`)}
            after={(r) => {
              onDone();
              go(`#/approvals/${enc(r.approval.id)}`);
            }}
          >
            <Wand2 /> 제안하기
          </ActionButton>
        </div>
      </div>
    </Section>
  );
}

/** 요약 부탁 줄의 이유(ORB-314 K-28) - 코드 접두는 떼어 작은 표지로, 예산이면 「예산 보기」. */
function ReasonLine({ reason, projectId }: { reason: string; projectId: string | null }) {
  const { code, text, detail } = skillSummaryReason(reason);
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 break-words">{text}</span>{" "}
        {nextSteps(code, projectId).map((x) => (
          <Fragment key={x.href}><a href={x.href}>{x.text}</a>{" "}</Fragment>
        ))}
        <CodeHint code={code} className="ml-auto" />
      </span>
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
    </>
  );
}

function Candidates({ items, readOnly, onChange }: { items: Candidate[]; readOnly: boolean; onChange: () => void }) {
  const dir = useDir();
  // 같은 이유·같은 프로젝트끼리 묶는다 - 프로젝트를 같이 넘겨야 '프로젝트에서 무인 실행 허용 요청' 길이 남는다. 어느 실행의 이유인지 run id 를 붙인다(줄의 run id 와 같은 칩).
  const reasons = new Map<string, { reason: string; projectId: string | null; runIds: string[] }>();
  for (const { run, request } of items) {
    if (!request?.reason) continue;
    const key = JSON.stringify([run.projectId ?? "", request.reason]);
    const group = reasons.get(key) ?? { reason: request.reason, projectId: run.projectId, runIds: [] };
    group.runIds.push(run.id);
    reasons.set(key, group);
  }
  return (
    <Section title="위임 실행에서 스킬 만들기" description="검사를 통과한 위임이 끝나면 담당 에이전트가 요약을 자동으로 시도해요. 여기서 직접 부탁할 수도 있어요.">
      {items.length === 0 ? (
        <EmptyState compact title="아직 요약할 위임이 없어요" hint="검사를 통과한 위임 실행이 생기면 여기에 보여요." />
      ) : (
        <ListGroup>
          {items.map(({ run, request }) => {
            const work = dir.work.find((w) => w.id === run.workItemId);
            const reasonGroup = request?.reason ? reasons.get(JSON.stringify([run.projectId ?? "", request.reason])) : undefined;
            const rq = request === null ? null : REQUEST_TEXT[request.status];
            const busy = request?.status === "running" || request?.status === "done";
            return (
              <div key={run.id}>
              <ListRow twoLine title={work ? collapseWorkTitle(work.title) : (hideCodes(run.summary).split("\n").find((line) => line.trim() !== "" && !/^[0-9a-f]{7,64}$/.test(line.trim()))?.replace(/\b[0-9a-f]{7,64}\b/g, "").trim() || "위임에서 찾은 절차")}
                meta={<span className="inline-flex flex-wrap items-center gap-2">{run.brain && <span>모델 {run.brain}</span>}<IdChip id={run.id} max="7rem" className="min-h-6" /></span>}
                badges={rq && <Tone tone={rq.tone}><span aria-hidden="true">{rq.sym}</span> {rq.label}</Tone>} time={<When iso={run.endedAt ?? run.startedAt} />}
                action={                  <ActionButton
                    size="sm"
                    variant="outline"
                    className="ml-auto rounded-md"
                    disabled={readOnly || busy}
                    disabledReason={readOnly ? WHY_VIEWER : request?.status === "running" ? "요약하는 중이에요" : "이미 제안했어요 - 카드를 확인해 주세요"}
                    freeze={() => run.id}
                    onAct={(id) => post<{ outcome: string; reason?: string }>(`/api/runs/${enc(id)}/skill-proposal`, {})}
                    confirmTitle="이 실행에서 스킬을 제안받을까요?"
                    confirm="이 위임의 기록(저장소 말고 이슈·요약·증거 id)을 모델에게 보내 '다시 쓸 만한 절차' 요약을 부탁해요. 별도 실행(스킬 요약)이라 예산 사전 검사를 거치고 비용이 따로 쌓여요. 사람이 누른 일이라 모두 멈춤으로는 막지 않아요(자동 요약만 멈춰요). 결과는 제안이고, 승인 카드를 적용해야 켜져요."
                    confirmLabel="요약 부탁"
                    ok={(r) => (r.outcome === "proposed" ? "스킬을 제안했어요 - 카드를 확인하세요" : heldToast(r.reason ?? r.outcome, "제안하지 못했어요"))}
                    after={onChange}
                  >
                    <Sparkles /> 스킬 제안
                  </ActionButton>} />
              {reasonGroup?.runIds[0] === run.id && <div className="space-y-1 px-3 pb-3 text-xs" data-skill-candidate-reason="">
                <ReasonLine reason={reasonGroup.reason} projectId={reasonGroup.projectId} />
                {reasonGroup.runIds.length > 1 && <span className="inline-flex flex-wrap items-center gap-1 text-muted-foreground">
                  같은 이유로 막힌 실행 {reasonGroup.runIds.slice(1).map((id) => <IdChip key={id} id={id} max="7rem" />)}
                </span>}
              </div>}
              </div>
            );
          })}
        </ListGroup>
      )}
    </Section>
  );
}

export function SkillsPage() {
  const dir = useDir();
  const session = useStore(sessionStore);
  const readOnly = session?.person.role === "viewer";
  const isOwner = session?.person.role === "owner";
  const [projectId, setProjectId] = useState("");
  const [tab, setTab] = useState("active");
  const [creating, setCreating] = useState(false);
  const q = useApi<{ skills: Skill[]; candidates: Candidate[] }>(`/api/skills${projectId === "" ? "" : `?projectId=${enc(projectId)}`}`);
  // 프로젝트로 가린 목록이 비었을 때만 전체를 확인한다. 풀기를 한 번 누르면 기록이 있는 탭으로 간다.
  const all = useApi<{ skills: Skill[] }>(projectId !== "" && tab !== "drafts" && q.data?.skills.every((s) => skillTabOf(s) !== tab) ? "/api/skills" : null);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  // 거절된 제안은 '꺼짐' 탭으로(ORB-263) - 제안 탭에 남아 켜기 카드가 적용된 것처럼 읽히지 않게.
  const by = (st: SkillStatus) => q.data?.skills.filter((s) => skillTabOf(s) === st) ?? [];
  const clearFilters = () => {
    const skills = projectId !== "" ? all.data?.skills ?? [] : q.data?.skills ?? [];
    setProjectId("");
    setTab(TABS.find((state) => skills.some((s) => skillTabOf(s) === state)) ?? "active");
  };
  // 거르기 없이 빈 탭에서 갈 곳 - 스킬이 있는 첫 탭(없으면 null)
  const otherTab = (t: SkillStatus): SkillStatus | null => TABS.find((x) => x !== t && by(x).length > 0) ?? null;
  return (
    <div className="space-y-7">
      <PageHeader
        title="스킬"
        description="에이전트가 다시 쓸 절차와 자료를 만들고 켜요."
        actions={
          <>
            <NativeSelect value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="프로젝트로 거르기" className="max-w-[16rem]">
              <NativeSelectOption value="">모든 범위</NativeSelectOption>
              {dir.projects.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.name} + 전체
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {!readOnly && (
              <Button size="sm" variant={creating ? "outline" : "default"} className="rounded-md" aria-expanded={creating} onClick={() => { const open = !creating; setCreating((v) => !v); if (open) requestAnimationFrame(() => jumpToForm("skill-draft")); }}>
                <Wand2 /> 새 스킬 만들기
              </Button>
            )}
          </>
        }
        meta={
          <>
            <Tone tone="ok">● 켜짐 {by("active").length}</Tone>
            <Tone tone="info">◆ 제안 {by("proposed").length}</Tone>
          </>
        }
      />
      {dir.attention?.summary.estop === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">스킬을 쓰는 기준</summary><Why why="켜진 스킬만 모델 지시에 자료로 붙어요. Orbit은 파일을 실행하지 않아요." /></details>
      {creating && <Section variant="boxed" title="만드는 방법" id="skill-draft"><Tabs defaultValue="chat"><TabsList><TabsTrigger value="chat">대화로 만들기</TabsTrigger><TabsTrigger value="manual">직접 제안하기</TabsTrigger></TabsList><TabsContent value="chat"><DraftLauncher readOnly={readOnly} isOwner={isOwner} /></TabsContent><TabsContent value="manual"><ProposeForm readOnly={readOnly} isOwner={isOwner} onDone={refresh} /></TabsContent></Tabs></Section>}
      <div className="space-y-7">
        <Section>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="mb-1">
              {TABS.map((t) => (
                <TabsTrigger key={t} value={t}>
                  {STATUS[t].label} {by(t).length > 0 && <span className="tnum ml-1 text-muted-foreground">{by(t).length}</span>}
                </TabsTrigger>
              ))}
              <TabsTrigger value="drafts">만드는 중</TabsTrigger>
            </TabsList>
            {TABS.map((t) => (
              <TabsContent key={t} value={t}>
                {by(t).length === 0 ? (
                  projectId !== "" && all.error ? <ErrorState error={all.error} onRetry={all.reload} /> : projectId !== "" && !all.data ? <Shimmer className="h-10" /> :
                  // 프로젝트로 거른 때만 '거르기 안내'. 거르기가 없으면 탭에 맞는 말과, 스킬이 있는 탭 이름을 단 버튼.
                  projectId !== "" && all.data?.skills.length !== 0 ? (
                    <EmptyState onClearFilters={clearFilters} compact />
                  ) : (
                    <EmptyState
                      compact
                      title={(q.data?.skills.length ?? 0) === 0 ? "아직 스킬이 없어요" : EMPTY_TAB[t]}
                      action={otherTab(t) ? <Button size="sm" variant="outline" onClick={() => setTab(otherTab(t)!)}>{STATUS[otherTab(t)!].label} 탭 보기</Button> : undefined}
                      hint={t === "active" ? "제안하고 승인 카드를 적용하면 여기에 켜져요." : undefined}
                    />
                  )
                ) : (
                  <ListGroup className="[--list-row-action-width:12rem]">
                    {by(t).map((s) => (
                      <SkillRow key={s.id} s={s} readOnly={readOnly} onChange={refresh} />
                    ))}
                  </ListGroup>
                )}
              </TabsContent>
            ))}
            <TabsContent value="drafts" className="secondary-actions"><DraftList /></TabsContent>
          </Tabs>
        </Section>
        <div className="min-w-0 space-y-7">
          <Candidates items={q.data.candidates} readOnly={readOnly} onChange={refresh} />
        </div>
      </div>
    </div>
  );
}
