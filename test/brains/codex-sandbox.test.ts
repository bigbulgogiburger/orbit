// ORB-88: Codex 0.162.1 의 직접 실행 JSONL 모양. 실제 모델은 부르지 않는다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { codexAdapter, parseCodexLine } from "../../src/brains/codex.ts";
import type { BrainEvent } from "../../src/brains/types.ts";
import { cleanupDirs, fakeCli, profile, readSeen, tmpDir } from "./helpers.ts";

after(cleanupDirs);

const OUTPUT = "Failed to create unified exec process: helper_unknown_error: setup refresh had errors";
const command = (overrides = {}) => ({ type: "command_execution", status: "failed", exit_code: -1, aggregated_output: OUTPUT, ...overrides });

function parse(item: object, type = "item.completed") {
  const acc: Parameters<typeof parseCodexLine>[1] = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 };
  const events: BrainEvent[] = [];
  parseCodexLine(JSON.stringify({ type, item }), acc, (e) => events.push(e));
  return events;
}

test("codex setup refresh: 정확한 명령 시작 실패를 오류 이벤트로 남긴다", () => {
  const events = parse(command());
  assert.equal(events.filter((e) => e.kind === "error").length, 1);
  assert.match(events.find((e) => e.kind === "error")?.text ?? "", /setup refresh/);
});

test("reject: codex setup refresh — 꾸민 출력·다른 종료 코드·본문·진행 중 항목은 세지 않는다", () => {
  const items = [
    command({ aggregated_output: `prefix ${OUTPUT}` }),
    command({ aggregated_output: `prefix\n${OUTPUT}` }),
    command({ aggregated_output: `${OUTPUT}\nsuffix` }),
    command({ aggregated_output: `${OUTPUT}\n` }),
    command({ aggregated_output: `${OUTPUT}\r` }),
    command({ aggregated_output: `${OUTPUT}\r\nsuffix` }),
    command({ aggregated_output: "Failed to create unified exec process: helper_unknown_error: " }),
    command({ aggregated_output: OUTPUT.replace("helper_unknown_error", "other_error") }),
    command({ exit_code: 0 }), command({ exit_code: 1 }), command({ exit_code: "-1" }), command({ exit_code: null }),
    command({ status: "completed" }), command({ status: "in_progress" }),
    command({ type: "agent_message", text: OUTPUT }),
    { type: "agent_message", text: JSON.stringify(command()) },
    { type: "error", message: OUTPUT },
  ];
  for (const item of items) assert.equal(parse(item).some((e) => e.kind === "error"), false, JSON.stringify(item));
  assert.equal(parse(command(), "item.started").some((e) => e.kind === "error"), false);
});

test("codex setup refresh: turn.completed·exit 0 이어도 failed, 사용량·진단을 보존하고 샌드박스 설정은 덮어쓰지 않는다", async () => {
  const cwd = tmpDir();
  writeFileSync(join(cwd, "codex-sandbox-items.json"), JSON.stringify([command(), command()]));
  const events: BrainEvent[] = [];
  const r = await codexAdapter.run(profile({ kind: "codex", cli: fakeCli(cwd, "codex"), permission: "workspace-write", model: "gpt-6.1-sol" }), { cwd, prompt: "MODE=sandbox-helper", onEvent: (e) => events.push(e) }, process.env);
  assert.equal(r.outcome, "failed", "명령을 못 띄웠는데 완료로 봤다");
  assert.equal(r.exitCode, 0);
  // ORB-89: 전역 설정 안내 대신 Orbit 의 전용 선택 칸과 약한 격리를 함께 안내한다.
  for (const text of ["Windows 샌드박스 준비", "setup refresh", "Orbit 밖", "codex 를 직접", "Orbit 두뇌 설정", "Windows 샌드박스를 unelevated", "격리 약함", "Codex 앱", "런타임"])
    assert.ok(r.error?.includes(text), `${text}: ${r.error}`);
  assert.equal(r.error?.includes("리뷰 에이전트 설정"), false);
  assert.equal(r.error?.includes("agents.json"), false);
  assert.equal(events.filter((e) => e.kind === "error").length, 1, "같은 실패를 중복 알리지 않는다");
  assert.notEqual(r.usage, null);
  assert.equal(r.usageComplete, true);
  assert.match(r.log, /turn.completed/);
  assert.equal(readSeen(cwd).argv.some((a) => /windows\.sandbox|dangerously|bypass|yolo/.test(a)), false);
});

test("reject: codex 샌드박스 오류 이유는 이벤트·반환 오류·로그에서 비밀을 가린 뒤 길이를 제한한다", async () => {
  const secret = "sk-orb88-fake-secret-0123456789";
  const cwd = tmpDir();
  const events: BrainEvent[] = [];
  writeFileSync(join(cwd, "codex-sandbox-items.json"), JSON.stringify([command({ aggregated_output: `${OUTPUT}: ${secret} ${"x".repeat(1000)}` })]));
  const r = await codexAdapter.run(profile({ kind: "codex", cli: fakeCli(cwd, "codex") }), { cwd, prompt: "MODE=sandbox-helper", onEvent: (e) => events.push(e) }, { ...process.env, OPENAI_API_KEY: secret });
  assert.equal(r.outcome, "failed");
  assert.equal(JSON.stringify({ events, r }).includes(secret), false, "오류 이유의 키가 밖으로 나왔다");
  assert.ok((r.error?.length ?? 0) <= 500);
  assert.ok(events.filter((e) => e.kind === "error").every((e) => e.text.length <= 500));
});
