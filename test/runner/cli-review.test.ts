// orbit review (ORB-13) CLI 시험 - 종료 코드·출력·JSON. 가짜 에이전트(fake-agent.mjs)를 agents.json 으로 연결한다.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { EXIT, main } from "../../src/cli/main.ts";
import { CODEX_WEAK_ISOLATION } from "../../src/brains/types.ts";
import { readContext } from "../../src/runner/context.ts";
import { saveResolution } from "../../src/runner/resolutions.ts";
import { loadReviews } from "../../src/runner/store.ts";
import { type AgentSetup, cleanupAll, commit, initRepo, projectFiles, tapScript, tmp, writeAgents } from "./helpers.ts";
import { writeCodexReview } from "./codex-review-fixture.ts";

after(cleanupAll);

type Run = { code: number; out: string; err: string };

async function orbit(args: string[], cwd: string, home: string): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd, env: { ...process.env, ORBIT_HOME: home } });
  return { code, out: out.join(""), err: err.join("") };
}

type Project = { dir: string; home: string; base: string; head: string };

function project(mode: string, agent: AgentSetup = {}): Project {
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const head = commit(dir, { "x.txt": "y\n" }, "change");
  const home = tmp("orbit-home-");
  writeAgents(home, mode, agent);
  return { dir, home, base, head };
}

async function approved(mode: string, agent: AgentSetup = {}): Promise<Project> {
  const p = project(mode, agent);
  await orbit(["repo", "add"], p.dir, p.home);
  return p;
}

test("review run(지적 없음): 종료 0, 라벨에 승인 아님, 통과라는 말이 없고 JSON 에 상태가 든다", async () => {
  const p = await approved("clean");
  const run = await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(run.code, EXIT.ok, run.err);
  assert.match(run.out, /\[지적 없음 · 승인 아님\]/);
  assert.match(run.out, /승인이나 통과가 아니에요/);
  assert.equal(/\[통과\]/.test(run.out), false);
  const json = await orbit(["review", "run", "--base", p.base, "--head", p.head, "--json"], p.dir, p.home);
  const j = JSON.parse(json.out) as { outcome: string; status: string; state: string; findings: unknown[] };
  assert.equal(j.outcome, "review");
  assert.equal(j.status, "succeeded");
  assert.equal(j.state, "NO_FINDINGS");
  assert.deepEqual(j.findings, []);
});

test("review run(지적 있음): 종료 0 이고 필수·제안 지적을 한 줄씩 보인다", async () => {
  const p = await approved("findings");
  const run = await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(run.code, EXIT.ok, run.err);
  assert.match(run.out, /^\[지적\]/);
  assert.match(run.out, /지적 2개 \(필수 1개 열림\)/);
  assert.match(run.out, /f1 \[필수\] null 검사가 빠졌다/);
  assert.match(run.out, /f2 \[제안\]/);
});

test("ORB89 r4: CLI review run 은 실행 당시 unelevated 경고를 한 줄 출력하고 기본 프로필에는 출력하지 않는다", async () => {
  for (const weak of [true, false]) {
    const p = await approved("clean");
    writeCodexReview(p.home, weak, weak);
    const args = ["review", "run", "--base", p.base, "--head", p.head];
    const run = await orbit(args, p.dir, p.home);
    assert.equal(run.code, EXIT.ok, run.err);
    assert.equal(run.out.split("\n").filter((line) => line.includes(CODEX_WEAK_ISOLATION)).length, weak ? 1 : 0, run.out);
    writeCodexReview(p.home, weak, weak);
    const json = await orbit([...args, "--json"], p.dir, p.home);
    assert.equal(json.code, EXIT.ok, json.err);
    const result = JSON.parse(json.out) as { execution?: { windowsSandbox: string; isolationWarning: string } };
    assert.deepEqual(result.execution, weak ? { windowsSandbox: "unelevated", isolationWarning: CODEX_WEAK_ISOLATION } : undefined);
  }
});

test("review run(해석 실패·미실행)은 종료 1 이고 사유를 보인다", async () => {
  const bad = await approved("prose");
  const a = await orbit(["review", "run", "--base", bad.base, "--head", bad.head], bad.dir, bad.home);
  assert.equal(a.code, EXIT.notPass);
  assert.match(a.out, /\[실패·중단\]/);
  assert.match(a.out, /답을 읽지 못했어요/);
  const none = await approved("clean", { cli: "orbit-no-such-agent-xyz" });
  const b = await orbit(["review", "run", "--base", none.base, "--head", none.head], none.dir, none.home);
  assert.equal(b.code, EXIT.notPass);
  assert.match(b.out, /\[미실행\]/);
  assert.match(b.out, /찾지 못했어요/);
});

test("review run 거절: 승인 안 됨·모르는 에이전트·틀린 agents.json 은 종료 2", async () => {
  const p = project("clean");
  const a = await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(a.code, EXIT.refused);
  assert.match(a.err, /NOT_APPROVED/);
  await orbit(["repo", "add"], p.dir, p.home);
  const b = await orbit(["review", "run", "--agent", "nope", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(b.code, EXIT.refused);
  assert.match(b.err, /UNKNOWN_AGENT/);
  writeFileSync(join(p.home, "agents.json"), "{ not json");
  const c = await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(c.code, EXIT.refused);
  assert.match(c.err, /BAD_AGENTS/);
  const d = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(d.code, EXIT.refused);
  assert.match(d.err, /BAD_AGENTS/);
});

test("review status: 기록 없으면 [미실행] 1 → 지적 없음이면 0(승인 아님) → 지적 있으면 1 → 새 커밋 뒤 [오래됨] 1", async () => {
  const p = await approved("clean");
  const none = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(none.code, EXIT.notPass);
  assert.match(none.out, /\[미실행\]/);

  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  const clean = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(clean.code, EXIT.ok);
  assert.match(clean.out, /\[지적 없음 · 승인 아님\]/);
  assert.match(clean.out, /승인이나 통과가 아니에요/);

  // 에이전트 설정을 바꾸면 지침 지문이 달라져 앞 기록은 이 에이전트 기준으로 오래됨이다.
  writeAgents(p.home, "findings", { name: "fake" });
  const stale = await orbit(["review", "status", "--base", p.base, "--head", p.head, "--json"], p.dir, p.home);
  assert.equal(stale.code, EXIT.notPass);
  assert.equal((JSON.parse(stale.out) as { staleReason: string }).staleReason, "STALE_INSTRUCTIONS");
  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  const found = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(found.code, EXIT.notPass);
  assert.match(found.out, /\[지적\]/);

  const head2 = commit(p.dir, { "z.txt": "z\n" }, "more");
  const old = await orbit(["review", "status", "--base", p.base, "--head", head2, "--json"], p.dir, p.home);
  assert.equal(old.code, EXIT.notPass);
  const j = JSON.parse(old.out) as { state: string; staleReason: string };
  assert.equal(j.state, "STALE");
  assert.equal(j.staleReason, "STALE_TREE");
});

test("review status: 사람이 처리한 필수 지적은 열림으로 세지 않는다(머지 게이트·결정 카드와 같은 기준) - 신원 확인 안 된 처리는 세지 않는다", async () => {
  const p = await approved("findings");
  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  const before = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.match(before.out, /지적 2개 \(필수 1개 열림\)/);
  const read = (await readContext({ repoDir: p.dir, home: p.home, base: p.base, head: p.head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("unreachable");
  const rv = loadReviews(read.ctx.store).reviews[0];
  assert.ok(rv !== undefined);
  saveResolution(read.ctx.store, { schemaVersion: 0, reviewId: rv.id, findingId: "f1", resolution: { kind: "fixed", reason: "고쳤다" }, by: { name: "사람", identityVerified: true }, at: new Date().toISOString() });
  const after = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.match(after.out, /지적 2개 \(필수 0개 열림\)/, "처리한 필수 지적을 열림으로 셌다");
  writeFileSync(join(read.ctx.store.dir, "resolutions", "x.y.json"), "{ 망가짐");
  const broken = await orbit(["review", "status", "--base", p.base, "--head", p.head, "--json"], p.dir, p.home);
  assert.deepEqual((JSON.parse(broken.out) as { invalidResolutions: string[] }).invalidResolutions, ["x.y.json"], "읽지 못한 처리 기록을 숨겼다");

  const q = await approved("findings");
  await orbit(["review", "run", "--base", q.base, "--head", q.head], q.dir, q.home);
  const qr = (await readContext({ repoDir: q.dir, home: q.home, base: q.base, head: q.head }));
  assert.ok(qr.ok);
  if (!qr.ok) throw new Error("unreachable");
  const qv = loadReviews(qr.ctx.store).reviews[0];
  assert.ok(qv !== undefined);
  saveResolution(qr.ctx.store, { schemaVersion: 0, reviewId: qv.id, findingId: "f1", resolution: { kind: "accepted", reason: "몰래" }, by: { name: "누군가", identityVerified: false }, at: new Date().toISOString() });
  assert.match((await orbit(["review", "status", "--base", q.base, "--head", q.head], q.dir, q.home)).out, /필수 1개 열림/, "신원 확인 안 된 처리를 처리로 쳤다");
});

test("reject: review status 는 카드·머지 게이트처럼 맞는 리뷰 전부를 센다 - 앞선 열린 필수 지적을 나중의 깨끗한 리뷰가 가리지 못하고, 읽지 못한 처리 기록이 있으면 0(통과)으로 끝내지 않는다", async () => {
  const answers = join(tmp("orbit-ans-"), "answers.json");
  writeFileSync(answers, JSON.stringify([{ required: true, text: "막아야 하는 문제" }]));
  const p = await approved("file", { arg: answers });
  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  writeFileSync(answers, JSON.stringify([]));
  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  const st = await orbit(["review", "status", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(st.code, EXIT.notPass, "앞선 열린 필수 지적을 깨끗한 새 리뷰가 가렸다");
  assert.match(st.out, /\[지적\]/);
  assert.match(st.out, /필수 1개 열림/);

  const c = await approved("clean");
  await orbit(["review", "run", "--base", c.base, "--head", c.head], c.dir, c.home);
  assert.equal((await orbit(["review", "status", "--base", c.base, "--head", c.head], c.dir, c.home)).code, EXIT.ok);
  const cr = (await readContext({ repoDir: c.dir, home: c.home, base: c.base, head: c.head }));
  assert.ok(cr.ok);
  if (!cr.ok) throw new Error("unreachable");
  mkdirSync(join(cr.ctx.store.dir, "resolutions"), { recursive: true });
  writeFileSync(join(cr.ctx.store.dir, "resolutions", "x.y.json"), "{ 망가짐");
  const broken = await orbit(["review", "status", "--base", c.base, "--head", c.head], c.dir, c.home);
  assert.equal(broken.code, EXIT.notPass, "읽지 못한 처리 기록이 있는데 0 으로 끝났다");
  assert.match(broken.out, /읽지 못한 처리 기록: x\.y\.json/);
});

test("review list: 기록과 최신/오래됨 여부를 보인다", async () => {
  const p = await approved("clean");
  const empty = await orbit(["review", "list", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.match(empty.out, /AI 리뷰가 없다/);
  await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  const head2 = commit(p.dir, { "z.txt": "z\n" }, "more");
  const list = await orbit(["review", "list", "--base", p.base, "--head", head2, "--json"], p.dir, p.home);
  const rows = (JSON.parse(list.out) as { reviews: { status: string; fresh: boolean; staleReason: string | null }[] }).reviews;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, "succeeded");
  assert.equal(rows[0]?.fresh, false);
  assert.equal(rows[0]?.staleReason, "STALE_TREE");
  const text = await orbit(["review", "list", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.match(text.out, /succeeded .*최신/);
});

test("AI 가 쓴 글의 제어 문자·이스케이프 시퀀스는 터미널 출력에 그대로 나오지 않는다", async () => {
  const p = await approved("ansi");
  const run = await orbit(["review", "run", "--base", p.base, "--head", p.head], p.dir, p.home);
  assert.equal(run.code, EXIT.ok, run.err);
  assert.equal(/[\u0000-\u0009\u000b-\u001f\u007f]/.test(run.out), false, JSON.stringify(run.out));
  assert.match(run.out, /hi.*evil.*bell/);
});

test("reject: review 의 모르는 하위 명령·남는 인자·옵션 중복·값 없는 옵션은 64", async () => {
  const a = await orbit(["review", "frobnicate"], tmp(), tmp());
  assert.equal(a.code, EXIT.usage);
  const b = await orbit(["review", "run", "extra-arg"], tmp(), tmp());
  assert.equal(b.code, EXIT.usage);
  const c = await orbit(["review", "run", "--agent", "a", "--agent=b"], tmp(), tmp());
  assert.equal(c.code, EXIT.usage);
  const d = await orbit(["review", "run", "--agent", "--json"], tmp(), tmp());
  assert.equal(d.code, EXIT.usage);
  assert.match((await orbit(["help", "all"], tmp(), tmp())).out, /orbit review run/);
});
