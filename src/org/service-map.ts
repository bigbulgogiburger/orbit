// 서비스 지도(#476) - 저장소마다 기본 branch 끝 commit 의 `.orbit/service.json` 을 git 객체에서 읽는다(작업 사본 파일은 열지 않는다, R15).
// 파일이 없으면 빈칸, 깨짐 · 너무 큼 · 모양 틀림은 던지지 않고 problem 한 줄(R11). 서버 카탈로그는 없다 - 저장소 안 파일 하나가 원본.
// git 은 비동기로만 부른다(API 핸들러가 부른다 - 동기 git 금지).
import type { App } from "../core/app.ts";
import { orbitAuthMasker } from "../core/auth-secrets.ts";
import { text } from "../core/errors.ts";
import { resolveCommitAsync, tryGitAsync } from "../runner/git.ts";
import { getProject, repoBranch } from "./projects.ts";

export const SERVICE_FILE = ".orbit/service.json";
/** 파일 크기 상한(바이트) - 넘으면 읽지 않고 problem. */
export const SERVICE_FILE_MAX = 16 * 1024;
const LIST_MAX = 50;

export type ServiceInfo = { name: string; provides: string[]; consumes: string[]; deployTarget?: string };
export type ServiceRow = {
  root: string;
  repoName: string;
  branch: string;
  /** 읽은 commit(기본 branch 끝). branch 를 못 찾으면 null. */
  commit: string | null;
  service: ServiceInfo | null;
  problem: string | null;
};

export const SERVICE_TEXT = {
  noBranch: "기본 branch 를 찾지 못해 서비스 지도를 읽지 못했어요. 저장소의 기본 branch 를 확인해 주세요",
  unreadable: "서비스 지도 파일을 읽지 못했어요. 잠시 뒤 다시 읽어 주세요",
  tooBig: "서비스 지도 파일이 16KB 보다 커서 읽지 않았어요",
  notFile: "서비스 지도 자리에 파일이 아닌 것이 있어요",
  badJson: "서비스 지도 파일이 JSON 이 아니에요. 파일 모양을 확인해 주세요",
  badShape: "서비스 지도 파일의 모양이 달라요. name · provides · consumes 칸을 확인해 주세요",
} as const;

class Shape extends Error {}

/** 글자 배열 칸 - 없으면 빈 목록, 있으면 글자 배열(최대 50개 · 각 200자). */
function list(v: unknown, what: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > LIST_MAX) throw new Shape(what);
  return v.map((x) => text(x, what, { max: 200 }));
}

/** 파일 본문 → 서비스 정보. 모양이 틀리면 Shape, JSON 이 아니면 SyntaxError 를 던진다(부르는 쪽이 problem 으로 바꾼다). */
export function parseServiceFile(raw: string): ServiceInfo {
  const v: unknown = JSON.parse(raw.replace(/^﻿/, ""));
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Shape("root");
  const o = v as Record<string, unknown>;
  try {
    const name = text(o.name, "name", { max: 80 });
    const provides = list(o.provides, "provides");
    const consumes = list(o.consumes, "consumes");
    const deployTarget = o.deployTarget === undefined || o.deployTarget === null ? undefined : text(o.deployTarget, "deployTarget", { max: 80 });
    return { name, provides, consumes, ...(deployTarget === undefined ? {} : { deployTarget }) };
  } catch (e) {
    if (e instanceof Shape) throw e;
    throw new Shape("field"); // text() 의 BAD_INPUT 도 모양 틀림이다
  }
}

/** `git ls-tree -l` 한 줄 → 종류 · oid · 크기. 없으면 null. */
function entryOf(out: string): { type: string; oid: string; size: number | null } | null {
  const line = out.split("\n").find((l) => l.trim() !== "");
  if (line === undefined) return null;
  const m = /^\d+ (\w+) ([0-9a-f]{40,64})\s+(-|\d+)\t/.exec(line);
  if (m === null) throw new Error("ls-tree");
  return { type: m[1]!, oid: m[2]!, size: m[3] === "-" ? null : Number(m[3]) };
}

async function readRow(path: string, commit: string): Promise<Pick<ServiceRow, "service" | "problem">> {
  try {
    const ls = await tryGitAsync(path, ["ls-tree", "--full-tree", "-l", commit, SERVICE_FILE]);
    if (ls.status !== 0) return { service: null, problem: SERVICE_TEXT.unreadable };
    const entry = entryOf(ls.stdout);
    if (entry === null) return { service: null, problem: null }; // 파일 없음 = 빈칸
    if (entry.type !== "blob") return { service: null, problem: SERVICE_TEXT.notFile };
    // 크기는 본문을 읽기 전에 잰다 - 큰 파일을 메모리로 가져오지 않는다.
    if (entry.size === null || entry.size > SERVICE_FILE_MAX) return { service: null, problem: SERVICE_TEXT.tooBig };
    const blob = await tryGitAsync(path, ["cat-file", "blob", entry.oid]);
    if (blob.status !== 0) return { service: null, problem: SERVICE_TEXT.unreadable };
    try {
      return { service: parseServiceFile(blob.stdout), problem: null };
    } catch (e) {
      return { service: null, problem: e instanceof SyntaxError ? SERVICE_TEXT.badJson : SERVICE_TEXT.badShape };
    }
  } catch {
    return { service: null, problem: SERVICE_TEXT.unreadable };
  }
}

/** 프로젝트 저장소마다 서비스 줄 하나(붙인 순서). 던지지 않는다 - 저장소 하나를 못 읽어도 나머지는 보인다. */
export async function serviceMap(app: App, projectId: string): Promise<ServiceRow[]> {
  const p = getProject(app, projectId);
  const mask = orbitAuthMasker(app);
  const out: ServiceRow[] = [];
  for (const repo of p.repos) {
    const branch = repoBranch(p, repo);
    let commit: string | null = null;
    try {
      commit = await resolveCommitAsync(repo.path, `refs/heads/${branch}`);
    } catch {
      commit = null;
    }
    const base = { root: repo.rootCommit, repoName: repo.name, branch, commit };
    if (commit === null) {
      out.push({ ...base, service: null, problem: SERVICE_TEXT.noBranch });
      continue;
    }
    const r = await readRow(repo.path, commit);
    const service = r.service === null ? null : {
      name: mask(r.service.name), provides: r.service.provides.map(mask), consumes: r.service.consumes.map(mask),
      ...(r.service.deployTarget === undefined ? {} : { deployTarget: mask(r.service.deployTarget) }),
    };
    out.push({ ...base, service, problem: r.problem });
  }
  return out;
}
