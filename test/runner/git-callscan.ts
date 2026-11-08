// Git 도우미 호출의 인자를 읽는 구조 시험 도우미. 소스를 수정하거나 실행하지 않는다.
import { readFileSync } from "node:fs";
export type GitCall = { file: string; line: number; callee: string; args: string[]; async: boolean; awaited: boolean };
export function scanGitCalls(file: string): GitCall[] {
  const source = readFileSync(file, "utf8"), aliases = new Map<string, boolean>(), calls: GitCall[] = [];
  for (const imp of source.matchAll(/^import\s*\{([^;]*?)\}\s*from\s*["'][^"']*git\.ts["']/gm)) {
    for (const part of imp[1]!.split(",")) {
      const m = /^\s*(gitAsync|tryGitAsync|git|tryGit)(?:\s+as\s+(\w+))?\s*$/.exec(part);
      if (m) aliases.set(m[2] ?? m[1]!, m[1]!.endsWith("Async"));
    }
  }
  for (const [callee, async] of aliases) for (const m of source.matchAll(new RegExp("\\b" + callee + "\\s*\\(", "g"))) {
    const at = m.index!, lineStart = source.lastIndexOf("\n", at) + 1, lineEnd = source.indexOf("\n", at);
    if (/^\s*(?:\/\/|\*)/.test(source.slice(lineStart, at))) continue;
    const args: string[] = []; let depth = 0, quote = "", item = "";
    for (let i = at + m[0].length; i < source.length; i++) {
      const c = source[i]!;
      if (quote !== "") { item += c; if (c === "\\") item += source[++i] ?? ""; else if (c === quote) quote = ""; continue; }
      if ("\"'`".includes(c)) { quote = c; item += c; continue; }
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) { if (depth === 0) { args.push(item.trim()); break; } depth--; }
      if (c === "," && depth === 0) { args.push(item.trim()); item = ""; } else item += c;
    }
    calls.push({ file, line: source.slice(0, at).split("\n").length, callee, args, async, awaited: /\bawait\b/.test(source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd)) });
  }
  return calls;
}
export function gitCommand(call: GitCall): string | null { return /^\[\s*["']([^"']+)["']/.exec(call.args[1] ?? "")?.[1] ?? null; }
export function isGitWrite(call: GitCall): boolean {
  const command = gitCommand(call), args = call.args[1] ?? "";
  if (command === "worktree") return !/^\[\s*["']worktree["']\s*,\s*["']list["']/.test(args);
  return command !== null && ["merge", "add", "commit", "update-ref", "apply", "checkout", "branch", "reset", "clean"].includes(command);
}
export const WRITE_FILES = ["src/runner/check.ts", "src/delegate/delegate.ts", "src/merge/merge.ts", "src/merge/gate.ts", "src/heartbeat/routines.ts", "src/exec/ssh.ts"];
