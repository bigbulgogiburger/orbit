// 로컬 머지 게이트(ORB-15) — 통과 병합·권한·요청 경로. 원래 gate.test.ts 의 시험 본문을 그대로 나눴다.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { mergeNow, recordHumanReview, resolveFinding } from "../../src/merge/merge.ts";
import { loadMergeObservations } from "../../src/merge/records.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, mergeWorld, oidOf, gateOf, throwsCode, web } from "./helpers.ts";

after(cleanup);

test("검사·AI 리뷰·적용된 승인이 다 있으면 PASS → 사람이 merge 하면 main 이 merge 커밋으로(부모 base·head, tree = head tree), 다시 보면 합칠 것 없음", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  assert.deepEqual([g.verdict, g.reasons, g.blockers], ["PASS", [], []], JSON.stringify(g.explain));
  assert.deepEqual([g.targetRef, g.targetOid, g.head, g.base, g.resultTree], ["refs/heads/main", w.s.base, w.s.head, w.s.base, oidOf(w.path, `${w.s.head}^{tree}`)]);
  assert.match(g.gateHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal((await gateOf(w)).gateHash, g.gateHash, "같은 상태인데 판정 해시가 달라졌다");
  const featBefore = oidOf(w.path, "HEAD");

  const r = (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }));
  assert.equal(oidOf(w.path, "refs/heads/main"), r.newOid);
  assert.deepEqual(git(w.path, ["rev-list", "--parents", "-n", "1", r.newOid]).trim().split(" ").slice(1), [w.s.base, w.s.head]);
  assert.equal(r.mergedTree, g.resultTree);
  assert.equal(git(w.path, ["log", "-1", "--format=%an <%ae>", r.newOid]).trim(), "Orbit <orbit@localhost>");
  assert.equal(oidOf(w.path, "HEAD"), featBefore, "체크아웃한 가지(feat)가 움직였다");
  assert.equal(git(w.path, ["status", "--porcelain"]).trim(), "", "작업 폴더가 더러워졌다");
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items.map((m) => [m.targetRef, m.oldOid, m.newOid, m.via]), [["refs/heads/main", w.s.base, r.newOid, "orbit-merge"]]);
  assert.ok(listAudit(w.app).some((a) => a.action === "merge.run"));

  const again = (await gateOf(w));
  assert.equal(again.verdict, "HOLD");
  assert.ok(again.blockers.some((b) => b.code === "ALREADY_MERGED"), JSON.stringify(again.blockers));
  assert.equal(again.recentMerges[0]?.newOid, r.newOid);
});

test("reject: viewer·구성원 아닌 approver·다른 프로젝트 owner 는 merge 403 이고 아무것도 바꾸지 않는다", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  setMember(w.app, w.projectId, viewer.id, "approver", "test"); // 구성원 역할이 approver 여도 전체 역할이 viewer 면 막는다
  const outsider = addPerson(w.app, { name: "남", role: "approver" }, "test");
  const otherOwner = addPerson(w.app, { name: "옆집 주인", role: "approver" }, "test");
  const other = createProject(w.app, { name: "옆집" }, "test");
  setMember(w.app, other.id, otherOwner.id, "owner", "test");
  for (const p of [viewer, outsider, otherOwner]) {
    (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: p, seenGateHash: g.gateHash, via: web })), "FORBIDDEN"));
  }
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
  assert.equal(listAudit(w.app).some((a) => a.action === "merge.run"), false);
  // 이 프로젝트의 approver 구성원은 된다
  const member = addPerson(w.app, { name: "구성원", role: "approver" }, "test");
  setMember(w.app, w.projectId, member.id, "approver", "test");
  assert.ok((await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: member, seenGateHash: g.gateHash, via: web })).newOid);
});

test("reject: 본 판정 해시가 다르거나 없으면 merge 하지 않는다(409·400)", async () => {
  const w = await mergeWorld();
  (await decide(w));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: `sha256:${"0".repeat(64)}`, via: web })), "CONFLICT", /GATE_CHANGED/));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: undefined, via: web })), "BAD_INPUT"));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("reject: 자동 머지 길 없음 - 비대화형 CLI·모르는 알림 채널·사람 없음은 거절", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: { channel: "cli", interactive: false } })), "FORBIDDEN", /NOT_INTERACTIVE/));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: { channel: "messenger" } as never })), "FORBIDDEN"));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: undefined as never, seenGateHash: g.gateHash, via: web })), "FORBIDDEN"));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("자동 머지 길 없음(소스): mergeNow·recordHumanReview·resolveFinding 을 부르는 곳은 웹 API·CLI 의 merge 모듈뿐이다", () => {
  const root = join(import.meta.dirname, "..", "..", "src");
  const IMPORTS = /from\s+["'][./]*(?:merge\/)?merge\.ts["']/;
  const CALLS = /\b(?:mergeNow|recordHumanReview|resolveFinding)\b/;
  const hits = (src: string): boolean => IMPORTS.test(src) && CALLS.test(src);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\\/g, "/"));
  const callers = files.filter((f) => f !== "merge/merge.ts" && hits(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(callers.sort(), ["cli/merge.ts", "web/api/merge.ts"]);
  // reject: 하트비트·두뇌 쪽 사본이 병합을 부르면 걸린다
  assert.equal(hits(`import { mergeNow } from "../merge/merge.ts";\nmergeNow(app, req);\n`), true);
});
