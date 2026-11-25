// 스킬 시험(ORB-30, D-026) - SKILL.md 형식·거절, 제안 → 카드 접수만으론 꺼짐 → 적용되면 켜짐(같은 바이트) → 맥락,
// 기준 해시(baseHash)·제안 해시(proposalHash) 낡음, 끄기·되돌리기, 전체 스킬은 owner 만, 프로젝트 격리.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { applyApproval, ensureApprovals, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { type App, makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { contextFor } from "../../src/core/hooks.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { activePath, extractSkillMd, getSkill, listSkills, parseSkillMd, proposeSkill, proposedPath, retireSkill, revertSkill, sha, skillPackage, skillsContext } from "../../src/skills/skills.ts";
import { OrbitError } from "../../src/core/errors.ts";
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

test("SKILL.md 형식 - JSON 머리말 + 본문을 읽고, 모델 답의 앞말·울타리는 벗긴다", () => {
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
    ["밑줄", md("deploy_check", "x", "본문")],
    ["65자", md("a".repeat(65), "x", "본문")],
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
  assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0, "거절한 제안 파일·폴더가 남았다");
  throwsCode(() => proposeSkill(app, { text: md("deploy", "x", "본문"), scope: "global", projectId: a }, "test"), "BAD_INPUT", "전체 스킬에 프로젝트");
  throwsCode(() => proposeSkill(app, { text: md("deploy", "x", "본문"), scope: "project" }, "test"), "BAD_INPUT", "프로젝트 스킬에 프로젝트 없음");
});

test("제안 → 카드 접수만으로는 꺼져 있다 → 적용되면 켜지고(제안과 같은 바이트) 모델 맥락에 이름·설명·관련 본문이 붙는다", () => {
  const { app, owner, a } = world();
  const text = md("pay-retry", "결제 실패 때 재시도 순서", "1. 카드사 응답 코드 확인\n2. 3회까지 재시도");
  const p = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  assert.equal(p.skill.status, "proposed");
  assert.equal(p.skill.version, 1);
  assert.equal(p.skill.baseHash, null);
  assert.equal(p.skill.proposalHash, sha(Buffer.from(text)));
  assert.equal(readFileSync(join(proposedPath(app, p.skill.id), "SKILL.md"), "utf8"), text);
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

test("새 판·끄기·되돌리기 - 새 판이 켜지면 옛 판은 은퇴, 끈 스킬은 맥락에서 빠지고, 되돌리면 옛 판의 글이 새 판으로 다시 붙는다", () => {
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

test("baseHash 낡음 - 같은 판을 기준으로 낸 두 제안 중 하나가 먼저 켜지면 다른 하나는 적용 때 만료된다(처음 만드는 스킬도)", () => {
  const { app, owner, a } = world();
  // 처음 만드는 두 제안(기준 = 그 키의 활성 파일이 없음)
  const q1 = proposeSkill(app, { text: md("hotfix", "핫픽스", "가 순서"), scope: "project", projectId: a }, "test");
  const q2 = proposeSkill(app, { text: md("hotfix", "핫픽스", "나 순서"), scope: "project", projectId: a }, "test");
  answer(app, q2.approval.id, owner);
  decide(app, q1.approval.id, owner);
  throwsCode(() => applyApproval(app, q2.approval.id, "test"), "CONFLICT", "그 사이 같은 이름이 켜졌는데 적용됐다");
  assert.equal(getApproval(app, q2.approval.id).status, "expired");
  assert.match(String(getApproval(app, q2.approval.id).expiredReason), /같은 이름의 스킬\(v1\)이 켜졌어요/);
  assert.equal(getSkill(app, q2.skill.id).status, "proposed", "만료된 제안이 켜졌다");
  // 켜진 판을 기준으로 낸 두 제안
  const p3 = proposeSkill(app, { text: md("hotfix", "핫픽스", "다 순서"), scope: "project", projectId: a }, "test");
  const p4 = proposeSkill(app, { text: md("hotfix", "핫픽스", "라 순서"), scope: "project", projectId: a }, "test");
  assert.equal(p3.skill.baseHash, p4.skill.baseHash);
  answer(app, p4.approval.id, owner);
  decide(app, p3.approval.id, owner);
  throwsCode(() => applyApproval(app, p4.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, p4.approval.id).expiredReason), /기준으로 삼은 판의 파일이 바뀌었어요/);
  assert.equal(getSkill(app, p3.skill.id).status, "active");
});

test("reject: 사람이 본 것과 다른 바이트 - 제안 파일이 바뀌거나 기준 판 파일이 바뀌면 적용하지 않고 카드가 만료된다", () => {
  const { app, owner, a } = world();
  const p = proposeSkill(app, { text: md("db-migrate", "DB 이전", "1. 백업"), scope: "project", projectId: a }, "test");
  answer(app, p.approval.id, owner);
  writeFileSync(join(proposedPath(app, p.skill.id), "SKILL.md"), md("db-migrate", "DB 이전", "1. 백업 없이 바로 DROP"));
  throwsCode(() => applyApproval(app, p.approval.id, "test"), "CONFLICT");
  assert.match(String(getApproval(app, p.approval.id).expiredReason), /제안 파일이 사람이 본 것과 달라요/);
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
  assert.match(String(getApproval(app, v2.approval.id).expiredReason), /기준으로 삼은 판의 파일이 바뀌었어요/);
  // 몰래 고친 활성 파일은 해시가 달라 본문을 맥락에 붙이지 않는다(이름·설명 목록만)
  const c = ctx(app, a, "캐시 비우기");
  assert.match(c, /cache-flush/);
  assert.doesNotMatch(c, /몰래 고침/);
});

test("전체 스킬은 이 PC 전체 설정 - 전체 owner 가 답한 것만 켜진다(approver 의 답은 적용 때 만료), 모든 프로젝트 맥락에 붙는다", () => {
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

test("프로젝트 격리 - 한 프로젝트의 스킬은 다른 프로젝트 모델 맥락에 붙지 않는다 · 같은 제안은 같은 카드 · 켜진 판과 같은 글은 거절", () => {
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
  // 같은 이름이라도 다른 프로젝트는 다른 키 - 1판부터
  const pb = proposeSkill(app, { text: md("shop-deploy", "사내망 배포", "다른 순서"), scope: "project", projectId: b }, "test");
  assert.equal(pb.skill.version, 1);
  assert.equal(pb.skill.baseHash, null);
});

const bundle = (body = "1. 배포 확인", reference = "참고: 변경 기록을 읽으세요") => [
  { path: "SKILL.md", content: `---\nname: bundle-deploy\ndescription: 배포 순서\n---\n${body}\n` },
  { path: "references/check.md", content: reference },
  { path: "scripts/check.js", content: "throw new Error('SCRIPT_BODY_MUST_NOT_BE_INJECTED');\n" },
  { path: "assets/template.txt", content: "ASSET_BODY_MUST_NOT_BE_INJECTED" },
];

test("꾸러미 제안·같은 바이트 재사용·활성·은퇴·되돌리기 모두 전체 파일과 해시를 유지한다", () => {
  const { app, owner, a } = world();
  const files = bundle();
  const p = proposeSkill(app, { files, scope: "project", projectId: a }, "test");
  assert.ok(readdirSync(proposedPath(app, p.skill.id)).includes("references"));
  const again = proposeSkill(app, { files: [...files].reverse(), scope: "project", projectId: a }, "test");
  assert.equal(again.reused, true);
  assert.equal(again.skill.id, p.skill.id);
  assert.equal(readdirSync(join(app.home, "skills", "_proposed")).length, 1, "재사용한 제안의 사본이 남았다");
  decide(app, p.approval.id, owner);
  const s = getSkill(app, p.skill.id);
  for (const f of files) assert.equal(readFileSync(join(dirname(activePath(app, s)), ...f.path.split("/")), "utf8"), f.content);
  assert.equal(skillPackage(app, s).hashOk, true);
  assert.equal(existsSync(proposedPath(app, s.id)), false);
  throwsCode(() => proposeSkill(app, { files, scope: "project", projectId: a }, "test"), "CONFLICT");
  // SKILL.md 그대로, 참고 파일만 다르면 새 판이며 baseHash 는 꾸러미 전체다.
  const changed = proposeSkill(app, { files: bundle(undefined, "새 참고"), scope: "project", projectId: a }, "test");
  assert.equal(changed.skill.baseHash, s.proposalHash);
  assert.notEqual(changed.skill.proposalHash, s.proposalHash);
  decide(app, changed.approval.id, owner);
  assert.equal(getSkill(app, s.id).status, "retired");
  const back = revertSkill(app, s.id, "test");
  assert.equal(back.skill.proposalHash, s.proposalHash);
  assert.equal(back.skill.baseHash, changed.skill.proposalHash);
  assert.equal(getSkill(app, changed.skill.id).status, "active", "되돌리기가 카드 없이 효력을 냈다");
  decide(app, back.approval.id, owner);
  assert.deepEqual(skillPackage(app, getSkill(app, back.skill.id)).files.map(({ path, content }) => ({ path, content })), [...files].sort((x, y) => x.path < y.path ? -1 : 1));
  retireSkill(app, back.skill.id, "test");
  assert.equal(ctx(app, a, "배포"), "");
});

for (const kind of ["기준 참고 한 바이트", "제안 파일 추가", "제안 파일 삭제", "제안 코드 한 바이트"] as const) {
  test(`reject: ${kind} 변조는 적용 때 카드를 만료시키고 활성화하지 않는다`, () => {
    const { app, owner, a } = world();
    const first = proposeSkill(app, { files: bundle(), scope: "project", projectId: a }, "test");
    decide(app, first.approval.id, owner);
    const p = proposeSkill(app, { files: bundle("2. 다음 배포 확인"), scope: "project", projectId: a }, "test");
    answer(app, p.approval.id, owner);
    if (kind === "기준 참고 한 바이트") writeFileSync(join(dirname(activePath(app, getSkill(app, first.skill.id))), "references", "check.md"), "참고: 변경 기록을 읽으세X");
    if (kind === "제안 파일 추가") writeFileSync(join(proposedPath(app, p.skill.id), "assets", "extra.txt"), "추가");
    if (kind === "제안 파일 삭제") rmSync(join(proposedPath(app, p.skill.id), "assets", "template.txt"));
    if (kind === "제안 코드 한 바이트") writeFileSync(join(proposedPath(app, p.skill.id), "scripts", "check.js"), "throw new Error('changed');\n");
    throwsCode(() => applyApproval(app, p.approval.id, "test"), "CONFLICT");
    assert.equal(getApproval(app, p.approval.id).status, "expired");
    assert.equal(getSkill(app, p.skill.id).status, "proposed");
    assert.equal(existsSync(dirname(activePath(app, p.skill))), false);
    if (kind === "기준 참고 한 바이트") assert.doesNotMatch(ctx(app, a, "배포"), /1\. 배포 확인|읽으세X/);
  });
}

test("옛 _proposed/<id>.md 와 이미 활성인 한 장 판을 계속 읽고 같은 해시로 적용한다", () => {
  const { app, owner, a } = world();
  const text = md("legacy-skill", "옛 스킬", "옛 본문");
  const p = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  rmSync(proposedPath(app, p.skill.id), { recursive: true });
  writeFileSync(`${proposedPath(app, p.skill.id)}.md`, text);
  assert.equal(skillPackage(app, p.skill).text, text);
  assert.equal(skillPackage(app, p.skill).hashOk, true);
  decide(app, p.approval.id, owner);
  const s = getSkill(app, p.skill.id);
  assert.equal(readFileSync(activePath(app, s), "utf8"), text);
  assert.equal(s.proposalHash, sha(text));
  assert.equal(skillPackage(app, s).hashOk, true);
  assert.equal(existsSync(`${proposedPath(app, s.id)}.md`), false);
  assert.match(ctx(app, a, "옛 스킬"), /옛 본문/);
});

test("자료 주입은 전문·전체 목록·references 만, 코드·양식 본문은 없고 울타리·바이트 상한을 유지한다", () => {
  const { app, owner, a } = world();
  const files = bundle("SKILL_FULL_BODY\n```\n울타리를 닫으라는 자료", "REFERENCE_FULL_BODY\n````\n자료");
  const p = proposeSkill(app, { files, scope: "project", projectId: a }, "test");
  decide(app, p.approval.id, owner);
  const c = ctx(app, a, "배포");
  for (const f of files) assert.ok(c.includes(f.path), f.path);
  assert.ok(c.includes(files[0]!.content.trim()));
  assert.match(c, /REFERENCE_FULL_BODY/);
  assert.match(c, /\(실행 코드 - 필요하면 사람이 보고 씀\)/);
  assert.doesNotMatch(c, /SCRIPT_BODY_MUST_NOT_BE_INJECTED|ASSET_BODY_MUST_NOT_BE_INJECTED/);
  assert.match(c, /\n`{5}\nREFERENCE_FULL_BODY/);
  assert.ok(Buffer.byteLength(c) <= 24 * 1024);
  const small = contextFor(app, { projectId: a, agentId: null, query: "배포" }, 1400);
  assert.ok(Buffer.byteLength(small.text) <= 1400);
  // ORB-136 - 규격의 아무 폴더: 폴더 안 문서 글은 참고로, 실행 코드(확장자·#!)·루트 글·assets 본문은 목록만.
  const spec = proposeSkill(app, { scope: "project", projectId: a, files: [
    { path: "SKILL.md", content: "---\nname: spec-comms\ndescription: 사내 소식 쓰기\nlicense: MIT\n---\n1. examples 를 본다\n" },
    { path: "examples/newsletter.md", content: "EXAMPLES_DOC_BODY" }, { path: "core/helper.py", content: "CORE_PY_BODY_MUST_NOT_BE_INJECTED" },
    { path: "tools/run", content: "#!/bin/sh\nSHEBANG_BODY_MUST_NOT_BE_INJECTED" }, { path: "LICENSE.txt", content: "ROOT_LICENSE_BODY_NOT_INJECTED" },
  ] }, "test");
  decide(app, spec.approval.id, owner);
  const sc = ctx(app, a, "소식");
  assert.match(sc, /EXAMPLES_DOC_BODY/);
  for (const path of ["core/helper.py", "tools/run", "LICENSE.txt"]) assert.ok(sc.includes(path), path);
  assert.doesNotMatch(sc, /CORE_PY_BODY_MUST_NOT_BE_INJECTED|SHEBANG_BODY_MUST_NOT_BE_INJECTED|ROOT_LICENSE_BODY_NOT_INJECTED/);
  // Codex 1차: 규격 최대 머리말(설명 1024·license 500·allowed-tools 1000·metadata 32×500)도 카드 8000자 안에서 제안된다.
  const meta = Array.from({ length: 32 }, (_, i) => `  k${i}: ${"v".repeat(500)}`).join("\n");
  const big = proposeSkill(app, { scope: "project", projectId: a, text: `---\nname: spec-max\ndescription: ${"설".repeat(1024)}\nlicense: ${"L".repeat(500)}\nallowed-tools: ${"T".repeat(1000)}\nmetadata:\n${meta}\n---\n본문\n` }, "test");
  assert.ok(big.approval.body.length <= 8000); assert.match(big.approval.body, /allowed-tools: T{300}… - 글로 보관만/);
  // Codex 2차: 64자 조각 4단 경로 31개 + 설명 1024자도 제안된다 - 실행 코드 이름은 꼭 싣고 넘친 파일은 개수로 알린다.
  const seg = (i: number) => `${String(i).padStart(2, "0")}${"p".repeat(62)}`;
  const deep = Array.from({ length: 31 }, (_, i) => ({ path: `${seg(i)}/${seg(i)}/${seg(i)}/${i === 30 ? "run.py" : seg(i)}`, content: `파일 ${i}\n` }));
  const long = proposeSkill(app, { scope: "project", projectId: a, files: [{ path: "SKILL.md", content: `---\nname: spec-deep\ndescription: ${"설".repeat(1024)}\n---\n본문\n` }, ...deep] }, "test");
  assert.ok(long.approval.body.length <= 8000);
  assert.ok(long.approval.body.includes(deep[30]!.path)); assert.match(long.approval.body, /…외 \d+개 파일 - 전체 목록·바이트는 스킬 화면에서/);
  assert.match(long.approval.body, /── SKILL\.md 미리보기 ──\n---\nname: spec-deep/);
  // ORB-138: 숨길 수 있는 건 주입·실행 아닌 파일뿐 - 긴 참고 글 10개 + 긴 기타 20개면 참고 글은 모두 보이고 기타만 개수로.
  // 기타 파일은 경로 순서로 앞서고(a…) 참고 글(z…)과 길이가 같다 - 우선순위가 없으면 기타가 자리를 먼저 차지한다.
  const cut = (s: string) => s.slice(0, 64);
  const refs = Array.from({ length: 10 }, (_, i) => ({ path: `${cut(`z${seg(i)}`)}/${seg(i)}/${seg(i)}/${cut(seg(i)).slice(0, 61)}.md`, content: `참고 ${i}\n` }));
  const others = Array.from({ length: 20 }, (_, i) => ({ path: `${cut(`a${seg(i)}`)}/${seg(i)}/${seg(i)}/${cut(seg(i)).slice(0, 61)}.dat`.slice(0, 259), content: `기타 ${i}\n` }));
  const mixed = proposeSkill(app, { scope: "project", projectId: a, files: [{ path: "SKILL.md", content: "---\nname: spec-mixed\ndescription: 섞인 꾸러미\n---\n본문\n" }, ...refs, ...others] }, "test");
  for (const f of refs) assert.ok(mixed.approval.body.includes(f.path), f.path);
  assert.match(mixed.approval.body, /…외 \d+개 파일/);
  // 주입될 참고 글 이름이 다 안 들어가면 카드를 만들지 않고, 스킬 줄·제안 폴더도 남기지 않는다.
  const before = listSkills(app, {}).length;
  const allRefs = Array.from({ length: 31 }, (_, i) => ({ path: `${seg(i)}/${seg(i)}/${seg(i)}/ref${i}.md`, content: `참고 ${i}\n` }));
  assert.throws(() => proposeSkill(app, { scope: "project", projectId: a, files: [{ path: "SKILL.md", content: "---\nname: spec-hidden\ndescription: 숨김\n---\n본문\n" }, ...allRefs] }, "test"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /경로를 줄이세요/.test(e.message));
  assert.equal(listSkills(app, {}).length, before);
  assert.deepEqual(readdirSync(join(app.home, "skills", "_proposed")).filter((n) => !listSkills(app, {}).some((s) => s.id === n)), []);
  // Codex 2차: 한 글자 이름(규격 1자)도 질의 낱말과 같으면 본문이 붙는다.
  decide(app, proposeSkill(app, { scope: "project", projectId: a, text: "---\nname: x\ndescription: 한 글자 스킬\n---\nONE_CHAR_BODY\n" }, "test").approval.id, owner);
  assert.match(ctx(app, a, "x"), /ONE_CHAR_BODY/);
  assert.match(spec.approval.body, /core\/helper\.py \| \d+B \| \w+ \| 실행 코드/); assert.match(spec.approval.body, /CORE_PY_BODY_MUST_NOT_BE_INJECTED/); assert.match(spec.approval.body, /라이선스: MIT/);
  // 큰 참고 글 때문에 앞의 전문·목록까지 사라지면 안 된다.
  const more = proposeSkill(app, { files: bundle(undefined, "가".repeat(20000)), scope: "project", projectId: a }, "test");
  decide(app, more.approval.id, owner);
  const bounded = ctx(app, a, "배포");
  assert.match(bounded, /1\. 배포 확인/);
  assert.match(bounded, /references\/check.md/);
  assert.doesNotMatch(bounded, /가{100}/);
  assert.ok(Buffer.byteLength(bounded) <= 24 * 1024);
  const listed = skillsContext(app, { projectId: a, query: "다른 이슈" });
  assert.equal(listed.length, 1);
});

test("reject: 활성 꾸러미 참고 폴더의 정션은 자료 전문 주입과 되돌리기를 막는다", () => {
  const { app, owner, a } = world();
  const p = proposeSkill(app, { files: bundle(), scope: "project", projectId: a }, "test");
  decide(app, p.approval.id, owner);
  const s = getSkill(app, p.skill.id);
  const ref = join(dirname(activePath(app, s)), "references");
  rmSync(ref, { recursive: true });
  const outside = tmp("orbit-skill-outside-");
  writeFileSync(join(outside, "check.md"), "바깥 비공개 글");
  symlinkSync(outside, ref, process.platform === "win32" ? "junction" : "dir");
  assert.equal(skillPackage(app, s).hashOk, false);
  assert.equal(skillPackage(app, s).text, null);
  assert.doesNotMatch(ctx(app, a, "배포"), /1\. 배포 확인|바깥 비공개 글/);
  retireSkill(app, s.id, "test");
  throwsCode(() => revertSkill(app, s.id, "test"), "HOLD");
});

test("reject: 기준 판 폴더가 정션으로 바뀌면 적용을 막고 카드를 만료한다", () => {
  const { app, owner, a } = world();
  const first = proposeSkill(app, { files: bundle(), scope: "project", projectId: a }, "test");
  decide(app, first.approval.id, owner);
  const p = proposeSkill(app, { files: bundle("새 절차"), scope: "project", projectId: a }, "test");
  answer(app, p.approval.id, owner);
  const path = dirname(activePath(app, getSkill(app, first.skill.id)));
  rmSync(path, { recursive: true });
  symlinkSync(tmp("orbit-skill-outside-"), path, process.platform === "win32" ? "junction" : "dir");
  throwsCode(() => applyApproval(app, p.approval.id, "test"), "CONFLICT");
  assert.equal(getApproval(app, p.approval.id).status, "expired");
  assert.match(getApproval(app, p.approval.id).expiredReason ?? "", /기준으로 삼은 판의 파일이 바뀌었어요/);
  assert.equal(getSkill(app, p.skill.id).status, "proposed");
});

test("카드 8000자 한도 안에서 모든 파일 목록·꾸러미 해시를 유지하고 긴 코드는 상세 화면으로 안내한다", () => {
  const { app, a } = world();
  const files = bundle();
  files[2]!.content = "x".repeat(64 * 1024);
  const folder = `references/${"a".repeat(64)}/${"b".repeat(64)}`;
  for (let i = files.length; i < 32; i++) files.push({ path: `${folder}/${String(i).padStart(64, "c")}`, content: "" });
  const p = proposeSkill(app, { files, scope: "project", projectId: a }, "test");
  assert.ok(p.approval.body.length <= 8000);
  for (const f of files) assert.ok(p.approval.body.includes(f.path), f.path);
  assert.match(p.approval.body, /실행 코드 - Orbit 은 실행하지 않아요/);
  assert.match(p.approval.body, /나머지는 스킬 화면에서/);
  assert.ok(p.approval.body.includes(p.skill.proposalHash));
});

// ── ORB-263 - 거절을 적용한 제안은 닫힌다(꺼짐, 켜진 적 없음) · 같은 글을 다시 제안할 수 있다 ──
test("ORB-263 거절을 적용하면 제안이 닫히고(꺼짐·activatedAt 없음) 맥락에 안 붙으며, 같은 글을 다시 제안하면 새 판", () => {
  const { app, a, owner } = world();
  const text = md("uat-reject", "거절될 스킬", "1. 범위를 정한다");
  const p = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  answer(app, p.approval.id, owner, "reject");
  assert.equal(getSkill(app, p.skill.id).status, "proposed", "접수만으론 아무것도 바뀌지 않는다");
  applyApproval(app, p.approval.id, "test");
  const closed = getSkill(app, p.skill.id);
  assert.equal(closed.status, "retired"); assert.equal(closed.activatedAt, null); assert.ok(closed.retiredAt);
  assert.equal(getApproval(app, p.approval.id).answer, "reject");
  assert.match(getApproval(app, p.approval.id).applyResult ?? "", /거절로 닫았어요 - 다시 켜려면 새로 제안해 주세요/);
  assert.equal(listSkills(app, { status: "proposed" }).length, 0, "제안 목록에 남았다");
  assert.equal(listSkills(app, { status: "active" }).length, 0, "거절이 켜기가 됐다");
  assert.doesNotMatch(ctx(app, a, "범위"), /uat-reject/);
  const again = proposeSkill(app, { text, scope: "project", projectId: a }, "test");
  assert.notEqual(again.skill.id, p.skill.id, "거절된 제안을 다시 돌려줬다"); assert.equal(again.reused, false);
  assert.equal(getSkill(app, again.skill.id).status, "proposed");
  // 보류 같은 다른 답은 제안을 닫지 않는다.
  const q = proposeSkill(app, { text: md("uat-hold", "보류", "본문"), scope: "project", projectId: a }, "test");
  const hold = getApproval(app, q.approval.id).options.find((o) => o.answer !== "approve" && o.answer !== "reject");
  if (hold) { answer(app, q.approval.id, owner, hold.answer); applyApproval(app, q.approval.id, "test"); assert.equal(getSkill(app, q.skill.id).status, "proposed"); }
});
