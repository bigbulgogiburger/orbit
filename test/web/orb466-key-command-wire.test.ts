import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { serverTestRows } from "../../ui/src/lib/server-wizard.ts";

// #466: 서버 붙이기 화면이 키 파일 권한 거절에서 이 PC 에서 칠 명령을 실제로 받는지(레인 B 의 명령 생성을 마법사까지 잇기)
const blocked = [{ step: "auth" as const, state: "blocked" as const, ms: 1, reason: "key-permissions", problemNext: "settings" as const }];

test("#466 serverTestRows 가 키 경로 · 플랫폼을 넘기면 고치는 명령이 행에 실린다", () => {
  const win = serverTestRows(blocked, 22, { platform: "win32", path: "C:\\keys\\observe" }).rows[0]!;
  assert.match(win.command ?? "", /^\$p = "C:\\keys\\observe"; .*\$others = .*icacls \$p \/inheritance:r \/grant:r "\$\(\$me\.Value\):R" \$\(if \(\$others\.Count\) \{ @\("\/remove:g"\) \+ \$others \}\)`?$/);
  const mac = serverTestRows(blocked, 22, { platform: "darwin", path: "/Users/me/.ssh/observe" }).rows[0]!;
  assert.equal(mac.command, 'chmod 600 "/Users/me/.ssh/observe"');
  // 키 파일을 모르면(별칭 · agent · 저장된 키) 명령을 지어내지 않는다
  assert.equal(serverTestRows(blocked, 22).rows[0]!.command, undefined);
});

test("#466 마법사가 키 파일 인증일 때만 키 경로를 넘기고 명령과 복사 버튼을 그린다", () => {
  const src = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(src, /f\.auth === "key-file" && f\.path!\.trim\(\)[\s\S]{0,80}platform: session\?\.platform, path: f\.path!\.trim\(\)/);
  assert.match(src, /serverTestRows\(rows, [^;]*, keyFile\)/);
  assert.match(src, /\{row\.command && <KeyCommand command=\{row\.command\} \/>\}/);
  assert.match(src, /import \{ KeyCommand \} from "@\/components\/key-command"/);
  const command = readFileSync(new URL("../../ui/src/components/key-command.tsx", import.meta.url), "utf8");
  assert.match(command, /navigator\.clipboard\?\.writeText\(command\)/);
  assert.match(command, />명령 복사<\/Button>/);
});

test("#453 리뷰 - 연결 저장이 대상 없음으로 막히면 원인과 고칠 버튼을 그대로 보인다", () => {
  const src = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(src, /\["service-not-found", "container-not-found", "log-file-not-found", "log-permission-denied"\]\.includes\(detail\.reason\)/);
  assert.match(src, /detail: metricsHostChanged \?\? missingCopy\?\.text \?\?/);
  assert.match(src, /edit\(readFailure\.missing === "log-permission-denied" \? "sudo" : "target", 3, missingCopy\.text\)/);
});
