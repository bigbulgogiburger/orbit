// 토스트 — 직접 만든 작은 알림(런타임에 스타일 태그를 꽂는 라이브러리는 CSP 에 막힌다).
// 알림은 아래 버튼의 클릭을 막지 않는다(UAT: 오른쪽 아래 상자가 루틴의 "켜기"를 4초쯤 덮어 클릭이 헛돌았다):
// 상자 본문은 클릭이 그대로 통과하고(pointer-events-none) 닫기 버튼만 클릭을 받는다. 본문이 포인터를 못 받으니
// 창의 pointermove 로 포인터가 상자 위에 왔는지 보고, 위에 있으면 상자를 흐리게 해 아래 버튼이 보이게 한다(닫기 버튼 위에서는 그대로).
import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { dismissToast, toastStore, useStore, type Tone } from "@/lib/store";
import { codeParts } from "@/lib/plain";

const ICON: Record<Tone, typeof Info> = { ok: CircleCheck, bad: CircleAlert, info: Info, warn: TriangleAlert };
const COLOR: Record<Tone, string> = { ok: "text-ok", bad: "text-bad", info: "text-info", warn: "text-warn" };

export function Toaster() {
  const toasts = useStore(toastStore);
  const boxes = useRef(new Map<number, HTMLDivElement>());
  const [peek, setPeek] = useState<number | null>(null);
  const showing = toasts.length > 0;

  useEffect(() => {
    if (!showing) {
      setPeek(null);
      return;
    }
    const onMove = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-toast-close]") !== null) {
        setPeek(null);
        return;
      }
      let hit: number | null = null;
      for (const [id, el] of boxes.current) {
        const r = el.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) hit = id;
      }
      setPeek(hit);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [showing]);

  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-4 sm:w-[380px] sm:px-0">
      {toasts.map((t) => {
        const I = ICON[t.tone];
        return (
          // 들어오는 움직임(toast-in, 끝난 뒤에도 불투명도를 붙잡는다)은 바깥 상자에, 흐리게 하기는 안쪽 상자에 — 둘이 부딪히지 않게.
          <div key={t.id} className="toast-in pointer-events-none w-full max-w-sm">
            <div
              ref={(el) => {
                if (el === null) boxes.current.delete(t.id);
                else boxes.current.set(t.id, el);
              }}
              className={cn(
                "pointer-events-none flex items-start gap-2.5 rounded-xl border border-border bg-popover px-4 py-3 text-[13px] leading-[18px] text-popover-foreground shadow-(--shadow-pop) transition-opacity duration-150 motion-reduce:transition-none",
                peek === t.id && "opacity-20",
              )}
            >
              <I className={cn("mt-0.5 size-4 shrink-0", COLOR[t.tone])} aria-hidden="true" />
              <div className="min-w-0 flex-1 text-pretty">
                {codeParts(t.text).map((p, i) => (p.code ? <code key={i} className="rounded-sm bg-muted px-1 font-mono text-xs text-subtle-foreground">{p.text}</code> : p.text))}
                {t.action && (
                  <button
                    type="button"
                    data-toast-close=""
                    onClick={() => {
                      t.action?.run();
                      dismissToast(t.id);
                    }}
                    className="pointer-events-auto ml-2 inline-flex min-h-7 items-center rounded-md border border-border px-2.5 py-0.5 text-xs font-medium hover:bg-muted"
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button
                type="button"
                data-toast-close=""
                onClick={() => dismissToast(t.id)}
                className="pointer-events-auto -mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="알림 닫기"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
