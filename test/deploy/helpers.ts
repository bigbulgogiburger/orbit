import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import { createMemoryVault } from "../../src/vault/index.ts";
import { addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { createTarget, getTarget, type DeploymentTransport } from "../../src/deploy/index.ts";
import { setSecret } from "../../src/deploy/credentials.ts";
import { requestCard, verifyTarget } from "../../src/deploy/operations.ts";
import { receiveApproval } from "../../src/approvals/approvals.ts";
import { initRepo } from "../runner/helpers.ts";
import { git } from "../../src/runner/git.ts";
import { memApp, diskApp } from "../web/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { deploymentTransport } from "../../src/deploy/transport.ts";
export const TOKEN = "deploy-sentinel-q79-very-private";
export const XML = "<project><properties><hudson.model.ParametersDefinitionProperty><parameterDefinitions><hudson.model.StringParameterDefinition><name>ORBIT_DEPLOYMENT_ID</name></hudson.model.StringParameterDefinition><hudson.model.StringParameterDefinition><name>ORBIT_COMMIT</name></hudson.model.StringParameterDefinition></parameterDefinitions></hudson.model.ParametersDefinitionProperty></properties></project>";
export async function world(tls?: {key:Buffer;cert:Buffer}, disk = false, opts: { budget?: boolean } = {}) {
  const app = disk ? diskApp(tmp("deploy-disk-")) : memApp({ vault: createMemoryVault() });
  if (disk) app.vault = createMemoryVault();
  const owner = addPerson(app, { name: "owner" }, "test");
  const p = createProject(app, { name: "deploy project" }, "test");
  if (opts.budget !== false) createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const repo = initRepo({ "readme.txt": "fixture" });
  const project = addRepo(app, { repoDir: repo.dir, projectId: p.id, actor: "test" });
  const root = project.repos[0]!.rootCommit;
  const branch = git(repo.dir, ["symbolic-ref", "--short", "HEAD"]).trim();
  git(repo.dir, ["update-ref", "refs/remotes/origin/" + branch, repo.head]);
  const state = { posts: 0, gets: 0, xml: XML, result: "SUCCESS", revision: repo.head as string | null, drop: false, status: 201, buildParams: true, params: {} as Record<string, string>, auth: [] as string[], closes: 0, open: null as (() => Promise<void>) | null, configWait: null as Promise<void>|null, configStatus: 200, paramNames: ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT"] as string[], beforePost: null as (()=>void)|null,
    buildingPolls: 0, buildPolls: 0, queueStatus: 200, queueExecutable: true, queueDrop: false, queueInvalid: false, queueWaitingPolls: 0, queuePolls: 0, queueCancelled: false, buildListed: false, buildListQueueId: 7, buildLists: 0, replyOrigin:null as string|null };
  let endpoint = "";
  const handler: http.RequestListener = (req, res) => {
    const origin=state.replyOrigin??endpoint;
    state.auth.push(String(req.headers.authorization ?? ""));
    if (req.method === "POST") {
      state.posts++; let body = "";
      req.on("data", b => { body += String(b); });
      req.on("end", () => {
        state.params = Object.fromEntries(new URLSearchParams(body));
        if (state.drop) { req.socket.destroy(); return; }
        res.writeHead(state.status, { Location: origin + "/queue/item/7/" }); res.end();
      }); return;
    }
    state.gets++;
    if (req.url?.includes("/queue/api/json?")) { res.end(JSON.stringify({items:[{id:7,task:{url:origin+"/job/release/"},actions:[{parameters:Object.entries(state.params).map(([name,value])=>({name,value}))}]}]})); return; }
    if (req.url?.endsWith("/config.xml")) { if (state.configStatus !== 200) { res.statusCode = state.configStatus; res.end("no ExtendedRead"); return; } void (state.configWait??Promise.resolve()).then(()=>res.end(state.xml)); return; }
    if (req.url?.startsWith("/job/release/api/json?") && req.url.includes("parameterDefinitions")) { res.end(JSON.stringify({ property: [{}, { parameterDefinitions: state.paramNames.map(name => ({ name })) }] })); return; }
    if (req.url?.includes("/queue/item/7/api/json")) {
      state.queuePolls++;
      if (state.queueDrop) { req.socket.destroy(); return; }
      res.statusCode=state.queueStatus;
      const ready=state.queueExecutable&&state.queuePolls>state.queueWaitingPolls;
      res.end(state.queueInvalid?"invalid JSON":JSON.stringify({ id: 7, cancelled:state.queueCancelled, _class:ready?"hudson.model.Queue$LeftItem":"hudson.model.Queue$WaitingItem", ...(ready?{executable:{number:42,url:origin+"/job/release/42/"}}:{}) })); return;
    }
    if (req.url?.startsWith("/job/release/api/json?")) {
      state.buildLists++;
      res.end(JSON.stringify({builds:state.buildListed?[{number:42,queueId:state.buildListQueueId,actions:[{parameters:Object.entries(state.params).map(([name,value])=>({name,value}))}]}]:[]})); return;
    }
    res.end(JSON.stringify({ number: 42, queueId: 7, building: state.buildPolls++ < state.buildingPolls, result: state.result, actions: [{ parameters: state.buildParams ? Object.entries(state.params).map(([name,value]) => ({ name, value })) : [] }, ...(state.revision === null ? [] : [{ lastBuiltRevision: { SHA1: state.revision } }])] }));
  };
  const server=tls?https.createServer(tls,handler):http.createServer(handler);
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  endpoint = "https://127.0.0.1:" + port;
  const transport: DeploymentTransport = tls?deploymentTransport:{ open: async () => {
    await state.open?.();
    return {
      request: (method, path, authorization, body, beforeSend) => new Promise((resolve, reject) => {
        if(method==="POST")state.beforePost?.();
        beforeSend?.();
        const req = http.request({ host: "127.0.0.1", port, path, method, agent: false, headers: { authorization, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) } }, res => {
          let data = ""; res.on("data", b => { data += String(b); }); res.on("end", () => resolve({ status: res.statusCode!, location: res.headers.location, body: data }));
        });
        req.on("error", reject); req.end(body);
      }),
      close: async () => { state.closes++; },
    };
  }};
  let target = await createTarget(app, { name: "test Jenkins", projectId: p.id, endpoint, job: "release", transport: { kind: "https" }, parameters: {} }, owner.id);
  await setSecret(app, target.id, "username", "jenkins-user", owner.id);
  await setSecret(app, target.id, "token", TOKEN, owner.id);
  target = await verifyTarget(app, target.id, getTarget(app, target.id).version, owner.id, transport);
  // 사람이 보고 있던 commit(#434) - 시험 저장소의 지금 branch 끝. 서버가 돌려준 값이 아니라 시험이 직접 읽는다.
  const head = () => git(repo.dir, ["rev-parse", "refs/heads/" + branch]).trim();
  const card = async (expectedCommit = head()) => requestCard(app, target.id, { root, branch, remote: "origin", reason: "모의 배포", parameters: {}, expectedCommit }, owner.id, transport);
  const answer = (a: Awaited<ReturnType<typeof card>>) => receiveApproval(app, { id: a.id, answer: "approve", personId: owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  const close = async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); };
  return { app, owner, project: p, root, repo, branch, head, target, transport, state, card, answer, close };
}
