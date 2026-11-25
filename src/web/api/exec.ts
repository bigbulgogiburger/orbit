// 실행 장소 API(ORB-33) - 목록·만들기·지우기·검진은 이 PC 전체 설정이라 전체 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자(canManageProject)만.
// 장소를 고르는 것은 무인 실행을 여는 일(docker = 격리)이라 "viewer 아님" 만으로 통과시키지 않는다.
import { createHash } from "node:crypto";
import { OrbitError, text } from "../../core/errors.ts";
import { type ExecLocation, createLocation, deleteLocation, doctorLocation, getLocation, isolatedLocationOf, lastDoctor, lastLocationDoctor, listLocations, projectsUsing, setProjectLocation, sshCopyPin, switchDockerContext } from "../../exec/index.ts";
import { DOCTOR_TIMEOUT_SEC, rememberLocationDoctor, SSH_NOT_ISOLATED } from "../../exec/doctor.ts";
import { parseSshConfig, type SshConfig, type SshCopyPin } from "../../exec/store.ts";
import { previewSshLocation } from "../../exec/ssh-preview.ts";
import { getSource, owner } from "../../observe/store.ts";
import { normalizeFingerprint, scanSshHostKey, sshAliasAddress } from "../../observe/transport.ts";
import { type Person, type Project, canManageProject, getProject, listProjects } from "../../org/projects.ts";
import { tryGitAsync } from "../../runner/git.ts";
import { type Ctx, route } from "../router.ts";

function mustOwner(person: Person, what: string): void {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${what} - 이 PC 전체 설정이라 owner 만 할 수 있어요`);
}

/** 화면에 보일 장소 한 줄 - 어느 프로젝트가 쓰는지와 함께. */
// lastDoctor: 이 데몬에서 누른 마지막 장소 검진(ORB-297 S61 - 새로 고침 뒤에도 그대로, 설정이 바뀌면 null).
const view = (app: Parameters<typeof listLocations>[0], loc: ExecLocation) => {
  let hostKey: { fingerprint: string } | undefined;
  let hostKeyUnreadable = false;
  if (loc.kind === "ssh") {
    try {
      const pin = sshCopyPin(app, loc.id);
      if (pin) hostKey = { fingerprint: pin.fingerprint };
    } catch (error) {
      if (!(error instanceof OrbitError && error.code === "HOLD")) throw error;
      hostKeyUnreadable = true;
    }
  }
  return { ...loc, ...(hostKey ? { hostKey } : {}), ...(hostKeyUnreadable ? { hostKeyUnreadable: true } : {}),
    usedBy: projectsUsing(app, loc).map((p) => ({ id: p.id, name: p.name })), lastDoctor: hostKeyUnreadable ? null : lastLocationDoctor(app, loc) };
};

route("GET", "/api/exec-locations", ({ app }) => {
  const locations = listLocations(app).map((l) => view(app, l));
  const projects = listProjects(app).map((p) => {
    const loc = locations.find((l) => l.name === p.execLocation || l.id === p.execLocation);
    return { id: p.id, name: p.name, execLocation: p.execLocation, kind: loc?.kind ?? null, isolated: isolatedLocationOf(app, p.id), known: loc !== undefined };
  });
  return { locations, doctor: lastDoctor(app), projects };
});

function savedServer(app: Ctx["app"], selection: Record<string, unknown>) {
  if (Object.keys(selection).some(key => !["sourceId", "projectId", "fingerprint", "remoteRoot"].includes(key))) {
    throw new OrbitError("BAD_INPUT", "서버를 고른 뒤 원격 저장소 경로를 넣어 주세요");
  }
  const project = getProject(app, text(selection.projectId, "프로젝트", { max: 80 }));
  const source = getSource(app, text(selection.sourceId, "모니터링 소스", { max: 80 }));
  if (source.projectId !== project.id) throw new OrbitError("FORBIDDEN", "이 프로젝트에 붙인 서버를 골라 주세요");
  if (project.archived) throw new OrbitError("HOLD", "보관한 프로젝트의 서버를 고를 수 없어요");
  if (source.connection.kind !== "ssh") throw new OrbitError("BAD_INPUT", "SSH 서버를 골라 주세요");
  if (source.setupPending || !source.hostKey || source.problemNext === "host-changed" ||
    source.pendingHost && source.pendingHost.fingerprint !== source.hostKey.fingerprint ||
    selection.fingerprint !== undefined && selection.fingerprint !== source.hostKey.fingerprint) {
    throw new OrbitError("HOLD", "모니터링에서 서버를 확인하고 다시 골라 주세요");
  }
  const target = source.connection.target;
  if (!("alias" in target) && target.auth.kind === "password") {
    throw new OrbitError("HOLD", "실행 환경에는 이 PC 의 SSH 키가 필요해요. SSH 키로 접속할 수 있는 서버를 골라 주세요");
  }
  const address = "alias" in target ? { host: target.alias } : { host: target.host, user: target.user, port: target.port };
  const identityFile = "auth" in target && target.auth.kind === "key-file" ? target.auth.path : undefined;
  return { project, config: { ...address, remoteRoot: selection.remoteRoot },
    pin: { ...source.hostKey, ...(identityFile === undefined ? {} : { identityFile }) } };
}

async function scanExecHost(app: Ctx["app"], config: SshConfig) {
  const address = config.user !== null ? { host: config.host, port: config.port ?? 22 } :
    await sshAliasAddress(app, config.host, undefined, 5);
  return scanSshHostKey(app, { host: address.host, port: config.port ?? address.port });
}

async function checkedExecHost(app: Ctx["app"], config: SshConfig, value: unknown) {
  const expected = normalizeFingerprint(value);
  const pin = await scanExecHost(app, config);
  if (pin.fingerprint !== expected) throw new OrbitError("HOLD", "서버가 보낸 값이 확인한 값과 달라요. 서버를 다시 확인해 주세요", { reason: "fingerprint-mismatch" });
  return pin;
}

// One recent server-side result per owner, scoped to the exact tested settings and pin.
// passed: 모두 통과한 시험(MD8 11) - 그때 원격에서 찾은 이 PC 의 HEAD 와 저장소 경로. 저장할 때 같은 commit 이면 목록 상태로 잇는다.
type CommitPreview = { binding: string; missingAt: number | null; passed?: { at: number; head: string; path: string } };
const PREVIEW_KEEP_MS = 10 * 60_000;
// 기한은 App 의 시계로 잰다(시험이 시간을 넣을 수 있게). 벽시계라 거꾸로 가면(음수) 지난 것으로 본다.
const fresh = (app: Ctx["app"], at: number) => { const age = app.now().getTime() - at; return age >= 0 && age < PREVIEW_KEEP_MS; };
const commitPreviews = new WeakMap<Ctx["app"], Map<string, CommitPreview>>();
const previewBinding = (config: SshConfig, pin: SshCopyPin, projectId: string | null) =>
  createHash("sha256").update(JSON.stringify([config, pin.key, pin.fingerprint, pin.identityFile, projectId])).digest("hex");

async function testExecSsh(app: Ctx["app"], personId: string, config: SshConfig, pin: SshCopyPin, project: Project | null) {
  const previews = commitPreviews.get(app) ?? new Map<string, CommitPreview>();
  commitPreviews.set(app, previews);
  const evidence: CommitPreview = { binding: previewBinding(config, pin, project?.id ?? null), missingAt: null };
  previews.set(personId, evidence);
  try {
    const path = project?.repos.length === 1 ? project.repos[0]?.path : undefined;
    let head = "";
    const result = await previewSshLocation(app, config, pin, path, (seen) => { head = seen; });
    if (result.connected && result.git && result.hasCommit === false) evidence.missingAt = app.now().getTime();
    else if (result.connected && result.git && result.hasCommit === true && path && head) evidence.passed = { at: app.now().getTime(), head, path };
    return result;
  } finally {
    if (evidence.missingAt === null && !evidence.passed && previews.get(personId) === evidence) previews.delete(personId);
  }
}

async function savedExecSsh(app: Ctx["app"], personId: string, loc: ExecLocation, config: SshConfig, pin: SshCopyPin, projectId: string | null) {
  const previews = commitPreviews.get(app);
  const evidence = previews?.get(personId);
  const same = evidence?.binding === previewBinding(config, pin, projectId);
  if (same && evidence?.passed) {
    // 방금 통과한 시험(같은 서버 · 같은 경로 · 같은 commit)을 목록 상태로 잇는다. 근거는 서버의 기록뿐 - 화면이 보낸 값은 보지 않는다.
    previews?.delete(personId);
    const { at, head, path } = evidence.passed;
    try {
      const repos = projectId === null ? [] : getProject(app, projectId).repos;
      const local = fresh(app, at) && repos.length === 1 && repos[0]?.path === path
        ? await tryGitAsync(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { timeoutSec: DOCTOR_TIMEOUT_SEC }) : null;
      if (local?.status === 0 && local.stdout.trim() === head) rememberLocationDoctor(app, loc, {
        location: loc.name, kind: loc.kind, ok: true, reason: null, tool: null, warnings: [SSH_NOT_ISOLATED], suggestContext: null,
        detail: null, at: app.now().toISOString(),
      });
    } catch { /* 다시 보지 못하면 잇지 않는다 - 목록은 '확인 전'(저장은 이미 끝났다) */ }
  }
  if (same && evidence?.missingAt != null) {
    previews?.delete(personId);
    if (fresh(app, evidence.missingAt)) rememberLocationDoctor(app, loc, {
      location: loc.name, kind: loc.kind, ok: true, reason: null, tool: null, warnings: [], suggestContext: null,
      detail: null, at: app.now().toISOString(), commitMissing: true,
    });
  }
  return view(app, loc);
}

route("POST", "/api/exec-locations/ssh-host", async ({ app, person, body }) => {
  mustOwner(person, "실행 환경 서버 확인");
  const { fingerprint } = await scanExecHost(app, parseSshConfig(body));
  owner(app, person.id);
  return { algorithm: "ED25519", fingerprint };
});

route("POST", "/api/exec-locations/ssh-preview", async ({ app, person, body }) => {
  mustOwner(person, "실행 환경 시험");
  if (Object.hasOwn(body, "sourceId")) {
    const { project, config, pin } = savedServer(app, body);
    return testExecSsh(app, person.id, parseSshConfig(config), pin, project);
  }
  const { fingerprint, projectId, ...fields } = body;
  const config = parseSshConfig(fields);
  const project = projectId === undefined ? null : getProject(app, text(projectId, "프로젝트", { max: 80 }));
  if (project?.archived) throw new OrbitError("HOLD", "보관한 프로젝트의 서버는 시험할 수 없어요");
  const pin = await checkedExecHost(app, config, fingerprint);
  owner(app, person.id);
  return testExecSsh(app, person.id, config, pin, project);
});

route("POST", "/api/exec-locations", async ({ app, body, actor, person }) => {
  mustOwner(person, "실행 환경 만들기");
  if (body.kind === "ssh" && body.config && typeof body.config === "object" && !Array.isArray(body.config)) {
    const selection = body.config as Record<string, unknown>;
    if (Object.hasOwn(selection, "sourceId")) {
      const { config, pin, project } = savedServer(app, selection);
      const parsed = parseSshConfig(config);
      return await savedExecSsh(app, person.id, createLocation(app, { ...body, config }, actor, pin), parsed, pin, project.id);
    }
    if (Object.hasOwn(selection, "fingerprint")) {
      const { fingerprint, ...fields } = selection;
      const config = parseSshConfig(fields);
      const pin = await checkedExecHost(app, config, fingerprint);
      owner(app, person.id);
      const { previewProjectId, ...location } = body;
      const projectId = previewProjectId === undefined ? null : text(previewProjectId, "프로젝트", { max: 80 });
      return await savedExecSsh(app, person.id, createLocation(app, { ...location, config }, actor, pin), config, pin, projectId);
    }
  }
  return view(app, createLocation(app, body, actor)); // 모르는 칸(isolated 등)은 통째로 거절 - 격리는 종류로만 정한다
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

// 검진이 제안한 이 PC 엔진 context 로 바꾸기(ORB-249) - 이 PC 전체 설정이라 owner 만. 서버가 바꾸기 직전 엔진이 이 PC 인지 다시 본다(원격이면 HOLD).
route("POST", "/api/exec-locations/:id/context", async ({ app, params, body, actor, person }) => {
  mustOwner(person, "실행 환경 엔진 바꾸기");
  return view(app, await switchDockerContext(app, params.id as string, body.context, actor));
});

route("POST", "/api/projects/:id/exec-location", ({ app, params, body, actor, person }) => {
  if (!canManageProject(app, person.id, params.id as string)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트를 관리할 권한이 없어요`);
  const r = setProjectLocation(app, params.id as string, body.location, actor);
  return { project: r.project, location: r.location, isolated: isolatedLocationOf(app, r.project.id) };
});
