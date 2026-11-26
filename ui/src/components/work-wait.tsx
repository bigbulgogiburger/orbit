// 기다리는 이슈의 작은 표지(#471) - 이슈 목록 · 보드 · 홈 줄에 붙인다. 앞 이슈 상태는 받은 목록과 디렉터리의 이슈 목록에서 찾는다.
import { Tone } from "@/components/common";
import { useDir } from "@/hooks/use-directory";
import { waitMark, waitText, type WaitRef } from "@/lib/work-links";
import type { WorkItem } from "@/lib/types";

/** known: 이 화면이 이미 받은 이슈(디렉터리 목록보다 앞선다). 앞 이슈가 없거나 모두 끝났으면 아무것도 그리지 않는다. */
export function WaitChip({ w, known = [], className }: { w: Pick<WorkItem, "dependsOn">; known?: readonly WaitRef[]; className?: string }) {
  const dir = useDir();
  const m = waitMark(w.dependsOn, [...dir.work, ...known]);
  if (m === null) return null;
  const text = waitText(m);
  return (
    <Tone tone="warn" className={className} title={m.waiting.length > 0 ? m.waiting.map((x) => x.title).join(", ") : text}>
      {text}
    </Tone>
  );
}
