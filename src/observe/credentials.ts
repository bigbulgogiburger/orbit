import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { App } from "../core/app.ts";
import { cleanupWork } from "../core/drain.ts";
import { OrbitError } from "../core/errors.ts";
import { notify } from "../notify/notify.ts";
import { runArgv } from "../runner/proc.ts";
import { powershellEnv } from "../runner/powershell.ts";

/** Windows needs a real executable for CreateProcessW. Compile the small pipe client with the OS .NET compiler; no secret enters its source or compiler environment. */
const WINDOWS_HELPER = `using System; using System.IO; using System.IO.Pipes; using System.Text;
class Ask { static int Main() { try {
 var p = new NamedPipeClientStream(".", Environment.GetEnvironmentVariable("ORBIT_OBSERVE_PIPE"), PipeDirection.InOut);
 p.Connect(3000); var w = new StreamWriter(p, new UTF8Encoding(false)); w.AutoFlush=true;
 w.WriteLine(Environment.GetEnvironmentVariable("ORBIT_OBSERVE_NONCE"));
 var r = new StreamReader(p, Encoding.UTF8); Console.OutputEncoding=new UTF8Encoding(false);
 Console.Write(r.ReadLine()); p.Dispose(); return 0;
 } catch { return 1; } } }`;
const POSIX_HELPER = `#!/usr/bin/env node
const net = require('node:net');
const c = net.connect(process.env.ORBIT_OBSERVE_PIPE);
c.setTimeout(3000, () => { c.destroy(); process.exitCode=1; });
c.on('connect', () => c.write(process.env.ORBIT_OBSERVE_NONCE+'\\n'));
c.on('data', b => process.stdout.write(b));
c.on('error', () => { process.exitCode=1; });
`;
const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
export async function privateDirectory(app: App): Promise<string> {
  const root = join(app.home, "observe-tmp");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, "use-"));
  if (process.platform !== "win32") { await chmod(dir, 0o700); return dir; }
  const script = `$ErrorActionPreference='Stop'; $p=${psQuote(dir)}; $u=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[IO.Directory]::GetAccessControl($p,[Security.AccessControl.AccessControlSections]::Access); $a.SetAccessRuleProtection($true,$false); $r=New-Object Security.AccessControl.FileSystemAccessRule($u,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $a.SetAccessRule($r); [IO.Directory]::SetAccessControl($p,$a)`;
  const r = await runArgv("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { cwd: dir, env: powershellEnv(app.env, dir), timeoutSec: 15, maxBytes: 4000 });
  if (!r.started || r.exitCode !== 0) { await rm(dir, { recursive: true, force: true }); throw new OrbitError("HOLD", "이 PC 의 임시 폴더를 준비하지 못했어요. PC 가 바쁠 때 가끔 그래요", { next: "retry" }); } // ORB-367 쉬운 말 · 다시 하면 풀릴 수 있음
  return dir;
}
export async function removePrivate(app: App, dir: string, projectId: string): Promise<void> {
  const root = resolve(app.home, "observe-tmp") + sep;
  if (!resolve(dir).toLowerCase().startsWith(root.toLowerCase())) throw new OrbitError("HOLD", "임시 인증 폴더 경계가 달라요");
  try {
    if (process.platform === "win32") {
      const identity = join(dir, "identity");
      const st = await lstat(identity).catch(() => null);
      if (st?.isFile() && !st.isSymbolicLink()) {
        // The SSH process has ended. Owner-only Read denies Node's unlink/chmod on Windows;
        // restore owner-only FullControl solely for deleting our own temporary key.
        const script = `$ErrorActionPreference='Stop'; $p=${psQuote(identity)}; $u=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[IO.File]::GetAccessControl($p,[Security.AccessControl.AccessControlSections]::Access); $a.SetAccessRuleProtection($true,$false); $r=New-Object Security.AccessControl.FileSystemAccessRule($u,'FullControl','Allow'); $a.SetAccessRule($r); [IO.File]::SetAccessControl($p,$a)`;
        const r = await cleanupWork(() => runArgv("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { cwd: dir, env: powershellEnv(app.env, dir), timeoutSec: 15, maxBytes: 4000 }));
        if (!r.started || r.exitCode !== 0) throw new Error("temporary ACL cleanup failed");
      }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  catch {
    notify(app, { projectId, kind: "observe.cleanup", severity: "urgent", title: "모니터링 인증 임시 파일을 지우지 못했어요", body: "Orbit 설정 폴더의 observe-tmp 를 전체 owner 가 확인하세요. 남은 파일은 개인 권한으로 보호돼 있어요.", dedupeKey: `observe-cleanup:${dir}` });
    throw new OrbitError("HOLD", "인증 임시 파일 정리 실패", { next: "retry" });
  }
}
/** A key file has protected ACLs itself, rather than relying on its directory's inheritance. Never used on a user's own key path. */
export async function protectKey(app: App, file: string, dir: string): Promise<void> {
  if (resolve(file) !== resolve(dir, "identity") || !resolve(dir).toLowerCase().startsWith((resolve(app.home, "observe-tmp") + sep).toLowerCase())) throw new OrbitError("HOLD", "임시 키 파일 경계가 달라요");
  if (process.platform !== "win32") { await chmod(file, 0o600); return; }
  const script = `$ErrorActionPreference='Stop'; $p=${psQuote(file)}; $u=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[IO.File]::GetAccessControl($p,[Security.AccessControl.AccessControlSections]::Access); $a.SetAccessRuleProtection($true,$false); $r=New-Object Security.AccessControl.FileSystemAccessRule($u,'Read','Allow'); $a.SetAccessRule($r); [IO.File]::SetAccessControl($p,$a)`;
  const r = await runArgv("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { cwd: dir, env: powershellEnv(app.env, dir), timeoutSec: 15, maxBytes: 4000 });
  if (!r.started || r.exitCode !== 0) throw new OrbitError("HOLD", "임시 키 파일의 개인 읽기 권한을 확인하지 못했어요", { next: "retry" });
}
export async function askpass(app: App, dir: string, secret: string): Promise<{ env: Record<string, string>; close(): Promise<void> }> {
  const nonce = randomBytes(32).toString("hex");
  const pipeName = `orbit-observe-${randomBytes(20).toString("hex")}`;
  const address = process.platform === "win32" ? `\\\\.\\pipe\\${pipeName}` : join(dir, "ask.sock");
  let used = false;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => {});
    s.setTimeout(3000, () => s.destroy());
    let received = "";
    s.on("data", (b) => {
      received += b.toString();
      if (received.length > 100) { s.destroy(); return; }
      if (!received.endsWith("\n")) return;
      if (used || received.trim() !== nonce) { s.destroy(); return; }
      used = true;
      s.end(`${secret}\n`);
    });
  });
  const helper = join(dir, process.platform === "win32" ? "ask.exe" : "ask.cjs");
  if (process.platform === "win32") {
    const cs = join(dir, "ask.cs");
    await writeFile(cs, WINDOWS_HELPER, { mode: 0o600 });
    const r = await runArgv("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Path ${psQuote(cs)} -OutputAssembly ${psQuote(helper)} -OutputType ConsoleApplication`], { cwd: dir, env: powershellEnv(app.env, dir), timeoutSec: 20, maxBytes: 4000 });
    if (!r.started || r.exitCode !== 0) throw new OrbitError("HOLD", "SSH_ASKPASS 보조를 만들지 못했어요", { next: "retry" });
  } else await writeFile(helper, POSIX_HELPER, { mode: 0o700 });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(address, () => { server.off("error", reject); resolve(); }); });
  return {
    env: { SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: "force", ORBIT_OBSERVE_PIPE: process.platform === "win32" ? pipeName : address, ORBIT_OBSERVE_NONCE: nonce },
    close: async () => { for (const s of sockets) s.destroy(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}
