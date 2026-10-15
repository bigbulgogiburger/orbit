// Windows 작업 개체(Job Object) — 두뇌와 그 자손을 한 상자에 묶어 두고, 끝날 때 "상자 안에 살아 있는 프로세스 0개"를 운영체제 숫자로 확인한다.
// 상자 안 프로세스가 만드는 자식은 자동으로 같은 상자에 든다(빠져나가기 허용 플래그를 주지 않는다) — 중간 부모가 먼저 죽어도 손주를 놓치지 않는다.
// node 에는 작업 개체 API 가 없어서 PowerShell 보조 프로세스(Add-Type C#)가 핸들을 쥔다. 보조가 죽거나 stdin 이 닫히면 핸들이 닫혀
// 상자 안 프로세스가 모두 끝난다(KILL_ON_JOB_CLOSE) — 데몬이 죽어도 고아 두뇌가 남지 않는다.
// 한 줄 프로토콜(답은 `job ` 으로 시작): 시작 → `ready`|`err …` · `assign <pid>` → `ok`|`err …` · `count` → `<n>` · `kill` → `ok`|`err …`.
// 보조 프로세스·출발대에는 Orbit 부모 환경을 주지 않는다(허용 목록 childEnv · 최소 SystemRoot) — 토큰·모델 키가 새지 않게. 두뇌 환경은 시작 메시지로만 간다.
// 한계: 서비스가 대신 띄우는 프로세스(WMI·작업 스케줄러·COM 서버)는 상자 밖에서 생긴다.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { childEnv } from "../runner/secrets.ts";

// C# 쪽: 상자 하나를 만들고(KILL_ON_JOB_CLOSE=0x2000 만, 빠져나가기 허용 없음) 명령 한 줄에 답 한 줄.
// 구조체는 JOBOBJECT_EXTENDED_LIMIT_INFORMATION(9)·JOBOBJECT_BASIC_ACCOUNTING_INFORMATION(1) 의 필드 순서 그대로(자연 정렬).
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OrbitJob {
  [StructLayout(LayoutKind.Sequential)] public struct Basic { public long PerProcessTime, PerJobTime; public uint Flags; public UIntPtr MinWs, MaxWs; public uint ActiveLimit; public UIntPtr Affinity; public uint Priority, Scheduling; }
  [StructLayout(LayoutKind.Sequential)] public struct Ext { public Basic B; public ulong Io1, Io2, Io3, Io4, Io5, Io6; public UIntPtr ProcessMem, JobMem, PeakProcessMem, PeakJobMem; }
  [StructLayout(LayoutKind.Sequential)] public struct Acct { public long User, Kernel, PeriodUser, PeriodKernel; public uint Faults, Total, Active, Terminated; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attrs, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref Ext info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, ref Acct info, int len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  static IntPtr job;
  static string Err(string what) { return "err " + what + " " + Marshal.GetLastWin32Error(); }
  public static string Init() {
    job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    if (job == IntPtr.Zero) return Err("create");
    Ext x = new Ext();
    x.B.Flags = 0x2000;
    return SetInformationJobObject(job, 9, ref x, Marshal.SizeOf(typeof(Ext))) ? "ready" : Err("limit");
  }
  public static string Do(string l) {
    try {
      if (l.StartsWith("assign ")) {
        int pid;
        if (!int.TryParse(l.Substring(7), out pid) || pid <= 0) return "err pid";
        IntPtr h = OpenProcess(0x0101, false, pid);
        if (h == IntPtr.Zero) return Err("open");
        string r = AssignProcessToJobObject(job, h) ? "ok" : Err("assign");
        CloseHandle(h);
        return r;
      }
      if (l == "count") {
        Acct a = new Acct();
        return QueryInformationJobObject(job, 1, ref a, Marshal.SizeOf(typeof(Acct)), IntPtr.Zero) ? a.Active.ToString() : Err("query");
      }
      if (l == "kill") return TerminateJobObject(job, 1) ? "ok" : Err("kill");
      return "err unknown";
    } catch (Exception e) { return "err exception " + e.GetType().Name; }
  }
}
'@
$r = [OrbitJob]::Init()
} catch { $r = 'err compile ' + ($_.Exception.Message -replace '\s+', ' ') }
[Console]::Out.WriteLine('job ' + $r); [Console]::Out.Flush()
if ($r -ne 'ready') { exit 1 }
while ($null -ne ($l = [Console]::In.ReadLine())) { [Console]::Out.WriteLine('job ' + [OrbitJob]::Do($l.Trim())); [Console]::Out.Flush() }
`;

const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

/** 보조 프로세스 준비(PowerShell 시작 + Add-Type 컴파일) 상한. */
export const READY_MS = 20_000;
/** 명령 하나의 답 상한 — 넘으면 순서가 어긋났을 수 있으니 보조를 끝낸다(상자도 닫혀 안의 것이 끝난다). */
const ASK_MS = 10_000;

export type WinJob = {
  /** pid 를 상자에 넣는다. 넣었으면 null, 못 넣었으면 이유. */
  assign: (pid: number) => Promise<string | null>;
  /** 상자 안에 살아 있는 프로세스 수(못 읽으면 null). */
  count: () => Promise<number | null>;
  /** 상자 안 프로세스를 모두 끝낸다. */
  kill: () => Promise<boolean>;
  /** 남은 프로세스가 없음을 확인한다 — 있으면 끊고 다시 센다. 확인하지 못하면 false. */
  settle: () => Promise<boolean>;
  /** 보조 프로세스를 닫는다(핸들이 닫혀 상자에 남은 것도 끝난다). */
  close: () => void;
};

export function defaultJobShell(): string {
  return join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 상자를 만든다. 보조 프로세스를 못 띄우거나·컴파일이 실패하거나·시간 안에 준비되지 않으면 이유를 돌려준다(→ 멈춤 확인 불가 → HOLD). */
export function openJob(o: { shell?: string; readyMs?: number } = {}): Promise<WinJob | { error: string }> {
  return new Promise((resolve) => {
    let helper: ChildProcess;
    try {
      helper = spawn(o.shell ?? defaultJobShell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", ENCODED], {
        env: childEnv(process.env),
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch (e) {
      resolve({ error: `보조 프로세스를 띄우지 못했다: ${(e as Error).message}` });
      return;
    }
    let dead = false;
    let closing = false;
    let why = "";
    const waiting: ((l: string | null) => void)[] = [];
    const die = (): void => {
      if (dead) return;
      dead = true;
      for (const w of waiting.splice(0)) w(null);
    };
    helper.on("error", (e) => {
      why = e.message;
      die();
    });
    helper.on("close", die);
    helper.stdin?.on("error", () => {
      /* 보조가 먼저 끝나도 데몬이 죽지 않게 */
    });
    let buf = "";
    helper.stdout?.setEncoding("utf8").on("data", (d: string) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i !== -1; i = buf.indexOf("\n")) {
        const l = buf.slice(0, i).replace(/^\uFEFF/, "").trim();
        buf = buf.slice(i + 1);
        if (l.startsWith("job ")) waiting.shift()?.(l.slice(4));
      }
      if (buf.length > 65_536) helper.kill();
    });
    const ask = (cmd: string): Promise<string | null> =>
      new Promise((res) => {
        if (dead || closing) {
          res(null);
          return;
        }
        const t = setTimeout(() => helper.kill(), ASK_MS);
        waiting.push((l) => {
          clearTimeout(t);
          res(l);
        });
        helper.stdin?.write(`${cmd}\n`);
      });
    const count = async (): Promise<number | null> => {
      const r = await ask("count");
      return r !== null && /^\d+$/.test(r) ? Number(r) : null;
    };
    const kill = async (): Promise<boolean> => (await ask("kill")) === "ok";
    const job: WinJob = {
      assign: async (pid) => {
        const r = await ask(`assign ${pid}`);
        return r === "ok" ? null : (r ?? "보조 프로세스가 답하지 않았다");
      },
      count,
      kill,
      settle: async () => {
        const n = await count();
        if (n === null) return false;
        if (n === 0) return true;
        if (!(await kill())) return false;
        for (let i = 0; i < 30; i++) {
          await sleep(100);
          const m = await count();
          if (m === null) return false;
          if (m === 0) return true;
        }
        return false;
      },
      close: () => {
        if (closing) return;
        closing = true;
        for (const w of waiting.splice(0)) w(null);
        helper.stdin?.end();
        if (dead) return;
        const t = setTimeout(() => helper.kill(), 3000);
        helper.once("close", () => clearTimeout(t));
      },
    };
    let timedOut = false;
    const readyT = setTimeout(() => {
      timedOut = true;
      helper.kill();
    }, o.readyMs ?? READY_MS);
    waiting.push((l) => {
      clearTimeout(readyT);
      if (l === "ready") {
        resolve(job);
        return;
      }
      helper.kill();
      resolve({
        error:
          l !== null ? `보조 프로세스 준비 실패: ${l.slice(0, 300)}`
            : timedOut ? `보조 프로세스가 ${o.readyMs ?? READY_MS}ms 안에 준비되지 않았다`
              : `보조 프로세스가 준비되기 전에 끝났다${why === "" ? "" : `: ${why}`}`,
      });
    });
  });
}

/**
 * Windows 출발대 — `node -e` 로 띄우는 짧은 코드. 상자에 들어간 뒤 부모가 IPC 로 보낸 "시작" 메시지를 받아야 진짜 명령을 띄운다(상자에 넣기 전에 손주를 만들 틈이 없다).
 * 메시지는 둘 중 하나: {file, args, env} — 셸 없이 그 실행 파일을 argv 배열로(.exe) · {line, env, shell} — runStream 이 안전 문자로만 만든 명령줄을 그대로 셸에(.cmd 래퍼, 새 따옴표 처리 없음).
 * stdin·stdout·stderr 는 물려준다(지시는 stdin 으로 그대로 간다). 종료 코드를 그대로 돌려준다.
 * 부모가 시작 신호 전에 죽으면 IPC 가 닫혀 아무것도 띄우지 않고 끝난다. 큰따옴표·줄바꿈이 없는 한 줄이라 인자 따옴표 처리에 흔들리지 않는다.
 */
const LAUNCHER =
  "process.once('message',(m)=>{process.disconnect();let c;try{const cp=require('child_process');c=typeof m.file==='string'?cp.spawn(m.file,m.args,{env:m.env,shell:false,windowsHide:true,stdio:'inherit'}):cp.spawn(m.line,{env:m.env,shell:m.shell,windowsHide:true,stdio:'inherit'})}catch(e){process.stderr.write(String(e)+'\\n');process.exit(127)}c.on('error',(e)=>{process.stderr.write(String(e)+'\\n');process.exit(127)});c.on('exit',(code)=>process.exit(code===null?1:code))})";

export const LAUNCHER_ARGS: readonly string[] = ["-e", LAUNCHER];

export type LaunchMessage = { file: string; args: string[]; env: Record<string, string> } | { line: string; env: Record<string, string>; shell: string };

/** 출발대 자신의 환경 — 두뇌 환경(NODE_OPTIONS 등)이 상자에 넣기 전의 출발대에 끼어들지 못하게 최소로만. 두뇌 환경은 시작 메시지로 간다. */
export const launcherEnv = (): Record<string, string> => ({ SystemRoot: process.env.SystemRoot ?? "C:\\Windows" });
