// 화면 소스를 vm 에서 그리는 시험용 — 권한 판단(ORB-244)은 가짜가 아니라 진짜 순수 함수(ui/src/lib/permissions.ts)를 쓰고,
// usePermit 훅만 시험이 준 가짜 저장소(useStore)·목록(useDir)에서 사람·내 역할·프로젝트를 읽어 묶는다.
import * as permissions from "../../ui/src/lib/permissions.ts";

export { permissions };

type StoreMock = { useStore?: (...a: unknown[]) => any } | undefined;
type DirMock = { useDir?: () => any } | undefined;

export function permitMock(store: unknown, dir?: unknown) {
  return {
    usePermit: () => {
      const person = (store as StoreMock)?.useStore?.()?.person ?? null;
      const d = (dir as DirMock)?.useDir?.() ?? {};
      const myRoles: Record<string, string> = d.myRoles ?? {};
      const ids: string[] = (d.projects ?? []).map((p: { id: string }) => p.id);
      return {
        person,
        why: (a: permissions.PermAction, p: string | null = null) => permissions.whyNot(a, person, myRoles, p),
        canCreate: (w: permissions.CreateWhat) => permissions.canCreate(w, person, myRoles, ids),
        whyCreate: (w: permissions.CreateWhat) => permissions.whyNotCreate(w, person, myRoles, ids),
        projectsFor: (a: "decide" | "manage") => permissions.allowedProjects(a, person, myRoles, ids),
      };
    },
  };
}
