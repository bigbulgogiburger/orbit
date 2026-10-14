// orbit up·open·down·status — 데몬(웹 + 서비스)을 띄우고, 브라우저 로그인 링크를 받고, 내린다.
// 종료 코드: 0 끝남 · 2 시작 못 함(데몬 없음·포트 문제) · 64 사용법.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { localPerson, loginLink, runningDaemon } from "../daemon/client.ts";
import { DAEMON_FILE, type DaemonInfo, STOP_FILE, openApp, readDaemonFile, startDaemon } from "../daemon/daemon.ts";
import { pidAlive } from "../org/runs.ts";
import { EXIT, type Io, UsageError, parseArgs, str } from "./common.ts";

export const DAEMON_USAGE = `  orbit up [--port N] [--detach] [--open] [--json]
                                                 Orbit 을 띄웁니다(웹 http://127.0.0.1:4747). --detach 면 뒤에서 돌고 이 창은 돌아옵니다
  orbit open [--as 이름] [--print] [--json]      브라우저 로그인 링크를 받습니다(한 번 쓰는 링크, 10분)
  orbit down                                     떠 있는 Orbit 을 내립니다
  orbit status [--json]                          떠 있는지·주소`;

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
  } catch {
    /* 링크는 이미 화면에 찍었다 */
  }
}

function linkFor(home: string, env: NodeJS.ProcessEnv, info: DaemonInfo, as?: string): string {
  const app = openApp(home, env);
  try {
    return loginLink(app, info, localPerson(app, as));
  } finally {
    app.db.close();
  }
}

const portOf = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError(`--port 는 0~65535: ${v}`);
  return n;
};

export async function daemonMain(group: string, rest: readonly string[], io: Io, home: string): Promise<number> {
  const show = (json: boolean, value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);

  if (group === "status") {
    const p = parseArgs(rest, { values: [], bools: ["json"], maxPos: 0 });
    const info = await runningDaemon(home);
    show(p.flags.json === true, { running: info !== null, ...(info ?? {}) }, info === null ? "Orbit 이 떠 있지 않다 — orbit up" : `떠 있다: ${info.url} (pid ${info.pid}, ${info.startedAt} 부터)`);
    return info === null ? EXIT.notPass : EXIT.ok;
  }

  if (group === "open") {
    const p = parseArgs(rest, { values: ["as"], bools: ["print", "json"], maxPos: 0 });
    const info = await runningDaemon(home);
    if (info === null) {
      io.err("Orbit 이 떠 있지 않다 — 먼저 orbit up\n");
      return EXIT.refused;
    }
    const link = linkFor(home, io.env, info, str(p.flags.as));
    show(p.flags.json === true, { url: info.url, login: link }, `브라우저에서 여세요(한 번 쓰는 링크, 10분):\n  ${link}`);
    if (p.flags.print !== true && p.flags.json !== true) openBrowser(link);
    return EXIT.ok;
  }

  if (group === "down") {
    parseArgs(rest, { values: [], bools: [], maxPos: 0 });
    const info = readDaemonFile(home);
    if (info === null || !pidAlive(info.pid)) {
      io.out("떠 있는 Orbit 이 없다\n");
      return EXIT.ok;
    }
    writeFileSync(join(home, STOP_FILE), info.bootId);
    for (let i = 0; i < 60; i++) {
      if (!existsSync(join(home, DAEMON_FILE)) || !pidAlive(info.pid)) {
        io.out("내렸다\n");
        return EXIT.ok;
      }
      await sleep(250);
    }
    try {
      process.kill(info.pid);
    } catch {
      /* 이미 없음 */
    }
    io.out("제때 내려가지 않아 강제로 끝냈다\n");
    return EXIT.ok;
  }

  // up
  // --quiet: 뒤에서 띄운 자식 — 로그 파일에 로그인 링크를 남기지 않는다(링크는 부모가 따로 만든다).
  const p = parseArgs(rest, { values: ["port"], bools: ["detach", "open", "json", "quiet"], maxPos: 0 });
  const port = portOf(str(p.flags.port));
  const json = p.flags.json === true;
  const already = await runningDaemon(home);
  if (already !== null) {
    // 뒤에서 띄운 자식(--quiet)은 로그 파일로 나가므로 링크를 만들지도 찍지도 않는다.
    if (p.flags.quiet === true) {
      io.out(`이미 떠 있다: ${already.url} (pid ${already.pid})\n`);
      return EXIT.ok;
    }
    const link = linkFor(home, io.env, already);
    show(json, { already: true, url: already.url, login: link, pid: already.pid }, `이미 떠 있다: ${already.url}\n로그인 링크(한 번 쓰는 링크): ${link}`);
    if (p.flags.open === true) openBrowser(link);
    return EXIT.ok;
  }

  if (p.flags.detach === true) {
    mkdirSync(join(home, "logs"), { recursive: true });
    const logFile = join(home, "logs", "daemon.log");
    const fd = openSync(logFile, "a");
    const entry = process.argv[1];
    if (entry === undefined) throw new Error("실행 파일 위치를 모른다");
    const child = spawn(process.execPath, [...process.execArgv, entry, "up", "--quiet", ...(port === undefined ? [] : ["--port", String(port)])], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: io.env,
      windowsHide: true,
    });
    child.unref();
    closeSync(fd);
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      const info = await runningDaemon(home);
      if (info !== null && info.pid === child.pid) {
        const link = linkFor(home, io.env, info);
        show(json, { url: info.url, login: link, pid: info.pid, log: logFile }, `Orbit 이 떴다(뒤에서): ${info.url}\n로그인 링크(한 번 쓰는 링크, 10분): ${link}\n로그: ${logFile}\n내리기: orbit down`);
        if (p.flags.open === true) openBrowser(link);
        return EXIT.ok;
      }
      if (child.exitCode !== null) break;
    }
    io.err(`Orbit 을 띄우지 못했다 — 로그를 보세요: ${logFile}\n`);
    return EXIT.refused;
  }

  const d = await startDaemon({ home, env: io.env, port, log: (s) => io.err(`${s}\n`) });
  if (p.flags.quiet === true) io.out(`Orbit 이 떴다: ${d.info.url} (pid ${d.info.pid})\n`);
  else {
    const link = loginLink(d.app, d.info, localPerson(d.app));
    show(json, { url: d.info.url, login: link, pid: d.info.pid }, `Orbit 이 떴다: ${d.info.url}\n로그인 링크(한 번 쓰는 링크, 10분): ${link}\n끄기: Ctrl+C 또는 다른 창에서 orbit down`);
    if (p.flags.open === true) openBrowser(link);
  }
  const onSignal = (): void => void d.stop("신호");
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  await d.stopped;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  return EXIT.ok;
}
