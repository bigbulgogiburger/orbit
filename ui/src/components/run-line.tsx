import { CircleAlert, FileText, MessageSquare, Pencil, Play, SlidersHorizontal, Terminal } from "lucide-react";
import { useActivityClock } from "@/hooks/use-activity";
import type { ActivityStage } from "@/lib/activity";
import { activityView, activityViewKey, activityWhat, activityWho } from "@/lib/activity-view";
import { UNKNOWN_RESULT, type DelegateResult } from "@/lib/run-text";
import { collapseWorkTitle } from "@/lib/work-title";
import { ActivityTimeText, LivePulse, type LivePulseProps } from "./live-pulse";
import { Mascot } from "./mascot";
import { OrbitTrack, type OrbitStep } from "./orbit-track";

const delegateSteps = [
  ["brain", "모델"], ["check", "검사"], ["review", "리뷰"], ["card", "결정 카드"], ["human", "사람"],
] as const;
const activityIcon = { start: Play, read: FileText, write: Pencil, command: Terminal, tool: SlidersHorizontal, text: MessageSquare, error: CircleAlert };

/** 지나간 검사 · 리뷰 단계는 결과대로 칠해요(ORB-483) - 통과(리뷰는 마침)만 done, 결과를 모르면 확인 전 모양(next). */
function passedStep(key: (typeof delegateSteps)[number][0], label: string, result: DelegateResult): OrbitStep {
  if (key === "check") {
    return result.check === "pass" ? { label, state: "done" } : result.check === "fail" ? { label: "검사 실패", state: "fail" } : { label, state: "next" };
  }
  if (key === "review") {
    return result.review === "done" ? { label, state: "done" } : result.review === "fail" ? { label: "리뷰 못 마침", state: "fail" }
      : result.review === "none" ? { label: "리뷰 안 함", state: "skip" } : { label, state: "next" };
  }
  return { label, state: "done" };
}

export function runOrbitSteps(kind: string, stage: ActivityStage | null, state: ReturnType<typeof activityView>["state"], result: DelegateResult = UNKNOWN_RESULT): OrbitStep[] {
  if (kind === "delegate") {
    const index = state === "waiting" ? 4 : state === "ended" ? 3 : delegateSteps.findIndex(([key]) => key === stage);
    return delegateSteps.map(([key, label], i): OrbitStep => i < index || (i === index && state === "ended") ? passedStep(key, label, result) : {
      label,
      state: i > index ? "next" : state === "waiting" ? "wait" : state === "failed" ? "fail"
        : state === "held" || state === "cancelled" ? "skip" : "now",
    });
  }
  if (kind === "review" || stage === "diagnosis") {
    return [{
      label: kind === "review" ? "리뷰" : "진단",
      state: state === "ended" ? "done" : state === "failed" ? "fail" : "now",
    }];
  }
  return [];
}

export type RunLineProps = LivePulseProps & { variant?: "band" | "row" | "mini" | "hero" };

export function RunLine({ run, variant = "band", ...options }: RunLineProps) {
  const { connected } = options;
  useActivityClock(now => activityViewKey(run, now, connected));
  const view = activityView(run, Date.now(), options);
  if (!view.visible) return null;
  const name = activityWho(run);
  const project = run.project?.name;
  const issue = collapseWorkTitle(activityWhat(run));
  const steps = run.status !== "running" && run.stage === null && view.state !== "waiting" ? [] : runOrbitSteps(run.kind, run.stage, view.state);
  const props = { run, ...options };
  const orb = (size: number) => <span className="rl-orb">
    <Mascot seed={run.agent?.id ?? "orbit"} look={run.agent?.look} mood={view.mood} size={size} />
  </span>;
  const track = (steps.length > 0 || run.status === "running") && <OrbitTrack steps={steps} variant={variant === "hero" ? "labels" : "track"}
    agent={run.agent} live={view.state} size={variant === "hero" ? 26 : variant === "row" ? 18 : 22} />;
  const dots = steps.length > 0 && <OrbitTrack steps={steps} variant="mini" live={view.state} />;

  if (variant === "mini") {
    const staticText = ["unknown", "waiting", "ended", "failed", "cancelled", "held"].includes(view.state);
    return <span className="run-line run-line--mini">
      {orb(24)}
      <span className="rl-who">
        <span className="rl-name">{name}</span>
        <span className="rl-sub">{dots}{staticText ? <>{view.mark && <span aria-hidden="true">{`${view.mark} `}</span>}{view.mini}</> : <ActivityTimeText {...props} field="mini"
          spoken={view.state === "quiet" ? "지금은 조용해요." : view.state === "long-quiet" ? "오랫동안 조용해요." : view.main} />}</span>
      </span>
    </span>;
  }

  const Icon = view.last.kind === null ? null : activityIcon[view.last.kind];
  const lastIsDuration = view.state === "waiting" || view.state === "ended";
  const needsNext = variant === "band" && (view.state === "failed" || view.state === "held");
  const now = <span className="rl-now">
    {(view.stage !== null || dots) && <span className="rl-stage" title={view.stage ?? undefined}>
      {view.stage}
      {variant === "band" && <span className="rl-track-inline">{dots}
        {view.stageElapsed && <>· <ActivityTimeText {...props} field="stageElapsed" /></>}
      </span>}
    </span>}
    {!lastIsDuration && <span className="rl-last" data-error={view.last.kind === "error" || undefined}>
      {Icon && <Icon size={14} aria-hidden="true" />}
      {view.last.target ? <span className="rl-verb">{view.last.text}</span>
        : <span>{view.last.text}</span>}
      {view.last.target && <span className="rl-target" title={view.last.target}>{view.last.target}</span>}
    </span>}
    {needsNext && <span className="rl-next">{run.issue ? "이슈 보기" : "실행 기록 보기"} →</span>}
  </span>;
  const pulse = <span className="rl-pulse"><LivePulse {...props} hideSub={needsNext} /></span>;

  if (variant === "row") return <span className="run-line run-line--row"><span className="rl-track">{track}</span>{now}{pulse}</span>;
  const who = <span className="rl-who">
    <span className="rl-name">
      <span title={name}>{name}</span>
      {project && <span className="rl-project" title={project}>{project}</span>}
    </span>
    <span className="rl-issue" title={issue}>{issue}{project && <> <span className="rl-project-inline">· {project}</span></>}</span>
  </span>;
  if (variant === "hero") return <span className="run-line run-line--hero">
    {orb(40)}{who}<span className="rl-track">{track}</span>{now}{pulse}
  </span>;

  const href = run.issue ? `#/work/${encodeURIComponent(run.issue.id)}` : `#/runs?run=${encodeURIComponent(run.id)}`;
  return <a href={href} className="run-line run-line--band">{orb(32)}{who}<span className="rl-track">{track}</span>{now}{pulse}</a>;
}
