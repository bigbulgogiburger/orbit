// ORB-273 — 실패·막힘 이유가 4초 알림·툴팁에만 남지 않게: 대상 확인 실패는 다음 확인 전까지 대상 줄에(이유 코드만 저장),
// SLA 기한 없음 줄에 이유 + 고객사 잇기, 하트비트 무인 꺼짐·건너뜀에 이유 글 + 실행 장소 길, 변경 감지 알림 본문 첫 줄에 이유.
// (두뇌 키 거절 — 창 유지·키 칸 아래 이유 — 는 test/web/orb195-ui.test.ts 가 실제로 그려 본다.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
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
  const verify = ops.slice(ops.indexOf("export async function verifyTarget("), ops.indexOf("const secretAssignment"));
  assert.match(verify, /if \(t\.version !== version\) fail\("SETTINGS_CHANGED"\);\s+if \(t\.archived\) fail\("TARGET_ARCHIVED"\);\s+if \(t\.deleting\) fail\("TARGET_DELETING"\);[\s\S]*?try \{\s+const r = await verifyOnce\(app, id, t, personId, transport, trace, options\);\s+if \(options\.preview\) return r;\s+recordVerify\(app, id, true\);\s+app\.bus\.emit\("deploy", \{ id, projectId: t\.projectId \}\);/);
  // 실패 기록은 화면이 다시 읽게 알린다(Codex r1 MAJOR — 실패 뒤 대상 줄이 안 바뀌었다)
  assert.match(verify, /catch \(e\) \{\s+if \(!options\.preview\) \{\s+try \{ recordVerify\(app, id, false, e\); app\.bus\.emit\("deploy", \{ id, projectId: t\.projectId \}\); \} catch \{[^}]*\}\s+\}[\s\S]*?throw e;/);
  assert.match(ops, /DELETE FROM deploy_targets WHERE id=\?", id\);\n\s+run\(app\.db, "DELETE FROM deploy_verifications WHERE target_id=\?", id\);/);
  assert.match(src("web/api/deploy.ts"), /lastVerify:lastVerify\(c\.app,t\.id\)/);
});

test("ORB-273 배포 대상 줄(누구나 봄): 마지막 확인 실패 - 문장 + 자격이면 고칠 칸 · 모르는 코드도 한국어", async () => {
  const d = ui("components/deploy.tsx");
  // 확인 실패 뒤에도 목록을 다시 읽는다 — 대상 확인 단추·'이대로 다시 확인' 둘 다(Codex r1 MAJOR)
  assert.match(d, /catch\(e\)\{setChecks\(checksOf\(e\)\);reload\(\);throw e;\}/);
  assert.match(d, /catch\(e\)\{cardError\(e\);reload\(\);\}finally\{pending\.current=false;setBusy\(false\);\}/);
  assert.match(d, /const cardError=\(e:unknown\)=>\{setError\(e instanceof Error\?e\.message:/);
  assert.match(d, /연결 \{transportText\(t\.transport,sourceNames\)\} · \{t\.endpoint\} · 로그인 정보 \{loginStatus\} · job \{t\.job\}[^<]*\n[^\n]*\n\s+<\/p>\s+<LastVerifyLine t=\{t\}\/>/);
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
  assert.match(h, /o\.projects\.some\(\(c\) => !c\.unattended\.isolated && !c\.unattended\.allowLocal\)[\s\S]{0,100}\{NO_UNATTENDED_TEXT\} <NoUnattendedNext projectId=\{null\} \/>/);
  assert.doesNotMatch(h, /"무인 실행 꺼짐" : skip/, "그려지지 않는 갈래가 남았다");
  // 실제로 그려서 본다(실제 공용 줄 ListRow) - 소스에 링크 글자가 남아 있는지가 아니라 화면에 링크가 나오는지
  const { ControlRow, WakeRow } = heartbeatRows();
  const off = { id: "prj-off", name: "결제", repos: 1, watchBranches: ["main"], lead: null, unattended: { ok: false, isolated: false, allowLocal: false, reason: "" }, dockerEngine: null, currentRun: null, lastWakeAt: null, strikes: 0, cooldownUntil: null };
  const row = draw(ControlRow, { c: off, onChanged() {} });
  assert.match(row, /<button[^>]+disabled=""[^>]*>[\s\S]*?깨우기<\/button>/);
  assert.match(row, /담당이 없어서 깨울 수 없어요/);
  const noRepo = draw(ControlRow, { c: { ...off, repos: 0, lead: { id: "agt-lead" } }, onChanged() {} });
  assert.match(noRepo, /<button[^>]+disabled=""[^>]*>[\s\S]*?깨우기<\/button>/);
  assert.match(noRepo, /저장소가 없어서 깨울 수 없어요/);
  assert.doesNotMatch(row, /<a href="#\/exec"/, "모든 프로젝트가 쓰는 실행 환경 링크는 위 안내에 한 번만");
  assert.match(h, /showEnvironment && <a href="#\/exec"[^>]*>실행 환경<\/a>/);
  assert.match(row, /<a href="#\/projects\/prj-off"[^>]*>무인 실행 허용 요청<\/a>/, "프로젝트 줄에 그 프로젝트의 무인 실행 허용 요청 길이 없다");
  assert.doesNotMatch(draw(ControlRow, { c: { ...off, unattended: { ...off.unattended, isolated: true }, dockerEngine: true }, onChanged() {} }), /무인 실행 허용 요청/, "격리 실행 환경이 있는데 요청 길을 보인다");
  // 건너뛴 깨움(no_isolated_executor): 이유 글과 같은 길이 펼치지 않아도(details 밖) 보인다
  const skipped = { id: "wk-1", agentId: null, projectId: "prj-off", source: "commit", work: "check", reason: "새 커밋", status: "skipped", coalesced: 0, runId: null, skipReason: "no_isolated_executor", outcome: null, error: null, attempt: 1, trigger: "auto", at: new Date().toISOString() };
  const visible = draw(WakeRow, { w: skipped }).replace(/<details[\s\S]*?<\/details>/g, "");
  assert.match(visible, /무인 실행 조건이 없어 건너뛰었어요/); // ORB-432 F4: 무인 실행 조건 한 문장 + 다음 행동
  assert.match(visible, /<a href="#\/exec"[^>]*>실행 환경<\/a>/);
  assert.match(visible, /<a href="#\/projects\/prj-off"[^>]*>무인 실행 허용 요청<\/a>/, "건너뛴 깨움에 같은 길이 없다");
  assert.match(src("heartbeat/reconcile.ts"), /body: `\$\{adm\.reason\}\\n\$\{t\.branch\} 에 새 커밋/);
});

/** 하트비트 화면의 줄 부품을 실제 공용 줄(ListRow)로 서버 렌더한다 - 네트워크·디렉터리·권한만 대역(bm-o3-render 와 같은 방식). */
const uiReq = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = uiReq("react");
const { renderToStaticMarkup } = uiReq("react-dom/server");
const draw = (component: unknown, props: Record<string, unknown>): string => renderToStaticMarkup(React.createElement(component, props)).replaceAll("<!-- -->", "");
function heartbeatRows(): Record<string, any> {
  const el = React.createElement;
  const tone = ({ tone, children }: any) => el("span", { "data-tone": tone }, children);
  const hint = ({ code }: any) => (code ? el("code", null, code) : null);
  const frame = ui("components/common.tsx");
  const commonModule = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`import { Children, isValidElement } from 'react';
const cn = (...a) => a.flat(9).filter((x) => typeof x === 'string' && x !== '').join(' ');
const Tone = globalThis.tone; const CodeHint = globalThis.hint; const Shimmer = () => null;
${frame.slice(frame.indexOf("// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362)"))}`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, { module: commonModule, exports: commonModule.exports, require: uiReq, tone, hint });
  const common = new Proxy<Record<string, any>>({
    ...commonModule.exports, Tone: tone, CodeHint: hint,
    StateBadge: ({ k, table }: any) => el("span", { "data-state": k }, table?.[k]?.text ?? k),
    IdChip: ({ id }: any) => el("code", null, id),
    Why: ({ why }: any) => why ? el("p", null, why) : null,
  }, { get: (t, k) => (k in t ? t[k as string] : () => null) });
  const button = ({ children, asChild, ...p }: any) => (asChild ? children : el("button", { disabled: p.disabled, "aria-label": p["aria-label"] }, children));
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`${ui("pages/heartbeat.tsx")}\nexport { ControlRow, WakeRow };`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module, exports: module.exports,
    require(id: string) {
      if (id === "@/components/common") return common;
      if (id.startsWith("@/components/ui/")) return new Proxy({}, { get: () => button });
      if (id === "@/hooks/use-directory") return { useDir: () => ({ projectOf: () => undefined, agentOf: () => undefined }) };
      if (id === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null, projectsFor: () => [] }) };
      if (id === "@/hooks/use-api") return { useApi: () => ({ data: undefined, error: null, reload() {} }) };
      if (id === "@/lib/store") return { sessionStore: {}, useStore: () => null, bumpChange() {} };
      if (id.startsWith("@/lib/")) return uiReq(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      return uiReq(id);
    },
  });
  return module.exports;
}
