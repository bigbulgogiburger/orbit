import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { main } from "../../src/cli/main.ts";

async function help(args: string[]) {
  let out = ""; let err = "";
  const code = await main(args, { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd: process.cwd(), env: {} });
  return { code, out, err };
}

test("첫 도움말은 15줄 안쪽에서 up → open → 첫 세팅과 다음 명령을 안내해요", async () => {
  for (const args of [[], ["help"], ["--help"], ["-h"]]) {
    const r = await help(args);
    assert.equal(r.code, 0); assert.equal(r.err, "");
    assert.ok(r.out.trimEnd().split("\n").length <= 15);
    assert.match(r.out, /orbit up[\s\S]*orbit open[\s\S]*첫 세팅/);
    assert.match(r.out, /orbit doctor/); assert.match(r.out, /orbit down/);
    assert.match(r.out.trimEnd().split("\n").at(-1)!, /orbit help all.*orbit help <묶음>/);
  }
});

test("전체 도움말은 기준선의 모든 글과 명령·옵션을 그대로 보존해요", async () => {
  const baseline = readFileSync(new URL("./fixtures/help-all.txt", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const args of [["help", "all"], ["--help", "--all"]]) {
    const r = await help(args);
    assert.equal(r.code, 0); assert.equal(r.err, ""); assert.equal(r.out, baseline);
  }
  const groups = [...new Set([...baseline.matchAll(/^  orbit ([a-z][a-z-]*)/gm)].map((m) => m[1]!))];
  for (const group of groups) {
    const r = await help(["help", group]);
    assert.equal(r.code, 0, group); assert.equal(r.out, (await help([group, "--help"])).out);
    const commands = r.out.split("\n").filter((l) => l.startsWith("  orbit "));
    assert.ok(commands.length > 0, group);
    assert.ok(commands.every((l) => l.startsWith(`  orbit ${group} `) || l === `  orbit ${group}`), group);
  }
});

test("README 첫 화면 안내는 설치부터 첫 세팅과 doctor까지 5~7줄로 이어져요", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const start = readme.indexOf("## 3분 만에 첫 화면");
  assert.ok(start > 0 && start < readme.indexOf("## 띄우기"));
  const lines = readme.slice(start).split("\n").slice(1).join("\n").split(/\n## /)[0]!.trim().split("\n");
  assert.ok(lines.length >= 5 && lines.length <= 7);
  assert.match(lines.join("\n"), /npm install[\s\S]*orbit up[\s\S]*링크[\s\S]*첫 세팅[\s\S]*orbit doctor/);
  assert.doesNotMatch(lines.join("\n"), /—/);
});
