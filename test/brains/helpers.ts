// 두뇌 테스트 도우미 — 임시 폴더·가짜 CLI 실행 파일·프로필·앱을 만든다. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
// 임시 폴더는 이 파일이 만든 것만 지운다(이름 패턴·시각으로 남의 폴더를 지우지 않는다).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type App, makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import type { BrainProfile } from "../../src/brains/types.ts";

export const FAKE_CLI = fileURLToPath(new URL("./fake-brain-cli.mjs", import.meta.url));
export const FAKE_HERMES = fileURLToPath(new URL("./fake-hermes-cli.mjs", import.meta.url));

const made: string[] = [];

export function tmpDir(prefix = "orbit-brain-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

export function cleanupDirs(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/**
 * 가짜 CLI 를 부르는 실행 파일을 dir 에 만들고 절대 경로를 돌려준다(Windows 는 .cmd, 그 밖은 sh).
 * mode 를 주면 실행 파일에 박는다(읽기 전용 확인 시험처럼 지시를 Orbit 이 쓸 때) — 그 모드로 돌고 작업공간에 seen.json 을 쓰지 않는다.
 */
export function fakeCli(dir: string, flavor: "claude" | "codex", mode?: string): string {
  const tag = mode === undefined ? flavor : `${flavor}:${mode}`;
  const name = mode === undefined ? `fake-${flavor}` : `fake-${flavor}-${mode}`;
  if (process.platform === "win32") {
    const p = join(dir, `${name}.cmd`);
    writeFileSync(p, `@"${process.execPath}" "${FAKE_CLI}" ${tag} %*\r\n`);
    return p;
  }
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" ${tag} "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

/** 가짜 hermes(fake-hermes-cli.mjs)를 부르는 실행 파일을 dir 에 만들고 절대 경로를 돌려준다(Windows 는 .cmd, 그 밖은 sh). */
export function fakeHermes(dir: string): string {
  if (process.platform === "win32") {
    const p = join(dir, "fake-hermes.cmd");
    writeFileSync(p, `@"${process.execPath}" "${FAKE_HERMES}" %*\r\n`);
    return p;
  }
  const p = join(dir, "fake-hermes");
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_HERMES}" "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

export type Seen = { flavor: string; mode: string; argv: string[]; stdin: string; envKeys: string[]; marks: Record<string, string | null> };

export function readSeen(cwd: string): Seen {
  return JSON.parse(readFileSync(join(cwd, "seen.json"), "utf8")) as Seen;
}

/** parseProfile 를 거치지 않은 프로필(시간 제한을 1초처럼 짧게 줄 때). */
export function profile(o: Partial<BrainProfile> = {}): BrainProfile {
  return {
    name: "t",
    kind: "claude-code",
    label: "t",
    model: null,
    cli: null,
    envAllow: [],
    permission: "read-only",
    timeoutSec: 60,
    inactivitySec: 30,
    location: "local",
    options: {},
    builtin: false,
    ...o,
  };
}

export function memApp(env: NodeJS.ProcessEnv = process.env, now?: () => Date): App {
  return makeApp({ home: "unused-home", db: openDb(":memory:"), env, now });
}

/** 부모 환경에 섞어 둘 가짜 토큰들(모두 가짜 값). */
export const FAKE_SECRETS: Readonly<Record<string, string>> = {
  GH_TOKEN: "gho_fakefakefakefakefakefake0123456789",
  GITHUB_TOKEN: "ghp_fakefakefakefakefakefake0123456789",
  ANTHROPIC_API_KEY: "sk-ant-fake-0123456789abcdefghijklmnop",
  OPENAI_API_KEY: "sk-proj-fake-0123456789abcdefghijklmnop",
  AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMIfakeK7MDENGbPxRfiCYEXAMPLE",
  AWS_ACCESS_KEY_ID: "AKIAFAKEFAKEFAKE0123",
  NPM_TOKEN: "npm_fakefakefakefakefakefake012345",
  GITLAB_TOKEN: "glpat-fakefakefakefake0123",
  ORBIT_SESSION_SECRET: "orbit-fake-session-secret-value",
  DATABASE_URL: "postgres://user:pw@db.invalid/x",
};
