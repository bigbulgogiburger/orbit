// 에이전트와 채팅해서 일감 만들기(ORB-198) - 에이전트 상세 화면의 대화창. 그 에이전트의 열린 대화 하나를 잇거나 새로 시작한다.
// 묻는 말엔 바로 답, 시키는 말엔 되묻기(질문 n/20) → 일감 초안 → 사람이 고친 값으로 [맡기기](POST /api/clarify/:id/commit) 하나.
// 이 창은 일감을 만들지 않는다 - 만들기·맡기기는 서버 commit 이 기존 길(createWork·beginDelegate)로 한다. 맡긴 뒤 결과는 기존 GET /api/work/:id/runs 로 그린다.
// 입력·[맡기기]는 결정 권한이 있는 사람에게만 보이지만, 권한 검사는 서버가 한다(버튼 숨김이 검사가 아니다).
import { useEffect, useId, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, Field, fieldAria, IdChip, ListSkeleton, Notice, Prose, Section, StateBadge } from "@/components/common";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ClarifyChat } from "@/components/clarify-chat";
import { WorkDraftCard } from "@/components/work-draft-card";
import { useApi, type ApiState } from "@/hooks/use-api";
import { enc, post } from "@/lib/api";
import { candidateRunHref } from "@/lib/pickup";
import { CHECK_WHEN_CLASS, candidateText, checkWhen, runBadge } from "@/lib/run-text";
import { roleName, WORK } from "@/lib/labels";
import { cardTitleView } from "@/lib/card-text";
import { CREATE_WORK_INSTEAD, type ClarifySession, type CommitResult, ENTER_HINT, NEW_CHAT_HINT, VIEWER_CHAT_NOTE, commitText, enterAction, noChatBrain, openWorkSession, readNextStep, readNotice, readSession, turnNotice, turnsFull, type TurnResult, workDraftOf } from "@/lib/clarify";
import { WATCH_HOLD_LINK, watchHoldHref } from "@/lib/setup";
import { focusSection } from "@/lib/focus-section";
import { chatReturnStore, clearChatReturn, useStore, bumpChange, openCreate, toast } from "@/lib/store";
import { usePermit } from "@/hooks/use-permit";
import { useDir } from "@/hooks/use-directory";
import { WHY_VIEWER } from "@/lib/permissions";

type TurnReply = { session: unknown; result: TurnResult };
type RunsView = { runs: { id: string; kind: string; status: string; outcome?: string | null; projectId?: string | null; refs?: Record<string, unknown>; summary?: string }[]; startCards: { id: string; status: string; title: string; display?: { issue: { start: number; text: string } } | null }[] };

function chatReadNotice(session: ClarifySession) {
  const notice = readNotice(session);
  if (notice && session.repo?.read === false && /^이 (?:두뇌|모델)의 읽기 전용 확인/.test(session.repo.reason ?? "")) return { ...notice, text: "이 모델은 저장소의 코드를 읽지 않고 답해요. 그대로 진행하거나 모델 화면에서 읽기 전용 확인을 돌려 코드를 읽게 할 수 있어요." };
  return notice;
}

/**
 * 기존 요청의 정리는 저장만 한다. 실행은 상세 화면의 위임 칸에서 시작한다.
 * onActive: 진행 중인 정리 대화가 있거나 예산 화면에서 이 이슈로 돌아왔을 때 한 번 부른다 - 감싼 접힘을 열게(리뷰 W-5).
 */
/**
 * viewerWhyId: 화면이 viewer 이유(WHY_VIEWER)를 위에 한 번 그렸으면 그 줄의 id(ORB-537-10) - 주어졌고 이 칸의 이유가 WHY_VIEWER 이면
 * 이유 글을 또 그리지 않고 꺼진 버튼이 그 줄을 aria-describedby 로 가리킨다. 없으면 지금처럼 버튼 곁에 이유.
 */
export function ExistingWorkChat({ work, onSaved, onActive, titled = true, viewerWhyId }: { titled?: boolean; work: { id: string; projectId: string; assigneeAgentId: string | null; source: string; status: string }; onSaved: () => void; onActive?: () => void; viewerWhyId?: string }) {
  const dir = useDir();
  const permit = usePermit();
  const list = useApi<{ sessions: unknown[]; canChat: boolean }>(`/api/clarify?purpose=work&workItemId=${enc(work.id)}`);
  const [picked, setPicked] = useState("");
  const agents = dir.agents.filter((a) => a.projectId === work.projectId && a.status !== "retired");
  const agentId = picked || work.assigneeAgentId || dir.leadOf(work.projectId)?.id || agents[0]?.id || "";
  const sessions = (list.data?.sessions ?? []).map(readSession).filter((s): s is ClarifySession => s !== null && !!s.refinement);
  const current = sessions.find((s) => s.status === "open" || s.status === "drafted") ?? null;
  const back = useStore(chatReturnStore);
  const returning = back?.returning === true && back.purpose === "work" && back.href === location.hash;
  const active = current !== null || returning;
  useEffect(() => {
    if (active) onActive?.();
  }, [active]); // 바뀔 때만 - 사람이 접은 뒤 다시 열지 않게(여는 값은 화면이 기억한다)
  useEffect(() => {
    if (back?.returning && back.purpose === "work" && back.href === location.hash && list.data !== undefined) clearChatReturn();
  }, [back, list.data]);
  const can = list.data?.canChat === true;
  const why = permit.why("decide", work.projectId) ?? (work.source !== "local" ? "트래커 이슈는 트래커에서 내용을 수정해 주세요" : !["todo", "backlog", "blocked"].includes(work.status) ? "진행 전인 이슈만 정리할 수 있어요" : agentId === "" ? "이 프로젝트에 에이전트를 먼저 추가해 주세요" : null);
  // 화면 위의 viewer 한 줄을 가리킬 때는 같은 이유를 이 칸에서 다시 쓰지 않는다(ORB-537-10) // GUARD:orb537-viewer-once
  const viewerWhy = viewerWhyId !== undefined && why === WHY_VIEWER;
  const refresh = () => { list.reload(); bumpChange(); };
  const take = (r: TurnReply) => {
    const s = readSession(r.session);
    if (!s) throw new Error("대화를 읽지 못했어요");
    const n = turnNotice(r.result, s.chat.at(-1));
    if (n) toast(n.text, n.tone);
    refresh();
  };
  const notice = current ? chatReadNotice(current) : null;
  const draft = current?.status === "drafted" ? workDraftOf(current.draft) : null;
  return (
    <Section title={titled ? "질문으로 이슈 다듬기" : undefined} description={titled ? WORK_CHAT_NOTE : undefined}>
      <div className="space-y-3">
        {/* 접힌 칸 안에서는 접힘 제목이 이 칸의 제목이다 - 같은 제목을 두 번 그리지 않고 설명만 남긴다 */}
        {!titled && <p className="text-[13px] leading-[18px] text-pretty text-muted-foreground">{WORK_CHAT_NOTE}</p>}
        {list.error && <Notice tone="bad">{list.error.message}</Notice>}
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
        {current ? <>
          <ClarifyChat session={current} progressReadFailed={Boolean(list.error)} estop={permit.estop} readOnly={!can} actionVariant="outline" onSend={async (text) => take(await post<TurnReply>(`/api/clarify/${enc(current.id)}/turn`, { text }))} onDraftNow={can ? async () => take(await post<TurnReply>(`/api/clarify/${enc(current.id)}/draft`, {})) : undefined} />
          {draft && can && <WorkDraftCard key={current.id} refine draft={{ ...draft, kind: current.refinement!.kind }} chat={current.chat} slotLabels={current.slotLabels} onCommit={async (body) => {
            await post(`/api/clarify/${enc(current.id)}/apply`, { title: body.title, body: body.body, priority: body.priority, version: current.refinement!.version });
            toast("정리 결과를 같은 이슈에 저장했어요. 아래에서 위임할 에이전트를 골라 주세요", "ok");
            refresh(); onSaved();
          }} />}
          {can && <ActionButton variant="ghost" size="sm" onAct={() => post(`/api/clarify/${enc(current.id)}/close`, {})} after={refresh} confirmTitle="정리 대화를 닫을까요?" confirm="이슈 내용은 바뀌지 않아요. 새 대화에서 다시 정리할 수 있어요." confirmLabel="닫기">대화 닫기</ActionButton>}
        </> : <>
          <label className="block space-y-1 text-sm font-medium">대화할 에이전트
            <NativeSelect value={agentId} onChange={(e) => setPicked(e.target.value)} disabled={!can}>
              {agents.length === 0 && <NativeSelectOption value="">에이전트 없음</NativeSelectOption>}
              {agents.map((a) => <NativeSelectOption key={a.id} value={a.id}>{a.name} · {roleName(a.role)}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          <ActionButton variant="outline" busyLabel="정리 대화 요청을 보내는 중…" disabled={why !== null || !can} disabledReason={viewerWhy ? null : why} aria-describedby={viewerWhy ? viewerWhyId : undefined} onAct={async () => take(await post<TurnReply>("/api/clarify", { purpose: "work", agentId, workItemId: work.id }))}>질문으로 이슈 다듬기</ActionButton>
        </>}
        {sessions.map((s) => <details key={s.id} className="rounded-lg bg-muted/40 px-3 py-2">
          <summary className="cursor-pointer text-sm">{s.status === "saved" ? "저장한 정리 대화·원문" : s === current ? "정리 전 요청" : "닫은 정리 대화·원문"}</summary>
          <p className="mt-2 text-sm font-medium">{s.refinement!.title}</p><Prose text={s.refinement!.body} />
          {s !== current && <ClarifyChat session={s} readOnly estop={permit.estop} onSend={async () => {}} />}
        </details>)}
      </div>
    </Section>
  );
}

/** 맡긴 뒤 - 기존 위임 기록(실행 상태·착수 카드 링크)을 그대로 읽는다. 새로 저장하지 않는다. */
export function WorkResult({ workItemId }: { workItemId: string }) {
  const q = useApi<RunsView>(`/api/work/${enc(workItemId)}/runs`);
  const cards = (q.data?.startCards ?? []).filter((c) => c.status === "open" || c.status === "answered");
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm" data-testid="work-result">
      <a href={`#/work/${enc(workItemId)}`} className="font-medium hover:underline">
        위임한 이슈 보기
      </a>
      {q.error ? <Notice tone="warn">확인 못 함 - 실행 상태를 읽지 못했어요. <Button size="sm" variant="outline" onClick={q.reload}>다시 읽기</Button></Notice> : !q.data ? <ListSkeleton rows={3} /> : null}
      {(q.data?.runs ?? []).map((r) => (
        <p key={r.id} className="flex flex-wrap items-center gap-2">
          {/* 다른 실행 줄과 같은 표지 - 후보를 만들었어도 검사가 실패했으면 '성공'이 아니라 '검사 실패'(F5) */}
          <StateBadge k={runBadge(r, candidateText(r.summary ?? ""))} />
          {checkWhen(r) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(r)}</span>}
          <a href={`#/runs?run=${enc(r.id)}`} className="text-xs text-primary hover:underline">
            실행 기록 보기
          </a>
          {candidateRunHref(r) && <a href={candidateRunHref(r)!} className="text-xs text-primary hover:underline">바뀐 내용 보기</a>}
          <IdChip id={r.id} />
        </p>
      ))}
      {cards.map((c) => (
        <Notice key={c.id} tone="info">
          시작 카드가 결정을 기다려요 -{" "}
          <a href={`#/approvals/${enc(c.id)}`} className="font-semibold hover:underline">
            {cardTitleView(c)}
          </a>
        </Notice>
      ))}
      {q.data && q.data.runs.length === 0 && cards.length === 0 && <p className="text-xs text-muted-foreground">아직 실행이 없어요 - 이슈 화면에서 위임을 다시 할 수 있어요.</p>}
    </div>
  );
}

const WORK_CHAT_NOTE = "목표·범위·완료 기준을 다듬고 같은 이슈에 저장해요. SLA·고객사·요청자는 유지해요.";

/** 첫 말 예시 - 누르면 칸에 채워질 뿐 보내지 않는다(모델은 사람이 보낼 때만 돈다). 무엇을 어떻게 적으면 되는지 보이려는 것. */
export const FIRST_SAY_EXAMPLES = ["README 에 설치 방법을 추가해 줘", "로그인 실패 안내 문구를 더 쉽게 고쳐 줘", "결제 금액 계산에 테스트를 추가해 줘"];

export function AgentWorkChat({ agentId, list }: { agentId: string; list: ApiState<{ sessions: unknown[]; canChat: boolean }> }) {
  const firstId = useId();
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  const estop = usePermit().estop; // 모두 멈춤 맥락 - 지난 멈춤은 그때 일로, 풀 수 없는 사람에겐 '풀기' 길 없음(ORB-324)
  const [text, setText] = useState("");
  const [noBrain, setNoBrain] = useState<string | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [holdHref, setHoldHref] = useState<string | null>(null);
  const sessions = (list.data?.sessions ?? []).map(readSession).filter((x): x is ClarifySession => x !== null && !x.refinement);
  const can = list.data?.canChat === true;
  const back = useStore(chatReturnStore);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const returning = back?.returning && back.purpose === "work" && back.agentId === agentId ? back : null;
  const wanted = resumeId ?? returning?.sessionId;
  const current = wanted ? sessions.find((s) => s.id === wanted) ?? null : openWorkSession(sessions);
  useEffect(() => {
    if (!returning || (list.data === undefined && list.error === null)) return;
    setResumeId(returning.sessionId);
    if (!sessions.some((s) => s.id === returning.sessionId)) toast("원래 대화를 읽지 못했어요 - 권한과 대화 상태를 확인해 주세요", "warn");
    clearChatReturn();
  }, [returning, list.data, list.error]);
  const past = sessions.filter((s) => s !== current);
  const resultId = result?.workItemId ?? (current === null ? (past.find((s) => s.status === "saved" && s.workItemId)?.workItemId ?? null) : null);
  const refresh = () => {
    list.reload();
    bumpChange();
  };
  const take = (r: TurnReply) => {
    const s = readSession(r.session);
    if (s === null) throw new Error("대화 응답을 읽지 못했어요 - 다시 열어 주세요");
    const n = turnNotice(r.result, s.chat.at(-1));
    if (n) toast(n.text, n.tone);
    refresh();
  };
  const start = async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    clearChatReturn();
    setResumeId(null);
    try {
      take(await post<TurnReply>("/api/clarify", { purpose: "work", agentId, text }));
      setText("");
      setResult(null);
      setHoldHref(null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (noChatBrain(m)) setNoBrain(m);
      else throw e;
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  if (list.data === undefined && list.error === null) return <div className="shimmer h-24 rounded-lg" aria-busy="true" />;
  if (list.error) return <Notice tone="bad">{list.error.message}</Notice>;

  const notice = current ? chatReadNotice(current) : null;
  const next = current ? readNextStep(current, agentId) : null;
  const draft = current?.status === "drafted" ? workDraftOf(current.draft) : null;
  return (
    <div className="flex flex-col gap-3" data-testid="agent-work-chat">
      {current?.brainNote && <Notice tone="info">{current.brainNote}</Notice>}
      {notice && (
        <Notice tone={notice.tone}>
          {notice.text}
          {/* 같은 화면 주소로 가는 링크는 아무 일도 안 한다 - 그 칸이 이 화면에 있으면 거기로 옮긴다(ORB-318 S135). 칸이 없으면(관리 권한 없음) 주소로 */}
          {next && <> - <a href={next.href} className="font-medium underline" onClick={(e) => { if (next.focus && document.getElementById(next.focus)) { e.preventDefault(); focusSection(next.focus); } }}>{next.href === "#/brains" ? "모델 화면으로" : next.text}</a></>}
        </Notice>
      )}
      {current ? (
        <>
          <ClarifyChat
            estop={estop}
            session={current}
            readOnly={!can}
            actionVariant="outline"
            onSend={async (t) => take(await post<TurnReply>(`/api/clarify/${enc(current.id)}/turn`, { text: t }))}
            onDraftNow={can ? async () => take(await post<TurnReply>(`/api/clarify/${enc(current.id)}/draft`, {})) : undefined}
          />
          {!can && <p className="text-sm text-muted-foreground">{VIEWER_CHAT_NOTE}</p>}
          {turnsFull(current) && <Notice tone="warn">{NEW_CHAT_HINT} - 이 대화는 모델 턴 상한에 닿았어요.</Notice>}
          {draft && can && (
            <WorkDraftCard
              key={current.id}
              draft={draft}
              chat={current.chat}
              slotLabels={current.slotLabels}
              onCommit={async (body) => {
                const r = await post<CommitResult>(`/api/clarify/${enc(current.id)}/commit`, body);
                setResult(r);
                setHoldHref(watchHoldHref(r.delegate.hold, current.projectId));
                const t = commitText(r);
                toast(t.text, t.tone, t.action);
                refresh();
              }}
            />
          )}
          {can && (
            <ActionButton variant="ghost" size="sm" className="self-start rounded-md" onAct={() => { clearChatReturn(); setResumeId(null); return current.status === "closed" || current.status === "saved" ? Promise.resolve({}) : post(`/api/clarify/${enc(current.id)}/close`, {}); }} after={refresh} confirmTitle="새 대화를 시작할까요?" confirm="지금 대화를 닫고 새로 시작해요. 닫은 대화는 아래 목록에 남아요." confirmLabel="닫기">
              <MessageSquarePlus /> 새 대화
            </ActionButton>
          )}
        </>
      ) : can ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() !== "") void start().catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), "bad"));
          }}
          aria-busy={starting}
        >
          <Field label="첫 말" htmlFor={firstId}><Textarea {...fieldAria(firstId)} disabled={starting}
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              const a = enterAction({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode, repeat: e.repeat }, !starting && text.trim() !== "");
              if (a !== "pass") e.preventDefault();
              if (a === "send") void start().catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), "bad"));
            }}
            placeholder="무엇을 물어보거나 위임할까요? (비밀번호·토큰은 적지 마세요)"
            aria-label="첫 말"
          /></Field>
          <p className="text-xs text-muted-foreground">{ENTER_HINT}</p>
          {text === "" && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" role="group" aria-label="첫 말 예시">
              <span>예시</span>
              {FIRST_SAY_EXAMPLES.map((ex) => (
                <Button key={ex} type="button" variant="outline" size="sm" className="h-auto min-h-6 rounded-md px-2 py-0.5 text-left text-xs font-normal whitespace-normal" disabled={starting} onClick={() => { setText(ex); document.getElementById(firstId)?.focus(); }}>{ex}</Button>
              ))}
            </div>
          )}
          <Button type="submit" size="sm" variant="outline" className="self-end rounded-md" disabled={starting || text.trim() === ""}>
            {starting ? "대화 시작하는 중…" : "대화 시작"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{VIEWER_CHAT_NOTE}</p>
      )}
      {noBrain && (
        <Notice tone="warn">
          {noBrain}{" "}
          <button type="button" className="font-semibold underline" onClick={() => openCreate("work")}>
            {CREATE_WORK_INSTEAD}
          </button>
        </Notice>
      )}
      {/* 맡긴 뒤 결과 - 방금 맡긴 것, 아니면(새로 고침 뒤) 가장 최근에 맡긴 대화의 일감. 기존 위임 기록을 읽기만 한다. */}
      {holdHref && (
        <Notice tone="warn">
          <a href={holdHref} className="font-medium underline">
            {WATCH_HOLD_LINK}
          </a>
        </Notice>
      )}
      {resultId !== null && <WorkResult key={resultId} workItemId={resultId} />}
      {past.length > 0 && (
        <details className="rounded-lg bg-muted/40 px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">지난 대화 {past.length}개</summary>
          <ul className="mt-2 space-y-3">
            {past.map((s) => (
              <li key={s.id} className="space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <StateBadge k={s.status === "saved" ? "done" : "cancelled"} table={WORK} text={s.status === "saved" ? "위임" : "닫힘"} />
                  {s.workItemId ? (
                    <a href={`#/work/${enc(s.workItemId)}`} className="font-medium text-primary hover:underline">
                      연결된 이슈
                    </a>
                  ) : (
                    "이슈 없음"
                  )}
                </p>
                <ClarifyChat session={s} readOnly estop={estop} onSend={async () => {}} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
