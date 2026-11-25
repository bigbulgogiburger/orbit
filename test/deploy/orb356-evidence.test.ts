import assert from "node:assert/strict";
import test, { after } from "node:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { readDeployEvidence } from "../../src/runner/deploy-evidence.ts";
import { storeFor, saveReceipt, saveReview } from "../../src/runner/store.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { checkReceipt, aiReview, cardIssued, answerReceived } from "../contract/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { world } from "./helpers.ts";
import { checkLines } from "../../ui/src/lib/deploy-guide.ts";
import { jobChecks } from "../../src/deploy/jenkins.ts";
import { XML } from "./helpers.ts";
import { getProject } from "../../src/org/projects.ts";
import { requestCard } from "../../src/deploy/operations.ts";
after(cleanup);

test("ORB-356 same repository/tree evidence is auto attached as data; foreign/tree mismatch and received-only answers excluded", async () => {
  const w = await world();
  try {
    const store = storeFor(commonDir(w.repo.dir));
    const repo = { rootCommit: w.root, localName: getProject(w.app, w.project.id).repos[0]!.name, hostUrl: null };
    const tree = git(w.repo.dir, ["rev-parse", "HEAD^{tree}"]).trim();
    const check = checkReceipt(); check.subject = { repo, commit: w.repo.head, tree }; saveReceipt(store, check);
    const failed = structuredClone(check); failed.id = "chk-failed"; failed.result = "failed"; saveReceipt(store, failed);
    const other = structuredClone(check); other.id = "chk-other"; other.subject.tree = "1".repeat(40); saveReceipt(store, other);
    const foreign = structuredClone(check); foreign.id = "chk-foreign"; foreign.subject.repo.localName = "foreign"; saveReceipt(store, foreign);
    const ai = aiReview(); ai.subject.repo = repo; ai.subject.tree = tree; ai.subject.headCommit = w.repo.head; saveReview(store, ai);
    const issued = cardIssued();
    if (issued.type !== "card-issued") throw new Error("fixture issued event required");
    issued.target.repo = repo; issued.target.tree = tree; issued.target.headCommit = w.repo.head;
    const answer = answerReceived(); answer.target = issued.target;
    const applied = { schemaVersion: 0, type: "answer-applied", cardId: issued.cardId, cardVersion: issued.cardVersion, target: issued.target, at: new Date().toISOString() };
    const dir = join(store.decisions, issued.cardId); mkdirSync(dir, { recursive: true });
    const write = (kind: string, value: unknown) => writeFileSync(join(dir, "v1." + kind + ".json"), JSON.stringify(value));
    write("issued", issued); write("answer", answer);
    const before = await readDeployEvidence(store, repo, tree);
    assert.match(before, /검사.*2건.*통과 1.*실패 1/); assert.match(before, /AI 리뷰.*1건/); assert.match(before, /적용된 머지 결정.*없음/);
    write("applied", applied);
    assert.match(await readDeployEvidence(store, repo, tree), /적용된 머지 결정.*1건/);
    const card = await w.card();
    assert.match(card.body, /검사.*2건/); assert.match(card.body, /AI 리뷰.*1건/); assert.match(card.body, /적용된 머지 결정.*1건/);
    assert.match(card.body, /승인 효력.*없|배포 승인.*아니/);
    assert.doesNotMatch(card.body, /미제공/);
    assert.equal(card.status, "open"); assert.equal(w.state.posts, 0);
    write("applied", { ...applied, target: { ...issued.target, tree: "2".repeat(40) } });
    assert.match(await readDeployEvidence(store, repo, tree), /적용된 머지 결정.*없음/);
  } finally { await w.close(); }
});

test("ORB-356 missing or corrupt evidence stays visibly unverified and user evidence is retained", async () => {
  const w = await world();
  try {
    const a = await w.card(); assert.match(a.body, /검사.*없음/); assert.match(a.body, /AI 리뷰.*없음/);
    const store = storeFor(commonDir(w.repo.dir)); mkdirSync(store.receipts, { recursive: true });
    writeFileSync(join(store.receipts, "invalid.json"), "invalid");
    const b = await requestCard(w.app, w.target.id, { root: w.root, branch: w.branch, reason: "test", evidence: "사람이 적은 근거", expectedCommit: w.head() }, w.owner.id, w.transport);
    assert.match(b.body, /읽지 못한 기록/); assert.match(b.body, /추가 자료: 사람이 적은 근거/);
    const legacy = await requestCard(w.app, w.target.id, { root: w.root, branch: w.branch, reason: "test", evidence: "검사·리뷰·머지 증거 미제공", expectedCommit: w.head() }, w.owner.id, w.transport);
    assert.doesNotMatch(legacy.body, /미제공/);
  } finally { await w.close(); }
});

test("ORB-356 target verification shows repository read access unknown, never a pass", () => {
  const checks = jobChecks(XML, { artifact: null });
  const check = checks.find(c => c.id === "repository-access");
  assert.deepEqual(check, { id: "repository-access", required: false, status: "unknown" });
  const line = checkLines(checks).find(c => c.id === "repository-access")!;
  assert.match(line.state, /확인 불가/); assert.equal(line.tone, "warn"); assert.match(line.fix!, /공개 키|자격/);
});
