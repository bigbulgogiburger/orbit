// 가짜 gh(GitHub CLI) — 트래커 시험이 PATH 앞에 둔다. 첫 인자는 상태 폴더(감싸개 gh.cmd·gh 가 넣는다), 나머지가 gh 인자.
// 상태 폴더의 state.json: { repos: { "owner/name": [ {number,title,body,labels:[{name}],updatedAt,url,state:"OPEN"|"CLOSED"} ] }, fail?: {code, stderr}, delays?: { "owner/name": 밀리초 } }
// 부를 때마다 calls.jsonl 에 {args, envKeys} 를 한 줄씩 남기고, 댓글은 comments.jsonl 에 {number, repo, body} 로 남긴다.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...args] = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ args, envKeys: Object.keys(process.env) })}\n`);
const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const pick = (issue, fields) => Object.fromEntries(fields.split(",").map((f) => [f, issue[f]]));

if (state.fail) {
  process.stderr.write(`${state.fail.stderr}\n`);
  process.exit(state.fail.code);
}
if (args[0] === "--version") {
  process.stdout.write("gh version 2.99.0 (fake)\n");
  process.exit(0);
}
const repo = flag("--repo");
const issues = state.repos?.[repo] ?? [];
// 느린 저장소 — 겹치는 틱을 재현할 때(state.delays["owner/name"] = 밀리초)
if (state.delays?.[repo]) await new Promise((ok) => setTimeout(ok, state.delays[repo]));
if (args[0] === "issue" && args[1] === "list") {
  const limit = Number(flag("--limit") ?? 30);
  const open = issues.filter((i) => i.state !== "CLOSED").slice(0, limit);
  process.stdout.write(JSON.stringify(open.map((i) => pick(i, flag("--json")))));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "view") {
  const n = Number(args[2]);
  const hit = issues.find((i) => i.number === n);
  if (hit === undefined) {
    process.stderr.write("GraphQL: Could not resolve to an issue or pull request with the number of 0.\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(pick(hit, flag("--json"))));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "comment") {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const body = Buffer.concat(chunks).toString("utf8");
  appendFileSync(join(dir, "comments.jsonl"), `${JSON.stringify({ number: Number(args[2]), repo, bodyFile: flag("--body-file"), body })}\n`);
  process.stdout.write(`https://github.com/${repo}/issues/${args[2]}#issuecomment-1\n`);
  process.exit(0);
}
process.stderr.write(`fake gh: 모르는 명령 ${args.join(" ")}\n`);
process.exit(2);
