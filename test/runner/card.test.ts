// 결정 카드 화면(card.ts) - 실제 임시 git 저장소에서 검사 영수증·AI 리뷰로 카드를 만들어 본다.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type Assessment, type CardView, assessCard, renderCard, viewHash } from "../../src/runner/card.ts";
import { readContext } from "../../src/runner/context.ts";
import { git } from "../../src/runner/git.ts";
import { saveResolution } from "../../src/runner/resolutions.ts";
import { runReview } from "../../src/runner/review.ts";
import { loadReviews } from "../../src/runner/store.ts";
import { cleanupAll, cardScenario, commit, tmp, writeAgents } from "./helpers.ts";

after(cleanupAll);

type Scn = Awaited<ReturnType<typeof cardScenario>>;

async function assess(s: Scn, agent?: string): Promise<Extract<Assessment, { ok: true }>> {
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("unreachable");
  const a = (await assessCard(read.ctx, s.home, agent));
  assert.equal(a.ok, true, a.ok ? "" : `${a.code}: ${a.message}`);
  if (!a.ok) throw new Error("unreachable");
  return a;
}

const fresh = { fresh: true } as const;
const progress = (state: Parameters<typeof renderCard>[1]["state"] = "OPEN") => ({ version: 1, state, fresh, answer: null, applied: null, expiredReason: null });

test("정상 카드: 검사 통과 + AI 지적 없음 - 빈틈 없음이면 approve 가능, 단 AI 지적 없음이 근거가 아니라고 적는다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const { view, cardId } = (await assess(s));
  assert.match(cardId, /^card-[0-9a-f]{12}$/);
  assert.equal(view.cardId, cardId);
  assert.equal(view.checks.state, "PASS");
  assert.equal(view.checks.label, "[통과]");
  assert.equal(view.checks.counts, "테스트 3개 중 통과 3 · 실패 0 · 건너뜀 0");
  assert.equal(view.ai.state, "NO_FINDINGS");
  assert.equal(view.ai.label, "[지적 없음 · 승인 아님]");
  assert.deepEqual(view.gaps, []);
  assert.equal(view.recommend.answer, "approve");
  assert.match(view.recommend.reason, /AI 지적 없음은 승인 근거가 아니니/);
  assert.ok(view.checkedScope.length > 0, "통과한 검사의 범위가 확인한 것으로 나와야 한다");
  assert.deepEqual(view.options.map((o) => o.answer), ["approve", "reject", "hold"]);
  assert.equal(view.base, s.base);
  assert.equal(view.head, s.head);
  assert.equal(view.tree, git(s.dir, ["rev-parse", `${s.head}^{tree}`]).trim());
  const text = renderCard(view, progress());
  assert.match(text, /\[지적 없음 · 승인 아님\] - 지적 없음은 승인이나 통과가 아닙니다/);
  assert.match(text, /빈틈: 없음/);
});

test("고정 순서: 해야 할 행동 → 대상·최신성 → 실패·미실행 → AI 지적 → 확인 범위·빈틈 → 결정 효력 → 진행 상황, 접수와 적용은 따로 보인다", async () => {
  const s = await cardScenario({ check: "pass", review: "findings" });
  const text = renderCard((await assess(s)).view, progress());
  const marks = ["1) 해야 할 행동", "2) 대상·최신성", "3) 실패·미실행", "4) AI 지적", "5) 확인 범위·빈틈", "6) 결정 효력", "진행 상황\n   접수와 적용은 따로 기록해요", "접수: 아직 없음", "적용: 아직 안 됨"];
  const at = marks.map((m) => text.indexOf(m));
  assert.ok(at.every((i) => i >= 0), `빠진 칸: ${marks.filter((_, i) => (at[i] as number) < 0).join(", ")}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "칸 순서가 다르다");
  assert.match(text.split("\n")[0] ?? "", /^━━ 결정 카드 card-[0-9a-f]{12} · 버전 1 · \[열림\] ━━$/);
});

test("글자로 말한다: 상태·최신성·신원이 색 없이 글자·괄호로 나오고, 효력 문장은 머지를 허용한다고 말하지 않으며 호스트 말이 없다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const a = (await assess(s));
  const stale = renderCard(a.view, { ...progress("EXPIRED"), fresh: { fresh: false, reason: "STALE_TREE" }, expiredReason: "STALE_TREE" });
  assert.match(stale, /\[만료\]/);
  assert.match(stale, /\[오래됨: STALE_TREE\]/);
  assert.match(stale, /만료: STALE_TREE - 새 버전을 발급받아 다시 정하세요/);
  const answered = renderCard(a.view, {
    ...progress("ANSWERED"),
    answer: { schemaVersion: 0, type: "answer-received", cardId: a.cardId, cardVersion: 1, target: a.target, answer: "approve", by: { name: "dhpyun", identityVerified: false }, channel: "cli", at: "2026-10-01T10:00:00.000Z", adapter: null },
  });
  assert.match(answered, /\[접수됨·적용 전\]/);
  assert.match(answered, /접수: approve · dhpyun\(신원 확인 안 됨\) · cli/);
  assert.match(answered, /적용: 아직 안 됨/);
  const approve = a.view.options.find((o) => o.answer === "approve");
  assert.match(approve?.effect ?? "", /머지를 허용하는 것이 아닙니다/);
  const all = `${renderCard(a.view, progress())}\n${JSON.stringify(a.view)}`;
  assert.equal(/GitHub|깃허브|PR |풀 리퀘|MR |(?<!orbit )check run|reaction|리액션|코멘트 카드|통과했으니 머지|머지 허용/.test(all), false, "카드에 호스트 말·머지 허용 말이 있다");
});

test("추천: 검사가 실패하면 reject, 필수 지적이 열려 있으면 reject, 빈틈이 있으면 hold", async () => {
  const failed = (await assess(await cardScenario({ check: "fail", review: "clean" })));
  assert.equal(failed.view.checks.state, "FAILED");
  assert.equal(failed.view.recommend.answer, "reject");
  assert.match(failed.view.recommend.reason, /검사가 실패했다/);
  assert.match(renderCard(failed.view, progress()), /검사 \[실패\]/);

  const required = (await assess(await cardScenario({ check: "pass", review: "required-only" })));
  assert.equal(required.view.ai.state, "FINDINGS");
  assert.equal(required.view.ai.requiredOpen, 1);
  assert.equal(required.view.recommend.answer, "reject");
  assert.match(required.view.recommend.reason, /열린 필수 지적이 1건/);
  assert.match(renderCard(required.view, progress()), /- f1 \[필수\] 막아야 하는 문제/);

  const gappy = (await assess(await cardScenario({ check: "none", review: "none" })));
  assert.equal(gappy.view.checks.state, "NOT_RUN");
  assert.equal(gappy.view.recommend.answer, "hold");
  assert.equal(gappy.view.gaps.length, 2);
  assert.match(gappy.view.gaps.join("\n"), /검사 영수증이 없다/);
  assert.match(gappy.view.gaps.join("\n"), /AI 리뷰가 없다/);
  assert.match(renderCard(gappy.view, progress()), /빈틈:\n {3}- 검사 영수증이 없다/);
});

test("정책이 없으면 카드를 만들지 않는다(검사와 같은 fail-closed)", async () => {
  const s = await cardScenario({ policy: false });
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  if (!read.ok) return;
  const a = (await assessCard(read.ctx, s.home));
  assert.equal(a.ok, false);
  assert.equal(a.ok ? "" : a.code, "NO_POLICY");
});

test("화면 해시: 같은 증거면 같고, amend 로 커밋만 바뀌어도 같고, 증거(tree·검사·AI)가 바뀌면 달라진다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const a1 = (await assess(s));
  const a2 = (await assess(s));
  assert.equal(a1.hash, a2.hash);
  assert.equal(a1.hash, viewHash(a1.view));
  assert.match(a1.hash, /^sha256:[0-9a-f]{64}$/);

  // amend: 같은 tree, 다른 커밋.
  git(s.dir, ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "-m", "feature (amended)"]);
  const amendedHead = git(s.dir, ["rev-parse", "HEAD"]).trim();
  assert.notEqual(amendedHead, s.head);
  const a3 = (await assess({ ...s, head: amendedHead }));
  assert.notEqual(a3.view.head, a1.view.head);
  assert.equal(a3.view.tree, a1.view.tree);
  assert.equal(a3.hash, a1.hash, "amend 가 카드 해시를 바꿨다");

  // 새 커밋: tree 가 바뀌어 해시가 달라진다. 검사는 머지 게이트와 같은 출처(이 변경의 영수증)만 보므로 새 tree 는 '미실행'(ORB-290 S35 - 게이트와 엇갈리지 않게),
  // AI 리뷰도 이 변경의 것만 - 앞 변경 리뷰를 '오래됨'으로 빌려 보이지 않고 게이트처럼 '미실행'(ORB-301).
  const newHead = commit(s.dir, { "more.txt": "more\n" }, "more");
  const a4 = (await assess({ ...s, head: newHead }));
  assert.notEqual(a4.hash, a1.hash);
  assert.equal(a4.view.checks.state, "NOT_RUN");
  assert.equal(a4.view.checks.receiptId, null, "다른 변경(옛 tree)의 영수증을 이 변경의 검사로 보였다");
  assert.equal(a4.view.ai.state, "NOT_RUN");
  assert.equal(a4.view.ai.reviewId, null, "다른 변경(옛 tree)의 리뷰를 이 변경의 리뷰로 보였다");
  assert.equal(a4.view.recommend.answer, "hold");
});

test("AI 가 쓴 지적 글의 제어 문자·이스케이프 시퀀스는 카드에 그대로 싣지 않는다", async () => {
  const s = await cardScenario({ check: "pass", review: "ansi" });
  const a = (await assess(s));
  const text = a.view.ai.findings[0]?.text ?? "";
  assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(text), false, JSON.stringify(text));
  assert.equal(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(renderCard(a.view, progress())), false, "화면 글에 제어 문자가 있다");
});

test("호스트 중립: 카드·상태기계 코드(card.ts·decisions.ts)에 호스트 단어를 쓰지 않는다", () => {
  // 'orbit check run' 은 우리 명령 이름이라 호스트 말이 아니다.
  const host = /GitHub|GitLab|\bPR\b|\bMR\b|pull request|merge request|(?<!orbit )check run|reaction|webhook/i;
  for (const f of ["src/runner/card.ts", "src/runner/decisions.ts", "src/cli/card.ts"]) {
    // 주석도 지우지 않고 파일 전문을 본다 - 주석에 호스트 단어가 있어도 규칙 위반이다.
    const text = readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
    assert.equal(host.test(text), false, `${f} 에 호스트 단어가 있다: ${host.exec(text)?.[0]}`);
  }
});

test("AI 가 쓴 지적 글의 C1 제어 문자(0x80–0x9f, 8비트 CSI·NEL)도 카드에 그대로 싣지 않는다", async () => {
  const s = await cardScenario({ check: "pass", review: "ansi-c1" });
  const a = (await assess(s));
  const text = a.view.ai.findings[0]?.text ?? "";
  assert.equal(/[\u0080-\u009f]/.test(text), false, JSON.stringify(text));
  assert.match(text, /hi.*31mevil.*next/);
  assert.equal(/[\u0080-\u009f]/.test(renderCard(a.view, progress())), false, "화면 글에 C1 제어 문자가 있다");
});

test("앞선 열린 필수 지적을 나중의 깨끗한 리뷰가 가리지 못한다 - 카드도 머지 게이트처럼 맞는 리뷰 전부를 센다", async () => {
  const s = await cardScenario({ check: "pass", review: "none" });
  const answers = join(tmp("orbit-ans-"), "answers.json");
  writeFileSync(answers, JSON.stringify([{ required: true, text: "막아야 하는 문제" }]));
  writeAgents(s.home, "file", { arg: answers });
  const env = { ...process.env };
  const first = await runReview({ repoDir: s.dir, home: s.home, env, base: s.base, head: s.head });
  assert.ok(first.kind === "review" && first.review.status === "succeeded" && first.review.findings.length === 1);
  writeFileSync(answers, JSON.stringify([]));
  const second = await runReview({ repoDir: s.dir, home: s.home, env, base: s.base, head: s.head });
  assert.ok(second.kind === "review" && second.review.status === "succeeded" && second.review.findings.length === 0, "나중 리뷰는 깨끗하다");
  const a = (await assess(s));
  assert.equal(a.view.ai.state, "FINDINGS");
  assert.equal(a.view.ai.requiredOpen, 1);
  assert.equal(a.view.recommend.answer, "reject");
  assert.match(a.view.recommend.reason, /열린 필수 지적이 1건/);
  assert.match(renderCard(a.view, progress()), /\[필수\] 막아야 하는 문제/);
});

test("reject: 사람이 처리한 필수 지적(고쳤음·수용)을 머지 게이트처럼 겹쳐 본다 - 처리했는데 카드가 '열린 필수 지적 · 거절 추천'으로 남지 않는다. 신원 확인 안 된 처리·읽지 못한 처리 기록은 처리로 치지 않는다", async () => {
  const resolve = async (s: Scn, identityVerified: boolean) => {
    const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
    assert.ok(read.ok);
    if (!read.ok) throw new Error("unreachable");
    const rv = loadReviews(read.ctx.store).reviews[0];
    const f = rv?.findings.find((x) => x.required);
    assert.ok(rv !== undefined && f !== undefined);
    assert.equal(saveResolution(read.ctx.store, { schemaVersion: 0, reviewId: rv.id, findingId: f.id, resolution: { kind: "accepted", reason: "의도한 동작" }, by: { name: "사람", identityVerified }, at: new Date().toISOString() }), true);
    return read.ctx.store;
  };
  const s = await cardScenario({ check: "pass", review: "required-only" });
  const before = (await assess(s));
  assert.equal(before.view.ai.requiredOpen, 1);
  (await resolve(s, true));
  const after = (await assess(s));
  assert.equal(after.view.ai.requiredOpen, 0, "처리한 필수 지적을 열림으로 셌다");
  assert.notEqual(after.view.recommend.answer, "reject", "처리했는데 거절을 추천했다");
  assert.doesNotMatch(after.view.recommend.reason, /열린 필수 지적/);
  assert.match(renderCard(after.view, progress()), /- f1 \[필수\] 막아야 하는 문제 \(사람이 '수용'으로 처리\)/);
  assert.notEqual(viewHash(after.view), viewHash(before.view), "처리 전후 카드 화면이 같다 - 옛 카드에 답이 들어간다");

  const u = await cardScenario({ check: "pass", review: "required-only" });
  (await resolve(u, false));
  const unverified = (await assess(u));
  assert.equal(unverified.view.ai.requiredOpen, 1, "신원 확인 안 된 처리를 처리로 쳤다");
  assert.equal(unverified.view.recommend.answer, "reject");

  const bad = await cardScenario({ check: "pass", review: "required-only" });
  const store = (await resolve(bad, true));
  writeFileSync(join(store.dir, "resolutions", "x.y.json"), "{ 망가짐");
  const broken = (await assess(bad));
  assert.match(broken.view.gaps.join("\n"), /읽지 못한 기록 1건: resolutions\/x\.y\.json/);
  assert.notEqual(broken.view.recommend.answer, "approve", "읽지 못한 처리 기록이 있는데 승인을 추천했다");
});

// ORB-432: renderCard 의 줄 이음은 터미널 글이라 - 로 쓴다. 확인값(viewHash)은 view 객체만 보니 그대로다.
// 아래 해시는 줄 이음을 바꾸기 전에 잰 값이다 - 터미널 글을 바꿔도 같은 카드의 확인값이 바뀌지 않는다.
const FIXED_VIEW: CardView = {
  schemaVersion: 0, cardId: "card-000000000432", changeId: "chg-432", question: "이 변경을 merge 할지 정해 주세요", repo: "repo-432",
  base: "b".repeat(40), head: "c".repeat(40), tree: "d".repeat(40), patchId: "e".repeat(40),
  policy: { source: "base", fingerprint: `sha256:${"f".repeat(64)}` },
  checks: { state: "FAILED", label: "[실패]", receiptId: "rcpt-432", reasons: ["test"], staleReason: "STALE_TREE", counts: null },
  ai: { state: "NO_FINDINGS", label: "[지적 없음 · 승인 아님]", reviewId: "rv-432", total: 0, requiredOpen: 0, staleReason: "STALE_POLICY", reason: "리뷰 이유", findings: [] },
  checkedScope: [], gaps: [], options: [{ answer: "hold", label: "보류", effect: "보류로만 기록합니다." }], recommend: { answer: "hold", reason: "추천 이유" },
};

test("ORB-432 renderCard 줄 이음은 - 이고, 같은 카드의 viewHash 는 줄 이음을 바꾸기 전과 같다", () => {
  assert.equal(viewHash(FIXED_VIEW), "sha256:666c048db60d9e870f722246fc75b06fbfbc33117ed6028843a735fefc24c722");
  const text = renderCard(FIXED_VIEW, { ...progress("EXPIRED"), expiredReason: "STALE_TREE" });
  assert.match(text, /추천\(규칙 기반\): hold - 추천 이유/);
  assert.match(text, /검사 \[실패\] - test - 오래된 이유 STALE_TREE/);
  assert.match(text, /\[지적 없음 · 승인 아님\] - 지적 없음은 승인이나 통과가 아닙니다 - 리뷰 이유 - 오래된 이유 STALE_POLICY/);
  assert.match(text, /hold - 보류로만 기록합니다\./);
  assert.match(text, /만료: STALE_TREE - 새 버전을 발급받아 다시 정하세요/);
  assert.doesNotMatch(text, /—/, "터미널 카드 글에 긴 줄표가 남았다");
});

export type { CardView };
