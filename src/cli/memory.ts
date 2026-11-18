// orbit memory·skill — 프로젝트 기억 검색·메모·인계 문서, 스킬 목록·제안·끄기·되돌리기·run 에서 요약 요청(ORB-30). 웹과 같은 함수·같은 규칙.
// 스킬은 여기서 켜지 않는다 — 제안하면 "스킬 켜기" 승인 카드가 나오고, 그 카드를 웹에서 답·적용해야 켜진다.
import { lstatSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { HANDOFF_MAX_BYTES, KIND_LABEL, addNote, collectDecisions, getHandoff, putHandoff, rebuildMemoryIndex, searchMemory } from "../memory/memory.ts";
import { SKILL_STATUSES, type SkillStatus, getSkill, listSkills, proposeSkill, retireSkill, revertSkill, skillPackage } from "../skills/skills.ts";
import { readSkillPackage } from "../skills/package.ts";
import { requestSkillProposal } from "../skills/summary.ts";
import { EXIT, type Io, UsageError, humanAtTerminal, oneLine, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

function refused(io: Io, e: unknown): number {
  if (e instanceof OrbitError) {
    io.err(`거절됨(${e.code}): ${e.message}\n`);
    return e.code === "BAD_INPUT" || e.code === "NOT_FOUND" || e.code === "UNAVAILABLE" ? EXIT.refused : EXIT.notPass;
  }
  throw e;
}

/** 작은 글 파일만 읽는다(크기를 먼저 본다). */
function readSmall(io: Io, file: string, max: number, what: string): string {
  const p = resolve(io.cwd, file);
  const st = statSync(p);
  if (!st.isFile()) throw new UsageError(`${what} 는 파일이어야 한다: ${file}`);
  if (st.size > max) throw new UsageError(`${what} 가 너무 크다(${st.size}바이트 > ${max})`);
  return readFileSync(p, "utf8");
}

const MEMORY_USAGE = `  orbit memory search <질의> --project <id> [--json]   메모리 검색(3글자 미만 낱말은 LIKE, 최대 50건)
  orbit memory add <제목> --project <id> [--body 글] [--kind note|fact]
  orbit memory reindex --project <id>                  색인을 파일 원본에서 다시 만들기
  orbit memory handoff --project <id> [--work <이슈 id>] [--set <파일>]   handoff 문서 보기·새 판`;
const SKILL_USAGE = `  orbit skill list [--project id] [--status proposed|active|retired] [--json]
  orbit skill show <id>
  orbit skill add <SKILL.md|폴더> [--project id]       제안(프로젝트 없으면 전체) → 승인 카드를 적용해야 켜짐
  orbit skill retire|revert <id>                       끄기 · 옛 판을 새 제안으로
  orbit skill from-run <run id>                        검사를 통과한 위임 run 에서 스킬 요약 요청(모델을 한 번 더 부름)`;

registerCommand("memory", {
  usage: MEMORY_USAGE,
  async run(sub, rest, io, home) {
    if (sub === undefined || !["search", "add", "reindex", "handoff"].includes(sub)) throw new UsageError(`모르는 명령: memory ${sub ?? ""}`.trim());
    const p = parseArgs(rest, { values: ["project", "body", "kind", "work", "set"], bools: ["json"], maxPos: 1 });
    const project = str(p.flags.project);
    if (project === undefined) throw new UsageError("--project <id> 를 알려 주세요");
    const json = p.flags.json === true;
    const app = openApp(home, io.env);
    try {
      switch (sub) {
        case "search": {
          collectDecisions(app);
          const r = searchMemory(app, { projectId: project, q: p.pos[0] ?? "" });
          if (json) io.out(`${JSON.stringify(r, null, 2)}\n`);
          else {
            const lines = r.results.map((m) => `${m.id}  [${KIND_LABEL[m.kind]}] ${oneLine(m.title, 120)}  ${m.at.slice(0, 16)}`);
            if (r.index !== "ok") lines.unshift(`(색인: ${r.index} - ${r.staleReason ?? ""})`);
            if (r.truncated) lines.push("(일부만 찾았다 - 상한에 닿았다. 질의를 좁혀 보세요)");
            io.out(`${lines.length === 0 ? "찾은 메모리가 없다" : lines.join("\n")}\n`);
          }
          return EXIT.ok;
        }
        case "add": {
          const title = p.pos[0];
          if (title === undefined) throw new UsageError("제목을 알려 주세요");
          const m = addNote(app, { projectId: project, title, body: str(p.flags.body), kind: str(p.flags.kind) }, actorOf());
          io.out(json ? `${JSON.stringify(m, null, 2)}\n` : `남겼다: ${m.id} [${KIND_LABEL[m.kind]}] ${m.title}\n`);
          return EXIT.ok;
        }
        case "reindex": {
          const r = rebuildMemoryIndex(app, project);
          io.out(json ? `${JSON.stringify(r, null, 2)}\n` : `다시 만들었다: ${r.lines}줄${r.skipped > 0 ? ` (읽지 못한 줄 ${r.skipped})` : ""}\n`);
          return EXIT.ok;
        }
        case "handoff": {
          const work = str(p.flags.work);
          const scope = work === undefined ? "project" : "work";
          const id = work ?? project;
          const set = str(p.flags.set);
          // 쓰기 전에 대상이 이 프로젝트의 것인지 본다(다른 프로젝트 일감에 새 판을 남기지 않게).
          if (getHandoff(app, scope, id).projectId !== project) throw new UsageError("그 이슈는 이 프로젝트의 것이 아니다");
          const h = set === undefined ? getHandoff(app, scope, id) : putHandoff(app, scope, id, { body: readSmall(io, set, HANDOFF_MAX_BYTES, "handoff 문서") }, actorOf());
          io.out(json ? `${JSON.stringify(h, null, 2)}\n` : h.latest === null ? "handoff 문서가 아직 없다\n" : `${h.latest.body}\n\n(판 ${h.versions}개 · 최신 ${h.latest.at.slice(0, 16)})\n`);
          return EXIT.ok;
        }
      }
      throw new UsageError(`모르는 명령: memory ${sub}`);
    } catch (e) {
      return refused(io, e);
    } finally {
      app.db.close();
    }
  },
});

registerCommand("skill", {
  usage: SKILL_USAGE,
  async run(sub, rest, io, home) {
    if (sub === undefined || !["list", "show", "add", "retire", "revert", "from-run"].includes(sub)) throw new UsageError(`모르는 명령: skill ${sub ?? ""}`.trim());
    const p = parseArgs(rest, { values: ["project", "status"], bools: ["json"], maxPos: 1 });
    const json = p.flags.json === true;
    const need = (what: string): string => {
      const v = p.pos[0];
      if (v === undefined) throw new UsageError(`${what} 를 알려 주세요`);
      return v;
    };
    const app = openApp(home, io.env);
    try {
      switch (sub) {
        case "list": {
          const st = str(p.flags.status);
          if (st !== undefined && !(SKILL_STATUSES as readonly string[]).includes(st)) throw new UsageError(`상태는 ${SKILL_STATUSES.join("·")}`);
          const xs = listSkills(app, { status: st as SkillStatus | undefined, projectId: str(p.flags.project) });
          io.out(json ? `${JSON.stringify({ skills: xs }, null, 2)}\n` : `${xs.length === 0 ? "스킬이 없다" : xs.map((s) => `${s.id}  ${s.name} v${s.version}  [${s.status}] ${s.scope === "global" ? "전체" : s.projectId}  ${oneLine(s.description, 80)}`).join("\n")}\n`);
          return EXIT.ok;
        }
        case "show": {
          const s = getSkill(app, need("스킬 id"));
          const t = skillPackage(app, s);
          io.out(json ? `${JSON.stringify({ skill: s, ...t }, null, 2)}\n` : `${s.name} v${s.version} [${s.status}]${t.hashOk ? "" : " - 파일이 기록된 해시와 다르다(믿지 마세요)"}\n${t.files.map((f) => `${f.path} · ${f.size}바이트${f.role === "code" ? " · 실행 코드 - Orbit 은 실행하지 않습니다" : ""}`).join("\n")}\n\n${t.text ?? "(파일을 읽지 못했다)"}\n`);
          return EXIT.ok;
        }
        case "add": {
          const path = resolve(io.cwd, need("SKILL.md 파일 또는 폴더"));
          if (lstatSync(path).isSymbolicLink()) throw new OrbitError("BAD_INPUT", "스킬 링크·정션은 받지 않는다");
          const pack = readSkillPackage(path, app.env);
          const project = str(p.flags.project);
          const r = proposeSkill(app, { files: pack.files.map(({ path, content }) => ({ path, content })), scope: project === undefined ? "global" : "project", projectId: project }, actorOf());
          io.out(json ? `${JSON.stringify(r, null, 2)}\n` : `제안했다: ${r.skill.name} v${r.skill.version} (${r.skill.id})\n카드 ${r.approval.id} 를 웹에서 답·적용해야 켜진다.\n`);
          return EXIT.ok;
        }
        case "retire": {
          const s = retireSkill(app, need("스킬 id"), actorOf());
          io.out(`껐다: ${s.name} v${s.version}\n`);
          return EXIT.ok;
        }
        case "revert": {
          const r = revertSkill(app, need("스킬 id"), actorOf());
          io.out(`옛 판을 새 제안으로 냈다: ${r.skill.name} v${r.skill.version} - 카드 ${r.approval.id}\n`);
          return EXIT.ok;
        }
        case "from-run": {
          // 터미널의 사람이 아니면(파이프·에이전트·두뇌·검사 자식) 자동 요청으로 친다 — ESTOP·예산 입장 검사가 그대로 걸린다.
          const r = await requestSkillProposal(app, need("run id"), actorOf(), humanAtTerminal(io) ? "human" : "auto");
          io.out(json ? `${JSON.stringify(r, null, 2)}\n` : r.outcome === "proposed" ? `스킬을 제안했다(${r.skillId}) - 카드 ${r.approvalId}\n` : `요약하지 못했다(${r.outcome}): ${r.reason ?? ""}\n`);
          return r.outcome === "proposed" ? EXIT.ok : EXIT.notPass;
        }
      }
      throw new UsageError(`모르는 명령: skill ${sub}`);
    } catch (e) {
      return refused(io, e);
    } finally {
      app.db.close();
    }
  },
});
