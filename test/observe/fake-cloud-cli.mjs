import { appendFileSync, copyFileSync, existsSync, linkSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Shared fake-only setup. Real vendor tools and user configuration are never touched. */
export async function templateWorld(cloud = "aws", auth = "cli-login") {
  const { memApp } = await import("../web/helpers.ts");
  const { createMemoryVault } = await import("../../src/vault/index.ts");
  const { addPerson, createProject } = await import("../../src/org/projects.ts");
  const { createAgent } = await import("../../src/org/agents.ts");
  const { createBudget } = await import("../../src/budget/budget.ts");
  const { addSource } = await import("../../src/observe/store.ts");
  const { injectTool } = await import("../../src/observe/transport.ts");
  const { runArgv } = await import("../../src/runner/proc.ts");
  const { childEnv } = await import("../../src/runner/secrets.ts");
  const { proposeTemplate } = await import("../../src/observe/template-card.ts");
  const { receiveApproval, applyApproval } = await import("../../src/approvals/approvals.ts");
  const app = memApp({ vault: createMemoryVault() });
  app.env = { ...childEnv(process.env), HOME: app.home, USERPROFILE: app.home, APPDATA: app.home, LOCALAPPDATA: app.home, GH_TOKEN: "fake-host-private-value", ORBIT_LOGIN_TOKEN: "fake-orbit-private-value", OPENAI_API_KEY: "fake-model-private-value", AZURE_CONFIG_DIR: app.home, CLOUDSDK_CONFIG: app.home };
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "가짜 클라우드" }, "test");
  const agent = createAgent(app, { name: "watcher", role: "lead", projectId: project.id }, "test");
  const ops = createAgent(app, { name: "operator", role: "ops", projectId: project.id, reportsTo: agent.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const s = await addSource(app, { projectId: project.id, agentId: agent.id, name: "틀 원천", connection: { kind: "cli-template", cloud, auth: { kind: auth } } }, owner.id);
  const cli = { aws: "aws", azure: "az", gcp: "gcloud", ncp: "ncloud", nhn: "nhncloud" }[cloud];
  const exe = join(app.home, cli + (process.platform === "win32" ? ".exe" : ""));
  // ResolveExecutable sees an actual executable; only injectTool executes the harmless Node fixture.
  try { linkSync(process.execPath, exe); } catch { copyFileSync(process.execPath, exe); }
  const spec = {
    cli, program: { exe, prefix: [] },
    args: cli === "aws" ? ["logs", "filter-log-events", "--start-time", { slot: "start" }, "--end-time", { slot: "end" }, "--filter-pattern", { slot: "filter" }] : cli === "az" ? ["monitor", "log-analytics", "query", "--workspace", "fake-workspace", "--analytics-query", { slot: "filter" }] : cli === "gcloud" ? ["logging", "read", "--filter", { slot: "filter" }] : ["logs", "read"],
    slots: cli === "aws" ? { start: { format: "epoch-ms" }, end: { format: "epoch-ms" }, filter: { max: 256, fallback: "ERROR" } } : ["az", "gcloud"].includes(cli) ? { filter: { max: 256, fallback: "ERROR" } } : {},
    parse: { mode: "json", items: "events", time: "timestamp", timeFormat: "epoch-ms", message: "message", id: "id", ...(cli === "aws" ? { next: "nextToken" } : {}) },
    env: auth === "keys" ? [{ name: "AWS_ACCESS_KEY_ID", field: "access-id" }, { name: "AWS_SECRET_ACCESS_KEY", field: "secret-key" }] : [],
  };
  const config = join(app.home, "fake-cloud-config.json");
  const record = join(app.home, "fake-cloud-record.jsonl");
  const fixture = (extra = {}) => writeFileSync(config, JSON.stringify({ stdout: JSON.stringify({ events: [{ id: "fake-event", timestamp: app.now().getTime(), message: "ERROR fake database unavailable" }] }), ...extra }));
  fixture();
  injectTool(app, async (program, args, o) => {
    const cfg = JSON.parse(readFileSync(config, "utf8"));
    const r = await runArgv(process.execPath, [fileURLToPath(import.meta.url), program, ...args], { ...o, env: { ...o.env, ORBIT_FAKE_CONFIG: config, ORBIT_FAKE_RECORD: record }, ...(cfg.timeoutSec ? { timeoutSec: cfg.timeoutSec } : {}) });
    return { ...r, ...(cfg.truncated ? { truncated: true } : {}) };
  });
  const calls = () => existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map(x => JSON.parse(x)) : [];
  const propose = (value = spec) => proposeTemplate(app, s.id, value, owner.id);
  const apply = card => { receiveApproval(app, { id: card.id, answer: "approve", personId: owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true }); return applyApproval(app, card.id, "test"); };
  return { app, owner, project, agent, ops, s, spec, exe, fixture, calls, propose, apply };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = JSON.parse(readFileSync(process.env.ORBIT_FAKE_CONFIG, "utf8"));
  appendFileSync(process.env.ORBIT_FAKE_RECORD, JSON.stringify({ program: process.argv[2], args: process.argv.slice(3), cwd: process.cwd(), cwdFiles: readdirSync(process.cwd()), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ORBIT_FAKE_"))) }) + "\n");
  if (config.sleepMs) await new Promise(resolve => setTimeout(resolve, config.sleepMs));
  process.stdout.write(config.stdout ?? ""); process.stderr.write(config.stderr ?? ""); process.exitCode = config.exitCode ?? 0;
}
