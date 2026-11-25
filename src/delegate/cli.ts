// orbit work delegate <일감 id> - 터미널에서 일감을 담당 에이전트에게 맡긴다(웹 "담당에게 맡기기" 버튼과 같은 함수).
// 사람이 터미널에서 직접 친 명령(stdin·stdout 이 TTY, 두뇌·검사의 자식 프로세스가 아님)만 사람이 시킨 일(trigger human)로 본다. 파이프·에이전트가 돌린 명령은 자동(auto)이라
// 무인 실행 조건·ESTOP 입장 검사를 그대로 거친다(두뇌가 이 명령으로 스스로 일을 시작해 무인 조건을 건너뛰지 못하게).
import { userInfo } from "node:os";
import { EXIT, type Io, UsageError, humanAtTerminal, parseArgs, str } from "../cli/common.ts";
import { registerCommand } from "../cli/registry.ts";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { SANDBOX_NOTE, delegate } from "./index.ts";

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

async function main(rest: readonly string[], io: Io, home: string): Promise<number> {
  const p = parseArgs(rest, { values: ["agent", "repo"], bools: ["json"], maxPos: 1 });
  const id = p.pos[0];
  if (id === undefined) throw new UsageError("위임할 이슈 id 를 알려 주세요");
  // 두뇌·검사의 자식 프로세스(Orbit 이 ORBIT_BRAIN·ORBIT_CHECK 를 심는다)는 가상 터미널(PTY)로 돌아 TTY 처럼 보여도 사람이 아니다.
  const trigger = humanAtTerminal(io) ? "human" : "auto";
  const app = openApp(home, io.env);
  try {
    if (trigger === "auto" && p.flags.json !== true) io.err((io.env.ORBIT_BRAIN !== undefined || io.env.ORBIT_CHECK !== undefined ? "모델·검사 안에서" : "터미널이 아닌 곳에서") + " 실행해 자동(auto) 위임으로 본다 - 무인 실행 조건·비상 정지를 거친다\n");
    const r = await delegate(app, { workItemId: id, agentId: str(p.flags.agent) ?? null, repoRoot: str(p.flags.repo) ?? null, actor: actorOf(), trigger });
    if (p.flags.json === true) io.out(`${JSON.stringify(r, null, 2)}\n`);
    else {
      const lines = [`${r.runId}  [${r.status}] ${r.outcome}${r.workStatus === null ? "" : ` · 이슈 ${r.workStatus}`}`];
      if (r.hold !== null) lines.push(`  이유: ${r.hold}`);
      if (typeof r.refs.commit === "string") lines.push(`  후보 커밋 ${r.refs.commit} (브랜치 ${String(r.refs.branch ?? "")})`);
      for (const k of ["receiptIds", "reviewIds", "cardIds"] as const) {
        const v = r.refs[k];
        if (Array.isArray(v) && v.length > 0) lines.push(`  ${k === "receiptIds" ? "검사 기록" : k === "reviewIds" ? "리뷰" : "결정 카드"} ${v.join(", ")}`);
      }
      lines.push(`  ${SANDBOX_NOTE}`);
      io.out(`${lines.join("\n")}\n`);
    }
    return r.status === "succeeded" ? EXIT.ok : EXIT.notPass;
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

// `orbit work delegate` - org.ts 의 work 묶음이 모르는 하위 명령을 "<묶음>-<하위>" 이름으로 넘긴다.
registerCommand("work-delegate", {
  usage: "  orbit work delegate <이슈 id> [--agent id] [--repo 루트커밋] [--json]  담당 에이전트에게 위임해요. 후보 worktree 에서 일한 뒤 검사와 리뷰, 결정 카드로 넘어가요",
  // org.ts 를 거쳐 오면 sub 가 비고(rest = [id, …]), `orbit work-delegate <id>` 로 바로 부르면 sub 가 id 다.
  run: (sub, rest, io, home) => main(sub === undefined ? rest : [sub, ...rest], io, home),
});
