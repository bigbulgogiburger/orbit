import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

async function unknown(args: string[]) {
  let out = ""; let err = "";
  const code = await main(args, { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd: process.cwd(), env: { ORBIT_HOME: tmp() } });
  assert.equal(code, 64, args.join(" ")); assert.equal(out, "");
  assert.ok(err.trimEnd().split("\n").length <= 3, err);
  assert.match(err, /^모르는 명령:/); assert.doesNotMatch(err, /종료 코드:|확정한 변경/);
  return err;
}

test("모든 묶음의 모르는 명령은 짧은 오류와 해당 도움말을 안내해요", async () => {
  let all = "";
  await main(["help", "all"], { out: (s) => { all += s; }, err: () => {}, cwd: process.cwd(), env: {} });
  const groups = [...new Set([...all.matchAll(/^  orbit ([a-z][a-z-]*)/gm)].map((m) => m[1]!))];
  for (const group of groups.filter((g) => !["up", "open", "down", "status", "doctor"].includes(g))) {
    assert.match(await unknown([group, "zzzzzz"]), new RegExp(`orbit help ${group}`));
  }
  assert.match(await unknown(["zzzzzz"]), /전체 명령: orbit help all/);
});

test("글자 차이가 작은 명령을 최대 셋 제안하고 먼 명령은 생략해요", async () => {
  assert.match(await unknown(["opne"]), /비슷한 명령:.*orbit open/);
  assert.match(await unknown(["repo", "ad"]), /비슷한 명령:.*orbit repo add/);
  assert.match(await unknown(["card", "isssue"]), /비슷한 명령:.*orbit card issue/);
  assert.match(await unknown(["project", "ad"]), /비슷한 명령:.*orbit project add/);
  assert.match(await unknown(["work", "ad"]), /비슷한 명령:.*orbit work add/);
  assert.doesNotMatch(await unknown(["zzzzzz"]), /비슷한 명령/);
  const injected = await unknown(["foo\n\u001b[31mbar"]);
  assert.doesNotMatch(injected, /\u001b/);
});

test("있는 하위 명령의 빠진 인자를 모르는 명령으로 바꾸지 않아요", async () => {
  let err = "";
  const code = await main(["work", "add"], { out: () => {}, err: (s) => { err += s; }, cwd: process.cwd(), env: { ORBIT_HOME: tmp() } });
  assert.equal(code, 64); assert.doesNotMatch(err, /^모르는 명령:/);
});
