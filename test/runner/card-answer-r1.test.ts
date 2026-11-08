import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main, EXIT } from "../../src/cli/main.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { readContext } from "../../src/runner/context.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { prepareCardAssessment } from "../../src/runner/card.ts";
import { loadCard } from "../../src/runner/decisions.ts";
import { loadReviews, saveReview } from "../../src/runner/store.ts";
import { answerGitCard, applyGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cardScenario } from "./helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

async function world() {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "fixture-owner" }, "test");
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const issued = await issueGitCard(app, s.dir, "test", { head: s.head, base: s.base });
  const shown = await cardState(app, s.dir, s.head, s.base);
  assert.equal(shown.view?.recommend.answer, "approve");
  const read = await readContext({ repoDir: s.dir, home: s.home, head: s.head, base: s.base, includeDiff: true });
  assert.ok(read.ok);
  const review = loadReviews(read.ctx.store).reviews[0];
  assert.ok(review);
  const saveLate = () => saveReview(read.ctx.store, {
    ...review, id: `${review.id}-r1`, at: new Date(Date.parse(review.at) + 1000).toISOString(),
    findings: [{ id: "r1-required", required: true, text: "late required finding", resolution: null }],
  });
  return { s, app, owner, project, issued, shown, ctx: read.ctx, saveLate };
}

async function duringFinalRead<T>(change: () => void, fn: () => Promise<T>, count?: (n: number) => void): Promise<{ result: T; calls: number }> {
  const calls: string[][] = [];
  let roots = 0, changed = false;
  calls.push = (...items: string[][]): number => {
    if (items.some(a => a[0] === "log" && ++roots === 2)) queueMicrotask(() => { change(); changed = true; });
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try { return { result: await fn(), calls: calls.length }; }
  finally { gitSpawns.calls = null; count?.(calls.length); assert.ok(changed, "최종 재조회 await 경계에 변경을 주입하지 못했다"); }
}

test("ORB79-R1 CLI: 최종 재조회 중 필수 지적이 생기면 옛 화면의 approve를 거절하고 답을 남기지 않는다", async t => {
  const w = await world(), out: string[] = [], err: string[] = [];
  const run = await duringFinalRead(w.saveLate, () => main(["card", "answer", "approve", "--base", w.s.base, "--head", w.s.head, "--by", "fixture-owner", "--json"], {
    cwd: w.s.dir, env: { ...process.env, ORBIT_HOME: w.s.home }, interactive: true, out: x => out.push(x), err: x => err.push(x),
  }));
  t.diagnostic(`admission-git-calls=${run.calls}`);
  assert.equal(run.result, EXIT.notPass);
  assert.equal(JSON.parse(out.join("")).code, "VIEW_CHANGED");
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.answer, null);
  const now = await cardState(w.app, w.s.dir, w.s.head, w.s.base);
  assert.equal(now.view?.recommend.answer, "reject");
  assert.notEqual(now.viewHash, w.shown.viewHash);
});

test("ORB79-R1 web answer: 최종 재조회 중 필수 지적이 생기면 접수를 거절한다", async t => {
  const w = await world();
  let calls = 0;
  await assert.rejects(async () => {
    await duringFinalRead(w.saveLate, () => answerGitCard(w.app, w.project.id, w.s.dir, w.owner, {
      answer: "approve", cardId: w.issued.cardId, version: w.issued.version, seenViewHash: w.shown.viewHash, head: w.s.head, base: w.s.base,
    }), n => { calls = n; });
  }, /VIEW_CHANGED/);
  t.diagnostic(`admission-git-calls=${calls}`);
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.answer, null);
});

test("ORB79-R1 CLI apply: 최종 재조회 중 필수 지적이 생기면 적용을 거절한다", async t => {
  const w = await world(), out: string[] = [];
  await answerGitCard(w.app, w.project.id, w.s.dir, w.owner, { answer: "approve", cardId: w.issued.cardId, version: w.issued.version, seenViewHash: w.shown.viewHash, head: w.s.head, base: w.s.base });
  const run = await duringFinalRead(w.saveLate, () => main(["card", "apply", "--base", w.s.base, "--head", w.s.head, "--json"], {
    cwd: w.s.dir, env: { ...process.env, ORBIT_HOME: w.s.home }, out: x => out.push(x), err: () => {},
  }));
  t.diagnostic(`admission-git-calls=${run.calls}`);
  assert.equal(run.result, EXIT.notPass);
  assert.equal(JSON.parse(out.join("")).code, "VIEW_CHANGED");
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.applied, null);
});

test("ORB79-R1 web apply: 최종 재조회 중 필수 지적이 생기면 적용을 거절하고 기록을 남기지 않는다", async t => {
  const w = await world();
  await answerGitCard(w.app, w.project.id, w.s.dir, w.owner, { answer: "approve", cardId: w.issued.cardId, version: w.issued.version, seenViewHash: w.shown.viewHash, head: w.s.head, base: w.s.base });
  await assert.rejects(duringFinalRead(w.saveLate, () => applyGitCard(w.app, w.project.id, w.s.dir, "test", {
    cardId: w.issued.cardId, version: w.issued.version, head: w.s.head, base: w.s.base,
  }), n => t.diagnostic(`admission-git-calls=${n}`)), /VIEW_CHANGED/);
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.applied, null);
});

test("ORB79-R1: 마지막 await 뒤의 동기 평가는 새 근거를 읽고 Git을 더 띄우지 않는다", async () => {
  const w = await world();
  const assess = await prepareCardAssessment(w.ctx, w.s.home);
  w.saveLate();
  const before = gitSpawns.n;
  const final = assess();
  assert.ok(final.ok);
  assert.equal(final.view.recommend.answer, "reject");
  assert.notEqual(final.hash, w.shown.viewHash);
  assert.equal(gitSpawns.n, before);
});
