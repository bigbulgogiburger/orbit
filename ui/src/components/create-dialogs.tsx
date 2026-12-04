// 만들기 대화상자 - 어디서든(버튼·⌘K·새로 만들기 메뉴) 연다. 보내는 값과 성공 뒤 행동은 옛 화면과 같다.
import { Bot, BrainCircuit, FolderGit2, FolderPlus, ListTodo, Target, UserPlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useEffect, useState } from "react";
import { AgentBuilder } from "@/components/agent-builder";
import { SessionBanner } from "@/components/session-banner";
import { FolderPicker } from "@/components/folder-picker";
import { BrainForm } from "@/components/brain-dialog";
import { SpecForm, type FieldSpec, type FormValues } from "@/components/spec-form";
import { Button } from "@/components/ui/button";
import { CodeHint, NeedBox, StaleOrLoading, WRAP_TABS } from "@/components/common";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { enc, post, put } from "@/lib/api";
import { AGENT_NEED_BRAIN, AGENT_PICK_BRAIN, BRAIN_LINK, brainPickText, defaultBrainFor, pickableBrains } from "@/lib/brains";
import { agentFormWhy, draftPreset } from "@/lib/clarify";
import { workNeed } from "@/lib/empty";
import { repoPathExample } from "@/lib/folders";
import { ROLE_DOES, ROLE_LEAD_DEFAULT_WHY, ROLE_USE, START_MODE, attachToast } from "@/lib/setup";
import { MODE, ROLE, WORK_KIND } from "@/lib/labels";
import { type BuilderChat, CLOSE_CHAT_CONFIRM, CLOSE_CHAT_FAILED, chatToClose, closeAsk, type CloseEvent } from "@/lib/confirm";
import { builderChatStore, bumpChange, closeCreate, createDirtyStore, createReturnTo, createStore_, sessionStore, toast, useStore, type CreateKind } from "@/lib/store";
import { focusBack } from "@/lib/focus-return";
import type { Agent, BrainList, Goal, Project } from "@/lib/types";
import { Notice } from "@/components/common";
import { josa } from "@/lib/plain";

export function flatGoals(roots: Goal[], indent = "· "): [string, string][] {
  const out: [string, string][] = [];
  const walk = (gs: Goal[], d: number) =>
    gs.forEach((g) => {
      out.push([g.id, `${indent.repeat(d)}${g.title}`]);
      walk(g.children, d + 1);
    });
  walk(roots, 0);
  return out;
}

const PRIORITIES: [string, string][] = [
  ["P1", "P1 긴급"],
  ["P2", "P2 높음"],
  ["P3", "P3 보통"],
  ["P4", "P4 낮음"],
];

type Spec = { fields: FieldSpec[]; submit: string; columns?: 1 | 2; onSubmit: (v: FormValues) => Promise<void>; blockWhy?: (v: Readonly<Record<string, string | boolean>>) => string | null };

function specOf(kind: Exclude<CreateKind, "brain">, preset: Record<string, string>, d: Directory & { goals: Goal[] }): Spec {
  const projectOpts: [string, string][] = d.projects.map((p) => [p.id, p.name]);
  switch (kind) {
    case "repo": {
      // 예시는 Orbit 이 도는 PC 의 운영체제를 따르고, 폴더 찾기는 전체 owner 만(서버도 403) - ORB-217. 첫 세팅·새로 만들기가 이 양식 하나를 쓴다.
      const session = sessionStore.get();
      const owner = session?.person.role === "owner";
      return {
        submit: "승인하고 붙이기",
        fields: [
          {
            name: "path", label: "저장소 경로", placeholder: repoPathExample(session?.platform), required: true, mono: true,
            ...(owner ? { pick: (value: string, set: (v: string) => void) => <FolderPicker value={value} onPick={set} /> } : {}),
            hint: owner ? "경로를 모르면 「폴더 찾기」로 이 PC 의 폴더를 열어 골라요." : undefined,
          },
          { name: "name", label: "이름(선택)" },
          // 새 프로젝트로 붙이기(프로젝트 없음)는 전체 owner 만(서버 mustManage) - 아니면 관리하는 프로젝트만 보인다(ORB-244).
          { name: "projectId", label: "붙일 프로젝트", type: "select", options: [...(owner ? [["", "새 프로젝트로 만들기"] as [string, string]] : []), ...projectOpts], value: preset.projectId ?? (owner ? "" : (projectOpts[0]?.[0] ?? "")) },
        ],
        onSubmit: async (v) => {
          const p = await post<Project & { reattached?: boolean }>("/api/repos", v);
          // 지켜볼 가지는 서버가 저장소의 지금 가지로 정한다(#243) - 맡기기가 어느 가지에서 시작하는지 붙일 때 보인다.
          // 이미 붙어 있던 저장소면 새로 붙인 것처럼 말하지 않는다(ORB-272).
          const t = attachToast(p);
          toast(t.text, t.tone);
          // 첫 세팅(ORB-196)에서 연 창은 홈에 머문다(stay) - 다음 단계가 홈 카드에 있다.
          if (preset.stay !== "1") go(`#/projects/${encodeURIComponent(p.id)}`);
        },
      };
    }
    case "project":
      return {
        submit: "만들기",
        fields: [
          { name: "name", label: "이름", required: true },
          { name: "mode", label: "종류", type: "select", options: Object.entries(MODE), value: preset.mode !== undefined && preset.mode in MODE ? preset.mode : "general" },
        ],
        onSubmit: async (v) => {
          const p = await post<Project>("/api/projects", v);
          toast(`만들었어요: ${p.name}`, "ok");
          if (preset.stay !== "1") go(`#/projects/${encodeURIComponent(p.id)}`);
        },
      };
    case "work":
      return {
        submit: "만들기",
        columns: 2,
        fields: [
          { name: "title", label: "제목", required: true, wide: true },
          { name: "projectId", label: "프로젝트", type: "select", options: projectOpts, value: preset.projectId || (d.projects[0]?.id ?? "") },
          { name: "kind", label: "종류", type: "select", options: Object.entries(WORK_KIND), value: "task" },
          { name: "priority", label: "우선순위", type: "select", options: PRIORITIES, value: "P3" },
          { name: "goalId", label: "목표(선택)", type: "select", options: [["", "없음"], ...flatGoals(d.goals, "  ")], value: preset.goalId ?? "" },
          { name: "status", label: "처음 상태", type: "select", options: [["todo", "할 일 - 담당이 가져갈 수 있어요"], ["backlog", "백로그"]], value: "todo", wide: true },
          { name: "body", label: "설명", type: "textarea" },
        ],
        onSubmit: async (v) => {
          await post("/api/work", v);
          toast("이슈를 만들었어요", "ok");
        },
      };
    case "agent":
      return {
        submit: "만들기",
        columns: 2,
        fields: agentFields(preset, d, projectOpts),
        // 두뇌가 있는데 고른 값이 목록에 없으면(역할에 맞는 두뇌가 없어 빈 값 포함, ORB-312 3) '골라 주세요'가 먼저 - 두뇌가 하나도 없을 때의 빈 값은 agentFormWhy 가 '먼저 연결'로 말한다(ORB-320 11)
        blockWhy: (v) => (d.brains.length > 0 && !d.brains.some((b) => b.name === v.brain) ? AGENT_PICK_BRAIN : agentFormWhy(v, d.owner === true, d.agents)),
        onSubmit: async (v) => {
          if (v.brain === undefined) throw new Error(AGENT_NEED_BRAIN);
          const a = await post<Agent>("/api/agents", v);
          // 어디서 만들든 같은 성공 알림(ORB-363 H3). 첫 세팅에서 연 창(stay)은 홈에 머물고, 그 밖은 지금처럼 그 에이전트로 간다.
          toast(`에이전트 ${a.name}${josa(a.name, "을", "를")} 만들었어요`, "ok");
          // 설명해서 만든 초안이면 대화에 저장 연결만 적는다(에이전트는 바로 위 기존 API 로 이미 만들었다). 실패해도 에이전트는 그대로다.
          if (preset.clarifyId) await put(`/api/clarify/${enc(preset.clarifyId)}/saved`, { agentId: a.id }).catch(() => toast("대화에 저장 연결을 적지 못했어요 - 에이전트는 만들어졌어요", "warn"));
          if (preset.stay !== "1") go(`#/agents/${encodeURIComponent(a.id)}`);
        },
      };
    case "goal":
      return {
        submit: "만들기",
        fields: [
          { name: "title", label: "제목", required: true },
          { name: "parentId", label: "상위 목표", type: "select", options: [["", "없음"], ...flatGoals(d.goals)], value: preset.parentId ?? "" },
          { name: "body", label: "설명", type: "textarea" },
        ],
        onSubmit: async (v) => {
          await post("/api/goals", v);
          toast("목표를 만들었어요", "ok");
        },
      };
    case "person":
      return {
        submit: "추가",
        fields: [
          { name: "name", label: "이름", required: true },
          { name: "role", label: "역할", type: "select", options: [["approver", "approver(결정 가능)"], ["viewer", "viewer(보기만)"]], value: "approver" },
        ],
        onSubmit: async (v) => {
          await post("/api/people", v);
          toast(`추가했어요: ${String(v.name)}`, "ok");
        },
      };
  }
}

type Directory = { projects: Project[]; agents: Agent[]; brains: BrainList["brains"]; reviewProfiles: string[]; reviewProfilesError: boolean; /** 전체 owner 인가 - 프로젝트 없는 에이전트(전사)는 전체 owner 만(ORB-244). */ owner?: boolean };

/**
 * 에이전트 양식 칸. 설명해서 만든 초안(ORB-197)은 이름·직함·역할·지침만 기본값으로 채운다(draftPreset) -
 * 두뇌는 역할에 맞는 것만 기본값(defaultBrainFor, ORB-312), AI 리뷰 두뇌·보고 대상·깨우는 간격은 양식 기본값이고, 스스로 집기·바로 시작 스위치는 preset 과 무관하게 늘 꺼진 채로 시작한다(사람이 직접 켠다).
 */
export function agentFields(preset: Record<string, string>, d: Directory, projectOpts: [string, string][] = d.projects.map((p): [string, string] => [p.id, p.name])): FieldSpec[] {
  const role = preset.role !== undefined && Object.hasOwn(ROLE, preset.role) ? preset.role : "lead";
  const brain = defaultBrainFor(role, d.brains);
  // 담당이 아직 없는 프로젝트인가 - 칸에서 지금 고른 프로젝트로 판단한다(창을 연 순간의 preset 이 아니라, 리뷰 H-5). 기본값 '담당'은 그대로(ORB-363 H4)
  const leadMissing = (pid: string) => pid !== "" && !d.agents.some((a) => a.projectId === pid && a.role === "lead" && a.status !== "retired");
  return [
          { name: "name", label: "이름(영어 소문자·숫자·-)", required: true, placeholder: "shop-lead", mono: true, value: preset.name ?? "" },
          // 프로젝트 없는 에이전트는 전체 owner 만(서버 mustManage) - 아니면 관리하는 프로젝트만(ORB-244).
          // 전체 owner 에게 두 탭(설명해서·양식)의 기본은 같다: 고를 수 있는 프로젝트가 꼭 하나면 그것을 미리 고르고(고를 것이 하나 - 예행 측정 J2), 여럿이면 '없음' - 말없이 목록 첫 프로젝트로 잡지 않는다(ORB-272).
          // owner 가 아니면 '없음'이 없다: 양식은 하나면 그것·여럿이면 '프로젝트를 고르세요', 설명 탭은 관리하는 첫 프로젝트(빈 값을 고를 수 없다).
          // 정해 준 값(프로젝트 화면에서 연 창 · 대화 초안의 프로젝트, 빈 값 포함)이 있으면 그대로. 고르지 않으면 「만들기」가 꺼지고 이유(agentFormWhy). 설명 탭은 agent-builder 의 initialBuilderProject.
          {
            name: "projectId", label: "프로젝트", type: "select", options: [["", d.owner === true ? "없음(전사)" : "프로젝트를 고르세요"] as [string, string], ...projectOpts], value: preset.projectId ?? (projectOpts.length === 1 ? projectOpts[0]![0] : ""),
            pick: (v) => (leadMissing(v) ? <p className="text-xs text-pretty text-muted-foreground" data-testid="lead-missing">{ROLE_LEAD_DEFAULT_WHY}</p> : null),
          },
          // 설명은 두 칸의 폭을 써서 역할의 뜻과 선택 조건을 읽을 수 있게 한다.
          { name: "role", label: "역할", type: "select", options: Object.entries(ROLE).map(([k, name]): [string, string] => [k, ROLE_USE[k] ? `${name} - ${ROLE_USE[k]}` : name]), value: role, pick: (v) => <RoleHelp role={v} />, wide: true },
          {
            name: "brain",
            label: "모델",
            type: "select",
            // 역할에 맞는 두뇌만 기본값으로(ORB-312 3) - 맞는 것이 없으면 '두뇌를 고르세요'가 보이고 상태도 빈 값(보이는 값 = 보낼 값), 「만들기」는 이유와 함께 꺼진다.
            // '고르세요'는 늘 둔다 - 창을 연 채 두뇌 목록이 다시 읽혀 기본값이 바뀌어도(양식 상태는 처음 값) 빈 상태가 칸에 그대로 보이게(Codex r1). 이름표는 ORB-320 2 의 한 꼴.
            // 고르는 줄에는 이름만 - 종류·로그인 방식·모델은 칸 아래 한 줄(긴 글이 칸에서 잘리던 것, ORB-363 J1·J2 Minor)
            options: d.brains.length > 0 ? [["", "모델을 고르세요"] as [string, string], ...d.brains.map((b): [string, string] => [b.name, b.name])] : [["", "고를 수 있는 모델이 없어요"]],
            value: brain,
            pick: (v) => {
              const b = d.brains.find((x) => x.name === v);
              return b ? <p className="text-xs text-pretty text-muted-foreground">{brainPickText(b)}</p> : null;
            },
          },
          {
            name: "reviewBrain",
            label: "AI 리뷰 모델(선택)",
            type: "select",
            options: [["", "안 씀"], ...d.reviewProfiles.map((n): [string, string] => [n, n])],
            value: "",
            hint: d.reviewProfilesError
              ? "리뷰 프로필 목록을 읽지 못했어요 - 지금은 안 쓰고 만든 뒤 에이전트 상세에서 고를 수 있어요"
              : "안 고르면 AI 리뷰 없이 돌아요 - merge 는 사람 검토 기록이 있어야 할 수 있어요",
            advanced: true,
          }, // GUARD:orb184-review-brain
          { name: "reportsTo", label: "보고 대상", type: "select", options: [["", "없음"], ...d.agents.filter((a) => a.status !== "retired").map((a): [string, string] => [a.id, a.name])], value: role === "ops" ? d.agents.find((a) => a.projectId === preset.projectId && a.role === "lead" && a.status !== "retired")?.id ?? "" : "", advanced: role !== "ops" },
          { name: "title", label: "직함(선택)", value: preset.title ?? "" },
          { name: "heartbeatSec", label: "깨우는 간격(초)", type: "number", value: "300", advanced: true },
          // 일을 시작하는 방식(담당 에이전트만) - 뜻·기본값(둘 다 꺼짐)·켜지는 조건은 그대로, 말만 쉽게(ORB-363 덧붙임). 둘째는 승인을 건너뛴다는 것을 글이 말한다.
          // 스스로 가져오기는 담당만, 바로 시작은 담당이 가져온 이슈를 맡은 에이전트의 설정으로 정한다(리뷰 H-1 - 담당이 아니어도 효과가 있다)
          { name: "autoPickup", label: START_MODE.pickup, hint: START_MODE.pickupHint, type: "checkbox", value: false }, // GUARD:orb153-pickup-label
          { name: "autoStart", label: START_MODE.start, hint: START_MODE.startHint, type: "checkbox", value: false }, // GUARD:orb153-start-label
          { name: "instructions", label: "지침(선택)", type: "textarea", value: preset.instructions ?? "" },
  ];
}

/** 고른 역할이 하는 일 한 줄 + 원값 표지(ORB-363 H4). 문장은 lib/setup ROLE_DOES(서버 코드에서 확인한 동작만). 담당이 아니면 두 선택이 언제 효과가 있는지도. */
function RoleHelp({ role }: { role: string }) {
  const does = ROLE_DOES[role];
  if (does === undefined) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-pretty text-muted-foreground" data-testid="role-help">
      <span className="min-w-0 flex-[1_1_12rem]">
        {does}
        {role !== "lead" && <> {START_MODE.notLead}</>}
      </span>
      <CodeHint code={role} title="역할 원값" />
    </p>
  );
}

/** 에이전트 만들기 - 설명해서 만들기(되묻기 대화, ORB-197)와 양식으로 직접. 초안은 양식을 채울 뿐이고 저장은 양식의 [만들기]만. */
/** 서버 대화 닫기(ORB-538) - 실패해도 창은 이미 닫혔다, 알림만. 답하는 중이면 서버가 요청을 기억했다가 답이 끝나는 대로 닫는다. */
function closeChatOnServer(id: string): void {
  void post(`/api/clarify/${enc(id)}/close`, {}).catch(() => toast(CLOSE_CHAT_FAILED, "warn"));
}

/** 첫 요청이 돌아오기 전에 「닫기」를 확인한 요청 번호들 - 요청마다 따로라 다음 창의 대화가 앞 표시를 덮지 않는다(Codex r1). */
const closeWhenStarted = new Set<number>();
/** 가장 늦게 시작한 첫 요청 번호 - 그보다 앞 요청의 늦은 응답은 지금 창의 대화 표시를 바꾸지 않는다(Codex d1). */
let latestStart = 0;

/**
 * AgentBuilder 가 알린 설명 대화(ORB-538) - 확인한 「닫기」가 닫을 id 를 적어 둔다.
 * 닫기로 표시한 요청의 id 가 돌아오면 바로 닫는다. 앞 요청의 늦은 알림은 지금 창의 표시(다른 번호)를 지우지 않는다.
 */
export function noteBuilderChat(chat: BuilderChat): void {
  const now = builderChatStore.get();
  const mine = (token: number): boolean => now !== null && "starting" in now && now.token === token;
  if (chat !== null && "gone" in chat) {
    closeWhenStarted.delete(chat.gone);
    if (mine(chat.gone)) builderChatStore.set(null);
    return;
  }
  if (chat !== null && "id" in chat && chat.token !== undefined && closeWhenStarted.delete(chat.token)) {
    if (mine(chat.token)) builderChatStore.set(null);
    closeChatOnServer(chat.id);
    return;
  }
  if (chat !== null && "starting" in chat) latestStart = Math.max(latestStart, chat.token);
  else if (chat !== null && "id" in chat && chat.token !== undefined && chat.token < latestStart) return; // 앞 창의 늦은 응답 - 닫기를 확인하지 않은 대화는 그대로 둔다
  builderChatStore.set(chat);
}

/** 확인한 「닫기」 - id 를 알면 바로 닫고, 첫 요청이 돌아오는 중이면 그 번호를 표시해 돌아오는 대로 닫는다. */
function closeBuilderChat(): void {
  const target = chatToClose(builderChatStore.get());
  builderChatStore.set(target.next);
  if (target.id !== null) closeChatOnServer(target.id);
  if (target.token !== null) closeWhenStarted.add(target.token);
}

function AgentCreate({ preset }: { preset: Record<string, string> }) {
  const [mode, setMode] = useState<"describe" | "form">(preset.mode === "form" ? "form" : "describe");
  const [filled, setFilled] = useState<Record<string, string>>(preset);
  const permit = usePermit();
  const dirReady = useDir().ready;
  const blocked = dirReady ? createBlock("agent", preset, permit) : null;
  if (blocked !== null) return <Notice tone="warn">{blocked}</Notice>;
  return (
    <div className="flex flex-col gap-4">
      {/* 만드는 방법 두 갈래 - 밑줄 탭(F 의 탭 모양, ORB-363 J2) */}
      <Tabs value={mode} onValueChange={(v) => setMode(v === "form" ? "form" : "describe")}>
        <TabsList aria-label="만드는 방법" className={WRAP_TABS}>
          {(["describe", "form"] as const).map((m) => (
            <TabsTrigger key={m} value={m}>
              {m === "describe" ? "설명해서 만들기" : "양식으로 직접"}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {/* 설명 탭은 프로젝트 칸의 처음 값을 그릴 때 한 번 정한다 - 목록을 받기 전에 그리면 '없음'으로 굳어 양식 탭과 달라지므로 받은 뒤에만 그린다(양식 탭과 같은 뼈대) */}
      {mode === "describe" ? (
        dirReady ? (
          <AgentBuilder
            projectId={preset.projectId ?? ""}
            resumeClarifyId={preset.resumeClarifyId}
            onChat={noteBuilderChat}
            onDraft={(s) => {
              if (s.draft === null) return;
              setFilled({ ...preset, ...draftPreset(s.draft), projectId: s.projectId ?? "", clarifyId: s.id });
              setMode("form");
            }}
          />
        ) : (
          <CreateLoading />
        )
      ) : (
        <CreateBody key={JSON.stringify(filled)} kind="agent" preset={filled} />
      )}
    </div>
  );
}

/**
 * 만들기 창의 '읽는 중' 뼈대 - 목록을 받기 전(양식·설명 탭 공통). 다른 탭에서 로그인이 바뀌었으면 그 사실을 말한다(StaleOrLoading).
 * 목록(사람·에이전트·프로젝트)을 한 번도 받지 못한 채 읽기가 실패했으면 읽는 중이 아니다 - 끝없는 뼈대 대신 못 읽었다고 말하고 다시 읽게 한다.
 */
function CreateLoading() {
  const dir = useDir();
  // 못 읽음도 StaleOrLoading 안에 둔다 - 다른 탭에서 로그인이 바뀐 옛 탭이면 그 안내가 먼저다
  if (dir.readyError)
    return (
      <StaleOrLoading>
        <Notice tone="warn" action={<Button size="sm" variant="outline" onClick={() => dir.reloadDirectory?.()}>다시 읽기</Button>}>
          사람·에이전트·프로젝트 목록을 읽지 못했어요.
        </Notice>
      </StaleOrLoading>
    );
  return (
    <StaleOrLoading>
      <div className="space-y-3 py-2" aria-busy="true">
        <div className="shimmer h-8 rounded-md" />
        <div className="shimmer h-8 rounded-md" />
        <div className="shimmer h-8 w-1/2 rounded-md" />
      </div>
    </StaleOrLoading>
  );
}

function CreateBody({ kind, preset }: { kind: Exclude<CreateKind, "brain">; preset: Record<string, string> }) {
  const dir = useDir();
  const permit = usePermit();
  const needBrains = kind === "agent";
  const needGoals = kind === "work" || kind === "goal";
  const brains = useApi<BrainList>(needBrains ? "/api/brains" : null);
  const goals = useApi<{ roots: Goal[] }>(needGoals ? "/api/goals" : null);
  const ready = dir.ready && (!needBrains || brains.data !== undefined) && (!needGoals || goals.data !== undefined);
  if (!ready) return <CreateLoading />;
  // 프로젝트가 없으면 칸 대신 먼저 할 일 + 「저장소 붙이기」「빈 프로젝트 만들기」 - 같은 창에서 그 만들기로 바뀐다(ORB-247)
  const need = kind === "work" ? workNeed(dir.projects) : null;
  if (need !== null) return <NeedBox need={need} />;
  // 권한(ORB-244): 할 수 없는 사람에게는 양식 대신 이유 한 줄 - 프로젝트 칸은 그 사람이 할 수 있는 프로젝트만.
  const blocked = createBlock(kind, preset, permit);
  if (blocked !== null) return <Notice tone="warn">{blocked}</Notice>;
  const scoped = kind === "work" || kind === "repo" || kind === "agent" ? new Set(permit.projectsFor(kind === "work" ? "decide" : "manage")) : null;
  const usableBrains = pickableBrains(brains.data);
  const spec = specOf(kind, preset, { projects: scoped === null ? dir.projects : dir.projects.filter((p) => scoped.has(p.id)), agents: dir.agents, brains: usableBrains, reviewProfiles: brains.data?.reviewProfiles ?? [], reviewProfilesError: brains.data?.reviewProfilesError === true, goals: goals.data?.roots ?? [], owner: permit.person?.role === "owner" });
  const noBrain = kind === "agent" && usableBrains.length === 0;
  return (
      <SpecForm
        fields={spec.fields}
        submitLabel={spec.submit}
        columns={spec.columns}
        blockWhy={spec.blockWhy}
        whyShownAbove={noBrain ? AGENT_NEED_BRAIN : null}
        whyBeforeSubmit={kind === "agent"}
        footer={noBrain ? (
          <p className="basis-full text-right text-xs text-pretty text-warn">
            <span aria-hidden="true">▲</span> {AGENT_NEED_BRAIN}{" "}
            <a href="#/brains" onClick={() => closeCreate()} className="font-medium underline">{BRAIN_LINK}</a>
          </p>
        ) : undefined}
        // 열리면 첫 칸에 초점 - 에이전트 창은 탭이 먼저라 뺀다(화살표로 탭을 옮기는 사람의 초점을 양식이 뺏지 않게)
        focusFirst={kind !== "agent"}
        onSubmit={async (v) => {
          await spec.onSubmit(v);
          bumpChange();
          closeCreate();
        }}
      />
  );
}

/** 만들기 창을 열어도 할 수 없는 경우의 이유(위 막대·⌘K·각 화면 버튼이 같은 판단을 쓴다). 할 수 있으면 null. */
function createBlock(kind: Exclude<CreateKind, "brain">, preset: Record<string, string>, permit: ReturnType<typeof usePermit>): string | null {
  const pid = preset.projectId ? preset.projectId : null;
  if (kind === "work") return pid !== null ? permit.why("decide", pid) : permit.whyCreate("work");
  if (kind === "repo" || kind === "agent") return pid !== null ? permit.why("manage", pid) : permit.whyCreate(kind);
  if (kind === "project") return permit.why("createProject");
  if (kind === "goal") return permit.why("decide", null);
  return permit.why("owner");
}

const HEAD: Record<CreateKind, { icon: typeof Bot; title: string; description: string }> = {
  repo: { icon: FolderGit2, title: "저장소 붙이기", description: "이 PC 의 git 저장소 경로예요. 승인한 저장소에서만 검사·리뷰를 돌려요." },
  project: { icon: FolderPlus, title: "프로젝트 만들기", description: "프로젝트는 저장소 0~N개와 담당 에이전트를 가져요. 저장소 없는 운영(SM) 프로젝트도 돼요." },
  work: { icon: ListTodo, title: "이슈 만들기", description: "'할 일'로 두면 담당 에이전트가 가져가 위임할 수 있어요. 사람은 만들고·막고·끝내요." },
  agent: { icon: Bot, title: "에이전트 만들기", description: "프로젝트마다 담당(lead) 하나가 새 변경·이슈·기한을 지켜보고, 아래 에이전트에게 위임해요." },
  goal: { icon: Target, title: "목표 만들기", description: "목표 → 이슈로 이어져요. 진척은 아래 이슈에서 세요." },
  brain: { icon: BrainCircuit, title: "모델 추가", description: "모델은 에이전트가 생각할 때 쓰는 AI 예요. 종류와 로그인 방식, 모델을 골라요." },
  person: { icon: UserPlus, title: "사람 추가", description: "그 사람은 이 PC 터미널에서 'npx orbit open --as 이름' 으로 로그인 링크를 받아요." },
};

export function CreateDialogs() {
  const intent = useStore(createStore_);
  const dir = useDir();
  const setupProjectId = intent?.kind === "agent" && intent.preset?.stay === "1" ? intent.preset.projectId : undefined;
  const setupProject = setupProjectId ? dir.projects.find((p) => p.id === setupProjectId && !p.archived) : undefined;
  const editBrain = intent?.kind === "brain" ? intent.preset?.edit : undefined;
  const head = intent ? (editBrain !== undefined ? { ...HEAD.brain, title: "모델 고치기", description: editBrain } : HEAD[intent.kind]) : null;
  const I = head?.icon ?? Bot;
  const wide = intent?.kind === "agent" || intent?.kind === "work" || intent?.kind === "brain";
  const dirty = useStore(createDirtyStore);
  const [askClose, setAskClose] = useState(false);
  // Esc·바깥 누르기·닫기 버튼 - 진행 중인 대화가 있으면 바로 닫지 않고 창 안에서 묻는다(ORB-251).
  const step = (ev: CloseEvent) => {
    const r = closeAsk(ev, dirty);
    setAskClose(r.asking);
    // 확인한 「닫기」만 서버 대화도 닫는다(ORB-538). 첫 요청이 돌아오는 중이면 돌아오는 대로 noteBuilderChat 이 닫는다.
    if (r.closeChat) {
      closeBuilderChat();
    }
    if (r.close) closeCreate();
  };
  // 대화가 비면(양식으로 직접·저장 뒤 닫힘) 묻던 것도 지운다 - 다음 창에 남지 않게.
  useEffect(() => {
    if (!dirty) setAskClose(closeAsk("clean", dirty).asking);
  }, [dirty]);
  const onOpenChange = (o: boolean) => {
    if (!o) step("request");
  };
  return (
    <Dialog open={intent !== null} onOpenChange={onOpenChange}>
      <DialogContent className={wide ? "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl" : "max-h-[calc(100dvh-2rem)] overflow-y-auto"} onCloseAutoFocus={(e) => { if (focusBack(createReturnTo(), document)) e.preventDefault(); }}>
        {intent && head && (
          <>
            <DialogHeader className="flex-row items-start gap-3 text-left">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <I className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 space-y-1">
                <DialogTitle className="text-base font-semibold">{head.title}</DialogTitle>
                {setupProject && <p className="break-words text-sm font-medium">처음 고른 프로젝트 {setupProject.name}</p>}
                <DialogDescription className="text-pretty">{head.description}</DialogDescription>
              </div>
            </DialogHeader>
            <SessionBanner inline />
            {askClose && dirty && (
              <div role="alertdialog" aria-label="대화 닫기 확인" className="space-y-2 rounded-lg bg-warn-soft p-3 text-sm">
                <p className="font-medium text-warn">{CLOSE_CHAT_CONFIRM}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="destructive" onClick={() => step("confirm")}>
                    닫기
                  </Button>
                  <Button type="button" size="sm" variant="outline" autoFocus onClick={() => step("keep")}>
                    계속 쓰기
                  </Button>
                </div>
              </div>
            )}
            {intent.kind === "brain" ? (
              <BrainForm key={JSON.stringify(intent)} editName={editBrain} preferAuth={intent.preset?.preferAuth === "api-key" ? "api-key" : undefined} />
            ) : intent.kind === "agent" ? (
              <AgentCreate key={JSON.stringify(intent)} preset={intent.preset ?? {}} />
            ) : (
              <CreateBody key={JSON.stringify(intent)} kind={intent.kind} preset={intent.preset ?? {}} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
