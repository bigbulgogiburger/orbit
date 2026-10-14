// SI/SM 시험 도우미 — 메모리 DB 앱·손으로 움직이는 시계·고객사(가상)·SLA 정책·프로젝트. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
// 시험 자료에는 실제 고객사 이름을 쓰지 않는다 — "가상고객-…" 만 쓴다.
import { type Approval, applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import type { App } from "../../src/core/app.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember, type Person, type Project } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { checkoutWork, finishCheckout, transitionWork } from "../../src/org/work.ts";
import { type Customer, type SlaPolicy, type SlaTargets, createCustomer, createSlaPolicy, linkProjectCustomer } from "../../src/sism/index.ts";
import { type Clock, clock, orgApp } from "../org/helpers.ts";

export const STD_TARGETS: SlaTargets = {
  P1: { respondMin: 30, resolveMin: 240 },
  P2: { respondMin: 60, resolveMin: 480 },
  P3: { respondMin: 240, resolveMin: 1440 },
  P4: { respondMin: 480, resolveMin: 4320 },
};

export type World = { app: App; clock: Clock; owner: Person; approver: Person; project: Project; policy: SlaPolicy; customer: Customer };

/** 주인(owner)·승인자(프로젝트 approver)·SLA 정책(24시간)·계약 기간이 2026년인 가상 고객사·그 고객사에 이은 프로젝트. */
export function world(start = "2026-10-13T09:00:00.000Z"): World {
  const c = clock(start);
  const app = orgApp({ now: c.now });
  app.env = {};
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자" }, "test");
  const project = createProject(app, { name: "운영-가", mode: "sm" }, "test");
  setMember(app, project.id, approver.id, "approver", "test");
  const policy = createSlaPolicy(app, { name: "기본 24시간", targets: STD_TARGETS }, "test");
  const customer = createCustomer(app, { name: "가상고객-하나", contractStart: "2026-01-01", contractEnd: "2026-12-31", contact: "담당 가", slaPolicyId: policy.id }, "test");
  linkProjectCustomer(app, project.id, customer.id, "test");
  return { app, clock: c, owner, approver, project, policy, customer };
}

/** 승인자가 본 화면 그대로 답을 접수하고(웹), 적용까지 한다. */
export function approveAndApply(app: App, a: Approval, by: Person): Approval {
  receiveApproval(app, { id: a.id, answer: "approve", personId: by.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  return applyApproval(app, a.id, `person:${by.id}`);
}

let agentSeq = 0;
/** 일감을 끝까지(체크아웃 → 검토 중 → 끝) 옮긴다 — 진행 중이 된 순간이 첫 응답, 끝난 순간이 해결 시각. */
export function complete(app: App, projectId: string, workItemId: string, o: { respondAfterMin?: number; resolveAfterMin?: number; clock?: Clock } = {}): void {
  const agent = createAgent(app, { name: `doer-${++agentSeq}`, role: "builder", projectId }, "test");
  if (o.clock !== undefined && o.respondAfterMin !== undefined) o.clock.advance(o.respondAfterMin * 60);
  const run = startRun(app, { kind: "manual", agentId: agent.id, projectId, workItemId });
  if (checkoutWork(app, workItemId, run.id, agent.id) === null) throw new Error("체크아웃 실패");
  if (o.clock !== undefined && o.resolveAfterMin !== undefined) o.clock.advance(o.resolveAfterMin * 60);
  finishCheckout(app, workItemId, run.id, "in_review", "test");
  transitionWork(app, workItemId, "done", "test");
}
