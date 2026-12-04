import { CircleStop, History } from "lucide-react";
import type { ReactNode } from "react";
import { useActivityClock } from "@/hooks/use-activity";
import { usePermit } from "@/hooks/use-permit";
import { enc, post } from "@/lib/api";
import { activityRunResult, activityView, activityViewKey, type ActivityRecord } from "@/lib/activity-view";
import { WHY_VIEWER } from "@/lib/permissions";
import { bumpChange } from "@/lib/store";
import { ActionButton, StatusStrip, Why } from "./common";
import { ActivityStatus, ActivityTimeText, LivePulse, type LivePulseProps } from "./live-pulse";
import { Mascot } from "./mascot";
import { OrbitTrack } from "./orbit-track";
import { runOrbitSteps } from "./run-line";
import { Button } from "./ui/button";
import "./issue-activity.css";

type LiveStripProps = LivePulseProps & {
  /** True only when the matching execution record says the daemon can stop this run. */
  live?: boolean;
  reload?: () => void;
  reviewHref?: string;
  receipt?: ReactNode;
  onReassign?: () => void;
  reassignDisabledReason?: string | null;
  /**
   * 화면이 viewer 이유(WHY_VIEWER)를 위에 한 번 그렸으면 그 줄의 id(ORB-537-10). 주어졌고 이 줄의 권한 이유가 WHY_VIEWER 이면
   * 이유 글을 또 그리지 않고 꺼진 버튼이 그 줄을 aria-describedby 로 가리킨다. 없으면 지금처럼 버튼 곁에 이유.
   */
  viewerWhyId?: string;
  /** 같은 실행의 실행 기록(ORB-536-1). badge 를 따로 안 주면 이것으로 표지를 정한다 - 없거나 못 읽었으면 결과 확인 전. */
  record?: ActivityRecord | null;
};

const startTime = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function RunElapsed({ run }: Pick<LivePulseProps, "run">) {
  const started = Date.parse(run.startedAt ?? "");
  const elapsed = useActivityClock(now => {
    const seconds = Math.floor((now - started) / 1000);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return seconds < 60 ? seconds + "초" : Math.floor(seconds / 60) + "분 " + (seconds % 60) + "초";
  });
  if (elapsed === null) return null;
  return <span className="tabular-nums" aria-hidden="true"> · 모두 {elapsed}째</span>;
}

function StripSentence(props: LivePulseProps) {
  const view = activityView(props.run, Date.now(), props);
  const main = useActivityClock(now => activityView(props.run, now, props).detail.main);
  const target = view.state === "active" ? view.last.target : null;
  const reason = useActivityClock(now => {
    const snapshot = activityView(props.run, now, props);
    const sub = snapshot.detail.sub;
    return sub && snapshot.state === "active" && target ? sub.slice(0, -(target.length + 1)) : sub;
  });
  return <p className="ls-say"><strong>{main}</strong>{" "}
    <span className="text-muted-foreground">{reason}{target && <> <span className="issue-activity-target">{target}</span></>}</span>
  </p>;
}

export function LiveStrip({ run, connected, outcome, badge, live, reload, reviewHref, receipt, onReassign, reassignDisabledReason, viewerWhyId, record: runRecord }: LiveStripProps) {
  const permit = usePermit();
  useActivityClock(now => activityViewKey(run, now, connected));
  const props = { run, connected, outcome, badge: badge ?? activityRunResult(runRecord).badge };
  const view = activityView(run, Date.now(), props);
  const runHref = "#/runs?run=" + enc(run.id);
  const record = <Button asChild size="sm" variant="outline"><a href={runHref}><History aria-hidden="true" /> 실행 기록</a></Button>;
  const why = permit.why("decide", run.project?.id ?? null);
  // 화면 위의 viewer 한 줄을 가리킬 때는 이 줄에서 같은 이유를 다시 쓰지 않는다(ORB-537-10) // GUARD:orb537-viewer-once
  const pointsAtViewer = (reason: string | null | undefined) => viewerWhyId !== undefined && reason === WHY_VIEWER;

  if (run.status !== "running") {
    if (view.state === "failed" && outcome === "orphaned") {
      const disabledReason = why ?? reassignDisabledReason;
      const viewer = pointsAtViewer(disabledReason);
      return <StatusStrip tone="bad" label="끊김" icon="✕" action={onReassign ? <>
        <Button type="button" size="sm" onClick={onReassign} disabled={Boolean(disabledReason)} aria-describedby={viewer ? viewerWhyId : undefined}>다시 위임하기</Button>
        {!viewer && <Why why={disabledReason} />}
      </> : record}>
        <strong>이 실행은 끊겼어요.</strong> Orbit 이 다시 켜지면서 모델과 연결이 끊겼어요. 이슈는 할 일로 돌아갔어요.
      </StatusStrip>;
    }
    const waiting = view.state === "waiting";
    return <div className="min-w-0 space-y-2">
      {/* 끝난 상태의 이름 · 기호 · 색은 실행 기록과 같은 표에서(ORB-536-1) - 기호는 view.mark 하나만(StatusStrip 이 tone 기호를 또 붙이지 않게) */}
      <StatusStrip tone={view.tone ?? "warn"} icon={view.mark ?? undefined}
        label={waiting ? "검토 중" : view.main}
        action={waiting && reviewHref ? <Button asChild size="sm"><a href={reviewHref}>바뀐 내용 보고 정하기</a></Button> : record}>
        {waiting ? <><strong>에이전트가 일을 끝냈어요.</strong> 바뀐 내용을 보고 정해 주세요.</> : view.sub}
      </StatusStrip>
      {receipt}
    </div>;
  }

  const started = Date.parse(run.startedAt ?? "");
  const stopWhy = why ?? (live === true ? null : "이 실행은 여기서는 멈출 수 없어요.");
  const name = run.agent?.name ?? "이름 모름";
  const steps = runOrbitSteps(run.kind, run.stage, view.state);
  const stopViewer = pointsAtViewer(stopWhy);
  return <section className="live-strip" aria-label="실행 상태">
    <ActivityStatus runs={[run]} connected={connected} />
    <div className="ls-top">
      <Mascot className="ls-orb" seed={run.agent?.id ?? "orbit"} look={run.agent?.look} mood={view.mood} size={40} />
      <div className="ls-who">
        <p className="ls-title">{name}{view.state === "unknown" ? "의 실행이에요" : " 가 일하는 중이에요"}</p>
        <p className="ls-sub">
          {run.project?.name}
          {Number.isFinite(started) && started <= Date.now() && <>
            {run.project?.name && " · "}<time dateTime={new Date(started).toISOString()}>{startTime.format(started)}</time> 시작
            <RunElapsed run={run} />
          </>}
        </p>
      </div>
      <div className="ls-pulse">
        <LivePulse {...props} />
        {view.stageElapsed && <span className="ls-mobile-time"><ActivityTimeText {...props} field="stageElapsed" /></span>}
      </div>
    </div>
    {/* 단계가 없는 종류는 궤도를 그리지 않는다 - '단계를 확인 못 했어요'가 아니다(ORB-537-6). 위임의 단계 틈은 읽는 중 글 */}
    {steps.length > 0 && <OrbitTrack steps={steps} variant="labels" size={26} agent={run.agent} live={view.state} noStage={view.stage ?? undefined} />}
    <StripSentence {...props} />
    <div className="ls-actions">
      {record}
      {run.kind === "delegate" && <ActionButton
        size="sm"
        variant={view.state === "long-quiet" ? "default" : "outline"}
        danger
        disabled={stopWhy !== null}
        disabledReason={stopViewer ? null : stopWhy}
        aria-describedby={stopViewer ? viewerWhyId : undefined}
        freeze={() => run.id}
        changed={id => run.id !== id || run.status !== "running" || live !== true || why !== null}
        staleNote="실행이 바뀌었어요. 닫고 지금 상태를 확인해 주세요."
        confirmTitle="위임을 멈출까요?"
        confirm="모델에게 멈춤 신호를 보내고 자식 프로세스까지 끝났는지 확인해요. 확인하지 못하면 보류로 남아요. 멈추면 이슈는 할 일로 돌아가고, 다시 위임할 때까지 자동으로 시작하지 않아요."
        confirmLabel="멈추기"
        onAct={id => post<{ settled: boolean; run: { status: string } }>("/api/runs/" + enc(id) + "/cancel", {})}
        ok={result => result.settled && result.run.status === "cancelled"
          ? "멈췄어요" : { text: "실행이 멈췄는지 확인하지 못했어요", tone: "warn" }}
        after={() => { reload?.(); bumpChange(); }}
      >
        <CircleStop aria-hidden="true" /> 멈추기
      </ActionButton>}
    </div>
  </section>;
}
