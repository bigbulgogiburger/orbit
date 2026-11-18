import { Mascot } from "@/components/mascot";

/** 진행 단계만 표시한다. 모르는 단계는 선택하지 않고 퍼센트를 만들지 않는다. */
export function ActionProgress({ steps, current, moving = false, note }: {
  steps: readonly { key: string; label: string }[]; current: string | null; moving?: boolean; note?: string;
}) {
  return <div className="space-y-2 text-xs" role="status">
    <ol className="orb-progress flex items-end gap-1 overflow-x-auto pb-1" aria-label="진행 단계" data-moving={moving}>
      {steps.map((step) => <li key={step.key} aria-current={step.key === current ? "step" : undefined} className="flex min-w-20 flex-1 flex-col items-center gap-1 border-b-2 border-border px-1 pb-2 text-center aria-[current=step]:border-primary aria-[current=step]:text-primary">
        <span className="h-8">{step.key === current && <span className="orb-progress-marker inline-block"><Mascot seed="action-progress" system mood={moving ? "working" : "idle"} size={32}/></span>}</span>
        <span className="whitespace-nowrap">{step.label}</span>
      </li>)}
    </ol>
    {note && <p className="text-pretty text-muted-foreground">{note}</p>}
  </div>;
}
