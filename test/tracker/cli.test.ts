// orbit tracker CLI 시험 — main([...], io) 를 같은 프로세스에서 부른다(가짜 gh 를 PATH 앞에 둔 환경, 임시 ORBIT_HOME).
// 종료 코드: 0 끝남 · 1 가져오기 실패 · 2 틀린 값·없는 대상·도구 없음 · 64 사용법.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import type { Project } from "../../src/org/projects.ts";
import type { SyncResult, Tracker } from "../../src/tracker/tracker.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { fakeGh, ghIssue, withPath } from "./helpers.ts";

after(cleanupAll);

type Run = { code: number; out: string; err: string };

async function orbit(env: NodeJS.ProcessEnv, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: String(env.ORBIT_HOME), env });
  return { code, out: out.join(""), err: err.join("") };
}

test("orbit tracker: add·list·sync·remove - 틀린 저장소 이름 2, gh 없음 2(사용 불가), 모르는 하위 명령 64", async () => {
  const gh = fakeGh();
  const home = tmp("orbit-tracker-cli-");
  const env = { ...gh.env, ORBIT_HOME: home };
  gh.setIssues("o/n", [ghIssue(1, "CLI 로 온 일")]);
  const p = JSON.parse((await orbit(env, "project", "add", "알파", "--json")).out) as { project: Project };
  const add = await orbit(env, "tracker", "add", "github", "--project", p.project.id, "--repo", "o/n", "--json");
  assert.equal(add.code, 0, add.err);
  const t = (JSON.parse(add.out) as { tracker: Tracker }).tracker;
  const sync = await orbit(env, "tracker", "sync", t.id, "--json");
  assert.equal(sync.code, 0, sync.err);
  assert.equal((JSON.parse(sync.out) as { result: SyncResult }).result.created, 1);
  const list = await orbit(env, "tracker", "list");
  assert.equal(list.code, 0);
  assert.match(list.out, /\[github\] o\/n {2}열림 1 · 닫힘 0 {2}ok/);
  const work = await orbit(env, "work", "list", "--project", p.project.id);
  assert.match(work.out, /CLI 로 온 일/);

  const bad = await orbit(env, "tracker", "add", "github", "--project", p.project.id, "--repo", "o/n;calc");
  assert.equal(bad.code, 2, bad.err);
  assert.match(bad.err, /BAD_INPUT/);
  const noGh = await orbit({ ...withPath(env, [tmp("orbit-no-gh-")], false) }, "tracker", "sync", t.id);
  assert.equal(noGh.code, 2, noGh.out + noGh.err);
  assert.match(noGh.out, /사용 불가/);
  assert.equal((await orbit(env, "tracker", "bogus")).code, 64);
  const rm = await orbit(env, "tracker", "remove", t.id);
  assert.equal(rm.code, 0, rm.err);
  assert.match((await orbit(env, "tracker", "list")).out, /붙은 트래커가 없다/);
});

test("reject: orbit tracker add gitlab - 이 PC 밖 평문 http 주소는 --allow-plain-http 없이 2, 붙이면 목록에 '평문 http(허용됨'", async () => {
  const home = tmp("orbit-tracker-cli-plain-");
  const env = { ...process.env, ORBIT_HOME: home };
  const p = JSON.parse((await orbit(env, "project", "add", "베타", "--json")).out) as { project: Project };
  const no = await orbit(env, "tracker", "add", "gitlab", "--project", p.project.id, "--base-url", "http://gitlab.closed.test", "--path", "g/p");
  assert.equal(no.code, 2, no.out + no.err);
  assert.match(no.err, /평문 http/);
  const yes = await orbit(env, "tracker", "add", "gitlab", "--project", p.project.id, "--base-url", "http://gitlab.closed.test", "--path", "g/p", "--allow-plain-http", "--json");
  assert.equal(yes.code, 0, yes.err);
  assert.equal((JSON.parse(yes.out) as { tracker: Tracker }).tracker.plainHttp, "allowed");
  assert.match((await orbit(env, "tracker", "list")).out, /평문 http\(허용됨/);
});
