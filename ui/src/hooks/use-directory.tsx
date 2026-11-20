// 화면 전체가 같이 쓰는 목록(사람·에이전트·프로젝트·지금 할 일·최근 실행·열린 승인·일감).
// 원본 id(person:psn-…) 대신 이름을 보여 주고, 사이드바 개수·⌘K 찾기·에이전트 표정에 쓴다.
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useApi } from "./use-api";
import { recheckSession } from "@/lib/api";
import { otherActorName } from "@/lib/labels";
import { waitsOn } from "@/lib/pickup";
import { rolesForMe } from "@/lib/session-change";
import { sessionChangeStore, sessionStore, useStore } from "@/lib/store";
import type { Agent, Approval, Attention, Person, Project, Run, WorkItem } from "@/lib/types";

export type Mood = "idle" | "working" | "waiting" | "error" | "sleeping" | "retired";
export const MOOD_TEXT: Record<Mood, string> = {
  idle: "쉬는 중",
  working: "일하는 중",
  waiting: "사람을 기다려요",
  error: "문제가 생겼어요",
  sleeping: "멈춰 있어요",
  retired: "은퇴",
};

export type Directory = {
  ready: boolean;
  people: Person[];
  agents: Agent[];
  projects: Project[];
  /** 로그인한 사람 자신의 프로젝트 구성원 역할(ORB-244). 아직 못 읽었으면 null. */
  myRoles: Record<string, string> | null;
  attention: Attention | undefined;
  runs: Run[];
  approvals: Approval[];
  work: WorkItem[];
  /** 사이드바 개수는 마지막 읽기가 성공했고 세션이 바뀌지 않았을 때만 보인다. */
  countReady: { attention: boolean; approvals: boolean; work: boolean; agents: boolean };
  /** 홈 '볼 일' 수는 모니터링 이슈를 가려야 셀 수 있다 - 대기열과 모니터링 이슈(열린 상태 전부) 읽기가 성공해야 ready(RV11). 일반 이슈 목록에는 묶지 않는다(RV11b). */
  waitingState?: "ready" | "loading" | "failed";
  workCounts?: { open: number; blocked: number; monitoring: number } | undefined;
  monitoringWork?: WorkItem[] | undefined;
  /**
   * 읽는 중과 못 읽음을 가르는 값(ORB-363) — 데이터가 undefined·[] 인 것만으로는 "읽는 중"·"못 읽음"·"0건"을 구별할 수 없어서.
   * attentionError·monitoringError: 아직 받은 데이터 없이 실패했으면 그 오류(데이터가 있으면 보던 값을 그대로 두고 null).
   * workLoaded: 이슈 목록(/api/work)을 한 번이라도 받았으면 true — false 면 work 가 [] 여도 "이슈 0"이 아니다. 옛 사본이 이 칸을 안 주면(undefined) 모름으로 읽는다.
   */
  attentionError?: Error | null;
  /** 보던 목록은 있는데 가장 최근 읽기가 실패했다 - 목록이 낡았을 수 있다(상세 화면의 상태 띠는 이것도 '확인 못 함'으로 말한다). */
  attentionStale?: boolean;
  /** 사람·에이전트·프로젝트 목록 가운데 아직 한 번도 받지 못한 것의 읽기 오류 - ready 가 거짓일 때 '읽는 중'과 '못 읽음'을 가른다. */
  readyError?: Error | null;
  reloadDirectory?: () => void;
  reloadAttention?: () => void;
  workLoaded?: boolean;
  monitoringError?: Error | null;
  reloadMonitoring?: () => void;
  personName: (id: string | null | undefined) => string;
  agentOf: (id: string | null | undefined) => Agent | undefined;
  projectOf: (id: string | null | undefined) => Project | undefined;
  /** "person:<id>"·"agent:<id>"·"cli:<사용자>"·"system" 을 사람이 읽는 이름으로. */
  actor: (a: string | null | undefined) => { name: string; kind: "person" | "agent" | "system" | "cli" | "other"; id?: string };
  leadOf: (projectId: string | null | undefined) => Agent | undefined;
  moodOf: (a: Agent) => Mood;
};

const Ctx = createContext<Directory | null>(null);

const ERRORISH = /err|fail|crash|오류|실패/i;

export function DirectoryProvider({ children }: { children: ReactNode }) {
  const people = useApi<{ people: Person[] }>("/api/people");
  const agents = useApi<{ agents: Agent[]; runStates: Record<string, { running: boolean; latestStatus: Run["status"] | null }> }>("/api/agents?all=1");
  const projects = useApi<{ projects: Project[]; myRoles?: Record<string, string>; rolesFor?: string }>("/api/projects");
  const attention = useApi<Attention>("/api/attention");
  const runs = useApi<{ runs: Run[] }>("/api/runs?limit=60");
  const approvals = useApi<{ approvals: Approval[] }>("/api/approvals?status=open&status=answered");
  const work = useApi<{ items: WorkItem[]; counts?: { open: number; blocked: number; monitoring: number } }>("/api/work");
  const monitoringWork = useApi<{ items: WorkItem[] }>("/api/work?monitoring=1&status=backlog&status=todo&status=in_progress&status=in_review&status=blocked");
  // 내 역할은 이 탭의 사람 것일 때만 받는다(묶음 1) — 다른 탭의 새 로그인(새 쿠키)으로 읽힌 역할은 버리고 세션을 다시 확인한다.
  const me = useStore(sessionStore)?.person.id ?? null;
  const sessionChanged = useStore(sessionChangeStore) !== null;
  const heldRoles = useRef<Record<string, string> | null>(null);
  const { roles: myRoles, foreign } = rolesForMe(me, projects.data, heldRoles);
  useEffect(() => {
    if (foreign) recheckSession();
  }, [foreign, projects.data]);

  const value = useMemo<Directory>(() => {
    const ps = people.data?.people ?? [];
    const as = agents.data?.agents ?? [];
    const prs = projects.data?.projects ?? [];
    const rs = runs.data?.runs ?? [];
    const att = attention.data;
    const pById = new Map(ps.map((p) => [p.id, p]));
    const aById = new Map(as.map((a) => [a.id, a]));
    const prById = new Map(prs.map((p) => [p.id, p]));
    const personName = (id: string | null | undefined) => (id ? (pById.get(id)?.name ?? "알 수 없는 사람") : "");
    const moodOf = (a: Agent): Mood => {
      if (a.status === "retired") return "retired";
      if (a.status === "paused") return "sleeping";
      if (a.holds.some((h) => ERRORISH.test(h))) return "error";
      if (a.holds.length > 0) return "waiting";
      const state = agents.data?.runStates?.[a.id];
      if (state === undefined) return "waiting";
      if (state.running) return "working";
      if (state.latestStatus === "failed") return "error";
      // 사람을 기다림 - 자기가 낸 카드, 자기 후보의 결정, 담당(lead)이면 낸 이가 없는 그 프로젝트의 결정(lib/pickup waitsOn 한 곳).
      // 프로젝트 단위로만 보면 결정 하나에 그 프로젝트의 모든 에이전트가 '사람을 기다려요'가 됐다.
      // 후보의 주인은 서버가 줄에 실어 준다 - 여기 실행 목록(최근 60건)으로 찾으면 다른 실행이 쌓일 때 기분이 저절로 뒤집힌다.
      if ((att?.items ?? []).some((i) => (i.kind === "decide" || i.kind === "apply") && waitsOn(a, i))) return "waiting";
      return "idle";
    };
    return {
      ready: people.data !== undefined && agents.data !== undefined && projects.data !== undefined,
      readyError: (people.data === undefined ? people.error : null) ?? (agents.data === undefined ? agents.error : null) ?? (projects.data === undefined ? projects.error : null),
      reloadDirectory: () => { people.reload(); agents.reload(); projects.reload(); },
      people: ps,
      agents: as,
      projects: prs,
      myRoles,
      attention: att,
      runs: rs,
      approvals: approvals.data?.approvals ?? [],
      work: work.data?.items ?? [],
      countReady: {
        attention: !sessionChanged && att !== undefined && attention.error === null,
        approvals: !sessionChanged && approvals.data !== undefined && approvals.error === null,
        work: !sessionChanged && work.data !== undefined && work.error === null,
        agents: !sessionChanged && agents.data !== undefined && agents.error === null,
      },
      waitingState: attention.error != null || monitoringWork.error != null ? "failed"
        : att === undefined || monitoringWork.data === undefined ? "loading" : "ready",
      workCounts: work.data?.counts,
      monitoringWork: monitoringWork.data?.items,
      attentionError: att === undefined ? attention.error : null,
      attentionStale: att !== undefined && attention.error != null,
      reloadAttention: attention.reload,
      workLoaded: work.data !== undefined,
      monitoringError: monitoringWork.data === undefined ? monitoringWork.error : null,
      reloadMonitoring: monitoringWork.reload,
      personName,
      agentOf: (id) => (id ? aById.get(id) : undefined),
      projectOf: (id) => (id ? prById.get(id) : undefined),
      actor: (raw) => {
        const a = raw ?? "";
        if (a.startsWith("person:")) return { name: personName(a.slice(7)), kind: "person", id: a.slice(7) };
        if (a.startsWith("agent:")) return { name: aById.get(a.slice(6))?.name ?? "알 수 없는 에이전트", kind: "agent", id: a.slice(6) };
        // 터미널·Orbit·서버 부품의 이름은 한 곳(labels otherActorName)에서 짓는다 - 이슈 상세의 '만든 이'와 같은 이름
        if (a.startsWith("cli:") || a === "cli") return { name: otherActorName(a), kind: "cli" };
        if (a === "system" || a === "") return { name: otherActorName(a), kind: "system" };
        return { name: otherActorName(a), kind: "other" };
      },
      leadOf: (pid) => (pid ? as.find((a) => a.projectId === pid && a.role === "lead" && a.status !== "retired") : undefined),
      moodOf,
    };
  }, [people.data, agents.data, projects.data, people.error, agents.error, projects.error, people.reload, agents.reload, projects.reload, myRoles, attention.data, attention.error, attention.reload, runs.data, approvals.data, approvals.error, work.data, work.error, monitoringWork.data, monitoringWork.error, monitoringWork.reload, sessionChanged]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDir(): Directory {
  const v = useContext(Ctx);
  if (v === null) throw new Error("DirectoryProvider 밖");
  return v;
}
