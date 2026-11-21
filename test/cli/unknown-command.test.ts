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

test("묶음 이름만 치면 모르는 명령이 아니라 그 묶음의 사용법만 보여요", async () => {
  let all = "";
  await main(["help", "all"], { out: (s) => { all += s; }, err: () => {}, cwd: process.cwd(), env: {} });
  const total = all.trimEnd().split("\n").length;
  const groups = [...new Set([...all.matchAll(/^  orbit ([a-z][a-z-]*)/gm)].map((m) => m[1]!))].filter((g) => !["up", "open", "down", "status", "doctor"].includes(g));
  assert.ok(groups.length >= 15, groups.join(" "));
  for (const group of groups) {
    let out = ""; let err = "";
    const code = await main([group], { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd: process.cwd(), env: { ORBIT_HOME: tmp() } });
    assert.equal(code, 64, group); assert.equal(out, "", group);
    assert.doesNotMatch(err, /^모르는 명령:/, `${group}: 아는 묶음을 모르는 명령이라고 했다`);
    assert.match(err.split("\n")[0]!, /\S/, `${group}: 첫 줄(이유)이 비었다`);
    assert.match(err, new RegExp(`^ {2}orbit ${group}\\b`, "m"), `${group}: 그 묶음의 사용법 줄이 없다`);
    const other = groups.find((g) => g !== group)!;
    assert.doesNotMatch(err, new RegExp(`^ {2}orbit ${other}\\b`, "m"), `${group}: 다른 묶음(${other})의 사용법까지 보인다`);
    assert.ok(err.trimEnd().split("\n").length < total / 2, `${group}: 전체 사용법을 쏟았다(${err.trimEnd().split("\n").length}줄)`);
  }
});

test("빠진 인자 같은 사용법 오류는 이유 한 줄과 그 묶음의 사용법만 보여요", async () => {
  let err = "";
  const code = await main(["work", "add"], { out: () => {}, err: (s) => { err += s; }, cwd: process.cwd(), env: { ORBIT_HOME: tmp() } });
  assert.equal(code, 64);
  assert.match(err.split("\n")[0]!, /\S/);
  assert.match(err, /^ {2}orbit work\b/m, "work 묶음의 사용법이 없다");
  assert.doesNotMatch(err, /^ {2}orbit card\b/m, "다른 묶음의 사용법까지 보인다");
});

test("묶음 사용법은 옵션 풀이 줄(이어진 줄)까지 담아요 - 사용법 오류와 orbit help <묶음> 둘 다", async () => {
  let help = "";
  await main(["help", "check"], { out: (s) => { help += s; }, err: () => {}, cwd: process.cwd(), env: {} });
  assert.match(help, /^ {8}\(--trust-external <head 커밋 40자>: /m, "orbit help check 에 --trust-external 풀이가 없다");
  let err = "";
  const code = await main(["check", "run", "--trust-external", "abc"], { out: () => {}, err: (s) => { err += s; }, cwd: process.cwd(), env: { ORBIT_HOME: tmp() } });
  assert.equal(code, 64, err);
  assert.match(err, /^ {8}\(--trust-external <head 커밋 40자>: /m, "사용법 오류에 --trust-external 풀이가 없다");
  assert.doesNotMatch(err, /^ {2}orbit card\b/m);
});
