// ORB-475 - 배포 대상 ↔ 저장소 · 먼저 배포할 대상(after) · 단계 줄 전체 확인(D5).
// 판정 기본값 HOLD: 모름 · 확인 실패 · succeeded 가 아닌 모든 상태는 막힌다. 막힐 때는 쓰기 0건(#434 writes() 자).
// 설정하지 않으면 지금과 같다: 옛 대상 해시 · head 응답 · git 호출 수 · 카드 본문을 고치기 전 코드에서 잰 값으로 고정했다.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { one, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { getApproval } from "../../src/approvals/approvals.ts";
import { createTarget } from "../../src/deploy/credentials.ts";
import { setSecret } from "../../src/deploy/credentials.ts";
import { cardStale, issueCard, orderViewSync } from "../../src/deploy/card.ts";
import { deleteTarget, execute, requestCard, verifyTarget } from "../../src/deploy/operations.ts";
import { getTarget, hash, jobIdentity, parseSpec, saveTarget, targetHash, transportIdentity } from "../../src/deploy/store.ts";
import type { OrderView, Target } from "../../src/deploy/types.ts";
import { addRepo, createProject, getProject } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { createWork, getWork, transitionWork, updateWork } from "../../src/org/work.ts";
import { git, gitSpawns } from "../../src/runner/git.ts";
import { initRepo } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { TOKEN, world } from "./helpers.ts";

after(cleanup);

type W = Awaited<ReturnType<typeof world>>;
const n = (w: W, sql: string) => one<{ n: number }>(w.app.db, sql)!.n;
/** 쓰기 0건을 재는 자(#434 와 같은 자) - 카드 · 승인 · 배포 내용 · 감사 · 이벤트 표 · 대상 줄 · 버스 알림 */
function writes(w: W) {
  const emitted: string[] = [];
  const off = w.app.bus.on((e) => emitted.push(e.topic));
  const take = () => ({
    approvals: n(w, "SELECT COUNT(*) AS n FROM approvals"),
    intents: n(w, "SELECT COUNT(*) AS n FROM deploy_intents"),
    deployments: n(w, "SELECT COUNT(*) AS n FROM deployments"),
    audit: n(w, "SELECT COUNT(*) AS n FROM audit"),
    events: n(w, "SELECT COUNT(*) AS n FROM events"),
    targets: JSON.stringify(w.app.db.prepare("SELECT data FROM deploy_targets ORDER BY id").all()),
  });
  const before = take();
  return { assertNone: (why: string) => { off(); assert.deepEqual(take(), before, why); assert.deepEqual(emitted, [], why + " (알림)"); } };
}
/** 같은 Jenkins(모의)를 쓰는 대상을 하나 더 만들고 확인까지 한다. */
async function addTarget(w: W, name: string, extra: Record<string, unknown> = {}): Promise<Target> {
  const t = await createTarget(w.app, { name, projectId: w.project.id, endpoint: w.target.endpoint, job: "release", transport: { kind: "https" }, parameters: {}, ...extra }, w.owner.id);
  await setSecret(w.app, t.id, "username", "jenkins-user", w.owner.id);
  await setSecret(w.app, t.id, "token", TOKEN, w.owner.id);
  return verifyTarget(w.app, t.id, getTarget(w.app, t.id).version, w.owner.id, w.transport);
}
/** 순서 칸을 바로 바꾼다(줄을 나중에 고친 상황 만들기) - API 길은 따로 시험한다. */
function setOrder(w: W, id: string, o: { after?: string | null; repoRoot?: string | null }) {
  const t = getTarget(w.app, id);
  for (const k of ["after", "repoRoot"] as const) if (k in o) { if (o[k] == null) delete t[k]; else t[k] = o[k]!; }
  t.version++; saveTarget(w.app, t);
}
type Repo = { root: string; dir: string; branch: string; head: () => string };
const mainRepo = (w: W): Repo => ({ root: w.root, dir: w.repo.dir, branch: w.branch, head: w.head });
/** 프로젝트에 저장소 하나를 더 붙인다(원격 추적 branch 까지). */
function secondRepo(w: W, file = "pay.txt"): Repo {
  const r = initRepo({ [file]: "second" });
  const p = addRepo(w.app, { repoDir: r.dir, projectId: w.project.id, actor: "test" });
  const root = p.repos.find((x) => x.rootCommit !== w.root)!.rootCommit;
  const branch = git(r.dir, ["symbolic-ref", "--short", "HEAD"]).trim();
  git(r.dir, ["update-ref", "refs/remotes/origin/" + branch, r.head]);
  return { root, dir: r.dir, branch, head: () => git(r.dir, ["rev-parse", "refs/heads/" + branch]).trim() };
}
/** branch 끝에 commit 하나(빈 변경 아님)를 올리고 원격 추적도 옮긴다. */
function advance(r: Repo, name: string): string {
  const head = r.head();
  const blob = git(r.dir, ["hash-object", "-w", "--stdin"], { input: name + "\n" }).trim();
  const base = git(r.dir, ["ls-tree", head]).trim();
  const tree = git(r.dir, ["mktree"], { input: base + "\n100644 blob " + blob + "\t" + name + ".txt\n" }).trim();
  const next = git(r.dir, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", tree, "-p", head, "-m", name]).trim();
  git(r.dir, ["update-ref", "refs/heads/" + r.branch, next]);
  git(r.dir, ["update-ref", "refs/remotes/origin/" + r.branch, next]);
  return next;
}
const ask = (w: W, t: Target, r: Repo, commit = r.head()) =>
  requestCard(w.app, t.id, { root: r.root, branch: r.branch, remote: "origin", reason: "순서 시험", parameters: {}, expectedCommit: commit }, w.owner.id, w.transport);
/** 카드 받기 → 사람이 승인 → 보냄(모의 Jenkins 성공). */
async function deploy(w: W, t: Target, r: Repo) {
  const commit = r.head();
  const a = await ask(w, t, r, commit);
  w.answer(a);
  w.state.revision = commit;
  const cur = getApproval(w.app, a.id);
  const d = await execute(w.app, a.id, w.owner.id, { version: cur.version, seenViewHash: cur.viewHash }, () => {}, w.transport);
  assert.equal(d.status, "succeeded", "시험 준비: 앞 대상 배포가 성공해야 해요");
  return d;
}
const setStatus = (w: W, id: string, status: string) =>
  run(w.app.db, "UPDATE deployments SET data=json_set(data,'$.status',?) WHERE id=?", status, id);
/** HOLD 이고 코드가 맞고, detail.order 를 돌려준다. */
async function held(p: Promise<unknown>, code: string): Promise<OrderView | undefined> {
  const e = await p.then(() => null, (x: unknown) => x);
  assert.ok(e instanceof OrbitError, "막혀야 해요");
  assert.equal(e.code, "HOLD");
  assert.ok(e.message.startsWith(code + ": "), `${code} 가 아니에요: ${e.message}`);
  return (e.detail as { order?: OrderView } | undefined)?.order;
}

// ── 옛 데이터는 그대로 ──
const OLD = { name: "운영", projectId: "prj_1", endpoint: "https://ci.example.com", job: "shop/deploy", transport: { kind: "https" as const }, parameters: { ENV: { kind: "fixed" as const, value: "prod" } }, artifact: null, id: "dpt_1", version: 3, credentialRevision: 2, configHash: "sha256:" + "a".repeat(64), enabled: true, transportIdentity: "sha256:" + "b".repeat(64) };

test("ORB-475 D5 저장소 · 먼저 칸이 없는 옛 대상의 정체 해시는 바뀌지 않아요(고치기 전 코드에서 잰 값)", () => {
  assert.equal(hash({ ...OLD, tunnel: null }), "sha256:74a16356c9273c2da68306fc1b2a0d1f8a5ff776fde5ccb326e8fe323c95732a");
  // 비우기(null · "")는 칸 자체가 없다 - null 칸을 두면 옛 해시가 모두 바뀐다
  const base = { name: "운영", projectId: "prj_1", endpoint: "https://ci.example.com", job: "shop/deploy", transport: { kind: "https" }, parameters: {}, artifact: null };
  for (const empty of [{}, { repoRoot: null, after: null }, { repoRoot: "", after: "" }]) {
    const spec = parseSpec({ ...base, ...empty });
    assert.ok(!("repoRoot" in spec) && !("after" in spec), JSON.stringify(empty));
  }
  const set = parseSpec({ ...base, repoRoot: "c".repeat(40), after: "dpt_x" });
  assert.equal(set.repoRoot, "c".repeat(40));
  assert.equal(set.after, "dpt_x");
  assert.throws(() => parseSpec({ ...base, repoRoot: "main" }), { code: "BAD_INPUT" });
});

test("ORB-475 D5 먼저 칸이 없는 대상은 발급 · 낡음 확인 · head 읽기의 git 호출과 응답 · 카드 본문이 지금과 같아요", async () => {
  const w = await world();
  try {
    const head = w.head(), b = w.branch;
    gitSpawns.calls = [];
    const a = await w.card();
    const card = gitSpawns.calls;
    gitSpawns.calls = [];
    assert.equal(cardStale(w.app, getApproval(w.app, a.id)), null);
    const stale = gitSpawns.calls;
    gitSpawns.calls = null;
    const tip = ["rev-parse", "--verify", `refs/heads/${b}^{commit}`], remote = ["merge-base", "--is-ancestor", head, `refs/remotes/origin/${b}`];
    assert.deepEqual(card, [["rev-parse", `refs/heads/${b}`], tip, tip, tip, ["rev-parse", "--verify", head + "^{tree}"], remote,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"], ["remote", "get-url", "origin"], tip, tip, remote]);
    assert.deepEqual(stale, [tip, remote, tip, remote]);
    const body = a.body.replace(w.target.endpoint, "<E>").replace(/[0-9a-f]{40}/g, "<OID>").replace(/"dpl[^"]+"/, "<DPL>");
    assert.equal(body, "프로젝트: deploy project\n대상: test Jenkins - <E> · job release\n연결 방식: HTTPS\n고정 커밋: <OID>\n고정 tree: <OID>\n\n보낼 파라미터 전문(비밀 없음):\nORBIT_DEPLOYMENT_ID = <DPL>\nORBIT_COMMIT = \"<OID>\"\n\n이유(자료): 모의 배포\n증거와 미확인 항목(미검증 자료): 같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):\n검사 기록 없음\nAI 리뷰 기록 없음\n적용된 머지 결정 기록 없음\n추가 자료: 없음\n\n기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.\nconfig.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요.");
    const s = await serve(w.app);
    const c = client(s, await login(w.app, s, w.owner.id));
    gitSpawns.calls = [];
    const r = await c.get(`/api/deploy/targets/${w.target.id}/head?root=${w.root}&branch=${b}&remote=origin`);
    const reads = gitSpawns.calls;
    gitSpawns.calls = null;
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json as object), ["commit", "tree"], "먼저 칸이 없으면 order 칸도 없어요");
    assert.deepEqual(reads, [tip, ["rev-parse", "--verify", head + "^{tree}"], remote]);
  } finally { await w.close(); }
});

// ── 저장 검사 ──
test("ORB-475 D5 reject: 프로젝트 밖 저장소 · 자기 자신 · 다른 프로젝트 대상 · 꺼진 대상 · 고리 · 너무 긴 줄은 저장하지 않아요", async () => {
  const w = await world();
  try {
    const base = { projectId: w.project.id, endpoint: w.target.endpoint, job: "release", transport: { kind: "https" }, parameters: {} };
    await assert.rejects(createTarget(w.app, { ...base, name: "밖", repoRoot: "d".repeat(40) }, w.owner.id), { code: "BAD_INPUT", message: /이 프로젝트에 붙은 저장소가 아니에요/ });
    const other = createProject(w.app, { name: "다른 프로젝트" }, "test");
    const foreign = await createTarget(w.app, { ...base, projectId: other.id, name: "남의 대상" }, w.owner.id);
    await assert.rejects(createTarget(w.app, { ...base, name: "남", after: foreign.id }, w.owner.id), { code: "BAD_INPUT", message: /같은 프로젝트/ });
    await assert.rejects(createTarget(w.app, { ...base, name: "없음", after: "dpt_none" }, w.owner.id), { code: "BAD_INPUT" });
    const qa = await createTarget(w.app, { ...base, name: "qa" }, w.owner.id);
    const prod = await createTarget(w.app, { ...base, name: "prod", after: qa.id, repoRoot: w.root }, w.owner.id);
    assert.equal(prod.after, qa.id);
    const s = await serve(w.app);
    const c = client(s, await login(w.app, s, w.owner.id));
    const patch = (id: string, body: Record<string, unknown>) => c.patch(`/api/deploy/targets/${id}`, { version: getTarget(w.app, id).version, ...body });
    let r = await patch(qa.id, { after: qa.id });
    assert.equal(r.status, 400); assert.match(r.text, /자기 자신/);
    r = await patch(qa.id, { after: prod.id });
    assert.equal(r.status, 400); assert.match(r.text, /서로 기다려요/);
    // 꺼진 대상은 고를 수 없어요
    const off = await createTarget(w.app, { ...base, name: "off" }, w.owner.id);
    assert.equal((await patch(off.id, { archived: true })).status, 200);
    r = await patch(qa.id, { after: off.id });
    assert.equal(r.status, 400); assert.match(r.text, /꺼진 대상/);
    // 줄은 20단계까지
    let prev = qa.id;
    for (let i = 0; i < 19; i++) prev = (await createTarget(w.app, { ...base, name: "s" + i, after: prev }, w.owner.id)).id;
    const last = await createTarget(w.app, { ...base, name: "20단계 끝", after: prev }, w.owner.id); // 앞 대상 20개까지는 돼요
    await assert.rejects(createTarget(w.app, { ...base, name: "too long", after: last.id }, w.owner.id), { code: "BAD_INPUT", message: /20단계/ });
  } finally { await w.close(); }
});

test("ORB-475 D5 순서 칸만 바꾸는 PATCH 는 Jenkins 확인을 지우지 않고, 비우면 칸째 지우고, 진행 중 배포가 있으면 거절해요", async () => {
  const w = await world();
  try {
    const qa = await addTarget(w, "qa");
    const s = await serve(w.app);
    const c = client(s, await login(w.app, s, w.owner.id));
    const before = getTarget(w.app, w.target.id);
    let r = await c.patch(`/api/deploy/targets/${w.target.id}`, { version: before.version, after: qa.id, repoRoot: w.root });
    assert.equal(r.status, 200, r.text);
    let t = getTarget(w.app, w.target.id);
    assert.equal(t.after, qa.id); assert.equal(t.repoRoot, w.root);
    assert.equal(t.configHash, before.configHash, "Jenkins 확인 그대로");
    assert.equal(t.enabled, true); assert.equal(t.transportIdentity, before.transportIdentity);
    assert.deepEqual(one<{ d: string }>(w.app.db, "SELECT json_extract(detail,'$.fields') AS d FROM audit WHERE action='deploy.target.update' ORDER BY rowid DESC LIMIT 1")?.d, JSON.stringify(["after", "repoRoot"]), "감사에는 칸 이름만");
    r = await c.patch(`/api/deploy/targets/${w.target.id}`, { version: t.version, after: null, repoRoot: "" });
    assert.equal(r.status, 200, r.text);
    t = getTarget(w.app, w.target.id);
    assert.ok(!("after" in t) && !("repoRoot" in t), "비우면 칸이 없어요");
    assert.equal(t.configHash, before.configHash);
    assert.equal(targetHash(w.app, t).length > 0, true);
    // 진행 중인 배포가 있으면 설정 잠금 - 순서 칸도 바꿀 수 없어요
    run(w.app.db, "INSERT INTO deployments VALUES ('dpl_lock','apr_lock','card_lock',1,?,1,'{}')", w.target.id);
    r = await c.patch(`/api/deploy/targets/${w.target.id}`, { version: t.version, after: qa.id });
    assert.equal(r.status, 409, r.text); assert.match(r.text, /TARGET_SETTINGS_LOCKED|진행 중/);
    assert.ok(!("after" in getTarget(w.app, w.target.id)));
    // 일반 고치기에 순서 칸을 함께 보내도 받아요(마법사) - 비우기는 칸째 지움
    run(w.app.db, "DELETE FROM deployments WHERE id='dpl_lock'");
    t = getTarget(w.app, w.target.id);
    r = await c.patch(`/api/deploy/targets/${w.target.id}`, { version: t.version, name: t.name, projectId: t.projectId, endpoint: t.endpoint, job: t.job, transport: t.transport, artifact: null, after: qa.id });
    assert.equal(r.status, 200, r.text);
    assert.equal(getTarget(w.app, w.target.id).after, qa.id);
    t = getTarget(w.app, w.target.id);
    r = await c.patch(`/api/deploy/targets/${w.target.id}`, { version: t.version, name: t.name, projectId: t.projectId, endpoint: t.endpoint, job: t.job, transport: t.transport, artifact: null, after: null });
    assert.equal(r.status, 200, r.text);
    assert.ok(!("after" in getTarget(w.app, w.target.id)));
    // 두 길(순서만 · 일반 고치기) 모두 같은 저장 검사를 지나요 - 자기 자신 · 프로젝트 밖 저장소는 거절, 대상은 그대로
    t = getTarget(w.app, w.target.id);
    for (const body of [{ version: t.version, after: t.id }, { version: t.version, repoRoot: "f".repeat(40) },
      { version: t.version, name: t.name, projectId: t.projectId, endpoint: t.endpoint, job: t.job, transport: t.transport, artifact: null, after: t.id },
      { version: t.version, name: t.name, projectId: t.projectId, endpoint: t.endpoint, job: t.job, transport: t.transport, artifact: null, repoRoot: "f".repeat(40) }]) {
      r = await c.patch(`/api/deploy/targets/${w.target.id}`, body);
      assert.equal(r.status, 400, r.text);
      assert.deepEqual(getTarget(w.app, w.target.id), t, "거절이면 대상이 바뀌지 않아요");
    }
  } finally { await w.close(); }
});

// ── 저장소 (R4 · R6) ──
test("ORB-475 D5 reject: 저장소를 정한 대상은 다른 저장소 commit 카드를 거절하고 아무것도 쓰지 않아요", async () => {
  const w = await world();
  try {
    const pay = secondRepo(w);
    const t = await addTarget(w, "결제", { repoRoot: pay.root });
    const counter = writes(w);
    const order = await held(ask(w, t, mainRepo(w)), "TARGET_REPO_MISMATCH");
    counter.assertNone("다른 저장소 commit 인데 무언가 남았어요");
    assert.deepEqual(order?.chain, []);
    const ok = await ask(w, t, pay);
    assert.equal((ok.payload as { root: string }).root, pay.root);
  } finally { await w.close(); }
});

// ── 같은 저장소 앞 대상 (R7 · R8 · R10) ──
test("ORB-475 D5 QA → 운영: 같은 commit 이 QA 에 성공하기 전에는 운영 카드 발급 · 적용이 HOLD(unknown 포함)고 성공 뒤 풀려요", async () => {
  const w = await world();
  try {
    const qa = w.target;
    const prod = await addTarget(w, "운영", { after: qa.id });
    const r = mainRepo(w);
    const counter = writes(w);
    const order = await held(ask(w, prod, r), "AFTER_NOT_DEPLOYED");
    counter.assertNone("앞 대상 성공 전인데 무언가 남았어요");
    assert.deepEqual(order, { chain: [{ targetId: qa.id, name: qa.name, state: "missing" }], hold: "AFTER_NOT_DEPLOYED", reason: order!.reason, holdTargetId: qa.id });
    assert.match(order!.reason!, /먼저 배포할 대상\(test Jenkins\)에 이 커밋이 아직 성공하지 않았어요/);
    const d = await deploy(w, qa, r);
    const card = await ask(w, prod, r);
    assert.match(card.body, /\n먼저 배포할 대상: test Jenkins \(같은 커밋이 그 대상에 성공해야 해요\)\n/);
    assert.equal(cardStale(w.app, getApproval(w.app, card.id)), null);
    // 앞 대상 기록이 succeeded 가 아니면(결과 모름 · 실패 · 진행 중 · held) 적용 직전에도 HOLD
    for (const status of ["unknown", "failed", "running", "held", "aborted", "queued", "reserved"]) {
      setStatus(w, d.id, status);
      assert.equal(cardStale(w.app, getApproval(w.app, card.id)), "AFTER_NOT_DEPLOYED", status);
    }
    setStatus(w, d.id, "succeeded");
    // 다른 commit 은 QA 를 다시 거쳐야 해요
    advance(r, "next");
    await held(ask(w, prod, r), "AFTER_NOT_DEPLOYED");
  } finally { await w.close(); }
});

test("ORB-475 D5 dev → qa → 운영: qa 에만 성공하고 dev 가 빠지면(줄을 나중에 고침) 운영은 HOLD 고 먼저 배포할 대상은 dev 예요", async () => {
  const w = await world();
  try {
    const dev = w.target;
    const qa = await addTarget(w, "qa");
    const stage = await addTarget(w, "stage", { after: dev.id });
    const prod = await addTarget(w, "운영", { after: qa.id });
    const r = mainRepo(w);
    await deploy(w, qa, r);
    assert.ok(await ask(w, prod, r), "줄이 qa → 운영일 때는 풀려요");
    setOrder(w, qa.id, { after: dev.id });
    const prodNow = getTarget(w.app, prod.id);
    const order = await held(ask(w, prodNow, r), "AFTER_NOT_DEPLOYED");
    assert.deepEqual(order?.chain.map((s) => [s.name, s.state]), [["test Jenkins", "missing"], ["qa", "succeeded"]]);
    assert.equal(order?.holdTargetId, dev.id, "맨 앞의 막힌 대상부터");
    await held(ask(w, stage, r), "AFTER_NOT_DEPLOYED");
    await deploy(w, dev, r);
    assert.ok(await ask(w, getTarget(w.app, prod.id), r), "dev 에 배포하면 운영이 풀려요");
    assert.ok(await ask(w, stage, r), "dev 뒤에 나란히 둔 stage 도 풀려요");
  } finally { await w.close(); }
});

test("ORB-475 D5 앞 대상을 지우면 뒤 대상은 조용히 풀리지 않고 AFTER_TARGET_UNAVAILABLE 로 막혀요", async () => {
  const w = await world();
  try {
    const gone = await createTarget(w.app, { name: "곧 지움", projectId: w.project.id, endpoint: w.target.endpoint, job: "release", transport: { kind: "https" }, parameters: {} }, w.owner.id);
    setOrder(w, w.target.id, { after: gone.id });
    await deleteTarget(w.app, gone.id, getTarget(w.app, gone.id).version, w.owner.id);
    const order = await held(w.card(), "AFTER_TARGET_UNAVAILABLE");
    assert.deepEqual(order?.chain, [{ targetId: gone.id, name: null, state: "unavailable" }]);
  } finally { await w.close(); }
});

// ── 기다리는 이슈 (R3 · R25) ──
test("ORB-475 D5 기다리는 이슈를 실은 commit 은 HOLD(쓰기 0건), 앞 이슈가 done 이거나 「먼저」를 빼면 풀려요", async () => {
  const w = await world();
  try {
    const first = createWork(w.app, { projectId: w.project.id, title: "결제 API 먼저", kind: "incident" }, "test");
    const second = createWork(w.app, { projectId: w.project.id, title: "주문이 currency 받기", kind: "incident", dependsOn: [first.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: second.id, refs: { repoRoot: w.root, commit: w.head() } });
    const counter = writes(w);
    const e = await w.card().then(() => null, (x: unknown) => x) as OrbitError;
    counter.assertNone("기다리는 이슈인데 무언가 남았어요");
    assert.equal(e.code, "HOLD");
    assert.match(e.message, /^ORDER_WAITING: 먼저 끝나야 할 이슈가 있어요: 결제 API 먼저\. 이 커밋에 실린 이슈\(주문이 currency 받기\)가 기다리고 있어요/);
    assert.equal((e.detail as { order: OrderView }).order.holdWorkId, second.id, "화면이 기다리는 이슈로 가는 길을 그려요");
    // 취소는 통과가 아니에요
    transitionWork(w.app, first.id, "cancelled", "test");
    await held(w.card(), "ORDER_WAITING");
    // 이미 끝난 이슈에서도 「먼저」를 뺄 수 있어요(풀 길이 없는 HOLD 가 아니에요)
    transitionWork(w.app, second.id, "done", "person:test");
    await held(w.card(), "ORDER_WAITING");
    updateWork(w.app, second.id, getWork(w.app, second.id).version, { dependsOn: [] }, "person:test");
    assert.ok(await w.card());
  } finally { await w.close(); }
});

test("ORB-475 D5 R25 처음 배포하는 대상 · 이력이 긴 저장소도 기다리는 이슈를 싣지 않았으면 발급돼요", async () => {
  const w = await world();
  try {
    const r = mainRepo(w);
    for (let i = 0; i < 25; i++) advance(r, "h" + i);
    // 기다리는 이슈의 후보는 branch 에 아직 실리지 않았어요(옆 branch)
    const tip = r.head();
    const side = git(r.dir, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", git(r.dir, ["rev-parse", tip + "^{tree}"]).trim(), "-p", tip, "-m", "side"]).trim();
    const first = createWork(w.app, { projectId: w.project.id, title: "앞", kind: "incident" }, "test");
    const second = createWork(w.app, { projectId: w.project.id, title: "뒤", kind: "incident", dependsOn: [first.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: second.id, refs: { repoRoot: w.root, commit: side } });
    const fresh = await addTarget(w, "새 대상");
    assert.ok(await ask(w, fresh, r), "since 없는 첫 배포도 실리지 않은 이슈 때문에 막히지 않아요");
    // 그 후보가 branch 에 실리면 그때 막혀요
    git(r.dir, ["update-ref", "refs/heads/" + r.branch, side]);
    git(r.dir, ["update-ref", "refs/remotes/origin/" + r.branch, side]);
    await held(ask(w, fresh, r), "ORDER_WAITING");
  } finally { await w.close(); }
});

test("ORB-475 D5 reject: 기다리는 이슈를 확인하지 못하면(git 실패) ORDER_UNKNOWN 으로 막혀요", async () => {
  const w = await world();
  try {
    const first = createWork(w.app, { projectId: w.project.id, title: "앞", kind: "incident" }, "test");
    const second = createWork(w.app, { projectId: w.project.id, title: "뒤", kind: "incident", dependsOn: [first.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: second.id, refs: { repoRoot: w.root, commit: w.head() } });
    const head = w.head();
    // 저장소 자리에 git 이 아닌 폴더를 두면 조상 판정이 실패한다 - 모름은 통과가 아니에요
    run(w.app.db, "UPDATE project_repos SET path=? WHERE root_commit=?", mkdtempSync(join(tmpdir(), "orb475-nogit-")), w.root);
    const view = orderViewSync(w.app, getTarget(w.app, w.target.id), w.root, head);
    assert.equal(view.hold, "ORDER_UNKNOWN");
    assert.match(view.reason!, /확인하지 못했어요/);
  } finally { await w.close(); }
});

// ── 다른 저장소 앞 대상 (R9 · 보강 3) ──
test("ORB-475 D5 결제 → 주문(다른 저장소): 앞 이슈 commit 이 결제 대상에 배포되기 전에는 주문 카드가 HOLD, 배포 뒤 풀려요", async () => {
  const w = await world();
  try {
    const pay = secondRepo(w), order = mainRepo(w);
    const payT = await addTarget(w, "결제", { repoRoot: pay.root });
    const orderT = await addTarget(w, "주문", { repoRoot: order.root, after: payT.id });
    // 기대지 않는 주문 배포는 결제 배포를 기다리지 않아요(묶음 키 = 이슈 의존)
    assert.ok(await ask(w, orderT, order));
    const payIssue = createWork(w.app, { projectId: w.project.id, title: "결제 currency", kind: "incident" }, "test");
    const payCommit = advance(pay, "currency");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: payIssue.id, refs: { repoRoot: pay.root, commit: payCommit } });
    transitionWork(w.app, payIssue.id, "done", "person:test");
    const orderIssue = createWork(w.app, { projectId: w.project.id, title: "주문 currency", kind: "incident", dependsOn: [payIssue.id] }, "test");
    const orderCommit = advance(order, "currency");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: orderIssue.id, refs: { repoRoot: order.root, commit: orderCommit } });
    const counter = writes(w);
    const view = await held(ask(w, orderT, order), "AFTER_NOT_DEPLOYED");
    counter.assertNone("앞 저장소 배포 전인데 무언가 남았어요");
    assert.deepEqual(view?.chain, [{ targetId: payT.id, name: "결제", state: "missing" }]);
    assert.match(view!.reason!, /앞 이슈\(결제 currency\)의 커밋이 먼저 배포할 대상\(결제\)에 아직 배포되지 않았어요/);
    await deploy(w, payT, pay);
    const card = await ask(w, orderT, order);
    assert.match(card.body, /먼저 배포할 대상: 결제 \(앞 이슈의 커밋이 그 대상에 배포돼야 해요\)/);
    assert.equal(cardStale(w.app, getApproval(w.app, card.id)), null);
  } finally { await w.close(); }
});

test("ORB-475 D5 reject: 위임 commit 이 없는 다른 저장소 앞 이슈는 확인할 근거가 없어 HOLD, 줄을 비우면 풀려요", async () => {
  const w = await world();
  try {
    const pay = secondRepo(w), order = mainRepo(w);
    const payT = await addTarget(w, "결제", { repoRoot: pay.root });
    const orderT = await addTarget(w, "주문", { repoRoot: order.root, after: payT.id });
    const manual = createWork(w.app, { projectId: w.project.id, title: "사람이 고친 결제", kind: "incident", repoRoot: pay.root }, "test");
    transitionWork(w.app, manual.id, "done", "person:test");
    const orderIssue = createWork(w.app, { projectId: w.project.id, title: "주문", kind: "incident", dependsOn: [manual.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: orderIssue.id, refs: { repoRoot: order.root, commit: order.head() } });
    await deploy(w, payT, pay);
    const view = await held(ask(w, orderT, order), "AFTER_NOT_DEPLOYED");
    assert.deepEqual(view?.chain.map((s) => s.state), ["unknown"]);
    assert.match(view!.reason!, /위임 커밋 기록이 없어.*잠깐 비우면 풀려요/);
    setOrder(w, orderT.id, { after: null });
    assert.ok(await ask(w, getTarget(w.app, orderT.id), order));
  } finally { await w.close(); }
});

// ── head 읽기의 order 칸 (R19) ──
test("ORB-475 F8 뒤에 달린 줄까지 세어 20단계는 받고 21단계 PATCH는 두 길 모두 거절해요", async () => {
  const w = await world();
  try {
    const base = { projectId: w.project.id, endpoint: w.target.endpoint, job: "release", transport: { kind: "https" }, parameters: {} };
    const extra = await createTarget(w.app, { ...base, name: "extra" }, w.owner.id);
    const first = await createTarget(w.app, { ...base, name: "first" }, w.owner.id);
    let last = first;
    for (let i = 1; i <= 19; i++) last = await createTarget(w.app, { ...base, name: "step-" + i, after: last.id }, w.owner.id);
    const ws = await serve(w.app);
    const c = client(ws, await login(w.app, ws, w.owner.id));
    const path = `/api/deploy/targets/${first.id}`;
    assert.equal((await c.patch(path, { version: first.version, after: extra.id })).status, 200, "19 + 1");
    assert.equal(orderViewSync(w.app, getTarget(w.app, last.id), w.root, w.repo.head).chain.length, 20);
    await assert.rejects(createTarget(w.app, { ...base, name: "step-21", after: last.id }, w.owner.id), { code: "BAD_INPUT", message: /20단계/ });
    const extended = await createTarget(w.app, { ...base, name: "extended" }, w.owner.id);
    const beforeFirst = await createTarget(w.app, { ...base, name: "before-first", after: extended.id }, w.owner.id);
    const current = getTarget(w.app, first.id);
    for (const fields of [{}, { name: "renamed first" }]) {
      const response = await c.patch(path, { version: current.version, after: beforeFirst.id, ...fields });
      assert.equal(response.status, 400, response.text);
      assert.match(response.text, /20단계/);
      assert.deepEqual(getTarget(w.app, first.id), current);
    }
  } finally { await w.close(); }
});

async function crossRepo(w: W) {
  const pay = secondRepo(w), order = mainRepo(w);
  const payT = await addTarget(w, "앞 대상", { repoRoot: pay.root });
  const orderT = await addTarget(w, "뒤 대상", { repoRoot: order.root, after: payT.id });
  const payBase = pay.head();
  const payIssue = createWork(w.app, { projectId: w.project.id, title: "앞 이슈", kind: "incident" }, "test");
  const payCommit = advance(pay, "upstream");
  startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: payIssue.id, refs: { repoRoot: pay.root, commit: payCommit } });
  transitionWork(w.app, payIssue.id, "done", "person:test");
  const orderIssue = createWork(w.app, { projectId: w.project.id, title: "뒤 이슈", kind: "incident", dependsOn: [payIssue.id] }, "test");
  startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: orderIssue.id, refs: { repoRoot: order.root, commit: order.head() } });
  return { pay, order, payT, orderT, payBase, payCommit, payIssue };
}

function success(w: W, id: string, target: Target, repo: Repo, commit: string) {
  run(w.app.db, "INSERT INTO deploy_intents (id, data) VALUES (?, ?)", id, JSON.stringify({ root: repo.root, commit }));
  run(w.app.db, "INSERT INTO deployments (id, approval_id, card_id, version, target_id, unresolved, data) VALUES (?, ?, ?, 1, ?, 0, ?)",
    id, id, id, target.id, JSON.stringify({ status: "succeeded", jobIdentity: jobIdentity(target), transportIdentity: transportIdentity(w.app, target) }));
}

for (const differentRepo of [false, true]) {
  test("ORB-475 K1 " + (differentRepo ? "다른 저장소" : "같은 저장소") + " 순서는 현재 job의 성공 기록만 받아요", async () => {
    const w = await world();
    try {
      const setup = differentRepo ? await crossRepo(w) : {
        pay: mainRepo(w), order: mainRepo(w), payT: w.target,
        orderT: await addTarget(w, "뒤 대상", { after: w.target.id }), payCommit: w.head(),
      };
      const { pay, order, payT, orderT, payCommit } = setup;
      const succeeded = await deploy(w, payT, pay);
      assert.equal(succeeded.jobIdentity, jobIdentity(payT));
      assert.equal(succeeded.transportIdentity, transportIdentity(w.app, payT));
      const card = await ask(w, orderT, order);

      const first = await addTarget(w, "맨 앞 대상", { repoRoot: pay.root });
      success(w, "first-success", first, pay, payCommit);
      const ws = await serve(w.app);
      const c = client(ws, await login(w.app, ws, w.owner.id));
      const before = getTarget(w.app, payT.id);
      const patch = await c.patch(`/api/deploy/targets/${payT.id}`, { version: before.version, after: first.id, repoRoot: pay.root });
      assert.equal(patch.status, 200, patch.text);
      const ordered = getTarget(w.app, payT.id);
      saveTarget(w.app, { ...ordered, name: "앞 대상 새 이름", enabled: false });
      assert.equal(cardStale(w.app, card), null, "이름, 켜짐, 순서 칸이 달라져도 성공 기록을 써요");
      assert.ok(await ask(w, orderT, order));

      const changed = { ...getTarget(w.app, payT.id), job: "replacement-job" };
      saveTarget(w.app, changed);
      const counter = writes(w);
      await held(ask(w, orderT, order), "AFTER_NOT_DEPLOYED");
      counter.assertNone("이전 job 성공으로 뒤 카드가 저장됐어요");
      assert.equal(cardStale(w.app, card), "AFTER_NOT_DEPLOYED");

      success(w, "legacy-success", changed, pay, payCommit);
      run(w.app.db, "UPDATE deployments SET data=json_remove(data,'$.jobIdentity','$.transportIdentity') WHERE id='legacy-success'");
      assert.equal(cardStale(w.app, card), "AFTER_NOT_DEPLOYED", "연결 정체가 없는 옛 성공 기록도 근거에서 빼요");
      success(w, "replacement-success", changed, pay, payCommit);
      assert.ok(await ask(w, orderT, order));
      assert.equal(cardStale(w.app, card), null);
    } finally { await w.close(); }
  });
}

test("ORB-475 K1 순서 판정 뒤 앞 대상의 job이 바뀌면 카드와 intent를 쓰지 않아요", async () => {
  const w = await world();
  try {
    const repo = mainRepo(w);
    const after = await addTarget(w, "뒤 대상", { after: w.target.id });
    success(w, "before", w.target, repo, repo.head());
    const vault = w.app.vault;
    const count = () => [n(w, "SELECT COUNT(*) AS n FROM approvals"), n(w, "SELECT COUNT(*) AS n FROM deploy_intents")];
    let changed = false;
    w.app.vault = { ...vault, get: async (ref) => {
      if (!changed && ref === `deploy/${after.id}/username`) {
        changed = true;
        saveTarget(w.app, { ...getTarget(w.app, w.target.id), job: "replacement-job" });
      }
      return vault.get(ref);
    } };
    const before = count();
    await held(issueCard(w.app, getTarget(w.app, after.id), {
      root: repo.root, branch: repo.branch, remote: "origin", reason: "경합 시험", parameters: {}, expectedCommit: repo.head(),
    }, w.owner.id), "ORDER_UNKNOWN");
    assert.ok(changed);
    assert.deepEqual(count(), before);
  } finally { await w.close(); }
});

test("ORB-475 L3 앞 대상 연결을 확인 못 하면 단계와 카드가 쓸 수 없음으로 표시돼요", async () => {
  const w = await world();
  try {
    const repo = mainRepo(w);
    const after = await addTarget(w, "뒤 대상", { after: w.target.id });
    success(w, "before", w.target, repo, repo.head());
    const card = await ask(w, after, repo);
    const front = getTarget(w.app, w.target.id);
    saveTarget(w.app, { ...front, endpoint: "http://127.0.0.1:8080", transport: { kind: "ssh-tunnel", sourceId: "unverified-source" } });
    const counter = writes(w);
    const view = await held(ask(w, after, repo), "AFTER_TARGET_UNAVAILABLE");
    counter.assertNone("앞 대상 연결을 확인하지 못한 카드가 저장됐어요");
    assert.equal(cardStale(w.app, card), "AFTER_TARGET_UNAVAILABLE");
    assert.deepEqual(view?.chain, [{ targetId: front.id, name: front.name, state: "unavailable", connectionUnverified: true }]);
    assert.equal(view?.holdTargetId, front.id);
    assert.match(view!.reason!, /연결을 확인할 수 없어요\. 그 대상의 연결 확인을 먼저 해 주세요/);
  } finally { await w.close(); }
});

test("ORB-475 L4 같은 Jenkins 주소와 job도 연결 정체가 다른 성공은 근거에서 빼요", async () => {
  const w = await world();
  try {
    const repo = mainRepo(w);
    const after = await addTarget(w, "뒤 대상", { after: w.target.id });
    const front = getTarget(w.app, w.target.id);
    const commit = repo.head();
    success(w, "same-job", front, repo, commit);
    const card = await ask(w, after, repo);
    const otherTransport = hash(["different-transport"]);
    assert.notEqual(otherTransport, transportIdentity(w.app, front));
    run(w.app.db, "UPDATE deployments SET data=json_set(data,'$.transportIdentity',?) WHERE id='same-job'", otherTransport);
    assert.deepEqual(getTarget(w.app, front.id), front);
    const stored = one<{ data: string }>(w.app.db, "SELECT data FROM deployments WHERE id='same-job'")!;
    assert.deepEqual(JSON.parse(stored.data), { status: "succeeded", jobIdentity: jobIdentity(front), transportIdentity: otherTransport });

    const counter = writes(w);
    await held(ask(w, after, repo), "AFTER_NOT_DEPLOYED");
    counter.assertNone("연결 정체가 다른 성공으로 카드가 저장됐어요");
    assert.equal(cardStale(w.app, card), "AFTER_NOT_DEPLOYED");
  } finally { await w.close(); }
});

test("ORB-475 F1 위임 commit 101개인 앞 이슈는 발급과 낡음 확인 모두 ORDER_UNKNOWN", async () => {
  const w = await world();
  try {
    const { pay, order, payT, orderT, payBase, payCommit, payIssue } = await crossRepo(w);
    success(w, "matching", payT, pay, payCommit);
    const card = await ask(w, orderT, order);
    run(w.app.db, "UPDATE deploy_intents SET data=json_set(data,'$.commit',?) WHERE id='matching'", payBase);
    for (let i = 1; i <= 100; i++) {
      startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: payIssue.id, refs: { repoRoot: pay.root, commit: i.toString(16).padStart(40, "0") } });
    }
    const counter = writes(w);
    const result = await ask(w, orderT, order).catch((error: unknown) => error);
    const stale = cardStale(w.app, card);
    counter.assertNone("앞 이슈를 확인 못 한 카드가 저장됐다");
    assert.ok(result instanceof OrbitError);
    assert.match(result.message, /^ORDER_UNKNOWN:/);
    assert.equal(stale, "ORDER_UNKNOWN");
  } finally { await w.close(); }
});

test("ORB-475 F5 다른 저장소는 최신 성공 commit에 앞 이슈가 있어야 통과해요", async () => {
  const w = await world();
  try {
    const { pay, order, payT, orderT, payBase, payCommit } = await crossRepo(w);
    success(w, "matching", payT, pay, payCommit);
    const card = await ask(w, orderT, order);
    success(w, "rolled-back", payT, pay, payBase);
    await held(ask(w, orderT, order), "AFTER_NOT_DEPLOYED");
    assert.equal(cardStale(w.app, card), "AFTER_NOT_DEPLOYED");
    success(w, "matching-again", payT, pay, payCommit);
    assert.ok(await ask(w, orderT, order));
    assert.equal(cardStale(w.app, card), null);
  } finally { await w.close(); }
});

test("ORB-475 Fix8 다른 저장소의 선행 배포는 움직인 이슈 branch를 성공 근거로 쓰지 않아요", async () => {
  const w = await world();
  try {
    const { pay, order, payT, orderT, payBase, payCommit, payIssue } = await crossRepo(w);
    const ref = `refs/heads/orbit/${payIssue.id}`;
    git(pay.dir, ["update-ref", ref, payCommit]);
    success(w, "matching", payT, pay, payCommit);
    const card = await ask(w, orderT, order);

    success(w, "rolled-back", payT, pay, payBase);
    git(pay.dir, ["update-ref", ref, payBase, payCommit]);
    const counter = writes(w);
    const issued = await ask(w, orderT, order).then(() => null, (error: unknown) => error);
    const stale = cardStale(w.app, card);
    assert.deepEqual([issued instanceof OrbitError && issued.code === "HOLD" ? issued.message.split(":")[0] : issued, stale],
      ["AFTER_NOT_DEPLOYED", "AFTER_NOT_DEPLOYED"]);
    counter.assertNone("앞 이슈의 실제 배포 근거가 없으면 카드를 쓰지 않아요");

    success(w, "matching-again", payT, pay, payCommit);
    assert.ok(await ask(w, orderT, order));
    assert.equal(cardStale(w.app, card), null);
  } finally { await w.close(); }
});

test("ORB-475 F5 낡음 확인의 Git 호출 수는 성공 이력 1건과 31건에서 같아요", async () => {
  const w = await world();
  try {
    const { pay, order, payT, orderT, payBase, payCommit } = await crossRepo(w);
    success(w, "initial", payT, pay, payCommit);
    const card = await ask(w, orderT, order);
    run(w.app.db, "UPDATE deploy_intents SET data=json_set(data,'$.commit',?) WHERE id='initial'", payBase);
    const countCalls = () => {
      const calls: string[][] = [];
      gitSpawns.sync = calls;
      try { cardStale(w.app, card); return calls.length; } finally { gitSpawns.sync = null; }
    };
    const one = countCalls();
    assert.ok(one > 0);
    for (let i = 1; i < 30; i++) success(w, "old-" + i, payT, pay, i.toString(16).padStart(40, "0"));
    success(w, "latest", payT, pay, payBase);
    assert.equal(countCalls(), one);
    assert.equal(cardStale(w.app, card), "AFTER_NOT_DEPLOYED");
  } finally { await w.close(); }
});

for (const kind of ["앞 이슈를 다시 엶", "앞 대상을 끔"] as const) {
  test("ORB-475 F3 순서 판정 뒤 " + kind + " - 카드와 intent를 쓰지 않아요", async () => {
    const w = await world();
    try {
      const { pay, order, payT, orderT, payIssue, payCommit } = await crossRepo(w);
      success(w, "upstream", payT, pay, payCommit);
      const expectedCommit = order.head();
      const target = getTarget(w.app, orderT.id);
      const vault = w.app.vault;
      let changed = false;
      w.app.vault = { ...vault, get: async (ref) => {
        if (!changed && ref === `deploy/${target.id}/username`) {
          changed = true;
          if (kind === "앞 이슈를 다시 엶") transitionWork(w.app, payIssue.id, "todo", "test");
          else saveTarget(w.app, { ...getTarget(w.app, payT.id), archived: true });
        }
        return vault.get(ref);
      } };
      const count = () => [n(w, "SELECT COUNT(*) AS n FROM approvals"), n(w, "SELECT COUNT(*) AS n FROM deploy_intents")];
      const before = count();
      const result = await issueCard(w.app, target, { root: order.root, branch: order.branch, remote: "origin", reason: "경합 시험", parameters: {}, expectedCommit }, w.owner.id)
        .catch((error: unknown) => error);
      assert.ok(changed, "발급 순서 판정 뒤에 상태가 바뀌어야 해요");
      assert.deepEqual(count(), before);
      assert.ok(result instanceof OrbitError);
      assert.match(result.message, /^ORDER_UNKNOWN: 그 사이 배포 순서 상태가 바뀌었어요/);
    } finally { await w.close(); }
  });
}

test("ORB-475 N2 after 없는 head도 기다리는 이슈를 알려 주고 풀리면 order 칸을 빼요", async () => {
  const w = await world();
  try {
    const first = createWork(w.app, { projectId: w.project.id, title: "앞 이슈", kind: "incident" }, "test");
    const next = createWork(w.app, { projectId: w.project.id, title: "뒤 이슈", kind: "incident", dependsOn: [first.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: next.id, refs: { repoRoot: w.root, commit: w.head() } });
    const ws = await serve(w.app);
    const c = client(ws, await login(w.app, ws, w.owner.id));
    const path = `/api/deploy/targets/${w.target.id}/head?root=${w.root}&branch=${w.branch}&remote=origin`;
    const before = writes(w);
    const response = await c.get(path);
    before.assertNone("head 조회가 무언가 썼어요");
    assert.equal(response.status, 200);
    assert.equal((response.json as { order?: OrderView }).order?.hold, "ORDER_WAITING");
    transitionWork(w.app, first.id, "done", "person:test");
    const ready = await c.get(path);
    assert.equal(ready.status, 200);
    assert.deepEqual(Object.keys(ready.json as object), ["commit", "tree"]);
  } finally { await w.close(); }
});

test("ORB-475 N3 Q2 다른 저장소의 앞 이슈가 없으면 확인 못 한 연결로 발급과 기존 카드를 막지 않아요", async () => {
  const w = await world();
  try {
    const other = secondRepo(w), repo = mainRepo(w);
    const front = await addTarget(w, "다른 저장소 대상", { repoRoot: other.root });
    const rear = await addTarget(w, "뒤 대상", { after: front.id, repoRoot: repo.root });
    const card = await ask(w, rear, repo);
    saveTarget(w.app, { ...getTarget(w.app, front.id), endpoint: "http://127.0.0.1:8080", transport: { kind: "ssh-tunnel", sourceId: "unverified-source" } });
    const order = { chain: [{ targetId: front.id, name: front.name, state: "none" }], hold: null };
    assert.deepEqual(orderViewSync(w.app, rear, repo.root, repo.head()), order);
    const ws = await serve(w.app);
    const c = client(ws, await login(w.app, ws, w.owner.id));
    const response = await c.get(`/api/deploy/targets/${rear.id}/head?root=${repo.root}&branch=${repo.branch}&remote=origin`);
    assert.equal(response.status, 200);
    assert.deepEqual((response.json as { order: OrderView }).order, order);
    assert.ok(await ask(w, rear, repo));
    assert.equal(cardStale(w.app, card), null);

    const first = createWork(w.app, { projectId: w.project.id, title: "다른 저장소 앞 이슈", kind: "incident" }, "test");
    const next = createWork(w.app, { projectId: w.project.id, title: "뒤 이슈", kind: "incident", dependsOn: [first.id] }, "test");
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: first.id, refs: { repoRoot: other.root, commit: other.head() } });
    startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: next.id, refs: { repoRoot: repo.root, commit: repo.head() } });
    transitionWork(w.app, first.id, "done", "person:test");
    const view = await held(ask(w, rear, repo), "AFTER_TARGET_UNAVAILABLE");
    assert.equal(view?.chain[0]?.connectionUnverified, true);
    assert.equal(cardStale(w.app, card), "AFTER_TARGET_UNAVAILABLE");
  } finally { await w.close(); }
});

test("ORB-475 D5 after가 있는 head는 풀린 판정도 order에 싣고 아무것도 쓰지 않아요", async () => {
  const w = await world();
  try {
    const prod = await addTarget(w, "운영", { after: w.target.id });
    const s = await serve(w.app);
    const c = client(s, await login(w.app, s, w.owner.id));
    const path = `/api/deploy/targets/${prod.id}/head?root=${w.root}&branch=${w.branch}&remote=origin`;
    const counter = writes(w);
    const r = await c.get(path);
    counter.assertNone("head 읽기가 무언가 썼어요");
    assert.equal(r.status, 200);
    const body = r.json as { commit: string; order: OrderView };
    assert.equal(body.commit, w.head());
    assert.deepEqual(body.order.chain, [{ targetId: w.target.id, name: "test Jenkins", state: "missing" }]);
    assert.equal(body.order.hold, "AFTER_NOT_DEPLOYED");
    assert.equal(body.order.holdTargetId, w.target.id);
    await deploy(w, w.target, mainRepo(w));
    const again = (await c.get(path)).json as { order: OrderView };
    assert.deepEqual(again.order, { chain: [{ targetId: w.target.id, name: "test Jenkins", state: "succeeded" }], hold: null });
    assert.equal(getProject(w.app, w.project.id).repos.length, 1);
  } finally { await w.close(); }
});
