import type { App } from "../core/app.ts";
import { statSync } from "node:fs";
import { childEnv } from "../runner/secrets.ts";
import { resolveExecutable } from "../runner/proc.ts";
import { one, run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { admit } from "../core/hooks.ts";
import { canApprove } from "../org/projects.ts";
import { endRun, getRun, startRun } from "../org/runs.ts";
import { getSource } from "./store.ts";
import { appliedTemplate, personOf } from "./template-card.ts";
import { loadCredentials } from "./secrets.ts";
import { errorsInMessages } from "./group.ts";
import { TemplateReadError, templateRead } from "./transport.ts";
import type { Step, TestReport } from "./types.ts";
export async function testTemplate(app: App, templateId: string, actor: string): Promise<TestReport> {
  const tpl = appliedTemplate(app, templateId); const s = getSource(app, tpl.sourceId);
  if (!canApprove(app, personOf(actor), s.projectId)) throw new OrbitError("FORBIDDEN", "이 프로젝트의 결정 권한이 없다");
  const check = (runId?: string): void => {
    appliedTemplate(app, templateId);
    const a = admit(app, { kind: "observe", trigger: "human", agentId: s.agentId, projectId: s.projectId, ...(runId ? { runId } : {}) });
    if (!a.ok) throw new OrbitError("HOLD", `${a.code}: ${a.reason}`);
  };
  const runId = tx(app.db, () => {
    const busy = one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", s.id)?.busy_run;
    if (busy && getRun(app, busy).status === "running") throw new OrbitError("CONFLICT", "이미 읽는 중이다");
    check();
    const r = startRun(app, { kind: "manual", agentId: s.agentId, projectId: s.projectId, refs: { observe: true, operation: "template-test", templateId }, leaseSec: 120 });
    run(app.db, "UPDATE observe_sources SET busy_run = ? WHERE id = ?", r.id, s.id);
    run(app.db, "UPDATE observe_templates SET test = NULL WHERE id = ?", templateId);
    return r.id;
  });
  const names: Step["step"][] = ["cli", "credentials", "response", "parse", "errors", "sample"];
  const report: TestReport = { templateId, hash: tpl.hash, at: app.now().toISOString(), ok: false, steps: [] };
  let phase: Step["step"] = "cli";
  const pass = (step: Step["step"], reason: string, detail?: string) => {
    report.steps.push({ step, ok: true, reason, ...(detail === undefined ? {} : { detail }) });
  };
  try {
    const exe = resolveExecutable(tpl.spec.program.exe, childEnv(app.env));
    let entryExists = true;
    if (tpl.spec.program.prefix[0] === "-I" && tpl.spec.program.prefix.length === 2) {
      try { entryExists = statSync(tpl.spec.program.prefix[1]!).isFile(); } catch { entryExists = false; }
    }
    if (!exe || !entryExists) throw new OrbitError("HOLD", "CLI 실행 파일 또는 python 진입 파일을 못 찾았어요 — .cmd 대신 python.exe -I 진입점을 고정하세요");
    pass("cli", "셸 없이 실행할 CLI 파일을 찾았어요"); phase = "credentials";
    const credentials = await loadCredentials(app, s, tpl.spec);
    pass("credentials", s.connection.kind === "cli-template" && s.connection.auth.kind === "keys" ? "필요한 금고 필드를 읽었어요" : "CLI 로그인 응답을 확인해요"); phase = "response";
    const events = await templateRead(app, s, tpl, credentials, { start: s.cursor.since, end: app.now().getTime() }, () => check(runId), {
      response: () => { pass("response", "CLI 응답 완료(종료 코드 0, 잘림 없음) — 남은 페이지는 ④에서 확인해요"); phase = "parse"; },
      parsed: async events => {
        pass("parse", `로그 ${events.length}줄을 해석했어요 — ${tpl.spec.cli === "aws" && tpl.spec.args[1] === "get-log-events" ? "전진 토큰 반복으로 끝 확인" : "남은 페이지 없음"}`); phase = "errors";
        const pieces = await errorsInMessages(events, s);
        pass("errors", events.length ? `에러 줄 수 ${pieces.length}` : "에러 줄 수 0 — 시간 창 안에 로그가 없거나 필터가 좁아요"); phase = "sample";
      },
    });
    const sample = events.flatMap(e => e.text.split(/\r?\n/)).slice(0, 20).join("\n").slice(0, 2000);
    if (credentials.values.some(v => v.length >= 4 && sample.includes(v))) throw new TemplateReadError("sample", "가린 뒤에도 비밀 값이 남아 샘플을 보여 줄 수 없어요");
    check(runId); pass("sample", "가린 샘플을 확인했어요(최대 20줄·2000자)", sample);
    report.ok = report.steps.length === 6 && report.steps.every(s => s.ok === true);
  } catch (e) {
    if (e instanceof TemplateReadError) phase = e.step;
    const failed = names.indexOf(phase);
    report.steps = report.steps.filter(x => names.indexOf(x.step) < failed);
    report.steps.push({ step: phase, ok: false, reason: e instanceof OrbitError ? e.message : "시험 읽기를 확인하지 못했어요" });
    for (const step of names.slice(failed + 1)) report.steps.push({ step, ok: "skipped", reason: `앞 단계 ${failed + 1} 실패` });
  } finally {
    try {
      // Finish gate can fail while the read was in flight. A failed attempt replaces the previous green report.
      try { check(runId); } catch { report.ok = false; report.steps = names.map((step, i) => ({ step, ok: i === 0 ? false : "skipped", reason: i === 0 ? "시험 중 카드·ESTOP·예산 조건이 바뀌었어요" : "앞 단계 1 실패" })); }
      run(app.db, "UPDATE observe_templates SET test = ?, updated_at = ? WHERE id = ? AND hash = ?", JSON.stringify(report), app.now().toISOString(), templateId, tpl.hash);
      endRun(app, runId, { status: report.ok ? "succeeded" : "failed", outcome: "template-tested", summary: "명령 틀 시험 읽기 6단계", usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costStatus: "unpriced" });
      app.bus.emit("observe", { id: s.id, projectId: s.projectId });
    } finally { run(app.db, "UPDATE observe_sources SET busy_run = NULL WHERE id = ? AND busy_run = ?", s.id, runId); }
  }
  return report;
}
