import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as guide from "../../ui/src/lib/deploy-guide.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import { DEPLOY_REQUEST_CONFIRM } from "../../ui/src/lib/confirm.ts";
import { DEPLOY_FORM_ID, DEPLOY_PANEL_ID, deployFormHref, openDeployForm } from "../../ui/src/lib/deploy-guide.ts";

const source = () => readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const view = (fields: Record<string, unknown>) => (deployText as any).deploymentView({ status: "succeeded", reason: "JENKINS_SUCCESS_APP_PENDING", appVerification: "앱 검증 미설정", queueId: 1, buildNumber: 2, ...fields });

test("DA-3 앱 미설정은 건너뜀으로 닫고 앱을 확인하거나 끝났다고 칠하지 않는다", () => {
  const v = view({});
  assert.equal(v.tone, "warn");
  assert.match(v.label, /앱은 확인 안 함/);
  assert.match(v.text, /확인하지 않았어요/);
  assert.equal(v.steps[4].state, "skipped");
  assert.equal(v.steps[5].state, "pending");
  const checked = view({ appVerification: "앱 자료의 커밋 일치" });
  assert.equal(checked.steps[5].state, "done");
  assert.equal(checked.tone, "ok");
});

test("DA-3 실패한 실제 단계에만 실패 표시하고 다음 단계는 비운다", () => {
  for (const [reason, index] of [["JENKINS_FAILURE", 3], ["QUEUE_CANCELLED", 2], ["TUNNEL_UNAVAILABLE", 1]] as const) {
    const v = view({ status: "failed", reason });
    assert.equal(v.steps[index].state, "failed");
    assert.ok(v.steps.slice(index + 1).every((s: any) => s.state === "pending"));
  }
  const unknown = view({ status: "unknown", reason: "POST_OUTCOME_UNKNOWN" });
  assert.notEqual(unknown.tone, "ok");
  assert.ok(unknown.steps.every((s: any) => s.state !== "done"));
});

test("DA-3 좁은 폭에 현재 단계와 막대, 원값은 상태 상자 끝 하나, 요청 전 안내 없음", () => {
  const s = source().slice(source().indexOf("export function DeploymentStatus"), source().indexOf("function useDeployReadable"));
  assert.match(s, /<DeployProgress/);
  assert.match(s, /<StatusStrip[^]*?code=\{why.code\}/);
  assert.doesNotMatch(s, /직전에|<CodeHint|appVerificationText/);
});

test("DA-4 재발급 주소는 대상을 싣고, 내부 접힘을 연 뒤 양식으로 스크롤·초점", () => {
  assert.equal(deployFormHref("prj/a", "t&a"), "#/projects/prj%2Fa?deploy=1&deployTarget=t%26a");
  const events: string[] = [];
  const panel = { tagName: "DETAILS", open: false };
  const form = { scrollIntoView() { assert.equal(panel.open, true); events.push("scroll"); }, querySelector() { return { focus() { events.push("focus"); } }; } };
  openDeployForm({ getElementById(id: string) { return (id === DEPLOY_PANEL_ID ? panel : id === DEPLOY_FORM_ID ? form : null) as any; } });
  assert.deepEqual(events, ["scroll", "focus"]);
  const s = source();
  assert.match(s, /openDeployForm\(\)/);
  assert.match(s, /addEventListener\("hashchange"/);
  assert.match(s, /id=\{DEPLOY_FORM_ID\}/);
});

test("DA-4 배포 칸에는 접힘 하나, 이유와 대상 설정의 모든 칸에 Field 이름과 오류 연결", () => {
  const s = source();
  const form = s.slice(s.indexOf("function RequestCard"), s.indexOf("function DeployProgress"));
  assert.doesNotMatch(form, /<details/);
  assert.match(form, /<Field label="배포 이유"[^]*?fieldAria/);
  assert.match(s, /validateDeployForm/);
  assert.match(s, /<details[^]*?id="deploy-panel"/);
  assert.doesNotMatch(s, /rounded-4xl|rounded-2xl/);
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (v: unknown): Node[] => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : [];
function requestHarness() {
  const states: any[] = []; let index = 0;
  const sent: unknown[] = [];
  const module = { exports: {} as Record<string, any> };
  const jsx = (type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  const names = new Proxy({}, { get: (_t, key) => key === "__esModule" ? false : String(key) });
  // 공용 Field의 aria 연결 함수 원본을 실행한다.
  const common = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
  const aria = { exports: {} as Record<string, any> };
  const ariaSource = common.slice(common.indexOf("export function fieldAria"), common.indexOf("export function Stat("));
  runInNewContext(transformSync(ariaSource, { loader: "ts", format: "cjs" }).code, { module: aria, exports: aria.exports });
  runInNewContext(transformSync(source()+"\nexport { RequestCard, TargetEditor };", { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, jsx, Fragment: "Fragment",
    require(n: string) {
      if (n === "react") return { useId: () => "request-", useRef: (v: unknown) => ({ current: v }), useEffect() {}, useState(v: any) { const k = index++; if (!(k in states)) states[k] = typeof v === "function" ? v() : v; return [states[k], (next: any) => states[k] = typeof next === "function" ? next(states[k]) : next]; } };
      if (n === "@/components/common") return { Field: "Field", fieldAria: aria.exports.fieldAria };
      if (n === "@/lib/deploy-guide") return guide;
      if (n === "@/lib/deploy-text") return deployText;
      if (n === "@/lib/empty") return empty;
      if (n === "@/lib/form-why") return formWhy;
      if (n === "@/lib/concurrent") return concurrent;
      if (n === "@/hooks/use-directory") return { useDir: () => ({ projectOf: () => ({ repos: [{ rootCommit: "root", name: "저장소" }] }) }) };
      if (n === "@/hooks/use-api") return { useApi: () => ({ data: undefined }) };
      if (n === "@/lib/api") return { enc: encodeURIComponent, post: (...args: unknown[]) => { sent.push(args); return Promise.resolve({}); } };
      return names;
    },
  });
  return { sent, render(props: Record<string, unknown>) { index=0; return module.exports.RequestCard({ projectId: "p", targets: [{ id: "t", name: "대상", enabled: true, parameters: {} }], defaultId: null, pendingTargets: new Set(), readingTargets: false, ...props }); }, validate: module.exports.validateDeployForm };
}

test("DA-4 실제 요청 양식은 대상 미리 고름·빈 이유·이름 연결, 빈 필수 칸은 POST 없이 칸 오류와 초점", async () => {
  const h = requestHarness();
  const tree = h.render({ selectedTargetId: "t" });
  const fields = nodes(tree).filter(n => n.type === "Field");
  const reason = fields.find(n => n.props.label === "배포 이유")!;
  const reasonInput = nodes(reason).find(n => n.type === "Textarea")!;
  assert.equal(reason.props.htmlFor, reasonInput.props.id);
  assert.equal(reasonInput.props.value, "");
  assert.equal(reasonInput.props["aria-required"], true);
  assert.equal(nodes(tree).find(n => n.type === "select")?.props.value, "t");
  let focused = 0;
  const bad = { id: reasonInput.props.id, disabled: false, validity: { valid: false, valueMissing: true }, focus() { focused++; } };
  await nodes(tree).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [bad] } });
  assert.equal(h.sent.length, 0);
  assert.equal(focused, 1);
  const after = nodes(h.render({ selectedTargetId: "t" })).find(n => n.type === "Field" && n.props.label === "배포 이유")!;
  assert.match(after.props.error, /필수/);
  assert.equal(nodes(after).find(n => n.type === "Textarea")?.props["aria-invalid"], true);
});

test("DA-4 확인창은 세 항목 이하이고 한 번 요청·응답 모름 규칙을 담는다", () => {
  assert.equal(DEPLOY_REQUEST_CONFIRM.body.split("\n").length, 3);
  assert.match(DEPLOY_REQUEST_CONFIRM.body, /한 번만/);
  assert.match(DEPLOY_REQUEST_CONFIRM.body, /다시 보내지 않고 '모름'/);
  assert.equal(DEPLOY_REQUEST_CONFIRM.label, "배포 요청");
});
