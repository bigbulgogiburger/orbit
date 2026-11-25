// orbit exec - 실행 장소(local·ssh·docker)를 터미널에서 본다·만든다·검진한다·프로젝트에 고른다. 웹과 같은 함수·같은 규칙을 쓴다.
// 바꾸는 명령(add·rm·use)은 사람이 터미널에서 직접 칠 때만 받는다 - docker 장소를 고르면 무인 실행이 열리므로 에이전트·파이프가 하지 못하게.
import { userInfo } from "node:os";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { type ExecLocation, createLocation, deleteLocation, doctorLocation, isolatedLocationOf, lastDoctor, listLocations, projectsUsing, setProjectLocation } from "../exec/index.ts";
import { EXIT, type Io, UsageError, missingArgument, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit exec list [--json]                        local, ssh, docker 실행 환경 목록과 격리되는지, 마지막 헬스 체크
  orbit exec add docker <이름> --image <이미지> [--brain-network none|bridge] [--context <docker context>]
                                                  컨테이너 - 검사는 늘 네트워크 없음(격리). bridge 면 모델만 바깥의 모델 API 에 닿는다.
                                                  context 가 없으면 이 PC 의 기본 엔진(default) - 원격 엔진 context 는 쓸 수 없다
  orbit exec add ssh <이름> --host <호스트> --root </원격/저장소> [--user u] [--port 22]   모델만 원격에서 돌고 검사는 이 PC 에서, 격리 아님
                                                  모델 프로필의 location 을 이 장소로 고른 모델이 원격 worktree 에서 돈다
  orbit exec rm <이름|id>                         지우기, 쓰는 프로젝트가 있으면 거절
  orbit exec doctor [이름|id]                     docker 와 ssh 가 이 PC 에 있고 답하는지(20초 제한)
  orbit exec use <프로젝트 id> <이름|local>       프로젝트의 실행 환경 고르기는 사람이 터미널에서만`;

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

const describe = (l: ExecLocation): string =>
  l.kind === "docker"
    ? `docker ${l.config.image} (검사 네트워크 없음 · ${l.config.brainNetwork === "bridge" ? "모델 네트워크 나감(bridge)" : "모델 네트워크 없음"}${l.config.context === null ? "" : ` · context ${l.config.context}`})` : l.kind === "ssh" ? `ssh ${l.config.user === null ? "" : `${l.config.user}@`}${l.config.host}${l.config.port === null ? "" : `:${l.config.port}`} ${l.config.remoteRoot}` : "이 PC";
const isolation = (l: ExecLocation): string => (l.isolated ? "격리" : l.kind === "ssh" ? "격리 아님 · 검사는 이 PC" : "격리 아님");

async function execMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !["list", "add", "rm", "doctor", "use"].includes(sub)) throw new UsageError(`모르는 명령: exec ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["image", "host", "user", "port", "root", "brain-network", "context"], bools: ["json"], maxPos: 2 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  if ((sub === "add" || sub === "rm" || sub === "use") && io.interactive !== true) {
    io.err("거절됨: 실행 환경은 사람이 터미널에서 직접 바꿔요. 에이전트나 파이프로는 바꾸지 않아요. 웹 화면에서도 바꿀 수 있어요\n");
    return EXIT.refused;
  }
  const need = (i: number, what: string): string => {
    const v = p.pos[i];
    if (v === undefined) throw missingArgument(what);
    return v;
  };
  const app = openApp(home, io.env);
  try {
    switch (sub) {
      case "list": {
        const locs = listLocations(app);
        const doc = lastDoctor(app);
        const lines = locs.map((l) => `${l.name.padEnd(16)} [${l.kind}] ${describe(l)} · ${isolation(l)}${projectsUsing(app, l).length > 0 ? ` · 쓰는 프로젝트 ${projectsUsing(app, l).length}` : ""}`);
        for (const t of ["docker", "ssh"] as const) {
          const d = doc[t];
          lines.push(`헬스 체크 ${t}: ${d === null ? "아직 안 함" : d.ok ? `사용 가능 (${d.version ?? "?"})` : `사용 불가 - ${d.reason ?? ""}`}`);
        }
        show({ locations: locs, doctor: doc }, lines.join("\n"));
        return EXIT.ok;
      }
      case "add": {
        const kind = need(0, "종류(docker·ssh)");
        const name = need(1, "이름");
        const config =
          kind === "docker"
            ? { image: str(p.flags.image), brainNetwork: str(p.flags["brain-network"]), context: str(p.flags.context) }
            : kind === "ssh"
              ? { host: str(p.flags.host), user: str(p.flags.user), port: str(p.flags.port), remoteRoot: str(p.flags.root) }
              : null;
        if (config === null) throw new UsageError("종류는 docker 또는 ssh");
        const l = createLocation(app, { kind, name, config }, actorOf());
        show({ location: l }, `만들었다: ${l.name} [${l.kind}] ${describe(l)} · ${isolation(l)}`);
        return EXIT.ok;
      }
      case "rm": {
        deleteLocation(app, need(0, "이름 또는 id"), actorOf());
        show({ ok: true }, "지웠다");
        return EXIT.ok;
      }
      case "doctor": {
        const keys = p.pos[0] === undefined ? listLocations(app).filter((l) => l.kind !== "local").map((l) => l.name) : [p.pos[0]];
        const out = [];
        for (const k of keys) out.push(await doctorLocation(app, k, actorOf()));
        show({ results: out }, out.length === 0 ? "헬스 체크할 장소가 없다(local 은 늘 이 PC)" : out.map((d) => `${d.location} [${d.kind}] ${d.ok ? `사용 가능${d.tool?.version ? ` (${d.tool.version})` : ""}` : `사용 불가 - ${d.reason ?? ""}`}${d.warnings.map((w) => `\n  주의: ${w}`).join("")}${d.suggestContext === null ? "" : `\n  이 PC 의 docker 는 '${d.suggestContext}' 를 써요 - 웹 실행 환경 화면에서 「이 엔진으로 바꾸기」(전체 owner)`}${d.detail === null ? "" : `\n  자세히: ${d.detail}`}`).join("\n"));
        return out.every((d) => d.ok) ? EXIT.ok : EXIT.notPass;
      }
      case "use": {
        const projectId = need(0, "프로젝트 id");
        const r = setProjectLocation(app, projectId, need(1, "실행 환경 이름"), actorOf());
        show({ project: r.project, location: r.location }, `${r.project.name}: 실행 환경 ${r.location.name} · ${isolatedLocationOf(app, projectId) ? "격리(사람 없는 자동 실행 가능)" : "격리 아님"}`);
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: exec ${sub}`);
  } catch (e) {
    if (e instanceof OrbitError) {
      io.err(`거절됨(${e.code}): ${e.message}\n`);
      return e.code === "BAD_INPUT" || e.code === "NOT_FOUND" || e.code === "UNAVAILABLE" ? EXIT.refused : EXIT.notPass;
    }
    throw e;
  } finally {
    app.db.close();
  }
}

registerCommand("exec", { usage: USAGE, run: execMain });
