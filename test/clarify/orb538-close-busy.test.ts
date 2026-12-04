// ORB-538 R6 - 확인한 「닫기」는 대화를 DB 에 closed 로 남기고 clarify.close 감사 1줄. 모델이 답하는 중(점유)이면 요청을 기억했다가
// 점유가 풀리는 모든 길(차례 끝 release · 죽은 주인 되찾기)에서 닫는다 - 감사는 정확히 1줄, 그 사이 저장된 대화는 닫지 않는다.
// 되돌리면 빨개지는 곳: closeClarify 의 busy 갈래(CONFLICT 로 되돌리면 (2)(3) 빨강) · release 의 closeIfRequested · getSession 되찾기의 closeIfRequested.
import assert from "node:assert/strict";
import test from "node:test";
import { closeClarify } from "../../src/clarify/engine.ts";
import { claim, createSession, getSession, linkAgent, release } from "../../src/clarify/store.ts";
import { listAudit } from "../../src/core/audit.ts";
import { world } from "./helpers.ts";

const closes = (w: ReturnType<typeof world>, id: string) => listAudit(w.app, { subject: id, limit: 1000 }).filter((e) => e.action === "clarify.close");
const open = (w: ReturnType<typeof world>) => createSession(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder" }, w.actor);

test("ORB-538 (1) 안 바쁜 대화 닫기 → closed + 감사 1, 다시 닫아도 1", () => {
  const w = world();
  const s = open(w);
  assert.equal(closeClarify(w.app, s.id, w.actor).status, "closed");
  assert.equal(getSession(w.app, s.id).status, "closed");
  assert.equal(closes(w, s.id).length, 1);
  closeClarify(w.app, s.id, w.actor);
  assert.equal(closes(w, s.id).length, 1);
});

test("ORB-538 (2) 답하는 중 닫기 → 아직 open · 감사 0 → 차례 끝(release) 뒤 closed + 감사 1, 다시 불러도 1", () => {
  const w = world();
  const s = open(w);
  const owner = claim(w.app, s.id, "turn", ["open"]);
  assert.ok(owner);
  const v = closeClarify(w.app, s.id, w.actor);
  assert.equal(v.status, "open", "답하는 중에는 아직 닫지 않는다");
  assert.equal(v.closeRequested, true, "닫기 요청이 기억되어 보인다");
  assert.equal(closes(w, s.id).length, 0);
  release(w.app, s.id, owner);
  assert.equal(getSession(w.app, s.id).status, "closed");
  const rows = closes(w, s.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.actor, w.actor, "감사는 닫기를 요청한 사람으로");
  assert.equal(JSON.stringify(rows[0]!.detail).includes("가게"), false);
  release(w.app, s.id, owner);
  closeClarify(w.app, s.id, w.actor);
  getSession(w.app, s.id);
  assert.equal(closes(w, s.id).length, 1, "몇 번을 불러도 한 줄");
  assert.equal(claim(w.app, s.id, "turn", ["open", "drafted"]), null);
});

test("ORB-538 (2b) 닫기 요청 중에는 새 차례를 잡지 못한다", () => {
  const w = world();
  const s = open(w);
  const owner = claim(w.app, s.id, "turn", ["open"])!;
  closeClarify(w.app, s.id, w.actor);
  // 남의 토큰으로 푸는 것은 아무것도 바꾸지 않는다
  release(w.app, s.id, "turn:남의것");
  assert.equal(getSession(w.app, s.id).status, "open");
  assert.equal(closes(w, s.id).length, 0);
  release(w.app, s.id, owner);
  assert.equal(getSession(w.app, s.id).status, "closed");
  // 요청이 남은 채 점유만 풀린 대화(다른 프로세스가 푼 흉내)도 새 차례를 잡지 못한다
  const t = open(w);
  assert.ok(claim(w.app, t.id, "turn", ["open"]));
  closeClarify(w.app, t.id, w.actor);
  w.app.db.prepare("UPDATE clarify_sessions SET busy = NULL, busy_pid = NULL WHERE id = ?").run(t.id);
  assert.equal(claim(w.app, t.id, "turn", ["open"]), null);
});

test("ORB-538 (3) 답하던 주인 프로세스가 죽음 → getSession 되찾기에서 closed + 감사 1", () => {
  const w = world();
  const s = open(w);
  assert.ok(claim(w.app, s.id, "turn", ["open"]));
  closeClarify(w.app, s.id, w.actor);
  assert.equal(closes(w, s.id).length, 0);
  w.app.db.prepare("UPDATE clarify_sessions SET busy_pid = 2147480000 WHERE id = ?").run(s.id);
  const back = getSession(w.app, s.id);
  assert.equal(back.busy, null);
  assert.equal(back.status, "closed");
  assert.equal(closes(w, s.id).length, 1);
  getSession(w.app, s.id);
  assert.equal(closes(w, s.id).length, 1);
});

test("ORB-538 (4) 답하는 중 닫기 요청 뒤 그 차례가 저장(saved)으로 끝났으면 닫지 않는다", () => {
  const w = world();
  const s = open(w);
  const owner = claim(w.app, s.id, "turn", ["open"])!;
  closeClarify(w.app, s.id, w.actor);
  // 저장 연결은 점유가 없을 때만 되므로, 점유를 직접 풀고 저장한 뒤 요청 처리를 다시 부른다(release 가 저장 뒤 오는 차례 흉내)
  w.app.db.prepare("UPDATE clarify_sessions SET status = 'saved' WHERE id = ?").run(s.id);
  release(w.app, s.id, owner);
  assert.equal(getSession(w.app, s.id).status, "saved");
  assert.equal(closes(w, s.id).length, 0);
  assert.equal(linkAgent(w.app, s.id, "agt-x"), false);
});

test("ORB-538 (Codex r1) 점유를 푼 직후 프로세스가 멈춰 요청만 남았어도, 다음에 읽을 때 closed + 감사 1", () => {
  const w = world();
  const s = open(w);
  const owner = claim(w.app, s.id, "turn", ["open"]);
  assert.ok(owner);
  closeClarify(w.app, s.id, w.actor);
  // release 의 두 단계 사이에서 멈춘 상태: 점유는 풀렸고 닫기는 아직
  w.app.db.prepare("UPDATE clarify_sessions SET busy = NULL, busy_pid = NULL WHERE id = ?").run(s.id);
  assert.equal(getSession(w.app, s.id).status, "closed", "요청이 남은 채 열린 대화로 멈췄다");
  assert.equal(closes(w, s.id).length, 1);
  getSession(w.app, s.id);
  assert.equal(closes(w, s.id).length, 1);
});
