// 다른 탭에서 로그인이 바뀌었을 때의 띠(ORB-245) — 새로 고침은 사람이 누른다. 적던 값은 지우지 않는다.
// 위쪽 띠는 모달 덮개(z-50)보다 위(z-[60])·포인터 받음으로 그리고, 모달 안(만들기 창)에도 같은 띠를 넣는다 —
// 모달은 바깥 포커스를 막으므로 키보드로도 새로 고침에 닿게.
import { RefreshCw, UserRoundX } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { sessionChangeText } from "@/lib/session-change";
import { sessionChangeStore, useStore } from "@/lib/store";

export function SessionBanner({ inline = false }: { inline?: boolean }) {
  const change = useStore(sessionChangeStore);
  if (change === null) return null;
  return (
    <div
      role="alert"
      className={cn(
        "pointer-events-auto flex flex-wrap items-center gap-3 border-warn/40 bg-warn-soft px-4 py-2.5 text-sm text-pretty text-warn",
        inline ? "rounded-2xl border" : "sticky top-0 z-[60] border-b",
      )}
    >
      <UserRoundX className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_16rem]">{sessionChangeText(change)}</span>
      <Button size="sm" className="rounded-full" onClick={() => location.reload()}>
        <RefreshCw /> 새로 고침
      </Button>
    </div>
  );
}
