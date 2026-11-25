// ORB-233 - 프로젝트마다 기본 배포 대상 하나. 전체 owner 가 켜지고 확인된 대상만 정한다. 끄거나 지우면 기본에서 빠지고,
// 확인이 필요해지면(토큰 바꿈 등) 응답의 기본에서 빠졌다가 다시 확인하면 돌아온다. 정하고 바꾸는 일은 감사에 남는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { all } from "../../src/core/db.ts";
import { createTarget, getTarget } from "../../src/deploy/index.ts";
import { setSecret } from "../../src/deploy/credentials.ts";
import { verifyTarget } from "../../src/deploy/operations.ts";
import { defaultTarget } from "../../src/deploy/store.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { TOKEN, world } from "./helpers.ts";

after(cleanup);

type W = Awaited<ReturnType<typeof world>>;
/** world 의 Jenkins 로 두 번째 대상을 만들고 확인까지 마친다. */
async function second(w: W, name = "운영 Jenkins") {
  const t = await createTarget(w.app, { name, projectId: w.project.id, endpoint: w.target.endpoint, job: "release", transport: { kind: "https" }, parameters: {} }, w.owner.id);
  await setSecret(w.app, t.id, "username", "jenkins-user", w.owner.id);
  await setSecret(w.app, t.id, "token", TOKEN, w.owner.id);
  return verifyTarget(w.app, t.id, getTarget(w.app, t.id).version, w.owner.id, w.transport);
}
const defaults = (w: W) => all<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action='deploy.target.default' AND subject=? ORDER BY id", w.project.id).map((r) => JSON.parse(r.detail) as Record<string, unknown>);
const msg = (r: { json: unknown }) => String((r.json as { error: { message: string } }).error.message);

test("ORB-233 기본 대상을 정하면 목록 응답에 실리고, 바꾸고 푸는 일이 감사에 이전 값과 함께 남는다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const list = async () => (await api.get(`/api/deploy/targets?projectId=${w.project.id}`)).json as { defaultTargetId: string | null };
    assert.equal((await list()).defaultTargetId, null, "정하지 않았는데 기본이 있다");
    const prod = await second(w);
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: w.target.id })).status, 200);
    assert.equal((await list()).defaultTargetId, w.target.id);
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: prod.id })).status, 200);
    assert.equal((await list()).defaultTargetId, prod.id);
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: prod.id })).status, 200, "같은 값 다시 정하기");
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: null })).status, 200);
    assert.equal((await list()).defaultTargetId, null);
    assert.deepEqual(defaults(w), [
      { targetId: w.target.id, previous: null },
      { targetId: prod.id, previous: w.target.id },
      { targetId: null, previous: prod.id },
    ], "같은 값을 다시 정한 것은 감사에 남지 않고, 나머지는 이전 값과 함께 남아야 한다");
  } finally { await w.close(); }
});

test("ORB-233 reject: 확인 전·꺼진·다른 프로젝트 대상은 기본이 될 수 없고, 전체 owner 가 아니면 못 정한다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const fresh = await createTarget(w.app, { name: "확인 전", projectId: w.project.id, endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {} }, w.owner.id);
    const r1 = await api.put("/api/deploy/default", { projectId: w.project.id, targetId: fresh.id });
    assert.equal(r1.status, 409); assert.match(msg(r1), /TARGET_NOT_READY/);
    const other = createProject(w.app, { name: "다른 프로젝트" }, "test");
    const r2 = await api.put("/api/deploy/default", { projectId: other.id, targetId: w.target.id });
    assert.equal(r2.status, 400);
    const t = getTarget(w.app, w.target.id);
    assert.equal((await api.patch(`/api/deploy/targets/${t.id}`, { version: t.version, archived: true })).status, 200);
    const r3 = await api.put("/api/deploy/default", { projectId: w.project.id, targetId: t.id });
    assert.match(msg(r3), /TARGET_NOT_READY/, "꺼진 대상을 기본으로 정했다");
    const approver = addPerson(w.app, { name: "approver", role: "approver" }, "test");
    setMember(w.app, w.project.id, approver.id, "approver", "test");
    const r4 = await client(ws, await login(w.app, ws, approver.id)).put("/api/deploy/default", { projectId: w.project.id, targetId: null });
    assert.equal(r4.status, 403);
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: 7 })).status, 400);
    assert.equal((await api.put("/api/deploy/default", { projectId: w.project.id, targetId: null, extra: 1 })).status, 400);
    assert.deepEqual(defaults(w), [], "거절된 요청이 감사에 남았다");
  } finally { await w.close(); }
});

test("ORB-233 기본 대상을 끄면 기본에서 빠지고(다시 켜도 돌아오지 않음), 지워도 빠진다 - 감사에 이유", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    await api.put("/api/deploy/default", { projectId: w.project.id, targetId: w.target.id });
    let t = getTarget(w.app, w.target.id);
    await api.patch(`/api/deploy/targets/${t.id}`, { version: t.version, archived: true });
    assert.equal(defaultTarget(w.app, w.project.id), null, "끈 대상이 기본으로 남았다");
    t = getTarget(w.app, w.target.id);
    await api.patch(`/api/deploy/targets/${t.id}`, { version: t.version, archived: false });
    await verifyTarget(w.app, t.id, getTarget(w.app, t.id).version, w.owner.id, w.transport);
    assert.equal(defaultTarget(w.app, w.project.id), null, "다시 켜고 확인했더니 기본이 저절로 돌아왔다");
    // 한 번도 안 쓴 대상을 기본으로 정한 뒤 지우면 빠진다.
    const prod = await second(w);
    await api.put("/api/deploy/default", { projectId: w.project.id, targetId: prod.id });
    const cur = getTarget(w.app, prod.id);
    assert.equal((await api.del(`/api/deploy/targets/${prod.id}?version=${cur.version}`)).status, 200);
    assert.equal(defaultTarget(w.app, w.project.id), null);
    assert.equal(all(w.app.db, "SELECT 1 FROM deploy_defaults").length, 0, "지운 대상을 가리키는 기본 줄이 남았다");
    const log = defaults(w);
    assert.deepEqual(log.filter((d) => d.reason).map((d) => [d.previous, d.reason]), [[w.target.id, "archived"], [prod.id, "deleted"]]);
  } finally { await w.close(); }
});

test("ORB-233 확인이 필요해지면(토큰 바꿈) 응답의 기본에서 빠지고, 다시 확인하면 돌아온다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    await api.put("/api/deploy/default", { projectId: w.project.id, targetId: w.target.id });
    await setSecret(w.app, w.target.id, "token", TOKEN, w.owner.id); // 금고를 바꾸면 enabled=false
    assert.equal(getTarget(w.app, w.target.id).enabled, false);
    assert.equal(defaultTarget(w.app, w.project.id), null, "확인이 필요한 대상을 기본으로 내보냈다");
    await verifyTarget(w.app, w.target.id, getTarget(w.app, w.target.id).version, w.owner.id, w.transport);
    assert.equal(defaultTarget(w.app, w.project.id), w.target.id);
  } finally { await w.close(); }
});

test("ORB-233 카드 본문에 고른 대상의 이름·주소·job 이 그대로 고정된다", async () => {
  const w = await world();
  try {
    const card = await w.card();
    assert.ok(card.body.includes(`대상: ${w.target.name} - ${w.target.endpoint} · job release`), card.body);
  } finally { await w.close(); }
});
