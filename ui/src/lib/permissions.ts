// 권한 판단 한 곳(ORB-244) - "이 사람이 이 일을 할 수 있나"를 화면 어디서나 같은 표로 정한다.
// 서버 규칙(src/web/server.ts 의 viewer 막기, src/web/api/core.ts 의 mustOwner·mustApprove·mustManage)과 같은 뜻이다.
// 표시용일 뿐이다 - 화면이 막아도 서버가 다시 검사한다(403 그대로). React 없는 순수 함수라 시험이 직접 부른다.

export type PermPerson = { id: string; role: string };
/** 로그인한 사람의 프로젝트 구성원 역할(projectId → owner·approver·viewer). 아직 못 읽었으면 null - 모름은 켜지 않는다. */
export type MyRoles = Readonly<Record<string, string>> | null | undefined;

/**
 * - change: 무엇이든 바꾸기(전체 viewer 는 서버가 모두 막는다)
 * - owner: 이 PC 전체 설정(두뇌·사람·관측 원천…) - 전체 owner 만
 * - createProject: 빈 프로젝트 만들기 - viewer 가 아니면
 * - decide: 프로젝트의 결정·검사·일감(canApprove) - 전체 owner, 그 프로젝트의 owner·approver. 프로젝트가 없으면 전체 owner·approver
 * - manage: 프로젝트 설정·저장소 붙이기·에이전트(canManageProject) - 전체 owner, 그 프로젝트의 owner. 프로젝트가 없으면 전체 owner 만
 */
export type PermAction = "change" | "owner" | "createProject" | "decide" | "manage";

export const WHY_VIEWER = "보기만 할 수 있는 계정이에요. 바꾸려면 전체 owner에게 역할을 부탁해 주세요.";
export const WHY_VIEWER_ACTION = "보기만 할 수 있어요.";
export const WHY_OWNER = "전체 owner 만 할 수 있어요 - owner 에게 부탁해 주세요";
export const WHY_NO_PROJECT_MANAGE = "프로젝트를 정하지 않은 일(새 프로젝트로 붙이기 등)은 전체 owner 만 할 수 있어요 - owner 에게 부탁해 주세요";
export const WHY_MANAGE = "이 프로젝트를 관리하는 사람(프로젝트 owner·전체 owner)만 할 수 있어요 - 그분께 부탁해 주세요";
export const WHY_DECIDE = "이 프로젝트의 결정 권한(프로젝트 owner·approver, 전체 owner)이 있는 사람만 할 수 있어요 - 그분께 부탁해 주세요";
export const WHY_CREATE_SCOPED = "저장소 붙이기·에이전트 만들기는 프로젝트 owner·전체 owner 만 할 수 있어요 - 그분께 부탁해 주세요";
export const WHY_UNKNOWN = "권한을 확인하는 중이에요";
export const WHY_SIGNED_OUT = "로그인이 필요해요";

/**
 * 이 이유가 보기 전용(viewer) 이유인가(ORB-537-10) - viewer 는 어느 동작이든 같은 WHY_VIEWER 를 받는다.
 * 그러면 화면 위에 그 한 줄만 두고 꺼진 버튼들은 그 줄을 aria-describedby 로 가리킨다(repo.tsx 방식). 버튼마다 같은 말을 되풀이하지 않는다.
 */
export const isViewerWhy = (why: string | null | undefined): boolean => why === WHY_VIEWER;

/**
 * 할 수 있으면 null, 없으면 눈에 보일 이유 한 줄(누구에게 부탁할지까지).
 * 프로젝트 역할이 필요한데 아직 못 읽었으면 WHY_UNKNOWN - 모름을 가능으로 치지 않는다.
 */
export function whyNot(action: PermAction, person: PermPerson | null | undefined, myRoles: MyRoles, projectId: string | null = null): string | null {
  if (person === null || person === undefined) return WHY_SIGNED_OUT;
  if (person.role === "owner") return null;
  if (person.role !== "approver") return person.role === "viewer" ? WHY_VIEWER : WHY_UNKNOWN; // 모르는 역할은 viewer 처럼 막는다
  // 여기부터 전체 approver
  switch (action) {
    case "change":
    case "createProject":
      return null;
    case "owner":
      return WHY_OWNER;
    case "decide": {
      if (projectId === null) return null; // 프로젝트 없는 결정은 전체 역할(approver 가능)
      if (myRoles === null || myRoles === undefined) return WHY_UNKNOWN;
      const r = myRoles[projectId];
      return r === "owner" || r === "approver" ? null : WHY_DECIDE;
    }
    case "manage": {
      if (projectId === null) return WHY_NO_PROJECT_MANAGE;
      if (myRoles === null || myRoles === undefined) return WHY_UNKNOWN;
      return myRoles[projectId] === "owner" ? null : WHY_MANAGE;
    }
  }
}

/** 이 동작을 할 수 있는 프로젝트 id 들(만들기 창의 프로젝트 칸·메뉴를 보일지). 전체 owner 는 전부. */
export function allowedProjects(action: "decide" | "manage", person: PermPerson | null | undefined, myRoles: MyRoles, projectIds: readonly string[]): string[] {
  return projectIds.filter((id) => whyNot(action, person, myRoles, id) === null);
}

/** 메뉴(위 막대 새로 만들기·⌘K)에 보일 만들기 항목 - 어느 한 곳에서라도 할 수 있어야 보인다. */
export type CreateWhat = "work" | "repo" | "project" | "agent" | "goal" | "brain" | "person";
export function canCreate(what: CreateWhat, person: PermPerson | null | undefined, myRoles: MyRoles, projectIds: readonly string[]): boolean {
  switch (what) {
    case "work":
      return allowedProjects("decide", person, myRoles, projectIds).length > 0;
    case "repo":
    case "agent":
      // 저장소·에이전트는 프로젝트 없이(새 프로젝트로) 만들 수 있는 전체 owner, 또는 관리하는 프로젝트가 있는 사람
      return whyNot("manage", person, myRoles, null) === null || allowedProjects("manage", person, myRoles, projectIds).length > 0;
    case "project":
      return whyNot("createProject", person, myRoles) === null;
    case "goal":
      return whyNot("decide", person, myRoles, null) === null;
    case "brain":
    case "person":
      return whyNot("owner", person, myRoles) === null;
  }
}

/** 승인 카드에 답할 수 있는 사람(서버 canAnswerApproval·mayManage 와 같은 뜻) - 카드에 늘 보인다. 종류를 모르면 결정 권한으로 읽는다. */
// 역할 이름은 한국어 뜻을 앞에, 원래 역할(owner·approver)은 괄호로 - 설정 화면 역할표(labels PERSON_ROLE·MEMBER_ROLE)와 같은 말(ORB-296 S16)
const WHOLE_OWNER = "전체 owner";
const DECIDERS = "결정할 수 있는 사람(owner·approver)";
export function answererText(answerBy: "approve" | "manage" | undefined, projectId: string | null): string {
  if (answerBy === "manage") return projectId === null ? WHOLE_OWNER : `이 프로젝트 관리자(프로젝트 owner)·${WHOLE_OWNER}`;
  return projectId === null ? DECIDERS : `이 프로젝트에서 ${DECIDERS}·${WHOLE_OWNER}`;
}

/** 적용할 수 있는 사람(서버 canApprove - 권한 넓히기만 전체 owner, applyRoleBlock). */
export function applierText(kind: string, projectId: string | null): string {
  if (kind === "brain-permission") return WHOLE_OWNER;
  return projectId === null ? DECIDERS : `이 프로젝트에서 ${DECIDERS}·${WHOLE_OWNER}`;
}

/** 메뉴·빈 화면에서 만들기를 못 하는 이유(어느 프로젝트도 정하지 않았을 때) - 할 수 있으면 null. */
export function whyNotCreate(what: CreateWhat, person: PermPerson | null | undefined, myRoles: MyRoles, projectIds: readonly string[]): string | null {
  if (canCreate(what, person, myRoles, projectIds)) return null;
  const base = whyNot("change", person, myRoles);
  if (base !== null) return base;
  if (what === "repo" || what === "agent") return myRoles === null || myRoles === undefined ? WHY_UNKNOWN : WHY_CREATE_SCOPED;
  if (what === "work") return myRoles === null || myRoles === undefined ? WHY_UNKNOWN : WHY_DECIDE;
  return WHY_OWNER;
}
