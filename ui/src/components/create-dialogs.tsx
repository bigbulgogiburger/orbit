// 만들기 대화상자 — 어디서든(버튼·⌘K·새로 만들기 메뉴) 연다. 보내는 값과 성공 뒤 행동은 옛 화면과 같다.
import { Bot, BrainCircuit, FolderGit2, FolderPlus, ListTodo, Target, UserPlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useEffect, useState } from "react";
import { AgentBuilder } from "@/components/agent-builder";
import { SessionBanner } from "@/components/session-banner";
import { FolderPicker } from "@/components/folder-picker";
import { BrainForm } from "@/components/brain-dialog";
import { SpecForm, type FieldSpec, type FormValues } from "@/components/spec-form";
import { Button } from "@/components/ui/button";
import { NeedBox, StaleOrLoading } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { enc, post, put } from "@/lib/api";
import { AGENT_NEED_BRAIN, AGENT_PICK_BRAIN, BRAIN_LINK, brainPickText, defaultBrainFor, pickableBrains } from "@/lib/brains";
import { agentFormWhy, draftPreset } from "@/lib/clarify";
import { workNeed } from "@/lib/empty";
import { repoPathExample } from "@/lib/folders";
import { attachToast } from "@/lib/setup";
import { MODE, ROLE, WORK_KIND } from "@/lib/labels";
import { CLOSE_CHAT_CONFIRM, closeAsk, type CloseEvent } from "@/lib/confirm";
import { bumpChange, closeCreate, createDirtyStore, createReturnTo, createStore_, sessionStore, toast, useStore, type CreateKind } from "@/lib/store";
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
      // 예시는 Orbit 이 도는 PC 의 운영체제를 따르고, 폴더 찾기는 전체 owner 만(서버도 403) — ORB-217. 첫 세팅·새로 만들기가 이 양식 하나를 쓴다.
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
          // 새 프로젝트로 붙이기(프로젝트 없음)는 전체 owner 만(서버 mustManage) — 아니면 관리하는 프로젝트만 보인다(ORB-244).
          { name: "projectId", label: "붙일 프로젝트", type: "select", options: [...(owner ? [["", "새 프로젝트로 만들기"] as [string, string]] : []), ...projectOpts], value: preset.projectId ?? (owner ? "" : (projectOpts[0]?.[0] ?? "")) },
        ],
        onSubmit: async (v) => {
          const p = await post<Project & { reattached?: boolean }>("/api/repos", v);
          // 지켜볼 가지는 서버가 저장소의 지금 가지로 정한다(#243) — 맡기기가 어느 가지에서 시작하는지 붙일 때 보인다.
          // 이미 붙어 있던 저장소면 새로 붙인 것처럼 말하지 않는다(ORB-272).
          const t = attachToast(p);
          toast(t.text, t.tone);
          // 첫 세팅(ORB-196)에서 연 창은 홈에 머문다(stay) — 다음 단계가 홈 카드에 있다.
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
          { name: "status", label: "처음 상태", type: "select", options: [["todo", "할 일 - 담당이 집을 수 있음"], ["backlog", "백로그"]], value: "todo", wide: true },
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
        // 두뇌가 있는데 고른 값이 목록에 없으면(역할에 맞는 두뇌가 없어 빈 값 포함, ORB-312 3) '골라 주세요'가 먼저 — 두뇌가 하나도 없을 때의 빈 값은 agentFormWhy 가 '먼저 연결'로 말한다(ORB-320 11)
        blockWhy: (v) => (d.brains.length > 0 && !d.brains.some((b) => b.name === v.brain) ? AGENT_PICK_BRAIN : agentFormWhy(v, d.owner === true, d.agents)),
        onSubmit: async (v) => {
          if (v.brain === undefined) throw new Error(AGENT_NEED_BRAIN);
          const a = await post<Agent>("/api/agents", v);
          toast(`${a.name}${josa(a.name, "이", "가")} 합류했어요`, "ok");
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

type Directory = { projects: Project[]; agents: Agent[]; brains: BrainList["brains"]; reviewProfiles: string[]; reviewProfilesError: boolean; /** 전체 owner 인가 — 프로젝트 없는 에이전트(전사)는 전체 owner 만(ORB-244). */ owner?: boolean };

/**
 * 에이전트 양식 칸. 설명해서 만든 초안(ORB-197)은 이름·직함·역할·지침만 기본값으로 채운다(draftPreset) —
 * 두뇌는 역할에 맞는 것만 기본값(defaultBrainFor, ORB-312), AI 리뷰 두뇌·보고 대상·깨우는 간격은 양식 기본값이고, 스스로 집기·바로 시작 스위치는 preset 과 무관하게 늘 꺼진 채로 시작한다(사람이 직접 켠다).
 */
export function agentFields(preset: Record<string, string>, d: Directory, projectOpts: [string, string][] = d.projects.map((p): [string, string] => [p.id, p.name])): FieldSpec[] {
  const role = preset.role !== undefined && Object.hasOwn(ROLE, preset.role) ? preset.role : "lead";
  const brain = defaultBrainFor(role, d.brains);
  return [
          { name: "name", label: "이름(영어 소문자·숫자·-)", required: true, placeholder: "shop-lead", mono: true, value: preset.name ?? "" },
          { name: "role", label: "역할", type: "select", options: Object.entries(ROLE).map(([value, label]) => [value, `${label} (${value})`]), value: role },
          // 프로젝트 없는 에이전트는 전체 owner 만(서버 mustManage) — 아니면 관리하는 프로젝트만(ORB-244).
          // 두 탭(설명해서·양식) 모두 기본은 '없음' — 말없이 목록 첫 프로젝트로 잡지 않는다(ORB-272). 고르지 않으면 「만들기」가 꺼지고 이유(agentFormWhy).
          { name: "projectId", label: "프로젝트", type: "select", options: [["", d.owner === true ? "없음(전사)" : "프로젝트를 고르세요"] as [string, string], ...projectOpts], value: preset.projectId ?? "" },
          {
            name: "brain",
            label: "모델",
            type: "select",
            // 역할에 맞는 두뇌만 기본값으로(ORB-312 3) — 맞는 것이 없으면 '두뇌를 고르세요'가 보이고 상태도 빈 값(보이는 값 = 보낼 값), 「만들기」는 이유와 함께 꺼진다.
            // '고르세요'는 늘 둔다 — 창을 연 채 두뇌 목록이 다시 읽혀 기본값이 바뀌어도(양식 상태는 처음 값) 빈 상태가 칸에 그대로 보이게(Codex r1). 이름표는 ORB-320 2 의 한 꼴.
            options: d.brains.length > 0 ? [["", "모델을 고르세요"] as [string, string], ...d.brains.map((b): [string, string] => [b.name, brainPickText(b)])] : [["", "고를 수 있는 모델이 없어요"]],
            value: brain,
          },
          {
            name: "reviewBrain",
            label: "AI 리뷰 모델(선택)",
            type: "select",
            options: [["", "안 씀"], ...d.reviewProfiles.map((n): [string, string] => [n, n])],
            value: "",
            hint: d.reviewProfilesError
              ? "리뷰 프로필 목록을 읽지 못했어요 - 지금은 안 쓰고 만든 뒤 에이전트 상세에서 고를 수 있어요"
              : "안 고르면 AI 리뷰 없이 돌아요 - 머지는 사람 검토 기록이 있어야 열려요",
            advanced: true,
          }, // GUARD:orb184-review-brain
          { name: "reportsTo", label: "보고 대상", type: "select", options: [["", "없음"], ...d.agents.filter((a) => a.status !== "retired").map((a): [string, string] => [a.id, a.name])], value: role === "ops" ? d.agents.find((a) => a.projectId === preset.projectId && a.role === "lead" && a.status !== "retired")?.id ?? "" : "", advanced: role !== "ops" },
          { name: "title", label: "직함(선택)", value: preset.title ?? "" },
          { name: "heartbeatSec", label: "깨우는 간격(초)", type: "number", value: "300", advanced: true },
          { name: "autoPickup", label: "프로젝트 리드만: 이슈 자동 배정 (시작 전 승인 요청)", type: "checkbox", value: false }, // GUARD:orb153-pickup-label
          { name: "autoStart", label: "프로젝트 리드만: 승인 없이 바로 시작 (실행 조건·예산은 그대로)", type: "checkbox", value: false }, // GUARD:orb153-start-label
          { name: "instructions", label: "지침(선택)", type: "textarea", value: preset.instructions ?? "" },
  ];
}

/** 에이전트 만들기 — 설명해서 만들기(되묻기 대화, ORB-197)와 양식으로 직접. 초안은 양식을 채울 뿐이고 저장은 양식의 [만들기]만. */
function AgentCreate({ preset }: { preset: Record<string, string> }) {
  const [mode, setMode] = useState<"describe" | "form">(preset.mode === "form" ? "form" : "describe");
  const [filled, setFilled] = useState<Record<string, string>>(preset);
  const permit = usePermit();
  const blocked = useDir().ready ? createBlock("agent", preset, permit) : null;
  if (blocked !== null) return <Notice tone="warn">{blocked}</Notice>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-1 rounded-full bg-muted p-1 text-sm" role="tablist" aria-label="만드는 방법">
        {(["describe", "form"] as const).map((m) => (
          <Button key={m} type="button" role="tab" aria-selected={mode === m} size="sm" variant={mode === m ? "default" : "ghost"} className="flex-1 rounded-full" onClick={() => setMode(m)}>
            {m === "describe" ? "설명해서 만들기" : "양식으로 직접"}
          </Button>
        ))}
      </div>
      {mode === "describe" ? (
        <AgentBuilder
          projectId={preset.projectId ?? ""}
          resumeClarifyId={preset.resumeClarifyId}
          onDraft={(s) => {
            if (s.draft === null) return;
            setFilled({ ...preset, ...draftPreset(s.draft), projectId: s.projectId ?? "", clarifyId: s.id });
            setMode("form");
          }}
        />
      ) : (
        <CreateBody key={JSON.stringify(filled)} kind="agent" preset={filled} />
      )}
    </div>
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
  if (!ready)
    return (
      <StaleOrLoading>
        <div className="space-y-3 py-2" aria-busy="true">
          <div className="shimmer h-9 rounded-full" />
          <div className="shimmer h-9 rounded-full" />
          <div className="shimmer h-9 w-1/2 rounded-full" />
        </div>
      </StaleOrLoading>
    );
  // 프로젝트가 없으면 칸 대신 먼저 할 일 + 「저장소 붙이기」「빈 프로젝트 만들기」 — 같은 창에서 그 만들기로 바뀐다(ORB-247)
  const need = kind === "work" ? workNeed(dir.projects) : null;
  if (need !== null) return <NeedBox need={need} />;
  // 권한(ORB-244): 할 수 없는 사람에게는 양식 대신 이유 한 줄 — 프로젝트 칸은 그 사람이 할 수 있는 프로젝트만.
  const blocked = createBlock(kind, preset, permit);
  if (blocked !== null) return <Notice tone="warn">{blocked}</Notice>;
  const scoped = kind === "work" || kind === "repo" || kind === "agent" ? new Set(permit.projectsFor(kind === "work" ? "decide" : "manage")) : null;
  const usableBrains = pickableBrains(brains.data);
  const spec = specOf(kind, preset, { projects: scoped === null ? dir.projects : dir.projects.filter((p) => scoped.has(p.id)), agents: dir.agents, brains: usableBrains, reviewProfiles: brains.data?.reviewProfiles ?? [], reviewProfilesError: brains.data?.reviewProfilesError === true, goals: goals.data?.roots ?? [], owner: permit.person?.role === "owner" });
  const noBrain = kind === "agent" && usableBrains.length === 0;
  return (
    <>
      {noBrain && (
        <p className="text-sm text-pretty text-warn">
          <span aria-hidden="true">▲</span> {AGENT_NEED_BRAIN}{" "}
          <a href="#/brains" onClick={() => closeCreate()} className="font-medium underline">
            {BRAIN_LINK}
          </a>
        </p>
      )}
      <SpecForm
        fields={spec.fields}
        submitLabel={spec.submit}
        columns={spec.columns}
        blockWhy={spec.blockWhy}
        whyShownAbove={noBrain ? AGENT_NEED_BRAIN : null}
        onSubmit={async (v) => {
          await spec.onSubmit(v);
          bumpChange();
          closeCreate();
        }}
      />
    </>
  );
}

/** 만들기 창을 열어도 할 수 없는 경우의 이유(위 막대·⌘K·각 화면 단추가 같은 판단을 쓴다). 할 수 있으면 null. */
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
  work: { icon: ListTodo, title: "이슈 만들기", description: "'할 일'로 두면 담당 에이전트가 집어 위임할 수 있어요. 사람은 만들고·막고·끝내요." },
  agent: { icon: Bot, title: "에이전트 만들기", description: "프로젝트마다 담당(lead) 하나가 새 변경·이슈·기한을 지켜보고, 아래 에이전트에게 위임해요." },
  goal: { icon: Target, title: "목표 만들기", description: "목표 → 이슈로 이어져요. 진척은 아래 이슈에서 세요." },
  brain: { icon: BrainCircuit, title: "모델 추가", description: "모델은 에이전트가 생각할 때 쓰는 AI 예요. 종류와 로그인 방식, 모델을 골라요." },
  person: { icon: UserPlus, title: "사람 추가", description: "그 사람은 이 PC 터미널에서 'npx orbit open --as 이름' 으로 로그인 링크를 받아요." },
};

export function CreateDialogs() {
  const intent = useStore(createStore_);
  const editBrain = intent?.kind === "brain" ? intent.preset?.edit : undefined;
  const head = intent ? (editBrain !== undefined ? { ...HEAD.brain, title: "모델 고치기", description: editBrain } : HEAD[intent.kind]) : null;
  const I = head?.icon ?? Bot;
  const wide = intent?.kind === "agent" || intent?.kind === "work" || intent?.kind === "brain";
  const dirty = useStore(createDirtyStore);
  const [askClose, setAskClose] = useState(false);
  // Esc·바깥 누르기·닫기 단추 — 진행 중인 대화가 있으면 바로 닫지 않고 창 안에서 묻는다(ORB-251).
  const step = (ev: CloseEvent) => {
    const r = closeAsk(ev, dirty);
    setAskClose(r.asking);
    if (r.close) closeCreate();
  };
  // 대화가 비면(양식으로 직접·저장 뒤 닫힘) 묻던 것도 지운다 — 다음 창에 남지 않게.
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
              <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-secondary text-primary">
                <I className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 space-y-1">
                <DialogTitle className="text-lg">{head.title}</DialogTitle>
                <DialogDescription className="text-pretty">{head.description}</DialogDescription>
              </div>
            </DialogHeader>
            <SessionBanner inline />
            {askClose && dirty && (
              <div role="alertdialog" aria-label="대화 닫기 확인" className="space-y-2 rounded-2xl border border-warn/40 bg-warn-soft p-3 text-sm">
                <p className="font-medium text-warn">{CLOSE_CHAT_CONFIRM}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="destructive" className="rounded-full" onClick={() => step("confirm")}>
                    닫기
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="rounded-full" autoFocus onClick={() => step("keep")}>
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
