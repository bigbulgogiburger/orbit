// 스킬 API(ORB-30) - 목록·본문 보기·제안·끄기·되돌리기·run 에서 스킬 요약 요청. 켜기는 여기서 하지 않는다(승인 카드 적용으로만).
// 권한: 프로젝트 스킬은 그 프로젝트의 owner·approver, 전체 스킬(모든 프로젝트 두뇌 지시에 붙음)은 전체 owner 만.
import type { App } from "../../core/app.ts";
import { OrbitError, idOf, oneOfValue } from "../../core/errors.ts";
import { type Approval, getApproval } from "../../approvals/approvals.ts";
import { type Person, canApprove } from "../../org/projects.ts";
import { getRun } from "../../org/runs.ts";
import { estopState } from "../../heartbeat/index.ts";
import { SKILL_STATUSES, type Skill, type SkillStatus, getSkill, listSkills, proposeSkill, retireSkill, revertSkill, skillPackage, skillSize } from "../../skills/skills.ts";
import { requestSkillProposal, skillCandidates } from "../../skills/summary.ts";
import { buildTurn, stopDraft, testDraft } from "../../skills/draft-runs.ts";
import { closeDraft, createDraft, draftDetail, draftTitle, editEvals, getDraft, listDrafts, proposeDraft, saveFeedback } from "../../skills/drafts.ts";
import { intIn } from "../../core/errors.ts";
import { route } from "../router.ts";

function mustDecide(app: App, person: Person, scope: "global" | "project", projectId: string | null): void {
  const ok = scope === "global" ? person.role === "owner" : projectId !== null && canApprove(app, person.id, projectId);
  if (!ok) throw new OrbitError("FORBIDDEN", scope === "global" ? "전체 스킬은 전체 owner 만 다룰 수 있어요" : `${person.name} 님은 이 프로젝트의 스킬을 다룰 권한이 없어요`);
}

const cardOf = (app: App, s: Skill): Pick<Approval, "id" | "status" | "answer" | "answeredByName" | "expiredReason" | "version"> | null => {
  if (s.approvalId === null) return null;
  try {
    const a = getApproval(app, s.approvalId);
    return { id: a.id, status: a.status, answer: a.answer, answeredByName: a.answeredByName, expiredReason: a.expiredReason, version: a.version };
  } catch {
    return null;
  }
};

// drafts 고정 길을 :id 보다 먼저 등록한다. 모든 작업은 기존 스킬과 같은 결정 권한을 쓴다.
route("GET", "/api/skills/drafts", ({ app, person, query }) => ({ drafts: listDrafts(app, query.get("projectId") || undefined).filter((d) => {
  try { mustDecide(app, person, d.scope, d.projectId); return true; } catch { return false; }
}).map((d) => ({ ...d, title: draftTitle(app, d) })) }));
route("POST", "/api/skills/drafts", ({ app, person, actor, body }) => {
  const target = body.targetSkillId === undefined ? null : getSkill(app, idOf(body.targetSkillId, "스킬"));
  const scope = target?.scope ?? oneOfValue(body.scope, ["global", "project"] as const, "범위");
  const projectId = target?.projectId ?? (scope === "project" ? idOf(body.projectId, "프로젝트") : null);
  mustDecide(app, person, scope, projectId);
  return createDraft(app, body, actor);
});
route("GET", "/api/skills/drafts/:id", ({ app, person, params, query }) => {
  const d = getDraft(app, idOf(params.id, "만들기 대화"));
  mustDecide(app, person, d.scope, d.projectId);
  // estop: 지금 모두 멈춤인지(ORB-324) - 지난 시험이 모두 멈춤으로 막혔어도 지금 풀렸으면 화면이 지난 일로 말한다. 켜고 끄면 하트비트 변경 알림으로 다시 읽는다.
  return { ...draftDetail(app, d.id, query.has("iteration") ? intIn(query.get("iteration"), "반복", -1, d.iteration) : undefined), estop: estopState(app.home).on };
});
for (const action of ["turn", "test", "stop", "evals", "feedback", "improve", "propose", "close"] as const) {
  route("POST", `/api/skills/drafts/:id/${action}`, ({ app, person, actor, params, body }) => {
    const d = getDraft(app, idOf(params.id, "만들기 대화"));
    mustDecide(app, person, d.scope, d.projectId);
    switch (action) {
      case "turn": return buildTurn(app, d.id, body.message, actor);
      case "improve": return buildTurn(app, d.id, undefined, actor, true);
      case "test": return testDraft(app, d.id, actor, body);
      case "stop": return stopDraft(app, d.id).then(() => ({ stopped: true }));
      case "evals": return editEvals(app, d.id, body.evals);
      case "feedback": return saveFeedback(app, d.id, intIn(body.iteration, "반복", 0, d.iteration), body.feedback);
      case "propose": return proposeDraft(app, d.id, actor);
      case "close": return closeDraft(app, d.id, actor);
    }
  });
}

route("GET", "/api/skills", ({ app, query }) => {
  const st = query.get("status");
  const status = st === null || st === "" ? undefined : (oneOfValue(st, SKILL_STATUSES, "상태") as SkillStatus);
  const pid = query.get("projectId");
  const projectId = pid === null || pid === "" ? undefined : idOf(pid, "프로젝트");
  return {
    skills: listSkills(app, { status, projectId }).map((s) => ({ ...s, card: cardOf(app, s), size: skillSize(app, s) })),
    candidates: skillCandidates(app, projectId).map((c) => ({ run: c.run, request: c.request })),
  };
});

route("GET", "/api/skills/:id", ({ app, params }) => {
  const s = getSkill(app, idOf(params.id, "스킬"));
  return { skill: s, ...skillPackage(app, s), card: cardOf(app, s) };
});

route("POST", "/api/skills", ({ app, body, actor, person }) => {
  const scope = oneOfValue(body.scope ?? "project", ["global", "project"] as const, "스킬 범위");
  const projectId = scope === "project" ? idOf(body.projectId, "프로젝트") : null;
  mustDecide(app, person, scope, projectId);
  return proposeSkill(app, { text: body.text, files: body.files, scope, projectId }, actor);
});

// status: 화면이 확인창을 열 때 본 상태(제안·켜짐). 주면 그 사이 바뀌었을 때 409 - "제안 거두기"를 눌렀는데 그 사이 켜진 스킬을 끄지 않게.
route("POST", "/api/skills/:id/retire", ({ app, params, body, actor, person }) => {
  const s = getSkill(app, idOf(params.id, "스킬"));
  mustDecide(app, person, s.scope, s.projectId);
  const seen = body.status === undefined || body.status === null ? null : oneOfValue(body.status, SKILL_STATUSES, "본 상태");
  return retireSkill(app, s.id, actor, seen);
});

route("POST", "/api/skills/:id/revert", ({ app, params, actor, person }) => {
  const s = getSkill(app, idOf(params.id, "스킬"));
  mustDecide(app, person, s.scope, s.projectId);
  return revertSkill(app, s.id, actor);
});

// 사람이 "이 run 에서 스킬 제안"을 누름 - 두뇌를 한 번 더 부르는 별도 run(예산이 쓰인다)이라 그 프로젝트의 결정 권한이 있어야 한다.
route("POST", "/api/runs/:id/skill-proposal", async ({ app, params, actor, person }) => {
  const r = getRun(app, idOf(params.id, "run"));
  mustDecide(app, person, r.projectId === null ? "global" : "project", r.projectId);
  return requestSkillProposal(app, r.id, actor);
});
