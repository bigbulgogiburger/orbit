// 정기 점검 — 만들기 검사(cron·고정 정책의 명령만), deps·secrets·docs 결과와 일감(중복 없음), 놓친 실행은 몰아 돌리지 않고 합치기(coalesced),
// custom(정책 명령)은 코드 실행이라 무인 실행 조건을 따른다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { one } from "../../src/core/db.ts";
import { REQUIRED_ADMISSIONS, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createChannel } from "../../src/gateway/store.ts";
import { createRoutine, getRoutine, listWakes, reconcile, setEstop, updateRoutine } from "../../src/heartbeat/index.ts";
import { secretsCheck } from "../../src/heartbeat/routines.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { listWork } from "../../src/org/work.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { policyText, write } from "../runner/helpers.ts";
import { cleanup, client, clock, login, serve } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

const bad = (fn: () => unknown, label: string): void => assert.throws(fn, (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", label);

test("reject: 정기 점검 만들기 - 틀린·오지 않는 cron, 고정 정책에 없는 명령, custom 아닌 점검의 명령, 다른 프로젝트 에이전트는 BAD_INPUT", () => {
  const w = world();
  const base = { projectId: w.project.id, kind: "deps", schedule: "0 9 * * 1" };
  bad(() => createRoutine(w.app, { ...base, schedule: "0 9 * *" }, "t"), "4칸 cron");
  bad(() => createRoutine(w.app, { ...base, schedule: "0 0 30 2 *" }, "t"), "오지 않는 일정");
  bad(() => createRoutine(w.app, { ...base, kind: "shell" }, "t"), "모르는 종류");
  bad(() => createRoutine(w.app, { ...base, command: "test" }, "t"), "deps 에 명령");
  bad(() => createRoutine(w.app, { ...base, kind: "custom", command: "test" }, "t"), "고정 정책 없음 - base 정책의 명령은 안 된다");
  bad(() => createRoutine(w.app, { ...base, kind: "custom", command: "rm -rf /" }, "t"), "임의 셸");
  const other = createProject(w.app, { name: "다른 곳" }, "t");
  const stranger = createAgent(w.app, { name: "stranger", projectId: other.id, role: "lead" }, "t");
  bad(() => createRoutine(w.app, { ...base, agentId: stranger.id }, "t"), "다른 프로젝트 에이전트");
  pinPolicy(w.home, w.root, policyText());
  const r = createRoutine(w.app, { ...base, kind: "custom", command: "test" }, "t");
  assert.deepEqual([r.kind, r.command, r.enabled, r.coalesce], ["custom", "test", true, true]);
});

test("deps·secrets·docs: 문제를 알림으로 남기고 이슈(kind routine)을 만든다 - 같은 문제는 이슈를 또 만들지 않는다", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now, files: { "package.json": "{}\n", "config.txt": `token=ghp_${"a".repeat(36)}\n` } });
  const deps = createRoutine(w.app, { projectId: w.project.id, kind: "deps", schedule: "* * * * *" }, "t");
  const secrets = createRoutine(w.app, { projectId: w.project.id, kind: "secrets", schedule: "* * * * *" }, "t");
  const docs = createRoutine(w.app, { projectId: w.project.id, kind: "docs", schedule: "* * * * *" }, "t");
  c.advance(61_000);
  // 프로젝트당 동시 1 run — 세 점검은 틱마다 하나씩 돈다. 이력 훑기(log)·파일 목록(ls-files)은 데몬 스레드에서 동기로 부르지 않는다(#55).
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  try {
    for (let i = 0; i < 3; i++) await reconcile(w.app);
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(calls.filter((a) => a[0] === "log" || a[0] === "ls-files").map((a) => a.join(" ")), [], "점검이 무거운 git 을 동기로 불렀다");
  const res = (id: string) => getRoutine(w.app, id).lastResult;
  assert.equal(res(deps.id)?.outcome, "problems");
  assert.match(res(deps.id)?.problems[0] ?? "", /잠금 파일/);
  assert.equal(res(secrets.id)?.outcome, "problems");
  assert.match(res(secrets.id)?.problems[0] ?? "", /config\.txt/);
  assert.doesNotMatch(JSON.stringify(res(secrets.id)), /ghp_a/, "비밀 값이 결과에 남았다");
  assert.equal(res(docs.id)?.outcome, "problems");
  assert.match(res(docs.id)?.problems[0] ?? "", /README/);
  const works = listWork(w.app, { projectId: w.project.id, kind: "routine" });
  assert.equal(works.length, 3);
  assert.ok(works.every((x) => x.createdBy === "heartbeat" && x.status === "todo"));
  assert.doesNotMatch(JSON.stringify(listNotifications(w.app, { projectId: w.project.id })), /ghp_a/, "비밀 값이 알림에 남았다");
  // 다음 시각 — 같은 문제는 일감을 또 만들지 않는다.
  c.advance(61_000);
  for (let i = 0; i < 3; i++) await reconcile(w.app);
  assert.equal(listWork(w.app, { projectId: w.project.id, kind: "routine" }).length, 3, "같은 문제로 이슈를 또 만들었다");
});

test("deps·secrets·docs 점검은 데몬 스레드에서 동기 파일·git 을 부르지 않는다 - 점검 실행 부분 소스에 ~Sync( · tryGit( · git( 가 없다(주석도 안 됨, #55)", () => {
  // 비밀 훑기는 파일을 수천 개(최대 32MB) 읽는다 — 동기 읽기로 되돌리면 그동안 데몬이 멈춘다. 행동 시험으로는 git 대기와 구별되지 않아 소스를 본다.
  const src = readFileSync(new URL("../../src/heartbeat/routines.ts", import.meta.url), "utf8");
  const from = src.indexOf("// ── 점검 실행 ──");
  const to = src.indexOf("export async function customCheck");
  assert.ok(from > 0 && to > from, "점검 실행 부분을 찾지 못했다");
  const part = src.slice(from, to);
  assert.match(part, /export async function secretsCheck/);
  assert.deepEqual(part.match(/\b\w+Sync\s*\(|\btryGit\s*\(|\bgit\s*\(/g) ?? [], [], "점검이 동기 파일·git 을 부른다");
});

test("docs: README·CHANGELOG 가 최신 커밋보다 180일 넘게 뒤처지면 문제, 잠금 파일이 맞으면 deps 는 이상 없음", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now, files: { "README.md": "# hi\n", "package.json": "{}\n", "package-lock.json": "{}\n" } });
  // 오래된 README 위에 1년 뒤 커밋 하나(날짜를 정해서).
  write(w.dir, { "src.txt": "new\n" });
  const env = { ...process.env, GIT_AUTHOR_DATE: "2030-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z" };
  for (const args of [["add", "-A"], ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "later"]]) {
    assert.equal(spawnSync("git", args, { cwd: w.dir, env }).status, 0);
  }
  const docs = createRoutine(w.app, { projectId: w.project.id, kind: "docs", schedule: "* * * * *" }, "t");
  const deps = createRoutine(w.app, { projectId: w.project.id, kind: "deps", schedule: "* * * * *" }, "t");
  c.advance(61_000);
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  try {
    await reconcile(w.app);
    await reconcile(w.app);
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(calls.filter((a) => a[0] === "log").map((a) => a.join(" ")), [], "파일 마지막 수정 시각(log -- 파일)을 동기로 물었다");
  assert.match(getRoutine(w.app, docs.id).lastResult?.problems.join(" ") ?? "", /README\.md 가 최신 커밋보다 \d+일 뒤처졌어요/);
  assert.deepEqual([getRoutine(w.app, deps.id).lastResult?.outcome, getRoutine(w.app, deps.id).lastResult?.problems], ["ok", []]);
});

test("놓친 실행은 몰아 돌리지 않는다 - 앞 wake 가 대기 중이면 합치고(coalesced+1), 합치기를 끄면 겹침으로 건너뛰며, 다음 시각은 늘 지금 뒤다", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now });
  const merge = createRoutine(w.app, { projectId: w.project.id, kind: "docs", schedule: "*/5 * * * *" }, "t");
  const solo = createRoutine(w.app, { projectId: w.project.id, kind: "deps", schedule: "*/5 * * * *", coalesce: false }, "t");
  setEstop(w.app, { on: true, by: "t" }); // 집지 못하게 해 대기를 만든다
  c.advance(6 * 60_000);
  await reconcile(w.app);
  c.advance(3 * 3600_000); // 세 시간을 놓쳤다
  await reconcile(w.app);
  const mine = (id: string) => listWakes(w.app).filter((x) => x.target.routineId === id);
  assert.deepEqual(mine(merge.id).map((x) => [x.status, x.coalesced]), [["coalesced", 0], ["queued", 1]], "놓친 시각을 몰아서 쌓았다");
  assert.deepEqual(mine(solo.id).map((x) => [x.status, x.skipReason]), [["skipped", "overlap"], ["queued", null]]);
  const next = Date.parse(getRoutine(w.app, merge.id).nextAt ?? "");
  assert.ok(next > c.now().getTime() && next <= c.now().getTime() + 5 * 60_000, "다음 시각이 지금 뒤가 아니다");
  setEstop(w.app, { on: false, by: "t" });
  await reconcile(w.app);
  await reconcile(w.app);
  assert.equal(mine(merge.id).filter((x) => x.status === "done").length, 1, "합친 실행이 한 번이 아니다");
  assert.equal(mine(solo.id).filter((x) => x.status === "done").length, 1);
  // 껐다 켜면 놓친 시각을 버리고 지금 뒤로 다시 잡는다.
  updateRoutine(w.app, merge.id, { enabled: false }, "t");
  c.advance(24 * 3600_000);
  const on = updateRoutine(w.app, merge.id, { enabled: true }, "t");
  assert.ok(Date.parse(on.nextAt ?? "") > c.now().getTime());
});

test("custom(정책 명령): 무인 실행 조건이 없으면 건너뛰고(no_isolated_executor) 알림, 허용 카드를 적용하면 임시 worktree 에서 고정 정책의 명령을 돈다", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now });
  pinPolicy(w.home, w.root, policyText());
  const r = createRoutine(w.app, { projectId: w.project.id, kind: "custom", command: "test", schedule: "* * * * *" }, "t");
  c.advance(61_000);
  await reconcile(w.app);
  const [first] = listWakes(w.app);
  assert.deepEqual([first?.status, first?.skipReason], ["skipped", "no_isolated_executor"]);
  assert.ok(listNotifications(w.app, { projectId: w.project.id }).some((x) => x.kind === "heartbeat.routine" && x.severity === "warn"));
  unattendedCard(w);
  c.advance(61_000);
  // 임시 worktree 쓰기는 동기로 끝내 종료 처리와 경합하지 않는다(#79 R3).
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  let t;
  try {
    t = await reconcile(w.app);
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(t.results.map((x) => [x.work, x.status, x.reason]), [["routine", "done", "ok"]], JSON.stringify(t));
  assert.match(getRoutine(w.app, r.id).lastResult?.summary ?? "", /test: 종료 코드 0/);
  assert.deepEqual(calls.filter((a) => a[0] === "worktree").map((a) => a.slice(0, 2).join(" ")), ["worktree add", "worktree remove", "worktree prune"], "정기 점검의 worktree 쓰기가 동기가 아니다");
});

test("RVP13-3 a custom routine masks registered channel values before saving and listing its notification", async () => {
  const c = clock(new Date());
  const token = "1234567890:MockRoutineChannelSecretABCDEFG12345";
  const w = world({ now: c.now, files: {
    "routine.mjs": `if (process.env.ORBIT_TG) throw new Error("channel environment escaped");\nconsole.error("routine diagnostic " + ${JSON.stringify(token)});\n`,
  } });
  w.app.env.ORBIT_TG = token;
  createChannel(w.app, { kind: "telegram", name: "routine fixture", config: { chatId: "123" }, secretEnv: "ORBIT_TG" }, "test");
  pinPolicy(w.home, w.root, policyText({ commands: [{ name: "diagnose", run: "node routine.mjs", report: "tap" }] }));
  unattendedCard(w);
  const routine = createRoutine(w.app, { projectId: w.project.id, kind: "custom", command: "diagnose", schedule: "* * * * *" }, "test");
  c.advance(61_000);
  await reconcile(w.app);
  assert.equal(getRoutine(w.app, routine.id).lastResult?.outcome, "ok");
  const row = one<{ body: string }>(w.app.db, "SELECT body FROM notifications WHERE kind = 'heartbeat.routine' AND project_id = ?", w.project.id);
  assert.ok(row);
  assert.equal(row.body.includes(token), false);
  assert.match(row.body, /routine diagnostic \*\*\*/);
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const list = await o.get(`/api/notifications?projectId=${w.project.id}`);
  assert.equal(list.status, 200);
  assert.equal(list.text.includes(token), false);
  assert.match(list.text, /routine diagnostic \*\*\*/);
});

test("reject: 비밀 스캔은 토큰 모양의 파일 이름도 가린다 - 결과·이슈·알림에 이름 속 토큰이 남지 않는다(Codex r1)", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const tokenName = `ghp_${"b".repeat(36)}.txt`;
  const w = world({ now: c.now, files: { [tokenName]: `token=ghp_${"a".repeat(36)}
` } });
  const secrets = createRoutine(w.app, { projectId: w.project.id, kind: "secrets", schedule: "* * * * *" }, "t");
  c.advance(61_000);
  await reconcile(w.app);
  const last = getRoutine(w.app, secrets.id).lastResult;
  assert.equal(last?.outcome, "problems");
  const leaks = [JSON.stringify(last), JSON.stringify(listWork(w.app, { projectId: w.project.id, kind: "routine" })), JSON.stringify(listNotifications(w.app, { projectId: w.project.id }))];
  for (const t of leaks) assert.doesNotMatch(t, /ghp_b/, "파일 이름 속 토큰이 남았다");
});

test("reject: 비밀 스캔의 git 오류 글도 이 PC 의 비밀 값까지 가린 뒤에 자른다 - 200자 경계에 걸친 비밀 조각이 남지 않는다(Codex r4)", async () => {
  const w = world();
  const secret = `plain-secret-${"q".repeat(30)}`;
  // ls-files 가 설정 값을 오류 글에 그대로 적는다 — 값의 앞 140자 뒤에 비밀이 오게 해 200자 절단 경계에 걸치게 한다.
  const r = spawnSync("git", ["-C", w.dir, "config", "index.threads", `${"x".repeat(140)}${secret}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = await secretsCheck(w.dir, [secret]);
  assert.equal(out.outcome, "error", JSON.stringify(out));
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, /plain-secret/, "잘린 비밀 조각이 남았다");
});


test("reject: ORB95 r6 A reconcile masks routine details before notification storage without changing outcome", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now, files: { "README.md": "readme\n", "CHANGELOG.md": "history\n" } });
  const part = "CHANGELOG.md";
  w.app.env = { ...w.app.env, ORBIT_TEST_TOKEN: `prefix-${part}-unseen-tail` };
  const r = createRoutine(w.app, { projectId: w.project.id, kind: "docs", schedule: "* * * * *" }, "test");
  c.advance(61_000);
  await reconcile(w.app);
  assert.equal(getRoutine(w.app, r.id).lastResult?.outcome, "ok");
  const notes = listNotifications(w.app, { projectId: w.project.id });
  assert.ok(notes.length > 0);
  assert.equal(JSON.stringify(notes).includes(part), false);
  assert.ok(JSON.stringify(notes).includes("***"));
});
