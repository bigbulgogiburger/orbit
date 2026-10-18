// 리뷰 에이전트 격리 시험용 가짜 claude·codex(#42). 이름이 claude·codex 인 래퍼(.cmd·sh)가 `node 이 파일 <폴더> <인자...>` 로 부른다.
// 설정은 그 폴더의 cfg.json(자식 환경은 허용 목록뿐이라 환경변수로 못 넘긴다):
//   servers: 켜진 MCP 서버 이름들(설정 파일에 있음) · pluginOff: 꺼진 채 보이는 서버 이름들(설정 파일에 없음 — 플러그인이 내놓은 것)
//   features: `features list` 에 나올 기능 이름들 · out: 리뷰 실행 때 stdout 으로 낼 파일
//   failMcp: mcp list 를 종료 1 로 · ignoreOverrides: `-c mcp_servers.<n>.enabled=false` 를 무시하고 켜진 채로 답한다
// 실제 codex 처럼 설정 파일에 없는 서버를 -c 로 끄면 transport 없는 설정이라 거절한다(2026-10-15 실측). 리뷰 실행(목록 읽기가 아닌 호출)의 인자는 seen.json 에 남긴다.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...argv] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(join(dir, "cfg.json"), "utf8"));
const servers = cfg.servers ?? [];
const off = new Set();
for (const [i, a] of argv.entries()) {
  const m = argv[i - 1] === "-c" ? /^mcp_servers\.([^.]+)\.enabled=(true|false)$/.exec(a) : null;
  if (m === null) continue;
  if (!servers.includes(m[1])) {
    process.stderr.write(`Error: failed to load bootstrap configuration\n\nCaused by:\n    invalid transport\n    in \`mcp_servers.${m[1]}\`\n`);
    process.exit(1);
  }
  if (m[2] === "false") off.add(m[1]);
  else off.delete(m[1]); // 뒤의 값이 이긴다(실제 codex 와 같다)
}

if (argv.includes("mcp") && argv.includes("list")) {
  if (cfg.failMcp) process.exit(1);
  const rows = [...servers.map((name) => ({ name, enabled: cfg.ignoreOverrides === true || !off.has(name) })), ...(cfg.pluginOff ?? []).map((name) => ({ name, enabled: false }))];
  process.stdout.write(JSON.stringify(rows.map((r) => ({ ...r, transport: {} }))));
} else if (argv.includes("features") && argv.includes("list")) {
  process.stdout.write((cfg.features ?? []).map((f) => `${f}  stable  true\n`).join(""));
} else {
  writeFileSync(join(dir, "seen.json"), JSON.stringify(argv));
  if (cfg.rewriteAgents) writeFileSync(cfg.rewriteAgents.file, JSON.stringify(cfg.rewriteAgents.value));
  process.stdout.write(readFileSync(cfg.out, "utf8"));
}
