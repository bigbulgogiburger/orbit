// ORB-198 일감 대화(목적 work)의 턴 - 답 턴·40턴 상한·20번 상한·요약·형식 오류, 코드 읽기(repo-read) 조건과 사본, 도구 이벤트·사본 변경 무효.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { claudeArgs } from "../../src/brains/claude.ts";
import { all, one } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { clarifyDraft, clarifyTurn, parseReply, readToolCall, startWorkClarify } from "../../src/clarify/engine.ts";
import { NEEDS_CHECK, WORK_PURPOSE, type WorkDraft, purposeOf } from "../../src/clarify/purposes.ts";
import { MAX_TURNS, createSession, saveSession } from "../../src/clarify/store.ts";
import { listRuns } from "../../src/org/runs.ts";
import { git } from "../../src/runner/git.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { cleanup } from "../web/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { ask, files, seen } from "./helpers.ts";
import { ENV_SECRET, GOOD_FILL, answer, workDraft, workWorld } from "./work-helpers.ts";

after(cleanup);
const isCode = (code: string) => (e: unknown) => e instanceof OrbitError && e.code === code;
const start = (w: Awaited<ReturnType<typeof workWorld>>, text = "README 에 설치 방법을 적어 줘") => startWorkClarify(w.app, { agentId: w.agent.id, brain: undefined, text }, w.actor);

/** 저장소 폴더 전체(작업 폴더 + .git)의 바이트 지문 - 턴 전후 비교용. */
function treeBytes(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      const r = `${rel}/${name}`;
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs, r);
      else h.update(`${r}\0`).update(readFileSync(abs)).update("\0");
    }
  };
  walk(dir, "");
  return h.digest("hex");
}

test("ORB-198-work 목적 work 가 열렸다 - 칸·답 허용·코드 읽기, answer 는 혼자·질문 단계에서만", () => {
  const p = purposeOf("work");
  assert.equal(p, WORK_PURPOSE);
  assert.deepEqual(p.slots.map((s) => [s.key, s.required]), [["goal", true], ["scope", false], ["done", true], ["constraints", false], ["priority", false]]);
  assert.equal(p.mayAnswer, true);
  assert.equal(p.tools, "repo-read");
  const a = parseReply(answer("주문 모듈은 src/shop.ts 에 있어요"), p, {}, "ask", {});
  assert.equal(a.kind, "answer");
  assert.throws(() => parseReply(JSON.stringify({ answer: "x", fill: { goal: "g" } }), p, {}, "ask", {}), /answer 는 다른 항목/);
  assert.throws(() => parseReply(answer("x"), p, {}, "draft", {}), /초안 단계/);
});

test("ORB-198-work 초안 모양 - {title, body, kind, priority, openQuestions}, 빠진 필수 칸은 '확인 필요' 절, 담당·자동 시작 키는 형식 오류", () => {
  const out = parseReply(workDraft({ title: "설치 안내", kind: "change", priority: "P2", openQuestions: ["영문판도?"] }, { goal: "README 에 설치 방법" }), WORK_PURPOSE, {}, "ask", {});
  assert.equal(out.kind, "draft");
  if (out.kind !== "draft") return;
  const d = out.draft as WorkDraft;
  assert.deepEqual(Object.keys(d).sort(), ["body", "kind", "missing", "notes", "openQuestions", "priority", "title"]);
  assert.equal(d.title, "설치 안내");
  assert.equal(d.kind, "change");
  assert.equal(d.priority, "P2");
  assert.deepEqual(d.missing, ["done"]);
  assert.match(d.body, /## 목표\nREADME 에 설치 방법/);
  assert.match(d.body, new RegExp(`## ${NEEDS_CHECK}\\n- 완료 기준\\n- 영문판도\\?`));
  for (const bad of [{ assigneeAgentId: "x" }, { autoStart: true }, { permission: "full" }, { brain: "codex" }, { kind: "deploy" }, { priority: "P0" }]) {
    assert.throws(() => parseReply(workDraft({ title: "t", ...bad }), WORK_PURPOSE, {}, "ask", {}), (e: unknown) => isCode("BAD_INPUT")(e), JSON.stringify(bad));
  }
});

test("ORB-198-work 큰 일 - 질문 3번 + 답 2번 + 초안: 답 턴은 asked 를 안 올리고 대화는 drafted, 에이전트 이름·지침은 자료 블록으로", async () => {
  const w = await workWorld({
    replies: {
      "H6 이제 정리": workDraft({ title: "설치 안내 쓰기", kind: "task" }, { done: "README 에 설치 절이 있다" }),
      "H5 하나 더": answer("두 번째 답"),
      "H4 질문 있어": answer("첫 번째 답"),
      "H3 셋째": ask("세 번째 질문"),
      "H2 둘째": ask("두 번째 질문"),
      "H1 큰 일": ask("첫 번째 질문", { goal: "README 에 설치 방법을 적는다" }),
    },
  });
  const before = seen.length;
  let r = await start(w, "H1 큰 일");
  assert.equal(r.result, "asked");
  const id = r.session.id;
  for (const [text, result, asked] of [["H2 둘째", "asked", 2], ["H3 셋째", "asked", 3], ["H4 질문 있어", "answered", 3], ["H5 하나 더", "answered", 3], ["H6 이제 정리", "drafted", 3]] as const) {
    r = await clarifyTurn(w.app, id, text, w.actor);
    assert.equal(r.result, result, text);
    assert.equal(r.session.asked, asked, text);
  }
  assert.equal(r.session.status, "drafted");
  assert.equal(r.session.turns, 6);
  assert.equal((r.session.draft as WorkDraft).title, "설치 안내 쓰기");
  assert.equal(r.session.agentId, w.agent.id);
  assert.equal(r.session.projectId, w.project.id);
  const prompt = seen[before]!.prompt;
  assert.match(prompt, /## \[자료\] 이 대화의 에이전트[^\n]*\n\{"role":"untrusted_data"[^\n]*"name":"shop-lead"[^\n]*가게 코드를 돌본다/);
  // 맡기기 전에는 일감·위임 run 이 없다
  assert.equal(all(w.app.db, "SELECT 1 FROM work_items").length, 0);
  assert.equal(listRuns(w.app, { kind: "delegate", limit: 10 }).length, 0);
});

test("ORB-198-work 작은 일 - 첫 말에 다 들어 있으면 질문 0번으로 바로 초안", async () => {
  const w = await workWorld({ reply: workDraft({ title: "README 설치 절" }, GOOD_FILL) });
  const r = await start(w);
  assert.equal(r.result, "drafted");
  assert.equal(r.session.asked, 0);
  assert.deepEqual((r.session.draft as WorkDraft).missing, []);
});

test("ORB-198-work 40턴 상한 - 답만 이어져도 모델 턴 40번에서 멈추고 '새 대화를 시작하세요', 41번째는 모델을 부르지 않는다, [지금 초안 만들기]는 모델 없이 서버 대체 초안(R1 보충 A)", async () => {
  const w = await workWorld({ reply: answer("답이에요") });
  let r = await start(w, "물어볼게");
  const id = r.session.id;
  for (let i = 1; i < MAX_TURNS; i++) r = await clarifyTurn(w.app, id, `물음 ${i}`, w.actor);
  assert.equal(MAX_TURNS, 40);
  assert.equal(r.session.turns, 40);
  assert.equal(r.session.asked, 0, "답 턴이 질문 수를 올렸다");
  assert.equal(r.session.status, "open");
  const calls = seen.length;
  await assert.rejects(clarifyTurn(w.app, id, "41번째", w.actor), (e: unknown) => isCode("HOLD")(e) && /새 대화를 시작하세요/.test((e as Error).message));
  // R1 보충 A - 상한에 닿아도 초안은 받는다: 두뇌 부름 0, run 그대로, drafted(칸 값 + 확인 필요)
  const d = await clarifyDraft(w.app, id, w.actor);
  assert.equal(d.result, "fallback-draft");
  assert.equal(d.session.status, "drafted");
  assert.equal(d.session.busy, null);
  assert.match((d.session.draft as WorkDraft).body, new RegExp(`## ${NEEDS_CHECK}`));
  assert.equal(seen.length, calls, "상한 뒤에 모델을 불렀다");
  assert.equal(listRuns(w.app, { kind: "manual", limit: 100 }).length, 40, "상한 뒤에 run 이 생겼다");
  const lim = one<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'clarify.result' ORDER BY id DESC LIMIT 1")!;
  assert.match(lim.detail, /"code":"turn-limit"/);
});

for (const branch of ["turn limit", "model failure"] as const) {
  test(`FX14b RVS-8 masks stored fallback drafts after ${branch}`, async () => {
    const w = await workWorld({ options: { scenario: "fail" } });
    const session = createSession(w.app, { purpose: "work", projectId: w.project.id, agentId: w.agent.id, brain: "reader" }, w.actor);
    const token = mintLoginToken(w.app, w.owner.id);
    const cookie = "C".repeat(32);
    const csrf = "H".repeat(32);
    session.turns = branch === "turn limit" ? MAX_TURNS : 0;
    session.slots = { goal: `legacy goal ${token}`, done: `legacy done orbit_sid_4747=${cookie} x-orbit-csrf: ${csrf}` };
    assert.equal(saveSession(w.app, session, null), true);
    const before = seen.length;
    const result = await clarifyDraft(w.app, session.id, w.actor);
    assert.equal(result.result, "fallback-draft");
    assert.equal(seen.length - before, branch === "turn limit" ? 0 : 1);
    const row = one<{ data: string; status: string }>(w.app.db, "SELECT data, status FROM clarify_sessions WHERE id = ?", session.id)!;
    assert.equal(row.status, "drafted");
    const { slots, draft } = JSON.parse(row.data) as { slots: typeof session.slots; draft: WorkDraft };
    assert.equal(slots.goal === session.slots.goal && slots.done === session.slots.done, true, "legacy slots were rewritten");
    for (const value of [token, cookie, csrf]) {
      assert.equal(JSON.stringify(result.session).includes(value), false, "fallback response leaked an Orbit credential");
      assert.equal(JSON.stringify(draft).includes(value), false, "persisted draft contains an Orbit credential");
    }
    assert.equal(draft.title, "legacy goal ***");
    assert.match(draft.body, /legacy goal \*\*\*/);
    assert.match(draft.body, /legacy done orbit_sid_4747=\*\*\* x-orbit-csrf: \*\*\*/);
  });
}

test("ORB-198-work 쓰레기 답 21번(목적 work) - 멈추지 않고 20번에서 서버 초안, 요약은 5·10·15, [지금 초안 만들기]는 언제든", async () => {
  const w = await workWorld({ reply: "이건 JSON 이 아니다 garbage-fragment-xyz" });
  let r = await start(w, "이슈");
  assert.equal(r.result, "fallback-ask");
  const id = r.session.id;
  let turns = 1;
  while (r.session.status === "open" && turns < 25) {
    r = await clarifyTurn(w.app, id, "가".repeat(2001), w.actor); // 칸 상한(2000자)을 넘는 답 - 서버가 칸에 넣지 않아 칸이 계속 빈다
    turns++;
    assert.ok(r.session.asked <= 20);
    assert.equal(r.session.busy, null);
  }
  assert.equal(r.result, "fallback-draft");
  assert.equal(r.session.asked, 20);
  assert.equal(turns, 21);
  assert.equal(r.session.chat.filter((c) => c.summary).length, 3);
  const row = one<{ data: string }>(w.app.db, "SELECT data FROM clarify_sessions WHERE id = ?", id)!;
  assert.equal(row.data.includes("garbage-fragment"), false);
  // [지금 초안 만들기] - 질문 0번에서도 초안(서버 대체 초안이라도)
  const w2 = await workWorld({ reply: ask("무엇을?") });
  const s2 = await start(w2);
  const d2 = await clarifyDraft(w2.app, s2.session.id, w2.actor);
  assert.equal(d2.session.status, "drafted");
  assert.match((d2.session.draft as WorkDraft).body, new RegExp(`## ${NEEDS_CHECK}`));
});

// ── ② 코드를 바꾸는 길 없음 ──

const noTools = (i: number) => {
  const s = seen[i]!;
  assert.equal(s.options.noTools, true, "도구를 끄지 않았다");
  const args = claudeArgs({ model: null, permission: s.permission, options: s.options }, null);
  assert.ok(args.includes("--tools=") && args.includes("--allowedTools="), args.join(" "));
  assert.equal(s.empty, true, "도구 0개 턴의 폴더가 비어 있지 않다");
};

for (const [label, opts, reason] of [
  ["읽기 전용 확인 기록 없음", {}, /읽기 전용 확인/],
  ["낡은 지문의 proved", { proved: "stale" as const }, /읽기 전용 확인/],
  ["쓰기 프로필(읽기 전용 아님)", { proved: true, permission: "workspace-write" as const }, /읽기 전용 확인/],
  ["저장소 둘", { proved: true, repos: 2 as const }, /저장소가 여럿/],
] as const) {
  test(`ORB-198-read ${label} → 도구 0개로 계속(멈추지 않음) + 이유`, async () => {
    const w = await workWorld({ ...opts, reply: ask("무엇을?") });
    const i = seen.length;
    const r = await start(w);
    assert.equal(r.result, "asked");
    noTools(i);
    assert.equal(r.session.repo?.read, false);
    assert.match(r.session.repo?.reason ?? "", reason);
  });
}

test("ORB-198-read proved + 저장소 하나 → 저장 프로필 그대로(Read·Grep·Glob), cwd 는 기본 브랜치 사본(.env·.git 없음), 원본 저장소는 바이트 동일, 사본은 턴 뒤 지움", async () => {
  const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { toolCalls: [{ name: "Read", input: { file_path: "{cwd}/README.md" } }, { name: "Grep", input: { pattern: "shop", path: "src" } }, { name: "Glob", input: { pattern: "**/*.ts" } }] } });
  const head = git(w.dir, ["rev-parse", "HEAD"]).trim();
  const bytes = treeBytes(w.dir);
  const i = seen.length;
  const r = await start(w);
  assert.equal(r.result, "asked", "읽기 3종 이벤트로 턴을 버렸다");
  const s = seen[i]!;
  assert.equal(s.permission, "read-only");
  assert.notEqual(s.options.noTools, true);
  const args = claudeArgs({ model: null, permission: s.permission, options: s.options }, null);
  assert.ok(args.includes("--allowedTools=Read,Grep,Glob"), args.join(" "));
  assert.notEqual(s.cwd, w.dir);
  assert.deepEqual(files[files.length - 1]!.sort(), ["README.md", "src/shop.ts"], "사본에 추적 안 된 파일·.git 이 있다");
  assert.equal(s.prompt.includes(w.dir), false, "지시문에 원본 저장소 경로가 있다");
  assert.equal(s.prompt.includes(ENV_SECRET), false);
  assert.equal(existsSync(s.cwd), false, "사본을 지우지 않았다");
  assert.equal(git(w.dir, ["rev-parse", "HEAD"]).trim(), head);
  assert.equal(treeBytes(w.dir), bytes, "원본 저장소(작업 폴더·.git)가 바뀌었다");
  assert.equal(r.session.repo?.read, true);
  assert.equal(r.session.repo?.reason, null);
});

test("ORB-198-read 읽기 3종 밖 도구(Write·Bash)·사본 밖 절대 경로 Read → 그 턴은 무효(rejected → 서버 대체 질문), 감사에는 code 만", async () => {
  for (const c of [{ name: "Write", input: { file_path: "README.md", content: "x" } }, { name: "Bash", input: { command: "ls" } }, { name: "Read", input: { file_path: join(tmp("orbit-clarify-outside-"), "private.txt") } }]) {
    const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { toolCalls: [c] } });
    if (c.name === "Read") assert.equal(readToolCall("Read", c.input, realpathSync(w.dir)), false, "시험 전제: 저장소 밖 절대 경로");
    const r = await start(w);
    assert.equal(r.result, "fallback-ask", c.name);
    const run = listRuns(w.app, { kind: "manual", limit: 5 })[0]!;
    assert.equal(run.outcome, "rejected", c.name);
    const audit = one<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'clarify.result' ORDER BY id DESC LIMIT 1")!;
    assert.match(audit.detail, /"code":"tool"/, c.name);
    assert.equal(/win\.ini|README\.md/.test(audit.detail), false, "감사에 도구 입력 원문이 남았다");
  }
});

test("ORB-198-read fake 가 사본에 쓰면(도구 이벤트 없이) 그 턴은 무효 + 감사 code copy-changed - 원본은 무사", async () => {
  const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { writeCopy: "NEW.md" } });
  const bytes = treeBytes(w.dir);
  const r = await start(w);
  assert.equal(r.result, "fallback-ask");
  const audit = one<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'clarify.result' ORDER BY id DESC LIMIT 1")!;
  assert.match(audit.detail, /"code":"copy-changed"/);
  assert.equal(treeBytes(w.dir), bytes);
  assert.equal(existsSync(join(w.dir, "NEW.md")), false);
});

// ── R1 F1: 표시용 글(200자에서 잘림)이 아니라 도구 입력 구조 원문으로 판정 ──

const LONG = "a".repeat(230);
const R1_CASES: [string, { toolCalls?: unknown[]; rawToolEvents?: string[] }][] = [
  ["① 리뷰 재현 - 사본 안 긴 경로 + ../ 로 200자 뒤에서 벗어남", { toolCalls: [{ name: "Read", input: { file_path: `{cwd}/${LONG}/../../../outside.txt` } }] }],
  ["② Glob pattern 이 ../../**", { toolCalls: [{ name: "Glob", input: { pattern: "../../**" } }] }],
  ["② Glob pattern 이 절대 경로", { toolCalls: [{ name: "Glob", input: { pattern: "C:/Users/**/*.env" } }] }],
  ["② Grep glob 이 .. 조각", { toolCalls: [{ name: "Grep", input: { pattern: "x", glob: "../**/*.ts" } }] }],
  ["③ Grep path 가 사본 밖", { toolCalls: [{ name: "Grep", input: { pattern: "TOKEN", path: "{cwd}/.." } }] }],
  ["③ Read 상대 경로가 사본 밖", { toolCalls: [{ name: "Read", input: { file_path: "../x" } }] }],
  ["③ Read 가 ~ 경로", { toolCalls: [{ name: "Read", input: { file_path: "~/.ssh/id_rsa" } }] }],
  ["③ Read 가 UNC 경로", { toolCalls: [{ name: "Read", input: { file_path: "\\\\server\\share\\x" } }] }],
  ["④ 구조 값 없는 도구 이벤트(표시 글만, 사본 안처럼 보여도)", { rawToolEvents: ["Read README.md"] }],
  ["④ 구조 값보다 표시 이벤트가 많음", { toolCalls: [{ name: "Read", input: { file_path: "README.md" } }], rawToolEvents: ["Read README.md"] }],
  ["⑤ 모르는 입력 칸", { toolCalls: [{ name: "Read", input: { file_path: "README.md", follow: true } }] }],
  ["⑤ 형이 다른 값", { toolCalls: [{ name: "Read", input: { file_path: ["README.md"] } }] }],
  ["⑤ 모르는 도구", { toolCalls: [{ name: "NotebookRead", input: { notebook_path: "README.md" } }] }],
];
for (const [label, options] of R1_CASES) {
  test(`ORB-198-R1 ${label} → 그 턴은 무효`, async () => {
    const w = await workWorld({ proved: true, reply: ask("무엇을?"), options });
    const r = await start(w);
    assert.equal(r.session.repo?.read, true, "전제: 코드 읽기를 준 턴");
    assert.equal(r.result, "fallback-ask", label);
    assert.equal(listRuns(w.app, { kind: "manual", limit: 5 })[0]!.outcome, "rejected");
  });
}

test("ORB-198-R1 ⑥ 정상 Read·Grep·Glob(상대·사본 안 절대 경로, 아는 칸만) → 통과", async () => {
  const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { toolCalls: [
    { name: "Read", input: { file_path: "README.md", offset: 1, limit: 20 } },
    { name: "Read", input: { file_path: "{cwd}/src/shop.ts" } },
    { name: "Grep", input: { pattern: "shop", path: "{cwd}/src", glob: "**/*.ts", output_mode: "content", "-n": true } },
    { name: "Grep", input: { pattern: "\\.\\./x" } },
    { name: "Glob", input: { pattern: "src/**/*.ts", path: "src" } },
  ] } });
  const r = await start(w);
  assert.equal(r.result, "asked");
});

test("ORB-198-R1 ⑦ 진짜 parseClaudeLine - 긴 경로 stream-json tool_use 한 줄이 엔진 판정까지 이어진다(벗어나면 무효, 사본 안이면 통과)", async () => {
  const line = (path: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu_1", name: "Read", input: { file_path: path } }] } });
  const bad = await workWorld({ proved: true, reply: ask("무엇을?"), options: { claudeLines: [line(`{cwd}/${LONG}/../../../outside.txt`)] } });
  assert.equal((await start(bad)).result, "fallback-ask", "잘린 표시 글 뒤에서 벗어난 경로가 통과했다");
  const ok = await workWorld({ proved: true, reply: ask("무엇을?"), options: { claudeLines: [line(`{cwd}/src/${"b".repeat(230)}/../shop.ts`)] } });
  assert.equal((await start(ok)).result, "asked", "사본 안 긴 경로가 무효가 됐다");
});

test("ORB-198-R1 readToolCall - 단위", () => {
  const d = realpathSync(tmpdir());
  assert.equal(readToolCall("Read", { file_path: join(d, "a.ts") }, d), true);
  assert.equal(readToolCall("Read", { file_path: join(d, "x", "..", "..", "y") }, d), false);
  assert.equal(readToolCall("Glob", { pattern: "**/*" }, d), true);
  assert.equal(readToolCall("Glob", { pattern: "/etc/**" }, d), false);
  assert.equal(readToolCall("Read", {}, d), false, "필수 칸 없음");
  assert.equal(readToolCall("Read", null, d), false);
  for (const n of ["Write", "Edit", "Bash", "Task", "WebFetch", "command_execution"]) assert.equal(readToolCall(n, { file_path: "a" }, d), false, n);
});

test("reject: ORB212 F4: 사본 안 Read만 허용하고 밖 절대 경로·밖을 가리키는 링크는 막는다", () => {
  const copy = realpathSync(tmp("orbit-clarify-copy-"));
  const outside = realpathSync(tmp("orbit-clarify-private-"));
  writeFileSync(join(copy, "inside.md"), "자료");
  writeFileSync(join(outside, "private.md"), "바깥");
  symlinkSync(outside, join(copy, "linked"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(readToolCall("Read", { file_path: join(copy, "inside.md") }, copy), true);
  for (const path of [join(outside, "private.md"), join(copy, "..", "outside.md"), join(copy, "linked", "private.md")]) {
    assert.equal(readToolCall("Read", { file_path: path }, copy), false, path);
  }
});

// ── R2: 허용 목록은 자기 속성만 - 상속 이름(constructor·toString·__proto__)을 인정하지 않고, 판정은 예외를 밖으로 내지 않는다 ──

const INHERITED = ["constructor", "__proto__", "toString"];
/** 자기 속성으로 상속 이름 칸을 가진 객체(객체 글자 {__proto__: …} 는 원형을 바꾸므로 JSON.parse 로 만든다). */
const own = (json: string): unknown => JSON.parse(json);

for (const name of INHERITED) {
  test(`ORB-198-R2 도구 이름 ${name} → 그 턴은 무효(rejected, crash 아님), 사용량·비용은 기록`, async () => {
    const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { toolCalls: [{ name, input: { file_path: "README.md" } }] } });
    const r = await start(w);
    assert.equal(r.session.repo?.read, true, "전제: 코드 읽기를 준 턴");
    assert.equal(r.result, "fallback-ask");
    const run = listRuns(w.app, { kind: "manual", limit: 5 })[0]!;
    assert.equal(run.outcome, "rejected", "판정 예외가 crash 로 샜다");
    assert.deepEqual(run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, "사용량이 기록되지 않았다");
    assert.equal(typeof run.costUsd, "number", "비용이 기록되지 않았다");
    assert.equal(r.session.busy, null, "점유가 풀리지 않았다");
    const audit = one<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'clarify.result' ORDER BY id DESC LIMIT 1")!;
    assert.match(audit.detail, /"code":"tool"/);
  });
}

for (const k of INHERITED) {
  test(`ORB-198-R2 Read 입력에 자기 속성 ${k} 칸 → 그 턴은 무효`, async () => {
    const input = own(`{"file_path":"README.md",${JSON.stringify(k)}:"x"}`);
    assert.equal(Object.hasOwn(input as object, k), true, "전제: 자기 속성");
    const w = await workWorld({ proved: true, reply: ask("무엇을?"), options: { toolCalls: [{ name: "Read", input }] } });
    const r = await start(w);
    assert.equal(r.result, "fallback-ask", k);
    assert.equal(listRuns(w.app, { kind: "manual", limit: 5 })[0]!.outcome, "rejected", k);
  });
}

test("ORB-198-R2 readToolCall - 상속 이름·상속 칸·이상한 입력에도 예외 없이 false", () => {
  const d = realpathSync(tmpdir());
  for (const n of [...INHERITED, "hasOwnProperty", "valueOf", "", 1, null, undefined, {}]) {
    assert.doesNotThrow(() => readToolCall(n, { file_path: "a.ts" }, d), String(n));
    assert.equal(readToolCall(n, { file_path: "a.ts" }, d), false, String(n));
  }
  for (const k of [...INHERITED, "hasOwnProperty"]) assert.equal(readToolCall("Read", own(`{"file_path":"a.ts",${JSON.stringify(k)}:1}`), d), false, k);
  // 필수 칸이 원형에만 있으면 없는 것으로 본다
  assert.equal(readToolCall("Read", Object.create({ file_path: "a.ts" }), d), false, "상속된 필수 칸");
  // 읽다가 던지는 입력(getter)도 밖으로 내지 않는다
  const boom = Object.defineProperty({}, "file_path", { enumerable: true, get() { throw new Error("boom"); } });
  assert.equal(readToolCall("Read", boom, d), false);
  assert.equal(readToolCall("Read", new Proxy({}, { ownKeys() { throw new Error("boom"); } }), d), false);
});

test("ORB-198-R2 fill·draft 에 __proto__·constructor 키 → 형식 오류(BAD_INPUT), 턴은 서버 대체", async () => {
  const p = purposeOf("work");
  const q = '"ask":{"text":"무엇을?","options":[{"label":"a","description":"a"},{"label":"b","description":"b"}],"recommended":0}';
  const bads = [
    `{"fill":{"__proto__":{"goal":"g"}},${q}}`,
    `{"fill":{"constructor":"g"},${q}}`,
    `{"fill":{"goal":"g","toString":"x"},${q}}`,
    `{"draft":{"title":"t","__proto__":{"kind":"task"}}}`,
    `{"draft":{"title":"t","constructor":"x"}}`,
    `{"__proto__":{"answer":"x"}}`,
    `{"constructor":"x","answer":"y"}`,
  ];
  for (const raw of bads) assert.throws(() => parseReply(raw, p, {}, "ask", {}), (e: unknown) => isCode("BAD_INPUT")(e), raw);
  const agent = purposeOf("agent");
  assert.throws(() => parseReply('{"fill":{"__proto__":{"name":"a"}},"draft":{"name":"a"}}', agent, {}, "draft", {}), (e: unknown) => isCode("BAD_INPUT")(e));
  assert.throws(() => parseReply('{"draft":{"name":"a","constructor":"x"}}', agent, {}, "draft", {}), (e: unknown) => isCode("BAD_INPUT")(e));
  // 실제 턴: 형식 오류 → 서버 대체 질문, 칸에 값이 들어가지 않는다
  const w = await workWorld({ proved: true, reply: bads[0]! });
  const r = await start(w);
  assert.equal(r.result, "fallback-ask");
  assert.equal(Object.hasOwn(r.session.slots, "goal"), false);
  assert.equal(Object.getPrototypeOf(r.session.slots) === Object.prototype || Object.getPrototypeOf(r.session.slots) === null, true, "칸 묶음의 원형이 바뀌었다");
});

test("ORB-198-R2 purposeOf - 상속 이름은 목적이 아니다", () => {
  for (const id of [...INHERITED, "hasOwnProperty", "valueOf"]) assert.throws(() => purposeOf(id), (e: unknown) => isCode("BAD_INPUT")(e), id);
  assert.equal(purposeOf("work").id, "work");
  assert.equal(purposeOf("agent").id, "agent");
});

test("ORB-198-secrets 모델 답(answer·초안 제목·본문)에 비밀이 섞이면 그 턴을 버린다 - DB·감사·run 에 원문 없음", async () => {
  const token = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
  for (const reply of [answer(`토큰은 ${token}`), workDraft({ title: `제목 ${token}` }, GOOD_FILL), workDraft({ title: "t", body: `메모 ${token}` }, GOOD_FILL)]) {
    const w = await workWorld({ reply });
    const r = await start(w);
    assert.equal(r.result, "fallback-ask", reply.slice(0, 40));
    const dump = [
      ...all<{ data: string }>(w.app.db, "SELECT data FROM clarify_sessions").map((x) => x.data),
      ...all<{ detail: string }>(w.app.db, "SELECT detail FROM audit").map((x) => x.detail),
      ...all<Record<string, unknown>>(w.app.db, "SELECT * FROM runs").map((x) => JSON.stringify(x)),
    ].join("\n");
    assert.equal(dump.includes(token), false, "모델 답의 비밀 원문이 남았다");
  }
});

test("ORB-198-boundary src/clarify 는 이슈를 만들거나 위임하지 않는다 - createWork·beginDelegate·delegate 모듈 import 없음(위임은 웹 API 층)", () => {
  const dir = fileURLToPath(new URL("../../src/clarify/", import.meta.url));
  const strip = (s: string) => s.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const src = strip(readFileSync(join(dir, f), "utf8"));
    assert.equal(/\bcreateWork\b|\bbeginDelegate\b|from "\.\.\/delegate\//.test(src), false, f);
    assert.equal(/from "\.\.\/org\/work\.ts"/.test(src), false, `${f} 가 이슈 모듈을 import 한다`);
  }
  const api = strip(readFileSync(fileURLToPath(new URL("../../src/web/api/clarify.ts", import.meta.url)), "utf8"));
  assert.match(api, /route\("POST", "\/api\/clarify\/:id\/commit"[\s\S]*createWork\([\s\S]*beginDelegate\(/);
});
