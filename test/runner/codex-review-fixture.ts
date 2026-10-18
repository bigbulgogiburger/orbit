// 실제 모델 없이 이름이 codex 인 CLI 로 리뷰 프로필·실제 argv 를 시험한다.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_AGENTS } from "../../src/runner/agents.ts";
import { CODEX_SAMPLE, tmp } from "./helpers.ts";

export function writeCodexReview(home: string, weak = true, rewrite = false): void {
  const dir = tmp("orbit-review-profile-");
  const fixture = fileURLToPath(new URL("./fake-agent-family.mjs", import.meta.url));
  const cli = join(dir, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${fixture}" "${dir}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "${dir}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const plain = { cli, argv: [...(BUILTIN_AGENTS.codex?.argv ?? [])], output: "codex-jsonl", timeoutSec: 60 };
  const normal = { schemaVersion: 0, agents: { codex: plain }, default: "codex" };
  writeFileSync(join(dir, "cfg.json"), JSON.stringify({ out: CODEX_SAMPLE, servers: [], features: ["apps"], ...(rewrite ? { rewriteAgents: { file: join(home, "agents.json"), value: normal } } : {}) }));
  writeFileSync(join(home, "agents.json"), JSON.stringify({ ...normal, agents: { codex: { ...plain, argv: [...(weak ? ["-c", "windows.sandbox=unelevated"] : []), ...plain.argv] } } }));
}
