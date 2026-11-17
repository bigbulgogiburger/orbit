import assert from "node:assert/strict";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { emptyRun } from "../../src/brains/index.ts";
import { writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import { mustHold } from "../../src/brains/types.ts";
import { createVault, VAULT_FAIL_HOLD_MS } from "../../src/vault/index.ts";
import { HTTP_OF } from "../../src/core/errors.ts";
import { tmpDir, cleanupDirs } from "../brains/helpers.ts";
after(cleanupDirs);
// 이번 수정은 이유 글자뿐이다. 실제 이유 분기를 실행해 OS 파일 감시(#212)와 분리한다.
const source = readFileSync(new URL("../../src/brains/readonly-probe.ts", import.meta.url), "utf8").split("\n");
const at = source.findIndex(l => l.includes("if (mustHold(r)) reasons.push"));
assert.ok(at >= 0);
function reasons(outcome: "completed" | "failed", providerStopped: true | "unknown") {
 const result: { code: string; message: string }[] = [];
 runInNewContext(source.slice(at, at + 2).join("\n"), { r: { ...emptyRun(outcome, ""), error: null, providerStopped }, reasons: result, evidence: [], mustHold, writeAttemptDenied });
 return result;
}
test("completed+중단 확인 불가의 실제 이유 분기는 모순 없는 설명", () => { const r = reasons("completed", "unknown"); assert.equal(r[0]!.code, "brain"); assert.match(r[0]!.message, /실행은 끝났지만.*멈췄는지 확인하지 못/); assert.doesNotMatch(r[0]!.message, /끝까지 돌지 않았다/); });
test("실패 실행의 실제 이유 분기는 실패 outcome 유지", () => assert.match(reasons("failed", true)[0]!.message, /failed/));
test("정상 종료도 쓰기 거부 증거 없으면 no-attempt", () => assert.equal(reasons("completed", true)[0]!.code, "no-attempt"));
test("mustHold의 completed+unknown 규칙 그대로", () => assert.equal(mustHold({ ...emptyRun("completed", ""), providerStopped: "unknown" }), true));
const vault = (run: Parameters<typeof createVault>[0]["run"], now?: () => number) => createVault({ home: tmpDir("orb208-vault-"), platform: "linux", env: {}, find: () => "fake-secret-tool", run, now });
test("시크릿 저장소 도구 없음은 설치·대체 인증 안내", async () => { const v = createVault({ home: tmpDir("orb208-missing-"), platform: "linux", find: () => null }); const r = await v.status(); assert.equal(r.ok, false); if (!r.ok) assert.match(r.reason, /도구.*찾지 못|설치/); await assert.rejects(v.set("a", "fake-value"), /도구.*찾지 못|설치/); });
test("시간 초과처럼 -1 실패면 도구 없음으로 단정하지 않음", async () => { const v = vault(async () => ({ code: -1, stdout: "", stderr: "" })); const r = await v.status(); assert.equal(r.ok, false); if (!r.ok) { assert.match(r.reason, /응답이 늦거나 잠겨/); assert.doesNotMatch(r.reason, /설치|찾지 못/); } });
test("값·stdout·stderr는 실패 오류에 없음", async () => { let n = 0; const secret = "fake-private-value-208"; const v = vault(async () => ({ code: n++ === 0 ? 0 : -1, stdout: secret, stderr: secret })); await assert.rejects(v.set("a", secret), (e: Error) => /잠시 뒤/.test(e.message) && !e.message.includes(secret)); });
test("실패한 시크릿 저장소는 30초 동안 새 호출 없음", async () => { let n = 0; let t = 100; const v = vault(async () => { n++; return { code: -1, stdout: "", stderr: "" }; }, () => t); await v.status(); t += VAULT_FAIL_HOLD_MS - 1; await v.status(); await assert.rejects(v.get("a")); assert.equal(n, 1); });
test("닫힘 시간이 지나면 자기 시험으로 회복", async () => { let t = 100; let n = 0; const v = vault(async () => ({ code: n++ === 0 ? -1 : 0, stdout: "", stderr: "" }), () => t); await v.status(); t += VAULT_FAIL_HOLD_MS + 1; assert.equal((await v.status()).ok, true); });
test("503과 15초 제한은 유지", () => { assert.equal(HTTP_OF.UNAVAILABLE, 503); assert.match(readFileSync(new URL("../../src/vault/index.ts", import.meta.url), "utf8"), /timeout: 15_000/); });
