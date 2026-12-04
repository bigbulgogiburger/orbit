import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityAnnouncement, activityView, activityWhat, activityWho } from "../../ui/src/lib/activity-view.ts";
import { activityRender } from "../helpers/activity-render.ts";

// ORB-530 (R10): 홈 「지금 · 방금 끝난 일」의 배포 줄은 「배포 · <대상> · 빌드 #N」과 카드를 적용한 사람 이름으로 보인다.
// 정말 모를 때만 「이름 모름」. 에이전트 줄과 배포 아닌 manual 줄은 지금과 같다.
const now = Date.now();
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const deployRun: ActivityRun = {
  id: "run-deploy", agent: null, project: { id: "p", name: "shop-api" }, issue: null,
  kind: "manual", status: "succeeded", stage: "done", startedAt: at(-75), stageStartedAt: at(-5),
  lastProgressAt: at(-75), endedAt: at(-5), waitingForHuman: false, activities: [],
  deploy: { target: "운영 API", build: 12, by: "김배포" },
};
const agentRun: ActivityRun = {
  id: "run-a123", agent: { id: "a", name: "backend-dev", role: null, look: null },
  project: { id: "p", name: "shop-api" }, issue: { id: "w1", title: "API 주문 내역 요약 추가" },
  kind: "delegate", status: "running", stage: "brain", startedAt: at(-245),
  stageStartedAt: at(-245), lastProgressAt: at(-8), endedAt: null, waitingForHuman: false,
  activities: [{ at: at(-8), kind: "read", target: "summary.test.ts" }],
};
let render: ReturnType<typeof activityRender>;
test.before(() => { render = activityRender(now); });

const whoOf = (html: string) => /<span class="rl-name"><span title="([^"]*)">/.exec(html)?.[1];
const issueOf = (html: string) => /<span class="rl-issue" title="([^"]*)">/.exec(html)?.[1];

test("a deploy row names the target, the build and the person who applied the card", () => {
  const html = render("RunLine", { run: deployRun, connected: true });
  assert.equal(whoOf(html), "김배포");
  assert.equal(issueOf(html), "배포 · 운영 API · 빌드 #12");
  assert.match(html, /href="#\/runs\?run=run-deploy"/);
  assert.doesNotMatch(html, /이름 모름|사람이 시작/);
  const running = render("RunLine", { run: { ...deployRun, status: "running", stage: null, endedAt: null, lastProgressAt: at(-3) }, connected: true });
  assert.equal(whoOf(running), "김배포");
  assert.equal(issueOf(running), "배포 · 운영 API · 빌드 #12");
  const mini = render("RunLine", { run: deployRun, connected: true, variant: "mini" });
  assert.match(mini, /<span class="rl-name">김배포<\/span>/);
});

test("unknown parts of a deploy are left out, and only an unknown person reads 이름 모름", () => {
  const noPerson = render("RunLine", { run: { ...deployRun, deploy: { target: "운영 API", build: 12, by: null } }, connected: true });
  assert.equal(whoOf(noPerson), "이름 모름");
  assert.equal(issueOf(noPerson), "배포 · 운영 API · 빌드 #12");
  assert.equal(activityWhat({ ...deployRun, deploy: { target: "운영 API", build: null, by: "김배포" } }), "배포 · 운영 API");
  assert.equal(activityWhat({ ...deployRun, deploy: { target: null, build: 12, by: "김배포" } }), "배포 · 빌드 #12");
  assert.equal(activityWhat({ ...deployRun, deploy: { target: null, build: null, by: null } }), "배포");
  assert.equal(activityWho({ ...deployRun, deploy: { target: null, build: null, by: null } }), "이름 모름");
  assert.doesNotMatch(noPerson, /사람이 시작|빌드 #null|undefined/);
});

test("agent rows and other manual rows read as before", () => {
  const agent = render("RunLine", { run: agentRun, connected: true });
  assert.equal(whoOf(agent), "backend-dev");
  assert.equal(issueOf(agent), "API 주문 내역 요약 추가");
  assert.equal(activityWho(agentRun), "backend-dev");
  assert.equal(activityWhat(agentRun), "API 주문 내역 요약 추가");
  for (const other of [{ ...deployRun, deploy: null }, { ...deployRun, deploy: undefined }]) {
    const html = render("RunLine", { run: other, connected: true });
    assert.equal(whoOf(html), "이름 모름");
    assert.equal(issueOf(html), "사람이 시작");
    assert.doesNotMatch(html, /배포|김배포/);
  }
  const diagnosis = render("RunLine", { run: { ...deployRun, deploy: null, status: "running", stage: "diagnosis", endedAt: null, lastProgressAt: at(-3) }, connected: true });
  assert.equal(issueOf(diagnosis), "모니터링 진단");
});

test("the spoken announcement uses the same name as the row", () => {
  const running = { ...deployRun, status: "running" as const, stage: null, endedAt: null, startedAt: at(-200), stageStartedAt: null, lastProgressAt: at(-200) };
  const before = activityView(running, now - 100_000, { connected: true });
  const after = activityView(running, now, { connected: true });
  assert.notEqual(before.state, after.state);
  assert.equal(activityAnnouncement(running, before, after), `김배포, ${after.main}`);
  assert.equal(activityAnnouncement({ ...running, deploy: { target: null, build: null, by: null } }, before, after), `이름 모름, ${after.main}`);
  assert.equal(activityAnnouncement(agentRun, { state: "active", stage: "x" }, activityView(agentRun, now, { connected: true })), "backend-dev, 변경을 만드는 중");
});
