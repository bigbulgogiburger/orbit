import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { registerOpsBrain } from "../core/hooks.ts";
import { OrbitError } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getBrain, runBrain } from "./registry.ts";
import { mustHold } from "./types.ts";

function diagnosisBrain(app: App, agentId: string) {
  const p = getBrain(app, getAgent(app, agentId).brain);
  // Codex read-only/approval settings still allow commands; Hermes restores
  // default tools for [], and Orbit does not isolate its tools.
  if (!["claude-code", "fake"].includes(p.kind)) {
    throw new OrbitError("HOLD", `${p.kind} 두뇌는 진단 도구를 끌 수 없어 진단에 쓸 수 없어요 — claude-code 두뇌를 고르세요`);
  }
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
