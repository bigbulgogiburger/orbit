// orbit memory CLI 시험 — 메모·검색(2글자)·인계 문서·재색인. --project 가 없으면 사용법 오류(64), 틀린 값은 거절(2).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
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

test("orbit memory - 메모를 남기고 2글자로 찾고, 인계 문서 새 판을 쓰고 보고, 색인을 다시 만든다", async () => {
  const home = tmp("orbit-mem-cli-");
  const p = JSON.parse((await orbit(home, "project", "add", "쇼핑몰", "--json")).out) as { project: Project };
  const pid = p.project.id;
  const empty = await orbit(home, "memory", "handoff", "--project", pid);
  assert.equal(empty.code, 0, empty.err);
  assert.match(empty.out, /handoff 문서가 아직 없다/);
  const usage = await orbit(home, "memory");
  assert.equal(usage.code, 64);
  assert.match(usage.err, /handoff 문서 보기·새 판/);
  const add = await orbit(home, "memory", "add", "결제 실패 원인", "--project", pid, "--body", "카드사 응답 시간 초과");
  assert.equal(add.code, 0, add.err);
  const found = await orbit(home, "memory", "search", "결제", "--project", pid, "--json");
  assert.equal(found.code, 0, found.err);
  const r = JSON.parse(found.out) as { results: { title: string }[]; mode: string };
  assert.deepEqual(r.results.map((x) => x.title), ["결제 실패 원인"]);
  assert.equal(r.mode, "like");
  const file = join(home, "handoff.md");
  writeFileSync(file, "다음: 대행사 키 교체\n");
  assert.equal((await orbit(home, "memory", "handoff", "--project", pid, "--set", file)).code, 0);
  const shown = await orbit(home, "memory", "handoff", "--project", pid);
  assert.match(shown.out, /다음: 대행사 키 교체/);
  assert.match(shown.out, /판 1개/);
  const re = await orbit(home, "memory", "reindex", "--project", pid);
  assert.equal(re.code, 0);
  assert.match(re.out, /다시 만들었다: 2줄/);
});

test("reject: orbit memory - --project 없음은 64, 없는 프로젝트·틀린 종류는 2", async () => {
  const home = tmp("orbit-mem-cli-");
  assert.equal((await orbit(home, "memory", "search", "결제")).code, 64);
  assert.equal((await orbit(home, "memory", "teleport", "--project", "prj-zzzz-00000000")).code, 64);
  assert.equal((await orbit(home, "memory", "add", "제목", "--project", "prj-zzzz-00000000")).code, 2);
  const p = JSON.parse((await orbit(home, "project", "add", "사내망", "--json")).out) as { project: Project };
  const bad = await orbit(home, "memory", "add", "제목", "--project", p.project.id, "--kind", "decision");
  assert.equal(bad.code, 2);
  assert.match(bad.err, /BAD_INPUT/);
});
