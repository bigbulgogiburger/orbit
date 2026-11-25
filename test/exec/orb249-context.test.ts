// ORB-249 - 맥 Docker Desktop: context 를 비운 docker 장소가 default 엔진(/var/run/docker.sock)에 못 닿으면,
// 이 PC 의 다른 이 PC 엔진 context(desktop-linux 등)를 제안하고 「이 엔진으로 바꾸기」로 고친다. 원격(tcp·ssh) context 는 제안·바꾸기 모두 안 한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { App } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { createLocation, doctorLocation, getLocation, localContexts, switchDockerContext } from "../../src/exec/index.ts";
import { addPerson } from "../../src/org/projects.ts";
import { makeApp } from "../helpers/app.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { fakeBin } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => { for (const d of dbs) d.close(); });
after(cleanupAll);
after(cleanup);

function appWith(env: NodeJS.ProcessEnv): App {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-orb249-home-"), db, env });
  bootstrap(app);
  return app;
}

const DESKTOP = "unix:///Users/dev/.docker/run/docker.sock";
const MAC = { "desktop-linux": DESKTOP, far: "tcp://10.0.0.5:2376", sshy: "ssh://dev@build.example.invalid", farpipe: "npipe:////buildhost/pipe/docker_engine" };

test("ORB-249 localContexts: 한 줄에 하나(docker 28)·배열(옛 판) 둘 다 - default·원격(tcp·ssh·다른 PC 파이프)은 빼고, 지금 쓰는 것을 앞에", () => {
  const line = (Name: string, DockerEndpoint: string, Current = false) => JSON.stringify({ Current, Description: "", DockerEndpoint, Error: "", Name });
  const lines = [line("default", "unix:///var/run/docker.sock"), line("colima", "unix:///Users/dev/.colima/default/docker.sock"), line("desktop-linux", DESKTOP, true), line("far", "tcp://10.0.0.5:2376"), line("sshy", "ssh://dev@b"), line("farpipe", "npipe:////buildhost/pipe/docker_engine"), line("winpipe", "npipe:////./pipe/dockerDesktopLinuxEngine"), "깨진 줄 {", line("-x", DESKTOP)].join("\n");
  assert.deepEqual(localContexts(lines), ["desktop-linux", "colima", "winpipe"]);
  assert.deepEqual(localContexts(`[${[line("default", "unix:///var/run/docker.sock"), line("desktop-linux", DESKTOP)].join(",")}]`), ["desktop-linux"]);
  assert.deepEqual(localContexts(""), []);
  assert.deepEqual(localContexts(line("far", "tcp://10.0.0.5:2376")), [], "원격 엔진을 제안했다");
});

test("ORB-249 헬스 체크: default 소켓이 없고 desktop-linux 가 있으면 제안 · 요약은 해요체 한국어(영어 원문은 detail, 잘리지 않음) → 바꾸면 헬스 체크 통과", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: MAC } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const before = await doctorLocation(app, "box", "test");
  assert.equal(before.ok, false);
  assert.equal(before.suggestContext, "desktop-linux");
  assert.match(before.reason ?? "", /^데몬 꺼짐 - 이 PC 의 기본 docker 엔진\(context default\)에 닿지 못했어요/);
  assert.equal(before.unreachable, true);
  assert.equal(/Cannot connect|failed to connect|[A-Za-z]{12,}/.test(before.reason ?? ""), false, `요약에 영어 원문이 섞였다: ${before.reason}`);
  assert.match(before.detail ?? "", /Cannot connect to the Docker daemon at unix:\/\/\/var\/run\/docker\.sock\. Is the docker daemon running\?$/, "원문이 끝까지 오지 않았다");
  // 목록은 읽기만 - 제안한 엔진에 접속(version)하지 않았다
  assert.equal(bin.calls().some((c) => c.tool === "docker" && c.argv.join(" ") === "context ls --format json"), true);
  assert.equal(bin.calls().some((c) => c.tool === "docker" && c.argv.slice(0, 3).join(" ") === "--context desktop-linux version"), false);

  const moved = await switchDockerContext(app, "box", "desktop-linux", "test");
  assert.equal(moved.kind === "docker" && moved.config.context, "desktop-linux");
  assert.equal(moved.kind === "docker" && moved.config.image, "node:22-bookworm", "이미지까지 바뀌었다");
  assert.ok(listAudit(app, { limit: 20 }).some((a) => a.action === "exec.context" && a.subject === moved.id));
  const afterSwitch = await doctorLocation(app, "box", "test");
  assert.equal(afterSwitch.ok, true, afterSwitch.reason ?? "");
  assert.equal(afterSwitch.suggestContext, null);
  assert.equal(afterSwitch.detail, null);
});

test("ORB-249 reject: 원격 context(tcp·ssh·다른 PC 파이프)는 제안하지 않고, 직접 보내도 바꾸지 않는다(HOLD, 설정 그대로)", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: { far: MAC.far, sshy: MAC.sshy, farpipe: MAC.farpipe }, contextListArray: true } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const d = await doctorLocation(app, "box", "test");
  assert.equal(d.ok, false);
  assert.equal(d.suggestContext, null, "원격 엔진을 제안했다");
  for (const c of ["far", "sshy", "farpipe", "ghost", "default", "", "-x"]) {
    await assert.rejects(switchDockerContext(app, "box", c, "test"), (e: Error & { code?: string }) => ["HOLD", "BAD_INPUT"].includes(e.code ?? ""), c);
  }
  const loc = getLocation(app, "box");
  assert.equal(loc.kind === "docker" && loc.config.context, null, "원격 context 로 바뀌었다");
  createLocation(app, { kind: "ssh", name: "far-ssh", config: { host: "build.example.invalid", remoteRoot: "/srv/r" } }, "test");
  await assert.rejects(switchDockerContext(app, "far-ssh", "desktop-linux", "test"), /docker 실행 환경만/); // ORB-432: '장소' → '실행 환경'
});

test("ORB-249 헬스 체크: default 엔진이 되면 제안 없음 · context 를 고른 장소는 목록을 읽지 않는다", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: MAC } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const ok = await doctorLocation(app, "box", "test");
  assert.deepEqual([ok.ok, ok.suggestContext], [true, null]);
  bin.set({ docker: { down: true, contexts: MAC } });
  createLocation(app, { kind: "docker", name: "picked", config: { image: "node:22-bookworm", context: "desktop-linux" } }, "test");
  const picked = await doctorLocation(app, "picked", "test");
  assert.equal(picked.ok, false);
  assert.equal(picked.suggestContext, null);
  assert.match(picked.reason ?? "", /docker context desktop-linux 의 엔진에 닿지 못했어요/);
  assert.equal(bin.calls().some((c) => c.argv.join(" ") === "context ls --format json"), false, "고른 context 가 있는데 다른 엔진을 찾았다");
});

test("ORB-249 API: 엔진 바꾸기는 전체 owner 만(approver·viewer 403), 바꾼 뒤 목록에 보인다", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: MAC } });
  const app = appWith(bin.env());
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const box = createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const ws = await serve(app);
  for (const who of [approver, viewer]) {
    const c = client(ws, await login(app, ws, who.id));
    const r = await c.post(`/api/exec-locations/${box.id}/context`, { context: "desktop-linux" });
    assert.equal(r.status, 403, who.name);
  }
  const o = client(ws, await login(app, ws, owner.id));
  const doc = await o.post(`/api/exec-locations/${box.id}/doctor`, {});
  assert.equal(doc.status, 200);
  assert.equal((doc.json as { suggestContext: string | null }).suggestContext, "desktop-linux");
  const far = await o.post(`/api/exec-locations/${box.id}/context`, { context: "far" });
  assert.equal(far.status, 409, far.text);
  const r = await o.post(`/api/exec-locations/${box.id}/context`, { context: "desktop-linux" });
  assert.equal(r.status, 200, r.text);
  const list = await o.get("/api/exec-locations");
  const row = (list.json as { locations: { id: string; config: { context?: string | null } }[] }).locations.find((l) => l.id === box.id);
  assert.equal(row?.config.context, "desktop-linux");
});

test("ORB-249 화면: 헬스 체크 실패면 원문은 접힌 '자세히', 제안이 있으면 「이 엔진으로 바꾸기」(context API → 다시 헬스 체크)", async () => {
  const { readFileSync } = await import("node:fs");
  const e = readFileSync(new URL("../../ui/src/pages/exec.tsx", import.meta.url), "utf8");
  const detail = e.slice(e.indexOf("function DoctorDetail"), e.indexOf("function SuggestContext"));
  assert.match(detail, /<details[\s\S]*<summary[^>]*>자세히/);
  assert.match(detail, /whitespace-pre-wrap \[overflow-wrap:anywhere\]/, "원문이 잘리지 않고 줄바꿈되게");
  const s = e.slice(e.indexOf("function SuggestContext"), e.indexOf("function ToolCard"));
  assert.match(s, /post\(`\/api\/exec-locations\/\$\{enc\(l\.id\)\}\/context`, \{ context \}\)/);
  assert.match(s, /post<LocationDoctor>\(`\/api\/exec-locations\/\$\{enc\(l\.id\)\}\/doctor`, \{\}\)/, "바꾼 뒤 다시 헬스 체크하지 않는다");
  assert.match(s, /이 엔진으로 바꾸기/);
  assert.match(e, /\{doc && !doc\.ok && owner && doc\.suggestContext && <SuggestContext l=\{l\} context=\{doc\.suggestContext\} onDone=\{setDoc\} \/>\}/);
  assert.match(e, /\{doc && !doc\.ok && <DoctorDetail text=\{doc\.detail\} \/>\}/);
  assert.match(e, /\{d && !d\.ok && <DoctorDetail text=\{d\.detail\} \/>\}/);
});
