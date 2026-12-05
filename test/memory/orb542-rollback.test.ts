// ORB-542 후보 5 (#535 후속) - main 을 합치기 전으로 되돌려도 합친 기록이 서랍에 남아 옛 승인이 효력으로 지시문에 들어갔다.
// merge 모듈 틱(refreshGitDecisionReach)이 기본 대상 branch 끝과 합친 기록의 newOid 가 그 조상인지 비동기 git 으로 확인해 두고,
// 지시문 길은 ref 파일만 읽어 지금 끝이 확인한 끝과 같고 조상일 때만 효력으로 본다. 확인 전 · 끝이 움직임 · 조상 아님은 모두 넣지 않는다.
// 되돌리면 빨개지는 곳: records.ts gitDecisionStillLive 의 reachable 확인.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { gitDecisionLive } from "../../src/core/hooks.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { refreshGitDecisionReach, saveMergeObservation } from "../../src/merge/records.ts";
import { memoryContext } from "../../src/memory/memory.ts";
import { type CardRecord, listCardIds, loadCard } from "../../src/runner/decisions.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { assessFor } from "../../src/web/gitcards.ts";
import { cleanup } from "../web/helpers.ts";
import { type World, decide, gateOf, mergeWorld, moveMain, oidOf, web } from "../merge/helpers.ts";

after(cleanup);

const QUERY = "결정 카드 승인";
const rootOf = (w: World): string => w.project.repos[0]!.rootCommit;
const onlyCard = (w: World): CardRecord => {
  const store = storeFor(commonDir(w.path));
  return loadCard(store, listCardIds(store)[0]!) as CardRecord;
};
const live = (w: World, rec: CardRecord): boolean => gitDecisionLive(w.app, { projectId: w.projectId, repoRoot: rootOf(w), cardId: rec.cardId, version: 1 });
const injected = (w: World, rec: CardRecord): boolean => memoryContext(w.app, { projectId: w.projectId, query: QUERY }).some((p) => `${p.title}\n${p.body}`.includes(rec.cardId));

/** 승인 · 웹 적용 · 실제 merge 까지. 돌려주는 before 는 합치기 전 main 끝. */
async function merged(): Promise<{ w: World; rec: CardRecord; before: string }> {
  const w = await mergeWorld();
  await decide(w);
  const before = oidOf(w.path, "refs/heads/main");
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.blockers));
  await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  assert.notEqual(oidOf(w.path, "refs/heads/main"), before, "전제: main 이 움직였다");
  return { w, rec: onlyCard(w), before };
}

test("ORB-542 후보 5: main 을 합치기 전 커밋으로 되돌리면 옛 승인은 효력 없음 - 지시문에 넣지 않는다", async () => {
  const { w, rec, before } = await merged();
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), true, "양성 대조: 합친 뒤 확인하면 효력이 있다");
  assert.equal(injected(w, rec), true, "양성 대조: 지시문에 들어간다");
  // main 을 합치기 전으로 되돌린다(reset · 강제 push 흉내)
  git(w.path, ["update-ref", "refs/heads/main", before]);
  assert.equal(live(w, rec), false, "되돌린 뒤 다음 확인 전인데 효력으로 봤다(끝이 움직였다)");
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), false, "main 에 없는 변경의 옛 승인이 효력으로 남았다");
  assert.equal(injected(w, rec), false, "되돌린 변경의 옛 승인이 지시문에 들어갔다");
});

test("ORB-542 후보 5: main 이 앞으로 나아가면 다음 확인까지는 넣지 않고(모름), 확인하면 다시 효력", async () => {
  const { w, rec } = await merged();
  assert.equal(live(w, rec), false, "확인 전(틱 전)인데 효력으로 봤다 - 모름은 넣지 않는다");
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), true);
  moveMain(w.path);
  assert.equal(live(w, rec), false, "끝이 움직였는데 확인 없이 효력으로 봤다");
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), true, "앞으로 나아간 main 에 여전히 든 변경인데 효력이 없다");
});

test("ORB-542 후보 5: git 이 조상인지 답하지 못하면(합친 커밋이 저장소에 없음) 모름 - 효력 없음", async () => {
  const w = await mergeWorld();
  await decide(w);
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  // 합친 기록은 있는데 그 커밋이 저장소에 없다 - merge-base --is-ancestor 가 0 · 1 이 아닌 값으로 끝난다
  const ghost = "0123456789abcdef0123456789abcdef01234567";
  saveMergeObservation(ctx.store, {
    schemaVersion: 0, changeId: a.changeId, repo: ctx.repo, targetRef: "refs/heads/main", oldOid: w.s.base, newOid: ghost,
    mergedTree: oidOf(w.path, `${w.s.head}^{tree}`), via: "direct-git", provenance: "self-reported", at: w.app.now().toISOString(), adapter: null,
  });
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, onlyCard(w)), false, "조상인지 모르는 합친 기록을 효력으로 봤다(모름은 통과가 아니다)");
});

test("ORB-542 후보 5 (Codex r1): 조상인지 모르는 합친 기록이 한 틱 한도(50)를 넘게 있어도 정상 기록은 다음 틱까지 확인된다", async () => {
  const { w, rec } = await merged();
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  // 파일 이름(newOid) 순으로 정상 기록보다 앞에 오는, 저장소에 없는 커밋 55개
  for (let i = 0; i < 55; i++) {
    saveMergeObservation(ctx.store, {
      schemaVersion: 0, changeId: a.changeId, repo: ctx.repo, targetRef: "refs/heads/main", oldOid: w.s.base, newOid: `0000000000${String(i).padStart(30, "0")}`,
      mergedTree: oidOf(w.path, `${w.s.head}^{tree}`), via: "direct-git", provenance: "self-reported", at: w.app.now().toISOString(), adapter: null,
    });
  }
  await refreshGitDecisionReach(w.app);
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), true, "모름이 한도를 다 써 main 에 든 정상 기록이 계속 확인되지 않았다");
});

test("ORB-542 후보 5 (Codex d1): main 이 틱마다 움직여도 앞에 있는 모름 기록이 한도를 다 써 정상 기록을 밀어내지 않는다", async () => {
  const { w, rec } = await merged();
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  for (let i = 0; i < 55; i++) {
    saveMergeObservation(ctx.store, {
      schemaVersion: 0, changeId: a.changeId, repo: ctx.repo, targetRef: "refs/heads/main", oldOid: w.s.base, newOid: `0000000000${String(i).padStart(30, "0")}`,
      mergedTree: oidOf(w.path, `${w.s.head}^{tree}`), via: "direct-git", provenance: "self-reported", at: w.app.now().toISOString(), adapter: null,
    });
  }
  await refreshGitDecisionReach(w.app);
  moveMain(w.path);
  await refreshGitDecisionReach(w.app);
  assert.equal(live(w, rec), true, "main 이 움직이자 모름 기록이 다시 한도를 다 써 정상 기록이 확인되지 않았다");
});
