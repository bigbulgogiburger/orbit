// 만들기 대화의 원본은 skills/_drafts 아래 파일이다. DB 는 목록·상태·동시 작업 점유만 갖는다.
import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, migrate, one, run } from "../core/db.ts";
import { OrbitError, idOf, intIn, oneOfValue } from "../core/errors.ts";
import { getBrain } from "../brains/index.ts";
import { getProject } from "../org/projects.ts";
import { pidAlive, type Usage } from "../org/runs.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import { type SkillPackage, checkedPath, diskExists, parseSkillPackage, readSkillPackage, writeSkillPackage } from "./package.ts";
import { type EvalCase, type Grade, type Question, parseEvals, safeText } from "./draft-format.ts";
import { getSkill, proposeSkill, skillPackage } from "./skills.ts";

export type Draft = { id: string; scope: "global" | "project"; projectId: string | null; brain: string; status: "open" | "proposed" | "closed"; iteration: number; targetSkillId: string | null; createdBy: string; at: string; updatedAt: string; busy: string | null; busyPid: number | null };
export type Chat = { role: "human" | "assistant"; text: string; at: string; runId?: string; question?: Question; rejected?: boolean; stopped?: boolean };
export type TestCell = { evalId: number; side: "with_skill" | "baseline"; status: "pending" | "running" | "done" | "held" | "failed" | "cancelled"; reason?: string; runId?: string; output?: string; outputTruncated?: boolean; durationMs?: number; usage?: Usage | null; gradeRunId?: string; grade?: Grade; gradeStatus: "pending" | "done" | "failed" | "held"; gradeReason?: string };
export type TestResults = { attempt: string; cells: TestCell[] };
export type Feedback = Record<string, string>;
export function ensureDrafts(app: App): void {
  migrate(app.db, "skill-drafts", [`CREATE TABLE skill_drafts (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('global','project')), project_id TEXT,
    brain TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','proposed','closed')), iteration INTEGER NOT NULL,
    target_skill_id TEXT, created_by TEXT NOT NULL, at TEXT NOT NULL, updated_at TEXT NOT NULL, busy TEXT, busy_pid INTEGER,
    CHECK ((scope = 'global') = (project_id IS NULL)));
    CREATE INDEX skill_drafts_status ON skill_drafts(status, updated_at);`]);
}
function fromRow(r: Record<string, unknown>): Draft {
  return { id: String(r.id), scope: r.scope as Draft["scope"], projectId: r.project_id as string | null, brain: String(r.brain), status: r.status as Draft["status"], iteration: Number(r.iteration), targetSkillId: r.target_skill_id as string | null, createdBy: String(r.created_by), at: String(r.at), updatedAt: String(r.updated_at), busy: r.busy as string | null, busyPid: r.busy_pid as number | null };
}
export function draftPath(app: App, id: string, ...parts: string[]): string {
  idOf(id, "만들기 대화");
  const root = checkedPath(app.home, join(app.home, "skills", "_drafts"));
  return checkedPath(root, join(root, id, ...parts));
}
export const iterationPath = (app: App, d: Draft, n = d.iteration): string => draftPath(app, d.id, `iteration-${intIn(n, "반복", 0, 10000)}`);
function masked(app: App, v: unknown): string { return outputMasker(secretValues(app.env))(JSON.stringify(v)); }
export function writeDraftJson(app: App, file: string, value: unknown): void {
  const root = checkedPath(app.home, join(app.home, "skills", "_drafts"));
  checkedPath(root, file);
  const tmp = `${file}.${newId("tmp", app.now())}`;
  writeFileSync(checkedPath(root, tmp), masked(app, value), { flag: "wx", mode: 0o600 });
  renameSync(tmp, checkedPath(root, file));
}
function readJson<T>(app: App, file: string, fallback: T): T {
  if (!diskExists(file)) return fallback;
  const st = lstatSync(file);
  // 10사례 × 두 비교 × (결과 24,000자 + 근거 8 × 4,000자)는 UTF-8에서 2MB를 넘을 수 있다.
  if (!st.isFile() || st.size > 8 * 1024 * 1024) throw new OrbitError("UNAVAILABLE", "만들기 자료 파일을 읽을 수 없어요");
  return JSON.parse(outputMasker(secretValues(app.env))(readFileSync(file, "utf8"))) as T;
}
export function getDraft(app: App, id: string): Draft {
  ensureDrafts(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM skill_drafts WHERE id = ?", idOf(id, "만들기 대화"));
  if (!r) throw new OrbitError("NOT_FOUND", "만들기 대화가 없어요");
  const d = fromRow(r);
  // 다른 프로세스가 사라졌으면 파일에 남은 실행 상태를 실패로 닫고 다시 이어갈 수 있다.
  if (d.busy !== null && !pidAlive(d.busyPid)) {
    const results = draftResults(app, d);
    if (results) {
      for (const c of results.cells) {
        if (c.status === "pending" || c.status === "running") { c.status = "failed"; c.reason = "실행이 도중에 멈췄어요 — 다시 시험하세요"; }
        if (c.gradeStatus === "pending") { c.gradeStatus = "failed"; c.gradeReason = "채점 못 함 — 실행 중단"; }
      }
      writeDraftJson(app, join(iterationPath(app, d), "results.json"), results);
    }
    run(app.db, "UPDATE skill_drafts SET busy = NULL, busy_pid = NULL WHERE id = ?", d.id);
    d.busy = null; d.busyPid = null;
  }
  return d;
}
export function listDrafts(app: App, projectId?: string): Draft[] {
  ensureDrafts(app);
  return all<{ id: string }>(app.db, `SELECT id FROM skill_drafts ${projectId ? "WHERE scope = 'global' OR project_id = ?" : ""} ORDER BY updated_at DESC LIMIT 300`, ...(projectId ? [projectId] : [])).map((r) => getDraft(app, r.id));
}
/** 목록에 보일 이름(ORB-264) — 지금 초안의 스킬 이름, 없으면 첫 사람 말 앞 30자, 둘 다 없으면 null. 대화 파일은 앞부분만 읽는다. */
export function draftTitle(app: App, d: Draft): string | null {
  try { const p = draftPackage(app, d); if (p) return p.parsed.name; } catch { /* 초안을 못 읽으면 첫 말로 */ }
  const file = draftPath(app, d.id, "chat.jsonl");
  if (!diskExists(file)) return null;
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(128 * 1024);
    const line = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8").split("\n")[0] ?? "";
    const mask = outputMasker(secretValues(app.env));
    const row = JSON.parse(mask(line)) as Chat;
    // 공백을 접은 뒤 다시 가리고 나서 자른다 — 접기가 공백 든 비밀을 다시 만들 수 있다.
    const first = row.role === "human" ? mask(row.text.replace(/\s+/g, " ").trim()) : "";
    return first === "" ? null : [...first].length > 30 ? `${[...first].slice(0, 30).join("")}…` : first;
  } catch { return null; } finally { closeSync(fd); }
}
export function draftChat(app: App, d: Draft): Chat[] {
  const file = draftPath(app, d.id, "chat.jsonl");
  if (!diskExists(file)) return [];
  if (lstatSync(file).size > 4 * 1024 * 1024) throw new OrbitError("CONFLICT", "대화 기록 상한에 닿았어요 — 새 대화를 만드세요");
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((s) => JSON.parse(outputMasker(secretValues(app.env))(s)) as Chat);
}
export function appendChat(app: App, d: Draft, row: Omit<Chat, "at">): void {
  appendFileSync(draftPath(app, d.id, "chat.jsonl"), `${masked(app, { ...row, at: app.now().toISOString() })}\n`, { mode: 0o600 });
  draftChanged(app, d.id);
}
export function draftChanged(app: App, id: string): void {
  run(app.db, "UPDATE skill_drafts SET updated_at = ? WHERE id = ?", app.now().toISOString(), id);
  app.bus.emit("skill", { id });
}
export function draftPackage(app: App, d: Draft, n = d.iteration): SkillPackage | null {
  if (n < 0) return null;
  return readSkillPackage(checkedPath(app.home, join(iterationPath(app, d, n), "package")), app.env);
}
export const draftEvals = (app: App, d: Draft, n = d.iteration): EvalCase[] => n < 0 ? [] : parseEvals(readJson(app, join(iterationPath(app, d, n), "evals.json"), []), app.env);
export const draftFeedback = (app: App, d: Draft, n = d.iteration): Feedback => n < 0 ? {} : readJson(app, join(iterationPath(app, d, n), "feedback.json"), {});
export const draftResults = (app: App, d: Draft, n = d.iteration): TestResults | null => n < 0 ? null : readJson(app, join(iterationPath(app, d, n), "results.json"), null);
export function packageEvals(pack: SkillPackage, app: App): EvalCase[] {
  const f = pack.files.find((f) => f.path === "evals/evals.json");
  if (!f) return [];
  const rows = (JSON.parse(f.content) as { evals: Record<string, unknown>[] }).evals;
  // #132 꾸러미는 expectations를 생략할 수 있다. 원본 꾸러미 바이트는 유지하며 시험 편집 모양만 채운다.
  return parseEvals(rows.map((e) => ({ ...e, expectations: e.expectations ?? [] })), app.env);
}
export function iterationPackage(pack: SkillPackage, evals: EvalCase[], env: NodeJS.ProcessEnv): SkillPackage {
  const hasEvals = pack.files.some((f) => f.path === "evals/evals.json");
  const files = pack.files.filter((f) => f.path !== "evals/evals.json").map(({ path, content }) => ({ path, content }));
  if (hasEvals || evals.length) files.push({ path: "evals/evals.json", content: JSON.stringify({ skill_name: pack.parsed.name, evals }, null, 2) + "\n" });
  return parseSkillPackage({ files }, env);
}
/** 꾸러미와 시험 문장이 함께 들어오면 둘은 같은 반복의 같은 원본을 가리킨다. */
export function nextIteration(app: App, d: Draft, pack: SkillPackage, evals: EvalCase[]): Draft {
  const old = d.iteration < 0 ? null : draftPackage(app, d);
  if (old && d.targetSkillId && old.parsed.name !== pack.parsed.name) throw new OrbitError("BAD_INPUT", "고치는 스킬의 이름은 바꾸지 않아요");
  const canonical = iterationPackage(pack, evals, app.env);
  const n = d.iteration + 1;
  const dir = iterationPath(app, d, n);
  writeSkillPackage(checkedPath(app.home, join(app.home, "skills")), join(dir, "package"), canonical);
  writeDraftJson(app, join(dir, "evals.json"), evals);
  writeDraftJson(app, join(dir, "feedback.json"), {});
  run(app.db, "UPDATE skill_drafts SET iteration = ?, status = 'open', updated_at = ? WHERE id = ?", n, app.now().toISOString(), d.id);
  draftChanged(app, d.id);
  return getDraft(app, d.id);
}
export function createDraft(app: App, input: { scope?: unknown; projectId?: unknown; brain?: unknown; targetSkillId?: unknown }, actor: string): Draft {
  ensureDrafts(app);
  const target = input.targetSkillId === undefined ? null : getSkill(app, idOf(input.targetSkillId, "스킬"));
  if (target && target.status !== "active") throw new OrbitError("CONFLICT", "켜진 스킬만 대화로 고칠 수 있어요");
  const scope = target?.scope ?? oneOfValue(input.scope, ["global", "project"] as const, "범위");
  const projectId = target?.projectId ?? (scope === "project" ? getProject(app, idOf(input.projectId, "프로젝트")).id : null);
  const brain = getBrain(app, safeText(input.brain, app.env, 80)).name;
  const baseline = target ? skillPackage(app, target) : null;
  if (baseline && !baseline.hashOk) throw new OrbitError("CONFLICT", "고칠 판의 꾸러미를 확인하지 못했어요");
  const baselinePack = baseline ? parseSkillPackage({ files: baseline.files.map(({ path, content }) => ({ path, content })) }, app.env) : null;
  const initialEvals = baselinePack ? packageEvals(baselinePack, app) : [];
  const id = newId("draft", app.now());
  const at = app.now().toISOString();
  mkdirSync(draftPath(app, id), { recursive: true, mode: 0o700 });
  writeFileSync(draftPath(app, id, "chat.jsonl"), "", { flag: "wx", mode: 0o600 });
  if (baselinePack) {
    writeSkillPackage(checkedPath(app.home, join(app.home, "skills")), draftPath(app, id, "iteration-0", "package"), baselinePack);
    writeDraftJson(app, draftPath(app, id, "iteration-0", "evals.json"), initialEvals);
    writeDraftJson(app, draftPath(app, id, "iteration-0", "feedback.json"), {});
  }
  run(app.db, "INSERT INTO skill_drafts (id, scope, project_id, brain, status, iteration, target_skill_id, created_by, at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)", id, scope, projectId, brain, baseline ? 0 : -1, target?.id ?? null, actor, at, at);
  audit(app, actor, "skill.draft.create", id, { scope, projectId, targetSkillId: target?.id ?? null });
  draftChanged(app, id);
  return getDraft(app, id);
}
export function requireIdle(d: Draft): void {
  if (d.status === "closed" || d.busy !== null) throw new OrbitError("CONFLICT", d.busy ? "이 대화의 작업이 진행 중이에요" : "닫힌 대화예요");
}
export function editEvals(app: App, id: string, value: unknown): Draft {
  const d = getDraft(app, id); requireIdle(d);
  const pack = draftPackage(app, d);
  if (!pack) throw new OrbitError("CONFLICT", "초안을 먼저 만드세요");
  // 기존 시험·채점 결과의 뜻을 바꾸지 않도록 시험 편집도 새 반복이다.
  return nextIteration(app, d, pack, parseEvals(value, app.env));
}
export function saveFeedback(app: App, id: string, n: number, value: unknown): Feedback {
  const d = getDraft(app, id); requireIdle(d);
  if (n < 0 || n > d.iteration) throw new OrbitError("BAD_INPUT", "반복 번호가 틀려요");
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new OrbitError("BAD_INPUT", "의견은 사례별 객체여야 해요");
  const cases = draftEvals(app, d, n);
  const feedback: Feedback = {};
  for (const [key, v] of Object.entries(value)) {
    if (!cases.some((e) => String(e.id) === key)) throw new OrbitError("BAD_INPUT", "없는 시험의 의견이에요");
    feedback[key] = safeText(v, app.env, 2000, 0);
  }
  writeDraftJson(app, join(iterationPath(app, d, n), "feedback.json"), feedback);
  draftChanged(app, id);
  return feedback;
}
export function feedbackMessage(app: App, d: Draft): string {
  const feedback = draftFeedback(app, d);
  return "사례별 사람 의견을 반영해 고쳐 주세요. 빈 의견은 괜찮음이에요.\n" + draftEvals(app, d).map((e) => `${e.id}: ${feedback[String(e.id)]?.trim() || "괜찮음"}`).join("\n");
}
export function comparison(results: TestResults | null) {
  const side = (s: TestCell["side"]) => {
    const cells = results?.cells.filter((c) => c.side === s) ?? [];
    const graded = cells.filter((c) => !c.outputTruncated && c.gradeStatus === "done" && c.grade);
    const expectations = graded.flatMap((c) => c.grade!.expectations);
    const done = cells.filter((c) => c.status === "done");
    const knownTokens = done.filter((c) => c.usage != null);
    const passed = expectations.filter((e) => e.passed).length;
    return { passed, total: expectations.length, passRate: expectations.length ? passed / expectations.length : null, ungraded: cells.length - graded.length, truncated: cells.filter((c) => c.outputTruncated).length,
      averageMs: done.length ? done.reduce((n, c) => n + (c.durationMs ?? 0), 0) / done.length : null,
      averageTokens: knownTokens.length ? knownTokens.reduce((n, c) => n + Object.values(c.usage!).reduce((a, b) => a + b, 0), 0) / knownTokens.length : null, unknownTokens: done.length - knownTokens.length };
  };
  const withSkill = side("with_skill"), baseline = side("baseline");
  const delta = (a: number | null, b: number | null) => a === null || b === null ? null : a - b;
  return { withSkill, baseline, delta: { passRate: delta(withSkill.passRate, baseline.passRate), averageMs: delta(withSkill.averageMs, baseline.averageMs), averageTokens: delta(withSkill.averageTokens, baseline.averageTokens) } };
}
export function proposeDraft(app: App, id: string, actor: string) {
  const d = getDraft(app, id); requireIdle(d);
  const pack = draftPackage(app, d);
  if (!pack) throw new OrbitError("CONFLICT", "초안이 없어요");
  if (d.targetSkillId) {
    const target = getSkill(app, d.targetSkillId);
    const baseline = draftPackage(app, d, 0)!;
    if (target.status !== "active" || target.proposalHash !== baseline.hash || !skillPackage(app, target).hashOk) throw new OrbitError("CONFLICT", "고치기 전 판이 바뀌었어요 — 새 대화를 만드세요");
  }
  const results = draftResults(app, d);
  const summary = comparison(results);
  const rate = (x: typeof summary.withSkill) => x.passRate === null ? `채점 못 함 ${x.ungraded}칸` : `${x.passed}/${x.total} (${Math.round(x.passRate * 100)}%), 채점 못 함 ${x.ungraded}칸`;
  const tested = (results?.cells.length ?? 0) > 0;
  const proposal = proposeSkill(app, { files: pack.files.map(({ path, content }) => ({ path, content })), scope: d.scope, projectId: d.projectId,
    draftSource: { id: d.id, iteration: d.iteration, summary: tested ? `참고 — 스킬 있음 ${rate(summary.withSkill)} / 비교 ${rate(summary.baseline)}. 채점 통과는 승인 아님.` : "참고 — 이 판은 아직 시험하지 않았어요. 채점 통과는 승인 아님." } }, actor);
  run(app.db, "UPDATE skill_drafts SET status = 'proposed' WHERE id = ?", id);
  draftChanged(app, id);
  return proposal;
}
export function closeDraft(app: App, id: string, actor: string): Draft {
  const d = getDraft(app, id); requireIdle(d);
  run(app.db, "UPDATE skill_drafts SET status = 'closed' WHERE id = ?", id);
  audit(app, actor, "skill.draft.close", id, {}); draftChanged(app, id);
  return getDraft(app, id);
}
export function draftDetail(app: App, id: string, n?: number) {
  const d = getDraft(app, id);
  const iteration = n ?? d.iteration;
  if (iteration > d.iteration || iteration < -1) throw new OrbitError("BAD_INPUT", "반복 번호가 틀려요");
  return { draft: d, iteration, chat: draftChat(app, d), files: draftPackage(app, d, iteration)?.files ?? [], evals: draftEvals(app, d, iteration), feedback: draftFeedback(app, d, iteration), results: draftResults(app, d, iteration), comparison: comparison(draftResults(app, d, iteration)) };
}
