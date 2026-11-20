// fix12(벤치마크 r1 뒤 리뷰 심사) - 서버 쪽 재현 시험. 심사 기록: 벤치 폴더 report-src/rv-adjudication.md
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { run } from "../../src/core/db.ts";
import { addSource } from "../../src/observe/store.ts";
import type { Incident } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, attachRepo, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork } from "../../src/org/work.ts";
import { git } from "../../src/runner/git.ts";
import { commit, initRepo, policyText, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";
import { acceptsGzip } from "../../src/web/server.ts";
import { doctorText } from "../../src/cli/doctor.ts";

after(cleanup);

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

async function world(files: Record<string, string> = { "a.txt": "a\n" }) {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const repo = initRepo(files);
  const project = createProject(app, { name: "변경" }, "test");
  attachRepo(app, { repoDir: repo.dir, projectId: project.id, actor: "test" });
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const root = project.repos[0]?.rootCommit ?? repo.head;
  return { app, repo, own, project, root, url: `/api/projects/${project.id}/repos/${root}/changes` };
}

test("RV1-1: 파일 이름에 비밀 값이 있으면 목록에서 이름을 가리고 내용도 싣지 않는다", async () => {
  const h = await world();
  const secret = "fix12-sensitive-name-value-98765";
  h.app.env.ORBIT_FIX12_TOKEN = secret;
  const head = commit(h.repo.dir, { [`conf-${secret}.txt`]: "x\n", "plain.txt": "p\n" });
  const r = await h.own.get(`${h.url}?base=${h.repo.head}&head=${head}`);
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(secret), "응답에 비밀 값이 남았다");
  const files = (r.json as { files: { path: string; hidden?: boolean; patch?: unknown }[] }).files;
  const hidden = files.find((f) => f.hidden === true);
  assert.ok(hidden, "가린 파일 표시가 없다");
  assert.match(hidden.path, /\*\*\*/);
  assert.equal(hidden.patch, undefined, "가린 파일의 내용을 실었다");
  assert.ok(files.find((f) => f.path === "plain.txt")?.patch, "보통 파일의 내용은 그대로 싣는다");
});

test("RV1-2: 등록된 폴더가 다른 저장소로 바뀌면 변경을 읽지 않는다(카드 읽기와 같은 신원 확인)", async () => {
  const h = await world();
  const head = commit(h.repo.dir, { "b.txt": "b\n" });
  assert.equal((await h.own.get(`${h.url}?base=${h.repo.head}&head=${head}`)).status, 200);
  // 같은 경로에 루트 커밋이 다른 저장소를 놓는다
  const old = join(tmp("orbit-replaced-repo-"), "repo-old");
  renameSync(h.repo.dir, old);
  mkdirSync(h.repo.dir);
  git(h.repo.dir, ["init", "-q", "-b", "main"]);
  git(h.repo.dir, ["config", "core.autocrlf", "false"]);
  const other1 = commit(h.repo.dir, { "z.txt": "z\n" }, "other");
  const other2 = commit(h.repo.dir, { "z.txt": "zz\n" });
  const r = await h.own.get(`${h.url}?base=${other1}&head=${other2}`);
  assert.equal(r.status, 403, r.text);
});

test("RV1-9: gzip 을 이름으로 적은 항목이 * 보다 앞선다 - 적힌 순서와 무관", () => {
  assert.equal(acceptsGzip("*, gzip;q=0"), false);
  assert.equal(acceptsGzip("gzip;q=0, *"), false);
  assert.equal(acceptsGzip("*, gzip ;q=0"), false);
  assert.equal(acceptsGzip(" GZIP ; Q=0.0 , * "), false);
  assert.equal(acceptsGzip("*;q=0, GZIP ;q=0.5"), true);
  assert.equal(acceptsGzip("*;q=0, gzip"), true);
  assert.equal(acceptsGzip("br, *"), true);
  assert.equal(acceptsGzip("gzip, deflate, br"), true);
  assert.equal(acceptsGzip("br"), false);
  assert.equal(acceptsGzip(undefined), false);
});

test("RV1-5: doctor - 묶음 정보·git 버전을 못 읽으면 '모름'으로 세고 '준비됐어요'라고 하지 않는다", () => {
  const src = read("src/cli/doctor.ts");
  assert.match(src, /deps === null \? "info" : "warn"[\s\S]{0,200}deps === null\);/);
  assert.match(src, /gitVer === null \? "info" : "ok"[\s\S]{0,260}git !== null && gitVer === null\);/);
  const text = doctorText({ version: "0", items: [{ section: "실행 환경", name: "git", level: "info", detail: "버전을 읽지 못했다", unknown: true }], egress: [] } as never);
  assert.doesNotMatch(text, /준비됐어요/);
  assert.match(text, /아직 확인하지 못한 것이 있어요/);
});

test("RV1-3: tail 은 읽은 줄 수를 돌려준다", () => {
  assert.match(read("src/observe/index.ts"), /s\.connection\.log\.kind === "tail" \? s\.connection\.log\.lines : undefined/);
});

test("RV1-4: 열린 모니터링 이슈의 소스가 100개면 API의 집계는 null", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "모니터링" }, "test");
  const agent = createAgent(app, { name: "ops", role: "ops", projectId: project.id }, "test");
  const source = await addSource(app, { name: "테스트 소스", projectId: project.id, agentId: agent.id,
    connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fixture/app", pattern: "", auth: { kind: "default" } } }, owner.id);
  const issue = createWork(app, { projectId: project.id, title: "모니터링 이슈", externalRef: "observe:fixture" }, "test");
  const sourceIds = [source.id, ...Array.from({ length: 98 }, (_, i) => `source-${i}`)];
  const at = app.now().toISOString();
  const incident: Incident = { projectId: project.id, workItemId: issue.id, fingerprint: "fixture", sourceIds, firstAt: at, lastAt: at, count: 100, snippet: "ERROR", routeReason: "fixture" };
  run(app.db, "INSERT INTO observe_incidents (project_id, fingerprint, work_item_id, data) VALUES (?, ?, ?, ?)", project.id, incident.fingerprint, issue.id, JSON.stringify(incident));
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const tally = async () => {
    const result = await own.get(`/api/observe/sources?projectId=${project.id}`);
    assert.equal(result.status, 200, result.text);
    const item = (result.json as { sources: { id: string; issues: unknown }[] }).sources.find(s => s.id === source.id);
    assert.ok(item, "소스 자체는 읽혀야 한다");
    return item.issues;
  };
  assert.deepEqual(await tally(), { open: 1, latest: { id: issue.id, title: issue.title } });
  sourceIds.push("source-99");
  run(app.db, "UPDATE observe_incidents SET data = ? WHERE work_item_id = ?", JSON.stringify(incident), issue.id);
  assert.equal(await tally(), null);
});

test("RV3-M1: 프로젝트 상세에서 먼저 정렬되는 완료·취소 이슈 200개 뒤에도 열린 이슈가 보인다", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "이슈" }, "test");
  const agent = createAgent(app, { name: "worker", role: "builder", projectId: project.id }, "test");
  for (let i = 0; i < 200; i++) {
    const issue = createWork(app, { projectId: project.id, title: `끝난 이슈 ${i}`, priority: "P1" }, "test");
    run(app.db, "UPDATE work_items SET status = ? WHERE id = ?", i % 2 === 0 ? "done" : "cancelled", issue.id);
  }
  const open = ["backlog", "todo", "in_progress", "in_review", "blocked"].map(status => {
    const issue = createWork(app, { projectId: project.id, title: `열린 이슈 ${status}`, priority: "P3" }, "test");
    if (status === "in_progress") {
      const active = startRun(app, { kind: "delegate", workItemId: issue.id, projectId: project.id, agentId: agent.id });
      assert.ok(checkoutWork(app, issue.id, active.id, agent.id));
    } else {
      run(app.db, "UPDATE work_items SET status = ? WHERE id = ?", status, issue.id);
    }
    return { id: issue.id, status };
  });
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const response = await own.get(`/api/projects/${project.id}`);
  assert.equal(response.status, 200, response.text);
  const actual = (response.json as { work: { id: string; status: string }[] }).work.map(({ id, status }) => ({ id, status }));
  assert.deepEqual(actual, open);
});

test("RV1-6: 기본 범위는 읽히고 감시 범위만 못 읽으면 범위 링크가 붙은 미확인 항목", async () => {
  const h = await world({ ".orbit/policy.json": policyText() });
  const missing = "f".repeat(40);
  const watch = startRun(h.app, { kind: "watch", projectId: h.project.id, refs: { root: h.root, commit: missing, base: h.repo.head } });
  endRun(h.app, watch.id, { status: "succeeded", outcome: "card", summary: "감시" });
  const readGaps = async () => {
    const r = await h.own.get("/api/attention");
    assert.equal(r.status, 200, r.text);
    return (r.json as { items: { kind: string; href: string; why: string }[] }).items.filter(i => i.kind === "gap");
  };
  const href = `#/projects/${h.project.id}/repos/${h.root}`;
  const gaps = await readGaps();
  assert.deepEqual(gaps.map(i => i.href), [`${href}?head=${missing}&base=${h.repo.head}`], "기본 범위는 읽혔다");
  const [gap] = gaps;
  assert.ok(gap);
  assert.match(gap.why, /변경을 읽지 못했어요/);
  commit(h.repo.dir, { ".orbit/policy.json": "{\n" });
  assert.deepEqual((await readGaps()).map(i => i.href), [href], "두 범위를 못 읽으면 기본 범위의 줄 하나만 남긴다");
});
