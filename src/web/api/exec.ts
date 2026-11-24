// 실행 장소 API(ORB-33) — 목록·만들기·지우기·검진은 이 PC 전체 설정이라 전체 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자(canManageProject)만.
// 장소를 고르는 것은 무인 실행을 여는 일(docker = 격리)이라 "viewer 아님" 만으로 통과시키지 않는다.
import { OrbitError, text } from "../../core/errors.ts";
import { type ExecLocation, createLocation, deleteLocation, doctorLocation, getLocation, isolatedLocationOf, lastDoctor, lastLocationDoctor, listLocations, projectsUsing, setProjectLocation, sshCopyPin, switchDockerContext } from "../../exec/index.ts";
import { getSource } from "../../observe/store.ts";
import { type Person, canManageProject, getProject, listProjects } from "../../org/projects.ts";
import { route } from "../router.ts";

function mustOwner(person: Person, what: string): void {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${what} - 이 PC 전체 설정이라 owner 만 할 수 있어요`);
}

/** 화면에 보일 장소 한 줄 — 어느 프로젝트가 쓰는지와 함께. */
// lastDoctor: 이 데몬에서 누른 마지막 장소 검진(ORB-297 S61 — 새로 고침 뒤에도 그대로, 설정이 바뀌면 null).
const view = (app: Parameters<typeof listLocations>[0], loc: ExecLocation) => {
  const pin = loc.kind === "ssh" ? sshCopyPin(app, loc.id) : null;
  return { ...loc, ...(pin ? { hostKey: { fingerprint: pin.fingerprint } } : {}),
    usedBy: projectsUsing(app, loc).map((p) => ({ id: p.id, name: p.name })), lastDoctor: lastLocationDoctor(app, loc) };
};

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
  const config = body.config;
  if (body.kind === "ssh" && config && typeof config === "object" && !Array.isArray(config) && Object.hasOwn(config, "sourceId")) {
    const selection = config as Record<string, unknown>;
    if (Object.keys(selection).some(key => !["sourceId", "projectId", "fingerprint", "remoteRoot"].includes(key))) {
      throw new OrbitError("BAD_INPUT", "서버를 고른 뒤 원격 저장소 경로를 넣어 주세요");
    }
    const project = getProject(app, text(selection.projectId, "프로젝트", { max: 80 }));
    const source = getSource(app, text(selection.sourceId, "모니터링 소스", { max: 80 }));
    if (source.projectId !== project.id) throw new OrbitError("FORBIDDEN", "이 프로젝트에 붙인 서버를 골라 주세요");
    if (project.archived) throw new OrbitError("HOLD", "보관한 프로젝트의 서버를 고를 수 없어요");
    if (source.connection.kind !== "ssh") throw new OrbitError("BAD_INPUT", "SSH 서버를 골라 주세요");
    if (!source.hostKey || source.pendingHost && source.pendingHost.fingerprint !== source.hostKey.fingerprint ||
        selection.fingerprint !== undefined && selection.fingerprint !== source.hostKey.fingerprint) {
      throw new OrbitError("HOLD", "모니터링에서 서버를 확인하고 다시 골라 주세요");
    }
    const target = source.connection.target;
    if (!("alias" in target) && target.auth.kind === "password") {
      throw new OrbitError("HOLD", "실행 환경에는 이 PC 의 SSH 키가 필요해요. SSH 키로 접속할 수 있는 서버를 골라 주세요");
    }
    const address = "alias" in target ? { host: target.alias } : { host: target.host, user: target.user, port: target.port };
    const identityFile = "auth" in target && target.auth.kind === "key-file" ? target.auth.path : undefined;
    return view(app, createLocation(app, { ...body, config: { ...address, remoteRoot: selection.remoteRoot } }, actor,
      { ...source.hostKey, ...(identityFile === undefined ? {} : { identityFile }) }));
  }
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
