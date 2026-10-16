// 실행 장소 시험 도우미 — PATH 에 놓을 가짜 docker·ssh·taskkill(fake-exec.mjs 로 넘긴다), 앱·사람. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
// Windows 의 가짜는 .exe 여야 한다: 실행 장소는 셸 없이(.cmd 는 셸이 해석하므로 거절) 실행 파일을 띄우기 때문이다.
// 그래서 csc(.NET Framework 기본 컴파일러)로 아주 작은 전달기 exe 를 한 번 만들어(프로세스당 1회) 이름만 바꿔 복사한다 —
// 전달기는 자기 이름(docker·ssh)과 같은 폴더의 fake-exec.json 을 붙여 `node fake-exec.mjs <도구> <설정> <인자…>` 를 부른다.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmp } from "../runner/helpers.ts";

export const FAKE_EXEC = fileURLToPath(new URL("./fake-exec.mjs", import.meta.url));
export const FAKE_BRAIN = fileURLToPath(new URL("../brains/fake-brain-cli.mjs", import.meta.url));

export type FakeConfig = {
  docker?: { version?: string; down?: boolean; exitWith?: number; rmFails?: boolean; tamperGit?: string; plantGit?: { path: string; gitdir: string; files?: Record<string, string> }; makeGit?: boolean; contexts?: Record<string, string>; contextDelayMs?: number; sawEnv?: string };
  ssh?: { map?: [string, string][]; fail?: boolean; home?: string; hangOn?: string; failOn?: string; hangAfter?: string; lockAfterAdd?: boolean };
  taskkill?: { delayMs?: number; noKill?: boolean };
};

export type FakeBin = {
  /** PATH 앞에 둘 폴더. */
  dir: string;
  set: (c: FakeConfig) => void;
  /** 가짜가 받은 인자(부른 순서대로). */
  calls: () => { tool: string; argv: string[] }[];
  /** PATH 맨 앞에 이 폴더를 둔 환경. */
  env: (base?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};

const CS = String.raw`
using System; using System.Diagnostics; using System.IO; using System.Text;
static class P {
  static string Q(string a) {
    if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return a;
    var sb = new StringBuilder("\""); int bs = 0;
    foreach (char c in a) {
      if (c == '\\') { bs++; continue; }
      if (c == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); bs = 0; continue; }
      sb.Append('\\', bs); bs = 0; sb.Append(c);
    }
    sb.Append('\\', bs * 2); sb.Append('"'); return sb.ToString();
  }
  static int Main(string[] args) {
    string self = Process.GetCurrentProcess().MainModule.FileName;
    string dir = Path.GetDirectoryName(self);
    var sb = new StringBuilder();
    sb.Append(Q(@"__SCRIPT__")).Append(' ').Append(Q(Path.GetFileNameWithoutExtension(self))).Append(' ').Append(Q(Path.Combine(dir, "fake-exec.json")));
    foreach (var a in args) sb.Append(' ').Append(Q(a));
    var psi = new ProcessStartInfo(@"__NODE__", sb.ToString());
    psi.UseShellExecute = false;
    var p = Process.Start(psi);
    p.WaitForExit();
    return p.ExitCode;
  }
}
`;

let forwarder: string | null = null;

/** Windows 전달기 exe(프로세스당 한 번 컴파일). */
function windowsForwarder(): string {
  if (forwarder !== null && existsSync(forwarder)) return forwarder;
  const d = tmp("orbit-exec-csc-");
  const src = join(d, "fwd.cs");
  writeFileSync(src, CS.replace("__SCRIPT__", FAKE_EXEC).replace("__NODE__", process.execPath));
  const csc = join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const out = join(d, "fwd.exe");
  const r = spawnSync(csc, ["/nologo", "/target:exe", `/out:${out}`, src], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0 || !existsSync(out)) throw new Error(`전달기 컴파일 실패: ${r.stdout}${r.stderr}`);
  forwarder = out;
  return out;
}

/** 가짜 도구들을 둔 bin 폴더. */
export function fakeBin(tools: readonly ("docker" | "ssh" | "taskkill")[], config: FakeConfig = {}): FakeBin {
  const dir = join(tmp("orbit-exec-bin-"), "bin");
  mkdirSync(dir);
  const log = join(dir, "calls.jsonl");
  writeFileSync(log, "");
  const cfgPath = join(dir, "fake-exec.json");
  const set = (c: FakeConfig): void => writeFileSync(cfgPath, JSON.stringify({ log, ...c }));
  set(config);
  for (const t of tools) {
    if (process.platform === "win32") copyFileSync(windowsForwarder(), join(dir, `${t}.exe`));
    else {
      const p = join(dir, t);
      writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_EXEC}" ${t} "${cfgPath}" "$@"\n`);
      chmodSync(p, 0o755);
    }
  }
  return {
    dir,
    set,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as { tool: string; argv: string[] }),
    env: (base: NodeJS.ProcessEnv = process.env) => withPath(base, dir),
  };
}

/** PATH 맨 앞에 폴더를 둔 환경(Windows 의 Path·PATH 이름 섞임을 하나로). */
export function withPath(base: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  let path = "";
  for (const [k, v] of Object.entries(base)) {
    if (k.toUpperCase() === "PATH") path = v ?? "";
    else out[k] = v;
  }
  out.PATH = `${dir}${process.platform === "win32" ? ";" : ":"}${path}`;
  return out;
}

/** 이름만으로 부를 수 있는 가짜 두뇌 CLI(claude 흉내)를 dir 에 둔다 — fake-claude(.cmd). */
export function fakeBrainOnPath(dir: string, name = "fake-claude"): void {
  if (process.platform === "win32") writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${FAKE_BRAIN}" claude %*\r\n`);
  else {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_BRAIN}" claude "$@"\n`);
    chmodSync(p, 0o755);
  }
}

export const FAKE_HERMES = fileURLToPath(new URL("../brains/fake-hermes-cli.mjs", import.meta.url));

/** 이름만으로 부를 수 있는 가짜 hermes CLI 를 dir 에 둔다 — fake-hermes(.cmd). 지시는 --query-file 로 읽는다. */
export function fakeHermesOnPath(dir: string, name = "fake-hermes"): void {
  if (process.platform === "win32") writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${FAKE_HERMES}" %*\r\n`);
  else {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_HERMES}" "$@"\n`);
    chmodSync(p, 0o755);
  }
}
