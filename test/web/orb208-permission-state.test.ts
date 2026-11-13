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
import * as setup from "../../ui/src/lib/setup.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

type RequestView = { id: string; status: string; answer: string | null; appliedAt: string | null; effectLive: boolean };
type RunView = { id: string; writeDenied: boolean; permissionRequestId: string | null; permissionRequest: RequestView | null };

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


async function issued() { const x = await world(); const id = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]); return { ...x, id, card: cards(x.app)[0]!, view: async () => (await x.runs()).find(r => r.id === id)! }; }
async function applied(ans: string) { const x = await issued(); receiveApproval(x.app, { id: x.card.id, answer: ans, personId: x.owner.id, seenViewHash: x.card.viewHash, channel: "web", identityVerified: true }); applyApproval(x.app, x.card.id, `person:${x.owner.id}`); return x; }
const note = (p: unknown) => setup.writeDeniedNote({ writeDenied: true, permissionRequest: p });
const req = (fields: Record<string, unknown> = {}) => ({ id: "apr-test", status: "applied", answer: "approve", appliedAt: "2026-11-13T00:00:00Z", effectLive: true, ...fields });
test("API 열린 요청 상태와 기존 id", async () => { const x = await issued(); const r = await x.view(); assert.equal(r.permissionRequest?.status, "open"); assert.equal(r.permissionRequestId, x.card.id); });
for (const answer of ["approve", "reject"]) test(`API ${answer} 접수만으로 권한 적용 아님`, async () => { const x = await issued(); receiveApproval(x.app, { id: x.card.id, answer, personId: x.owner.id, seenViewHash: x.card.viewHash, channel: "web", identityVerified: true }); const r = await x.view(); assert.equal(r.permissionRequest?.status, "answered"); assert.equal(r.permissionRequest?.effectLive, false); assert.equal(getBrain(x.app, "ro207").permission, "read-only"); assert.match(setup.writeDeniedNote(r)!.text, /접수.*적용 전/); });
test("API 승인 적용은 기록과 현재 효과, 기존 id는 null", async () => { const x = await applied("approve"); const r = await x.view(); assert.equal(r.permissionRequest?.status, "applied"); assert.equal(r.permissionRequest?.effectLive, true); assert.ok(r.permissionRequest?.appliedAt); assert.equal(r.permissionRequestId, null); assert.match(setup.writeDeniedNote(r)!.text, /승인해 적용했어요/); assert.doesNotMatch(setup.writeDeniedNote(r)!.text, /읽기 전용이에요/); });
test("API 거절 적용은 넓히지 않음", async () => { const x = await applied("reject"); const r = await x.view(); assert.equal(r.permissionRequest?.answer, "reject"); assert.match(setup.writeDeniedNote(r)!.text, /거절했어요/); assert.equal(getBrain(x.app, "ro207").permission, "read-only"); });
test("API 보류 적용은 권한 확대 아님", async () => { const x = await applied("hold"); assert.match(setup.writeDeniedNote(await x.view())!.text, /보류로 닫혔어요/); });
for (const status of ["expired", "superseded"]) test(`API ${status}를 적용으로 표시 안 함`, async () => { const x = await issued(); x.app.db.prepare("UPDATE approvals SET status = ? WHERE id = ?").run(status, x.card.id); const r = await x.view(); assert.equal(r.permissionRequestId, null); assert.equal(r.permissionRequest?.status, status); assert.doesNotMatch(setup.writeDeniedNote(r)!.text, /승인해 적용/); });
test("API 다른 실행에 같은 요청을 붙이지 않음", async () => { const x = await issued(); const other = ended(x.app, x.p.id, x.w.id, [{ tool: "write", count: 1 }]); assert.equal((await x.runs()).find(r => r.id === other)!.permissionRequest, null); });
test("API 거부 없는 실행은 요청 없음", async () => { const x = await world(); const id = ended(x.app, x.p.id, x.w.id, null); const r = (await x.runs()).find(r => r.id === id)!; assert.equal(r.permissionRequest, null); assert.equal(setup.writeDeniedNote(r), null); });
test("API 새 응답에 본문·payload 없이 다섯 필드만", async () => { const x = await issued(); assert.deepEqual(Object.keys((await x.view()).permissionRequest!).sort(), ["answer", "appliedAt", "effectLive", "id", "status"]); });
test("권한을 되돌리면 적용 이력과 현재 효과 구분", async () => { const x = await applied("approve"); saveBrain(x.app, { name: "ro207", kind: "fake", permission: "read-only", options: { scenario: "deny" } }, "test"); const r = await x.view(); assert.equal(r.permissionRequest?.effectLive, false); assert.match(setup.writeDeniedNote(r)!.hint!, /현재 권한/); });
test("화면은 적용 후 현재 권한 확인 안내도 함께 표시", () => { const r = note(req({ effectLive: false }))!; assert.match(r.text, /승인해 적용/); assert.ok(r.href); assert.match(r.hint!, /현재 권한/); });
test("모르는 상태는 기존 안내", () => assert.equal(note(req({ status: "future" }))!.hint, setup.WIDEN_IN_BRAINS));
test("적용 시각 빠진 승인은 적용됨으로 단정 안 함", () => assert.doesNotMatch(note(req({ appliedAt: null }))!.text, /승인해 적용/));
test("옛 응답은 기존 링크와 안내 유지", () => { assert.equal(setup.writeDeniedNote({ writeDenied: true, permissionRequestId: "apr-old" })!.href, "#/approvals/apr-old"); assert.equal(setup.writeDeniedNote({ writeDenied: true })!.hint, setup.WIDEN_IN_BRAINS); });
test("거부가 없으면 요청이 있어도 띠 없음", () => assert.equal(setup.writeDeniedNote({ writeDenied: false, permissionRequest: req() }), null));
