// 사람 결정 카드의 공통 모양(ORB-254) — 결정 카드(저장소 변경)와 승인 카드가 같은 부품으로 그린다.
// 적용 단추는 카드 맨 위 오른쪽 한 줄, 추천은 '추천' + 상태 칩 + 이유 줄, 답 선택지는 승인이 마지막(실수로 누르기 어렵게).
// 순서는 표시용 사본만 바꾼다 — 서버 선택지·화면 해시는 그대로다.
import type { ReactNode } from "react";
import { Lightbulb } from "lucide-react";
import { cn } from "cn";
import { StateBadge, Tone } from "@/components/common";
import { approveLast } from "@/lib/approvals";
import { effectText, reasonText } from "@/lib/card-text";

/** 적용(그리고 카드 받기) 단추 줄 — 두 카드 모두 맨 위 오른쪽. */
export function ApplyRow({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-end gap-2" data-testid="apply-row">
      {children}
    </div>
  );
}

const REC_KEY: Readonly<Record<string, string>> = { approve: "PASS", reject: "FAILED" };

/** 추천 — '추천' + 상태 칩 + (있으면) 이유 줄. */
export function CardRecommend({ answer, label, reason }: { answer: string; label: string; reason?: string | null }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-secondary/70 p-4" data-testid="card-recommend">
      <Lightbulb className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <b>추천</b>
          <StateBadge k={REC_KEY[answer] ?? "HOLD"} text={label} />
        </div>
        {reason ? <p className="mt-1 text-pretty text-secondary-foreground">{reasonText(reason)}</p> : null}
      </div>
    </div>
  );
}

/**
 * 답 선택지 — 승인이 마지막. 추천 칸은 테두리와 '추천' 표지. 단추는 카드마다 넘긴다(보내는 곳이 다르다).
 * 훅이 없는 그리기 함수라 화면이 그대로 부른다(단추가 부르는 쪽 트리에 바로 들어가 시험이 본다).
 */
export function answerOptions<O extends { answer: string; label: string; effect: string }>(options: readonly O[], recommend: string | null | undefined, button: (o: O) => ReactNode): ReactNode {
  return (
    <div className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr" data-testid="card-options">
      {approveLast(options).map((o) => (
        <div key={o.answer} className={cn("flex flex-col gap-3 rounded-2xl p-4 ring-1 ring-border", recommend === o.answer && "ring-2 ring-primary/50")}>
          <div className="flex items-center gap-2">
            <b className="text-[15px]">{o.label}</b>
            {recommend === o.answer && <Tone tone="brand">추천</Tone>}
          </div>
          <p className="flex-1 text-xs text-pretty text-muted-foreground">{effectText(o.effect)}</p>
          {button(o)}
        </div>
      ))}
    </div>
  );
}
