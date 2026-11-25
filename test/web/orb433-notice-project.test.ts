// #433 두 번째: 카드 발급 · 검사 기록 · 리뷰 알림에 그 저장소의 프로젝트 번호를 단다 - 화면은 다른 프로젝트의 저장소 화면을 다시 읽지 않는다(orb433-repo-signal).
// 지키는 것: 번호는 그 저장소를 보이는 프로젝트가 하나로 확인될 때만 단다. 붙지 않은 저장소 · 같은 폴더를 두 프로젝트가 보이는 경우 · 문맥을 못 읽은 리뷰는 지금처럼 번호 없이(화면은 모두 다시 읽는다).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { one, run } from "../../src/core/db.ts";
import { createProject } from "../../src/org/projects.ts";
import { checkNow, issueGitCard, issueGitCardOff, reviewNow } from "../../src/web/gitcards.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";
import { type World, mergeWorld } from "../merge/helpers.ts";

after(cleanup);

type App = World["app"];
/** fn 동안 난 알림 가운데 그 주제의 것(events 표에서 - 화면 SSE 가 읽는 그 표). */
async function notices(app: App, topic: string, fn: () => Promise<unknown>): Promise<{ projectId?: string }[]> {
  const from = app.bus.lastSeq();
  await fn();
  return app.bus.since(from).filter((e) => e.topic === topic);
}
const ids = (es: { projectId?: string }[]) => es.map((e) => e.projectId ?? null);

test("#433 카드 발급 · 검사 기록 · 리뷰 알림에 그 저장소의 프로젝트 번호가 붙는다", async () => {
  const w = await mergeWorld();
  const range = { head: w.s.head, base: w.s.base };
  assert.deepEqual(ids(await notices(w.app, "card", () => issueGitCard(w.app, w.path, "test", range))), [w.projectId]);
  assert.deepEqual(ids(await notices(w.app, "card", () => issueGitCardOff(w.app, w.path, "test", { ...range, renew: true }))), [w.projectId], "데몬 길(일꾼)의 카드 발급");
  const checked = await notices(w.app, "receipt", async () => assert.equal((await checkNow(w.app, w.path, "test", range)).outcome, "receipt"));
  assert.deepEqual(ids(checked), [w.projectId]);
  const reviewed = await notices(w.app, "review", async () => assert.equal((await reviewNow(w.app, w.path, "test", range)).outcome, "review"));
  assert.deepEqual(ids(reviewed), [w.projectId]);
});

test("#433 모르면 번호 없이 - 프로젝트에 붙지 않은 저장소 · 같은 폴더를 두 프로젝트가 보임 · 문맥을 못 읽은 리뷰", async () => {
  // 승인은 됐지만 어느 프로젝트에도 붙지 않은 저장소(CLI 로 repo add 만 한 경우)
  const s = await cardScenario({ check: "pass", review: "clean" });
  const loose = memApp({ home: s.home });
  const range = { head: s.head, base: s.base };
  assert.deepEqual(ids(await notices(loose, "card", () => issueGitCard(loose, s.dir, "test", range))), [null]);
  assert.deepEqual(ids(await notices(loose, "review", () => reviewNow(loose, s.dir, "test", range))), [null]);

  // 같은 폴더가 다른 첫 커밋으로 다른 프로젝트에도 붙어 있다(예: 그 폴더를 지우고 다른 저장소를 받음) - 그 화면도 이 폴더를 읽으니 번호를 달지 않는다.
  // (mergeWorld 둘은 첫 커밋이 같아 addRepo 가 같은 프로젝트로 돌려준다 - 그래서 줄을 직접 넣는다)
  const w = await mergeWorld();
  const b = createProject(w.app, { name: "같은 폴더를 보는 다른 프로젝트" }, "test");
  const mine = one<{ path: string }>(w.app.db, "SELECT path FROM project_repos WHERE project_id = ?", w.projectId);
  assert.ok(mine !== undefined);
  run(w.app.db, "INSERT INTO project_repos (root_commit, project_id, path, name, added_at) VALUES (?, ?, ?, ?, ?)", "f".repeat(40), b.id, mine.path, "other", new Date().toISOString());
  const r = { head: w.s.head, base: w.s.base };
  assert.deepEqual(ids(await notices(w.app, "card", () => issueGitCard(w.app, w.path, "test", r))), [null]);
  assert.deepEqual(ids(await notices(w.app, "review", () => reviewNow(w.app, w.path, "test", r))), [null]);

  // 문맥을 못 읽은 리뷰(없는 head) - 거절 알림은 번호 없이
  const solo = await mergeWorld();
  const refused = await notices(solo.app, "review", async () => assert.equal((await reviewNow(solo.app, solo.path, "test", { head: "no-such-rev", base: solo.s.base })).outcome, "refused"));
  assert.deepEqual(ids(refused), [null]);
});
