// Local adapter stand-in: captures actual argv; never contacts a provider.
import { appendFileSync } from "node:fs";
const [kind, record, ...args] = process.argv.slice(2);
appendFileSync(record, JSON.stringify(args) + "\n");
if (args.includes("list")) {
  console.log(args.includes("mcp") ? "[]" : "apps stable false");
} else {
  for await (const _ of process.stdin) { /* consume prompt */ }
  const text = JSON.stringify({ reads: [], summary: kind.endsWith("-tool") ? "ORB117_PRIVATE_REPLY" : "done" });
  const line = o => console.log(JSON.stringify(o));
  if (kind.startsWith("claude-code")) {
    if (kind.endsWith("-tool")) line({ type: "assistant", message: { content: [
      { type: "tool_use", id: "test-tool", name: "ORB117_PRIVATE_EVENT", input: { command: "ORB117_PRIVATE_COMMAND" } },
    ] } });
    line({ type: "result", subtype: "success", result: text,
      usage: { input_tokens: 12, output_tokens: 3 }, total_cost_usd: 0.125 });
  } else if (kind.startsWith("codex")) {
    if (kind.endsWith("-tool")) line({ type: "item.completed", item: {
      type: "command_execution", command: "ORB117_PRIVATE_COMMAND", aggregated_output: "ORB117_PRIVATE_EVENT", status: "completed", exit_code: 0,
    } });
    line({ type: "item.completed", item: { type: "agent_message", text } });
    line({ type: "turn.completed", usage: { input_tokens: 12, output_tokens: 3 } });
  } else {
    line({ type: "result", exit_code: 0, text,
      tokens: { input: 1, output: 1 } });
  }
}
