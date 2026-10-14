// 스킬 시험(ORB-30, D-026) — SKILL.md 형식·거절, 제안 → 카드 접수만으론 꺼짐 → 적용되면 켜짐(같은 바이트) → 맥락,
// 기준 해시(baseHash)·제안 해시(proposalHash) 낡음, 끄기·되돌리기, 전체 스킬은 owner 만, 프로젝트 격리.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { applyApproval, ensureApprovals, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { type App, makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { contextFor } from "../../src/core/hooks.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { activePath, extractSkillMd, getSkill, listSkills, parseSkillMd, proposeSkill, proposedPath, retireSkill, revertSkill, sha } from "../../src/skills/skills.ts";
import { throwsCode } from "../org/helpers.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

const SECRET_VALUE = "zq-skill-secret-3b81c0";
const ENV = { PATH: process.env.PATH ?? "", MY_SERVICE_TOKEN: SECRET_VALUE };

function world() {
  const app = makeApp({ home: tmp("orbit-skill-"), db: openDb(":memory:"), env: ENV });
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  ensureApprovals(app);
  const owner = addPerson(app, { name: "주인" }, "test").id;
  const approver = addPerson(app, { name: "결정이", role: "approver" }, "test").id;
  const a = createProject(app, { name: "쇼핑몰" }, "test").id;
  const b = createProject(app, { name: "사내망" }, "test").id;
  return { app, owner, approver, a, b };
}

const md = (name: string, description: string, body: string): string => `---json\n${JSON.stringify({ name, description })}\n---\n${body}\n`;

function answer(app: App, approvalId: string, personId: string, ans = "approve"): void {
  const a = getApproval(app, approvalId);
  receiveApproval(app, { id: a.id, answer: ans, personId, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
}
function decide(app: App, approvalId: string, personId: string): void {
  answer(app, approvalId, personId);
  applyApproval(app, approvalId, "test");
}
const ctx = (app: App, projectId: string | null, query: string): string => contextFor(app, { projectId, agentId: null, query }).text;

test("SKILL.md 형식 — JSON 머리말 + 본문을 읽고, 두뇌 답의 앞말·울타리는 벗긴다", () => {
  const p = parseSkillMd(md("deploy-check", "배포 전 점검 순서", "1. 테스트\n2. 스테이징"), ENV);
  assert.deepEqual(p, { name: "deploy-check", description: "배포 전 점검 순서", body: "1. 테스트\n2. 스테이징" });
  assert.equal(parseSkillMd(md("ab", "짧은 이름", "본문").replace(/\n/g, "\r\n"), ENV).name, "ab");
  const wrapped = `여기 스킬입니다:\n\`\`\`markdown\n${md("pay-retry", "결제 재시도", "3회까지")}\`\`\`\n`;
  assert.equal(parseSkillMd(extractSkillMd(wrapped), ENV).name, "pay-retry");
});

test("reject: 이름 모양·모르는 키·머리말 없음·닫는 줄 없음·빈 본문·크기·비밀(토큰 모양·환경 비밀 값)은 거절하고 아무것도 만들지 않는다", () => {
  const { app, a } = world();
  const bad: [string, string][] = [
    ["대문자 이름", md("Deploy", "x", "본문")],
    ["한 글자", md("d", "x", "본문")],
    ["밑줄", md("deploy_check", "x", "본문")],
    ["41자", md("a".repeat(41), "x", "본문")],
    ["한글 이름", md("배포", "x", "본문")],
    ["모르는 키", `---json\n${JSON.stringify({ name: "deploy", description: "x", run: "rm -rf /" })}\n---\n본문\n`],
    ["머리말 없음", "# deploy\n본문\n"],
    ["닫는 줄 없음", `---json\n${JSON.stringify({ name: "deploy", description: "x" })}\n본문\n`],
    ["빈 본문", md("deploy", "x", "   ")],
    ["설명 없음", `---json\n${JSON.stringify({ name: "deploy" })}\n---\n본문\n`],
    ["머리말이 배열", "---json\n[1,2]\n---\n본문\n"],
    ["토큰 모양", md("deploy", "x", `키 ghp_${"Ab12Cd34Ef".repeat(4)}`)],
    ["환경 비밀 값", md("deploy", "x", `값 ${SECRET_VALUE}`)],
    ["제어 문자", md("deploy", "x", "본문\u0007")],
    ["24KB 초과", md("deploy", "x", "가".repeat(8300))],
  ];
  for (const [what, t] of bad) throwsCode(() => proposeSkill(app, { text: t, scope: "project", projectId: a }, "test"), "BAD_INPUT", what);
  assert.equal(listSkills(app).length, 0);
  const dir = join(app.home, "skills", "_proposed");
  assert.equal(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).length : 0, 0, "거절한 제안 파일이 남았다");
  throwsCode(() => proposeSkill(app, { text: md("deploy", "x", "본문"), scope: "global", projectId: a }, "test"), "BAD_INPUT", "전체 스킬에 프로젝트");
  throwsCode(() => proposeSkill(app, { text: md("deploy", "x", "본문"), scope: "project" }, "test"), "BAD_INPUT", "프로젝트 스킬에 프로젝트 없음");
});

test("제안 → 카드 접수만으로는 꺼져 있다 → 적용되면 켜지고(제안과 같은 바이트) 두뇌 맥락에 이름·설명·관련 본문이 붙는다", () => {
  const { app, owner, a } = world();
  const text = md("pay-retry", "결제 실패 때 재시도 순서", "1. 카드사 응답 코드 확인\n2. 3회까지 재시도");
  const p = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  assert.equal(p.skill.status, "proposed");
  assert.equal(p.skill.version, 1);
  assert.equal(p.skill.baseHash, null);
  assert.equal(p.skill.proposalHash, sha(Buffer.from(text)));
  assert.equal(readFileSync(proposedPath(app, p.skill.id), "utf8"), text);
  assert.equal(p.approval.kind, "skill-activate");
  assert.equal(p.approval.payload.proposalHash, p.skill.proposalHash, "카드가 사람이 본 제안 해시를 묶지 않았다");
  assert.doesNotMatch(ctx(app, a, "결제 재시도"), /pay-retry/);
  answer(app, p.approval.id, owner);
  assert.equal(getSkill(app, p.skill.id).status, "proposed", "접수만으로 켜졌다");
  assert.doesNotMatch(ctx(app, a, "결제 재시도"), /pay-retry/, "접수만 된 스킬이 맥락에 들어갔다");
  applyApproval(app, p.approval.id, "test");
  const s = getSkill(app, p.skill.id);
  assert.equal(s.status, "active");
  assert.equal(sha(readFileSync(activePath(app, s))), s.proposalHash, "켠 파일이 제안과 다른 바이트다");
  assert.equal(existsSync(proposedPath(app, s.id)), false, "격리 폴더 사본이 남았다");
  const c = ctx(app, a, "결제 재시도 순서");
  assert.match(c, /\[자료 · skills\] 쓸 수 있는 스킬 1개/);
  assert.match(c, /- pay-retry \(v1, 이 프로젝트\): 결제 실패 때 재시도 순서/);
  assert.match(c, /\[자료 · skills\] 스킬 · pay-retry v1/);
  assert.match(c, /3회까지 재시도/);
  // 관련 없는 질의면 목록만(본문은 안 붙음)
  const other = ctx(app, a, "로그인 화면");
  assert.match(other, /pay-retry/);
  assert.doesNotMatch(other, /3회까지 재시도/);
});

test("새 판·끄기·되돌리기 — 새 판이 켜지면 옛 판은 은퇴, 끈 스킬은 맥락에서 빠지고, 되돌리면 옛 판의 글이 새 판으로 다시 붙는다", () => {
  const { app, owner, a } = world();
  const v1 = proposeSkill(app, { text: md("release", "릴리스 순서", "옛 순서: 태그 먼저"), scope: "project", projectId: a }, "test");
  decide(app, v1.approval.id, owner);
  const v2 = proposeSkill(app, { text: md("release", "릴리스 순서", "새 순서: 변경 기록 먼저"), scope: "project", projectId: a }, "test");
  assert.equal(v2.skill.version, 2);
  assert.equal(v2.skill.baseHash, getSkill(app, v1.skill.id).proposalHash, "기준 해시가 지금 켜진 판의 파일 해시가 아니다");
  decide(app, v2.approval.id, owner);
  assert.equal(getSkill(app, v1.skill.id).status, "retired");
  assert.equal(getSkill(app, v2.skill.id).status, "active");
  assert.match(ctx(app, a, "릴리스 순서"), /새 순서: 변경 기록 먼저/);
  retireSkill(app, v2.skill.id, "test");
  assert.equal(ctx(app, a, "릴리스 순서"), "", "끈 스킬이 맥락에 붙었다");
  throwsCode(() => revertSkill(app, v2.approval.id, "test"), "NOT_FOUND", "스킬 id 가 아닌 것");
  const back = revertSkill(app, v1.skill.id, "test");
  assert.equal(back.skill.version, 3);
  assert.equal(back.skill.revertOf, v1.skill.id);
  assert.equal(back.skill.proposalHash, getSkill(app, v1.skill.id).proposalHash, "되돌린 글이 옛 판과 다르다");
  assert.equal(back.skill.baseHash, null, "켜진 판이 없을 때 기준은 '없음'이다");
  decide(app, back.approval.id, owner);
  assert.match(ctx(app, a, "릴리스 순서"), /옛 순서: 태그 먼저/);
  throwsCode(() => revertSkill(app, back.skill.id, "test"), "CONFLICT", "켜진 판은 되돌릴 대상이 아니다");
});

test("baseHash 낡음 — 같은 판을 기준으로 낸 두 제안 중 하나가 먼저 켜지면 다른 하나는 적용 때 만료된다(처음 만드는 스킬도)", () => {
  const { app, owner, a } = world();
  // 처음 만드는 두 제안(기준 = 그 키의 활성 파일이 없음)
  const q1 = proposeSkill(app, { text: md("hotfix", "핫픽스", "가 순서"), scope: "project", projectId: a }, "test");
  const q2 = proposeSkill(app, { text: md("hotfix", "핫픽스", "나 순서"), scope: "project", projectId: a }, "test");
  answer(app, q2.approval.id, owner);
  decide(app, q1.approval.id, owner);
  throwsCode(() => applyApproval(app, q2.approval.id, "test"), "CONFLICT", "그 사이 같은 이름이 켜졌는데 적용됐다");
  assert.equal(getApproval(app, q2.approval.id).status, "expired");
  assert.match(String(getApproval(app, q2.approval.id).expiredReason), /같은 이름의 스킬\(v1\)이 켜졌다/);
  assert.equal(getSkill(app, q2.skill.id).status, "proposed", "만료된 제안이 켜졌다");
  // 켜진 판을 기준으로 낸 두 제안
  const p3 = proposeSkill(app, { text: md("hotfix", "핫픽스", "다 순서"), scope: "project", projectId: a }, "test");
  const p4 = proposeSkill(app, { text: md("hotfix", "핫픽스", "라 순서"), scope: "project", projectId: a }, "test");
  assert.equal(p3.skill.baseHash, p4.skill.baseHash);
  answer(app, p4.approval.id, owner);
  decide(app, p3.approval.id, owner);
  throwsCode(() => applyApproval(app, p4.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, p4.approval.id).expiredReason), /기준으로 삼은 판의 파일이 바뀌었다/);
  assert.equal(getSkill(app, p3.skill.id).status, "active");
});

test("reject: 사람이 본 것과 다른 바이트 — 제안 파일이 바뀌거나 기준 판 파일이 바뀌면 적용하지 않고 카드가 만료된다", () => {
  const { app, owner, a } = world();
  const p = proposeSkill(app, { text: md("db-migrate", "DB 이전", "1. 백업"), scope: "project", projectId: a }, "test");
  answer(app, p.approval.id, owner);
  writeFileSync(proposedPath(app, p.skill.id), md("db-migrate", "DB 이전", "1. 백업 없이 바로 DROP"));
  throwsCode(() => applyApproval(app, p.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, p.approval.id).expiredReason), /제안 파일이 사람이 본 것과 다르다/);
  assert.equal(getSkill(app, p.skill.id).status, "proposed");
  assert.equal(listSkills(app, { status: "active" }).length, 0);
  // 기준 판 파일을 바깥에서 고침
  const v1 = proposeSkill(app, { text: md("cache-flush", "캐시 비우기", "1. 확인"), scope: "project", projectId: a }, "test");
  decide(app, v1.approval.id, owner);
  const v2 = proposeSkill(app, { text: md("cache-flush", "캐시 비우기", "2. 확인 후 비우기"), scope: "project", projectId: a }, "test");
  answer(app, v2.approval.id, owner);
  const s1 = getSkill(app, v1.skill.id);
  writeFileSync(activePath(app, s1), md("cache-flush", "캐시 비우기", "몰래 고침"));
  throwsCode(() => applyApproval(app, v2.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, v2.approval.id).expiredReason), /기준으로 삼은 판의 파일이 바뀌었다/);
  // 몰래 고친 활성 파일은 해시가 달라 본문을 맥락에 붙이지 않는다(이름·설명 목록만)
  const c = ctx(app, a, "캐시 비우기");
  assert.match(c, /cache-flush/);
  assert.doesNotMatch(c, /몰래 고침/);
});

test("전체 스킬은 이 PC 전체 설정 — 전체 owner 가 답한 것만 켜진다(approver 의 답은 적용 때 만료), 모든 프로젝트 맥락에 붙는다", () => {
  const { app, owner, approver, a, b } = world();
  const g1 = proposeSkill(app, { text: md("commit-style", "커밋 메시지 규칙", "type: 설명"), scope: "global" }, "test");
  assert.equal(g1.approval.projectId, null);
  answer(app, g1.approval.id, approver);
  throwsCode(() => applyApproval(app, g1.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, g1.approval.id).expiredReason), /전체 owner/);
  assert.equal(getSkill(app, g1.skill.id).status, "proposed");
  const g2 = proposeSkill(app, { text: md("commit-style", "커밋 메시지 규칙", "type: 설명"), scope: "global" }, "test");
  decide(app, g2.approval.id, owner);
  assert.match(ctx(app, a, "커밋"), /commit-style \(v\d, 전체\)/);
  assert.match(ctx(app, b, "커밋"), /commit-style/);
});

test("프로젝트 격리 — 한 프로젝트의 스킬은 다른 프로젝트 두뇌 맥락에 붙지 않는다 · 같은 제안은 같은 카드 · 켜진 판과 같은 글은 거절", () => {
  const { app, owner, a, b } = world();
  const text = md("shop-deploy", "쇼핑몰 배포", "쇼핑몰만의 순서");
  const p = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  const again = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  assert.equal(again.reused, true);
  assert.equal(again.skill.id, p.skill.id);
  assert.equal(again.approval.id, p.approval.id);
  decide(app, p.approval.id, owner);
  assert.match(ctx(app, a, "배포"), /shop-deploy/);
  assert.equal(ctx(app, b, "쇼핑몰 배포"), "", "다른 프로젝트 스킬이 붙었다");
  throwsCode(() => proposeSkill(app, { text, scope: "project", projectId: a }, "test"), "CONFLICT", "켜진 판과 같은 글");
  // 같은 이름이라도 다른 프로젝트는 다른 키 — 1판부터
  const pb = proposeSkill(app, { text: md("shop-deploy", "사내망 배포", "다른 순서"), scope: "project", projectId: b }, "test");
  assert.equal(pb.skill.version, 1);
  assert.equal(pb.skill.baseHash, null);
});
