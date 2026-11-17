// ORB-290 — 머지 게이트 이유 줄이 엉뚱한 길을 가리키던 것(E-13·S34) · 카드와 게이트의 검사 상태가 엇갈리던 것(S59·S35) ·
// 문장 속 영어 코드(S33) · 게이트 칩 기호(C-15). 판정(HOLD)은 그대로 — 바뀌는 것은 보이는 글과 길뿐이다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { STALE_OTHER_ANSWER_TEXT, STALE_OWN_ANSWER_TEXT, STALE_PENDING_APPLY_TEXT } from "../../src/merge/gate.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { runCheck } from "../../src/runner/check.ts";
import { runReview } from "../../src/runner/review.ts";
import { answerGitCard, applyGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { gateChips, decisionBadge } from "../../ui/src/lib/merge-gate.ts";
import { headerPrimary } from "../../ui/src/lib/check-help.ts";
import { commit, policyText } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, gateOf, mergeWorld, type World } from "./helpers.ts";

after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

/** 앞 변경을 승인·적용한 뒤, 같은 가지에 새 커밋(새 변경)을 얹는다. check·review 면 새 변경도 검사·AI 리뷰를 받는다. */
async function secondChange(w: World, o: { check: boolean; review: boolean }): Promise<string> {
  await decide(w, "approve", true);
  const head = commit(w.path, { "second.txt": "second\n" }, "second");
  const env = { ...process.env };
  if (o.check) await runCheck({ repoDir: w.path, home: w.s.home, env, base: w.s.base, head });
  if (o.review) await runReview({ repoDir: w.path, home: w.s.home, env, base: w.s.base, head });
  return head;
}

test("ORB-290 E-13 - checked & reviewed new change, its card answered but not applied: still HOLD, first STALE line says 'apply the card' and points to the card, not '검사 실행'", async () => {
  const w = await mergeWorld();
  const head = await secondChange(w, { check: true, review: true });
  await issueGitCard(w.app, w.path, "test", { head, base: w.s.base });
  const st = await cardState(w.app, w.path, head, w.s.base);
  await answerGitCard(w.app, w.projectId, w.path, w.owner, { answer: "approve", seenViewHash: st.viewHash, cardId: st.cardId, head, base: w.s.base });
  const g = await gateOf(w, { head, base: w.s.base });
  assert.equal(g.verdict, "HOLD", "접수만 된 답으로 통과했다");
  assert.ok(g.reasons.includes("STALE"), g.reasons.join(","));
  const stale = g.explain.find((x) => x.code === "STALE");
  assert.equal(stale?.text, STALE_PENDING_APPLY_TEXT);
  assert.equal(stale?.fix, "card", "승인 쪽 STALE 인데 다음 길이 검사다");
  assert.equal(g.evidence?.check.state, "PASS");
  assert.equal(g.evidence?.decision.pending, "approve");
  assert.equal(g.evidence?.decision.effective, false);
  assert.match(decisionBadge(g.evidence!.decision).text, /접수 · 적용 전/);
  // 적용하면 그 STALE 이 사라진다(적용이 맞는 길이었다).
  await applyGitCard(w.app, w.projectId, w.path, "test", { cardId: st.cardId, version: st.latest, head, base: w.s.base });
  const g2 = await gateOf(w, { head, base: w.s.base });
  assert.equal(g2.reasons.includes("STALE"), false, JSON.stringify(g2.explain));
});

test("ORB-290 E-13 - no answer on this change yet: STALE says the stored approval belongs to another change (card path); a stale check keeps the default text and path", async () => {
  const w = await mergeWorld();
  const head = await secondChange(w, { check: true, review: true });
  const g = await gateOf(w, { head, base: w.s.base });
  assert.equal(g.verdict, "HOLD");
  const stale = g.explain.find((x) => x.code === "STALE");
  assert.equal(stale?.text, STALE_OTHER_ANSWER_TEXT);
  assert.equal(stale?.fix, "card");
  assert.equal(g.evidence?.decision.pending, null);
  // 이 변경을 검사하지 않았으면: 검사 줄은 '검사를 실행하세요'(NO_EVIDENCE) 그대로, 승인 쪽 STALE 은 카드로.
  const w2 = await mergeWorld();
  const head2 = await secondChange(w2, { check: false, review: true });
  const g2 = await gateOf(w2, { head: head2, base: w2.s.base });
  assert.ok(g2.reasons.includes("NO_EVIDENCE"));
  assert.equal(g2.explain.find((x) => x.code === "NO_EVIDENCE")?.fix, undefined);
});

test("ORB-290 S59·S35 - the card's 검사 box and the gate's 검사 chip read the same receipts (this change only)", async () => {
  const w = await mergeWorld();
  const head = await secondChange(w, { check: false, review: false });
  const st = await cardState(w.app, w.path, head, w.s.base);
  const g = await gateOf(w, { head, base: w.s.base });
  assert.equal(st.view?.checks.state, g.evidence?.check.state, "같은 tree 인데 카드와 게이트의 검사 상태가 다르다");
  assert.equal(st.view?.checks.state, "NOT_RUN");
  // 검사하면 둘 다 통과.
  await runCheck({ repoDir: w.path, home: w.s.home, env: { ...process.env }, base: w.s.base, head });
  const st2 = await cardState(w.app, w.path, head, w.s.base);
  const g2 = await gateOf(w, { head, base: w.s.base });
  assert.equal(st2.view?.checks.state, "PASS");
  assert.equal(g2.evidence?.check.state, "PASS");
});

test("ORB-290 S33·C-15 - no English code inside gate sentences, chips carry a symbol, the change header has one filled next-step button", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const g = await gateOf(w);
  for (const x of g.explain) assert.doesNotMatch(x.text, /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, `${x.code}: ${x.text}`);
  const chips = gateChips(g.evidence!);
  assert.deepEqual(chips.map((c) => c.key), ["check", "ai", "human", "card"]);
  for (const c of chips) assert.ok(c.sym !== "", `${c.key} 칩에 기호가 없다`);
  assert.equal(chips.find((c) => c.key === "check")?.sym, "✓");
  assert.match(ui("components/merge-gate.tsx"), /<span aria-hidden="true">\{c\.sym\}<\/span> \{c\.text\}/);
  assert.equal(headerPrimary("NOT_RUN", "NOT_RUN"), "check");
  assert.equal(headerPrimary("STALE", "NO_FINDINGS"), "check");
  assert.equal(headerPrimary("PASS", "NOT_RUN"), "review");
  assert.equal(headerPrimary("PASS", "STALE"), "review");
  assert.equal(headerPrimary("PASS", "NO_FINDINGS"), null);
  const repo = ui("pages/repo.tsx");
  // 합칠 것이 없는 변경(빈 변경·이미 합침)이면 머리 단추를 두지 않는다(ORB-318 S109) — 그 밖에는 그대로 채운 단추 하나
  assert.match(repo, /\{!nothingHere && checkButton\(false, main === "check"\)\}/);
  assert.match(repo, /\{!nothingHere && reviewButton\(false, main === "review"\)\}/);
  assert.match(repo, /variant=\{primary \? "default" : "outline"\}/);
  // 다른 변경 카드 줄의 답이 잘리지 않게(S38).
  assert.doesNotMatch(repo, /className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title=\{o\.answer/);
  // 이유 줄의 길은 서버가 고른 것이 먼저.
  assert.match(ui("components/merge-gate.tsx"), /const f = fix \?\? fixOf\(code\);/);
});

test("ORB-290 Codex r1 - the change's own approval lost to a renewed card: not '다른 변경의 답'; an answered-but-stale approval is not told to '적용'", async () => {
  // ① 같은 변경 카드를 새 버전으로 받으면 적용된 승인은 효력을 잃는다 — 다른 변경의 답이라고 하지 않는다.
  const w = await mergeWorld();
  await decide(w, "approve", true);
  assert.equal((await gateOf(w)).verdict, "PASS");
  await issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base, renew: true });
  const g = await gateOf(w);
  assert.equal(g.verdict, "HOLD");
  const own = g.explain.find((x) => x.code === "STALE");
  assert.equal(own?.text, STALE_OWN_ANSWER_TEXT);
  assert.equal(own?.fix, "card");
  // ② 새 버전에 승인을 접수한 뒤 정책이 바뀌면(적용하면 STALE_POLICY 로 거부) '적용 전'이라 하지 않는다.
  const st = await cardState(w.app, w.path, w.s.head, w.s.base);
  await answerGitCard(w.app, w.projectId, w.path, w.owner, { answer: "approve", seenViewHash: st.viewHash, cardId: st.cardId, head: w.s.head, base: w.s.base });
  pinPolicy(w.s.home, w.project.repos[0]?.rootCommit as string, policyText({ minRun: 2 }));
  await runCheck({ repoDir: w.path, home: w.s.home, env: { ...process.env }, base: w.s.base, head: w.s.head });
  const g2 = await gateOf(w);
  assert.equal(g2.verdict, "HOLD");
  assert.equal(g2.evidence?.decision.pending, null, "낡은 접수 답을 '적용 전'으로 보였다");
  assert.equal(g2.explain.find((x) => x.code === "STALE")?.text, STALE_OWN_ANSWER_TEXT, "적용해도 거부될 답에 「적용」을 안내했다");
});
