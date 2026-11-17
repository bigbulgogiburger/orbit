// orbit skill CLI 시험 — 파일에서 제안하면 카드가 나오고(켜지 않는다), 틀린 SKILL.md 는 거절(2), 끄기·목록.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import type { Project } from "../../src/org/projects.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

type Run = { code: number; out: string; err: string };
async function orbit(home: string, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home } });
  return { code, out: out.join(""), err: err.join("") };
}

test("orbit skill add - 제안과 승인 카드만 만들고 켜지 않는다 · show 는 글 그대로 · retire", async () => {
  const home = tmp("orbit-skill-cli-");
  const p = JSON.parse((await orbit(home, "project", "add", "쇼핑몰", "--json")).out) as { project: Project };
  const text = '---json\n{"name":"pay-retry","description":"결제 재시도"}\n---\n1. 응답 코드 확인\n';
  writeFileSync(join(home, "SKILL.md"), text);
  const add = await orbit(home, "skill", "add", "SKILL.md", "--project", p.project.id, "--json");
  assert.equal(add.code, 0, add.err);
  const r = JSON.parse(add.out) as { skill: { id: string; status: string }; approval: { kind: string } };
  assert.equal(r.skill.status, "proposed");
  assert.equal(r.approval.kind, "skill-activate");
  const list = JSON.parse((await orbit(home, "skill", "list", "--status", "active", "--json")).out) as { skills: unknown[] };
  assert.equal(list.skills.length, 0, "제안만으로 켜졌다");
  const show = await orbit(home, "skill", "show", r.skill.id);
  assert.match(show.out, /1\. 응답 코드 확인/);
  assert.equal((await orbit(home, "skill", "retire", r.skill.id)).code, 0);
  assert.equal((await orbit(home, "skill", "retire", r.skill.id)).code, 1, "이미 꺼진 것을 또 껐다");
});

test("reject: orbit skill add - 이름 모양 위반·비밀이 든 SKILL.md 는 거절(2)하고 아무것도 남기지 않는다", async () => {
  const home = tmp("orbit-skill-cli-");
  writeFileSync(join(home, "bad.md"), '---json\n{"name":"Bad Name","description":"x"}\n---\n본문\n');
  writeFileSync(join(home, "secret.md"), `---json\n{"name":"keys","description":"x"}\n---\n키 ghp_${"Qw12Er34Ty".repeat(4)}\n`);
  for (const f of ["bad.md", "secret.md"]) {
    const r = await orbit(home, "skill", "add", f);
    assert.equal(r.code, 2, f);
    assert.match(r.err, /BAD_INPUT/);
  }
  assert.equal((JSON.parse((await orbit(home, "skill", "list", "--json")).out) as { skills: unknown[] }).skills.length, 0);
  assert.equal((await orbit(home, "skill", "add")).code, 64);
});

test("orbit skill add 폴더 - YAML·여러 파일을 같은 제안 경로로 검증하고 show --json 에 전문·해시를 보인다", async () => {
  const home = tmp("orbit-skill-cli-");
  const folder = join(home, "bundle");
  mkdirSync(join(folder, "scripts"), { recursive: true });
  const text = "---\nname: cli-bundle\ndescription: CLI 꾸러미\n---\n1. 확인\n";
  writeFileSync(join(folder, "SKILL.md"), text);
  writeFileSync(join(folder, "scripts", "check.js"), "throw new Error('실행 금지');\n");
  const added = await orbit(home, "skill", "add", "bundle", "--json");
  assert.equal(added.code, 0, added.err);
  const p = JSON.parse(added.out) as { skill: { id: string; status: string } };
  assert.equal(p.skill.status, "proposed");
  const show = JSON.parse((await orbit(home, "skill", "show", p.skill.id, "--json")).out) as { text: string; files: { path: string; content: string }[]; hashOk: boolean };
  assert.equal(show.hashOk, true);
  assert.equal(show.text, text);
  assert.deepEqual(show.files.map((f) => f.path), ["SKILL.md", "scripts/check.js"]);
  assert.equal(show.files[1]!.content, "throw new Error('실행 금지');\n");
});
