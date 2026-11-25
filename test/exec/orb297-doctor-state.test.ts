// ORB-297 S60·S61 - 실행 장소 검진: 결과를 서버가 마지막 결과로 기억해 새로 고침 뒤에도 보이고(설정이 바뀌면 버림),
// context 장소가 엔진에 닿으면 도구 표도 'docker 있음'으로 - 한 화면에 '쓸 수 없음'과 '엔진 연결 됨'이 엇갈리지 않게.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { createLocation, doctorLocation, getLocation, lastDoctor, lastLocationDoctor, switchDockerContext } from "../../src/exec/index.ts";
import { newerDoctor, toolVerdict } from "../../ui/src/lib/exec-doctor.ts";
import { makeApp } from "../helpers/app.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { fakeBin } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => { for (const d of dbs) d.close(); });
after(cleanupAll);
const MAC = { "desktop-linux": "unix:///Users/dev/.docker/run/docker.sock" };
function appWith(env: NodeJS.ProcessEnv) {
  const db = openDb(":memory:"); dbs.push(db);
  const app = makeApp({ home: tmp("orbit-orb297-exec-"), db, env });
  bootstrap(app);
  return app;
}

test("ORB-297 S61 장소 헬스 체크 결과를 서버가 기억한다 - 다시 읽어도 그대로, context 를 바꾸면(설정 변경) 옛 결과를 버린다", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: MAC } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  assert.equal(lastLocationDoctor(app, getLocation(app, "box")), null, "헬스 체크 전인데 결과가 있다");
  const r = await doctorLocation(app, "box", "test");
  const kept = lastLocationDoctor(app, getLocation(app, "box"));
  assert.equal(kept?.ok, false);
  assert.equal(kept?.reason, r.reason);
  assert.ok(kept?.at, "헬스 체크 시각이 없다");
  await switchDockerContext(app, "box", "desktop-linux", "test");
  assert.equal(lastLocationDoctor(app, getLocation(app, "box")), null, "context 를 바꿨는데 옛 '엔진 헬스 체크 실패'가 따라왔다");
  const ok = await doctorLocation(app, "box", "test");
  assert.equal(ok.ok, true, ok.reason ?? "");
  assert.equal(lastLocationDoctor(app, getLocation(app, "box"))?.ok, true);
  // 다른 데몬(새 App)은 기억이 없다 - 데몬을 다시 켜면 '아직 검진 안 함'(fail-closed)
  const other = makeApp({ home: app.home, db: app.db, env: app.env });
  assert.equal(lastLocationDoctor(other, getLocation(other, "box")), null);
});

test("ORB-297 S60 기본 엔진은 꺼졌고 desktop-linux 장소는 닿을 때 - 도구 표가 'docker 있음'이 되고, 기본 엔진 실패는 '쓸 수 없음'이 아니라 '기본 엔진 꺼짐'", async () => {
  const bin = fakeBin(["docker"], { docker: { defaultDown: true, contexts: MAC } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "plain", config: { image: "node:22-bookworm" } }, "test");
  createLocation(app, { kind: "docker", name: "desk", config: { image: "node:22-bookworm", context: "desktop-linux" } }, "test");
  await doctorLocation(app, "plain", "test");
  const down = lastDoctor(app).docker!;
  assert.equal(down.ok, false);
  assert.equal(toolVerdict(down), "기본 엔진 꺼짐", "엔진만 꺼졌는데 프로그램이 없는 것처럼 '쓸 수 없음'");
  const desk = await doctorLocation(app, "desk", "test");
  assert.equal(desk.ok, true, desk.reason ?? "");
  assert.equal(lastDoctor(app).docker?.ok, true, "context 장소가 엔진에 닿았는데 도구 표가 옛 실패를 말한다");
  assert.equal(toolVerdict(lastDoctor(app).docker!), "이 PC 에 있음");
  assert.equal(toolVerdict({ ok: false, reason: "설치 안 됨 - PATH 에서 docker 실행 파일을 찾지 못했어요" }), "쓸 수 없음");
});

test("ORB-297 S61 화면: 방금 누른 헬스 체크와 서버 메모리 중 늦은 것 · 장소 줄은 서버 lastDoctor 를 읽고 설정이 바뀌면 줄을 새로 그린다", () => {
  const a = { ok: false, at: "2026-11-15T10:00:00.000Z" }, b = { ok: true, at: "2026-11-15T10:05:00.000Z" };
  assert.equal(newerDoctor(null, b), b);
  assert.equal(newerDoctor(a, null), a);
  assert.equal(newerDoctor(a, b), b);
  assert.equal(newerDoctor(b, a), b);
  assert.equal(newerDoctor(null, undefined), null);
  const page = readFileSync(new URL("../../ui/src/pages/exec.tsx", import.meta.url), "utf8");
  assert.match(page, /const doc = l\.hostKeyUnreadable \? null : newerDoctor\(mine, l\.lastDoctor\);/);
  assert.match(page, /<LocationRow key=\{l\.id \+ JSON\.stringify\(l\.config\)\}/);
  assert.match(page, /text=\{toolVerdict\(d\)\}/);
  assert.match(readFileSync(new URL("../../src/web/api/exec.ts", import.meta.url), "utf8"), /lastDoctor: hostKeyUnreadable \? null : lastLocationDoctor\(app, loc\)/);
});
