// 트래커 API — 외부 트래커(GitHub Issues·GitLab·Jira Cloud) 붙이기·떼기·지금 가져오기·일감의 트래커 정보. Jira 는 댓글 금지.
// 권한: 붙이기·고치기·떼기는 프로젝트 설정이라 canManageProject, 지금 가져오기·기능 확인·댓글은 그 프로젝트 일이라 canApprove. 읽기는 로그인한 사람.
// 토큰 환경변수 이름(GitLab·Jira)·이메일 환경변수 이름(Jira)을 정하거나 바꾸는 것은 전체 owner 만 — 데몬 환경의 비밀이라 이 PC 전체 설정이다.
// 프로젝트 owner 가 아무 ORBIT_* 이름을 자기가 고른 주소에 묶으면 다른 프로젝트·창구의 비밀이 그 서버로 간다(4단 리뷰 r1).
// 평문 http 허용(allowPlainHttp)은 프로젝트 설정이라 canManageProject 로 켜되, 토큰이 걸린 트래커면 그 토큰(데몬 환경의 비밀)이 암호화 없이
// 나가게 되니 전체 owner 만 켠다(6단 #41). 끄는 것은 프로젝트 owner 도 한다.
// 바깥 변경(PR·MR, ORB-5) 받기·다시 읽기·지우기는 그 프로젝트 일이라 canApprove — 권한 없는 사람이 바깥 코드를 이 PC 로 들이지 못하게. 읽기는 로그인한 사람.
import { OrbitError, idOf, intIn } from "../../core/errors.ts";
import { type Person, canApprove, canManageProject, getProject } from "../../org/projects.ts";
import { getWork } from "../../org/work.ts";
import { getHostChange, importHostChange, listHostChanges, refreshHostChange, removeHostChange } from "../../tracker/hostchange.ts";
import { addTracker, commentOnWork, getTracker, listTrackers, probeGithubTracker, probeJiraTracker, probeTracker, removeTracker, syncTracker, trackerInfoOfWork, updateTracker } from "../../tracker/tracker.ts";
import { clearTrackerSecret, setTrackerSecret, trackerSecretPresence } from "../../tracker/secrets.ts";
import { repoOf, safeRev } from "../gitcards.ts";
import { hostGaps, provenanceOf } from "../provenance.ts";
import { type Ctx, route } from "../router.ts";

type App = Ctx["app"];

function mustManage(app: App, person: Person, projectId: string): void {
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 트래커 설정 권한이 없어요(프로젝트 owner 만 할 수 있어요)`);
}

function mustOwnerForToken(person: Person, tokenEnv: unknown): void {
  if (tokenEnv === undefined || tokenEnv === null || tokenEnv === "") return;
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${person.name} 님은 토큰 환경변수를 정할 수 없어요 - 데몬 환경의 비밀이라 전체 owner 만 할 수 있어요`);
}

/** 토큰이 걸린(또는 걸릴) 트래커의 평문 http 를 켜는 것은 전체 owner 만. */
function mustOwnerForPlainToken(person: Person, turningOn: boolean, tokenEnv: unknown): void {
  if (!turningOn || tokenEnv === undefined || tokenEnv === null || tokenEnv === "") return;
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${person.name} 님은 토큰이 걸린 트래커의 평문 http 를 켤 수 없어요 - 그 토큰이 암호화 없이 나가니 전체 owner 만 할 수 있어요`);
}

function mustApprove(app: App, person: Person, projectId: string): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
}

route("GET", "/api/trackers", async ({ app, query }) => {
  const projectId = query.get("projectId");
  const trackers = [];
  for (const t of listTrackers(app, projectId === null || projectId === "" ? {} : { projectId: idOf(projectId, "프로젝트") })) trackers.push(await trackerSecretPresence(app, t));
  return { trackers };
});

route("POST", "/api/trackers", ({ app, body, person, actor }) => {
  if (Object.keys(body).some((k) => !["projectId", "kind", "auth", "repo", "baseUrl", "projectPath", "projectKey", "jql", "emailEnv", "tokenEnv", "intervalMin", "allowPlainHttp"].includes(k))) throw new OrbitError("BAD_INPUT", "트래커 설정에는 비밀 값을 넣지 않아요 - 비밀 저장 API 를 사용하세요");
  const projectId = getProject(app, idOf(body.projectId, "프로젝트")).id;
  mustManage(app, person, projectId);
  mustOwnerForToken(person, body.tokenEnv);
  mustOwnerForToken(person, body.emailEnv);
  if (body.auth === "token") mustOwnerForToken(person, "vault");
  mustOwnerForPlainToken(person, body.allowPlainHttp === true, body.tokenEnv);
  return addTracker(
    app,
    { projectId, kind: body.kind, auth: body.auth, repo: body.repo, baseUrl: body.baseUrl, projectPath: body.projectPath, projectKey: body.projectKey, jql: body.jql, emailEnv: body.emailEnv, tokenEnv: body.tokenEnv, intervalMin: body.intervalMin, allowPlainHttp: body.allowPlainHttp },
    actor,
  );
});

route("GET", "/api/trackers/:id", ({ app, params }) => trackerSecretPresence(app, getTracker(app, idOf(params.id, "트래커"))));

route("GET", "/api/vault/status", ({ app }) => app.vault.status());
route("PUT", "/api/trackers/:id/secret", async ({ app, params, body, person, actor }) => {
  mustOwnerForToken(person, "vault");
  if (Buffer.byteLength(JSON.stringify(body)) > 24 * 1024 || Object.keys(body).some((k) => !["field", "value"].includes(k))) throw new OrbitError("BAD_INPUT", "비밀 요청은 field·value 만, 24KB 이하여야 해요");
  return setTrackerSecret(app, idOf(params.id, "트래커"), body.field, body.value, actor);
});
route("DELETE", "/api/trackers/:id/secret", ({ app, params, query, person, actor }) => {
  mustOwnerForToken(person, "vault");
  return clearTrackerSecret(app, idOf(params.id, "트래커"), query.get("field"), actor);
});

route("PATCH", "/api/trackers/:id", ({ app, params, body, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustManage(app, person, t.projectId);
  if (body.tokenEnv !== t.tokenEnv) mustOwnerForToken(person, body.tokenEnv); // 지우기(빈 값)는 비밀을 덜 쓰는 쪽이라 프로젝트 owner 도 한다
  if (body.emailEnv !== t.emailEnv) mustOwnerForToken(person, body.emailEnv);
  // 새 일감을 바깥 트래커에도 만들기(ORB-236) — 바깥으로 글이 나가는 길이라 켜고 끄기는 전체 owner 만.
  if (body.exportNew !== undefined && body.exportNew !== t.exportNew && person.role !== "owner") throw new OrbitError("FORBIDDEN", "새 이슈를 트래커에도 만들기는 전체 owner 만 켜고 끌 수 있어요");
  // 평문 http 를 새로 켜는데 토큰이 걸려 있으면(지금 것이든 이번에 바꾸는 것이든) 전체 owner 만.
  mustOwnerForPlainToken(person, body.allowPlainHttp === true && t.config.allowPlainHttp !== true, body.tokenEnv !== undefined ? body.tokenEnv : t.tokenEnv);
  mustOwnerForPlainToken(person, body.allowPlainHttp === true && t.config.allowPlainHttp !== true, t.auth === "token" ? "vault" : null);
  return updateTracker(app, t.id, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor);
});

route("DELETE", "/api/trackers/:id", ({ app, params, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustManage(app, person, t.projectId);
  return removeTracker(app, t.id, actor);
});

route("POST", "/api/trackers/:id/sync", async ({ app, params, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustApprove(app, person, t.projectId);
  return syncTracker(app, t.id, actor);
});

// GitLab 기능 확인(ORB-16) — 가져오기와 같은 권한(그 프로젝트 결정 권한). 읽기 요청만 보내지만 그 GitLab 에 토큰으로 묻는 일이라 아무나 누르지 못한다.
route("POST", "/api/trackers/:id/probe", async ({ app, params, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustApprove(app, person, t.projectId);
  return t.kind === "jira" ? probeJiraTracker(app, t.id, actor) : t.kind === "github" ? probeGithubTracker(app, t.id, actor) : probeTracker(app, t.id, actor);
});

// ── 바깥 변경(PR·MR, ORB-5) ── 받기·다시 읽기는 호스트에 읽기만 묻고, 알림·검사·리뷰·카드를 하나도 시작하지 않는다.
route("GET", "/api/trackers/:id/changes", ({ app, params }) => ({ changes: listHostChanges(app, { trackerId: getTracker(app, idOf(params.id, "트래커")).id }) }));

route("POST", "/api/trackers/:id/changes", async ({ app, params, body, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustApprove(app, person, t.projectId);
  return importHostChange(app, t.id, body.ref, actor);
});

route("GET", "/api/host-changes", ({ app, query }) => {
  const projectId = query.get("projectId");
  return { changes: listHostChanges(app, projectId === null || projectId === "" ? {} : { projectId: idOf(projectId, "프로젝트") }) };
});

route("GET", "/api/host-changes/:id", ({ app, params }) => {
  const hc = getHostChange(app, idOf(params.id, "바깥 변경"));
  return { change: hc, gaps: hostGaps(hc) };
});

route("POST", "/api/host-changes/:id/refresh", async ({ app, params, person, actor }) => {
  const hc = getHostChange(app, idOf(params.id, "바깥 변경"));
  mustApprove(app, person, hc.projectId);
  return refreshHostChange(app, hc.id, actor);
});

route("DELETE", "/api/host-changes/:id", ({ app, params, person, actor }) => {
  const hc = getHostChange(app, idOf(params.id, "바깥 변경"));
  mustApprove(app, person, hc.projectId);
  removeHostChange(app, hc.id, actor);
  return { ok: true };
});

// 범위 하나의 출처별 근거(읽기만 — 효력 없음).
route("GET", "/api/projects/:id/repos/:root/provenance", ({ app, params, query }) =>
  provenanceOf(app, repoOf(app, params.id as string, params.root as string).path, params.root as string, safeRev(query.get("head")), safeRev(query.get("base"))),
);

route("GET", "/api/work/:id/tracker", ({ app, params }) => trackerInfoOfWork(app, idOf(params.id, "이슈")));

route("POST", "/api/work/:id/tracker/comment", async ({ app, params, body, person, actor }) => {
  const w = getWork(app, idOf(params.id, "이슈"));
  mustApprove(app, person, w.projectId);
  return commentOnWork(app, w.id, body.body, actor);
});
