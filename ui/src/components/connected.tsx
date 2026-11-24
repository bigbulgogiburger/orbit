import type { ReactNode } from "react";
import { Check, Circle, Clock, X } from "lucide-react";

export type ConnectedRow = { label: string; state: "ok" | "unknown" | "wait" | "fail" | "off"; detail: ReactNode };

export function Connected({ title, description, avatar, rows, actions }: {
  title: ReactNode;
  description?: ReactNode;
  avatar?: ReactNode;
  rows: readonly ConnectedRow[];
  actions?: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-5">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {avatar}
        <div className="min-w-0 flex-1 basis-44">
          <h2 tabIndex={-1} className="text-lg font-semibold break-words">{title}</h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      <dl className="divide-y divide-border rounded-lg border bg-card">
        {rows.map(({ label, state, detail }) => {
          const Icon = state === "ok" ? Check : state === "wait" ? Clock : state === "fail" ? X : Circle;
          const status = { ok: "됨", wait: "예정", unknown: "미확인", fail: "막힘", off: "안 씀" }[state];
          return (
            <div key={label} className="grid min-w-0 grid-cols-[20px_minmax(0,1fr)] gap-x-2 gap-y-1 p-3 text-sm min-[560px]:grid-cols-[20px_92px_minmax(0,1fr)]">
              <dt className="col-span-2 flex gap-2">
                <Icon aria-hidden className={`size-5 shrink-0 ${state === "ok" ? "text-ok" : state === "fail" ? "text-bad" : "text-subtle-foreground"}`} />
                <span className="sr-only">{status} </span><span className="font-medium">{label}</span>
              </dt>
              <dd className="col-start-2 min-w-0 break-words text-muted-foreground tabular-nums min-[560px]:col-start-3">{detail}</dd>
            </div>
          );
        })}
      </dl>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
