// 설명해서 에이전트 만들기(ORB-197) — 두뇌·프로젝트를 고르고 설명을 적으면 되묻기 대화로 이름·할 일·하지 말 일·보고 방식을 정한다.
// 이 창은 에이전트를 만들지 않는다: 초안이 나오면 onDraft 로 양식을 채우고, 저장은 사람이 양식에서 기존 POST /api/agents 를 누를 때만.
// 대화할 모델은 Claude Code·Codex. 직접 양식은 창 위 탭 하나, 모델 연결은 #196 의 createOnly 길을 쓴다.
import { useEffect, useState } from "react";
import { MessageCircleQuestion, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, FormActions, Notice, Prose, StaleOrLoading } from "@/components/common";
import { ClarifyChat } from "@/components/clarify-chat";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { enc, get, post } from "@/lib/api";
import { AGENT_NEED_BRAIN, BRAIN_LINK, authChip, brainKindText, pickBrain } from "@/lib/brains";
import { type ClarifySession, NO_TOOL_GUARANTEE, clarifyBrainNote, clarifyBrainText, clarifyBrains, detectLines, readSession, turnNotice, type TurnResult } from "@/lib/clarify";
import { NAME_TAKEN, brainNames, canMakeAgent, connectBody, detectView, readDetected } from "@/lib/setup";
import { builderDirty } from "@/lib/confirm";
import { clearChatReturn, closeCreate, createDirtyStore, openCreate, sessionStore, toast, useStore } from "@/lib/store";
import type { DetectedBrain } from "@/lib/types";

type TurnReply = { session: unknown; result: TurnResult };

/** 두뇌 화면으로 가는 단추 — 두뇌 0개일 때 입구 줄 맨 앞(ORB-320 10). */
function BrainLinkButton() {
  return (
    <Button asChild size="sm" className="rounded-full">
      <a href="#/brains" onClick={() => closeCreate()}>
        {BRAIN_LINK}
      </a>
    </Button>
  );
}

export function AgentBuilder({ projectId: preset, resumeClarifyId, onDraft }: { projectId: string; resumeClarifyId?: string | undefined; onDraft: (s: ClarifySession) => void }) {
  const dir = useDir();
  const owner = useStore(sessionStore)?.person.role === "owner";
  const list = useApi<unknown>("/api/brains");
  const usable = clarifyBrains(list.data);
  const [brain, setBrain] = useState("");
  // 프로젝트 칸은 이 사람이 관리하는 프로젝트만, 없음(전사)은 전체 owner 만(서버 /api/clarify 의 mustManage, ORB-244).
  const manageable = new Set(usePermit().projectsFor("manage"));
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const projects = dir.projects.filter((p) => manageable.has(p.id));
  const [projectId, setProjectId] = useState(preset || (owner ? "" : (projects[0]?.id ?? "")));
  const [text, setText] = useState("");
  const [session, setSession] = useState<ClarifySession | null>(null);
  const [detected, setDetected] = useState<DetectedBrain[] | null>(null);
  const picked = pickBrain(brain, usable);
  const resume = useApi<unknown>(resumeClarifyId && session === null ? `/api/clarify/${enc(resumeClarifyId)}` : null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  // 입력이나 대화가 있으면 창을 닫기 전에 묻는다(ORB-251). 이 칸이 사라지면 묻지 않는다.
  const dirty = builderDirty(text, session?.chat.length ?? 0);
  useEffect(() => {
    createDirtyStore.set(dirty);
  }, [dirty]);
  useEffect(() => () => createDirtyStore.set(false), []);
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
          <div className="space-y-4 rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:p-5" data-testid="agent-draft">
            <div className="space-y-1">
              <h3 className="text-base font-semibold">에이전트 초안</h3>
              <p className="text-sm text-muted-foreground">「이 초안으로 양식 채우기」를 눌러 확인하고 고친 뒤 저장해 주세요.</p>
            </div>
            <dl className="grid min-w-0 gap-3 text-sm">
              {Object.entries({ name: session.draft.name, title: session.draft.title, role: session.draft.role, instructions: session.draft.instructions }).map(([key, value]) => (
                <div key={key} className="min-w-0 space-y-1">
                  <dt className="text-xs font-medium text-muted-foreground">{session.slotLabels[key] ?? key}</dt>
                  <dd className="[overflow-wrap:anywhere]"><Prose text={String(value ?? "")} /></dd>
                </div>
              ))}
            </dl>
            {session.draft.missing.length > 0 && <Notice tone="warn">확인 필요: {session.draft.missing.map((k) => session.slotLabels[k] ?? k).join(", ")}</Notice>}
            <Button type="button" className="rounded-full" onClick={() => onDraft(session)}>
              이 초안으로 양식 채우기
            </Button>
          </div>
        )}
      </div>
    );

  if (list.data === undefined && list.error === null) return <StaleOrLoading><div className="shimmer h-24 rounded-2xl" aria-busy="true" /></StaleOrLoading>;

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
              className="rounded-full"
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
                className="rounded-full"
                onAct={async () => {
                  // #196 R1·R2: 누르는 순간 목록을 다시 읽고, createOnly 로 만든다 — 같은 이름이면 서버가 409 로 거절하고 기존 두뇌는 그대로.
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
            <Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={() => openCreate("brain")}>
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
      {/* 두뇌 칸 글(종류·로그인·모델)이 길어 반 칸이면 잘린다 — 두 칸을 위아래로(ORB-248) */}
      <div className="grid gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="builder-brain" className="text-[13px] font-medium">
            대화할 모델
          </label>
          <NativeSelect id="builder-brain" value={picked} onChange={(e) => setBrain(e.target.value)} className="w-full">
            {usable.map((b) => (
              <NativeSelectOption key={b.name} value={b.name}>
                {clarifyBrainText(b, brainKindText, (x) => authChip(x).text)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">도구를 끄고 대화만 해요. 에이전트가 일할 모델은 저장할 때 따로 골라요.</p>
          {clarifyBrainNote(usable.find((b) => b.name === picked)) && <p className="text-xs text-muted-foreground">{clarifyBrainNote(usable.find((b) => b.name === picked))}</p>}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="builder-project" className="text-[13px] font-medium">
            프로젝트
          </label>
          <NativeSelect id="builder-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
            {owner && <NativeSelectOption value="">없음(전사)</NativeSelectOption>}
            {projects.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="builder-text" className="text-[13px] font-medium">
          어떤 에이전트가 필요한가요?
        </label>
        <Textarea id="builder-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 가게 주문 문의를 정리하고, 환불은 직접 하지 않고, 하루에 한 번 요약해 주는 에이전트" />
        <p className="text-xs text-muted-foreground">필요한 것만 되물어요(최대 20번). 비밀번호·토큰은 적지 마세요 - 적어도 가려서 저장해요.</p>
      </div>
      {/* '양식으로 직접'은 창 위 탭에 이미 있다 — 여기서 또 보이지 않는다(ORB-248) */}
      {/* 꺼진 이유는 단추 아래 오른쪽 — 같은 창 「양식으로 직접」 탭과 같은 FormActions(ORB-325 7) */}
      <FormActions>
        <ActionButton className="rounded-full px-5" disabled={text.trim() === "" || picked === ""} disabledReason={text.trim() === "" ? "어떤 에이전트가 필요한지 적으면 시작할 수 있어요" : "대화할 모델을 골라 주세요"} onAct={async () => { clearChatReturn(); return take(await post<TurnReply>("/api/clarify", { purpose: "agent", projectId: projectId || null, brain: picked, text })); }}>
          <MessageCircleQuestion aria-hidden="true" />
          대화 시작
        </ActionButton>
      </FormActions>
    </form>
  );
}
