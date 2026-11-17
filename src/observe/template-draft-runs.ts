import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { run } from "../core/db.ts";
import { runForApp, shutdownSignal } from "../core/drain.ts";
import { OrbitError } from "../core/errors.ts";
import { admit, registerPending } from "../core/hooks.ts";
import { brainRunInfo, getBrain, mustHold, noToolChat, noToolChatRefusal, runBrain } from "../brains/index.ts";
import { endRun, startRun, touchRun } from "../org/runs.ts";
import { outputMasker } from "../runner/secrets.ts";
import { getSource, owner } from "./store.ts";
import { loadCredentials } from "./secrets.ts";
import { personOf } from "./template-card.ts";
import { checkTemplate } from "./template.ts";
import { getTemplateDraft, saveTemplateDraft, type TemplateDraft } from "./template-drafts.ts";
import { dataBlock, draftText, parseTemplateReply, templateInstructions, type TemplateReply } from "./template-draft-format.ts";

const pending = new Set<Promise<unknown>>();
registerPending("observe-template-drafts", () => [...pending]);
export function chatTemplateDraft(app: App, id: string, message: unknown, actor: string): Promise<TemplateDraft> {
  owner(app, personOf(actor));
  const d = getTemplateDraft(app, id); const human = draftText(message, app.env);
  if (d.busy || d.status !== "open") throw new OrbitError("CONFLICT", "대화가 진행 중이거나 이미 카드가 발급됐어요");
  let selected;
  try { selected = getBrain(app, d.brain); }
  catch (e) {
    if (e instanceof OrbitError && e.code === "NOT_FOUND") throw new OrbitError("HOLD", "대화의 모델이 없어요 - 모델을 다시 골라 주세요");
    throw e;
  }
  // ORB-234: 증명 대신 "바꿀 수 없게" — 읽기 전용·noTools·빈 폴더로 돌리고, 도구 흔적이 오면 그 턴을 버린다.
  if (!noToolChat(selected)) throw new OrbitError("HOLD", noToolChatRefusal("명령 템플릿 제안"));
  const profile = { ...selected, permission: "read-only" as const, options: { ...selected.options, allowBash: false, noTools: true, toolsets: [], allowedTools: [] } };
  if (run(app.db, "UPDATE observe_template_drafts SET busy = 'chat' WHERE id = ? AND busy IS NULL", id) !== 1) throw new OrbitError("CONFLICT", "이미 대화 중이에요");
  const done = runForApp(app, async () => {
    let cwd: string | undefined; let runId: string | undefined;
    try {
      const s = getSource(app, d.sourceId);
      if (s.connection.kind !== "cli-template") throw new OrbitError("HOLD", "소스 종류가 바뀌었어요");
      const admission = admit(app, { kind: "review", trigger: "human", skillDraft: true, projectId: s.projectId, brain: profile.name, agentId: null });
      const r = startRun(app, { kind: "observe-template", projectId: s.projectId, brain: profile.name, refs: { draftId: id, ...brainRunInfo(profile) }, leaseSec: profile.timeoutSec + 300 }); runId = r.id;
      const credentials = await loadCredentials(app, s);
      d.chat = d.chat.map(m => ({ ...m, text: draftText(m.text, app.env, 24000, credentials.values) }));
      d.chat.push({ role: "human", text: draftText(human, app.env, 24000, credentials.values) }); saveTemplateDraft(app, d);
      if (!admission.ok) {
        endRun(app, r.id, { status: "held", outcome: admission.code, error: "만들기 대화의 모두 멈춤·예산 조건을 확인하세요" });
        d.chat.push({ role: "assistant", text: "만들기 대화를 시작할 조건이 안 됐어요", runId, rejected: true }); saveTemplateDraft(app, d); return d;
      }
      cwd = await mkdtemp(join(tmpdir(), "orbit-template-draft-"));
      // Only cloud/auth and masked conversation are supplied. No source object, vault ref or logs.
      const prompt = templateInstructions(s.connection.cloud, s.connection.auth.kind) + "\n" + dataBlock({ cloud: s.connection.cloud, auth: s.connection.auth.kind, chat: d.chat.slice(-40).map(({ role, text }) => ({ role, text })) });
      const beforeBrain = admit(app, { kind: "review", trigger: "human", skillDraft: true, projectId: s.projectId, brain: profile.name, agentId: null, runId });
      if (!beforeBrain.ok) throw new OrbitError("HOLD", "모델 시작 직전 모두 멈춤·예산 조건이 바뀌었어요");
      let reply: TemplateReply | undefined; let invalid = false;
      const result = await runBrain(app, profile, { cwd, prompt, signal: shutdownSignal(app), runId, onSpawn: pid => touchRun(app, runId!, { pid }), onEvent: event => { if (event.kind === "tool") invalid = true; }, onFinalText: raw => { try { parseTemplateReply(raw, app.env, credentials.values); } catch { invalid = true; } } });
      const mask = outputMasker(credentials.values);
      const cost = { usage: result.usage, costUsd: result.cost.usd, costStatus: result.cost.status, sessionKey: result.sessionKey !== null && mask(result.sessionKey) === result.sessionKey ? result.sessionKey : null };
      if (!mustHold(result) && !invalid) try { reply = parseTemplateReply(result.finalText, app.env, credentials.values); } catch { invalid = true; }
      const finished = admit(app, { kind: "review", trigger: "human", skillDraft: true, projectId: s.projectId, brain: profile.name, agentId: null, runId });
      if (!reply || !finished.ok) {
        endRun(app, runId, { status: "failed", outcome: "rejected", error: "모델 답의 JSON·비밀·완료 조건을 확인하지 못했어요", ...cost });
        d.chat.push({ role: "assistant", text: "모델 답을 받지 않았어요 - JSON·비밀·완료 조건을 확인하세요", runId, rejected: true });
      } else {
        if ("ask" in reply) d.chat.push({ role: "assistant", text: reply.ask, question: true, runId });
        else { d.proposal = reply.proposal; d.check = checkTemplate(reply.proposal); d.chat.push({ role: "assistant", text: reply.notes, runId }); }
        endRun(app, runId, { status: "succeeded", outcome: "completed", summary: "명령 템플릿 제안만 받았어요(실행 없음)", ...cost });
      }
      saveTemplateDraft(app, d); return d;
    } catch (e) {
      const held = e instanceof OrbitError && e.code === "HOLD";
      if (runId) endRun(app, runId, { status: held ? "held" : "failed", outcome: held ? "held" : "rejected", error: "만들기 대화를 마치지 못했어요" });
      d.chat.push({ role: "assistant", text: held ? "만들기 대화 보류 - 시크릿 저장소·실행 조건을 확인하세요" : "만들기 대화를 마치지 못했어요", rejected: true, ...(runId ? { runId } : {}) }); saveTemplateDraft(app, d); return d;
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true });
      run(app.db, "UPDATE observe_template_drafts SET busy = NULL WHERE id = ?", id);
      app.bus.emit("observe", { id: d.sourceId, projectId: d.projectId });
    }
  });
  pending.add(done); void done.finally(() => pending.delete(done)).catch(() => {}); return done;
}
