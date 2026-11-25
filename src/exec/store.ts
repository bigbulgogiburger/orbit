// 실행 장소(ORB-33) - 두뇌·검사를 어디서 돌릴지. local(이 PC, 늘 있음·격리 아님) · docker(컨테이너, 검사는 늘 --network none - 격리) · ssh(원격 - 두뇌만 원격, 검사는 이 PC 라 격리 아님).
// 어느 두뇌가 그 장소에서 도는지는 두뇌 프로필의 location 이 정한다(하트비트 무인 위임 검사·착수 카드 지문도 그 칸을 본다). 프로젝트의 장소는 검사 자리를 정한다.
// 격리(isolated)는 사람이 고르는 칸이 아니라 종류로 정한다 - 하트비트가 이 칸을 읽어 사람 없는 자동 실행을 연다(거짓 1 은 fail-open).
// 그래서 DB 도 CHECK 로 "docker ⇔ isolated = 1" 을 한 번 더 막는다. 표에는 local 줄이 없다(가상).
import { createHash } from "node:crypto";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, intIn, isId, oneOfValue, text } from "../core/errors.ts";
import { type Project, getProject, listProjects, updateProject } from "../org/projects.ts";

export const EXEC_KINDS = ["local", "ssh", "docker"] as const;
export type ExecKind = (typeof EXEC_KINDS)[number];

/**
 * docker 설정. network 는 검사(check)용으로 none 고정이다. brainNetwork(#41)는 두뇌 실행에만 쓴다(기본 none) - bridge 면 두뇌 컨테이너가 바깥(모델 API)에 닿고,
 * 두뇌에게 허락한 모델 키 이름(envAllow)만 컨테이너 안으로 간다. 격리 판정은 파일 격리 기준이라 bridge 여도 그대로(1)지만 목록·검진·감사에 "두뇌가 네트워크에 나감" 이 보인다.
 * context(#41)는 docker CLI 의 context 이름 - 없으면 `default`(이 PC 의 기본 엔진)를 못 박아 부른다. 원격 엔진 context 는 이 PC 작업공간을 붙일 수 없어 실행 때 HOLD.
 */
export type DockerConfig = { image: string; network: "none"; brainNetwork: "none" | "bridge"; context: string | null };
export type SshConfig = { host: string; user: string | null; port: number | null; remoteRoot: string };
export type SshCopyPin = { key: string; fingerprint: string; identityFile?: string };

export type ExecLocation =
  | { id: "local"; kind: "local"; name: "local"; config: Record<string, never>; isolated: false; createdAt: null; builtin: true }
  | { id: string; kind: "docker"; name: string; config: DockerConfig; isolated: true; createdAt: string; builtin: false }
  | { id: string; kind: "ssh"; name: string; config: SshConfig; isolated: false; createdAt: string; builtin: false };

export const LOCAL: ExecLocation = { id: "local", kind: "local", name: "local", config: {}, isolated: false, createdAt: null, builtin: true };

export function ensureExec(app: App): void {
  migrate(app.db, "exec", [
    `CREATE TABLE exec_locations (
       id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('local','ssh','docker')),
       name TEXT NOT NULL UNIQUE, config TEXT NOT NULL,
       isolated INTEGER NOT NULL CHECK (isolated IN (0,1)),
       created_at TEXT NOT NULL,
       CHECK ((kind = 'docker') = (isolated = 1)));
     CREATE TABLE exec_doctor (tool TEXT PRIMARY KEY, ok INTEGER NOT NULL, version TEXT, reason TEXT, at TEXT NOT NULL);`,
    "ALTER TABLE exec_locations ADD COLUMN ssh_pin TEXT",
  ]);
}

// ── 입력 검사 - 모두 나중에 명령줄 인자가 되므로 셸 메타문자·앞머리 `-`(옵션 끼워 넣기)를 막는다 ──
const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const REMOTE_ROOT = /^\/[A-Za-z0-9_./-]{1,250}$/;
/** docker context 이름 - docker 규칙(영문·숫자로 시작, 영문·숫자·_ . + -)과 같고 `-` 로 시작 못 함(옵션 끼워 넣기). */
const CONTEXT = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,62}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function onlyKeys(v: Record<string, unknown>, keys: readonly string[], what: string): void {
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new OrbitError("BAD_INPUT", `${what} 의 모르는 칸: ${k}`);
}

export function parseName(v: unknown): string {
  const name = text(v, "실행 환경 이름", { max: 40 });
  if (!NAME.test(name)) throw new OrbitError("BAD_INPUT", "실행 환경 이름은 영어 소문자로 시작해야 해요. 2~40자로, 소문자와 숫자, - 만 쓸 수 있어요");
  if (name === "local") throw new OrbitError("BAD_INPUT", "local 은 늘 있는 이름이에요");
  if (isId(name)) throw new OrbitError("BAD_INPUT", "실행 환경 이름이 id 모양이면 헷갈려요 - 다른 이름을 쓰세요");
  return name;
}

export function parseDockerConfig(v: unknown): DockerConfig {
  if (!isObj(v)) throw new OrbitError("BAD_INPUT", "docker 설정은 객체여야 해요");
  onlyKeys(v, ["image", "network", "brainNetwork", "context"], "docker 설정");
  const image = text(v.image, "이미지", { max: 200 });
  if (!IMAGE.test(image) || image.includes("..")) throw new OrbitError("BAD_INPUT", "이미지 이름이 안전하지 않아요. 예: node:22-bookworm");
  if (v.network !== undefined && v.network !== "none") throw new OrbitError("BAD_INPUT", "docker 검사 네트워크는 none 으로 고정이에요. 컨테이너 안 검사가 밖으로 나가지 않게 해요. 모델만 밖으로 나가게 하려면 brainNetwork 를 bridge 로 적어 주세요");
  const bn = v.brainNetwork === undefined || v.brainNetwork === null || v.brainNetwork === "" ? "none" : v.brainNetwork;
  if (bn !== "none" && bn !== "bridge") throw new OrbitError("BAD_INPUT", "모델 네트워크는 none(기본) 또는 bridge 만");
  const ctxIn = v.context === undefined || v.context === null || v.context === "" ? null : text(v.context, "docker context", { max: 63 });
  if (ctxIn !== null && !CONTEXT.test(ctxIn)) throw new OrbitError("BAD_INPUT", "docker context 이름이 안전하지 않아요. 영문이나 숫자로 시작하고, 영문과 숫자, _ . + - 만 쓸 수 있어요");
  return { image, network: "none", brainNetwork: bn, context: ctxIn === "default" ? null : ctxIn };
}

export function parseSshConfig(v: unknown): SshConfig {
  if (!isObj(v)) throw new OrbitError("BAD_INPUT", "ssh 설정은 객체여야 해요");
  onlyKeys(v, ["host", "user", "port", "remoteRoot"], "ssh 설정");
  const host = text(v.host, "호스트", { max: 253 });
  if (!HOST.test(host) || host.includes("..")) throw new OrbitError("BAD_INPUT", "호스트 이름이 안전하지 않아요. 영문과 숫자, 점, - 만 쓸 수 있고 - 로 시작하면 안 돼요");
  const user = v.user === undefined || v.user === null || v.user === "" ? null : text(v.user, "사용자", { max: 32 });
  if (user !== null && !USER.test(user)) throw new OrbitError("BAD_INPUT", "사용자 이름이 안전하지 않아요");
  const port = v.port === undefined || v.port === null || v.port === "" ? null : intIn(v.port, "포트", 1, 65535);
  const rootIn = text(v.remoteRoot, "원격 저장소 경로", { max: 251 }).replace(/\/+$/, "");
  if (!REMOTE_ROOT.test(rootIn) || rootIn.split("/").some((s) => s === ".." || s === ".")) throw new OrbitError("BAD_INPUT", "원격 저장소 경로는 / 로 시작하는 절대 경로여야 해요. 영문과 숫자, _ . / - 만 쓸 수 있고 .. 은 안 돼요");
  return { host, user, port, remoteRoot: rootIn };
}

const toLocation = (r: Record<string, unknown>): ExecLocation | null => {
  const kind = String(r.kind);
  const base = { id: String(r.id), name: String(r.name), createdAt: String(r.created_at), builtin: false as const };
  // 줄의 격리 칸과 종류가 어긋나면(손으로 고친 DB) 쓰지 않는다 - 격리로 읽지도, 실행하지도 않는다.
  try {
    if (kind === "docker" && Number(r.isolated) === 1) return { ...base, kind, isolated: true, config: parseDockerConfig(jsonCol(r.config, null)) };
    if (kind === "ssh" && Number(r.isolated) === 0) return { ...base, kind, isolated: false, config: parseSshConfig(jsonCol(r.config, null)) };
  } catch {
    return null;
  }
  return null;
};

export function listLocations(app: App): ExecLocation[] {
  ensureExec(app);
  const rows = all<Record<string, unknown>>(app.db, "SELECT * FROM exec_locations ORDER BY name");
  return [LOCAL, ...rows.map(toLocation).filter((x): x is ExecLocation => x !== null)];
}

/** id 또는 이름으로 찾는다(local 은 가상). 못 찾거나 여러 줄에 걸리거나 줄이 깨졌으면 null - 모르는 장소다. */
export function findLocation(app: App, key: string): ExecLocation | null {
  if (key === "local") return LOCAL;
  ensureExec(app);
  const rows = all<Record<string, unknown>>(app.db, "SELECT * FROM exec_locations WHERE id = ? OR name = ? LIMIT 2", key, key);
  if (rows.length !== 1) return null;
  return toLocation(rows[0] as Record<string, unknown>);
}

export function getLocation(app: App, key: string): ExecLocation {
  const loc = findLocation(app, key);
  if (loc === null) throw new OrbitError("NOT_FOUND", `실행 환경이 없어요: ${key}`);
  return loc;
}

/** 그 장소(id·이름 둘 다)를 고른 프로젝트 - 보관한 프로젝트 포함. */
export function projectsUsing(app: App, loc: ExecLocation): Project[] {
  return listProjects(app, { includeArchived: true }).filter((p) => p.execLocation === loc.name || p.execLocation === loc.id);
}

export function checkedPin(pin: unknown): SshCopyPin {
  if (!isObj(pin) || typeof pin.key !== "string" || !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(pin.key)) throw new OrbitError("HOLD", "확인한 서버 열쇠를 읽지 못했어요");
  const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(pin.key.slice("ssh-ed25519 ".length), "base64")).digest("base64").replace(/=+$/, "");
  if (fingerprint !== pin.fingerprint) throw new OrbitError("HOLD", "확인한 서버 열쇠와 지문이 달라요");
  const identityFile = pin.identityFile;
  if (identityFile !== undefined && (typeof identityFile !== "string" || !/^(?:[A-Za-z]:[\\/]|\/)[A-Za-z0-9_., /\\:-]{1,250}$/.test(identityFile) || /[\\/]$/.test(identityFile))) {
    throw new OrbitError("HOLD", "이 키 파일 경로를 실행 환경에서 쓸 수 없어요");
  }
  return { key: pin.key, fingerprint, ...(identityFile === undefined ? {} : { identityFile }) };
}

export function sshCopyPin(app: App, id: string): SshCopyPin | null {
  const row = one<{ ssh_pin: string | null }>(app.db, "SELECT ssh_pin FROM exec_locations WHERE id = ?", id);
  if (!row) throw new OrbitError("HOLD", "실행 환경을 찾지 못했어요");
  return row.ssh_pin === null ? null : checkedPin(jsonCol(row.ssh_pin, null));
}

export function createLocation(app: App, input: unknown, actor: string, sshPin?: SshCopyPin): ExecLocation {
  ensureExec(app);
  if (!isObj(input)) throw new OrbitError("BAD_INPUT", "실행 환경은 객체여야 해요");
  onlyKeys(input, ["kind", "name", "config"], "실행 환경");
  const kind = oneOfValue(input.kind, ["ssh", "docker"] as const, "실행 환경 종류");
  const name = parseName(input.name);
  const config = kind === "docker" ? parseDockerConfig(input.config) : parseSshConfig(input.config);
  const pin = kind === "ssh" && sshPin !== undefined ? checkedPin(sshPin) : null;
  // 격리는 종류로 정한다: docker = 두뇌·검사 둘 다 컨테이너 안(1), ssh = 검사는 이 PC(0).
  const isolated = kind === "docker" ? 1 : 0;
  const id = newId("exl", app.now());
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM exec_locations WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 실행 환경이 있어요: ${name}`);
    run(app.db, "INSERT INTO exec_locations (id, kind, name, config, isolated, created_at, ssh_pin) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, kind, name, JSON.stringify(config), isolated, app.now().toISOString(), pin === null ? null : JSON.stringify(pin));
    audit(app, actor, "exec.create", id, { kind, name, isolated: isolated === 1, ...(kind === "docker" ? { brainNetwork: (config as DockerConfig).brainNetwork, context: (config as DockerConfig).context } : {}) });
    app.bus.emit("exec", { id });
    return getLocation(app, id);
  });
}

/**
 * docker 장소의 엔진(context)만 바꾼다(ORB-249) - 이미지·네트워크는 그대로. 이름 규칙은 만들 때와 같다(parseDockerConfig).
 * 이 PC 엔진인지는 부르는 쪽(switchDockerContext)이 바꾸기 직전에 본다 - 실행 때도 같은 확인으로 원격이면 HOLD.
 */
export function setDockerContext(app: App, key: string, context: string, actor: string): ExecLocation {
  ensureExec(app);
  return tx(app.db, () => {
    const loc = getLocation(app, key);
    if (loc.kind !== "docker") throw new OrbitError("BAD_INPUT", "docker 실행 환경만 엔진(context)을 바꿀 수 있어요");
    const config = parseDockerConfig({ ...loc.config, context });
    run(app.db, "UPDATE exec_locations SET config = ? WHERE id = ? AND kind = 'docker'", JSON.stringify(config), loc.id);
    audit(app, actor, "exec.context", loc.id, { from: loc.config.context, to: config.context });
    app.bus.emit("exec", { id: loc.id });
    return getLocation(app, loc.id);
  });
}

/** 지운다. local 은 못 지우고, 프로젝트가 쓰는 장소도 못 지운다(그 사이 프로젝트의 장소가 다른 것으로 바뀌지 않게). */
export function deleteLocation(app: App, key: string, actor: string): void {
  ensureExec(app);
  tx(app.db, () => {
    const loc = getLocation(app, key);
    if (loc.kind === "local") throw new OrbitError("BAD_INPUT", "local 은 지울 수 없어요");
    const users = projectsUsing(app, loc);
    if (users.length > 0) throw new OrbitError("CONFLICT", `프로젝트가 쓰는 중이에요(${users.map((p) => p.name).join(", ")}) - 먼저 그 프로젝트의 실행 환경을 바꾸세요`);
    run(app.db, "DELETE FROM exec_locations WHERE id = ?", loc.id);
    audit(app, actor, "exec.delete", loc.id, { kind: loc.kind, name: loc.name });
    app.bus.emit("exec", { id: loc.id });
  });
}

/** 프로젝트의 실행 장소(못 찾으면 null - 모르는 장소). */
export function locationOfProject(app: App, projectId: string): ExecLocation | null {
  return findLocation(app, getProject(app, projectId).execLocation);
}

/**
 * 그 프로젝트에 격리 실행 장소가 있는가 - 하트비트(ORB-28)와 같은 규칙: exec_location 값과 같은 id 또는 name 의 줄이 있고,
 * 그 줄들이 모두 kind ≠ local · isolated = 1 일 때만. local·모르는 이름·깨진 줄은 격리 아님(fail-closed).
 */
export function isolatedLocationOf(app: App, projectId: string): boolean {
  return isolatedRows(app, projectId, true);
}

/**
 * 표의 줄만 보고(설정을 읽지 않고) 격리라고 말하는가 - 하트비트의 판정과 글자 그대로 같은 규칙. strict 면 줄의 설정까지 읽혀야 한다.
 * 검사 감싸개가 "표는 격리라는데 감쌀 수 없는" 경우를 찾아 이 PC 로 넘어가지 않게 쓴다.
 */
export function isolatedRows(app: App, projectId: string, strict = false): boolean {
  ensureExec(app);
  let location: string;
  try {
    location = getProject(app, projectId).execLocation;
  } catch {
    return false;
  }
  if (location === "local") return false;
  const rows = all<Record<string, unknown>>(app.db, "SELECT * FROM exec_locations WHERE id = ? OR name = ? LIMIT 20", location, location);
  return rows.length > 0 && rows.every((r) => r.kind !== "local" && Number(r.isolated) === 1 && (!strict || toLocation(r) !== null));
}

/** 프로젝트에 실행 장소를 고른다(이름으로 적는다). 권한(canManageProject)은 부르는 쪽이 본다. */
export function setProjectLocation(app: App, projectId: string, key: unknown, actor: string): { project: Project; location: ExecLocation } {
  const name = text(key, "실행 환경", { max: 40 });
  const loc = findLocation(app, name);
  if (loc === null) throw new OrbitError("BAD_INPUT", `없는 실행 환경이에요: ${name}`);
  const project = updateProject(app, projectId, { execLocation: loc.name }, actor);
  // 두뇌가 네트워크에 나가는 장소(bridge)를 고른 것도 감사에 남긴다 - 이 프로젝트의 관리자(canManageProject)가 켠 것이다.
  audit(app, actor, "exec.use", projectId, { location: loc.name, kind: loc.kind, isolated: loc.isolated, ...(loc.kind === "docker" ? { brainNetwork: loc.config.brainNetwork } : {}) });
  return { project, location: loc };
}
