// 되묻기 대화 API(ORB-197) — 에이전트 만들기 대화. 모든 길은 그 프로젝트를 관리하는 사람(canManageProject, 프로젝트 없는 대화는 전체 owner)만.
// 질문 수·예산 1번을 맡은 run·점유는 서버만 정한다 — 요청 본문의 asked·charged_run·counts_run 같은 값은 읽지 않는다.
// 저장은 여기 없다: 화면이 사람이 누른 기존 POST /api/agents 로 만들고, 그 뒤 PUT /saved 로 연결만 적는다.
import type { App } from "../../core/app.ts";
import { OrbitError, idOf } from "../../core/errors.ts";
import { getAgent } from "../../org/agents.ts";
import { type Person, canManageProject, getProject } from "../../org/projects.ts";
import { clarifyDraft, clarifyTurn, closeClarify, getSession, markSaved, startClarify, viewOf } from "../../clarify/engine.ts";
import { listSessions } from "../../clarify/store.ts";
import { route } from "../router.ts";

function mustManage(app: App, person: Person, projectId: string | null): void {
  if (projectId !== null) getProject(app, projectId);
  const ok = projectId === null ? person.role === "owner" : canManageProject(app, person.id, projectId);
  if (!ok) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 에이전트를 만들 권한이 없어요`);
}
const optProject = (v: unknown): string | null => (v === undefined || v === null || v === "" ? null : idOf(v, "프로젝트"));
const sessionFor = (app: App, person: Person, id: unknown) => {
  const s = getSession(app, idOf(id, "대화"));
  mustManage(app, person, s.projectId);
  return s;
};

route("GET", "/api/clarify", ({ app, query, person }) => {
  const projectId = optProject(query.get("projectId"));
  mustManage(app, person, projectId);
  const purpose = query.get("purpose") ?? "agent";
  if (purpose !== "agent") throw new OrbitError("BAD_INPUT", "대화 목적이 틀려요");
  return { sessions: listSessions(app, { purpose, projectId }).map(viewOf) };
});
route("POST", "/api/clarify", ({ app, body, person, actor }) => {
  const projectId = optProject(body.projectId);
  mustManage(app, person, projectId);
  return startClarify(app, { purpose: body.purpose, projectId, brain: body.brain, text: body.text }, actor);
});
route("GET", "/api/clarify/:id", ({ app, params, person }) => viewOf(sessionFor(app, person, params.id)));
route("POST", "/api/clarify/:id/turn", ({ app, params, body, person, actor }) => clarifyTurn(app, sessionFor(app, person, params.id).id, body.text, actor));
route("POST", "/api/clarify/:id/draft", ({ app, params, person, actor }) => clarifyDraft(app, sessionFor(app, person, params.id).id, actor));
route("POST", "/api/clarify/:id/close", ({ app, params, person, actor }) => closeClarify(app, sessionFor(app, person, params.id).id, actor));
route("PUT", "/api/clarify/:id/saved", ({ app, params, body, person, actor }) => {
  const s = sessionFor(app, person, params.id);
  let agent: { id: string; projectId: string | null };
  try { agent = getAgent(app, idOf(body.agentId, "에이전트")); } catch { throw new OrbitError("NOT_FOUND", "그 에이전트가 없어요"); }
  mustManage(app, person, agent.projectId);
  return markSaved(app, s.id, agent, actor);
});
