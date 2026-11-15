import { type App, newId } from "../core/app.ts";
import { type Approval, approvalViewHash, getApproval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { all, one, run, tx } from "../core/db.ts";
import { audit } from "../core/audit.ts";
import { OrbitError } from "../core/errors.ts";
import { canApprove, getProject } from "../org/projects.ts";
import { secretValues, outputMasker } from "../runner/secrets.ts";
import { getSource, getTemplate, ensureObserve, owner } from "./store.ts";
import { checkTemplate, CLOUD_CLI, hasProfile, requireTemplate, templateHash } from "./template.ts";
import type { Template, TemplateSpec } from "./types.ts";
export const personOf = (actor: string): string => actor.startsWith("person:") ? actor.slice(7) : actor;
export function templatesFor(app: App, sourceId: string): Template[] {
  ensureObserve(app);
  return all<{ id: string }>(app.db, "SELECT id FROM observe_templates WHERE source_id = ? ORDER BY version DESC LIMIT 100", sourceId).map(r => getTemplate(app, r.id));
}
export function templateStale(app: App, a: Approval): string | null {
  try {
    const t = getTemplate(app, String(a.payload.templateId));
    const s = getSource(app, t.sourceId);
    if (s.connection.kind !== "cli-template" || s.projectId !== a.projectId || getProject(app, s.projectId).archived || CLOUD_CLI[s.connection.cloud] !== t.spec.cli || JSON.stringify(s.connection) !== JSON.stringify(a.payload.connection)) return "원천 종류·자격 방식 또는 프로젝트가 바뀌었어요";
    if (templateHash(t.spec) !== a.payload.hash) return "틀이 바뀌었어요"; // GUARD:template-hash
    if (t.hash !== a.payload.hash || t.sourceId !== a.payload.sourceId || (t.approvalId !== a.id && !(t.approvalId === null && a.status === "open")) || t.version !== a.payload.version) return "틀 기록이 카드와 달라요";
    if (approvalViewHash(a) !== a.viewHash) return "카드 화면 해시가 바뀌었어요";
    // A proposal must not stop the previously enabled version before replacement is enabled.
    if (t.status !== "enabled" && templatesFor(app, s.id).some(x => x.version > t.version && x.approvalId !== null)) return "더 새 카드가 있어요";
    if (!checkTemplate(t.spec).ok) return "틀 정적 검사 실패";
    return null;
  } catch { return "명령 틀 대상을 확인하지 못했어요"; }
}
registerApprovalKind("observe-template", {
  label: "관측 명령 틀 고정", expireWhenStale: true,
  answerBlock: (app, _a, personId) => { try { owner(app, personId); return null; } catch { return "전체 owner 만 명령 틀을 고정해요"; } },
  staleReason: templateStale,
  apply: (app, a) => {
    const stale = templateStale(app, a); if (stale) throw new OrbitError("HOLD", stale);
    if (!a.identityVerified || a.channel === "messenger") throw new OrbitError("HOLD", "신원이 확인된 사람 카드만 적용해요");
    run(app.db, "UPDATE observe_templates SET status = 'applied', updated_at = ? WHERE id = ? AND status = 'proposed'", app.now().toISOString(), String(a.payload.templateId));
    return "적용됨, 이제 시험 읽기를 누르세요";
  },
  effectLive: (app, a) => {
    const t = getTemplate(app, String(a.payload.templateId));
    return ["applied", "enabled"].includes(t.status) && templateStale(app, a) === null;
  },
});
export function proposeTemplate(app: App, sourceId: string, spec: TemplateSpec, actor: string): Approval {
  owner(app, personOf(actor));
  const s = getSource(app, sourceId); requireTemplate(spec);
  if (s.connection.kind !== "cli-template" || CLOUD_CLI[s.connection.cloud] !== spec.cli) throw new OrbitError("HOLD", "원천과 CLI 종류가 달라요");
  if (s.connection.auth.kind === "cli-login" && spec.env.length) throw new OrbitError("HOLD", "CLI 로그인 틀에는 금고 환경 매핑을 넣지 않아요");
  if (s.connection.auth.kind === "keys" && hasProfile(spec)) throw new OrbitError("HOLD", "금고 키 틀에는 --profile 을 넣을 수 없어요 — 프로필이 금고 키 대신 쓰여요");
  if (s.connection.auth.kind === "keys" && !["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"].every(name => spec.env.some(e => e.name === name))) throw new OrbitError("HOLD", "키 방식에는 access-id·secret-key 환경 매핑이 필요해요");
  const serialized = JSON.stringify(spec);
  const mask = outputMasker(secretValues(app.env));
  if (mask(serialized) !== serialized) throw new OrbitError("HOLD", "명령 틀에 비밀 값을 넣을 수 없어요");
  const specCopy = JSON.parse(serialized) as TemplateSpec;
  return tx(app.db, () => {
    const version = (one<{ version: number }>(app.db, "SELECT MAX(version) AS version FROM observe_templates WHERE source_id = ?", sourceId)?.version ?? 0) + 1;
    const id = newId("tpl", app.now()); const at = app.now().toISOString(); const hash = templateHash(specCopy);
    run(app.db, "INSERT INTO observe_templates VALUES (?, ?, ?, ?, ?, 'proposed', NULL, NULL, ?, ?, ?)", id, sourceId, version, serialized, hash, actor, at, at);
    const argvPreview = [...specCopy.program.prefix, ...specCopy.args.map(a => typeof a === "string" ? a : `⟨${a.slot}⟩`)];
    const payload = { sourceId, templateId: id, version, hash, argvPreview, program: specCopy.program, parse: specCopy.parse, env: specCopy.env.map(e => e.name), check: checkTemplate(specCopy), connection: s.connection };
    // Keep approval issuance inside the transaction. issueApproval re-reads its card;
    // staleReason must be able to see the pending template's approval id then.
    const card = issueApproval(app, { kind: "observe-template", subjectKey: id, projectId: s.projectId, title: `${s.name}: 명령 틀 v${version} 고정`, body: `${JSON.stringify({ program: payload.program, argv: argvPreview, hash, check: payload.check }, null, 2)}\n거르기 결과 — 연결 확인은 적용 뒤 시험 읽기에서 해요. 적용만으로 실행하거나 켜지지 않아요.`, payload, createdBy: actor });
    run(app.db, "UPDATE observe_templates SET approval_id = ? WHERE id = ?", card.id, id);
    app.bus.emit("observe", { id: sourceId, projectId: s.projectId });
    return getApproval(app, card.id);
  });
}
export function appliedTemplate(app: App, templateId: string, enabledOnly = false): Template {
  const t = getTemplate(app, templateId);
  if (!t.approvalId || !(enabledOnly ? t.status === "enabled" : ["applied", "enabled"].includes(t.status))) throw new OrbitError("HOLD", enabledOnly ? "켜진 틀 없음" : "적용된 카드가 필요해요");
  const a = getApproval(app, t.approvalId);
  if (a.kind !== "observe-template" || a.status !== "applied" || a.answer !== "approve" || a.identityVerified !== true || a.channel === "messenger" || !a.answeredBy || !canApprove(app, a.answeredBy, a.projectId)) throw new OrbitError("HOLD", "적용된 사람 승인 카드가 필요해요");
  owner(app, a.answeredBy);
  const stale = templateStale(app, a); if (stale) throw new OrbitError("HOLD", stale);
  return t;
}
export function enabledTemplate(app: App, sourceId: string): Template {
  ensureObserve(app);
  const t = one<{ id: string }>(app.db, "SELECT id FROM observe_templates WHERE source_id = ? AND status = 'enabled'", sourceId);
  if (!t) throw new OrbitError("HOLD", "켜진 틀 없음");
  return appliedTemplate(app, t.id, true);
}
export function enableTemplate(app: App, templateId: string, actor: string): Template {
  owner(app, personOf(actor));
  return tx(app.db, () => {
    const t = appliedTemplate(app, templateId);
    const steps = ["cli", "credentials", "response", "parse", "errors", "sample"];
    if (!t.test || !t.test.ok || t.test.templateId !== t.id || t.test.hash !== t.hash || t.test.steps.length !== 6 || !t.test.steps.every((s, i) => s.step === steps[i] && s.ok === true)) throw new OrbitError("HOLD", "같은 해시의 최신 시험 읽기 6단계가 모두 통과해야 켤 수 있어요");
    run(app.db, "UPDATE observe_templates SET status = 'retired', updated_at = ? WHERE source_id = ? AND status = 'enabled' AND id != ?", app.now().toISOString(), t.sourceId, t.id);
    run(app.db, "UPDATE observe_templates SET status = 'enabled', updated_at = ? WHERE id = ?", app.now().toISOString(), t.id);
    audit(app, actor, "observe.template.enable", t.id, { hash: t.hash });
    app.bus.emit("observe", { id: t.sourceId }); return getTemplate(app, t.id);
  });
}
export function disableTemplate(app: App, sourceId: string, actor: string): void {
  owner(app, personOf(actor)); getSource(app, sourceId);
  run(app.db, "UPDATE observe_templates SET status = 'applied', updated_at = ? WHERE source_id = ? AND status = 'enabled'", app.now().toISOString(), sourceId);
  audit(app, actor, "observe.template.disable", sourceId, {}); app.bus.emit("observe", { id: sourceId });
}
