// orbit merge(CLI) - gate 는 판정만(0 통과·1 보류), run 은 터미널에서 사람이 직접 칠 때만 병합한다.
// 막혀야 하는 것: 비대화형 run(파이프·에이전트·하트비트 - 종료 2, main 그대로), 판정 해시 없이 run(64), 다른 해시(1).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { git } from "../../src/runner/git.ts";
import { cardScenario, cleanupAll } from "../runner/helpers.ts";

after(cleanupAll);

type Scn = Awaited<ReturnType<typeof cardScenario>>;

async function orbit(args: string[], s: Scn, interactive: boolean): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(args, { out: (x) => void (out += x), err: (x) => void (err += x), cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home }, interactive });
  return { code, out, err };
}
const range = (s: Scn): string[] => ["--base", s.base, "--head", s.head];
const mainOid = (s: Scn): string => git(s.dir, ["rev-parse", "refs/heads/main"]).trim();
const hashIn = (text: string): string => (/판정 해시: (sha256:[0-9a-f]{64})/.exec(text)?.[1] ?? "") as string;

test("CLI: 승인 전 gate 는 1(보류), 카드 승인·적용 뒤 0 - 비대화형 run 은 2 로 거절하고 main 은 그대로, 터미널에서 사람이 치면 merge", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const g0 = await orbit(["merge", "gate"], s, false);
  assert.equal(g0.code, 1, g0.err);
  assert.match(g0.out, /\[보류\]/);

  assert.equal((await orbit(["card", "issue", ...range(s)], s, true)).code, 0);
  assert.equal((await orbit(["card", "answer", "approve", ...range(s), "--by", "dhpyun"], s, true)).code, 0);
  assert.equal((await orbit(["card", "apply", ...range(s)], s, true)).code, 0);
  const g1 = await orbit(["merge", "gate"], s, false);
  assert.equal(g1.code, 0, g1.out + g1.err);
  const hash = hashIn(g1.out);
  assert.match(hash, /^sha256:/);

  const piped = await orbit(["merge", "run", "--gate", hash], s, false);
  assert.equal(piped.code, 2, piped.err);
  assert.match(piped.err, /NOT_INTERACTIVE/);
  assert.equal(mainOid(s), s.base, "비대화형 명령이 merge 했다");
  assert.equal((await orbit(["merge", "run"], s, true)).code, 64, "판정 해시 없이 run 이 돌았다");
  const wrong = await orbit(["merge", "run", "--gate", `sha256:${"b".repeat(64)}`], s, true);
  assert.equal(wrong.code, 1, wrong.err);
  assert.match(wrong.err, /GATE_CHANGED/);
  assert.equal(mainOid(s), s.base);

  const ok = await orbit(["merge", "run", "--gate", hash], s, true);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /merge 했어요/);
  assert.notEqual(mainOid(s), s.base);
  assert.equal(git(s.dir, ["rev-parse", `${mainOid(s)}^2`]).trim(), s.head);
});
