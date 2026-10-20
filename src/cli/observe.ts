import { readFile } from "node:fs/promises";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { localPerson } from "../daemon/client.ts";
import { actionsFor, addSource, configureSsh, confirmHost, listSources, observeTick, readSource, removeSource, scanHost, setAction } from "../observe/index.ts";
import { EXIT, type Io, UsageError, humanAtTerminal, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit observe source add --config <JSON 파일>       공개 설정만; 비밀 인증은 웹의 금고 입력 칸
  orbit observe source list|probe|scan-host|remove [id] [--json]
  orbit observe source confirm-host <id> --fingerprint <SHA256:…> (사람이 터미널에서 확인)
  orbit observe source configure <id> [--ssh-path <절대 경로>] [--sudo on|off] (전체 owner)
  orbit observe tick [--json]                          고정 읽기 명령 한 바퀴
  orbit observe action list <source-id>
  orbit observe action set <source-id> --name <이름> --kind systemctl-restart|docker-restart --target <이름> (전체 owner)`;
registerCommand("observe", { usage: USAGE, run: async (sub, rest, io: Io, home) => {
  if (!sub || !["source", "tick", "action"].includes(sub)) throw new UsageError("observe source|tick|action 을 고르세요");
  const p = parseArgs(rest, { values: ["config", "fingerprint", "ssh-path", "sudo", "name", "kind", "target"], bools: ["json"], maxPos: 2 });
  const app = openApp(home, io.env);
  try {
    const show = (x: unknown): number => { io.out(`${JSON.stringify(x, null, 2)}\n`); return EXIT.ok; };
    if (sub === "tick") return show(await observeTick(app));
    const verb = p.pos[0]; const id = p.pos[1] ?? "";
    if (sub === "source" && verb === "list") return show({ sources: listSources(app) });
    if (sub === "action" && verb === "list") return show({ actions: actionsFor(app, id) });
    // Configuration and trust can never be delegated by passing a claimed actor name.
    if (!humanAtTerminal(io)) throw new OrbitError("FORBIDDEN", "관측 설정·지문 확인은 사람이 터미널에서 직접 하세요");
    const person = localPerson(app);
    if (sub === "source") {
      if (verb === "add") {
        const file = str(p.flags.config); if (!file) throw new UsageError("--config 파일이 필요해요");
        const input = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
        if (input.secrets) throw new OrbitError("BAD_INPUT", "비밀 값은 파일·argv 대신 웹의 금고 입력 칸에서 넣으세요");
        return show(await addSource(app, input, person.id));
      }
      if (verb === "probe") return show(await readSource(app, id, true));
      if (verb === "scan-host") return show(await scanHost(app, id, person.id));
      if (verb === "confirm-host") return show(confirmHost(app, id, str(p.flags.fingerprint), person.id));
      if (verb === "remove") { await removeSource(app, id, person.id); return show({ ok: true }); }
      if (verb === "configure") {
        const sudo = str(p.flags.sudo); if (sudo && sudo !== "on" && sudo !== "off") throw new UsageError("--sudo on|off");
        return show(configureSsh(app, id, { ...(p.flags["ssh-path"] ? { sshPath: str(p.flags["ssh-path"]) } : {}), ...(sudo ? { sudo: sudo === "on" } : {}) }, person.id));
      }
    }
    if (sub === "action" && verb === "set") return show(setAction(app, id, { name: str(p.flags.name), kind: str(p.flags.kind), target: str(p.flags.target) }, person.id));
    throw new UsageError("모르는 관측 명령이에요");
  } finally { app.db.close(); }
} });
