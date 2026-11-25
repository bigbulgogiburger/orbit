// 머지 게이트 API(HTTP) — 세션·CSRF 를 거친 사람만 병합·사람 검토·지적 처리. 판정 보기는 누구나.
// 막혀야 하는 것: 본 판정 해시와 다름(409), viewer·구성원 아닌 approver·다른 프로젝트 owner(403, 아무것도 안 바뀜), 안전하지 않은 리비전(400).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { GateResult } from "../../src/merge/gate.ts";
import { type Person, createProject, setMember } from "../../src/org/projects.ts";
import { defaultBase, tryGit } from "../../src/runner/git.ts";
import { createOneAct } from "../../ui/src/lib/one-act.ts";
import { repoAction, type DecisionIo } from "../../ui/src/lib/one-act-card.ts";
import type { CardState } from "../../ui/src/lib/types.ts";
import type { MergeGate } from "../../ui/src/lib/merge-gate.ts";
import { call, cleanup, client, login, serve } from "../web/helpers.ts";
import { decide, mergeWorld, oidOf } from "./helpers.ts";

after(cleanup);

async function httpWorld(o?: Parameters<typeof mergeWorld>[0]) {
  const w = await mergeWorld(o);
  const ws = await serve(w.app);
  const own = client(ws, await login(w.app, ws, w.owner.id));
  const root = w.project.repos[0]?.rootCommit as string;
  const base = `/api/projects/${w.projectId}/repos/${root}`;
  const as = async (p: Person) => client(ws, await login(w.app, ws, p.id));
  return { ...w, ws, own, base, as };
}

test("API: 판정 보기 → 적용된 승인 뒤 PASS → 틀린 해시 409 → merge 200(새 커밋·대상) → 다시 보면 합칠 것 없음", async () => {
  const h = await httpWorld();
  const g0 = await h.own.get(`${h.base}/merge-gate`);
  assert.equal(g0.status, 200, g0.text);
  assert.equal((g0.json as GateResult).verdict, "HOLD");
  (await decide(h));
  const g1 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g1.verdict, "PASS", JSON.stringify(g1.explain));

  const bad = await h.own.post(`${h.base}/merge`, { head: g1.head, base: g1.base, target: g1.targetRef, seenGateHash: `sha256:${"a".repeat(64)}` });
  assert.equal(bad.status, 409, bad.text);
  assert.equal((await h.own.post(`${h.base}/merge`, { head: g1.head, base: g1.base, target: g1.targetRef })).status, 400, "판정 해시 없는 merge 가 들어갔다");
  assert.equal((await h.own.post(`${h.base}/merge`, { head: "-x", seenGateHash: g1.gateHash })).status, 400);
  assert.equal(oidOf(h.path, "refs/heads/main"), h.s.base);

  const ok = await h.own.post(`${h.base}/merge`, { head: g1.head, base: g1.base, target: g1.targetRef, seenGateHash: g1.gateHash });
  assert.equal(ok.status, 200, ok.text);
  const r = ok.json as { newOid: string; targetRef: string; oldOid: string };
  assert.deepEqual([r.targetRef, r.oldOid, oidOf(h.path, "refs/heads/main")], ["refs/heads/main", h.s.base, r.newOid]);
  const g2 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.blockers.some((b) => b.code === "ALREADY_MERGED"));
  assert.equal(g2.recentMerges[0]?.newOid, r.newOid);
});

test("RF1 N1: 기본 base가 움직이고 merge 응답을 잃으면 얼린 범위에서 같은 카드의 적용을 확인해요", async () => {
  const h = await httpWorld();
  assert.notEqual(tryGit(h.path, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).status, 0);
  assert.equal(defaultBase(h.path, h.s.head), h.s.base);
  await decide(h, "approve", false);
  const cardPath = `${h.base}/card`;
  const frozenPath = `${cardPath}?head=${h.s.head}&base=${h.s.base}`;
  const before = (await h.own.get(cardPath)).json as CardState;
  const gate = (await h.own.get(`${h.base}/merge-gate`)).json as MergeGate;
  assert.equal(before.view?.base, h.s.base);
  assert.equal(before.cardId !== undefined && before.viewHash !== undefined, true);
  let current = before;
  let merged = false;
  let blockFrozenRead = true;
  const reads: string[] = [];
  const writes: string[] = [];
  const io: DecisionIo = {
    get: async <T>(path: string) => {
      reads.push(path);
      if (merged && blockFrozenRead && path === frozenPath) throw new Error("card read unavailable");
      const response = await h.own.get(path);
      assert.equal(response.status, 200, response.text);
      return response.json as T;
    },
    post: async <T>(path: string, body?: unknown) => {
      writes.push(path);
      const response = await h.own.post(path, body);
      assert.equal(response.status, 200, response.text);
      if (path.endsWith("/merge")) {
        merged = true;
        current = (await h.own.get(cardPath)).json as CardState;
        throw new Error("merge response lost");
      }
      return response.json as T;
    },
  };
  const action = repoAction({
    base: h.base, card: before, range: {}, answer: "approve", merge: gate,
    current: () => current, currentTarget: () => merged ? undefined : gate.targetRef,
  }, io);
  const machine = createOneAct(() => {});
  const seen = before.viewHash!;
  await machine.press(seen, action, true);
  await machine.confirm(seen);
  assert.equal(merged, true, "서버에서 merge가 끝나야 해요");
  assert.equal(defaultBase(h.path, h.s.head), h.s.head);
  assert.equal(current.view?.base, h.s.head);
  assert.notEqual(current.cardId, before.cardId);
  assert.deepEqual(machine.state, {
    status: "unreadable", completed: ["receive", "apply"],
    feedback: { text: "이 변경은 이미 대상 branch 에 들어가 있어요. 이 카드로 한 일인지는 확인하지 못했어요." },
  });
  assert.ok(reads.includes(frozenPath));
  blockFrozenRead = false;
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
  assert.deepEqual(writes, [`${h.base}/card/apply`, `${h.base}/merge`]);
});

test("reject: API merge·사람 검토·지적 처리 - viewer·구성원 아닌 approver·다른 프로젝트 owner 는 403 이고 아무것도 안 바뀐다", async () => {
  const h = await httpWorld({ check: "pass", review: "required-only" });
  (await decide(h));
  const g = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  const f = g.evidence?.openFindings[0];
  assert.ok(f !== undefined);
  const people = [
    (await h.own.post("/api/people", { name: "보는이", role: "viewer" })).json as Person,
    (await h.own.post("/api/people", { name: "남", role: "approver" })).json as Person,
    (await h.own.post("/api/people", { name: "옆집 주인", role: "approver" })).json as Person,
  ];
  const other = createProject(h.app, { name: "옆집" }, "test");
  setMember(h.app, other.id, (people[2] as Person).id, "owner", "test");
  for (const p of people) {
    const c = await h.as(p);
    assert.equal((await c.get(`${h.base}/merge-gate`)).status, 200, "판정 보기는 누구나");
    const m = await c.post(`${h.base}/merge`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash });
    assert.equal(m.status, 403, `${p.name} 의 merge: ${m.text}`);
    const hr = await c.post(`${h.base}/human-review`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff" });
    assert.equal(hr.status, 403, `${p.name} 의 사람 검토: ${hr.text}`);
    const rs = await c.post(`${h.base}/findings/resolve`, { reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "x" });
    assert.equal(rs.status, 403, `${p.name} 의 지적 처리: ${rs.text}`);
  }
  assert.equal(oidOf(h.path, "refs/heads/main"), h.s.base);
  const after1 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(after1.gateHash, g.gateHash, "거절된 요청이 기록을 남겼다");

  // owner 는 지적을 수용하고(판정이 바뀐다), 새 판정 해시로만 병합한다.
  const rs = await h.own.post(`${h.base}/findings/resolve`, { reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "알고 받아들임" });
  assert.equal(rs.status, 200, rs.text);
  const g2 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g2.verdict, "PASS", JSON.stringify(g2.explain));
  assert.equal((await h.own.post(`${h.base}/merge`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash })).status, 409, "지적 처리 전에 본 판정으로 merge됐다");
  assert.equal((await h.own.post(`${h.base}/merge`, { head: g2.head, base: g2.base, target: g2.targetRef, seenGateHash: g2.gateHash })).status, 200);
});

test("API: 모델 없는 길 - 사람 검토 기록(세션의 사람, 신원 확인됨)이 리뷰를 채우고, 카드 승인을 적용해야 PASS, 옛 판정 해시면 409", async () => {
  const h = await httpWorld({ check: "pass", review: "none" });
  const g = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.deepEqual(g.reasons, ["NO_REVIEW", "NO_APPROVAL"]);
  const r = await h.own.post(`${h.base}/human-review`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었다", reviewer: "가짜 이름" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((r.json as { reviewer: { name: string; identityVerified: boolean } }).reviewer, { name: "주인", selfReview: false, identityVerified: true });
  const again = await h.own.post(`${h.base}/human-review`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "또" });
  assert.equal(again.status, 409, "판정이 바뀐 뒤 옛 해시로 검토가 남았다");
  const g2 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g2.verdict, "HOLD", "사람 검토 기록만으로 통과했다(적용된 카드 승인 없음)");
  assert.deepEqual(g2.blockers.map((b) => b.code), ["NO_APPLIED_APPROVAL"]);
  assert.equal((await h.own.post(`${h.base}/merge`, { head: g2.head, base: g2.base, target: g2.targetRef, seenGateHash: g2.gateHash })).status, 409, "보류인데 merge 요청이 들어갔다");
  assert.equal(oidOf(h.path, "refs/heads/main"), h.s.base);
  (await decide(h));
  const g3 = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g3.verdict, "PASS", JSON.stringify(g3.explain));
});

test("reject: 대상 branch 가 글자가 아니면 기본 branch 로 바꾸지 않고 400 · CSRF 없음·다른 출처·세션 없음은 merge 403/401", async () => {
  const h = await httpWorld();
  (await decide(h));
  const g = (await h.own.get(`${h.base}/merge-gate`)).json as GateResult;
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const body = { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash };
  for (const target of [5, ["main"], { ref: "main" }, true]) {
    const r = await h.own.post(`${h.base}/merge`, { ...body, target });
    assert.equal(r.status, 400, `target=${JSON.stringify(target)}: ${r.text}`);
  }
  const s = await login(h.app, h.ws, h.owner.id);
  const json = { "content-type": "application/json" };
  assert.equal((await call(h.ws.port, `${h.base}/merge`, { method: "POST", headers: { cookie: s.cookie, ...json }, body })).status, 403, "CSRF 토큰 없는 merge");
  assert.equal((await call(h.ws.port, `${h.base}/merge`, { method: "POST", headers: { cookie: s.cookie, "x-orbit-csrf": s.csrf, origin: "http://evil.example", ...json }, body })).status, 403, "다른 출처의 merge");
  assert.equal((await call(h.ws.port, `${h.base}/merge`, { method: "POST", headers: { "x-orbit-csrf": s.csrf, ...json }, body })).status, 401, "세션 없는 merge");
  assert.equal(oidOf(h.path, "refs/heads/main"), h.s.base, "거절된 요청이 main 을 움직였다");
  // 대조군: 같은 본문을 세션·CSRF 를 갖춰 보내면 합쳐진다(위 거절이 판정 탓이 아니다)
  assert.equal((await h.own.post(`${h.base}/merge`, body)).status, 200);
});
