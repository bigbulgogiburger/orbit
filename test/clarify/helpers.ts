// 되묻기 대화 시험 도우미(ORB-197) — *.test.ts 가 아니라서 시험으로 돌지 않는다.
// 시험용 두뇌(fake)를 감싸 지시문·폴더·권한·도구 설정을 기록하고, 필요하면 도구 이벤트를 내거나 실행 중에 ESTOP 을 켠다.
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { parseClaudeLine } from "../../src/brains/claude.ts";
import type { App } from "../../src/core/app.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { memApp } from "../web/helpers.ts";

export type Seen = { prompt: string; cwd: string; permission: string; empty: boolean; options: Record<string, unknown> };
export const seen: Seen[] = [];
/** 턴마다 두뇌 폴더의 파일 목록(상대 경로, ORB-198). */
export const files: string[][] = [];
function listFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out;
}
/** 실행 중에 부를 함수(시험별로 바꾼다). */
export const during: { fn: ((app: App) => void) | null } = { fn: null };
/** 두뇌 답을 늦추기 — wait 이 있으면 두뇌가 그 약속이 풀릴 때까지 답하지 않는다(entered 는 두뇌에 들어간 횟수). */
export const hold: { wait: Promise<void> | null; entered: number } = { wait: null, entered: 0 };
let current: App | null = null;

const fake = adapterOf("fake")!;
registerAdapter({
  kind: "fake",
  probe: fake.probe,
  run: async (p, task, env) => {
    seen.push({ prompt: task.prompt, cwd: task.cwd, permission: p.permission, empty: readdirSync(task.cwd).length === 0, options: p.options });
    if (p.options.emitTool) task.onEvent?.({ kind: "tool", text: "command_execution", at: new Date().toISOString() });
    // ORB-198: 도구 호출 흉내 — toolCalls 는 구조 원문(onToolUse) + 표시 이벤트 한 쌍, rawToolEvents 는 표시 이벤트만(구조 값 없음),
    // claudeLines 는 진짜 parseClaudeLine 에 stream-json 줄을 넣는다. 글 안의 {cwd} 는 이번 턴 폴더(JSON 줄에는 JSON 이스케이프한 값).
    const fill = (v: unknown): unknown => (typeof v === "string" ? v.replaceAll("{cwd}", task.cwd) : Array.isArray(v) ? v.map(fill) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
    if (Array.isArray(p.options.toolCalls)) for (const c of p.options.toolCalls as { name: string; input: unknown }[]) {
      task.onToolUse?.({ name: c.name, input: fill(c.input) });
      task.onEvent?.({ kind: "tool", text: c.name, at: new Date().toISOString() });
    }
    if (Array.isArray(p.options.rawToolEvents)) for (const t of p.options.rawToolEvents as string[]) task.onEvent?.({ kind: "tool", text: String(fill(t)), at: new Date().toISOString() });
    if (Array.isArray(p.options.claudeLines)) {
      const acc = { session: null, model: null, final: null, lastText: "", events: 0 };
      for (const l of p.options.claudeLines as string[]) parseClaudeLine(l.replaceAll("{cwd}", JSON.stringify(task.cwd).slice(1, -1)), acc, (e) => task.onEvent?.(e), (x) => x, task.onEvidence, task.onToolUse);
    }
    if (typeof p.options.writeCopy === "string") writeFileSync(join(task.cwd, p.options.writeCopy), "모델이 쓴 글");
    files.push(listFiles(task.cwd));
    if (during.fn && current) during.fn(current);
    hold.entered++;
    if (hold.wait) await hold.wait;
    return fake.run(p, task, env);
  },
});

/**
 * ORB-219: codex 종류 두뇌를 진짜 codex 없이 — 같은 기록(seen·files)을 남기고 fake 처럼 답한다. 이 함수를 부른 시험 파일 프로세스 안에서만 codex 칸을 바꾼다.
 * options.emitTool 이면 codex 가 명령 항목을 낼 때처럼 kind:"tool" 이벤트를 하나 낸다.
 */
export function recordingCodex(): void {
  registerAdapter({
    kind: "codex",
    probe: fake.probe,
    run: async (p, task, env) => {
      seen.push({ prompt: task.prompt, cwd: task.cwd, permission: p.permission, empty: readdirSync(task.cwd).length === 0, options: p.options });
      if (p.options.emitTool) task.onEvent?.({ kind: "tool", text: "command_execution", at: new Date().toISOString() });
      files.push(listFiles(task.cwd));
      return fake.run(p, task, env);
    },
  });
}

export const ask = (text: string, fill: Record<string, string> = {}) => JSON.stringify({ fill, ask: { text, options: [{ label: "가", description: "가 설명" }, { label: "나", description: "나 설명" }], recommended: 0 } });
export const draft = (d: Record<string, unknown>, fill: Record<string, string> = {}, notes = "초안이에요") => JSON.stringify({ fill, draft: d, notes });
export const GOOD = { name: "shop-lead", title: "가게 담당", role: "lead", does: "주문 문의를 정리한다", doesNot: "환불을 직접 하지 않는다", report: "하루 한 번 요약" };

/** 앱 하나 — 전체 owner·프로젝트·무제한 예산(실행 횟수)·시험용 두뇌 builder. replies: 지시문 표식 → 답. */
export function world(o: { reply?: string; replies?: Record<string, string>; options?: Record<string, unknown>; budget?: false } = {}) {
  const app = memApp();
  current = app;
  during.fn = null;
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "가게" }, "test");
  if (o.budget !== false) createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  saveBrain(app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: o.reply ?? ask("무엇을 위임할까요?"), replies: o.replies ?? {}, ...o.options } }, "test");
  return { app, owner, p, actor: owner.id };
}
