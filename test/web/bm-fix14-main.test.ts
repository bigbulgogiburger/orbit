// fix14(벤치마크 RV6 델타 리뷰 뒤) - 메인이 고친 두 곳의 재현 시험. 심사 기록: 벤치 폴더 report-src/rv-adjudication.md
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { addPerson, attachRepo, createProject } from "../../src/org/projects.ts";
import { commit, initRepo } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";
import { activeRefusal, keepRefusal, refusalFor, shownGate, type GateRefusal, type GateRefusals } from "../../ui/src/lib/merge-gate.ts";

after(cleanup);

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("RV6 B2 잔여: 「판정 다시 읽기」를 눌러도 새 응답이 오기 전까지는 거절(보류)을 그대로 건다", () => {
  const seen = { gateHash: "h1", verdict: "PASS" } as never;
  const refusal: GateRefusal = { hash: "h1", text: "판정이 바뀌었어요" };
  // 누르기 전: 같은 해시의 거절은 보류로 보인다
  assert.equal(activeRefusal(seen, refusal), refusal);
  assert.equal((shownGate(seen, refusal) as { verdict: string }).verdict, "HOLD");
  // 누른 뒤 새 응답 전(같은 응답 객체): 여전히 보류 - 이전 통과 값으로 merge 를 다시 켜지 않는다
  const waiting: GateRefusal = { ...refusal, until: seen };
  assert.equal(activeRefusal(seen, waiting), waiting);
  assert.equal((shownGate(seen, waiting) as { verdict: string }).verdict, "HOLD");
  // 새 응답이 오면(같은 해시라도 새로 읽은 판정) 풀린다
  const fresh = { gateHash: "h1", verdict: "PASS" } as never;
  assert.equal(activeRefusal(fresh, waiting), null);
  assert.equal((shownGate(fresh, waiting) as { verdict: string }).verdict, "PASS");
  // 사람이 누르지 않은 거절(자동 다시 읽기)은 같은 해시면 새 응답에도 계속 걸린다(ORB-252 그대로)
  assert.equal(activeRefusal(fresh, refusal), refusal);
  const gate = read("ui/src/components/merge-gate.tsx");
  assert.match(gate, /onClick=\{\(\) => \{ updateRefusal\(refused && \{ \.\.\.refused, until: gate\.data \}\); refresh\(\); \}\}/);
  assert.doesNotMatch(gate, /updateRefusal\(null\); refresh\(\)/, "다시 읽기가 응답 전에 거절을 지운다");
});

test("RV6 MAJOR: 변경 보기의 patch 는 제어·방향 문자만 바뀐 줄도 그 글자를 남긴다(가리기는 그대로)", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const repo = initRepo({ "conf.txt": "mode = plain\n" });
  const project = createProject(app, { name: "변경" }, "test");
  attachRepo(app, { repoDir: repo.dir, projectId: project.id, actor: "test" });
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const secret = "fix14-sensitive-value-24680";
  app.env.ORBIT_FIX14_TOKEN = secret;
  const head = commit(repo.dir, { "conf.txt": "mode = plain‮\npassword = hunter2-not-env\ntoken = " + secret + "\n" });
  const root = project.repos[0]?.rootCommit ?? repo.head;
  const r = await own.get(`/api/projects/${project.id}/repos/${root}/changes?base=${repo.head}&head=${head}`);
  assert.equal(r.status, 200, r.text);
  const patch = (r.json as { files: { path: string; patch?: { text: string } }[] }).files.find((f) => f.path === "conf.txt")?.patch?.text ?? "";
  assert.match(patch, /\+mode = plain‮/, "방향 문자가 patch 에서 사라졌다");
  assert.match(patch, /-mode = plain$/m);
  assert.ok(!r.text.includes(secret), "등록된 비밀 값이 남았다");
  assert.ok(!r.text.includes("hunter2-not-env"), "비밀 대입의 값이 남았다");
});

test("RV7: 위임 마무리의 상태 바꾸기와 감사 줄은 한 덩어리 · 저장소 화면은 판정 해시마다 거절을 쥐고 칸에 내려 준다", () => {
  const work = read("src/org/work.ts");
  assert.match(work, /tx\(app\.db, \(\) => \{\s*const n = run\(app\.db, "UPDATE work_items SET status = \?, checkout_run_id = NULL[^\n]*\n[^\n]*CONFLICT[^\n]*\n\s*audit\(app, actor, "work\.finish", id, \{ runId, outcome \}\);\s*\}\);/);
  const repo = read("ui/src/pages/repo.tsx");
  assert.match(repo, /onRefusal=\{takeRefusal\} refusal=\{refusal\}/);
  assert.match(repo, /const refusal = refusalFor\(gate\.data, refusals\);/);
  assert.match(repo, /const takeRefusal = \(r: GateRefusal \| null\) => setRefusals\(\(m\) => keepRefusal\(m, r\)\);/);
  const gate = read("ui/src/components/merge-gate.tsx");
  assert.match(gate, /const refusal = heldRefusal !== undefined \? heldRefusal : ownRefusal;/);
});


// 저장소 화면의 거절 칸을 그대로 흉내 낸다: 받은 거절은 keepRefusal, 보이는 판정은 shownGate(g, refusalFor(g, 칸))
type G = Parameters<typeof refusalFor>[0];
const gateOf = (hash: string) => ({ gateHash: hash, verdict: "PASS" }) as unknown as NonNullable<G>;
const shown = (g: G, rs: GateRefusals) => shownGate(g, refusalFor(g, rs))?.verdict;

test("RV7~RV9: 거절은 판정 해시마다 - 응답이 어떤 순서로 와도 다른 판정의 거절을 덮거나 버리지 않는다", () => {
  const rA: GateRefusal = { hash: "ha", text: "A 거절" };
  const rB: GateRefusal = { hash: "hb", text: "B 거절" };
  // (1) RV7 칸을 다시 만들어도: 거절은 화면이 쥐므로 새 칸도 같은 값으로 보류
  let rs: GateRefusals = keepRefusal({}, rA);
  assert.equal(shown(gateOf("ha"), rs), "HOLD");
  // (2) RV8 B 를 거절당한 뒤 사라진 칸에서 A 의 거절이 늦게 와도 B 는 보류 그대로
  rs = keepRefusal(keepRefusal({}, rB), rA);
  assert.equal(shown(gateOf("hb"), rs), "HOLD");
  // (3) RV9 B 를 보는 동안 A 의 거절이 오고, A 로 돌아와 같은 해시를 다시 받으면 A 도 보류
  rs = keepRefusal({}, rA);
  assert.equal(shown(gateOf("hb"), rs), "PASS");
  assert.equal(shown(gateOf("ha"), rs), "HOLD");
  // (4) 판정을 아직 못 읽은 동안 A 의 거절이 와도 B 의 거절은 남는다
  rs = keepRefusal(keepRefusal({}, rB), rA);
  assert.equal(refusalFor(undefined, rs), null);
  assert.equal(shown(gateOf("hb"), rs), "HOLD");
  // (5) 「판정 다시 읽기」: 보던 응답(until)이 그대로면 보류, 새 응답이면 그 해시만 풀리고 다른 해시는 그대로
  const seenA = gateOf("ha");
  rs = keepRefusal(keepRefusal(keepRefusal({}, rB), rA), { ...rA, until: seenA });
  assert.equal(shown(seenA, rs), "HOLD");
  assert.equal(shown(gateOf("ha"), rs), "PASS");
  assert.equal(shown(gateOf("hb"), rs), "HOLD");
  // (6) 거절이 없을 때의 다시 읽기(null)는 아무것도 지우지 않는다
  const before = keepRefusal({}, rB);
  assert.equal(keepRefusal(before, null), before);
  assert.equal(shown(gateOf("hb"), keepRefusal(before, null)), "HOLD");
  // 원래 규칙: 같은 판정에 거절이 다시 오면 until 없는 새 거절로 다시 막힌다
  rs = keepRefusal(keepRefusal({}, { ...rA, until: seenA }), rA);
  assert.equal(shown(gateOf("ha"), rs), "HOLD");
});
