#!/usr/bin/env node
// 회차 준비 - node bin/prepare-run.mjs <회차 이름> <세션> <여정> <홈>
// 고정된 여정 대본(frozen/journeys/<여정>.md)의 빈칸({HOME}·{REPO} 등)만 채워 <회차 폴더>/<세션>/journey.md 로 놓는다.
// 대본 글 자체는 건드리지 않는다. 고정본의 sha256 을 같이 적는다.
import { ROOT, brokerLogin, ports, BIN, BENCH_DIR, safeName, workFile } from "./lib.mjs";
import { sha256 } from "./freeze.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [run, session, journey, home] = process.argv.slice(2);
if (![run, session, home].every(safeName) || !/^J[1-7]$/.test(journey)) { console.error("사용법: prepare-run.mjs <회차 이름> <세션> <여정> <홈>"); process.exit(2); }
const src = `${BENCH_DIR}/frozen/journeys/${journey}.md`;
const raw = readFileSync(src, "utf8");
const meta = existsSync(`${ROOT}/homes-meta/${home}.json`) ? JSON.parse(readFileSync(`${ROOT}/homes-meta/${home}.json`, "utf8")) : {};
const vars = { HOME: home, LOGIN_URL: brokerLogin(home), SSH_PORT: ports.ssh, SSH_KEY: `${ROOT}/sshd/client_ed25519`, BENCH_BIN: BIN, LOG_TARGET: `file:${"/var/log/"}${home}/app.log`, REPO: `${ROOT}/repos/${home}/shop-api`, ...Object.fromEntries(Object.entries(meta.vars ?? {})) };
const body = raw.replace(/\{([A-Z_]+)\}/g, (m, k) => (k in vars ? vars[k] : m));
const left = body.match(/\{[A-Z_]+\}/g);
if (left) { console.error("채우지 못한 빈칸: " + [...new Set(left)].join(", ")); process.exit(1); }
const dir = workFile(`${ROOT}/runs/${run}/${session}`);
mkdirSync(dir + "/shots", { recursive: true });
writeFileSync(workFile(dir + "/journey.md"), body);
writeFileSync(workFile(dir + "/run-info.json"), JSON.stringify({ run, session, journey, home, journeySha256: sha256(src), briefSha256: sha256(`${BENCH_DIR}/frozen/lane-brief.md`), preparedAt: new Date().toISOString() }, null, 1));
console.log(JSON.stringify({ runDir: `${ROOT}/runs/${run}`, session, journeyFile: dir + "/journey.md" }));
