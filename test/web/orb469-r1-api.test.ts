// #469~#473 리뷰 1차(Codex BLOCK) 웹 쪽 회귀 - (1) 대상 branch 를 안 준 머지 게이트 · 병합 · 카드 발급이 저장소 기본 브랜치(repoBranch)를 쓴다,
// (4) 기본 브랜치 칸에 붙여 넣은 Orbit 로그인 값은 저장 · 응답 · 감사 · 오류 글에 남지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { all } from "../../src/core/db.ts";
import type { GateResult } from "../../src/merge/gate.ts";
import { addPerson, createProject, getProject, linkRepo, setRepoBranch } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { issueGitCard } from "../../src/web/gitcards.ts";
import { decide, mergeWorld, oidOf } from "../merge/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function httpWorld() {
  const w = await mergeWorld();
  const ws = await serve(w.app);
  const own = client(ws, await login(w.app, ws, w.owner.id));
  const root = w.project.repos[0]!.rootCommit;
  return { ...w, own, root, base: `/api/projects/${w.projectId}/repos/${root}` };
}

test("(1) 대상 branch 를 안 주면 저장소 기본 브랜치 - 판정 보기와 병합이 같은 대상을 쓰고, 없는 브랜치면 main 으로 바꿔 대지 않고 HOLD", async () => {
  const h = await httpWorld();
  // 저장소 기본 브랜치를 정하지 않았으면 지금과 같다(main → master) - 감시 branch(여기서는 체크아웃한 feat)를 대상으로 삼지 않는다
  assert.deepEqual(getProject(h.app, h.projectId).watchBranches, ["feat"], "시험 전제: 감시 branch 가 작업 branch 다");
  assert.equal(((await h.own.get(`${h.base}/merge-gate`)).json as GateResult).targetRef, "refs/heads/main");
  await decide(h);
  git(h.path, ["branch", "develop", "main"]);
  setRepoBranch(h.app, h.projectId, h.root, "develop", "test");
  const g = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g.targetRef, "refs/heads/develop", "저장소 기본 브랜치 대신 main · master 를 대상으로 골랐다");
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  // 대상 없이 보낸 병합도 같은 기본값 - 판정 해시가 맞아 develop 에 합친다(main 은 그대로)
  const mainBefore = oidOf(h.path, "refs/heads/main");
  const ok = await h.own.post(`${h.base}/merge`, { head: g.head, base: g.base, seenGateHash: g.gateHash });
  assert.equal(ok.status, 200, ok.text);
  const r = ok.json as { targetRef: string; newOid: string };
  assert.equal(r.targetRef, "refs/heads/develop");
  assert.equal(oidOf(h.path, "refs/heads/develop"), r.newOid);
  assert.equal(oidOf(h.path, "refs/heads/main"), mainBefore, "기본 브랜치가 아닌 main 을 움직였다");
  // 카드 발급의 '이미 합친 변경' 확인도 같은 기본 대상을 본다
  await assert.rejects(issueGitCard(h.app, h.path, "test", { head: h.s.head, base: h.s.base, renew: true }), /이미 합친 변경이에요/);
  // 없는 브랜치를 기본으로 정하면 대상은 그 브랜치 그대로 - 찾지 못해 HOLD(NO_TARGET)
  setRepoBranch(h.app, h.projectId, h.root, "nope", "test");
  const held = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.deepEqual([held.targetRef, held.verdict], ["refs/heads/nope", "HOLD"]);
  assert.ok(held.blockers.some((b) => b.code === "NO_TARGET"), JSON.stringify(held.blockers));
  // 사람이 고른 대상은 그대로 쓴다
  assert.equal(((await h.own.get(`${h.base}/merge-gate?target=main`)).json as GateResult).targetRef, "refs/heads/main");
});

test("(4) 기본 브랜치 칸의 로그인 값 - 400, 오류 글 · 프로젝트 응답 · 감사 어디에도 값이 없고 브랜치는 그대로", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const p = createProject(app, { name: "브랜치" }, "test");
  const root = "a".repeat(40);
  linkRepo(app, p.id, { rootCommit: root, localName: "front", path: "/nonexistent/orb469-r1/front", hostUrl: null, approvedAt: "2026-11-26T00:00:00Z" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const token = mintLoginToken(app, owner.id);
  assert.match(token, /^[A-Za-z0-9._/-]{1,200}$/, "시험 전제: 토큰이 브랜치 이름 모양 검사를 지나는 꼴이어야 한다");
  const r = await o.patch(`/api/projects/${p.id}/repos/${root}`, { baseBranch: token });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.text.includes(token), false, "오류 글에 로그인 값이 들어갔다");
  assert.match(r.text, /로그인 값처럼 보이는 글/);
  assert.equal(getProject(app, p.id).repos[0]!.baseBranch, null, "로그인 값을 기본 브랜치로 저장했다");
  assert.equal((await o.get(`/api/projects/${p.id}`)).text.includes(token), false);
  const audits = all<{ detail: string }>(app.db, "SELECT detail FROM audit");
  assert.equal(audits.some((a) => a.detail.includes(token)), false, "감사에 로그인 값이 남았다");
  // ref 꼴(refs/heads/main)은 받지 않는다 - 곳마다 다르게 풀리지 않게 이름만(#470 리뷰 2차)
  const refShape = await o.patch(`/api/projects/${p.id}/repos/${root}`, { baseBranch: "refs/heads/main" });
  assert.equal(refShape.status, 400, refShape.text);
  assert.match(refShape.text, /refs\/ 없이 이름만/);
  assert.equal(getProject(app, p.id).repos[0]!.baseBranch, null, "ref 꼴 이름을 저장했다");
  // 로그인 링크 꼴로 붙여 넣어도 같다 - 함수로 바로 불러도 막힌다
  assert.throws(() => setRepoBranch(app, p.id, root, `x/${token}`, "test"), (e: unknown) => e instanceof Error && !e.message.includes(token) && /로그인 값처럼/.test(e.message));
});
