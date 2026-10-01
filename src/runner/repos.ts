// 승인한 repo 목록. 정책의 명령은 내 PC 에서 실행되는 코드라서, 승인한 저장소에서만 돌린다.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { RepoIdentity } from "../contract/types.ts";
import { atomicWrite } from "./fsx.ts";
import { remoteUrl, resolveCommit, rootCommit, toplevel } from "./git.ts";

export type ApprovedRepo = { rootCommit: string; localName: string; path: string; hostUrl: string | null; approvedAt: string };
export type OrbitConfig = { schemaVersion: 0; repos: ApprovedRepo[] };

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const configPath = (home: string): string => join(home, "config.json");

/** 같은 폴더를 같은 글자로 비교하려고 실제 경로로 풀고(Windows 는 소문자) 끝 구분자를 뺀다. */
export function normalizePath(p: string): string {
  let r = resolve(p);
  try {
    r = realpathSync(r);
  } catch {
    // 없는 경로는 그대로 비교한다.
  }
  return process.platform === "win32" ? r.toLowerCase() : r;
}

function parseConfig(text: string): OrbitConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError("설정 파일이 JSON 이 아니다");
  }
  const o = raw as { schemaVersion?: unknown; repos?: unknown };
  if (typeof raw !== "object" || raw === null || o.schemaVersion !== 0 || !Array.isArray(o.repos)) {
    throw new ConfigError("설정 파일 모양이 틀렸다(schemaVersion 0, repos 배열)");
  }
  const repos = o.repos.map((r: unknown, i: number): ApprovedRepo => {
    const x = r as Record<string, unknown>;
    const ok =
      typeof r === "object" &&
      r !== null &&
      typeof x.rootCommit === "string" &&
      OID_RE.test(x.rootCommit) &&
      typeof x.localName === "string" &&
      x.localName !== "" &&
      typeof x.path === "string" &&
      x.path !== "" &&
      (x.hostUrl === null || typeof x.hostUrl === "string") &&
      typeof x.approvedAt === "string";
    if (!ok) throw new ConfigError(`설정 파일 repos[${i}] 모양이 틀렸다`);
    return { rootCommit: x.rootCommit as string, localName: x.localName as string, path: x.path as string, hostUrl: x.hostUrl as string | null, approvedAt: x.approvedAt as string };
  });
  return { schemaVersion: 0, repos };
}

export function readConfig(home: string): OrbitConfig {
  const file = configPath(home);
  if (!existsSync(file)) return { schemaVersion: 0, repos: [] };
  return parseConfig(readFileSync(file, "utf8"));
}

export function approveRepo(opts: { home: string; repoDir: string; name?: string; now: Date }): ApprovedRepo {
  const top = toplevel(opts.repoDir);
  const head = resolveCommit(top, "HEAD");
  if (head === null) throw new ConfigError("커밋이 하나도 없는 저장소는 승인할 수 없다");
  const entry: ApprovedRepo = {
    rootCommit: rootCommit(top, head),
    localName: opts.name !== undefined && opts.name !== "" ? opts.name : basename(top),
    path: top,
    hostUrl: remoteUrl(top),
    approvedAt: opts.now.toISOString(),
  };
  const config = readConfig(opts.home);
  const key = normalizePath(top);
  const repos = config.repos.filter((r) => !(r.rootCommit === entry.rootCommit && normalizePath(r.path) === key));
  repos.push(entry);
  atomicWrite(configPath(opts.home), `${JSON.stringify({ schemaVersion: 0, repos }, null, 2)}\n`);
  return entry;
}

export function findApproved(config: OrbitConfig, rootCommit: string, topPath: string): ApprovedRepo | undefined {
  const key = normalizePath(topPath);
  return config.repos.find((r) => r.rootCommit === rootCommit && normalizePath(r.path) === key);
}

export const identityOf = (a: ApprovedRepo): RepoIdentity => ({ rootCommit: a.rootCommit, localName: a.localName, hostUrl: a.hostUrl });
