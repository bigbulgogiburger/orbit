// orbit heartbeat - 하트비트를 터미널에서 본다·한 바퀴 돌린다·모두 멈춤(ESTOP)을 켜고 끈다·정기 점검을 더하고 켜고 끈다.
// 웹과 같은 함수·같은 규칙. 데몬이 떠 있어도 틱 잠금(DB)으로 두 틱이 겹치지 않는다.
import { userInfo } from "node:os";
import { OrbitError } from "../core/errors.ts";
import { awaitPending, pendingCount } from "../core/hooks.ts";
import { openApp } from "../daemon/daemon.ts";
import { ROUTINE_LABEL, createRoutine, heartbeatOverview, listRoutines, setEstop, tick, updateRoutine } from "../heartbeat/index.ts";
import { EXIT, type Io, UsageError, missingArgument, humanAtTerminal, oneLine, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit heartbeat status [--json]                 모두 멈춤 상태와 마지막 틱, 프로젝트별 담당 에이전트, 최근 깨움(wake)
  orbit heartbeat tick [--json]                   지금 한 바퀴 돌기, 다른 틱이 돌고 있으면 건너뜀
  orbit heartbeat estop on [--reason 이유] | off   모두 멈춤(ORBIT_HOME/ESTOP 파일) 켜고 끄기
  orbit heartbeat routine list [--project id] | add --project <id> --kind deps|secrets|docs|custom --schedule "<분 시 일 월 요일>" [--command 이름]
  orbit heartbeat routine on|off <id>             정기 점검 켜고 끄기(UTC cron, 놓친 실행은 몰아 돌리지 않음)`;

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

async function heartbeatMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !["status", "tick", "estop", "routine"].includes(sub)) throw new UsageError(`모르는 명령: heartbeat ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["reason", "project", "kind", "schedule", "command"], bools: ["json"], maxPos: 2 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    if (sub === "status") {
      const o = heartbeatOverview(app, { limit: 15 });
      const lines = [
        o.estop.on ? `모두 멈춤(ESTOP) 중${o.estop.broken ? " - 파일을 읽지 못함" : ""}${o.estop.reason ? `: ${oneLine(o.estop.reason)}` : ""}` : "ESTOP 꺼짐",
        `마지막 틱: ${typeof o.tick.last?.at === "string" ? o.tick.last.at : "없음"}`,
        ...o.projects.map((x) => `  ${x.name}: 담당 ${x.lead?.name ?? "없음"}${x.lead && x.lead.holds.length > 0 ? `(멈춤: ${x.lead.holds.join(",")})` : ""} · 무인 ${x.unattended.ok ? "됨" : "안 됨"}${x.currentRun ? ` · 실행 중 ${x.currentRun.kind}` : ""}`),
        "최근 깨움:",
        ...o.wakes.map((w) => `  ${w.at}  [${w.status}] ${w.source}/${w.work} ${oneLine(w.reason, 80)}${w.skipReason ? ` - 건너뜀: ${w.skipReason}` : ""}`),
      ];
      show(o, lines.join("\n"));
      return EXIT.ok;
    }
    if (sub === "tick") {
      const r = await tick(app);
      // 틱이 시작한 위임·스킬 요약은 데몬이 아니라 이 프로세스가 돌린다 - DB 를 닫기 전에 끝까지 기다린다(안 그러면 도중에 끊겨 회수된다).
      const pending = pendingCount();
      if (pending > 0) io.err(`틱이 시작한 일 ${pending}건을 이 창에서 끝까지 돌려요. 끝날 때까지 기다려 주세요…\n`);
      await awaitPending();
      if (!r.ok) {
        show(r, `건너뜀: ${r.reason}`);
        return EXIT.notPass;
      }
      show(r.report, `한 바퀴: 새 깨움 ${r.report.queued} · 집음 ${r.report.claimed} · 회수 ${r.report.reaped}${r.report.estop ? " · 모두 멈춤 중" : ""}${r.report.errors.length > 0 ? `\n오류: ${r.report.errors.join(" / ")}` : ""}`);
      return EXIT.ok;
    }
    if (sub === "estop") {
      const on = p.pos[0];
      if (on !== "on" && on !== "off") throw new UsageError("heartbeat estop on|off");
      // 켜기(멈춤)는 누구나 - 안전한 쪽. 풀기는 이 PC 의 자동 실행을 다시 켜는 일이라 터미널의 사람만(자동화·두뇌·검사 자식은 못 푼다).
      if (on === "off" && !humanAtTerminal(io)) {
        io.err("거절됨(NOT_INTERACTIVE): 모두 멈춤은 사람이 터미널에서 직접 풀어야 해요. 파이프나 에이전트, 검사 안에서는 받지 않아요\n");
        return EXIT.refused;
      }
      const s = setEstop(app, { on: on === "on", by: actor, reason: str(p.flags.reason) });
      show({ estop: s }, s.on ? "모두 멈춤을 켰다 - 새 자동 실행을 시작하지 않는다" : "모두 멈춤을 껐다 - 다음 틱부터 다시 돈다");
      return EXIT.ok;
    }
    const verb = p.pos[0];
    if (verb === "list") {
      const rs = listRoutines(app, { projectId: str(p.flags.project) });
      show({ routines: rs }, rs.length === 0 ? "정기 점검이 없다" : rs.map((r) => `${r.id}  [${r.enabled ? "켬" : "끔"}] ${ROUTINE_LABEL[r.kind]}${r.command ? `(${r.command})` : ""}  ${r.schedule}  다음 ${r.nextAt ?? "-"}`).join("\n"));
      return EXIT.ok;
    }
    if (verb === "add") {
      const r = createRoutine(app, { projectId: str(p.flags.project), kind: str(p.flags.kind), schedule: str(p.flags.schedule), command: str(p.flags.command) }, actor);
      show({ routine: r }, `추가했다: ${r.id} ${ROUTINE_LABEL[r.kind]} ${r.schedule} 다음 ${r.nextAt ?? "-"}`);
      return EXIT.ok;
    }
    if (verb === "on" || verb === "off") {
      const id = p.pos[1];
      if (id === undefined) throw missingArgument("정기 점검 id");
      const r = updateRoutine(app, id, { enabled: verb === "on" }, actor);
      show({ routine: r }, `${r.id}: ${r.enabled ? "켬" : "끔"}`);
      return EXIT.ok;
    }
    throw new UsageError("heartbeat routine list|add|on|off");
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

registerCommand("heartbeat", { usage: USAGE, run: heartbeatMain });
