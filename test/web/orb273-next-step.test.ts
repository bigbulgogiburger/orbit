// ORB-273 — 실패·막힘 이유가 4초 알림·툴팁에만 남지 않게: 대상 확인 실패는 다음 확인 전까지 대상 줄에(이유 코드만 저장),
// SLA 기한 없음 줄에 이유 + 고객사 잇기, 하트비트 무인 꺼짐·건너뜀에 이유 글 + 실행 장소 길, 변경 감지 알림 본문 첫 줄에 이유.
// (두뇌 키 거절 — 창 유지·키 칸 아래 이유 — 는 test/web/orb195-ui.test.ts 가 실제로 그려 본다.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { openDb } from "../../src/core/db.ts";
import { makeApp } from "../../src/core/app.ts";
import { ensureDeploy, lastVerify, recordVerify } from "../../src/deploy/store.ts";
import { tmp, cleanupAll } from "../runner/helpers.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
test.after(cleanupAll);

test("ORB-273 마지막 대상 확인: 실패 이유는 코드만 남고(원문·비밀 없음) 다음 확인이 덮는다", () => {
  const app = makeApp({ home: tmp("orb273-"), db: openDb(":memory:") });
  ensureDeploy(app);
  assert.equal(lastVerify(app, "dpt-1"), null);
  recordVerify(app, "dpt-1", false, new Error("AUTH_REJECTED: Jenkins 가 받아들이지 않았어요 (Authorization: Basic c2VjcmV0)"));
  assert.deepEqual({ ...lastVerify(app, "dpt-1")!, at: "" }, { at: "", ok: false, reason: "AUTH_REJECTED" });
  recordVerify(app, "dpt-1", false, new Error("connect ECONNREFUSED 10.0.0.1:8080 token=abc"));
  assert.equal(lastVerify(app, "dpt-1")!.reason, "VERIFY_FAILED", "코드가 아닌 원문은 남기지 않는다");
  recordVerify(app, "dpt-1", true);
  assert.deepEqual([lastVerify(app, "dpt-1")!.ok, lastVerify(app, "dpt-1")!.reason], [true, ""]);
  const db = JSON.stringify(app.db.prepare("SELECT * FROM deploy_verifications").all());
  assert.doesNotMatch(db, /c2VjcmV0|token=abc|ECONNREFUSED/);
  app.db.close();
});

test("ORB-273 서버 연결: 대상 확인 성패를 기록(버전·꺼짐 거절 전에는 기록 안 함) · 목록 API 에 lastVerify · 대상 지우면 같이 지움", () => {
  const ops = src("deploy/operations.ts");
  assert.match(ops, /if \(t\.deleting\) fail\("TARGET_DELETING"\);\n[^\n]*\n\s+try \{\n\s+const r = await verifyOnce\(app, id, t, personId, transport\);\n\s+recordVerify\(app, id, true\);\n\s+app\.bus\.emit\("deploy", \{ id, projectId: t\.projectId \}\);/);
  // 실패 기록은 화면이 다시 읽게 알린다(Codex r1 MAJOR — 실패 뒤 대상 줄이 안 바뀌었다)
  assert.match(ops, /catch \(e\) \{\n\s+try \{ recordVerify\(app, id, false, e\); app\.bus\.emit\("deploy", \{ id, projectId: t\.projectId \}\); \} catch \{[^}]*\}\n\s+throw e;/);
  assert.match(ops, /DELETE FROM deploy_targets WHERE id=\?", id\);\n\s+run\(app\.db, "DELETE FROM deploy_verifications WHERE target_id=\?", id\);/);
  assert.match(src("web/api/deploy.ts"), /lastVerify:lastVerify\(c\.app,t\.id\)/);
});

test("ORB-273 배포 대상 줄(누구나 봄): 마지막 확인 실패 - 문장 + 자격이면 고칠 칸 · 모르는 코드도 한국어", async () => {
  const d = ui("components/deploy.tsx");
  // 확인 실패 뒤에도 목록을 다시 읽는다 — 대상 확인 단추·'이대로 다시 확인' 둘 다(Codex r1 MAJOR)
  assert.match(d, /catch\(e\)\{setChecks\(checksOf\(e\)\);reload\(\);throw e;\}/);
  assert.match(d, /catch\(e\)\{cardError\(e\);reload\(\);\}finally\{pending\.current=false;setBusy\(false\);\}/);
  assert.match(d, /const cardError=\(e:unknown\)=>\{setError\(e instanceof Error\?e\.message:/);
  assert.match(d, /<p className="text-xs break-keep \[overflow-wrap:anywhere\]">\{t\.endpoint\} · \{t\.job\} · \{transportText\(t\.transport,sourceNames\)\}<\/p>\n\s+<LastVerifyLine t=\{t\}\/>/);
  assert.match(d, /function LastVerifyLine[\s\S]{0,300}마지막 확인 실패 - \{fail\.text\}/);
  // 순수 함수만 떼어 실제로 부른다(React 없이)
  const fnSrc = /export function verifyFailLine[\s\S]*?\n\}\n/.exec(d)?.[0];
  const constSrc = /const VERIFY_FAILED_TEXT="[^"]+";/.exec(d)?.[0];
  assert.ok(fnSrc && constSrc, "verifyFailLine 을 찾지 못했다");
  const body = `${constSrc}\n${fnSrc}`;
  const { deployErrorText } = await import("../../ui/src/lib/deploy-text.ts");
  const js = (await import("esbuild")).transformSync(body.replace("export function", "function") + "\nreturn verifyFailLine;", { loader: "ts" }).code;
  const fn = new Function("deployErrorText", js)(deployErrorText) as (v: unknown) => { text: string; fix: string } | null;
  assert.equal(fn(null), null);
  assert.equal(fn({ ok: true, reason: "" }), null);
  const auth = fn({ ok: false, reason: "AUTH_REJECTED" })!;
  assert.match(auth.text, /사용자 이름이나 토큰을 받아들이지 않았어요/);
  assert.match(auth.fix, /사용자 이름·토큰 칸/);
  const unknown = fn({ ok: false, reason: "VERIFY_FAILED" })!;
  assert.doesNotMatch(unknown.text, /VERIFY_FAILED/);
  assert.match(unknown.text, /대상 확인을 마치지 못했어요/);
});

test("ORB-273 SLA 기한 없음 줄: 이유 + 「고객사에 잇기」(고객사 없음) / 「고객사 SLA 정책 정하기」(정책 없음)", async () => {
  const s = ui("pages/sism.tsx");
  // 고객사 탭으로 가며 이 요청의 프로젝트를 실어 보낸다(ORB-292 S49 — 잇기 칸이 그 프로젝트를 골라 둔다)
  assert.match(s, /\{noSlaWhy\(r\) && <p>\{noSlaWhy\(r\)\} <a href=\{`#\/sism\?tab=customers\$\{r\.projectId \? `&project=\$\{enc\(r\.projectId\)\}` : ""\}`\}[^>]*>\{r\.customerName === null \? "고객사 연결" : "고객사 SLA 정책 정하기"\}/);
  const fn = /export function noSlaWhy[\s\S]*?\n\}/.exec(s)![0];
  const js = (await import("esbuild")).transformSync(fn.replace("export function", "function") + "\nreturn noSlaWhy;", { loader: "ts" }).code;
  const noSlaWhy = new Function(js)() as (r: unknown) => string | null;
  assert.match(noSlaWhy({ respond: "none", resolve: "none", customerName: null })!, /고객사에 연결하지 않은 프로젝트라/);
  assert.match(noSlaWhy({ respond: "none", resolve: "none", customerName: "가나" })!, /SLA 정책이 없거나/);
  assert.equal(noSlaWhy({ respond: "ok", resolve: "none", customerName: null }), null);
});

test("ORB-273 하트비트: 무인 꺼짐 이유는 글(title 아님) + 「실행 환경」·「무인 실행 허용 요청」, 건너뜀(no_isolated_executor)에도 같은 길 · 알림 본문 첫 줄이 이유", () => {
  const h = ui("pages/heartbeat.tsx");
  assert.doesNotMatch(h, /<Tone tone=\{u\.tone\} title=\{c\.unattended\.reason\}>/, "이유가 툴팁에만");
  assert.match(h, /!c\.unattended\.isolated && !c\.unattended\.allowLocal && \([\s\S]{0,200}\{NO_UNATTENDED_TEXT\} <NoUnattendedNext projectId=\{c\.id\} \/>/);
  assert.match(h, /<a href="#\/exec"[^>]*>실행 환경<\/a>/);
  assert.match(h, /href=\{`#\/projects\/\$\{enc\(projectId\)\}`\}[^>]*>무인 실행 허용 요청<\/a>/);
  assert.match(h, /w\.skipReason === "no_isolated_executor" && \([\s\S]{0,80}<NoUnattendedNext projectId=\{w\.projectId\} \/>/);
  assert.match(src("heartbeat/reconcile.ts"), /body: `\$\{adm\.reason\}\\n\$\{t\.branch\} 에 새 커밋/);
});
