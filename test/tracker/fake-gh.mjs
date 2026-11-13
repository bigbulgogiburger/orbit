// 가짜 gh(GitHub CLI) — 트래커 시험이 PATH 앞에 둔다. 첫 인자는 상태 폴더(감싸개 gh.cmd·gh 가 넣는다), 나머지가 gh 인자.
// 상태 폴더의 state.json: { repos: { "owner/name": [ {number,title,body,labels:[{name}],updatedAt,url,state:"OPEN"|"CLOSED"} ] }, fail?: {code, stderr}, delays?: { "owner/name": 밀리초 },
//   api?: { "repos/o/n/pulls/7": 본문 | {fail:{code, stderr}} } — 'gh api --method GET <경로> [-F k=v]…' 의 답(ORB-5). 없는 경로는 404 처럼 실패한다.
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
if (args[0] === "api") {
  // 읽기만 허락한다 — --method GET 이 아니면 시험이 실패하게 크게 알린다.
  if (flag("--method") !== "GET") {
    process.stderr.write(`fake gh: api 는 --method GET 만 ${args.join(" ")}\n`);
    process.exit(3);
  }
  const path = args.find((a) => a.startsWith("repos/"));
  const hit = path === undefined ? undefined : state.api?.[path];
  if (hit === undefined) {
    process.stderr.write("gh: Not Found (HTTP 404)\n");
    process.exit(1);
  }
  if (hit !== null && typeof hit === "object" && "fail" in hit) {
    process.stderr.write(`${hit.fail.stderr}\n`);
    process.exit(hit.fail.code);
  }
  await new Promise((done) => process.stdout.write(typeof hit === "string" ? hit : JSON.stringify(hit), done));
  process.exit(0);
}
const repo = flag("--repo");
const issues = state.repos?.[repo] ?? [];
// 느린 저장소 — 겹치는 틱을 재현할 때(state.delays["owner/name"] = 밀리초)
if (state.delays?.[repo]) await new Promise((ok) => setTimeout(ok, state.delays[repo]));
if (args[0] === "issue" && args[1] === "list") {
  const limit = Number(flag("--limit") ?? 30);
  const open = issues.filter((i) => i.state !== "CLOSED").slice(0, limit);
  await new Promise((done) => process.stdout.write(JSON.stringify(open.map((i) => pick(i, flag("--json")))), done));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "view") {
  const n = Number(args[2]);
  const hit = issues.find((i) => i.number === n);
  if (hit === undefined) {
    process.stderr.write("GraphQL: Could not resolve to an issue or pull request with the number of 0.\n");
    process.exit(1);
  }
  await new Promise((done) => process.stdout.write(JSON.stringify(pick(hit, flag("--json"))), done));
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
