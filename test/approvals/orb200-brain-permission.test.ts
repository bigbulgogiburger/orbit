// ORB-200 - 권한 넓히기 승인 요청. 근거(끝난 위임 run 의 쓰기 거부 구조 신호)가 있을 때만 발급되고, 접수만으로는 프로필이 바뀌지 않으며,
// 적용 직전에 프로필·에이전트 목록·근거 run·답한 사람을 다시 본다. 발급하지 않는 경우는 바탕(정확히 1장)에서 조건 하나만 바꿔 0장을 단언한다.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Approval, applyApproval, approvalEffectLive, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { BRAIN_PERMISSION_KIND, proposeBrainPermission } from "../../src/approvals/brain-permission.ts";
import { brainFingerprint, getBrain, saveBrain } from "../../src/brains/index.ts";
import { makeApp as realMakeApp } from "../../src/core/app.ts";
import { all, one, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { delegate, proposeDelegateStart } from "../../src/delegate/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { endRun, getRun, startRun } from "../../src/org/runs.ts";
import { type World, cleanup, stubAdmissions, world } from "../delegate/helpers.ts";

stubAdmissions();
after(cleanup);

const RO = { name: "ro", kind: "fake", label: "읽기 전용 시험 모델", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "deny" } };

/** 바탕: 담당 lead-one 이 읽기 전용 fake 두뇌 ro 를 쓴다. */
function base(): World {
  const w = world({ brain: "ro" });
  saveBrain(w.app, RO, "test");
  return w;
}

type RunOpts = { kind?: "delegate" | "review"; projectId?: string | null; denials?: unknown; fingerprint?: string | null; brain?: string; beforeEnd?: () => void };
/** 끝난 run 하나(기본: 위임 · 이 프로젝트 · ro · 쓰기 거부 2번 · 그때의 프로필 지문). 끝나는 순간 run 끝 리스너가 돈다. */
function endedRun(w: World, o: RunOpts = {}): string {
  const brain = o.brain ?? "ro";
  const r = startRun(w.app, { kind: o.kind ?? "delegate", agentId: w.agent.id, projectId: o.projectId === undefined ? w.project.id : o.projectId, workItemId: w.work.id, brain });
  const fp = o.fingerprint === undefined ? brainFingerprint(getBrain(w.app, brain)) : o.fingerprint;
  o.beforeEnd?.();
  const denials = o.denials === undefined ? [{ tool: "write", count: 2 }] : o.denials;
  endRun(w.app, r.id, { status: "held", outcome: "no-change", refs: { ...(fp === null ? {} : { brainFingerprint: fp }), ...(denials === null ? {} : { permissionDenials: denials }) } });
  return r.id;
}

const cards = (w: World): Approval[] => listApprovals(w.app, { kind: BRAIN_PERMISSION_KIND });
const storedPermission = (w: World, name = "ro"): string => JSON.parse(one<{ profile: string }>(w.app.db, "SELECT profile FROM brains WHERE name = ?", name)!.profile).permission;
const answer = (w: World, a: Approval, personId = w.owner.id, ans = "approve") =>
  receiveApproval(w.app, { id: a.id, answer: ans, personId, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
const isCode = (code: string, re?: RegExp) => (e: unknown) => e instanceof OrbitError && e.code === code && (re === undefined || re.test(e.message));

// ── ① 근거가 있을 때만 발급 ──

test("ORB-200-① 바탕: 쓰기 거부가 있는 위임 run 이 끝나면 권한 넓히기 요청 정확히 1장 - 본문은 서버가 아는 사실만, 전체 owner 전용(projectId 없음), 권장 없음", () => {
  const w = base();
  const runId = endedRun(w);
  const cs = cards(w);
  assert.equal(cs.length, 1);
  const a = cs[0]!;
  assert.equal(a.projectId, null, "프로젝트 owner 가 답할 수 있는 요청이 됐다");
  assert.equal(a.recommend, null, "권장 표시를 넣었다");
  assert.equal(a.title, "권한 넓히기: 모델 ro - 읽기 전용 → 작업공간 쓰기");
  assert.equal(a.subjectKey, "brain:ro:workspace-write");
  for (const s of ["모델 프로필 ro(fake, 실행 환경 local)", "읽기 전용(read-only) → 새 권한: 작업공간 쓰기(workspace-write)", "에이전트 1명", "lead-one · 프로젝트", "자동 집기 켬 · 자동 시작 끔",
    `실행 ${runId}`, "## 근거 실행 기록", "이슈 README 에 한 줄 추가", "write 2번", "## 바뀌지 않는 것", "'읽기 전용 확인' 표시가 사라져요"]) {
    assert.ok(a.body.includes(s), `본문에 없음: ${s}\n${a.body}`);
  }
  // ORB-254: 시각은 ISO 원문이 아니라 'YYYY-MM-DD HH:mm', 'run run-…' 처럼 겹친 낱말이 없다
  assert.doesNotMatch(a.body, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.match(a.body, /끝난 때 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  assert.doesNotMatch(a.body, /run run-/);
  assert.deepEqual(a.payload, {
    brain: "ro", brainKind: "fake", location: "local", from: "read-only", to: "workspace-write", profileFingerprint: brainFingerprint(getBrain(w.app, "ro")),
    agentIds: [w.agent.id], evidenceRunId: runId, projectId: w.project.id, denials: [{ tool: "write", count: 2 }],
  });
  assert.equal(storedPermission(w), "read-only", "발급만으로 권한이 바뀌었다");
});

test("FX14b RVS-2 masks legacy issue titles before hashing a new permission card", () => {
  const w = base();
  const csrf = "C".repeat(32);
  const title = `legacy evidence x-orbit-csrf: ${csrf}`;
  run(w.app.db, "UPDATE work_items SET title = ? WHERE id = ?", title, w.work.id);
  endedRun(w);
  const card = cards(w)[0]!;
  assert.equal(card.body.includes(csrf), false);
  assert.ok(card.body.includes("legacy evidence x-orbit-csrf: ***"));
  assert.equal(one<{ title: string }>(w.app.db, "SELECT title FROM work_items WHERE id = ?", w.work.id)?.title === title, true);
});

test("ORB-200-① 실제 위임: 읽기 전용 fake(deny) 위임이 끝나면 run 에 거부·지문이 남고 요청 1장 - 같은 run 으로 다시 불러도 늘지 않는다", async () => {
  const w = base();
  const out = await delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" });
  const r = getRun(w.app, out.runId!);
  assert.equal(r.kind, "delegate");
  assert.deepEqual(r.refs.permissionDenials, [{ tool: "write", count: 1 }]);
  assert.equal(r.refs.brainFingerprint, brainFingerprint(getBrain(w.app, "ro")));
  assert.equal(cards(w).length, 1);
  assert.equal(cards(w)[0]!.payload.evidenceRunId, r.id);
  assert.equal(typeof proposeBrainPermission(w.app, r.id), "string");
  assert.equal(cards(w).length, 1);
});

const NO_CARD: [string, (w: World) => void][] = [
  ["근거 run 없음", (w) => assert.equal(typeof proposeBrainPermission(w.app, "run-20260101-nope"), "string")],
  ["denials 0(거부 기록 없음)", (w) => void endedRun(w, { denials: null })],
  ["거부 도구가 쓰기 계열이 아님(Bash·기타)", (w) => void endedRun(w, { denials: [{ tool: "Bash", count: 3 }, { tool: "기타", count: 1 }] })],
  ["거부 기록 모양이 틀림", (w) => void endedRun(w, { denials: [{ tool: "write", count: "2" }] })],
  ["위임 run 이 아님(review)", (w) => void endedRun(w, { kind: "review" })],
  ["run 에 프로젝트가 없음", (w) => void endedRun(w, { projectId: null })],
  ["run 에 모델 지문이 없음", (w) => void endedRun(w, { fingerprint: null })],
  ["run 뒤 프로필 지문이 바뀜", (w) => void endedRun(w, { beforeEnd: () => saveBrain(w.app, { ...RO, label: "바뀐 설명" }, "test") })],
  ["이미 workspace-write", (w) => { saveBrain(w.app, { ...RO, permission: "workspace-write" }, "test"); endedRun(w); }],
  ["기본 제공 모델(builtin fake)", (w) => void endedRun(w, { brain: "fake" })],
  ["지원 안 하는 종류", (w) => {
    run(w.app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES ('oldie', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", JSON.stringify({ kind: "hermes", permission: "read-only" }));
    endedRun(w, { brain: "oldie" });
  }],
  ["넓히면 Bash 도 열리는 claude 프로필", (w) => {
    saveBrain(w.app, { name: "cl", kind: "claude-code", permission: "read-only", options: { allowBash: true } }, "test");
    endedRun(w, { brain: "cl", denials: [{ tool: "Write", count: 1 }] });
  }],
  ["넓히면 run 명령도 열리는 orbit 프로필", (w) => {
    saveBrain(w.app, { name: "ob", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: "https://api.example.invalid", model: "m", keyEnv: "ANTHROPIC_API_KEY", allowCommands: ["node"] } }, "test");
    endedRun(w, { brain: "ob", denials: [{ tool: "write_file", count: 1 }] });
  }],
  ["ESTOP", (w) => { writeFileSync(join(w.home, "ESTOP"), "{}"); endedRun(w); }],
];
for (const [label, act] of NO_CARD) {
  test(`ORB-200-① 발급 안 함 - ${label}`, () => {
    const w = base();
    act(w);
    assert.equal(cards(w).length, 0, label);
  });
}

test("ORB-200-① 발급 안 함 - fake 프로필은 개발 모드 밖이면 내지 않는다(같은 run 을 개발 모드에서 부르면 1장)", () => {
  const w = base();
  const id = endedRun(w, { denials: null });
  run(w.app.db, "UPDATE runs SET refs = ? WHERE id = ?", JSON.stringify({ ...getRun(w.app, id).refs, permissionDenials: [{ tool: "write", count: 2 }] }), id);
  const prod = realMakeApp({ home: w.home, db: w.app.db, env: { ...process.env, ORBIT_DEV: "0" } });
  assert.equal(prod.development, false);
  assert.equal(typeof proposeBrainPermission(prod, id), "string");
  assert.equal(cards(w).length, 0);
  assert.equal(typeof proposeBrainPermission(w.app, id), "object", "바탕 조건에서는 나와야 한다");
  assert.equal(cards(w).length, 1);
});

test("ORB-200-① 발급 안 함 - ESTOP 이 풀리면 같은 run 으로 낼 수 있다(ESTOP 만이 이유였음)", () => {
  const w = base();
  writeFileSync(join(w.home, "ESTOP"), "{}");
  const id = endedRun(w);
  assert.equal(cards(w).length, 0);
  rmSync(join(w.home, "ESTOP"));
  proposeBrainPermission(w.app, id);
  assert.equal(cards(w).length, 1);
});

test("ORB-200-① 근거 run 하나당 1장 · 같은 프로필·목표의 열린 요청은 1장 - 열린 요청이 있으면 다른 run 이 와도 새로 내지 않고 알림도 다시 안 낸다", () => {
  const w = base();
  const first = endedRun(w);
  const a = cards(w)[0]!;
  const second = endedRun(w);
  assert.equal(cards(w).length, 1);
  assert.equal(cards(w)[0]!.id, a.id, "열린 요청을 새 판으로 바꿨다");
  assert.equal(getApproval(w.app, a.id).payload.evidenceRunId, first);
  // 열린 요청이 기한으로 닫힌 뒤에도 같은 근거 run 으로는 다시 내지 않는다(다른 run 으로는 낼 수 있다).
  run(w.app.db, "UPDATE approvals SET status = 'expired', expired_reason = 'deadline' WHERE id = ?", a.id);
  assert.match(String(proposeBrainPermission(w.app, first)), /같은 근거 실행으로/);
  assert.equal(listApprovals(w.app, { kind: BRAIN_PERMISSION_KIND, status: ["open"] }).length, 0);
  proposeBrainPermission(w.app, second);
  assert.equal(listApprovals(w.app, { kind: BRAIN_PERMISSION_KIND, status: ["open"] }).length, 1);
});

test("ORB-200-① 거절한 제안을 되풀이하지 않는다 - 같은 지문이면 새 run 이 와도 0, 프로필이 바뀌면 다시 낸다", () => {
  const w = base();
  endedRun(w);
  const a = cards(w)[0]!;
  answer(w, a, w.owner.id, "reject");
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.equal(storedPermission(w), "read-only");
  endedRun(w);
  assert.equal(listApprovals(w.app, { kind: BRAIN_PERMISSION_KIND, status: ["open"] }).length, 0, "거절한 제안을 같은 지문으로 다시 냈다");
  saveBrain(w.app, { ...RO, timeoutSec: 11 }, "test");
  endedRun(w);
  const open = listApprovals(w.app, { kind: BRAIN_PERMISSION_KIND, status: ["open"] });
  assert.equal(open.length, 1, "프로필이 바뀐 뒤에도 내지 않았다");
  assert.equal(open[0]!.payload.profileFingerprint, brainFingerprint(getBrain(w.app, "ro")));
});

// ── ② 접수만으로는 바뀌지 않는다 · 적용 직전 재확인 ──

test("ORB-200-② 접수(answered)만으로는 프로필이 한 글자도 안 바뀐다 - 적용해야 permission 한 칸만 바뀌고 감사·효력이 남는다", () => {
  const w = base();
  endedRun(w);
  const a = cards(w)[0]!;
  const before = one<{ profile: string }>(w.app.db, "SELECT profile FROM brains WHERE name = 'ro'")!.profile;
  answer(w, a);
  assert.equal(getApproval(w.app, a.id).status, "answered");
  assert.equal(one<{ profile: string }>(w.app.db, "SELECT profile FROM brains WHERE name = 'ro'")!.profile, before, "접수만으로 프로필이 바뀌었다");
  const done = applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.equal(done.status, "applied");
  const after = JSON.parse(one<{ profile: string }>(w.app.db, "SELECT profile FROM brains WHERE name = 'ro'")!.profile);
  assert.deepEqual(after, { ...JSON.parse(before), permission: "workspace-write" }, "permission 밖의 칸이 바뀌었다");
  const widen = all<{ detail: string; actor: string }>(w.app.db, "SELECT * FROM audit WHERE action = 'brain.permission.widen'");
  assert.equal(widen.length, 1);
  assert.deepEqual(JSON.parse(widen[0]!.detail), { from: "read-only", to: "workspace-write", approvalId: a.id, evidenceRunId: a.payload.evidenceRunId });
  assert.equal(widen[0]!.actor, `person:${w.owner.id}`);
  assert.equal(approvalEffectLive(w.app, getApproval(w.app, a.id)), true);
  saveBrain(w.app, { ...RO }, "test"); // 사람이 두뇌 설정에서 되돌림
  assert.equal(approvalEffectLive(w.app, getApproval(w.app, a.id)), false, "되돌린 뒤에도 효력이 살아 있다");
});

const STALE: [string, RegExp, (w: World, a: Approval) => void][] = [
  ["프로필 지문이 바뀜", /프로필이 바뀌었어요/, (w) => void saveBrain(w.app, { ...RO, label: "다른 설명" }, "test")],
  ["권한이 이미 바뀜", /권한이 이미 바뀌었어요/, (w) => void saveBrain(w.app, { ...RO, permission: "workspace-write" }, "test")],
  ["그 프로필을 쓰는 에이전트가 늘어남", /에이전트 목록이 바뀌었어요/, (w) => void createAgent(w.app, { name: "second", projectId: w.project.id, role: "builder", brain: "ro" }, "test")],
  ["답한 사람이 전체 owner 에서 강등됨", /권한/, (w) => void run(w.app.db, "UPDATE people SET role = 'approver' WHERE id = ?", w.owner.id)],
  ["근거 run 의 거부 기록이 바뀜", /거부 기록/, (w, a) => {
    const id = String(a.payload.evidenceRunId);
    run(w.app.db, "UPDATE runs SET refs = ? WHERE id = ?", JSON.stringify({ ...getRun(w.app, id).refs, permissionDenials: [{ tool: "write", count: 9 }] }), id);
  }],
];
for (const [label, re, change] of STALE) {
  test(`ORB-200-② 적용 직전 재확인 - ${label} → 낡음, 권한은 그대로`, () => {
    const w = base();
    endedRun(w);
    const a = cards(w)[0]!;
    answer(w, a);
    change(w, a);
    const permBefore = storedPermission(w);
    assert.throws(() => applyApproval(w.app, a.id, `person:${w.owner.id}`), isCode("CONFLICT", re), label);
    assert.equal(getApproval(w.app, a.id).status, "expired");
    assert.equal(storedPermission(w), permBefore, "낡은 요청이 권한을 바꿨다");
    assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action = 'brain.permission.widen'").length, 0);
  });
}

test("ORB-200-② 답할 수 있는 사람은 전체 owner 만 - 프로젝트 owner·approver 는 접수 거절, 메신저는 보류만(보류를 적용해도 그대로)", () => {
  const w = base();
  endedRun(w);
  const a = cards(w)[0]!;
  const pOwner = addPerson(w.app, { name: "프로젝트주인", role: "approver" }, "test");
  setMember(w.app, w.project.id, pOwner.id, "owner", "test");
  const approver = addPerson(w.app, { name: "승인자", role: "approver" }, "test");
  for (const p of [pOwner, approver]) assert.throws(() => answer(w, a, p.id), isCode("FORBIDDEN"), p.name);
  assert.throws(() => receiveApproval(w.app, { id: a.id, answer: "approve", personId: w.owner.id, seenViewHash: null, channel: "messenger", identityVerified: false }), isCode("FORBIDDEN"));
  receiveApproval(w.app, { id: a.id, answer: "hold", personId: w.owner.id, seenViewHash: null, channel: "messenger", identityVerified: false });
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.equal(storedPermission(w), "read-only");
});

test("ORB-200-② 시크릿 저장소 키 흐름(#195)을 건드리지 않는다 - vault-key 프로필을 넓혀도 key_ref 그대로, 키 정리 감사 0", () => {
  const w = base();
  saveBrain(w.app, { name: "cv", kind: "claude-code", permission: "read-only", auth: { mode: "vault-key" } }, "test");
  run(w.app.db, "UPDATE brains SET key_ref = 'vault:orb200-ref' WHERE name = 'cv'");
  endedRun(w, { brain: "cv", denials: [{ tool: "Write", count: 1 }, { tool: "Edit", count: 2 }] });
  const a = cards(w)[0]!;
  assert.deepEqual(a.payload.denials, [{ tool: "Write", count: 1 }, { tool: "Edit", count: 2 }], "근거 run 의 기록을 그대로 싣는다");
  answer(w, a);
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.equal(storedPermission(w, "cv"), "workspace-write");
  assert.equal(one<{ key_ref: string | null }>(w.app.db, "SELECT key_ref FROM brains WHERE name = 'cv'")!.key_ref, "vault:orb200-ref");
  assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action = 'brain.secret.clear'").length, 0);
});

test("ORB-200-② 넓힌 뒤 열린 위임 착수 요청은 기존 규칙(모델 지문)대로 낡음 - 새로 만들지 않는다", () => {
  const w = base();
  const start = proposeDelegateStart(w.app, { workItemId: w.work.id, agentId: w.agent.id, actor: `person:${w.owner.id}` });
  assert.equal(start.outcome, "proposed");
  endedRun(w);
  const a = cards(w)[0]!;
  answer(w, a);
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  const s = start.approval!;
  // ORB-289: 착수 카드는 읽을 때도 낡음을 본다 - 넓힌 순간 낡은 카드는 답도 적용도 받지 않는다(이유는 두뇌 프로필).
  assert.equal(getApproval(w.app, s.id).status, "expired");
  assert.match(String(getApproval(w.app, s.id).expiredReason), /모델 프로필이 바뀌었어요/);
  assert.throws(() => answer(w, s), isCode("CONFLICT", /열린 카드가 아니에요/));
  assert.throws(() => applyApproval(w.app, s.id, `person:${w.owner.id}`), isCode("CONFLICT", /모델 프로필이 바뀌었어요/));
  assert.equal(cards(w).length, 1);
});

// ── R1(Codex MAJOR): 에이전트가 많아도 요청이 조용히 사라지지 않는다 ──

const MANY_PROJECT = "프".repeat(80);
/** 80자 이름 프로젝트에 이 프로필을 쓰는 builder 를 더해 모두 n 명이 되게 한다. */
function crowd(w: World, n: number): void {
  const p = createProject(w.app, { name: MANY_PROJECT }, "test");
  const have = one<{ n: number }>(w.app.db, "SELECT COUNT(*) AS n FROM agents WHERE brain = 'ro'")!.n;
  for (let k = have; k < n; k++) {
    createAgent(w.app, { name: `builder-${String(k).padStart(3, "0")}`, projectId: p.id, role: "builder", brain: "ro" }, "test");
  }
}

test("ORB-200-R1 에이전트 55명 + 80자 프로젝트 이름 → 요청 1장, 본문 ≤ 8000자 · 총수 55·'외 35명' · payload agentIds 55개", () => {
  const w = base();
  crowd(w, 55);
  endedRun(w);
  const cs = cards(w);
  assert.equal(cs.length, 1, "요청이 사라졌다");
  const a = cs[0]!;
  assert.ok(a.body.length <= 8000, `본문 ${a.body.length}자`);
  assert.match(a.body, /이 프로필을 쓰는 에이전트 55명/);
  assert.match(a.body, /외 35명 - 전부 55명이 이 모델을 써요/);
  assert.equal((a.body.match(/^ {2}- (lead-one|builder-\d{3}) · /gm) ?? []).length, 20, "이름을 적은 에이전트가 20명이 아니다");
  assert.equal(a.body.includes(MANY_PROJECT), false, "긴 프로젝트 이름을 자르지 않았다");
  assert.equal((a.payload.agentIds as string[]).length, 55);
  assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action = 'brain.permission.proposal.failed'").length, 0);
});

test("ORB-200-R1 55명으로 낸 요청은 적용 직전 56명이 되면 낡음", () => {
  const w = base();
  crowd(w, 55);
  endedRun(w);
  const a = cards(w)[0]!;
  answer(w, a);
  createAgent(w.app, { name: "builder-late", projectId: w.project.id, role: "builder", brain: "ro" }, "test");
  assert.throws(() => applyApproval(w.app, a.id, `person:${w.owner.id}`), isCode("CONFLICT", /에이전트 목록이 바뀌었어요/));
  assert.equal(storedPermission(w), "read-only");
});

test("ORB-200-R1 발급이 예외로 실패하면 감사 1건(프로필 이름·근거 run·오류 코드만) - run 은 정상으로 끝난다", () => {
  const w = base();
  // 시험 주입: 이 종류의 승인 요청 INSERT 를 DB 가 거절하게 한다(issueApproval 이 던진다).
  w.app.db.exec("CREATE TRIGGER orb200_fail BEFORE INSERT ON approvals WHEN NEW.kind = 'brain-permission' BEGIN SELECT RAISE(ABORT, 'orb200-injected-secret-text'); END");
  const runId = endedRun(w);
  assert.equal(cards(w).length, 0);
  const r = getRun(w.app, runId);
  assert.equal(r.status, "held");
  assert.equal(r.outcome, "no-change");
  const rows = all<{ actor: string; subject: string; detail: string }>(w.app.db, "SELECT actor, subject, detail FROM audit WHERE action = 'brain.permission.proposal.failed'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.actor, "system");
  assert.equal(rows[0]!.subject, "ro");
  const detail = JSON.parse(rows[0]!.detail) as Record<string, unknown>;
  assert.deepEqual(Object.keys(detail).sort(), ["code", "evidenceRunId"]);
  assert.equal(detail.evidenceRunId, runId);
  assert.match(String(detail.code), /^[A-Z][A-Z0-9_]*$/);
  assert.equal(rows[0]!.detail.includes("injected"), false, "오류 원문을 감사에 남겼다");
});

test("ORB-200-R1 payload 가 상한을 넘으면(에이전트 수천) 내지 않고 감사로 남긴다", () => {
  const w = base();
  crowd(w, 3200);
  endedRun(w);
  assert.equal(cards(w).length, 0);
  const rows = all<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'brain.permission.proposal.failed'");
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0]!.detail).code, "BAD_INPUT");
});
