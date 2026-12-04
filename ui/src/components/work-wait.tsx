// 기다리는 이슈의 작은 표지(#471) - 이슈 목록 · 보드 · 홈 줄에 붙인다. 앞 이슈 상태는 받은 목록과 디렉터리의 이슈 목록에서 찾는다.
import { cn } from "cn";
import { Tone } from "@/components/common";
import { useDir } from "@/hooks/use-directory";
import { waitMark, waitRemaining, waitSuffix, waitText, type WaitRef } from "@/lib/work-links";
import type { WorkItem } from "@/lib/types";
import { collapseWorkTitle } from "@/lib/work-title";

/** known: 이 화면이 이미 받은 이슈(디렉터리 목록보다 앞선다). 앞 이슈가 없거나 모두 끝났으면 아무것도 그리지 않는다. */
export function WaitChip({ w, known = [], className }: { w: Pick<WorkItem, "dependsOn">; known?: readonly WaitRef[]; className?: string }) {
  const dir = useDir();
  const m = waitMark(w.dependsOn, [...dir.work, ...known]);
  if (m === null) return null;
  const first = m.waiting[0];
  if (!first) {
    const text = waitText(m);
    return <Tone tone="warn" className={className} title={text}>{text}</Tone>;
  }
  const title = collapseWorkTitle(first.title);
  const suffix = waitSuffix(waitRemaining(m.waiting.length, m.unknown));
  return (
    <Tone tone="warn" className={cn(className, "min-w-0 shrink overflow-visible text-clip")} title={m.waiting.map((x) => collapseWorkTitle(x.title)).join(", ")}>
      <span className="shrink-0">❗ 먼저: </span>
      <span className="min-w-0 truncate" title={title}>{title}</span>
      {suffix && <span className="shrink-0">{suffix}</span>}
    </Tone>
  );
}
