import { getApproval } from "../../approvals/approvals.ts";
import { getBrain } from "../../brains/index.ts";
import { one } from "../../core/db.ts";
import { OrbitError } from "../../core/errors.ts";
import { canApprove, getProject } from "../../org/projects.ts";
import { getSource, getTemplate, owner } from "../../observe/store.ts";
import { disableTemplate, enableTemplate, templatesFor } from "../../observe/template-card.ts";
import { testTemplate } from "../../observe/template-verify.ts";
import { cliGuides } from "../../observe/cli-guide.ts";
import { createTemplateDraft, getTemplateDraft, proposeTemplateDraft, templateDraftDetail } from "../../observe/template-drafts.ts";
import { chatTemplateDraft } from "../../observe/template-draft-runs.ts";
import { type Ctx, route } from "../router.ts";

function view(c: Ctx, projectId: string): void {
  getProject(c.app, projectId);
  if (c.person.role !== "owner" && !one(c.app.db, "SELECT 1 FROM project_members WHERE project_id = ? AND person_id = ?", projectId, c.person.id)) throw new OrbitError("FORBIDDEN", "이 프로젝트의 보기 권한이 없어요");
}
route("POST", "/api/observe/sources/:id/template-drafts", c => {
  owner(c.app, c.person.id);
  if (typeof c.body.brain !== "string") throw new OrbitError("BAD_INPUT", "모델을 골라 주세요");
  const brain = getBrain(c.app, c.body.brain);
  return createTemplateDraft(c.app, c.params.id!, brain.name, c.actor);
});
route("GET", "/api/observe/template-drafts/:id", c => {
  const d = getTemplateDraft(c.app, c.params.id!); view(c, d.projectId); return templateDraftDetail(c.app, d.id);
});
route("POST", "/api/observe/template-drafts/:id/chat", c => {
  owner(c.app, c.person.id); return chatTemplateDraft(c.app, c.params.id!, c.body.message, c.actor);
});
route("POST", "/api/observe/template-drafts/:id/propose", c => {
  owner(c.app, c.person.id); return proposeTemplateDraft(c.app, c.params.id!, c.actor);
});
route("GET", "/api/observe/sources/:id/templates", c => {
  const s = getSource(c.app, c.params.id!); view(c, s.projectId);
  return { templates: templatesFor(c.app, s.id).map(t => ({ ...t, card: t.approvalId ? { ...getApproval(c.app, t.approvalId), test: t.test } : null })), cliGuides: cliGuides() };
});
// Same card plus post-application test; the immutable approval payload is never edited.
route("GET", "/api/observe/templates/:id", c => {
  const t = getTemplate(c.app, c.params.id!); const s = getSource(c.app, t.sourceId); view(c, s.projectId);
  return { template: t, card: t.approvalId ? { ...getApproval(c.app, t.approvalId), test: t.test } : null, cliGuides: cliGuides() };
});
route("POST", "/api/observe/templates/:id/test", c => {
  const t = getTemplate(c.app, c.params.id!); const s = getSource(c.app, t.sourceId);
  if (!canApprove(c.app, c.person.id, s.projectId)) throw new OrbitError("FORBIDDEN", "이 프로젝트의 결정 권한이 없어요");
  return testTemplate(c.app, t.id, c.actor);
});
route("POST", "/api/observe/templates/:id/enable", c => {
  owner(c.app, c.person.id); return enableTemplate(c.app, c.params.id!, c.actor);
});
route("POST", "/api/observe/templates/:id/disable", c => {
  owner(c.app, c.person.id); const t = getTemplate(c.app, c.params.id!); disableTemplate(c.app, t.sourceId, c.actor); return { ok: true };
});
