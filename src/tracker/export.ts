// 새 일감을 연결된 트래커에도 이슈로 만들기(ORB-236, D-007 "트래커에는 요약과 링크만").
//  · 트래커마다 스위치(exportNew, 기본 꺼짐·전체 owner). 관측 에러 일감과 만들기 대화로 만든 일감만 - core/hooks 의 exportNewWork 로 들어온다.
//  · 일감을 만든 덩어리 안에서는 "보낼 것"(pending)만 적고, 바깥 요청은 커밋 뒤 따로 한다. Orbit 일감은 트래커 결과와 상관없이 늘 만들어진다.
//  · 보내는 글은 요약과 Orbit 링크만 - 로그 조각·일감 본문·관측 에러의 로그 문장(제목 포함)은 보내지 않는다. 보내기 전에 비밀 값·토큰 모양을 한 번 더 가린다.
//  · 쓰기 경로는 트래커마다 하나(jira.ts·github-rest.ts·github.ts·gitlab.ts). 만들어졌는지 모르면(unknown) 다시 보내지 않는다 - 중복 이슈가 생길 수 있어서.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { afterCommit, all, jsonCol, one, run } from "../core/db.ts";
import { runForApp, shuttingDown, trackBackground } from "../core/drain.ts";
import type { WorkExportOrigin } from "../core/hooks.ts";
import { notify } from "../notify/notify.ts";
import { getWork } from "../org/work.ts";
import { createIssueGh } from "./github.ts";
import { githubCreate } from "./github-rest.ts";
import { createGitLabIssue } from "./gitlab.ts";
import { createJiraIssue } from "./jira.ts";
import { displayOfSource, ensureTracker, getTracker, maskOf, readTrackerAuth, safeUrl } from "./tracker.ts";
import type { WriteOutcome } from "./types.ts";
import { GITHUB_WEB_ORIGIN } from "./web-links.ts";

const CHANGED = "보내기 전에 트래커 설정이 바뀌었어요";
export const OFF_REASON = "보내기 전에 '새 이슈를 트래커에도 만들기'를 껐어요";
/** 보낸 글에 넣는 일감 표시 - 가져오기가 이 표시로 Orbit 이 만든 이슈를 알아본다(응답이 오기 전에 가져오기가 돌아도, Codex r1). */
export const markerOf = (workId: string): string => `Orbit 이슈: ${workId} - Orbit 화면 #/work/${workId}`;
const MARKER = /Orbit (?:일감|이슈): ([A-Za-z0-9_-]{1,80}) [—-] Orbit 화면 #\/work\/\1/;
/** 이 트래커의 바깥 이슈가 Orbit 이 내보낸 것인가 - 같은 프로젝트·같은 바깥 대상(sourceKey)으로 본다(트래커를 뗐다 다시 붙여 id 가 바뀌어도, Codex r3).
 * 번호가 기록됐거나, 본문의 일감 표시가 그 대상으로 내보낸(내보내는 중·모름) 이 프로젝트 일감을 가리킬 때. */
export function isExported(app: App, t: { projectId: string; kind: string; sourceKey: string; config: { baseUrl?: string } }, number: number, body: string): boolean {
  const base = "SELECT 1 FROM tracker_exports e JOIN work_items w ON w.id = e.work_item_id WHERE w.project_id = ? AND e.target_key = ?";
  const target = targetKeyOf(t);
  if (one(app.db, `${base} AND e.external_number = ?`, t.projectId, target, number) !== undefined) return true;
  const m = MARKER.exec(body);
  return m !== null && one(app.db, `${base} AND e.work_item_id = ? AND e.status IN ('sending','created','unknown')`, t.projectId, target, m[1] as string) !== undefined;
}
/** 같은 바깥 대상 - 번호가 그 안에서 하나뿐인 범위. Jira 는 사이트(이슈 id 가 사이트 전체에서 하나 - 프로젝트 키·JQL 연결이 같은 사이트면 같다, Codex r4), GitHub·GitLab 은 저장소·프로젝트(sourceKey). */
export function targetKeyOf(t: { kind: string; sourceKey: string; config: { baseUrl?: string } }): string {
  if (t.kind === "jira" && typeof t.config.baseUrl === "string") { try { return `jira:${new URL(t.config.baseUrl).origin}`; } catch { /* 아래 */ } }
  return t.sourceKey;
}

export type ExportStatus = "pending" | "sending" | "created" | "failed" | "unknown";
export type WorkExport = { trackerId: string; kind: string; display: string; status: ExportStatus; externalKey: string | null; url: string | null; reason: string | null; at: string };
type Row = { work_item_id: string; tracker_id: string; kind: string; target_key: string; display: string; origin: WorkExportOrigin; status: ExportStatus; external_key: string | null; url: string | null; reason: string | null; at: string };

const hasTrackers = (app: App): boolean => one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trackers'") !== undefined;

/** 일감을 만든 덩어리 안에서 부른다(core/hooks exportNewWork). 스위치를 켠 이 프로젝트 트래커마다 pending 한 줄 - 덩어리가 되돌려지면 같이 사라진다. */
export function queueExport(app: App, workId: string, origin: WorkExportOrigin): void {
  if (!hasTrackers(app)) return; // 트래커를 한 번도 붙이지 않은 홈 - 보낼 곳이 없다
  ensureTracker(app);
  const w = one<{ project_id: string; source: string }>(app.db, "SELECT project_id, source FROM work_items WHERE id = ?", workId);
  if (w === undefined || w.source !== "local") return; // 트래커에서 가져온 일감은 이미 트래커에 있다
  const ts = all<{ id: string; kind: string; source_key: string; config: string }>(app.db, "SELECT id, kind, source_key, config FROM trackers WHERE project_id = ? AND export_new = 1", w.project_id);
  if (ts.length === 0) return;
  const at = app.now().toISOString();
  for (const t of ts) {
    const target = targetKeyOf({ kind: t.kind, sourceKey: t.source_key, config: jsonCol<{ baseUrl?: string }>(t.config, {}) });
    run(app.db, "INSERT INTO tracker_exports (work_item_id, tracker_id, kind, target_key, display, origin, status, at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT DO NOTHING", workId, t.id, t.kind, target, displayOfSource(t.kind, t.source_key), origin, at);
  }
  afterCommit(app.db, () => kick(app));
}

const running = new WeakMap<App, Promise<void>>();
const again = new WeakSet<App>();
/** 보낼 것을 하나씩 보낸다(한 앱에 한 줄). 돌고 있으면 끝난 뒤 한 번 더 돈다. */
export function kick(app: App): Promise<void> {
  const cur = running.get(app);
  if (cur !== undefined) { again.add(app); return cur; }
  let self: Promise<void> | undefined;
  const p = (async () => {
    // 반복을 끝내는 판단과 running 지우기를 같은 동기 구간에서 - 사이에 들어온 kick 이 again 만 세우고 버려지지 않게(Codex r5).
    try { do { again.delete(app); await drain(app); } while (again.has(app)); } finally { if (running.get(app) === self) running.delete(app); } // GUARD:orb236-kick-race
  })();
  self = p;
  running.set(app, p);
  void trackBackground(app, "tracker-export", p).catch(() => {});
  return p;
}

async function drain(app: App): Promise<void> {
  for (;;) {
    if (shuttingDown(app)) return; // 남은 pending 은 다음 시작 때 보낸다(아직 보내지 않았으니 안전)
    const r = one<Row>(app.db, "SELECT * FROM tracker_exports WHERE status = 'pending' ORDER BY rowid LIMIT 1");
    if (r === undefined) return;
    const at = app.now().toISOString();
    if (run(app.db, "UPDATE tracker_exports SET status = 'sending', at = ? WHERE work_item_id = ? AND tracker_id = ? AND status = 'pending'", at, r.work_item_id, r.tracker_id) !== 1) continue;
    let out: WriteOutcome;
    let values: string[] = [];
    try {
      const sent = await sendOne(app, r);
      out = sent.out;
      values = sent.values;
    } catch {
      // sendOne 은 바깥 요청 전 단계(트래커·일감 읽기)에서만 던진다 - 어댑터는 던지지 않고 결과를 돌려준다.
      out = { ok: false, sent: false, message: "트래커 설정이나 이슈를 읽지 못했어요" };
    }
    if (!out.ok && out.message === CHANGED && (retries.get(key(r)) ?? 0) < 3) {
      retries.set(key(r), (retries.get(key(r)) ?? 0) + 1);
      run(app.db, "UPDATE tracker_exports SET status = 'pending' WHERE work_item_id = ? AND tracker_id = ? AND status = 'sending'", r.work_item_id, r.tracker_id);
      continue;
    }
    retries.delete(key(r));
    record(app, r, out, values);
  }
}
const key = (r: Row): string => `${r.work_item_id}|${r.tracker_id}`;
/** 설정이 바뀌어 다시 읽은 횟수 - 한 줄에 3번까지(설정이 계속 바뀌면 못 보냄으로 남긴다). */
const retries = new Map<string, number>();

/** Orbit 화면에서 이 일감을 여는 주소 - 데몬이 적은 daemon.json 의 이 PC 주소(127.0.0.1·localhost)일 때만. 모르면 null(지어내지 않는다). */
export function orbitLinkOf(app: App, workId: string): string | null {
  try {
    const v = JSON.parse(readFileSync(join(app.home, "daemon.json"), "utf8")) as { url?: unknown };
    if (typeof v.url !== "string") return null;
    const u = new URL(v.url);
    if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.pathname !== "/" || u.search !== "" || u.hash !== "" || u.username !== "") return null;
    return `${u.origin}/#/work/${encodeURIComponent(workId)}`;
  } catch { return null; }
}
const LINK_LINE = "Orbit 에서 열기(Orbit 을 띄운 PC 에서만 열려요): ";

/** 보낼 글 - 요약과 Orbit 링크만(D-007). 관측 에러는 제목에도 로그 문장을 쓰지 않는다. */
export function summaryOf(app: App, workId: string, origin: WorkExportOrigin): { title: string; body: string; link: string | null } {
  const w = getWork(app, workId);
  const where = w.labels[0] ?? "";
  const title = origin === "observe" ? `Orbit 모니터링 에러${where === "" ? "" : ` - ${where}`}` : w.title;
  const body: string[] = [
    "Orbit 이 만든 이슈의 요약이에요. 로그·진단 같은 자세한 내용은 Orbit 에서만 봐요.",
    `종류: ${origin === "observe" ? "모니터링 에러" : "이슈"}(${w.kind}) · 우선순위 ${w.priority}`,
    `만든 곳: ${origin === "observe" ? `Orbit 서버 모니터링${where === "" ? "" : `(${where})`}` : "Orbit 만들기 대화"}`,
    `처음 만든 때: ${w.createdAt}`,
    markerOf(w.id),
  ];
  const link = orbitLinkOf(app, w.id);
  if (link !== null) body.push(LINK_LINE + link);
  return { title, body: body.join("\n"), link };
}

async function sendOne(app: App, r: Row): Promise<{ out: WriteOutcome; values: string[] }> {
  const t = getTracker(app, r.tracker_id);
  // 보내기 직전 스위치를 다시 본다 - 대기 중에 사람이 껐으면 보내지 않는다(Codex r1).
  if (!t.exportNew) return { out: { ok: false, sent: false, message: OFF_REASON }, values: [] }; // GUARD:orb236-switch-recheck
  const auth = await readTrackerAuth(app, t);
  if (!auth.ok) return { out: { ok: false, sent: false, message: auth.message }, values: auth.values };
  const mask = maskOf(app, auth.values);
  const raw = summaryOf(app, r.work_item_id, r.origin);
  // maskOf 는 한 줄로 다듬는다 - 줄마다 가린다.
  const title = mask(raw.title).slice(0, 200);
  const body = raw.body.split("\n").map(mask).join("\n");
  const out = await runForApp(app, (): Promise<WriteOutcome> => {
    // 금고를 읽는 사이 사람이 껐거나 떼었을 수 있다 - 바깥 요청 바로 앞(사이에 기다림 없음)에서 다시 본다(Codex r2).
    let now: ReturnType<typeof getTracker>;
    try { now = getTracker(app, r.tracker_id); } catch { return Promise.resolve({ ok: false, sent: false, message: "보내기 전에 트래커를 떼어 냈어요" }); }
    if (!now.exportNew) return Promise.resolve({ ok: false, sent: false, message: OFF_REASON }); // GUARD:orb236-switch-before-send
    // 인증을 읽는 사이 설정·비밀이 바뀌었으면(평문 http 허용·주소·토큰 등) 옛 설정으로 보내지 않는다 - 대기 줄로 되돌려 새로 읽는다(Codex r3).
    if (now.version !== t.version) return Promise.resolve({ ok: false, sent: false, message: CHANGED }); // GUARD:orb236-settings-before-send
    if (t.kind === "jira") {
      if (t.config.projectKey === undefined || auth.auth === null) return Promise.resolve({ ok: false, sent: false, message: "프로젝트 키로 연결한 Jira 만 이슈를 만들 수 있어요" });
      return createJiraIssue({ baseUrl: t.config.baseUrl as string, auth: auth.auth, projectKey: t.config.projectKey, summary: title, text: body, link: raw.link });
    }
    if (t.kind === "github") return t.auth === "token" ? githubCreate(t.config.repo as string, auth.token as string, title, body) : createIssueGh(app.env, t.config.repo as string, title, body);
    return createGitLabIssue({ baseUrl: t.config.baseUrl as string, projectPath: t.config.projectPath as string, token: auth.token, title, description: body, allowPlainHttp: t.config.allowPlainHttp === true });
  });
  return { out, values: auth.values };
}

/** 바깥 응답의 이슈 주소 - http(s)·비밀이 비치지 않음·그 트래커의 출처일 때만 남긴다(Codex r1: 응답에 토큰을 비춘 주소). 아니면 버린다(키는 남음). */
function issueUrl(app: App, r: Row, url: string | null, values: string[]): string | null {
  const u = safeUrl(url);
  if (u === null) return null;
  try {
    if (maskOf(app, values)(u) !== u) return null; // GUARD:orb236-url-secret
    const t = getTracker(app, r.tracker_id);
    const origin = t.kind === "github" ? GITHUB_WEB_ORIGIN : new URL(t.config.baseUrl as string).origin;
    return new URL(u).origin === origin ? u : null;
  } catch {
    // We can record the successful creation even if we cannot verify its URL.
    return null;
  }
}

function record(app: App, r: Row, out: WriteOutcome, values: string[]): void {
  const at = app.now().toISOString();
  const w = one<{ project_id: string; title: string }>(app.db, "SELECT project_id, title FROM work_items WHERE id = ?", r.work_item_id);
  if (out.ok) {
    run(app.db, "UPDATE tracker_exports SET status = 'created', external_number = ?, external_key = ?, url = ?, reason = NULL, at = ? WHERE work_item_id = ? AND tracker_id = ?", out.number, out.key, issueUrl(app, r, out.url, values), at, r.work_item_id, r.tracker_id);
    audit(app, "tracker", "tracker.export", r.work_item_id, { trackerId: r.tracker_id, key: out.key });
  } else {
    const status: ExportStatus = out.sent ? "unknown" : "failed";
    const reason = maskOf(app, values)(out.message).slice(0, 300) + (out.sent ? " - 만들어졌는지 몰라서 다시 보내지 않았어요. 트래커에서 확인해 주세요." : "");
    run(app.db, "UPDATE tracker_exports SET status = ?, reason = ?, at = ? WHERE work_item_id = ? AND tracker_id = ?", status, reason, at, r.work_item_id, r.tracker_id);
    audit(app, "tracker", "tracker.export.fail", r.work_item_id, { trackerId: r.tracker_id, status });
    notify(app, {
      projectId: w?.project_id ?? null, kind: "tracker.export", severity: "warn",
      title: `${r.display} 에 이슈를 ${out.sent ? "만들었는지 모름" : "못 만듦"}`.slice(0, 200),
      body: `${reason} Orbit 이슈는 그대로 있어요.`.slice(0, 2000),
      ref: `#/work/${r.work_item_id}`, dedupeKey: `tracker-export:${r.work_item_id}:${r.tracker_id}`,
    });
  }
  app.bus.emit("work", { id: r.work_item_id, ...(w === undefined ? {} : { projectId: w.project_id }) });
}

/** 데몬 시작 때: 보내던 도중 멈춘 것은 모름(다시 보내지 않음), 아직 안 보낸 것은 이어서 보낸다. */
export function recoverExports(app: App): void {
  if (!hasTrackers(app)) return;
  ensureTracker(app);
  run(app.db, "UPDATE tracker_exports SET status = 'unknown', reason = '보내는 도중 Orbit 이 멈춰 만들어졌는지 몰라요 - 트래커에서 확인해 주세요', at = ? WHERE status = 'sending'", app.now().toISOString());
  if (one(app.db, "SELECT 1 FROM tracker_exports WHERE status = 'pending'") !== undefined) void kick(app);
}

export function exportsOfWork(app: App, workId: string): WorkExport[] {
  return all<Row>(app.db, "SELECT * FROM tracker_exports WHERE work_item_id = ? ORDER BY at", workId).map((r) => ({
    trackerId: r.tracker_id, kind: r.kind, display: r.display, status: r.status, externalKey: r.external_key, url: r.url, reason: r.reason, at: r.at,
  }));
}
