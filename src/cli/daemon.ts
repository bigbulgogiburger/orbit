// orbit up·open·down·status - 데몬(웹 + 서비스)을 띄우고, 브라우저 로그인 링크를 받고, 내린다.
// 종료 코드: 0 끝남 · 2 시작 못 함(데몬 없음·포트 문제) · 64 사용법.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { localPerson, loginLink, runningDaemon } from "../daemon/client.ts";
import { DAEMON_FILE, type DaemonInfo, STOP_FILE, openApp, readDaemonFile, startDaemon } from "../daemon/daemon.ts";
import { pidAlive } from "../org/runs.ts";
import { ENV_ALLOW, forwardBlockReason } from "../runner/secrets.ts";
import { EXIT, type Io, UsageError, parseArgs, str } from "./common.ts";

export const DAEMON_USAGE = `  orbit up [--port N] [--detach] [--open] [--json]
                                                 Orbit 을 띄워요. 웹 주소는 기본으로 http://127.0.0.1:4747 이에요. --detach 면 뒤에서 돌고 이 창은 돌아와요
  orbit open [--as 이름] [--print] [--json]      로그인 링크를 받아요. 링크는 브라우저에서 한 번만, 10분 안에 쓸 수 있어요
  orbit down                                     Orbit 을 내려요
  orbit status [--json]                          떠 있는지와 주소를 봐요`;

/**
 * 브라우저를 여는 자식은 Orbit 바깥 프로그램이다 - 허용 목록만 넘긴다(비밀 모양이 아닌 이름의 비밀도 있으니 막는 목록으로는 모자란다).
 * 검사 자식의 허용 목록(ENV_ALLOW)에 xdg-open 이 창을 여는 데 쓰는 화면·데스크톱 세션 변수를 더한다. 그래도 비밀 모양 이름은 뺀다.
 */
const BROWSER_ENV: ReadonlySet<string> = new Set([
  ...ENV_ALLOW,
  "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "BROWSER",
  "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "XDG_SESSION_DESKTOP", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "DESKTOP_SESSION",
  // xdg-open 이 데스크톱을 알아보는 변수 - 빠지면 KDE 에서 kde-open5 대신 kfmclient 를 부르는 식으로 못 연다
  "KDE_SESSION_VERSION", "KDE_FULL_SESSION", "GNOME_DESKTOP_SESSION_ID", "MATE_DESKTOP_SESSION_ID", "WSL_DISTRO_NAME", "WSL_INTEROP",
  "__CF_USER_TEXT_ENCODING",
  "USER", "LOGNAME", "USERNAME", "SHELL",
]);

export function openBrowser(url: string, env: NodeJS.ProcessEnv, run: typeof spawn = spawn): void {
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const safe = Object.fromEntries(Object.entries(env).filter(([n]) => BROWSER_ENV.has(n.toUpperCase()) && forwardBlockReason(n) === null));
  try {
    run(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, env: safe }).on("error", () => {}).unref();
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

export function daemonStatusText(info: Pick<DaemonInfo, "url" | "pid" | "startedAt">, now: Date): string {
  const started = new Date(info.startedAt);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const today = started.getFullYear() === now.getFullYear() && started.getMonth() === now.getMonth() && started.getDate() === now.getDate();
  const since = Number.isNaN(started.getTime()) ? "시작 시각을 확인하지 못했어요"
    : `${today ? "오늘" : `${started.getFullYear()}년 ${started.getMonth() + 1}월 ${started.getDate()}일`} ${pad(started.getHours())}:${pad(started.getMinutes())}부터 돌아요`;
  return `Orbit이 떠 있어요: ${info.url} (pid ${info.pid}, ${since})\n화면 열기: orbit open · 내리기: orbit down`;
}

/** 첫 세팅 안내는 up 에서만, 조건부로 - open·--as 는 세팅이 끝났거나 다른 사람의 링크일 수 있다. */
export function daemonLoginText(link: string, firstRunHint = false): string {
  return `아래 링크를 브라우저에 붙여 넣으면 로그인돼요. 링크는 한 번만, 10분 안에 쓸 수 있어요:\n  ${link}\n${firstRunHint ? "처음이면 화면의 첫 세팅 안내를 따라 주세요. " : ""}내리기: orbit down`;
}

export function daemonUpText(url: string, link: string, mode: string, logFile?: string): string {
  return `Orbit을 띄웠어요${mode === "" ? "" : `(${mode})`}: ${url}\n${daemonLoginText(link, true)}${logFile === undefined ? "" : `\n로그: ${logFile}`}`;
}

/**
 * 내리기 신호 판정. 같은 신호가 곧바로 한 번 더 올 수 있다 - 터미널은 무리 전체에 보내고, POSIX 껍데기(bin/orbit.mjs)는
 * 자기가 받은 신호를 자식에게 넘긴다. 첫 신호로 내리기 시작하고, 2초 안에 겹쳐 온 신호는 무시, 그 뒤에 또 오면 사람이 강제로 끄는 것.
 */
export function signalGate(windowMs = 2000): (now: number) => "stop" | "ignore" | "force" {
  let first: number | null = null;
  return (now) => {
    if (first === null) {
      first = now;
      return "stop";
    }
    return now - first < windowMs ? "ignore" : "force";
  };
}

export async function daemonMain(group: string, rest: readonly string[], io: Io, home: string): Promise<number> {
  const show = (json: boolean, value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);

  if (group === "status") {
    const p = parseArgs(rest, { values: [], bools: ["json"], maxPos: 0 });
    const info = await runningDaemon(home);
    show(p.flags.json === true, { running: info !== null, ...(info ?? {}) }, info === null ? "Orbit이 떠 있지 않아요 - orbit up으로 띄워 주세요" : daemonStatusText(info, io.now?.() ?? new Date()));
    return info === null ? EXIT.notPass : EXIT.ok;
  }

  if (group === "open") {
    const p = parseArgs(rest, { values: ["as"], bools: ["print", "json"], maxPos: 0 });
    const info = await runningDaemon(home);
    if (info === null) {
      io.err("Orbit이 떠 있지 않아요 - 먼저 orbit up으로 띄워 주세요\n");
      return EXIT.refused;
    }
    const link = linkFor(home, io.env, info, str(p.flags.as));
    show(p.flags.json === true, { url: info.url, login: link }, daemonLoginText(link));
    if (p.flags.print !== true && p.flags.json !== true) openBrowser(link, io.env);
    return EXIT.ok;
  }

  if (group === "down") {
    parseArgs(rest, { values: [], bools: [], maxPos: 0 });
    const info = readDaemonFile(home);
    if (info === null || !pidAlive(info.pid)) {
      io.out("떠 있는 Orbit이 없어요\n다시 띄우기: orbit up\n");
      return EXIT.ok;
    }
    writeFileSync(join(home, STOP_FILE), info.bootId);
    for (let i = 0; i < 60; i++) {
      if (!existsSync(join(home, DAEMON_FILE)) || !pidAlive(info.pid)) {
        io.out("Orbit을 내렸어요\n다시 띄우기: orbit up\n");
        return EXIT.ok;
      }
      await sleep(250);
    }
    try {
      process.kill(info.pid);
    } catch {
      /* 이미 없음 */
    }
    io.out("제때 내려가지 않아 강제로 끝냈어요\n상태 확인: orbit status · 다시 띄우기: orbit up\n");
    return EXIT.ok;
  }

  // up
  // --quiet: 뒤에서 띄운 자식 - 로그 파일에 로그인 링크를 남기지 않는다(링크는 부모가 따로 만든다).
  const p = parseArgs(rest, { values: ["port"], bools: ["detach", "open", "json", "quiet"], maxPos: 0 });
  const port = portOf(str(p.flags.port));
  const json = p.flags.json === true;
  const already = await runningDaemon(home);
  if (already !== null) {
    // 뒤에서 띄운 자식(--quiet)은 로그 파일로 나가므로 링크를 만들지도 찍지도 않는다.
    if (p.flags.quiet === true) {
      io.out(`이미 떠 있어요: ${already.url} (pid ${already.pid})\n화면 열기: orbit open\n`);
      return EXIT.ok;
    }
    const link = linkFor(home, io.env, already);
    show(json, { already: true, url: already.url, login: link, pid: already.pid }, `이미 떠 있어요: ${already.url}\n${daemonLoginText(link, true)}`);
    if (p.flags.open === true) openBrowser(link, io.env);
    return EXIT.ok;
  }

  if (p.flags.detach === true) {
    mkdirSync(join(home, "logs"), { recursive: true });
    const logFile = join(home, "logs", "daemon.log");
    const fd = openSync(logFile, "a");
    const entry = process.argv[1];
    if (entry === undefined) throw new Error("실행 파일 위치를 확인하지 못했어요 - orbit doctor로 확인해 주세요");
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
        show(json, { url: info.url, login: link, pid: info.pid, log: logFile }, daemonUpText(info.url, link, "뒤에서 돌아요", logFile));
        if (p.flags.open === true) openBrowser(link, io.env);
        return EXIT.ok;
      }
      if (child.exitCode !== null) break;
    }
    io.err(`Orbit을 띄우지 못했어요 - 로그를 확인해 주세요: ${logFile}\n준비 상태 확인: orbit doctor\n`);
    return EXIT.refused;
  }

  const d = await startDaemon({ home, env: io.env, port, log: (s) => io.err(`${s}\n`) });
  if (p.flags.quiet === true) io.out(`Orbit을 띄웠어요: ${d.info.url} (pid ${d.info.pid})\n화면 열기: orbit open\n`);
  else {
    const link = loginLink(d.app, d.info, localPerson(d.app));
    show(json, { url: d.info.url, login: link, pid: d.info.pid }, `${daemonUpText(d.info.url, link, "")}\n이 창에서 내리기: Ctrl+C`);
    if (p.flags.open === true) openBrowser(link, io.env);
  }
  const gate = signalGate();
  const onSignal = (signal: NodeJS.Signals): void => {
    const g = gate(Date.now());
    if (g === "stop") void d.stop("신호");
    else if (g === "force") process.exit(128 + (osConstants.signals[signal] ?? 2));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  await d.stopped;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  return EXIT.ok;
}
