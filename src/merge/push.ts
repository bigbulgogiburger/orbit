// 병합 뒤 사람이 누르는 원격 push(ORB-199, D-029) - Orbit 이 병합한 결과 commit 을 그 브랜치의 원격으로 한 번 올린다.
// 자동으로 올리지 않는다: 웹 버튼(세션의 사람)·`orbit merge push`(터미널에서 사람이 직접)만 이 함수를 부른다. 하트비트·두뇌·위임·메신저는 부르지 않는다.
// 규칙: 무엇은 Orbit 병합 기록의 결과 commit(브랜치 끝이 그것과 같을 때만) · 어디는 upstream 또는 하나뿐인 원격(요청에서 받지 않는다) ·
//      강제·삭제·태그·mirror 없음 · 원격이 앞서 있으면 안 올림 · 미리 보기 viewHash 가 지금과 같을 때만 · 인증은 사용자 git 설정 그대로(토큰을 받지 않는다) ·
//      원격 주소의 자격 정보와 git 출력은 가린 뒤에만 화면·오류·감사에 쓴다.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, posix as posixPath, win32 as win32Path } from "node:path";
import type { App } from "../core/app.ts";
import { audit, hasAudit } from "../core/audit.ts";
import { OrbitError, type ErrorCode } from "../core/errors.ts";
import { type Person, getProject } from "../org/projects.ts";
import { contextApproved, readContext } from "../runner/context.ts";
import { invocation, sha256, tryGit as tryGitSync, tryGitAsync as tryGit } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { normalizePath } from "../runner/repos.ts";
import { outputMasker, maskedShort, secretValues } from "../runner/secrets.ts";
import { isAncestor, targetRefOf } from "./gate.ts";
import { type Via, mustBeHuman } from "./merge.ts";
import { loadMergeObservations } from "./records.ts";

/** push·원격 읽기 상한(초). 넘으면 프로세스 트리를 끊고 성공으로 치지 않는다. */
export const PUSH_TIMEOUT_SEC = 60;
const MAX_OUT = 1024 * 1024;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const BRANCH_REF = /^refs\/heads\/[A-Za-z0-9._/-]{1,180}$/;

/**
 * 시험용 관측 - calls 를 배열로 두면 이 모듈이 띄운 네트워크 git(ls-remote·push)의 인자를 적는다.
 * timeoutSec 을 주면 상한을 그 값으로 바꾼다(시간 초과 시험만). beforePush 는 원격 끝을 읽은 뒤 push 직전 재계산 앞에 부른다(그 사이 바뀜 시험). envNames 는 자식 환경의 **이름만** 적는다(값은 적지 않는다).
 * cleanDirs·netCwds 는 만든 임시 폴더·네트워크 git 의 작업 폴더를 적는다. inClean 은 임시 저장소를 만든 직후(네트워크 git 전) 그 폴더로 부른다(시험이 그 자리의 설정을 직접 본다). skipAdvisory 는 안내용 사전 거절(REPO_ADVISORY)만 끈다 - 시험에서 "목록이 아니라 구조가 막는다"를 보일 때만.
 */
export const pushSpawns: { calls: string[][] | null; timeoutSec: number | null; envNames: string[][] | null; beforePush: (() => void) | null; cleanDirs: string[] | null; netCwds: string[] | null; skipAdvisory: boolean; inClean: ((dir: string) => void) | null } = { calls: null, timeoutSec: null, envNames: null, beforePush: null, cleanDirs: null, netCwds: null, skipAdvisory: false, inClean: null };

export type PushState = "ready" | "up-to-date" | "refused";

export type PushPreview = {
  ok: boolean;
  state: PushState;
  /** 거절 이유 코드(ready·up-to-date 면 null). */
  code: string | null;
  reason: string | null;
  /** 원격 이름·자격 정보를 지운 push 주소·원격 브랜치(refs/heads/…)·올릴 commit. 모르면 null. */
  remote: string | null;
  url: string | null;
  branch: string | null;
  /** 로컬 대상 브랜치(Orbit 이 병합한 곳). */
  localBranch: string | null;
  sha: string | null;
  /** 원격 브랜치의 지금 끝(없으면 null). */
  remoteOid: string | null;
  /** 사람이 본 미리 보기의 지문 - push 요청은 이것을 다시 보내야 한다. 거절 상태면 null. */
  viewHash: string | null;
};

export type PushResult = { state: "pushed" | "up-to-date"; remote: string; url: string; branch: string; sha: string; viewHash: string };

class Refusal extends Error {
  readonly code: string;
  constructor(code: string, reason: string) {
    super(reason);
    this.code = code;
  }
}

/** `scheme://user:token@host/…` 의 자격 정보를 지운다. scp 꼴(`user@host:path`)의 사용자 이름은 비밀이 아니라 둔다. */
export function stripUrlCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
}

/**
 * 주소의 자격 정보 조각(원문·퍼센트 풀이) - 출력 가리기 대상. 비밀은 비밀번호 칸(첫 `:` 뒤)뿐이다.
 * `:` 없는 사용자 칸은 http(s) 에서만 비밀로 본다(토큰을 사용자 자리에 넣는 꼴). ssh 의 `git@` 같은 사용자 이름은 가리지 않는다 -
 * 짧은 이름을 가리면 주소·출력의 같은 글자가 모두 가려져(`github` → `***hub`) 사람이 본 주소를 읽을 수 없게 된다.
 */
export function credentialsOf(url: string): string[] {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/@]*)@/i.exec(url);
  if (m === null || m[2] === undefined || m[2] === "") return [];
  const scheme = (m[1] ?? "").toLowerCase();
  const info = m[2];
  const colon = info.indexOf(":");
  const secret = colon >= 0 ? info.slice(colon + 1) : scheme === "http" || scheme === "https" ? info : "";
  if (secret.length < 3) return [];
  const out = new Set<string>([secret]);
  try { out.add(decodeURIComponent(secret)); } catch { /* 풀 수 없는 표기는 원문만 */ }
  return [...out];
}

/** 미리 보기에 늘 붙는 한 줄(화면·CLI). */
export const PUSH_HOOKS_NOTE = "저장소의 pre-push 훅은 실행하지 않아요";

export type ConfigEntry = { key: string; value: string | null };
export type ScopedEntry = ConfigEntry & { scope: string };
const CONFIG_VAR = /^[A-Za-z][A-Za-z0-9-]*$/;
const CONFIG_SCOPE = /^[a-z]+$/;

const entryOf = (item: string): ConfigEntry | null => {
  const nl = item.indexOf("\n");
  const key = nl < 0 ? item : item.slice(0, nl);
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  if (first <= 0 || !CONFIG_VAR.test(key.slice(last + 1))) return null;
  return { key, value: nl < 0 ? null : item.slice(nl + 1) };
};

/**
 * `git config --list -z` 출력을 읽는다 - 항목은 NUL 로 끝나고, 키와 값은 **첫 줄바꿈**으로 나뉜다(줄바꿈이 없으면 값 없는 키 = null).
 * 키·값에 공백·등호·줄바꿈이 있어도 맞게 읽는다. 끝 NUL 이 없거나 키 모양(섹션.…변수)이 아니면 null(→ 부르는 쪽이 거절, fail-closed).
 */
export function parseConfigZ(out: string): ConfigEntry[] | null {
  if (out === "") return [];
  if (!out.endsWith("\0")) return null;
  const res: ConfigEntry[] = [];
  for (const item of out.slice(0, -1).split("\0")) {
    const e = entryOf(item);
    if (e === null) return null;
    res.push(e);
  }
  return res;
}

/** `git config --list -z --show-scope` - 범위 이름(NUL)·항목(NUL)이 번갈아 온다(git 2.56 실측: `system\0diff.x.textconv\nv\0`). 범위 판정은 git 이 한 것을 그대로 쓴다. */
export function parseScopedConfigZ(out: string): ScopedEntry[] | null {
  if (out === "") return [];
  if (!out.endsWith("\0")) return null;
  const parts = out.slice(0, -1).split("\0");
  if (parts.length % 2 !== 0) return null;
  const res: ScopedEntry[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const scope = parts[i] as string;
    const e = entryOf(parts[i + 1] as string);
    if (!CONFIG_SCOPE.test(scope) || e === null) return null;
    res.push({ scope, ...e });
  }
  return res;
}

/** 키 → 섹션(소문자)·가운데(그대로, 없으면 null)·변수(소문자). git 은 섹션·변수 이름의 대소문자를 무시하고 가운데 부분은 구분한다. */
function keyParts(key: string): { section: string; sub: string | null; name: string } {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  return { section: key.slice(0, first).toLowerCase(), sub: first === last ? null : key.slice(first + 1, last), name: key.slice(last + 1).toLowerCase() };
}

/**
 * **안내용** 사전 거절 목록(R3) - 보안 경계가 아니다. 경계는 "네트워크 git 은 Orbit 이 만든 깨끗한 임시 저장소에서 돈다"(withCleanRepo)이고,
 * 그 git 은 실제 저장소의 설정·훅·info 를 아예 읽지 않는다. 이 표는 저장소 범위(local·worktree)에 인증·연결을 바꾸는 키가 있으면
 * push 가 그 설정 없이 돌아 실패하거나 다르게 동작할 수 있어 미리 터미널을 안내하려는 것뿐이다.
 * **목록에서 빠진 키가 있어도 위험해지지 않는다**(그 설정이 쓰이지 않을 뿐). sub: none = 가운데 없음만, some = 가운데 있음만, any = 둘 다.
 * (주소를 바꾸는 url.*.insteadof·pushinsteadof 는 안내가 아니라 늘 거절 - 사람이 본 주소가 눈에 띄지 않게 바뀐 것일 수 있다.)
 */
const REPO_ADVISORY: readonly { section: string; sub: "none" | "some" | "any"; names: readonly string[] }[] = [
  { section: "core", sub: "none", names: ["sshcommand", "gitproxy", "hookspath", "askpass"] },
  { section: "credential", sub: "any", names: ["helper"] },
  { section: "remote", sub: "some", names: ["receivepack", "uploadpack", "vcs", "proxy", "proxyauthmethod"] },
  { section: "ssh", sub: "none", names: ["variant"] },
  { section: "protocol", sub: "any", names: ["allow"] },
  { section: "http", sub: "any", names: ["proxy", "proxyauthmethod", "proxysslcert", "proxysslkey", "proxysslcainfo", "extraheader", "sslcainfo", "sslcapath", "sslcert", "sslkey", "sslverify", "cookiefile", "followredirects", "emptyauth"] },
  { section: "include", sub: "none", names: ["path"] },
  { section: "includeif", sub: "some", names: ["path"] },
];

const shownKey = (k: { section: string; sub: string | null; name: string }): string => (k.sub === null ? `${k.section}.${k.name}` : `${k.section}.*.${k.name}`);
const isUrlRewrite = (k: { section: string; sub: string | null; name: string }): boolean => k.section === "url" && k.sub !== null && (k.name === "insteadof" || k.name === "pushinsteadof");

/** 걸리는 저장소 범위 키 이름(가운데 부분은 `*` - 주소 같은 비밀이 들 수 있다). 값은 내지 않는다. 주소 바꾸기(늘 거절) + 안내 목록(advisory:false 면 뺌). */
export function unsafeRepoKeys(entries: readonly ConfigEntry[], o: { advisory?: boolean } = {}): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    const k = keyParts(e.key);
    const advised = o.advisory !== false && REPO_ADVISORY.some((r) => r.section === k.section && r.names.includes(k.name) && (r.sub === "any" || (r.sub === "none") === (k.sub === null)));
    if (isUrlRewrite(k) || advised) out.add(shownKey(k));
  }
  return [...out].sort();
}

/** 이 PC 의 전 범위 git 설정(범위 포함, include 를 푼 것). 못 읽거나 모양이 이상하면 Refusal(fail-closed). */
async function scopedConfig(top: string): Promise<ScopedEntry[]> {
  const r = await tryGit(top, ["config", "--list", "-z", "--show-scope"]);
  if (r.status !== 0) throw new Refusal("REPO_CONFIG_UNREADABLE", "git 설정을 읽지 못했어요 - push 하지 않아요");
  const parsed = parseScopedConfigZ(r.stdout);
  if (parsed === null) throw new Refusal("REPO_CONFIG_UNREADABLE", "git 설정의 모양을 읽지 못했어요 - push 하지 않아요");
  return parsed;
}
const REPO_SCOPES = new Set(["local", "worktree"]);

/** 저장소 범위 설정 사전 검사 - 주소 바꾸기는 늘 거절, 나머지는 안내용(pushSpawns.skipAdvisory 는 시험에서 "구조가 막는다"를 보이려고만 끈다). */
function checkRepoConfig(all: readonly ScopedEntry[]): void {
  const keys = unsafeRepoKeys(all.filter((e) => REPO_SCOPES.has(e.scope)), { advisory: pushSpawns.skipAdvisory !== true });
  if (keys.length > 0) throw new Refusal("REPO_CONFIG_UNSAFE", `이 저장소의 git 설정에 push 목적지나 실행 프로그램을 바꾸는 항목이 있어요: ${keys.slice(0, 10).join(", ")}${keys.length > 10 ? ` 외 ${keys.length - 10}개` : ""}. 터미널에서 직접 push 하세요`);
}

/**
 * 깨끗한 임시 저장소로 객체를 빌려 올 수 없는 모양 - 얕은 복제(.git/shallow)·부분 복제(promisor 원격·extensions.partialclone).
 * 임시 저장소에 객체가 모자랄 수 있다. 애매하면 거절 쪽.
 */
async function checkRepoShape(top: string, all: readonly ScopedEntry[]): Promise<void> {
  const shallow = await one(top, ["rev-parse", "--is-shallow-repository"]);
  const partial = all.some((e) => {
    if (!REPO_SCOPES.has(e.scope)) return false;
    const k = keyParts(e.key);
    return (k.section === "extensions" && k.name === "partialclone") || (k.section === "remote" && k.sub !== null && (k.name === "promisor" || k.name === "partialclonefilter"));
  });
  if (shallow !== "false" || partial) throw new Refusal("REPO_SHAPE_UNSUPPORTED", "얕은·부분 복제 저장소는 터미널에서 push 하세요(Orbit 이 객체를 다 볼 수 없어요)");
  // 저장소 형식 확장(R4) - 임시 저장소와 뜻이 같은 것만 허용하고, 모르는 확장은 거절 쪽.
  //   objectformat: 임시 저장소를 같은 형식으로 만든다(withCleanRepo) · worktreeconfig·relativeworktrees: 작업 폴더 설정 - bare 임시 저장소의 push 와 무관
  //   refstorage: ref 저장 방식 - push 는 실제 저장소의 ref 를 쓰지 않고 검사한 commit id 로만 보낸다(무관) · preciousobjects: gc 금지 - 임시 저장소는 객체를 지우지 않는다(무관) · noop: 뜻 없음
  const unknown = all.filter((e) => REPO_SCOPES.has(e.scope) && keyParts(e.key).section === "extensions" && !KNOWN_EXTENSIONS.has(keyParts(e.key).name)).map((e) => `extensions.${keyParts(e.key).name}`);
  if (unknown.length > 0) throw new Refusal("REPO_SHAPE_UNSUPPORTED", `이 저장소는 Orbit 이 모르는 git 형식 확장을 써요(${[...new Set(unknown)].slice(0, 5).join(", ")}) - 터미널에서 push 하세요`);
  // grafts(옛 이력 바꿔 끼우기) - 실제 저장소의 읽기(범위·조상 확인)와 임시 저장소의 push 가 서로 다른 이력을 보게 된다.
  const grafts = await one(top, ["rev-parse", "--path-format=absolute", "--git-path", "info/grafts"]);
  if (grafts === null || existsSync(grafts)) throw new Refusal("REPO_SHAPE_UNSUPPORTED", "이 저장소는 info/grafts 로 이력을 바꿔 끼워요 - 터미널에서 push 하세요");
}
const KNOWN_EXTENSIONS = new Set(["objectformat", "worktreeconfig", "relativeworktrees", "refstorage", "preciousobjects", "noop"]);

const LFS_ATTR = /filter\s*=\s*lfs/i;
/** LFS 포인터 - 작은 blob, 첫 줄이 규격 줄(옛 hawser 포함), `oid sha256:` 줄이 있다(git-lfs 규격 v1). */
const POINTER_MAX = 1024;
const POINTER_VERSION = /^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\//;
const POINTER_OID = /^oid sha256:[0-9a-f]{64}$/;
const MAX_SCAN_OBJECTS = 500_000;
const SCAN_TIMEOUT_SEC = 60;
const SCAN_TOO_BIG = "저장소가 커서 LFS 를 쓰는지 확인하지 못했어요 - 터미널에서 push 하세요";
/**
 * **넉넉하게(거절 쪽으로)** 본다(R5) - git-lfs 는 앞 빈 줄·앞뒤 공백·CRLF·키 순서·확장 줄(ext-0-…)이 섞인 비정규 포인터도 읽는다.
 * 그래서 1024B 이하 blob 안 **어느 줄이든**(앞뒤 공백·CR 무시) 규격 줄(`version https://git-lfs.github.com/spec/…`·옛 hawser)이 있고
 * `oid sha256:<64hex>` 줄이 있으면 포인터로 본다. 포인터가 아닌 것을 포인터로 잘못 잡으면 push 를 거절할 뿐이라(터미널 안내) 안전하고,
 * 포인터를 놓치면 LFS 객체 없이 올라간다 - 잘못 잡는 쪽을 고른다.
 */
export const isLfsPointer = (b: Buffer): boolean => {
  if (b.length > POINTER_MAX) return false;
  const lines = b.toString("utf8").split("\n").map((l) => l.trim());
  return lines.some((l) => POINTER_VERSION.test(l)) && lines.some((l) => POINTER_OID.test(l));
};
const MAX_ATTR_FILES = 200;
const MAX_ATTR_COMMITS = 200;
const MAX_ATTR_BYTES = 256 * 1024;
const ZERO_OID = /^0+$/;
const ATTR_PATHSPEC = ":(glob)**/.gitattributes";
const LFS_HINT = "Orbit 은 훅을 끄고 올려서 LFS 객체가 올라가지 않아요. git-lfs 저장소는 터미널에서 push 하세요";

/** 이 blob 들 중 하나라도 filter=lfs 를 담았나(크기 초과·읽기 실패도 참 - 애매하면 거절 쪽). */
async function blobsMarkLfs(top: string, oids: readonly string[]): Promise<boolean> {
  for (const oid of new Set(oids)) {
    const size = Number(await one(top, ["cat-file", "-s", oid]));
    if (!Number.isFinite(size) || size > MAX_ATTR_BYTES) return true;
    const body = await tryGit(top, ["cat-file", "blob", oid]);
    if (body.status !== 0 || LFS_ATTR.test(body.stdout)) return true;
  }
  return false;
}

/** 한 tree 안의 모든 .gitattributes(하위 포함)가 LFS 를 표시하나. */
async function treeMarksLfs(top: string, rev: string): Promise<boolean> {
  const ls = await tryGit(top, ["ls-tree", "-r", "-z", "--full-tree", rev]);
  if (ls.status !== 0) return true;
  const attrs: string[] = [];
  for (const row of ls.stdout.split("\0")) {
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const [, type, oid] = row.slice(0, tab).split(" ");
    if (type === "blob" && basename(row.slice(tab + 1)) === ".gitattributes" && oid !== undefined) attrs.push(oid);
  }
  return attrs.length > MAX_ATTR_FILES || (await blobsMarkLfs(top, attrs));
}

/**
 * git-lfs 를 쓰는가 - LFS 는 pre-push 훅으로 객체를 올리는데 Orbit 은 훅을 끄므로 포인터만 올라간다. **올릴 범위**로 판단하고, 애매하면 거절 쪽.
 * ① 올릴 commit 의 tree 와 범위 시작점(원격 끝)의 tree 의 모든 .gitattributes · 저장소 info/attributes
 * ② 올릴 범위(`<원격 끝>..<sha>`, 원격 끝이 없으면 sha 의 전체 이력) 안에서 .gitattributes 를 건드린 모든 commit 의 새 내용과 부모 쪽 내용(범위 안에서 지운 경우)
 * 저장 위치(.git/lfs·lfs.storage)나 전역 filter.lfs.* 로는 판정하지 않는다(바깥에 둘 수 있고, git-lfs 를 깔아 둔 모든 저장소가 막힌다).
 * 한계: .gitattributes 없이 info/attributes·전역 attributes 로만 LFS 를 쓴 과거 이력은 못 잡는다.
 */
/** 실제 저장소에서 도는 네트워크 없는 읽기 - 표준 입력·바이트 출력·시간 상한이 필요한 것(객체 목록·일괄 읽기). 환경·인자 규칙은 invocation 그대로. */
async function readGit(top: string, args: string[], input: string | undefined, maxBytes: number): Promise<{ ok: boolean; bytes: Buffer; truncated: boolean }> {
  const { full, env } = invocation(args);
  const r = await runArgv("git", full, { cwd: top, env: env as Record<string, string>, timeoutSec: SCAN_TIMEOUT_SEC, maxBytes, ...(input === undefined ? {} : { input }) });
  return { ok: r.exitCode === 0 && !r.timedOut, bytes: r.bytes, truncated: r.truncated };
}

/**
 * **판정의 기준(R4)** - 올릴 범위(`<원격 끝>..<sha>`, 새 브랜치면 sha 전체)의 blob 가운데 LFS 포인터가 하나라도 있는가.
 * 어떤 attributes 경로(저장소 .gitattributes·info/attributes·전역 core.attributesFile)로 LFS 를 썼든 올라가는 것은 포인터 blob 이라 결과가 같다.
 * 객체 목록 → 종류·크기 → 작은 blob 만 내용 대조. 목록은 표준 입력으로(인자 길이 한계 없음). 객체 수·시간·출력 상한을 넘으면 "모름" → 거절 쪽(Refusal).
 */
async function rangeHasLfsPointer(top: string, sha: string, base: string | null): Promise<boolean> {
  const list = await readGit(top, ["rev-list", "--objects", "--no-object-names", sha, ...(base === null ? [] : [`^${base}`])], undefined, (MAX_SCAN_OBJECTS + 1) * 66);
  if (!list.ok || list.truncated) throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
  const oids = list.bytes.toString("utf8").split(/\r?\n/).filter((x) => OID.test(x));
  if (oids.length > MAX_SCAN_OBJECTS) throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
  if (oids.length === 0) return false;
  const check = await readGit(top, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], `${oids.join("\n")}\n`, oids.length * 100 + 1024);
  if (!check.ok || check.truncated) throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
  const small: string[] = [];
  for (const row of check.bytes.toString("utf8").split(/\r?\n/)) {
    const [oid, type, size] = row.split(" ");
    if (oid === undefined || type === undefined) continue;
    if (type === "missing") throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
    if (type === "blob" && Number(size) <= POINTER_MAX) small.push(oid);
  }
  if (small.length === 0) return false;
  const batch = await readGit(top, ["cat-file", "--batch"], `${small.join("\n")}\n`, small.length * (POINTER_MAX + 120) + 1024);
  if (!batch.ok || batch.truncated) throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
  // 출력: "<oid> blob <size>\n<내용>\n" 을 되풀이 - 크기로 잘라 읽는다(내용에 줄바꿈이 있어도 안전).
  const b = batch.bytes;
  let at = 0;
  while (at < b.length) {
    const nl = b.indexOf(10, at);
    if (nl < 0) break;
    const [, , size] = b.subarray(at, nl).toString("utf8").trim().split(" ");
    const n = Number(size);
    if (!Number.isInteger(n) || n < 0) throw new Refusal("LFS_UNVERIFIED", SCAN_TOO_BIG);
    if (isLfsPointer(b.subarray(nl + 1, nl + 1 + n))) return true;
    at = nl + 1 + n + 1;
  }
  return false;
}

/** 빠른 사전 거절(R3) - 속성 파일에 LFS 표시가 보이면 바로 거절한다. 판정의 기준은 위 포인터 검사이고, 이것은 그 앞의 덧붙임이다. */
async function lfsAttributesMarked(top: string, sha: string, base: string | null): Promise<boolean> {
  const common = await one(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common === null || !isAbsolute(common)) return true;
  const info = join(common, "info", "attributes");
  if (existsSync(info) && (statSync(info).size > MAX_ATTR_BYTES || LFS_ATTR.test(readFileSync(info, "utf8")))) return true;
  if (await treeMarksLfs(top, sha)) return true;
  if (base !== null && (await treeMarksLfs(top, base))) return true;
  const range = await tryGit(top, ["rev-list", "--full-history", sha, ...(base === null ? [] : [`^${base}`]), "--", ATTR_PATHSPEC]);
  if (range.status !== 0) return true;
  const commits = lines(range.stdout);
  if (commits.length > MAX_ATTR_COMMITS) return true;
  for (const c of commits) {
    // -m: 병합이면 부모마다 비교 · --root: 첫 commit 도. 항목 모양 ":옛모드 새모드 옛oid 새oid 상태\0경로\0".
    const d = await tryGit(top, ["diff-tree", "-r", "-z", "-m", "--root", "--no-commit-id", "--no-renames", c, "--", ATTR_PATHSPEC]);
    if (d.status !== 0) return true;
    const oids: string[] = [];
    for (const f of d.stdout.split("\0")) {
      if (!f.startsWith(":")) continue;
      const [, , oldOid, newOid] = f.slice(1).split(" ");
      for (const o of [oldOid, newOid]) if (o !== undefined && !ZERO_OID.test(o)) oids.push(o);
    }
    if (await blobsMarkLfs(top, oids)) return true;
  }
  return false;
}

/** git-lfs 를 쓰는가 - 속성 파일 사전 검사 + 올릴 범위의 포인터 검사(기준). 확인하지 못하면 Refusal(LFS_UNVERIFIED). */
async function lfsInUse(top: string, sha: string, base: string | null): Promise<boolean> {
  return (await lfsAttributesMarked(top, sha, base)) || (await rangeHasLfsPointer(top, sha, base));
}

/** 시험용 - 이 commit 을(원격 끝 base 위로) 올리면 LFS 객체가 빠질 수 있는가. */
export async function lfsInUseFor(top: string, sha: string, base: string | null = null): Promise<boolean> {
  return lfsInUse(top, sha, base);
}

const AUTH_FAIL = /Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Permission denied \(publickey|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]|Invalid username or password/i;
/** 원격이 앞서 있어 거부된 것 - porcelain 요약의 거부 사유(non-fast-forward·fetch first·stale info)만. 그 밖의 거부(remote rejected - 보호 브랜치·pre-receive 훅 등)는 REMOTE_REJECTED. */
const NON_FF = /non-fast-forward|fetch first|stale info/i;
const REJECTED = "원격이 push 를 거부했어요";
const AUTH_HINT = "원격 인증에 실패했어요. Orbit 은 토큰을 받지 않아요. 터미널에서 한 번 `git push` 로 로그인한 뒤 다시 눌러 주세요";
const AHEAD = "원격이 앞서 있어요 - 터미널에서 pull 한 뒤 다시 merge 하세요";

type NetResult = { exitCode: number | "unknown"; stdout: string; stderr: string; timedOut: boolean; started: boolean };

/**
 * 깨끗한 임시 저장소(R3, 보안 경계) - 네트워크 git(ls-remote·push)은 실제 저장소가 아니라 Orbit 이 만든 빈 bare 저장소에서 돈다.
 * 객체는 그 저장소의 objects/info/alternates 에 실제 저장소의 객체 폴더(절대 경로) 한 줄로 빌려 온다. 그래서 push 하는 git 은
 * 실제 저장소의 .git/config·worktree 설정·훅·info/attributes 를 **읽지 않는다** - 저장소가 정한 서명 프로그램·ssh 명령·자격 증명 도우미·
 * 주소 바꾸기·프록시·include 가 닿지 않는다. 사용자 전역·시스템 설정(자격 증명 관리자·전역 ssh 설정)은 그대로 쓰인다.
 * 실제 저장소에는 아무것도 쓰지 않고, 끝나면(성공·실패·시간 초과) 임시 저장소를 지운다.
 */
async function withCleanRepo<T>(top: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const objects = await one(top, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  if (objects === null || !isAbsolute(objects) || !existsSync(objects)) throw new Refusal("REPO_SHAPE_UNSUPPORTED", "저장소의 객체 폴더를 찾지 못했어요 - 터미널에서 push 하세요");
  // 객체 형식(R4) - 임시 저장소를 실제 저장소와 같은 해시 형식으로 만든다(다르면 빌려 온 객체를 못 읽는다).
  const format = await one(top, ["rev-parse", "--show-object-format"]);
  if (format !== "sha1" && format !== "sha256") throw new Refusal("REPO_SHAPE_UNSUPPORTED", "저장소의 객체 형식을 확인하지 못했어요 - 터미널에서 push 하세요");
  const work = mkdtempSync(join(tmpdir(), "orbit-push-"));
  pushSpawns.cleanDirs?.push(work);
  try {
    const dir = join(work, "clean.git");
    // init 도 저장소 밖(임시 폴더)에서 한다 - 실제 저장소 설정이 끼지 않는다.
    const init = await tryGit(work, ["init", "--bare", "-q", `--object-format=${format}`, dir]);
    if (init.status !== 0) throw new Refusal("PUSH_FAILED", "push 용 임시 저장소를 만들지 못했어요");
    mkdirSync(join(dir, "objects", "info"), { recursive: true });
    // Windows 는 \\ 를 / 로(git 이 둘 다 읽음). POSIX 에서 \\ 는 경로 구분자가 아니라 이름 글자라 그대로 쓴다.
    writeFileSync(join(dir, "objects", "info", "alternates"), `${hostPlatform() === "win32" ? objects.replace(/\\/g, "/") : objects}\n`);
    mkdirSync(join(work, "no-hooks"));
    pushSpawns.inClean?.(dir);
    return await fn(dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** 시험용 - 깨끗한 임시 저장소를 만들어 그 안에서 객체 형식과 이 객체를 (alternates 로) 읽을 수 있는지 본다. */
export async function probeCleanRepo(top: string, oid: string): Promise<{ format: string | null; has: boolean }> {
  return withCleanRepo(top, async (dir) => ({ format: await one(dir, ["rev-parse", "--show-object-format"]), has: (await tryGit(dir, ["cat-file", "-e", oid])).status === 0 }));
}

/**
 * 이 모듈이 띄우는 네트워크 git - 기존 git 인자·환경 규칙(invocation: 허용 목록 환경·GIT_TERMINAL_PROMPT=0)에 시간 상한과 트리 끊기를 더한다.
 * cwd 는 늘 withCleanRepo 의 임시 저장소다. 원격은 **일회용 원격 이름**으로 부른다: 자식 환경의 GIT_CONFIG_COUNT/KEY/VALUE 로
 * `remote.<일회용>.url = <검증한 push 주소>` 하나만 정의한다(git 2.31+) - 주소(자격 정보 포함)가 argv 에 나오지 않는다.
 * 훅 끄기(core.hooksPath=<빈 폴더>)도 이중 방어로 둔다.
 */
async function netGit(clean: string, args: string[], pin: { name: string; url: string }): Promise<NetResult> {
  pushSpawns.calls?.push([...args]);
  const { full, env } = invocation(args, { configs: [`core.hooksPath=${join(clean, "..", "no-hooks")}`, ...(process.platform === "win32" ? ["core.longpaths=true"] : [])] });
  const gitEnv = { ...(env as Record<string, string>) };
  // ssh 에이전트 소켓 경로만 이 두 자식(ls-remote·push)에 더한다 - 비밀 값이 아니라 경로이고, 없으면 macOS·Linux 의 ssh-agent 로그인이 늘 실패한다.
  // childEnv 허용 목록은 넓히지 않는다. GIT_ASKPASS·SSH_ASKPASS·GIT_SSH_COMMAND 는 넘기지 않는다. 값은 로그·감사·응답에 쓰지 않는다.
  const sock = process.env.SSH_AUTH_SOCK;
  if (typeof sock === "string" && sock !== "") gitEnv.SSH_AUTH_SOCK = sock;
  // 일회용 원격 - 부모의 GIT_DIR·GIT_OBJECT_DIRECTORY·GIT_ALTERNATE_OBJECT_DIRECTORIES·GIT_CONFIG_* 는 허용 목록(childEnv) 밖이라 이미 빠졌다. 여기서 정의하는 값 하나뿐이다.
  gitEnv.GIT_CONFIG_COUNT = "1";
  gitEnv.GIT_CONFIG_KEY_0 = `remote.${pin.name}.url`;
  gitEnv.GIT_CONFIG_VALUE_0 = pin.url;
  pushSpawns.envNames?.push(Object.keys(gitEnv));
  pushSpawns.netCwds?.push(clean);
  const r = await runArgv("git", full, { cwd: clean, env: gitEnv, timeoutSec: pushSpawns.timeoutSec ?? PUSH_TIMEOUT_SEC, maxBytes: MAX_OUT });
  return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut, started: r.started };
}

const one = async (top: string, args: string[]): Promise<string | null> => {
  const r = await tryGit(top, args);
  return r.status === 0 ? r.stdout.trim() : null;
};
const lines = (s: string | null): string[] => (s ?? "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== "");

/** GIT_CONFIG_COUNT(환경으로 설정 넣기)는 git 2.31 부터다. 못 읽으면 지원하지 않는 것으로 본다. */
async function gitSupportsConfigEnv(top: string): Promise<boolean> {
  const m = /git version (\d+)\.(\d+)/.exec((await one(top, ["--version"])) ?? "");
  if (m === null) return false;
  const maj = Number(m[1]);
  const min = Number(m[2]);
  return maj > 2 || (maj === 2 && min >= 31);
}

/** 무엇을·어디로 - 네트워크 없이 다시 계산할 수 있는 부분. push 직전에 한 번 더 계산해 미리 보기 때와 같은지 본다. */
type Facts = {
  top: string;
  ctx: Awaited<ReturnType<typeof readCtx>>;
  remote: string;
  /** 검증한 push 주소 원문(자격 정보가 들어 있을 수 있다 - 자식 환경에만 쓰고 화면·감사·argv 에는 쓰지 않는다). */
  rawUrl: string;
  url: string;
  dstRef: string;
  localRef: string;
  sha: string;
  mask: (s: string) => string;
};
type Plan = Facts & { remoteOid: string | null; upToDate: boolean; viewHash: string; pin: { name: string; url: string } };

async function readCtx(app: App, projectId: string, path: string) {
  const read = await readContext({ repoDir: path, home: app.home, head: "HEAD", base: "HEAD" });
  if (!read.ok) throw new OrbitError(read.code === "NOT_APPROVED" ? "FORBIDDEN" : "BAD_INPUT", read.message);
  if (!getProject(app, projectId).repos.some((r) => r.rootCommit === read.ctx.repo.rootCommit)) throw new OrbitError("NOT_FOUND", "이 프로젝트에 붙은 저장소가 아니에요");
  return read.ctx;
}

async function readFacts(app: App, projectId: string, path: string): Promise<Facts> {
  const ctx = await readCtx(app, projectId, path);
  const top = ctx.top;

  // ① 무엇을 - Orbit 병합 기록(게이트 통과 뒤에만 남는다)의 결과 commit, 대상 브랜치 끝이 그것과 같을 때만.
  const obs = loadMergeObservations(ctx.store);
  if (obs.invalid.length > 0) throw new Refusal("CORRUPT_RECORD", `읽지 못한 merge 기록 ${obs.invalid.length}건이 있어 무엇을 올릴지 믿을 수 없어요`);
  const mine = obs.items.filter((m) => m.via === "orbit-merge" && m.repo.rootCommit === ctx.repo.rootCommit && OID.test(m.newOid)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const rec = mine[0];
  if (rec === undefined) throw new Refusal("NO_MERGE_RECORD", "Orbit 으로 merge 한 기록이 없어요 - 머지 게이트를 통과해 merge 한 뒤에만 push 할 수 있어요");
  let localRef: string;
  try { localRef = await targetRefOf(top, rec.targetRef); }
  catch { throw new Refusal("BAD_RECORD", "merge 기록의 브랜치 이름을 받을 수 없어요"); }
  // 게이트를 통과한 병합인가 - 병합할 때 남긴 감사 기록(merge.run, 판정 해시 포함)이 이 프로젝트·이 commit·이 브랜치에 있어야 한다.
  // 최근 N건 창이 아니라 조건으로 직접 찾는다(감사가 쌓이거나 거절이 반복돼도 결과가 같다). 손으로 만든 기록 파일만으로는 안 된다.
  const passed = hasAudit(app, { subject: `repo:${ctx.repo.rootCommit}`, action: "merge.run", detail: { newOid: rec.newOid, projectId, targetRef: localRef }, detailString: "gateHash" });
  if (!passed) throw new Refusal("GATE_NOT_PASSED", "이 merge 가 머지 게이트를 통과했다는 기록을 찾지 못했어요 - push 하지 않아요");
  const tip = await one(top, ["rev-parse", "--verify", "--quiet", `${localRef}^{commit}`]);
  if (tip === null) throw new Refusal("NO_BRANCH", `브랜치 ${localRef.slice(11)} 를 찾지 못했어요`);
  if (tip !== rec.newOid) throw new Refusal("BRANCH_MOVED", `merge 뒤 ${localRef.slice(11)} 가 다른 commit 으로 움직였어요 - 게이트가 본 코드와 달라 push 하지 않아요. 다시 merge 하세요`);
  const shape = lines(await one(top, ["rev-list", "--parents", "-n", "1", rec.newOid]))[0]?.split(" ") ?? [];
  const tree = await one(top, ["rev-parse", `${rec.newOid}^{tree}`]);
  if (shape[1] !== rec.oldOid || shape.length !== 3 || (rec.mergedTree !== "unknown" && tree !== rec.mergedTree)) throw new Refusal("BAD_RECORD", "merge commit 이 merge 기록과 맞지 않아요 - push 하지 않아요");
  const sha = rec.newOid;

  // ①' 저장소 모양·설정 사전 검사 - 보안 경계는 네트워크 git 을 깨끗한 임시 저장소에서 돌리는 것(withCleanRepo)이다.
  //    여기서는 객체를 빌려 올 수 없는 모양(얕은·부분 복제)과, 사람이 본 주소를 눈에 안 띄게 바꾸는 저장소 범위 url 규칙을 거절하고,
  //    인증·연결을 바꾸는 저장소 범위 키는 "그 설정 없이 돌아 실패할 수 있다"고 미리 안내한다(키 이름만, 값 없음).
  const allConfig = await scopedConfig(top);
  await checkRepoShape(top, allConfig);
  checkRepoConfig(allConfig);

  // ② 어디로 - upstream(branch.<이름>.remote·merge), 없으면 하나뿐인 원격의 같은 이름 브랜치. git 설정은 바꾸지 않는다.
  const name = localRef.slice("refs/heads/".length);
  const remotes = lines(await one(top, ["remote"]));
  const upRemote = await one(top, ["config", "--get", `branch.${name}.remote`]);
  const upMerge = await one(top, ["config", "--get", `branch.${name}.merge`]);
  const hint = `터미널에서 upstream 을 정해 주세요: \`git push -u <원격> ${name}\``;
  let remote: string;
  let dstRef: string;
  if (upRemote !== null && upRemote !== "") {
    if (!remotes.includes(upRemote) || !REMOTE_NAME.test(upRemote)) throw new Refusal("BAD_UPSTREAM", `${name} 의 upstream 이 등록된 원격 이름이 아니에요 - ${hint}`);
    if (upMerge === null || !BRANCH_REF.test(upMerge) || upMerge.includes("..")) throw new Refusal("BAD_UPSTREAM", `${name} 의 upstream 브랜치를 읽지 못했어요 - ${hint}`);
    remote = upRemote;
    dstRef = upMerge;
  } else if (remotes.length === 1 && REMOTE_NAME.test(remotes[0] as string)) {
    remote = remotes[0] as string;
    dstRef = localRef;
  } else if (remotes.length === 0) {
    throw new Refusal("NO_REMOTE", "원격이 없어요 - 터미널에서 `git remote add <이름> <주소>` 로 먼저 정해 주세요");
  } else {
    throw new Refusal("NO_UPSTREAM", `원격이 ${remotes.length}개인데 ${name} 의 upstream 이 없어 어디로 올릴지 모르겠어요 - ${hint}`);
  }
  if ((await one(top, ["config", "--type=bool", "--get", `remote.${remote}.mirror`])) === "true") throw new Refusal("MIRROR_REMOTE", "mirror 원격에는 push 하지 않아요");

  // 주소 - git 이 그 원격으로 push 할 주소(pushurl·insteadOf·pushInsteadOf 를 푼 것). 둘 이상이면 어디로 가는지 하나로 보일 수 없어 거절한다.
  const pushUrls = lines(await one(top, ["remote", "get-url", "--push", "--all", remote]));
  const rawUrls = [
    ...pushUrls,
    ...lines(await one(top, ["config", "--get-all", `remote.${remote}.url`])),
    ...lines(await one(top, ["config", "--get-all", `remote.${remote}.pushurl`])),
  ];
  const masker = outputMasker([...secretValues(process.env), ...rawUrls.flatMap(credentialsOf)]);
  const mask = (s: string): string => masker(stripCredsInText(s));
  if (pushUrls.length !== 1) throw new Refusal("PUSH_URL_UNCLEAR", pushUrls.length === 0 ? "원격의 push 주소를 읽지 못했어요" : "push 주소가 둘 이상이라 어디로 갈지 하나로 보일 수 없어요 - 터미널에서 하나로 정해 주세요(`git remote set-url --push`)");
  // 상대 로컬 경로 원격(`../r.git`)은 git 이 실제 저장소 최상위 기준으로 푼다(2026-11-11 이 PC git 2.56 실측 - 하위 폴더에서 불러도 최상위 기준).
  // 네트워크 git 은 임시 저장소에서 돌므로 그대로 넘기면 다른 곳을 가리킨다 - 여기서 절대 경로로 고정하고, 미리 보기·지문·감사에도 그 경로를 쓴다.
  if (driveRelative(pushUrls[0] as string)) throw new Refusal("PUSH_URL_UNCLEAR", "C:repo.git 같은 드라이브 상대 경로 원격은 어느 폴더인지 하나로 정할 수 없어요 - 절대 경로로 바꾸거나 터미널에서 push 하세요");
  const rawUrl = pinLocalPath(pushUrls[0] as string, top);
  // 이미 푼 주소를 일회용 원격에 다시 넣으면 insteadOf·pushInsteadOf 가 한 번 더 걸릴 수 있다 - 그 주소에 걸리는 규칙이 하나라도 있으면 거절한다.
  // (저장소 범위 규칙은 위에서 이미 거절했다 - 여기서 걸리는 것은 사용자 전역·시스템 규칙이다.) 키·값은 -z 로 읽는다(공백 든 키에도 안전).
  const rules = allConfig.filter((e) => {
    const k = keyParts(e.key);
    return k.section === "url" && k.sub !== null && (k.name === "insteadof" || k.name === "pushinsteadof") && e.value !== null && e.value !== "" && rawUrl.startsWith(e.value);
  });
  if (rules.length > 0) throw new Refusal("PUSH_URL_UNCLEAR", "push 주소에 insteadOf 규칙이 한 번 더 걸려 실제로 갈 곳을 하나로 정할 수 없어요 - 터미널에서 `git push` 로 올려 주세요");
  return { top, ctx, remote, rawUrl, url: mask(stripUrlCredentials(rawUrl)), dstRef, localRef, sha, mask };
}

/** 주소 판정이 따르는 플랫폼 - git 의 로컬/scp 꼴 판정은 Windows 에서만 드라이브 문자(`C:`)와 `\\` 를 경로로 본다. */
export type PathPlatform = "win32" | "posix";
export const hostPlatform = (): PathPlatform => (process.platform === "win32" ? "win32" : "posix");

/**
 * 주소가 로컬 경로인가 - 스킴(`x://`)도 scp 꼴(`[사용자@]호스트:경로`, 첫 경로 구분자 앞에 `:`)도 아니면.
 * Windows: 드라이브 경로(`C:\\…`·`C:/…`)는 로컬, 구분자는 `/`·`\\` 둘 다. POSIX: 구분자는 `/` 하나 - `c:/srv/r.git` 은 호스트 c 의 scp 꼴 원격이다.
 */
export function isLocalPath(url: string, platform: PathPlatform = hostPlatform()): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(url)) return false;
  const win = platform === "win32";
  if (win && /^[A-Za-z]:[\\/]/.test(url)) return true;
  const colon = url.indexOf(":");
  const slash = win ? url.search(/[\\/]/) : url.indexOf("/");
  return colon < 0 || (slash >= 0 && slash < colon);
}

/** 상대 로컬 경로면 실제 저장소 최상위 기준 절대 경로로(그 플랫폼의 path 구현). 그 밖(원격 주소·절대 경로)은 그대로. */
export function pinLocalPath(url: string, top: string, platform: PathPlatform = hostPlatform()): string {
  const path = platform === "win32" ? win32Path : posixPath;
  return isLocalPath(url, platform) && !path.isAbsolute(url) ? path.resolve(top, url) : url;
}

/** Windows 드라이브 상대 경로(`C:x` - 드라이브는 있고 구분자 없음)는 어느 폴더 기준인지 프로세스마다 달라 하나로 고정할 수 없다. */
export const driveRelative = (url: string, platform: PathPlatform = hostPlatform()): boolean => platform === "win32" && /^[A-Za-z]:(?![\\/])/.test(url);

/** 같은 무엇·어디로인가 - push 직전 재계산과 미리 보기 계산을 비교한다. 원문 주소까지 같아야 한다. */
const sameFacts = (a: Facts, b: Facts): boolean => a.sha === b.sha && a.localRef === b.localRef && a.remote === b.remote && a.dstRef === b.dstRef && a.rawUrl === b.rawUrl && a.url === b.url;

/** 지금 상태로 push 계획을 세운다. 규칙상 못 하면 Refusal(코드·이유) - 이유 글에는 가린 값만 넣는다. */
async function planPush(app: App, projectId: string, path: string): Promise<Plan> {
  const f = await readFacts(app, projectId, path);
  if (!(await gitSupportsConfigEnv(f.top))) throw new Refusal("GIT_TOO_OLD", "이 PC 의 git 이 너무 오래됐어요. 2.31 이상이 필요해요. 검증한 주소로만 보내는 방법을 쓸 수 없어서 push 하지 않아요. 터미널에서 `git push` 로 올려 주세요");
  const pin = { name: `orbit-push-${randomBytes(6).toString("hex")}`, url: f.rawUrl };

  // ④ 원격이 앞서 있는가 - push 전에 **push 대상 주소**의 브랜치 끝을 읽는다(fetch 주소가 아니라 같은 일회용 원격으로, 깨끗한 임시 저장소에서).
  const ls = await withCleanRepo(f.top, (clean) => netGit(clean, ["ls-remote", pin.name, f.dstRef], pin));
  if (ls.timedOut) throw new Refusal("REMOTE_UNREADABLE", "원격을 읽다 시간이 초과됐어요");
  if (ls.exitCode !== 0) throw new Refusal(AUTH_FAIL.test(ls.stderr) ? "AUTH_FAILED" : "REMOTE_UNREADABLE", AUTH_FAIL.test(ls.stderr) ? AUTH_HINT : `원격을 읽지 못했어요: ${maskedShort(ls.stderr, f.mask, 300)}`);
  const hit = lines(ls.stdout).map((l) => l.split(/\s+/)).filter((p) => p[1] === f.dstRef);
  if (hit.length > 1 || (hit[0] !== undefined && !OID.test(hit[0][0] ?? ""))) throw new Refusal("REMOTE_UNREADABLE", "원격 브랜치 끝을 읽지 못했어요");
  const remoteOid = hit[0]?.[0] ?? null;
  let upToDate = false;
  if (remoteOid === f.sha) upToDate = true;
  else if (remoteOid !== null) {
    const have = (await tryGit(f.top, ["cat-file", "-e", `${remoteOid}^{commit}`])).status === 0;
    if (!have || (await isAncestor(f.top, remoteOid, f.sha)) !== true) throw new Refusal("REMOTE_AHEAD", AHEAD);
  }
  // ⑤ git-lfs - Orbit 은 훅을 끄고 올리므로 LFS 객체가 빠진다. 올릴 범위(원격 끝..sha)로 판단한다.
  if (!upToDate && (await lfsInUse(f.top, f.sha, remoteOid))) throw new Refusal("LFS_NOT_SUPPORTED", LFS_HINT);
  // 지문은 원문 주소의 해시까지 묶는다(같은 호스트라도 다른 저장소·다른 자격이면 다르다). 원문은 응답에 내지 않는다.
  const viewHash = `sha256:${sha256(JSON.stringify({ v: 1, remote: f.remote, url: f.url, rawUrl: sha256(f.rawUrl), branch: f.dstRef, sha: f.sha, remoteOid }))}`;
  return { ...f, remoteOid, upToDate, viewHash, pin };
}

/** 글 속 주소의 자격 정보도 지운다(git 출력이 주소를 되풀이할 때). */
const stripCredsInText = (s: string): string => s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, "$1");

/** 미리 보기 - 무엇을 어디로 올릴지와 그 지문. 사람만(같은 권한 검사), 규칙상 못 하면 state "refused" 와 이유. */
export async function previewPush(app: App, req: { projectId: string; path: string; person: Person; via: Via }): Promise<PushPreview> {
  mustBeHuman(app, req.person, req.projectId, req.via, "원격 push 미리 보기");
  try {
    const p = await planPush(app, req.projectId, req.path);
    return { ok: true, state: p.upToDate ? "up-to-date" : "ready", code: null, reason: p.upToDate ? "이미 올라가 있어요" : null, remote: p.remote, url: p.url, branch: p.dstRef, localBranch: p.localRef, sha: p.sha, remoteOid: p.remoteOid, viewHash: p.viewHash };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return { ok: false, state: "refused", code: e.code, reason: e.message, remote: null, url: null, branch: null, localBranch: null, sha: null, remoteOid: null, viewHash: null };
  }
}

/**
 * 원격 추적 가지(#242) - 보통 `git push` 는 성공하면 refs/remotes/<원격>/<가지> 를 올린 commit 으로 바꾼다. Orbit 은 깨끗한 임시 저장소에서
 * push 해 사용자 저장소 ref 가 그대로였고, 배포 카드가 그 ref 만 보고 "원격에 없는 커밋"으로 막았다. git 처럼 fetch 규칙이 기본 꼴
 * (`refs/heads/*:refs/remotes/<원격>/*`)일 때만 그 ref 를 쓴다. 동기(쓰기와 기록을 한 구간에).
 */
type Tracking = { ref: string; before: string } | { ref: null; why: string };
function trackingBefore(top: string, remote: string, dstRef: string, oidLen: number): Tracking {
  const fetch = tryGitSync(top, ["config", "--get-all", `remote.${remote}.fetch`]);
  const std = `refs/heads/*:refs/remotes/${remote}/*`;
  if (fetch.status !== 0 || !lines(fetch.stdout).some((l) => l.replace(/^\+/, "") === std)) return { ref: null, why: "fetch-refspec" };
  const ref = `refs/remotes/${remote}/${dstRef.slice("refs/heads/".length)}`;
  // 심볼릭 ref 면 따라가서 가리키는 가지(로컬 가지일 수도)를 바꾸게 된다 - 건드리지 않는다(Codex 리뷰).
  if (tryGitSync(top, ["symbolic-ref", "--quiet", ref]).status === 0) return { ref: null, why: "symbolic" };
  const cur = tryGitSync(top, ["rev-parse", "--verify", "--quiet", ref]);
  const before = cur.status === 0 ? cur.stdout.trim() : "0".repeat(oidLen);
  return OID.test(before) || /^0+$/.test(before) ? { ref, before } : { ref: null, why: "unreadable" };
}
/** push 가 끝난 뒤 - 읽어 둔 옛값 그대로일 때만 올린 commit 으로(update-ref 옛값 비교). 그 사이 사람이 바꿨으면 덮지 않는다. */
function updateTracking(top: string, t: Tracking, sha: string): string {
  if (t.ref === null) return `skipped:${t.why}`;
  if (t.before === sha) return "unchanged";
  // push 하는 사이 심볼릭으로 바뀌었으면 옛값 비교가 가리키는 commit 으로 통과해 심볼릭 ref 를 일반 ref 로 덮는다 - 쓰기 직전 다시 본다(Codex 리뷰).
  if (tryGitSync(top, ["symbolic-ref", "--quiet", t.ref]).status === 0) return "moved";
  // 저장소에 심긴 reference-transaction 훅이 내 권한으로 돌지 않게 빈 훅 폴더를 준다(머지 게이트와 같은 방법). --no-deref: 그 사이
  // 심볼릭으로 바뀌었어도 가리키는 가지는 건드리지 않는다.
  const noHooks = mkdtempSync(join(tmpdir(), "orbit-push-nohooks-"));
  try {
    return tryGitSync(top, ["update-ref", "--no-deref", "-m", "orbit push", t.ref, sha, t.before], { configs: [`core.hooksPath=${noHooks}`] }).status === 0 ? "updated" : "moved";
  } finally {
    rmSync(noHooks, { recursive: true, force: true });
  }
}

const inFlight = new Set<string>();
const CONFLICT_CODES = new Set(["BRANCH_MOVED", "REMOTE_AHEAD", "VIEW_CHANGED", "PUSH_IN_PROGRESS"]);
const UNAVAILABLE_CODES = new Set(["REMOTE_UNREADABLE", "AUTH_FAILED", "PUSH_FAILED"]);
const errCode = (code: string): ErrorCode => (CONFLICT_CODES.has(code) ? "CONFLICT" : UNAVAILABLE_CODES.has(code) ? "UNAVAILABLE" : "HOLD");

/**
 * push - 사람이 본 미리 보기(viewHash)가 지금 다시 계산한 것과 같을 때만. 요청에서 원격·브랜치·옵션을 받지 않는다.
 * 순서: 권한 → 같은 저장소 push 진행 중이면 거절 → 계획 다시(원격 끝 다시 읽기) → viewHash 비교 → 권한·승인 재확인 → git push(60초 상한).
 */
export async function pushNow(app: App, req: { projectId: string; path: string; person: Person; via: Via; viewHash: unknown }): Promise<PushResult> {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "원격 push");
  if (typeof req.viewHash !== "string" || !HASH.test(req.viewHash)) throw new OrbitError("BAD_INPUT", "미리 보기에서 본 지문(viewHash)이 없어요 - 먼저 미리 보기를 여세요");
  const seen = req.viewHash;
  const ctx0 = await readCtx(app, req.projectId, req.path);
  const subject = `repo:${ctx0.repo.rootCommit}`;
  const refuse = (code: string, reason: string, extra: Record<string, unknown> = {}): never => {
    audit(app, `person:${person.id}`, "merge.push.refused", subject, { projectId: req.projectId, code, channel: req.via.channel, ...extra });
    throw new OrbitError(errCode(code), `${code}: ${reason}`);
  };
  const key = normalizePath(ctx0.store.dir);
  if (inFlight.has(key)) return refuse("PUSH_IN_PROGRESS", "이 저장소에 push 가 이미 진행 중이에요 - 끝난 뒤 다시 보세요");
  inFlight.add(key);
  try {
    let p: Plan;
    try { p = await planPush(app, req.projectId, req.path); }
    catch (e) {
      if (e instanceof Refusal) return refuse(e.code, e.message);
      throw e;
    }
    const where = { branch: p.dstRef, localBranch: p.localRef, remote: p.remote, url: p.url, sha: p.sha };
    if (p.viewHash !== seen) return refuse("VIEW_CHANGED", "미리 보기를 연 뒤 push 할 곳이나 commit 이 바뀌었어요 - 미리 보기를 다시 열어 주세요", where);
    if (p.upToDate) {
      const tracking = updateTracking(p.top, trackingBefore(p.top, p.remote, p.dstRef, p.sha.length), p.sha);
      audit(app, `person:${person.id}`, "merge.push", subject, { projectId: req.projectId, ...where, pushed: false, tracking, channel: req.via.channel });
      return { state: "up-to-date", remote: p.remote, url: p.url, branch: p.dstRef, sha: p.sha, viewHash: p.viewHash };
    }
    // 띄우기 직전 - 무엇을·어디로를 네트워크 없이 전부 다시 계산해 미리 보기 때와 같은지 본다(원격 끝 읽기 동안 브랜치·pushurl 이 바뀌었을 수 있다).
    // 깨끗한 임시 저장소를 먼저 만든다(실제 저장소 설정·훅·info 를 읽지 않는 자리). 만들다 못 하면 거절.
    try {
      return await withCleanRepo(p.top, async (clean): Promise<PushResult> => {
        pushSpawns.beforePush?.();
        let again: Facts;
        try { again = await readFacts(app, req.projectId, req.path); }
        catch (e) {
          if (e instanceof Refusal) return refuse(e.code, e.message, where);
          throw e;
        }
        if (!sameFacts(p, again)) return refuse("VIEW_CHANGED", "미리 보기 뒤 브랜치·원격·주소가 바뀌었어요 - push 하지 않았어요. 다시 미리 보기를 여세요", where);
        const track = trackingBefore(p.top, p.remote, p.dstRef, p.sha.length); // push 직전 값 - 끝난 뒤 이 값일 때만 바꾼다
        // 권한·저장소 승인 재확인 - 여기부터 push 자식을 띄울 때까지 await 가 없다(임시 저장소는 이미 만들었다).
        mustBeHuman(app, req.person, req.projectId, req.via, "원격 push");
        if (!contextApproved(p.ctx, app.home)) return refuse("NOT_APPROVED", "저장소 승인이 철회됐어요", where);
        // 강제·삭제·태그·mirror 없음. 설정의 push.followTags·submodule 재귀도 끈다. refspec 은 검사한 commit id → refs/heads/… 하나.
        // 원격은 미리 보기에서 검증한 주소 하나만 가진 일회용 이름이고, 깨끗한 임시 저장소에서 돈다(실제 저장소 설정을 읽지 않는다).
        const r = await netGit(clean, ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", p.pin.name, `${p.sha}:${p.dstRef}`], p.pin);
        if (r.timedOut) return refuse("PUSH_TIMEOUT", "시간이 초과됐어요, 올라갔는지는 원격에서 확인하세요", where);
        const out = `${r.stdout}\n${r.stderr}`;
        // --porcelain: "<flag>\t<src>:<dst>\t<요약>" - flag 는 공백(빨리 감기)·*(새 브랜치)·=(이미 같음)만 성공. 종료 코드 0 만으로 치지 않는다.
        const raw = r.stdout.split(/\r?\n/).find((l) => l.split("\t")[1]?.endsWith(`:${p.dstRef}`));
        const flag = raw === undefined ? null : raw.charAt(0);
        if (r.exitCode !== 0 || flag === null || !(flag === " " || flag === "*" || flag === "=")) {
          // "!" = 원격이 거부한 줄. 요약 칸(세 번째)의 사유로 나눈다 - 앞서 있음만 REMOTE_AHEAD, 그 밖은 REMOTE_REJECTED(가린 사유 한 줄).
          if (flag === "!") {
            const why = raw?.split("\t").slice(2).join(" ").trim() ?? "";
            if (NON_FF.test(why)) return refuse("REMOTE_AHEAD", AHEAD, where);
            return refuse("REMOTE_REJECTED", `${REJECTED}: ${maskedShort(why || r.stderr, p.mask, 200, true) || "사유 없음"}`, where);
          }
          if (AUTH_FAIL.test(out)) return refuse("AUTH_FAILED", AUTH_HINT, where);
          if (NON_FF.test(out)) return refuse("REMOTE_AHEAD", AHEAD, where);
          return refuse("PUSH_FAILED", `push 하지 못했어요: ${maskedShort(r.stderr || r.stdout, p.mask, 300)}`, where);
        }
        const tracking = updateTracking(p.top, track, p.sha);
        audit(app, `person:${person.id}`, "merge.push", subject, { projectId: req.projectId, ...where, pushed: flag !== "=", tracking, channel: req.via.channel });
        app.bus.emit("merge", { id: p.sha, projectId: req.projectId });
        return { state: flag === "=" ? "up-to-date" : "pushed", remote: p.remote, url: p.url, branch: p.dstRef, sha: p.sha, viewHash: p.viewHash };
      });
    } catch (e) {
      if (e instanceof Refusal) return refuse(e.code, e.message, where);
      throw e;
    }
  } finally {
    inFlight.delete(key);
  }
}
