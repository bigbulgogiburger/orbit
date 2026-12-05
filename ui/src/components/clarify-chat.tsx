// 되묻기 대화 창(ORB-197) - 목적과 무관하다(#198 일감 대화도 같은 창을 쓴다). 대화 줄·질문 보기·입력·[지금 초안 만들기]만 그린다.
// 글은 모두 Prose(글자 그대로)로 - HTML 로 넣지 않는다. 질문 수·상한·빈 칸은 서버 값을 그대로 보인다.
import { useId, useState } from "react";
import { Loader2, Send, Sparkles } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, fieldAria, Notice, Prose, When } from "@/components/common";
import { type ClarifySession, ENTER_HINT, STUCK_WHY, bandSteps, bandText, budgetLink, enterAction, hiddenChatLines, missingText, openQuestionIndex, progressText, turnStage, turnsText } from "@/lib/clarify";
import { rememberChatReturn, toast } from "@/lib/store";
import type { EstopCtx } from "@/lib/plain";

export function ClarifyChat({
  session,
  onSend,
  onDraftNow,
  draftLabel = "지금 초안 만들기",
  readOnly = false,
  actionVariant = "default",
  estop,
  progressReadFailed = false,
}: {
  session: ClarifySession;
  onSend: (text: string) => Promise<void>;
  onDraftNow?: () => Promise<void>;
  draftLabel?: string;
  /** 읽기만(권한 없음·지난 대화) - 입력·보기 버튼을 그리지 않는다. */
  readOnly?: boolean;
  /** 상세 화면에 들어갈 때는 전송과 추천 답을 보조 버튼으로 그린다. */
  actionVariant?: "default" | "outline";
  /** 모두 멈춤 맥락(ORB-324) - 부모가 usePermit().estop 을 넘긴다. 없으면 저장된 글·길 그대로. */
  estop?: EstopCtx;
  /** 대화를 다시 읽지 못했으면 true - 그때만 대기 줄이 '확인하지 못했어요'(ORB-537-6). 아직 안 온 틈은 보내는 중 · 받는 중. */
  progressReadFailed?: boolean;
}) {
  const answerId = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // 막힌 채로는 보내기를 끈다 - 보낼 때마다 보류 실행·경보가 쌓이지 않게(ORB-320 8). 이유를 푼 사람이 「다시 보낼게요」를 누르면 그 대화 길이에서만 켠다.
  const [unlockedAt, setUnlockedAt] = useState<number | null>(null);
  const open = session.status === "open" && !readOnly;
  const waiting = busy || session.busy !== null;
  const stage = turnStage(session, { readFailed: progressReadFailed });
  // 마지막 막힘은 입력 위 띠 하나에만. 지난 대화는 말풍선 기록으로 남긴다.
  const last = session.chat.at(-1);
  const band = open && last?.held === true;
  const stuck = band && unlockedAt !== session.chat.length;
  // 두뇌를 부르는 모든 길(보내기·Enter·질문 보기·초안)이 여기를 지난다 - 막힌 채로는 보내지 않는다(ORB-320 8, Codex r1)
  const act = async (f: () => Promise<void>) => {
    if (stuck) return;
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  const send = (t: string) => act(async () => {
    await onSend(t);
    setText("");
  });
  // 보기는 아직 답하지 않은 가장 최근 질문에 - 5번마다 붙는 요약 줄이 뒤에 있어도(R1).
  const pending = readOnly ? -1 : openQuestionIndex(session);
  const hidden = hiddenChatLines(session.chat, band);
  const lastTurn = session.chat.findLast((line) => !line.summary);
  return (
    <div className="flex flex-col gap-3" data-testid="clarify-chat">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="tnum font-medium" data-testid="clarify-progress">
          {progressText(session)}
          {turnsText(session) !== null && <span className="font-normal">{` · ${turnsText(session)}`}</span>} {/* GUARD:orb317-progress-dot - 가운뎃점 앞뒤 글자 공백(여백만으론 '2/20·'로 읽힘) */}
        </span>
        {open && session.missing.length > 0 && <span>아직 정할 것: {missingText(session)}</span>}
      </div>
      <ol className="flex max-h-[45dvh] flex-col gap-2 overflow-y-auto rounded-lg bg-muted/40 p-3" aria-live="polite">
        {session.chat.map((c, i) => hidden.has(i) ? null : (
          <li key={i} className={cn("max-w-[92%] rounded-lg px-3 py-2 text-sm", c.role === "human" ? "self-end bg-muted text-foreground" : c.summary ? "self-stretch border bg-background" : "self-start bg-background", c.held && "border border-warn")}>
            {c.summary && <p className="mb-1 text-xs font-medium text-muted-foreground">지금까지 정한 내용</p>}
            {c.role === "assistant" && c.fallback === true && <p className="mb-1 text-xs text-muted-foreground">
              {c.slot ? `Orbit 이 대신 물었어요.${open && c === lastTurn ? " 아래에 답을 적어 주세요." : ""}` : `Orbit 이 초안을 만들었어요.${!readOnly && session.status === "drafted" ? " 초안을 확인하고 고쳐 주세요." : ""}`}
            </p>}
            <Prose text={c.summary ? c.text.split("\n").slice(1).join("\n") : bandText(c, estop?.now)} className="text-sm" />
            {c.question && i === pending && (
              <div className="mt-2 flex flex-col gap-1.5">
                {c.question.options.map((o, k) => (
                  <Button key={k} type="button" size="sm" variant={k === c.question!.recommended ? actionVariant : "outline"} className="h-auto justify-start whitespace-normal rounded-lg py-1.5 text-left" disabled={waiting || stuck} onClick={() => send(o.label)}>
                    <span className="min-w-0">
                      <span className="font-medium">{o.label}</span>
                      {k === c.question!.recommended && <span className="ml-1.5 text-xs opacity-80">(추천)</span>}
                      <span className="block text-xs opacity-80">{o.description}</span>
                    </span>
                  </Button>
                ))}
              </div>
            )}
          </li>
        ))}
        {waiting && (
          <li className="self-start rounded-lg bg-background px-3 py-2 text-sm text-muted-foreground">
            <Loader2 className="mr-1.5 inline size-4 animate-spin" aria-hidden="true" />
            {stage.text}
            {stage.receivedAt !== null && <When iso={stage.receivedAt} prefix="서버 접수 " className="ml-2 text-xs" />}
          </li>
        )}
      </ol>
      {band && (
        <Notice tone="warn">
          {bandText(last, estop?.now)}
          {budgetLink(last) && (
            <>
              {" "}
              <a href="#/budget" className="font-medium underline" data-testid="clarify-budget-link" onClick={(e) => {
                if (!rememberChatReturn(session, location.hash)) {
                  e.preventDefault();
                  toast("대화로 돌아갈 길을 확인하지 못했어요 - 화면을 다시 열어 주세요", "warn");
                }
              }}>
                지금 정하기
              </a>
            </>
          )}
          {/* 그 밖의 막힘 코드는 풀러 가는 길(ORB-314 재확인 11 - 모두 멈춤이면 하트비트) */}
          {bandSteps(last, estop).map((x) => (
            <a key={x.href} href={x.href} className="ml-1 font-medium underline" data-testid="clarify-next-step">
              {x.text}
            </a>
          ))}
        </Notice>
      )}
      {open && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!stuck && text.trim() !== "") void send(text);
          }}
        >
          <Field label="답" htmlFor={answerId}><Textarea {...fieldAria(answerId)}
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              const a = enterAction({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode, repeat: e.repeat }, !waiting && !stuck && text.trim() !== "");
              if (a !== "pass") e.preventDefault();
              if (a === "send") void send(text);
            }}
            placeholder="답을 적어 주세요(비밀번호·토큰은 적지 마세요)"
            disabled={waiting}
            aria-label="답"
          /></Field>
          {stuck ? (
            <p id="clarify-stuck-why" className="flex flex-wrap items-center gap-2 text-xs text-warn" data-testid="clarify-stuck">
              {STUCK_WHY}
              <Button type="button" variant="outline" size="xs" className="rounded-md" onClick={() => setUnlockedAt(session.chat.length)}>
                다시 보낼게요
              </Button>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{ENTER_HINT}</p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {onDraftNow && (
              <Button type="button" variant="outline" size="sm" className="rounded-md" disabled={waiting || stuck} onClick={() => act(onDraftNow)}>
                <Sparkles aria-hidden="true" />
                {draftLabel}
              </Button>
            )}
            <Button type="submit" size="sm" variant={actionVariant} className="rounded-md" disabled={waiting || stuck || text.trim() === ""} aria-describedby={stuck ? "clarify-stuck-why" : undefined}>
              <Send aria-hidden="true" />
              보내기
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
