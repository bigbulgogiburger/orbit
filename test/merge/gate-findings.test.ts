// 로컬 머지 게이트(ORB-15) — 필수 지적·손상 기록·대상 이름. 원래 gate.test.ts 의 시험 본문을 그대로 나눴다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { mergeGate } from "../../src/merge/gate.ts";
import { resolveFinding } from "../../src/merge/merge.ts";
import { loadResolutions, saveResolution } from "../../src/merge/records.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { commonDir } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, mergeWorld, gateOf, throwsCode, web } from "./helpers.ts";

after(cleanup);

test("열린 필수 AI 지적은 HOLD - 사람이 '수용'으로 처리하면 풀린다, 두 번 처리·신원 미확인 처리 기록은 안 된다", async () => {
  const w = await mergeWorld({ check: "pass", review: "required-only" });
  (await decide(w));
  const g = (await gateOf(w));
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("REQUIRED_FINDING_OPEN"), g.reasons.join(","));
  const f = g.evidence?.openFindings[0];
  assert.ok(f !== undefined, "열린 필수 지적 목록이 비었다");
  const store = storeFor(commonDir(w.path));
  // 신원 미확인 처리 기록(파일로 직접 넣음)은 게이트가 쓰지 않는다
  assert.equal(saveResolution(store, { schemaVersion: 0, reviewId: f.reviewId, findingId: f.findingId, resolution: { kind: "accepted", reason: "몰래" }, by: { name: "누군가", identityVerified: false }, at: new Date().toISOString() }), true);
  assert.ok((await gateOf(w)).reasons.includes("REQUIRED_FINDING_OPEN"), "신원 미확인 처리로 지적이 풀렸다");
  (await throwsCode(async () => (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "알고 받아들임" })), "CONFLICT"));
  assert.equal(loadResolutions(store).items.length, 1);
});

test("지적 처리: 권한 있는 사람이 '수용'하면 REQUIRED_FINDING_OPEN 이 빠지고 PASS, 권한 없는 사람·없는 지적은 거절", async () => {
  const w = await mergeWorld({ check: "pass", review: "required-only" });
  (await decide(w));
  const f = (await gateOf(w)).evidence?.openFindings[0];
  assert.ok(f !== undefined);
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  (await throwsCode(async () => (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: viewer, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "x" })), "FORBIDDEN"));
  (await throwsCode(async () => (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: "f99", kind: "accepted", reason: "x" })), "NOT_FOUND"));
  (await throwsCode(async () => (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "ignore", reason: "x" })), "BAD_INPUT"));
  const r = (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "알고 받아들임" }));
  assert.equal(r.kind, "accepted");
  const g = (await gateOf(w));
  assert.deepEqual([g.verdict, g.reasons], ["PASS", []], JSON.stringify(g.explain));
  (await throwsCode(async () => (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "fixed", reason: "다시" })), "CONFLICT"));
});

test("reject: 실패한 검사·읽지 못한 기록 파일은 HOLD", async () => {
  const failed = await mergeWorld({ check: "fail", review: "clean" });
  (await decide(failed));
  const g = (await gateOf(failed));
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("NO_EVIDENCE"), g.reasons.join(","));

  const w = await mergeWorld();
  (await decide(w));
  assert.equal((await gateOf(w)).verdict, "PASS", "대조군");
  writeFileSync(join(storeFor(commonDir(w.path)).receipts, `${"0".repeat(40)}-broken.json`), "{ 깨짐");
  const g2 = (await gateOf(w));
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.blockers.some((b) => b.code === "CORRUPT"), JSON.stringify(g2.blockers));
});

test("reject: 안전하지 않은 대상 branch 이름은 400, 없는 branch 는 NO_TARGET(HOLD)", async () => {
  const w = await mergeWorld();
  for (const t of ["-x", "../evil", "refs/heads/a..b", "main.lock", "a//b", ".hidden", "a b"]) (await throwsCode(async () => (await gateOf(w, { targetRef: t })), "BAD_INPUT"));
  const g = (await gateOf(w, { targetRef: "release" }));
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.blockers.map((b) => b.code), ["NO_TARGET"]);
  assert.deepEqual([...g.branches].sort(), ["refs/heads/feat", "refs/heads/main"], "없는 대상이어도 고를 branch 목록은 보여야 한다");
  // 다른 프로젝트의 이름으로 이 저장소를 부르면 거절
  const other = createProject(w.app, { name: "옆집" }, "test");
  (await throwsCode(async () => (await mergeGate(w.app, { projectId: other.id, path: w.path })), "NOT_FOUND"));
});
