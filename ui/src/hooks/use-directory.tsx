// 화면 전체가 같이 쓰는 목록(사람·에이전트·프로젝트·지금 할 일·최근 실행·열린 승인·일감).
// 원본 id(person:psn-…) 대신 이름을 보여 주고, 사이드바 개수·⌘K 찾기·에이전트 표정에 쓴다.
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useApi } from "./use-api";
import { recheckSession } from "@/lib/api";
import { rolesForMe } from "@/lib/session-change";
import { sessionStore, useStore } from "@/lib/store";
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
  workCounts?: { open: number; blocked: number; monitoring: number } | undefined;
  monitoringWork?: WorkItem[] | undefined;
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
      if (a.projectId !== null && (att?.items ?? []).some((i) => i.projectId === a.projectId && (i.kind === "decide" || i.kind === "apply"))) return "waiting";
      return "idle";
    };
    return {
      ready: people.data !== undefined && agents.data !== undefined && projects.data !== undefined,
      people: ps,
      agents: as,
      projects: prs,
      myRoles,
      attention: att,
      runs: rs,
      approvals: approvals.data?.approvals ?? [],
      work: work.data?.items ?? [],
      workCounts: work.data?.counts,
      monitoringWork: monitoringWork.data?.items,
      personName,
      agentOf: (id) => (id ? aById.get(id) : undefined),
      projectOf: (id) => (id ? prById.get(id) : undefined),
      actor: (raw) => {
        const a = raw ?? "";
        if (a.startsWith("person:")) return { name: personName(a.slice(7)), kind: "person", id: a.slice(7) };
        if (a.startsWith("agent:")) return { name: aById.get(a.slice(6))?.name ?? "알 수 없는 에이전트", kind: "agent", id: a.slice(6) };
        if (a.startsWith("cli:")) return { name: `터미널 · ${a.slice(4)}`, kind: "cli" };
        if (a === "cli") return { name: "터미널", kind: "cli" };
        if (a === "system" || a === "") return { name: "Orbit", kind: "system" };
        return { name: a, kind: "other" };
      },
      leadOf: (pid) => (pid ? as.find((a) => a.projectId === pid && a.role === "lead" && a.status !== "retired") : undefined),
      moodOf,
    };
  }, [people.data, agents.data, projects.data, myRoles, attention.data, runs.data, approvals.data, work.data, monitoringWork.data]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDir(): Directory {
  const v = useContext(Ctx);
  if (v === null) throw new Error("DirectoryProvider 밖");
  return v;
}
