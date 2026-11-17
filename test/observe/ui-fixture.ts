// Local UI fixture only: no daemon heartbeat, no real source tools or model calls.
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeApp } from "../helpers/app.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addSource, getSource, saveSource, setAction, setSourceSecret } from "../../src/observe/store.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { collect, errorsIn } from "../../src/observe/group.ts";
import { injectTool } from "../../src/observe/transport.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { startWeb } from "../../src/web/server.ts";
import "../../src/web/routes.ts";

const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const home = await mkdtemp(join(root, ".orb52-ui-"));
const vaultControl = join(home, "vault-unavailable");
const memory = createMemoryVault();
const vaultMode = () => existsSync(vaultControl) ? readFileSync(vaultControl, "utf8") : "ready";
const app = makeApp({ home, db: openDb(home), vault: { ...memory,
  status: async () => vaultMode() === "fixture only" ? { ok: false, reason: "가짜 시크릿 저장소 사용 불가 (화면 시험)" } : memory.status(),
  get: async ref => {
    if (vaultMode() === "read-failed") throw Error("fake-private-vault-path-and-value");
    return memory.get(ref);
  },
}, env: { ...childEnv(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } });
bootstrap(app);
injectTool(app, async () => ({ started: false, exitCode: "unknown", stdout: "", stderr: "fake fixture", bytes: Buffer.alloc(0), timedOut: false, truncated: false }));
const owner = addPerson(app, { name: "화면 시험" }, "fixture");
const p = createProject(app, { name: "가짜 운영 프로젝트" }, "fixture");
const lead = createAgent(app, { name: "fixture-lead", role: "lead", projectId: p.id }, "fixture");
const ops = createAgent(app, { name: "fixture-ops", role: "ops", projectId: p.id, reportsTo: lead.id }, "fixture");
const source = await addSource(app, { projectId: p.id, agentId: ops.id, name: "가짜 컨테이너 로그", connection: { kind: "ssh", target: { host: "example.internal", user: "operator", port: 22, auth: { kind: "password" } }, log: { kind: "docker-logs", container: "app-backend", since: "2026-10-20T00:00:00Z" }, sudo: true } }, owner.id);
await setSourceSecret(app, source.id, "password", "fake-ui-initial-password", owner.id);
source.pendingHost = { key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", fingerprint: "SHA256:fake-fingerprint-for-width-check-only-1234567890" };
source.status = "unreadable"; source.problem = "못 읽음 - 서버 지문을 먼저 확인하세요";
saveSource(app, source);
setAction(app, source.id, { name: "restart-app", kind: "docker-restart", target: "app-backend" }, owner.id);
const piece = (await errorsIn("ERROR 가짜 운영 로그입니다 token=[가림]\n at application.ts:25", getSource(app, source.id)))[0]!;
const { incident } = collect(app, source, piece, app.now().toISOString());
const ws = await startWeb(app, { port: 0 });
process.stdout.write(`UI_URL=${ws.url}/login?t=${mintLoginToken(app, owner.id)}\nWORK_URL=${ws.url}/#/work/${incident.workItemId}\nCONTROL_PATH=${vaultControl}\n`);
let closed = false;
async function close() {
  if (closed) return; closed = true;
  await ws.close(); app.db.close();
  if (!resolve(home).startsWith(root + "/") && !resolve(home).startsWith(root + "\\")) throw new Error("fixture boundary");
  await rm(home, { recursive: true, force: true });
  process.exit(0);
}
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data: string) => {
  if (data.trim() === "close") void close();
});
setTimeout(() => { void close(); }, 10 * 60_000);
