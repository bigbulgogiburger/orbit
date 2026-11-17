// ORB-327 댓글 2 — 착수 카드 본문 '출처: local · 만든 이: observe' 원값 → 이름. 관측 일감은 원천 이름표, 사람이 만든 일감은 'Orbit 에서 만든 일감'.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listApprovals } from "../../src/approvals/approvals.ts";
import { workerOf } from "../../src/core/hooks.ts";
import { DELEGATE_START } from "../../src/delegate/index.ts";
import { createWork } from "../../src/org/work.ts";
import { cleanup, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const worker = () => workerOf("delegate")!;
const cardBody = async (w: ReturnType<typeof world>, workItemId: string): Promise<string> => {
  await worker()(w.app, { agentId: w.agent.id, workItemId, reason: "시험 집기" });
  const a = listApprovals(w.app, { kind: DELEGATE_START }).find((x) => x.subjectKey === workItemId);
  assert.ok(a, "착수 카드가 없다");
  return a.body;
};

test("ORB-327 착수 카드 '출처' 줄: 사람이 만든 이슈는 'Orbit 에서 만든 이슈 · 만든 이: <이름>', 모니터링 이슈는 '모니터링 소스 <이름표> 에서 모은 에러 · 만든 이: 모니터링(자동)'", async () => {
  const w = world();
  const human = await cardBody(w, w.work.id);
  assert.match(human, /^출처: Orbit 에서 만든 이슈 · 만든 이: 주인$/m); // GUARD:orb327-card-origin
  const ob = createWork(w.app, { projectId: w.project.id, kind: "incident", priority: "P2", title: "모니터링 에러", body: "TypeError", assigneeAgentId: w.agent.id, labels: ["ssh web-1"], externalRef: `observe:${"a".repeat(64)}` }, "observe");
  const obBody = await cardBody(w, ob.id);
  assert.match(obBody, /^출처: 모니터링 소스 ssh web-1 에서 모은 에러 · 만든 이: 모니터링\(자동\)$/m);
  assert.doesNotMatch(obBody, /출처: local|만든 이: observe/);
});
