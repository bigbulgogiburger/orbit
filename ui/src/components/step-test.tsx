import type { ReactNode, Ref } from "react";
import { Check, Circle, LoaderCircle, Minus, X } from "lucide-react";

export type StepTestState = "wait" | "run" | "ok" | "ask" | "fail" | "skip" | "unknown";
export type StepTestRow = {
  step: string;
  label: string;
  subtitle?: ReactNode;
  state: StepTestState;
  ms?: number | null;
  detail?: ReactNode;
  next?: ReactNode;
  action?: ReactNode;
  controls?: ReactNode;
};

const states: Record<StepTestState, string> = {
  wait: "대기", run: "시험 중", ok: "됨", ask: "한 번 확인해 주세요", fail: "막힘", skip: "건너뜀", unknown: "미확인",
};

function StepMark({ state }: { state: StepTestState }) {
  const Icon = state === "ok" ? Check : state === "fail" ? X : state === "run" ? LoaderCircle : state === "skip" ? Minus : Circle;
  const color = state === "ok" ? "bg-ok text-background" : state === "fail" ? "bg-bad text-background"
    : state === "ask" ? "text-primary" : state === "run" ? "text-[var(--live)]" : "text-subtle-foreground";
  return <span aria-hidden className={`grid size-5 shrink-0 place-items-center rounded-full ${color}`}><Icon className="size-3" /></span>;
}

export function StepTest({ rows, listRef, announcement }: {
  rows: readonly StepTestRow[];
  listRef?: Ref<HTMLOListElement>;
  announcement?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="sr-only" role="status">{announcement}</p>
      <ol ref={listRef} tabIndex={-1} aria-label="시험 결과" className="step-test divide-y divide-border rounded-lg border bg-card">
        {rows.map(row => (
          <li key={row.step} data-state={row.state}
            className="grid min-h-11 min-w-0 grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3 py-2.5 data-[state=fail]:bg-bad-soft/70 data-[state=ok]:animate-[line-in_1200ms_var(--ease-out)] motion-reduce:animate-none">
            <StepMark state={row.state} />
            <p className={`text-sm break-words ${row.state === "wait" || row.state === "skip" ? "text-muted-foreground" : "font-medium"}`}>
              {row.label}{row.subtitle && <span className="text-[13px] font-normal text-muted-foreground"> · {row.subtitle}</span>}
              <span className={["run", "skip", "unknown"].includes(row.state) ? "font-normal text-muted-foreground" : "sr-only"}>{` · ${states[row.state]}`}</span>
            </p>
            {row.action ?? (row.ms == null || row.state === "skip" ? null :
              <span className="text-xs text-muted-foreground tabular-nums">{row.ms < 1000 ? `${row.ms}ms` : `${(row.ms / 1000).toFixed(1)}초`}</span>)}
            {(row.detail || row.next || row.controls) && (
              <div className="col-start-2 col-end-4 min-w-0 space-y-1 text-[13px] leading-[18px] break-words text-muted-foreground">
                {row.detail && <div className={row.state === "fail" ? "font-semibold text-bad" : undefined}>{row.detail}</div>}
                {row.next && <div>{row.next}</div>}
                {row.controls && <div className="flex flex-wrap gap-2 pt-1">{row.controls}</div>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
