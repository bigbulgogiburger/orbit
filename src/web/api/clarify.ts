// 되묻기 대화 API(ORB-197·198).
// 에이전트 만들기 대화(purpose agent): 모든 길은 그 프로젝트를 관리하는 사람(canManageProject, 프로젝트 없는 대화는 전체 owner)만.
// 일감 대화(purpose work, ORB-198): 시작·턴·초안·닫기·맡기기는 그 프로젝트의 결정 권한(canApprove - 일감 만들기·맡기기와 같은 권한), 읽기는 로그인한 사람 누구나(viewer 는 읽기만).
// 질문 수·예산 1번을 맡은 run·점유는 서버만 정한다 - 요청 본문의 asked·charged_run·counts_run 같은 값은 읽지 않는다.
// 맡기기(commit)는 이 층에만 있다 - src/clarify/ 는 createWork·beginDelegate 를 import 하지 않는다(모듈 경계). 여기서 기존 길을 같은 권한 검사·같은 규칙으로 부른다.
import { exportNewWork } from "../../core/hooks.ts";
import type { App } from "../../core/app.ts";
import { audit } from "../../core/audit.ts";
import { tx } from "../../core/db.ts";
import { OrbitError, idOf, intIn } from "../../core/errors.ts";
import { SANDBOX_NOTE, beginDelegate } from "../../delegate/index.ts";
import { getAgent } from "../../org/agents.ts";
import { type Person, canApprove, canManageProject, getProject } from "../../org/projects.ts";
import { createWork, getWork, updateWork } from "../../org/work.ts";
import { holdPickupWhileStarting, releasePickupHold } from "../../heartbeat/pickup-scope.ts";
import { ensureHeartbeat } from "../../heartbeat/store.ts";
import { clarifyDraft, clarifyTurn, closeClarify, getSession, markSaved, startClarify, startWorkClarify, viewOf } from "../../clarify/engine.ts";
import { humanText } from "../../clarify/format.ts";
import { type Session, claim, linkWork, listSessions, release } from "../../clarify/store.ts";
import { route } from "../router.ts";

function mustManage(app: App, person: Person, projectId: string | null): void {
  if (projectId !== null) getProject(app, projectId);
  const ok = projectId === null ? person.role === "owner" : canManageProject(app, person.id, projectId);
  if (!ok) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 에이전트를 만들 권한이 없어요`);
}
function mustApprove(app: App, person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
}
/** 대화를 바꾸는 길의 권한 - 목적마다 다르다. */
const mustChange = (app: App, person: Person, s: Session): void => (s.purpose === "work" ? mustApprove(app, person, s.projectId) : mustManage(app, person, s.projectId));
const optProject = (v: unknown): string | null => (v === undefined || v === null || v === "" ? null : idOf(v, "프로젝트"));
const sessionFor = (app: App, person: Person, id: unknown) => {
  const s = getSession(app, idOf(id, "대화"));
  mustChange(app, person, s);
  return s;
};

route("GET", "/api/clarify", ({ app, query, person }) => {
  const purpose = query.get("purpose") ?? "agent";
  if (purpose === "work") {
    // 일감 대화 목록 - 에이전트 또는 일감 하나로 좁힌다(읽기 전용, 로그인한 사람 누구나).
    const agentId = query.get("agentId");
    const workItemId = query.get("workItemId");
    const refinement = query.get("refinement");
    if (refinement !== null && refinement !== "0" && refinement !== "1") throw new OrbitError("BAD_INPUT", "refinement 는 0 또는 1로 골라 주세요");
    if (agentId === null && workItemId === null) throw new OrbitError("BAD_INPUT", "agentId 나 workItemId 를 주세요");
    const sessions = listSessions(app, { purpose, ...(agentId !== null ? { agentId: idOf(agentId, "에이전트") } : {}), ...(workItemId !== null ? { workItemId: idOf(workItemId, "이슈") } : {}), ...(refinement !== null ? { refinement: refinement === "1" } : {}) }).map((s) => viewOf(app, s));
    // 화면이 입력·[맡기기]를 보일지 - 서버가 다시 검사한다(이 값은 표시용).
    let canChat = false;
    if (agentId !== null) { try { canChat = canApprove(app, person.id, getAgent(app, idOf(agentId, "에이전트")).projectId); } catch { canChat = false; } }
    if (workItemId !== null) canChat = canApprove(app, person.id, getWork(app, idOf(workItemId, "이슈")).projectId);
    return { sessions, canChat };
  }
  if (purpose !== "agent") throw new OrbitError("BAD_INPUT", "대화 목적이 틀려요");
  const projectId = optProject(query.get("projectId"));
  mustManage(app, person, projectId);
  return { sessions: listSessions(app, { purpose, projectId }).map((s) => viewOf(app, s)) };
});
route("POST", "/api/clarify", ({ app, body, person, actor }) => {
  if (body.purpose === "work") {
    const workItemId = body.workItemId === undefined ? undefined : idOf(body.workItemId, "이슈");
    const existing = workItemId === undefined ? undefined : getWork(app, workItemId);
    if (existing !== undefined) mustApprove(app, person, existing.projectId);
    let agent: { id: string; projectId: string | null };
    try { agent = getAgent(app, idOf(body.agentId, "에이전트")); } catch (e) { if (e instanceof OrbitError && e.code === "BAD_INPUT") throw e; throw new OrbitError("NOT_FOUND", "그 에이전트가 없어요"); }
    mustApprove(app, person, agent.projectId);
    return startWorkClarify(app, { agentId: agent.id, brain: body.brain, text: body.text, existing }, actor);
  }
  const projectId = optProject(body.projectId);
  mustManage(app, person, projectId);
  return startClarify(app, { purpose: body.purpose, projectId, brain: body.brain, text: body.text }, actor);
});
route("GET", "/api/clarify/:id", ({ app, params, person }) => {
  const s = getSession(app, idOf(params.id, "대화"));
  if (s.purpose !== "work") mustManage(app, person, s.projectId);
  return viewOf(app, s);
});
route("POST", "/api/clarify/:id/turn", ({ app, params, body, person, actor }) => clarifyTurn(app, sessionFor(app, person, params.id).id, body.text, actor));
route("POST", "/api/clarify/:id/draft", ({ app, params, person, actor }) => clarifyDraft(app, sessionFor(app, person, params.id).id, actor));
route("POST", "/api/clarify/:id/close", ({ app, params, person, actor }) => closeClarify(app, sessionFor(app, person, params.id).id, actor));
route("PUT", "/api/clarify/:id/saved", ({ app, params, body, person, actor }) => {
  const s = sessionFor(app, person, params.id);
  if (s.purpose !== "agent") throw new OrbitError("BAD_INPUT", "이슈 대화는 위임(commit)로만 저장해요");
  let agent: { id: string; projectId: string | null };
  try { agent = getAgent(app, idOf(body.agentId, "에이전트")); } catch { throw new OrbitError("NOT_FOUND", "그 에이전트가 없어요"); }
  mustManage(app, person, agent.projectId);
  return markSaved(app, s.id, agent, actor);
});

const COMMIT_KEYS = ["title", "body", "kind", "priority"];

// 기존 요청은 저장만 한다. 실행은 사람이 에이전트를 골라 기존 위임 API로 시작한다.
route("POST", "/api/clarify/:id/apply", ({ app, params, body, person, actor }) => {
  const s = sessionFor(app, person, params.id);
  if (s.purpose !== "work" || !s.refinement || !s.workItemId) throw new OrbitError("CONFLICT", "기존 이슈를 정리한 대화만 반영할 수 있어요");
  if (Object.keys(body).some((k) => !["title", "body", "priority", "version"].includes(k))) throw new OrbitError("BAD_INPUT", "반영할 수 있는 칸은 제목과 본문, 우선순위, version 이에요");
  const version = intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER);
  if (version !== s.refinement.version) throw new OrbitError("CONFLICT", "대화를 시작한 뒤 이슈가 바뀌었어요 - 새 대화에서 다시 확인해 주세요");
  const title = humanText(body.title, app, 200);
  const text = body.body === "" ? "" : humanText(body.body, app, 20_000);
  const owner = claim(app, s.id, "apply", ["drafted"]);
  if (!owner) throw new OrbitError("CONFLICT", "초안이 나온 대화만 한 번 반영할 수 있어요");
  let item: ReturnType<typeof getWork>;
  try {
    item = tx(app.db, () => {
      const w = getWork(app, s.workItemId!);
      if (w.source !== "local" || !["todo", "backlog", "blocked"].includes(w.status)) throw new OrbitError("CONFLICT", "진행 전인 로컬 이슈만 정리할 수 있어요");
      const updated = updateWork(app, w.id, version, { title, body: text, ...(body.priority === undefined ? {} : { priority: body.priority }) }, actor);
      if (!linkWork(app, s.id, owner, w.id)) throw new OrbitError("CONFLICT", "대화 결과를 연결하지 못했어요");
      audit(app, actor, "clarify.apply", s.id, { workItemId: w.id });
      return updated;
    });
  } finally {
    release(app, s.id, owner);
    app.bus.emit("clarify", { id: s.id, projectId: s.projectId ?? undefined });
  }
  return { session: viewOf(app, getSession(app, s.id)), item };
});

/**
 * 맡기기(ORB-198) - 사람이 화면에서 본(고친) 최종 값 {title, body, kind, priority} 로 기존 createWork(담당 = 대화의 에이전트, 출처 local, 만든 사람 = 누른 사람)
 * → 기존 beginDelegate(웹 맡기기와 같은 권한 검사). 초안 값을 서버가 몰래 쓰지 않는다. 대화는 drafted 일 때만, 한 번만(점유 → saved 연결을 맡기기 전에 적는다).
 * 맡기기가 보류·거절이면 일감은 남고 이유를 돌려준다(사람이 일감을 만들고 맡기기를 눌렀을 때와 같은 결과).
 */
route("POST", "/api/clarify/:id/commit", async ({ app, params, body, person, actor }) => {
  const s = getSession(app, idOf(params.id, "대화"));
  if (s.purpose !== "work") throw new OrbitError("BAD_INPUT", "에이전트 만들기 대화는 위임하지 않아요");
  mustApprove(app, person, s.projectId);
  if (s.refinement !== null) throw new OrbitError("CONFLICT", "기존 이슈의 정리는 반영(apply)으로 저장해 주세요");
  const extra = Object.keys(body).filter((k) => !COMMIT_KEYS.includes(k));
  if (extra.length > 0) throw new OrbitError("BAD_INPUT", `위임에 받지 않는 칸이에요: ${extra.slice(0, 5).join(", ")}`);
  if (s.status !== "drafted") throw new OrbitError("CONFLICT", "초안이 나온 대화만 위임할 수 있어요. 이 대화는 이미 위임했거나 닫혔거나 아직 대화 중이에요");
  if (s.projectId === null || s.agentId === null) throw new OrbitError("CONFLICT", "에이전트·프로젝트가 없는 대화예요");
  // 사람 글이라도 비밀은 가린다(대화 글과 같은 규칙) - 일감 본문에 원문 비밀이 남지 않게.
  const title = humanText(body.title, app, 200);
  const text = body.body === undefined || body.body === null || body.body === "" ? "" : humanText(body.body, app, 20_000);
  ensureHeartbeat(app); // 표지 표를 덩어리 밖에서, 대화를 점유하기 전에 먼저 만든다(실패해도 대화가 점유된 채 남지 않게)
  const owner = claim(app, s.id, "commit", ["drafted"]);
  if (owner === null) throw new OrbitError("CONFLICT", "이 대화는 이미 맡겼거나 지금 다른 요청을 처리 중이에요");
  // 덩어리가 이슈를 만들고 '위임 시작 중' 표지를 달면, 그 뒤 무엇이 실패해도 바깥 finally 가 표지를 푼다(#546 리뷰).
  let workId: string | null = null;
  let held: string | null = null; // 덩어리 안에서 표지를 단 이슈 - 덩어리가 되돌려져도(COMMIT 실패) 같은 프로세스 표지를 풀게
  try {
    try {
      // 일감 만들기와 대화 잇기는 한 덩어리 - 잇지 못하면 일감도 남지 않는다(두 번 만들어지는 틈이 없다).
      workId = tx(app.db, () => {
        const w = createWork(app, { projectId: s.projectId!, title, body: text, kind: body.kind, priority: body.priority, assigneeAgentId: s.agentId, source: "local" }, actor);
        if (!linkWork(app, s.id, owner, w.id)) throw new OrbitError("CONFLICT", "대화를 이슈에 연결하지 못했어요");
        audit(app, actor, "clarify.commit", s.id, { purpose: "work", workItemId: w.id, agentId: s.agentId });
        exportNewWork(app, w.id, "chat"); // ORB-236 스위치를 켠 트래커에도
        // 덩어리가 끝나 이슈가 보이는 순간부터 위임 시작이 끝날 때까지 담당이 집지 않게(#546) - 집으면 시작 카드 · 알림을 냈다가 곧 만료한다.
        // 덩어리의 마지막 일이라 그 뒤에 되돌려질 일이 없다(같은 프로세스 표지가 없는 이슈에 남지 않게).
        held = w.id;
        holdPickupWhileStarting(app, w.id);
        return w.id;
      });
    } finally {
      release(app, s.id, owner);
      app.bus.emit("clarify", { id: s.id, projectId: s.projectId });
    }
    const w = getWork(app, workId);
    let delegate: { runId: string | null; status: string; hold: string | null; error?: { code: string; message: string } };
    try {
      const started = await beginDelegate(app, { workItemId: w.id, agentId: s.agentId, repoRoot: null, seenVersion: w.version, actor, trigger: "human", reason: "대화에서 사람이 위임", beforeStart: () => mustApprove(app, person, w.projectId) });
      delegate = { runId: started.runId, status: started.status, hold: started.hold };
    } catch (e) {
      if (!(e instanceof OrbitError)) throw e;
      delegate = { runId: null, status: "not-started", hold: e.message, error: { code: e.code, message: e.message } };
    }
    return { session: viewOf(app, getSession(app, s.id)), workItemId: w.id, delegate, note: SANDBOX_NOTE };
  } finally {
    if (held !== null) {
      // 시작 · 보류 · 거절 · 오류 어느 쪽이든 끝났다. 표지 지우기 · 화면 갱신 신호의 실패가 이미 정해진 위임 결과를 바꾸지 않는다 -
      // 같은 프로세스 표지는 먼저 풀리고, DB 표지가 남으면 기한(10분)이 푼다.
      try {
        releasePickupHold(app, held);
      } catch {
        /* 기한이 푼다 */
      }
      if (workId !== null) {
        try {
          app.bus.emit("work", { id: workId, projectId: s.projectId }); // 열린 이슈 화면이 '시작하는 중'을 다시 읽게
        } catch {
          /* 다음 갱신 신호까지 화면이 늦을 뿐이다 */
        }
      }
    }
  }
});
