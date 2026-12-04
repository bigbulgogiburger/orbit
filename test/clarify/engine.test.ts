// ORB-197 되묻기 대화의 턴 - 질문·초안·형식 오류 대체·20번 상한·도구 0개·두뇌 종류·점유 풀기.
import type { AgentDraft } from "../../src/clarify/purposes.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, test } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { all, one } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { clarifyBrain, clarifyKind, clarifyDraft, clarifyTurn, closeClarify, startClarify, startWorkClarify } from "../../src/clarify/engine.ts";
import { makeApp as makeRealApp } from "../../src/core/app.ts";
import { claim, ensureClarify, getSession, release, saveSession } from "../../src/clarify/store.ts";
import { listRuns } from "../../src/org/runs.ts";
import { cleanup } from "../web/helpers.ts";
import { GOOD, ask, draft, hold, recordingCodex, seen, world } from "./helpers.ts";
import { workWorld } from "./work-helpers.ts";

after(cleanup);
const isCode = (code: string) => (e: unknown) => e instanceof OrbitError && e.code === code;

test("ORB-197-engine 질문 하나 - asked 1, 보기·권장 저장, run 은 manual + refs.clarify, 읽기 전용·도구 0개·빈 임시 폴더(끝나면 지움)", async () => {
  const w = world();
  const { session, result } = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "가게 문의를 맡을 에이전트" }, w.actor);
  assert.equal(result, "asked");
  assert.equal(session.asked, 1);
  assert.equal(session.busy, null);
  const q = session.chat.at(-1)!;
  assert.equal(q.question?.options.length, 2);
  assert.equal(q.question?.recommended, 0);
  const s = seen.at(-1)!;
  assert.equal(s.permission, "read-only");
  assert.equal(s.empty, true);
  assert.equal(existsSync(s.cwd), false, "임시 폴더가 남았다");
  assert.equal(s.options.noTools, true);
  assert.equal(s.options.allowBash, false);
  assert.deepEqual(s.options.toolsets, []);
  assert.deepEqual(s.options.allowedTools, []);
  assert.match(s.prompt, /\[단계 asked=0 mode=ask\]/);
  const r = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(r.status, "succeeded");
  assert.deepEqual((r.refs as Record<string, unknown>).clarify, { id: session.id, purpose: "agent", turn: 0 });
});

test("ORB-197-engine 초안 - 빈 필수 칸 0 이면 mode=draft, 초안에는 정해진 칸만(권한·스위치 키 없음), 빠진 칸은 '확인 필요'", async () => {
  const w = world({ replies: { "mode=draft]": draft({ name: "shop-lead", does: "주문 문의 정리" }) }, reply: ask("더 정할 것이 있나요?", { name: "shop-lead", does: "주문 문의 정리", doesNot: "환불", report: "하루 요약" }) });
  const a = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "가게 담당" }, w.actor);
  assert.equal(a.result, "asked");
  const b = await clarifyTurn(w.app, a.session.id, "네", w.actor);
  assert.match(seen.at(-1)!.prompt, /mode=draft/);
  assert.equal(b.result, "drafted");
  assert.equal(b.session.status, "drafted");
  const d = b.session.draft as AgentDraft;
  assert.deepEqual(Object.keys(d).sort(), ["instructions", "look", "missing", "name", "notes", "role", "title"]);
  assert.match(d.instructions, /## 할 일\n주문 문의 정리/);
  assert.match(d.instructions, /## 보고 방식\n하루 요약/);
});

test("ORB-197-engine [지금 초안 만들기] - 빈 필수 칸은 missing 과 '확인 필요'", async () => {
  const w = world({ reply: draft({ name: "shop-lead" }) });
  const c = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  const dd = c.session.status === "drafted" ? c.session.draft as AgentDraft : (await clarifyDraft(w.app, c.session.id, w.actor)).session.draft as AgentDraft;
  assert.ok(dd.missing.includes("does"));
  assert.match(dd.instructions, /## 할 일\n확인 필요/);
  assert.equal(dd.name, "shop-lead");
});

test("ORB-197-engine 쓰레기 답 21번 - 500·무한 반복·점유 없이 20번에서 서버 초안으로 끝난다, asked 는 서버가 낸 질문만", async () => {
  const w = world({ reply: "이건 JSON 이 아니다 garbage-fragment-xyz" });
  let r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "에이전트" }, w.actor);
  assert.equal(r.result, "fallback-ask");
  const id = r.session.id;
  let turns = 1;
  while (r.session.status === "open" && turns < 25) {
    r = await clarifyTurn(w.app, id, "???", w.actor); // 이름 칸 검사에 걸리는 답 - 칸이 계속 빈다
    turns++;
    assert.ok(r.session.asked <= 20);
    assert.equal(r.session.busy, null);
  }
  assert.equal(r.result, "fallback-draft");
  assert.equal(r.session.status, "drafted");
  assert.equal(r.session.asked, 20);
  assert.equal(turns, 21, "21번째 턴에서 초안이 나와야 한다");
  assert.ok(r.session.draft!.missing.includes("name"));
  assert.equal(listRuns(w.app, { kind: "manual", limit: 100 }).filter((x) => x.outcome === "rejected").length, 21);
  const row = one<{ data: string }>(w.app.db, "SELECT data FROM clarify_sessions WHERE id = ?", id)!;
  assert.equal(row.data.includes("garbage-fragment"), false, "모델 원문 조각이 저장됐다");
  await assert.rejects(clarifyTurn(w.app, id, "더", w.actor), isCode("CONFLICT"));
  assert.equal(r.session.chat.filter((c) => c.summary).length, 3, "요약은 5·10·15 번째에만");
});

test("ORB-197-engine 서버 대체 질문의 사람 답은 칸 검사를 통과하면 서버가 그 칸에 넣는다 - 모델이 계속 틀려도 앞으로 간다", async () => {
  const w = world({ reply: "not json" });
  let r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "에이전트" }, w.actor);
  for (const a of ["shop-lead", "주문 정리", "없음", "하루 요약"]) r = await clarifyTurn(w.app, r.session.id, a, w.actor);
  assert.equal(r.result, "fallback-draft");
  assert.equal(r.session.asked, 4);
  assert.deepEqual(r.session.missing, []);
  assert.equal((r.session.draft as AgentDraft).name, "shop-lead");
});

test("ORB-197-engine 도구 이벤트가 하나라도 있으면 맞는 JSON 이어도 그 턴을 버린다(rejected → 서버 대체 질문)", async () => {
  const w = world({ options: { emitTool: true } });
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "에이전트" }, w.actor);
  assert.equal(r.result, "fallback-ask");
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.outcome, "rejected");
  assert.equal(r.session.chat.at(-1)!.fallback, true);
});

test("ORB-197-engine orbit 모델은 HOLD(설명해서 만들기를 할 수 없어요), 이슈 목적도 HOLD - 모델 부름 0·대화 0", async () => {
  const w = world();
  saveBrain(w.app, { name: "api", kind: "orbit" }, "test");
  const before = seen.length;
  await assert.rejects(startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "api", text: "x" }, w.actor), (e: unknown) => isCode("HOLD")(e) && /설명해서 만들기를 할 수 없어요/.test((e as Error).message));
  await assert.rejects(startClarify(w.app, { purpose: "work", projectId: w.p.id, brain: "builder", text: "x" }, w.actor), isCode("HOLD"));
  assert.equal(seen.length, before);
  ensureClarify(w.app);
  assert.equal(all(w.app.db, "SELECT 1 FROM clarify_sessions").length, 0);
});

test("ORB-219-engine codex 모델로 에이전트 대화가 열린다 - 프로필 read-only·noTools·빈 toolsets, 빈 임시 폴더 cwd(끝나면 지움)", async () => {
  recordingCodex();
  const w = world();
  saveBrain(w.app, { name: "cx", kind: "codex", options: { scenario: "ok", reply: ask("무엇을 위임할까요?") } }, "test");
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "cx", text: "가게 문의를 맡을 에이전트" }, w.actor);
  assert.equal(r.result, "asked");
  const s = seen.at(-1)!;
  assert.equal(s.permission, "read-only");
  assert.equal(s.empty, true, "빈 폴더가 아니다");
  assert.equal(s.options.noTools, true);
  assert.equal(s.options.allowBash, false);
  assert.deepEqual(s.options.toolsets, []);
  assert.deepEqual(s.options.allowedTools, []);
  assert.equal(existsSync(s.cwd), false, "임시 폴더를 지우지 않았다");
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.outcome, "completed");
});

test("ORB-219-engine codex 모델로 이슈 대화도 열리지만 코드 읽기는 없다(Claude Code 만) - 도구 0개·빈 폴더", async () => {
  recordingCodex();
  const w = await workWorld({ proved: true });
  saveBrain(w.app, { name: "cx", kind: "codex", options: { scenario: "ok", reply: ask("무엇을 할까요?") } }, "test");
  const r = await startWorkClarify(w.app, { agentId: w.agent.id, brain: "cx", text: "README 고치기" }, w.actor);
  assert.notEqual(r.result, "held");
  assert.equal(r.session.repo?.read, false, "codex 에게 코드 읽기를 줬다");
  const s = seen.at(-1)!;
  assert.equal(s.empty, true, "빈 폴더가 아니다(저장소 사본을 줬다)");
  assert.equal(s.options.noTools, true);
});

test("ORB-219-engine 도구 흔적이 섞인 codex 턴은 버린다 - 맞는 JSON 이어도 rejected + 서버 대체 질문", async () => {
  recordingCodex();
  const w = world();
  saveBrain(w.app, { name: "cx", kind: "codex", options: { scenario: "ok", reply: ask("무엇을 위임할까요?"), emitTool: true } }, "test");
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "cx", text: "에이전트" }, w.actor);
  assert.equal(r.result, "fallback-ask");
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.outcome, "rejected");
  assert.equal(r.session.chat.at(-1)!.fallback, true);
});

test("ORB-197-engine 점유 중이면 턴은 CONFLICT · 닫기는 요청으로 남음(#538), 죽은 프로세스의 점유는 풀린다, 닫은 대화는 더 못 잇는다", async () => {
  const w = world();
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  w.app.db.prepare("UPDATE clarify_sessions SET busy = 'turn', busy_pid = ? WHERE id = ?").run(process.pid, r.session.id);
  await assert.rejects(clarifyTurn(w.app, r.session.id, "y", w.actor), isCode("CONFLICT"));
  // #538: 점유 중 닫기는 거절이 아니라 요청으로 남고, 점유가 풀릴 때 닫힌다
  const asked = closeClarify(w.app, r.session.id, w.actor);
  assert.equal(asked.closeRequested, true);
  assert.equal(asked.status, "open");
  w.app.db.prepare("UPDATE clarify_sessions SET busy = 'turn', busy_pid = 2147480000 WHERE id = ?").run(r.session.id);
  assert.equal(getSession(w.app, r.session.id).busy, null, "죽은 pid 의 점유가 남았다");
  assert.equal(closeClarify(w.app, r.session.id, w.actor).status, "closed");
  await assert.rejects(clarifyTurn(w.app, r.session.id, "y", w.actor), isCode("CONFLICT"));
});

test("ORB-197-engine 초안 키에 권한·스위치를 넣은 모델 답은 형식 오류 → 서버 초안(그 키 없음)", async () => {
  const w = world({ reply: draft({ ...GOOD, autoStart: true, permission: "full" }) });
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  const d = r.session.status === "drafted" ? r : await clarifyDraft(w.app, r.session.id, w.actor);
  assert.equal(d.result, "fallback-draft");
  const keys = Object.keys(d.session.draft!);
  for (const k of ["autoStart", "permission", "autoPickup", "heartbeatSec", "brain", "reviewBrain", "reportsTo"]) assert.equal(keys.includes(k), false, k);
});

test("ORB-197-R1 두 번째 모델 답을 늦춘 채 세 번째 요청은 409, 끝난 뒤 다시 보내면 first·second·third 셋 다 남는다", async () => {
  const w = world();
  const a = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "first" }, w.actor);
  let open!: () => void;
  hold.wait = new Promise<void>((r) => (open = r));
  const before = hold.entered;
  const second = clarifyTurn(w.app, a.session.id, "second", w.actor);
  while (hold.entered === before) await new Promise((r) => setImmediate(r));
  await assert.rejects(clarifyTurn(w.app, a.session.id, "third", w.actor), isCode("CONFLICT"));
  hold.wait = null;
  open();
  const b = await second;
  assert.deepEqual(b.session.chat.filter((c) => c.role === "human").map((c) => c.text), ["first", "second"]);
  assert.equal(b.session.busy, null);
  const c = await clarifyTurn(w.app, a.session.id, "third", w.actor);
  assert.deepEqual(c.session.chat.filter((x) => x.role === "human").map((x) => x.text), ["first", "second", "third"]);
});

test("ORB-197-R1 턴 A 가 풀린 뒤 턴 B 가 잡으면 A 의 늦은 정리(release·저장)가 B 의 점유·대화를 건드리지 못한다", async () => {
  const w = world();
  const a = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  const id = a.session.id;
  const tA = claim(w.app, id, "turn", ["open"]);
  assert.ok(tA);
  release(w.app, id, tA);
  const tB = claim(w.app, id, "turn", ["open"]);
  assert.ok(tB);
  assert.notEqual(tA, tB);
  release(w.app, id, tA); // A 의 늦은 정리
  assert.equal(one<{ busy: string }>(w.app.db, "SELECT busy FROM clarify_sessions WHERE id = ?", id)!.busy, tB, "남의 점유를 지웠다");
  assert.equal(claim(w.app, id, "turn", ["open"]), null, "B 가 잡은 동안 세 번째가 잡았다");
  const s = getSession(w.app, id);
  assert.equal(saveSession(w.app, { ...s, asked: 9 }, tA), false, "점유를 잃은 턴이 대화를 덮었다");
  assert.equal(getSession(w.app, id).asked, s.asked);
  assert.equal(saveSession(w.app, s, null), false, "점유 중인데 닫기·저장 길이 썼다");
  assert.equal(saveSession(w.app, s, tB), true);
  release(w.app, id, tB);
  assert.equal(getSession(w.app, id).busy, null);
});

test("ORB-197-R1b 개발 모드가 아니면 fake 모델은 어떻게든 저장돼 있어도 되묻기에 못 쓴다(HOLD) - 모델 부름 0·대화 0", async () => {
  const w = world(); // 개발 모드에서 fake 프로필 builder 를 저장해 둔다
  const prod = makeRealApp({ home: w.app.home, db: w.app.db, env: { ...process.env, ORBIT_DEV: "0" } });
  assert.equal(prod.development, false);
  ensureClarify(prod);
  const before = seen.length;
  const rows = all(prod.db, "SELECT 1 FROM clarify_sessions").length;
  // 첫 겹: 두뇌 목록이 개발 모드 밖에서 fake 를 숨긴다(그 두뇌가 없어요 - HOLD). 둘째 겹: 엔진의 clarifyKind(아래).
  await assert.rejects(startClarify(prod, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor), isCode("HOLD"));
  assert.throws(() => clarifyBrain(prod, "builder"), isCode("HOLD"));
  // 이름 없이 고를 때도 fake 는 고르지 않는다(claude-code 가 없으면 HOLD)
  let picked: string | null = null;
  try { picked = clarifyBrain(prod, undefined).kind; } catch (e) { assert.ok(isCode("HOLD")(e)); }
  assert.notEqual(picked, "fake");
  assert.equal(seen.length, before);
  assert.equal(all(prod.db, "SELECT 1 FROM clarify_sessions").length, rows);
  // 같은 DB 를 개발 모드로 열면 쓸 수 있다(대조)
  assert.equal(clarifyBrain(w.app, "builder").kind, "fake");
  // 엔진 자신의 검사 - 목록이 어떻게든 fake 프로필을 내주어도 개발 모드 밖이면 고르지 않는다
  const fakeProfile = { ...clarifyBrain(w.app, "builder") };
  assert.equal(clarifyKind(prod, fakeProfile), false, "개발 모드 밖에서 fake 를 받았다");
  assert.equal(clarifyKind(w.app, fakeProfile), true);
  assert.equal(clarifyKind(prod, { ...fakeProfile, kind: "claude-code" }), true);
  assert.equal(clarifyKind(prod, { ...fakeProfile, kind: "codex" }), true, "ORB-219: codex 도 되묻기 모델");
  assert.equal(clarifyKind(prod, { ...fakeProfile, kind: "orbit" }), false);
  assert.equal(clarifyKind(prod, { ...fakeProfile, kind: "codex", unsupported: true }), false);
  assert.equal(clarifyKind(w.app, { ...fakeProfile, kind: "claude-code", unsupported: true }), false);
});
