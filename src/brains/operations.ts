import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerOpsBrain } from "../core/hooks.ts";
import { OrbitError } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getBrain, runBrain } from "./registry.ts";
import { mustHold } from "./types.ts";

registerOpsBrain(async (app, r) => {
  const p = getBrain(app, getAgent(app, r.agentId).brain);
  // Hermes omits --toolsets for [], which restores profile defaults.
  // Orbit's tools are not isolated by a sandbox. Neither is proven safe here.
  if (!["claude-code", "codex", "fake"].includes(p.kind)) {
    throw new OrbitError("HOLD", "이 두뇌는 진단 도구 차단을 증명할 수 없어 실행하지 않아요");
  }
  const dir = await mkdtemp(join(tmpdir(), "orbit-ops-brain-"));
  try {
    let rawText: string | undefined;
    const result = await runBrain(app, {
      ...p,
      permission: "read-only",
      timeoutSec: Math.min(p.timeoutSec, 60),
      inactivitySec: Math.min(p.inactivitySec, 30),
      options: { ...p.options, allowBash: false, noTools: true,
        diagnosis: true, toolsets: [], allowedTools: [] },
    }, { runId: r.runId, cwd: dir, prompt: r.prompt,
      onFinalText: text => { rawText = text; } });
    // Internal structured evidence only. The caller validates the schema and
    // masks string values; public logs/events still use the normal masked path.
    const text = rawText ?? result.finalText;
    const ok = !mustHold(result) && text.length <= 16_000;
    return { ok, text: ok ? text : "", usage: result.usageComplete ? result.usage : null, costUsd: result.cost.usd, costStatus: result.cost.status };
  } finally { await rm(dir, { recursive: true, force: true }); }
});
