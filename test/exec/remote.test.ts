// 실행 장소의 남은 한계(#41) - ssh 위임 연결을 원격에서. PATH 의 가짜 docker·ssh(fake-exec.mjs)로 처음부터 끝까지.
//  · ssh 위임: 두뇌 프로필의 location 이 ssh 장소면 위임이 원격 worktree 에서 두뇌를 돌리고 바뀐 것을 후보 작업공간으로 가져와 후보 커밋·이 PC 검사·카드까지 간다.
//  · 막혀야 하는 것(reject:): 원격 고장(255)·원격 무응답·원격에 base 없음·패치 상한·두뇌 시간 초과 - 모두 HOLD + 사람이 보는 이유, 후보 커밋·영수증 없음, 원격 worktree 는 지운다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type BrainProfile, mustHold, runBrain, saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { delegate } from "../../src/delegate/index.ts";
import { SSH_LIMITS, createLocation, runOnSsh } from "../../src/exec/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addRepo } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { commonDir, git, gitSpawns } from "../../src/runner/git.ts";
import { loadReceipts, storeFor } from "../../src/runner/store.ts";
import { cleanupAll, commit, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { type FakeBin, fakeBin, fakeBrainOnPath } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
const LIMITS = { ...SSH_LIMITS };
after(() => {
  Object.assign(SSH_LIMITS, LIMITS);
  for (const d of dbs.splice(0)) d.close();
  cleanupAll();
});

function appWith(env: NodeJS.ProcessEnv, home = tmp("orbit-remote-home-")): App {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home, db, env });
  bootstrap(app);
  return app;
}

const brain = (o: Partial<BrainProfile>): BrainProfile => ({
  name: "t",
  kind: "claude-code",
  label: "t",
  model: null,
  cli: null,
  envAllow: [],
  permission: "workspace-write",
  timeoutSec: 60,
  inactivitySec: 30,
  location: "local",
  options: {},
  builtin: false,
  ...o,
});

const REMOTE = "/srv/orbit-remote";
const ROOT = `${REMOTE}/repo`;

/** 이 PC 저장소(정책·TAP 통과) + 원격 흉내(같은 저장소 clone, /srv/orbit-remote 로 보이게) + ssh 장소 far + 그 장소에서 도는 두뇌의 담당 에이전트. */
function sshDelegateWorld(o: { fail?: boolean; failOn?: string; hangOn?: string; brainCli?: string } = {}) {
  const bin = fakeBin(["ssh"]);
  fakeBrainOnPath(bin.dir);
  const { dir: local } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, { "README.md": "# 원격 시험\n" }));
  const remoteTop = tmp("orbit-remote-top-");
  git(remoteTop, ["clone", "-q", local, join(remoteTop, "repo")]);
  bin.set({ ssh: { map: [[REMOTE, remoteTop]], fail: o.fail === true, ...(o.failOn ? { failOn: o.failOn } : {}), ...(o.hangOn ? { hangOn: o.hangOn } : {}) } });
  const app = appWith(bin.env());
  const project = addRepo(app, { repoDir: local, actor: "test" });
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", user: "dev", remoteRoot: ROOT } }, "test");
  saveBrain(app, { name: "far-claude", kind: "claude-code", cli: o.brainCli ?? "fake-claude", location: "far" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-far", projectId: project.id, role: "lead", brain: "far-claude", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  const work = createWork(app, { projectId: project.id, title: "원격에서 한 줄", body: "MODE=ok" }, "test");
  return { bin, app, local, remote: join(remoteTop, "repo"), remoteTop, project, work };
}

const sshCalls = (bin: FakeBin) => bin.calls().filter((c) => c.tool === "ssh" && c.argv[0] !== "-V");
const remoteWords = (c: { argv: string[] }) => c.argv.slice(c.argv.indexOf("--") + 1);
const remoteWorktrees = (remote: string) => git(remote, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length;
const receiptsOf = (dir: string) => loadReceipts(storeFor(commonDir(dir))).receipts;
const orbitWt = (remote: string): string[] => (existsSync(join(remote, ".orbit-wt")) ? readdirSync(join(remote, ".orbit-wt")) : []);

// ── ssh 위임 ────────────────────────────────────────────

test("ssh 위임: 모델 프로필의 location 이 ssh 장소면 원격 worktree 에서 모델이 돌고, 바뀐 것이 후보 커밋·이 PC 검사·결정 카드까지 간다 - 원격 worktree 는 지운다", async () => {
  const w = sshDelegateWorld();
  const base = git(w.local, ["rev-parse", "main"]).trim();
  // 이 PC 쪽 무거운 읽기는 비동기다. 패치 적용과 직후 파일 목록 기록, 후보 쓰기는 동기로 끝낸다(#79 R3).
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  let r;
  try {
    r = await delegate(w.app, { workItemId: w.work.id, actor: "test", trigger: "human" });
  } finally {
    gitSpawns.sync = null;
  }
  assert.equal(r.outcome, "candidate", `${r.outcome} ${r.hold ?? ""}`);
  assert.deepEqual(sync.filter((a) => ["status", "diff", "patch-id"].includes(a[0] ?? "") && !(a[0] === "diff" && a[1] === "--cached" && a[2] === "--name-only")).map((a) => a.slice(0, 3).join(" ")), [], "ssh 위임이 무거운 읽기를 동기로 불렀다");
  assert.ok(sync.some(a => a[0] === "apply" && a[1] === "--index"), "패치 적용이 동기가 아니다");
  assert.ok(sync.some(a => a[0] === "diff" && a[1] === "--cached" && a[2] === "--name-only"), "패치 직후 파일 목록이 같은 동기 구간에 없다");
  assert.equal(r.workStatus, "in_review");
  const run = getRun(w.app, r.runId);
  assert.equal(run.refs.brainLocation, "far", "모델이 돈 장소를 run 에 남기지 않았다");
  const cand = String(run.refs.commit);
  assert.equal(git(w.local, ["rev-parse", `${cand}^`]).trim(), base, "후보는 base 바로 위");
  // 원격 두뇌가 쓴 파일이 후보에 들어 있다(원격에서 지시를 받았다).
  const seen = JSON.parse(git(w.local, ["show", `${cand}:seen.json`])) as { stdin: string };
  assert.match(seen.stdin, /MODE=ok/, "지시가 원격 모델까지 가지 않았다");
  // 검사는 이 PC 후보에서(ssh 는 격리 아님) - 영수증은 후보 커밋을 가리키고 통과.
  const rc = receiptsOf(w.local).find((x) => x.id === (run.refs.receiptIds as string[])[0]);
  assert.equal(rc?.subject.commit, cand);
  assert.equal(rc?.result, "passed");
  assert.equal((run.refs.cardIds as string[]).length, 1);
  // 원격 단계: base 확인 → worktree 자리 비었나(#60) → worktree → 두뇌 → 모으기 → 패치 → 지우기. 모두 BatchMode, 원격 셸이 해석할 글자 없음.
  const calls = sshCalls(w.bin);
  const step = (c: { argv: string[] }): string | undefined => {
    const words = remoteWords(c);
    if (words[0] === "env") return "brain";
    if (words[0] === "test") return "free?";
    return words.slice(3).find((x) => ["cat-file", "worktree", "add", "diff"].includes(x));
  };
  assert.deepEqual(calls.map(step), ["cat-file", "free?", "worktree", "brain", "add", "diff", "worktree"]);
  for (const c of calls) assert.deepEqual(c.argv.slice(0, 3), ["-o", "BatchMode=yes", "-T"], "BatchMode 없이 ssh 를 불렀다");
  // 두뇌 단계를 포함한 모든 ssh 가 agent·X11·포트 되돌리기를 끈다 - 원격 두뇌가 이 PC 의 열쇠·포트로 거꾸로 닿지 못하게.
  for (const c of calls) assert.deepEqual(c.argv.slice(3, 9), ["-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes"], `거꾸로 닿는 길을 끄지 않은 ssh: ${remoteWords(c).slice(0, 2).join(" ")}`);
  assert.ok(calls.some((c) => remoteWords(c).join(" ").startsWith(`env -C ${ROOT}/.orbit-wt/${r.runId} fake-claude`)), "모델이 이 run 의 원격 worktree 에서 돌지 않았다");
  assert.equal(remoteWorktrees(w.remote), 1, "원격 worktree 가 남았다");
  assert.deepEqual(orbitWt(w.remote), [], "원격 .orbit-wt 에 무언가 남았다");
});

test("reject: ssh 위임 - 원격 연결 실패(255)는 장소 고장으로 HOLD(이슈는 할 일로), 원격에 base 없음은 사람이 봐야 하는 HOLD(막힘) - 후보 커밋·검사 기록 없음", async () => {
  const down = sshDelegateWorld({ fail: true });
  const r1 = await delegate(down.app, { workItemId: down.work.id, actor: "test", trigger: "human" });
  assert.equal(r1.status, "held");
  assert.equal(r1.outcome, "brain:unavailable", `${r1.outcome} ${r1.hold ?? ""}`);
  assert.match(r1.hold ?? "", /실행 환경 고장/, "사람이 보는 이유에 실행 환경 고장이 없다"); // ORB-432: '장소' → '실행 환경'
  assert.equal(r1.workStatus, "todo", "다시 해 볼 만한 고장인데 이슈를 막았다");
  assert.equal(r1.refs.commit, undefined);
  assert.deepEqual(receiptsOf(down.local), []);

  const w = sshDelegateWorld();
  commit(w.local, { "only-here.txt": "x\n" }, "이 PC 에만 있는 커밋"); // 원격 clone 에는 없는 base
  const r2 = await delegate(w.app, { workItemId: w.work.id, actor: "test", trigger: "human" });
  assert.equal(r2.status, "held");
  assert.equal(r2.outcome, "brain:failed", `${r2.outcome} ${r2.hold ?? ""}`);
  assert.match(r2.hold ?? "", /원격 저장소에 base 가 없어요/);
  assert.equal(r2.workStatus, "blocked", "사람이 원격을 고쳐야 하는데 할 일로 되돌렸다");
  assert.equal(r2.refs.commit, undefined);
  assert.equal(sshCalls(w.bin).some((c) => remoteWords(c).includes("worktree")), false, "base 없이 원격 worktree 를 만들었다");
  assert.equal(sshCalls(w.bin).some((c) => remoteWords(c)[0] === "env"), false, "base 없이 모델을 띄웠다");
});

test("reject: ssh 위임 - 원격 변경이 패치 상한을 넘으면 잘린 변경을 옮기지 않고 HOLD, 원격 worktree 는 그래도 지운다", async () => {
  const w = sshDelegateWorld();
  SSH_LIMITS.patchBytes = 16;
  try {
    const r = await delegate(w.app, { workItemId: w.work.id, actor: "test", trigger: "human" });
    assert.equal(r.status, "held");
    assert.match(r.hold ?? "", /바이트를 넘어요/, `${r.outcome} ${r.hold ?? ""}`);
    assert.equal(r.refs.commit, undefined, "잘린 변경으로 후보를 만들었다");
    assert.equal(getWork(w.app, w.work.id).status, "blocked");
  } finally {
    SSH_LIMITS.patchBytes = LIMITS.patchBytes;
  }
  assert.equal(remoteWorktrees(w.remote), 1, "원격 worktree 가 남았다");
});

/** runOnSsh 용 - 후보 폴더(이 PC worktree)와 원격 흉내. */
function sshCandWorld(o: { hangOn?: string; failOn?: string; hangAfter?: string; lockAfterAdd?: boolean } = {}) {
  const bin = fakeBin(["ssh"]);
  fakeBrainOnPath(bin.dir);
  const { dir: local, head: base } = initRepo({ "a.txt": "a\n", "sub/b.txt": "b\n" });
  const remoteTop = tmp("orbit-remote-top-");
  git(remoteTop, ["clone", "-q", local, join(remoteTop, "repo")]);
  const ready = join(bin.dir, "worktree-ready");
  bin.set({ ssh: { map: [[REMOTE, remoteTop]], ...(o.hangOn ? { hangOn: o.hangOn, hangOnReadyFile: ready } : {}), ...(o.failOn ? { failOn: o.failOn } : {}), ...(o.hangAfter ? { hangAfter: o.hangAfter, hangAfterReadyFile: ready } : {}), ...(o.lockAfterAdd ? { lockAfterAdd: true } : {}) } });
  const cand = join(tmp("orbit-remote-cand-"), "run-1");
  git(local, ["worktree", "add", "--detach", "--quiet", cand, base]);
  const app = appWith(bin.env());
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", remoteRoot: ROOT } }, "test");
  return { bin, app, base, cand, remote: join(remoteTop, "repo"), remoteTop, ready };
}

test("reject: ssh - 원격이 답하지 않으면(단계 시간 초과) 장소 고장 HOLD, 모델이 시간 초과로 끊기면 원격이 멈췄는지 모름(HOLD) - 둘 다 원격 worktree 는 지운다", async () => {
  const w = sshCandWorld({ hangOn: "cat-file" });
  SSH_LIMITS.stepTimeoutSec = 2;
  try {
    const r = await runOnSsh(w.app, { location: "far", runId: "run-1", base: w.base, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
    assert.deepEqual([r.outcome, r.infraFailed], ["hold", true], JSON.stringify(r));
    assert.match(r.reason ?? "", /답하지 않았어요/);
    assert.equal(r.brain, null, "원격이 답하지 않는데 모델을 띄웠다");
  } finally {
    SSH_LIMITS.stepTimeoutSec = LIMITS.stepTimeoutSec;
  }
  const h = sshCandWorld();
  const r = await runOnSsh(h.app, { location: "far", runId: "run-1", base: h.base, candidateDir: h.cand, profile: brain({ cli: "fake-claude", timeoutSec: 3, inactivitySec: 3 }), task: { prompt: "MODE=hang" } });
  assert.equal(r.outcome, "hold");
  assert.ok(r.brain !== null && ["timeout", "inactivity"].includes(r.brain.outcome), JSON.stringify(r.brain?.outcome));
  assert.equal(r.brain?.providerStopped, "unknown", "ssh 를 끊어 끝냈는데 원격이 멈춘 것으로 보았다");
  assert.equal(mustHold(r.brain as never), true);
  assert.equal(git(h.cand, ["status", "--porcelain"]).trim(), "", "끊긴 모델의 변경이 옮겨졌다");
  assert.equal(r.cleaned, true);
  assert.equal(remoteWorktrees(h.remote), 1, "끊긴 run 의 원격 worktree 가 남았다");
});

test("reject: ssh - 원격 worktree 만들기가 장소 고장(시간 초과)으로 끝나면 이번 run 이 만든 것은 지우되 깨끗하다고 하지 않는다(늦게 생기거나 잠긴 관리 항목이 남을 수 있다) · 이미 있던 자리는 쓰지도 지우지도 않는다(#60)", async () => {
  const run = (w: ReturnType<typeof sshCandWorld>, timeoutSec = LIMITS.stepTimeoutSec) => {
    SSH_LIMITS.stepTimeoutSec = timeoutSec;
    return runOnSsh(w.app, { location: "far", runId: "run-1", base: w.base, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
  };
  const leftDir = (w: ReturnType<typeof sshCandWorld>) => existsSync(join(w.remote, ".orbit-wt", "run-1"));
  const doubt = (notes: readonly string[]) => notes.some((x) => x.includes("남았는지 알 수 없어요"));
  // 실제 Git 생성과 선택한 잠금이 끝날 시간을 준다. 가짜 ssh 는 그 뒤에도 계속 응답하지 않는다.
  const worktreeTimeoutSec = 8;
  try {
    // 원격 git 은 worktree 를 만들었지만 ssh 가 답하지 않는다 → 장소 고장 HOLD, 지우지만 확인할 수 없다고 알린다.
    const late = sshCandWorld({ hangAfter: "add" });
    const r = await run(late, worktreeTimeoutSec);
    assert.ok(existsSync(late.ready), "시험 전제: 원격 git 이 worktree 를 만든 뒤 ssh 가 응답 없이 멈춰야 한다");
    assert.deepEqual([r.outcome, r.infraFailed, r.brain], ["hold", true, null], JSON.stringify(r));
    assert.match(r.reason ?? "", /답하지 않았어요/);
    assert.equal(remoteWorktrees(late.remote), 1, "만들다 끊긴 원격 worktree 가 남았다");
    assert.equal(leftDir(late), false, "만들다 끊긴 원격 worktree 폴더가 남았다");
    assert.equal(r.cleaned, false, "만들기가 끊겼는데 깨끗하다고 했다");
    assert.ok(doubt(r.notes) && r.notes.some((x) => x.includes("있던 것은 지웠어요")), JSON.stringify(r.notes));

    // 원격이 아직 아무것도 만들지 않았다(늦게 만들 수 있다) → 지금 없다고 깨끗하다고 하지 않는다.
    // 앞 단계(커밋 확인·자리 확인)가 시험이 몰릴 때 먼저 시간 초과로 끝나면 아무것도 안 만든 '깨끗함'이 맞는 답이 된다 -
    // 위 장면과 같은 상한을 주고, 정말 만들기 단계에서 멈췄는지 먼저 확인한다(게이트 #410-411 4·5회차).
    const none = sshCandWorld({ hangOn: "add" });
    const n = await run(none, worktreeTimeoutSec);
    assert.ok(existsSync(none.ready), "시험 전제: 원격이 아무것도 만들기 전에 worktree 만들기 명령에서 ssh 가 응답 없이 멈춰야 한다");
    assert.deepEqual([n.outcome, n.infraFailed], ["hold", true]);
    assert.match(n.reason ?? "", /답하지 않았어요/, "만들기 명령의 무응답(시간 초과)으로 끝나야 한다");
    assert.equal(n.cleaned, false, "원격 git 이 늦게 만들 수 있는데 깨끗하다고 했다");
    assert.ok(doubt(n.notes) && !n.notes.some((x) => x.includes("있던 것은 지웠어요")), JSON.stringify(n.notes));

    // 만들다 죽은 git 은 worktree 를 잠근 채(initializing) 남긴다 - 그것도 지운다.
    const half = sshCandWorld({ hangAfter: "add", lockAfterAdd: true });
    const hr = await run(half, worktreeTimeoutSec);
    assert.ok(existsSync(half.ready), "시험 전제: worktree 를 만들고 initializing 잠금을 건 뒤 ssh 가 응답 없이 멈춰야 한다");
    assert.equal(hr.outcome, "hold");
    assert.match(hr.reason ?? "", /답하지 않았어요/);
    assert.equal(remoteWorktrees(half.remote), 1, `잠긴 채 남은 원격 worktree 를 지우지 못했다 ${JSON.stringify(hr.notes)}`);
    assert.equal(leftDir(half), false);

    // 이미 있던 자리(우리가 만들지 않은 잠긴 worktree) → 만들기 전에 멈춘다(사람이 볼 HOLD). 시간 초과를 유도하지 않는 대조다.
    const taken = sshCandWorld();
    const planted = join(taken.remote, ".orbit-wt", "run-1");
    git(taken.remote, ["worktree", "add", "--detach", "--quiet", planted, taken.base]);
    git(taken.remote, ["worktree", "lock", planted]);
    writeFileSync(join(planted, "keep.txt"), "심어 둔 것");
    const t = await run(taken);
    assert.deepEqual([t.outcome, t.infraFailed], ["hold", false], JSON.stringify(t));
    assert.match(t.reason ?? "", /자리가 이미 있거나 확인하지 못했어요/);
    assert.equal(readFileSync(join(planted, "keep.txt"), "utf8"), "심어 둔 것", "우리가 만들지 않은 자리를 지웠다");
    const words = sshCalls(taken.bin).map(remoteWords);
    assert.equal(words.some((c) => c.includes("add") || c.includes("remove")), false, `이미 있던 자리에 만들거나 지우러 갔다 ${JSON.stringify(words)}`);
    assert.equal(t.cleaned, true);
  } finally {
    SSH_LIMITS.stepTimeoutSec = LIMITS.stepTimeoutSec;
  }
});


test("reject: ssh - 작업 폴더가 저장소 맨 위가 아니면(하위 폴더) 원격에 손대지 않고 HOLD - 바깥 저장소의 변경·경로가 섞이지 않게", async () => {
  const w = sshCandWorld();
  const r = await runBrain(w.app, brain({ cli: "fake-claude", location: "far" }), { prompt: "MODE=ok", cwd: join(w.cand, "sub") });
  assert.equal(mustHold(r), true);
  assert.match(r.error ?? "", /맨 위에서만/);
  assert.equal(sshCalls(w.bin).length, 0, "하위 폴더인데 원격을 불렀다");
  // 대조: 맨 위에서는 돈다.
  const ok = await runBrain(w.app, brain({ cli: "fake-claude", location: "far" }), { prompt: "MODE=ok", cwd: w.cand });
  assert.equal(ok.outcome, "completed", `${ok.error}`);
});
