import assert from "node:assert/strict";
import test, { after } from "node:test";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { readContext } from "../../src/runner/context.ts";
import { assessCard } from "../../src/runner/card.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { loadCard } from "../../src/runner/decisions.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { answerGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cardScenario, policyText, writeAgents } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const s = await cardScenario({ check: "none", review: "clean" });
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const issued = await issueGitCard(app, s.dir, "test");
  const state = await cardState(app, s.dir);
  const ctx = await readContext({ repoDir: s.dir, home: s.home });
  assert.ok(ctx.ok);
  return { s, app, owner, project, issued, state, ctx: ctx.ctx };
}

async function duringReread<T>(change: () => void, fn: () => Promise<T>): Promise<T> {
  const calls: string[][] = [];
  let logs = 0;
  calls.push = (...items: string[][]): number => {
    for (const a of items) if (a[0] === "log" && ++logs === 2) change();
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try { return await fn(); } finally { gitSpawns.calls = null; assert.ok(logs >= 2, "최종 재검증 구간에 변경을 주입하지 못했다"); }
}

test("ORB-79 R9: 접수의 최종 reread 중 리뷰가 바뀌면 옛 화면으로 답을 접수하지 않는다", async () => {
  const w = await world();
  await assert.rejects(duringReread(() => writeAgents(w.s.home, "findings"), () => answerGitCard(w.app, w.project.id, w.s.dir, w.owner, {
    answer: "approve", cardId: w.issued.cardId, version: w.issued.version, seenViewHash: w.state.viewHash,
  })), /VIEW_CHANGED/);
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.answer, null);
});

test("ORB-79 R9: 적용 HTTP 요청의 최종 reread 중 결정 권한이 없어지면 403, 적용 기록 0", async () => {
  const w = await world();
  await answerGitCard(w.app, w.project.id, w.s.dir, w.owner, { answer: "approve", cardId: w.issued.cardId, version: w.issued.version, seenViewHash: w.state.viewHash });
  const server = await serve(w.app);
  const c = client(server, await login(w.app, server, w.owner.id));
  const response = await duringReread(() => {
    w.app.db.prepare("UPDATE people SET role = 'viewer' WHERE id = ?").run(w.owner.id);
    w.app.db.prepare("DELETE FROM project_members WHERE person_id = ? AND project_id = ?").run(w.owner.id, w.project.id);
  }, () => c.post(`/api/projects/${w.project.id}/repos/${w.ctx.repo.rootCommit}/card/apply`, { cardId: w.issued.cardId, version: w.issued.version }));
  assert.equal(response.status, 403);
  assert.equal(loadCard(w.ctx.store, w.issued.cardId)?.versions[0]?.applied, null);
});

test("ORB-79 R9: 카드의 마지막 비동기 diff 중 정책을 고정하면 옛 정책의 화면을 내보내지 않는다", async () => {
  const w = await world();
  let changed = false;
  const calls: string[][] = [];
  calls.push = (...items: string[][]): number => {
    if (!changed && items.some((a) => a[0] === "diff")) { changed = true; pinPolicy(w.s.home, w.ctx.repo.rootCommit, policyText({ minRun: 2 })); }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    const assessment = await assessCard({ ...w.ctx, diff: undefined }, w.s.home);
    assert.equal(changed, true);
    assert.equal(assessment.ok, false);
    if (!assessment.ok) assert.equal(assessment.code, "BAD_POLICY");
  } finally { gitSpawns.calls = null; }
});
