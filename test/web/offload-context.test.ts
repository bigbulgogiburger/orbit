// 저장소 맥락 읽기·카드 발급 증거 읽기를 일꾼 스레드에서(#55) — 검사·리뷰가 처음 읽는 맥락(승인·head·base·patch-id, 동기 git 여러 번)과
// 카드 화면 만들기(정책·diff)를 데몬은 일꾼에서 읽는다. 카드 발급(쓰기)은 이 스레드에서 한다.
// 통과해야 하는 것: 일꾼 결과 = 이 스레드 결과(성공·없는 리비전·승인 안 한 저장소), 그동안 이 스레드의 타이머가 먼저 돈다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { readContext } from "../../src/runner/context.ts";
import { assessFor, issueGitCard, issueGitCardOff } from "../../src/web/gitcards.ts";
import { assessOff, readContextOff } from "../../src/web/offload.ts";
import { cardScenario, initRepo, policyText, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);

test("일꾼의 저장소 맥락 = 이 스레드 결과(성공·없는 리비전·승인 안 한 저장소), 일꾼이 도는 동안 이 스레드의 타이머가 먼저 돈다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const order: string[] = [];
  const p = readContextOff(app, { repoDir: s.dir, home: s.home }).then((v) => (order.push("done"), v));
  setTimeout(() => order.push("tick"), 0);
  const off = await p;
  assert.deepEqual(off, (await readContext({ repoDir: s.dir, home: s.home })));
  assert.equal(off.ok, true);
  assert.deepEqual(order, ["tick", "done"], "맥락 읽기가 이 스레드를 붙잡았다");

  for (const o of [{ head: "no-such-ref" }, { base: s.base, head: s.head }, { base: "-bad" }]) {
    assert.deepEqual(await readContextOff(app, { repoDir: s.dir, home: s.home, ...o }), (await readContext({ repoDir: s.dir, home: s.home, ...o })), JSON.stringify(o));
  }
  const other = initRepo(projectFiles(tapScript({ pass: 1 }), policyText()));
  const refused = await readContextOff(app, { repoDir: other.dir, home: s.home });
  assert.deepEqual(refused, (await readContext({ repoDir: other.dir, home: s.home })));
  assert.equal(refused.ok === false && refused.code, "NOT_APPROVED");
});

test("카드 발급의 증거 읽기를 일꾼에서(issueGitCardOff) - 이 스레드 발급과 같은 카드(같은 화면 해시라 다시 내면 same), 오류도 같은 코드, 읽는 동안 타이머가 먼저 돈다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const order: string[] = [];
  const p = issueGitCardOff(app, s.dir, "t", { head: s.head, base: s.base }).then((v) => (order.push("done"), v));
  setTimeout(() => order.push("tick"), 0);
  const off = await p;
  assert.equal(off.kind, "issued");
  assert.deepEqual(order, ["tick", "done"], "카드 증거 읽기가 이 스레드를 붙잡았다");
  // 이 스레드에서 같은 변경으로 다시 내면 화면 해시·대상이 같아 새 버전이 아니다(일꾼이 만든 화면 = 이 스레드 화면).
  const again = (await issueGitCard(app, s.dir, "t", { head: s.head, base: s.base }));
  assert.deepEqual({ kind: again.kind, version: again.version, cardId: again.cardId }, { kind: "same", version: off.version, cardId: off.cardId });
  assert.deepEqual(await assessOff(app, s.dir, s.head, s.base), (await assessFor(app, s.dir, s.head, s.base)));

  const other = initRepo(projectFiles(tapScript({ pass: 1 }), policyText()));
  const codeOf = async (f: () => unknown): Promise<string> => {
    try {
      await f();
    } catch (e) {
      return `${e instanceof OrbitError ? "OrbitError" : (e as Error).name}:${String((e as { code?: unknown }).code)}`;
    }
    return "통과";
  };
  assert.equal(await codeOf(() => issueGitCardOff(app, other.dir, "t")), await codeOf(async () => (await issueGitCard(app, other.dir, "t"))));
  assert.equal(await codeOf(() => issueGitCardOff(app, other.dir, "t")), "OrbitError:FORBIDDEN");
});
