import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { SshProbeStep as ServerStep } from "../../src/observe/probe.ts";
import { jenkinsStepRows, sshFailureCopy, sshStepRows } from "../../ui/src/lib/connect-steps.ts";

test("RF2 SSH wizard keeps a server-compatible response type in UI", () => {
  type UiStep = Parameters<typeof sshStepRows>[0][number];
  const sameShape: (<T>() => T extends UiStep ? 1 : 2) extends
    (<T>() => T extends ServerStep ? 1 : 2) ? true : false = true;
  assert.equal(sameShape, true);
  const source = (file: string) => readFileSync(new URL(`../../ui/src/lib/${file}`, import.meta.url), "utf8");
  assert.match(source("types.ts"), /export type SshProbeStep = \{/);
  assert.doesNotMatch(source("connect-steps.ts") + source("types.ts"), /from ["'][^"']*src\/observe\//);
});

test("wizard rows offer one first-server confirmation and explain later skipped steps", () => {
  const [server, auth] = sshStepRows([
    { step: "hostkey", state: "blocked", ms: 12, reason: "host-unconfirmed", problemNext: "host" },
    { step: "auth", state: "skipped", ms: 0, reason: "host-unconfirmed", problemNext: null },
  ]);
  assert.deepEqual([server?.label, server?.state, server?.action], ["서버 확인", "need", "맞아요, 계속"]);
  assert.equal(auth?.state, "skip");
  assert.equal(sshStepRows([{ step: "hostkey", state: "blocked", ms: 12, reason: "host-changed", problemNext: "host-changed" }])[0]?.state, "fail");
});

test("wizard rows keep unknown visibly incomplete and use fixed words", () => {
  const [row] = jenkinsStepRows([{ step: "parameters", state: "unknown", ms: null, reason: "unverified" }]);
  assert.equal(row?.state, "fail");
  assert.match(row?.text ?? "", /확인하지 못했어요/);
  assert.ok(!JSON.stringify(row).includes("unverified"));
});

test("ORB-453 wizard gives the missing service a dedicated edit action and explains an unverified target", () => {
  const [missing, unknown] = sshStepRows([
    { step: "read", state: "blocked", ms: 12, reason: "service-not-found", problemNext: "settings" },
    { step: "read", state: "unknown", ms: 12, reason: "log-target-unverified", problemNext: "retry" },
  ]);
  assert.deepEqual([missing?.text, missing?.action], ["서비스를 찾지 못했어요.", "서비스 이름 고치기"]);
  assert.match(unknown?.text ?? "", /서비스가 있는지 확인하지 못했어요/);
});

test("ORB-506 the wizard opens the sudo setting from a blocked journal read", () => {
  const [row] = sshStepRows([{ step: "read", state: "blocked", ms: 12, reason: "log-permission-denied", problemNext: "settings" }]);
  assert.deepEqual([row?.state, row?.action], ["fail", "연결 설정 열기"]);
  assert.match(row?.text ?? "", /시스템 로그를 읽을 권한이 없어요/);
  assert.match(row?.next ?? "", /systemd-journal.*sudo/);
  const wizard = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(wizard, /key === "read" \? \(row\.reason === "log-permission-denied" \? "sudo" : "target"\)/);
  assert.match(wizard, /edit\(editKey, key === "read" \? 3 : 1, row\.text\)/);
  assert.match(wizard, /editFocus\.current\.field === "sudo"[\s\S]*?field\.closest\("details"\)[\s\S]*?settings\.open = true[\s\S]*?field\.focus\(\)/);
  assert.match(wizard, />더 정하기<\/summary>(?:(?!<\/details>)[\s\S])*?select\("sudo", "sudo로 읽기"/);
});

// 권한 목록을 icacls 한 번으로 바꾸는 PowerShell 명령(#466 리뷰): 상속 끊기 · 나만 읽기 · 나 아닌 계정의 직접 권한 지우기를 한 번에
const winFix = (path: string, account: string) => `$p = "${path}"; $me = [System.Security.Principal.NTAccount]"${account}"; $sid = $me.Translate([System.Security.Principal.SecurityIdentifier]); `
  + `$others = @((Get-Acl -LiteralPath $p).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]) | `
  + `Where-Object { $_.IdentityReference -ne $sid } | ForEach-Object { "*$($_.IdentityReference.Value)" } | Select-Object -Unique); `
  + `icacls $p /inheritance:r /grant:r "$($me.Value):R" $(if ($others.Count) { @("/remove:g") + $others })`;

test("ORB-466 key permission commands use the local account and file path", () => {
  const path = "C:\\A B\\fixture.pem";
  const context = { platform: "win32", path };
  assert.equal(sshFailureCopy("key-permissions", undefined, { ...context, username: "LOCAL\\owner" })?.command,
    winFix("C:\\A B\\fixture.pem", "LOCAL\\owner"));
  assert.equal(sshFailureCopy("key-permissions", undefined, context)?.command,
    winFix("C:\\A B\\fixture.pem", "$([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)"));
  // 리뷰: 입력 칸 예시인 ~/ 경로도 Windows 에서 명령이 나온다(PowerShell 의 $HOME)
  assert.equal(sshFailureCopy("key-permissions", undefined, { ...context, path: "~/.ssh/shop-ops.pem" })?.command,
    winFix("$HOME\\.ssh\\shop-ops.pem", "$([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)"));
  // ~// 는 서버가 드라이브 뿌리로 읽어 다른 파일이 된다 - 명령을 지어내지 않는다
  assert.equal(sshFailureCopy("key-permissions", undefined, { ...context, path: "~//keys/observe.pem" })?.command, undefined);
  assert.equal(sshFailureCopy("key-permissions", undefined, { platform: "linux", path: "~//keys/observe.pem" })?.command, undefined);
  assert.match(sshFailureCopy("key-permissions", undefined, context)?.next ?? "", /PowerShell/);
  const [auth] = sshStepRows([{ step: "auth", state: "blocked", ms: 1, reason: "key-permissions", problemNext: "settings" }], undefined, context);
  assert.equal(auth?.command, sshFailureCopy("key-permissions", undefined, context)?.command);
  assert.equal(sshFailureCopy("key-permissions", undefined, { platform: "linux", path: "/home/owner/my key" })?.command, 'chmod 600 "/home/owner/my key"');
  assert.equal(sshFailureCopy("key-permissions", undefined, { platform: "darwin", path: "~/.ssh/key" })?.command, 'chmod 600 "$HOME/.ssh/key"');
  assert.equal(sshFailureCopy("key-permissions", undefined, { ...context, path: 'C:\\bad"&echo.sh' })?.command, undefined);
  for (const other of ["auth-rejected", "key-unreadable", "key-format"]) assert.equal(sshFailureCopy(other, undefined, context)?.command, undefined);
});
