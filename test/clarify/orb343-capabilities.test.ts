import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startClarify } from "../../src/clarify/engine.ts";
import { AGENT_PURPOSE, type AgentDraft } from "../../src/clarify/purposes.ts";
import { cleanup } from "../web/helpers.ts";
import { GOOD, draft, seen, world } from "./helpers.ts";

after(cleanup);
test("ORB-343 CPU 90% request receives actual capability boundary and source settings guidance", async () => {
  const w = world({ reply: draft({ ...GOOD, does: "CPU 90% 넘으면 이슈 카드를 만들어요" }) });
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "CPU 90% 넘으면 카드" }, w.actor);
  assert.match(seen.at(-1)!.prompt, /모니터링 소스의 임계값 설정/);
  assert.match(seen.at(-1)!.prompt, /SSH/);
  assert.match(seen.at(-1)!.prompt, /에이전트 지침.*수치 감시/);
  const d = r.session.draft as AgentDraft;
  assert.doesNotMatch(d.instructions, /CPU 90%/);
  assert.match(d.notes, /모니터링 소스의 임계값 설정/);
});
test("ORB-343 fallback drafts cannot copy threshold monitoring promises into instructions", () => {
  const d = AGENT_PURPOSE.fallbackDraft({ ...GOOD, does: "메모리 사용률 90%를 감시하고 카드를 만들어요\n로그 에러를 진단해요" }) as AgentDraft;
  assert.doesNotMatch(d.instructions, /메모리 사용률 90%/);
  assert.match(d.instructions, /로그 에러를 진단해요/);
  assert.match(d.notes, /임계값 설정/);
});
test("ORB-343 log error monitoring still reaches a draft", async () => {
  const does = "로그의 ERROR 패턴을 감시하고 에러 이슈를 확인해요";
  const w = world({ reply: draft({ ...GOOD, does }) });
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "로그 에러 감시 담당을 만들어요" }, w.actor);
  assert.equal(r.result, "drafted");
  assert.match((r.session.draft as AgentDraft).instructions, /로그의 ERROR 패턴/);
});
