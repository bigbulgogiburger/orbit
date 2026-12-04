import { Mascot } from "./mascot";
import type { ActivityRun } from "@/lib/activity";
import { UNKNOWN_STAGE, type ActivityViewState } from "@/lib/activity-view";

export type OrbitStep = { label: string; state: "done" | "now" | "next" | "fail" | "wait" | "skip" };
export type OrbitTrackProps = {
  steps: readonly OrbitStep[];
  variant?: "track" | "labels" | "mini";
  size?: 18 | 22 | 26;
  agent?: ActivityRun["agent"];
  live?: ActivityViewState;
  /** 도는 중인데 지금 단계가 없을 때의 글(activityView 의 stage - 시작 직후는 '단계를 읽는 중이에요', ORB-537-6). 없으면 UNKNOWN_STAGE. */
  noStage?: string;
};

export function OrbitTrack({ steps, variant = "track", size = 22, agent, live, noStage: runningNoStage }: OrbitTrackProps) {
  const ended = live === "ended" || live === "failed" || live === "cancelled" || live === "held" || live === "waiting";
  const noStage = ended ? "단계 기록 없음" : runningNoStage ?? UNKNOWN_STAGE;
  // 실행 줄은 궤도 옆에 현재 단계 글을 이미 보여 줘요.
  if (steps.length === 0 && variant === "track" && live !== undefined && !ended) return null;
  if (steps.length === 0) return <span className="ot-single">{noStage}</span>;
  if (steps.length === 1 && variant !== "mini") {
    return <span className="ot-single">{steps[0]!.label} 한 단계만 하는 실행</span>;
  }
  const current = steps.findIndex(step => step.state === "now" || step.state === "fail" || step.state === "wait");
  const completed = steps.findLastIndex(step => step.state === "done");
  const index = current < 0 ? completed : current;
  const fill = steps.length > 1 ? Math.round(100 * Math.max(0, index) / (steps.length - 1)) : 0;
  const label = index < 0 ? noStage : `진행 ${index + 1}/${steps.length} · ${steps[index]!.label}`;
  const labels = variant === "labels";
  const decorative = index < 0 && live !== undefined && !labels && !ended;

  if (variant === "mini") {
    return <span className="ot-mini" role={decorative ? undefined : "img"} aria-label={decorative ? undefined : label} aria-hidden={decorative || undefined} data-live={live}>
      {steps.map((step, i) => <span key={i} className="ot-mini-node" data-s={step.state} aria-hidden="true" />)}
    </span>;
  }

  return <span className={labels ? "orbit-track orbit-track--labels" : "orbit-track"} role={decorative ? undefined : "img"} aria-label={decorative ? undefined : label} aria-hidden={decorative || undefined} data-fill={fill}>
    <span className="ot-fill" />
    {steps.map((step, i) => <span className="ot-step" key={i}>
      <span className="ot-node" data-s={step.state}>
        {step.state === "now" && (agent
          ? <Mascot seed={agent.id} look={agent.look} size={size} mood={live === "active" ? "working" : live === "unknown" ? "unknown" : "idle"} />
          : <span className="ot-current" />)}
      </span>
      {labels && <span className="ot-label" data-current={i === current}>{step.label}</span>}
    </span>)}
  </span>;
}
