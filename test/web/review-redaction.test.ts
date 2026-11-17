// ORB-91 r1 그대로: 실제 가짜 CLI → 사람 리뷰 API → run·리뷰·기억·두뇌 맥락, 경계 앞·걸침·뒤.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { memoryContext, searchMemory } from "../../src/memory/memory.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { readContext } from "../../src/runner/context.ts";
import { loadReviews } from "../../src/runner/store.ts";
import { variantsOf } from "../../src/runner/secrets.ts";
import { claudeOut, commit, initRepo, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const longSecret = `orb91_fixture_secret_${"z".repeat(60)}`;
const shortSecret = `orb91_fixture_secret_${"z".repeat(4)}`;
const cases = [
  { name: "codex error", kind: "codex-jsonl", secret: longSecret, positions: [0, 240, 320], payload: (s: string) => JSON.stringify({ type: "error", message: s }) },
  { name: "codex turn.failed", kind: "codex-jsonl", secret: longSecret, positions: [0, 240, 320], payload: (s: string) => JSON.stringify({ type: "turn.failed", error: { message: s } }) },
  { name: "claude subtype", kind: "claude-json", secret: shortSecret, positions: [0, 24, 48], payload: (s: string) => claudeOut({ subtype: s, is_error: true }) },
  { name: "claude long subtype", kind: "claude-json", secret: longSecret, positions: [0, 24, 48], payload: (s: string) => claudeOut({ subtype: s, is_error: true }) },
] as const;

async function probe(kind: "codex-jsonl" | "claude-json", payload: string, secret: string, profileEnv = false, transformedLog = false): Promise<void> {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" });
  const app = memApp();
  // 전역 환경은 바꾸지 않고 이 app 에만 시험용 값을 둔다.
  const name = profileEnv ? "REVIEW_LABEL" : "ORBIT_REVIEW_FIXTURE_SECRET";
  app.env = { ...app.env, [name]: secret };
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  writeStructuredAgent(app.home, kind, payload, { env: profileEnv ? [name] : [] });
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const root = project.repos[0]!.rootCommit;
  const response = await api.post(`/api/projects/${project.id}/repos/${root}/review`, { base, head, agent: "fake" });
  assert.equal(response.status, 200);
  const result = response.json as { runId: string; reviewId: string; message: string; state: string };
  assert.equal(result.state, "FAILED");
  const run = getRun(app, result.runId);
  assert.equal(run.status, "failed");
  const context = (await readContext({ repoDir: dir, home: app.home, base, head }));
  assert.ok(context.ok);
  const review = loadReviews(context.ctx.store).reviews.find((r) => r.id === result.reviewId);
  assert.ok(review);
  assert.equal(review.status, "failed");
  const memories = searchMemory(app, { projectId: project.id, q: "", limit: 50 }).results.filter((m) => m.ref === run.id);
  assert.ok(memories.some((m) => m.kind === "failure"));
  const brainContext = memoryContext(app, { projectId: project.id, query: "실패 리뷰" }, 20);
  assert.ok(brainContext.length > 0, "실패 메모리를 실제 모델 맥락에 넣었는가");
  const surfaces = {
    api: response.text,
    run: run.error ?? "",
    review: JSON.stringify(review),
    memory: JSON.stringify(memories),
    context: JSON.stringify(brainContext),
    log: readFileSync(`${context.ctx.store.logs}/${review.id}.txt`, "utf8"),
  };
  const leaked = Object.entries(surfaces).filter(([name, text]) => {
    // r4 결정: 모델이 바꾼 원문은 전체 비밀 가림만 확인한다. Orbit이 만든 이유는 계속 8자 조각까지 검사한다.
    if (name === "log" && transformedLog) return variantsOf(secret).some((form) => text.includes(form));
    for (let i = 0; i <= secret.length - 8; i++) if (text.includes(secret.slice(i, i + 8))) return true;
    return false;
  }).map(([name]) => name);
  assert.deepEqual(leaked, [], "비밀의 8자 이상 조각이 남은 경로");
  assert.equal(result.message, run.error);
  assert.equal(run.error, review.notRunReason?.slice(0, 300));
}

for (const c of cases) for (const position of c.positions) {
  test(`reject: ORB91-r2 API ${c.name} boundary ${position}`, () => probe(c.kind, c.payload(`${"a".repeat(position)}${c.secret} tail`), c.secret));
}

test("reject: ORB91-r2 API profile env plain name still masks its full value", () => probe("codex-jsonl", JSON.stringify({ type: "error", message: `${"a".repeat(240)}${longSecret}` }), longSecret, true));

test("reject: ORB91-r2 API control characters are masked before cleaning", () => {
  const secret = `orb91_fixture_\nsecret_${"z".repeat(12)}`;
  return probe("codex-jsonl", JSON.stringify({ type: "error", message: secret }), secret);
});

// r2 재현: 정리가 비밀을 정확히 복원하는 이유의 가림을 유지한다. 모델이 바꾼 원문 로그는 r4의 한계 범위다.
const whitespaceForms = [
  { name: "newline", value: "\n" },
  { name: "tab", value: "\t" },
  { name: "spaces", value: "   " },
] as const;

for (const c of cases) for (const form of whitespaceForms) for (const position of c.positions) {
  test(`reject: ORB91-r3 API ${c.name} ${form.name} boundary ${position}`, () => {
    const secret = c.secret.replace("_secret_", " secret_");
    return probe(c.kind, c.payload(`${"a".repeat(position)}${secret.replace(" ", form.value)}`), secret, false, true);
  });
}
