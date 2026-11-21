// Windows 작업 개체(Job Object) — 두뇌와 그 자손을 한 상자에 묶어 두고, 끝날 때 "상자 안에 살아 있는 프로세스 0개"를 운영체제 숫자로 확인한다.
// 상자 안 프로세스가 만드는 자식은 자동으로 같은 상자에 든다(빠져나가기 허용 플래그를 주지 않는다) — 중간 부모가 먼저 죽어도 손주를 놓치지 않는다.
// node 에는 작업 개체 API 가 없어서 PowerShell 보조 프로세스(Add-Type C#)가 핸들을 쥔다. 보조가 죽거나 stdin 이 닫히면 핸들이 닫혀
// 상자 안 프로세스가 모두 끝난다(KILL_ON_JOB_CLOSE) — 데몬이 죽어도 고아 두뇌가 남지 않는다.
// 보조 하나가 상자 여러 개를 쥔다(ORB-48): 보조를 띄울 때마다 하는 C# 컴파일이 PC 전체에서 줄을 서서(12개 동시면 마지막이 15초+)
// 실행마다 보조를 띄우면 몰릴 때 준비 시간을 넘겨 멈춤을 확인하지 못했다. 그래서 node 프로세스마다(보조 실행 파일·준비 상한별로) 하나를 두고 같이 쓴다.
// 한 줄 프로토콜(요청 `<seq> <명령>`, 답 `job <seq> <답>` — 준비 답은 seq 0):
//   시작 → `ready`|`err …` · `new` → `ok <id>`|`err …` · `assign <id> <pid>` → `ok`|`err …` · `count <id>` → `<n>` · `kill <id>` → `ok`|`err …` · `close <id>` → `ok`(핸들을 닫아 안의 것도 끝난다)
// 답이 상한 안에 오지 않으면 그 보조는 은퇴시킨다(새 상자는 새 보조로, 옛 보조는 쥔 상자가 모두 닫히면 끝낸다) — 늦은 답은 seq 로 걸러 엉뚱한 요청에 붙지 않는다.
// 보조 프로세스·출발대에는 Orbit 부모 환경을 주지 않는다(허용 목록 childEnv · 최소 SystemRoot) — 토큰·모델 키가 새지 않게. 두뇌 환경은 시작 메시지로만 간다.
// 한계: 서비스가 대신 띄우는 프로세스(WMI·작업 스케줄러·COM 서버)는 상자 밖에서 생긴다.
import { type ChildProcess, spawn } from "node:child_process";
import { workSignal } from "../core/drain.ts";
import { join } from "node:path";
import { childEnv } from "../runner/secrets.ts";

// C# 쪽: 요청마다 상자를 만들고(KILL_ON_JOB_CLOSE=0x2000 만, 빠져나가기 허용 없음) 번호로 다룬다. 명령 한 줄에 답 한 줄.
// 구조체는 JOBOBJECT_EXTENDED_LIMIT_INFORMATION(9)·JOBOBJECT_BASIC_ACCOUNTING_INFORMATION(1) 의 필드 순서 그대로(자연 정렬).
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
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
  static Dictionary<int, IntPtr> jobs = new Dictionary<int, IntPtr>();
  static int next = 0;
  static string Err(string what) { return "err " + what + " " + Marshal.GetLastWin32Error(); }
  static string New() {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    if (job == IntPtr.Zero) return Err("create");
    Ext x = new Ext();
    x.B.Flags = 0x2000;
    if (!SetInformationJobObject(job, 9, ref x, Marshal.SizeOf(typeof(Ext)))) { string e = Err("limit"); CloseHandle(job); return e; }
    next++;
    jobs[next] = job;
    return "ok " + next;
  }
  public static string Do(string l) {
    try {
      if (l == "new") return New();
      string[] p = l.Split(' ');
      int id;
      if (p.Length < 2 || !int.TryParse(p[1], out id)) return "err unknown";
      IntPtr job;
      if (!jobs.TryGetValue(id, out job)) return "err nojob";
      if (p[0] == "assign" && p.Length == 3) {
        int pid;
        if (!int.TryParse(p[2], out pid) || pid <= 0) return "err pid";
        IntPtr h = OpenProcess(0x0101, false, pid);
        if (h == IntPtr.Zero) return Err("open");
        string r = AssignProcessToJobObject(job, h) ? "ok" : Err("assign");
        CloseHandle(h);
        return r;
      }
      if (p.Length != 2) return "err unknown";
      if (p[0] == "count") {
        Acct a = new Acct();
        return QueryInformationJobObject(job, 1, ref a, Marshal.SizeOf(typeof(Acct)), IntPtr.Zero) ? a.Active.ToString() : Err("query");
      }
      if (p[0] == "kill") return TerminateJobObject(job, 1) ? "ok" : Err("kill");
      if (p[0] == "close") { jobs.Remove(id); return CloseHandle(job) ? "ok" : Err("close"); }
      return "err unknown";
    } catch (Exception e) { return "err exception " + e.GetType().Name; }
  }
}
'@
$r = 'ready'
} catch { $r = 'err compile ' + ($_.Exception.Message -replace '\s+', ' ') }
[Console]::Out.WriteLine('job 0 ' + $r); [Console]::Out.Flush()
if ($r -ne 'ready') { exit 1 }
while ($null -ne ($l = [Console]::In.ReadLine())) {
  $l = $l.Trim(); $i = $l.IndexOf(' ')
  if ($i -lt 1) { continue }
  [Console]::Out.WriteLine('job ' + $l.Substring(0, $i) + ' ' + [OrbitJob]::Do($l.Substring($i + 1))); [Console]::Out.Flush()
}
`;

const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

/** 보조 프로세스 준비(PowerShell 시작 + Add-Type 컴파일) 상한. */
export const READY_MS = 20_000;
/** 명령 하나의 답 상한 — 넘으면 그 보조를 은퇴시킨다(새 상자는 새 보조로). */
const ASK_MS = 10_000;
/** 쥔 상자가 하나도 없을 때 보조를 남겨 두는 시간 — 그사이 새 실행이 오면 컴파일 없이 바로 쓴다. */
const IDLE_MS = 120_000;

export type WinJob = {
  /** pid 를 상자에 넣는다. 넣었으면 null, 못 넣었으면 이유. */
  assign: (pid: number) => Promise<string | null>;
  /** 상자 안에 살아 있는 프로세스 수(못 읽으면 null). */
  count: () => Promise<number | null>;
  /** 상자 안 프로세스를 모두 끝낸다. */
  kill: () => Promise<boolean>;
  /** 남은 프로세스가 없음을 확인한다 — 있으면 끊고 다시 센다. 확인하지 못하면 false. */
  settle: () => Promise<boolean>;
  /** 상자를 닫는다(핸들이 닫혀 상자에 남은 것도 끝난다). 보조가 닫았다고 답하면 true. 닫은 상자는 셀 수 없다(null). */
  close: () => Promise<boolean>;
  /**
   * 이 상자를 쥔 보조 프로세스를 끝낸다 — 운영체제가 핸들을 닫아 상자 안 프로세스가 모두 끝난다(같은 보조가 쥔 다른 상자도 함께).
   * 보조가 답하지 않아 남은 프로세스를 확인·종료할 수 없을 때의 마지막 길. 보조가 끝날 때까지(최대 3초) 기다린다.
   */
  abandon: () => Promise<void>;
};

export function defaultJobShell(): string {
  return join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 보조 프로세스 하나 — 상자 여러 개를 번호로 쥔다. */
type Broker = {
  /** 준비되면 null, 못 하면 이유. */
  ready: Promise<string | null>;
  /** 요청 한 줄을 보내고 답을 받는다(죽었거나·상한을 넘기면 null). */
  ask: (cmd: string) => Promise<string | null>;
  /** 상자를 하나 더 쥔다 / 놓는다(놓다가 0 이 되면 쉬는 시간 뒤 끝낸다). */
  hold: () => void;
  drop: () => void;
  /** 보조를 끝낸다(쥔 상자가 모두 닫힌다) — 끝날 때까지 최대 3초 기다린다. */
  abort: () => Promise<void>;
};

const brokers = new Map<string, Broker>();

function startBroker(key: string, shell: string, readyMs: number): Broker {
  let helper: ChildProcess | null = null;
  let dead = false;
  let retired = false;
  let open = 0;
  let seq = 0;
  let idle: NodeJS.Timeout | undefined;
  let why = "";
  let failMsg: string | null = null;
  let readyDone = false;
  let timedOut = false;
  let readyT: NodeJS.Timeout | undefined;
  const pending = new Map<number, (l: string | null) => void>();
  let readyOk: (v: string | null) => void = () => {};
  const ready = new Promise<string | null>((r) => (readyOk = r));
  /** 이 보조에 새 상자를 더 맡기지 않는다 — 쥔 상자가 다 닫히면 끝낸다. */
  const retire = (): void => {
    retired = true;
    if (brokers.get(key) === b) brokers.delete(key);
    if (open === 0) end();
  };
  const die = (): void => {
    if (dead) return;
    dead = true;
    retire();
    clearTimeout(idle);
    clearTimeout(readyT);
    for (const w of [...pending.values()]) w(null);
    pending.clear();
    // 이미 준비됐으면 아무 일도 없다(약속은 한 번만 정해진다).
    readyOk(
      failMsg ??
        (timedOut && !readyDone ? `보조 프로세스가 ${readyMs}ms 안에 준비되지 않았어요`
          : why === "" ? "보조 프로세스가 준비되기 전에 끝났어요"
            : `보조 프로세스가 준비되기 전에 끝났어요: ${why}`),
    );
  };
  /** stdin 을 닫는다(보조가 끝나며 쥔 상자도 닫힌다). 3초 안에 안 끝나면 끊는다. */
  const end = (): void => {
    if (helper === null || dead) return;
    const h = helper;
    h.stdin?.end();
    const t = setTimeout(() => h.kill(), 3000);
    t.unref();
    h.once("close", () => clearTimeout(t));
  };
  const ask = (cmd: string): Promise<string | null> =>
    new Promise((res) => {
      if (dead || helper === null) {
        res(null);
        return;
      }
      const n = ++seq;
      // 상한이 지나도 바로 포기하지 않고 한 번 미룬다 — 이벤트 루프가 잠깐 막혔다 풀린 경우 이미 와 있는 답을 먼저 읽게(가짜 시간 초과 방지).
      const t = setTimeout(
        () =>
          setImmediate(() => {
            if (!pending.delete(n)) return;
            res(null);
            retire();
          }),
        ASK_MS,
      );
      pending.set(n, (l) => {
        clearTimeout(t);
        res(l);
      });
      helper.stdin?.write(`${n} ${cmd}\n`);
    });
  const b: Broker = {
    ready,
    ask,
    hold: () => {
      open++;
      clearTimeout(idle);
    },
    drop: () => {
      open--;
      if (open > 0) return;
      if (retired) {
        end();
        return;
      }
      clearTimeout(idle);
      idle = setTimeout(retire, IDLE_MS);
      idle.unref();
    },
    abort: () =>
      new Promise<void>((done) => {
        retire();
        if (helper === null || dead) {
          done();
          return;
        }
        // 이 타이머는 붙잡아 둔다(unref 하지 않는다) — 보조·파이프는 unref 라, 기다리는 동안 node 가 먼저 끝나 약속이 풀리지 않는 일을 막는다.
        const t = setTimeout(done, 3000);
        helper.once("close", () => {
          clearTimeout(t);
          done();
        });
        helper.kill();
      }),
  };
  brokers.set(key, b);
  try {
    workSignal()?.throwIfAborted();
    helper = spawn(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", ENCODED], {
      env: childEnv(process.env),
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch (e) {
    failMsg = `보조 프로세스를 띄우지 못했어요: ${(e as Error).message}`;
    die();
    return b;
  }
  const h = helper;
  // 보조가 node 를 붙잡지 않게 한다 — node 가 끝나면 stdin 이 닫혀 보조도 끝나고 쥔 상자도 닫힌다.
  h.unref();
  (h.stdin as unknown as { unref?: () => void } | null)?.unref?.();
  (h.stdout as unknown as { unref?: () => void } | null)?.unref?.();
  h.on("error", (e) => {
    why = e.message;
    die();
  });
  h.on("close", die);
  h.stdin?.on("error", () => {
    /* 보조가 먼저 끝나도 데몬이 죽지 않게 */
  });
  // 상한이 지나도 한 번 미룬다 — 이벤트 루프가 막혔다 풀린 경우 이미 와 있는 준비 답을 먼저 읽게(ask 와 같다).
  readyT = setTimeout(
    () =>
      setImmediate(() => {
        if (readyDone || dead) return;
        timedOut = true;
        h.kill();
        // 끊은 보조의 close 를 기다리는 동안 node 가 먼저 끝나지 않게 붙잡아 둔다(보조·파이프는 unref) — 3초 안에 안 오면 여기서 끝낸 것으로 본다.
        const t = setTimeout(die, 3000);
        h.once("close", () => clearTimeout(t));
      }),
    readyMs,
  );
  let buf = "";
  h.stdout?.setEncoding("utf8").on("data", (d: string) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i !== -1; i = buf.indexOf("\n")) {
      const l = buf.slice(0, i).replace(/^\uFEFF/, "").trim();
      buf = buf.slice(i + 1);
      const m = /^job (\d+) (.*)$/.exec(l);
      if (m === null) continue;
      const n = Number(m[1]);
      const answer = m[2] as string;
      if (n === 0) {
        if (readyDone) continue;
        readyDone = true;
        clearTimeout(readyT);
        // 상한이 지나 끊은 뒤에 온 준비 답은 받지 않는다(이미 죽어 가는 보조를 성공으로 돌려주지 않게).
        if (timedOut) continue;
        if (answer === "ready") readyOk(null);
        else {
          readyOk(`보조 프로세스 준비 실패: ${answer.slice(0, 300)}`);
          h.kill();
        }
        continue;
      }
      const w = pending.get(n);
      if (w === undefined) continue; // 상한을 넘겨 포기한 요청의 늦은 답
      pending.delete(n);
      w(answer);
    }
    if (buf.length > 65_536) h.kill();
  });
  void ready.then((err) => {
    if (err !== null) retire();
  });
  return b;
}

/** 상자를 만든다. 보조 프로세스를 못 띄우거나·컴파일이 실패하거나·시간 안에 준비되지 않으면 이유를 돌려준다(→ 멈춤 확인 불가 → HOLD). */
export async function openJob(o: { shell?: string; readyMs?: number } = {}): Promise<WinJob | { error: string }> {
  workSignal()?.throwIfAborted();
  const shell = o.shell ?? defaultJobShell();
  const readyMs = o.readyMs ?? READY_MS;
  const key = `${shell}\n${readyMs}`;
  // 답이 상한을 넘겨 은퇴한 보조였으면 새 보조로 한 번 더 한다(한 번만).
  for (let attempt = 0; ; attempt++) {
    workSignal()?.throwIfAborted();
    const b = brokers.get(key) ?? startBroker(key, shell, readyMs);
    b.hold();
    const err = await b.ready;
    if (workSignal()?.aborted) { b.drop(); return { error: "종료 중이라 작업 개체를 만들지 않았어요" }; }
    if (err !== null) {
      b.drop();
      return { error: err };
    }
    const made = await b.ask("new");
    const m = made === null ? null : /^ok (\d+)$/.exec(made);
    if (m !== null) return boxOf(b, m[1] as string);
    b.drop();
    if (made !== null) return { error: `상자를 만들지 못했어요: ${made.slice(0, 300)}` };
    if (attempt >= 1) return { error: "보조 프로세스가 답하지 않았어요" };
  }
}

function boxOf(b: Broker, id: string): WinJob {
  let closed: Promise<boolean> | null = null;
  const count = async (): Promise<number | null> => {
    if (closed !== null) return null;
    const r = await b.ask(`count ${id}`);
    return r !== null && /^\d+$/.test(r) ? Number(r) : null;
  };
  const kill = async (): Promise<boolean> => closed === null && (await b.ask(`kill ${id}`)) === "ok";
  return {
    assign: async (pid) => {
      if (closed !== null) return "상자가 닫혔어요";
      const r = await b.ask(`assign ${id} ${pid}`);
      return r === "ok" ? null : (r ?? "보조 프로세스가 답하지 않았어요");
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
        const k = await count();
        if (k === null) return false;
        if (k === 0) return true;
      }
      return false;
    },
    close: () => {
      closed ??= b.ask(`close ${id}`).then((r) => {
        b.drop();
        return r === "ok";
      });
      return closed;
    },
    abandon: () => b.abort(),
  };
}

/**
 * Windows 출발대 — `node -e` 로 띄우는 짧은 코드. 상자에 들어간 뒤 부모가 IPC 로 보낸 "시작" 메시지를 받아야 진짜 명령을 띄운다(상자에 넣기 전에 손주를 만들 틈이 없다).
 * 메시지는 둘 중 하나: {file, args, env} — 셸 없이 그 실행 파일을 argv 배열로(.exe) · {line, env, shell} — runStream 이 안전 문자로만 만든 명령줄을 그대로 셸에(.cmd 래퍼, 새 따옴표 처리 없음).
 * stdin·stdout·stderr 는 물려준다(지시는 stdin 으로 그대로 간다). 종료 코드를 그대로 돌려준다.
 * 부모가 시작 신호 전에 죽으면 IPC 가 닫혀 아무것도 띄우지 않고 끝난다. 큰따옴표·줄바꿈이 없는 한 줄이라 인자 따옴표 처리에 흔들리지 않는다.
 */
const LAUNCHER =
  "process.once('message',(m)=>{if(!m.reportStarted)process.disconnect();let c;try{const cp=require('child_process');c=typeof m.file==='string'?cp.spawn(m.file,m.args,{env:m.env,shell:false,windowsHide:true,stdio:'inherit'}):cp.spawn(m.line,{env:m.env,shell:m.shell,windowsHide:true,stdio:'inherit'})}catch(e){process.stderr.write(String(e)+'\\n');process.exit(127)}if(m.reportStarted)c.once('spawn',()=>{if(process.connected){process.send('started',()=>{if(process.connected)process.disconnect()})}});c.on('error',(e)=>{process.stderr.write(String(e)+'\\n');process.exit(127)});c.on('exit',(code)=>{if(m.reportStarted)process.exitCode=code??1;else process.exit(code??1)})})";

export const LAUNCHER_ARGS: readonly string[] = ["-e", LAUNCHER];

export type LaunchMessage = { file: string; args: string[]; env: Record<string, string> } | { line: string; env: Record<string, string>; shell: string; reportStarted?: boolean };

/** 출발대 자신의 환경 — 두뇌 환경(NODE_OPTIONS 등)이 상자에 넣기 전의 출발대에 끼어들지 못하게 최소로만. 두뇌 환경은 시작 메시지로 간다. */
export const launcherEnv = (): Record<string, string> => ({ SystemRoot: process.env.SystemRoot ?? "C:\\Windows" });
