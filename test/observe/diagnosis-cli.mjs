// Local adapter stand-in: captures actual argv; never contacts a provider.
import { appendFileSync } from "node:fs";
const [kind, record, ...args] = process.argv.slice(2);
appendFileSync(record, JSON.stringify(args) + "\n");
if (args.includes("list")) {
  console.log(args.includes("mcp") ? "[]" : "apps stable false");
} else {
  for await (const _ of process.stdin) { /* consume prompt */ }
  const text = '{"reads":[],"summary":"done"}';
  const line = o => console.log(JSON.stringify(o));
  if (kind === "claude-code") {
    line({ type: "result", subtype: "success", result: text,
      usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0 });
  } else if (kind === "codex") {
    line({ type: "item.completed", item: { type: "agent_message", text } });
    line({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
  } else {
    line({ type: "result", exit_code: 0, text,
      tokens: { input: 1, output: 1 } });
  }
}
