// 프로젝트·사람(org/projects) - 첫 사람 owner, 같은 이름 거절, 결정 권한 행렬(canApprove), 실제 임시 git 저장소로 addRepo·syncProjects,
// 무인 로컬 실행 허용은 updateProject 로 못 바꾸고 setUnattendedLocal(카드 적용)로만.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { all, one } from "../../src/core/db.ts";
import {
  addPerson,
  addRepo,
  canApprove,
  createProject,
  ensurePerson,
  getProject,
  listMembers,
  listPeople,
  listProjects,
  projectOfRepo,
  removeMember,
  setMember,
  setUnattendedLocal,
  syncProjects,
  updateProject,
} from "../../src/org/projects.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { baseOf, repoFor } from "../../src/delegate/delegate.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo, readConfig } from "../../src/runner/repos.ts";
import { cleanupAll, commit, initRepo, tmp } from "../runner/helpers.ts";
import { actionsOf, auditCount, orgApp, throwsCode } from "./helpers.ts";

after(cleanupAll);

const projectCount = (app: ReturnType<typeof orgApp>): number => Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM projects")?.n);

// ── 사람 ───────────────────────────────────────────────

test("addPerson: 첫 사람은 역할을 viewer 로 달라고 해도 owner, 그다음은 기본 approver·요청한 역할", () => {
  const app = orgApp();
  assert.equal(addPerson(app, { name: "alice", role: "viewer" }, "system").role, "owner");
  assert.equal(addPerson(app, { name: "bob" }, "system").role, "approver");
  assert.equal(addPerson(app, { name: "carol", role: "viewer" }, "system").role, "viewer");
  assert.equal(addPerson(app, { name: "dave", role: "owner" }, "system").role, "owner");
  assert.deepEqual(
    listPeople(app).map((p) => p.name),
    ["alice", "bob", "carol", "dave"],
  );
  assert.equal(actionsOf(app).filter((a) => a === "person.add").length, 4);
});

test("reject: 같은 이름의 사람(앞뒤 공백만 다른 것 포함)·없는 역할·제어 문자 이름은 막고 아무도 더해지지 않는다", () => {
  const app = orgApp();
  addPerson(app, { name: "alice" }, "system");
  throwsCode(() => addPerson(app, { name: "alice" }, "system"), "CONFLICT", "같은 이름");
  throwsCode(() => addPerson(app, { name: "  alice  " }, "system"), "CONFLICT", "공백만 다른 이름");
  throwsCode(() => addPerson(app, { name: "eve", role: "admin" }, "system"), "BAD_INPUT", "없는 역할");
  throwsCode(() => addPerson(app, { name: "eve\u001b[2J" }, "system"), "BAD_INPUT", "제어 문자");
  throwsCode(() => addPerson(app, { name: "" }, "system"), "BAD_INPUT", "빈 이름");
  assert.equal(listPeople(app).length, 1);
});

test("ensurePerson: 있으면 그 사람을, 없으면 새로 만든다(이름이 같으면 두 번 만들지 않는다)", () => {
  const app = orgApp();
  const a = ensurePerson(app, "alice");
  assert.equal(ensurePerson(app, "alice").id, a.id);
  assert.equal(listPeople(app).length, 1);
});

// ── 프로젝트 ───────────────────────────────────────────

test("createProject: 기본 모드 general, 같은 이름(공백만 다른 것 포함)은 CONFLICT, 없는 모드는 BAD_INPUT", () => {
  const app = orgApp();
  const p = createProject(app, { name: "고객사 운영", mode: "sm", customerId: "acme" }, "person:alice");
  assert.equal(p.mode, "sm");
  assert.equal(p.customerId, "acme");
  assert.equal(p.allowUnattendedLocal, false, "무인 로컬 실행은 기본으로 꺼져 있어야 한다");
  assert.deepEqual(p.watchBranches, ["main"]);
  assert.equal(createProject(app, { name: "웹" }, "person:alice").mode, "general");
  throwsCode(() => createProject(app, { name: "고객사 운영" }, "x"), "CONFLICT", "같은 이름");
  throwsCode(() => createProject(app, { name: " 고객사 운영 " }, "x"), "CONFLICT", "공백만 다른 이름");
  throwsCode(() => createProject(app, { name: "새것", mode: "enterprise" }, "x"), "BAD_INPUT", "없는 모드");
  throwsCode(() => createProject(app, { name: "a".repeat(81) }, "x"), "BAD_INPUT", "81자 이름");
  assert.equal(projectCount(app), 2);
  assert.deepEqual(actionsOf(app, p.id), ["project.create"]);
});

test("getProject: 없는 프로젝트는 NOT_FOUND", () => {
  throwsCode(() => getProject(orgApp(), "prj-zz-00000000"), "NOT_FOUND");
});

// ── 결정 권한 ─────────────────────────────────────────

test("canApprove 행렬: 전체 owner 는 어디서나, 그 밖에는 프로젝트 구성원 역할이 owner·approver 일 때만, 프로젝트 없는 결정은 전체 역할로", () => {
  const app = orgApp();
  const owner = addPerson(app, { name: "owner" }, "system"); // 첫 사람 = owner
  const approver = addPerson(app, { name: "appr" }, "system");
  const viewer = addPerson(app, { name: "view", role: "viewer" }, "system");
  const apprAsViewer = addPerson(app, { name: "appr-view" }, "system");
  const viewerAsAppr = addPerson(app, { name: "view-appr", role: "viewer" }, "system");
  const apprAsOwner = addPerson(app, { name: "appr-own" }, "system");
  const P = createProject(app, { name: "P" }, "x").id;
  const Q = createProject(app, { name: "Q" }, "x").id;
  setMember(app, P, apprAsViewer.id, "viewer", "x");
  setMember(app, P, viewerAsAppr.id, "approver", "x");
  setMember(app, P, apprAsOwner.id, "owner", "x");

  const cases: [string, string, string | null, boolean][] = [
    ["전체 owner · P", owner.id, P, true],
    ["전체 owner · 프로젝트 없음", owner.id, null, true],
    ["전체 owner · 구성원 아닌 Q", owner.id, Q, true],
    ["전체 approver · 구성원 아님", approver.id, P, false],
    ["전체 approver · 프로젝트 없음", approver.id, null, true],
    ["전체 viewer · 프로젝트 없음", viewer.id, null, false],
    ["전체 viewer · 구성원 아님", viewer.id, P, false],
    ["전체 approver 인데 P 구성원 viewer", apprAsViewer.id, P, false],
    ["전체 approver 인데 P 구성원 viewer · 프로젝트 없음", apprAsViewer.id, null, true],
    ["전체 viewer 인데 P 구성원 approver", viewerAsAppr.id, P, true],
    ["전체 viewer 인데 P 구성원 approver · 다른 프로젝트 Q", viewerAsAppr.id, Q, false],
    ["전체 viewer 인데 P 구성원 approver · 프로젝트 없음", viewerAsAppr.id, null, false],
    ["P 구성원 owner", apprAsOwner.id, P, true],
    ["전체 approver · 없는 프로젝트 id", approver.id, "prj-zz-00000000", false],
  ];
  for (const [label, who, where, want] of cases) assert.equal(canApprove(app, who, where), want, label);
});

test("canApprove: 구성원 역할을 낮추면 바로 결정 권한이 사라진다(setMember 는 덮어쓴다)", () => {
  const app = orgApp();
  addPerson(app, { name: "owner" }, "system");
  const v = addPerson(app, { name: "v", role: "viewer" }, "system");
  const P = createProject(app, { name: "P" }, "x").id;
  setMember(app, P, v.id, "approver", "x");
  assert.equal(canApprove(app, v.id, P), true);
  setMember(app, P, v.id, "viewer", "x");
  assert.equal(canApprove(app, v.id, P), false);
  assert.equal(all(app.db, "SELECT 1 FROM project_members WHERE person_id = ?", v.id).length, 1);
});

test("reject: canApprove 는 모르는 사람을 허락하지 않는다(NOT_FOUND), setMember 는 없는 역할·없는 프로젝트·없는 사람을 막는다", () => {
  const app = orgApp();
  const o = addPerson(app, { name: "owner" }, "system");
  const P = createProject(app, { name: "P" }, "x").id;
  throwsCode(() => canApprove(app, "psn-zz-00000000", P), "NOT_FOUND", "모르는 사람");
  throwsCode(() => canApprove(app, "psn-zz-00000000", null), "NOT_FOUND", "모르는 사람 · 프로젝트 없음");
  throwsCode(() => setMember(app, P, o.id, "admin", "x"), "BAD_INPUT", "없는 역할");
  throwsCode(() => setMember(app, "prj-zz-00000000", o.id, "approver", "x"), "NOT_FOUND", "없는 프로젝트");
  throwsCode(() => setMember(app, P, "psn-zz-00000000", "approver", "x"), "NOT_FOUND", "없는 사람");
  assert.equal(all(app.db, "SELECT 1 FROM project_members").length, 0);
});

// ── 저장소 ─────────────────────────────────────────────

test("addRepo: 실제 저장소를 승인하고 저장소 이름으로 새 프로젝트를 만든다 - 다시 부르면 같은 프로젝트를 돌려준다", () => {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  const p = addRepo(app, { repoDir: dir, name: "svc-api", actor: "person:alice" });
  assert.equal(p.name, "svc-api");
  assert.equal(p.repos.length, 1);
  const cfg = readConfig(home).repos;
  assert.equal(cfg.length, 1, "config.json 에 승인이 남아야 한다");
  assert.equal(p.repos[0]?.rootCommit, cfg[0]?.rootCommit);
  assert.equal(projectOfRepo(app, cfg[0]?.rootCommit ?? "")?.id, p.id);

  const again = addRepo(app, { repoDir: dir, name: "svc-api", actor: "person:alice" });
  assert.equal(again.id, p.id);
  assert.equal(projectCount(app), 1);
});

test("addRepo: projectId 를 주면 그 프로젝트에 붙이고, 이미 다른 프로젝트에 붙은 저장소는 CONFLICT(한 저장소 = 한 프로젝트)", () => {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const app = orgApp({ home: tmp("orbit-org-home-") });
  const Q = createProject(app, { name: "Q" }, "x");
  const R = createProject(app, { name: "R" }, "x");
  const linked = addRepo(app, { repoDir: dir, projectId: Q.id, actor: "x" });
  assert.equal(linked.id, Q.id);
  assert.equal(linked.repos.length, 1);
  throwsCode(() => addRepo(app, { repoDir: dir, projectId: R.id, actor: "x" }), "CONFLICT", "다른 프로젝트로 옮기기");
  assert.equal(getProject(app, R.id).repos.length, 0);
  assert.equal(getProject(app, Q.id).repos.length, 1);
});

test("addRepo: 저장소 이름이 이미 프로젝트 이름으로 쓰이면 -2 를 붙여 새 프로젝트를 만든다", () => {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const app = orgApp({ home: tmp("orbit-org-home-") });
  createProject(app, { name: "svc" }, "x");
  const p = addRepo(app, { repoDir: dir, name: "svc", actor: "x" });
  assert.equal(p.name, "svc-2");
  assert.equal(projectCount(app), 2);
});

/** `git init` 기본 가지가 master 인 저장소(#243) - initRepo 는 늘 main 이라 따로 만든다. */
function masterRepo(seed = "a"): string {
  const dir = tmp();
  git(dir, ["init", "-q", "-b", "master"]);
  commit(dir, { "a.txt": `${seed}\n` }, "init"); // 내용이 같으면 루트 커밋이 같아 같은 저장소로 본다
  return dir;
}

test("ORB-243 master 만 있는 저장소를 붙이면 감시 branch 가 master 이고 위임이 보류되지 않는다 - 감사 기록", () => {
  const app = orgApp({ home: tmp("orbit-org-home-") });
  const p = addRepo(app, { repoDir: masterRepo(), actor: "person:alice" });
  assert.deepEqual(p.watchBranches, ["master"]);
  const repo = repoFor(app, p.id);
  assert.equal(repo.branch, "master");
  assert.match(baseOf(repo), /^[0-9a-f]{40}$/, "master 의 커밋을 base 로 잡아야 한다");
  const a = listAudit(app, { subject: p.id }).find((x) => x.action === "project.watch");
  assert.deepEqual((a?.detail as { to?: unknown } | undefined)?.to, ["master"]);
  // main 저장소는 그대로 main - 감사도 남기지 않는다
  const m = addRepo(app, { repoDir: initRepo({ "b.txt": "b\n" }).dir, actor: "x" });
  assert.deepEqual(m.watchBranches, ["main"]);
  assert.equal(listAudit(app, { subject: m.id }).some((x) => x.action === "project.watch"), false);
});

test("ORB-243 지금 branch(HEAD)가 develop 이면 develop - branch 가 아닌 HEAD(detached)면 main→master 순", () => {
  const app = orgApp({ home: tmp("orbit-org-home-") });
  const dev = masterRepo("dev");
  git(dev, ["checkout", "-q", "-b", "develop"]);
  assert.deepEqual(addRepo(app, { repoDir: dev, actor: "x" }).watchBranches, ["develop"]);
  const tagged = masterRepo("tagged");
  git(tagged, ["checkout", "-q", "-b", "develop"]);
  git(tagged, ["tag", "develop"]); // 같은 이름 태그 - 줄인 이름이 heads/develop 이 되던 경우(Codex 리뷰)
  assert.deepEqual(addRepo(app, { repoDir: tagged, actor: "x" }).watchBranches, ["develop"]);
  const detached = masterRepo("detached");
  git(detached, ["checkout", "-q", "--detach"]);
  assert.deepEqual(addRepo(app, { repoDir: detached, actor: "x" }).watchBranches, ["master"]);
});

test("ORB-243 사람이 바꾼 감시 branch·이미 저장소가 있는 프로젝트는 붙이기가 건드리지 않는다", () => {
  const app = orgApp({ home: tmp("orbit-org-home-") });
  const Q = createProject(app, { name: "Q" }, "x");
  updateProject(app, Q.id, { watchBranches: ["release"] }, "x");
  assert.deepEqual(addRepo(app, { repoDir: masterRepo("q"), projectId: Q.id, actor: "x" }).watchBranches, ["release"]);
  const R = createProject(app, { name: "R" }, "x");
  addRepo(app, { repoDir: initRepo({ "a.txt": "a\n" }).dir, projectId: R.id, actor: "x" });
  assert.deepEqual(addRepo(app, { repoDir: masterRepo("r"), projectId: R.id, actor: "x" }).watchBranches, ["main"], "둘째 저장소가 첫째의 branch 를 바꿨다");
});

test("ORB-243 감시 branch에서 커밋을 못 찾으면 해요체 보류와 바꾸는 곳 안내", () => {
  const app = orgApp({ home: tmp("orbit-org-home-") });
  const p = addRepo(app, { repoDir: masterRepo(), actor: "x" });
  updateProject(app, p.id, { watchBranches: ["main"] }, "x");
  assert.throws(
    () => baseOf(repoFor(app, p.id)),
    (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && /커밋을 찾지 못했어요/.test(e.message) && /프로젝트 화면에서 감시 branch 를 바꿔 주세요/.test(e.message),
  );
});

test("ORB-246 붙이기 경로가 틀리면 무엇이 틀렸는지 해요체로 - git 원문·명령 이름 없음, 프로젝트·승인 안 생김", () => {
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  const plain = tmp("orbit-org-plain-");
  const file = join(plain, "a.txt");
  writeFileSync(file, "a");
  const empty = tmp();
  git(empty, ["init", "-q", "-b", "main"]);
  const cases: [string, RegExp][] = [
    [join(plain, "nope", "uat43"), /^그 경로에 폴더가 없어요/],
    [file, /^폴더가 아니라 파일이에요/],
    [plain, /^git 저장소가 아니에요 - 폴더에서 `git init` 하거나 저장소 폴더를 골라 주세요$/],
    [empty, /^커밋이 하나도 없어요 - 첫 커밋 뒤 붙여 주세요$/],
  ];
  for (const [dir, want] of cases) {
    assert.throws(
      () => addRepo(app, { repoDir: dir, actor: "x" }),
      (e: unknown) => {
        assert.ok(e instanceof OrbitError && e.code === "BAD_INPUT", String(e));
        assert.match(e.message, want);
        assert.doesNotMatch(e.message, /fatal|rev-parse|git 실행 파일/);
        return true;
      },
      dir,
    );
  }
  assert.equal(projectCount(app), 0);
  assert.equal(readConfig(home).repos.length, 0);
});

test("reject: git 저장소가 아닌 폴더는 BAD_INPUT 이고 프로젝트도 승인도 생기지 않는다", () => {
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  const plain = tmp("orbit-org-plain-");
  throwsCode(() => addRepo(app, { repoDir: plain, actor: "x" }), "BAD_INPUT");
  assert.equal(projectCount(app), 0);
  assert.equal(readConfig(home).repos.length, 0);
});

test("reject: 프로젝트 id 가 틀린 addRepo 는 실패하고, 실패한 요청이 저장소 승인을 남기지 않아야 한다", () => {
  // 승인(config.json)은 "이 저장소에서 내 PC 가 검사 명령을 돌려도 된다"는 뜻이다. 거절된 요청이 그 상태를 바꾸면 안 된다.
  // 남으면 다음 데몬 시작의 syncProjects 가 사용자가 고르지 않은 새 프로젝트를 만든다.
  const { dir } = initRepo({ "a.txt": "a\n" });
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  throwsCode(() => addRepo(app, { repoDir: dir, projectId: "../evil", actor: "x" }), "BAD_INPUT", "모양이 틀린 프로젝트 id");
  throwsCode(() => addRepo(app, { repoDir: dir, projectId: "prj-zz-00000000", actor: "x" }), "NOT_FOUND", "없는 프로젝트");
  assert.equal(projectCount(app), 0);
  assert.equal(readConfig(home).repos.length, 0, "거절된 addRepo 가 저장소 승인을 config.json 에 남겼다");
});

test("syncProjects: CLI 로 승인만 한 저장소를 새 프로젝트로 맞추고, 다시 돌려도 아무것도 바꾸지 않는다", () => {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  approveRepo({ home, repoDir: dir, name: "cli-repo", now: new Date() });
  const first = syncProjects(app);
  assert.deepEqual(
    first.map((p) => p.name),
    ["cli-repo"],
  );
  assert.equal(first[0]?.repos[0]?.path, readConfig(home).repos[0]?.path);
  const audits = auditCount(app);
  const second = syncProjects(app);
  assert.deepEqual(
    second.map((p) => p.id),
    first.map((p) => p.id),
  );
  assert.equal(auditCount(app), audits, "변한 것이 없는데 감사 기록이 늘었다");
});

test("syncProjects: 같은 저장소의 두 작업 폴더(본 폴더 + git worktree)를 승인해도, 다시 돌릴 때마다 감사 기록이 쌓이거나 경로가 뒤집히지 않아야 한다", () => {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const wt = join(tmp("orbit-org-wt-"), "wt");
  git(dir, ["worktree", "add", "-q", "-b", "side", wt]);
  const home = tmp("orbit-org-home-");
  const app = orgApp({ home });
  approveRepo({ home, repoDir: dir, now: new Date() });
  approveRepo({ home, repoDir: wt, now: new Date() });
  assert.equal(readConfig(home).repos.length, 2, "두 작업 폴더가 따로 승인돼 있어야 이 시험이 의미가 있다");
  syncProjects(app);
  assert.equal(projectCount(app), 1);
  const audits = auditCount(app);
  const path = listProjects(app)[0]?.repos[0]?.path;
  syncProjects(app);
  syncProjects(app);
  assert.equal(listProjects(app)[0]?.repos[0]?.path, path, "sync 마다 저장소 경로가 바뀌었다");
  assert.equal(auditCount(app), audits, "변한 것이 없는데 sync 마다 project.repo 감사 기록이 쌓였다");
});

// ── 고치기 ─────────────────────────────────────────────

test("reject: updateProject 로는 이 PC 무인 실행 허용을 켜지도 끄지도 못한다 - 같이 보낸 다른 칸도 바뀌지 않는다", () => {
  const app = orgApp();
  const p = createProject(app, { name: "P" }, "x");
  throwsCode(() => updateProject(app, p.id, { allowUnattendedLocal: true }, "person:alice"), "FORBIDDEN", "켜기");
  throwsCode(() => updateProject(app, p.id, { allowUnattendedLocal: false }, "person:alice"), "FORBIDDEN", "끄기");
  throwsCode(() => updateProject(app, p.id, { name: "renamed", allowUnattendedLocal: true }, "person:alice"), "FORBIDDEN", "다른 칸과 함께");
  const now = getProject(app, p.id);
  assert.equal(now.allowUnattendedLocal, false);
  assert.equal(now.name, "P", "거절된 요청의 다른 칸이 적용됐다");
  assert.deepEqual(actionsOf(app, p.id), ["project.create"]);
});

test("setUnattendedLocal: 카드 적용 단계만 켜고 끈다 - 감사 기록에 남는다, 없는 프로젝트는 NOT_FOUND", () => {
  const app = orgApp();
  const p = createProject(app, { name: "P" }, "x");
  assert.equal(setUnattendedLocal(app, p.id, true, "card:apply").allowUnattendedLocal, true);
  assert.equal(getProject(app, p.id).allowUnattendedLocal, true);
  assert.equal(setUnattendedLocal(app, p.id, false, "card:apply").allowUnattendedLocal, false);
  const entries = listAudit(app, { subject: p.id }).filter((e) => e.action === "project.unattended");
  assert.deepEqual(
    entries.map((e) => [e.actor, (e.detail as { allow: boolean }).allow]),
    [
      ["card:apply", false],
      ["card:apply", true],
    ],
  );
  throwsCode(() => setUnattendedLocal(app, "prj-zz-00000000", true, "card:apply"), "NOT_FOUND");
});

test("updateProject: 이름·모드·감시 브랜치를 고치고, 다른 프로젝트와 같은 이름은 CONFLICT", () => {
  const app = orgApp();
  const p = createProject(app, { name: "P" }, "x");
  createProject(app, { name: "Q" }, "x");
  const u = updateProject(app, p.id, { name: "P2", mode: "si", watchBranches: ["main", "release/1.0"], customerId: "acme" }, "x");
  assert.equal(u.name, "P2");
  assert.equal(u.mode, "si");
  assert.deepEqual(u.watchBranches, ["main", "release/1.0"]);
  assert.equal(u.customerId, "acme");
  throwsCode(() => updateProject(app, p.id, { name: "Q" }, "x"), "CONFLICT", "다른 프로젝트 이름");
  assert.equal(updateProject(app, p.id, { name: "P2" }, "x").name, "P2", "자기 이름 그대로는 된다");
});

test("reject: 감시 브랜치는 안전한 이름 10개까지만 - 상위 경로·옵션 모양·.lock·공백·목록 아님을 막는다", () => {
  const app = orgApp();
  const p = createProject(app, { name: "P" }, "x");
  const bad: unknown[] = [["../main"], ["a..b"], ["-x"], ["--upload-pack=evil"], ["main.lock"], ["a b"], ["a;b"], [""], [5], "main", Array.from({ length: 11 }, (_, i) => `b${i}`)];
  for (const v of bad) throwsCode(() => updateProject(app, p.id, { watchBranches: v }, "x"), "BAD_INPUT", JSON.stringify(v));
  assert.deepEqual(getProject(app, p.id).watchBranches, ["main"]);
});

test("updateProject: 보관(archived)한 프로젝트는 기본 목록에서 빠지고 includeArchived 로만 보인다", () => {
  const app = orgApp();
  const p = createProject(app, { name: "P" }, "x");
  createProject(app, { name: "Q" }, "x");
  updateProject(app, p.id, { archived: true }, "x");
  assert.deepEqual(
    listProjects(app).map((x) => x.name),
    ["Q"],
  );
  assert.deepEqual(
    listProjects(app, { includeArchived: true }).map((x) => x.name),
    ["P", "Q"],
  );
});

test("ORB-184 listMembers: 구성원을 이름 순으로 이름·역할과 함께 준다", () => {
  const app = orgApp();
  addPerson(app, { name: "주인" }, "test");
  const na = addPerson(app, { name: "나", role: "approver" }, "test");
  const ga = addPerson(app, { name: "가", role: "viewer" }, "test");
  const p = createProject(app, { name: "구성원" }, "test");
  assert.deepEqual(listMembers(app, p.id), []);
  setMember(app, p.id, na.id, "owner", "test");
  setMember(app, p.id, ga.id, "approver", "test");
  assert.deepEqual(listMembers(app, p.id), [
    { personId: ga.id, name: "가", role: "approver" },
    { personId: na.id, name: "나", role: "owner" },
  ]);
});

test("ORB-184 removeMember: 빼면 그 프로젝트의 결정 권한이 사라지고 감사에 남는다", () => {
  const app = orgApp();
  addPerson(app, { name: "주인" }, "test");
  const a = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const p = createProject(app, { name: "구성원" }, "test");
  setMember(app, p.id, a.id, "approver", "test");
  assert.equal(canApprove(app, a.id, p.id), true);
  removeMember(app, p.id, a.id, "person:x");
  assert.equal(canApprove(app, a.id, p.id), false);
  assert.deepEqual(listMembers(app, p.id), []);
  assert.ok(actionsOf(app, p.id).includes("project.member.remove"));
});

test("ORB-184 reject: 구성원이 아닌 사람·없는 프로젝트를 빼면 NOT_FOUND 이고 감사가 늘지 않는다", () => {
  const app = orgApp();
  addPerson(app, { name: "주인" }, "test");
  const a = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const p = createProject(app, { name: "구성원" }, "test");
  const before = auditCount(app);
  throwsCode(() => removeMember(app, p.id, a.id, "test"), "NOT_FOUND", "구성원 아님");
  throwsCode(() => removeMember(app, "prj-none", a.id, "test"), "NOT_FOUND", "없는 프로젝트");
  assert.equal(auditCount(app), before);
});
