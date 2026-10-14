// 실행 장소 모듈(ORB-33) — 읽히는 순간 끼우는 지점에 자기를 등록한다(다른 기능 모듈을 import 하지 않는다).
//  · 검사 감싸개(registerCheckWrapper): 실행 장소가 docker 인 프로젝트의 검사는 컨테이너 안에서 돈다. ssh·local·모르는 장소는 감싸지 않는다(이 PC) —
//    그때 격리 판정도 0 이라 하트비트의 무인 실행이 열리지 않는다.
//  · 장소 이름 검사(registerLocationCheck): 프로젝트에 없는 장소 이름을 고르면 400.
//  · 두뇌 감싸개(registerLocationWrapper): BrainProfile.location 이 docker·ssh 면 두뇌 명령을 그 장소용으로 바꾼다. 모르는 장소면 HOLD.
//    docker 는 작업공간의 .git 을 넘기기 전에 확인하고(seal.ts), 끝나면 컨테이너를 지운 뒤 .git 이 그대로인지 본다 — 못 지웠으면 공급자가 멈췄는지 모름,
//    .git 이 바뀌었으면 결과를 믿지 않는다. ssh 는 끊겨 끝난 실행(시간 초과·무활동·중단)이면 원격이 멈췄는지 모른다.
import { resolve } from "node:path";
import { registerLocationWrapper } from "../brains/index.ts";
import { OrbitError } from "../core/errors.ts";
import { registerCheckWrapper, registerLocationCheck } from "../core/hooks.ts";
import { resolveExecutable } from "../runner/proc.ts";
import { childEnv } from "../runner/secrets.ts";
import { type GitSeal, containerName, removeContainer, sealBroken, sealGit } from "./seal.ts";
import { preparedRemoteDir } from "./ssh.ts";
import { findLocation, isolatedRows, locationOfProject } from "./store.ts";
import { dockerCheckWrap, wrapCommand } from "./wrap.ts";

registerCheckWrapper((app, projectId) => {
  const loc = locationOfProject(app, projectId);
  if (loc !== null && loc.kind === "docker") return dockerCheckWrap(loc, childEnv(app.env));
  // 표의 줄은 격리라고 말하는데(하트비트가 무인 실행을 열 수 있는데) 읽을 수 없는 줄이면 이 PC 로 넘어가 돌지 않는다.
  if (loc === null && isolatedRows(app, projectId)) throw new OrbitError("HOLD", "실행 장소 설정을 읽지 못했다 — 격리 장소 대신 이 PC 에서 검사하지 않는다");
  return undefined;
});

registerLocationCheck((app, name) => (findLocation(app, name) === null ? `없는 실행 장소다: ${name} — 실행 장소 화면에서 먼저 만드세요` : null));

registerLocationWrapper((app, location, cwd) => {
  const loc = findLocation(app, location);
  if (loc === null) return { hold: `모르는 실행 장소다: ${location}` };
  if (loc.kind === "local") return { wrap: (c) => wrapCommand(loc, c) };
  // 실행 파일은 PATH 에서만 찾은 절대 경로로 띄운다(작업 폴더에 심은 같은 이름이 걸리지 않게). 없으면 돌리지 않는다.
  const env = childEnv(app.env);
  const exe = resolveExecutable(loc.kind, env);
  if (exe === null) return { hold: `${loc.kind} 를 이 PC 에서 찾지 못했다 — 실행 장소 화면에서 검진하세요` };
  if (loc.kind === "docker") {
    let seal: GitSeal;
    try {
      seal = sealGit(cwd);
    } catch (e) {
      return { hold: (e as Error).message };
    }
    const names: string[] = [];
    return {
      wrap: (c) => {
        if (resolve(c.cwd) !== resolve(cwd)) throw new OrbitError("HOLD", "확인한 작업공간이 아닌 폴더를 컨테이너에 넘기려 했다");
        const name = containerName();
        names.push(name);
        return { ...wrapCommand(loc, c, { name }), cli: exe };
      },
      finish: async () => {
        let stopped = true;
        for (const n of names) if (!(await removeContainer(exe, n, env))) stopped = false;
        if (!stopped) return { stopped, problem: "컨테이너를 지웠는지 확인하지 못했다 — 끝난 뒤에도 작업공간에 쓸 수 있다" };
        return { stopped, problem: sealBroken(seal) };
      },
    };
  }
  const remoteDir = preparedRemoteDir(cwd);
  if (remoteDir === undefined) return { hold: "ssh 실행 장소는 원격 작업공간을 준비한 위임 경로로만 두뇌를 돌린다" };
  const cut = new Set(["timeout", "inactivity", "cancelled", "crash"]);
  return {
    wrap: (c) => ({ ...wrapCommand(loc, c, { remoteDir }), cli: exe }),
    // 이 PC 의 ssh 를 끊어 끝냈으면 원격 명령이 멈췄는지 알 수 없다.
    finish: async (outcome) => ({ stopped: !cut.has(outcome), problem: null }),
  };
});

export * from "./doctor.ts";
export * from "./seal.ts";
export * from "./ssh.ts";
export * from "./store.ts";
export * from "./wrap.ts";
