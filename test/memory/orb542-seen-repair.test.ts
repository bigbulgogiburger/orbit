// ORB-542 후보 3 - git 결정 기억의 '봤다'(memory_seen)를 집은 뒤 원본 JSONL 을 쓰기 전에 프로세스가 끝나면 그 결정 기억이 영영 빠졌다.
// 메모리 틱이 오래된(60초 넘은) '봤다' 중 원본에 끝까지 쓰인 줄이 없는 것을 풀어 다시 남긴다. 원본 줄이 있으면 두 번 남기지 않고,
// 막 집은(60초 안) '봤다'는 다른 실행이 쓰는 중일 수 있어 건드리지 않는다.
// 되돌리면 빨개지는 곳: memory.ts collectGitDecisions 의 repairGitSeen 호출.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type App, makeApp } from "../../src/core/app.ts";
import { run } from "../../src/core/db.ts";
import { collectGitDecisions, ensureMemory, repairGitSeen, searchMemory } from "../../src/memory/memory.ts";
import { type CardRecord, applyAnswer, listCardIds, loadCard, receiveAnswer } from "../../src/runner/decisions.ts";
import { commonDir } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { assessFor, issueGitCard } from "../../src/web/gitcards.ts";
import { cleanup } from "../web/helpers.ts";
import { type World, mergeWorld } from "../merge/helpers.ts";

after(cleanup);

const rootOf = (w: World): string => w.project.repos[0]!.rootCommit;
const storeOf = (w: World) => storeFor(commonDir(w.path));
const gitMemories = (w: World, app: App = w.app) => searchMemory(app, { projectId: w.projectId, q: "", kinds: ["decision"] }).results.filter((m) => m.ref?.startsWith("git:") === true);

/** CLI `orbit card apply` 흉내 - 서랍에 직접 발급 · 접수 · 적용(틱 수집만 기억을 남긴다). */
async function cliApply(w: World): Promise<CardRecord> {
  const issued = await issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base });
  const { ctx, a } = await assessFor(w.app, w.path, w.s.head, w.s.base);
  assert.ok(a.ok, a.ok ? "" : a.message);
  const got = receiveAnswer(ctx.store, { cardId: a.cardId, version: issued.version, answer: "approve", by: { name: "터미널 사람", identityVerified: true }, channel: "cli", current: a.current, seenViewHash: a.hash, now: w.app.now() });
  assert.ok(got.ok, got.ok ? "" : got.message);
  const applied = applyAnswer(ctx.store, { cardId: a.cardId, version: issued.version, current: a.current, now: w.app.now() });
  assert.ok(applied.ok, applied.ok ? "" : applied.message);
  const ids = listCardIds(storeOf(w));
  return loadCard(storeOf(w), ids[0]!) as CardRecord;
}

/** '봤다'만 남기고 원본을 쓰기 전에 끝난 상태를 심는다. at 은 '봤다'를 집은 시각. */
function seenOnly(w: World, rec: CardRecord, at: string): string {
  const key = `git:${rootOf(w)}:${rec.cardId}:v1`;
  ensureMemory(w.app);
  assert.equal(run(w.app.db, "INSERT INTO memory_seen (approval_id, at) VALUES (?, ?)", key, at), 1);
  return key;
}

const longAgo = (w: World): string => new Date(w.app.now().getTime() - 10 * 60_000).toISOString();

test("ORB-542 후보 3: '봤다'만 남고 원본 줄이 없는(쓰기 전에 끝난) git 결정은 다음 틱이 다시 남긴다 - 두 번 돌려도 한 줄", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  // 수집 전에 '봤다'만 집고 끝난 상태(10분 전)
  seenOnly(w, rec, longAgo(w));
  assert.equal(gitMemories(w).length, 0, "전제: 결정 기억 줄이 없다");
  assert.equal(await collectGitDecisions(w.app), 1, "'봤다'만 남은 카드 버전을 다시 남기지 않았다(영영 빠짐)");
  assert.equal(gitMemories(w).length, 1);
  assert.equal(await collectGitDecisions(w.app), 0, "같은 카드 버전을 또 남겼다");
  assert.equal(gitMemories(w).length, 1);
});

test("ORB-542 후보 3 반대 사례: 막 집은(60초 안) '봤다'는 다른 실행이 쓰는 중일 수 있어 이번 틱에 풀지 않는다", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  seenOnly(w, rec, w.app.now().toISOString());
  assert.equal(await collectGitDecisions(w.app), 0, "막 집은 '봤다'를 풀어 두 번 남길 길을 열었다");
  assert.equal(gitMemories(w).length, 0);
});

test("ORB-542 후보 3 반대 사례: 원본에 끝까지 쓰인 줄이 있으면 오래된 '봤다'라도 풀지 않는다 - 한 줄 그대로", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  assert.equal(await collectGitDecisions(w.app), 1, "전제: 틱 수집이 한 줄을 남긴다");
  // 그 '봤다'를 오래된 것으로 바꿔도(재시작 뒤 대조) 원본 줄이 있으니 다시 남기지 않는다
  run(w.app.db, "UPDATE memory_seen SET at = ? WHERE approval_id LIKE 'git:%'", longAgo(w));
  assert.equal(await collectGitDecisions(w.app), 0, "원본에 줄이 있는데 다시 남겼다");
  assert.equal(gitMemories(w).length, 1);
  // 끊긴 줄(개행 없음, JSON 아님)만 더해져 있어도 끝까지 쓰인 줄이 있으면 그대로
  const file = join(w.app.home, "memory", w.projectId, "memories.jsonl");
  mkdirSync(join(w.app.home, "memory", w.projectId), { recursive: true });
  appendFileSync(file, `{"id":"mem-cut","ref":"git:${rootOf(w)}:${rec.cardId}:v1"`);
  assert.equal(await collectGitDecisions(w.app), 0);
});

/** 데몬 재시작 흉내 - 같은 DB · 홈을 쓰는 새 App(이 프로세스가 대조한 키 기억이 비어 있다). */
const restarted = (w: World): App => makeApp({ home: w.app.home, db: w.app.db, env: w.app.env, now: w.app.now });
const memFile = (w: World): string => join(w.app.home, "memory", w.projectId, "memories.jsonl");

test("ORB-542 후보 3 (재시작 뒤 대조): 원본에 끝까지 쓰인 줄이 있는 오래된 '봤다'는 새 프로세스도 원본과 대조해 풀지 않는다 - 한 줄 그대로", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  assert.equal(await collectGitDecisions(w.app), 1, "전제: 틱 수집이 한 줄을 남긴다");
  run(w.app.db, "UPDATE memory_seen SET at = ? WHERE approval_id LIKE 'git:%'", longAgo(w));
  // 끊긴 줄(같은 ref, JSON 아님)이 뒤에 붙어 있어도 끝까지 쓰인 줄이 있으면 남은 것이다
  appendFileSync(memFile(w), `{"id":"mem-cut","ref":"git:${rootOf(w)}:${rec.cardId}:v1"`);
  const app2 = restarted(w);
  assert.equal(repairGitSeen(app2), 0, "원본에 줄이 있는데 새 프로세스가 '봤다'를 풀었다(재시작마다 두 번 남김)");
  assert.equal(await collectGitDecisions(app2), 0, "재시작 뒤 같은 카드 버전을 또 남겼다");
  assert.equal(gitMemories(w, app2).length, 1);
});

test("ORB-542 후보 3 (재시작 뒤 대조): 원본에 끊긴 줄만 있는 오래된 '봤다'는 새 프로세스가 풀고 다시 남긴다", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  const key = seenOnly(w, rec, longAgo(w));
  // 쓰다 끊긴 줄(개행 없음)만 있다 - 끝까지 쓰인 줄이 아니다
  mkdirSync(join(w.app.home, "memory", w.projectId), { recursive: true });
  writeFileSync(memFile(w), `{"id":"mem-cut","kind":"decision","ref":${JSON.stringify(key)}\n`);
  const app2 = restarted(w);
  assert.equal(repairGitSeen(app2), 1, "끊긴 줄을 남은 기록으로 보고 '봤다'를 풀지 않았다");
});

test("ORB-542 후보 3 (Codex r1): 개행 없이 끊긴 반쪽 줄 뒤에 다시 남긴 줄은 새 줄로 써져 원본에서 다시 읽힌다", async () => {
  const w = await mergeWorld();
  const rec = await cliApply(w);
  const key = seenOnly(w, rec, longAgo(w));
  mkdirSync(join(w.app.home, "memory", w.projectId), { recursive: true });
  // 쓰다 끊긴 반쪽 줄(개행 없음)
  writeFileSync(memFile(w), `{"id":"mem-cut","kind":"decision","ref":${JSON.stringify(key)}`);
  const app2 = restarted(w);
  assert.equal(await collectGitDecisions(app2), 1, "전제: 다시 남긴다");
  const refs = readFileSync(memFile(w), "utf8").split("\n").flatMap((l) => {
    try {
      return [(JSON.parse(l) as { ref?: unknown }).ref];
    } catch {
      return [];
    }
  });
  assert.ok(refs.includes(key), "다시 남긴 줄이 반쪽 줄에 이어 붙어 원본에서 읽히지 않는다(색인을 다시 만들면 또 빠진다)");
});
