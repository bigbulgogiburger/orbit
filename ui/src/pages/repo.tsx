// 저장소 변경 화면 — 결정 카드(계약 v0)를 결정 렌즈 순서로: 다음 행동 → 왜 지금 → 추천 → 확인된 범위 → 빈틈 → 효력.
// 답은 "접수"일 뿐이고 "적용"해야 효력이 생긴다. 화면을 그린 뒤 변경이 바뀌면 서버가 본 화면 해시로 거절한다.
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bot, ChevronDown, CircleCheck, FlaskConical, GitCommitHorizontal, ScanEye, ShieldAlert, Sparkles } from "lucide-react";
import { cn } from "cn";
import { ActionButton, CodeHint, EmptyState, ErrorState, IdChip, Labeled, LongText, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why, toastTone } from "@/components/common";
import { Mascot } from "@/components/mascot";
import { NoPolicyHelp } from "@/components/check-help";
import { ApplyRow, CardRecommend, answerOptions } from "@/components/card-answers";
import { MergeGatePanel } from "@/components/merge-gate";
import { isEffective } from "@/lib/decision";
import { Button } from "@/components/ui/button";
import { type Provenance, ProvenancePanel, externalConfirmText, externalOf } from "@/components/provenance";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { enc, post } from "@/lib/api";
import { FIX_LABEL, checkFailText, gapText, gapView, headerPrimary, isNoPolicy } from "@/lib/check-help";
import { ANSWERED_ELSEWHERE, type AnswerMark, NO_DECISION_TEXT, type RepoRange, aiReviewTitle, answeredElsewhere, decideWhy, noDecisionOf, priorAnswerNote, gitApplyToast, changedSince, chosenLabel, receiptToast, cardStatusOf, cardStatusText, gitAnswerBody, gitApplyBody, gitApplyTargetOf, gitApplyText, needIssue, optionsVisible, recommendVisible, otherBadgeKey, rangeUrl, repoRangeOf, seenOf, versionBadgeKey, versionLine } from "@/lib/decision";
import { type MergeGate, mergedCardState, nothingToMerge } from "@/lib/merge-gate";
import { focusSection } from "@/lib/focus-section";
import { short } from "@/lib/format";
import { ANSWER, STATE } from "@/lib/labels";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import type { CardOption, CardState, ProjectDetail } from "@/lib/types";
import { ro, josa } from "@/lib/plain";

const CONFIRM: Record<string, string> = {
  approve: "승인으로 접수해요. 적용할 때 변경이 그대로인지 다시 확인해요. 머지 허용은 머지 게이트가 따로 판정해요.",
  reject: "거절로 접수해요. 접수만으로는 효력이 없고, 적용해야 머지 게이트가 이 tree 를 거절로 막아요.",
  hold: "보류로 접수해요. 승인도 거절도 아니라 효력이 없고, 이 카드 버전에는 더 답할 수 없어요.",
};

function Findings({ findings }: { findings: { id: string; required: boolean; text: string }[] }) {
  const [open, setOpen] = useState(false);
  if (findings.length === 0) return null;
  return (
    <div className="mt-3 rounded-2xl bg-muted/50">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm font-medium">
        <ScanEye className="size-4 text-muted-foreground" aria-hidden="true" />
        AI 지적 {findings.length}개 보기
        <ChevronDown className={cn("ml-auto size-4 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open && (
        <ul className="space-y-2 px-4 pb-4">
          {findings.map((f) => (
            <li key={f.id} className="flex gap-2 text-sm">
              {f.required ? <Tone tone="bad">필수</Tone> : <Tone tone="muted">제안</Tone>}
              <LongText text={f.text} className="pt-0.5 text-pretty" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// initialTarget: 주소의 ?target= — 배포 거절의 「병합 화면에서 원격으로 push」가 main 이 아닌 가지의 병합 범위를 그 가지로 연다(ORB-318 Z-09, Codex r1)
export function RepoPage({ id, root, range, rangeProblem = null, initialTarget = "" }: { id: string; root: string; range: RepoRange; rangeProblem?: string | null; initialTarget?: string }) {
  const dir = useDir();
  const base = `/api/projects/${enc(id)}/repos/${enc(root)}`;
  const page = `#/projects/${enc(id)}/repos/${enc(root)}`;
  const proj = useApi<ProjectDetail>(`/api/projects/${enc(id)}`);
  const [target, setTarget] = useState(initialTarget);
  // 「검사 실행」이 정책 없음(NO_POLICY)으로 거절되면 원문 대신 어디에 무엇을 두는지 안내를 띄운다(ORB-253).
  const [noPolicy, setNoPolicy] = useState(false);
  const card = useApi<CardState>(rangeUrl(`${base}/card`, range));
  const gate = useApi<MergeGate>(card.data?.available && card.data.view ? rangeUrl(target === "" ? `${base}/merge-gate` : `${base}/merge-gate?target=${enc(target)}`, range) : null);
  const prov = useApi<Provenance>(rangeUrl(`${base}/provenance`, range));
  const err = proj.error ?? card.error;
  const session = useStore(sessionStore);
  // 검사·AI 리뷰·카드 받기·답·적용은 이 프로젝트의 결정 권한(서버 asApprover)이 있는 사람만 — 꺼짐 + 이유 한 줄(ORB-244).
  const why = decideWhy(session?.person ?? null, proj.data?.members);
  // 다른 곳(다른 탭·터미널)에서 먼저 답하면 열려 있던 답·확인창이 말없이 사라진다 — 알림 한 줄(ORB-252 E-10). 내가 보낸 답은 알리지 않는다.
  const sentByMe = useRef(false);
  const lastMark = useRef<AnswerMark | null>(null);
  const cd = card.data;
  const nowLatest = cd?.versions?.find((x) => x.version === cd.latest);
  // 답하지 않은 카드의 검사·리뷰 근거가 바뀐 경우만 자동 발급한다. 접수·적용된 답이나 모르는 최신성은 건드리지 않는다.
  const renewalKey = why === null && err === null && rangeProblem === null && cd?.available && cd.view && cd.cardId && cd.viewHash && nowLatest?.issuedViewHash &&
    noDecisionOf(cd.view, mergedCardState(gate.data, cd.view, gate.error !== null) !== null) === null && cardStatusOf(nowLatest, cd.viewHash).kind === "view-changed"
    ? JSON.stringify([base, range.head, range.base, cd.cardId, cd.latest, cd.viewHash]) : null;
  const renewalAttempt = useRef<string | null>(null);
  const [renewal, setRenewal] = useState<{ key: string; pending: boolean; failed: boolean } | null>(null);
  useEffect(() => {
    if (renewalKey === null || renewalAttempt.current === renewalKey) return;
    renewalAttempt.current = renewalKey;
    setRenewal({ key: renewalKey, pending: true, failed: false });
    // 같은 근거의 새 카드가 다른 탭에서 이미 나왔으면 그 버전과 사람의 답을 유지한다.
    void post(`${base}/card/issue`, { renew: false, ...range }).then(
      () => { setRenewal((current) => current?.key === renewalKey ? { key: renewalKey, pending: false, failed: false } : current); card.reload(); bumpChange(); },
      () => { setRenewal((current) => current?.key === renewalKey ? { key: renewalKey, pending: false, failed: true } : current); },
    );
  }, [renewalKey, base, range.head, range.base, card.reload]);
  const renewing = renewal?.key === renewalKey && renewal.pending;
  const nowMark: AnswerMark = { cardId: cd?.cardId ?? null, version: nowLatest?.version ?? null, answered: nowLatest !== undefined && nowLatest.answer !== null };
  useEffect(() => {
    if (answeredElsewhere(lastMark.current, nowMark, sentByMe.current)) toast(ANSWERED_ELSEWHERE, "warn");
    if (nowMark.answered) sentByMe.current = false;
    lastMark.current = nowMark;
  }, [nowMark.cardId, nowMark.version, nowMark.answered]);
  const refresh = () => {
    card.reload();
    proj.reload();
    prov.reload();
    bumpChange();
  };
  if (err)
    return (
      <ErrorState
        error={err}
        onRetry={() => {
          proj.reload();
          card.reload();
        }}
      />
    );
  if (!proj.data || !card.data) return <PageSkeleton />;
  const c = card.data;
  const project = proj.data.project;
  const repo = project.repos.find((r) => r.rootCommit === root);
  const lead = dir.leadOf(project.id);
  // 이 범위가 받은 바깥 변경(PR·MR)의 코드면 검사 확인 창이 그 사실을 따로 묻고, 확인했을 때만 trustExternal(확인 창에 보인 그 head 커밋)을 보낸다 —
  // 서버는 검사할 커밋이 그 커밋일 때만 돌린다(그사이 가지가 움직이면 다시 묻는다).
  const external = externalOf(prov.data);

  const rangeNotice = rangeProblem && (
    <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
      {rangeProblem}
    </Notice>
  );
  // 「검사 실행」·「AI 리뷰」 — 머리 단추와 게이트 보류 이유 줄의 '푸는 길' 이 같은 단추를 쓴다(ORB-253).
  // primary: 머리에서 다음 할 일이면 채운 단추로(ORB-290 C-15) — 게이트 이유 줄의 작은 단추는 늘 테두리.
  const checkButton = (small = false, primary = false) => (
    <ActionButton
      variant={primary ? "default" : "outline"}
      size={small ? "sm" : undefined}
      className="rounded-full"
      freeze={() => (external === null ? null : (prov.data?.head ?? null))}
      onAct={(trust: string | null) => post<{ outcome: string; status?: string; receiptId?: string; message?: string; code?: string }>(`${base}/check`, { ...range, ...(trust === null ? {} : { trustExternal: trust }) })}
      ok={(r) => (r.outcome === "receipt" ? { text: `검사 끝 - ${STATE[r.status ?? ""]?.text ?? r.status} (검사 기록 ${r.receiptId})`, tone: toastTone(STATE[r.status ?? ""]?.tone) } : { text: checkFailText(r.message), tone: "warn" })}
      after={(r) => {
        setNoPolicy(r.outcome !== "receipt" && isNoPolicy(r.code, r.message));
        refresh();
      }}
      disabled={why !== null}
      title={why ?? "확정한 tree 를 임시 worktree 에서 내 PC 권한으로 검사해요"}
      confirmTitle={external === null ? "검사를 실행할까요?" : "바깥 변경 코드를 이 PC 에서 돌릴까요?"}
      confirm={external === null ? "이 저장소의 검사 명령(정책)을 내 PC 권한으로 실행해요. 계속할까요?" : externalConfirmText(external, prov.data?.head)}
      confirmLabel={external === null ? "검사 실행" : "믿고 검사 실행"}
      danger={external !== null}
    >
      <FlaskConical /> {FIX_LABEL.check}
    </ActionButton>
  );
  const reviewButton = (small = false, primary = false) => (
    <ActionButton
      variant={primary ? "default" : "outline"}
      size={small ? "sm" : undefined}
      className="rounded-full"
      onAct={() => post<{ outcome: string; state?: string; message?: string }>(`${base}/review`, { ...range })}
      ok={(r) => (r.outcome === "review" ? { text: `AI 리뷰 끝 - ${STATE[r.state ?? ""]?.text ?? r.state}`, tone: toastTone(STATE[r.state ?? ""]?.tone) } : { text: `리뷰 못 함: ${r.message}`, tone: "warn" })}
      after={refresh}
      disabled={why !== null}
      title={why ?? aiReviewTitle(c.view?.ai.state)}
    >
      <Sparkles /> {FIX_LABEL.review}
    </ActionButton>
  );

  // 게이트 보류 이유를 푸는 길(ORB-253) — 검사·리뷰는 같은 단추, 카드·지적은 그 칸으로 옮겨 간다.
  const jump = (target: string, label: string) => (
    <button type="button" className="text-xs font-medium text-primary underline-offset-2 hover:underline" onClick={() => document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
      {label}
    </button>
  );
  const gateFixes = {
    check: checkButton(true),
    review: reviewButton(true),
    card: jump("decision-card", FIX_LABEL.card),
    findings: jump("open-findings", FIX_LABEL.findings),
  };

  // 이미 합친 변경·빈 변경이면 머리에 「검사 실행」·「AI 리뷰」를 두지 않는다 — 결정할 것이 없다(ORB-318 S109). 게이트 칸이 '합칠 것이 없어요'를 말한다.
  const nothingHere = c.view ? noDecisionOf(c.view, mergedCardState(gate.data, c.view, gate.error !== null) !== null) !== null || nothingToMerge(gate.data) : false;
  const main = headerPrimary(c.view?.checks.state, c.view?.ai.state);
  const header = (
      <PageHeader
      crumbs={[
        { label: "프로젝트", href: "#/projects" },
        { label: project.name, href: `#/projects/${enc(project.id)}` },
      ]}
      title={repo?.name ?? "저장소"}
      meta={
        <span className="max-w-full truncate font-mono text-xs" title={repo?.path}>
          {repo?.path ?? ""}
        </span>
      }
      actions={
        <>
          {!nothingHere && checkButton(false, main === "check")}
          {!nothingHere && reviewButton(false, main === "review")}
          <Why why={why} className="basis-full sm:text-right" />
        </>
      }
    />
  );

  if (!c.available || !c.view) {
    return (
      <div className="space-y-6">
        {header}
        {rangeNotice}
        {noPolicy && !isNoPolicy(c.code, c.reason) && <NoPolicyHelp />}
        <section className="surface flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Mascot seed="repo-err" mood="error" size={68} />
          <h2 className="text-base font-semibold">변경을 읽지 못했어요</h2>
          {!isNoPolicy(c.code, c.reason) && <p className="max-w-lg text-sm text-pretty text-muted-foreground">{c.reason ?? ""}</p>}
          {isNoPolicy(c.code, c.reason) ? <NoPolicyHelp /> : c.code && <Tone tone="muted">사유 코드: {c.code}</Tone>}
          {range.head !== undefined && (
            <a href={page} className="text-sm font-medium text-primary underline-offset-2 hover:underline">
              지금 변경(기본 범위) 보기
            </a>
          )}
        </section>
        <ProvenancePanel p={prov.data} />
      </div>
    );
  }

  const v = c.view;
  const merged = mergedCardState(gate.data, v, gate.error !== null);
  // 이미 합친 변경·빈 변경은 결정할 것이 없다 — 카드 받기·답·적용·추천·빈틈을 보이지 않는다(ORB-252).
  const noDecision = noDecisionOf(v, merged !== null);
  const versions = c.versions ?? [];
  const latest = versions.find((x) => x.version === c.latest);
  const st = cardStatusOf(latest, c.viewHash);
  const stText = cardStatusText(st);
  const canAnswer = st.kind === "open" && noDecision === null;
  const issueButton = (
    <ActionButton
      className="rounded-full px-5"
      disabled={why !== null || renewing}
      title={why ?? undefined}
      onAct={() => post<{ kind: string; version: number }>(`${base}/card/issue`, { renew: latest !== undefined, ...range })}
      ok={(r) => `카드 v${r.version} ${r.kind === "same" ? "(같은 근거 - 그대로)" : "발급"}`}
      after={refresh}
    >
      {latest === undefined ? "결정 카드 받기" : "새 카드 받기"}
    </ActionButton>
  );
  const prior = st.kind === "none" ? priorAnswerNote(c.others, v.base) : null;
  const status = noDecision !== null ? (
    <Notice tone="info" icon={<CircleCheck className="size-4" />}>
      <b>{NO_DECISION_TEXT[noDecision].title}</b> - {NO_DECISION_TEXT[noDecision].detail}
    </Notice>
  ) : (
    <Notice
      tone={stText.tone}
      icon={st.kind === "none" ? undefined : st.kind === "effective" ? <CircleCheck className="size-4" /> : <span aria-hidden="true">{st.kind === "answered" ? "▲" : st.kind === "open" ? "◆" : st.kind === "recorded" ? "✓" : "↻"}</span>}
    >
      <b>{stText.title}</b> - {stText.detail}
      {prior && <span className="mt-1 block text-xs">{prior}</span>}
    </Notice>
  );

  const applyTarget = noDecision !== null ? null : gitApplyTargetOf(c.cardId, latest);
  // 확인창을 여는 순간의 카드(화면 해시·버전)를 얼려 그것으로만 보낸다. 열린 사이 바뀌면 막는다.
  const seenNow = () => (canAnswer ? seenOf(c.cardId, c.viewHash, c.latest) : null);

  const answerButton = (o: CardOption) => (
    <ActionButton
      variant={o.answer === "approve" ? "default" : o.answer === "reject" ? "destructive" : "outline"}
      className="w-full rounded-full"
      disabled={!canAnswer || why !== null}
      title={why ?? undefined}
      freeze={seenNow}
      changed={(f) => changedSince(f, seenNow())}
      onAct={(f) => {
        if (f === null) return Promise.reject(new Error("카드를 읽지 못했어요 - 새로 고쳐 주세요"));
        sentByMe.current = true;
        return post(`${base}/card/answer`, { ...gitAnswerBody(o.answer, f), ...range }).catch((e: unknown) => {
          sentByMe.current = false;
          throw e;
        });
      }}
      confirmTitle={`'${o.label}'${ro(o.label)} 접수할까요?`}
      confirm={CONFIRM[o.answer] ?? `'${o.label}'${ro(o.label)} 접수해요. 적용해야 효력이 생겨요.`}
      confirmLabel={`${o.label}${ro(o.label)} 접수`}
      danger={o.answer === "reject"}
      ok={() => receiptToast(o.label)}
      after={refresh}
    >
      {o.label}
    </ActionButton>
  );

  return (
    <div className="space-y-6">
      {header}
      {rangeNotice}
      {noPolicy && <NoPolicyHelp />}
      <DeployPanel projectId={id} root={root} />
      <section id="decision-card" className="surface relative overflow-hidden" aria-label="결정 카드">
        <div aria-hidden="true" className="bg-brand absolute inset-x-0 top-0 h-1" />
        <div className="space-y-5 p-5 sm:p-7">
          {((noDecision === null && needIssue(st) && st.kind !== "view-changed") || applyTarget !== null) && (
            <ApplyRow>
              {noDecision === null && needIssue(st) && st.kind !== "view-changed" && issueButton}
              {applyTarget !== null && (
                <ActionButton
                  className="rounded-full px-6"
                  disabled={why !== null}
                  title={why ?? undefined}
                  freeze={() => gitApplyTargetOf(c.cardId, latest)}
                  changed={(f) => changedSince(f, gitApplyTargetOf(c.cardId, latest))}
                  onAct={(f) => (f === null ? Promise.reject(new Error("카드를 읽지 못했어요 - 새로 고쳐 주세요")) : post<{ already: boolean }>(`${base}/card/apply`, { ...gitApplyBody(f), ...range }))}
                  confirmTitle="이 답을 적용할까요?"
                  confirm={gitApplyText(applyTarget)}
                  confirmLabel="적용"
                  danger={applyTarget.answer === "reject"}
                  ok={(r) => gitApplyToast(applyTarget, chosenLabel({ options: v.options, answer: applyTarget.answer }), r.already)}
                  after={refresh}
                >
                  적용
                </ActionButton>
              )}
              <Why why={why} />
            </ApplyRow>
          )}

          <div className="flex items-start gap-3">
            {lead ? <Mascot look={lead.look} seed={lead.id} mood={dir.moodOf(lead)} size={44} /> : <Mascot seed="orbit" system size={44} />}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground">{merged ? "merge 결과" : noDecision === "empty" ? "바뀐 것 없음" : `왜 지금 · ${lead ? `${lead.name}${josa(lead.name, "이", "가")} 물어요` : "Orbit 이 물어요"}`}</p>
              <p className="mt-1 text-lg leading-snug font-bold text-pretty sm:text-xl">{merged ? "merge 됨" : noDecision === "empty" ? "결정할 변경이 없어요" : v.question}</p>
              {merged && <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><IdChip id={merged.newOid} max="7rem" /><When iso={merged.at} /> 이미 합친 변경이라 더 정할 것이 없어요. 아래 확인된 범위는 합칠 때의 기록이에요.</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-muted-foreground">
            <GitCommitHorizontal className="size-4" aria-hidden="true" />
            <Labeled label="base"><IdChip id={v.base} max="7rem" /></Labeled>
            <ArrowRight className="size-3.5" aria-hidden="true" />
            <Labeled label="head"><IdChip id={v.head} max="7rem" /></Labeled>
            <Labeled label="tree" className="ml-1"><IdChip id={v.tree} max="7rem" /></Labeled>
            <span className="mx-1 hidden h-3 w-px bg-border sm:inline-block" aria-hidden="true" />
            <Labeled label={v.policy.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 정책"}><IdChip id={v.policy.fingerprint} max="7rem" /></Labeled>
          </div>

          {range.head !== undefined && (
            <Notice tone="info" icon={<GitCommitHorizontal className="size-4" />}>
              <b>정해 둔 범위의 카드예요</b> - 주소에 적힌 커밋 범위(base → head)예요. 하트비트가 본 새 커밋이나 트래커의 바깥 변경(PR·MR)에서 열면 이렇게 와요. 검사·답·적용·머지 판정도 이 범위로만 가요.{" "}
              <a href={page} className="font-medium underline underline-offset-2">
                지금 변경(기본 범위) 보기
              </a>
            </Notice>
          )}

          {status}

          {noDecision === null && recommendVisible(st) && <CardRecommend answer={v.recommend.answer} label={ANSWER[v.recommend.answer] ?? v.recommend.answer} reason={v.recommend.reason} />}

          <div>
            <h3 className="mb-2 text-sm font-semibold">확인된 범위</h3>
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-2xl p-4 ring-1 ring-border">
                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <FlaskConical className="size-3.5" aria-hidden="true" /> 검사
                </div>
                <StateBadge k={v.checks.state} />
                {v.checks.counts && <p className="tnum mt-2 text-sm">{v.checks.counts}</p>}
                {v.checks.reasons.length > 0 && <p className="mt-1 text-xs text-pretty text-muted-foreground">{v.checks.reasons.join(", ")}</p>}
              </div>
              <div className="rounded-2xl p-4 ring-1 ring-border">
                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <Bot className="size-3.5" aria-hidden="true" /> AI 리뷰
                </div>
                <StateBadge k={v.ai.state} />
                {v.ai.total > 0 && (
                  <p className="tnum mt-2 text-sm">
                    지적 {v.ai.total}개 (필수 {v.ai.requiredOpen}개 열림)
                  </p>
                )}
                {v.ai.reason && <p className="mt-1 text-xs text-pretty text-muted-foreground">{gapText(v.ai.reason)}</p>}
              </div>
              <div className="rounded-2xl p-4 ring-1 ring-border">
                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <ScanEye className="size-3.5" aria-hidden="true" /> 범위
                </div>
                {v.checkedScope.length === 0 ? (
                  <span className="text-sm text-muted-foreground">없음</span>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {v.checkedScope.map((s) => (
                      <Tone key={s} tone="ok">
                        ✓ {s}
                      </Tone>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <Findings findings={v.ai.findings} />
            {(v.humans ?? []).length > 0 && (
              <ul className="mt-3 space-y-1" aria-label="사람 검토 기록">
                {(v.humans ?? []).map((h) => (
                  <li key={`${h.reviewer}-${h.at}`} className="flex flex-wrap items-center gap-2 text-sm">
                    <Tone tone={h.verdict === "reject" ? "bad" : "ok"}>사람 검토 {h.verdict === "reject" ? "거절" : "검토함"}</Tone>
                    <span className="min-w-0 truncate" title={h.reviewer}>{h.reviewer}</span>
                    {!h.identityVerified && <Tone tone="muted">신원 확인 안 됨</Tone>}
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={h.checkedScope}>{h.checkedScope}</span>
                    <When iso={h.at} className="text-xs" />
                  </li>
                ))}
              </ul>
            )}
          </div>

          {noDecision === null && <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <ShieldAlert className="size-4 text-warn" aria-hidden="true" /> 미확인 항목
            </h3>
            {v.gaps.length === 0 ? (
              <p className="text-sm text-muted-foreground">알려진 미확인 항목 없음</p>
            ) : (
              <ul className="space-y-1.5">
                {v.gaps.map((g) => (
                  <li key={g} className="flex gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm text-pretty">
                    <span aria-hidden="true" className="text-warn">
                      ◇
                    </span>
                    <span className="min-w-0 flex-1 break-words">{gapText(g)}</span>
                    <CodeHint code={gapView(g).code} className="hidden sm:inline" />
                  </li>
                ))}
              </ul>
            )}
          </div>}

          <div>
            <h3 className="mb-1 text-sm font-semibold">효력</h3>
            <p className="text-sm text-pretty text-muted-foreground">
              tree <span className="font-mono">{short(v.tree, 12)}</span> · 이 정책까지만. 변경 내용(tree)이나 정책이 바뀌면 이 카드의 답은 적용되지 않아요 - 내용이 같은 커밋(빈 커밋·메시지만 고침)은 그대로 이어져요.
            </p>
            <p className="mt-1 text-xs text-pretty text-muted-foreground">
              판정은 저장소의 실제 git 객체 기준이에요(replace 바꿔치기는 따르지 않아요). Orbit 밖에서 직접 merge 한 결과까지는 보장하지 않아요.
            </p>
          </div>

          {why !== null && noDecision === null && optionsVisible(latest) && <Why why={why} />}
          {noDecision === null && optionsVisible(latest) && answerOptions(v.options, v.recommend.answer, answerButton)}
          {noDecision === null && st.kind === "view-changed" && (
            <div className="flex flex-wrap items-center justify-end gap-2" data-testid="card-answer-recovery">
              <Why why={renewing ? "근거가 바뀌어 새 카드를 자동으로 받고 있어요" : renewal?.key === renewalKey && renewal.failed ? "새 카드를 자동으로 받지 못했어요 - 새 카드로 다시 답해 주세요" : "검사·리뷰 근거가 바뀌어 승인할 수 없어요 - 새 카드로 다시 답해 주세요"} />
              {issueButton}
            </div>
          )}
        </div>
      </section>

      <ProvenancePanel p={prov.data} />

      {isEffective(latest)&&latest?.answer==="approve"&&!merged&&<p role="status" className="text-sm">다음: merge 게이트를 확인하고 merge 해 주세요. <Button type="button" variant="link" size="sm" onClick={()=>focusSection("merge-gate")}>merge 칸으로</Button></p>}

      <MergeGatePanel base={base} gate={gate} setTarget={setTarget} why={why} fixes={gateFixes} />

      {/* 칸마다 제 높이 — 옆 '다른 변경 카드' 목록이 길어도 카드 버전 칸이 화면 몇 장만큼 비지 않게(ORB-328 8) */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section title="카드 버전" bodyClassName="px-2 pb-2">
          {versions.length === 0 ? (
            // 무엇이 없는지·어떻게 받는지(ORB-328 8) — 결정할 것이 없는 변경이면 받을 카드도 없다
            <EmptyState
              compact
              title="이 변경의 결정 카드를 아직 받지 않았어요"
              hint={noDecision !== null ? "결정할 것이 없는 변경이라 카드를 받지 않아요." : "결정 카드 칸에서 「결정 카드 받기」를 누르면 버전이 여기에 쌓여요."}
              action={
                noDecision === null ? (
                  <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => focusSection("decision-card")} data-testid="versions-to-card">
                    결정 카드 칸으로
                  </button>
                ) : undefined
              }
            />
          ) : (
            <ul className="divide-y divide-border/50">
              {versions
                .slice()
                .reverse()
                .map((x) => (
                  <li key={x.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                    <StateBadge k={versionBadgeKey(x)} />
                    <span className="tnum text-sm font-semibold">v{x.version}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" title={versionLine(x)}>
                      {versionLine(x)}
                    </span>
                  </li>
                ))}
            </ul>
          )}
          {(c.invalid ?? []).length > 0 && <p className="px-3 pt-2 text-xs text-warn">읽지 못한 카드 파일: {(c.invalid ?? []).join(", ")}</p>}
        </Section>
        {(c.others ?? []).length > 0 && (
          // 변경은 base 와 tree 로 정해진다(changeOf) — 같은 tree 라도 base 가 다르면 다른 변경의 카드다. 설명을 실제 거르기와 맞춘다(ORB-328 7)
          <Section title="이 저장소의 다른 변경 카드" description="다른 변경(이전 커밋·다른 branch, 또는 같은 내용을 다른 base 에서 연 범위)의 카드예요. 답은 그 카드의 변경에만 붙어서 지금 변경에는 효력이 없어요. 누르면 그 범위로 열어요." bodyClassName="px-2 pb-2">
            <ul className="divide-y divide-border/50">
              {(c.others ?? []).map((o) => {
                const r = repoRangeOf(o.head, o.base);
                const label = (
                  <>
                    tree <span className="font-mono">{short(o.tree, 12)}</span> · v{o.version}
                  </>
                );
                return (
                  <li key={`${o.cardId}-${o.version}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                    <StateBadge k={otherBadgeKey(o.state)} />
                    {r.head === undefined ? (
                      <span className="text-sm">{label}</span>
                    ) : (
                      <a href={rangeUrl(page, r)} className="text-sm font-medium underline-offset-2 hover:underline">
                        {label}
                      </a>
                    )}
                    {/* 답 낱말이 '답: 거…'로 잘리지 않게 줄바꿈으로(ORB-290 S38) · 남은 폭이 12rem 보다 좁으면 다음 줄로 내려가 넓게, 낱말 가운데서 꺾지 않는다(ORB-316) */}
                    {/* 지금과 같은 tree 면 왜 효력이 없는지 — base 가 달라 다른 변경이다(ORB-328 7) */}
                    {o.tree === v.tree && <Tone tone="muted">같은 내용 · base 다름</Tone>}
                    <span className="min-w-0 flex-[1_1_12rem] text-xs text-pretty break-keep text-muted-foreground">{o.answer ? `답: ${ANSWER[o.answer] ?? o.answer} - 이 변경에는 효력 없음` : "답 없음"}</span>
                    {/* id 칩은 줄마다 오른쪽 끝 — '답 없음' 줄만 왼쪽으로 꺾이던 것(ORB-328 8) */}
                    <IdChip id={o.head} max="6rem" className="ml-auto" />
                  </li>
                );
              })}
            </ul>
          </Section>
        )}
      </div>
    </div>
  );
}
import { DeployPanel } from "@/components/deploy";
