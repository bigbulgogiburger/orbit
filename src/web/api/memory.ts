// 기억 API(ORB-30) — 검색(늘 한 프로젝트)·메모·색인 다시 만들기·인계 문서. 바꾸는 길은 그 프로젝트의 결정 권한(owner·approver)이 있어야 한다.
import { OrbitError, idOf, oneOfValue } from "../../core/errors.ts";
import { type MemoryKind, MEMORY_KINDS, addNote, collectDecisions, getHandoff, putHandoff, rebuildMemoryIndex, searchMemory } from "../../memory/memory.ts";
import { type Person, canApprove, getProject } from "../../org/projects.ts";
import { getWork } from "../../org/work.ts";
import type { App } from "../../core/app.ts";
import { route } from "../router.ts";

/** 이 프로젝트에 묶인 기억을 바꾸는 일은 전체 owner 이거나 그 프로젝트의 owner·approver 만. 거절하면 아무것도 바꾸지 않는다. */
function mustApprove(app: App, person: Person, projectId: string): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 메모리를 바꿀 권한이 없어요`);
}

/** 인계 문서 대상(프로젝트 또는 일감)이 속한 프로젝트. */
function projectOfTarget(app: App, scope: string, id: string): string {
  const s = oneOfValue(scope, ["project", "work"] as const, "handoff 문서 범위");
  return s === "project" ? getProject(app, idOf(id, "프로젝트")).id : getWork(app, idOf(id, "이슈")).projectId;
}

route("GET", "/api/memory", ({ app, query }) => {
  const projectId = idOf(query.get("projectId"), "프로젝트");
  // 모르는 종류는 조용히 버리지 않는다(버리면 거르기 없이 "전부"를 돌려준다) — 400.
  const kinds: MemoryKind[] = query.getAll("kind").map((k) => oneOfValue(k, MEMORY_KINDS, "메모리 종류"));
  collectDecisions(app); // 적용된 카드를 결정 기억으로 먼저 모은다(하트비트가 아직 안 돌았어도 보이게)
  return searchMemory(app, { projectId, q: (query.get("q") ?? "").slice(0, 400), kinds });
});

route("POST", "/api/memory", ({ app, body, actor, person }) => {
  mustApprove(app, person, idOf(body.projectId, "프로젝트"));
  return addNote(app, { projectId: body.projectId, title: body.title, body: body.body, kind: body.kind }, actor);
});

route("POST", "/api/memory/reindex", ({ app, body, person }) => {
  const projectId = idOf(body.projectId, "프로젝트");
  mustApprove(app, person, projectId);
  getProject(app, projectId);
  return rebuildMemoryIndex(app, projectId);
});

route("GET", "/api/handoff/:scope/:id", ({ app, params }) => getHandoff(app, params.scope, params.id));

route("PUT", "/api/handoff/:scope/:id", ({ app, params, body, actor, person }) => {
  mustApprove(app, person, projectOfTarget(app, params.scope as string, params.id as string));
  return putHandoff(app, params.scope, params.id, { body: body.body, baseId: body.baseId }, actor);
});
