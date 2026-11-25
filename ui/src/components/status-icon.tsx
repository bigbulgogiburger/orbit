// 일감 상태 아이콘 - 글꼴마다 크기가 다른 기호(◯·■) 대신 같은 크기의 그림으로. 늘 글자 이름표와 같이 쓴다.
import { Circle, CircleCheck, CircleDashed, CircleDot, CircleEllipsis, CircleSlash, CircleX } from "lucide-react";
import { cn } from "cn";
import { WORK, type ToneName } from "@/lib/labels";

const ICON = {
  backlog: CircleDashed,
  todo: Circle,
  in_progress: CircleDot,
  in_review: CircleEllipsis,
  blocked: CircleSlash,
  done: CircleCheck,
  cancelled: CircleX,
} as const;

export const TONE_TEXT: Record<ToneName, string> = {
  ok: "text-ok",
  bad: "text-bad",
  warn: "text-warn",
  info: "text-info",
  muted: "text-muted-foreground",
  brand: "text-primary",
};

export function WorkIcon({ status, className }: { status: string; className?: string }) {
  const I = ICON[status as keyof typeof ICON] ?? Circle;
  const tone = WORK[status]?.tone ?? "muted";
  return <I className={cn("size-4 shrink-0", TONE_TEXT[tone], className)} aria-hidden="true" />;
}
