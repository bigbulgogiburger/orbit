// 스킬 API 시험(ORB-30) — 프로젝트 스킬은 그 프로젝트의 owner·approver, 전체 스킬은 전체 owner 만 제안·끄기·되돌리기.
// 켜기는 스킬 API 에 없다 — 승인 카드(/api/approvals/:id/answer → apply)로만 켜진다. run 에서 스킬 요약 요청도 그 프로젝트의 결정 권한이 필요하다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after } from "node:test";
import { getApproval } from "../../src/approvals/approvals.ts";
import { addPerson } from "../../src/org/projects.ts";
import type { Project } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { listSkills } from "../../src/skills/skills.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const md = (name: string, body: string): string => `---json\n${JSON.stringify({ name, description: `${name} 설명` })}\n---\n${body}\n`;

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 알파의 프로젝트 owner
  const carol = addPerson(app, { name: "캐럴", role: "approver" }, "test"); // 알파의 approver
  const bob = addPerson(app, { name: "밥", role: "approver" }, "test"); // 어느 프로젝트 구성원도 아님
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, alice.id));
  const c = client(ws, await login(app, ws, carol.id));
  const b = client(ws, await login(app, ws, bob.id));
  const alpha = (await o.post("/api/projects", { name: "알파" })).json as Project;
  const beta = (await o.post("/api/projects", { name: "베타" })).json as Project;
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${carol.id}`, { role: "approver" })).status, 200);
  return { app, o, a, c, b, alpha, beta };
}

type Proposal = { skill: { id: string; status: string; version: number }; approval: { id: string; viewHash: string } };

test("reject: 프로젝트 스킬 제안은 그 프로젝트의 owner·approver 만 — 남은 403 이고 제안·파일·카드가 생기지 않는다", async () => {
  const { app, a, c, b, alpha, beta } = await world();
  assert.equal((await b.post("/api/skills", { scope: "project", projectId: alpha.id, text: md("deploy", "남이 냄") })).status, 403, "구성원 아닌 approver");
  assert.equal((await a.post("/api/skills", { scope: "project", projectId: beta.id, text: md("deploy", "남이 냄") })).status, 403, "다른 프로젝트 owner");
  assert.equal(listSkills(app).length, 0);
  const r = await c.post("/api/skills", { scope: "project", projectId: alpha.id, text: md("deploy", "1. 테스트") });
  assert.equal(r.status, 200, r.text);
  const p = r.json as Proposal;
  assert.equal(p.skill.status, "proposed");
  assert.equal(getApproval(app, p.approval.id).kind, "skill-activate");
  assert.equal((await c.post("/api/skills", { scope: "project", projectId: alpha.id, text: md("Bad_Name", "x") })).status, 400);
});

test("reject: 전체 스킬은 전체 owner 만 제안·끄기 — 프로젝트 owner·approver 는 403", async () => {
  const { app, o, a, c } = await world();
  assert.equal((await c.post("/api/skills", { scope: "global", text: md("commit-style", "type: 설명") })).status, 403);
  assert.equal((await a.post("/api/skills", { scope: "global", text: md("commit-style", "type: 설명") })).status, 403);
  assert.equal(listSkills(app).length, 0);
  const p = (await o.post("/api/skills", { scope: "global", text: md("commit-style", "type: 설명") })).json as Proposal;
  assert.equal((await c.post(`/api/skills/${p.skill.id}/retire`, {})).status, 403);
  assert.equal(listSkills(app)[0]?.status, "proposed");
  assert.equal((await o.post(`/api/skills/${p.skill.id}/retire`, {})).status, 200);
});

test("켜기는 카드로만 — 답을 접수만 하면 꺼져 있고 적용하면 켜진다 · 끄기·되돌리기는 그 프로젝트 사람만 · 본문은 글 그대로", async () => {
  const { app, a, c, b, alpha } = await world();
  const text = md("pay-retry", "1. 응답 코드 확인 <script>alert(1)</script>");
  const p = (await c.post("/api/skills", { scope: "project", projectId: alpha.id, text })).json as Proposal;
  const ans = await c.post(`/api/approvals/${p.approval.id}/answer`, { answer: "approve", seenViewHash: p.approval.viewHash });
  assert.equal(ans.status, 200, ans.text);
  const mid = (await c.get(`/api/skills?projectId=${alpha.id}`)).json as { skills: { id: string; status: string; card: { status: string } | null }[] };
  assert.equal(mid.skills[0]?.status, "proposed", "접수만으로 켜졌다");
  assert.equal(mid.skills[0]?.card?.status, "answered");
  assert.equal((await a.post(`/api/approvals/${p.approval.id}/apply`, {})).status, 200);
  const one = (await c.get(`/api/skills/${p.skill.id}`)).json as { skill: { status: string }; text: string; hashOk: boolean };
  assert.equal(one.skill.status, "active");
  assert.equal(one.text, text, "본문이 바뀌어 왔다");
  assert.equal(one.hashOk, true);
  assert.equal((await b.post(`/api/skills/${p.skill.id}/retire`, {})).status, 403);
  assert.equal((await c.post(`/api/skills/${p.skill.id}/retire`, {})).status, 200);
  assert.equal((await b.post(`/api/skills/${p.skill.id}/revert`, {})).status, 403);
  const back = await a.post(`/api/skills/${p.skill.id}/revert`, {});
  assert.equal(back.status, 200, back.text);
  assert.equal((back.json as Proposal).skill.version, 2);
  assert.equal(listSkills(app, { status: "active" }).length, 0, "되돌리기가 카드 없이 켰다");
});

test("reject: run 에서 스킬 요약 요청 — 그 프로젝트의 결정 권한이 없으면 403, 대상이 아닌 run(위임 아님)은 409", async () => {
  const { app, c, b, alpha } = await world();
  const r = startRun(app, { kind: "watch", projectId: alpha.id, brain: "fake" });
  endRun(app, r.id, { status: "succeeded", outcome: "ok", refs: { receiptIds: ["rcpt-1"] } });
  assert.equal((await b.post(`/api/runs/${r.id}/skill-proposal`, {})).status, 403);
  const res = await c.post(`/api/runs/${r.id}/skill-proposal`, {});
  assert.equal(res.status, 409);
  assert.match(res.text, /위임 run 만/);
  const list = (await c.get(`/api/skills?projectId=${alpha.id}`)).json as { candidates: unknown[] };
  assert.equal(list.candidates.length, 0);
});

test("reject: 끄기는 본 상태를 보낸다 — '제안 거두기'를 연 사이 그 판이 켜졌으면 409 이고 켜진 스킬은 그대로", async () => {
  const { app, a, c, alpha } = await world();
  const p = (await c.post("/api/skills", { scope: "project", projectId: alpha.id, text: md("hotfix", "1. 되돌림 확인") })).json as Proposal;
  // 화면은 '제안' 상태를 보고 거두기 확인창을 열었다 — 그 사이 카드가 적용돼 켜진다.
  assert.equal((await c.post(`/api/approvals/${p.approval.id}/answer`, { answer: "approve", seenViewHash: p.approval.viewHash })).status, 200);
  assert.equal((await a.post(`/api/approvals/${p.approval.id}/apply`, {})).status, 200);
  const late = await c.post(`/api/skills/${p.skill.id}/retire`, { status: "proposed" });
  assert.equal(late.status, 409, late.text);
  assert.equal(listSkills(app, { status: "active" }).length, 1, "제안을 거두려다 켜진 스킬을 껐다");
  assert.equal((await c.post(`/api/skills/${p.skill.id}/retire`, { status: "bogus" })).status, 400);
  assert.equal((await c.post(`/api/skills/${p.skill.id}/retire`, { status: "active" })).status, 200);
  assert.equal(listSkills(app, { status: "active" }).length, 0);
});

test("files API — YAML 꾸러미·전체 파일 목록·코드 전문과 경고·해시가 카드와 상세에 묶이고 같은 바이트로 활성화된다", async () => {
  const { app, a, c, alpha } = await world();
  const files = [
    { path: "SKILL.md", content: "---\nname: api-bundle\ndescription: 배포 꾸러미\n---\n1. 확인\n" },
    { path: "references/check.md", content: "참고 글\n" },
    { path: "scripts/check.js", content: "throw new Error('실행하면 안 됨');\n" },
    { path: "assets/template.txt", content: "<script>자료로만 보기</script>\n" },
  ];
  const r = await c.post("/api/skills", { scope: "project", projectId: alpha.id, files });
  assert.equal(r.status, 200, r.text);
  const p = r.json as Proposal;
  const card = getApproval(app, p.approval.id);
  for (const f of files) {
    assert.ok(card.body.includes(f.path));
    assert.ok(card.body.includes(`${Buffer.byteLength(f.content)}B`));
    assert.ok(card.body.includes(createHash("sha256").update(f.content).digest("hex").slice(0, 12)));
  }
  assert.match(card.body, /실행 코드 — Orbit 은 실행하지 않습니다/);
  assert.ok(card.body.includes(files[2]!.content));
  const detail = (await c.get(`/api/skills/${p.skill.id}`)).json as { files: { path: string; content: string; size: number; sha256: string }[]; hashOk: boolean; skill: { proposalHash: string; status: string } };
  assert.equal(detail.hashOk, true);
  assert.equal(detail.skill.status, "proposed");
  assert.ok(card.body.includes(detail.skill.proposalHash));
  assert.deepEqual(detail.files.map(({ path, content }) => ({ path, content })), [...files].sort((x, y) => x.path < y.path ? -1 : 1));
  assert.equal((await c.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 200);
  assert.equal((await a.post(`/api/approvals/${card.id}/apply`, {})).status, 200);
  const active = (await c.get(`/api/skills/${p.skill.id}`)).json as typeof detail;
  assert.equal(active.skill.status, "active");
  assert.equal(active.hashOk, true);
  assert.deepEqual(active.files, detail.files);
});

test("reject: files 제안의 text 동시 입력·경로·비밀·권한 — 거절 뒤 스킬·카드가 생기지 않는다", async () => {
  const { app, b, c, alpha } = await world();
  const files = [{ path: "SKILL.md", content: md("files-reject", "본문") }];
  assert.equal((await c.post("/api/skills", { scope: "project", projectId: alpha.id, text: files[0]!.content, files })).status, 400);
  assert.equal((await c.post("/api/skills", { scope: "project", projectId: alpha.id, files: [...files, { path: "references/../escape", content: "bad" }] })).status, 400);
  const secret = `ghp_${"Ab12Cd34Ef".repeat(4)}`;
  const response = await c.post("/api/skills", { scope: "project", projectId: alpha.id, files: [...files, { path: "scripts/private.js", content: secret }] });
  assert.equal(response.status, 400);
  assert.match(response.text, /scripts\/private.js/);
  assert.ok(!response.text.includes(secret));
  assert.equal((await b.post("/api/skills", { scope: "project", projectId: alpha.id, files })).status, 403);
  assert.equal((await c.post("/api/skills", { scope: "global", files })).status, 403);
  assert.equal(listSkills(app).length, 0);
});
