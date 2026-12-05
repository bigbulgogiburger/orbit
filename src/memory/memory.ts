// 프로젝트 기억(ORB-30, D-011) - 원본은 파일, 검색 색인은 언제든 파일에서 다시 만드는 사본이다.
//  · 원본: ORBIT_HOME/memory/<projectId>/memories.jsonl - 덧붙이기만. 한 줄 = {id, kind, title, body, ref, workItemId, at}. 쓰기는 파일 먼저, 그다음 색인.
//  · 색인: memories(일반 표) + memories_fts(FTS5 trigram). 파일과 줄 수·크기가 다르거나 색인이 깨지면 fts_stale 로 표시하고 파일에서 다시 만든다.
//  · 검색은 늘 한 프로젝트 범위(질의 함수 한 곳에서 project_id 를 건다). trigram 은 3글자 미만 낱말을 못 찾으므로 그런 낱말은 LIKE 로 찾는다.
//  · 작업량 상한(동기 SQLite 라 데몬이 멈추지 않게): 결과 최대 50, LIKE 는 프로젝트의 최근 5000줄만 훑는다. 상한에 닿으면 truncated.
//  · 저장 전에 비밀을 가린다. 기억은 두뇌에게 주는 자료일 뿐 결정 입력이 아니다(결정의 효력은 승인 카드가 정한다).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Approval, approvalDeadlinePassed, approvalEffectLive, approvalMemoryText, approvedFor, ensureApprovals, getApproval, hasApprovalMemoryText, kindLabel } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { afterCommit, all, migrate, one, run, tx } from "../core/db.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { OrbitError, isId, oneOfValue, text } from "../core/errors.ts";
import { type ContextPart, gitDecisionLive, onRunEnded, registerContext, registerTickTask } from "../core/hooks.ts";
import { getProject } from "../org/projects.ts";
import { type Run, getRun } from "../org/runs.ts";
import { ensureOrg } from "../org/schema.ts";
import { getWork } from "../org/work.ts";
import { listCardIds, loadCard } from "../runner/decisions.ts";
import { commonDirAsync } from "../runner/git.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import { storeFor } from "../runner/store.ts";

export const MEMORY_KINDS = ["fact", "decision", "failure", "handoff", "note", "run"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const KIND_LABEL: Readonly<Record<MemoryKind, string>> = { fact: "사실", decision: "결정", failure: "실패", handoff: "handoff", note: "메모", run: "Run" };

export type Memory = { id: string; projectId: string; kind: MemoryKind; title: string; body: string; ref: string | null; workItemId: string | null; at: string };

/** 결과 최대 개수 · LIKE 폴백이 훑는 최근 줄 수 · 기억 한 건 본문 상한 · 인계 문서 상한(바이트). */
export const MAX_RESULTS = 50;
export const LIKE_WINDOW = 5000;
export const MAX_BODY = 16 * 1024;
export const HANDOFF_MAX_BYTES = 24 * 1024;
const MAX_TOKENS = 8;

export function ensureMemory(app: App): void {
  migrate(app.db, "memory", [
    `CREATE TABLE memories (
       seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, kind TEXT NOT NULL,
       title TEXT NOT NULL, body TEXT NOT NULL, ref TEXT, work_item_id TEXT, at TEXT NOT NULL);
     CREATE INDEX memories_project ON memories(project_id, seq);
     CREATE INDEX memories_ref ON memories(project_id, ref, seq);
     CREATE TABLE memory_files (project_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL, lines INTEGER NOT NULL, stale INTEGER NOT NULL DEFAULT 0, stale_reason TEXT, rebuilt_at TEXT);
     CREATE TABLE memory_seen (approval_id TEXT PRIMARY KEY, at TEXT NOT NULL);`,
  ]);
  // FTS 표는 다시 만들 수 있는 색인이라 단계 기록 밖에서 둔다 - 지워졌으면 다시 만든다(그 뒤 다시 채우는 일은 건강 검사가 한다).
  app.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(title, body, tokenize='trigram')");
}

// ── 파일(원본) ──

const projectDir = (app: App, projectId: string): string => {
  if (!isId(projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 주소가 올바르지 않아요");
  return join(app.home, "memory", projectId);
};
export const memoryFile = (app: App, projectId: string): string => join(projectDir(app, projectId), "memories.jsonl");

/** 파일의 마지막 바이트가 개행인가(못 읽으면 개행으로 본다 - 아무것도 덧붙이지 않는 예전 동작). */
function endsWithNewline(f: string, size: number): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(f, "r");
    const b = Buffer.alloc(1);
    return readSync(fd, b, 0, 1, size - 1) !== 1 || b[0] === 0x0a;
  } catch {
    return true;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

const fileSize = (f: string): number => {
  try {
    return statSync(f).size;
  } catch {
    return 0;
  }
};

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­​‎‏‪-‮⁠-⁤⁦-⁯﻿]/g;
/** 시스템이 만든 글(run 요약·오류)은 거절하지 않고 다듬는다 - 제어·방향 문자를 빼고 길이를 자른다. 사람이 쓴 글은 text() 로 거절한다. */
const clean = (s: string, max: number): string => s.replace(/\r\n/g, "\n").replace(CONTROL, " ").slice(0, max);
const oneLineClean = (s: string, max: number): string => clean(s, max * 2).replace(/\s+/g, " ").trim().slice(0, max);

function maskFor(app: App): (s: string) => string {
  const values = secretValues(app.env);
  return outputMasker(values);
}

// ── 색인 ──

type Row = { seq: number; id: string; project_id: string; kind: string; title: string; body: string; ref: string | null; work_item_id: string | null; at: string };
const toMemory = (r: Row): Memory => ({
  id: String(r.id),
  projectId: String(r.project_id),
  kind: String(r.kind) as MemoryKind,
  title: String(r.title),
  body: String(r.body),
  ref: r.ref === null ? null : String(r.ref),
  workItemId: r.work_item_id === null ? null : String(r.work_item_id),
  at: String(r.at),
});

function indexOne(app: App, projectId: string, m: Omit<Memory, "projectId">): void {
  const seq = Number(
    app.db.prepare("INSERT INTO memories (id, project_id, kind, title, body, ref, work_item_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(m.id, projectId, m.kind, m.title, m.body, m.ref, m.workItemId, m.at).lastInsertRowid,
  );
  run(app.db, "INSERT INTO memories_fts (rowid, title, body) VALUES (?, ?, ?)", seq, m.title, m.body);
}

function markStale(app: App, projectId: string, reason: string): void {
  try {
    ensureMemory(app);
    run(app.db, "INSERT INTO memory_files (project_id, bytes, lines, stale, stale_reason) VALUES (?, 0, 0, 1, ?) ON CONFLICT(project_id) DO UPDATE SET stale = 1, stale_reason = excluded.stale_reason", projectId, reason.slice(0, 200));
  } catch {
    /* 표시도 못 하면 다음 건강 검사가 크기로 알아챈다 */
  }
}

/** 한 줄을 읽어 기억으로(모양이 틀리면 null - 그 줄만 건너뛴다). */
function parseLine(line: string): Omit<Memory, "projectId"> | null {
  try {
    const v = JSON.parse(line) as Record<string, unknown>;
    if (typeof v.id !== "string" || typeof v.title !== "string" || typeof v.body !== "string" || typeof v.at !== "string") return null;
    if (!(MEMORY_KINDS as readonly string[]).includes(String(v.kind))) return null;
    return {
      id: v.id,
      kind: v.kind as MemoryKind,
      title: v.title,
      body: v.body,
      ref: typeof v.ref === "string" ? v.ref : null,
      workItemId: typeof v.workItemId === "string" ? v.workItemId : null,
      at: v.at,
    };
  } catch {
    return null;
  }
}

export type RebuildResult = { projectId: string; lines: number; skipped: number; bytes: number };

/** 한 프로젝트의 색인을 파일에서 다시 만든다(그 프로젝트 줄만 지우고 다시 넣는다). FTS 표가 깨져 그것조차 실패하면 표를 통째로 다시 만든다. */
export function rebuildMemoryIndex(app: App, projectId: string): RebuildResult {
  let r: RebuildResult;
  try {
    r = rebuildProject(app, projectId);
  } catch (first) {
    try {
      return rebuildAll(app).get(projectId) ?? rebuildProject(app, projectId);
    } catch {
      throw first;
    }
  }
  // 깨진 세그먼트 위에서는 줄 지우기·넣기가 오류 없이 끝나도 색인이 여전히 깨져 있을 수 있다 - 다시 보고, 깨졌으면 통째로.
  if (ftsCorruption(app, true) === null) return r;
  return rebuildAll(app).get(projectId) ?? rebuildProject(app, projectId);
}

function rebuildProject(app: App, projectId: string): RebuildResult {
  ensureMemory(app);
  const file = memoryFile(app, projectId);
  return tx(app.db, () => {
    for (const r of all<{ seq: number }>(app.db, "SELECT seq FROM memories WHERE project_id = ?", projectId)) run(app.db, "DELETE FROM memories_fts WHERE rowid = ?", r.seq);
    run(app.db, "DELETE FROM memories WHERE project_id = ?", projectId);
    let lines = 0;
    let skipped = 0;
    const raw = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
    const seen = new Set<string>();
    for (const line of raw.toString("utf8").split("\n")) {
      if (line.trim() === "") continue;
      const m = parseLine(line);
      // 이 프로젝트 줄은 위에서 지웠다 - 그래도 같은 id 가 있으면 다른 프로젝트 파일의 줄이다(파일을 베껴 옴). 건너뛴다(넣으면 UNIQUE 로 재색인이 늘 실패한다).
      if (m === null || seen.has(m.id) || one(app.db, "SELECT 1 FROM memories WHERE id = ?", m.id) !== undefined) {
        skipped++;
        continue;
      }
      seen.add(m.id);
      indexOne(app, projectId, m);
      lines++;
    }
    run(
      app.db,
      `INSERT INTO memory_files (project_id, bytes, lines, stale, stale_reason, rebuilt_at) VALUES (?, ?, ?, 0, NULL, ?)
       ON CONFLICT(project_id) DO UPDATE SET bytes = excluded.bytes, lines = excluded.lines, stale = 0, stale_reason = NULL, rebuilt_at = excluded.rebuilt_at`,
      projectId, raw.length, lines, app.now().toISOString(),
    );
    return { projectId, lines, skipped, bytes: raw.length };
  });
}

/** FTS 표 자체가 깨졌을 때 - 표를 새로 만들고 파일이 있는 모든 프로젝트를 다시 채운다. */
function rebuildAll(app: App): Map<string, RebuildResult> {
  app.db.exec("DROP TABLE IF EXISTS memories_fts");
  app.db.exec("CREATE VIRTUAL TABLE memories_fts USING fts5(title, body, tokenize='trigram')");
  const ids = new Set(all<{ project_id: string }>(app.db, "SELECT DISTINCT project_id FROM memories").map((r) => r.project_id));
  const root = join(app.home, "memory");
  if (existsSync(root)) for (const d of readdirSync(root)) if (isId(d)) ids.add(d);
  const out = new Map<string, RebuildResult>();
  for (const id of ids) out.set(id, rebuildProject(app, id));
  return out;
}

/** FTS 무결성 확인 간격 - 다른 실행(데몬·CLI)이 DB 를 바꿨으면(data_version) 바로, 아니면 이만큼 지난 뒤에만(2만 건에 0.2초 남짓 든다). */
const INTEGRITY_EVERY_MS = 60_000;
const integrityChecked = new WeakMap<object, { version: number; at: number }>();

/** FTS 색인이 그 안의 글과 맞는가 - 깨졌으면 이유, 맞거나 아직 다시 볼 때가 아니면 null. 줄 수가 같아도 내용이 깨지면 검색이 조용히 0건을 낸다. */
function ftsCorruption(app: App, force = false): string | null {
  const version = Number(one<{ data_version: number }>(app.db, "PRAGMA data_version")?.data_version ?? -1);
  const now = app.now().getTime();
  const last = integrityChecked.get(app.db);
  if (!force && last !== undefined && last.version === version && now >= last.at && now - last.at < INTEGRITY_EVERY_MS) return null;
  try {
    app.db.exec("INSERT INTO memories_fts(memories_fts) VALUES('integrity-check')");
  } catch (e) {
    integrityChecked.delete(app.db);
    return (e as Error).message;
  }
  integrityChecked.set(app.db, { version, at: now });
  return null;
}

export type IndexState = { index: "ok" | "rebuilt" | "stale"; staleReason: string | null };

/** 색인이 파일과 맞는지 본다 - 안 맞으면 fts_stale 로 표시하고 다시 만든다. 다시 만들지 못하면 stale 로 돌려준다(검색은 그동안 약해진다). */
export function ensureFresh(app: App, projectId: string): IndexState {
  ensureMemory(app);
  let reason: string | null = null;
  let whole = false;
  try {
    const c = one<{ m: number; f: number }>(app.db, "SELECT (SELECT count(*) FROM memories) AS m, (SELECT count(*) FROM memories_fts) AS f");
    if (c === undefined || Number(c.m) !== Number(c.f)) {
      reason = "FTS 색인의 줄 수가 메모리 표와 달라요";
      whole = true;
    }
  } catch (e) {
    reason = `FTS 색인을 읽지 못했어요: ${(e as Error).message}`;
    whole = true;
  }
  if (reason === null) {
    const broken = ftsCorruption(app);
    if (broken !== null) {
      reason = `FTS 색인 내용이 깨졌어요: ${broken}`;
      whole = true;
    }
  }
  if (reason === null) {
    const f = one<{ bytes: number; lines: number; stale: number; stale_reason: string | null }>(app.db, "SELECT * FROM memory_files WHERE project_id = ?", projectId);
    const size = fileSize(memoryFile(app, projectId));
    const count = Number(one<{ n: number }>(app.db, "SELECT count(*) AS n FROM memories WHERE project_id = ?", projectId)?.n ?? 0);
    if (f === undefined) reason = size > 0 ? "색인에 없는 메모리 파일이 있어요" : null;
    else if (Number(f.stale) === 1) reason = f.stale_reason ?? "색인이 낡았다고 표시됐어요";
    else if (Number(f.bytes) !== size) reason = "메모리 파일 크기가 색인과 달라요";
    else if (Number(f.lines) !== count) reason = "메모리 파일 줄 수가 색인과 달라요";
  }
  if (reason === null) return { index: "ok", staleReason: null };
  markStale(app, projectId, reason);
  try {
    if (whole) rebuildAll(app);
    else rebuildMemoryIndex(app, projectId);
    audit(app, "system", "memory.reindex", projectId, { reason: "fts_stale", why: reason });
    return { index: "rebuilt", staleReason: reason };
  } catch (e) {
    return { index: "stale", staleReason: `${reason} - 다시 만들지 못했어요: ${(e as Error).message}` };
  }
}

// ── 쓰기 ──

export type MemoryInput = { projectId: string; kind: MemoryKind; title: string; body: string; ref?: string | null; workItemId?: string | null };

/** 기억 한 건을 남긴다 - 파일에 먼저 덧붙이고 색인에 넣는다. 색인에 못 넣으면 낡음 표시만(원본은 이미 파일에 있다). 글은 비밀을 가린 뒤 저장한다. */
export function addMemory(app: App, i: MemoryInput, actor: string): Memory {
  ensureMemory(app);
  const p = getProject(app, i.projectId);
  const kind = oneOfValue(i.kind, MEMORY_KINDS, "메모리 종류");
  const mask = maskFor(app);
  // 가리기를 자르기보다 먼저 한다 - 먼저 자르면 상한에 걸친 비밀의 앞 조각이 모양·값과 맞지 않아 그대로 남는다.
  const m: Omit<Memory, "projectId"> = {
    id: newId("mem", app.now()),
    kind,
    title: oneLineClean(mask(i.title), 200) || "(제목 없음)",
    body: clean(mask(i.body), kind === "handoff" ? HANDOFF_MAX_BYTES : MAX_BODY),
    ref: i.ref === undefined || i.ref === null || i.ref === "" ? null : oneLineClean(mask(i.ref), 200),
    workItemId: i.workItemId ?? null,
    at: app.now().toISOString(),
  };
  const file = memoryFile(app, p.id);
  mkdirSync(projectDir(app, p.id), { recursive: true, mode: 0o700 });
  const before = fileSize(file);
  // 파일 끝이 개행이 아니면(쓰다 끊긴 반쪽 줄) 개행을 먼저 붙인다 - 새 줄이 반쪽 줄에 이어 붙어 둘 다 못 읽게 되지 않게(ORB-542 Codex r1).
  const line = `${before > 0 && !endsWithNewline(file, before) ? "\n" : ""}${JSON.stringify(m)}\n`;
  appendFileSync(file, line, { encoding: "utf8", mode: 0o600 });
  try {
    tx(app.db, () => {
      const f = one<{ bytes: number }>(app.db, "SELECT bytes FROM memory_files WHERE project_id = ?", p.id);
      // 덧붙이기 전 파일 크기가 색인이 아는 크기와 다르면(다른 곳에서 고침·지난 쓰기 실패) 다음 검색 때 다시 만든다.
      if ((f === undefined && before > 0) || (f !== undefined && Number(f.bytes) !== before)) markStale(app, p.id, "메모리 파일 크기가 색인과 달라요");
      indexOne(app, p.id, m);
      run(
        app.db,
        `INSERT INTO memory_files (project_id, bytes, lines) VALUES (?, ?, 1)
         ON CONFLICT(project_id) DO UPDATE SET bytes = bytes + ?, lines = lines + 1`,
        p.id, Buffer.byteLength(line), Buffer.byteLength(line),
      );
    });
  } catch (e) {
    markStale(app, p.id, `색인에 넣지 못했어요: ${(e as Error).message}`);
  }
  audit(app, actor, "memory.add", m.id, { projectId: p.id, kind });
  app.bus.emit("memory", { id: m.id, projectId: p.id });
  return { ...m, projectId: p.id };
}

/** 사람이 남기는 메모·사실(웹·CLI). 글 칸은 사람 입력 규칙으로 검사한다(제어·방향 문자는 거절). */
export function addNote(app: App, i: { projectId: unknown; title: unknown; body?: unknown; kind?: unknown }, actor: string): Memory {
  if (!isId(i.projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 주소가 올바르지 않아요");
  const kind = i.kind === undefined || i.kind === null || i.kind === "" ? "note" : oneOfValue(i.kind, ["note", "fact"] as const, "메모리 종류");
  const title = text(i.title, "제목", { max: 200 });
  const body = i.body === undefined || i.body === null || i.body === "" ? "" : text(i.body, "본문", { max: MAX_BODY, multiline: true });
  return addMemory(app, { projectId: i.projectId, kind, title, body }, actor);
}

// ── 검색 ──

export type SearchHit = Memory & { seq: number };
export type SearchResult = { results: SearchHit[]; truncated: boolean; mode: "fts" | "like" | "recent"; index: IndexState["index"]; staleReason: string | null; terms: string[] };

/** 질의를 낱말로 - 공백으로 나누고, 큰따옴표로 묶은 구절은 한 낱말로 본다. 최대 8개, 낱말마다 100자. */
export function queryTerms(q: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (const m of q.replace(CONTROL, " ").matchAll(re)) {
    const t = (m[1] ?? m[2] ?? "").trim().slice(0, 100);
    if (t !== "") out.push(t);
    if (out.length >= MAX_TOKENS) break;
  }
  return out;
}

const charLen = (s: string): number => [...s].length;
const ftsTerm = (t: string): string => `"${t.replace(/"/g, '""')}"`;
const likeTerm = (t: string): string => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** 짧은 낱말 하나 - 제목이나 본문에 들어 있으면 맞다(%·_·\ 는 글자 그대로). */
const LIKE_ONE = "(m.title LIKE ? ESCAPE '\\' OR m.body LIKE ? ESCAPE '\\')";

/**
 * 한 프로젝트의 기억을 찾는다(다른 프로젝트 기억은 질의 자체가 보지 않는다).
 *  · 3글자 이상 낱말은 FTS(trigram), 3글자 미만 낱말은 LIKE(ESCAPE). 기본은 모든 낱말(AND), any 면 하나라도(OR - 두뇌 맥락용,
 *    두 길의 결과를 합쳐 맞은 낱말 수로 줄 세운다. 글자·숫자 없는 낱말과 1글자 낱말은 쓰지 않는다).
 *  · 3글자 이상 낱말이 하나도 없으면 LIKE 만으로 - 프로젝트의 최근 5000줄만 훑는다.
 *  · 결과 최대 50. 상한에 닿으면(오래된 줄을 훑지 않은 경우 포함) truncated.
 */
export function searchMemory(app: App, o: { projectId: string; q: string; kinds?: readonly MemoryKind[]; limit?: number; any?: boolean; excludeKinds?: readonly MemoryKind[] }): SearchResult {
  ensureMemory(app);
  getProject(app, o.projectId);
  const st = ensureFresh(app, o.projectId);
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? MAX_RESULTS), 1), MAX_RESULTS);
  const terms = queryTerms(o.q ?? "");
  const kindWhere: string[] = [];
  const kindArgs: string[] = [];
  if (o.kinds !== undefined && o.kinds.length > 0) (kindWhere.push(`m.kind IN (${o.kinds.map(() => "?").join(",")})`), kindArgs.push(...o.kinds));
  if (o.excludeKinds !== undefined && o.excludeKinds.length > 0) (kindWhere.push(`m.kind NOT IN (${o.excludeKinds.map(() => "?").join(",")})`), kindArgs.push(...o.excludeKinds));
  const kindSql = kindWhere.map((w) => ` AND ${w}`).join("");
  const done = (rows: Row[], mode: SearchResult["mode"], cut: boolean): SearchResult => ({
    results: rows.slice(0, limit).map((r) => ({ ...toMemory(r), seq: Number(r.seq) })),
    truncated: cut || rows.length > limit,
    mode,
    index: st.index,
    staleReason: st.staleReason,
    terms,
  });
  const olderBeyondWindow = (): boolean => one(app.db, "SELECT 1 FROM memories WHERE project_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?", o.projectId, LIKE_WINDOW) !== undefined;
  if (terms.length === 0) {
    const rows = all<Row>(app.db, `SELECT m.* FROM memories m WHERE m.project_id = ?${kindSql} ORDER BY m.seq DESC LIMIT ?`, o.projectId, ...kindArgs, limit + 1);
    return done(rows, "recent", false);
  }
  const long = terms.filter((t) => charLen(t) >= 3);
  const short = terms.filter((t) => charLen(t) < 3);
  if (o.any === true) {
    // 하나라도(두뇌 맥락용) - 긴 낱말은 FTS, 짧은 낱말은 LIKE(최근 창)로 따로 찾아 합치고, 맞은 낱말 수가 많은 것부터.
    // 한국어 낱말은 대부분 2글자라, 영어 식별자 하나가 섞였다고 짧은 낱말을 버리면 관련 기억을 놓친다(#64).
    // 글자·숫자가 없는 낱말(-)·1글자 낱말은 거의 모든 기억에 맞으니 쓰지 않는다.
    const words = short.filter((t) => charLen(t) >= 2 && /[\p{L}\p{N}]/u.test(t));
    const found = new Map<number, Row>();
    let cut = false;
    if (long.length > 0) {
      try {
        const rows = all<Row>(
          app.db,
          `SELECT m.* FROM memories_fts f JOIN memories m ON m.seq = f.rowid
           WHERE memories_fts MATCH ? AND m.project_id = ?${kindSql} ORDER BY f.rank LIMIT ?`,
          long.map(ftsTerm).join(" OR "), o.projectId, ...kindArgs, limit + 1,
        );
        for (const r of rows) found.set(Number(r.seq), r);
        cut = rows.length > limit;
      } catch (e) {
        markStale(app, o.projectId, `FTS 검색 실패: ${(e as Error).message}`);
        return { ...done([], "fts", false), index: "stale", staleReason: `FTS 검색 실패: ${(e as Error).message}` };
      }
    }
    if (words.length > 0) {
      const hitSql = words.map(() => `(CASE WHEN ${LIKE_ONE} THEN 1 ELSE 0 END)`).join(" + ");
      const args = words.flatMap((t) => [likeTerm(t), likeTerm(t)]);
      const rows = all<Row>(
        app.db,
        `SELECT m.* FROM (SELECT * FROM memories WHERE project_id = ? ORDER BY seq DESC LIMIT ?) m
         WHERE (${words.map(() => LIKE_ONE).join(" OR ")})${kindSql} ORDER BY ${hitSql} DESC, m.seq DESC LIMIT ?`,
        o.projectId, LIKE_WINDOW, ...args, ...kindArgs, ...args, limit + 1,
      );
      for (const r of rows) if (!found.has(Number(r.seq))) found.set(Number(r.seq), r);
      cut = cut || rows.length > limit || olderBeyondWindow();
    }
    const used = [...long, ...words].map((t) => t.toLowerCase());
    const hits = (r: Row): number => used.filter((t) => `${r.title}\n${r.body}`.toLowerCase().includes(t)).length;
    const ranked = [...found.values()].map((r) => ({ r, n: hits(r) })).sort((a, b) => b.n - a.n).map((x) => x.r); // 같은 수면 FTS 순위·최근 순 그대로
    return done(ranked, long.length > 0 ? "fts" : "like", cut);
  }
  const join = " AND ";
  const likeOf = (): string => LIKE_ONE;
  if (long.length > 0) {
    // 짧은 낱말도 모두 맞아야 한다.
    const shortSql = short.length === 0 ? "" : ` AND ${short.map(likeOf).join(" AND ")}`;
    const shortArgs = short.flatMap((t) => [likeTerm(t), likeTerm(t)]);
    try {
      const rows = all<Row>(
        app.db,
        `SELECT m.* FROM memories_fts f JOIN memories m ON m.seq = f.rowid
         WHERE memories_fts MATCH ? AND m.project_id = ?${shortSql}${kindSql} ORDER BY f.rank LIMIT ?`,
        long.map(ftsTerm).join(join), o.projectId, ...shortArgs, ...kindArgs, limit + 1,
      );
      return done(rows, "fts", false);
    } catch (e) {
      markStale(app, o.projectId, `FTS 검색 실패: ${(e as Error).message}`);
      return { ...done([], "fts", false), index: "stale", staleReason: `FTS 검색 실패: ${(e as Error).message}` };
    }
  }
  // 3글자 미만 낱말뿐 - LIKE 로 최근 5000줄만 훑는다.
  const rows = all<Row>(
    app.db,
    `SELECT m.* FROM (SELECT * FROM memories WHERE project_id = ? ORDER BY seq DESC LIMIT ?) m
     WHERE (${short.map(likeOf).join(join)})${kindSql} ORDER BY m.seq DESC LIMIT ?`,
    o.projectId, LIKE_WINDOW, ...short.flatMap((t) => [likeTerm(t), likeTerm(t)]), ...kindArgs, limit + 1,
  );
  return done(rows, "like", olderBeyondWindow());
}

export function getMemory(app: App, id: string): Memory {
  ensureMemory(app);
  const r = one<Row>(app.db, "SELECT * FROM memories WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `메모리가 없어요: ${id}`);
  return toMemory(r);
}

// ── 인계 문서(handoff) - 프로젝트·일감별 "다음 할 일" 하나. 덮어쓰지 않고 새 판을 덧붙이며, 가장 최근 판만 맥락에 들어간다. ──

export type HandoffScope = "project" | "work";
export type Handoff = { scope: HandoffScope; targetId: string; projectId: string; latest: Memory | null; versions: number; maxBytes: number };

function handoffTarget(app: App, scope: unknown, id: unknown): { scope: HandoffScope; targetId: string; projectId: string; label: string; workItemId: string | null } {
  const s = oneOfValue(scope, ["project", "work"] as const, "handoff 문서 범위");
  if (!isId(id)) throw new OrbitError("BAD_INPUT", "대상 주소가 올바르지 않아요");
  if (s === "project") {
    const p = getProject(app, id);
    return { scope: s, targetId: p.id, projectId: p.id, label: p.name, workItemId: null };
  }
  const w = getWork(app, id);
  return { scope: s, targetId: w.id, projectId: w.projectId, label: w.title, workItemId: w.id };
}

const handoffRef = (scope: HandoffScope, id: string): string => `handoff:${scope}:${id}`;

export function getHandoff(app: App, scope: unknown, id: unknown): Handoff {
  ensureMemory(app);
  const t = handoffTarget(app, scope, id);
  ensureFresh(app, t.projectId);
  const ref = handoffRef(t.scope, t.targetId);
  const r = one<Row>(app.db, "SELECT * FROM memories WHERE project_id = ? AND kind = 'handoff' AND ref = ? ORDER BY seq DESC LIMIT 1", t.projectId, ref);
  const n = Number(one<{ n: number }>(app.db, "SELECT count(*) AS n FROM memories WHERE project_id = ? AND kind = 'handoff' AND ref = ?", t.projectId, ref)?.n ?? 0);
  return { scope: t.scope, targetId: t.targetId, projectId: t.projectId, latest: r === undefined ? null : toMemory(r), versions: n, maxBytes: HANDOFF_MAX_BYTES };
}

/** 인계 문서 새 판. baseId(본 판의 id)를 주면 그 사이 다른 판이 생겼을 때 거절한다(조용히 덮지 않게). */
export function putHandoff(app: App, scope: unknown, id: unknown, i: { body: unknown; baseId?: unknown }, actor: string): Handoff {
  const t = handoffTarget(app, scope, id);
  const body = text(i.body, "handoff 문서", { min: 1, max: HANDOFF_MAX_BYTES, multiline: true });
  if (Buffer.byteLength(body, "utf8") > HANDOFF_MAX_BYTES) throw new OrbitError("BAD_INPUT", `handoff 문서는 ${HANDOFF_MAX_BYTES / 1024}KB 이하여야 해요`);
  const cur = getHandoff(app, t.scope, t.targetId);
  if (i.baseId !== undefined && i.baseId !== null && i.baseId !== (cur.latest?.id ?? "")) throw new OrbitError("CONFLICT", "그 사이 handoff 문서의 새 판이 생겼어요 - 새로 읽고 고치세요");
  const label = t.scope === "work" ? maskOrbitAuth(app, t.label) : t.label;
  addMemory(app, { projectId: t.projectId, kind: "handoff", title: `handoff 문서 - ${label}`, body, ref: handoffRef(t.scope, t.targetId), workItemId: t.workItemId }, actor);
  return getHandoff(app, t.scope, t.targetId);
}

// ── 결정 기억 - 적용된 승인 카드를 모은다. 넣기 직전에 원본 카드를 다시 본다. ──

/** git 결정 기억의 출처 표지(ORB-535) - `git:<저장소 첫 커밋>:<카드 id>:v<버전>`. memory_seen 의 "봤다" 키와 기억의 ref 가 같은 글이다. */
const GIT_DECISION_REF = /^git:([0-9a-f]{40}|[0-9a-f]{64}):(card-[0-9a-f]{12}):v([1-9][0-9]{0,8})$/;
const gitDecisionRef = (repoRoot: string, cardId: string, version: number): string => `git:${repoRoot}:${cardId}:v${version}`;

/**
 * 이 결정이 지금도 효력이 있는가 - 적용된 승인 · 그 카드의 가장 최근 적용된 승인 · 기한 안 미적용/적용된 더 새 판이 없음 · 카드 밖에서 효과가 풀리지 않음(종류의 effectLive).
 * git 결정(ref 가 `git:`)은 그 기억의 프로젝트(projectId)로 core/hooks.ts gitDecisionLive 에 묻는다 - 프로젝트를 모르거나 공급자가 없으면 false.
 */
export function decisionStillEffective(app: App, approvalId: string | null, projectId?: string | null): boolean {
  if (approvalId === null) return false;
  if (approvalId.startsWith("git:")) {
    const g = GIT_DECISION_REF.exec(approvalId);
    if (g === null || typeof projectId !== "string" || !isId(projectId)) return false;
    return gitDecisionLive(app, { projectId, repoRoot: g[1] as string, cardId: g[2] as string, version: Number(g[3]) });
  }
  let a: Approval;
  try {
    a = getApproval(app, approvalId);
  } catch {
    return false;
  }
  if (a.status !== "applied" || a.answer !== "approve") return false;
  if (approvedFor(app, a.kind, a.subjectKey)?.id !== a.id) return false;
  // 카드·감사·사건을 쓰지 않고 같은 대상의 새 판만 본다. 접수된 승인·거절도 기한 안이면 옛 결정을 가린다(#74).
  const now = app.now().toISOString();
  const newer = all<{ status: string; expires_at: string | null }>(app.db, "SELECT status, expires_at FROM approvals WHERE card_id = ? AND version > ? AND status IN ('open', 'answered', 'applied')", a.cardId, a.version);
  if (newer.some((n) => n.status === "applied" || !approvalDeadlinePassed(n.expires_at, now))) return false;
  return approvalEffectLive(app, a);
}

const ANSWER: Readonly<Record<string, string>> = { approve: "승인", reject: "거절", hold: "보류" };
// 원문을 복사하던 옛 결정 기억과 구분한다. 표식도 본문과 함께 가린 뒤 저장한다.
const DECISION_SUMMARY_V1 = "[orbit:decision-summary:v1]\n";

/** 새로 적용된 승인 카드를 결정 기억으로 남긴다(한 번만). 프로젝트 없는 카드는 넘긴다(기억은 프로젝트 범위). */
export function collectDecisions(app: App, limit = 100): number {
  ensureMemory(app);
  ensureApprovals(app);
  const rows = all<{ id: string }>(
    app.db,
    "SELECT a.id FROM approvals a LEFT JOIN memory_seen s ON s.approval_id = a.id WHERE a.status = 'applied' AND s.approval_id IS NULL ORDER BY a.applied_at LIMIT ?",
    limit,
  );
  let n = 0;
  for (const r of rows) {
    // 먼저 "봤다"를 집는다 - 다른 실행(데몬·CLI)이 같은 카드를 동시에 집어도 한쪽만 기억을 남긴다(못 남겨도 다시 시도하지 않는 것은 전과 같다).
    if (run(app.db, "INSERT OR IGNORE INTO memory_seen (approval_id, at) VALUES (?, ?)", r.id, app.now().toISOString()) !== 1) continue;
    const a = getApproval(app, r.id);
    if (a.projectId !== null) {
      try {
        const answer = ANSWER[a.answer ?? ""] ?? a.answer ?? "?";
        addMemory(
          app,
          {
            projectId: a.projectId,
            kind: "decision",
            title: `${kindLabel(a.kind)} - ${answer}: ${a.title}`,
            body: (hasApprovalMemoryText(a.kind) ? DECISION_SUMMARY_V1 : "") + [`카드: ${a.title} (v${a.version})`, `답: ${answer} · ${a.answeredByName ?? "?"}`, `적용: ${a.appliedAt ?? "?"}${a.applyResult ? ` - ${a.applyResult}` : ""}`, "", approvalMemoryText(a)].join("\n"),
            ref: a.id,
          },
          "system",
        );
        n++;
      } catch {
        /* 프로젝트가 사라졌으면 남길 곳이 없다 - 다시 시도하지 않는다 */
      }
    }
  }
  return n;
}

// ── git 결정 기억(ORB-535) - 적용된 git 결정 카드(card-*)를 결정 기억으로 남긴다. 웹 적용은 바로, CLI 적용은 틱 수집이 덮는다. ──

export type GitDecision = {
  projectId: string;
  repoRoot: string;
  repoName: string;
  cardId: string;
  version: number;
  answer: string;
  by: string;
  appliedAt: string;
  target: { baseCommit: string; headCommit: string; tree: string };
};

const shortOid = (s: string): string => (/^[0-9a-f]{40,64}$/.test(s) ? s.slice(0, 12) : "?");

/**
 * 적용된 git 결정 카드 버전 하나를 결정 기억으로 남긴다(같은 카드 버전은 한 번만 - memory_seen 에 합성 키를 먼저 집는다). 새로 남겼으면 true.
 * 본문은 카드 id · 버전 · 답 · 답한 사람 · 적용 시각 · 저장소 이름 · base/head/tree 짧은 해시만 - 카드 질문 · 커밋 제목 · AI 지적 원문은 넣지 않는다.
 * 저장 전에 Orbit 로그인 값과 비밀을 가린다(addMemory 가 한 번 더 가린다). 요약 표식(DECISION_SUMMARY_V1)이 없는 git 결정 줄은 주입하지 않는다.
 */
export function rememberGitDecision(app: App, d: GitDecision): boolean {
  ensureMemory(app);
  const key = gitDecisionRef(d.repoRoot, d.cardId, d.version);
  if (!GIT_DECISION_REF.test(key) || !isId(d.projectId)) return false;
  // 먼저 "봤다"를 집는다 - 웹 적용 · 틱 수집 · 다른 실행이 같은 카드 버전을 동시에 집어도 한쪽만 남긴다(못 남겨도 다시 시도하지 않는 것은 승인 카드와 같다).
  if (run(app.db, "INSERT OR IGNORE INTO memory_seen (approval_id, at) VALUES (?, ?)", key, app.now().toISOString()) !== 1) return false;
  const secrets = maskFor(app);
  const mask = (s: string): string => secrets(maskOrbitAuth(app, s)); // 가린 뒤 자른다(자른 뒤 가리면 비밀 앞부분이 남는다)
  const answer = Object.hasOwn(ANSWER, d.answer) ? (ANSWER[d.answer] as string) : "?";
  const repo = oneLineClean(mask(d.repoName), 80) || "?";
  const by = oneLineClean(mask(d.by), 80) || "?";
  const at = oneLineClean(mask(d.appliedAt), 40) || "?";
  const t = d.target;
  try {
    addMemory(
      app,
      {
        projectId: d.projectId,
        kind: "decision",
        title: mask(`결정 카드 - ${answer}: ${repo} ${shortOid(t.headCommit)}`),
        body: mask(DECISION_SUMMARY_V1 + [`카드: ${d.cardId} (v${d.version})`, `답: ${answer} · ${by}`, `적용: ${at}`, `저장소: ${repo}`, `base ${shortOid(t.baseCommit)} · head ${shortOid(t.headCommit)} · tree ${shortOid(t.tree)}`].join("\n")),
        ref: key,
      },
      "system",
    );
    seenChecked(app).add(key);
    return true;
  } catch {
    // 프로젝트가 사라졌으면 남길 곳이 없다 - 다시 시도하지 않는다. 프로젝트가 있는데 원본 파일에 줄이 없으면(파일 쓰기 실패 등) "봤다"를 풀어
    // 다음 수집이 다시 남긴다(Codex r1). 원본 줄은 써졌는데 뒤(색인 · 감사)가 실패했으면 기억은 이미 있다 - 풀지 않는다(두 번 남기지 않게, Codex d1).
    let written = false;
    try {
      getProject(app, d.projectId);
      try {
        // 끝까지 쓰인 줄만 센다 - 반쯤 쓰인 줄(디스크 가득 등)은 읽을 수 없으니 남지 않은 것이다(Codex d2).
        written = writtenRefs(app, d.projectId).has(key);
      } catch {
        written = false;
      }
      if (!written) run(app.db, "DELETE FROM memory_seen WHERE approval_id = ?", key);
    } catch {
      /* 프로젝트가 없다 */
    }
    return written;
  }
}

/** 원본 파일에 끝까지 쓰인 줄의 ref 들 - 줄마다 JSON 으로 읽어 완전한 줄만 센다(반쯤 쓴 줄은 남지 않은 것, Codex d2). 파일이 없으면 빈 집합, 못 읽으면 던진다. */
function writtenRefs(app: App, projectId: string): Set<string> {
  let raw: string;
  try {
    raw = readFileSync(memoryFile(app, projectId), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw e;
  }
  const out = new Set<string>();
  for (const l of raw.split("\n")) {
    try {
      const ref = (JSON.parse(l) as { ref?: unknown }).ref;
      if (typeof ref === "string") out.add(ref);
    } catch {
      /* 끊긴 줄 · 빈 줄 */
    }
  }
  return out;
}

/** 이 프로세스가 원본과 대조했거나 직접 남긴 git 결정 '봤다' 키(ORB-542) - 키마다 프로세스당 한 번만 원본을 읽는다. */
const seenCheckedByApp = new WeakMap<App, Set<string>>();
function seenChecked(app: App): Set<string> {
  let s = seenCheckedByApp.get(app);
  if (s === undefined) {
    s = new Set();
    seenCheckedByApp.set(app, s);
  }
  return s;
}
/** '봤다'를 집고 원본을 쓰기까지는 한 동기 구간이다 - 이보다 오래된 '봤다'만 대조한다(다른 실행이 쓰는 중인 것을 풀지 않게). */
const SEEN_GRACE_MS = 60_000;

/**
 * '봤다'만 남고 원본에 줄이 없는 git 결정을 다시 남길 수 있게 푼다(ORB-542) - '봤다'를 집은 뒤 원본을 쓰기 전에 프로세스가 끝나면 영영 빠졌다.
 * 60초보다 오래되고 이 프로세스가 아직 대조하지 않은 '봤다'만 본다. 그 저장소가 붙은 프로젝트 원본 어디에도 끝까지 쓰인 줄이 없으면 지운다
 * (집은 시각까지 같을 때만 - 그 사이 다시 집은 것은 건드리지 않는다). 원본을 못 읽으면 다음 틱에 다시 본다. 지운 수를 돌려준다.
 */
export function repairGitSeen(app: App): number {
  ensureMemory(app);
  ensureOrg(app);
  const checked = seenChecked(app);
  const cutoff = new Date(app.now().getTime() - SEEN_GRACE_MS).toISOString();
  const rows = all<{ approval_id: string; at: string }>(app.db, "SELECT approval_id, at FROM memory_seen WHERE approval_id LIKE 'git:%' AND at <= ? ORDER BY at", cutoff)
    .filter((r) => !checked.has(r.approval_id));
  const refsOf = new Map<string, Set<string> | null>();
  const projectRefs = (projectId: string): Set<string> | null => {
    if (!refsOf.has(projectId)) {
      try {
        refsOf.set(projectId, writtenRefs(app, projectId));
      } catch {
        refsOf.set(projectId, null);
      }
    }
    return refsOf.get(projectId) ?? null;
  };
  let n = 0;
  for (const r of rows) {
    const g = GIT_DECISION_REF.exec(r.approval_id);
    if (g === null) {
      checked.add(r.approval_id);
      continue;
    }
    const projects = all<{ project_id: string }>(app.db, "SELECT project_id FROM project_repos WHERE root_commit = ?", g[1] as string).map((x) => x.project_id);
    const sets = projects.map(projectRefs);
    if (sets.some((x) => x === null)) continue; // 못 읽음 - 다음 틱에
    if (projects.length === 0 || sets.some((x) => x?.has(r.approval_id) === true)) {
      checked.add(r.approval_id); // 줄이 있다 · 붙은 프로젝트가 없으면 다시 남길 곳도 없다
      continue;
    }
    n += run(app.db, "DELETE FROM memory_seen WHERE approval_id = ? AND at = ?", r.approval_id, r.at);
  }
  return n;
}

/** 저장소 폴더 → git 공통 폴더(틱 수집용, 비동기로 한 번만 묻고 기억한다 - 실패는 기억하지 않는다). */
const gitCommonDirs = new Map<string, string>();

/**
 * 틱 수집 - 프로젝트에 붙은 저장소마다 결정 서랍을 읽어 아직 안 본 적용된 카드 버전을 남긴다(CLI `orbit card apply` 로 적용한 것을 덮는다).
 * git 은 비동기로만 띄운다(API 처리 · 지시문 만들기에서는 부르지 않는다). 손상 파일이 있는 카드는 건너뛴다. 저장소 하나가 실패해도 다른 저장소는 계속.
 */
export async function collectGitDecisions(app: App): Promise<number> {
  ensureMemory(app);
  ensureOrg(app);
  try {
    repairGitSeen(app);
  } catch {
    /* 대조를 못 해도 수집은 한다 - 다음 틱에 다시 본다 */
  }
  const repos = all<{ project_id: string; root_commit: string; path: string; name: string }>(app.db, "SELECT project_id, root_commit, path, name FROM project_repos ORDER BY added_at, root_commit");
  let n = 0;
  for (const r of repos) {
    try {
      let dir = gitCommonDirs.get(r.path);
      if (dir === undefined) {
        dir = await commonDirAsync(r.path);
        gitCommonDirs.set(r.path, dir);
      }
      const store = storeFor(dir);
      for (const cardId of listCardIds(store)) {
        const rec = loadCard(store, cardId);
        if (rec === null || rec.invalid.length > 0) continue;
        for (const v of rec.versions) {
          if (v.applied === null || v.answer === null || v.issued.target.repo.rootCommit !== r.root_commit) continue;
          const saved = rememberGitDecision(app, {
            projectId: r.project_id,
            repoRoot: r.root_commit,
            repoName: r.name,
            cardId,
            version: v.version,
            answer: v.answer.answer,
            by: v.answer.by.name,
            appliedAt: v.applied.at,
            target: { baseCommit: v.applied.target.baseCommit, headCommit: v.applied.target.headCommit, tree: v.applied.target.tree },
          });
          if (saved) n++;
        }
      }
    } catch {
      /* 이 저장소를 읽지 못했다 - 다음 틱에 다시 본다 */
    }
  }
  return n;
}

// ── run 끝 - 요약(run)과 실패 원인(failure) ──

const RUN_KIND_LABEL: Readonly<Record<string, string>> = {
  watch: "지켜보기", delegate: "위임", routine: "정기 점검", alert: "알림", manual: "직접", "skill-summary": "스킬 요약",
  review: "AI 리뷰", "skill-build": "스킬 만들기", "skill-test": "스킬 시험", "skill-grade": "스킬 채점", "observe-template": "명령 템플릿",
};
/** run 결과 원값 → 한국어(ORB-262). 표에 없는 값만 원문 그대로. */
const RUN_OUTCOME_LABEL: Readonly<Record<string, string>> = {
  "observe-action": "서버 행동", observed: "모니터링함", "observe-probed": "연결 확인", "observe-unconfirmed": "서버 지문 확인 전", "template-tested": "명령 템플릿 시험",
  diagnosed: "진단함", unavailable: "모델을 부르지 못함", "orb-look-suggested": "꾸미기 제안", "orb-look-held": "꾸미기 보류",
  "already-applied": "이미 적용됨", blocked: "막힘", "lease-expired": "시간 초과로 놓음", orphaned: "주인 없이 끝남", pickup: "집음", started: "시작함",
  succeeded: "성공", running: "실행 중", todo: "할 일", "transient:hold": "잠시 보류", "unconfirmed:hold": "확인 전 보류",
  completed: "끝남", cancelled: "취소됨", rejected: "거절됨", "skill-rejected": "스킬 거절", applied: "적용됨", declined: "거절됨",
  proposed: "제안함", received: "받음", queued: "대기", skipped: "건너뜀", refused: "거절됨", held: "보류", hold: "보류", failed: "실패",
  error: "오류", crash: "멈춤(오류)", ok: "성공", ran: "실행함", review: "리뷰", "review-error": "리뷰 오류", "review-not-run": "리뷰 안 함",
  "review-refused": "리뷰 거절", "check-refused": "검사 거절", "no-repo": "저장소 없음", "no-command": "명령 없음", "external-head": "바깥 커밋",
  problems: "문제 있음", receipt: "검사 기록", unreadable: "못 읽음", "deploy-unknown": "배포 결과 모름",
  // ORB-315 재확인 S090 - 이번 빌드가 쓴 기억 줄에 남던 원값
  candidate: "후보 준비됨", "deploy-succeeded": "배포 성공", "deploy-failed": "배포 실패", "deploy-aborted": "배포 중단", "deploy-held": "배포 보류",
  PASS: "통과", FAIL: "실패", FAILED: "실패", HOLD: "보류", NO_FINDINGS: "지적 없음", BUDGET_SPARE: "예산 여유를 남기려 건너뜀",
  JENKINS_SUCCESS_APP_PENDING: "Jenkins 빌드 성공, 앱은 아직 확인 전",
  // ORB-327 - 이번 빌드가 쓴 기억 줄에 남던 원값
  "stopped-by-person": "사람이 멈춤",
};
/** 결과 원값 → 이름. 'admission:<코드>'(맡기기 시작 조건 막힘)는 '시작 조건에 막힘'. 표에 없으면 원문 그대로(지어내지 않는다). */
const ADMISSION_LABEL: Readonly<Record<string, string>> = { BUDGET_HARD: "예산 한도", BUDGET_UNSET: "예산을 정하지 않음", BUDGET_UNPRICED: "가격 모르는 사용량", BUDGET_UNKNOWN_USAGE: "사용량 모르는 실행", BUDGET_UNSETTLED: "정산 안 된 실행", BUDGET_RESERVED: "실행 횟수 한도", ESTOP: "모두 멈춤", no_isolated_executor: "격리 실행 환경 없음" };
const outcomeName = (o: string | null): string | null => {
  if (o === null) return null;
  if (Object.hasOwn(RUN_OUTCOME_LABEL, o)) return RUN_OUTCOME_LABEL[o]!;
  // 스킬 시험·대화 보류는 결과에 입장 코드를 접두 없이 남긴다(ESTOP·BUDGET_HARD) - 제목 '직접 보류: BUDGET_HARD' 대신 이름으로(ORB-327) GUARD:orb327-bare-admission
  if (Object.hasOwn(ADMISSION_LABEL, o)) return `시작 조건에 막힘(${ADMISSION_LABEL[o]})`;
  if (!o.startsWith("admission:")) return o;
  const why = ADMISSION_LABEL[o.slice("admission:".length)];
  return why === undefined ? "시작 조건에 막힘" : `시작 조건에 막힘(${why})`; // GUARD:orb315-memory-outcome
};
/** 입장 막힘 결과의 코드(BUDGET_HARD·ESTOP…) - 결과는 이름으로 적어도 코드는 '코드:' 줄로 남겨 화면이 표지·풀러 가는 길을 그린다(ORB-327 Codex r1). */
const admissionCodeOf = (o: string | null): string | null => {
  if (o === null) return null;
  const c = o.startsWith("admission:") ? o.slice("admission:".length) : o;
  return Object.hasOwn(ADMISSION_LABEL, c) || (o.startsWith("admission:") && /^[A-Za-z][A-Za-z0-9_]{1,59}$/.test(c)) ? c : null;
};
/** 요약 첫 줄이 코드 하나뿐이면(JENKINS_SUCCESS_APP_PENDING 등) 제목에는 그 이름을 쓴다. */
const headName = (line: string): string => (/^[A-Z][A-Z0-9_]{2,}$/.test(line) ? (RUN_OUTCOME_LABEL[line] ?? line) : line);
/** 에러로 보이는 줄 - 관측 조각은 에러 앞 정상 로그가 길 수 있어 앞부분만 자르면 에러 줄이 빠진다(ORB-262, Codex r1). */
const ERROR_LINE = /error|exception|fatal|panic|traceback|fail|denied|refused|timeout|에러|오류|실패/i;
/**
 * 실패 기억 본문에 넣을 일감 내용(ORB-262) - 관측 일감이면 에러 줄이 여기 있다. 가린 뒤(GUARD:orb187 - 가리고 자른다)
 * 에러로 보이는 줄을 최대 8줄(줄마다 200자) 고르고, 없으면 앞 400자.
 */
function workBodyOf(app: App, workItemId: string | null): string {
  if (workItemId === null) return "";
  try {
    const masked = maskFor(app)(maskOrbitAuth(app, getWork(app, workItemId).body)); // GUARD:orb187-mask-then-cut
    const errors = masked.split("\n").flatMap((line) => {
      const l = line.trim();
      const m = ERROR_LINE.exec(l);
      if (m === null) return [];
      // 에러 낱말이 줄 뒤쪽에 있어도 잘리지 않게 그 앞 60자부터 200자(Codex r2).
      const chars = [...l];
      const at = [...l.slice(0, m.index)].length;
      return [chars.slice(Math.max(0, at - 60), Math.max(0, at - 60) + 200).join("")];
    }).slice(0, 8);
    return errors.length > 0 ? errors.join("\n") : [...masked].slice(0, 400).join("").trim();
  } catch {
    return "";
  }
}
const RUN_STATUS_LABEL: Readonly<Record<string, string>> = { succeeded: "성공", failed: "실패", cancelled: "취소", held: "보류", running: "실행 중" };

/** 실패 기억 제목에 넣을 일감 제목(가린 뒤 80자). 일감이 없거나 지워졌으면 빈 글. */
function workTitleOf(app: App, workItemId: string | null): string {
  if (workItemId === null) return "";
  try {
    return [...maskFor(app)(maskOrbitAuth(app, getWork(app, workItemId).title))].slice(0, 80).join(""); // GUARD:orb187-mask-then-cut - 자른 뒤 가리면 비밀 앞부분이 남는다
  } catch {
    return "";
  }
}

export function recordRun(app: App, r: Run): void {
  if (r.projectId === null || r.status === "running") return;
  if (r.refs.observe === true && r.refs.operation === "read" && r.refs.trigger !== "human") return; // #455: 정기 읽기만 빼고 사람이 누른 지금 읽기는 남긴다
  const outcome = outcomeName(r.outcome);
  const code = admissionCodeOf(r.outcome); // GUARD:orb327-keep-code
  const head = headName(r.summary.split("\n")[0]?.trim() ?? "") || outcome || "";
  const refs = r.refs;
  const refLines = [
    Array.isArray(refs.receiptIds) && refs.receiptIds.length > 0 ? `검사 기록: ${refs.receiptIds.join(", ")}` : null,
    Array.isArray(refs.reviewIds) && refs.reviewIds.length > 0 ? `리뷰: ${refs.reviewIds.join(", ")}` : null,
    Array.isArray(refs.cardIds) && refs.cardIds.length > 0 ? `카드: ${refs.cardIds.join(", ")}` : null,
    typeof refs.commit === "string" ? `커밋: ${refs.commit}` : null,
    typeof refs.tree === "string" ? `tree: ${refs.tree}` : null,
  ].filter((x): x is string => x !== null);
  const kindName = RUN_KIND_LABEL[r.kind] ?? r.kind;
  const statusName = RUN_STATUS_LABEL[r.status] ?? r.status;
  addMemory(
    app,
    {
      projectId: r.projectId,
      kind: "run",
      title: `${kindName} ${statusName}${head ? `: ${head}` : ""}`,
      body: [`종류: ${kindName} · 상태: ${statusName}${outcome ? ` · 결과: ${outcome}` : ""}${r.brain ? ` · 모델: ${r.brain}` : ""}`, r.summary, r.error ? `오류: ${r.error}` : "", code === null ? "" : `코드: ${code}`, ...refLines]
        .filter((x) => x !== "")
        .join("\n"),
      ref: r.id,
      workItemId: r.workItemId,
    },
    "system",
  );
  if (r.status === "failed" || r.status === "held") {
    const work = workTitleOf(app, r.workItemId);
    // 일감 제목·내용(관측 일감이면 에러 줄)도 본문에 - 에러 낱말(예: TypeError)로 지난 실패를 다시 찾게(ORB-262, 명세 §8 수용 7).
    const workBody = workBodyOf(app, r.workItemId);
    addMemory(
      app,
      {
        projectId: r.projectId,
        kind: "failure",
        title: `${work === "" ? "" : `${work} - `}${kindName} ${statusName} 원인: ${r.error ?? outcome ?? "알 수 없음"}`,
        body: [`결과: ${outcome ?? "?"}`, r.error ? `오류: ${r.error}` : "", code === null ? "" : `코드: ${code}`, r.summary, work === "" ? "" : `이슈: ${work}`, workBody === "" ? "" : `이슈 내용:\n${workBody}`]
          .filter((x) => x !== "")
          .join("\n"),
        ref: r.id,
        workItemId: r.workItemId,
      },
      "system",
    );
  }
}

onRunEnded("memory", (app, e) => {
  // run 을 끝낸 덩어리가 커밋된 뒤에 남긴다(되돌려진 끝은 기억하지 않는다). 듣는 쪽 오류는 run 결과를 바꾸지 않는다.
  afterCommit(app.db, () => {
    try {
      recordRun(app, getRun(app, e.runId));
    } catch {
      /* 기억을 못 남겨도 run 은 그대로 */
    }
  });
});

registerTickTask("memory", async (app) => {
  let failed: unknown = null;
  try {
    collectDecisions(app);
  } catch (e) {
    failed = e; // 승인 카드를 못 모아도 git 결정은 모은다
  }
  await collectGitDecisions(app);
  if (failed !== null) throw failed;
});

// ── 두뇌 맥락 - 인계 문서(최신 판) + 질의와 관련된 기억 top-5. 결정 기억은 넣기 직전 원본 카드를 다시 본다. ──

const sourceTitle = (m: Memory): string => `${KIND_LABEL[m.kind]} · ${m.at.slice(0, 10)} · ${m.ref ?? "출처 없음"} - ${m.title}`;

export function memoryContext(app: App, r: { projectId: string | null; workItemId?: string | null; query: string }, topK = 5): ContextPart[] {
  if (r.projectId === null || !isId(r.projectId)) return [];
  try {
    collectDecisions(app); // 하트비트가 아직 모으지 않은 적용 카드도 넣기 전에 모은다
  } catch {
    /* 모으지 못해도 이미 있는 기억으로 */
  }
  const parts: ContextPart[] = [];
  const handoffs: Handoff[] = [getHandoff(app, "project", r.projectId)];
  if (typeof r.workItemId === "string" && isId(r.workItemId)) {
    try {
      const h = getHandoff(app, "work", r.workItemId);
      if (h.projectId === r.projectId) handoffs.push(h);
    } catch {
      /* 일감이 없으면 일감 인계 문서도 없다 */
    }
  }
  for (const h of handoffs) if (h.latest !== null) parts.push({ title: sourceTitle(h.latest), body: h.latest.body });
  const found = searchMemory(app, { projectId: r.projectId, q: r.query, any: true, limit: MAX_RESULTS, excludeKinds: ["handoff"] });
  if (found.index === "stale") parts.push({ title: "메모리 색인 상태", body: "메모리 색인이 낡아 결정 메모리를 쓰지 않았어요(fts_stale)." });
  if (found.mode === "recent") return parts; // 질의가 비면 관련 기억이 없다 - 아무거나 넣지 않는다
  let n = 0;
  for (const m of found.results) {
    if (n >= topK) break;
    if (m.kind === "decision" && (found.index === "stale" || !decisionStillEffective(app, m.ref, r.projectId))) continue; // 낡은 색인·만료·대체·철회된 결정은 다음 작업에 쓰지 않는다(#73, D-020)
    let body = m.body;
    if (m.kind === "decision" && m.ref !== null && m.ref.startsWith("git:")) {
      // git 결정(ORB-535)은 저장한 요약만 - 요약 표식이 없는 줄은 넣지 않는다(git 카드는 승인 카드 표에 없어 getApproval 을 부르지 않는다).
      if (!body.startsWith(DECISION_SUMMARY_V1)) continue;
      body = body.slice(DECISION_SUMMARY_V1.length);
    } else if (m.kind === "decision") {
      // 카드에서 글을 다시 만들면 환경변수 변경 뒤 가렸던 비밀이 복원된다. 저장한 요약만 쓰고 옛 원문 기억은 뺀다.
      try {
        if (hasApprovalMemoryText(getApproval(app, String(m.ref)).kind)) {
          if (!body.startsWith(DECISION_SUMMARY_V1)) continue;
          body = body.slice(DECISION_SUMMARY_V1.length);
        }
      } catch { continue; }
    }
    parts.push({ title: sourceTitle(m), body: `${m.title}\n${body}` });
    n++;
  }
  return parts;
}

registerContext("memory", 20, (app, r) => memoryContext(app, r));
