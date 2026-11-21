// ORB-369 P1 — "지금 할 일" 계산을 겹치지 않게: 열쇠마다 실행 1 + 대기 1, 부름은 자기가 도착한 뒤 시작한 계산의 결과만,
// 사람마다 조립은 따로, 실패는 빈 성공이 아니다. 무거운 읽기(read)를 바꿔 끼워 끝나는 때를 시험이 정한다(일꾼 시간에 기대지 않는다).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork, finishCheckout, transitionWork } from "../../src/org/work.ts";
import { createAgent } from "../../src/org/agents.ts";
import { type ReadCard, attention, attentionAsync, coalesce, loadCards } from "../../src/web/attention.ts";
import { type CardState, cardState } from "../../src/web/gitcards.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, clock, memApp } from "./helpers.ts";

after(cleanup);

type Deferred<T = void> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T = void>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, bad) => { resolve = ok; reject = bad; });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((r) => setImmediate(r));

// ── coalesce 자체 ──

test("ORB-369 coalesce: 계산 중에 6번 와도 실행은 지금 것 1 + 다음 것 1, 뒤에 온 부름은 모두 다음 계산의 결과를 받는다", async () => {
  const run = coalesce<object, number>();
  const key = {};
  const gates: Deferred<number>[] = [];
  const work = () => { const d = deferred<number>(); gates.push(d); return d.promise; };
  const first = run(key, work);
  const later = Array.from({ length: 6 }, () => run(key, work));
  assert.equal(gates.length, 1, "계산 중에 새 계산을 바로 시작했다");
  gates[0]!.resolve(1);
  assert.equal(await first, 1);
  await flush();
  assert.equal(gates.length, 2, "기다리던 다음 계산이 하나가 아니다");
  gates[1]!.resolve(2);
  assert.deepEqual(await Promise.all(later), [2, 2, 2, 2, 2, 2]);
  assert.equal(gates.length, 2);
  // 끝나면 비운다 — 다음 부름은 새 계산(기억해 둔 결과를 주지 않는다)
  const again = run(key, work);
  assert.equal(gates.length, 3);
  gates[2]!.resolve(3);
  assert.equal(await again, 3);
});

test("ORB-369 coalesce: 도착 전에 시작한 계산 결과를 받지 않는다 - 계산이 시작할 때 읽은 값이 도착 뒤의 값이다", async () => {
  const run = coalesce<object, string>();
  const key = {};
  let world = "카드 없음";
  const gates: Deferred[] = [];
  const work = async () => { const seen = world; const d = deferred(); gates.push(d); await d.promise; return seen; };
  const before = run(key, work);
  world = "새 카드"; // 계산 1 이 도는 중에 카드가 생겼다
  const arrived = run(key, work);
  gates[0]!.resolve();
  assert.equal(await before, "카드 없음");
  await flush();
  gates[1]!.resolve();
  assert.equal(await arrived, "새 카드", "뒤에 온 부름이 도착 전 결과를 받았다");
});

test("ORB-369 coalesce: 실패는 기다린 모두에게 같은 오류 - 빈 성공으로 바뀌지 않고, 다음 계산은 막히지 않는다", async () => {
  const run = coalesce<object, string[]>();
  const key = {};
  const gates: Deferred<string[]>[] = [];
  const work = () => { const d = deferred<string[]>(); gates.push(d); return d.promise; };
  const a = run(key, work);
  const b = run(key, work);
  const c = run(key, work);
  const boom = new Error("읽기 실패");
  gates[0]!.reject(boom);
  await assert.rejects(a, (e) => e === boom);
  await flush();
  const boom2 = new Error("또 실패");
  gates[1]!.reject(boom2);
  await assert.rejects(b, (e) => e === boom2);
  await assert.rejects(c, (e) => e === boom2);
  const d = run(key, work);
  gates[2]!.resolve(["줄"]);
  assert.deepEqual(await d, ["줄"]);
  // 동기로 던지는 계산도 같은 길(거절)로
  await assert.rejects(run(key, () => { throw boom; }), (e) => e === boom);
  assert.deepEqual(await run(key, async () => ["다음"]), ["다음"]);
});

test("ORB-369 coalesce: 열쇠가 다르면 서로 기다리지 않는다", async () => {
  const run = coalesce<object, number>();
  const one = deferred<number>();
  const p1 = run({}, () => one.promise);
  let started = false;
  const p2 = run({}, async () => { started = true; return 2; });
  assert.equal(started, true);
  assert.equal(await p2, 2);
  one.resolve(1);
  assert.equal(await p1, 1);
});

// ── 감시 카드와 후보를 나란히 읽어도 고르는 후보는 옛 규칙과 같다 ──

test("ORB-369 후보 6개 + 감시 카드가 그중 하나와 같은 카드: 나란히 읽어도 옛 규칙(감시 카드를 뺀 뒤 앞에서 5개)과 같은 후보·순서", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const c = clock(new Date("2026-11-19T00:00:00.000Z"));
  const app = memApp({ home: s.home, now: c.now });
  const p = addRepo(app, { repoDir: s.dir, actor: "t" });
  const root = p.repos[0]!.rootCommit;
  const hex = (n: number, d: string) => d.repeat(39) + String(n % 10);
  const base = hex(0, "b");
  const agent = createAgent(app, { name: "lead-p", projectId: p.id }, "t");
  for (let i = 1; i <= 6; i++) {
    c.advance(1000);
    const w = createWork(app, { projectId: p.id, title: `이슈 ${i}` }, "t");
    const r = startRun(app, { kind: "delegate", projectId: p.id, agentId: agent.id, workItemId: w.id, refs: { repoRoot: root, commit: hex(i, "c"), base, cardIds: [`card-${i}`] } });
    assert.ok(checkoutWork(app, w.id, r.id, agent.id));
    finishCheckout(app, w.id, r.id, "in_review", "t");
    endRun(app, r.id, { status: "succeeded", outcome: "candidate", summary: "후보" });
  }
  const cardOfHead = (head?: string): string => (head === undefined ? "card-default" : head === hex(7, "a") ? "card-5" : `card-${head.slice(-1)}`);
  const read: ReadCard = async (_path, head, b) => ({ available: true, head: head ?? hex(9, "d"), base: b ?? hex(8, "e"), cardId: cardOfHead(head) }) as CardState;
  const picked = async () => [...(await loadCards(app, read)).byRepo.values()][0]!.candidates.map((x) => x.c.cardId);
  assert.deepEqual(await picked(), ["card-6", "card-5", "card-4", "card-3", "card-2"], "감시 카드 없을 때 새 것부터 5개");
  // 감시 카드(범위 a…7)가 후보 5 와 같은 카드다 → 후보 5 를 빼고 그 뒤 하나(card-1)가 들어온다
  const w = startRun(app, { kind: "watch", projectId: p.id, refs: { root, commit: hex(7, "a"), base } });
  endRun(app, w.id, { status: "succeeded", outcome: "card", summary: "감시" });
  assert.deepEqual(await picked(), ["card-6", "card-4", "card-3", "card-2", "card-1"]);
  assert.deepEqual(await picked(), [...(await loadCards(app, read, true)).byRepo.values()][0]!.candidates.map((x) => x.c.cardId), "차례로 읽은 결과와 다르다");
});

// ── attentionAsync 에서 ──

async function repoWorld() {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "t");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "t");
  const p = addRepo(app, { repoDir: s.dir, actor: "t" });
  let gate: Promise<void> = Promise.resolve();
  let fail: Error | null = null;
  const reads: { head?: string }[] = [];
  const read: ReadCard = async (path, head, base) => {
    reads.push({ head });
    await gate;
    if (fail !== null) throw fail;
    return cardState(app, path, head, base);
  };
  return {
    app, owner, viewer, p, read,
    /** 기본 범위 읽기 수 = 저장소 하나라 무거운 계산이 몇 번 돌았나 */
    runs: () => reads.filter((r) => r.head === undefined).length,
    hold: () => { const d = deferred(); gate = d.promise; return () => { gate = Promise.resolve(); d.resolve(); }; },
    failWith: (e: Error | null) => { fail = e; },
  };
}

test("ORB-369 attentionAsync: 동시에 6번 불러도 무거운 읽기는 실행 1 + 대기 1, 결과는 동기판과 같다", async () => {
  const w = await repoWorld();
  const release = w.hold();
  const calls = Array.from({ length: 6 }, () => attentionAsync(w.app, w.owner, w.read));
  await flush();
  assert.equal(w.runs(), 1);
  release();
  const got = await Promise.all(calls);
  assert.equal(w.runs(), 2, "겹친 부름마다 계산을 따로 돌렸다");
  const want = await attention(w.app, w.owner);
  for (const a of got) assert.deepEqual(a, want);
});

test("ORB-369 attentionAsync: 계산 중에 생긴 변화는 뒤에 온 요청의 답에 반드시 들어간다", async () => {
  const w = await repoWorld();
  const release = w.hold();
  const early = attentionAsync(w.app, w.owner, w.read);
  await flush();
  // 계산 1 이 도는 중에 새 프로젝트와 막힌 이슈가 생겼다
  const q = createProject(w.app, { name: "새 프로젝트" }, "t");
  const stuck = createWork(w.app, { projectId: q.id, title: "막힘" }, "t");
  transitionWork(w.app, stuck.id, "blocked", "t");
  const late = attentionAsync(w.app, w.owner, w.read);
  release();
  const lateItems = (await late).items;
  assert.ok(lateItems.some((i) => i.kind === "blocked" && i.title === "새 프로젝트 · 막힘"), `뒤에 온 요청이 도착 전 결과를 받았다: ${JSON.stringify(lateItems)}`);
  assert.equal((await late).summary.projects, 2);
  assert.equal((await early).summary.projects, 1, "먼저 온 요청은 자기 계산의 결과");
});

test("ORB-369 attentionAsync: 사람이 다르면 무거운 읽기만 나누고 조립은 따로 - viewer 에게 결정이 섞이지 않는다", async () => {
  const w = await repoWorld();
  const release = w.hold();
  const opener = attentionAsync(w.app, w.owner, w.read);
  await flush();
  const [own, view] = [attentionAsync(w.app, w.owner, w.read), attentionAsync(w.app, w.viewer, w.read)];
  release();
  await opener;
  const [o, v] = await Promise.all([own, view]);
  assert.equal(w.runs(), 2, "두 사람이 대기 계산 하나를 나눠 쓰지 않았다");
  const repoDecide = (a: typeof o) => a.items.filter((i) => i.kind === "decide" && i.href.startsWith(`#/projects/${w.p.id}/repos/`));
  assert.equal(repoDecide(o).length, 1, JSON.stringify(o.items));
  assert.deepEqual(repoDecide(v), [], "viewer 가 owner 의 결정 줄을 받았다");
  assert.deepEqual(v, await attention(w.app, w.viewer));
});

test("ORB-369 attentionAsync: 무거운 읽기가 실패하면 기다린 요청 모두 오류 - 빈 목록 성공이 아니다", async () => {
  const w = await repoWorld();
  const release = w.hold();
  const boom = new Error("git 읽기 실패");
  w.failWith(boom);
  const calls = [attentionAsync(w.app, w.owner, w.read), attentionAsync(w.app, w.owner, w.read), attentionAsync(w.app, w.viewer, w.read)];
  release();
  for (const c of calls) await assert.rejects(c, (e) => e === boom);
  w.failWith(null);
  assert.deepEqual(await attentionAsync(w.app, w.owner, w.read), await attention(w.app, w.owner), "실패 뒤 다음 계산이 막혔다");
});
