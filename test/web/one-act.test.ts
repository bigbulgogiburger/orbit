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

test("기록 없음이 확인되면 안내와 함께 돌아가고 사람이 다시 누를 때 새 해시를 잡아요", async () => {
  const { machine, action, calls } = setup({ stop: "receive", outcome: "disconnect", read: "none", execute: false });
  await machine.press(seen, action, false);
  assert.deepEqual(machine.state, { status: "ready", completed: [], notice: "not-recorded" });
  assert.deepEqual(calls.map(x => x.step), ["receive", "read"]);
  await machine.press("newly-read-view", action, true);
  machine.cancel();
  assert.deepEqual(machine.state, { status: "ready", completed: [], notice: "not-recorded" });
  await machine.press("newly-read-view", action, true);
  await machine.confirm("newly-read-view");
  assert.deepEqual(calls.map(x => [x.step, x.view.seenViewHash]), [
    ["receive", seen], ["read", seen], ["receive", "newly-read-view"], ["apply", "newly-read-view"],
  ]);
});

test("접수를 확인한 뒤에 기록 없음이 오면 다시 쓸 수 있게 하지 않아요", async () => {
  const { machine, action, calls } = setup({ stop: "apply", outcome: "lost", read: "none" });
  await machine.press(seen, action, false);
  assert.deepEqual(machine.state, { status: "unreadable", completed: ["receive"] });
  await machine.press(seen, action, false);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read"]);
});

test("실행 안 됨을 확인한 뒤 실제 실행 단추와 확인을 눌러야 실행만 한 번 보내요", async () => {
  const { machine, action, calls, setRead } = setup({ stop: "execute", outcome: "lost", read: "apply" });
  await machine.press(seen, action, false);
  await machine.continueExecution(seen);
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false });
  setRead("execute-not-started");
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false, canExecute: true });
  await machine.continueExecution("new-card");
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "execute", "read", "read"]);
  await machine.continueExecution(seen);
  machine.cardChanged("new-card");
  await machine.confirm(seen);
  assert.equal(calls.length, 5);
  machine.cancel();
  await machine.continueExecution(seen);
  assert.equal(calls.length, 5);
  await Promise.all([machine.confirm(seen), machine.confirm(seen)]);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "execute", "read", "read", "execute"]);
  assert.equal(machine.state.status, "done");
});

test("배포에서 적용이나 실행 없음이 읽혀도 기존 결과를 다시 읽는 경로만 남겨요", async () => {
  const { machine, action, calls } = setup({ stop: "apply", outcome: "lost", read: "execute-not-started" });
  await machine.press(seen, { ...action, execute: "with-apply" }, false);
  await machine.continueExecution(seen);
  await machine.confirm(seen);
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read"]);
});

test("낡은 결과는 현재 카드가 비거나 같은 동안 남고 새 버전을 읽으면 늦은 조회를 버려요", async () => {
  const { machine, action, calls } = setup({ stop: "apply", outcome: "stale", execute: false });
  let finishRead!: (value: OneActReadResult) => void;
  await machine.press(seen, { ...action, read: () => new Promise(resolve => { finishRead = resolve; }) }, false);
  const pending = machine.readAgain();
  machine.cardChanged(null);
  machine.cardChanged(seen);
  assert.equal(String(machine.state.status), "stale");
  machine.cardChanged("next-version");
  assert.deepEqual(machine.state, { status: "ready", completed: [] });
  await machine.press("next-version", action, true);
  finishRead("unreadable");
  await pending;
  assert.deepEqual(machine.state, { status: "confirming", changed: false, completed: [] });
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply"]);
  await machine.confirm("next-version");
  assert.equal(calls.at(-1)?.view.seenViewHash, "next-version");
});

test("분명한 거절은 이유를 남기고 조건이 풀렸음을 읽은 뒤에만 다시 시작할 수 있어요", async () => {
  const { machine, action, calls, setRead } = setup({ stop: "receive", outcome: "failed", read: "none", execute: false });
  const feedback = { text: "모두 멈춤 중이에요.", steps: [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }] };
  await machine.press(seen, { ...action, receive: async () => ({ status: "failed", feedback }) }, false);
  const failed = { status: "failed", step: "receive", completed: [], feedback };
  assert.deepEqual(machine.state, failed);
  await machine.readAgain();
  assert.deepEqual(machine.state, failed);
  setRead({ reached: "none", canRetry: false });
  await machine.readAgain();
  assert.deepEqual(machine.state, failed);
  setRead({ reached: "none", canRetry: true });
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "ready", completed: [] });
  assert.deepEqual(calls.map(x => x.step), ["read", "read", "read"]);
  await machine.press(seen, action, true);
  assert.equal(machine.state.status, "confirming");
});

test("권한이 풀린 접수 카드는 기존 답으로 적용만 이어가요", async () => {
  const { machine, action, calls } = setup({
    stop: "apply", outcome: "failed", read: { reached: "receive", canRetry: true }, execute: false,
  });
  await machine.press(seen, action, false);
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive"], canResume: true });
  await machine.resume(seen, false);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "read", "apply"]);
});

test("머지 게이트가 풀렸고 실행 안 됨도 확인한 뒤에 실행만 다시 고를 수 있어요", async () => {
  const { machine, action, calls, setRead } = setup({ stop: "execute", outcome: "hold", read: "execute-not-started" });
  await machine.press(seen, action, false);
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "hold", step: "execute", completed: ["receive", "apply"] });
  setRead({ reached: "apply", canRetry: true });
  await machine.readAgain();
  assert.equal(String(machine.state.status), "hold");
  setRead({ reached: "execute-not-started", canRetry: true });
  await machine.readAgain();
  assert.deepEqual(machine.state, { status: "partial", completed: ["receive", "apply"], canResume: false, canExecute: true });
  await machine.continueExecution(seen);
  await machine.confirm(seen);
  assert.deepEqual(calls.map(x => x.step), ["receive", "apply", "execute", "read", "read", "read", "execute"]);
});
