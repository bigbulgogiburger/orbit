// #433 판정 읽기 줄 - attention 의 저장소마다 카드 · 실행의 맥락 읽기가 공용 일꾼을 다 채워도, 판정과 저장소 화면의 카드는 그 뒤에 줄 서지 않는다.
// (고치기 전: 저장소 20개 홈에서 판정 GET 이 공용 일꾼 뒤에서 가운데값 15초를 기다렸다.) 결과 값은 같은 계산 그대로다.
// 일꾼 만들기를 감싸 어느 일꾼이 어떤 일을 받았는지만 본다(계산은 진짜 일꾼이 한다). 일꾼 풀은 프로세스 전체라 이 파일 하나에 따로 둔다.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import workerThreads from "node:worker_threads";
import { mergeGate } from "../../src/merge/gate.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { cardState } from "../../src/web/gitcards.ts";
import { cardStateOff, mergeGateOff, readContextOff, terminateOffload } from "../../src/web/offload.ts";
import { commonDir } from "../../src/runner/git.ts";
import { loadReceipts, saveReceipt, storeFor } from "../../src/runner/store.ts";
import { decide, mergeWorld } from "../merge/helpers.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

/** 일꾼마다 받은 일: gate · card(화면) · card-bulk(attention 의 reuse 카드) · context · assess. */
const received: string[][] = [];
const Original = workerThreads.Worker;
workerThreads.Worker = new Proxy(Original, {
  construct(Target, args: ConstructorParameters<typeof Original>) {
    const w = new Target(...args);
    const jobs: string[] = [];
    received.push(jobs);
    const post = w.postMessage.bind(w) as (...a: unknown[]) => void;
    w.postMessage = ((m: unknown, ...rest: unknown[]) => {
      if (typeof m === "object" && m !== null && typeof (m as { kind?: unknown }).kind === "string") {
        const t = m as { kind: string; reuse?: boolean };
        jobs.push(t.kind === "card" && t.reuse === true ? "card-bulk" : t.kind);
      }
      return post(m, ...rest);
    }) as typeof w.postMessage;
    return w;
  },
});
syncBuiltinESMExports();

after(async () => {
  workerThreads.Worker = Original;
  syncBuiltinESMExports();
  await terminateOffload();
  await cleanup();
});

const READ = new Set(["gate", "card"]);
const SHARED = new Set(["card-bulk", "context", "assess"]);

test("#433 공용 일꾼이 다 바빠도 판정 · 저장소 화면의 카드는 공용 일을 받지 않는 일꾼이 하고, 값은 이 스레드의 계산과 같다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const p = addRepo(app, { repoDir: s.dir, actor: "test" });
  const wantGate = await mergeGate(app, { projectId: p.id, path: s.dir });
  const wantCard = await cardState(app, s.dir);

  // 공용 줄을 넘치게 채운다: attention 처럼 저장소마다 카드(reuse) + 실행의 맥락 읽기. 일꾼 수(4 이하)보다 많아 줄이 생긴다.
  const shared = [
    ...Array.from({ length: 10 }, () => cardStateOff(app, s.dir, undefined, undefined, undefined, true)),
    ...Array.from({ length: 4 }, () => readContextOff(app, { repoDir: s.dir, home: s.home, head: s.head, base: s.base, includeDiff: true })),
  ];
  const gate = mergeGateOff(app, { projectId: p.id, path: s.dir });
  const card = cardStateOff(app, s.dir, undefined, undefined, undefined, false, "read");
  assert.deepEqual(await gate, wantGate, "판정 읽기 줄의 값이 이 스레드의 계산과 달라요");
  assert.deepEqual(await card, wantCard);
  await Promise.all(shared);

  const all = received.flat();
  assert.deepEqual([all.filter((x) => x === "gate").length, all.filter((x) => x === "card").length, all.filter((x) => x === "card-bulk").length, all.filter((x) => x === "context").length], [1, 1, 10, 4]);
  const sharedWorkers = received.filter((jobs) => jobs.some((x) => SHARED.has(x)));
  assert.ok(sharedWorkers.length >= 1 && sharedWorkers.length < 14, `공용 일꾼 ${sharedWorkers.length}개 - 줄이 생기지 않았어요`);
  for (const jobs of received) {
    if (jobs.some((x) => READ.has(x))) assert.ok(jobs.every((x) => READ.has(x)), `판정 읽기 줄 일꾼이 공용 일도 받았어요: ${jobs.join(",")}`);
  }
});

test("#433 HTTP: 저장소 화면의 카드 · 판정 GET 은 공용 일꾼이 다 바빠도 판정 읽기 줄에서 돈다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const p = addRepo(app, { repoDir: s.dir, actor: "test" });
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const base = `/api/projects/${p.id}/repos/${p.repos[0]!.rootCommit}`;
  await terminateOffload();
  received.length = 0;
  const shared = Array.from({ length: 10 }, () => cardStateOff(app, s.dir, undefined, undefined, undefined, true));
  const [card, gate] = await Promise.all([c.get(`${base}/card`), c.get(`${base}/merge-gate`)]);
  assert.equal(card.status, 200, card.text);
  assert.equal(gate.status, 200, gate.text);
  await Promise.all(shared);
  const pageWorkers = received.filter((jobs) => jobs.includes("card") || jobs.includes("gate"));
  assert.ok(pageWorkers.length >= 1);
  for (const jobs of pageWorkers) assert.ok(jobs.every((x) => READ.has(x)), `화면 읽기가 공용 일꾼에서 돌았어요: ${jobs.join(",")}`);
});

test("#433 판정 읽기 줄은 읽은 값을 기억하지 않는다 - 통과 뒤 검사 기록이 바뀌면 다음 읽기가 바로 따라가고, 통과 기록이 사라지면 보류다", async () => {
  const w = await mergeWorld();
  await decide(w);
  const req = { projectId: w.projectId, path: w.path };
  const first = await mergeGateOff(w.app, req);
  assert.equal(first.verdict, "PASS", JSON.stringify(first.explain));
  // 같은 tree 의 실패 검사가 새로 생긴다(통과 기록의 사본, 더 늦은 시각). 계약 v0 은 필수 검사마다 통과 기록 하나면 되므로
  // 판정은 그대로지만(judge.ts "필수 scope 마다 모든 조건을 통과한 기록이 하나"), 판정 해시는 새 기록을 담아야 한다 - 사람이 본 해시로는 병합하지 못한다.
  const store = storeFor(commonDir(w.path));
  const passed = loadReceipts(store).receipts.find((r) => r.result === "passed")!;
  const failed = structuredClone(passed);
  failed.id = "chk-failed-433";
  failed.result = "failed";
  failed.at = new Date(Date.parse(passed.at) + 60_000).toISOString();
  saveReceipt(store, failed);
  const second = await mergeGateOff(w.app, req);
  assert.notEqual(second.gateHash, first.gateHash, "새 실패 기록이 생겼는데 같은 판정 해시를 돌려줬어요(옛 값을 기억했어요)");
  assert.deepEqual(second, await mergeGate(w.app, req));
  // 통과 기록이 없어지고 실패 기록만 남는다 - 다음 읽기는 보류(통과를 남기지 않는다)
  rmSync(join(store.receipts, `${passed.subject.tree}-${passed.id}.json`));
  const third = await mergeGateOff(w.app, req);
  assert.equal(third.verdict, "HOLD", "실패 검사만 남았는데 판정 읽기 줄이 통과를 돌려줬어요");
  assert.ok(third.reasons.includes("NO_EVIDENCE"), JSON.stringify(third.reasons));
  assert.deepEqual(third, await mergeGate(w.app, req));
});

test("#433 판정 읽기 줄은 일꾼 둘까지 - 화면 카드와 판정이 서로를 기다리지 않고, 그 줄이 넘쳐도 공용 일꾼으로 새지 않는다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const p = addRepo(app, { repoDir: s.dir, actor: "test" });
  await terminateOffload();
  received.length = 0;
  const reads = [
    ...Array.from({ length: 3 }, () => mergeGateOff(app, { projectId: p.id, path: s.dir })),
    ...Array.from({ length: 3 }, () => cardStateOff(app, s.dir, undefined, undefined, undefined, false, "read")),
  ];
  await Promise.all(reads);
  const readWorkers = received.filter((jobs) => jobs.length > 0);
  assert.equal(readWorkers.length, 2, `판정 읽기 줄 일꾼이 ${readWorkers.length}개예요`);
  for (const jobs of readWorkers) assert.ok(jobs.every((x) => READ.has(x)), jobs.join(","));
});
