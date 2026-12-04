// 저장소 변경 화면 - 결정 카드(계약 v0)를 결정 렌즈 순서로: 다음 행동 → 왜 지금 → 추천 → 확인된 범위 → 빈틈 → 효력.
// 답은 "접수"일 뿐이고 "적용"해야 효력이 생긴다. 화면을 그린 뒤 변경이 바뀌면 서버가 본 화면 해시로 거절한다.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, FlaskConical, ScanEye, ShieldAlert, Sparkles } from "lucide-react";
import { cn } from "cn";
import { ActionButton, CodeHint, EmptyState, ErrorState, IdChip, KV, ListGroup, ListRow, LongText, Notice, PageHeader, PageSkeleton, Section, StateBadge, StatusStrip, Tone, Why, When, toastTone } from "@/components/common";
import { NoPolicyHelp } from "@/components/check-help";
import { DecidePanel, type ConfirmationEvidence, type OneActChoice } from "@/components/one-act";
import { DecisionTimes } from "@/components/approval-decision";
import { ESTOP_DECISION_REASON, repoAction } from "@/lib/one-act-card";
import type { OneActState } from "@/lib/one-act";
import { reasonText } from "@/lib/card-text";
import { RepoChanges } from "@/components/repo-changes";
import { MergeGatePanel } from "@/components/merge-gate";
import { hasSupersededApproval, isEffective } from "@/lib/decision";
import { Button } from "@/components/ui/button";
import { type Provenance, ProvenancePanel, externalConfirmText, externalOf } from "@/components/provenance";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { collapseWorkTitle } from "@/lib/work-title";
import { enc, get, post } from "@/lib/api";
import { FIX_LABEL, checkFailText, gapText, gapView, headerPrimary, isNoPolicy } from "@/lib/check-help";
import { ANSWERED_ELSEWHERE, type AnswerMark, type RepoRange, aiReviewTitle, answeredElsewhere, decideWhy, noDecisionOf, priorAnswerNote, cardStatusOf, cardStatusText, gitApplyTargetOf, gitApplyText, needIssue, openCardLead, recommendVisible, otherBadgeKey, rangeUrl, repoRangeOf, staleText, versionBadgeKey, versionLine, waitingCards } from "@/lib/decision";
import { type GateRefusal, type MergeGate, type MergeResult, MERGED_NOW_MS, branchName, gateForCard, keepMergedNow, mergedCardState, gateReasonText, canSubmitMerge, nothingToMerge, shownGate, keepRefusal, refusalFor, resolvableHold, type GateRefusals } from "@/lib/merge-gate";
import { focusSection } from "@/lib/focus-section";
import { WHY_VIEWER, WHY_VIEWER_ACTION } from "@/lib/permissions";
import { ANSWER, recommendLine, STATE } from "@/lib/labels";
import { bumpChange, mergeRequests, sessionChangeStore, sessionStore, toast, useStore, withMergeRequest } from "@/lib/store";
import type { AuditEntry, CardState, ProjectDetail } from "@/lib/types";

function confirmationEvidenceOf(view: CardState["view"]): ConfirmationEvidence | undefined {
  if (!view) return;
  return {
    scope: JSON.stringify([view.base, view.head, view.tree]),
    checks: JSON.stringify([view.checks, view.checkedScope, view.policy]),
    review: JSON.stringify([view.ai, view.humans ?? []]),
  };
}

const confirmationIdOf = (card: CardState, targetRef: string | undefined): string => JSON.stringify([targetRef, card.cardId, card.latest]);

function Findings({ findings }: { findings: { id: string; required: boolean; text: string }[] }) {
  const [open, setOpen] = useState(false);
  if (findings.length === 0) return null;
  return (
    <div className="mt-3 rounded-lg bg-muted/50">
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

// initialTarget: 주소의 ?target= - 배포 거절의 「병합 화면에서 원격으로 push」가 main 이 아닌 가지의 병합 범위를 그 가지로 연다(ORB-318 Z-09, Codex r1)
export function RepoPage({ id, root, range, rangeProblem = null, initialTarget = "" }: { id: string; root: string; range: RepoRange; rangeProblem?: string | null; initialTarget?: string }) {
  const dir = useDir();
  const base = `/api/projects/${enc(id)}/repos/${enc(root)}`;
  const page = `#/projects/${enc(id)}/repos/${enc(root)}`;
  const proj = useApi<ProjectDetail>(`/api/projects/${enc(id)}`);
  const [target, setTarget] = useState(initialTarget);
  // 「검사 실행」이 정책 없음(NO_POLICY)으로 거절되면 원문 대신 어디에 무엇을 두는지 안내를 띄운다(ORB-253).
  const [noPolicy, setNoPolicy] = useState(false);
  const [pushReady, setPushReady] = useState(false);
  const mergeRequest = useStore(mergeRequests).get(base);
  const [pushing, setPushing] = useState(false);
  const [priorReviewEvidence, setPriorReviewEvidence] = useState<CardState | null>(null);
  // 머리의 파일 수 - null 은 읽는 중, "failed" 는 못 읽음(실패를 진행 중으로 보이지 않는다). 커밋 수는 서버가 주지 않아 쓰지 않는다.
  const [changeTotals, setChangeTotals] = useState<{ files: number; added: number; deleted: number } | "failed" | null>(null);
  const cardPath = rangeUrl(`${base}/card`, range);
  // 카드 · 판정 · 출처는 이 프로젝트에 닿을 수 있는 알림에만 다시 읽는다(#433) - 다른 프로젝트의 실행 알림마다 읽으면 그동안 merge 버튼이 꺼진다.
  const card = useApi<CardState>(cardPath, id);
  const cardView = card.data?.available ? card.data.view : undefined;
  const gateRange = cardView && repoRangeOf(cardView.head, cardView.base);
  const gateRead = useApi<MergeGate>(gateRange?.head ? rangeUrl(target === "" ? `${base}/merge-gate` : `${base}/merge-gate?target=${enc(target)}`, gateRange) : null, id);
  const matchedGate = gateForCard(gateRead.data, cardView);
  const gate = {
    ...gateRead,
    data: matchedGate,
    refreshing: !gateRead.error && (card.refreshing || gateRead.refreshing || matchedGate === undefined),
    reload: matchedGate ? gateRead.reload : () => { card.reload(); gateRead.reload(); },
  };
  // 범위를 읽기 전에 서버가 확정한 보류는 카드와 짝을 이룰 tree나 승인 근거가 없어요.
  const rawGate = gateRead.data;
  const holdReasons = rawGate?.verdict === "HOLD" && rawGate.headTree === null && rawGate.evidence === null ? rawGate.explain : [];
  const targets = rawGate && { targetRef: rawGate.targetRef, branches: rawGate.branches, holdReasons };
  const merging = mergeRequest !== undefined && gate.error === null &&
    gate.data?.targetRef === mergeRequest.target && gate.data.gateHash === mergeRequest.gateHash;
  const prov = useApi<Provenance>(rangeUrl(`${base}/provenance`, range), id);
  const err = proj.error ?? card.error;
  const session = useStore(sessionStore);
  const sessionChanged = useStore(sessionChangeStore) !== null;
  // 검사·AI 리뷰·카드 받기·답·적용은 이 프로젝트의 결정 권한(서버 asApprover)이 있는 사람만 - 꺼짐 + 이유 한 줄(ORB-244).
  const viewer = session?.person.role === "viewer";
  const viewerReasonId = viewer ? "repo-viewer-why" : undefined;
  const why = viewer ? WHY_VIEWER_ACTION : decideWhy(session?.person ?? null, proj.data?.members);
  // 다른 곳(다른 탭·터미널)에서 먼저 답하면 열려 있던 답·확인창이 말없이 사라진다 - 알림 한 줄(ORB-252 E-10). 내가 보낸 답은 알리지 않는다.
  const sentByMe = useRef(false);
  const lastMark = useRef<AnswerMark | null>(null);
  const cd = card.data;
  const applyAudit = useApi<{ entries: AuditEntry[] }>(cd?.cardId && cd.versions?.some(v => v.applied)
    ? "/api/audit?subject=" + enc(cd.cardId) : null);
  const decisionKey = `${base}:${cd?.cardId ?? ""}:${cd?.latest ?? ""}`;
  const viewBlock = why ?? rangeProblem ?? (dir.attention?.summary?.estop === true ? ESTOP_DECISION_REASON : null);
  const live = useRef({ card: cd, target: matchedGate?.targetRef, why: viewBlock });
  live.current = { card: cd, target: matchedGate?.targetRef, why: viewBlock };
  const [decision, setDecision] = useState<{ key: string; path: string; head: string; state: OneActState }>();
  const [combinedMerge, setCombinedMerge] = useState<MergeResult>();
  const [decisionTimes, setDecisionTimes] = useState<{ key: string; received?: string; applied?: string }>();
  const confirmationOpen = decision?.path === cardPath && decision.state.status === "confirming";
  const lastDecision = decision?.state;
  const emptyDefault = range.head === undefined && cd?.view !== undefined
    && cd.view.head === cd.view.base && cd.view.head === decision?.head;
  // A finished merge can empty the default range before its response or recovery read reaches the panel.
  const keepMergeResult = decision?.path === cardPath && emptyDefault && lastDecision !== undefined
    && (lastDecision.status === "sending" && lastDecision.step === "execute"
      || (lastDecision.status === "lost" || lastDecision.status === "unreadable") && lastDecision.completed.includes("apply")
      || lastDecision.status === "done" && lastDecision.completed.includes("execute"));
  const keepDecision = confirmationOpen || keepMergeResult || decision?.path === cardPath &&
    (lastDecision?.status === "sending" || lastDecision?.status === "stale");
  const decisionState = decision?.key === decisionKey || keepDecision ? lastDecision : undefined;
  const ownsDecision = confirmationOpen || (!!decisionState && decisionState.status !== "ready" &&
    (decisionState.status !== "done" || decisionState.completed.includes("execute")));
  useEffect(() => {
    if (priorReviewEvidence !== null && cd !== undefined && cd !== priorReviewEvidence && !card.refreshing) {
      setPriorReviewEvidence(null);
    }
  }, [cd, card.refreshing, priorReviewEvidence]);
  const nowLatest = cd?.versions?.find((x) => x.version === cd.latest);
  // 답하지 않은 카드의 검사·리뷰 근거가 바뀐 경우만 자동 발급한다. 접수·적용된 답이나 모르는 최신성은 건드리지 않는다.
  const renewalKey = why === null && err === null && rangeProblem === null && cd?.available && cd.view && cd.cardId && cd.viewHash && nowLatest?.issuedViewHash &&
    noDecisionOf(cd.view, mergedCardState(gate.data, cd.view, gate.error !== null) !== null) === null && cardStatusOf(nowLatest, cd.viewHash).kind === "view-changed" && !confirmationOpen
    ? JSON.stringify([base, range.head, range.base, cd.cardId, cd.latest, cd.viewHash]) : null;
  const renewalAttempt = useRef<string | null>(null);
  const [renewal, setRenewal] = useState<{ key: string; pending: boolean; failed: boolean } | null>(null);
  // 방금 merge한 응답의 판정을 기억해, 새 판정을 읽기 전까지 두 버튼을 함께 막는다.
  const [mergedNow, setMergedNow] = useState<{ before: MergeGate; until: number } | null>(null);
  const rememberMerge = (r: MergeResult) => {
    if (gate.data?.gateHash === r.gateHash && gate.data.targetRef === r.targetRef) setMergedNow({ before: gate.data, until: Date.now() + MERGED_NOW_MS });
  };
  // 방금 push 한 커밋(또는 이미 올라가 있는 커밋) - 맨 위 띠가 push 결과를 말하게(결과가 아래 push 칸에만 있어 내려가야 보였다, 예행 측정 J3)
  const [pushedNow, setPushedNow] = useState<string | null>(null);
  // 아래 merge 칸이 거절된 판정을 믿지 않을 때 맨 위 띠도 같은 판정(보류)을 쓴다(RV3-B2)
  // 거절은 이 화면이 판정 해시마다 쥔다 - 칸이 다시 만들어지거나 늦게 온 응답이 있어도 다른 해시의 거절을 덮거나 버리지 않게(RV7~RV9)
  const [refusals, setRefusals] = useState<GateRefusals>({});
  const refusal = refusalFor(gate.data, refusals);
  const takeRefusal = (r: GateRefusal | null) => setRefusals((m) => keepRefusal(m, r));
  // 새 GET 응답이 오거나 기한이 지나면 이전 요청의 완료 표시를 거둔다.
  useEffect(() => {
    if (mergedNow === null) return;
    if (!keepMergedNow(mergedNow, gate.data, Date.now())) { setMergedNow(null); return; }
    const timer = setTimeout(() => setMergedNow(null), Math.max(0, mergedNow.until - Date.now()));
    return () => clearTimeout(timer);
  }, [mergedNow, gate.data]);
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
  // 이 범위가 받은 바깥 변경(PR·MR)의 코드면 검사 확인 창이 그 사실을 따로 묻고, 확인했을 때만 trustExternal(확인 창에 보인 그 head 커밋)을 보낸다 -
  // 서버는 검사할 커밋이 그 커밋일 때만 돌린다(그사이 가지가 움직이면 다시 묻는다).
  const external = externalOf(prov.data);

  const rangeNotice = rangeProblem && (
    <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
      {rangeProblem}
    </Notice>
  );
  // 「검사 실행」·「AI 리뷰」 - 머리 버튼과 게이트 보류 이유 줄의 '푸는 길' 이 같은 버튼을 쓴다(ORB-253).
  // primary: 머리에서 다음 할 일이면 채운 버튼으로(ORB-290 C-15) - 게이트 이유 줄의 작은 버튼은 늘 테두리.
  const checkHelp = "이 변경을 임시 작업 폴더에 꺼내 내 PC 권한으로 검사해요.";
  const checkButton = (small = false, primary = false, disabledReason = why) => (
    <div className="min-w-0 max-w-60 space-y-1">
    <ActionButton
      variant={primary ? "default" : "outline"}
      size={small ? "sm" : undefined}
      className="min-h-8"
      freeze={() => (external === null ? null : (prov.data?.head ?? null))}
      onAct={(trust: string | null) => disabledReason !== null ? Promise.reject(new Error(disabledReason))
        : post<{ outcome: string; status?: string; receiptId?: string; message?: string; code?: string }>(`${base}/check`, { ...range, ...(trust === null ? {} : { trustExternal: trust }) })}
      ok={(r) => (r.outcome === "receipt" ? { text: `검사 끝 - ${STATE[r.status ?? ""]?.text ?? r.status} (검사 기록 ${r.receiptId})`, tone: toastTone(STATE[r.status ?? ""]?.tone) } : { text: checkFailText(r.message), tone: "warn" })}
      after={(r) => {
        setNoPolicy(r.outcome !== "receipt" && isNoPolicy(r.code, r.message));
        refresh();
      }}
      disabled={disabledReason !== null}
      disabledReason={viewer ? null : disabledReason}
      aria-describedby={viewerReasonId}
      confirmTitle={external === null ? "검사를 실행할까요?" : "바깥 변경 코드를 이 PC 에서 돌릴까요?"}
      confirm={external === null ? "이 변경을 임시 작업 폴더에 꺼내요. 저장소의 검사 명령을 내 PC 권한으로 실행해요." : externalConfirmText(external, prov.data?.head)}
      confirmLabel={external === null ? "검사 실행" : "믿고 검사 실행"}
      danger={external !== null}
    >
      <FlaskConical /> {FIX_LABEL.check}
    </ActionButton>
    {disabledReason === null && !small && <Why why={checkHelp} />}
    </div>
  );
  const reviewButton = (small = false, primary = false, disabledReason = why) => (
    <ActionButton
      variant={primary ? "default" : "outline"}
      size={small ? "sm" : undefined}
      className="min-h-8"
      onAct={() => disabledReason !== null ? Promise.reject(new Error(disabledReason))
        : post<{ outcome: string; state?: string; message?: string }>(`${base}/review`, { ...range })}
      busyLabel="AI 리뷰 중…"
      after={(r) => {
        if (r.outcome === "review") setPriorReviewEvidence(c);
        else toast(`리뷰 못 함: ${r.message ?? "이유를 확인하지 못했어요"}`, "warn");
        refresh();
      }}
      disabled={disabledReason !== null}
      disabledReason={viewer ? null : disabledReason}
      aria-describedby={viewerReasonId}
      title={aiReviewTitle(c.view?.ai.state)}
    >
      <Sparkles /> {FIX_LABEL.review}
    </ActionButton>
  );

  // 게이트 보류 이유를 푸는 길(ORB-253) - 검사·리뷰는 같은 버튼, 카드·지적은 그 칸으로 옮겨 간다.
  const jump = (target: string, label: string) => (
    <button type="button" className="min-h-6 text-xs font-medium text-foreground underline underline-offset-2" onClick={() => focusSection(target)}>
      {label}
    </button>
  );
  const gateFixBlock = why ?? (gate.refreshing ? "merge 판정을 확인하고 있어요." : null);
  const gateFixes = {
    check: checkButton(true, false, gateFixBlock),
    review: reviewButton(true, false, gateFixBlock),
    card: jump("decision-card", FIX_LABEL.card),
    findings: jump("open-findings", FIX_LABEL.findings),
  };

  const v = c.view;
  const merged = v ? mergedCardState(gate.data, v, gate.error !== null) : null;
  // merge 를 방금 끝냈는데 화면의 판정은 아직 그 전 것 - 이때 띠가 '[merge 하기]'를 그대로 보이면 끝난 줄 모르고 또 누른다(예행 측정 J6).
  const settling = !!v && merged === null && gate.error === null && mergedNow !== null &&
    keepMergedNow(mergedNow, gate.data, Date.now());
  // 위임 후보의 범위면 그 이슈 이름을 머리에 보인다 - 어느 변경에 답하는지 헷갈리지 않게(예행 측정 J6). 서버가 카드와 함께 준다(c.work):
  // 홈의 결정 줄에서 찾으면 카드를 적용해 줄이 사라지는 순간(merge 하러 온 바로 그때) 이름도 사라졌다. 프로젝트·저장소 이름은 위 경로에 이미 있어 되풀이하지 않는다.
  const asked = c.work ?? null;
  const noDecision = v ? noDecisionOf(v, merged !== null) : null;
  const nothingHere = noDecision !== null || (gate.error === null && nothingToMerge(gate.data));
  const versions = c.versions ?? [];
  const latest = versions.find((x) => x.version === c.latest);
  const st = cardStatusOf(latest, c.viewHash);
  const stText = cardStatusText(st);
  const approved = isEffective(latest) && latest?.answer === "approve";
  const gateView = shownGate(gate.data, refusal);
  const serverApproved = gate.error === null && gateView?.evidence?.decision?.effective === true;
  const mergeReady = mergeRequest === undefined && gate.error === null && canSubmitMerge(gateView, gate.refreshing, settling);
  const waiting = waitingCards(c.others);
  const past = (c.others ?? []).filter(o => !waiting.includes(o));
  const otherRows = (others: NonNullable<CardState["others"]>) => <ListGroup>{others.map(o => {
    const r = repoRangeOf(o.head, o.base);
    const href = r.head === undefined ? undefined : rangeUrl(page, r);
    const attention = dir.attention?.items.find(i => i.href === href);
    return <ListRow key={`${o.cardId}-${o.version}`} href={href} title={attention?.title ?? "다른 변경의 결정 카드"} wrapTitle
      meta={<span>{o.answer ? `답: ${ANSWER[o.answer] ?? o.answer} - 이 변경에는 효력 없음` : "답 없음"}{o.tree === v?.tree && " · 변경 내용 같음 · 시작 커밋 다름"}</span>}
      badges={<><StateBadge k={otherBadgeKey(o.state)} /><span className="text-xs">v{o.version}</span></>} time={<When iso={o.at} />}
      action={<IdChip id={o.head} max="6rem" />} />;
  })}</ListGroup>;
  const title = settling ? "merge 했어요" : !c.available || !v ? "변경을 읽지 못했어요" : merged ? "merge 했어요" : noDecision === "empty" ? "바뀐 것이 없어요" : latest === undefined && !serverApproved ? "아직 결정 카드를 받지 않았어요" : "이 변경을 merge 해도 될까요?";
  const header = (showCheck = true) => <PageHeader crumbs={[{ label: "프로젝트", href: "#/projects" }, { label: project.name, href: `#/projects/${enc(project.id)}` }, { label: repo?.name ?? "저장소" }]}
    title={title} description={v ? <>{asked && <><a href={`#/work/${enc(asked.id)}`} className="font-medium text-foreground underline underline-offset-2">{collapseWorkTitle(asked.title)}</a> · </>}{changeTotals === "failed" ? "파일 확인 못 함" : changeTotals ? `파일 ${changeTotals.files}개` : "파일 확인 중"}</> : "변경을 읽고 결정 카드를 받아요."}
    meta={viewer && <Why why={WHY_VIEWER} id={viewerReasonId} />}
    actions={<>{showCheck && !nothingHere && checkButton()}{!nothingHere && reviewButton()}</>} />;
  const deployPanel = <DeployPanel projectId={id} root={root} actionVariant="outline" />;
  if (!c.available || !v) return <div className="space-y-7">{header()}
    <StatusStrip tone="warn" label="확인 못 함" action={<Button size="sm" onClick={refresh}>다시 읽기</Button>}>변경을 읽지 못했어요.</StatusStrip>
    {rangeNotice}{isNoPolicy(c.code, c.reason) ? <NoPolicyHelp /> : <p className="text-sm">{c.reason ?? "변경을 확인하지 못했어요"} <CodeHint code={c.code} /></p>}
    {noPolicy && !isNoPolicy(c.code, c.reason) && <NoPolicyHelp />}
    {range.head !== undefined && <a href={page} className="text-sm text-primary hover:underline">지금 변경 보기</a>}<ProvenancePanel p={prov.data} />{deployPanel}</div>;
  const canAnswer = st.kind === "open" && noDecision === null;
  // 카드를 아직 받지 않은 때 - 좁은 화면에서는 답하기 칸이 변경 내용 아래라, 위 상태 줄에서 그 칸으로 가는 길을 준다
  const canIssue = noDecision === null && needIssue(st) && st.kind !== "open" && st.kind !== "view-changed";
  // 지적 수는 리뷰를 읽은 상태(FINDINGS·NO_FINDINGS)에서만 센 값이다. 오래됨·실패·미실행은 서버가 개수를 0 으로 주므로 0건으로 말하지 않는다.
  const aiStale = v.ai.staleReason ?? null;
  const aiMeta = ["FINDINGS", "NO_FINDINGS"].includes(v.ai.state) ?`지적 ${v.ai.total}개 · 필수 ${v.ai.requiredOpen}개 열림`
    : v.ai.reason ? gapText(v.ai.reason) : aiStale ? staleText(aiStale) : "지적 수를 확인하지 못했어요";
  const main = headerPrimary(v.checks.state, v.ai.state);
  const issueButton = <ActionButton variant="outline" disabled={why !== null || renewing} disabledReason={viewer ? null : why} aria-describedby={viewerReasonId}
    onAct={() => post<{ kind: string; version: number }>(`${base}/card/issue`, { renew: latest !== undefined, ...range })}
    ok={(r) => `카드 v${r.version} ${r.kind === "same" ? "(같은 근거 - 그대로)" : "발급"}`} after={refresh}>
    {latest === undefined ? "결정 카드 받기" : "새 카드 받기"}
  </ActionButton>;
  const prior = st.kind === "none" ? priorAnswerNote(c.others, v.base) : null;
  const applyTarget = noDecision !== null ? null : gitApplyTargetOf(c.cardId, latest);
  const executableGate = gate.error === null ? gateView ?? undefined : undefined;
  const gateDecision = executableGate?.evidence?.decision;
  const supersededApproval = st.kind === "open" && !c.invalid?.length && hasSupersededApproval(c.versions, st.version);
  // 서버의 카드 복구 표시와 현재 카드의 열린 답 또는 확인된 적용 대기를 함께 본다.
  const resolvesApprovalStale = gateDecision !== undefined && gateDecision.cardId === c.cardId && gateDecision.effective === false
    && executableGate?.explain.some(row => row.code === "STALE" && row.fix === "card")
    && (canAnswer && gateDecision.pending === null && (gateDecision.answer === null || (gateDecision.answer === "approve" && supersededApproval))
      || gateDecision.pending === "approve" && applyTarget?.answer === "approve" && applyTarget.identityVerified);
  const branch = branchName(executableGate?.targetRef ?? (target || "main"));
  const decisionAnswer = applyTarget?.answer ?? "approve";
  const mergeAnswer = decisionAnswer === "approve";
  const hideReady = noDecision !== null || st.kind === "effective" || st.kind === "recorded";
  const blocked = viewBlock ?? (!hideReady && !canAnswer && applyTarget === null ? stText.detail : null);
  const confirmMerge = { title: `${branch} 에 merge 할까요?`, body: "merge는 되돌릴 수 없어요.", label: "merge" };
  const rememberTime = (kind: "received" | "applied") => setDecisionTimes(previous => ({
    ...(previous?.key === decisionKey ? previous : {}), key: decisionKey, [kind]: new Date().toISOString(),
  }));
  const choice = (answer: string, label: string, execute: boolean): OneActChoice => {
    const record = { step: "receive", text: answer === "approve" ? "승인을 기록해요" : "답을 기록해요" } as const;
    const apply = { step: "apply", text: "변경과 검사 기록이 그대로인지 확인하고 답을 적용해요" } as const;
    const action = repoAction({
      base, card: c, range, answer, merge: execute ? executableGate : undefined, current: () => live.current.card,
      currentTarget: () => live.current.target, why: () => live.current.why,
      withMerge: (seen, run) => withMergeRequest(base, seen, run),
      onMerge: r => {
        setCombinedMerge(r);
        if (gate.data?.targetRef === r.targetRef) setMergedNow({ before: gate.data, until: Date.now() + MERGED_NOW_MS });
      },
      onReceipt: ok => { sentByMe.current = ok !== false; if (ok) rememberTime("received"); },
      onApplied: () => rememberTime("applied"),
      refresh: () => { refresh(); gateRead.reload(); },
    });
    // 승인 적용과 사람 검토는 이 확인 창에서 이어서 할 수 있다.
    const resolvesHold = resolvableHold(executableGate, {
      refusal, staleResolvable: resolvesApprovalStale, requiresHumanReview: action.requiresHumanReview,
    });
    const holdReason = executableGate?.explain[0];
    const mergeBlock = !executableGate ? gate.error ? "merge 판정을 읽지 못했어요. 다시 읽어 주세요." : "merge 판정을 확인하고 있어요."
      : executableGate.verdict === "HOLD" && !resolvesHold ? holdReason ? gateReasonText(holdReason) : "merge 게이트에서 보류 이유를 확인해 주세요." : null;
    const merge = { step: "execute", text: action.requiresHumanReview ? `읽은 범위를 기록하고 ${branch} 에 합쳐요` : `${branch} 에 합쳐요` } as const;
    return {
      label,
      done: answer !== "approve" ? { title: answer === "hold" ? "보류를 기록했어요." : "선택한 답을 기록했어요.", tone: "warn" }
        : execute ? { title: `${branch} 에 merge 했어요.` } : undefined,
      plan: execute ? (applyTarget ? [apply, merge] : [record, apply, merge]) : (applyTarget ? [apply] : [record, apply]),
      executeOnly: execute ? { label: `${branch} 에 merge`, confirm: confirmMerge } : undefined,
      disabledReason: execute ? mergeBlock : null,
      action,
    };
  };
  const recorded = decisionTimes?.key === decisionKey ? decisionTimes : undefined;
  const timesFor = (version: NonNullable<typeof latest>) => {
    const at = applyAudit.data?.entries?.findLast(event => event.subject === c.cardId && event.action === "card.apply" &&
      event.detail !== null && typeof event.detail === "object" && "version" in event.detail && event.detail.version === version.version)?.at;
    const local = latest?.version === version.version ? recorded : undefined;
    return <DecisionTimes received={version.answeredAt ?? local?.received} applied={at ?? local?.applied}
      observed={(!version.answeredAt && !!local?.received) || (!at && !!local?.applied)} />;
  };
  const combined = combinedMerge?.targetRef === gateView?.targetRef && (settling || merged?.newOid === combinedMerge?.newOid) ? combinedMerge : undefined;
  const confirmationTarget = target || gateRead.data?.targetRef;
  const checkConfirmation = async () => {
    const next = await get<CardState>(cardPath);
    return { viewHash: next.viewHash ?? null, id: confirmationIdOf(next, confirmationTarget), evidence: confirmationEvidenceOf(next.view) };
  };
  // 아래와 같은 확인창을 연다. 확인 단계·얼린 판정·거절 처리를 중복 구현하지 않는다.
  const activateGate = (kind: "merge" | "push") => { document.querySelector<HTMLButtonElement>(`[data-repo-action="${kind}"] button`)?.click(); };
  const moving = merging || pushing;
  const reviewing = priorReviewEvidence !== null && (c === priorReviewEvidence || card.refreshing);
  const primaryCheck = !nothingHere && main === "check" ? checkButton(false, true) : null;
  const gatePending = gate.refreshing && holdReasons.length === 0 && noDecision !== "empty";
  const statusAction = moving ? <Button disabled>{merging ? "merge 중…" : "push 중…"}</Button> : settling ? null
    : mergeReady && !ownsDecision ? <Button onClick={() => activateGate("merge")} disabled={why !== null}>merge 하기</Button>
    : (!viewer && merged && pushReady && !gate.refreshing ? <Button onClick={() => activateGate("push")} disabled={why !== null}>push 하기</Button>
    : gate.error ? <Button onClick={gate.reload}>다시 읽기</Button>
    : (approved || serverApproved) && !merged ? <Button variant="outline" onClick={() => focusSection("merge-gate")}>merge 게이트 보기</Button>
    : gateRead.data && !matchedGate ? <Button onClick={gate.reload}>다시 읽기</Button>
    : noDecision === "empty" && range.head === undefined && waiting.length > 0 ? <Button onClick={() => { if (waiting.length === 1) window.location.hash = rangeUrl(page, repoRangeOf(waiting[0]!.head, waiting[0]!.base)); else focusSection("waiting-changes"); }}>그 변경 보기</Button>
    : primaryCheck !== null ? primaryCheck
    : !nothingHere && main === "review" ? reviewButton(false, true) : null);
  const statusDetail = merging ? "대상 branch에 변경을 합치고 있어요." : pushing ? "원격 branch에 커밋을 올리고 있어요."
    : settling ? "merge 했어요. 화면을 새로 읽고 있어요." : merged ? (pushedNow !== null && pushedNow === merged.newOid ? "원격 branch에 커밋이 올라가 있어요." : pushReady ? "변경을 원격으로 올릴 수 있어요." : "이 변경은 대상 branch에 들어갔어요.")
    : noDecision === "empty" ? (waiting.length > 0 && range.head === undefined ? `지금 branch 에는 새로 정할 것이 없어요. 다른 변경 ${waiting.length}건이 결정을 기다려요.` : "결정할 변경이 없어요. 새 커밋이 오면 그 변경으로 다시 물어요.")
    : gate.error ? "merge 판정을 확인하지 못했어요. 다시 읽어 주세요."
    : mergeReady ? "merge 할 수 있어요."
    // 접수는 답 종류·신원으로 가른다 - 미확인 승인은 적용해도 게이트 입력이 아니고(cardStatusText), 보류는 효력 없이 기록만(gitApplyText).
    : applyTarget ? (applyTarget.answer === "approve" || applyTarget.answer === "reject" ? stText.detail : gitApplyText(applyTarget))
    : holdReasons.length > 0 ? "merge가 보류됐어요. 게이트에서 이유를 확인해 주세요."
    : gatePending ? "이 변경의 merge 판정을 다시 읽고 있어요."
    : st.kind === "open" ? openCardLead(v.checks.state, v.ai.state)
    : approved || serverApproved ? "승인은 적용됐어요. merge 게이트의 남은 이유를 확인해 주세요." : stText.detail;
  const cardStatusKey = mergeReady && !approved ? "PASS" : st.kind === "void" ? "VOID"
    : latest && (st.kind === "open" || st.kind === "answered" || st.kind === "effective" || st.kind === "recorded") ? versionBadgeKey(latest) : undefined;
  const primaryChoice = choice(decisionAnswer, applyTarget ? "이어서 적용" : `승인하고 ${branch} 에 merge`, mergeAnswer);
  const openCardReady = canAnswer && supersededApproval && resolvesApprovalStale && gateDecision?.answer === "approve"
    && !!c.viewHash && !sessionChanged && !ownsDecision && blocked === null && primaryChoice.disabledReason === null;
  const decisionActions = <section id="decision-card" tabIndex={-1} aria-label="결정 카드" className="space-y-3 min-w-0">
    {canIssue && issueButton}
    {prior && <p className="text-[13px] text-muted-foreground">{prior}</p>}
    {!latest && noDecision === null && !reviewing && recommendVisible(st) && <div className="space-y-1">
      <p className="text-sm font-semibold">추천 {recommendLine(ANSWER[v.recommend.answer] ?? v.recommend.answer)}</p>
      <p className="text-xs text-muted-foreground">{reasonText(v.recommend.reason, v.ai)}</p>
    </div>}
    {(latest || keepDecision) && <DecidePanel key={keepDecision ? decision!.key : decisionKey}
      viewHash={c.viewHash ?? null} confirmationId={confirmationIdOf(c, confirmationTarget)} hideReady={hideReady}
      confirmationGateHash={matchedGate?.gateHash} confirmationEvidence={confirmationEvidenceOf(v)}
      confirmationPending={card.refreshing || gate.refreshing} checkConfirmation={checkConfirmation}
      onReviewChange={() => { refresh(); gateRead.reload(); requestAnimationFrame(() => focusSection("decision-card")); }}
      disabledReason={blocked} disabledReasonId={viewerReasonId}
      canReleaseStop={session?.person.role === "owner" && blocked === ESTOP_DECISION_REASON}
      path={[
        { label: "결정", state: approved ? "done" : "now" },
        { label: "merge", state: merged || settling ? "done" : approved ? "now" : "next" },
        { label: "push", state: pushedNow ? "done" : merged ? "now" : "next" },
        { label: "배포", state: "next" },
      ]}
      primary={{ ...primaryChoice, confirm: mergeAnswer ? confirmMerge : undefined }}
      defer={canAnswer && v.options.some(o => o.answer === "hold") ? choice("hold", "보류", false) : undefined}
      reject={canAnswer && v.options.some(o => o.answer === "reject") ? choice("reject", "거절", false) : undefined}
      applyOnly={mergeAnswer && (canAnswer || applyTarget) ? choice("approve", "merge는 나중에 · 승인만 적용해 두기", false) : undefined}
      recommendation={!reviewing && recommendVisible(st) ? { label: recommendLine(ANSWER[v.recommend.answer] ?? v.recommend.answer), reason: reasonText(v.recommend.reason, v.ai) } : undefined}
      onStateChange={state => setDecision({ key: decisionKey, path: cardPath, head: v.head, state })}
      resultDetails={latest && timesFor(latest)}
      resultActions={state => <>
        {state.status === "hold" && jump("merge-gate", "merge 게이트에서 이유 보기")}
        {state.status === "done" && state.completed.includes("execute") && jump("repo-push", "원격으로 push")}
      </>}
    />}
    {noDecision === null && st.kind === "view-changed" && <div className="space-y-2" data-testid="card-answer-recovery"><Why why={renewing ? "근거가 바뀌어 새 카드를 자동으로 받고 있어요" : renewal?.key === renewalKey && renewal.failed ? "새 카드를 자동으로 받지 못했어요 - 새 카드로 다시 답해 주세요" : "검사·리뷰 근거가 바뀌어 승인할 수 없어요 - 새 카드로 다시 답해 주세요"} />{issueButton}</div>}
    <p className="text-[13px] text-muted-foreground">적용한 답만 효력이 있어요. 변경 내용이나 정책이 바뀌면 답이 만료돼요.</p>
  </section>;
  return <div className="space-y-7 min-w-0">
    {header(primaryCheck === null || statusAction !== primaryCheck)}
    <StatusStrip tone={moving ? "info" : settling ? "ok" : gate.error ? "warn" : merged ? "ok" : noDecision === "empty" ? "info" : stText.tone} label={moving ? "진행 중" : settling ? "merge 됨" : gate.error ? "확인 못 함" : merged ? "merge 됨" : noDecision === "empty" ? "바뀐 것 없음" : stText.title} state={moving || settling || gate.error || merged || noDecision === "empty" ? undefined : cardStatusKey} action={settling && !moving ? undefined : statusAction ?? (canAnswer || canIssue ? <Button size="sm" variant="outline" className="lg:hidden" onClick={() => focusSection("decision-card")}>{canAnswer ? "답하기" : latest === undefined ? "결정 카드 받으러 가기" : "새 카드 받으러 가기"}</Button> : undefined)}>{statusDetail}</StatusStrip>
    {rangeNotice}
    {waiting.length > 0 && <Section id="waiting-changes" title="결정을 기다리는 변경">{otherRows(waiting)}</Section>}
    {noPolicy && <NoPolicyHelp />}
    <div className="grid min-w-0 items-start gap-7 min-[960px]:grid-cols-[minmax(0,1fr)_340px]">
      <aside className="contents min-[960px]:block min-[960px]:space-y-7 min-[960px]:col-start-2 min-[960px]:row-start-1 min-[960px]:row-span-2 min-[960px]:data-[merged=false]:sticky min-[960px]:top-[72px]" data-merged={Boolean(merged || combined)}>
        <div className="order-1 min-w-0 space-y-7">
          {decisionActions}
          {(merged || combined) && <FollowOnDeploy key={merged?.newOid ?? combined?.newOid} projectId={id} root={root}
            targetRef={merged?.targetRef ?? combined!.targetRef} commit={merged?.newOid ?? combined!.newOid}
            pushed={pushedNow === (merged?.newOid ?? combined?.newOid)} estop={dir.attention?.summary?.estop} />}
        </div>
        <details className="order-4 min-w-0 space-y-3 rounded-lg border p-4">
          <summary className="min-h-6 cursor-pointer text-sm font-medium">자세히 · 변경 속성</summary>
          <KV rows={[["저장소 경로", repo?.path ? <IdChip id={repo.path} /> : "확인 못 함"], ["시작 커밋", <IdChip id={v.base} />], ["끝 커밋", <IdChip id={v.head} />], ["변경 내용 식별자", <IdChip id={v.tree} />], [v.policy.source === "user-pinned" ? "고정한 정책" : "시작 커밋의 정책", <IdChip id={v.policy.fingerprint} />], ["물은 사람", lead?.name ?? "Orbit"], ["카드 버전", c.latest ? `v${c.latest}` : "아직 받지 않음"]]} />
          <details><summary className="min-h-6 cursor-pointer text-sm font-medium">효력 자세히</summary><p className="text-sm">같은 내용의 커밋은 답이 이어져요. 판정은 git이 실제로 가진 내용으로 해요. git replace로 바꾼 내용은 보지 않아요. Orbit 밖에서 직접 merge 한 결과까지 보장하지 않아요.</p></details>
        </details>
      </aside>
      <div className="order-2 min-w-0 space-y-7 min-[960px]:col-start-1 min-[960px]:row-start-1">
        {range.head !== undefined && <div className="space-y-1 text-[13px] text-muted-foreground"><p>이 카드는 정해 둔 커밋 범위만 다뤄요. <a href={page} className="text-primary hover:underline">지금 변경 보기</a></p><details><summary className="min-h-6 cursor-pointer">이 범위는 어디서 오나요?</summary><Why why="이 카드는 시작과 끝 커밋 사이의 변경만 다뤄요. 두 커밋은 카드를 연 곳에서 정해져요. 위임 변경, 하트비트가 본 새 커밋, 트래커의 바깥 변경(PR·MR) 중 하나예요. 검사 · 답 · 적용 · merge 판정도 이 범위만 봐요. 다른 변경에는 이 답이 쓰이지 않아요." /></details></div>}
        <Section title="확인된 것과 못 본 것">
          <ListGroup>
            <ListRow title="검사" icon={<FlaskConical className="size-4" />} badges={<StateBadge k={v.checks.state} />} meta={[v.checks.counts, ...v.checks.reasons].filter(Boolean).join(" · ")} action={<Button size="sm" variant="ghost" onClick={() => focusSection("provenance")}>근거</Button>} />
            <ListRow title="AI 리뷰" icon={<ScanEye className="size-4" />} badges={reviewing ? undefined : <StateBadge k={v.ai.state} />} meta={reviewing ? "AI 리뷰 근거를 다시 읽고 있어요" : aiMeta} />
            <ListRow title="검사가 확인한 범위" icon={<span aria-hidden="true">✓</span>} meta={v.checkedScope.length ? v.checkedScope.join(" · ") : "확인한 범위가 없어요"} />
            {noDecision === null && v.gaps.map(g => <ListRow key={g} title={gapText(g)} wrapTitle icon={<span aria-hidden="true">◇</span>} tone="warn" badges={<CodeHint code={gapView(g).code} />} />)}
            {noDecision === null && v.gaps.length === 0 && <ListRow title="따로 확인할 항목이 없어요" icon={<span aria-hidden="true">?</span>} />}
          </ListGroup>
          {!reviewing && <Findings findings={v.ai.findings} />}
          {(v.humans ?? []).length > 0 && <ListGroup title="사람 검토 기록">{(v.humans ?? []).map(h => <ListRow key={`${h.reviewer}-${h.at}`} title={h.reviewer} meta={`${h.verdict === "reject" ? "거절" : "검토함"} · ${h.checkedScope}${h.identityVerified ? "" : " · 신원 확인 안 됨"}`} time={<When iso={h.at} />} />)}</ListGroup>}
        </Section>
        <RepoChanges base={base} head={v.head} from={v.base} onSummary={setChangeTotals} />
      </div>
      <div className="order-3 min-w-0 space-y-7 min-[960px]:col-start-1 min-[960px]:row-start-2">
        <MergeGatePanel base={base} gate={gate} setTarget={setTarget} why={why} viewerReasonId={viewerReasonId} decisionHere={ownsDecision || (latest !== undefined && !hideReady && !serverApproved)} confirmedMerge={combined} openCardReady={openCardReady} fixes={gateFixes} onPushReady={setPushReady} onMerged={rememberMerge} settling={settling} mergeInProgress={mergeRequest !== undefined} merging={merging} onPushed={setPushedNow} onRefusal={takeRefusal} refusal={refusal} onPushBusy={setPushing} targets={targets} />
        {merged && deployPanel}
        <ProvenancePanel p={prov.data} />
        <Section title="카드 버전"><ListGroup empty={<EmptyState compact title={noDecision !== null ? "결정 카드가 없어요" : "이 변경의 결정 카드를 아직 받지 않았어요"} hint={noDecision !== null ? "결정할 것이 없는 변경이라 카드를 받지 않아요." : "답하기에서 결정 카드를 받아 주세요."}
          action={noDecision === null ? <Button type="button" size="sm" variant="ghost" onClick={() => focusSection("decision-card")} data-testid="versions-to-card">답하기로</Button> : undefined} />}>
          {versions.slice().reverse().map(x => <ListRow key={x.version} title={`v${x.version}`} meta={<>{versionLine(x)}{timesFor(x)}</>} wrapTitle badges={<StateBadge k={versionBadgeKey(x)} />} />)}
        </ListGroup>{(c.invalid ?? []).length > 0 && <p className="text-xs text-warn">읽지 못한 카드 파일: {(c.invalid ?? []).join(", ")}</p>}</Section>
        {past.length > 0 && <details><summary className="min-h-8 cursor-pointer text-sm font-medium">지난 변경</summary><div className="mt-3">{otherRows(past)}</div></details>}
        {!merged && deployPanel}
      </div>
    </div>
  </div>;
}
import { DeployPanel, FollowOnDeploy } from "@/components/deploy";
