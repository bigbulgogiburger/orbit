// 데몬 밖(CLI)에서 데몬을 찾고 로그인 링크를 만든다.
import { userInfo } from "node:os";
import type { App } from "../core/app.ts";
import { type Person, ensurePerson, listPeople, personByName } from "../org/projects.ts";
import { pidAlive } from "../org/runs.ts";
import { mintLoginToken } from "../web/auth.ts";
import { LOGIN_PATH, LOGIN_TOKEN_PARAM } from "../core/auth-secrets.ts";
import { type DaemonInfo, readDaemonFile } from "./daemon.ts";

/** 떠 있는 데몬 — daemon.json 의 pid 가 살아 있고 /healthz 가 같은 bootId 로 답할 때만. */
export async function runningDaemon(home: string): Promise<DaemonInfo | null> {
  const info = readDaemonFile(home);
  if (info === null || !pidAlive(info.pid)) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${info.port}/healthz`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const v = (await r.json()) as { bootId?: unknown };
    return v.bootId === info.bootId ? info : null;
  } catch {
    return null;
  }
}

/** 이 PC 의 사람 — 이름을 주면 그 사람(없으면 거절), 안 주면 owner(아무도 없으면 OS 사용자 이름으로 owner 를 만든다). */
export function localPerson(app: App, name?: string): Person {
  if (name !== undefined) {
    const p = personByName(app, name);
    if (p === null) throw new Error(`없는 사람: ${name} - 먼저 웹이나 'orbit person add' 로 추가하세요`);
    return p;
  }
  const owner = listPeople(app).find((p) => p.role === "owner");
  if (owner !== undefined) return owner;
  let os = "me";
  try {
    os = userInfo().username.replace(/[^\p{L}\p{N}._-]/gu, "").slice(0, 40) || "me";
  } catch {
    /* 기본 이름 */
  }
  return ensurePerson(app, os);
}

export function loginLink(app: App, info: DaemonInfo, person: Person): string {
  return `${info.url}${LOGIN_PATH}?${LOGIN_TOKEN_PARAM}=${mintLoginToken(app, person.id)}`;
}
