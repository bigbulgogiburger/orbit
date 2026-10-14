// 트래커 API — 외부 트래커(GitHub Issues·GitLab) 붙이기·떼기·지금 가져오기·일감의 트래커 정보·외부 이슈 댓글.
// 권한: 붙이기·고치기·떼기는 프로젝트 설정이라 canManageProject, 지금 가져오기·댓글은 그 프로젝트 일이라 canApprove. 읽기는 로그인한 사람.
// 토큰 환경변수 이름(GitLab)을 정하거나 바꾸는 것은 전체 owner 만 — 그 값은 데몬 환경의 비밀이라 이 PC 전체 설정이다. 프로젝트 owner 가 아무 ORBIT_* 이름을
// 자기가 고른 GitLab 주소에 묶으면 다른 프로젝트·창구의 비밀이 그 서버로 간다(4단 리뷰 r1).
import { OrbitError, idOf, intIn } from "../../core/errors.ts";
import { type Person, canApprove, canManageProject, getProject } from "../../org/projects.ts";
import { getWork } from "../../org/work.ts";
import { addTracker, commentOnWork, getTracker, listTrackers, removeTracker, syncTracker, trackerInfoOfWork, updateTracker } from "../../tracker/tracker.ts";
import { type Ctx, route } from "../router.ts";

type App = Ctx["app"];

function mustManage(app: App, person: Person, projectId: string): void {
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 은 이 프로젝트의 트래커 설정 권한이 없다(프로젝트 owner 만)`);
}

function mustOwnerForToken(person: Person, tokenEnv: unknown): void {
  if (tokenEnv === undefined || tokenEnv === null || tokenEnv === "") return;
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${person.name} 은 토큰 환경변수를 정할 수 없다 — 데몬 환경의 비밀이라 전체 owner 만`);
}

function mustApprove(app: App, person: Person, projectId: string): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 은 이 프로젝트의 결정 권한이 없다`);
}

route("GET", "/api/trackers", ({ app, query }) => {
  const projectId = query.get("projectId");
  return { trackers: listTrackers(app, projectId === null || projectId === "" ? {} : { projectId: idOf(projectId, "프로젝트") }) };
});

route("POST", "/api/trackers", ({ app, body, person, actor }) => {
  const projectId = getProject(app, idOf(body.projectId, "프로젝트")).id;
  mustManage(app, person, projectId);
  mustOwnerForToken(person, body.tokenEnv);
  return addTracker(app, { projectId, kind: body.kind, repo: body.repo, baseUrl: body.baseUrl, projectPath: body.projectPath, tokenEnv: body.tokenEnv, intervalMin: body.intervalMin }, actor);
});

route("GET", "/api/trackers/:id", ({ app, params }) => getTracker(app, idOf(params.id, "트래커")));

route("PATCH", "/api/trackers/:id", ({ app, params, body, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustManage(app, person, t.projectId);
  if (body.tokenEnv !== t.tokenEnv) mustOwnerForToken(person, body.tokenEnv); // 지우기(빈 값)는 비밀을 덜 쓰는 쪽이라 프로젝트 owner 도 한다
  return updateTracker(app, t.id, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor);
});

route("DELETE", "/api/trackers/:id", ({ app, params, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustManage(app, person, t.projectId);
  removeTracker(app, t.id, actor);
  return { ok: true };
});

route("POST", "/api/trackers/:id/sync", async ({ app, params, person, actor }) => {
  const t = getTracker(app, idOf(params.id, "트래커"));
  mustApprove(app, person, t.projectId);
  return syncTracker(app, t.id, actor);
});

route("GET", "/api/work/:id/tracker", ({ app, params }) => trackerInfoOfWork(app, idOf(params.id, "일감")));

route("POST", "/api/work/:id/tracker/comment", async ({ app, params, body, person, actor }) => {
  const w = getWork(app, idOf(params.id, "일감"));
  mustApprove(app, person, w.projectId);
  return commentOnWork(app, w.id, body.body, actor);
});
