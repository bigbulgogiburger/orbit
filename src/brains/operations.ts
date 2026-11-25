import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { registerOpsBrain } from "../core/hooks.ts";
import { OrbitError } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getBrain, runBrain } from "./registry.ts";
import { mustHold, noToolChat, noToolChatRefusal } from "./types.ts";

function diagnosisBrain(app: App, agentId: string) {
  const p = getBrain(app, getAgent(app, agentId).brain);
  // ORB-234: 증명 대신 "바꿀 수 없게" - 읽기 전용·noTools·빈 임시 폴더로 돌리고, 도구 흔적이 오면 결과를 버린다(아래 usedTools).
  if (!noToolChat(p)) throw new OrbitError("HOLD", noToolChatRefusal("진단"));
  return p;
}

registerOpsBrain({ check: diagnosisBrain, run: async (app, r) => {
  const p = diagnosisBrain(app, r.agentId);
  const dir = await mkdtemp(join(tmpdir(), "orbit-ops-brain-"));
  try {
    let rawText: string | undefined;
    let usedTools = false;
    const result = await runBrain(app, {
      ...p,
      permission: "read-only",
      timeoutSec: Math.min(p.timeoutSec, 60),
      inactivitySec: Math.min(p.inactivitySec, 30),
      options: { ...p.options, allowBash: false, noTools: true,
        diagnosis: true, toolsets: [], allowedTools: [] },
    }, { runId: r.runId, cwd: dir, prompt: r.prompt,
      onEvent: event => { if (event.kind === "tool") usedTools = true; },
      onFinalText: text => { rawText = text; } });
    // Internal structured evidence only. The caller validates the schema and
    // masks string values; public logs/events still use the normal masked path.
    const text = rawText ?? result.finalText;
    const ok = !usedTools && !mustHold(result) && text.length <= 16_000;
    const notCalled = result.outcome === "unavailable" && result.usage === null;
    return { ok, text: ok ? text : "", notCalled, usage: result.usageComplete ? result.usage : null, costUsd: result.cost.usd, costStatus: result.cost.status };
  } finally { await rm(dir, { recursive: true, force: true }); }
} });
