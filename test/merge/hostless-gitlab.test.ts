// ORB-16 인수 조건 2 - GitLab API 가 하나도 없어도(모든 경로 404) git 범위 경로로 흐름이 끝난다.
// GitLab 트래커를 먼저 붙이고 기능 확인이 전부 unknown 인 다음에 검사 → AI 리뷰 → 카드 적용 → 머지 게이트 PASS → 사람이 병합 - 어느 단계도 호스트를 묻지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mergeGate } from "../../src/merge/gate.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { runCheck } from "../../src/runner/check.ts";
import { runReview } from "../../src/runner/review.ts";
import { addTracker, probeTracker } from "../../src/tracker/tracker.ts";
import { cleanup } from "../web/helpers.ts";
import { gitlabMock, type Mock } from "../tracker/helpers.ts";
import { decide, mergeWorld, oidOf } from "./helpers.ts";

let gl: Mock | null = null;
after(async () => {
  await gl?.close();
  cleanup();
});

test("GitLab API 가 없는 서버(모든 경로 404)를 붙인 프로젝트도 git 범위 경로로 검사 → 카드 적용 → 머지 게이트 PASS → 사람이 merge까지 끝난다", async () => {
  gl = await gitlabMock(() => ({ status: 404, body: { message: "404 Not Found" } }));
  const w = await mergeWorld({ check: "none", review: "none" });
  w.app.env = { ...w.app.env, ORBIT_GL_NONE: "glpat-none-0123456789" };
  const t = addTracker(w.app, { projectId: w.projectId, kind: "gitlab", baseUrl: gl.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_NONE" }, "test");
  const p = await probeTracker(w.app, t.id, "test");
  assert.equal(p.apiVersion, "unknown");
  assert.ok(Object.values(p.caps).every((c) => c.state === "unknown"), JSON.stringify(p.caps));
  const asked = gl.seen.length;
  assert.ok(asked > 0, "시험 전제: 기능 확인이 서버에 물었다");

  const env = { ...process.env };
  const chk = await runCheck({ repoDir: w.s.dir, home: w.s.home, env, base: w.s.base, head: w.s.head });
  assert.ok(chk.kind === "receipt" && chk.verdict.verdict === "PASS", JSON.stringify(chk));
  await runReview({ repoDir: w.s.dir, home: w.s.home, env, base: w.s.base, head: w.s.head });
  assert.equal(gl.seen.length, asked, "검사·AI 리뷰가 GitLab 에 물었다");
  (await decide(w));
  const g = (await mergeGate(w.app, { projectId: w.projectId, path: w.path }));
  assert.deepEqual([g.verdict, g.reasons, g.blockers], ["PASS", [], []], JSON.stringify(g.explain));
  const r = (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: { channel: "web" } }));
  assert.equal(oidOf(w.path, "refs/heads/main"), r.newOid);
  assert.equal(gl.seen.length, asked, "판정·merge 가 GitLab 에 물었다 - git 범위 경로는 호스트를 묻지 않아야 한다");
});
