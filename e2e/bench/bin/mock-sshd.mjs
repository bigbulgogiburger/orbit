#!/usr/bin/env node
// 측정용 모의 SSH 서버 — Orbit 모니터링(SSH 소스)의 "서버" 대역. 진짜 셸은 없다: 정해진 읽기 명령만 흉내 낸다.
//
// 쓰는 법
//   node bin/mock-sshd.mjs up [--port N]   뒤에서 띄운다(PID: runtime/mock-sshd.pid, 기록: logs/mock-sshd.log)
//   node bin/mock-sshd.mjs down               내린다(PID 파일의 프로세스만 끈다)
//   node bin/mock-sshd.mjs status             떠 있는지·포트·지문
//   node bin/mock-sshd.mjs fingerprint        서버 지문(SHA256:…) 한 줄 — Orbit 지문 확인 칸과 대조용
//   node bin/mock-sshd.mjs run [--port N]  앞에서 돈다(디버깅용, Ctrl+C 로 끝)
//
// 접속 정보(Orbit 소스 추가 양식에 넣는 값)
//   서버 주소 127.0.0.1 · 포트 <ports.ssh> · 사용자 bench · 인증 = 키 파일 sshd\client_ed25519 (암호 없음)
//   로그: 파일(tail) /var/log/shop-api/app.log  또는  journalctl 서비스 shop-api (root/journal/shop-api.log)
//   손으로 시험: ssh -F none -p <ports.ssh> -i sshd/client_ed25519 -o UserKnownHostsFile=NUL bench@127.0.0.1 uptime
//
// 열쇠(측정 전용 시험 열쇠 — 새로 만들지 않는다)
//   호스트 열쇠 sshd/host_ed25519 · 받아 주는 클라이언트 공개 열쇠 sshd/client_ed25519.pub
//   비밀번호·키보드 입력 인증은 받지 않는다. 사용자 이름은 bench 만.
//
// 흉내 내는 명령(Orbit src/observe/commands.ts readWords 가 보내는 꼴 — 낱말마다 작은따옴표. 'sudo' '-n' 앞머리도 받는다)
//   tail -n N -- /절대/경로            → sshd/root/<경로> 의 마지막 N줄 (없으면 tail 오류, 종료 1)
//   journalctl --no-pager --output=json --all --utc -u <서비스> --since "<YYYY-MM-DD HH:MM:SS[.mmm]> UTC"
//                                      → root/journal/<서비스>.log 의 "ISO시각 메시지" 줄을 journald JSON 줄로(__REALTIME_TIMESTAMP 마이크로초·MESSAGE 등), --since 이후만
//   docker logs --timestamps --since <ISO> <컨테이너> → root/docker/<컨테이너>.log 의 "ISO시각 메시지" 줄, since 이후만
//   df -h · df -P · free -m · uptime · ps -eo pid,ppid,comm,pcpu,pmem · systemctl --no-pager status -- <서비스> · docker ps --no-trunc
//   cat /proc/stat · cat /proc/meminfo  → 그럴듯한 고정 출력. CPU·메모리·디스크 % 는 root/metrics.json {"cpu":15,"memory":42,"disk":57} 로 바꿀 수 있다
//   그 밖의 모든 명령 → 실행하지 않고 "command not found" + 종료 127. 셸·pty·sftp·포트 넘기기·에이전트 넘기기는 모두 거절.
//
// 로그 줄 덧붙이기: node bin/log-append.mjs app "메시지" --level ERROR
import { ROOT as BENCH_ROOT, config, ports } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { loadWorkSsh } from "./optional-ssh.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join, resolve, sep } from "node:path";
const BENCH = BENCH_ROOT;
const SSHD = `${BENCH}/sshd`;
const ROOT = resolve(`${SSHD}/root`);
const PID_FILE = `${BENCH}/runtime/mock-sshd.pid`;
const LOG = `${BENCH}/logs/mock-sshd.log`;
const USER = "bench";
const HOST = "127.0.0.1";

const [cmd = "status", ...rest] = process.argv.slice(2);
const portArg = rest.indexOf("--port");
// PID 파일은 "<pid> <port>" — --port 를 안 주면 down·status 는 PID 파일의 포트를 쓴다.
const savedPort = (() => { try { return Number(readFileSync(PID_FILE, "utf8").trim().split(/\s+/)[1]) || null; } catch { return null; } })();
const PORT = portArg >= 0 ? Number(rest[portArg + 1]) : (cmd !== "up" && cmd !== "run" && savedPort) || ports.ssh;
if (PORT !== ports.ssh) { console.error("모의 SSH 포트는 bench.config.json의 ports.ssh와 같아야 합니다."); process.exit(2); }

const log = (o) => { try { mkdirSync(`${BENCH}/logs`, { recursive: true }); appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n"); } catch { /* 기록 실패는 무시 */ } };
const hostPub = () => readFileSync(`${SSHD}/host_ed25519.pub`, "utf8").trim().split(/\s+/);
const fingerprint = () => `SHA256:${createHash("sha256").update(Buffer.from(hostPub()[1], "base64")).digest("base64").replace(/=+$/, "")}`;
const readPid = () => { try { return Number(readFileSync(PID_FILE, "utf8").trim().split(/\s+/)[0]) || null; } catch { return null; } };
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
/** PID 파일이 낡아 다른 프로그램이 그 번호를 받았을 수 있다 — 그 PID 가 127.0.0.1:<포트> 를 듣고 있을 때만 우리 서버로 본다. */
function ownsPort(pid, port) {
  if (!alive(pid)) return false;
  const r = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8", windowsHide: true });
  return String(r.stdout ?? "").split(/\r?\n/).some((l) => { const c = l.trim().split(/\s+/); return c[1] === `${HOST}:${port}` && c[3] === "LISTENING" && Number(c[4]) === pid; });
}
/** PID 파일이 없어져도 찾는다 — 127.0.0.1:<포트> 를 듣는 PID 중 명령줄에 mock-sshd.mjs run 이 든 것만(다른 프로그램은 절대 안 건드림). */
function serverPid(port) {
  const r = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8", windowsHide: true });
  const line = String(r.stdout ?? "").split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((c) => c[1] === `${HOST}:${port}` && c[3] === "LISTENING");
  const pid = line ? Number(line[4]) : null;
  if (!pid) return null;
  const q = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`], { encoding: "utf8", windowsHide: true });
  return /mock-sshd\.mjs["']?\s+run\b/.test(String(q.stdout ?? "")) ? pid : null;
}
const listening = (port) => new Promise((res) => {
  const s = net.connect({ host: HOST, port }, () => { s.destroy(); res(true); });
  s.on("error", () => res(false));
  s.setTimeout(1500, () => { s.destroy(); res(false); });
});

if (cmd === "fingerprint") { console.log(fingerprint()); process.exit(0); }
if (cmd === "status") {
  const pid = ownsPort(readPid(), PORT) ? readPid() : serverPid(PORT);
  const up = ownsPort(pid, PORT);
  console.log(JSON.stringify({ up, pid: up ? pid : null, host: HOST, port: PORT, user: USER, fingerprint: fingerprint(), root: ROOT.replace(/\\/g, "/") }));
  process.exit(0);
}
if (cmd === "down") {
  const pid = ownsPort(readPid(), PORT) ? readPid() : serverPid(PORT);
  if (ownsPort(pid, PORT)) { process.kill(pid); rmSync(PID_FILE, { force: true }); console.log(`DOWN mock-sshd pid ${pid}`); }
  else if (!alive(pid)) { rmSync(PID_FILE, { force: true }); console.log("DOWN mock-sshd (떠 있지 않았다)"); }
  else console.log(`DOWN mock-sshd: PID ${pid} 가 살아 있지만 ${HOST}:${PORT} 를 듣고 있지 않아 끄지 않았다(PID 파일 유지 - --port 를 맞춰 다시)`);
  process.exit(0);
}
function sshDependency() {
  try { return loadWorkSsh(config.workDir); }
  catch (error) { console.error(error.message); process.exit(1); }
}

if (cmd === "up") {
  sshDependency();
  const pid = ownsPort(readPid(), PORT) ? readPid() : serverPid(PORT);
  if (ownsPort(pid, PORT)) { console.log(`UP mock-sshd 이미 떠 있다 pid ${pid} ${HOST}:${PORT} ${fingerprint()}`); process.exit(0); }
  if (await listening(PORT)) { console.error(`포트 ${PORT} 를 다른 프로그램이 쓰고 있다`); process.exit(1); }
  mkdirSync(`${BENCH}/logs`, { recursive: true });
  const out = openSync(LOG, "a");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "run", "--port", String(PORT)], { detached: true, stdio: ["ignore", out, out], windowsHide: true });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await listening(PORT)) { console.log(`UP mock-sshd pid ${child.pid} ${HOST}:${PORT} user ${USER} ${fingerprint()}`); process.exit(0); }
  }
  console.error("모의 SSH 서버가 뜨지 않았다 - " + LOG + " 를 본다");
  process.exit(1);
}
if (cmd !== "run") { console.error("사용법: mock-sshd.mjs <up|down|status|fingerprint|run> [--port N]"); process.exit(2); }

const { Server, utils } = sshDependency();
// ───────────────────────── 서버 본체 ─────────────────────────
const allowed = utils.parseKey(readFileSync(`${SSHD}/client_ed25519.pub`));
if (allowed instanceof Error) throw allowed;
const allowedPub = allowed.getPublicSSH();

/** 낱말 풀기 — '…' 이어 붙이기('"'"' 꼴 포함)와 "…"(특수 문자 없을 때), 맨 낱말(안전한 글자만). 그 밖은 null(=거절). 아무것도 실행하지 않는다. */
function parseWords(line) {
  const words = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") { i++; continue; }
    let w = "";
    while (i < line.length && line[i] !== " " && line[i] !== "\t") {
      const c = line[i];
      if (c === "'") { const j = line.indexOf("'", i + 1); if (j < 0) return null; w += line.slice(i + 1, j); i = j + 1; }
      else if (c === '"') { const j = line.indexOf('"', i + 1); if (j < 0) return null; const inner = line.slice(i + 1, j); if (/[\\$`]/.test(inner)) return null; w += inner; i = j + 1; }
      else { const m = /^[A-Za-z0-9_.\/:=,%+@-]+/.exec(line.slice(i)); if (!m) return null; w += m[0]; i += m[0].length; }
    }
    words.push(w);
  }
  return words;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
/** 서버 절대 경로 → 가짜 뿌리 아래 파일. 뿌리 밖으로 나가면 null. */
function rootPath(p) {
  if (!/^\/[A-Za-z0-9_./-]{1,399}$/.test(p) || p.split("/").includes("..")) return null;
  const full = resolve(ROOT, "." + p);
  return full === ROOT || full.startsWith(ROOT + sep) ? full : null;
}
const readLines = (file) => existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n").filter((l) => l.length) : null;
/** "ISO시각 나머지" 줄 → { ms, iso, rest }. 시각이 없는 줄은 null. */
function stamped(line) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d[:]\d\d[:]\d\d(?:\.\d{1,9})?Z)\s(.*)$/.exec(line);
  if (!m) return null;
  const ms = Date.parse(m[1]);
  return Number.isFinite(ms) ? { ms, iso: m[1], rest: m[2] } : null;
}
function metrics() {
  try { const j = JSON.parse(readFileSync(`${ROOT}/metrics.json`, "utf8")); return { cpu: +j.cpu || 15, memory: +j.memory || 42, disk: +j.disk || 57 }; }
  catch { return { cpu: 15, memory: 42, disk: 57 }; }
}
const START = Date.parse("2026-11-01T00:00:00Z");
function procStat() {
  // 누적 카운터 — 시간에 따라 늘고, 1초 사이의 차이가 metrics.json 의 cpu % 가 되게.
  const p = Math.min(100, Math.max(0, metrics().cpu)) / 100;
  const jiffies = Math.floor((Date.now() - START) / 10) * 4; // 4 CPU · 100Hz
  const user = Math.floor(jiffies * p * 0.8), system = Math.floor(jiffies * p * 0.2), idle = jiffies - user - system;
  const cpu = (u, s, i) => `${u} 0 ${s} ${i} 0 0 0 0 0 0`;
  const lines = [`cpu  ${cpu(user, system, idle)}`];
  for (let n = 0; n < 4; n++) lines.push(`cpu${n} ${cpu(Math.floor(user / 4), Math.floor(system / 4), Math.floor(idle / 4))}`);
  lines.push("intr 0", `ctxt ${Math.floor(jiffies * 37)}`, `btime ${Math.floor(START / 1000)}`, "processes 48211", "procs_running 2", "procs_blocked 0");
  return lines.join("\n") + "\n";
}
function meminfo() {
  const total = 8_048_576, avail = Math.round(total * (1 - Math.min(100, Math.max(0, metrics().memory)) / 100));
  return [`MemTotal:        ${total} kB`, `MemFree:         ${Math.round(avail * 0.4)} kB`, `MemAvailable:    ${avail} kB`, "Buffers:          112640 kB", "Cached:          2211840 kB", "SwapTotal:       2097148 kB", "SwapFree:        2097148 kB"].join("\n") + "\n";
}
function dfP() {
  const d = Math.min(100, Math.max(0, Math.round(metrics().disk)));
  const size = 41_152_736, used = Math.round(size * d / 100);
  return ["Filesystem     1024-blocks     Used Available Capacity Mounted on", `/dev/root         ${size} ${used} ${size - used}      ${d}% /`, "tmpfs               4024288        0   4024288       0% /dev/shm", "/dev/nvme0n1p15      106858     6186    100673       6% /boot/efi"].join("\n") + "\n";
}
function dfH() {
  const d = Math.min(100, Math.max(0, Math.round(metrics().disk)));
  return ["Filesystem      Size  Used Avail Use% Mounted on", `/dev/root        40G  ${Math.round(40 * d / 100)}G  ${40 - Math.round(40 * d / 100)}G  ${d}% /`, "tmpfs           3.9G     0  3.9G   0% /dev/shm", "/dev/nvme0n1p15 105M  6.1M   99M   6% /boot/efi"].join("\n") + "\n";
}
function freeM() {
  const total = 7860, used = Math.round(total * metrics().memory / 100);
  return ["               total        used        free      shared  buff/cache   available", `Mem:            ${total}        ${used}        ${Math.round((total - used) * 0.4)}           2        2270        ${total - used}`, "Swap:           2047           0        2047"].join("\n") + "\n";
}
const uptime = () => { const d = new Date(); return ` ${d.toISOString().slice(11, 19)} up 18 days,  4:12,  0 users,  load average: 0.31, 0.27, 0.22\n`; };
const PS = ["    PID    PPID COMMAND         %CPU %MEM", "      1       0 systemd          0.0  0.1", "      2       0 kthreadd         0.0  0.0", "      3       2 rcu_gp           0.0  0.0", "     12       2 ksoftirqd/0      0.0  0.0", "    411       1 systemd-journal  0.0  0.4", "    702       1 sshd             0.0  0.1", "    955       1 node             3.2  4.8", "    980     955 node             1.1  2.3", "   1204       1 nginx            0.1  0.2", "   1205    1204 nginx            0.0  0.3"].join("\n") + "\n";
const systemctl = (svc) => [`● ${svc}.service - ${svc} (bench mock)`, `     Loaded: loaded (/etc/systemd/system/${svc}.service; enabled; preset: enabled)`, `     Active: active (running) since Sat 2026-11-01 00:00:00 UTC; 18 days ago`, "   Main PID: 955 (node)", "      Tasks: 11 (limit: 9387)", "     Memory: 386.2M", "        CPU: 2h 13min 4.118s", `     CGroup: /system.slice/${svc}.service`, "             └─955 /usr/bin/node /srv/shop-api/server.js"].join("\n") + "\n";
const notFound = (w) => ({ out: "", err: `bash: ${String(w ?? "").slice(0, 40)}: command not found (mock-sshd: 허용 목록 밖)\n`, code: 127 });

/** 낱말 → { out, err, code }. 아무것도 실제로 실행하지 않는다. */
function answer(words0) {
  let words = words0;
  if (words[0] === "sudo" && words[1] === "-n") words = words.slice(2);
  const w = words;
  // tail -n N -- /path
  if (w.length === 5 && w[0] === "tail" && w[1] === "-n" && /^\d{1,4}$/.test(w[2]) && w[3] === "--") {
    const file = rootPath(w[4]);
    const lines = file ? readLines(file) : null;
    if (!lines) return { out: "", err: `tail: cannot open '${w[4]}' for reading: No such file or directory\n`, code: 1 };
    const n = Number(w[2]);
    const tail = n === 0 ? [] : lines.slice(-n);
    return { out: tail.length ? tail.join("\n") + "\n" : "", err: "", code: 0 };
  }
  // journalctl --no-pager --output=json --all --utc -u SVC --since "YYYY-MM-DD HH:MM:SS[.mmm] UTC"
  if (w.length === 9 && same(w.slice(0, 6), ["journalctl", "--no-pager", "--output=json", "--all", "--utc", "-u"]) && w[7] === "--since") {
    const svc = w[6];
    const m = /^(\d{4}-\d\d-\d\d) (\d\d[:]\d\d[:]\d\d(?:\.\d{1,6})?) UTC$/.exec(w[8]);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/.test(svc) || !m) return { out: "", err: `Failed to parse timestamp: ${w[8]}\n`, code: 1 };
    const since = Date.parse(`${m[1]}T${m[2]}Z`);
    const lines = readLines(join(ROOT, "journal", `${svc.replace(/\.service$/, "")}.log`)) ?? [];
    const out = [];
    for (const [index, line] of lines.entries()) {
      const s = stamped(line);
      if (!s || s.ms < since) continue;
      // 마이크로초 꼬리는 파일 안 줄 번호로 — 같은 줄은 읽을 때마다 같은 시각이어야 Orbit 이 겹친 줄을 거른다.
      const micro = String(BigInt(s.ms) * 1000n + BigInt(index % 1000));
      const level = /\b(?:ERROR|FATAL)\b/.test(s.rest) ? "3" : /\bWARN(?:ING)?\b/.test(s.rest) ? "4" : "6";
      out.push(JSON.stringify({ __CURSOR: `s=bench;i=${micro}`, __REALTIME_TIMESTAMP: micro, __MONOTONIC_TIMESTAMP: String((s.ms - START) * 1000), _BOOT_ID: "0b1e5c0ffee000000000000000000001", PRIORITY: level, _SYSTEMD_UNIT: `${svc.replace(/\.service$/, "")}.service`, SYSLOG_IDENTIFIER: svc.replace(/\.service$/, ""), _PID: "955", _HOSTNAME: "bench-shop-01", MESSAGE: s.rest }));
    }
    return { out: out.length ? out.join("\n") + "\n" : "", err: "", code: 0 };
  }
  // docker logs --timestamps --since ISO CONTAINER
  if (w.length === 6 && same(w.slice(0, 4), ["docker", "logs", "--timestamps", "--since"])) {
    const since = Date.parse(w[4]);
    if (!Number.isFinite(since) || !/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/.test(w[5])) return { out: "", err: "invalid value for \"since\"\n", code: 1 };
    const lines = readLines(join(ROOT, "docker", `${w[5]}.log`));
    if (!lines) return { out: "", err: `Error response from daemon: No such container: ${w[5]}\n`, code: 1 };
    const kept = lines.filter((l) => { const s = stamped(l); return s && s.ms >= since; });
    return { out: kept.length ? kept.join("\n") + "\n" : "", err: "", code: 0 };
  }
  if (same(w, ["systemctl", "--no-pager", "status", "--", w[4]]) && w.length === 5 && /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/.test(w[4])) return { out: systemctl(w[4].replace(/\.service$/, "")), err: "", code: 0 };
  if (same(w, ["df", "-h"])) return { out: dfH(), err: "", code: 0 };
  if (same(w, ["df", "-P"])) return { out: dfP(), err: "", code: 0 };
  if (same(w, ["free", "-m"])) return { out: freeM(), err: "", code: 0 };
  if (same(w, ["uptime"])) return { out: uptime(), err: "", code: 0 };
  if (same(w, ["ps", "-eo", "pid,ppid,comm,pcpu,pmem"])) return { out: PS, err: "", code: 0 };
  if (same(w, ["cat", "/proc/stat"])) return { out: procStat(), err: "", code: 0 };
  if (same(w, ["cat", "/proc/meminfo"])) return { out: meminfo(), err: "", code: 0 };
  if (same(w, ["docker", "ps", "--no-trunc"])) return { out: "CONTAINER ID   IMAGE   COMMAND   CREATED   STATUS   PORTS   NAMES\n", err: "", code: 0 };
  return notFound(w[0]);
}

const server = new Server({ hostKeys: [readFileSync(`${SSHD}/host_ed25519`)], ident: "OpenSSH_9.6p1 bench-mock" }, (client, info) => {
  const peer = `${info.ip}:${info.port}`;
  log({ peer, event: "connect", client: String(info.header?.versions?.software ?? "").slice(0, 80) });
  client.on("error", (e) => log({ peer, event: "client-error", error: String(e.message).slice(0, 200) }));
  client.on("authentication", (ctx) => {
    if (ctx.username !== USER || ctx.method !== "publickey") {
      if (ctx.method !== "none") log({ peer, event: "auth-reject", user: String(ctx.username).slice(0, 40), method: ctx.method });
      return ctx.reject(["publickey"]);
    }
    const k = ctx.key;
    if (k.algo !== allowed.type || k.data.length !== allowedPub.length || !timingSafeEqual(k.data, allowedPub)) {
      log({ peer, event: "auth-reject", user: USER, method: "publickey", reason: "unknown-key" });
      return ctx.reject(["publickey"]);
    }
    if (ctx.signature) {
      if (allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) !== true) { log({ peer, event: "auth-reject", reason: "bad-signature" }); return ctx.reject(["publickey"]); }
      log({ peer, event: "auth-ok", user: USER });
    }
    ctx.accept();
  });
  client.on("ready", () => {
    client.on("session", (acceptSession) => {
      const session = acceptSession();
      session.on("exec", (accept, _reject, req) => {
        const stream = accept();
        const words = parseWords(String(req.command ?? ""));
        const r = words && words.length ? answer(words) : notFound(String(req.command ?? "").split(/\s/)[0]);
        log({ peer, event: "exec", command: String(req.command ?? "").slice(0, 300), exit: r.code, bytes: Buffer.byteLength(r.out) });
        if (r.out) stream.write(r.out);
        if (r.err) stream.stderr.write(r.err);
        stream.exit(r.code);
        stream.end();
      });
      for (const ev of ["shell", "pty", "subsystem", "x11", "env", "auth-agent", "sftp"]) {
        session.on(ev, (_accept, reject) => { log({ peer, event: "rejected", request: ev }); reject?.(); });
      }
    });
    client.on("tcpip", (_a, reject) => { log({ peer, event: "rejected", request: "tcpip" }); reject(); });
    client.on("openssh.streamlocal", (_a, reject) => { log({ peer, event: "rejected", request: "streamlocal" }); reject(); });
    client.on("request", (_a, reject, name) => { log({ peer, event: "rejected", request: String(name) }); reject?.(); });
  });
});
server.on("error", (e) => { log({ event: "server-error", error: e.message }); console.error(e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  mkdirSync(`${BENCH}/runtime`, { recursive: true });
  writeFileSync(PID_FILE, `${process.pid} ${PORT}`);
  log({ event: "listen", host: HOST, port: PORT, pid: process.pid, fingerprint: fingerprint() });
  console.log(`MOCK_SSHD_READY ${HOST}:${PORT} ${fingerprint()}`);
});
const stop = () => { try { if (readPid() === process.pid) rmSync(PID_FILE, { force: true }); } catch { /* */ } process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
