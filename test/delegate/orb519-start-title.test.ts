// ORB-519 D6 - 시작(위임) 카드의 표시용 이슈 제목 구간(display.issue).
// 서버가 카드 제목 안에서 이슈 제목이 시작하는 자리와 그 글자를 따로 싣는다. viewHash 입력과 제목 원문은 그대로다
// (열린 카드가 밀려나지 않고, 거절한 카드를 다시 조르지 않는다). 구간이 저장 제목과 글자까지 맞지 않으면 싣지 않는다(fail-closed).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, approvalViewHash, getApproval, issueApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { DELEGATE_START, proposeDelegateStart } from "../../src/delegate/index.ts";
import { updateProject } from "../../src/org/projects.ts";
import { type WorkItem, createWork } from "../../src/org/work.ts";
import { cardTitleView } from "../../ui/src/lib/card-text.ts";
import { cleanup, stubAdmissions, world, type World } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const MONITOR = "모니터링: ERROR … …   … path=/api/orders";
/** 일감 제목을 카드에 넣을 때의 모양(clean - 공백 줄이기) - 시험이 서버 함수를 부르지 않고 글자로 적는다. */
const MONITOR_SHOWN = "모니터링: ERROR … … … path=/api/orders";

const workOf = (w: World, title: string): WorkItem => createWork(w.app, { projectId: w.project.id, title, body: "본문" }, `person:${w.owner.id}`);
const rename = (w: World, name: string): void => {
  updateProject(w.app, w.project.id, { name }, "test");
};
const propose = (w: World, work: WorkItem): Approval => {
  const r = proposeDelegateStart(w.app, { workItemId: work.id, actor: `person:${w.owner.id}` });
  assert.equal(r.outcome, "proposed");
  assert.ok(r.approval);
  return r.approval;
};
const segment = (a: Approval): string => a.title.slice(a.display!.issue.start, a.display!.issue.start + a.display!.issue.text.length);

test("D6 모니터링 이슈 카드: display.issue 는 저장 제목 안 이슈 구간의 자리와 글자 그대로예요", () => {
  const w = world();
  rename(w, "shop");
  const a = propose(w, workOf(w, MONITOR));
  assert.equal(a.title, `shop: '${MONITOR_SHOWN}'를 lead-one 에게 위임할까요?`);
  assert.deepEqual(a.display, { issue: { start: "shop: '".length, text: MONITOR_SHOWN } });
  assert.equal(segment(a), MONITOR_SHOWN);
  // 다시 읽어도(DB 칸) 같은 값
  assert.deepEqual(getApproval(w.app, a.id).display, { issue: { start: 7, text: MONITOR_SHOWN } });
});

test("D6 제목 원문 · viewHash 는 이번 변경 전 공식 그대로예요 - display 는 해시 · payload 밖", () => {
  const w = world();
  rename(w, "shop");
  const work = workOf(w, MONITOR);
  const a = propose(w, work);
  const expectedTitle = `shop: '${MONITOR_SHOWN}'를 lead-one 에게 위임할까요?`;
  const raw = w.app.db.prepare("SELECT title, view_hash, payload FROM approvals WHERE id = ?").get(a.id) as { title: string; view_hash: string; payload: string };
  assert.equal(raw.title, expectedTitle);
  const before = approvalViewHash({ kind: DELEGATE_START, subjectKey: work.id, projectId: w.project.id, title: expectedTitle, body: a.body, options: a.options, recommend: "approve", payload: a.payload });
  assert.equal(raw.view_hash, before);
  assert.equal(a.viewHash, before);
  // payload 는 스냅샷 칸만(표시 값이 효과 입력에 섞이지 않는다). decision 은 ORB-529 의 결정 지문
  assert.deepEqual(Object.keys(JSON.parse(raw.payload)).sort(), ["agentId", "baseCommit", "brain", "brainFingerprint", "decision", "repoRoot", "workItemId", "workVersion"]);
  assert.equal("display" in JSON.parse(raw.payload), false);
});

test("D6 display 없이 이미 열린 같은 카드(옛 카드)는 다시 발급해도 같은 카드 · 밀려나지 않음 · display null", () => {
  const w = world();
  const work = workOf(w, MONITOR);
  const first = propose(w, work);
  w.app.db.prepare("UPDATE approvals SET display = NULL WHERE id = ?").run(first.id);
  const again = propose(w, work);
  assert.equal(again.id, first.id);
  assert.equal(again.version, first.version);
  assert.equal(again.status, "open");
  assert.equal(again.display, null);
  const cards = listApprovals(w.app, { kind: DELEGATE_START }).filter((x) => x.subjectKey === work.id);
  assert.deepEqual(cards.map((x) => x.status), ["open"]);
});

test("D6 거절을 적용한 같은 스냅샷은 다시 조르지 않아요(declined)", () => {
  const w = world();
  const work = workOf(w, MONITOR);
  const a = propose(w, work);
  const r = receiveApproval(w.app, { id: a.id, answer: "reject", personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, r.id, `person:${w.owner.id}`);
  assert.deepEqual(proposeDelegateStart(w.app, { workItemId: work.id, actor: `person:${w.owner.id}` }), { outcome: "declined", approval: null });
});

test("D6 프로젝트 이름 「고객  서울」(두 칸): 구간 자리는 한 칸으로 줄인 앞부분 길이예요", () => {
  const w = world();
  rename(w, "고객  서울");
  const a = propose(w, workOf(w, MONITOR));
  assert.equal(a.title, `고객 서울: '${MONITOR_SHOWN}'를 lead-one 에게 위임할까요?`);
  assert.deepEqual(a.display, { issue: { start: "고객 서울: '".length, text: MONITOR_SHOWN } });
  assert.equal(segment(a), MONITOR_SHOWN);
});

test("D6 프로젝트 이름 「고객: '서울」: 첫 「: '」가 아니라 서버가 만든 자리예요", () => {
  const w = world();
  rename(w, "고객: '서울");
  const a = propose(w, workOf(w, MONITOR));
  assert.equal(a.title, `고객: '서울: '${MONITOR_SHOWN}'를 lead-one 에게 위임할까요?`);
  assert.deepEqual(a.display, { issue: { start: "고객: '서울: '".length, text: MONITOR_SHOWN } });
});

test("D6 프로젝트 이름에 자리표(「고객: '서울: '모니터링: … …」) + 일반 이슈: 구간은 일반 이슈 글자뿐이에요", () => {
  const w = world();
  rename(w, "고객: '서울: '모니터링: … …");
  const a = propose(w, workOf(w, "일반 이슈"));
  assert.equal(a.title, "고객: '서울: '모니터링: … …: '일반 이슈'를 lead-one 에게 위임할까요?");
  assert.deepEqual(a.display, { issue: { start: "고객: '서울: '모니터링: … …: '".length, text: "일반 이슈" } });
});

test("D6 80자 이름 + 110자 이슈 + NBSP 담당: 200자에서 잘리고 끝 공백이 다듬어져도 구간은 저장 제목과 맞아요", () => {
  const w = world();
  const name = "가".repeat(80);
  const issue = "나".repeat(110);
  rename(w, name);
  w.app.db.prepare("UPDATE agents SET name = ? WHERE id = ?").run("A   B", w.agent.id);
  const a = propose(w, workOf(w, issue));
  // 200자로 자르면 담당 이름의 NBSP 에서 끝나고, 저장할 때 끝 공백을 다듬어 197자가 된다
  assert.equal(a.title, `${name}: '${issue}'를 A`);
  assert.equal(a.title.length, 197);
  assert.deepEqual(a.display, { issue: { start: 83, text: issue } });
  assert.equal(segment(a), issue);
});

test("D6 issueApproval: 저장 제목과 어긋난 display 는 저장하지 않아요(null) - 맞는 것만 저장", () => {
  const w = world();
  const base = { kind: DELEGATE_START, projectId: w.project.id, title: "  p: '이슈'를 a 에게 위임할까요?  ", body: "본문", createdBy: "test" };
  let n = 0;
  const issue = (display: unknown): Approval => issueApproval(w.app, { ...base, subjectKey: `s-${++n}`, display } as Parameters<typeof issueApproval>[1]);
  // 다듬은 제목(앞 두 칸이 빠짐) 기준 자리 4 의 「이슈」
  assert.deepEqual(issue({ issue: { start: 4, text: "이슈" } }).display, { issue: { start: 4, text: "이슈" } });
  assert.equal(issue({ issue: { start: 6, text: "이슈" } }).display, null, "다듬기 전 자리");
  assert.equal(issue({ issue: { start: 4, text: "다른" } }).display, null, "글자가 다름");
  assert.equal(issue({ issue: { start: 4, text: "" } }).display, null, "빈 글");
  // 음수 자리는 slice 가 끝에서 세어 「위임할」과 맞아 버린다 - 0 이상의 정수만 받는다
  assert.equal(issue({ issue: { start: -6, text: "위임할" } }).display, null, "음수 자리");
  // 4.5 도 slice 는 4 로 내려 「이슈」와 맞는다
  assert.equal(issue({ issue: { start: 4.5, text: "이슈" } }).display, null, "정수가 아님");
  assert.equal(issue({ issue: { start: "4", text: "이슈" } }).display, null, "수가 아님");
  assert.equal(issue(undefined).display, null, "없음");
});

test("D6 이슈 제목의 120번째 UTF-16 자리에 이모지가 걸려도 다시 읽은 카드의 자리표를 접어요", () => {
  const w = world();
  const project = "shop: '";
  rename(w, "shop");
  const prefix = "모니터링: log … … ";
  const issue = prefix + "a".repeat(119 - prefix.length);
  const work = workOf(w, `${issue}🙂 tail`);
  const a = propose(w, work);
  const stored = getApproval(w.app, a.id);
  // 기존 해시는 SQLite가 U+FFFD로 치환하기 전의 제목으로 계산해요.
  const oldTitle = `${project}${issue}\ud83d'를 lead-one 에게 위임할까요?`;
  const oldHash = approvalViewHash({ kind: DELEGATE_START, subjectKey: work.id, projectId: w.project.id,
    title: oldTitle, body: a.body, options: a.options, recommend: "approve", payload: a.payload });
  assert.equal(stored.title, oldTitle.replace("\ud83d", "\ufffd"));
  assert.equal(stored.viewHash, oldHash);
  assert.deepEqual(stored.display, { issue: { start: project.length, text: issue } });
  assert.equal(cardTitleView(stored), `${project}${issue.replace("… …", "…")}\ufffd'를 lead-one에게 위임할까요?`);
});
