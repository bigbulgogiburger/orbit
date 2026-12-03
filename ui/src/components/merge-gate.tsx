// 머지 게이트 칸(ORB-15) - 저장소 화면 아래. 판정(통과/보류 + 이유) → 빈틈 메우기(지적 처리·사람 검토 기록) → 병합 → 결과.
// 자동 병합은 없다. 병합·기록은 확인창을 여는 순간 본 판정 해시를 얼려 보내고, 서버가 병합 직전에 다시 판정해 다르면 막는다.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CircleCheck, GitBranch, GitMerge, ShieldAlert, Upload, UserCheck } from "lucide-react";
import { ActionButton, CodeHint, EmptyState, IdChip, Labeled, LongText, Notice, Section, NextUp, StateBadge, Tone, When, Why } from "@/components/common";
import { CheckFailures } from "@/components/check-help";
import { Mascot } from "@/components/mascot";
import { ActionProgress } from "@/components/action-progress";
import { focusSection } from "@/lib/focus-section";
import { openDeployForm } from "@/lib/deploy-guide";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useApi, type ApiState } from "@/hooks/use-api";
import { enc, get, post } from "@/lib/api";
import { type GateFix, MERGE_OFF_TEXT, endCommitInTargetText, fixOf, humanApproveWhy, nothingMergeText } from "@/lib/check-help";
import { firstWhy } from "@/lib/form-why";
import { NO_DECIDE_PUSH, canDecideProject, changedSince } from "@/lib/decision";
import { short } from "@/lib/format";
import { WHY_VIEWER_ACTION } from "@/lib/permissions";
import { josa, ro } from "@/lib/plain";
import { type GateRefusal, type MergeGate, type MergeResult, type PushPreview, type PushResult, type SeenGate, MERGE_IN_PROGRESS_TEXT, MERGING_TEXT, activeRefusal, branchName, canSubmitMerge, canPush, canShowPush, gateChangedText, gateChips, gateReasonText, humanReviewBody, mergeBody, mergedStateOf, needsHuman, nothingToMerge, pushBody, pushResultText, refusalText, seenGateOf, shownGate } from "@/lib/merge-gate";
import { bumpChange, sessionStore, useStore, withMergeRequest } from "@/lib/store";
import type { ProjectMember } from "@/lib/types";

const stale = () => Promise.reject(new Error("판정을 읽지 못했어요 - 새로 고쳐 주세요"));

function orderLinks(row: MergeGate["explain"][number]) {
  if (row.code !== "ORDER_WAITING" || !row.detail?.waiting.length) return null;
  return (
    <span className="mt-1 flex flex-col items-start">
      {row.detail.waiting.map(({ id, title }) => (
        <a key={id} href={`#/work/${enc(id)}`} className="inline-flex min-h-6 max-w-full items-center break-all underline underline-offset-2">
          {title}
        </a>
      ))}
    </span>
  );
}

/** 열린 필수 지적 처리 버튼이 꺼진 이유 - 처리 이유 칸이 비었을 때. */
export const FINDING_REASON_WHY = "위 '처리 이유' 칸을 채우면 「고쳤음」·「수용」을 누를 수 있어요";
// why(ORB-244): 이 프로젝트의 결정 권한이 없을 때 이유(저장소 화면의 decideWhy) - 지적 처리·사람 검토·병합을 끄고 이유를 보인다(서버가 다시 검사한다).
// fixes(ORB-253): 보류 이유를 푸는 길 - 저장소 화면이 버튼을 넘긴다(검사 실행·AI 리뷰·카드로·지적으로). 없으면 그 줄에 버튼을 그리지 않는다.
export function MergeGatePanel({ base, gate, setTarget, settling = false, mergeInProgress = false, merging = false, why = null, viewerReasonId, fixes = {}, onPushReady, onMerged, onPushed, onRefusal, onPushBusy, refusal: heldRefusal, targets, decisionHere = false, confirmedMerge, openCardReady = false }: { openCardReady?: boolean; decisionHere?: boolean; confirmedMerge?: MergeResult; /** 부모가 쥔 거절 - 주면 칸은 제 것 대신 이것을 쓴다(칸이 다시 만들어져도 잃지 않게, RV7) */ refusal?: GateRefusal | null; onMerged?: (r: MergeResult) => void; /** push 가 끝났거나 이미 올라가 있는 커밋 - 화면 맨 위 띠가 같은 사실을 말하게. 원격을 다시 읽기 시작하면 null(RV3-B3) */ onPushed?: (sha: string | null) => void; /** 지금 믿지 않는 판정(거절됨) - 맨 위 띠도 같은 판정을 쓰게(RV3-B2) */ onRefusal?: (r: GateRefusal | null) => void; base: string; gate: ApiState<MergeGate>; setTarget: (target: string) => void; settling?: boolean; mergeInProgress?: boolean; merging?: boolean; why?: string | null; viewerReasonId?: string; fixes?: Partial<Record<GateFix, ReactNode>>; onPushReady?: (ready: boolean) => void; onPushBusy?: (busy: boolean) => void; targets?: Pick<MergeGate, "targetRef" | "branches"> & { holdReasons: MergeGate["explain"] } }) {
  const [scope, setScope] = useState("변경 전체(diff)를 직접 읽었어요");
  const [reason, setReason] = useState("");
  const [lastResult, setLast] = useState<MergeResult | null>(null);
  const [ownRefusal, setRefusal] = useState<GateRefusal | null>(null);
  const refusal = heldRefusal !== undefined ? heldRefusal : ownRefusal;
  const [pushed, setPushed] = useState<string | null>(null);
  // 병합·사람 검토 본문은 얼린 판정의 head·base 로 간다(mergeBody) - 판정을 읽을 때만 범위를 붙이면 된다.
  // 거절되면(ORB-252) 그 판정을 더는 믿지 않는다: 보류로 보이고(shownGate) 곧바로 다시 읽는다. 새 판정이 오면 풀린다.
  const refused = activeRefusal(gate.data, refusal);
  const g = shownGate(gate.data, refusal);
  const updateRefusal = (next: GateRefusal | null) => {
    setRefusal(next);
    onRefusal?.(next);
  };
  const refresh = () => {
    gate.reload();
    bumpChange();
  };
  const guard = <T,>(f: SeenGate, p: Promise<T>, merge = false): Promise<T> =>
    p.catch((e: unknown) => {
      // 거절 코드(GATE_CHANGED: …)는 화면 글에서 떼어지므로 원문(raw)으로 고른다(ORB-260).
      const m = (e as { raw?: unknown } | null)?.raw || (e as { message?: unknown } | null)?.message;
      const message = typeof m === "string" ? m : String(e);
      const text = refusalText(message);
      if (!message.startsWith("MERGE_IN_PROGRESS: ")) updateRefusal({ hash: f.gateHash, text });
      refresh();
      // 글만 바꾸고 status·code 는 지킨다 - 409 면 공통 알림의 「새로 읽기」 버튼이 그대로 붙는다(묶음 B2: ORB-256)
      const changed = merge && /^(GATE_CHANGED|TARGET_MOVED):/.test(message);
      const out: Error & { status?: unknown; code?: unknown } = new Error(changed ? `카드가 바뀌어서 멈췄어요. ${text}` : text);
      if (e !== null && typeof e === "object") {
        out.status = (e as { status?: unknown }).status;
        out.code = (e as { code?: unknown }).code;
      }
      throw out;
    });
  const seenNow = () => gate.refreshing ? null : seenGateOf(g);
  const changed = (f: ReturnType<typeof seenNow>) => changedSince(f, seenNow());
  const targetInfo = g ?? targets;
  const targetSelect = targetInfo && (
    <label className="flex min-w-0 max-w-full items-center gap-2 text-xs text-muted-foreground">
      <GitBranch className="size-4 shrink-0" aria-hidden="true" />
      <span className="shrink-0">대상 branch</span>
      <NativeSelect size="sm" className="min-w-0 max-w-full" value={targetInfo.targetRef} onChange={(e) => setTarget(e.target.value)} aria-label="대상 branch">
        {(targetInfo.branches.includes(targetInfo.targetRef) ? targetInfo.branches : [targetInfo.targetRef, ...targetInfo.branches]).map((b) => (
          <NativeSelectOption key={b} value={b}>{branchName(b)}</NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );

  if (gate.error) {
    return (
      <Section title="merge 게이트">
        <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
          <StateBadge k="HOLD" /> 판정을 읽지 못했어요 - {gate.error.message}
        </Notice>
      </Section>
    );
  }
  if (!g) {
    const holds = targets?.holdReasons ?? [];
    return (
      <Section id="merge-gate" title="merge 게이트">
        {holds.length > 0 ? <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
          <StateBadge k="HOLD" />
          <ul aria-label="보류 이유" className="mt-1 space-y-1 text-sm">
            {holds.map((row) => <li key={`${row.code}-${row.text}`}>{gateReasonText(row, false, true)}{orderLinks(row)}</li>)}
          </ul>
        </Notice> : <div className="flex flex-wrap items-center gap-2">
          <StateBadge k="HOLD" />
          <p role="status" className="text-sm text-muted-foreground">이 변경의 판정을 다시 읽고 있어요.</p>
        </div>}
        {targetSelect}
        {targets && <Button size="sm" variant="outline" onClick={gate.reload}>판정 다시 읽기</Button>}
      </Section>
    );
  }

  const pass = canSubmitMerge(g, false, false);
  const merged = mergedStateOf(g);
  const latestResult = confirmedMerge ?? lastResult;
  const last = latestResult && latestResult.targetRef === g.targetRef &&
    (settling || latestResult.newOid === merged?.newOid) ? latestResult : null;
  const viewer = why === WHY_VIEWER_ACTION;
  const mergeReady = !mergeInProgress && canSubmitMerge(g, false, settling);
  const mergeSeen = () => seenGateOf(g);
  const mergeChanged = (f: SeenGate | null) => changedSince(f, mergeSeen());
  const branch = branchName(g.targetRef);
  const ev = g.evidence;
  // 사람 검토 '검토함'은 이 변경의 최신 검사 영수증이 있어야 서버가 받는다 - 없으면 미리 끄고 이유와 「검사 실행」을 보인다(ORB-253).
  const approveWhy = humanApproveWhy(ev?.check);
  // 지적 「고쳤음」·「수용」이 꺼진 이유 - 지적마다 되풀이하지 않고 목록 아래 오른쪽에 한 줄(ORB-316 재확인 4).
  const resolveWhy = firstWhy(why, [reason.trim() === "", FINDING_REASON_WHY]);
  // 서버가 이 줄의 길을 따로 골랐으면(승인 쪽 STALE → 결정 카드, ORB-290) 그 길을, 아니면 코드의 기본 길.
  // 합칠 것이 없는 변경이면 검사·리뷰를 다시 권하는 버튼을 그리지 않는다(ORB-318). 서버가 '버튼 없음'을 고른 줄도(대상 가지가 움직임).
  const nothing = nothingToMerge(g);
  const fixFor = (code: string, fix?: GateFix | "none"): ReactNode => {
    if (nothing || fix === "none") return null;
    const f = fix ?? fixOf(code);
    return f === null ? null : (fixes[f] ?? null);
  };

  // 판정의 근거·경고·빈틈 메우기. 이미 합친 변경이면 접어서 맨 위 상태를 가리지 않게 한다(내용과 판정은 그대로).
  const warnings = (
    <>
          {ev && (
            <div className="flex flex-wrap gap-2 text-xs">
              {gateChips(ev).map((c) => (
                <Tone key={c.key} tone={c.tone}>
                  <span aria-hidden="true">{c.sym}</span> {c.text}
                </Tone>
              ))}
            </div>
          )}
          {ev && ev.check.state === "FAILED" && ev.check.receiptId !== null && <CheckFailures base={base} receiptId={ev.check.receiptId} />}

          {g.explain.length === 0 ? (
            <Notice tone="ok" icon={<CircleCheck className="size-4" />}>
              <b>막는 이유가 없어요</b> - 검사 통과, 리뷰, 지적 처리, 승인 적용이 모두 지금 변경과 정책 기준이에요.
            </Notice>
          ) : (
            <ul className="space-y-1.5" aria-label="보류 이유">
              {g.explain.map((x) => (
                <li key={`${x.code}-${x.text}`} className="flex gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm text-pretty">
                  <span aria-hidden="true" className="text-warn">
                    ◇
                  </span>
                  <span className="min-w-0 flex-1 break-words">
                    {gateReasonText(x, openCardReady, true)}
                    {orderLinks(x)}
                    {x.code === "ORDER_UNKNOWN" && !refused && (
                      <span className="mt-1 block">
                        <Button type="button" size="sm" variant="outline" disabled={gate.refreshing} onClick={refresh}>판정 다시 읽기</Button>
                      </span>
                    )}
                    {/* 서버가 '버튼 없음'을 고른 줄(대상 가지가 움직임) - 「검사 실행」 대신 실제로 푸는 명령 한 줄(ORB-328 6) */}
                    {x.fix === "none" && (
                      <span className="mt-1 block text-xs text-muted-foreground" data-testid="target-moved-step">
                        변경 branch 에서 합친 새 커밋 만들기: <code className="font-mono">git merge {branch}</code>
                      </span>
                    )}
                  </span>
                  {fixFor(x.code, x.fix) !== null && <span className="shrink-0">{fixFor(x.code, x.fix)}</span>}
                </li>
              ))}
            </ul>
          )}
          {/* 지원용 코드는 이유 줄 옆이 아니라 접힌 한 줄에 모은다 - 사람 말이 먼저, 코드는 문의할 때만(#436) */}
          {g.explain.length > 0 && (
            <details className="text-xs text-muted-foreground" data-testid="gate-codes">
              <summary className="min-h-6 w-fit cursor-pointer">문의할 때 알려 줄 코드</summary>
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{[...new Set(g.explain.map((x) => x.code))].map((code) => <CodeHint key={code} code={code} />)}</p>
            </details>
          )}
          {g.notes.map((n) => (
            <p key={n} className="text-xs text-pretty text-muted-foreground">
              · {n}
            </p>
          ))}

          {ev && ev.openFindings.length > 0 && (
            <div id="open-findings" className="space-y-2 rounded-lg p-4 ring-1 ring-border">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldAlert className="size-4 text-warn" aria-hidden="true" /> 열린 필수 지적
              </h3>
              {!gate.refreshing && <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="처리 이유(예: 다음 이슈에서 고침 · 의도한 동작)" maxLength={300} aria-label="처리 이유" />}
              <ul className="space-y-2">
                {ev.openFindings.map((f) => (
                  <li key={`${f.reviewId}-${f.findingId}`} className="flex flex-wrap items-center gap-2 text-sm">
                    <Tone tone="bad">필수</Tone>
                    <LongText text={f.text} className="flex-1" />
                    {!gate.refreshing && (["fixed", "accepted"] as const).map((kind) => (
                      <ActionButton
                        key={kind}
                        size="sm"
                        variant="outline"
                        className="rounded-md"
                        disabled={resolveWhy !== null}
                        onAct={() => post(`${base}/findings/resolve`, { reviewId: f.reviewId, findingId: f.findingId, kind, reason: reason.trim() })}
                        confirmTitle={kind === "fixed" ? "'고쳤음'으로 처리할까요?" : "'수용'으로 처리할까요?"}
                        confirm="이 지적을 사람이 처리한 것으로 남겨요. 한 번 남기면 바꿀 수 없어요(AI 리뷰 기록은 그대로 둬요)."
                        confirmLabel="처리"
                        ok="처리했어요"
                        after={() => {
                          setReason("");
                          refresh();
                        }}
                      >
                        {kind === "fixed" ? "고쳤음" : "수용"}
                      </ActionButton>
                    ))}
                  </li>
                ))}
              </ul>
              {!viewer && !gate.refreshing && <Why id="findings-why" why={resolveWhy} className="text-right" />}
            </div>
          )}

          {!gate.refreshing && needsHuman(g) && !nothing && (
            <div className="space-y-2 rounded-lg p-4 ring-1 ring-border">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <UserCheck className="size-4 text-primary" aria-hidden="true" /> 사람 검토 기록
              </h3>
              <p className="text-xs text-pretty text-muted-foreground">AI 리뷰가 없거나 실패했으면, 직접 읽고 남긴 검토 기록이 리뷰를 대신해요. 승인은 따로 - 결정 카드에 답하고 적용해야 해요.</p>
              <Input value={scope} onChange={(e) => setScope(e.target.value)} maxLength={200} aria-label="확인한 범위" />
              <div className="flex flex-wrap justify-end gap-2">
                {(["approve", "reject"] as const).map((v) => (
                  <ActionButton
                    key={v}
                    size="sm"
                    variant={v === "approve" ? "outline" : "destructive"}
                    className="rounded-md"
                    disabled={scope.trim() === "" || why !== null || (v === "approve" && approveWhy !== null)}
                    title={viewer ? undefined : why ?? (v === "approve" && approveWhy !== null ? approveWhy : undefined)}
                    aria-describedby={viewerReasonId}
                    freeze={seenNow}
                    changed={changed}
                    onAct={(f) => (f === null ? stale() : guard(f, post(`${base}/human-review`, humanReviewBody(f, v, scope.trim()))))}
                    confirmTitle={v === "approve" ? "검토함(승인)으로 남길까요?" : "거절 검토로 남길까요?"}
                    confirm={v === "approve" ? "이 tree·정책을 직접 읽었다는 사람의 검토 기록이에요(리뷰를 대신해요 - merge 승인은 결정 카드로). 변경 내용(tree)이 바뀌면 효력이 없어져요." : "거절 기록은 이 tree 의 merge 를 막아요. 뒤집으려면 같은 사람이 더 늦게 승인해야 해요."}
                    confirmLabel="기록"
                    danger={v === "reject"}
                    ok="검토 기록을 남겼어요"
                    after={refresh}
                  >
                    {v === "approve" ? "검토함으로 기록" : "거절로 기록"}
                  </ActionButton>
                ))}
              </div>
              {why !== null ? (
                !viewer && <Why why={why} className="text-right" />
              ) : (
                approveWhy !== null && (
                  <p className="flex flex-wrap items-center justify-end gap-2 text-xs text-pretty text-muted-foreground" data-testid="human-needs-check">
                    {approveWhy}
                    {/* 대상 가지가 움직였으면 같은 tree 를 다시 검사해도 안 풀린다 - 「검사 실행」을 붙이지 않는다(ORB-328 6) */}
                    {ev?.check.targetMoved !== true && fixes.check}
                  </p>
                )
              )}
            </div>
          )}

          {ev && ev.humanReviews.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold">남긴 사람 검토</h3>
              <ul className="divide-y divide-border/50">
                {ev.humanReviews.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <Tone tone={h.verdict === "reject" ? "bad" : h.fresh ? "ok" : "muted"}>
                      <span aria-hidden="true">{h.verdict === "reject" ? "✕" : "✓"}</span>
                      {h.verdict === "reject" ? "거절" : "검토함"}
                    </Tone>
                    <span className="min-w-0 truncate text-sm" title={h.reviewer}>{h.reviewer}</span>
                    {h.selfReview && <Tone tone="info">자기 변경 검토</Tone>}
                    {!h.fresh && <Tone tone="muted">오래됨</Tone>}
                    <When iso={h.at} className="ml-auto text-xs" />
                  </li>
                ))}
              </ul>
            </div>
          )}
    </>
  );

  return (
    <section id="merge-gate" tabIndex={-1} className="min-w-0" aria-label="merge 게이트">

      <div className="min-w-0 space-y-5">
        {!decisionHere && <div className="[&_ol]:flex-wrap [&_li]:min-w-fit [&_li]:shrink-0"><ActionProgress steps={[{key:"decision",label:"1 결정"},{key:"merge",label:"2 merge"},{key:"push",label:"3 push"},{key:"deploy",label:"4 배포"}]} current={pushed!==null&&pushed===(merged?.newOid??last?.newOid)?"deploy":merged||last?"push":g.evidence?.decision.effective?"merge":"decision"}/></div>}
        <div className="flex flex-wrap items-start gap-3">
          <Mascot seed="merge-gate" system mood={pass || merged ? "idle" : "waiting"} size={44} />
          <div className="min-w-0 flex-[1_1_16rem]">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground">
              merge 게이트 · merge 직전에 다시 판정해요
              {gate.refreshing && (
                <span className="ml-2 font-normal" role="status" data-testid="gate-refreshing">
                  다시 확인 중…
                </span>
              )}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h2 className="text-base leading-snug font-semibold">{merged || settling ? "합쳤어요" : pass ? "합쳐도 돼요" : nothing ? "합칠 것이 없어요" : "아직 합치면 안 돼요"}</h2>
              <StateBadge k={merged || settling ? "succeeded" : pass ? "PASS" : "HOLD"} />
            </div>
            {merged ? (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>이 변경은 {branch} 에 들어갔어요 · merge 커밋</span>
                <IdChip id={merged.newOid} max="7rem" />
                <When iso={merged.at} className="text-xs" />
              </div>
            ) : (
              <p className="mt-1 text-xs text-pretty text-muted-foreground">자동 merge 는 없어요. 사람이 눌러야만 합쳐지고, 그 사이 무엇이든 바뀌면 merge 하지 않아요.</p>
            )}
          </div>
          {targetSelect}
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-muted-foreground">
          <Labeled label={`${branch} 끝`}><IdChip id={g.targetOid} max="7rem" /></Labeled>
          <Labeled label="끝 커밋" className="ml-1"><IdChip id={g.head} max="7rem" /></Labeled>
          <Labeled label="시작 커밋" className="ml-1"><IdChip id={g.base} max="7rem" /></Labeled>
          <Labeled label="합친 결과" className="ml-1">{g.resultTree ? <IdChip id={g.resultTree} max="7rem" /> : <Tone tone="warn">모름</Tone>}</Labeled>
        </div>

        {merged ? (
          <details className="rounded-lg p-4 ring-1 ring-border">
            <summary className="min-h-6 cursor-pointer text-sm font-semibold text-pretty">합친 뒤에 남은 안내 {g.explain.length}개 - 이미 합친 변경이라 다시 합칠 수 없어요</summary>
            <div className="mt-3 space-y-5">{warnings}</div>
          </details>
        ) : nothing ? (
          <>
            <Notice tone="info" icon={<CircleCheck className="size-4" />}>
              <b>합칠 것이 없어요</b>. {endCommitInTargetText(branch)} 검사·리뷰를 다시 하지 않아도 돼요. 새 커밋이 오면 그 변경으로 다시 판정해요.
            </Notice>
            <details className="rounded-lg p-4 ring-1 ring-border" data-testid="nothing-to-merge">
              <summary className="min-h-6 cursor-pointer text-sm font-semibold text-pretty">판정에 남은 안내 {g.explain.length}개 - 합칠 것이 없어 풀지 않아도 돼요</summary>
              <div className="mt-3 space-y-5">{warnings}</div>
            </details>
          </>
        ) : (
          warnings
        )}

        {refused && (
          <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
            <b>판정을 다시 확인해야 해요</b> - {refused.text}
            <span className="mt-2 block">
              <Button type="button" size="sm" variant="outline" className="rounded-md" disabled={gate.refreshing} onClick={() => { updateRefusal(refused && { ...refused, until: gate.data }); refresh(); }}>
                판정 다시 읽기
              </Button>
            </span>
          </Notice>
        )}

        {/* 합칠 것이 없으면 '병합하면 그 폴더도 맞춰요' 안내가 필요 없다(ORB-328 1) */}
        {g.checkedOut && !merged && !nothing && (
          <Notice tone={g.checkedOut.clean ? "info" : "warn"} icon={<span aria-hidden="true">{g.checkedOut.clean ? "↻" : "▲"}</span>}>
            {g.checkedOut.clean ? (
              <>
                <b>{branch}</b> branch 가 다른 작업 폴더에 열려 있어요. merge 하면 그 폴더도 새 커밋으로 맞춰요.
              </>
            ) : (
              <>
                <b>{branch}</b> branch 를 체크아웃한 작업 폴더에 커밋 안 한 변경이 있어요 - 정리하기 전에는 merge 하지 않아요(작업 트리는 건드리지 않아요).
              </>
            )}
            <span className="mt-1 block truncate font-mono text-xs" title={g.checkedOut.path}>
              {g.checkedOut.path}
            </span>
          </Notice>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4" data-repo-action="merge">
          <span className="mr-auto text-xs text-muted-foreground">
            판정 <span className="font-mono">{short(g.gateHash.replace("sha256:", ""), 12)}</span>
          </span>
          {/* 결정 권한이 없으면 병합 버튼을 숨기고 이유 한 줄(ORB-244). */}
          {why === null && !decisionHere && (
          <ActionButton
            className="rounded-md px-6"
            disabled={!mergeReady}
            variant="outline"
            busyLabel="merge 중…"
            progressing={merging}
            freeze={mergeSeen}
            changed={mergeChanged}
            staleNote={<>카드가 바뀌어서 멈췄어요. {gateChangedText(g)}</>}
            onAct={f => {
              if (f === null) return stale();
              if (mergeChanged(f)) return Promise.reject(new Error(`카드가 바뀌어서 멈췄어요. ${gateChangedText(g)}`));
              if (!canSubmitMerge(g, false, settling)) return stale();
              return withMergeRequest(base, f, () => guard(f, post<MergeResult>(`${base}/merge`, mergeBody(f)), true));
            }}
            confirmTitle={`${branch} 에 합칠까요?`}
            confirm={`끝 커밋(${short(g.head, 10)})을 ${branch} 에 합쳐요(merge 커밋을 새로 만들어요). 누르면 서버가 판정을 다시 하고, 그 사이 바뀌었으면 합치지 않아요.`}
            confirmLabel="merge"
            ok={(r) => `merge 했어요 - ${branchName(r.targetRef)} ← ${short(r.newOid, 10)}`}
            after={(r) => {
              setLast(r);
              onMerged?.(r);
              refresh();
            }}
            title={mergeReady ? "판정 통과 - 사람이 눌러야 합쳐져요" : undefined}
          >
            <GitMerge /> merge
          </ActionButton>
          )}
          {why !== null ? (
            !viewer && <Why why={why} className="basis-full text-right" />
          ) : (
            !mergeReady && !merged && (
              <p className="basis-full text-right text-xs text-pretty text-muted-foreground" data-testid="merge-off">
                {/* 합칠 것이 없으면 '보류 이유를 풀라'고 하지 않는다 - 위 '풀지 않아도 돼요'와 같은 말(ORB-328 1~4) */}
                {merging ? MERGING_TEXT : mergeInProgress ? MERGE_IN_PROGRESS_TEXT : settling ? "merge를 마쳤어요. 새 판정을 기다려요." : gate.refreshing ? "새 판정을 기다려요." : nothing ? nothingMergeText(branch) : MERGE_OFF_TEXT}
              </p>
            )
          )}
        </div>

        {merged && !last && pushed === null && <NextUp />}
        {last && (
          <Notice tone="ok" icon={<CircleCheck className="size-4" />}>
            <b>merge 했어요</b> - {branchName(last.targetRef)} branch 가 <span className="font-mono">{short(last.oldOid, 10)}</span> → <span className="font-mono">{short(last.newOid, 10)}</span> 로 바뀌었어요.
            {last.syncedWorktree && <span className="block text-xs">작업 폴더도 맞췄어요: {last.syncedWorktree}</span>}
          </Notice>
        )}

        {last && pushed === null && <NextUp />}
        {/* push 가 끝났거나 이미 올라가 있으면(PushBox 가 알린 커밋) push 안내를 하지 않는다 - 맨 위 띠의 '원격 branch에 커밋이 올라가 있어요'와 엇갈리지 않게(#436) */}
        {why === null && (merged || last) && pushed !== (merged?.newOid ?? last?.newOid) && <p className="text-sm">다음: push 미리 보기를 읽고 원격으로 올려 주세요. <Button type="button" variant="link" size="sm" onClick={()=>focusSection("repo-push")}>push 칸으로</Button></p>}

        {canShowPush(g, last) && <PushBox key={`${base}:${merged?.newOid??last?.newOid??""}`} base={base} projectId={g.projectId} mergeSha={merged?.newOid??last?.newOid??null} viewerReasonId={viewerReasonId} onPushed={(sha) => { setPushed(sha); onPushed?.(sha); }} onPushReady={onPushReady} onPushBusy={onPushBusy}/>}

        <div>
          <h3 className="mb-2 text-sm font-semibold">최근 merge</h3>
          {g.recentMerges.length === 0 ? (
            <EmptyState compact title="아직 Orbit 으로 합친 적 없어요" />
          ) : (
            <ul className="divide-y divide-border/50">
              {g.recentMerges.map((m) => (
                <li key={m.newOid} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <StateBadge k="succeeded" text="합침" />
                  <span className="text-sm">{branchName(m.targetRef)}</span>
                  <IdChip id={m.newOid} max="7rem" />
                  <When iso={m.at} className="ml-auto text-xs" />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

// 병합 뒤 원격 push(ORB-199) - 병합을 끝낸 상태에서만 그린다. 누르면 서버 미리 보기(원격·주소·브랜치·commit)를 읽고,
// 확인창에서 [push] 를 눌러야 그 미리 보기의 지문(viewHash)으로만 보낸다. 미리 보기는 원격을 읽으므로 화면이 저절로 다시 읽지 않는다.
// 결정 권한(전체 owner·프로젝트 owner·approver)이 없으면 버튼을 끄고 이유를 보인다(ORB-208, 표시용 - 서버가 다시 검사한다).
function PushBox({ base, projectId, mergeSha, viewerReasonId, onPushed, onPushReady, onPushBusy }: { base: string; projectId: string; mergeSha: string | null; viewerReasonId?: string; onPushed:(sha:string|null)=>void; onPushReady?: (ready: boolean) => void; onPushBusy?: (busy: boolean) => void }) {
  const pending = useRef(false);
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const members = useApi<{ members: ProjectMember[] }>(session && !owner ? `/api/projects/${enc(projectId)}` : null);
  const viewer = session?.person.role === "viewer";
  const decide = viewer ? false : canDecideProject(session?.person ?? null, members.data?.members);
  const [preview, setPreview] = useState<PushPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PushResult | null>(null);
  const load = () => {
    if (pending.current) return Promise.resolve();
    pending.current = true;
    setLoading(true);
    setPreview(null);
    setError(null);
    setResult(null);
    // 원격을 다시 읽는 동안·못 읽으면·다른 상태면 예전 '올라가 있어요'를 지운다 - 새 미리 보기가 같은 사실을 말할 때만 다시 올린다(RV3-B3)
    onPushed(null);
    return get<PushPreview>(`${base}/push`)
      .then(p => {
        setPreview(p);
        if (p.ok && p.state === "up-to-date" && p.sha !== null) onPushed(p.sha);
      }, (e: Error) => { setError(e.message); throw e; })
      .finally(() => { pending.current = false; setLoading(false); });
  };
  // 칸을 처음 열면 한 번 읽는다. SSE 갱신 때 원격을 반복 조회하지 않는다.
  useEffect(() => { if(decide===true)void load().catch(()=>{}); }, [base, decide]);
  const p = preview;
  const previewWait = "push할 원격과 branch를 확인하고 있어요.";
  const pushedSha = result?.sha ?? (p?.ok && p.state === "up-to-date" ? p.sha : null);
  const sameMerge = pushedSha !== null && pushedSha === mergeSha;
  const ready = p?.state === "ready" && canPush(p) && decide === true && !loading && !pushing;
  useEffect(() => { onPushReady?.(ready); return () => onPushReady?.(false); }, [ready, onPushReady]);
  return (
    <div id="repo-push" tabIndex={-1} className="space-y-3 rounded-lg p-4 ring-1 ring-border" aria-label="원격 push">
      <div className="flex flex-wrap items-center gap-3 [&>p]:text-right">
        <h3 className="mr-auto flex items-center gap-2 text-sm font-semibold">
          <Upload className="size-4 text-primary" aria-hidden="true" /> 원격으로 push
        </h3>
        <ActionButton size="sm" variant="outline" className="rounded-md" progressing={false} disabled={loading || pushing || decide !== true} disabledReason={pushing ? "push 중이에요. 끝나면 다시 읽을 수 있어요." : loading ? previewWait : !viewer && decide !== true ? NO_DECIDE_PUSH : null} aria-describedby={viewerReasonId} onAct={load}>
          {p ? "미리 보기 다시 읽기" : "원격으로 push"}
        </ActionButton>
      </div>
      {decide === true && !p && !result && !loading && !error && <p role="status" className="text-xs text-muted-foreground">push 할 원격 정보를 아직 읽지 않았어요. 「원격으로 push」를 눌러 미리 보기를 읽어 주세요.</p>}
      <p className="text-xs text-pretty text-muted-foreground">자동으로 올리지 않아요. 강제 push 는 하지 않고, 원격이 앞서 있으면 올리지 않아요. 인증은 이 PC 의 git 설정을 그대로 써요. 저장소의 pre-push 훅은 실행하지 않아요. git-lfs·사용자 정의 전송·저장소별 ssh 명령을 쓰는 저장소는 터미널에서 올려 주세요.</p>
      {error && (
        <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
          미리 보기를 읽지 못했어요 - {error}
        </Notice>
      )}
      {p && p.state === "refused" && (
        <Notice tone="warn" icon={<ShieldAlert className="size-4" />}>
          <b>push 할 수 없어요</b> - {p.reason}
          <CodeHint code={p.code} className="ml-2" />
        </Notice>
      )}
      {p && p.state !== "refused" && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">원격</dt>
          <dd className="min-w-0 truncate font-mono" title={p.url ?? ""}>{p.remote} · {p.url}</dd>
          <dt className="text-muted-foreground">브랜치</dt>
          <dd className="font-mono">{p.branch ? branchName(p.branch) : "?"}</dd>
          <dt className="text-muted-foreground">commit</dt>
          <dd className="font-mono">{short(p.sha, 7)}</dd>
        </dl>
      )}
      {p && p.state === "up-to-date" && (
        <Notice tone="ok" icon={<CircleCheck className="size-4" />}>
          이미 올라가 있어요 - 원격 {p.branch ? branchName(p.branch) : ""} branch 가 이 commit 이에요.
        </Notice>
      )}
      {!viewer && p && p.state === "ready" && (
        <div className="flex justify-end" data-repo-action="push">
          <ActionButton
            className="rounded-md px-6"
            variant="outline"
            busyLabel="push 중…"
            onBusyChange={(busy) => { setPushing(busy); onPushBusy?.(busy); }}
            disabled={loading || pushing || !canPush(p) || decide !== true}
            disabledReason={decide !== true ? null : "미리 보기를 다시 읽어 주세요"}
            freeze={() => p}
            onAct={(f) => {
              const body = pushBody(f);
              return body === null ? Promise.reject(new Error("미리 보기를 다시 읽어 주세요")) : post<PushResult>(`${base}/push`, body);
            }}
            confirmTitle={`원격 ${p.remote}${ro(p.remote)} push 할까요?`}
            confirm={`commit ${short(p.sha, 7)}${josa(short(p.sha, 7), "을", "를")} 원격 ${p.remote}(${p.url}) 의 ${p.branch ? branchName(p.branch) : ""} 브랜치로 push 해요. 누르면 서버가 원격을 다시 읽고, 미리 보기와 달라졌거나 원격이 앞서 있으면 push 하지 않아요.`}
            confirmLabel="push"
            ok={(r) => pushResultText(r)}
            after={(r) => {
              setResult(r);
              setPreview(null);
              onPushed(r.sha);
            }}
          >
            <Upload /> push
          </ActionButton>
        </div>
      )}
      {result && (
        <Notice tone="ok" icon={<CircleCheck className="size-4" />}>
          {pushResultText(result)}
        </Notice>
      )}
      {sameMerge && <NextUp />}
      {pushedSha !== null && !sameMerge && <p className="text-sm">이 push는 화면에 열린 merge와 다른 커밋이에요. 해당 merge 화면에서 다음 단계를 확인해 주세요.</p>}
      {sameMerge && <p className="text-sm">다음: 배포 카드를 받아 주세요. <Button type="button" variant="link" size="sm" onClick={()=>openDeployForm()}>배포 칸으로</Button></p>}
      {sameMerge && p?.state === "up-to-date" && <p className="text-xs text-pretty text-muted-foreground">배포 카드가 커밋이 원격에 없다고 하면, 저장소 폴더의 터미널에서 <code>git fetch {p.remote}</code>{ro(p.remote)} 원격 정보를 갱신한 뒤 새 배포 카드를 받아 주세요.</p>}
    </div>
  );
}
