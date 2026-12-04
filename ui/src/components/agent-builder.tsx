// 설명해서 에이전트 만들기(ORB-197) - 두뇌·프로젝트를 고르고 설명을 적으면 되묻기 대화로 이름·할 일·하지 말 일·보고 방식을 정한다.
// 이 창은 에이전트를 만들지 않는다: 초안이 나오면 onDraft 로 양식을 채우고, 저장은 사람이 양식에서 기존 POST /api/agents 를 누를 때만.
// 대화할 모델은 Claude Code·Codex. 직접 양식은 창 위 탭 하나, 모델 연결은 #196 의 createOnly 길을 쓴다.
import { useEffect, useState } from "react";
import { MessageCircleQuestion, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, CodeHint, Field, FormActions, Notice, Prose, StaleOrLoading, fieldAria } from "@/components/common";
import { ROLE } from "@/lib/labels";
import { ClarifyChat } from "@/components/clarify-chat";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { enc, get, post } from "@/lib/api";
import { AGENT_NEED_BRAIN, BRAIN_LINK, authChip, brainKindText, pickBrain } from "@/lib/brains";
import { type ClarifySession, NO_TOOL_GUARANTEE, clarifyBrainNote, clarifyBrainText, clarifyBrains, detectLines, readSession, turnNotice, type TurnResult } from "@/lib/clarify";
import { NAME_TAKEN, brainNames, canMakeAgent, connectBody, detectView, readDetected } from "@/lib/setup";
import { type BuilderChat, builderDirty } from "@/lib/confirm";
import { clearChatReturn, closeCreate, createDirtyStore, openCreate, sessionStore, toast, useStore } from "@/lib/store";
import type { DetectedBrain } from "@/lib/types";

type TurnReply = { session: unknown; result: TurnResult };

/** 초안 카드의 칸 이름 - 양식과 같은 말(ORB-363 J2). 서버 slotLabels 보다 먼저 쓴다(서버가 instructions 를 원어로 줄 때가 있었다). */
const DRAFT_LABEL: Readonly<Record<string, string>> = { name: "이름", title: "직함", role: "역할", instructions: "지침" };

/** 두뇌 화면으로 가는 버튼 - 두뇌 0개일 때 입구 줄 맨 앞(ORB-320 10). */
function BrainLinkButton() {
  return (
    <Button asChild size="sm">
      <a href="#/brains" onClick={() => closeCreate()}>
        {BRAIN_LINK}
      </a>
    </Button>
  );
}

/**
 * 설명 탭 프로젝트 칸의 처음 값. 정해 준 프로젝트가 있으면 그것.
 * 없으면: 전체 owner 가 아니면 첫 프로젝트(빈 값 '없음'을 고를 수 없다), 고를 수 있는 프로젝트가 꼭 하나면 그것(양식 탭 agentFields 와 같은 기본),
 * 여럿이면 '없음' - 말없이 첫째로 잡지 않는다(ORB-272). 이어받는 대화는 그 대화의 프로젝트(없으면 전사) 그대로라 미리 고르지 않는다.
 */
export function initialBuilderProject(preset: string, owner: boolean, projectIds: readonly string[], resuming: boolean): string {
  if (preset) return preset;
  if (!owner) return projectIds[0] ?? "";
  return projectIds.length === 1 && !resuming ? projectIds[0]! : "";
}

/** onChat: 열린 설명 대화를 만들기 창에 알린다(ORB-538) - 확인한 「닫기」가 그 대화를 서버에서도 닫는다. 첫 요청 중이면 starting. */
/** 첫 요청 번호(ORB-538) - 창이 닫힌 뒤 돌아온 응답이 어느 요청의 것인지 가른다. */
let startSeq = 0;

export function AgentBuilder({ projectId: preset, resumeClarifyId, onDraft, onChat }: { projectId: string; resumeClarifyId?: string | undefined; onDraft: (s: ClarifySession) => void; onChat?: (chat: BuilderChat) => void }) {
  const dir = useDir();
  const owner = useStore(sessionStore)?.person.role === "owner";
  const list = useApi<unknown>("/api/brains");
  const usable = clarifyBrains(list.data);
  const [brain, setBrain] = useState("");
  // 프로젝트 칸은 이 사람이 관리하는 프로젝트만, 없음(전사)은 전체 owner 만(서버 /api/clarify 의 mustManage, ORB-244).
  const manageable = new Set(usePermit().projectsFor("manage"));
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const projects = dir.projects.filter((p) => manageable.has(p.id));
  const [projectId, setProjectId] = useState(initialBuilderProject(preset, owner, projects.map((p) => p.id), Boolean(resumeClarifyId)));
  const [text, setText] = useState("");
  const [session, setSession] = useState<ClarifySession | null>(null);
  const [detected, setDetected] = useState<DetectedBrain[] | null>(null);
  const picked = pickBrain(brain, usable);
  const pickedBrain = usable.find((b) => b.name === picked);
  const resume = useApi<unknown>(resumeClarifyId && session === null ? `/api/clarify/${enc(resumeClarifyId)}` : null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  // 입력이나 대화가 있으면 창을 닫기 전에 묻는다(ORB-251). 이 칸이 사라지면 묻지 않는다.
  const dirty = builderDirty(text, session?.chat.length ?? 0);
  useEffect(() => {
    createDirtyStore.set(dirty);
  }, [dirty]);
  useEffect(() => () => createDirtyStore.set(false), []);
  // 지금 보이는 대화 id - 처음(대화 없음)에는 지난 창의 id 를 비운다(ORB-538).
  const chatId = session?.id ?? null;
  useEffect(() => {
    onChat?.(chatId === null ? null : { id: chatId });
  }, [chatId, onChat]);
  useEffect(() => {
    if (!resumeClarifyId || resume.data === undefined) return;
    const s = readSession(resume.data);
    if (s === null || s.id !== resumeClarifyId || s.purpose !== "agent" || s.projectId !== (preset || null)) {
      setResumeError("돌아갈 대화를 확인하지 못했어요 - 창을 다시 열어 주세요");
      return;
    }
    setSession(s);
  }, [resumeClarifyId, resume.data, preset]);

  const take = (r: TurnReply) => {
    const s = readSession(r.session);
    if (s === null) throw new Error("대화 응답을 읽지 못했어요 - 다시 열어 주세요");
    setSession(s);
    const n = turnNotice(r.result, s.chat.at(-1));
    if (n) toast(n.text, n.tone);
    return s;
  };

  if (resumeClarifyId && session === null) return <Notice tone={resume.error || resumeError ? "warn" : "info"}>{resume.error?.message ?? resumeError ?? "원래 대화를 다시 읽고 있어요…"}</Notice>;

  if (session !== null)
    return (
      <div className="flex flex-col gap-3">
        <ClarifyChat
          estop={estop}
          session={session}
          readOnly={session.status !== "open"}
          onSend={async (t) => void take(await post<TurnReply>(`/api/clarify/${enc(session.id)}/turn`, { text: t }))}
          onDraftNow={session.status === "open" ? async () => void take(await post<TurnReply>(`/api/clarify/${enc(session.id)}/draft`, {})) : undefined}
        />
        {session.status === "drafted" && session.draft && (
          <div className="space-y-4 rounded-lg border border-border p-4" data-testid="agent-draft">
            <div className="space-y-1">
              <h3 className="text-base font-semibold">에이전트 초안</h3>
              <p className="text-[13px] leading-[18px] text-muted-foreground">「이 초안으로 양식 채우기」를 눌러 확인하고 고친 뒤 저장해 주세요.</p>
            </div>
            <dl className="grid min-w-0 gap-3 text-sm">
              {Object.entries({ name: session.draft.name, title: session.draft.title, role: session.draft.role, instructions: session.draft.instructions }).map(([key, value]) => (
                <div key={key} className="min-w-0 space-y-1">
                  {/* 칸 이름은 양식과 같은 말(ORB-363 J2 - 'instructions' 가 그대로 보였다) */}
                  <dt className="text-xs font-medium text-muted-foreground">{DRAFT_LABEL[key] ?? session.slotLabels[key] ?? key}</dt>
                  <dd className="[overflow-wrap:anywhere]">
                    {key === "role" && typeof value === "string" && Object.hasOwn(ROLE, value) ? (
                      <span className="flex flex-wrap items-baseline gap-x-1.5">
                        {ROLE[value]}
                        <CodeHint code={value} title="역할 원값" />
                      </span>
                    ) : (
                      <Prose text={String(value ?? "")} />
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {session.draft.missing.length > 0 && <Notice tone="warn">확인 필요: {session.draft.missing.map((k) => DRAFT_LABEL[k] ?? session.slotLabels[k] ?? k).join(", ")}</Notice>}
            <Button type="button" onClick={() => onDraft(session)}>
              이 초안으로 양식 채우기
            </Button>
          </div>
        )}
      </div>
    );

  if (list.data === undefined && list.error === null) return <StaleOrLoading><div className="shimmer h-24 rounded-lg" aria-busy="true" /></StaleOrLoading>;

  if (usable.length === 0) {
    const taken = brainNames(list.data, list.error !== null);
    const claude = detected?.find((d) => d.kind === "claude-code");
    const noBrain = list.error === null && !canMakeAgent(list.data);
    return (
      <div className="flex flex-col gap-3" data-testid="agent-builder-no-brain">
        {/* 모델이 0개면 연결 안내, 대화에 못 쓰면 창 위 양식 탭을 안내한다. */}
        {noBrain ? (
          <Notice tone="info">{AGENT_NEED_BRAIN}</Notice>
        ) : (
          <Notice tone="info">{NO_TOOL_GUARANTEE}</Notice>
        )}
        {owner ? (
          <div className="flex flex-wrap gap-2" data-testid="agent-builder-brain-entries">
            {noBrain && <BrainLinkButton />}
            <ActionButton
              size="sm"
              variant="outline"
              onAct={async () => {
                const r = readDetected(await get<unknown>("/api/brains/detect"));
                if (r === null) throw new Error("이 PC 에서 찾지 못했어요 - 다시 시도해 주세요");
                setDetected(r);
              }}
            >
              <Search aria-hidden="true" />이 PC 에서 찾기
            </ActionButton>
            {claude && detectView(claude) === "ready" && (
              <ActionButton
                size="sm"
                variant="outline"
                onAct={async () => {
                  // #196 R1·R2: 누르는 순간 목록을 다시 읽고, createOnly 로 만든다 - 같은 이름이면 서버가 409 로 거절하고 기존 두뇌는 그대로.
                  const fresh = await get<unknown>("/api/brains").catch(() => null);
                  const plan = connectBody("claude-code", taken, fresh);
                  if ("error" in plan) throw new Error(plan.error);
                  try {
                    await post("/api/brains", plan.body);
                  } catch (e) {
                    if ((e as { code?: unknown } | null)?.code === "CONFLICT") {
                      list.reload();
                      throw new Error(NAME_TAKEN);
                    }
                    throw e;
                  }
                  list.reload();
                }}
                ok="Claude Code 를 연결했어요"
              >
                이걸로 연결
              </ActionButton>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => openCreate("brain")}>
              API 키로 모델 만들기
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {noBrain && <BrainLinkButton />}
            <p className="text-xs text-muted-foreground">모델은 전체 owner 가 연결해요.</p>
          </div>
        )}
        {detectLines(detected).map((line) => (
          <p key={line} className="text-xs text-muted-foreground">{line}</p>
        ))}
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="agent-builder"
      onSubmit={(e) => e.preventDefault()}
    >
      {/* 두뇌 칸 글(종류·로그인·모델)이 길어 반 칸이면 잘린다 - 두 칸을 위아래로(ORB-248) */}
      {/* 칸은 Field: 이름은 위, 도움말은 아래(ORB-363 H4). 고르는 줄에는 모델 이름만 - 종류·로그인·모델은 칸 아래 한 줄(잘리던 것, J2 Minor) */}
      <div className="grid gap-3">
        <Field label="대화할 모델" htmlFor="builder-brain" required help={<>{pickedBrain && <>{clarifyBrainText(pickedBrain, brainKindText, (x) => authChip(x).text)} · </>}도구를 끄고 대화만 해요. 에이전트가 일할 모델은 저장할 때 따로 골라요.</>}>
          <NativeSelect {...fieldAria("builder-brain", { help: true, required: true })} value={picked} onChange={(e) => setBrain(e.target.value)} className="w-full">
            {usable.map((b) => (
              <NativeSelectOption key={b.name} value={b.name}>
                {b.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {clarifyBrainNote(pickedBrain) && <p className="-mt-1.5 text-xs text-muted-foreground">{clarifyBrainNote(pickedBrain)}</p>}
        <Field label="프로젝트" htmlFor="builder-project">
          <NativeSelect {...fieldAria("builder-project")} value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
            {owner && <NativeSelectOption value="">없음(전사)</NativeSelectOption>}
            {projects.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </div>
      <Field label="어떤 에이전트가 필요한가요?" htmlFor="builder-text" required help="필요한 것만 되물어요(최대 20번). 비밀번호·토큰은 적지 마세요 - 적어도 가려서 저장해요.">
        <Textarea {...fieldAria("builder-text", { help: true, required: true })} rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 가게 주문 문의를 정리하고, 환불은 직접 하지 않고, 하루에 한 번 요약해 주는 에이전트" />
      </Field>
      {/* '양식으로 직접'은 창 위 탭에 이미 있다 - 여기서 또 보이지 않는다(ORB-248) */}
      {/* 꺼진 이유는 버튼 아래 오른쪽 - 같은 창 「양식으로 직접」 탭과 같은 FormActions(ORB-325 7) */}
      <FormActions>
        <ActionButton className="px-5" disabled={text.trim() === "" || picked === ""} disabledReason={text.trim() === "" ? "어떤 에이전트가 필요한지 적으면 시작할 수 있어요" : "대화할 모델을 골라 주세요"} onAct={async () => {
          clearChatReturn();
          // 첫 요청은 모델 답까지 기다린다 - 그 사이 확인한 「닫기」는 돌아온 id 로 닫는다(ORB-538, onChat 쪽에서).
          const token = ++startSeq;
          onChat?.({ starting: true, token });
          let r: TurnReply;
          try { r = await post<TurnReply>("/api/clarify", { purpose: "agent", projectId: projectId || null, brain: picked, text }); } catch (e) { onChat?.({ gone: token }); throw e; }
          const s = readSession(r.session);
          onChat?.(s !== null ? { id: s.id, token } : { gone: token });
          return take(r);
        }}>
          <MessageCircleQuestion aria-hidden="true" />
          대화 시작
        </ActionButton>
      </FormActions>
    </form>
  );
}
