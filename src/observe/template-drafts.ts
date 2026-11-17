import { type App, newId } from "../core/app.ts";
import { migrate, one, run } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { getSource, owner } from "./store.ts";
import { personOf, proposeTemplate, templatesFor } from "./template-card.ts";
import type { TemplateCheck, TemplateSpec } from "./types.ts";

export type TemplateDraft = { id: string; sourceId: string; projectId: string; brain: string; status: "open" | "proposed"; busy: string | null; chat: { role: "human" | "assistant"; text: string; question?: boolean; runId?: string; rejected?: boolean }[]; proposal: TemplateSpec | null; check: TemplateCheck | null; approvalId: string | null; createdBy: string; at: string };
function ensureDrafts(app: App): void {
  migrate(app.db, "observe-template-drafts", [`CREATE TABLE observe_template_drafts (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, busy TEXT, data TEXT NOT NULL);`]);
}
export function getTemplateDraft(app: App, id: string): TemplateDraft {
  ensureDrafts(app);
  const r = one<{ data: string; busy: string | null }>(app.db, "SELECT data, busy FROM observe_template_drafts WHERE id = ?", id);
  if (!r) throw new OrbitError("NOT_FOUND", "명령 템플릿 대화가 없어요");
  return { ...JSON.parse(r.data) as TemplateDraft, busy: r.busy };
}
export function saveTemplateDraft(app: App, d: TemplateDraft): void {
  run(app.db, "UPDATE observe_template_drafts SET data = ? WHERE id = ?", JSON.stringify({ ...d, busy: null }), d.id);
  app.bus.emit("observe", { id: d.sourceId, projectId: d.projectId });
}
export function createTemplateDraft(app: App, sourceId: string, brain: string, actor: string): TemplateDraft {
  owner(app, personOf(actor)); ensureDrafts(app);
  const s = getSource(app, sourceId);
  if (s.connection.kind !== "cli-template") throw new OrbitError("BAD_INPUT", "명령 템플릿 소스만 대화를 만들 수 있어요");
  const d: TemplateDraft = { id: newId("tdraft", app.now()), sourceId, projectId: s.projectId, brain, status: "open", busy: null, chat: [], proposal: null, check: null, approvalId: null, createdBy: actor, at: app.now().toISOString() };
  run(app.db, "INSERT INTO observe_template_drafts VALUES (?, ?, NULL, ?)", d.id, sourceId, JSON.stringify(d));
  app.bus.emit("observe", { id: sourceId, projectId: s.projectId }); return d;
}
export function templateDraftDetail(app: App, id: string): TemplateDraft & { templates: ReturnType<typeof templatesFor> } {
  const d = getTemplateDraft(app, id); return { ...d, templates: templatesFor(app, d.sourceId) };
}
export function proposeTemplateDraft(app: App, id: string, actor: string) {
  owner(app, personOf(actor)); const d = getTemplateDraft(app, id);
  if (d.busy || !d.proposal || d.status !== "open") throw new OrbitError("HOLD", "대기 중인 제안이 필요해요");
  const card = proposeTemplate(app, d.sourceId, d.proposal, actor);
  d.status = "proposed"; d.approvalId = card.id; saveTemplateDraft(app, d); return card;
}
