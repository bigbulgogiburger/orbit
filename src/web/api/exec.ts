// 실행 장소 API(ORB-33) — 목록·만들기·지우기·검진은 이 PC 전체 설정이라 전체 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자(canManageProject)만.
// 장소를 고르는 것은 무인 실행을 여는 일(docker = 격리)이라 "viewer 아님" 만으로 통과시키지 않는다.
import { OrbitError } from "../../core/errors.ts";
import { type ExecLocation, createLocation, deleteLocation, doctorLocation, getLocation, isolatedLocationOf, lastDoctor, lastLocationDoctor, listLocations, projectsUsing, setProjectLocation, switchDockerContext } from "../../exec/index.ts";
import { type Person, canManageProject, listProjects } from "../../org/projects.ts";
import { route } from "../router.ts";

function mustOwner(person: Person, what: string): void {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${what} - 이 PC 전체 설정이라 owner 만 할 수 있어요`);
}

/** 화면에 보일 장소 한 줄 — 어느 프로젝트가 쓰는지와 함께. */
// lastDoctor: 이 데몬에서 누른 마지막 장소 검진(ORB-297 S61 — 새로 고침 뒤에도 그대로, 설정이 바뀌면 null).
const view = (app: Parameters<typeof listLocations>[0], loc: ExecLocation) => ({ ...loc, usedBy: projectsUsing(app, loc).map((p) => ({ id: p.id, name: p.name })), lastDoctor: lastLocationDoctor(app, loc) });

route("GET", "/api/exec-locations", ({ app }) => {
  const locations = listLocations(app).map((l) => view(app, l));
  const projects = listProjects(app).map((p) => {
    const loc = locations.find((l) => l.name === p.execLocation || l.id === p.execLocation);
    return { id: p.id, name: p.name, execLocation: p.execLocation, kind: loc?.kind ?? null, isolated: isolatedLocationOf(app, p.id), known: loc !== undefined };
  });
  return { locations, doctor: lastDoctor(app), projects };
});

route("POST", "/api/exec-locations", ({ app, body, actor, person }) => {
  mustOwner(person, "실행 환경 만들기");
  return view(app, createLocation(app, body, actor)); // 모르는 칸(isolated 등)은 통째로 거절 — 격리는 종류로만 정한다
});

route("DELETE", "/api/exec-locations/:id", ({ app, params, actor, person }) => {
  mustOwner(person, "실행 환경 지우기");
  deleteLocation(app, params.id as string, actor);
  return { ok: true };
});

route("POST", "/api/exec-locations/:id/doctor", async ({ app, params, actor, person }) => {
  mustOwner(person, "실행 환경 헬스 체크");
  getLocation(app, params.id as string);
  return doctorLocation(app, params.id as string, actor);
});

// 검진이 제안한 이 PC 엔진 context 로 바꾸기(ORB-249) — 이 PC 전체 설정이라 owner 만. 서버가 바꾸기 직전 엔진이 이 PC 인지 다시 본다(원격이면 HOLD).
route("POST", "/api/exec-locations/:id/context", async ({ app, params, body, actor, person }) => {
  mustOwner(person, "실행 환경 엔진 바꾸기");
  return view(app, await switchDockerContext(app, params.id as string, body.context, actor));
});

route("POST", "/api/projects/:id/exec-location", ({ app, params, body, actor, person }) => {
  if (!canManageProject(app, person.id, params.id as string)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트를 관리할 권한이 없어요`);
  const r = setProjectLocation(app, params.id as string, body.location, actor);
  return { project: r.project, location: r.location, isolated: isolatedLocationOf(app, r.project.id) };
});
