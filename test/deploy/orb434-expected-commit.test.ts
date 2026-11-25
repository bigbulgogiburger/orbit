// ORB-434 - 배포 카드 발급 요청은 사람이 보고 있던 commit(expectedCommit)을 받고, 발급 시점의 commit 과 다르면 거절한다(쓰기 0건).
// 없는 요청도 거절(fail-closed). 발급 중에 branch 가 움직이면 쓰기 직전 대조가 막는다. 카드 발급은 배포 허용이 아니다(D-012) - 효력 규칙은 그대로.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { all, one } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { getTarget, hash, saveTarget } from "../../src/deploy/store.ts";
import { requestCard, verifyTarget } from "../../src/deploy/operations.ts";
import { addPerson, setMember } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

type W = Awaited<ReturnType<typeof world>>;
const n = (w: W, sql: string) => one<{ n: number }>(w.app.db, sql)!.n;
/** 쓰기 0건을 재는 자 - 카드 · 승인 · 배포 내용 · 감사 · 이벤트 표 · 대상 줄 · 버스 알림 */
function writes(w: W) {
  const emitted: string[] = [];
  const off = w.app.bus.on((e) => emitted.push(e.topic));
  const take = () => ({
    approvals: n(w, "SELECT COUNT(*) AS n FROM approvals"),
    intents: n(w, "SELECT COUNT(*) AS n FROM deploy_intents"),
    audit: n(w, "SELECT COUNT(*) AS n FROM audit"),
    events: n(w, "SELECT COUNT(*) AS n FROM events"),
    target: one<{ data: string }>(w.app.db, "SELECT data FROM deploy_targets WHERE id = ?", w.target.id)!.data,
  });
  const before = take();
  return { assertNone: (why: string) => { off(); assert.deepEqual(take(), before, why); assert.deepEqual(emitted, [], why + " (알림)"); } };
}
/** branch 끝에 빈 commit 하나를 올린다. pushed 면 원격 추적 branch 도 옮긴다. */
function advance(w: W, pushed: boolean): string {
  const head = w.head();
  const tree = git(w.repo.dir, ["rev-parse", head + "^{tree}"]).trim();
  const next = git(w.repo.dir, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", tree, "-p", head, "-m", "moved"]).trim();
  git(w.repo.dir, ["update-ref", "refs/heads/" + w.branch, next]);
  if (pushed) git(w.repo.dir, ["update-ref", "refs/remotes/origin/" + w.branch, next]);
  return next;
}
const input = (w: W, extra: Record<string, unknown> = {}) => ({ root: w.root, branch: w.branch, remote: "origin", reason: "fixture", parameters: {}, ...extra });
const changed = (expected: string, current: string) => (e: unknown) =>
  e instanceof OrbitError && e.code === "HOLD" && e.message.startsWith("COMMIT_CHANGED: ") &&
  JSON.stringify(e.detail) === JSON.stringify({ expectedCommit: expected, currentCommit: current });
/** ORB-232 이전 판 지문으로 되돌린 대상 - 발급이 되면 지문을 다시 고정(대상 줄 · 감사 쓰기)한다 */
async function legacyPin(w: W) {
  const t = getTarget(w.app, w.target.id);
  const { configParts: _p, configUnread: _u, ...old } = t;
  saveTarget(w.app, { ...old, configHash: hash(w.state.xml) });
}

test("ORB-434 사람이 본 commit 과 같으면 발급하고, 카드에 고정한 commit 이 그 commit 이에요", async () => {
  const w = await world();
  try {
    const seen = w.head();
    const card = await requestCard(w.app, w.target.id, input(w, { expectedCommit: seen }), w.owner.id, w.transport);
    assert.equal((card.payload as { commit: string }).commit, seen);
    assert.equal(card.status, "open", "발급은 배포 허용이 아니에요 - 사람이 답하고 적용해야 해요");
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

for (const legacy of [false, true]) {
  test(`ORB-434 발급 전에 branch 가 움직였으면 COMMIT_CHANGED 로 거절하고 아무것도 쓰지 않아요${legacy ? "(옛 지문 대상 - 다시 고정도 안 함)" : ""}`, async () => {
    const w = await world();
    try {
      if (legacy) await legacyPin(w);
      const seen = w.head();
      const moved = advance(w, true);
      const gets = w.state.gets;
      const counter = writes(w);
      await assert.rejects(requestCard(w.app, w.target.id, input(w, { expectedCommit: seen }), w.owner.id, w.transport), changed(seen, moved));
      counter.assertNone("거절했는데 무언가 남았어요");
      assert.equal(w.state.gets, gets, "다른 commit 이면 Jenkins 에 묻기 전에 멈춰요");
      // 지금 commit 을 다시 확인하고 받으면 발급돼요
      const card = await requestCard(w.app, w.target.id, input(w, { expectedCommit: moved }), w.owner.id, w.transport);
      assert.equal((card.payload as { commit: string }).commit, moved);
      if (legacy) assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action = 'deploy.target.config.migrated'").length, 1);
    } finally { await w.close(); }
  });
}

test("ORB-434 기대 commit 이 없거나 온전한 id 가 아니면 BAD_INPUT 으로 거절하고 아무것도 쓰지 않아요", async () => {
  const w = await world();
  try {
    const head = w.head();
    const counter = writes(w);
    const gets = w.state.gets;
    for (const bad of [undefined, null, "", head.slice(0, 7), head.toUpperCase(), "HEAD", w.branch, head + "0", 42, [head], { commit: head }]) {
      await assert.rejects(requestCard(w.app, w.target.id, input(w, bad === undefined ? {} : { expectedCommit: bad }), w.owner.id, w.transport),
        (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && JSON.stringify(e.detail) === JSON.stringify({ field: "expectedCommit" }), String(bad));
    }
    counter.assertNone("모양이 틀린 요청이 무언가 남겼어요");
    assert.equal(w.state.gets, gets);
  } finally { await w.close(); }
});

test("ORB-434 commit 이 바뀌었고 새 commit 이 원격에 없어도 COMMIT_CHANGED 가 먼저예요 - 같은 commit 이 원격에 없을 때만 COMMIT_NOT_ON_REMOTE", async () => {
  const w = await world();
  try {
    const seen = w.head();
    const moved = advance(w, false);
    await assert.rejects(requestCard(w.app, w.target.id, input(w, { expectedCommit: seen }), w.owner.id, w.transport), changed(seen, moved));
    await assert.rejects(requestCard(w.app, w.target.id, input(w, { expectedCommit: moved }), w.owner.id, w.transport), /COMMIT_NOT_ON_REMOTE/);
  } finally { await w.close(); }
});

for (const legacy of [false, true]) {
  test(`ORB-434 발급하는 사이에 branch 가 움직이면 쓰기 직전 대조가 막아요 - 쓰기 0건${legacy ? "(옛 지문 다시 고정도 남지 않음)" : ""}`, async () => {
    const w = await world();
    try {
      if (legacy) await legacyPin(w);
      const seen = w.head();
      // Jenkins 확인과 첫 commit 대조가 끝난 뒤, 발급 안에서 자격을 읽는 동안(금고 읽기) branch 를 옮긴다
      const base = w.app.vault;
      let reads = 0, moved = "";
      w.app.vault = { ...base, get: async (ref: string) => {
        if (++reads === 3) moved = advance(w, true);
        return base.get(ref);
      } };
      const counter = writes(w);
      await assert.rejects(requestCard(w.app, w.target.id, input(w, { expectedCommit: seen }), w.owner.id, w.transport), (e: unknown) => changed(seen, moved)(e));
      assert.ok(moved && moved !== seen, "시험 준비: 발급 중에 branch 를 옮기지 못했어요");
      assert.ok(w.state.gets > 0, "시험 준비: Jenkins 확인까지 갔어야 해요");
      counter.assertNone("발급과 겹친 commit 바뀜이 무언가 남겼어요");
      assert.equal(getTarget(w.app, w.target.id).configParts === undefined, legacy, "옛 지문 다시 고정이 거절된 발급과 함께 남았어요");
    } finally { await w.close(); }
  });
}

test("ORB-434 웹 API - 다르면 409(HOLD, COMMIT_CHANGED, 기대 · 지금 commit), 없으면 400(field) - 같을 때 200 은 실제 TLS 흐름(fixtures/web-flow.ts)", async () => {
  const w = await world();
  const ws = await serve(w.app);
  try {
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const path = `/api/deploy/targets/${w.target.id}/cards`;
    const seen = w.head();
    const missing = await api.post(path, input(w));
    assert.equal(missing.status, 400, missing.text);
    assert.deepEqual((missing.json as { error: { code: string; detail: unknown } }).error.detail, { field: "expectedCommit" });
    const moved = advance(w, true);
    const counter = writes(w);
    const stale = await api.post(path, input(w, { expectedCommit: seen }));
    assert.equal(stale.status, 409, stale.text);
    const error = (stale.json as { error: { code: string; message: string; detail: unknown } }).error;
    assert.equal(error.code, "HOLD");
    assert.match(error.message, /^COMMIT_CHANGED: /);
    assert.deepEqual(error.detail, { expectedCommit: seen, currentCommit: moved });
    counter.assertNone("409 가 무언가 남겼어요");
  } finally { await ws.close(); await w.close(); }
});

test("ORB-434 GET head - 양식이 보여 줄 commit(발급 때 고정할 값) · 원격에 없으면 409 · 권한은 발급과 같고 쓰기 없음", async () => {
  const w = await world();
  const ws = await serve(w.app);
  try {
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const url = (q: Partial<Record<"root" | "branch" | "remote", string>>) => `/api/deploy/targets/${w.target.id}/head?` + new URLSearchParams(q);
    const counter = writes(w);
    const got = await api.get(url({ root: w.root, branch: w.branch, remote: "origin" }));
    assert.equal(got.status, 200, got.text);
    assert.deepEqual(got.json, { commit: w.head(), tree: git(w.repo.dir, ["rev-parse", w.head() + "^{tree}"]).trim() });
    assert.equal((await api.get(url({ root: w.root, branch: w.branch }))).status, 200, "remote 를 안 주면 origin");
    for (const bad of [{ root: w.root }, { root: w.root, branch: "../x" }, { root: w.root, branch: w.branch, remote: "a b" }, { branch: w.branch }]) {
      assert.equal((await api.get(url(bad))).status, 400, JSON.stringify(bad));
    }
    counter.assertNone("읽기가 무언가 남겼어요");
    advance(w, false);
    const unpushed = await api.get(url({ root: w.root, branch: w.branch }));
    assert.equal(unpushed.status, 409, unpushed.text);
    assert.match((unpushed.json as { error: { message: string } }).error.message, /^COMMIT_NOT_ON_REMOTE/);
    const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
    setMember(w.app, w.project.id, viewer.id, "viewer", "test");
    const outsider = addPerson(w.app, { name: "outsider" }, "test");
    for (const person of [viewer, outsider]) {
      const other = client(ws, await login(w.app, ws, person.id));
      assert.equal((await other.get(url({ root: w.root, branch: w.branch }))).status, 403);
    }
  } finally { await ws.close(); await w.close(); }
});

test("ORB-434 발급한 카드는 기대 commit 이 있어도 적용 전에는 배포하지 않아요(D-012 그대로)", async () => {
  const w = await world();
  try {
    const card = await w.card();
    assert.equal(card.status, "open");
    assert.equal(w.state.posts, 0);
    assert.equal(all(w.app.db, "SELECT 1 FROM deployments").length, 0);
    await verifyTarget(w.app, w.target.id, getTarget(w.app, w.target.id).version, w.owner.id, w.transport);
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});
