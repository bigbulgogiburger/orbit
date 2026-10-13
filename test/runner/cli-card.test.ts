// orbit card (ORB-6) CLI 시험 — 종료 코드·비대화형 거절·--unverified·JSON·다른 프로세스 동시 답.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT, main } from "../../src/cli/main.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { cardScenario, cleanupAll, commit } from "./helpers.ts";

after(cleanupAll);

type Run = { code: number; out: string; err: string };
type Scn = Awaited<ReturnType<typeof cardScenario>>;

/** interactive 를 주면 사람이 터미널에서 친 것처럼 돌린다. */
async function orbit(args: string[], s: Scn, interactive = false): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (x) => out.push(x), err: (x) => err.push(x), cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home }, interactive });
  return { code, out: out.join(""), err: err.join("") };
}

const range = (s: Scn): string[] => ["--base", s.base, "--head", s.head];
const cardDir = (s: Scn): string => join(commonDir(s.dir), "orbit", "decisions");
const answerFiles = (s: Scn): string[] =>
  existsSync(cardDir(s))
    ? readdirSync(cardDir(s)).flatMap((c) => readdirSync(join(cardDir(s), c)).filter((f) => f.includes(".answer.")))
    : [];

async function issued(o: Parameters<typeof cardScenario>[0] = { check: "pass", review: "clean" }): Promise<{ s: Scn; cardId: string }> {
  const s = await cardScenario(o);
  const r = await orbit(["card", "issue", ...range(s), "--json"], s);
  assert.equal(r.code, EXIT.ok, r.err);
  return { s, cardId: (JSON.parse(r.out) as { cardId: string }).cardId };
}

test("card issue: 카드를 발급하고 같은 화면에는 같은 버전을 돌려주며 고정 순서의 카드를 보여 준다, --renew 는 새 버전", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const first = await orbit(["card", "issue", ...range(s)], s);
  assert.equal(first.code, EXIT.ok, first.err);
  assert.match(first.out, /카드를 발급했다: card-[0-9a-f]{12} v1/);
  assert.match(first.out, /1\) 해야 할 행동[\s\S]*2\) 대상·최신성[\s\S]*3\) 실패·미실행[\s\S]*4\) AI 지적[\s\S]*5\) 확인 범위·빈틈[\s\S]*6\) 결정 효력/);
  const again = await orbit(["card", "issue", ...range(s), "--json"], s);
  const j = JSON.parse(again.out) as { outcome: string; version: number; recommend: { answer: string } };
  assert.deepEqual([j.outcome, j.version, j.recommend.answer], ["same", 1, "approve"]);
  const renew = await orbit(["card", "issue", ...range(s), "--renew", "--json"], s);
  assert.deepEqual([(JSON.parse(renew.out) as { outcome: string }).outcome, (JSON.parse(renew.out) as { version: number }).version], ["issued", 2]);
});

test("card issue: 정책이 없거나 승인 안 된 저장소면 2(시작 못 함)이고 아무것도 만들지 않는다", async () => {
  const noPolicy = await cardScenario({ policy: false });
  const r = await orbit(["card", "issue", ...range(noPolicy)], noPolicy);
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /NO_POLICY/);
  assert.equal(existsSync(cardDir(noPolicy)), false);
  const s = await cardScenario({ check: "pass" });
  const stranger = await orbit(["card", "issue", ...range(s)], { ...s, home: `${s.home}-other` });
  assert.equal(stranger.code, EXIT.refused);
  assert.match(stranger.err, /NOT_APPROVED/);
});

test("card show: 발급 전엔 미리보기, 발급 후엔 상태 글자와 접수·적용 줄, 증거가 바뀌면 새 버전을 안내한다", async () => {
  const s = await cardScenario({ check: "pass", review: "none" });
  const preview = await orbit(["card", "show", ...range(s)], s);
  assert.equal(preview.code, EXIT.ok);
  assert.match(preview.out, /카드가 아직 발급되지 않았다/);
  await orbit(["card", "issue", ...range(s)], s);
  const shown = await orbit(["card", "show", ...range(s)], s);
  assert.match(shown.out, /\[열림\]/);
  assert.match(shown.out, /접수: 아직 없음/);
  assert.match(shown.out, /적용: 아직 안 됨/);
  // 증거가 바뀐다: AI 리뷰를 새로 받는다(에이전트 설정은 clean 으로 이미 있다).
  const review = await orbit(["review", "run", ...range(s)], s);
  assert.equal(review.code, EXIT.ok, review.err);
  const changed = await orbit(["card", "show", ...range(s), "--json"], s);
  const j = JSON.parse(changed.out) as { viewChangedSinceIssue: boolean; state: string };
  assert.equal(j.viewChangedSinceIssue, true);
  const text = await orbit(["card", "show", ...range(s)], s);
  assert.match(text.out, /발급 때 화면과 지금 증거가 다릅니다[\s\S]*orbit card issue/);
});

test("card answer 비대화형: 사람이 터미널에서 친 게 아니면 접수하지 않고(2) 답 파일이 생기지 않는다 — 에이전트가 자기 작업을 승인하지 못한다", async () => {
  const { s } = await issued();
  const r = await orbit(["card", "answer", "approve", ...range(s), "--by", "agent"], s, false);
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /NOT_INTERACTIVE/);
  assert.deepEqual(answerFiles(s), []);
  // 대조: 같은 명령을 터미널에서 직접 치면 접수된다.
  const human = await orbit(["card", "answer", "approve", ...range(s), "--by", "dhpyun"], s, true);
  assert.equal(human.code, EXIT.ok, human.err);
  assert.equal(answerFiles(s).length, 1);
});

test("card answer: 사람이 직접 치면 신원 확인됨으로 접수하고 접수일 뿐이라고 알리며, 같은 화면을 먼저 보여 준다", async () => {
  const { s } = await issued();
  const r = await orbit(["card", "answer", "approve", ...range(s), "--by", "dhpyun"], s, true);
  assert.equal(r.code, EXIT.ok, r.err);
  assert.match(r.out, /결정 카드 card-[0-9a-f]{12} · 버전 1/);
  assert.match(r.out, /접수했다: approve \(dhpyun, 신원 확인됨\)/);
  assert.match(r.out, /접수일 뿐입니다[\s\S]*orbit card apply/);
  const shown = await orbit(["card", "show", ...range(s)], s);
  assert.match(shown.out, /\[접수됨·적용 전\]/);
  assert.match(shown.out, /접수: approve · dhpyun\(신원 확인됨\)/);
  assert.match(shown.out, /적용: 아직 안 됨/);
});

test("card answer --unverified: 접수는 하되 신원 확인 안 됨으로 기록하고 머지 게이트가 보류한다고 알린다", async () => {
  const { s } = await issued();
  const r = await orbit(["card", "answer", "approve", ...range(s), "--by", "tool", "--unverified", "--json"], s, false);
  assert.equal(r.code, EXIT.ok, r.err);
  const j = JSON.parse(r.out) as { outcome: string; by: { name: string; identityVerified: boolean } };
  assert.deepEqual([j.outcome, j.by.name, j.by.identityVerified], ["received", "tool", false]);
  // 터미널에서도 --unverified 를 주면 신원 미확인으로 남는다.
  const { s: s2 } = await issued();
  const r2 = await orbit(["card", "answer", "hold", ...range(s2), "--by", "someone", "--unverified", "--json"], s2, true);
  assert.equal((JSON.parse(r2.out) as { by: { identityVerified: boolean } }).by.identityVerified, false);
  const text = await orbit(["card", "answer", "reject", ...range(s), "--by", "tool", "--unverified"], s, false);
  assert.equal(text.code, EXIT.notPass, "두 번째 답은 이미 처리됨(1)");
});

test("card answer: 중복·옛 버전·바뀐 화면·변경된 head 는 1(규칙상 못 함)이고 이유가 나온다", async () => {
  const { s } = await issued({ check: "pass", review: "none" });
  const first = await orbit(["card", "answer", "approve", ...range(s), "--by", "a"], s, true);
  assert.equal(first.code, EXIT.ok, first.err);
  const dup = await orbit(["card", "answer", "reject", ...range(s), "--by", "a"], s, true);
  assert.equal(dup.code, EXIT.notPass);
  assert.match(dup.out, /ALREADY_ANSWERED/);

  // 증거가 바뀐 뒤 옛 버전에 답: 화면이 달라졌다.
  const { s: s2 } = await issued({ check: "pass", review: "none" });
  await orbit(["review", "run", ...range(s2)], s2);
  const changed = await orbit(["card", "answer", "approve", ...range(s2), "--by", "a"], s2, true);
  assert.equal(changed.code, EXIT.notPass);
  assert.match(changed.out, /VIEW_CHANGED/);
  assert.deepEqual(answerFiles(s2), []);
  // 새 버전을 받으면 답할 수 있고, 그러면 옛 버전 v1 은 더 이상 답할 수 없다.
  const renewed = await orbit(["card", "issue", ...range(s2), "--json"], s2);
  assert.equal((JSON.parse(renewed.out) as { version: number }).version, 2);
  const old = await orbit(["card", "answer", "approve", ...range(s2), "--version", "1", "--by", "a"], s2, true);
  assert.equal(old.code, EXIT.notPass);
  assert.match(old.out, /NOT_LATEST/);
  const ok = await orbit(["card", "answer", "approve", ...range(s2), "--by", "a"], s2, true);
  assert.equal(ok.code, EXIT.ok, ok.err);

  // 변경된 head: 새 커밋이 생기면 옛 카드(--card)에 하는 답은 만료로 거절된다.
  const { s: s3, cardId } = await issued({ check: "pass", review: "clean" });
  const newHead = commit(s3.dir, { "later.txt": "x\n" }, "later");
  const stale = await orbit(["card", "answer", "approve", "--base", s3.base, "--head", newHead, "--card", cardId, "--by", "a"], s3, true);
  assert.equal(stale.code, EXIT.notPass);
  assert.match(stale.out, /STALE/);
  assert.deepEqual(answerFiles(s3), []);
});

test("card apply: 접수한 답을 적용하고(0) 두 번 해도 한 건, 접수 전엔 1, 적용 전에 head 가 바뀌면 만료로 1", async () => {
  const { s } = await issued();
  const none = await orbit(["card", "apply", ...range(s)], s);
  assert.equal(none.code, EXIT.notPass);
  assert.match(none.out, /NO_ANSWER/);
  await orbit(["card", "answer", "approve", ...range(s), "--by", "a"], s, true);
  const ok = await orbit(["card", "apply", ...range(s), "--json"], s);
  assert.equal(ok.code, EXIT.ok, ok.err);
  assert.equal((JSON.parse(ok.out) as { outcome: string }).outcome, "applied");
  const again = await orbit(["card", "apply", ...range(s), "--json"], s);
  assert.equal((JSON.parse(again.out) as { outcome: string }).outcome, "already-applied");
  const shown = await orbit(["card", "show", ...range(s)], s);
  assert.match(shown.out, /\[적용됨\]/);
  assert.match(shown.out, /적용: 적용됨 · /);

  const { s: s2, cardId } = await issued();
  await orbit(["card", "answer", "approve", ...range(s2), "--by", "a"], s2, true);
  const newHead = commit(s2.dir, { "later.txt": "x\n" }, "later");
  const late = await orbit(["card", "apply", "--base", s2.base, "--head", newHead, "--card", cardId], s2);
  assert.equal(late.code, EXIT.notPass);
  assert.match(late.out, /STALE/);
  const list = await orbit(["card", "list", "--base", s2.base, "--head", newHead], s2);
  assert.match(list.out, /\[만료\]/);
});

test("card show 지연 만료: 대상이 바뀐 뒤 보기만 해도 만료를 기록하고 [만료] 로 보인다(한 번만)", async () => {
  const { s, cardId } = await issued();
  const newHead = commit(s.dir, { "later.txt": "x\n" }, "later");
  const expiredFiles = (): string[] => readdirSync(join(cardDir(s), cardId)).filter((f) => f.includes(".expired."));
  assert.deepEqual(expiredFiles(), []);
  const shown = await orbit(["card", "show", "--base", s.base, "--head", newHead, "--card", cardId], s);
  assert.equal(shown.code, EXIT.ok, shown.err);
  assert.match(shown.out, /\[만료\]/);
  assert.equal(expiredFiles().length, 1);
  await orbit(["card", "show", "--base", s.base, "--head", newHead, "--card", cardId], s);
  assert.equal(expiredFiles().length, 1, "만료가 두 번 기록됐다");
});

test("card list·show --json: 카드 목록과 기계가 읽을 상태가 나오고, 사용법 오류는 64", async () => {
  const { s, cardId } = await issued();
  const list = await orbit(["card", "list", ...range(s), "--json"], s);
  const rows = (JSON.parse(list.out) as { cards: { cardId: string; version: number; state: string }[] }).cards;
  assert.deepEqual(rows.map((r) => [r.cardId, r.version, r.state]), [[cardId, 1, "OPEN"]]);
  const empty = await cardScenario({ check: "none" });
  const none = await orbit(["card", "list", ...range(empty)], empty);
  assert.match(none.out, /카드가 없다/);
  for (const bad of [["card"], ["card", "nope"], ["card", "answer"], ["card", "answer", "maybe"], ["card", "show", "--version", "0"], ["card", "show", "--version", "x"], ["card", "issue", "--renew", "--renew"], ["card", "answer", "approve", "approve"]]) {
    const r = await orbit(bad, s, true);
    assert.equal(r.code, EXIT.usage, bad.join(" "));
  }
  const missing = await orbit(["card", "answer", "approve", ...range(s), "--card", "card-nope", "--by", "a"], s, true);
  assert.equal(missing.code, EXIT.refused);
  assert.match(missing.err, /NO_CARD/);
});

test("card answer: 카드를 보여 주는 사이 대상이 바뀌면(출력 도중 새 커밋) 접수하지 않는다 — 접수 직전에 다시 읽은 값으로 최신성을 본다", async () => {
  const { s } = await issued();
  const log: string[] = [];
  let moved = false;
  const code = await main(["card", "answer", "approve", "--base", s.base, "--by", "a"], {
    out: (x) => {
      log.push(x);
      if (!moved) {
        moved = true;
        commit(s.dir, { "late.txt": "x\n" }, "late");
      }
    },
    err: (x) => log.push(x),
    cwd: s.dir,
    env: { ...process.env, ORBIT_HOME: s.home },
    interactive: true,
  });
  assert.equal(code, EXIT.notPass, log.join(""));
  assert.match(log.join(""), /STALE/);
  assert.deepEqual(answerFiles(s), []);
});

test("card apply: 이미 적용한 뒤 대상이 바뀌어 다시 적용하면 성공(0)이 아니라 STALE(1)이다", async () => {
  const { s, cardId } = await issued();
  assert.equal((await orbit(["card", "answer", "approve", ...range(s), "--by", "a"], s, true)).code, EXIT.ok);
  assert.equal((await orbit(["card", "apply", ...range(s)], s)).code, EXIT.ok);
  const newHead = commit(s.dir, { "later.txt": "x\n" }, "later");
  const r = await orbit(["card", "apply", "--base", s.base, "--head", newHead, "--card", cardId], s);
  assert.equal(r.code, EXIT.notPass);
  assert.match(r.out, /STALE/);
});

test("손상된 카드 파일은 숨기지 않는다: show·answer·apply·issue·list 모두 종료 2 와 손상·파일 이름을 알리고 미발급·NO_CARD 로 둘러대지 않는다", async () => {
  const { s, cardId } = await issued();
  writeFileSync(join(cardDir(s), cardId, "v1.issued.json"), "");
  for (const args of [["show"], ["answer", "approve", "--by", "a"], ["apply"], ["issue"]]) {
    const r = await orbit(["card", ...args, ...range(s)], s, true);
    assert.equal(r.code, EXIT.refused, args.join(" "));
    assert.match(r.err, /CORRUPT/, args.join(" "));
    assert.match(r.err, args[0] === "issue" ? /깨져/ : /v1\.issued\.json/);
    assert.doesNotMatch(r.out + r.err, /아직 발급되지 않았다|NO_CARD/);
  }
  const list = await orbit(["card", "list", ...range(s)], s);
  assert.equal(list.code, EXIT.refused);
  assert.match(list.out, /\[손상\]/);
  assert.match(list.err, /손상된 카드 1개/);
  const json = await orbit(["card", "show", ...range(s), "--json"], s);
  assert.equal(json.code, EXIT.refused);
  assert.equal((JSON.parse(json.out) as { code: string }).code, "CORRUPT");
});

test("카드 폴더 자리에 일반 파일이 있어도 목록은 다른 카드를 보이고 그 항목을 손상으로 알린다(종료 2)", async () => {
  const { s, cardId } = await issued();
  writeFileSync(join(cardDir(s), "card-file"), "x");
  const list = await orbit(["card", "list", ...range(s), "--json"], s);
  assert.equal(list.code, EXIT.refused);
  const rows = (JSON.parse(list.out) as { cards: { cardId: string; corrupt: boolean }[] }).cards;
  assert.deepEqual(rows.map((r) => [r.cardId, r.corrupt]).sort(), [[cardId, false], ["card-file", true]].sort());
});

test("card answer: 이름은 제어 문자 없는 1~100자만 받고(아니면 64), --json 에는 본 화면·해시와 접수일 뿐이라는 안내가 들어 있다", async () => {
  const { s } = await issued();
  for (const bad of ["a\u001b[31mb", "x".repeat(101), "bell\u0007", " ", "nel\u0085"]) {
    const r = await orbit(["card", "answer", "approve", ...range(s), "--by", bad], s, true);
    assert.equal(r.code, EXIT.usage, JSON.stringify(bad));
  }
  assert.deepEqual(answerFiles(s), []);
  const ok = await orbit(["card", "answer", "approve", ...range(s), "--by", "dhpyun", "--json"], s, true);
  assert.equal(ok.code, EXIT.ok, ok.err);
  const j = JSON.parse(ok.out) as { seenViewHash: string; note: string; view: { cardId: string } };
  assert.match(j.seenViewHash, /^sha256:[0-9a-f]{64}$/);
  assert.match(j.note, /접수일 뿐/);
  assert.match(j.view.cardId, /^card-/);
});

test("동시 답: 서로 다른 프로세스 여럿이 같은 카드에 동시에 답해도 정확히 한 건만 접수되고 나머지는 이미 처리됨(1)", async () => {
  const { s } = await issued();
  const bin = fileURLToPath(new URL("../../bin/orbit.mjs", import.meta.url));
  const answers = ["approve", "reject", "hold", "approve", "reject", "hold"];
  const runs = answers.map(
    (a, i) =>
      new Promise<{ code: number; out: string }>((resolve) => {
        const c = spawn(process.execPath, [bin, "card", "answer", a, ...range(s), "--by", `p${i}`, "--unverified", "--json"], { cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home } });
        let out = "";
        c.stdout.on("data", (d: Buffer) => (out += d.toString()));
        c.on("close", (code) => resolve({ code: code ?? -1, out }));
      }),
  );
  const results = await Promise.all(runs);
  const ok = results.filter((r) => r.code === 0);
  const lost = results.filter((r) => r.code === 1);
  assert.equal(ok.length, 1, `접수된 프로세스 수: ${results.map((r) => r.code).join(",")}`);
  assert.equal(lost.length, answers.length - 1);
  for (const r of lost) assert.match(r.out, /ALREADY_ANSWERED/);
  assert.equal(answerFiles(s).length, 1);
  // 남은 답이 접수 기록과 같다.
  const winner = JSON.parse(ok[0]?.out ?? "{}") as { answer: string; by: { name: string } };
  const shown = await orbit(["card", "show", ...range(s)], s);
  assert.match(shown.out, new RegExp(`접수: ${winner.answer} · ${winner.by.name}`));
  // 작업 폴더는 건드리지 않았다.
  assert.equal(git(s.dir, ["status", "--porcelain=v1"]).trim(), "");
});
