// ORB-273 - 실패·막힘 이유가 4초 알림·툴팁에만 남지 않게: 대상 확인 실패는 다음 확인 전까지 대상 줄에(이유 코드만 저장),
// SLA 기한 없음 줄에 이유 + 고객사 잇기, 하트비트 무인 꺼짐·건너뜀에 이유 글 + 실행 장소 길, 변경 감지 알림 본문 첫 줄에 이유.
// (두뇌 키 거절 - 창 유지·키 칸 아래 이유 - 는 test/web/orb195-ui.test.ts 가 실제로 그려 본다.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { openDb } from "../../src/core/db.ts";
import { makeApp } from "../../src/core/app.ts";
import { verifyTarget } from "../../src/deploy/operations.ts";
import { ensureDeploy, getTarget, lastVerify, recordVerify, saveTarget, type LastVerify } from "../../src/deploy/store.ts";
import { world } from "../deploy/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
test.after(cleanup);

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

test("ORB-273 대상 확인 성패는 기록과 새로 읽기 신호에 남고, 사전 거절과 미리보기에는 남지 않아요", async () => {
  const { app, owner, project, target: { id, version }, transport, state, close } = await world();
  const notifications: (LastVerify | null)[] = [];
  const unsubscribe = app.bus.on(event => {
    if (event.topic === "deploy" && event.id === id && event.projectId === project.id) {
      notifications.push(lastVerify(app, id));
    }
  });
  try {
    const initial = lastVerify(app, id);
    assert.ok(initial?.ok);
    const draft = { ...getTarget(app, id), enabled: false, configHash: null };
    saveTarget(app, draft);
    const verify = (options?: Parameters<typeof verifyTarget>[5]) => verifyTarget(app, id, version, owner.id, transport, options);
    const gets = state.gets;
    const rejectBeforeVerify = async (version: number, message: string) => {
      notifications.length = 0;
      await assert.rejects(verifyTarget(app, id, version, owner.id, transport), { code: "HOLD", message });
      assert.deepEqual(lastVerify(app, id), initial);
      assert.deepEqual(notifications, []);
    };
    await rejectBeforeVerify(version - 1, "SETTINGS_CHANGED");
    saveTarget(app, { ...draft, archived: true });
    await rejectBeforeVerify(version, "TARGET_ARCHIVED");
    saveTarget(app, { ...draft, deleting: true });
    await rejectBeforeVerify(version, "TARGET_DELETING");
    saveTarget(app, draft);
    assert.equal(state.gets, gets);
    notifications.length = 0;

    state.configStatus = 401;
    const authFailure = { code: "HOLD", message: "AUTH_REJECTED" };
    await assert.rejects(verify({ preview: true }), authFailure);
    assert.deepEqual(lastVerify(app, id), initial);
    assert.deepEqual(notifications, []);
    await assert.rejects(verify(), authFailure);
    const failed = lastVerify(app, id);
    assert.deepEqual(failed, { at: failed?.at, ok: false, reason: "AUTH_REJECTED" });
    assert.deepEqual(notifications, [failed], "실패 기록을 저장한 뒤 다시 읽게 알린다");
    const ws = await serve(app);
    const api = client(ws, await login(app, ws, owner.id));
    const listed = await api.get("/api/deploy/targets?projectId=" + project.id);
    assert.equal(listed.status, 200);
    const rows = (listed.json as { targets: { id: string; lastVerify: LastVerify | null }[] }).targets;
    assert.deepEqual(rows.find(row => row.id === id)?.lastVerify, failed);

    state.configStatus = 200;
    const preview = await verify({ preview: true });
    assert.deepEqual(getTarget(app, id), draft);
    assert.deepEqual(lastVerify(app, id), failed);
    assert.deepEqual(notifications, [failed]);
    const configHash = preview.verification.configHash;
    assert.ok(configHash);
    const staleHash = "sha256:" + "0".repeat(64);
    assert.notEqual(staleHash, configHash);
    await assert.rejects(verify({ expectedConfigHash: staleHash }), { code: "HOLD", message: "STALE_JOB_CONFIG" });
    const stale = lastVerify(app, id);
    assert.deepEqual(stale, { at: stale?.at, ok: false, reason: "STALE_JOB_CONFIG" });
    assert.deepEqual(getTarget(app, id), draft);
    assert.deepEqual(notifications, [failed, stale]);
    const final = await verify({ expectedConfigHash: configHash });
    assert.equal(final.enabled, true);
    assert.equal(final.version, version + 1);
    const success = lastVerify(app, id);
    assert.deepEqual(success, { at: success?.at, ok: true, reason: "" });
    assert.deepEqual(notifications.at(-1), success, "성공 기록을 저장한 뒤 다시 읽게 알린다");
    assert.equal(state.posts, 0);

    const deleted = await api.del("/api/deploy/targets/" + id + "?version=" + final.version);
    assert.equal(deleted.status, 200);
    assert.equal(lastVerify(app, id), null);
    assert.throws(() => getTarget(app, id), { code: "NOT_FOUND" });
  } finally {
    unsubscribe();
    await close();
  }
});

test("ORB-273 배포 대상 줄(누구나 봄): 마지막 확인 실패 - 문장 + 자격이면 고칠 칸 · 모르는 코드도 한국어", async () => {
  const d = ui("components/deploy.tsx");
  // 확인 실패 뒤에도 목록을 다시 읽는다 - 대상 확인 버튼·'이대로 다시 확인' 둘 다(Codex r1 MAJOR)
  assert.match(d, /catch\(e\)\{setChecks\(checksOf\(e\)\);reload\(\);throw e;\}/);
  assert.match(d, /catch\(e\)\{cardError\(e\);reload\(\);\}finally\{pending\.current=false;setBusy\(false\);\}/);
  assert.match(d, /const cardError=\(e:unknown\)=>\{setError\(follow&&commitChanged\(e\)\?FOLLOW_COMMIT_MOVED_TEXT:e instanceof Error\?e\.message:/); // 리뷰 C: 이어서 배포 409 만 다음 길 글로
  assert.match(d, /<p>연결 \{transportText\(t\.transport,sourceNames\)\} · 로그인 정보 \{loginStatus\}<\/p>\s+<p>연결 주소 \{t\.endpoint\}<\/p>\s+<p>Jenkins job \{t\.job\}<\/p>\s+\{confirmed&&<p>마지막 확인[^\n]*\n\s+<\/div>\s+<LastVerifyLine t=\{t\}\/>/);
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
  // 고객사 탭으로 가며 이 요청의 프로젝트를 실어 보낸다(ORB-292 S49 - 잇기 칸이 그 프로젝트를 골라 둔다)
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
      if (id === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (id === "@/hooks/use-api") return { useApi: () => ({ data: undefined, error: null, reload() {} }) };
      if (id === "@/lib/store") return { sessionStore: {}, useStore: () => null, bumpChange() {} };
      if (id.startsWith("@/lib/")) return uiReq(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      return uiReq(id);
    },
  });
  return module.exports;
}
