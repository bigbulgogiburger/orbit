// orbit project·person·agent·goal·work·brain - 조직을 터미널에서 본다·더한다. 웹과 같은 함수·같은 규칙을 쓴다.
// 데몬이 떠 있어도 같은 DB(WAL)를 함께 쓰고, 바꾼 것은 이벤트로 남아 웹 화면에 바로 보인다.
import { userInfo } from "node:os";
import { getBrain, listBrains, probeBrain } from "../brains/index.ts";
import { publicBrainProfile } from "../brains/address.ts";
import { authOf } from "../brains/auth.ts";
import { brainKeyPresence, clearBrainKey, deleteBrainWithSecrets, saveBrainWithSecrets, setBrainKey } from "../brains/secrets.ts";
import { readSecretLine } from "./secret-input.ts";
import { openApp } from "../daemon/daemon.ts";
import { OrbitError } from "../core/errors.ts";
import { createAgent, listAgents, setAgentStatus } from "../org/agents.ts";
import { createGoal, goalTree, type GoalProgress } from "../org/goals.ts";
import { addPerson, createProject, getProject, listPeople, syncProjects } from "../org/projects.ts";
import { WORK_STATUSES } from "../org/schema.ts";
import { type WorkStatus, createWork, listWork, maskWorkText, transitionWork, workTextMasker } from "../org/work.ts";
import { EXIT, type Io, UsageError, missingArgument, parseArgs, str } from "./common.ts";
import { commandOf } from "./registry.ts";

export const ORG_GROUPS = ["project", "person", "agent", "goal", "work", "brain"] as const;

export const ORG_USAGE = `  orbit project list|show <id>|add <이름> [--mode general|si|sm] [--json]
  orbit person list|add <이름> [--role approver|viewer] [--json]
  orbit agent list [--project id]|add <이름> --project <id> [--role lead|builder|reviewer|qa|ops] [--brain 모델] [--title 직함]
  orbit agent pause|resume <id>
  orbit goal list|add <제목> [--parent id] [--json]
  orbit work list [--project id] [--status 상태]|add <제목> --project <id> [--goal id] [--priority P1~P4] [--kind 종류]
  orbit work move <id> <상태>                     상태는 backlog, todo, in_review, blocked, done, cancelled 중 하나
  orbit brain list|probe <이름> [--json]          Claude Code와 Codex, API 직접 모델의 목록과 연결 확인
  orbit brain add|edit <이름> --kind claude-code|codex|orbit --auth cli-login|vault-key|env [--model 이름] [--env 이름,이름]
  orbit brain rm <이름>
  orbit brain key set|clear <이름>                키는 숨김 입력 또는 표준 입력 한 줄(인자 금지)`;

const SUBS: Readonly<Record<(typeof ORG_GROUPS)[number], readonly string[]>> = {
  project: ["list", "show", "add"],
  person: ["list", "add"],
  agent: ["list", "add", "pause", "resume"],
  goal: ["list", "add"],
  work: ["list", "add", "move"],
  brain: ["list", "probe", "add", "edit", "rm", "key"],
};

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

function goalLines(gs: readonly GoalProgress[], depth = 0): string[] {
  return gs.flatMap((g) => [`${"  ".repeat(depth)}${g.id}  ${g.title}  [${g.status}] 이슈 ${g.done}/${g.total}${g.blocked > 0 ? ` · 막힘 ${g.blocked}` : ""}`, ...goalLines(g.children, depth + 1)]);
}

export async function orgMain(group: (typeof ORG_GROUPS)[number], sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (group === "brain" && sub === "key") {
    const [op, name] = rest;
    if (rest.length !== 2 || op !== "set" && op !== "clear" || typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new UsageError("사용법: brain key set|clear <이름>. 비밀 값은 인자로 받지 않아요");
    const app = openApp(home, io.env);
    try { return await brainKeyCommand(app, op, name, io); } finally { app.db.close(); }
  }
  // 기능 모듈이 이 묶음에 하위 명령을 더할 수 있다 - 등록부의 "<묶음>-<하위>" 이름(예: work-delegate, ORB-12).
  const ext = sub === undefined || SUBS[group].includes(sub) ? undefined : commandOf(`${group}-${sub}`);
  if (ext !== undefined) return await ext.run(undefined, rest, io, home);
  if (sub === undefined || !SUBS[group].includes(sub)) throw new UsageError(group === "brain" ? "모르는 명령: 모델 명령을 확인해 주세요" : `모르는 명령: ${group} ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["mode", "role", "project", "brain", "title", "parent", "status", "goal", "priority", "kind", ...(group === "brain" ? ["auth", "model", "env", "label", "cli", "permission", "location", "options", "timeout", "inactivity"] : [])], bools: ["json"], maxPos: 2, hideInput: group === "brain" });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (i: number, what: string): string => {
    const v = p.pos[i];
    if (v === undefined) throw missingArgument(what);
    return v;
  };
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    switch (`${group} ${sub}`) {
      case "project list": {
        const ps = syncProjects(app);
        show({ projects: ps }, ps.length === 0 ? "프로젝트가 없다 - orbit repo add 또는 orbit project add" : ps.map((x) => `${x.id}  ${x.name}  [${x.mode}] 저장소 ${x.repos.length}개`).join("\n"));
        return EXIT.ok;
      }
      case "project show": {
        const x = getProject(app, need(0, "프로젝트 id"));
        show({ project: x }, [`${x.name} [${x.mode}]`, ...x.repos.map((r) => `  저장소 ${r.name}  ${r.path}`)].join("\n"));
        return EXIT.ok;
      }
      case "project add": {
        const x = createProject(app, { name: need(0, "이름"), mode: str(p.flags.mode) }, actor);
        show({ project: x }, `만들었다: ${x.id} ${x.name}`);
        return EXIT.ok;
      }
      case "person list": {
        const xs = listPeople(app);
        show({ people: xs }, xs.length === 0 ? "사람이 없다 - orbit up 이 처음 띄울 때 나를 owner 로 만든다" : xs.map((x) => `${x.id}  ${x.name}  [${x.role}]`).join("\n"));
        return EXIT.ok;
      }
      case "person add": {
        const role = str(p.flags.role);
        const x = addPerson(app, { name: need(0, "이름"), role }, actor);
        // 첫 사람은 늘 owner 다(addPerson) - 다른 역할을 달라고 했으면 왜 다른지 알린다.
        const note = role !== undefined && role !== x.role ? `첫 사람은 이 PC 의 owner 로 만든다(--role ${role} 은 두 번째 사람부터)` : null;
        show({ person: x, ...(note === null ? {} : { note }) }, `추가했다: ${x.id} ${x.name} [${x.role}]${note === null ? "" : `\n알림: ${note}`}`);
        return EXIT.ok;
      }
      case "agent list": {
        const xs = listAgents(app, { projectId: str(p.flags.project) });
        show({ agents: xs }, xs.length === 0 ? "에이전트가 없다" : xs.map((a) => `${a.id}  ${a.name}  [${a.role}·${a.status}] 모델 ${a.brain}${a.holds.length > 0 ? `  멈춤: ${a.holds.join(",")}` : ""}`).join("\n"));
        return EXIT.ok;
      }
      case "agent add": {
        const a = createAgent(app, { name: need(0, "이름"), projectId: str(p.flags.project), role: str(p.flags.role), brain: str(p.flags.brain), title: str(p.flags.title) }, actor);
        show({ agent: a }, `만들었다: ${a.id} ${a.name} [${a.role}] 모델 ${a.brain}`);
        return EXIT.ok;
      }
      case "agent pause":
      case "agent resume": {
        const a = setAgentStatus(app, need(0, "에이전트 id"), sub === "pause" ? "paused" : "active", actor);
        show({ agent: a }, `${a.name}: ${a.status}`);
        return EXIT.ok;
      }
      case "goal list": {
        const gs = goalTree(app);
        show({ roots: gs }, gs.length === 0 ? "목표가 없다" : goalLines(gs).join("\n"));
        return EXIT.ok;
      }
      case "goal add": {
        const g = createGoal(app, { title: need(0, "제목"), parentId: str(p.flags.parent) }, actor);
        show({ goal: g }, `만들었다: ${g.id} ${g.title}`);
        return EXIT.ok;
      }
      case "work list": {
        const st = str(p.flags.status);
        if (st !== undefined && !(WORK_STATUSES as readonly string[]).includes(st)) throw new UsageError(`상태는 ${WORK_STATUSES.join("·")}`);
        const xs = listWork(app, { projectId: str(p.flags.project), status: st as WorkStatus | undefined }).map(workTextMasker(app));
        show({ items: xs }, xs.length === 0 ? "이슈가 없다" : xs.map((w) => `${w.id}  [${w.status}] ${w.priority} ${w.title}`).join("\n"));
        return EXIT.ok;
      }
      case "work add": {
        const w = createWork(app, { title: need(0, "제목"), projectId: str(p.flags.project), goalId: str(p.flags.goal), priority: str(p.flags.priority), kind: str(p.flags.kind) }, actor);
        show({ item: w }, `만들었다: ${w.id} [${w.status}] ${w.title}`);
        return EXIT.ok;
      }
      case "work move": {
        const w = transitionWork(app, need(0, "이슈 id"), need(1, "상태"), actor);
        show({ item: maskWorkText(app, w) }, `${w.id}: ${w.status}`);
        return EXIT.ok;
      }
      case "brain list": {
        const bs = await Promise.all(listBrains(app).map(async (b) => ({ ...publicBrainProfile(b), auth: authOf(b), keyPresent: authOf(b).mode === "vault-key" ? await brainKeyPresence(app, b.name) : null })));
        show({ brains: bs }, bs.length === 0 ? "모델을 골라 주세요 - orbit brain add" : bs.map((b) => `${b.name}  [${b.kind}·${b.auth.mode}] ${b.label}${b.auth.mode === "vault-key" ? ` · 키 ${b.keyPresent === true ? "있음" : b.keyPresent === false ? "없음" : "확인 불가"}` : ""}`).join("\n"));
        return EXIT.ok;
      }
      case "brain add":
      case "brain edit": {
        const name = need(0, "모델 이름");
        let previous: Record<string, unknown> = {};
        try {
          const { builtin: _b, unsupported: _u, ...saved } = getBrain(app, name);
          if (sub === "add") throw new OrbitError("CONFLICT", "같은 이름의 모델이 있어요");
          previous = saved;
        } catch (e) { if (!(e instanceof OrbitError) || e.code !== "NOT_FOUND" || sub === "edit") throw e; }
        const input: Record<string, unknown> = { ...previous, name };
        for (const field of ["kind", "model", "label", "cli", "permission", "location"] as const) if (p.flags[field] !== undefined) input[field] = str(p.flags[field]);
        if (p.flags.auth !== undefined) input.auth = { mode: str(p.flags.auth) };
        if (p.flags.env !== undefined) input.envAllow = str(p.flags.env)!.split(",").filter(Boolean);
        if (p.flags.timeout !== undefined) input.timeoutSec = Number(str(p.flags.timeout));
        if (p.flags.inactivity !== undefined) input.inactivitySec = Number(str(p.flags.inactivity));
        if (p.flags.options !== undefined) { try { input.options = JSON.parse(str(p.flags.options)!); } catch { throw new OrbitError("BAD_INPUT", "options 는 JSON 객체여야 해요"); } }
        const saved = await saveBrainWithSecrets(app, input, actor);
        show({ brain: saved }, `저장했어요: ${saved.name} [${saved.kind}·${authOf(saved).mode}]`);
        return EXIT.ok;
      }
      case "brain rm": {
        await deleteBrainWithSecrets(app, need(0, "모델 이름"), actor);
        show({ ok: true }, "모델을 지웠어요");
        return EXIT.ok;
      }
      case "brain probe": {
        const r = await probeBrain(app, getBrain(app, need(0, "모델 이름")), true);
        show({ probe: r }, [`${r.status}${r.version === null ? "" : ` (${r.version})`}`, ...r.checks.map((c) => `  [${c.level}] ${c.code}: ${c.message}`)].join("\n"));
        return r.status === "pass" ? EXIT.ok : EXIT.notPass;
      }
    }
    throw new UsageError(`모르는 명령: ${group} ${sub}`);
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

export async function brainKeyCommand(app: import("../core/app.ts").App, op: "set" | "clear", name: string, io: Io, readValue = () => readSecretLine(process.stdin, io.err)): Promise<number> {
  try {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new OrbitError("BAD_INPUT", "모델 이름의 모양을 확인해 주세요");
    if (authOf(getBrain(app, name)).mode !== "vault-key") throw new OrbitError("BAD_INPUT", "API 키 넣기 방식을 먼저 골라 주세요");
    if (op === "set" && !(await app.vault.status()).ok) throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소를 쓸 수 없어요. 환경변수 이름 방식을 써 주세요");
    const result = op === "set" ? await setBrainKey(app, name, await readValue(), actorOf()) : await clearBrainKey(app, name, actorOf());
    io.out(`키: ${result.present ? "있음" : "없음"}\n`);
    return EXIT.ok;
  } catch (e) {
    if (!(e instanceof OrbitError)) { io.err("거절됨(UNAVAILABLE): OS 자격 증명 저장소를 확인해 주세요\n"); return EXIT.refused; }
    io.err(`거절됨(${e.code}): ${e.message}\n`);
    return EXIT.refused;
  }
}
