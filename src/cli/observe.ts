import { readFile } from "node:fs/promises";
import type { App } from "../core/app.ts";
import { OrbitError, isId } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { localPerson } from "../daemon/client.ts";
import { getProject } from "../org/projects.ts";
import { actionsFor, addSource, clearSourceSecret, configureSsh, confirmHost, getSource, listSources, observeTick, owner, publicSource, readSource, removeSource, scanHost, setAction, setSourceSecret, type Source } from "../observe/index.ts";
import { fieldsFor, SECRET_FIELDS, vaultReady, type SecretField } from "../observe/secrets.ts";
import { readSecretLine } from "./secret-input.ts";
import { EXIT, type Io, UsageError, humanAtTerminal, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit observe source add --config <JSON 파일> [--repo <저장소 이름|루트 commit>]   공개 설정만; 비밀 인증은 별도 시크릿 저장소 입력, --repo 는 서비스(저장소)
  orbit observe source secret set|clear <id> --field password|key|passphrase|access-id|secret-key
                                                     숨김 입력 또는 표준 입력, 키는 PEM 여러 줄도 받음; 값 인자 금지
  orbit observe source list|probe|scan-host|remove [id] [--json]
  orbit observe source scan-host <id> --expect <SHA256:…>   알고 있는 지문과 같을 때만 바로 저장하고 다르면 막음
  orbit observe source confirm-host <id> --fingerprint <SHA256:…>   사람이 터미널에서 확인
  orbit observe source configure <id> [--ssh-path <절대 경로>] [--sudo on|off]   전체 owner 만
  orbit observe tick [--json]                          고정 읽기 명령 한 바퀴
  orbit observe action list <source-id>
  orbit observe action set <source-id> --name <이름> --kind systemctl-restart|docker-restart --target <이름>   전체 owner 만`;
export async function observeSecretCommand(app: App, op: "set" | "clear", id: string, field: SecretField, personId: string, io: Io, readValue = () => readSecretLine(process.stdin, io.err, { pem: field === "key" })): Promise<number> {
  if (!isId(id) || !id.startsWith("obs-")) throw new OrbitError("BAD_INPUT", "모니터링 소스 번호가 올바르지 않아요");
  if (io.env.ORBIT_BRAIN !== undefined || io.env.ORBIT_CHECK !== undefined) throw new OrbitError("FORBIDDEN", "모니터링 인증은 사람이 직접 입력하세요");
  owner(app, personId);
  if (!fieldsFor(getSource(app, id).connection).includes(field)) throw new OrbitError("BAD_INPUT", "소스의 인증 방식에 맞는 칸을 고르세요");
  if (op === "set") await vaultReady(app);
  const r = op === "set" ? await setSourceSecret(app, id, field, await readValue(), personId) : await clearSourceSecret(app, id, field, personId);
  io.out(`${r.field}: ${r.present ? "있음" : "없음"}\n`);
  return EXIT.ok;
}
/** --repo 값(#476) - 그 프로젝트 저장소의 이름(하나만 맞을 때) 또는 루트 commit. 못 찾으면 고를 수 있는 이름을 알려 준다. */
export function repoRootArg(app: App, projectId: unknown, value: string): string {
  if (typeof projectId !== "string" || projectId === "") throw new OrbitError("BAD_INPUT", "--repo 를 쓰려면 설정 파일에 projectId 가 있어야 해요");
  const repos = getProject(app, projectId).repos;
  const byRoot = repos.find((r) => r.rootCommit === value);
  if (byRoot) return byRoot.rootCommit;
  const byName = repos.filter((r) => r.name === value);
  if (byName.length === 1) return byName[0]!.rootCommit;
  const names = repos.map((r) => r.name).join(", ");
  throw new OrbitError("BAD_INPUT", byName.length > 1 ? "같은 이름의 저장소가 여럿이에요. --repo 에 루트 commit 을 적어 주세요" : `--repo 에 맞는 저장소가 이 프로젝트에 없어요. 고를 수 있는 저장소: ${names || "없음"}`);
}
registerCommand("observe", { usage: USAGE, run: async (sub, rest, io: Io, home) => {
  if (!sub || !["source", "tick", "action"].includes(sub)) throw new UsageError("observe source|tick|action 을 고르세요");
  if (sub === "source" && rest[0] === "secret") {
    const [, op, id, flag, field] = rest;
    if ((op !== "set" && op !== "clear") || !isId(id) || !id.startsWith("obs-") || rest.length !== 5 || flag !== "--field" || !SECRET_FIELDS.includes(field as SecretField)) throw new UsageError("사용법: observe source secret set|clear <id> --field <칸>. 비밀 값은 인자로 받지 않아요");
    const app = openApp(home, io.env);
    try { return await observeSecretCommand(app, op, id, field as SecretField, localPerson(app).id, io); }
    finally { app.db.close(); }
  }
  const p = parseArgs(rest, { values: ["config", "fingerprint", "expect", "ssh-path", "sudo", "name", "kind", "target", "repo"], bools: ["json"], maxPos: 2 });
  const app = openApp(home, io.env);
  try {
    const show = (x: unknown): number => { io.out(`${JSON.stringify(x, null, 2)}\n`); return EXIT.ok; };
    const visible = async (sources: Source[]): Promise<Source[]> => {
      const result: Source[] = [];
      for (const source of sources) result.push(await publicSource(app, source));
      return result;
    };
    if (sub === "tick") return show(await visible(await observeTick(app)));
    const verb = p.pos[0]; const id = p.pos[1] ?? "";
    if (sub === "source" && verb === "list") return show({ sources: await visible(listSources(app)) });
    if (sub === "action" && verb === "list") return show({ actions: actionsFor(app, id) });
    // Configuration and trust can never be delegated by passing a claimed actor name.
    if (!humanAtTerminal(io)) throw new OrbitError("FORBIDDEN", "모니터링 설정·지문 확인은 사람이 터미널에서 직접 하세요");
    const person = localPerson(app);
    if (sub === "source") {
      if (verb === "add") {
        const file = str(p.flags.config); if (!file) throw new UsageError("--config 파일이 필요해요");
        const input = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
        if (input.secrets) throw new OrbitError("BAD_INPUT", "비밀 값은 파일·argv 대신 웹의 시크릿 저장소 입력 칸에서 넣으세요");
        const repo = str(p.flags.repo);
        return show(await addSource(app, repo ? { ...input, repoRoot: repoRootArg(app, input.projectId, repo) } : input, person.id));
      }
      if (verb === "probe") return show(await publicSource(app, await readSource(app, id, true)));
      if (verb === "scan-host") return show(await publicSource(app, await scanHost(app, id, person.id, str(p.flags.expect))));
      if (verb === "confirm-host") return show(await publicSource(app, confirmHost(app, id, str(p.flags.fingerprint), person.id)));
      if (verb === "remove") { await removeSource(app, id, person.id); return show({ ok: true }); }
      if (verb === "configure") {
        const sudo = str(p.flags.sudo); if (sudo && sudo !== "on" && sudo !== "off") throw new UsageError("--sudo on|off");
        return show(await publicSource(app, await configureSsh(app, id, { ...(p.flags["ssh-path"] ? { sshPath: str(p.flags["ssh-path"]) } : {}), ...(sudo ? { sudo: sudo === "on" } : {}) }, person.id)));
      }
    }
    if (sub === "action" && verb === "set") return show(setAction(app, id, { name: str(p.flags.name), kind: str(p.flags.kind), target: str(p.flags.target) }, person.id));
    throw new UsageError("모르는 모니터링 명령이에요");
  } finally { app.db.close(); }
} });
