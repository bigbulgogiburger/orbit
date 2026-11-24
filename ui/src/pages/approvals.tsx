// 승인 카드(git 밖 결정 — 무인 실행 허용·예산·스킬 등). 답(접수)과 적용은 따로, 본 화면 해시로 묶는다.
import { Fragment, useEffect, useRef, useState } from "react";
import { Clock, Lightbulb } from "lucide-react";
import { ActionButton, Actor, CodeHint, EmptyState, ErrorState, IdChip, KV, ListGroup, ListRow, NextUp, Notice, Prose, StatusStrip, PageHeader, PageSkeleton, Section, StateBadge, Tone, When } from "@/components/common";
import { Button } from "@/components/ui/button";
import { focusSection } from "@/lib/focus-section";

import { ApprovalDecision, DecisionTimes, useObserveExecutionBlock } from "@/components/approval-decision";
import { APPLIED_BODY_NOTE, endedCardView, kindLabel, subjectParts, bodyHashParts, approvalBodyView, channelLabel } from "@/lib/card-text";
import { Markdown } from "@/components/markdown";
import { cardBadge } from "@/lib/skills";
import { Mascot } from "@/components/mascot";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { enc, post } from "@/lib/api";
import type { OneActState } from "@/lib/one-act";
import { localizeTimes } from "@/lib/format";
import { RUN_ID_RE } from "@/lib/route";
import { appliedLineText, changedSince, chosenLabel, seenOf } from "@/lib/decision";
import { ACTION_RUN, ANSWER, STATE, APPROVAL_KIND, actionResultBody, actionResultIsSentence, actionRunToast } from "@/lib/labels";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import { ANSWERED_ELSEWHERE, type AnswerWatch, type ApprovalMark, WATCH0, watchDone, watchMark, watchSent } from "@/lib/concurrent";
import type { Approval, Deployment, ObserveExecution } from "@/lib/types";

/** 기록 칸 '대상' — 이름 조각은 글, 모르는 id 는 고정폭 칩(ORB-326). 원문은 풍선으로 남긴다. */
function SubjectLine({ a }: { a: Approval }) {
  const dir = useDir();
  const nameOf = (id: string) => dir.projectOf(id)?.name ?? (id.startsWith("agt-") ? dir.agentOf(id)?.name : null) ?? dir.work.find((w) => w.id === id)?.title ?? null;
  // 배포 카드는 줄 이름이 이미 '배포 번호'라 앞의 '배포' 낱말을 빼고 번호만(r1 J4-1: '배포 ·' 다음에 칩이 줄바꿈돼 따로 보였다)
  const parts = subjectParts(a, nameOf);
  const shown = a.kind === "deploy" && parts.some((p) => p.id) ? parts.filter((p) => p.id) : parts;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 break-words" title={a.subjectKey}>
      {shown.map((p, i) => {
        if (p.id && i > 0 && !shown[i - 1]!.id) return null;
        const pairedId = !p.id && shown[i + 1]?.id ? shown[i + 1]!.text : null;
        return <span key={i} className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          {i > 0 && <span aria-hidden="true">·</span>}
          {p.id ? <IdChip id={p.text} /> : <span className="min-w-0 break-words">{p.text}</span>}
          {pairedId && <>
            <span aria-hidden="true">·</span>
            <IdChip id={pairedId} />
          </>}
        </span>;
      })}
    </span>
  );
}

function CardState({ a }: { a: Approval }) {
  const b = cardBadge(a);
  if (b === null) return <StateBadge k={a.status} />;
  return (
    <Tone tone={b.tone}>
      <span aria-hidden="true">{b.sym}</span> {b.text}
    </Tone>
  );
}

function OpenCard({ a }: { a: Approval }) {
  const dir = useDir();
  const project = dir.projectOf(a.projectId);
  const lead = dir.leadOf(a.projectId);
  return <ListRow href={`#/approvals/${enc(a.id)}`} wrapTitle
    icon={lead ? <Mascot look={lead.look} seed={lead.id} size={20} /> : <Mascot seed="orbit" system size={20} />}
    title={a.title}
    meta={<>{project?.name ?? "전사"} · {kindLabel(a.kind, a.payload, APPROVAL_KIND)}</>}
    badges={<><StateBadge k={a.status} />{a.recommend && <Tone tone="muted"><Lightbulb className="size-3" aria-hidden="true" /> 추천 {ANSWER[a.recommend] ?? a.recommend}</Tone>}</>}
    time={a.expiresAt ? <When iso={a.expiresAt} prefix="기한 " /> : <When iso={a.createdAt} prefix="만든 때 " />} />;
}

export function ApprovalsPage() {
  const dir = useDir();
  const mergeCards = dir.attention?.items.filter((i) => (i.kind === "decide" || i.kind === "apply") && /^#\/projects\/[^/?]+\/repos\//.test(i.href)).length;
  const open = useApi<{ approvals: Approval[] }>("/api/approvals?status=open&status=answered");
  const done = useApi<{ approvals: Approval[] }>("/api/approvals?status=applied&status=expired&status=superseded");
  const err = open.error ?? done.error;
  if (err) return <ErrorState error={err} onRetry={() => { open.reload(); done.reload(); }} />;
  if (!open.data || !done.data) return <PageSkeleton />;
  const waiting = open.data.approvals.filter((a) => a.status === "answered");
  const deciding = open.data.approvals.filter((a) => a.status === "open");
  return (
    <div className="space-y-7">
      <PageHeader title="승인 카드" description="에이전트가 올린 결정에 답하고 적용해요." />
      <Notice tone="info">
        선택한 답은 접수한 뒤 적용해요. 적용해야 효력이 생겨요.
        {(mergeCards === undefined || mergeCards > 0) && <>
          {" "}merge 결정{mergeCards === undefined ? "은" : ` ${mergeCards}건은`} 저장소 화면에서 답해요. <a href="#/?feed=decide" className="font-medium text-primary hover:underline">홈의 결정 보기</a>
        </>}
      </Notice>
      {open.data.approvals.length === 0 && <EmptyState title="열린 카드가 없어요" hint="에이전트가 사람의 결정이 필요한 일을 찾으면 여기에 카드를 올려요." />}
      <ListGroup title="접수됨 · 적용 대기" count={waiting.length}>{waiting.map((a) => <OpenCard key={a.id} a={a} />)}</ListGroup>
      <ListGroup title="결정 대기" count={deciding.length}>{deciding.map((a) => <OpenCard key={a.id} a={a} />)}</ListGroup>
      <Section title="지난 카드" description="적용·만료·대체된 카드 (최근 50장)">
        <ListGroup empty="지난 카드가 생기면 여기에서 다시 볼 수 있어요.">
          {done.data.approvals.slice(0, 50).map((a) => <ListRow key={a.id} href={`#/approvals/${enc(a.id)}`} wrapTitle title={a.title}
            icon={<Mascot seed="orbit" system size={20} />}
            meta={kindLabel(a.kind, a.payload, APPROVAL_KIND)}
            badges={<><CardState a={a} />{a.kind === "deploy" && a.status === "applied" && a.answer === "approve" && <DeployResultBadge a={a} />}</>}
            time={a.appliedAt ? <When iso={a.appliedAt} prefix="적용 " />
              : a.answeredAt ? <When iso={a.answeredAt} prefix="접수 " /> : <When iso={a.createdAt} prefix="만든 때 " />} />)}
        </ListGroup>
      </Section>
    </div>
  );
}

export function ApprovalPage({ id }: { id: string }) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const viewer = session?.person.role === "viewer";
  const [decision, setDecision] = useState<{ id: string; state: OneActState }>();
  const [deployment, setDeployment] = useState<Deployment>();
  const q = useApi<Approval>(`/api/approvals/${enc(id)}`);
  const exec = useApi<{ execution: ObserveExecution | null }>(q.data?.kind === "observe-action" ? `/api/observe/actions/${enc(id)}/execution` : null);
  // 끝난(만료·대체) 카드면 같은 카드의 열린 새 판을 찾아 그리로 가는 길을 보인다(ORB-289).
  const ended = q.data?.status === "expired" || q.data?.status === "superseded";
  const live = useApi<{ approvals: Approval[] }>(ended ? "/api/approvals?status=open&status=answered" : null);
  // 다른 곳(다른 탭·사람)에서 먼저 답하면 열려 있던 답 단추·확인창이 말없이 사라진다 — 알림 한 줄(ORB-256 E-10). 내가 보낸 답은 알리지 않는다.
  const watch = useRef<AnswerWatch>(WATCH0);
  const mark: ApprovalMark | null = q.data ? { id: q.data.id, version: q.data.version, status: q.data.status } : null;
  useEffect(() => {
    if (mark === null) return;
    const r = watchMark(watch.current, mark);
    watch.current = r.state;
    if (r.notify) toast(ANSWERED_ELSEWHERE, "warn");
  }, [mark?.id, mark?.version, mark?.status]);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} back={{ text: "승인 카드 목록으로", href: "#/approvals" }} />;
  if (!q.data) return <PageSkeleton />;
  const a = q.data;
  const ran = exec.data?.execution ?? null;
  const newer = ended ? (live.data?.approvals.find((x) => x.cardId === a.cardId && x.version > a.version) ?? null) : null;
  const endedView = endedCardView(a, newer);
  const appliedBadge = cardBadge(a);
  const state = appliedBadge ?? STATE[a.status] ?? { sym: "?", text: "확인 못 함", tone: "warn" as const };
  const isOpen = a.status === "open";
  const project = dir.projectOf(a.projectId);
  const decisionState = decision?.id === id ? decision.state : undefined;
  const deciding = decisionState !== undefined && decisionState.status !== "ready" && decisionState.status !== "done";
  const refresh = () => {
    q.reload();
    exec.reload();
    bumpChange();
  };
  const trackReceipt = (sending: boolean, ok?: boolean) => {
    if (sending) watch.current = watchSent(watch.current, { id: a.id, version: a.version, status: "open" });
    else {
      const next = watchDone(watch.current, ok === true);
      watch.current = next.state;
      if (next.notify) toast(ANSWERED_ELSEWHERE, "warn");
    }
  };
  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: "승인 카드", href: "#/approvals" }]}
        title={a.title}
        meta={
          <>
            {a.kind === "deploy" && a.status === "applied" && a.answer === "approve" && <CardState a={a} />}
            <Tone tone="muted">{kindLabel(a.kind, a.payload, APPROVAL_KIND)}</Tone>
            {project && (
              <a href={`#/projects/${enc(project.id)}`} title={project.name} className="inline-flex min-h-6 min-w-6 max-w-full items-center hover:text-foreground hover:underline">
                <span className="min-w-0 truncate" title={project.name}>{project.name}</span>
              </a>
            )}
          </>
        }
      />
      {a.kind === "deploy" && a.status === "applied" && a.answer === "approve" ? <DeployApproval a={a} initial={deployment} allowRequest={!deciding && !decisionState?.completed.includes("execute")} /> :
        <StatusStrip tone={state.tone} label={state.text} state={appliedBadge === null ? a.status : undefined} icon={state.sym} action={isOpen && a.canAnswer === true ? <Button size="sm" variant="outline" className="lg:hidden" onClick={() => focusSection("answer-card")}>답하기</Button> : undefined} code={endedView?.code}>
          {a.status === "open" ? "답을 기다려요." : a.status === "answered" ? `'${chosenLabel(a)}'${josa(chosenLabel(a), '을', '를')} 접수했어요. 적용해야 효력이 생겨요.` : a.status === "applied" ? (appliedLineText(a, ran === null) || "접수한 답을 적용했어요.") : "이 카드는 끝났어요. " + (endedView?.text ?? "")}
        </StatusStrip>}
      {endedView?.next && <a href={endedView.next.href} className="inline-block text-sm text-primary underline">{endedView.next.text}</a>}
      {a.status === "applied" && <NextUp />}
      {a.status !== "applied" && deployment?.approvalId === a.id && <DeploymentStatus d={deployment} reload={refresh} />}
      <div className="grid min-w-0 items-start gap-7 min-[960px]:grid-cols-[minmax(0,1fr)_340px]">
        <section className="order-2 min-w-0 space-y-4 min-[960px]:order-1" aria-label="결정">
          {a.kind === "observe-action" && <ObserveRun a={a} exec={exec.data?.execution} failed={exec.error !== null} refresh={refresh} deciding={deciding || decisionState?.completed.includes("execute") === true} why={viewer ? "보기만 할 수 있어요." : a.canApply !== true ? "이 명령을 실행할 권한이 없어요." : dir.attention?.summary?.estop ? "모두 멈춤 중이에요. 풀린 뒤 다시 눌러 주세요." : a.expiresAt && Date.parse(a.expiresAt) <= Date.now() ? "카드 기한이 지났어요. 새 카드를 받아 주세요." : null} />}
          <h2 className="text-base font-semibold">무엇을 정하나요</h2>
          {a.status === "applied" && <p className="mt-5 text-xs text-pretty text-muted-foreground">{APPLIED_BODY_NOTE}</p>}
          <CardBody a={a} />
          {/* 명령 틀 고정 카드 — 적용 뒤 '시험 읽기'를 누를 곳으로 가는 길(ORB-315 H-26). */}
          {a.kind === "observe-template" && typeof a.payload?.sourceId === "string" && (
            <p className="mt-3 text-sm">
              <a href={`#/observe?source=${enc(a.payload.sourceId)}`} data-testid="template-page-link" className="font-medium text-primary underline">
                명령 템플릿 화면으로 - 시험 읽기·켜기
              </a>
            </p>
          )}
          {/* 기한은 아직 답·적용을 기다리는 카드에만 — 끝난 카드에 'N분 뒤'가 남아 시간이 있는 것처럼 읽히지 않게(ORB-289 G-34·S54). */}
          {(a.status === "open" || a.status === "answered") && a.expiresAt && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="size-3.5" aria-hidden="true" /> 기한: <When iso={a.expiresAt} />
            </p>
          )}
          {(a.kind === "brain-permission" || a.kind === "skill-activate") && <EvidenceRuns a={a} />}

        </section>
        <aside className="order-1 min-w-0 space-y-7 min-[960px]:order-2">
          <ApprovalDecision key={a.id} card={a} estop={dir.attention?.summary?.estop} refresh={refresh}
            onReceipt={trackReceipt} onStateChange={state => setDecision({ id, state })} onDeployment={setDeployment} />
        <Section title="기록">
          <KV
            className="[&_dd]:break-keep [&_dd]:[overflow-wrap:anywhere]"
            rows={[
              ["만든 이", <span className="flex flex-wrap items-center gap-2"><Actor actor={a.createdBy} /> <When iso={a.createdAt} className="text-xs" /></span>],
              [a.kind === "deploy" ? "배포 번호" : "결정 대상", <SubjectLine a={a} />],
              // '카드'는 주소·목록과 같은 이 판의 id, 판이 바뀌어도 같은 카드 지문(감사 cardId)은 따로(ORB-326 4)
              a.answer !== null ? ["답한 이", a.answeredByName ?? "확인 못 함"] : null,
              a.answer !== null ? ["답한 신원", a.identityVerified === true ? "확인함" : "확인 못 함"] : null,
              a.answer !== null ? ["접수 경로", channelLabel(a.channel) ?? <span className="flex flex-wrap items-center gap-2">확인 못 함<CodeHint code={a.channel} /></span>] : null,
              a.answeredAt || a.appliedAt ? ["답의 시각", <DecisionTimes received={a.answeredAt} applied={a.appliedAt} />] : null,
            ]}
          />
          {/* 결정에는 쓰지 않는 문의·감사용 값은 접어 둔다 - 지우지 않는다(r1 J4-1: 풀이 없는 번호·지문). 답은 서버가 본문 지문에 그대로 묶는다 */}
          <details className="mt-3 text-sm">
            <summary className="min-h-6 cursor-pointer text-muted-foreground">문의할 때 쓰는 번호</summary>
            <KV
              rows={[
              ["카드 번호", <span title={a.id}><IdChip id={a.id} /></span>],
              ["같은 요청의 공통 번호", <span title={a.cardId}><IdChip id={a.cardId} /></span>],
              ["본 카드 내용의 확인값", <span title={a.viewHash}><IdChip id={a.viewHash} max="12ch" /></span>],
              ["버전", <span className="tnum">v{a.version}</span>],
              ]}
            />
          </details>
        </Section>
        </aside>
      </div>
    </div>
  );
}
import { DeployApproval, DeployResultBadge, DeploymentStatus } from "@/components/deploy";
import { josa } from "@/lib/plain";

function cardTimes(kind: string, text: string): string {
  if (kind === "skill-activate") {
    const preview = text.indexOf("── SKILL.md 미리보기 ──");
    if (preview !== -1) return localizeTimes(text.slice(0, preview)) + text.slice(preview);
  }
  // 위임 카드의 출처 뒤 자유 입력은 빈 줄 다음의 서버 안내와 구분한다.
  if (kind === "delegate-start" && text.startsWith("출처: ")) {
    const end = text.indexOf("\n\n");
    if (end !== -1) return text.slice(0, end) + localizeTimes(text.slice(end));
  }
  return localizeTimes(text);
}

/**
 * 표시 전용: 원문·payload·viewHash에는 쓰지 않는다. 알려진 값은 표로 꺼내고 나머지 본문은 Markdown으로 그린다.
 * 모니터링 행동의 자유 입력 이유는 기호와 줄바꿈을 그대로 보여 준다.
 */
function CardBody({ a }: { a: Approval }) {
  const view = approvalBodyView(a.kind, a.body, a.payload);
  const literal = a.kind === "observe-action" ? view.rest : null;
  const skill = a.kind === "skill-activate";
  const tech = (row: [string, string]) => skill && row[0] === "제안 해시";
  const previewAt = skill ? view.rest.indexOf("── SKILL.md 미리보기 ──") : -1;
  const summary = previewAt < 0 ? view.rest : view.rest.slice(0, previewAt).trimEnd();
  const hashText = (value: string) => bodyHashParts(value).map((part, i) => part.id
    ? <span key={i} title={part.text}><IdChip id={part.text} max="12ch" /></span>
    : <Fragment key={i}>{part.text}</Fragment>);
  const rows = (items: [string, string][]) => items.length > 0 && <KV rows={items.map(([key, value]) => [key, <span className="whitespace-pre-wrap break-words">{hashText(value)}</span>])} />;
  const technicalRows = rows(view.rows.filter(tech));
  const files = view.files && <div className="max-w-full space-y-2 overflow-x-auto">
    <p className="text-xs text-muted-foreground">확인값으로 파일 내용이 같은지 비교해요. SHA-256의 앞 12자만 보여요.</p>
    <table className="w-full text-left text-xs">
      <caption className="sr-only">파일 목록</caption>
      <thead><tr><th scope="col" className="min-w-24">경로</th><th scope="col" className="pr-2">크기</th><th scope="col" className="whitespace-nowrap pr-2">파일 내용 확인값</th><th scope="col" className="whitespace-nowrap">종류</th></tr></thead>
      <tbody>{view.files.map(([path, size, hash, role], i) =>
        <tr key={i} className="border-t border-border align-top [&>td]:py-1 [&>td]:pr-2">
          <td className="whitespace-pre-wrap break-words">{path}</td><td>{size}</td><td className="whitespace-nowrap font-mono">{hash}</td><td>{role}</td>
        </tr>)}</tbody>
    </table></div>;
  return <div className="max-w-[72ch] space-y-4 text-sm">
    {rows(view.rows.filter(row => !tech(row)))}
    {literal === null ? <Markdown text={cardTimes(a.kind, summary)} /> : <Prose text={literal} />}
    {(technicalRows || files || previewAt >= 0) && <details className="min-w-0 space-y-3 rounded-lg border p-3">
      <summary className="min-h-6 cursor-pointer text-sm font-medium">자세히</summary>
      {technicalRows}
      {files}
      {previewAt >= 0 && <Markdown text={view.rest.slice(previewAt)} />}
    </details>}
  </div>;
}

/**
 * 서버 행동 카드의 실행(ORB-250) — 실행 기록이 있으면 상태 표지·결과·실행 기록 링크를 보이고 단추 대신 "이미 한 번 실행했어요".
 * 기록을 아직 못 읽었으면 단추를 켜지 않는다(이미 실행한 카드를 다시 누르게 하지 않게).
 */
function ObserveRun({ a, exec, failed, refresh, deciding, why }: { a: Approval; exec: ObserveExecution | null | undefined; failed: boolean; refresh: () => void; deciding: boolean; why: string | null }) {
  const { reason: budgetReason, retry } = useObserveExecutionBlock(a, exec === null && a.status === "applied" && a.answer === "approve" && !deciding && why === null);
  const blocked = why ?? budgetReason;
  if (exec === undefined) return failed ? <Notice tone="warn">실행 기록을 읽지 못했어요 - 새로 고쳐 주세요</Notice> : null;
  if (exec === null) {
    if (a.status !== "applied" || a.answer !== "approve" || deciding) return null;
    return (
      <><ActionButton variant="outline" className="mt-4" disabled={blocked !== null} disabledReason={blocked}
        freeze={() => seenOf(a.cardId, a.viewHash, a.version)} changed={seen => changedSince(seen, exec === null && blocked === null ? seenOf(a.cardId, a.viewHash, a.version) : null)}
        confirmTitle="지금 서버에서 한 번 실행할까요?" confirm="서버 명령 실행은 되돌릴 수 없어요." confirmLabel="한 번 실행" danger
        onAct={() => post<{ status: string; result: string }>(`/api/observe/actions/${enc(a.id)}/execute`)} ok={actionRunToast} after={refresh}>
        지금 한 번 실행
      </ActionButton>{retry && <Button type="button" variant="link" size="sm" onClick={retry}>예산 다시 읽기</Button>}</>
    );
  }
  return (
    <div className="mt-4 space-y-2 rounded-lg border px-4 py-3 text-sm" aria-label="실행 결과">
      <p className="flex flex-wrap items-center gap-2">
        <StateBadge k={exec.status} table={ACTION_RUN} />
        <span className="text-xs text-muted-foreground">이미 한 번 실행했어요 - 같은 카드로 다시 실행하지 않아요</span>
      </p>
      {exec.result && (actionResultIsSentence(exec.result) ? <p className="whitespace-pre-wrap break-words">{actionResultBody(exec.status, exec.result)}</p> : <pre className="whitespace-pre-wrap break-words text-xs">{exec.result}</pre>)}
      {exec.runId !== null && RUN_ID_RE.test(exec.runId) && (
        <a href={`#/runs?run=${enc(exec.runId)}`} className="text-xs text-primary hover:underline">
          실행 기록 보기
        </a>
      )}
    </div>
  );
}

/** 서버가 승인 요청에 실은 실행 번호만 보여요(ORB-200). */
function EvidenceRuns({ a }: { a: Approval }) {
  const p = a.payload ?? {};
  const ids = (a.kind === "brain-permission" ? [p.evidenceRunId] : Array.isArray(p.evidenceRunIds) ? p.evidenceRunIds : [])
    .filter((x): x is string => typeof x === "string" && RUN_ID_RE.test(x))
    .slice(0, 10);
  if (ids.length === 0) return null;
  return (
    <div className="mt-4 rounded-lg border px-4 py-3 text-sm" aria-label="근거가 된 실행">
      <p className="font-medium">근거가 된 실행 {ids.length}개</p>
      <ul className="mt-2 space-y-1.5">
        {ids.map((id) => (
          <li key={id} className="flex min-w-0 flex-wrap items-center gap-2">
            <IdChip id={id} max="16rem" />
            <a href={`#/runs?run=${enc(id)}`} className="text-xs text-primary hover:underline">실행 목록에서 보기</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
