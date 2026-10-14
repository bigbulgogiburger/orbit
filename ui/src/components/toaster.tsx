// 토스트 — 직접 만든 작은 알림(런타임에 스타일 태그를 꽂는 라이브러리는 CSP 에 막힌다).
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { dismissToast, toastStore, useStore, type Tone } from "@/lib/store";

const ICON: Record<Tone, typeof Info> = { ok: CircleCheck, bad: CircleAlert, info: Info, warn: TriangleAlert };
const COLOR: Record<Tone, string> = { ok: "text-ok", bad: "text-bad", info: "text-primary", warn: "text-warn" };

export function Toaster() {
  const toasts = useStore(toastStore);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-4 sm:w-[380px] sm:px-0">
      {toasts.map((t) => {
        const I = ICON[t.tone];
        return (
          <div
            key={t.id}
            className="toast-in pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-2xl border border-border/60 bg-popover/95 px-4 py-3 text-sm text-popover-foreground shadow-[var(--shadow-lift)] backdrop-blur-md"
          >
            <I className={cn("mt-0.5 size-4 shrink-0", COLOR[t.tone])} aria-hidden="true" />
            <div className="min-w-0 flex-1 text-pretty">{t.text}</div>
            <button type="button" onClick={() => dismissToast(t.id)} className="-mr-1 rounded-md p-0.5 text-muted-foreground hover:text-foreground" aria-label="알림 닫기">
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
