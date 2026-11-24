import assert from "node:assert/strict";
import test from "node:test";
import { createOneAct, type OneActAction, type OneActState, type OneActStep, type OneActWriteResult, type OneActReadResult, type SeenView } from "../../ui/src/lib/one-act.ts";

const seen = "view-before-click";

function setup({ stop, outcome, read = "unreadable", execute = true, received = false }: {
  stop?: OneActStep;
  outcome?: OneActWriteResult | "disconnect";
  read?: OneActReadResult;
  execute?: boolean;
  received?: boolean;
} = {}) {
  const calls: { step: OneActStep | "read"; view: SeenView }[] = [];
  const updates: OneActState[] = [];
  let readResult = read;
  let stopped = false;
  const machine = createOneAct(state => updates.push(state));
  const write = (step: OneActStep) => async (view: SeenView) => {
    calls.push({ step, view });
    if (step !== stop || stopped) return "ok";
    stopped = true;
    if (outcome === "disconnect") throw new Error("response lost");
    return outcome ?? "failed";
  };
  const action: OneActAction = {
    receive: received ? "already-received" : write("receive"),
    apply: write("apply"),
    execute: execute ? write("execute") : undefined,
    read: async view => { calls.push({ step: "read", view }); return readResult; },
  };
  return { machine, calls, updates, action, setRead: (result: OneActReadResult) => { readResult = result; } };
}

test("한 번 확인한 뒤 같은 화면을 얼려 접수 → 적용 → 실행을 차례로 한 번씩 보내요", async () => {
  const { machine, action, calls, updates } = setup();
  await machine.press(seen, action, true);
  assert.deepEqual(machine.state, { status: "confirming", changed: false, completed: [] });
  assert.equal(calls.length, 0);
  const first = machine.confirm(seen);
  machine.cardChanged("new-view-arrived-after-receipt");
  const duplicate = machine.confirm("another-view");
  await Promise.all([first, duplicate]);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "execute"]);
  assert.ok(calls.every(x => Object.is(x.view, calls[0]!.view) && x.view.seenViewHash === seen && Object.isFrozen(x.view)));
  assert.deepEqual(updates.flatMap(x => x.status === "sending" ? [x.step] : []), ["receive", "apply", "execute"]);
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
});

test("확인 중 새 카드가 오면 원래 해시가 돌아와도 닫기 전까지 전송을 막아요", async () => {
  const { machine, action, calls } = setup();
  await machine.press(seen, action, true);
  await machine.press("different", action, true);
  machine.cardChanged("different");
  await machine.confirm(seen);
  assert.deepEqual(machine.state, { status: "confirming", changed: true, completed: [] });
  assert.deepEqual(calls, []);
  machine.cancel();
  assert.equal(machine.state.status, "ready");
  await machine.press(seen, action, true);
  await machine.confirm("different");
  assert.deepEqual(calls, []);
  assert.deepEqual(machine.state, { status: "confirming", changed: true, completed: [] });
});

test("취소 뒤 남은 확인 처리기는 전송하지 않아요", async () => {
  const { machine, action, calls } = setup();
  await machine.press(seen, action, true);
  machine.cancel();
  await machine.confirm(seen);
  assert.deepEqual(calls, []);
});

test("확인 없는 동작을 연타해도 접수와 적용이 한 번씩만 실행돼요", async () => {
  const { machine, action, calls } = setup({ execute: false });
  await Promise.all([machine.press(seen, action, false), machine.press(seen, action, false)]);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply"]);
  assert.equal(machine.state.status, "done");
});

test("이미 접수된 답은 적용에서 시작해요", async () => {
  const { machine, action, calls } = setup({ received: true });
  await machine.press(seen, action, false);
  assert.deepEqual(calls.map(x => x.step), ["apply", "execute"]);
  assert.deepEqual(machine.state.completed, ["receive", "apply", "execute"]);
});

for (const [step, outcome, completed] of [
  ["receive", "failed", []],
  ["apply", "failed", ["receive"]],
  ["apply", "stale", ["receive"]],
  ["execute", "hold", ["receive", "apply"]],
  ["execute", "failed", ["receive", "apply"]],
] as const) {
  test(`${step}에서 ${outcome}이면 후속 쓰기를 멈추고 확인한 단계만 남겨요`, async () => {
    const { machine, action, calls } = setup({ stop: step, outcome });
    await machine.press(seen, action, false);
    assert.deepEqual(machine.state, { status: outcome, step, completed });
    assert.equal(calls.at(-1)?.step, step);
    assert.equal(calls.length, completed.length + 1);
  });
}

test("접수 응답을 잃으면 읽기만 해요. 접수 확인 뒤에는 사람이 적용을 다시 골라요", async () => {
  const { machine, action, calls, updates } = setup({ stop: "receive", outcome: "disconnect", read: "receive" });
  await machine.press(seen, action, true);
  await machine.confirm(seen);
  assert.deepEqual(calls.map(x => x.step), ["receive", "read"]);
  assert.ok(updates.some(x => x.status === "lost"));
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive"], canResume: true });
  await machine.resume("new-card", true);
  assert.equal(calls.length, 2);
  await machine.resume(seen, true);
  assert.equal(calls.length, 2);
  await machine.confirm(seen);
  assert.deepEqual(calls.map(x => x.step), ["receive", "read", "apply", "execute"]);
  assert.equal(machine.state.status, "done");
});

test("적용 응답을 잃으면 이미 적용되었어도 실행을 이어 보내지 않아요", async () => {
  const { machine, action, calls } = setup({ stop: "apply", outcome: "lost", read: "apply" });
  await machine.press(seen, action, false);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read"]);
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false });
  await machine.resume(seen, false);
  await machine.press(seen, action, false);
  assert.equal(calls.length, 3);
});

test("접수만 확인한 경우 효력이 있는 완료로 표시하지 않아요", async () => {
  const { machine, action } = setup({ stop: "apply", outcome: "disconnect", read: "receive", execute: false });
  await machine.press(seen, action, false);
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive"], canResume: true });
});

test("적용까지 필요한 카드의 적용이 조회로 확인되면 완료예요", async () => {
  const { machine, action, calls } = setup({ stop: "apply", outcome: "disconnect", read: "apply", execute: false });
  await machine.press(seen, action, false);
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply"] });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read"]);
});

test("적용과 함께 실행하는 경로는 적용 기록만으로 완료하거나 요청을 다시 보내지 않아요", async () => {
  const { machine, action, calls, setRead } = setup({ stop: "apply", outcome: "disconnect", read: "receive" });
  await machine.press(seen, { ...action, execute: "with-apply" }, false);
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive"], canResume: false });
  await machine.resume(seen, false);
  setRead("apply");
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false });
  setRead("execute");
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read", "read", "read"]);
});

test("적용과 함께 실행하는 경로는 효과 확인 응답을 받으면 별도 실행 요청 없이 마쳐요", async () => {
  const { machine, action, calls } = setup();
  await machine.press(seen, { ...action, execute: "with-apply" }, false);
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply"]);
});

test("실행 결과 모름은 쓰기 없이 다시 읽고, 실행 확인 근거가 생겼을 때 완료가 돼요", async () => {
  const { machine, action, calls, setRead } = setup({ stop: "execute", outcome: "lost", read: "unreadable" });
  await machine.press(seen, action, false);
  assert.deepEqual(machine.state, { status: "unreadable", completed: ["receive", "apply"] });
  setRead("receive");
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "unreadable", completed: ["receive", "apply"] });
  await machine.resume(seen, false);
  setRead("execute");
  await Promise.all([machine.readAgain(), machine.readAgain()]);
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "execute", "read", "read", "read"]);
});

test("다시 읽기 실패 후에도 같은 요청을 다시 보내지 않아요", async () => {
  const { machine, action, calls } = setup({ stop: "receive", outcome: "disconnect" });
  await machine.press(seen, { ...action, read: async () => { throw new Error("read unavailable"); } }, false);
  assert.deepEqual(machine.state, { status: "unreadable", completed: [] });
  await machine.press(seen, action, false);
  assert.deepEqual(calls.map(x => x.step), ["receive"]);
});
