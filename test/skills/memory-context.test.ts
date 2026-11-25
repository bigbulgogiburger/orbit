// ORB-132 fix1 - 메모리와 스킬 제공자를 함께 올려 최종 지시의 우회 주입을 검사한다.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { type TestContext, after } from "node:test";
import { type Approval, applyApproval, getApproval, issueApproval, receiveApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { openDb, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { contextFor } from "../../src/core/hooks.ts";
import { addMemory, collectDecisions, ensureMemory, memoryFile, searchMemory } from "../../src/memory/memory.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { activePath, getSkill, listSkills, proposeSkill, skillPackage } from "../../src/skills/skills.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);
const MARKERS = ["SKILL_FILE_BODY_MARKER", "REFERENCE_FILE_BODY_MARKER", "SCRIPT_FILE_BODY_MARKER", "ASSET_FILE_BODY_MARKER"];
const FILES = [
  { path: "SKILL.md", content: `---\nname: memory-bundle\ndescription: 꾸러미 배포 점검\n---\n${MARKERS[0]}\n` },
  { path: "references/check.md", content: `${MARKERS[1]}\n` },
  { path: "scripts/check.js", content: `throw new Error('${MARKERS[2]}');\n` },
  { path: "assets/template.txt", content: `${MARKERS[3]}\n` },
];

function scenario(t: TestContext, collect = true) {
  const app = makeApp({ home: tmp("orbit-skill-memory-"), db: openDb(":memory:"), env: {} });
  t.after(() => app.db.close());
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  ensureMemory(app);
  const owner = addPerson(app, { name: "주인" }, "test").id;
  const projectId = createProject(app, { name: "꾸러미 프로젝트" }, "test").id;
  const p = proposeSkill(app, { files: FILES, scope: "project", projectId }, "test");
  const decide = (a: Approval): void => {
    receiveApproval(app, { id: a.id, answer: "approve", personId: owner, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
    applyApproval(app, a.id, "test");
  };
  // 검토 카드에는 전문을 계속 보여야 한다. 기억용 글과 카드 본문을 혼동하지 않는다.
  assert.ok(p.approval.body.includes(MARKERS[0]!));
  assert.ok(p.approval.body.includes(MARKERS[2]!));
  decide(p.approval);
  const skill = getSkill(app, p.skill.id);
  if (collect) assert.equal(collectDecisions(app), 1);
  const context = (query = "memory-bundle") => contextFor(app, { projectId, agentId: null, query });
  const decisions = () => searchMemory(app, { projectId, q: "memory-bundle", kinds: ["decision"] }).results;
  return { app, projectId, skill, card: getApproval(app, p.approval.id), decide, context, decisions };
}

/** 최종 글에서 memory 는 파일 본문을 갖지 않고 scripts·assets 는 어떤 제공자에도 없어야 한다. */
function assertSafeContext(c: ReturnType<typeof contextFor>): void {
  assert.ok(c.parts.includes("memory"), "결정 메모리 제공자를 거치지 않았다");
  assert.ok(c.parts.includes("skills"), "스킬 제공자를 거치지 않았다");
  const startSkills = c.text.indexOf("## [자료 · skills]");
  assert.ok(startSkills >= 0);
  const memory = c.text.slice(0, startSkills);
  for (const marker of MARKERS) assert.ok(!memory.includes(marker), `결정 메모리에 파일 본문이 들어갔다: ${marker}`);
  for (const marker of MARKERS.slice(2)) assert.ok(!c.text.includes(marker), `실행 코드·양식 본문이 최종 글에 들어갔다: ${marker}`);
}

test("결정 메모리는 메타데이터·파일 목록만 남기고, SKILL.md·references 본문은 해시가 맞는 skills 자료에만 있다", (t) => {
  const w = scenario(t);
  const rows = w.decisions();
  assert.equal(rows.length, 1);
  const memory = rows[0]!.body;
  for (const marker of MARKERS) assert.ok(!memory.includes(marker), `저장한 결정 메모리에 본문이 있다: ${marker}`);
  // 범위는 프로젝트 id 원값 대신 '이 프로젝트'(ORB-327 - 결정 기억은 그 프로젝트의 기억에만 남는다)
  for (const value of [w.skill.name, `v${w.skill.version}`, "범위: 이 프로젝트", w.skill.description, w.skill.proposalHash]) assert.ok(memory.includes(value), value);
  assert.ok(!memory.includes(w.projectId), "결정 메모리 범위 줄에 프로젝트 id 원값이 보인다");
  for (const f of FILES) {
    assert.ok(memory.includes(f.path), f.path);
    assert.ok(memory.includes(`${Buffer.byteLength(f.content)}바이트`), f.path);
  }
  const raw = readFileSync(memoryFile(w.app, w.projectId), "utf8");
  for (const marker of MARKERS) assert.ok(!raw.includes(marker), `메모리 원본 파일에 본문이 남았다: ${marker}`);
  const matched = w.context();
  assertSafeContext(matched);
  for (const marker of MARKERS.slice(0, 2)) assert.equal(matched.text.split(marker).length - 1, 1, "본문은 skills 길로 한 번만 붙어야 한다");
  const metadataOnly = w.context("sha256"); // 기억에는 맞고 스킬 이름·설명에는 맞지 않는 질의.
  assertSafeContext(metadataOnly);
  for (const marker of MARKERS) assert.ok(!metadataOnly.text.includes(marker), "질의에 맞지 않는 스킬 본문이 메모리를 통해 붙었다");
});

test("reject: 적용·수집 뒤 어떤 파일을 변조해도 이전 본문이 결정 메모리로 돌아오지 않는다", (t) => {
  const w = scenario(t);
  assertSafeContext(w.context());
  const root = dirname(activePath(w.app, w.skill));
  for (const f of FILES) {
    const path = join(root, ...f.path.split("/"));
    writeFileSync(path, `${f.content}\nTAMPERED_FILE_BODY_MARKER\n`);
    try {
      assert.equal(skillPackage(w.app, w.skill).hashOk, false, f.path);
      const c = w.context();
      assertSafeContext(c);
      for (const marker of [...MARKERS, "TAMPERED_FILE_BODY_MARKER"]) assert.ok(!c.text.includes(marker), `${f.path}: 해시가 다른 꾸러미의 본문이 최종 글에 있다: ${marker}`);
    } finally {
      writeFileSync(path, f.content);
    }
    assert.equal(skillPackage(w.app, w.skill).hashOk, true);
  }
});

test("reject: 첫 결정 메모리 수집 전에 파일이 변조돼도 카드 원문을 복사하지 않고 제안 때 파일 목록을 쓴다", (t) => {
  const w = scenario(t, false);
  writeFileSync(join(dirname(activePath(w.app, w.skill)), "scripts", "check.js"), "TAMPERED_FILE_BODY_MARKER\n");
  assert.equal(skillPackage(w.app, w.skill).hashOk, false);
  const c = w.context(); // 이 호출 안에서 collectDecisions 가 처음 돈다.
  assertSafeContext(c);
  for (const marker of [...MARKERS, "TAMPERED_FILE_BODY_MARKER"]) assert.ok(!c.text.includes(marker));
  const memory = w.decisions()[0]!.body;
  assert.ok(memory.includes(`${Buffer.byteLength(FILES[2]!.content)}바이트`), "메모리의 파일 크기가 제안 때 고정한 값이 아니다");
});

test("reject: 카드 body 를 그대로 기억하는 옛 동작 사본은 최종 글 검사에서 걸린다", (t) => {
  const w = scenario(t);
  registerApprovalKind("skill-memory-body-copy", { label: "옛 수집 동작 사본", apply: () => null });
  const copy = issueApproval(w.app, { kind: "skill-memory-body-copy", subjectKey: "legacy-body-copy", projectId: w.projectId, title: w.card.title, body: w.card.body, payload: w.card.payload, createdBy: "test" });
  w.decide(copy);
  assert.equal(collectDecisions(w.app), 1);
  const c = w.context();
  assert.ok(c.text.includes(MARKERS[2]!), "옛 동작을 실제 최종 글에서 재현하지 못했다");
  assert.throws(() => assertSafeContext(c), assert.AssertionError);
});

test("reject: 이미 저장된 옛 스킬 결정 메모리에 카드 전문이 남아 있어도 변조 뒤 최종 지시에 주입하지 않는다", (t) => {
  const w = scenario(t);
  addMemory(w.app, { projectId: w.projectId, kind: "decision", title: w.card.title, body: w.card.body, ref: w.card.id }, "test");
  const raw = readFileSync(memoryFile(w.app, w.projectId), "utf8");
  assert.ok(raw.includes(MARKERS[0]!));
  assert.ok(raw.includes(MARKERS[2]!), "옛 원문 사본이 실제로 저장되지 않았다");
  const before = w.context();
  assertSafeContext(before);
  for (const marker of MARKERS.slice(0, 2)) assert.equal(before.text.split(marker).length - 1, 1, "옛 메모리가 본문을 중복 주입했다");
  writeFileSync(activePath(w.app, w.skill), `${FILES[0]!.content}\nTAMPERED_FILE_BODY_MARKER\n`);
  assert.equal(skillPackage(w.app, w.skill).hashOk, false);
  const after = w.context();
  assertSafeContext(after);
  for (const marker of [...MARKERS, "TAMPERED_FILE_BODY_MARKER"]) assert.ok(!after.text.includes(marker));
});

test("reject: 메모리용 글을 다시 만들 때 저장 단계에서 가린 비밀 조각을 복원하지 않는다", (t) => {
  const w = scenario(t, false);
  w.app.env.SERVICE_TOKEN = `credential-prefix-${w.skill.name}-credential-suffix`;
  const c = w.context("sha256");
  assertSafeContext(c);
  const memory = c.text.slice(0, c.text.indexOf("## [자료 · skills]"));
  const stored = searchMemory(w.app, { projectId: w.projectId, q: "sha256", kinds: ["decision"] }).results;
  assert.equal(stored.length, 1);
  assert.ok(!stored[0]!.body.includes(w.skill.name), "저장 단계에서 비밀 조각을 가리지 못했다");
  assert.ok(!memory.includes(w.skill.name), "저장에서 가린 비밀 조각이 메모리용 글 재생성으로 복원됐다");
});

test("reject: 비밀 값을 넣은 파일 이름은 제안 단계에서 거절하고 카드·제안 파일을 만들지 않는다", (t) => {
  const w = scenario(t);
  const secret = "legacy-path-secret-a8e271";
  w.app.env.SERVICE_TOKEN = secret;
  assert.throws(() => proposeSkill(w.app, { files: [...FILES, { path: `assets/${secret}.txt`, content: "보통 글" }], scope: "project", projectId: w.projectId }, "test"),
    (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /경로.*비밀/.test(e.message) && !e.message.includes(secret));
  assert.equal(listSkills(w.app).length, 1);
  assert.deepEqual(readdirSync(join(w.app.home, "skills", "_proposed")), []);
});

for (const change of ["변경", "삭제"] as const) test(`reject: 환경변수 ${change} 뒤에도 저장된 가림 표식을 쓰고 옛 payload 의 비밀 경로를 복원하지 않는다`, (t) => {
  const w = scenario(t);
  const secret = "legacy-path-secret-a8e271";
  // 예전 카드에는 비밀 경로가 있었지만 기억에는 이미 가린 표식만 남은 상태를 직접 심는다.
  const payload = { ...w.card.payload, files: [{ path: `assets/${secret}.txt`, size: 10 }] };
  run(w.app.db, "UPDATE approvals SET payload = ? WHERE id = ?", JSON.stringify(payload), w.card.id);
  const masked = w.decisions()[0]!.body.replace("assets/template.txt", "assets/***.txt");
  w.app.env.SERVICE_TOKEN = secret;
  addMemory(w.app, { projectId: w.projectId, kind: "decision", title: w.card.title, body: masked, ref: w.card.id }, "test");
  assert.ok(!readFileSync(memoryFile(w.app, w.projectId), "utf8").includes(secret));
  if (change === "변경") w.app.env.SERVICE_TOKEN = "rotated-value-b573e9f0";
  else delete w.app.env.SERVICE_TOKEN;
  const c = w.context("sha256");
  assertSafeContext(c);
  assert.ok(!c.text.includes(secret), "가린 옛 비밀이 카드 payload 에서 복원됐다");
  assert.ok(c.text.includes("assets/***.txt"), "저장된 가림 표식을 쓰지 않았다");
});
