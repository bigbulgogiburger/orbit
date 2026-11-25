// 일꾼 스레드(ORB-48) 시험 - 카드 화면·머지 게이트 판정을 일꾼에서 돌려도 이 스레드에서 돈 결과와 같고, 오류 코드가 그대로 오고,
// 일꾼이 죽으면 맡긴 일은 이 스레드에서 같은 계산으로 끝난다. 그리고 그동안 이 스레드(데몬 이벤트 루프)는 다른 일을 한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { mergeGate } from "../../src/merge/gate.ts";
import { addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { attention, attentionAsync } from "../../src/web/attention.ts";
import { cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cardStateOff, errorReply, mergeGateOff, offloadEnabled, revive, terminateOffload } from "../../src/web/offload.ts";
import { loadCard } from "../../src/runner/decisions.ts";
import { storeFor } from "../../src/runner/store.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, clock, confirmWorkerStopsOnWindows, memApp } from "./helpers.ts";

after(cleanup);

// 오늘과 먼 고정 시각 - 일꾼이 이 스레드의 시계(App.now) 대신 벽시계를 쓰면 만료 기록 시각이 달라져 드러난다.
const T = new Date("2020-03-01T00:00:00.000Z");

/** 증거가 모인 저장소 하나 + 그 프로젝트 - 카드는 발급해 둔다(버전·만료 칸까지 비교하려고). */
async function world() {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home, now: clock(T).now });
  const owner = addPerson(app, { name: "주인" }, "t");
  const p = addRepo(app, { repoDir: s.dir, actor: "t" });
  const issued = (await issueGitCard(app, s.dir, "t"));
  return { s, app, owner, p, issued };
}

test("일꾼 결과 = 이 스레드 결과: 카드 상태·머지 게이트 판정·지금 할 일이 같고, 일꾼이 도는 동안 이 스레드의 타이머가 먼저 돈다", async () => {
  const { s, app, owner, p, issued } = await world();
  assert.equal(offloadEnabled(), true);

  const order: string[] = [];
  const card = cardStateOff(app, s.dir).then((v) => (order.push("done"), v));
  setTimeout(() => order.push("tick"), 0);
  assert.deepEqual(await card, (await cardState(app, s.dir)));
  // 이 스레드에서 계산했다면 약속은 이미 풀려 있어 "done" 이 타이머보다 먼저다.
  assert.deepEqual(order, ["tick", "done"], "카드 계산이 이 스레드를 붙잡았다");

  assert.deepEqual(await mergeGateOff(app, { projectId: p.id, path: s.dir }), (await mergeGate(app, { projectId: p.id, path: s.dir })));
  assert.deepEqual(await attentionAsync(app, owner), (await attention(app, owner)));

  // 정책을 사용자 고정본으로 바꾸면(같은 변경·다른 정책 지문) 같은 카드가 낡는다 - 일꾼이 만료를 기록하고, 이 스레드가 그 기록을 그대로 읽는다.
  pinPolicy(s.home, p.repos[0]?.rootCommit ?? "", `${readFileSync(join(s.dir, ".orbit", "policy.json"), "utf8")}\n`);
  const off = await cardStateOff(app, s.dir);
  assert.equal(off.cardId, issued.cardId, "시험 전제: 같은 카드다");
  assert.deepEqual(off, (await cardState(app, s.dir)));
  assert.equal(off.available, true);
  // 만료 기록은 일꾼이 썼다 - 그 시각은 이 스레드가 넘긴 시계 값이다(벽시계가 아니다).
  const expired = loadCard(storeFor(join(s.dir, ".git")), issued.cardId)?.versions[0]?.expired;
  assert.equal(expired?.at, T.toISOString(), `만료 기록 시각이 이 스레드의 시계가 아니다: ${JSON.stringify(expired)}`);
  assert.equal(offloadEnabled(), true);
});

test("일꾼 오류를 같은 꼴로 되살린다: Orbit 오류는 코드째, 파일 오류(EPERM)의 code 는 Orbit 코드로 바꾸지 않고, JSON 읽기 오류는 SyntaxError 로(서버가 400 으로 본다)", () => {
  const nf = revive(errorReply(1, new OrbitError("NOT_FOUND", "없다", { a: 1 })));
  assert.ok(nf instanceof OrbitError);
  assert.deepEqual([nf.code, nf.message, nf.detail], ["NOT_FOUND", "없다", { a: 1 }]);
  const fsErr = Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  const back = revive(errorReply(2, fsErr));
  assert.equal(back instanceof OrbitError, false, "파일 오류가 Orbit 오류로 바뀌면 서버가 그 코드로 HTTP 상태를 찾다 실패한다");
  assert.equal(back.message, fsErr.message);
  assert.equal(back.stack, fsErr.stack, "원래 스택(데몬 로그 진단)을 잃었다");
  assert.ok(revive(errorReply(3, new SyntaxError("Unexpected token"))) instanceof SyntaxError);
  const odd = revive(errorReply(4, "글자만 던짐"));
  assert.equal(odd instanceof OrbitError, false);
  assert.equal(odd.message, "글자만 던짐");
});

test("오류는 코드째 온다: 이 프로젝트의 저장소가 아니면 NOT_FOUND, 안전하지 않은 대상 branch 는 BAD_INPUT, 못 읽는 저장소는 available:false", async () => {
  const { s, app, p } = await world();
  const other = createProject(app, { name: "남의 것" }, "t");
  await assert.rejects(mergeGateOff(app, { projectId: other.id, path: s.dir }), (e: unknown) => e instanceof OrbitError && e.code === "NOT_FOUND");
  await assert.rejects(mergeGateOff(app, { projectId: p.id, path: s.dir, targetRef: "../x" }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  // 저장소 목록을 넘기면 그 목록으로 본다(라우트는 넘기지 않고 DB 에서 읽는다) - 일꾼 안에서 난 NOT_FOUND 도 코드째 온다.
  await assert.rejects(mergeGateOff(app, { projectId: p.id, path: s.dir, projectRepos: [] }), (e: unknown) => e instanceof OrbitError && e.code === "NOT_FOUND");
  const gone = await cardStateOff(app, `${s.dir}-없음`);
  assert.deepEqual(gone, (await cardState(app, `${s.dir}-없음`)));
  assert.equal(gone.available, false);
});

test("일꾼이 죽으면 위임한 일은 이 스레드에서 같은 계산으로 끝나고, 다음 일은 새 일꾼이 한다", async (t) => {
  // 확인된 정지 뒤의 복구를 본다. Windows 는 진행 중 git 을 끊으면 모름이라(#176) 새로 띄울 일꾼의 정지 확인 답만 흉내 낸다.
  await terminateOffload();
  t.after(confirmWorkerStopsOnWindows());
  const { s, app, p } = await world();
  const want = (await cardState(app, s.dir));
  await cardStateOff(app, s.dir); // 일꾼을 띄워 둔다
  const pending = [cardStateOff(app, s.dir), mergeGateOff(app, { projectId: p.id, path: s.dir })];
  await terminateOffload();
  const [c, g] = await Promise.all(pending);
  assert.deepEqual(c, want);
  assert.deepEqual(g, (await mergeGate(app, { projectId: p.id, path: s.dir })));
  assert.equal(offloadEnabled(), true, "한 번 죽었다고 일꾼을 끄면 안 된다");

  const order: string[] = [];
  const again = cardStateOff(app, s.dir).then((v) => (order.push("done"), v));
  setTimeout(() => order.push("tick"), 0);
  assert.deepEqual(await again, want);
  assert.deepEqual(order, ["tick", "done"], "새 일꾼을 띄우지 않았다");
});
