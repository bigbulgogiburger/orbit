import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyResultText, approvalBodyView } from "../../ui/src/lib/card-text.ts";
import { APPROVAL_KIND, noticeText, STATE } from "../../ui/src/lib/labels.ts";
import { WORK_LABEL } from "../../src/heartbeat/reconcile.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const oldResult = "착수 대기열에 넣었어요 - 다음 하트비트 틱에 시작해요";
const startResult = "시작 대기열에 넣었어요 - 다음 정기 확인 때 시작해요";

test("시작 카드 이름과 에이전트 설정에서 같은 말을 써요", () => {
  assert.equal(APPROVAL_KIND["delegate-start"], "위임 시작");
  assert.match(read("ui/src/pages/org.tsx"), /"켬\(시작 카드 없이\)" : "끔\(시작은 카드로\)"/);
});

test("옛 카드 본문이 가져온 에이전트와 일할 담당을 구분해요", () => {
  const raw = "집은 리드: 선임 · 일할 담당: 개발자 - 담당은 바꾸지 않았어요";
  const body = ["이슈: 예제", "담당 에이전트: 개발자", "저장소: 예제", "출처: Orbit 에서 만든 이슈", raw].join("\n");
  const view = approvalBodyView("delegate-start", body);
  assert.equal(view.rest.split("\n").at(-1), "가져온 에이전트: 선임 · 담당: 개발자 - 담당은 바꾸지 않았어요");
  assert.ok(body.endsWith(raw));
});

test("저장된 시작 카드 결과와 새 서버 결과를 같은 말로 보여요", () => {
  assert.equal(applyResultText("delegate-start", oldResult), startResult);
  assert.equal(applyResultText("delegate-start", startResult), startResult);
  assert.equal(applyResultText("other", oldResult), oldResult);
  assert.equal(applyResultText("delegate-start", "다른 결과"), "다른 결과");
});

test("이슈 만들기와 빈 이슈 화면의 안내가 가져가기를 써요", () => {
  const create = read("ui/src/components/create-dialogs.tsx");
  assert.match(create, /\["todo", "할 일 - 담당이 가져갈 수 있어요"\]/);
  assert.match(create, /담당 에이전트가 가져가 위임할 수 있어요/);
  assert.match(read("ui/src/pages/work.tsx"), /이슈를 만들면 담당 에이전트가 '할 일'을 가져갈 수 있어요/);
});

test("메모리 종류 표지는 handoff 문서예요", () => {
  assert.match(read("ui/src/pages/memory.tsx"), /handoff: \{ label: "handoff 문서",/);
});

test("하트비트와 시작 카드의 서버 결과 문구를 맞춰요", () => {
  assert.equal(WORK_LABEL.pickup, "이슈 가져오기");
  assert.match(read("src/heartbeat/reconcile.ts"), /const WORK_SUBJECT[^\n]+pickup: "이슈 가져오기가"/);
  assert.ok(read("src/delegate/start-card.ts").includes('return "' + startResult + '";'));
});

test("fix3 저장된 하트비트 실패 알림의 이슈 가져오기 이름을 바꿔 보여요", () => {
  const raw = "이슈 집기가 끝나지 못했어요";
  const current = "이슈 가져오기가 끝나지 못했어요";
  const body = "담당을 확인해 주세요";
  for (const prefix of ["", "이슈 집기 프로젝트: "]) {
    const old = { kind: "heartbeat.failed", title: prefix + raw, body };
    assert.deepEqual(noticeText(old), { title: prefix + current, body });
    assert.equal(old.title, prefix + raw);
  }
  assert.deepEqual(noticeText({ kind: "heartbeat.failed", title: current, body }), { title: current, body });
  assert.deepEqual(noticeText({ kind: "heartbeat.failed", title: "정기 점검이 끝나지 못했어요", body }), { title: "정기 점검이 끝나지 못했어요", body });
  assert.deepEqual(noticeText({ kind: "other", title: raw, body }), { title: raw, body });
});

test("끝난 하트비트 실행은 공용 실행 성공 표지를 써요", () => {
  assert.deepEqual(STATE.succeeded, { sym: "✓", text: "성공", tone: "ok" });
  assert.match(read("ui/src/pages/heartbeat.tsx"), /const WAKE_STATE[\s\S]*?done: STATE\.succeeded!,/);
});

test("위임 버튼의 실행 결과는 토스트로 알려요", () => {
  const work = read("ui/src/pages/work.tsx");
  const button = work.slice(work.lastIndexOf("<ActionButton", work.indexOf("heldToast(r.hold)")), work.indexOf("<Bot /> 담당에게 위임"));
  assert.match(button, /\btoastOnly\b/);
  assert.match(button, /heldToast\(r\.hold\)/);
});

test("반증에서 찾은 은퇴·대기 차례·감사 문구도 가져오기를 써요", () => {
  assert.match(read("ui/src/lib/confirm.ts"), /일을 맡지도, 스스로 가져오지도 않아요/);
  assert.match(read("ui/src/lib/empty.ts"), /개를 먼저 가져가요 - 그다음 차례예요/);
  const audit = read("ui/src/lib/audit-text.ts");
  assert.match(audit, /"delegate\.queue\.reclaim": "위임 대기열에서 다시 가져옴"/);
  assert.match(audit, /"work\.checkout": "이슈 가져옴"/);
});
