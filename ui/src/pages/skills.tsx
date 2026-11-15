// 스킬 꾸러미 — SKILL.md + 참고 글·코드·양식. 제안 → 카드 적용 → 활성. 파일은 자료이며 실행하지 않는다.
// 켜기는 이 화면에 없다 — 승인 카드 화면에서 답·적용한다(적용할 때 기준 판·제안 바이트를 다시 확인).
import { DraftLauncher, DraftList } from "./skill-draft";
import { useRef, useState } from "react";
import { keepDefaultProject, skillScopeValue } from "@/lib/project-pick";
import { ArrowRight, Eye, EyeOff, Power, Sparkles, Undo2, Wand2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, Actor, CodeHint, EmptyState, ErrorState, IdChip, Notice, PageHeader, PageSkeleton, Section, Shimmer, StateBadge, Tone, When, jumpToForm } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { REJECTED_NOTE, SKILL_STATE, cardBadge, skillStateOf, skillTabOf } from "@/lib/skills";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { runLine } from "@/lib/run-text";
import { heldToast, nextSteps, splitCode } from "@/lib/plain";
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
const REQUEST_TEXT: Record<Request["status"], { label: string; tone: "info" | "warn" | "ok" | "bad" }> = {
  queued: { label: "자동 요약 대기", tone: "info" },
  running: { label: "요약 중", tone: "info" },
  done: { label: "제안함", tone: "ok" },
  held: { label: "막힘", tone: "warn" },
  failed: { label: "실패", tone: "bad" },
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
          <b>꾸러미가 기록된 해시와 달라요</b> — 누가 바깥에서 고쳤거나 없어요. 이 본문은 두뇌 지시에 붙지 않아요.
        </Notice>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <nav aria-label="스킬 파일 나무" className="min-w-0">
          <ul className="space-y-1">
            {q.data.files.map((f) => (
              <li key={f.path} style={{ paddingLeft: `${(f.path.split("/").length - 1) * 8}px` }}>
                <button type="button" onClick={() => setSelected(f.path)} aria-current={selected === f.path ? "true" : undefined} className={cn("flex w-full min-w-0 items-center gap-1 rounded-lg p-2 text-left text-xs hover:bg-muted", selected === f.path && "bg-muted ring-1 ring-border")}>
                  <span className="min-w-0 truncate font-mono" title={f.path}>{f.path}</span>
                  <span className="ml-1 shrink-0 whitespace-nowrap text-muted-foreground">{f.size}바이트</span>
                  {f.role === "code" && <Tone tone="warn" className="ml-1 h-5 px-1 text-[10px]">실행 코드</Tone>}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-2" aria-label="선택한 파일 미리보기">
          {script && <Notice tone="warn">실행 코드 — Orbit 은 실행하지 않아요. 내용을 읽고 사용할지는 사람이 정해요.</Notice>}
          {file && <p className="font-mono text-xs break-all">{file.path} · {file.sha256}</p>}
          <pre className="max-h-96 overflow-auto rounded-xl bg-muted/60 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">{file?.content ?? "(파일을 읽지 못했어요)"}</pre>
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
  const badge = cardBadge(s.card);
  const project = dir.projectOf(s.projectId);
  const cardExpired = s.status === "proposed" && s.card !== null && (s.card.status === "expired" || s.card.status === "superseded");
  return (
    <li className="rounded-xl px-3 py-3 transition-colors hover:bg-muted/40">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Tone tone={st.tone} className="h-5 px-2 text-[11px]">
          <span aria-hidden="true">{st.sym}</span>
          {st.label}
        </Tone>
        <span className="min-w-0 truncate text-sm font-semibold" title={s.name}>{s.name}</span>
        <span className="tnum text-xs text-muted-foreground">v{s.version}</span>
        <Tone tone={s.scope === "global" ? "brand" : "muted"} className="h-5 px-2 text-[11px]">
          {s.scope === "global" ? "전체" : (project?.name ?? "프로젝트")}
        </Tone>
        <When iso={s.activatedAt ?? s.at} className="ml-auto text-xs" />
      </div>
      <p className="mt-1 text-sm text-pretty">{s.description}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <Actor actor={s.createdBy} size={18} />
        {s.sourceRunId && (
          <span className="inline-flex items-center gap-1">
            run <IdChip id={s.sourceRunId} max="7rem" className="h-5" />
          </span>
        )}
        {s.revertOf && <span>옛 판 되돌리기</span>}
        {s.size !== null && <span className="tnum">{(s.size / 1024).toFixed(1)}KB</span>}
        {s.card && (
          <a href={`#/approvals/${enc(s.card.id)}`} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            {badge ? (
              <Tone tone={badge.tone} className="h-5 px-2 text-[11px]">
                <span aria-hidden="true">{badge.sym}</span> {badge.text}
              </Tone>
            ) : (
              <StateBadge k={s.card.status} className="h-5 px-2 text-[11px]" />
            )}
            카드 <ArrowRight className="size-3" />
          </a>
        )}
      </div>
      {state === "rejected" && (
        <div className="mt-2">
          <Notice tone="warn" icon={<span aria-hidden="true">✕</span>}>{REJECTED_NOTE}</Notice>
        </div>
      )}
      {cardExpired && (
        <div className="mt-2">
          <Notice tone="warn" icon={<span aria-hidden="true">↻</span>}>
            카드가 만료됐어요 — {s.card?.expiredReason ?? ""}. 켜려면 다시 제안하세요.
          </Notice>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-border hover:bg-muted">
          {open ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />} {open ? "본문 닫기" : "본문 보기"}
        </button>
        {s.status !== "retired" && state !== "rejected" && (
          <ActionButton
            size="xs"
            variant="ghost"
            className="rounded-full text-bad hover:text-bad"
            disabled={readOnly}
            disabledReason={WHY_VIEWER}
            freeze={() => ({ id: s.id, status: s.status })}
            changed={(f) => f.status !== s.status}
            onAct={(f) => post(`/api/skills/${enc(f.id)}/retire`, { status: f.status })}
            confirmTitle={s.status === "active" ? "이 스킬을 끌까요?" : "이 제안을 거둘까요?"}
            confirm={s.status === "active" ? `${s.name} v${s.version} 을 꺼요. 다음 두뇌 지시부터 붙지 않아요. 나중에 '되돌리기'로 다시 제안할 수 있어요.` : `${s.name} v${s.version} 제안을 거둬요. 열린 카드는 적용할 때 낡음으로 만료돼요.`}
            confirmLabel={s.status === "active" ? "끄기" : "거두기"}
            danger
            ok={s.status === "active" ? "껐어요" : "거뒀어요"}
            after={onChange}
          >
            <Power /> {s.status === "active" ? "끄기" : "거두기"}
          </ActionButton>
        )}
        {s.status === "retired" && s.activatedAt !== null && (
          <ActionButton
            size="xs"
            variant="ghost"
            className="rounded-full"
            disabled={readOnly}
            disabledReason={WHY_VIEWER}
            freeze={() => s.id}
            onAct={(id) => post<Proposal>(`/api/skills/${enc(id)}/revert`, {})}
            confirmTitle="이 판으로 되돌릴까요?"
            confirm={`${s.name} v${s.version} 의 글을 그대로 새 판으로 제안해요. 승인 카드를 적용해야 켜져요.`}
            confirmLabel="새 판으로 제안"
            ok={(r) => `v${r.skill.version} 로 제안했어요 — 카드를 적용하면 켜져요`}
            after={onChange}
          >
            <Undo2 /> 되돌리기
          </ActionButton>
        )}
      </div>
      {s.status === "active" && open && <DraftLauncher targetSkillId={s.id} readOnly={readOnly} isOwner={false} />}
      {open && (
        <div className="mt-2">
          <SkillBody id={s.id} />
        </div>
      )}
    </li>
  );
}

function ProposeForm({ readOnly, isOwner, onDone }: { readOnly: boolean; isOwner: boolean; onDone: () => void }) {
  const dir = useDir();
  const [target, setTarget] = useState("");
  const [text, setText] = useState(TEMPLATE);
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, dir.projects.map((p) => p.id));
  // 칸에 보이는 값 = 상태 값(ORB-312 6) — 프로젝트가 없으면 owner 의 기본은 '전체'다(전에는 '전체'가 보이는데 상태는 빈 프로젝트라 꺼졌다).
  const value = skillScopeValue(target, defaultProject.current, isOwner);
  const projectId = value !== "global" ? value : "";
  const scope = value === "global" ? "global" : "project";
  const size = new TextEncoder().encode(text).length;
  // 꺼진 「제안하기」의 이유(ORB-265) — 보기 전용·크기·범위
  const proposeWhy = firstWhy([readOnly, WHY_VIEWER], overSizeWhy(size, 24), [scope === "project" && projectId === "", isOwner ? "범위를 골라 주세요 — 프로젝트가 없으면 '전체'를 고르거나 프로젝트를 먼저 만들어 주세요" : "스킬을 둘 프로젝트가 없어요 — 프로젝트를 먼저 만들어 주세요(전체 범위는 owner 만)"]);
  return (
    <Section title="새 스킬 제안" description="SKILL.md 한 장을 제안해요. 머리말은 YAML(name·description), 그 아래가 절차. 승인 카드를 적용해야 켜져요.">
      <div className="space-y-2.5">
        <NativeSelect value={value} onChange={(e) => setTarget(e.target.value)} aria-label="스킬 범위" className="w-full">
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
            전체(모든 프로젝트){isOwner ? "" : " — owner 만"}
          </NativeSelectOption>
        </NativeSelect>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={9} aria-label="SKILL.md" className="max-h-[28rem] min-h-44 font-mono text-[12.5px]" readOnly={readOnly} spellCheck={false} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={cn("tnum text-xs", size > 24 * 1024 ? "font-semibold text-bad" : "text-muted-foreground")}>{(size / 1024).toFixed(1)} / 24KB</span>
          <ActionButton
            size="sm"
            className="rounded-full"
            disabled={proposeWhy !== null}
            disabledReason={proposeWhy}
            freeze={() => ({ scope, projectId: scope === "project" ? projectId : null, text })}
            onAct={(f) => post<Proposal>("/api/skills", f)}
            ok={(r) => (r.reused ? "같은 제안이 이미 있어요 — 그 카드로 가요" : `v${r.skill.version} 을 제안했어요 — 카드를 적용하면 켜져요`)}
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

/** 요약 부탁 줄의 이유(ORB-314 K-28) — 코드 접두는 떼어 작은 표지로, 예산이면 「예산 보기」. */
function ReasonLine({ reason, projectId }: { reason: string; projectId: string | null }) {
  const { code, text } = splitCode(reason);
  return (
    <>
      <span className="min-w-0 break-words">{text}</span>
      {nextSteps(code, projectId).map((x) => (
        <a key={x.href} href={x.href} className="font-medium text-primary hover:underline">
          {x.text}
        </a>
      ))}
      <CodeHint code={code} />
    </>
  );
}

function Candidates({ items, readOnly, onChange }: { items: Candidate[]; readOnly: boolean; onChange: () => void }) {
  return (
    <Section title="맡기기 실행에서 스킬 만들기" description="검사를 통과한 맡기기가 끝나면 담당 에이전트가 요약을 자동으로 시도해요. 여기서 직접 부탁할 수도 있어요.">
      {items.length === 0 ? (
        <EmptyState compact title="아직 요약할 맡기기가 없어요" hint="검사를 통과한 맡기기 실행이 생기면 여기에 보여요." />
      ) : (
        <ul className="divide-y divide-border/50">
          {items.map(({ run, request }) => {
            const rq = request === null ? null : REQUEST_TEXT[request.status];
            const busy = request?.status === "running" || request?.status === "done";
            return (
              <li key={run.id} className="space-y-1.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={runLine(run).text}>
                    {runLine(run).text}
                  </span>
                  <When iso={run.endedAt ?? run.startedAt} className="shrink-0 text-xs" />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <IdChip id={run.id} max="7rem" className="h-5" />
                  {run.brain && <span>두뇌 {run.brain}</span>}
                  {rq && (
                    <Tone tone={rq.tone} className="h-5 px-2 text-[11px]">
                      {rq.label}
                    </Tone>
                  )}
                  {request?.reason && <ReasonLine reason={request.reason} projectId={run.projectId} />}
                  <ActionButton
                    size="xs"
                    variant="secondary"
                    className="ml-auto rounded-full"
                    disabled={readOnly || busy}
                    disabledReason={readOnly ? WHY_VIEWER : request?.status === "running" ? "요약하는 중이에요" : "이미 제안했어요 — 카드를 확인해 주세요"}
                    freeze={() => run.id}
                    onAct={(id) => post<{ outcome: string; reason?: string }>(`/api/runs/${enc(id)}/skill-proposal`, {})}
                    confirmTitle="이 run 에서 스킬을 제안받을까요?"
                    confirm="이 맡기기의 기록(저장소 말고 일감·요약·증거 id)을 두뇌에게 보내 '다시 쓸 만한 절차' 요약을 부탁해요. 별도 실행(스킬 요약)이라 예산 입장 검사를 거치고 비용이 따로 쌓여요(사람이 누른 일이라 비상 정지로는 막지 않아요 — 자동 요약만 멈춰요). 결과는 제안일 뿐 — 승인 카드를 적용해야 켜져요."
                    confirmLabel="요약 부탁"
                    ok={(r) => (r.outcome === "proposed" ? "스킬을 제안했어요 — 카드를 확인하세요" : heldToast(r.reason ?? r.outcome, "제안하지 못했어요"))}
                    after={onChange}
                  >
                    <Sparkles /> 스킬 제안
                  </ActionButton>
                </div>
              </li>
            );
          })}
        </ul>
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
  const q = useApi<{ skills: Skill[]; candidates: Candidate[] }>(`/api/skills${projectId === "" ? "" : `?projectId=${enc(projectId)}`}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  // 거절된 제안은 '꺼짐' 탭으로(ORB-263) — 제안 탭에 남아 켜기 카드가 적용된 것처럼 읽히지 않게.
  const by = (st: SkillStatus) => q.data?.skills.filter((s) => skillTabOf(s) === st) ?? [];
  return (
    <div className="space-y-6">
      <PageHeader
        title="스킬"
        description="다시 쓸 만한 절차와 참고 글·코드·양식을 묶은 폴더예요. 켜진 스킬만 두뇌 지시에 자료로 붙고, Orbit 은 파일을 실행하지 않아요."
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
              <Button size="sm" className="rounded-full" onClick={() => jumpToForm("skill-draft")}>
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
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <Section bodyClassName="px-2 pb-2 pt-3 sm:px-3">
          <Tabs defaultValue="active">
            <TabsList className="mx-2 mb-1">
              {TABS.map((t) => (
                <TabsTrigger key={t} value={t}>
                  {STATUS[t].label} <span className="tnum ml-1 text-muted-foreground">{by(t).length}</span>
                </TabsTrigger>
              ))}
              <TabsTrigger value="drafts">만드는 중</TabsTrigger>
            </TabsList>
            {TABS.map((t) => (
              <TabsContent key={t} value={t}>
                {by(t).length === 0 ? (
                  <EmptyState
                    compact
                    title={t === "active" ? "켜진 스킬이 없어요" : t === "proposed" ? "기다리는 제안이 없어요" : "꺼진 스킬이 없어요"}
                    hint={t === "active" ? "제안하고 승인 카드를 적용하면 여기에 켜져요." : undefined}
                  />
                ) : (
                  <ul className="divide-y divide-border/50">
                    {by(t).map((s) => (
                      <SkillRow key={s.id} s={s} readOnly={readOnly} onChange={refresh} />
                    ))}
                  </ul>
                )}
              </TabsContent>
            ))}
            <TabsContent value="drafts"><DraftList /></TabsContent>
          </Tabs>
        </Section>
        <div className="min-w-0 space-y-6">
          <Section title="대화로 만들기" id="skill-draft" description="의도를 말하고, 초안을 시험하고, 사람 의견으로 고쳐요."><DraftLauncher readOnly={readOnly} isOwner={isOwner} /></Section>
          <ProposeForm readOnly={readOnly} isOwner={isOwner} onDone={refresh} />
          <Candidates items={q.data.candidates} readOnly={readOnly} onChange={refresh} />
        </div>
      </div>
    </div>
  );
}
