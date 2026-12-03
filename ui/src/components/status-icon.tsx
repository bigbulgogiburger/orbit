// 일감 상태 아이콘 - 글꼴마다 크기가 다른 기호(◯·■) 대신 같은 크기의 그림으로. 늘 글자 이름표와 같이 쓴다.
import { Circle, CircleCheck, CircleDashed, CircleDot, CircleEllipsis, CircleSlash, CircleX } from "lucide-react";
import { cn } from "cn";
import { SHARED_STATUS, WORK, type SharedStatus, type ToneName } from "@/lib/labels";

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

/** 공용 상태 글을 따로 보여 주는 줄에 곁들이는 기호. */
export function StatusIcon({ status, className }: { status: SharedStatus; className?: string }) {
  const { sym, tone } = SHARED_STATUS[status];
  return <span className={cn("shrink-0", TONE_TEXT[tone], className)} aria-hidden="true">{sym}</span>;
}

export function WorkIcon({ status, className }: { status: string; className?: string }) {
  const I = ICON[status as keyof typeof ICON] ?? Circle;
  const tone = WORK[status]?.tone ?? "muted";
  return <I className={cn("size-4 shrink-0", TONE_TEXT[tone], className)} aria-hidden="true" />;
}
