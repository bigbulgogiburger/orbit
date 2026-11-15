// ORB-206 되묻기 대화가 입장에서 막혔을 때 — 줄에 거절 코드(code)를 싣고 코드별 글을 쓴다. 막힘(두뇌 안 부름)은 그대로다.
// 다시 나면 빨개지는 것: 예산 미설정인데 "ESTOP·예산을 확인" 한 가지 글만 보이는 것, code 가 없어 화면이 '지금 정하기'를 못 그리는 것.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { run } from "../../src/core/db.ts";
import { registerAdmission } from "../../src/core/hooks.ts";
import { setEstop } from "../../src/heartbeat/estop.ts";
import { startClarify } from "../../src/clarify/engine.ts";
import { getSession } from "../../src/clarify/store.ts";
import { listRuns } from "../../src/org/runs.ts";
import { cleanup } from "../web/helpers.ts";
import { seen, world } from "./helpers.ts";

after(cleanup);

// 모르는 거절 코드를 내는 시험용 입장 검사 — odd 가 있을 때만 되묻기 요청을 막는다.
const odd: { code: string | null } = { code: null };
registerAdmission("orb206-odd", (_app, r) => (r.clarify !== undefined && odd.code !== null ? { ok: false, code: odd.code, reason: "시험용 막힘" } : { ok: true }));

const begin = (w: ReturnType<typeof world>) => startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "가게 담당을 만들고 싶어요" }, w.actor);

test("ORB-206- 예산 없는 홈에서 턴 — held, 줄에 code BUDGET_UNSET 과 예산 글, 두뇌는 불리지 않는다", async () => {
  const w = world({ budget: false });
  const before = seen.length;
  const r = await begin(w);
  assert.equal(r.result, "held");
  assert.equal(seen.length, before, "예산 미설정인데 두뇌를 불렀다");
  const line = r.session.chat.at(-1)!;
  assert.equal(line.held, true);
  assert.equal(line.code, "BUDGET_UNSET");
  assert.equal(line.text, "예산을 아직 정하지 않아 멈췄어요 — 예산을 정한 뒤 다시 보내 주세요");
  const run0 = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(run0.status, "held");
  assert.equal(run0.outcome, "BUDGET_UNSET");
  assert.match(run0.error ?? "", /예산을 아직 정하지 않아 멈췄어요/); // ORB-320 7: '미설정' 대신 쉬운 말
  // 다시 읽어도 code 가 남는다(저장된 줄).
  assert.equal(getSession(w.app, r.session.id).chat.at(-1)!.code, "BUDGET_UNSET");
});

test("ORB-206- ESTOP 이 켜져 있으면 ESTOP 글 — code ESTOP, 두뇌 안 부름", async () => {
  const w = world();
  setEstop(w.app, { on: true, by: w.owner.id, reason: "시험 멈춤" });
  const before = seen.length;
  const r = await begin(w);
  assert.equal(r.result, "held");
  assert.equal(seen.length, before);
  const line = r.session.chat.at(-1)!;
  assert.equal(line.code, "ESTOP");
  assert.equal(line.text, "모두 멈춤(ESTOP)이 켜져 있어 멈췄어요 — 끈 뒤 다시 보내 주세요");
  assert.match(listRuns(w.app, { kind: "manual" })[0]!.error ?? "", /ESTOP/);
});

test("ORB-206- 모르는 거절 코드는 지금의 일반 글 — 모양이 맞으면 code 는 싣는다, 모양이 틀리면 싣지 않는다", async () => {
  try {
    odd.code = "SOMETHING_ELSE";
    const w = world();
    const r = await begin(w);
    assert.equal(r.result, "held");
    const line = r.session.chat.at(-1)!;
    assert.equal(line.text, "멈췄어요(SOMETHING_ELSE) — 모두 멈춤(ESTOP)·예산을 확인한 뒤 다시 보내 주세요");
    assert.equal(line.code, "SOMETHING_ELSE");
    assert.equal(listRuns(w.app, { kind: "manual" })[0]!.error, "되묻기 대화의 모두 멈춤·예산 조건을 확인하세요");

    odd.code = "odd-code/../x";
    const w2 = world();
    const r2 = await begin(w2);
    assert.equal(r2.result, "held");
    assert.equal(r2.session.chat.at(-1)!.code, undefined, "모양이 틀린 코드를 줄에 실었다");
    assert.match(r2.session.chat.at(-1)!.text, /^멈췄어요\(/);
  } finally {
    odd.code = null;
  }
});

test("ORB-206- 저장된 줄 읽기 — code 가 없는 옛 줄은 그대로, 모양이 틀린 code 는 버린다", async () => {
  const w = world({ budget: false });
  const r = await begin(w);
  const s = getSession(w.app, r.session.id);
  const chat = [{ role: "assistant", text: "옛 막힘", held: true }, { role: "assistant", text: "이상한 코드", held: true, code: "<script>" }, { role: "assistant", text: "숫자", held: true, code: 7 }];
  run(w.app.db, "UPDATE clarify_sessions SET data = ? WHERE id = ?", JSON.stringify({ chat, slots: {}, draft: null }), s.id);
  const back = getSession(w.app, s.id).chat;
  assert.deepEqual(back[0], { role: "assistant", text: "옛 막힘", held: true });
  assert.equal(back[1]!.code, undefined);
  assert.equal("code" in back[2]!, false);
  assert.equal(back[1]!.text, "이상한 코드");
});
