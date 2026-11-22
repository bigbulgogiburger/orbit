// Isolated headless browser for 360px checks. Built-in CDP + WebSocket only; no dependency or user's browser profile.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const [browserPath, loginUrl, workUrl, results, vaultControl] = process.argv.slice(2);
if (!browserPath || !loginUrl || !workUrl || !results) throw new Error("browser, local login URL, work URL, results directory required");
const origin = new URL(loginUrl).origin;
if (new URL(loginUrl).hostname !== "127.0.0.1" || new URL(workUrl).origin !== origin) throw new Error("local fixture only");
const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const profile = await mkdtemp(join(root, ".orb52-browser-"));
const browser = spawn(browserPath, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--metrics-recording-only", "about:blank"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
let browserErrors = "";
browser.stderr.on("data", b => { browserErrors = (browserErrors + b).slice(-4000); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let socket; let counter = 0; const pending = new Map(); const evidence = [];
function send(method, params = {}, sessionId) {
  const id = ++counter;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (v) => { clearTimeout(timer); reject(v); } });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
let session;
const secretRequests = [];
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}
async function wait(expression) {
  for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(100); }
  throw new Error(`UI condition not reached: ${expression}`);
}
async function click(text) {
  await evaluate(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)});if(!e)throw new Error('button missing');e.click()})()`);
}
async function fill(label, value) {
  await evaluate(`(()=>{const l=[...document.querySelectorAll('label')].find(e=>e.textContent.trim().startsWith(${JSON.stringify(label)}));const e=l?.querySelector('input,select,textarea')??document.getElementById(l?.htmlFor);if(!e)throw new Error('input missing');const p=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`);
  await pause(100);
}
async function capture(name) {
  await pause(150);
  const metrics = await evaluate(`(()=>{const d=document.querySelector('[role="dialog"]');return {width:innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,dialog:d?{width:d.getBoundingClientRect().width,clientWidth:d.clientWidth,scrollWidth:d.scrollWidth}:null,errors:[...document.querySelectorAll('[role="alert"]')].map(x=>x.textContent)}})()`);
  if (metrics.width !== 360 || metrics.scrollWidth > 360 || (metrics.dialog && metrics.dialog.scrollWidth > metrics.dialog.clientWidth + 1)) throw new Error(`horizontal overflow: ${JSON.stringify(metrics)}`);
  const png = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, session);
  await writeFile(join(results, `${name}.png`), Buffer.from(png.data, "base64"));
  evidence.push({ name, ...metrics });
}
try {
  let portData;
  for (let i = 0; i < 100 && browser.exitCode === null; i++) { try { portData = await readFile(join(profile, "DevToolsActivePort"), "utf8"); break; } catch { await pause(100); } }
  if (!portData) throw new Error(`headless browser did not start (exit ${browser.exitCode}): ${browserErrors}`);
  const [port, endpoint] = portData.trim().split(/\r?\n/);
  socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((r, j) => { socket.addEventListener("open", r, { once: true }); socket.addEventListener("error", j, { once: true }); });
  socket.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result); }
    if (m.method === "Fetch.requestPaused") {
      const request = m.params.request;
      if (request.method === "POST" && request.url === origin + "/api/observe/sources") {
        const body = JSON.parse(request.postData ?? "{}");
        secretRequests.push({ method: "POST", configOnly: !Object.hasOwn(body, "secrets") &&
          !JSON.stringify(body).includes("fake-ui-") });
      }
      if (request.method === "PUT" && /\/api\/observe\/sources\/[^/]+\/secret$/.test(request.url)) {
        const body = JSON.parse(request.postData ?? "{}");
        secretRequests.push({ method: "PUT", field: body.field,
          shape: Object.keys(body).sort().join(",") === "field,value" });
      }
      const allow = m.params.request.url.startsWith(origin + "/") || m.params.request.url.startsWith("data:");
      void send(allow ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: m.params.requestId, ...(allow ? {} : { errorReason: "BlockedByClient" }) }, m.sessionId).catch(() => {});
    }
  });
  const target = await send("Target.createTarget", { url: "about:blank" });
  session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })).sessionId;
  await send("Page.enable", {}, session); await send("Runtime.enable", {}, session);
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, session);
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: false }, session);
  await send("Page.navigate", { url: loginUrl }, session);
  await wait("document.querySelector('main h1') !== null");
  await send("Page.navigate", { url: origin + "/#/observe" }, session);
  await wait("document.querySelector('main h1')?.textContent === '관측' && document.querySelector('main')?.textContent.includes('가짜 컨테이너 로그')");
  await capture("observe-360");
  await click("바꾸기");
  await wait("document.querySelector('input[autocomplete=new-password]') !== null");
  if (await evaluate("document.querySelector('input[autocomplete=new-password]').value") !== "") throw Error("stored secret refilled");
  await fill("SSH 비밀번호 새 값", "fake-ui-changed-password");
  await click("저장");
  await wait("document.querySelector('input[autocomplete=new-password]') === null");
  await evaluate("[...document.querySelectorAll('main p')].find(e=>e.textContent.includes('OS 금고')).scrollIntoView({block:'start'})");
  await capture("observe-secret-present-360");
  await click("지우기");
  await wait("!document.querySelector('main button') || ![...document.querySelectorAll('main button')].some(e=>e.textContent.trim()==='바꾸기')");
  await capture("observe-secret-absent-360");
  await click("원천 더하기"); await wait("document.querySelector('[role=dialog]') !== null"); await capture("observe-add-kind-360");
  await fill("원천 이름", "가짜 추가 원천");
  const project = await evaluate("document.querySelector('[role=dialog] select[required] option:nth-child(2)').value");
  await fill("프로젝트", project);
  const agent = await evaluate("[...document.querySelectorAll('[role=dialog] label')].find(l=>l.textContent.includes('관측 에이전트')).querySelector('option:nth-child(2)').value");
  await fill("관측 에이전트", agent); await click("다음"); await wait("document.querySelector('[role=dialog]')?.textContent.includes('연결 방식')"); await capture("observe-add-connection-360");
  await fill("서버 주소", "example.internal"); await fill("사용자 이름", "operator"); await fill("컨테이너 이름", "app-backend");
  await click("다음"); await wait("document.querySelector('[role=dialog]')?.textContent.includes('인증 방식')");
  await fill("인증 방식", "key-content"); await capture("observe-add-auth-360");
  await fill("개인 키 내용", "-----BEGIN OPENSSH PRIVATE KEY-----\nfake-ui-key-content\n-----END OPENSSH PRIVATE KEY-----\n");
  await fill("키 암호", "fake-ui-key-passphrase");
  await click("원천 저장");
  await wait("!document.querySelector('[role=dialog]') && document.querySelector('main').textContent.includes('가짜 추가 원천')");
  const presence = await evaluate(`(async()=>{const r=await (await fetch('/api/observe/sources')).json();const s=r.sources.find(s=>s.name==='가짜 추가 원천');return {present:s?.secretPresent,noValues:!JSON.stringify(r).includes('fake-ui-'),noInputs:![...document.querySelectorAll('input,textarea')].some(e=>e.value.includes('fake-ui-'))}})()`);
  if (!presence.present?.key || !presence.present?.passphrase || !presence.noValues || !presence.noInputs) throw Error("key/presence boundary failed");
  if (!secretRequests.some(r=>r.method==='POST'&&r.configOnly) || secretRequests.some(r=>r.method==='POST'&&!r.configOnly) || !secretRequests.some(r=>r.field==='key'&&r.shape) || !secretRequests.some(r=>r.field==='passphrase'&&r.shape)) throw Error("separate request boundary failed");
  evidence.push({ name: "secret-request-boundary", presence, requests: secretRequests });
  await click("원천 더하기");
  await fill("종류", "cloudwatch"); await fill("원천 이름", "가짜 AWS 원천");
  await fill("프로젝트", project); await fill("관측 에이전트", agent);
  await click("다음"); await fill("로그 그룹", "/fake/ui"); await click("다음");
  await fill("AWS 인증", "keys");
  await fill("접근 키 ID", "fake-ui-access-id"); await fill("비밀 접근 키", "fake-ui-secret-key");
  await click("원천 저장");
  await wait("!document.querySelector('[role=dialog]') && document.querySelector('main').textContent.includes('가짜 AWS 원천')");
  const aws = await evaluate(`(async()=>{const r=await (await fetch('/api/observe/sources')).json();const s=r.sources.find(s=>s.name==='가짜 AWS 원천');return {present:s?.secretPresent,noValues:!JSON.stringify(r).includes('fake-ui-')}})()`);
  if (!aws.present?.['access-id'] || !aws.present?.['secret-key'] || !aws.noValues) throw Error("AWS presence boundary failed");
  await evaluate("[...document.querySelectorAll('main h2')].find(e=>e.textContent.includes('가짜 AWS 원천')).scrollIntoView({block:'start'})");
  await capture("observe-aws-secret-360");
  evidence.push({ name: "aws-presence", ...aws });
  if (vaultControl) {
    const controlDir = await realpath(dirname(resolve(vaultControl)));
    if (basename(vaultControl) !== "vault-unavailable" || dirname(controlDir) !== await realpath(tmpdir()) || !basename(controlDir).startsWith(".orb52-ui-"))
      throw Error("fixture control boundary");
    await writeFile(vaultControl, "read-failed", "utf8");
    await evaluate("location.reload()");
    await wait("document.querySelector('main')?.textContent.includes('확인 불가') && document.querySelector('main')?.textContent.includes('금고 항목을 읽지 못했어요')");
    const unknown = await evaluate(`(async()=>{const [s,v]=await Promise.all([fetch('/api/observe/sources').then(r=>r.json()),fetch('/api/vault/status').then(r=>r.json())]);return {statusOk:v.ok,allUnknown:s.sources.every(s=>Object.values(s.secretPresent).every(p=>p===null)),noPrivateDetail:!JSON.stringify(s).includes('fake-private-vault-path-and-value')}})()`);
    if (!unknown.statusOk || !unknown.allUnknown || !unknown.noPrivateDetail) throw Error("unknown presence boundary failed");
    await evaluate("[...document.querySelectorAll('main p')].find(e=>e.textContent.includes('OS 금고')).parentElement.scrollIntoView({block:'center'})");
    await capture("observe-vault-unknown-360");
    evidence.push({ name: "unknown-presence", ...unknown });
    await writeFile(vaultControl, "fixture only", "utf8");
    await evaluate("location.reload()");
    await wait("document.querySelector('main')?.textContent.includes('가짜 금고 사용 불가 (화면 시험)')");
    if (await evaluate("[...document.querySelectorAll('main button')].some(e=>['바꾸기','넣기'].includes(e.textContent.trim())&&!e.disabled)")) throw Error("unavailable vault input enabled");
    await evaluate("[...document.querySelectorAll('main p')].find(e=>e.textContent.includes('OS 금고')).scrollIntoView({block:'start'})");
    await capture("observe-vault-unavailable-360");
  }
  await send("Page.navigate", { url: workUrl }, session);
  await wait("document.querySelector('main')?.textContent.includes('관측 자료 ·')"); await capture("observe-work-360");
  await writeFile(join(results, "ui-360.json"), JSON.stringify(evidence, null, 2) + "\n", "utf8");
  process.stdout.write(`UI_360_PASS ${evidence.filter(e => e.width === 360).length} screenshots / ${evidence.length} records\n`);
} finally {
  if (socket?.readyState === WebSocket.OPEN) await send("Browser.close").catch(() => {});
  socket?.close();
  if (browser.exitCode === null) await Promise.race([new Promise((r) => browser.once("exit", r)), pause(3000)]);
  if (browser.exitCode === null) browser.kill();
  if (!resolve(profile).startsWith(root + "/") && !resolve(profile).startsWith(root + "\\")) throw new Error("browser profile boundary");
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
