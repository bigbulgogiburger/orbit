// 병합 뒤 원격 push 의 웹·CLI 길(ORB-199) — 병합 버튼과 같은 사람·권한·CSRF·ESTOP 규칙. 요청 본문의 원격·브랜치·강제 옵션은 쓰지 않는다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { main } from "../../src/cli/main.ts";
import type { GateResult } from "../../src/merge/gate.ts";
import { type PushPreview, pushSpawns } from "../../src/merge/push.ts";
import { git } from "../../src/runner/git.ts";
import { cardScenario, tmp } from "../runner/helpers.ts";
import { call, cleanup, client, login, serve } from "../web/helpers.ts";
import { decide, mergeWorld } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
});

function bare(): string {
  const d = join(tmp("orbit-push-remote-"), "r.git");
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const remoteTip = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();

test("ORB-199-API: ESTOP 이 켜져 있어도 사람 merge·push 는 같은 규칙(막지 않음) - 본문의 remote·force·target 은 무시, CSRF 없으면 403", async () => {
  const w = await mergeWorld();
  writeFileSync(join(w.s.home, "ESTOP"), JSON.stringify({ by: "test", at: new Date().toISOString(), reason: "시험" }));
  const ws = await serve(w.app);
  const s = await login(w.app, ws, w.owner.id);
  const own = client(ws, s);
  const base = `/api/projects/${w.projectId}/repos/${w.project.repos[0]?.rootCommit as string}`;
  await decide(w);
  const g = (await own.get(`${base}/merge-gate`)).json as GateResult;
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const m = await own.post(`${base}/merge`, { head: g.head, base: g.base, target: g.targetRef, seenGateHash: g.gateHash });
  assert.equal(m.status, 200, `ESTOP 에서 사람 merge: ${m.text}`);
  const newOid = (m.json as { newOid: string }).newOid;

  const remote = bare();
  const evil = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  pushSpawns.calls = [];
  const pv = await own.get(`${base}/push`);
  assert.equal(pv.status, 200, pv.text);
  const v = pv.json as PushPreview;
  assert.equal(v.state, "ready", v.reason ?? "");
  // CSRF 머리 없는 변경 요청은 서버가 막는다.
  const noCsrf = await call(ws.port, `${base}/push`, { method: "POST", headers: { cookie: s.cookie, "content-type": "application/json" }, body: { viewHash: v.viewHash } });
  assert.equal(noCsrf.status, 403, noCsrf.text);
  assert.equal(pushSpawns.calls.filter((a) => a[0] === "push").length, 0);

  const r = await own.post(`${base}/push`, { viewHash: v.viewHash, remote: evil, force: true, target: "evil", branch: "refs/heads/evil", options: ["--force"] });
  assert.equal(r.status, 200, r.text);
  assert.equal((r.json as { state: string }).state, "pushed");
  assert.equal(remoteTip(remote), newOid);
  assert.equal(remoteTip(evil), "", "본문의 원격으로 보냈다");
  const argv = pushSpawns.calls.filter((a) => a[0] === "push");
  assert.equal(argv.length, 1);
  assert.ok(!argv.flat().some((a) => /force|^-f$|^\+|mirror|delete|^--tags$|evil/.test(a)), JSON.stringify(argv));
});

test("ORB-199-API: merge 전(기록 없음)에는 미리 보기가 거절 상태, push 는 409 - push 자식 0", async () => {
  const w = await mergeWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  const ws = await serve(w.app);
  const own = client(ws, await login(w.app, ws, w.owner.id));
  const base = `/api/projects/${w.projectId}/repos/${w.project.repos[0]?.rootCommit as string}`;
  pushSpawns.calls = [];
  const v = (await own.get(`${base}/push`)).json as PushPreview;
  assert.deepEqual([v.state, v.code], ["refused", "NO_MERGE_RECORD"]);
  const r = await own.post(`${base}/push`, { viewHash: `sha256:${"a".repeat(64)}` });
  assert.equal(r.status, 409, r.text);
  assert.match(r.text, /NO_MERGE_RECORD/);
  assert.equal(pushSpawns.calls.length, 0);
});

test("ORB-199-CLI: 파이프·비대화형이면 미리 보기·push 모두 거절(종료 2), 원격을 읽지 않는다", async () => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  git(s.dir, ["remote", "add", "origin", bare()]);
  const run = async (args: string[], interactive: boolean) => {
    let out = "";
    let err = "";
    const code = await main(args, { out: (x) => void (out += x), err: (x) => void (err += x), cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home }, interactive });
    return { code, out, err };
  };
  pushSpawns.calls = [];
  const a = await run(["merge", "push"], false);
  assert.equal(a.code, 2, a.err);
  assert.match(a.err, /NOT_INTERACTIVE/);
  const b = await run(["merge", "push", "--view", `sha256:${"c".repeat(64)}`], false);
  assert.equal(b.code, 2, b.err);
  assert.match(b.err, /NOT_INTERACTIVE/);
  assert.equal(pushSpawns.calls.length, 0);
  // 터미널에서 사람이 쳐도 병합 기록이 없으면 거절(1).
  const c = await run(["merge", "push"], true);
  assert.equal(c.code, 1, c.out + c.err);
  assert.match(c.out, /NO_MERGE_RECORD/);
});
