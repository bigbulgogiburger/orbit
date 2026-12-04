import { useRef, useState } from "react";
import { keepDefaultProject } from "@/lib/project-pick";
import { ActionButton, CodeHint, EmptyState, ErrorState, Field, FormActions, ListGroup, ListRow, StatusStrip, Notice, PageHeader, PageSkeleton, Section, Tone, Why } from "@/components/common";
import { nextSteps } from "@/lib/plain";
import { span } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { NEED_BRAIN, brainPickText, pickBrain, pickableBrains } from "@/lib/brains";
import { CLOSE_DRAFT, NOT_TESTED, answeredLabel, busyNote, chatHeld, chatHeldText, chatTag, chatText, draftLabel, heldReasonView, keepMessage, sharedHeldReason, testToast, turnToast } from "@/lib/skill-draft";
import { DRAFT_CLOSED_WHY, MAX_EXPECTATIONS, NO_DRAFT_WHY, OLD_ITERATION_WHY, draftButtonWhy, draftLockWhy, evalsWhy, firstWhy } from "@/lib/form-why";
import { WHY_VIEWER } from "@/lib/permissions";
import { bumpChange } from "@/lib/store";
import type { Brain } from "@/lib/types";

type Draft = { id: string; scope: "global" | "project"; projectId: string | null; brain: string; status: "open" | "proposed" | "closed"; iteration: number; targetSkillId: string | null; busy: string | null; title?: string | null };
type EvalCase = { id: number; prompt: string; expected_output?: string; expectations: string[] };
type Question = { text: string; options: { label: string; description: string }[]; recommended: number };
type Cell = { evalId: number; side: "with_skill" | "baseline"; status: string; output?: string; outputTruncated?: boolean; reason?: string; runId?: string; gradeRunId?: string; durationMs?: number; gradeStatus: string; gradeReason?: string; grade?: { expectations: { text: string; passed: boolean; evidence: string }[] } };
type Stats = { passed: number; total: number; passRate: number | null; ungraded: number; truncated: number; averageMs: number | null; averageTokens: number | null; unknownTokens: number };
type Detail = { draft: Draft; iteration: number; chat: { role: string; text: string; question?: Question; rejected?: boolean; stopped?: boolean; at: string; runId?: string }[]; files: { path: string; content: string; role?: string }[]; evals: EvalCase[]; feedback: Record<string, string>; results: { attempt: string; cells: Cell[] } | null; comparison: { withSkill: Stats; baseline: Stats; delta: { passRate: number | null; averageMs: number | null; averageTokens: number | null } }; /** 지금 모두 멈춤인지(ORB-324) - 옛 서버는 보내지 않는다 */ estop?: boolean };
const STATUS: Record<string, string> = { pending: "대기", running: "진행 중", done: "완료", held: "막힘", failed: "실패", cancelled: "중단", open: "만드는 중", proposed: "제안함", closed: "닫힘" };
const rate = (v: number | null) => v === null ? "채점 못 함" : `${(v * 100).toFixed(1)}%`;
const metric = (v: number | null) => v === null ? "모름" : v.toFixed(0);

export function DraftLauncher({ readOnly, isOwner, targetSkillId }: { readOnly: boolean; isOwner: boolean; targetSkillId?: string }) {
  const dir = useDir();
  const brains = useApi<{ brains: Brain[] }>("/api/brains");
  const [brain, setBrain] = useState("");
  const [target, setTarget] = useState("");
  const defaultProject = useRef("");
  defaultProject.current = keepDefaultProject(defaultProject.current, dir.projects.map((p) => p.id));
  const project = target || defaultProject.current || (isOwner ? "global" : "");
  const usable = pickableBrains(brains.data);
  const chosenBrain = pickBrain(brain, usable);
  // 두뇌가 0 이면 고를 칸 대신 바로 위 '먼저 두뇌를 연결해 주세요' 한 줄이 이유다 - 버튼 아래에 '골라 주세요'를 또 쓰지 않는다(ORB-329 10·11)
  const noBrain = brains.data !== undefined && usable.length === 0;
  const startWhy = firstWhy([readOnly, WHY_VIEWER], [!chosenBrain, brains.data === undefined ? "모델 목록을 읽는 중이에요" : "쓸 수 있는 모델을 골라 주세요"], [!targetSkillId && !project, "만들 범위(프로젝트)를 골라 주세요 - 프로젝트가 없으면 먼저 만들어 주세요"]);
  return <div className="space-y-2">
    {!targetSkillId && <Field label="만들 범위" htmlFor="draft-scope"><NativeSelect id="draft-scope" value={project} onChange={(e) => setTarget(e.target.value)}>
      {dir.projects.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>)}
      <NativeSelectOption value="global" disabled={!isOwner}>전체 - owner 만</NativeSelectOption>
    </NativeSelect></Field>}
    {!noBrain && <Field label="만들기 모델" htmlFor={`draft-brain-${targetSkillId ?? "new"}`}><NativeSelect id={`draft-brain-${targetSkillId ?? "new"}`} aria-label="만들기 모델" value={chosenBrain} onChange={(e) => setBrain(e.target.value)} disabled={readOnly || brains.loading || usable.length === 0}>
      {usable.map((b) => <NativeSelectOption key={b.name} value={b.name}>{brainPickText(b)}{b.kind === "fake" ? " (시험용)" : ""}</NativeSelectOption>)}
    </NativeSelect></Field>}
    {noBrain && <p className="text-xs text-pretty text-warn"><span aria-hidden="true">▲</span> {NEED_BRAIN} <a href="#/brains" className="font-medium underline">모델 화면으로 가기</a></p>}
    {brains.error && <ErrorState error={brains.error} onRetry={brains.reload} />}
    <FormActions><ActionButton size="sm" variant={targetSkillId ? "outline" : "default"} className="rounded-md" disabled={startWhy !== null} disabledReason={noBrain && !readOnly ? null : startWhy /* GUARD:orb329-no-brain-once */} freeze={() => ({ brain: chosenBrain, ...(targetSkillId ? { targetSkillId } : { scope: project === "global" ? "global" : "project", projectId: project === "global" ? null : project }) })}
      onAct={(body) => post<Draft>("/api/skills/drafts", body)} after={(d) => { bumpChange(); go(`#/skills/drafts/${enc(d.id)}`); }}>
      {targetSkillId ? "대화로 고치기" : "대화 시작"}
    </ActionButton></FormActions>
  </div>;
}
export function DraftList() {
  const q = useApi<{ drafts: Draft[] }>("/api/skills/drafts");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  if (!q.data.drafts.length) return <EmptyState compact title="만들기 대화가 없어요" hint="새 스킬 만들기로 시작하세요." />;
  return <ListGroup aria-label="만드는 중인 스킬">{q.data.drafts.map((d) => <ListRow key={d.id}
    href={`#/skills/drafts/${enc(d.id)}`} title={draftLabel(d)} meta={d.busy ? busyNote(d.busy) : `반복 ${d.iteration < 0 ? "초안 전" : d.iteration}`}
    badges={<Tone tone="muted">{STATUS[d.status] ?? "확인 못 함"}</Tone>}
    action={<ActionButton size="sm" danger disabled={!!d.busy || d.status === "closed"} disabledReason={d.status === "closed" ? "이미 닫혔어요" : "진행 중이라 지금은 닫을 수 없어요"} confirmTitle={CLOSE_DRAFT.title} confirm={CLOSE_DRAFT.body} confirmLabel={CLOSE_DRAFT.label} onAct={() => post(`/api/skills/drafts/${enc(d.id)}/close`, {})} after={() => { q.reload(); bumpChange(); }} ok="대화를 닫았어요">닫기</ActionButton>} />)}</ListGroup>;
}
function EvalEditor({ cases, lockWhy, closed, onSave }: { cases: EvalCase[]; lockWhy: string | null; closed: boolean; onSave: (cases: EvalCase[]) => Promise<unknown> }) {
  const [items, setItems] = useState(cases);
  const disabled = lockWhy !== null;
  const saveWhy = firstWhy(lockWhy, evalsWhy(items));
  const update = (id: number, patch: Partial<EvalCase>) => setItems((xs) => xs.map((e) => e.id === id ? { ...e, ...patch } : e));
  return <div className="space-y-3" aria-label="시험 문장 편집">
    {items.map((e) => <fieldset key={e.id} className="space-y-2 rounded-lg border p-3" disabled={disabled}>
      <legend>사례 {e.id}</legend>
      <Field label="시험 문장" htmlFor={`case-prompt-${e.id}`}><Textarea id={`case-prompt-${e.id}`} aria-label={`시험 문장 ${e.id}`} value={e.prompt} maxLength={8000} onChange={(v) => update(e.id, { prompt: v.target.value })} /></Field>
      <Field label="기대 결과" htmlFor={`case-expected-${e.id}`}><Textarea id={`case-expected-${e.id}`} aria-label={`기대 결과 ${e.id}`} value={e.expected_output ?? ""} maxLength={8000} placeholder="기대 결과(선택)" onChange={(v) => update(e.id, { expected_output: v.target.value })} /></Field>
      <Field label="채점 기준" htmlFor={`case-criteria-${e.id}`}><Textarea id={`case-criteria-${e.id}`} aria-label={`채점 기준 ${e.id}`} aria-describedby={`case-${e.id}-rule`} value={e.expectations.join("\n")} placeholder="예: 답에 표가 있다" onChange={(v) => update(e.id, { expectations: v.target.value.split("\n") })} /></Field>
      <p id={`case-${e.id}-rule`} className={`text-xs ${e.expectations.length > MAX_EXPECTATIONS ? "font-semibold text-bad" : "text-muted-foreground"}`}>채점 기준은 줄마다 하나, 최대 {MAX_EXPECTATIONS}개 - 지금 {e.expectations.filter((x) => x.trim()).length}개</p>
      <Button variant="ghost" size="sm" onClick={() => setItems((xs) => xs.filter((v) => v.id !== e.id))}>시험 문장 지우기</Button>
    </fieldset>)}
    <Button variant="outline" disabled={disabled || items.length >= 10} title={items.length >= 10 ? "시험 문장은 10개까지예요" : undefined} onClick={() => setItems((xs) => [...xs, { id: Math.max(0, ...xs.map((v) => v.id)) + 1, prompt: "", expectations: [] }])}>시험 문장 추가</Button>
    <ActionButton variant="outline" className="ml-2" size="sm" disabled={saveWhy !== null} disabledReason={draftButtonWhy(saveWhy, closed)} freeze={() => items.map((e) => ({ ...e, ...(e.expected_output?.trim() ? {} : { expected_output: undefined }) }))} onAct={onSave} after={bumpChange} ok="시험 문장을 새 반복으로 저장했어요">시험 문장 저장</ActionButton>
  </div>;
}
function FeedbackEditor({ detail, lockWhy, closed, refresh }: { detail: Detail; lockWhy: string | null; closed: boolean; refresh: () => void }) {
  const [feedback, setFeedback] = useState(detail.feedback);
  const disabled = lockWhy !== null;
  const improveWhy = firstWhy(lockWhy, [detail.iteration !== detail.draft.iteration, OLD_ITERATION_WHY]);
  const save = () => post(`/api/skills/drafts/${enc(detail.draft.id)}/feedback`, { iteration: detail.iteration, feedback });
  return <div className="space-y-3">
    {detail.evals.map((e) => <Field key={e.id} label={`사례 ${e.id} 의견`} htmlFor={`feedback-${e.id}`}>
      <Textarea id={`feedback-${e.id}`} aria-label={`사례 ${e.id} 의견`} value={feedback[String(e.id)] ?? ""} disabled={disabled} maxLength={2000} placeholder="빈 의견은 괜찮음으로 반영해요" onChange={(v) => setFeedback((prev) => ({ ...prev, [String(e.id)]: v.target.value }))} />
    </Field>)}
    <ActionButton size="sm" variant="outline" disabled={disabled} disabledReason={draftButtonWhy(lockWhy, closed)} onAct={save} after={refresh} ok="의견을 저장했어요">의견 저장</ActionButton>
    <ActionButton size="sm" variant="outline" className="ml-2" disabled={improveWhy !== null} disabledReason={draftButtonWhy(improveWhy, closed)} onAct={async () => { await save(); return post<{ status: string; reason?: string }>(`/api/skills/drafts/${enc(detail.draft.id)}/improve`, {}); }} after={refresh} ok={(r) => r.status === "done" ? "의견을 반영했어요" : { text: r.reason ?? "고치지 못했어요", tone: "warn" }} toastOnly>의견 반영해 고치기</ActionButton>
  </div>;
}
/** 막힌 이유 속 - 코드 접두는 떼어 작은 표지로, 풀러 가는 길(모두 멈춤이면 하트비트)을 붙인다(ORB-314 K-49). 시험 칸(상자)과 대화 줄(상자 없이, ORB-537-8)이 같이 쓴다. */
function HoldReasonBody({ reason, estop, chat = false }: { reason: string; estop?: boolean; chat?: boolean }) {
  const canLift = usePermit().estop?.canLift ?? false; // 모르면 '풀기' 길을 보이지 않는다(ORB-324)
  const { code, text, steps } = heldReasonView(reason, estop, canLift);
  return <>
    <span className="break-words">{chat ? chatHeldText(text) : text}</span>
    {steps && nextSteps(code).map((x) => <a key={x.href} href={x.href} className="ml-2 font-medium underline">{x.text}</a>)}
    {/* 길 링크와 표지가 붙어 '풀기ESTOP' 로 읽히지 않게 띄운다(ORB-324 댓글 2) */}
    <CodeHint code={code} className="ml-2" />
  </>;
}
function HoldReason({ reason, estop }: { reason: string; estop?: boolean }) {
  return <Notice tone="warn"><HoldReasonBody reason={reason} estop={estop} /></Notice>;
}
function CellView({ cell, hideReason = false, estop }: { cell?: Cell; hideReason?: boolean; estop?: boolean }) {
  if (!cell) return <p>{NOT_TESTED}</p>;
  return <div className="min-w-0 space-y-2 rounded-lg border p-3">
    <p role="status">{STATUS[cell.status] ?? cell.status}</p>
    {cell.outputTruncated && <Notice tone="warn">잘림 - 시험 결과가 상한을 넘어 채점에서 제외했어요. 채점 못 함으로 표시해요.</Notice>}
    {cell.reason && !hideReason && <HoldReason reason={cell.reason} estop={estop} />}
    {cell.runId && <a className="break-all text-xs text-primary hover:underline" href={`#/runs?run=${enc(cell.runId)}`}>시험 {cell.runId}</a>}
    <p className="whitespace-pre-wrap break-words text-sm">{cell.output}</p>
    {cell.durationMs !== undefined && <p className="text-xs text-muted-foreground" title={`${cell.durationMs}ms`}>{span(cell.durationMs)}</p>}
  </div>;
}
function Results({ detail }: { detail: Detail }) {
  // 모든 칸이 같은 이유로 막혔으면 이유는 위에 한 번만(ORB-314 K-49) - 칸에는 '막힘' 표지만
  const shared = sharedHeldReason(detail.results?.cells);
  return <div className="space-y-4">{shared !== null && <HoldReason reason={shared} estop={detail.estop} />}{detail.evals.map((e) => <div key={e.id} className="space-y-2">
    <h3 className="font-medium break-words">사례 {e.id} · {e.prompt}</h3>
    <div className="grid min-w-0 gap-3 md:grid-cols-2" aria-label={`사례 ${e.id} 나란히 결과`}>
      {(["with_skill", "baseline"] as const).map((side) => <div key={side} className="min-w-0"><h4 className="mb-1 text-sm">{side === "with_skill" ? "스킬 있음" : detail.draft.targetSkillId ? "비교 - 고치기 전 판" : "비교 - 스킬 없음"}</h4><CellView cell={detail.results?.cells.find((c) => c.evalId === e.id && c.side === side)} hideReason={shared !== null} estop={detail.estop} /></div>)}
    </div>
  </div>)}</div>;
}
function Comparison({ detail }: { detail: Detail }) {
  // 시험 전 반복은 통계 · '채점 못 함' · 분모 안내 없이 시험 칸과 같은 한 줄(ORB-536-9) - 채점 실패 표시는 시험 뒤에만
  if (detail.results === null) return <p className="text-sm text-muted-foreground">{NOT_TESTED}</p>;
  const summary = detail.comparison;
  return <div className="space-y-3" aria-label="통과율 비교">
    <div className="grid gap-3 sm:grid-cols-2">{([summary.withSkill, summary.baseline]).map((s, i) => <div key={i} className="rounded-lg border p-3 text-sm">
      <h3 className="font-medium">{i === 0 ? "스킬 있음" : "비교"} · {rate(s.passRate)}</h3>
      <p>통과 {s.passed} / 채점한 기준 {s.total} · 채점 못 함 {s.ungraded}칸 (잘림 {s.truncated}칸)</p>
      <p>평균 시간 {s.averageMs === null ? "모름" : span(s.averageMs)} · 평균 토큰 {metric(s.averageTokens)} · 토큰 모름 {s.unknownTokens}칸</p>
    </div>)}</div>
    <p className="text-sm">차이(스킬 있음 − 비교): 통과율 {summary.delta.passRate === null ? "모름" : `${(summary.delta.passRate * 100).toFixed(1)}%p`} · 시간 {summary.delta.averageMs === null ? "모름" : `${summary.delta.averageMs < 0 ? "−" : "+"}${span(Math.abs(summary.delta.averageMs))}`} · 토큰 {metric(summary.delta.averageTokens)}</p>
    {detail.results?.cells.map((c) => <div key={`${c.evalId}-${c.side}`} className="space-y-2 rounded-lg border p-3 text-sm">
      <h3>사례 {c.evalId} · {c.side === "with_skill" ? "스킬 있음" : "비교"}</h3>
      {c.gradeStatus !== "done" && <Notice tone="warn">채점 못 함 · {c.gradeReason ?? STATUS[c.gradeStatus]}</Notice>}
      {c.gradeRunId && <p className="break-all text-xs">채점 실행 {c.gradeRunId}</p>}
      {c.grade?.expectations.map((g, i) => <div key={i}><p><Tone tone={g.passed ? "ok" : "bad"}>{g.passed ? "통과" : "실패"}</Tone> {g.text}</p><blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 pl-3">{g.evidence}</blockquote></div>)}
    </div>)}
    <Notice tone="info">채점 못 한 칸은 통과율 분모에서 뺐어요. 채점 통과는 승인이 아니에요.</Notice>
  </div>;
}
/** 대화마다 고른 탭(초안·시험·평가) - 저장 뒤 새 반복을 다시 읽어 화면이 다시 그려져도 방금 보던 탭에 머문다(ORB-295 S46). */
const draftTab = new Map<string, string>();

function DraftWorkspace({ detail, refresh }: { detail: Detail; refresh: () => void }) {
  const d = detail.draft;
  const [tab, setTabState] = useState(() => draftTab.get(d.id) ?? "draft");
  const setTab = (v: string) => { draftTab.set(d.id, v); setTabState(v); };
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState("SKILL.md");
  const [testBrain, setTestBrain] = useState(d.brain);
  const [gradeBrain, setGradeBrain] = useState(d.brain);
  const brains = useApi<{ brains: Brain[] }>("/api/brains");
  const usable = pickableBrains(brains.data);
  const chosenTest = pickBrain(testBrain, usable);
  const chosenGrade = pickBrain(gradeBrain, usable);
  const lockWhy = draftLockWhy(d);
  const disabled = lockWhy !== null;
  const closed = d.status === "closed";
  const old = detail.iteration !== d.iteration;
  const editWhy = firstWhy(lockWhy, [old, OLD_ITERATION_WHY], [d.iteration < 0, NO_DRAFT_WHY]);
  const sendWhy = firstWhy(lockWhy, [!message.trim(), "보낼 말을 적어 주세요"]);
  const testWhy = firstWhy(editWhy, [!detail.evals.length, "시험 문장을 먼저 저장해 주세요"], [!chosenTest || !chosenGrade, "시험 모델과 채점 모델을 골라 주세요"]);
  const send = (text: string) => post<{ status: string; reason?: string }>(`/api/skills/drafts/${enc(d.id)}/turn`, { message: text });
  const latestQuestion = detail.chat.at(-1)?.role === "assistant" ? detail.chat.at(-1)?.question : undefined;
  const outcome = turnToast;
  const stage = d.iteration < 0 ? 0 : detail.results === null ? 1 : detail.results.cells.some((c) => c.gradeStatus !== "done") ? 2 : 3;
  const stages = ["만들기", "시험", "채점", "고치기"];
  return <div className="grid min-w-0 items-start gap-7 lg:grid-cols-2">
    <div className="space-y-3 lg:col-span-2">
      <ol aria-label="스킬 만들기 단계" className="flex flex-wrap gap-3 text-sm">{stages.map((name, i) => <li key={name} aria-current={i === stage ? "step" : undefined} className={i === stage ? "font-medium text-foreground" : "text-muted-foreground"}>{i + 1}. {name}{i < 3 && " →"}</li>)}</ol>
      <StatusStrip tone={detail.estop === true ? "bad" : closed ? "muted" : "info"} label={detail.estop === true ? "모두 멈춤" : closed ? "닫힘" : stages[stage]}>
        {detail.estop === true ? "자동 실행은 멈췄어요. 시험을 시작하기 전에 모두 멈춤 상태를 확인하세요." : closed ? "기록을 읽을 수 있어요. 새로 만들려면 스킬 목록에서 시작하세요." : d.busy ? "지금 실행 중인 일이 끝나면 다음 단계로 이어 가세요." : ["어떤 일을 돕는 스킬인지 적고 보내세요.", "시험 문장을 저장하고 시험을 돌려 보세요.", "각 시험 결과와 채점 기준을 확인하세요.", "사람 의견을 적어 고친 뒤 승인 카드로 제안하세요."][stage]}
      </StatusStrip>
    </div>
    {closed && <div className="lg:col-span-2" data-testid="draft-closed"><Notice tone="muted">{DRAFT_CLOSED_WHY}</Notice></div>}
    <Section title="만들기 대화" description={`${d.brain} · ${STATUS[d.status]} · 저장소를 주지 않는 읽기 전용 대화예요.`}>
      <div className="space-y-3" aria-live="polite" aria-label="사람과 AI 대화">
        {detail.chat.length === 0 && <EmptyState compact title="아직 대화가 없어요" hint="아래 칸에 어떤 일을 돕는 스킬이 필요한지 적고 「보내기」를 누르면 AI 가 되물어요." />}
        {detail.chat.map((m, i) => <article key={i} className={`rounded-lg p-3 ${m.role === "human" ? "ml-6 bg-muted/60" : "mr-6 bg-muted"}`}><b className="text-xs">{m.role === "human" ? "사람" : "AI"}{chatTag(m)}</b>
          {/* 시작 전 확인에 막힌 줄은 시험 칸과 같은 길(문장 + 풀러 가는 길 + 코드 표지) - 줄 안에 상자를 또 두지 않는다(ORB-537-8) */}
          {chatHeld(m) !== null ? <p className="mt-1 break-words text-sm"><HoldReasonBody reason={m.text} estop={detail.estop} chat /></p>
            : <p className="mt-1 whitespace-pre-wrap break-words text-sm">{chatText(m)}</p>}
          {m.question && i < detail.chat.length - 1 && <div className="mt-2 rounded-lg border bg-background/60 p-2 text-sm" aria-label="답한 질문"><p className="font-medium break-words">AI 가 물어요: {m.question.text}</p>
            <ul className="mt-1 space-y-0.5 text-xs">{m.question.options.map((o, k) => <li key={k} className="break-words">{answeredLabel(detail.chat, i) === o.label ? "✓ " : "· "}{o.label}{k === m.question!.recommended ? " (추천)" : ""}{answeredLabel(detail.chat, i) === o.label ? " - 고른 답" : ""}</li>)}</ul></div>}
          {m.rejected && m.runId && <a className="mt-1 block break-all text-xs text-primary hover:underline" href={`#/runs?run=${enc(m.runId)}`}>실행 기록 보기</a>}</article>)}
        {latestQuestion && <fieldset className="space-y-2 rounded-lg border p-3" aria-label="질문 카드" disabled={disabled}>
          <legend className="text-sm font-medium">{latestQuestion.text}</legend>
          <Why why={draftButtonWhy(lockWhy, closed)} />
          {latestQuestion.options.map((o, i) => <ActionButton key={i} size="sm" variant="outline" className="h-auto w-full justify-start whitespace-normal text-left" disabled={lockWhy !== null} onAct={() => send(o.label)} ok={outcome} toastOnly after={(r) => { if (keepMessage(r)) setMessage(o.label); refresh(); }}>{o.label}{i === latestQuestion.recommended ? " (추천)" : ""} · {o.description}</ActionButton>)}
          <Button size="sm" variant="ghost" onClick={() => document.getElementById("draft-message")?.focus()}>직접 입력</Button>
        </fieldset>}
        {d.busy && <p role="status">{d.busy === "test" ? "시험·채점 중이에요" : "답을 만들고 있어요"}</p>}
      </div>
      <div className="mt-4 space-y-2"><Field label="보낼 말" htmlFor="draft-message"><Textarea id="draft-message" placeholder="어떤 일을 돕는 스킬이 필요한가요?" maxLength={8000} disabled={disabled} value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
        <FormActions>
          <ActionButton size="sm" variant="outline" className="rounded-md" disabled={!d.busy} disabledReason={draftButtonWhy("멈출 것이 없어요 - 지금 도는 일이 없어요", closed)} onAct={() => post(`/api/skills/drafts/${enc(d.id)}/stop`, {})} toastOnly after={refresh}>멈추기</ActionButton>
          <ActionButton size="sm" variant={stage === 0 ? "default" : "outline"} className="rounded-md" disabled={sendWhy !== null} disabledReason={draftButtonWhy(sendWhy, closed)} freeze={() => message} onAct={send} ok={outcome} toastOnly after={(r) => { if (!keepMessage(r)) setMessage(""); refresh(); }}>보내기</ActionButton>
        </FormActions>
      </div>
    </Section>
    <Section title="초안과 시험" description="초안을 다듬고 비교해 본 뒤, 제안 카드를 사람에게 보내세요.">
      <NativeSelect className="mb-3" aria-label="반복 고르기" value={detail.iteration} onChange={(e) => go(`#/skills/drafts/${enc(d.id)}?iteration=${e.target.value}`)}>
        {d.iteration < 0 && <NativeSelectOption value={-1}>초안 전</NativeSelectOption>}
        {Array.from({ length: d.iteration + 1 }, (_, i) => <NativeSelectOption key={i} value={i}>반복 {i}{i === d.iteration ? " · 지금" : ""}</NativeSelectOption>)}
      </NativeSelect>
      {/* 초점만으로는 탭을 바꾸지 않는다 - 저장 뒤 버튼이 다시 그려지면 초점 되돌리기가 첫 탭('초안')에 닿아 탭이 바뀌었다(ORB-317 K-55) */}
      <Tabs value={tab} onValueChange={setTab} activationMode="manual"><TabsList><TabsTrigger value="draft">초안</TabsTrigger><TabsTrigger value="tests">시험</TabsTrigger><TabsTrigger value="grades">평가</TabsTrigger></TabsList>
        <TabsContent value="draft"><div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <nav aria-label="초안 파일 나무">{detail.files.map((f) => <button key={f.path} type="button" aria-current={selected === f.path ? "true" : undefined} onClick={() => setSelected(f.path)} className="block w-full rounded p-2 text-left text-xs break-all hover:bg-muted">{f.path}</button>)}</nav>
          <div className="min-w-0">{detail.files.find((f) => f.path === selected)?.role === "code" && <Notice tone="warn">실행 코드 - Orbit 은 실행하지 않아요</Notice>}<pre aria-label="초안 파일 미리보기" className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs">{detail.files.find((f) => f.path === selected)?.content ?? "초안을 만들면 여기에 보여요."}</pre></div>
        </div></TabsContent>
        <TabsContent value="tests" className="space-y-4">
          <EvalEditor key={detail.iteration} cases={detail.evals} lockWhy={editWhy} closed={closed} onSave={(evals) => { setTab("tests"); return post(`/api/skills/drafts/${enc(d.id)}/evals`, { evals }); }} />
          <div className="grid gap-2 sm:grid-cols-2">{(["test", "grade"] as const).map((kind) => <label key={kind} className="text-sm">{kind === "test" ? "시험 모델" : "채점 모델"}<NativeSelect aria-label={kind === "test" ? "시험 모델" : "채점 모델"} value={kind === "test" ? chosenTest : chosenGrade} disabled={disabled || usable.length === 0} onChange={(e) => (kind === "test" ? setTestBrain : setGradeBrain)(e.target.value)}>{usable.map((b) => <NativeSelectOption key={b.name} value={b.name}>{brainPickText(b)}</NativeSelectOption>)}</NativeSelect></label>)}</div>
          {brains.data !== undefined && usable.length === 0 && <p className="text-xs text-pretty text-warn"><span aria-hidden="true">▲</span> {NEED_BRAIN} <a href="#/brains" className="font-medium underline">모델 화면으로 가기</a></p>}
          <ActionButton size="sm" variant={stage === 1 || stage === 2 ? "default" : "outline"} disabled={testWhy !== null} disabledReason={draftButtonWhy(testWhy, closed)} onAct={() => post(`/api/skills/drafts/${enc(d.id)}/test`, { testBrain: chosenTest, gradeBrain: chosenGrade })} after={refresh} toastOnly ok={(r) => testToast(r as { cells?: Cell[] })}>시험 돌리기</ActionButton>
          <Results detail={detail} />
        </TabsContent>
        <TabsContent value="grades" className="space-y-4"><Comparison detail={detail} /><FeedbackEditor key={detail.iteration} detail={detail} lockWhy={firstWhy(lockWhy, [detail.iteration < 0, NO_DRAFT_WHY])} closed={closed} refresh={refresh} /></TabsContent>
      </Tabs>
      <div className="mt-4"><FormActions><ActionButton variant={stage === 3 ? "default" : "outline"} className="rounded-md" disabled={editWhy !== null} disabledReason={draftButtonWhy(editWhy, closed)} freeze={() => d.iteration} changed={(n) => n !== d.iteration} onAct={() => post<{ approval: { id: string } }>(`/api/skills/drafts/${enc(d.id)}/propose`, {})} after={(p) => { refresh(); go(`#/approvals/${enc(p.approval.id)}`); }}>제안하기</ActionButton></FormActions><p className="mt-2 text-right text-xs text-muted-foreground">채점 통과는 승인이 아니에요. 승인 카드에 답하고 적용해야 켜져요.</p></div>
    </Section>
  </div>;
}
export function SkillDraftPage({ id, iteration }: { id: string; iteration?: string | null }) {
  const q = useApi<Detail>(`/api/skills/drafts/${enc(id)}${iteration == null ? "" : `?iteration=${enc(iteration)}`}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  return <div className="space-y-7"><PageHeader title="스킬 만들기" description="대화로 스킬 초안을 만들고 시험과 의견으로 다듬어요." actions={<a href="#/skills" className="text-sm text-primary hover:underline">스킬 목록</a>} /><DraftWorkspace key={id} detail={q.data} refresh={() => { q.reload(); bumpChange(); }} /></div>;
}
