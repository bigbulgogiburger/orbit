// OS 금고만 영속 저장한다. 값은 자식 stdin 으로만, 실패 진단은 고정 문장만 반환한다.
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { which } from "../brains/stream.ts";
import { childEnv } from "../runner/secrets.ts";
import { OrbitError } from "../core/errors.ts";
import { powershellEnv } from "../runner/powershell.ts";

export type VaultStatus = { ok: true; backend: "dpapi" | "keychain" | "secret-service" | "memory" }
  | { ok: false; reason: string; reasonCode?: "vault_tool_missing" };
export type Vault = {
  status(): Promise<VaultStatus>;
  set(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
  /**
   * 여러 항목을 한 번에 읽는다(#435 - Windows 는 PowerShell 한 번). 결과는 refs 순서로 값 · null(없음) · undefined(읽지 못함, 확인 불가).
   * 읽지 못한 것을 없음으로 바꾸지 않는다. ref 모양이 틀리면 자식을 띄우기 전에 BAD_INPUT 으로 던지고, 그 밖에는 던지지 않는다.
   * 선택 칸이다 - 없는 금고(시험용 가짜 등)는 부르는 쪽이 get 을 차례로 부른다.
   * stop: 참이면 더 읽지 않는다(#429 끊긴 요청). 항목마다 도구를 띄우는 OS 는 항목 사이마다 보고, 멈춘 뒤 못 읽은 칸은 확인 불가(undefined).
   */
  getMany?(refs: readonly string[], stop?: () => boolean): Promise<(string | null | undefined)[]>;
};
export const VAULT_MAX_BYTES = 64 * 1024;
const unavailable = (missing = false): OrbitError => missing
  ? new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소 도구를 찾지 못했어요 - 도구를 설치하거나 환경변수 이름 방식(GitHub 은 gh 로그인)을 써 주세요",
    { reason: "vault_tool_missing" })
  : new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소의 응답이 늦거나 잠겨 있어 지금 작업을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요");
export function validateRef(ref: string): void {
  if (typeof ref !== "string" || ref.length > 160 || !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/.test(ref))
    throw new OrbitError("BAD_INPUT", "시크릿 저장소 ref 는 160자 이하 소문자·숫자·/_- 이름이어야 해요");
}
function validateValue(value: string): void {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0") || Buffer.byteLength(value) > VAULT_MAX_BYTES)
    throw new OrbitError("BAD_INPUT", "비밀 값은 비어 있지 않은 UTF-8 글자이며 64KB 이하여야 해요");
}

/** 시험에만 주입한다. 기본 금고의 대체 저장소로 사용하지 않는다. */
export function createMemoryVault(): Vault {
  const values = new Map<string, string>();
  return {
    status: async () => ({ ok: true, backend: "memory" }),
    set: async (ref, value) => { validateRef(ref); validateValue(value); values.set(ref, value); },
    get: async (ref) => { validateRef(ref); return values.get(ref) ?? null; },
    delete: async (ref) => { validateRef(ref); values.delete(ref); },
  };
}

export type VaultRun = (file: string, args: string[], env: Record<string, string>, stdin: string, cwd?: string, maxBuffer?: number) => Promise<{ code: number; stdout: string; stderr: string }>;
const runTool: VaultRun = (file, args, env, stdin, cwd, maxBuffer = 256 * 1024) => new Promise((done) => {
  const p = execFile(file, args, { cwd, env, windowsHide: true, timeout: 15_000, maxBuffer, encoding: "utf8" }, (error, stdout, stderr) => {
    done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr });
  });
  p.stdin?.on("error", () => {});
  p.stdin?.end(stdin);
});

// 디렉터리·파일의 재분석 지점은 거절한다. 디렉터리는 현재 사용자 SID 만 허용하고 파일은 그 ACL 을 상속한다.
// 스크립트에 값은 없다. 경로·작업·ref·값은 stdin JSON 에 있다. .tmp 도 암호문만 받는다.
// 공유 금고 폴더·항목 파일을 건드리는 곳은 Again 으로 감싼다 - 다른 프로세스(CLI·데몬의 자식, 백신 검사 등)가 같은 파일을 잠깐 열고 있으면
// 바꾸기·읽기·지우기가 IOException·UnauthorizedAccessException 으로 실패할 수 있어 100ms 간격으로 다시 시도한다(방어용 - 창이 짧아 결정적 시험은 없다).
export const DPAPI_SCRIPT = `
$ErrorActionPreference = 'Stop'
function Again([scriptblock]$Do) {
  for ($i = 0; ; $i++) {
    try { & $Do; return } catch {
      $e = $_.Exception
      if ($e -is [Management.Automation.MethodInvocationException] -and $null -ne $e.InnerException) { $e = $e.InnerException }
      if ($i -ge 30 -or -not ($e -is [IO.IOException] -or $e -is [UnauthorizedAccessException])) { throw }
      Start-Sleep -Milliseconds 100
    }
  }
}
try {
  Add-Type -AssemblyName System.Security
  $utf8 = New-Object System.Text.UTF8Encoding($false, $true)
  [Console]::InputEncoding = $utf8
  $q = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  if ($q.op -eq 'status') {
    $b = $utf8.GetBytes('orbit-test-dpapi')
    $c = [Security.Cryptography.ProtectedData]::Protect($b, $null, $scope)
    if ($utf8.GetString([Security.Cryptography.ProtectedData]::Unprotect($c, $null, $scope)) -ne 'orbit-test-dpapi') { throw 'failed' }
  }
  $dir = [IO.Path]::GetFullPath($q.dir)
  if ([IO.Directory]::Exists($dir) -and (([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'link' }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
  $tmpDir = [IO.Path]::GetFullPath($env:LOCALAPPDATA)
  $tmpAcl = [IO.Directory]::GetAccessControl($tmpDir, [Security.AccessControl.AccessControlSections]::Access)
  $tmpAcl.SetAccessRuleProtection($true, $false)
  $tmpAcl.SetAccessRule($rule)
  [IO.Directory]::SetAccessControl($tmpDir, $tmpAcl)
  if (![IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir, $acl) }
  Again { [IO.Directory]::SetAccessControl($dir, $acl) }
  if ($q.op -eq 'status') { exit 0 }
  # 여러 항목 읽기(#435): 한 줄에 하나씩 "<순번> ok <base64>" · "<순번> missing"(파일 없음) · "<순번> error"(그 밖 모든 실패).
  # 이름은 부모가 만든 sha256 hex 만 받는다. 한 항목의 실패가 다른 항목을 바꾸지 않는다.
  # 단 항목 파일이 reparse point(링크)면 get 과 같이 통째 실패 - 부모가 30초 동안 닫는다(#435 리뷰, main 과 같음).
  if ($q.op -eq 'getMany') {
    $out = New-Object Text.StringBuilder
    $names = @($q.names)
    for ($i = 0; $i -lt $names.Count; $i++) {
      $line = 'error'
      $box = @{ raw = $null; link = $false }
      try {
        $name = [string]$names[$i]
        if ($name -cnotmatch '^[a-f0-9]{64}$') { throw 'name' }
        $one = [IO.Path]::Combine($dir, $name + '.bin')
        Again { $box.raw = $null; if ([IO.File]::Exists($one)) { if (([IO.File]::GetAttributes($one) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $box.link = $true; throw 'link' }; $box.raw = [IO.File]::ReadAllBytes($one) } }
        if ($null -eq $box.raw) { $line = 'missing' }
        else { $line = 'ok ' + [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($box.raw, $null, $scope)) }
      } catch { $line = 'error' }
      if ($box.link) { throw 'link' }
      [void]$out.Append([string]$i).Append(' ').Append($line).Append("\`n")
    }
    [Console]::Out.Write($out.ToString())
    exit 0
  }
  $file = [IO.Path]::Combine($dir, $q.key + '.bin')
  Again { if ([IO.File]::Exists($file) -and (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'link' } }
  switch ($q.op) {
    'set' {
      $bytes = $utf8.GetBytes($q.value)
      $cipher = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
      $tmp = [IO.Path]::Combine($dir, [IO.Path]::GetRandomFileName())
      try {
        $stream = New-Object IO.FileStream($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $stream.Write($cipher, 0, $cipher.Length); $stream.Flush($true) } finally { $stream.Dispose() }
        # 백업 경로는 [NullString]::Value 로 넘겨요 - PowerShell 은 .NET 문자열 인자의 $null 을 "" 로 바꿔 Replace 가 늘 실패해요(UAT38).
        Again { if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp, $file, [NullString]::Value) } else { [IO.File]::Move($tmp, $file) } }
      } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
    }
    'get' {
      $box = @{ raw = $null }
      Again { $box.raw = $null; if ([IO.File]::Exists($file)) { $box.raw = [IO.File]::ReadAllBytes($file) } }
      if ($null -eq $box.raw) { exit 3 }
      $b = [Security.Cryptography.ProtectedData]::Unprotect($box.raw, $null, $scope)
      [Console]::Out.Write([Convert]::ToBase64String($b))
    }
    'delete' { Again { [IO.File]::Delete($file) } }
    default { throw 'operation' }
  }
} catch { exit 1 }
`;

const keyOf = (ref: string): string => createHash("sha256").update(ref).digest("hex");
const MANY_LINE = /^(0|[1-9][0-9]{0,5}) (?:(missing)|(error)|ok ((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?))$/;
/** getMany 출력 - 항목마다 순서대로 한 줄. 줄 수·순번·모양이 하나라도 어긋나면 전체를 못 읽은 것으로 던진다(fail-closed). */
function parseMany(stdout: string, count: number): (string | null | undefined)[] {
  const lines = stdout.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== count) throw unavailable();
  return lines.map((line, n) => {
    const m = MANY_LINE.exec(line);
    if (!m || Number(m[1]) !== n) throw unavailable();
    if (m[2] !== undefined) return null;
    if (m[4] === undefined) return undefined;
    const decoded = Buffer.from(m[4], "base64").toString("utf8");
    try { validateValue(decoded); return decoded; } catch { return undefined; }
  });
}

/** 작업이 한 번 실패하면 이 시간 동안은 자식을 띄우지 않고 닫힌다(fail-closed). 지나면 status 가 자기 시험을 다시 해서 회복한다. */
export const VAULT_FAIL_HOLD_MS = 30_000;

export function createVault(o: { home: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: VaultRun; find?: (name: string, env: NodeJS.ProcessEnv) => string | null; now?: () => number }): Vault {
  const parent = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const backend = platform === "win32" ? "dpapi" : platform === "darwin" ? "keychain" : "secret-service";
  const tool = platform === "win32" ? "powershell.exe" : platform === "darwin" ? "/usr/bin/security" : "secret-tool";
  const file = (o.find ?? ((name, env) => which(name, childEnv(env))))(tool, parent);
  const env = childEnv(parent);
  delete env.ORBIT_CHECK;
  for (const name of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) if (parent[name]) env[name] = parent[name];
  const run = o.run ?? runTool;
  const service = `orbit-${createHash("sha256").update(resolve(o.home)).digest("hex").slice(0, 24)}`;
  const now = o.now ?? Date.now;
  let failedAt: number | null = null;
  let ready = false;
  const holding = () => failedAt !== null && now() - failedAt < VAULT_FAIL_HOLD_MS;
  const invokeNow = async (op: string, ref = "", value?: string, refs?: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    if (file === null) throw unavailable(true);
    if (backend === "dpapi") {
      const root = join(resolve(o.home), "vault-tmp");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const dir = await mkdtemp(join(root, "use-"));
      try {
        return await run(file, ["-NoProfile", "-NonInteractive", "-EncodedCommand",
          Buffer.from(DPAPI_SCRIPT, "utf16le").toString("base64")],
        powershellEnv(parent, dir), JSON.stringify({ op,
          dir: join(resolve(o.home), "vault"),
          key: keyOf(ref),
          ...(value === undefined ? {} : { value }),
          // 여러 항목 읽기는 이름(sha256 hex)만 넘긴다 - 값이 64KB 까지라 받을 출력 한도도 항목 수만큼 늘린다.
          ...(refs === undefined ? {} : { names: refs.map(keyOf) }),
        }), dir, refs === undefined ? undefined : Math.max(256 * 1024, refs.length * (Math.ceil(VAULT_MAX_BYTES / 3) * 4 + 16) + 4096));
      } finally { await rm(dir, { recursive: true, force: true }); }
    }
    if (backend === "keychain") {
      if (op === "status") return run(file, ["show-keychain-info"], env, "");
      if (op === "set") {
        // Apple security -i 의 한 줄 상한은 4096. base64 는 따옴표·개행·명령 주입을 없앤다.
        const line = `add-generic-password -U -s ${service} -a ${ref} -w ${Buffer.from(value as string).toString("base64")}\n`;
        if (Buffer.byteLength(line) >= 4096) throw new OrbitError("BAD_INPUT", "이 macOS 자격 증명 저장소 도구로 저장하기에는 값이 너무 커요(입력 한 줄 4096바이트 미만)");
        return run(file, ["-i"], env, line);
      }
      return run(file, [op === "get" ? "find-generic-password" : "delete-generic-password", "-s", service, "-a", ref, ...(op === "get" ? ["-w"] : [])], env, "");
    }
    if (op === "status") return run(file, ["lookup", "orbit-home", service, "ref", `orbit-test-status-${randomBytes(12).toString("hex")}`], env, "");
    const encoded = value === undefined ? "" : Buffer.from(value).toString("base64");
    if (encoded.length > 8191) throw new OrbitError("BAD_INPUT", "이 Linux 시크릿 저장소 도구로 저장하기에는 값이 너무 커요(입력 8191바이트 이하)");
    return run(file, [op === "set" ? "store" : op === "get" ? "lookup" : "clear", ...(op === "set" ? ["--label=Orbit secret"] : []), "orbit-home", service, "ref", ref], env, encoded);
  };
  // 한 금고의 OS 도구 호출은 한 줄로 세운다 - 쓰기(바꾸기)와 읽기(목록 표시)가 같은 항목 파일을 동시에 열지 않게.
  let tail: Promise<unknown> = Promise.resolve();
  const invoke = (op: string, ref = "", value?: string, refs?: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    // 줄을 서 있는 동안 앞 작업이 실패해 닫혔으면 자식을 띄우지 않는다.
    const next = tail.then(() => { if (holding()) throw unavailable(); return invokeNow(op, ref, value, refs); });
    // 줄 약속은 끝남만 잇는다 - 결과(읽은 값)를 다음 금고 호출까지 붙잡지 않게(#435 리뷰).
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
  const status = async (): Promise<VaultStatus> => {
    if (file === null) return { ok: false, reason: unavailable(true).message, reasonCode: "vault_tool_missing" };
    if (failedAt !== null) {
      if (holding()) return { ok: false, reason: unavailable().message };
      failedAt = null;
    }
    if (ready) return { ok: true, backend };
    try {
      const r = await invoke("status");
      if (r.code === 0 || backend === "secret-service" && r.code === 1 && r.stderr.trim() === "") { ready = true; return { ok: true, backend }; }
    } catch { /* OS 진단에는 비밀이 섞일 수 있어 반환하지 않는다 */ }
    // 자기 시험 실패도 실패다 - 같은 시간 동안 닫는다.
    if (!holding()) failedAt = now();
    return { ok: false, reason: unavailable().message };
  };
  const action = async (op: string, ref: string, value?: string): Promise<string | null> => {
    validateRef(ref);
    if (value !== undefined) validateValue(value);
    const current = await status();
    if (!current.ok) throw unavailable(current.reasonCode === "vault_tool_missing");
    try {
      const r = await invoke(op, ref, value);
      const missing = backend === "dpapi" ? r.code === 3 : backend === "keychain" ? r.code === 44 : r.code === 1 && r.stderr.trim() === "";
      if (op !== "set" && missing) return null;
      if (r.code !== 0) throw unavailable();
      if (op !== "get") return null;
      const encoded = r.stdout.trim();
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw unavailable();
      const decoded = Buffer.from(encoded, "base64").toString("utf8");
      validateValue(decoded);
      return decoded;
    } catch (e) {
      if (e instanceof OrbitError && e.code === "BAD_INPUT") throw e;
      // 잠깐 닫고, 다시 열 때는 자기 시험(status)부터 한다. 이미 닫힌 중이면 처음 실패 시각을 그대로 둔다.
      if (!holding()) failedAt = now();
      ready = false;
      throw unavailable();
    }
  };
  const getMany = async (refs: readonly string[], stop?: () => boolean): Promise<(string | null | undefined)[]> => {
    for (const ref of refs) validateRef(ref); // 모양이 틀린 ref 는 자식을 띄우기 전에 BAD_INPUT
    if (refs.length === 0) return [];
    // keychain·secret-service 는 지금처럼 항목마다 한 번(같은 줄·같은 닫힘 규칙). 못 읽은 항목만 확인 불가.
    // 항목 사이마다 stop 을 본다 - 끊긴 요청이 남은 항목의 도구를 띄우지 않게(#429 · #435 리뷰). 멈춘 뒤 칸은 확인 불가.
    if (backend !== "dpapi") {
      const out: (string | null | undefined)[] = [];
      for (const ref of refs) out.push(stop?.() ? undefined : await action("get", ref).catch(() => undefined));
      return out;
    }
    const unknown = () => refs.map(() => undefined);
    if (stop?.()) return unknown();
    const current = await status();
    if (!current.ok) return unknown();
    try {
      const r = await invoke("getMany", "", undefined, refs);
      if (r.code !== 0) throw unavailable();
      return parseMany(r.stdout, refs.length);
    } catch {
      // 자식 전체가 실패했거나 출력이 약속과 다르면 get 실패와 같이 잠깐 닫는다. 한 항목의 error 줄은 그 항목만 확인 불가(닫지 않음).
      if (!holding()) failedAt = now();
      ready = false;
      return unknown();
    }
  };
  return { status, set: async (ref, value) => { await action("set", ref, value); }, get: (ref) => action("get", ref), delete: async (ref) => { await action("delete", ref); }, getMany };
}
