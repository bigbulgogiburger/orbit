#!/usr/bin/env node
// 모의 SSH 서버(mock-sshd.mjs)의 가짜 로그에 줄을 덧붙인다 — 지금 시각(ISO, UTC)을 앞에 붙여 한 줄.
//
// 쓰는 법
//   node bin/log-append.mjs app "OrderService failed to charge card: gateway timeout orderId=1042" --level ERROR
//       → sshd/root/var/log/shop-api/app.log 에  2026-11-19T01:23:45.123Z ERROR OrderService failed …
//   node bin/log-append.mjs journal:shop-api "payment worker crashed" --level ERROR
//       → sshd/root/journal/shop-api.log (journalctl -u shop-api 로 읽힌다 · MESSAGE = "ERROR payment worker crashed")
//   node bin/log-append.mjs docker:shop-api "…" [--level …]   → root/docker/shop-api.log (docker logs)
//   node bin/log-append.mjs file:<absolute-log-path> "…"        → root/var/log/other.log (다른 tail 경로)
//   --level 생략 = INFO. --count N 이면 같은 줄을 N번(1ms 씩 다른 시각) 넣는다.
//   node bin/log-append.mjs --reset
//       → 가짜 로그(app.log · journal/* · docker/*)를 비우고 app.log·journal:shop-api 에 INFO 시작 줄 하나만 남긴다(회차 시작 전 깨끗한 바닥).
//         tail 은 since 거르기가 없어 지난 회차의 ERROR 줄이 남아 있으면 첫 읽기에 다시 잡힌다 — 회차마다 먼저 돌린다.
//
// Orbit 은 ERROR·FATAL·panic·Traceback·…Exception 낱말이 든 줄을 에러로 본다. 시각·숫자는 지문에서 지워지므로
// 같은 메시지를 여러 번 넣으면 이슈 하나에 횟수만 늘어난다(숫자만 다른 orderId 도 같은 이슈).
import { ROOT as WORK, workFile } from "./lib.mjs";
import { maskText } from "./redact.mjs";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

const ROOT = resolve(WORK, "sshd", "root");
const args = process.argv.slice(2);
if (args[0] === "--reset") {
  for (const d of ["journal", "docker"]) rmSync(workFile(`${ROOT}/${d}`), { recursive: true, force: true });
  const line = `${new Date().toISOString()} INFO shop-api started on :8080\n`;
  for (const relative of ["var/log/shop-api/app.log", "journal/shop-api.log"]) {
    const file = workFile(`${ROOT}/${relative}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, line);
  }
  process.stdout.write(`RESET ${ROOT.replace(/\\/g, "/")} — app.log · journal/shop-api.log 에 INFO 한 줄\n`);
  process.exit(0);
}
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const level = String(opt("--level", "INFO")).toUpperCase();
const count = Number(opt("--count", "1"));
const [where, message] = args;
if (!where || message === undefined || !/^[A-Z]{1,10}$/.test(level) || !Number.isInteger(count) || count < 1 || count > 1000) {
  console.error('사용법: log-append.mjs <app|journal:서비스|docker:컨테이너|file:절대 경로> "<메시지>" [--level ERROR] [--count N]');
  process.exit(2);
}
let file;
if (where === "app") file = `${ROOT}/var/log/shop-api/app.log`;
else if (/^journal:[A-Za-z0-9][A-Za-z0-9_.@:-]{0,99}$/.test(where)) file = `${ROOT}/journal/${where.slice(8).replace(/\.service$/, "")}.log`;
else if (/^docker:[A-Za-z0-9][A-Za-z0-9_.@:-]{0,99}$/.test(where)) file = `${ROOT}/docker/${where.slice(7)}.log`;
else if (/^file[:]\/[A-Za-z0-9_./-]{1,300}$/.test(where) && !where.split("/").includes("..")) file = `${ROOT}${where.slice(5)}`;
else { console.error("모르는 로그 대상"); process.exit(2); }
const full = resolve(file);
if (!full.startsWith(ROOT + sep)) { console.error("뿌리 밖 경로"); process.exit(2); }
mkdirSync(dirname(full), { recursive: true });
const oneLine = maskText(message).replace(/[\r\n]+/g, " ");
const base = Date.now();
let text = "";
for (let i = 0; i < count; i++) text += `${new Date(base + i).toISOString()} ${level} ${oneLine}\n`;
appendFileSync(workFile(full), text);
process.stdout.write(`APPENDED ${count} → ${full.replace(/\\/g, "/")}\n${text}`);
