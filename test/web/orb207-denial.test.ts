// ORB-207 일감 상세의 위임 run — 쓰기가 거부된 run 에는 writeDenied, 그 run 을 근거로 한 열린 권한 넓히기 요청이 있으면 그 id.
// 다시 나면 빨개지는 것: 쓰기가 거부된 위임이 "바뀐 파일이 없어요"로만 보여 이유·다음 길이 없는 것, 닫힌 요청으로 링크가 가는 것.
// 판정은 구조 신호(refs.permissionDenials)만 — 요청 발급과 같은 함수(writeDenials).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { BRAIN_PERMISSION_KIND } from "../../src/approvals/brain-permission.ts";
import { brainFingerprint, getBrain, saveBrain } from "../../src/brains/index.ts";
import type { App } from "../../src/core/app.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createWork } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

type RunView = { id: string; writeDenied: boolean; permissionRequestId: string | null };

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "가게" }, "test");
  const w = createWork(app, { projectId: p.id, title: "README 에 한 줄" }, "test");
  saveBrain(app, { name: "ro207", kind: "fake", permission: "read-only", options: { scenario: "deny" } }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const runs = async (): Promise<RunView[]> => {
    const r = await o.get(`/api/work/${w.id}/runs`);
    assert.equal(r.status, 200, r.text);
    return (r.json as { runs: RunView[] }).runs;
  };
  return { app, owner, p, w, runs };
}

/** 끝난 위임 run — denials 가 있으면 refs 에 남긴다(어댑터 구조 신호 흉내). 끝나는 순간 run 끝 리스너가 요청을 낼 수 있다. */
function ended(app: App, projectId: string, workItemId: string, denials: unknown): string {
  const r = startRun(app, { kind: "delegate", projectId, workItemId, brain: "ro207" });
  endRun(app, r.id, { status: "held", outcome: "no-change", refs: { brainFingerprint: brainFingerprint(getBrain(app, "ro207")), ...(denials === null ? {} : { permissionDenials: denials }) } });
  return r.id;
}
const cards = (app: App): Approval[] => listApprovals(app, { kind: BRAIN_PERMISSION_KIND });

test("ORB-207- 쓰기 거부 refs 가 있는 run + 열린 요청 → writeDenied true, permissionRequestId 가 그 요청", async () => {
  const x = await world();
  const runId = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 2 }]);
  const [card] = cards(x.app);
  assert.ok(card, "근거가 있는데 권한 넓히기 요청이 나지 않았다");
  assert.equal(card.payload.evidenceRunId, runId);
  const v = (await x.runs()).find((r) => r.id === runId)!;
  assert.equal(v.writeDenied, true);
  assert.equal(v.permissionRequestId, card.id);
  // 접수(answered)만 된 요청도 열린 요청이다 — 링크는 남는다.
  receiveApproval(x.app, { id: card.id, answer: "approve", personId: x.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.equal((await x.runs()).find((r) => r.id === runId)!.permissionRequestId, card.id);
});

test("ORB-207- 요청이 거절로 적용돼 닫히면 permissionRequestId 는 null — 거부 사실(writeDenied)은 남는다", async () => {
  const x = await world();
  const runId = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]);
  const [card] = cards(x.app);
  receiveApproval(x.app, { id: card!.id, answer: "reject", personId: x.owner.id, seenViewHash: card!.viewHash, channel: "web", identityVerified: true });
  applyApproval(x.app, card!.id, `person:${x.owner.id}`);
  const v = (await x.runs()).find((r) => r.id === runId)!;
  assert.equal(v.writeDenied, true);
  assert.equal(v.permissionRequestId, null, "닫힌 요청으로 링크를 줬다");
});

test("ORB-207- 요청이 승인으로 적용돼 닫혀도 permissionRequestId 는 null", async () => {
  const x = await world();
  const runId = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]);
  const [card] = cards(x.app);
  receiveApproval(x.app, { id: card!.id, answer: "approve", personId: x.owner.id, seenViewHash: card!.viewHash, channel: "web", identityVerified: true });
  applyApproval(x.app, card!.id, `person:${x.owner.id}`);
  assert.equal(getBrain(x.app, "ro207").permission, "workspace-write");
  assert.equal((await x.runs()).find((r) => r.id === runId)!.permissionRequestId, null);
});

test("ORB-207- 거부 없는 no-change 는 writeDenied false · permissionRequestId null", async () => {
  const x = await world();
  const runId = ended(x.app, x.p.id, x.w.id, null);
  assert.equal(cards(x.app).length, 0);
  const v = (await x.runs()).find((r) => r.id === runId)!;
  assert.equal(v.writeDenied, false);
  assert.equal(v.permissionRequestId, null);
});

test("ORB-207- 쓰기 도구가 아닌 거부(Bash·run·기타)만 있으면 writeDenied false — 넓혀도 열리지 않는 도구는 근거가 아니다", async () => {
  const x = await world();
  const runId = ended(x.app, x.p.id, x.w.id, [{ tool: "Bash", count: 3 }, { tool: "run", count: 1 }, { tool: "기타", count: 2 }]);
  assert.equal(cards(x.app).length, 0);
  const v = (await x.runs()).find((r) => r.id === runId)!;
  assert.equal(v.writeDenied, false);
  assert.equal(v.permissionRequestId, null);
});

test("ORB-207- 다른 run 을 근거로 한 열린 요청은 이 run 에 붙지 않는다", async () => {
  const x = await world();
  const first = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]);
  // 같은 프로필의 열린 요청이 이미 있어 두 번째 run 으로는 새 요청이 나지 않는다.
  const second = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]);
  assert.equal(cards(x.app).length, 1);
  const vs = await x.runs();
  assert.equal(vs.find((r) => r.id === first)!.permissionRequestId, cards(x.app)[0]!.id);
  const s = vs.find((r) => r.id === second)!;
  assert.equal(s.writeDenied, true);
  assert.equal(s.permissionRequestId, null);
});
