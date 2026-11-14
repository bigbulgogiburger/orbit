// 권한 판단(lib/permissions.ts)을 지금 로그인한 사람·내 프로젝트 역할로 묶어 준다(ORB-244). 화면 입구마다 이것 하나를 쓴다.
import { useDir } from "./use-directory";
import { type CreateWhat, type PermAction, allowedProjects, canCreate, whyNot, whyNotCreate } from "@/lib/permissions";
import { sessionStore, useStore } from "@/lib/store";

export function usePermit() {
  const person = useStore(sessionStore)?.person ?? null;
  const dir = useDir();
  const ids = dir.projects.map((p) => p.id);
  return {
    person,
    /** 할 수 있으면 null, 아니면 화면에 보일 이유 한 줄. */
    why: (action: PermAction, projectId: string | null = null) => whyNot(action, person, dir.myRoles, projectId),
    canCreate: (what: CreateWhat) => canCreate(what, person, dir.myRoles, ids),
    /** 메뉴·빈 화면의 만들기를 못 하는 이유(할 수 있으면 null). */
    whyCreate: (what: CreateWhat) => whyNotCreate(what, person, dir.myRoles, ids),
    projectsFor: (action: "decide" | "manage") => allowedProjects(action, person, dir.myRoles, ids),
  };
}
