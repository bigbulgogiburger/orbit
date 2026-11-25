// 실행 장소 모듈(ORB-33) — 읽히는 순간 끼우는 지점에 자기를 등록한다(다른 기능 모듈을 import 하지 않는다).
//  · 검사 감싸개(registerCheckWrapper): 실행 장소가 docker 인 프로젝트의 검사는 컨테이너 안에서 돈다(늘 --network none). ssh·local·모르는 장소는 감싸지 않는다(이 PC) —
//    그때 격리 판정도 0 이라 하트비트의 무인 실행이 열리지 않는다. 설정된 docker context 가 원격 엔진이면 이 PC 로 넘어가지 않고 HOLD(#41).
//  · 장소 이름 검사(registerLocationCheck): 프로젝트에 없는 장소 이름을 고르면 400.
//  · 두뇌 감싸개(registerLocationWrapper): BrainProfile.location 이 docker·ssh 면 두뇌 명령을 그 장소용으로 바꾼다. 모르는 장소면 HOLD.
//    docker 는 작업공간의 .git 을 넘기기 전에 확인하고(seal.ts — .git 이 아예 없는 빈 작업공간은 그대로 넘기고 끝난 뒤 .git 이 생겼는지 본다),
//    CLI 지시 파일은 그 파일만 든 폴더를 /orbit-q 로 읽기 전용으로 붙인다. 끝나면 컨테이너를 지운 뒤 .git 이 그대로인지 본다 —
//    못 지웠으면 공급자가 멈췄는지 모름, .git 이 바뀌었으면 결과를 믿지 않는다.
//    ssh 는 세션(ssh.ts)이 원격 worktree 를 만들고·지시 파일을 옮기고·끝나면 바뀐 것을 작업 폴더로 가져온다 — 위임은 따로 알 것 없이 이 길로 간다(#41).
//    끊겨 끝난 실행(시간 초과·무활동·중단)이면 원격이 멈췄는지 모른다.
import { copyFileSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { registerLocationWrapper } from "../brains/index.ts";
import { OrbitError } from "../core/errors.ts";
import { assertActive, runForApp } from "../core/drain.ts";
import { registerCheckWrapper, registerLocationCheck, registerLocationEngine } from "../core/hooks.ts";
import { lastLocationDoctor } from "./doctor.ts";
import { resolveExecutable, runArgv } from "../runner/proc.ts";
import { childEnv, outputMasker, secretValues } from "../runner/secrets.ts";
import { outputMask } from "./output.ts";
import { type GitSeal, containerName, removeContainer, sealBroken, sealGit } from "./seal.ts";
import { sshSession } from "./ssh.ts";
import { findLocation, isolatedRows, locationOfProject } from "./store.ts";
import { QUERY_MOUNT, contextInspectArgs, dockerCheckWrap, dockerHead, engineProblem, wrapCommand } from "./wrap.ts";

/** 지시 파일 하나의 상한 — 그 파일만 컨테이너에 붙인다. */
const STAGE_BYTES = 8 * 1024 * 1024;
const STAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** 설정된 context 의 엔진이 이 PC 인지 지금 본다(15초 제한) — 문제(없으면 null). 엔진 메타데이터만 읽는 로컬 명령이라 데몬에 닿지 않는다. */
async function engineAt(exe: string, context: string, env: Record<string, string>, values: readonly string[]): Promise<string | null> {
  const r = await runArgv(exe, contextInspectArgs(context), { cwd: tmpdir(), env, timeoutSec: 15, maxBytes: 64 * 1024 });
  return engineProblem(context, { ok: r.started && !r.timedOut && r.exitCode === 0, stdout: r.stdout, stderr: r.stderr }, outputMask(r, values));
}

registerCheckWrapper((app, projectId) => {
  assertActive(app);
  const loc = locationOfProject(app, projectId);
  if (loc !== null && loc.kind === "docker") {
    const env = childEnv(app.env);
    const values = secretValues(app.env);
    // 원격 엔진(context)이면 이 PC 책상을 붙일 수 없다 — 빈 폴더에서 검사가 "통과"하는 길을 막는다. context 가 없으면 default(이 PC)라 묻지 않는다.
    const context = loc.config.context;
    const exe = context === null ? "docker" : resolveExecutable("docker", env);
    if (exe === null) throw new OrbitError("HOLD", "이 PC에서 docker 실행 파일을 찾지 못했어요. 실행 환경에서 「연결 확인」을 눌러 주세요.");
    const wrap = dockerCheckWrap(loc, env, "docker", outputMasker(values));
    if (context === null) return wrap;
    // 엔진 확인은 prepare 에서 비동기로 한 번만 — 감싸개를 고르는 덩어리(트랜잭션) 밖에서, 데몬 스레드를 막지 않게(#59).
    // prepare 를 건너뛰고 감싸개를 불러도 첫 명령 전에 같은 확인을 기다린다(실패면 던진다).
    let ready: Promise<void> | null = null;
    const prepare = (): Promise<void> =>
      (ready ??= runForApp(app, () => engineAt(exe, context, env, values)).then((problem) => {
        if (problem !== null) throw new OrbitError("HOLD", problem);
      }));
    return Object.assign(async (c: { run: string; cwd: string }) => {
      await prepare();
      return wrap(c);
    }, { prepare });
  }
  // 표의 줄은 격리라고 말하는데(하트비트가 무인 실행을 열 수 있는데) 읽을 수 없는 줄이면 이 PC 로 넘어가 돌지 않는다.
  if (loc === null && isolatedRows(app, projectId)) throw new OrbitError("HOLD", "실행 환경 설정을 읽지 못했어요 - 격리 실행 환경 대신 이 PC 에서 검사하지 않아요");
  return undefined;
});

// 그 장소(docker)의 마지막 검진이 엔진에 닿았는가 — 지금 설정에서 나온 결과만(lastLocationDoctor), 없으면 null(ORB-301).
registerLocationEngine((app, name) => {
  const loc = findLocation(app, name);
  if (loc === null || loc.kind !== "docker") return null;
  return lastLocationDoctor(app, loc)?.ok ?? null;
});

registerLocationCheck((app, name) => (findLocation(app, name) === null ? outputMasker(secretValues(app.env))(`없는 실행 환경이에요: ${name} - 실행 환경 화면에서 먼저 만드세요`) : null));

/** 지시 파일 폴더를 둘 곳 — 원본이 Orbit 이 만든 임시 폴더(orbit-…) 안이면 그 옆(어댑터가 고른 임시 뿌리), 아니면 이 PC 임시 폴더. */
const stageRoot = (localFile: string): string => (basename(dirname(localFile)).startsWith("orbit-") ? dirname(dirname(localFile)) : tmpdir());

registerLocationWrapper(async (app, location, cwd) => {
  assertActive(app);
  const mask = outputMasker(secretValues(app.env));
  const loc = findLocation(app, location);
  if (loc === null) return { hold: mask(`모르는 실행 환경이에요: ${location}`) };
  if (loc.kind === "local") return { wrap: (c) => wrapCommand(loc, c) };
  // 실행 파일은 PATH 에서만 찾은 절대 경로로 띄운다(작업 폴더에 심은 같은 이름이 걸리지 않게). 없으면 돌리지 않는다.
  const env = childEnv(app.env);
  const exe = resolveExecutable(loc.kind, env);
  if (exe === null) return { hold: `이 PC에서 ${loc.kind} 실행 파일을 찾지 못했어요. 실행 환경에서 「연결 확인」을 눌러 주세요.` };
  if (loc.kind === "docker") {
    let seal: GitSeal;
    try {
      seal = await sealGit(cwd, { allowNoGit: true });
    } catch (e) {
      return { hold: mask((e as Error).message) };
    }
    const head = dockerHead(loc.config);
    const names: string[] = [];
    const q: { dir: string | null; placed: Set<string> } = { dir: null, placed: new Set() };
    return {
      // 설정된 context 의 엔진이 이 PC 인지 두뇌를 띄우기 전에 본다(원격 엔진이면 작업공간을 붙일 수 없다).
      start: async () => {
        if (loc.config.context === null) return null;
        const problem = await engineAt(exe, loc.config.context, env, secretValues(app.env));
        return problem === null ? null : { hold: problem, temporary: false };
      },
      // 지시 파일 — 그 파일만 든 새 폴더를 만들어 /orbit-q 로 읽기 전용으로 붙인다(옆 파일이 컨테이너에 보이지 않게).
      stage: async (localFile) => {
        const name = basename(localFile);
        if (!STAGE_NAME.test(name)) throw new OrbitError("HOLD", "지시 파일 이름이 안전하지 않아 컨테이너에 붙이지 않아요");
        const st = lstatSync(localFile);
        if (!st.isFile()) throw new OrbitError("HOLD", "지시 파일이 보통 파일이 아니에요");
        if (st.size > STAGE_BYTES) throw new OrbitError("HOLD", `지시 파일이 ${STAGE_BYTES}바이트를 넘어요`);
        if (q.dir === null) q.dir = mkdtempSync(join(stageRoot(localFile), "orbit-q-"));
        const inner = `${QUERY_MOUNT}/${q.placed.size}-${name}`;
        copyFileSync(localFile, join(q.dir, `${q.placed.size}-${name}`));
        q.placed.add(inner);
        return inner;
      },
      wrap: (c) => {
        if (resolve(c.cwd) !== resolve(cwd)) throw new OrbitError("HOLD", "확인한 작업공간이 아닌 폴더를 컨테이너에 넘기려 했어요");
        const name = containerName();
        names.push(name);
        return { ...wrapCommand(loc, c, { name, gitMount: seal.gitfile !== null, queryDir: q.dir, placed: q.placed }), cli: exe };
      },
      finish: async () => {
        let stopped = true;
        for (const n of names) {
          try { if (!(await removeContainer(exe, n, env, head))) stopped = false; }
          catch { stopped = false; } // 한 컨테이너의 오류가 나머지·지시 폴더 정리를 건너뛰지 않게.
        }
        let note: string | null = null;
        if (q.dir !== null) {
          try {
            rmSync(q.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          } catch (e) {
            note = mask(`지시 파일 폴더를 지우지 못했어요: ${(e as Error).message}`);
          }
        }
        if (!stopped) return { stopped, problem: "컨테이너를 지웠는지 확인하지 못했어요 - 끝난 뒤에도 작업공간에 쓸 수 있어요", note };
        const problem = sealBroken(seal);
        return { stopped, problem: problem === null ? null : mask(problem), note };
      },
    };
  }
  const s = sshSession(app, loc, cwd, exe);
  if ("hold" in s) return s;
  return { start: s.start, stage: s.stage, wrap: s.wrap, finish: s.finish };
});

export * from "./doctor.ts";
export * from "./seal.ts";
export * from "./ssh.ts";
export * from "./store.ts";
export * from "./wrap.ts";
