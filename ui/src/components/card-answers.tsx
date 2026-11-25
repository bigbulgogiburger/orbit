// 사람 결정 카드의 공통 모양(ORB-254) - 결정 카드(저장소 변경)와 승인 카드가 같은 부품으로 그린다.
// 적용 버튼은 답하기 맨 위 한 줄, 답 선택지는 줄 목록이고 승인이 마지막(실수로 누르기 어렵게), 추천은 그 답 이름 옆 표지 하나.
// 순서는 표시용 사본만 바꾼다 - 서버 선택지·화면 해시는 그대로다.
import type { ReactNode } from "react";
import { Lightbulb } from "lucide-react";
import { Tone } from "@/components/common";
import { approveLast } from "@/lib/approvals";
import { effectText } from "@/lib/card-text";

/** 적용(그리고 카드 받기) 버튼 줄 - 두 카드 모두 맨 위 오른쪽. */
export function ApplyRow({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-end gap-2" data-testid="apply-row">
      {children}
    </div>
  );
}

/** 답 버튼의 같은 모양 - 칸 폭을 다 쓰고, 긴 답 이름은 자르지 않고 줄을 바꾼다. */
export const ANSWER_BUTTON = "h-auto min-h-9 w-full whitespace-normal break-words px-3 py-2";

/**
 * 답 선택지 - 줄마다 답 이름(+ 추천 표지) · 적용하면 일어나는 일 · 버튼. 승인이 마지막.
 * 버튼은 카드마다 넘긴다(보내는 곳이 다르다). 훅이 없는 그리기 함수라 화면이 그대로 부른다(버튼이 부르는 쪽 트리에 바로 들어가 시험이 본다).
 */
export function answerOptions<O extends { answer: string; label: string; effect: string }>(options: readonly O[], recommend: string | null | undefined, button: (o: O) => ReactNode): ReactNode {
  return (
    <div className="divide-y divide-border" data-testid="card-options">
      {approveLast(options).map((o) => (
        <div key={o.answer} className="min-w-0 space-y-2 py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words text-sm font-medium">{o.label}</span>
            {recommend === o.answer && <Tone tone="muted"><Lightbulb className="size-3" aria-hidden="true" />추천</Tone>}
          </div>
          <p className="text-xs text-pretty text-muted-foreground">{effectText(o.effect)}</p>
          {button(o)}
        </div>
      ))}
    </div>
  );
}
