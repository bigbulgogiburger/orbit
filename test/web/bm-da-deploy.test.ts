import assert from "node:assert/strict";
import * as deployWizard from "../../ui/src/lib/deploy-wizard.ts";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as guide from "../../ui/src/lib/deploy-guide.ts";
import * as deployRulesHelp from "../../ui/src/lib/deploy-rules-help.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import { branchName } from "../../ui/src/lib/merge-gate.ts";
import * as confirmText from "../../ui/src/lib/confirm.ts";
import { DEPLOY_REQUEST_CONFIRM } from "../../ui/src/lib/confirm.ts";
import { fieldAria } from "../helpers/field-mock.ts";
import { apiHarness } from "../helpers/use-api-mock.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import { DEPLOY_FORM_ID, deployFormHref, openDeployForm } from "../../ui/src/lib/deploy-guide.ts";
import { TARGET_STATE } from "../../ui/src/lib/labels.ts";
import { parseSpec } from "../../src/deploy/store.ts";
import { parameters } from "../../src/deploy/card.ts";
import type { Target } from "../../src/deploy/types.ts";

const source = () => readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const view = (fields: Record<string, unknown>) => (deployText as any).deploymentView({ status: "succeeded", reason: "JENKINS_SUCCESS_APP_PENDING", appVerification: "앱 검증 미설정", queueId: 1, buildNumber: 2, ...fields });

test("DA-3 앱 미설정은 건너뛴 뒤 흐름을 마치고 확인 수에 앱을 넣지 않는다", () => {
  const v = view({});
  assert.equal(v.tone, "warn");
  assert.match(v.label, /앱은 확인 안 함/);
  assert.match(v.text, /확인하지 않았어요/);
  assert.equal(v.steps[4].state, "skipped");
  assert.equal(v.steps[5].state, "done");
  assert.equal(v.steps[5].label, "끝 · 앱 확인 안 함");
  assert.equal(v.moving, false);
  assert.equal(v.steps.filter((step: deployText.DeployStep) => step.state === "done").length, 5);
  const checked = view({ appVerification: "앱 자료의 커밋 일치" });
  assert.equal(checked.steps[5].state, "done");
  assert.equal(checked.tone, "ok");
  const pending = view({ appVerification: "앱 검증 대기" });
  assert.match(pending.label, /대기/);
  assert.equal(pending.steps[4].state, "current");
  assert.equal(pending.moving, true);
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
  assert.match(s, /<StatusStrip[^]*?code=\{view\.calm\?undefined:why\.code\}/);
  assert.equal(s.split("why.code").length - 1, 1, "원값을 두는 곳이 상태 상자 끝 하나가 아니다");
  assert.doesNotMatch(s, /직전에|<CodeHint|appVerificationText/);
});

test("DA-4 재발급 주소는 대상을 싣고, 카드 받는 양식 접힘을 편 뒤 양식으로 스크롤·첫 칸 초점", () => {
  assert.equal(deployFormHref("prj/a", "t&a"), "#/projects/prj%2Fa?deploy=1&deployTarget=t%26a");
  const events: string[] = [];
  const form = { tagName: "DETAILS", open: false, scrollIntoView() { assert.equal(form.open, true, "접힘을 펴기 전에 굴렸다"); events.push("scroll"); }, querySelector(sel: string) { return sel === "summary" ? null : { focus() { assert.equal(form.open, true); events.push("focus"); } }; } };
  openDeployForm({ getElementById(id: string) { return (id === DEPLOY_FORM_ID ? form : null) as any; } });
  assert.deepEqual(events, ["scroll", "focus"]);
  // 칸이 없으면(먼저 할 일만 있는 칸) 접힘 제목이나 그 칸 자체에 초점 - 아무 데도 안 가는 일이 없다
  const need = { tagName: "DIV", scrollIntoView() { events.push("scroll2"); }, querySelector: () => null, focus() { events.push("need"); } };
  openDeployForm({ getElementById(id: string) { return (id === DEPLOY_FORM_ID ? need : null) as any; } });
  assert.deepEqual(events.slice(2), ["scroll2", "need"]);
  // 양식이 아예 없으면(결정 권한 없음·켜진 대상 없음) 배포 칸으로라도 간다 - 「배포」·「배포 칸으로」가 헛누름이 되지 않게
  const panel = { tagName: "SECTION", scrollIntoView() { events.push("panel"); }, querySelector: () => null, focus() {} };
  openDeployForm({ getElementById(id: string) { return (id === "deploy-panel" ? panel : null) as any; } });
  assert.deepEqual(events.slice(4), ["panel"]);
  const s = source();
  assert.match(s, /openDeployForm\(\)/);
  assert.match(s, /addEventListener\("hashchange"/);
  assert.match(s, /<details id=\{follow\?undefined:DEPLOY_FORM_ID\}/);
});

test("DA-4 배포 칸은 접지 않고 카드 받는 양식만 접는다, 이유와 대상 설정의 모든 칸에 Field 이름과 오류 연결", () => {
  const s = source();
  const panel = s.slice(s.indexOf("export function DeployPanel"), s.indexOf("export function DeployApproval"));
  assert.match(panel, /return <Section id="deploy-panel" title=\{settings\?"배포 대상":"배포"\} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요\." action=\{addHead\}>/); // 부제(적용된 카드로 한 번만)는 기준선 그대로 둔다(리뷰 3차)
  assert.doesNotMatch(panel, /<details id="deploy-panel"|<summary[^>]*>배포 카드 받기/, "배포 칸 전체가 다시 접혔다");
  const form = s.slice(s.indexOf("function RequestCard"), s.indexOf("function DeployProgress"));
  assert.equal(form.match(/<details/g)?.length, 1, "카드 받는 양식의 접힘은 하나");
  assert.match(form, /<summary[^>]*>배포 카드 받기</);
  assert.match(form, /<Field label="배포 이유"[^]*?fieldAria/);
  assert.match(s, /validateDeployForm/);
  assert.doesNotMatch(s, /rounded-4xl|rounded-2xl/);
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (v: unknown): Node[] => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : [];
function requestHarness(queries: Record<string, unknown> = {}, apiError?: ApiError, route?: { hash: string; settings: Set<string> }) {
  let states: any[] = [], index = 0;
  const shortcutStates = new Map<string, any[]>();
  const effects: (() => void)[] = [];
  const sent: unknown[] = [];
  const focused: string[] = [];
  const module = { exports: {} as Record<string, any> };
  const jsx = (type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  const names = new Proxy({}, { get: (_t, key) => key === "__esModule" ? false : String(key) });
  runInNewContext(transformSync(source()+"\nexport { RequestCard, TargetEditor };", { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, jsx, Fragment: "Fragment", URLSearchParams, Error, // ORB-434: 시험이 던진 ApiError 도 화면의 e instanceof Error 를 지나요
    location: { hash: route?.hash ?? "" }, window: { addEventListener() {}, removeEventListener() {} },
    document: { getElementById: (id: string) => !route || route.settings.has(id) ? ({ focus: () => focused.push(id) }) : null },
    require(n: string) {
      if (n === "react") return { useId: () => "request-", useRef: (v: unknown) => ({ current: v }),
        useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
        useEffect(run: () => void, deps: readonly unknown[]) {
          if (!route) return;
          const previous = states[index];
          states[index++] = deps;
          if (!previous || deps.some((v, i) => !Object.is(v, previous[i]))) effects.push(run);
        },
        useState(v: any) { const slots = states, k = index++; if (!(k in slots)) slots[k] = typeof v === "function" ? v() : v; return [slots[k], (next: any) => slots[k] = typeof next === "function" ? next(slots[k]) : next]; } };
      if (n === "@/lib/focus-section") return { focusSection: (id: string) => { focused.push(id); } };
      if (n === "@/components/common") return new Proxy({ Field: "Field", fieldAria } as Record<string, unknown>, { get: (t, k) => k === "__esModule" ? false : t[String(k)] ?? String(k) });
      if (n === "@/lib/store") return { useStore: () => ({ person: { id: "owner", role: "owner" } }), bumpChange() {}, sessionStore: {} };
      if (n === "@/lib/deploy-guide") return guide;
      if (n === "@/lib/deploy-wizard") return deployWizard;
      if (n === "@/lib/deploy-text") return deployText;
      if (n === "@/components/card-body") {
        const body = { exports: {} };
        const src = readFileSync(new URL("../../ui/src/components/card-body.tsx", import.meta.url), "utf8");
        runInNewContext(transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
          module: body, exports: body.exports, jsx, Fragment: "Fragment",
          require: (path: string) => path === "@/lib/card-text" ? cardText : path === "@/lib/format" ? format : names,
        });
        return body.exports;
      }
      if (n === "@/lib/deploy-rules-help") return deployRulesHelp;
      if (n === "@/lib/merge-gate") return { branchName };
      if (n === "@/lib/empty") return empty;
      if (n === "@/lib/form-why") return formWhy;
      if (n === "@/components/connect-paste") return {
        useConnectPaste: () => ({ bind: () => ({}), guard: () => false, edit() {}, reset() {} }),
        ConnectPastePreview: "ConnectPastePreview",
      }; // The ORB-431 render tests drive clipboard and blur events with the real component.
      if (n === "@/lib/paste-connect") return { hasJenkinsCredentials: () => false };
      if (n === "@/lib/concurrent") return concurrent;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/labels") return { TARGET_STATE }; // #436 걷기 8 의 7: 옛 목록 줄의 '그때 상태' 글
      if (n === "@/lib/confirm") return confirmText; // F6 D7-4: SecretInput 을 펼쳐 그릴 때 확인 창 글이 필요해요
      if (n === "@/hooks/use-directory") return { useDir: () => ({ projectOf: () => ({ repos: [{ rootCommit: "root", name: "저장소" }] }) }) };
      if (n === "@/hooks/use-api") return { useApi: (path: string | null) => (path !== null && queries[path]) || { data: undefined, reload() {} } };
      if (n === "@/lib/api") return {
        ApiError, enc: encodeURIComponent,
        post: (...args: unknown[]) => { sent.push(args); return Promise.resolve(queries[`POST ${String(args[0])}`] ?? {}); },
        api: async (...args: unknown[]) => { sent.push(args); if (apiError) throw apiError; return {}; },
      };
      return names;
    },
  });
  return {
    sent, focused, validate: module.exports.validateDeployForm,
    render(props: Record<string, unknown>) { index=0; return module.exports.RequestCard({ projectId: "p", targets: [{ id: "t", name: "대상", enabled: true, parameters: {} }], defaultId: null, pendingTargets: new Set(), readingTargets: false, ...props }); },
    renderTarget(props: Record<string, unknown> = {}) { index=0; return module.exports.TargetEditor({ projectId: "p", reload() {}, target: { id: "t", version: 1, transport: { kind: "https" }, parameters: {} }, ...props }); },
    renderPanel(props: Record<string, unknown> = {}) {
      index=0;
      const tree = module.exports.DeployPanel({ projectId: "p", ...props });
      for (const run of effects.splice(0)) run();
      return tree;
    },
    renderFollow(props: Record<string, unknown> = {}) {
      index=0;
      const tree = module.exports.FollowOnDeploy({ projectId: "p", root: "root", targetRef: "refs/heads/main", commit: "merged", pushed: true, ...props });
      const expand = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(expand);
        if (!v || typeof v !== "object" || !("children" in v)) return v;
        const node = v as Node;
        if (!fn(node, "FixedFollowCard")) return { ...node, children: node.children.map(expand) };
        const parent = states, previousIndex = index, key = String(node.props.key);
        index = 0;
        states = shortcutStates.get(key) ?? [];
        shortcutStates.set(key, states);
        try { return (node.type as (props: unknown) => unknown)(node.props); }
        finally { states = parent; index = previousIndex; }
      };
      return expand(tree);
    },
  };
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
  assert.equal(nodes(tree).find(n => n.type === "NativeSelect")?.props.value, "t");
  let focused = 0;
  const bad = { id: reasonInput.props.id, disabled: false, validity: { valid: false, valueMissing: true }, focus() { focused++; } };
  await nodes(tree).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [bad] } });
  assert.equal(h.sent.length, 0);
  assert.equal(focused, 1);
  const after = nodes(h.render({ selectedTargetId: "t" })).find(n => n.type === "Field" && n.props.label === "배포 이유")!;
  assert.match(after.props.error, /필수/);
  assert.equal(nodes(after).find(n => n.type === "Textarea")?.props["aria-invalid"], true);
});

const fn = (n: Node, name: string) => typeof n.type === "function" && n.type.name === name;

test("FIN4 S3 1: merge 뒤 발급된 배포 카드는 새 글을 그리고 결정에는 원래 카드를 넘겨요", async () => {
  const reason = "배포 이유의 첫 줄\n`원문`과 2026-11-25T00:00:00Z";
  const evidence = "같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):\n검사 1건(통과 1, 실패 0, 미실행 0, 모름 0)\nAI 리뷰 1건(실패·중단·미실행 0, 지적 0건, 지적 없음도 승인이 아니에요)\n적용된 머지 결정 기록 1건(승인 1, 거절 0, 그 밖 0; 과거 자료, 현재 효력은 다시 확인해야 해요)\n추가 자료: 요청자가 쓴 줄";
  const body = `프로젝트: 예시\n대상: 시험\n연결 방식: HTTPS\n고정 커밋: abc\n고정 tree: def\n\n보낼 파라미터 전문(비밀 없음):\nNOTE = "값"\n\n이유(자료): ${reason}\n증거와 미확인 항목(미검증 자료): ${evidence}\n\n기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.\nconfig.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요.`;
  const card = Object.freeze({ id: "issued", projectId: "p", kind: "deploy", status: "open", title: "시험 카드", body,
    viewHash: "stored-hash", payload: Object.freeze({ commit: "merged", reason, evidence }) });
  const h = requestHarness({
    ...followHeadFor("stage"),
    "/api/deploy/targets?projectId=p": { error: null, data: { canApprove: true, targets: [{ id: "stage", name: "시험", enabled: true, parameters: {} }] } },
    "/api/projects/p/repos/root/push": { error: null, data: { state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" } },
    "POST /api/deploy/targets/stage/cards": card,
    "/api/approvals/issued": { error: null, data: card },
  });
  const issue = nodes(h.renderFollow()).find(n => n.type === "ActionButton")!;
  issue.props.after(await issue.props.onAct());
  const flow = nodes(h.renderFollow());
  const cardBody = flow.find(n => fn(n, "CardBody"));
  const bodyNodes = cardBody ? nodes((cardBody.type as (props: unknown) => unknown)(cardBody.props)) : flow;
  const shown = bodyNodes.map(n => n.props.text ?? n.props.rows?.map(([label]: [string]) => label).join("\n") ?? "").join("\n");
  assert.doesNotMatch(shown, /고정 tree|파라미터|원장 밖|머지 결정/);
  for (const copy of ["고정한 변경 내용", "Jenkins에 보낼 매개변수", "Orbit 예산에 잡히지 않아요", "적용된 merge 결정 1건(승인 1", reason]) assert.ok(shown.includes(copy), copy);
  assert.ok(bodyNodes.some(n => n.type === "Prose" && n.props.text.includes(reason)), "요청자 글은 서식 해석 없이 그대로 표시해요");
  assert.equal(flow.find(n => n.type === "ApprovalDecision")?.props.card, card);
  assert.equal(card.viewHash, "stored-hash");
  assert.equal(card.body, body);
  assert.equal(h.sent.length, 1, "카드 발급만 했어요");
});

test("FIN4 S3 4: 설정 칸에서 네 규칙의 예시를 바로 읽고 서버가 그 모양을 받아요", () => {
  const form = nodes(requestHarness().renderTarget());
  const rules = form.find(n => n.type === "Field" && n.props.label === "보낼 매개변수 규칙(JSON)")!;
  const help = nodes(rules.props.help);
  assert.ok(help.some(n => n.children.includes("값마다 규칙을 하나 정해요. fixed 는 값 고정, enum 은 고르기, string 은 글(최대 길이), integer 는 수(최소 · 최대)예요.")));
  assert.ok(help.some(n => n.children.includes("ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT은 자동으로 붙어요.")));
  assert.doesNotMatch(JSON.stringify(rules.props.help), /예시는 「배포 대상 추가」/);
  const code = help.find(n => n.type === "code")!;
  assert.ok(code);
  assert.ok(help.some(n => /overflow-x-auto/.test(n.props.className ?? "") && nodes(n).includes(code)));
  const example = JSON.parse(String(code.children[0]));
  const target = parseSpec({ name: "예시", projectId: "p", transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", parameters: example });
  assert.deepEqual(parameters(target as Target, { COLOR: "blue", NOTE: "메모", COUNT: "5" }), { COLOR: "blue", COUNT: "5", NOTE: "메모", REGION: "ap-northeast-2" });
  assert.throws(() => parameters(target as Target, { COLOR: "red", NOTE: "메모", COUNT: "6" }), /배포 파라미터 값 오류/);
});

// F5: 이 오류는 이제 8초가 아니라 60초 한도에서 와요(use-api.test 의 F5 시험). 오류가 온 뒤의 모습은 그대로예요.
test("RF1 MC · F5: merge 뒤 배포 대상 읽기가 60초 한도를 넘기면 이유와 다시 읽기를 보여 줘요", () => {
  let retries = 0;
  const failed = { data: undefined, error: new Error("배포 대상 응답이 늦어요."), reload() { retries++; } };
  const queries = { "/api/deploy/targets?projectId=p": failed };
  const panel = nodes(requestHarness(queries).renderPanel({ root: "root" }));
  const error = panel.find(n => n.type === "ErrorState");
  assert.ok(error);
  assert.equal(error.props.error, failed.error);
  error.props.onRetry();
  assert.equal(retries, 1);
  assert.equal(panel.some(n => n.children.includes("배포 대상을 읽는 중이에요…")), false);

  const follow = requestHarness({
    "/api/deploy/targets?projectId=p": { ...failed, data: {
      targets: [{ id: "staging", name: "Staging", enabled: true, parameters: {} }], canApprove: true,
    } },
    "/api/projects/p/repos/root/push": { error: null, data: {
      state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin",
    } },
  });
  assert.equal(nodes(follow.renderFollow()).find(n => n.type === "ActionButton")?.props.disabled, true);
});

test("RF1 MC: 1초마다 활동 알림이 와도 merge 뒤 두 배포 칸이 조회 한 번으로 열려요", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const activityPath = "/api/activity";
  const panelRead = h.mount(), followRead = h.mount(), activity = h.mount();
  const panel = requestHarness({ get [targetPath]() { return panelRead.render(targetPath); } });
  const follow = requestHarness({
    ...followHeadFor("staging"),
    get [targetPath]() { return followRead.render(targetPath); },
    "/api/projects/p/repos/root/push": { error: null, data: {
      state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin",
    } },
  });
  assert.ok(nodes(panel.renderPanel()).some(n => n.children.includes("배포 대상을 읽는 중이에요…")));
  // #436 나 · 걷기 8 의 1: 읽는 동안에도 「이어서 배포」 자리를 지키고 까닭을 말해요(전에는 자리가 통째로 없었어요)
  assert.equal(followWhy(follow.renderFollow()), "배포 대상을 읽고 있어요.");
  activity.render(activityPath);
  for (let second = 1; second <= 20; second++) {
    h.advance(1000);
    h.bumpActivity!();
    activity.render(activityPath);
    for (const req of h.of(activityPath)) req.resolve({ runs: [] });
    if (second === 5) h.of(targetPath)[0]!.resolve({
      targets: [{ id: "staging", name: "Staging", enabled: true, parameters: {} }], canApprove: true,
    });
    await new Promise(setImmediate);
    assert.equal(h.of(targetPath).length, 1);
    const currentPanel = nodes(panel.renderPanel({ root: "root" }));
    const currentFollow = nodes(follow.renderFollow());
    assert.equal(currentPanel.some(n => n.children.includes("배포 대상을 읽는 중이에요…")), second < 5);
    if (second >= 5) {
      assert.ok(currentFollow.some(n => n.type === "h3" && n.children.includes("이어서 배포할까요?")));
      assert.equal(currentFollow.find(n => n.type === "ActionButton")?.props.disabled, false);
    }
  }
});
const SLOW_TEXT = "배포 대상을 아직 읽고 있어요. 평소보다 오래 걸려요.";
/** 「이어서 배포」 자리가 있고 카드 받기 자리 버튼이 꺼져 있으면 그 까닭 글, 자리가 없으면 null(#436 나). */
function followWhy(tree: unknown): string | null {
  if (tree === null) return null;
  const all = nodes(tree);
  assert.ok(all.some(n => n.type === "h3" && n.children.includes("이어서 배포할까요?")), "이어서 배포 자리가 없어요");
  const placeholder = all.find(n => n.props["data-testid"] === "follow-placeholder");
  assert.equal(placeholder?.props.disabled, true, "목록 없이 카드 받기가 켜졌어요");
  return all.find(n => n.type === "Why")?.props.why ?? null;
}
const statusLines = (tree: unknown) => nodes(tree).filter(n => n.props.role === "status").map(n => n.children.join(""));
const pushReady = { error: null, data: { state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" } };
const listed = { targets: [{ id: "staging", name: "Staging", enabled: true, parameters: {} }], canApprove: true, canConfigure: false, defaultTargetId: null };
const followHeadFor = (targetId: string) => ({
  [`/api/deploy/targets/${targetId}/head?root=root&branch=main&remote=origin`]: { data: { commit: "merged", tree: "c".repeat(40) }, error: null, reload() {} },
});

test("F5 가: 배포 대상 첫 읽기가 9초째여도 오류가 아니라 '아직 읽는 중'이고 카드 받기는 없어요 - 목록이 오면 켜져요", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const panelRead = h.mount(), followRead = h.mount();
  const panel = requestHarness({ get [targetPath]() { return panelRead.render(targetPath); } });
  const follow = requestHarness({ ...followHeadFor("staging"), get [targetPath]() { return followRead.render(targetPath); }, "/api/projects/p/repos/root/push": pushReady });
  panel.renderPanel({ root: "root" }); follow.renderFollow();
  h.advance(9000);
  await new Promise(setImmediate);
  const slowPanel = panel.renderPanel({ root: "root" });
  assert.deepEqual(statusLines(slowPanel), [SLOW_TEXT]);
  assert.equal(nodes(slowPanel).some(n => n.type === "ErrorState"), false, "9초는 오류가 아니에요");
  assert.equal(nodes(slowPanel).some(n => fn(n, "RequestCard")), false, "목록을 읽기 전에 카드 받기가 생겼어요");
  // #436 나 · 걷기 8 의 1 · 4: 「이어서 배포」 자리도 남아 꺼진 채 '평소보다 오래 걸려요'를 말해요
  assert.equal(followWhy(follow.renderFollow()), SLOW_TEXT);
  assert.equal(h.of(targetPath).length, 1, "같은 요청을 끊지 않고 기다려요");
  h.of(targetPath)[0]!.resolve(listed);
  await new Promise(setImmediate);
  const readyPanel = panel.renderPanel({ root: "root" });
  assert.deepEqual(statusLines(readyPanel), []);
  assert.equal(nodes(readyPanel).find(n => fn(n, "RequestCard"))?.props.readingTargets, false);
  assert.equal(nodes(follow.renderFollow()).find(n => n.type === "ActionButton")?.props.disabled, false);
});

test("F5 나: 60초에 오류와 다시 읽기, 다시 읽는 동안은 오류 대신 '읽는 중'이에요", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const read = h.mount();
  const panel = requestHarness({ get [targetPath]() { return read.render(targetPath); } });
  panel.renderPanel({ root: "root" });
  h.advance(60_000);
  await new Promise(setImmediate);
  const failed = nodes(panel.renderPanel({ root: "root" }));
  const error = failed.find(n => n.type === "ErrorState");
  assert.match(error?.props.error.message ?? "", /배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요/);
  assert.deepEqual(statusLines(failed), []);
  error!.props.onRetry();
  panel.renderPanel({ root: "root" }); // 이 그리기의 효과가 새 요청을 보낸다
  const retrying = panel.renderPanel({ root: "root" });
  assert.equal(h.of(targetPath).length, 2);
  assert.equal(nodes(retrying).some(n => n.type === "ErrorState"), false, "누른 다시 읽기가 도는 동안 옛 오류만 보여요");
  assert.deepEqual(statusLines(retrying), ["배포 대상을 읽는 중이에요…"]);
  h.advance(8000);
  await new Promise(setImmediate);
  assert.deepEqual(statusLines(panel.renderPanel({ root: "root" })), [SLOW_TEXT]);
  h.of(targetPath)[1]!.resolve(listed);
  await new Promise(setImmediate);
  assert.equal(nodes(panel.renderPanel({ root: "root" })).find(n => fn(n, "RequestCard"))?.props.readingTargets, false);
});

test("F5 가: 보던 목록을 다시 읽는 것이 늦으면 같은 글을 보이고, 카드 받기는 '읽는 중'이라며 꺼져 있어요", () => {
  const q = { data: listed, error: null, refreshing: true, reading: true, slow: true, reload() {} };
  const tree = requestHarness({ "/api/deploy/targets?projectId=p": q }).renderPanel({ root: "root" });
  assert.deepEqual(statusLines(tree), [SLOW_TEXT]);
  assert.equal(nodes(tree).find(n => fn(n, "RequestCard"))?.props.readingTargets, true);
  const form = nodes(requestHarness().render({ readingTargets: true }));
  assert.equal(form.find(n => n.type === "Button" && n.props.type === "submit")?.props.disabled, true);
  assert.ok(statusLines(form).some(line => line.includes("읽는 중")), statusLines(form).join(" / "));
});

test("F5 라: 읽기에 실패한 채 보이는 옛 목록에는 읽은 시각 줄이 붙고, 그 목록으로는 새 행동이 모두 꺼져요", () => {
  const checked = { id: "checked", name: "확인한 대상", enabled: true, configHash: "hash", parameters: {}, credentialRevision: 1, secrets: { username: true, token: true },
    transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", lastVerify: { ok: true, at: "2026-11-24T01:02:03Z" }, version: 3 };
  const draft = { ...checked, id: "draft", name: "붙이던 대상", enabled: false, configHash: null, lastVerify: null };
  const off = { ...checked, id: "off", name: "꺼진 대상", archived: true };
  const data = { targets: [checked, draft, off], defaultTargetId: null, canApprove: true, canConfigure: true };
  const readAt = new Date(2026, 10, 25, 9, 5).getTime();
  const draw = (q: Record<string, unknown>) => nodes(requestHarness({ "/api/deploy/targets?projectId=p": { data, reload() {}, refreshing: false, readAt, ...q } }).renderPanel({ settings: true }));
  const links = (all: Node[]) => all.filter(n => n.type === "a" && (n.props.href === "#/projects/p?deploy=1&deployTarget=checked" || n.props.href === deployWizard.deployWizardHref("p", 2, "draft")));
  const actions = (all: Node[]) => all.filter(n => n.type === "ActionButton" || ["TargetEditor", "SecretInput", "VerifyTarget", "DeleteTarget", "DefaultButton"].some(name => fn(n, name)));

  const failed = draw({ error: new Error("배포 대상 응답이 늦어요.") });
  assert.ok(failed.some(n => n.type === "ErrorState"));
  const line = failed.find(n => n.props["data-testid"] === "deploy-targets-stale");
  assert.equal(line?.children.join(""), "아래는 09:05 에 읽은 목록이에요. 지금과 다를 수 있어요.");
  assert.ok(failed.some(n => n.type === "b" && n.children.includes("확인한 대상")), "옛 목록은 그대로 보여요");
  const fieldset = failed.find(n => n.type === "fieldset" && n.props.className === "min-w-0 space-y-4")!;
  assert.equal(fieldset.props.disabled, true);
  const inside = new Set(nodes(fieldset.children));
  // 켜진 대상 둘 × (설정 저장 · 이름 · 토큰 · 대상 확인 · 끄기 · 지우기 · 기본) + 꺼진 대상 (다시 켜기 · 지우기)
  assert.equal(actions(failed).length, 16);
  assert.deepEqual(actions(failed).filter(n => !inside.has(n)), [], "꺼진 묶음 밖에 대상별 행동이 남았어요");
  assert.deepEqual(links(failed), [], "옛 목록으로 카드 받기 · 이어서 붙이기 길을 열었어요");
  assert.equal(failed.find(n => fn(n, "RequestCard"))?.props.readingTargets, true);
  const flatStatus = (all: Node[]) => all.filter(n => n.props.role === "status").map(n => n.children.join("")); // draw() 는 이미 펼친 목록이에요
  assert.deepEqual(flatStatus(failed), [], "실패만 했으면 읽는 중 줄이 없어요");

  // 실패한 채 다시 읽는 중: 오류(다시 읽기)는 남고 읽는 중 줄이 더해져요. 옛 목록 줄과 꺼짐도 남아요
  const retrying = draw({ error: new Error("배포 대상 응답이 늦어요."), refreshing: true, reading: true });
  assert.ok(retrying.some(n => n.type === "ErrorState"), "카드 받기 이유의 '다시 읽어 주세요'가 가리킬 곳이 사라졌어요");
  assert.deepEqual(flatStatus(retrying), ["배포 대상 갱신 중…"]);
  assert.ok(retrying.some(n => n.props["data-testid"] === "deploy-targets-stale"));
  assert.equal(retrying.find(n => n.type === "fieldset" && n.props.className === "min-w-0 space-y-4")!.props.disabled, true);
  assert.deepEqual(links(retrying), []);
  assert.equal(retrying.find(n => fn(n, "RequestCard"))?.props.readingTargets, true);

  // 대조: 같은 목록을 방금 읽었으면 시각 줄이 없고 행동이 켜져 있어요
  const fresh = draw({ error: null });
  assert.equal(fresh.some(n => n.props["data-testid"] === "deploy-targets-stale"), false);
  assert.equal(fresh.find(n => n.type === "fieldset" && n.props.className === "min-w-0 space-y-4")!.props.disabled, false);
  assert.equal(links(fresh).length, 2);
  assert.equal(fresh.find(n => fn(n, "RequestCard"))?.props.readingTargets, false);
});

// F6 D7-1: 「F5 나」(그 시험은 대조로 그대로 둬요)에 30초째 변경 신호 하나를 더한 판이에요. 신호로 줄 선 읽기는 60초 오류를 가리지 않아요.
test("F6 D7-1: 첫 읽기 중에 변경 신호가 와도 60초에 오류와 다시 읽기가 보이고, 사람이 누른 다시 읽기 동안만 오류 대신 '읽는 중'이에요", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const read = h.mount();
  const panel = requestHarness({ get [targetPath]() { return read.render(targetPath); } });
  const draw = () => panel.renderPanel({ root: "root" });
  draw();
  h.advance(30_000);
  await new Promise(setImmediate);
  read.render(targetPath, 1); // 30초째 활동이 아닌 변경 신호 - 다음 읽기가 줄을 서요
  assert.equal(h.of(targetPath).length, 1);
  h.advance(30_000); // 첫 읽기의 60초 한도
  await new Promise(setImmediate);
  assert.equal(h.of(targetPath).length, 2, "신호로 줄 선 읽기가 나갔어요");
  assert.equal(read.render(targetPath).reading, true, "신호로 다시 읽는 중이에요");
  const failed = draw();
  const error = nodes(failed).find(n => n.type === "ErrorState");
  assert.match(error?.props.error.message ?? "", /배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요/, "신호로 도는 읽기가 60초 오류와 다시 읽기를 가렸어요");
  assert.deepEqual(statusLines(failed), []);
  assert.equal(nodes(failed).some(n => fn(n, "RequestCard")), false, "목록을 읽기 전에 카드 받기가 생겼어요");

  // 사람이 누른 다시 읽기: 앞 읽기가 도는 중이라 줄만 서고, 그동안은 옛 오류 대신 읽는 중이에요(F5 나 그대로)
  error!.props.onRetry();
  draw(); // 이 그리기의 효과가 다시 읽기를 줄 세워요
  const retrying = draw();
  assert.equal(h.of(targetPath).length, 2);
  assert.equal(nodes(retrying).some(n => n.type === "ErrorState"), false, "누른 다시 읽기가 도는 동안 옛 오류만 보여요");
  assert.deepEqual(statusLines(retrying), ["배포 대상을 읽는 중이에요…"]);
  // 누른 읽기를 기다리는 동안 신호가 더 오고 앞 신호 읽기가 실패해도 옛 오류가 드러나지 않아요
  read.render(targetPath, 2);
  h.of(targetPath)[1]!.reject(new Error("연결이 끊겼어요"));
  await new Promise(setImmediate);
  assert.equal(h.of(targetPath).length, 3, "누른 다시 읽기가 나갔어요");
  const pressed = draw();
  assert.equal(nodes(pressed).some(n => n.type === "ErrorState"), false, "누른 다시 읽기가 도는데 옛 오류가 보여요");
  assert.deepEqual(statusLines(pressed), ["배포 대상을 읽는 중이에요…"]);
  // 누른 읽기가 실패로 끝나면, 뒤에 신호 읽기가 줄 서 있어도 오류와 다시 읽기가 다시 보여요
  read.render(targetPath, 3);
  h.of(targetPath)[2]!.reject(new Error("다시 읽기도 끊겼어요"));
  await new Promise(setImmediate);
  assert.equal(h.of(targetPath).length, 4, "뒤에 줄 선 신호 읽기가 나갔어요");
  assert.equal(read.render(targetPath).reading, true);
  const again = draw();
  assert.match(nodes(again).find(n => n.type === "ErrorState")?.props.error.message ?? "", /다시 읽기도 끊겼어요/);
  assert.deepEqual(statusLines(again), []);
  assert.equal(nodes(again).some(n => fn(n, "RequestCard")), false);
  h.of(targetPath)[3]!.resolve(listed);
  await new Promise(setImmediate);
  assert.equal(nodes(draw()).find(n => fn(n, "RequestCard"))?.props.readingTargets, false);
});

test("F6 D7-4: 읽기에 실패한 채 보이는 옛 목록에서는 끄기 · 완전히 지우기 · 로그인 정보 지우기가 꺼져 있어요 - 열린 확인 창의 확정도 이 값을 봐요", () => {
  const checked = { id: "checked", name: "확인한 대상", enabled: true, configHash: "hash", parameters: {}, credentialRevision: 1, secrets: { username: true, token: true },
    transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", lastVerify: { ok: true, at: "2026-11-24T01:02:03Z" }, version: 3 };
  const off = { ...checked, id: "off", name: "꺼진 대상", archived: true };
  const data = { targets: [checked, off], defaultTargetId: null, canApprove: true, canConfigure: true };
  // 확인 창을 여는 ActionButton 만 모아요. SecretInput · DeleteTarget 은 함수 부품이라 받은 값으로 그 자리에서 펼쳐요
  const confirmButtons = (q: Record<string, unknown>) => {
    const h = requestHarness({ "/api/deploy/targets?projectId=p": { data, reload() {}, refreshing: false, ...q } });
    const all = nodes(h.renderPanel({ settings: true }));
    const parts = all.filter(n => fn(n, "SecretInput") || fn(n, "DeleteTarget"));
    const open = [...all, ...parts.flatMap(n => nodes((n.type as (props: unknown) => unknown)(n.props)))];
    return { parts, buttons: open.filter(n => n.type === "ActionButton" && n.props.confirm) };
  };
  const label = (n: Node) => n.children.join("");
  const failed = confirmButtons({ error: new Error("배포 대상 응답이 늦어요.") });
  assert.deepEqual(failed.buttons.map(label).sort(), ["끄기", "완전히 지우기", "완전히 지우기", "지우기", "지우기"]);
  for (const button of failed.buttons) {
    assert.equal(button.props.disabled, true, `${label(button)} 확정이 켜져 있어요`);
    // #436 나: 읽기 실패로만 꺼졌으면 그 까닭을 말해요(잠김 같은 맞지 않는 이유가 아니라)
    assert.equal(button.props.disabledReason, "배포 대상을 읽지 못해 꺼져 있어요. 다시 읽어 주세요.", `${label(button)} 의 이유 글`);
  }
  assert.ok(failed.parts.length === 4 && failed.parts.every(n => n.props.readFailed === true));
  // 대조: 방금 읽은 목록이면 모두 켜져 있어요
  const fresh = confirmButtons({ error: null });
  assert.equal(fresh.buttons.length, 5);
  for (const button of fresh.buttons) assert.equal(button.props.disabled, false, label(button));
  // 대조: 잠긴 대상은 오류가 없어도 꺼지고 원래 이유를 보여요
  const locked = requestHarness({ "/api/deploy/targets?projectId=p": { data: { ...data, targets: [{ ...checked, settingsLocked: true }] }, error: null, reload() {}, refreshing: false } });
  const lockedOff = nodes(locked.renderPanel({ settings: true })).find(n => n.type === "ActionButton" && label(n) === "끄기")!;
  assert.equal(lockedOff.props.disabled, true);
  assert.equal(lockedOff.props.disabledReason, "진행 중이거나 결과를 모르는 배포가 있어 끌 수 없어요");
});

test("리뷰 C 낮음: 배포 대상을 다시 읽는 동안 끄기 · 완전히 지우기 · 다시 켜기 · 기본으로는 꺼지고 그 까닭을 말해요 - 끄기 확인 창이 옛 목록의 카드 수를 말하지 않게", () => {
  const checked = { id: "checked", name: "확인한 대상", enabled: true, configHash: "hash", parameters: {}, credentialRevision: 1, secrets: { username: true, token: true },
    transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", lastVerify: { ok: true, at: "2026-11-24T01:02:03Z" }, version: 3, openCards: 2 };
  const off = { ...checked, id: "off", name: "꺼진 대상", archived: true };
  const data = { targets: [checked, off], defaultTargetId: null, canApprove: true, canConfigure: true };
  const label = (n: Node) => n.children.join("");
  const writes = (q: Record<string, unknown>, d: Record<string, unknown> = data) => {
    const h = requestHarness({ "/api/deploy/targets?projectId=p": { data: d, reload() {}, error: null, ...q } });
    const all = nodes(h.renderPanel({ settings: true }));
    const parts = all.filter(n => fn(n, "DeleteTarget") || fn(n, "DefaultButton"));
    const open = [...all, ...parts.flatMap(n => nodes((n.type as (props: unknown) => unknown)(n.props)))];
    return open.filter(n => n.type === "ActionButton" && ["끄기", "완전히 지우기", "다시 켜기", "기본으로", "기본 해제"].includes(label(n)));
  };
  const busy = writes({ refreshing: true });
  assert.deepEqual(busy.map(label).sort(), ["기본으로", "끄기", "다시 켜기", "완전히 지우기", "완전히 지우기"]);
  for (const button of busy) {
    assert.equal(button.props.disabled, true, `다시 읽는 중에 ${label(button)} 이 켜져 있어요`);
    assert.equal(button.props.disabledReason, "배포 대상을 다시 읽고 있어요.", `${label(button)} 의 이유 글`);
  }
  for (const button of writes({ refreshing: true, slow: true })) assert.equal(button.props.disabledReason, "배포 대상을 다시 읽고 있어요. 평소보다 오래 걸려요.");
  const unset = writes({ refreshing: true }, { ...data, defaultTargetId: "checked" }).find(n => label(n) === "기본 해제")!;
  assert.equal(unset.props.disabled, true, "다시 읽는 중에 기본 해제가 켜져 있어요");
  assert.equal(unset.props.disabledReason, "배포 대상을 다시 읽고 있어요.");
  // 대조: 다 읽은 목록이면 모두 켜져 있어요
  for (const button of writes({ refreshing: false })) assert.equal(button.props.disabled, false, label(button));
});

test("리뷰 C(레인 A 의 parametersHidden): 토큰을 확인하지 못해 규칙 값을 가린 대상 줄은 그 까닭을 한 줄로 말해요", () => {
  const target = { id: "t1", name: "가린 대상", enabled: true, configHash: "hash", parameters: { ENV: { kind: "fixed", value: "(토큰을 확인하지 못해 가렸어요)" } },
    credentialRevision: 1, secrets: { username: true, token: null }, transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", version: 3 };
  const line = (t: Record<string, unknown>) => {
    const h = requestHarness({ "/api/deploy/targets?projectId=p": { data: { targets: [t], defaultTargetId: null, canApprove: true, canConfigure: true }, error: null, reload() {}, refreshing: false } });
    return nodes(h.renderPanel({ settings: true })).find(n => n.props["data-testid"] === "target-params-hidden");
  };
  // 리뷰 C2 다음에 4: 다음 행동까지 말해요
  assert.equal(line({ ...target, parametersHidden: "token-unverified" })?.children.join(""), "토큰을 확인하지 못해 값을 가렸어요. 잠시 뒤 다시 열어 주세요.");
  assert.equal(line(target), undefined, "토큰을 읽은 대상에도 가렸다고 말해요");
});

test("F6 D7-5: 첫 읽기의 늦음 글은 8초째 그 타이머가 다시 그려서 떠요 - 뒤에 신호가 줄 서도 실제 요청의 시작부터 재요", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const read = h.mount();
  const panel = requestHarness({ get [targetPath]() { return read.render(targetPath); } });
  const draw = () => panel.renderPanel({ root: "root" });
  draw(); draw();
  assert.equal(h.timers(), 1, "읽는 동안 늦음 타이머가 하나예요");
  h.advance(5000);
  read.render(targetPath, 1); // 5초째 변경 신호 - 다음 읽기가 줄을 서요
  assert.deepEqual(statusLines(draw()), ["배포 대상을 읽는 중이에요…"]);
  assert.equal(h.of(targetPath).length, 1);
  h.advance(2999);
  assert.equal(h.timers(), 1, "8초 전에 타이머가 울렸어요");
  h.advance(1); // 앞 요청의 8초째
  assert.equal(h.timers(), 0, "앞 요청의 8초째에 늦음 타이머가 울리지 않았어요");
  assert.deepEqual(statusLines(draw()), [SLOW_TEXT]);
});

test("F6 D7-5: 이어서 배포는 배포 대상을 다시 읽는 동안 꺼지고 그 까닭을 말해요", () => {
  const draw = (q: Record<string, unknown>) => nodes(requestHarness({
    ...followHeadFor("staging"),
    "/api/deploy/targets?projectId=p": { data: listed, error: null, reload() {}, ...q },
    "/api/projects/p/repos/root/push": pushReady,
  }).renderFollow()).find(n => n.type === "ActionButton");
  const refreshing = draw({ refreshing: true, reading: true });
  assert.equal(refreshing?.props.disabled, true, "다시 읽는 동안 이어서 배포가 켜져 있어요");
  assert.equal(refreshing?.props.disabledReason, "배포 대상을 다시 읽고 있어요.");
  const ready = draw({ refreshing: false });
  assert.equal(ready?.props.disabled, false);
  assert.equal(ready?.props.disabledReason, null);
});

test("S5 fix1 shows a card link or one resume action and keeps management inside closed settings", () => {
  const checked = { id: "checked", name: "확인한 대상", enabled: true, configHash: "hash", parameters: {}, credentialRevision: 1, secrets: { username: true, token: null },
    transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", lastVerify: { ok: true, at: "2026-11-24T01:02:03Z" }, version: 3 };
  const draft = { ...checked, id: "draft", name: "붙이던 대상", enabled: false, configHash: null, lastVerify: null };
  for (const [canConfigure, canApprove] of [[true, true], [false, true], [false, false]] as const) {
    const q = { data: { targets: [checked, draft], defaultTargetId: null, canApprove, canConfigure }, reload() {}, refreshing: true };
    const tree = requestHarness({ "/api/deploy/targets?projectId=p": q }).renderPanel({ settings: true });
    const all = nodes(tree);
    const visible = (node: unknown): Node[] => Array.isArray(node) ? node.flatMap(visible) : node && typeof node === "object" && "children" in node
      ? [node as Node, ...((node as Node).type === "details" && !(node as Node).props.open ? (node as Node).children.slice(0, 1) : (node as Node).children).flatMap(visible)] : [];
    const shown = visible(tree);
    assert.equal(shown.filter(n => fn(n, "SecretInput") || fn(n, "VerifyTarget") || fn(n, "DeleteTarget")).length, 0);
    assert.equal(shown.filter(n => n.type === "a" && n.props.href === "#/projects/p?deploy=1&deployTarget=checked").length, canApprove ? 1 : 0);
    assert.equal(shown.filter(n => n.type === "a" && n.props.href === deployWizard.deployWizardHref("p", 2, "draft")).length, canConfigure ? 1 : 0);
    assert.equal(shown.some(n => n.type === "When" && n.props.iso === checked.lastVerify.at), true);
    const lines = shown.filter(n => n.type === "p").map(n => n.children.filter(c => typeof c === "string").join(""));
    assert.ok(lines.some(line => line.includes("로그인 정보 확인 불가")));
    assert.ok(lines.some(line => line.includes("갱신 중")));
    assert.equal(all.filter(n => n.type === "summary" && n.children.includes("설정")).length, canConfigure ? 2 : 0);
    assert.equal(all.filter(n => fn(n, "SecretInput")).length, canConfigure ? 4 : 0);
    assert.equal(all.filter(n => fn(n, "DeleteTarget")).length, canConfigure ? 2 : 0);
  }
});

test("S5 fix1 retains the loaded targets on a failed refresh but does not let them disappear or verify with stale data", () => {
  const data = { targets: [{ id: "t", name: "마지막으로 본 대상", enabled: true, configHash: "hash", secrets: {}, transport: { kind: "https" } }], canConfigure: true, canApprove: true };
  const tree = requestHarness({ "/api/deploy/targets?projectId=p": { data, error: new Error("fixture refresh failure"), reload() {}, refreshing: false } }).renderPanel({ settings: true });
  const all = nodes(tree);
  assert.ok(all.some(n => n.type === "b" && n.children.includes("마지막으로 본 대상")));
  assert.equal(all.find(n => fn(n, "VerifyTarget"))?.props.disabled, true);
  assert.equal(all.find(n => fn(n, "RequestCard"))?.props.readingTargets, true);
  const denied = requestHarness({ "/api/deploy/targets?projectId=p": { data, error: new ApiError(403), reload() {}, refreshing: false } }).renderPanel({ settings: true });
  assert.doesNotMatch(JSON.stringify(denied), /마지막으로 본 대상/);
  assert.equal(nodes(denied).some(n => fn(n, "RequestCard")), false);
});

test("S5 fix1 opens linked settings once a target arrives during refresh", () => {
  const targets: unknown[] = [];
  const route = { hash: "#/projects/p?deploy=target&deployTarget=t", settings: new Set<string>() };
  const q = { data: { targets, canConfigure: true, canApprove: true }, refreshing: true };
  const h = requestHarness({ "/api/deploy/targets?projectId=p": q }, undefined, route);
  h.renderPanel({ settings: true });
  assert.deepEqual(h.focused, [], "대상 조회가 끝나기 전에 목록 제목으로 초점을 보내지 않는다");
  targets.push({ id: "t", name: "조회한 대상", transport: { kind: "https" }, secrets: {} });
  route.settings.add(guide.deployTargetEditorId("t"));
  h.renderPanel({ settings: true });
  assert.deepEqual(h.focused, [guide.deployTargetEditorId("t")]);
});

test("DA-1·REMOVED-2 배포 칸은 접지 않는다 - 목록과 기록 오류는 바로 보이고 대상 관리는 별도로 접힌다", () => {
  const target = { id: "t", name: "대상", enabled: true, parameters: {}, archived: false, credentialRevision: 1, secrets: {}, transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "job", version: 1 };
  const targets = (o: Record<string, unknown> = {}) => ({ data: { targets: [target], defaultTargetId: null, canApprove: true, canConfigure: true, ...o }, reload() {}, refreshing: false });
  const failedRow = { id: "d1", status: "failed", reason: "JENKINS_FAILURE", appVerification: "", projectId: "p", targetId: "t" };
  for (const deployments of [{ data: undefined, error: new Error("배포 기록을 읽지 못했어요"), reload() {} }, { data: { deployments: [failedRow] }, error: null, reload() {} }]) {
    for (const settings of [false, true]) {
      const tree = requestHarness({ "/api/deploy/targets?projectId=p": targets(), "/api/deploy/deployments?projectId=p": deployments }).renderPanel({ settings }) as Node;
      assert.equal(tree.type, "Section"); assert.equal(tree.props.id, "deploy-panel"); assert.equal(tree.props.title, settings ? "배포 대상" : "배포");
      const all = nodes(tree);
      const folds = all.filter(n => n.type === "details");
      assert.equal(folds.length, settings ? 1 : 0);
      if (settings) {
        assert.equal(folds[0]?.props.id, guide.deployTargetEditorId(target.id));
        assert.equal(!!folds[0]?.props.open, false);
        assert.ok(nodes(folds[0]).some(n => fn(n, "TargetEditor")), "설정 접힘 안에 대상 편집기가 보이지 않는다");
      }
      assert.equal(all.filter(n => fn(n, "RequestCard")).length, 1);
      if (deployments.error) assert.equal(all.filter(n => n.type === "ErrorState").length, 1, "기록을 못 읽은 것이 보이지 않는다");
      else assert.equal(all.filter(n => fn(n, "DeploymentStatus")).length, 1, "실패 기록이 보이지 않는다");
    }
  }
  // 결정 권한이 없으면 양식이 없으니 접힘도 「배포 카드 받기」 글도 없다
  const viewer = requestHarness({ "/api/deploy/targets?projectId=p": targets({ canApprove: false, canConfigure: false }), "/api/deploy/deployments?projectId=p": { data: { deployments: [failedRow] }, reload() {} } }).renderPanel();
  assert.equal(nodes(viewer).some(n => fn(n, "RequestCard")), false);
  for (const canApprove of [false, true]) {
    const readonly = requestHarness({ "/api/deploy/targets?projectId=p": targets({ canApprove, canConfigure: false }) }).renderPanel({ settings: true }) as Node;
    const actions = nodes(readonly.props.action);
    assert.ok(actions.some(n => n.type === "Button" && n.props.disabled === true && n.props["aria-describedby"] === "deploy-add-why"));
    assert.ok(actions.some(n => n.type === "Why" && n.props.id === "deploy-add-why" && n.props.why === deployWizard.DEPLOY_OWNER_REASON));
    assert.equal(nodes(readonly).some(n => fn(n, "TargetEditor")), false);
  }
  assert.doesNotMatch(JSON.stringify(viewer), /배포 카드 받기/);
  assert.equal(nodes(viewer).filter(n => fn(n, "DeploymentStatus")).length, 1);
});

test("DA-2 카드 받는 양식은 「배포 카드 받기」 접힘 안, 먼저 할 일(NeedBox)은 양식이 아니라 펼쳐 둔다", () => {
  const tree = requestHarness().render({ selectedTargetId: "t" }) as Node;
  assert.equal(tree.type, "details"); assert.equal(tree.props.id, DEPLOY_FORM_ID);
  assert.match(JSON.stringify(nodes(tree).find(n => n.type === "summary")?.children), /배포 카드 받기/);
  assert.ok(nodes(tree).some(n => n.type === "form"));
  const need = requestHarness().render({ targets: [] }) as Node;
  assert.equal(need.props.id, DEPLOY_FORM_ID, "openDeployForm 이 먼저 할 일로도 간다");
  assert.ok(nodes(need).some(n => n.type === "NeedBox"));
  assert.equal(nodes(need).some(n => n.type === "details" || n.type === "form"), false);
  // 다른 화면의 「배포 대상 추가」 안내는 그 칸이 펼쳐져 보이는 주소로 가고, 프로젝트 화면이 그 자리를 펴고 초점을 준다
  assert.equal(empty.deployNeed(0, 0, 1, "p")?.actions[0]?.href, "#/projects/p?deploy=add");
  assert.equal(empty.deploySpotId("p", "add"), empty.deployAddId("p"));
  assert.equal(empty.deploySpotId("p", "1"), null, "카드 받기 주소(deploy=1)를 대상 칸으로 오인한다");
  // 이슈 화면(history=false)의 「배포 기록은 프로젝트 화면에서」도 맨 위가 아니라 배포 칸으로
  assert.equal(empty.deploySpotId("p", "panel"), "deploy-panel");
  assert.match(source(), /href=\{"#\/projects\/"\+enc\(projectId\)\+"\?deploy=panel"\}>프로젝트 화면</);
  assert.match(source(), /else if\(spot!==null\)focusSection\(document\.getElementById\(spot\)\?spot:"deploy-panel"\);/);
});

test("DA-5 기존 대상 저장: 공백만 넣은 필수 칸은 PATCH 없이 그 칸 아래 오류와 초점, 고치면 보낸다", async () => {
  const h = requestHarness();
  const field = (label: string) => nodes(h.renderTarget()).find(n => n.type === "Field" && n.props.label === label)!;
  const input = (label: string) => nodes(field(label)).find(n => n.type === "Input")!;
  input("대상 이름").props.onChange({ target: { value: "   " } });
  input("Jenkins 주소").props.onChange({ target: { value: "https://ci.example.invalid" } });
  input("고정 job").props.onChange({ target: { value: "folder/job" } });
  const ids = ["대상 이름", "Jenkins 주소", "고정 job"].map(l => input(l).props.id as string);
  const focused: string[] = [];
  // 브라우저는 공백만 든 칸을 빈 값으로 치지 않는다(valid) - 그래도 막아야 한다
  const els = ids.map(id => ({ id, disabled: false, validity: { valid: true, valueMissing: false }, focus() { focused.push(id); } }));
  const submit = () => nodes(h.renderTarget()).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => els } });
  await submit();
  assert.equal(h.sent.length, 0, "공백만 든 대상 이름으로 저장 요청을 보냈다");
  assert.deepEqual(focused, [ids[0]]);
  assert.match(field("대상 이름").props.error, /필수/);
  input("대상 이름").props.onChange({ target: { value: "운영" } });
  await submit();
  assert.equal(h.sent.length, 1);
  assert.equal((h.sent[0] as unknown[])[0], "PATCH");
});

test("ORB-412 target editor blocks a Jenkins token shape and skips unchanged masked rules", async () => {
  const h = requestHarness();
  const target = { id: "t", name: "target", version: 1, endpoint: "https://ci.example.invalid", job: "job",
    transport: { kind: "https" }, parameters: { SAMPLE: { kind: "fixed", value: "***" } } };
  const tree = () => nodes(h.renderTarget({ target }));
  const field = () => tree().find(n => n.type === "Field" && n.props.htmlFor === "request-rules")!;
  const submit = () => tree().find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  await submit();
  assert.equal(h.sent.length, 1);
  assert.equal(Object.hasOwn((h.sent[0] as unknown[])[2] as object, "parameters"), false);
  nodes(field()).find(n => n.type === "Textarea")!.props.onChange({ target: { value: JSON.stringify({
    SAMPLE: { kind: "fixed", value: "11" + "a1".repeat(16) },
  }) } });
  await submit();
  assert.equal(h.sent.length, 1);
  assert.match(field().props.error, /Jenkins 토큰/);
  assert.deepEqual(h.focused, [field().props.htmlFor]);
});

test("FX15a-2 target editor shows a server rejection under the rules and focuses the textarea", async () => {
  const message = "가린 값이 있는 선택지는 가린 줄을 그대로 두고 고쳐요. 바꾸려면 가린 값까지 모두 실제 값으로 다시 넣어 주세요";
  const h = requestHarness({}, new ApiError(400, { code: "BAD_INPUT", message, detail: { field: "parameters" } }));
  const target = { id: "t", name: "target", version: 1, endpoint: "https://ci.example.invalid", job: "job",
    transport: { kind: "https" }, parameters: { SAMPLE: { kind: "enum", values: ["***", "***", "latest"] } } };
  const tree = () => nodes(h.renderTarget({ target }));
  const field = () => tree().find(n => n.type === "Field" && n.props.htmlFor === "request-rules")!;
  const textarea = () => nodes(field()).find(n => n.type === "Textarea")!;
  const parameters = { SAMPLE: { kind: "enum", values: ["latest", "***", "stable"] } };
  textarea().props.onChange({ target: { value: JSON.stringify(parameters) } });
  assert.equal(field().props.error, undefined);
  await tree().find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [[
    "PATCH", "/api/deploy/targets/t", { name: "target", projectId: "p", endpoint: target.endpoint, job: target.job,
      transport: target.transport, parameters, artifact: null, version: 1 },
  ]]);
  assert.deepEqual(h.focused, [textarea().props.id]);
  assert.equal(field().props.error, message);
  assert.equal(textarea().props["aria-invalid"], true);
  assert.ok(!tree().some(n => n.props.role === "alert" || n.props.role === "status"));
});

test("DA-4 확인창은 세 항목 이하이고 한 번 요청·응답 모름 규칙을 담는다", () => {
  assert.equal(DEPLOY_REQUEST_CONFIRM.body.split("\n").length, 3);
  assert.match(DEPLOY_REQUEST_CONFIRM.body, /한 번만/);
  assert.match(DEPLOY_REQUEST_CONFIRM.body, /다시 보내지 않고 '모름'/);
  assert.equal(DEPLOY_REQUEST_CONFIRM.label, "배포 요청");
});

// ── #436 나 · 걷기 8 덧붙임: 「이어서 배포」는 읽는 중 · 실패 · 대상 없음에도 자리를 지키고 까닭을 셋으로 가른다 ──
test("#436 나: 이어서 배포의 까닭은 읽는 중(늦으면 그 말) · 다시 읽는 중 · 읽기 실패 · 대상 없음으로 갈리고, 실패에는 그 자리의 다시 읽기가 있어요", () => {
  let reloads = 0;
  const draw = (q: Record<string, unknown>) => nodes(requestHarness({
    ...followHeadFor("staging"),
    "/api/deploy/targets?projectId=p": { error: null, reload() { reloads++; }, ...q },
    "/api/projects/p/repos/root/push": pushReady,
  }).renderFollow());
  const why = (all: Node[]) => all.find(n => n.type === "Why")?.props.why ?? all.find(n => n.type === "ActionButton")?.props.disabledReason;
  const retry = (all: Node[]) => all.find(n => n.type === "Button" && n.children.join("") === "배포 대상 다시 읽기");
  // 처음 읽는 중 · 늦음
  assert.equal(why(draw({ data: undefined })), "배포 대상을 읽고 있어요.");
  assert.equal(why(draw({ data: undefined, slow: true, reading: true })), SLOW_TEXT);
  // 목록이 있고 다시 읽는 중 · 늦음 - 대상 버튼은 꺼져요
  const reread = draw({ data: listed, refreshing: true, reading: true, slow: true });
  assert.equal(reread.find(n => n.type === "ActionButton")?.props.disabled, true);
  assert.equal(why(reread), "배포 대상을 다시 읽고 있어요. 평소보다 오래 걸려요.");
  // 첫 읽기 실패 - 자리는 남고 꺼진 버튼 · 까닭 · 그 자리의 다시 읽기
  const failed = draw({ data: undefined, error: new Error("배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요.") });
  assert.ok(failed.some(n => n.type === "h3" && n.children.includes("이어서 배포할까요?")), "실패하면 자리가 없어져요");
  assert.equal(failed.find(n => n.props["data-testid"] === "follow-placeholder")?.props.disabled, true);
  assert.equal(why(failed), "배포 대상을 읽지 못해 꺼져 있어요. 다시 읽어 주세요.");
  retry(failed)!.props.onClick();
  assert.equal(reloads, 1);
  // 실패 뒤 사람이 누른 다시 읽기가 도는 동안은 읽는 중이고 다시 읽기 버튼은 없어요
  const pressed = draw({ data: undefined, error: new Error("끊겼어요"), reading: true, reloading: true });
  assert.equal(why(pressed), "배포 대상을 읽고 있어요.");
  assert.equal(retry(pressed), undefined);
  // 옛 목록이 있는 채 실패 - 대상 버튼이 꺼지고 같은 까닭
  const stale = draw({ data: listed, error: new Error("끊겼어요") });
  assert.equal(stale.find(n => n.type === "ActionButton")?.props.disabled, true);
  assert.equal(why(stale), "배포 대상을 읽지 못해 꺼져 있어요. 다시 읽어 주세요.");
  assert.ok(retry(stale));
  // 읽었는데 켜진 대상이 없음 - 할 일과 배포 칸으로 가는 길
  const none = draw({ data: { ...listed, targets: [] } });
  assert.equal(why(none), "켜진 배포 대상이 없어요. 배포 칸에서 대상을 추가하거나 확인해 주세요.");
  assert.ok(none.some(n => n.type === "Button" && n.children.join("") === "배포 칸으로"));
  assert.equal(retry(none), undefined);
  // 대상도 권한도 없으면 할 일이 없어 자리가 없어요
  assert.deepEqual(draw({ data: { ...listed, targets: [], canApprove: false } }), []);
  // 대조: 읽은 목록 - 켜져요
  assert.equal(draw({ data: listed }).find(n => n.type === "ActionButton")?.props.disabled, false);
});

test("#436 걷기 8 덧붙임: 첫 읽기가 끊긴 저장소 화면에서 아래 칸의 「다시 읽기」로 「이어서 배포」가 바로 돌아와요(실제 읽기 훅)", async () => {
  const h = apiHarness();
  const targetPath = "/api/deploy/targets?projectId=p";
  const panelRead = h.mount(), followRead = h.mount();
  const panel = requestHarness({ get [targetPath]() { return panelRead.render(targetPath); } });
  const follow = requestHarness({ ...followHeadFor("staging"), get [targetPath]() { return followRead.render(targetPath); }, "/api/projects/p/repos/root/push": pushReady });
  panel.renderPanel({ root: "root" }); follow.renderFollow();
  h.advance(60_000);
  await new Promise(setImmediate);
  assert.equal(followWhy(follow.renderFollow()), "배포 대상을 읽지 못해 꺼져 있어요. 다시 읽어 주세요.");
  // 아래 배포 칸의 다시 읽기
  nodes(panel.renderPanel({ root: "root" })).find(n => n.type === "ErrorState")!.props.onRetry();
  panel.renderPanel({ root: "root" });
  assert.equal(followWhy(follow.renderFollow()), "배포 대상을 읽고 있어요.", "아래 칸의 다시 읽기가 이어서 배포에 닿지 않았어요");
  assert.equal(h.of(targetPath).length, 2, "다시 읽기 한 번에 요청 한 번");
  h.of(targetPath)[1]!.resolve(listed);
  await new Promise(setImmediate);
  const back = nodes(follow.renderFollow());
  assert.equal(back.find(n => n.type === "ActionButton")?.props.disabled, false, "목록을 읽었는데 이어서 배포가 돌아오지 않았어요");
  assert.equal(nodes(panel.renderPanel({ root: "root" })).some(n => n.type === "ErrorState"), false);
});

test("#436 걷기 8 의 7 · 8: 옛 목록의 대상 줄은 그때 상태(색 없음)이고, 다시 읽는 동안 「배포 카드 받기」 곁에 읽는 중이라고 말해요 - 제출은 읽기가 끝날 때까지 꺼져요", () => {
  const checked = { id: "checked", name: "확인한 대상", enabled: true, configHash: "hash", parameters: {}, credentialRevision: 1, secrets: { username: true, token: true },
    transport: { kind: "https" }, endpoint: "https://ci.example.invalid", job: "folder/job", lastVerify: { ok: true, at: "2026-11-24T01:02:03Z" }, version: 3 };
  const data = { targets: [checked], defaultTargetId: null, canApprove: true, canConfigure: true };
  const draw = (q: Record<string, unknown>) => nodes(requestHarness({ "/api/deploy/targets?projectId=p": { data, reload() {}, refreshing: false, error: null, ...q } }).renderPanel({ settings: true }));
  const stale = draw({ error: new Error("끊겼어요") });
  const state = stale.find(n => n.props["data-testid"] === "target-stale-state");
  assert.equal(state?.type, "Tone");
  assert.equal(state?.props.tone, "muted");
  assert.equal(state?.children.join(""), "그때 상태: 확인됨");
  assert.equal(stale.some(n => n.type === "StateBadge" && n.props.k === "enabled"), false, "옛 목록에 지금 것 같은 「✓ 확인됨」이 남았어요");
  assert.equal(draw({}).some(n => n.type === "StateBadge" && n.props.k === "enabled"), true, "대조: 방금 읽은 목록은 상태 표지");
  const rereading = draw({ refreshing: true, reading: true });
  assert.ok(rereading.some(n => n.type === "a" && n.children.join("") === "배포 카드 받기"), "여는 길은 남아요");
  assert.equal(rereading.find(n => n.props["data-testid"] === "card-link-reading")?.children.join(""), "배포 대상을 다시 읽고 있어요. 끝나야 카드를 받을 수 있어요.");
  assert.equal(rereading.find(n => fn(n, "RequestCard"))?.props.readingTargets, true);
  const form = nodes(requestHarness().render({ readingTargets: true }));
  assert.equal(form.find(n => n.type === "Button" && n.props.type === "submit")?.props.disabled, true, "읽는 동안 제출이 켜져 있어요");
  assert.equal(draw({}).some(n => n.props["data-testid"] === "card-link-reading"), false);
});

// ── ORB-434 화면: 배포 카드 발급에 사람이 보던 커밋(expectedCommit)을 싣고, 그 사이 바뀌면(409 COMMIT_CHANGED) '바뀌어서 멈췄어요' + 다시 읽기 ──
const HEAD_COMMIT = "a".repeat(40);
const CHANGED_RAW = "COMMIT_CHANGED: 그 사이 배포 branch 의 commit 이 바뀌어서 멈췄어요. 지금 commit 을 다시 확인하고 카드를 받아 주세요";
const changedError = () => new ApiError(409, { code: "HOLD", message: CHANGED_RAW, detail: { expectedCommit: HEAD_COMMIT, currentCommit: "b".repeat(40) } });
const textOf = (n: unknown): string => nodes(n).map(x => x.children.filter(c => typeof c === "string").join("")).join("");
const submitForm = (tree: unknown) => nodes(tree).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });

test("ORB-434 409 COMMIT_CHANGED 는 코드가 아니라 '바뀌어서 멈췄어요'로 읽혀요 - 서버 글 · 코드만 온 글 모두", () => {
  assert.equal(new ApiError(409, { code: "HOLD", message: CHANGED_RAW }).message, deployText.COMMIT_CHANGED_TEXT);
  assert.equal(new ApiError(409, { code: "HOLD", message: "COMMIT_CHANGED" }).message, deployText.COMMIT_CHANGED_TEXT);
  assert.equal(new ApiError(409, { code: "HOLD", message: CHANGED_RAW }).hint, "COMMIT_CHANGED");
  assert.match(deployText.COMMIT_CHANGED_TEXT, /바뀌어서 멈췄어요\. 커밋을 다시 확인하고 카드를 받아 주세요\.$/);
  // 카드를 받은 뒤 바뀐 것(STALE_COMMIT)은 그대로 따로예요
  assert.notEqual(deployText.deployErrorText("STALE_COMMIT"), deployText.COMMIT_CHANGED_TEXT);
});

test("ORB-434 일반 「배포 카드 받기」: 배포할 커밋을 먼저 읽어 보이고, 읽기 전에는 카드를 받지 않으며, 받을 때 그 커밋을 그대로 보내요", async () => {
  const headPath = "/api/deploy/targets/t/head?root=root&branch=main&remote=origin";
  let reloads = 0;
  const queries: Record<string, unknown> = {};
  const h = requestHarness(queries);
  // 읽기 전: 확인 중이라고 말하고 제출 버튼은 꺼져 있어요 - 눌러도 POST 없음
  let tree = h.render({ selectedTargetId: "t" });
  assert.match(textOf(nodes(tree).find(n => n.props["data-testid"] === "deploy-head")), /배포할 커밋을 확인하고 있어요/);
  assert.equal(nodes(tree).find(n => n.type === "Button" && n.props.type === "submit")?.props.disabled, true);
  await submitForm(tree);
  assert.equal(h.sent.length, 0, "커밋을 읽기 전에 카드를 받았어요");
  // 읽은 뒤: 사람에게 짧은 id 를 보이고, 보낼 때는 온전한 id
  queries[headPath] = { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null, reload() { reloads++; } };
  queries["POST /api/deploy/targets/t/cards"] = { id: "card", payload: { commit: HEAD_COMMIT } };
  tree = h.render({ selectedTargetId: "t" });
  const shown = nodes(tree).find(n => n.props["data-testid"] === "deploy-head")!;
  assert.equal(nodes(shown).find(n => n.type === "code")?.children.join(""), HEAD_COMMIT.slice(0, 12));
  assert.equal(nodes(tree).find(n => n.type === "Button" && n.props.type === "submit")?.props.disabled, false);
  await submitForm(tree);
  assert.equal(h.sent.length, 1);
  const [path, body] = h.sent[0] as [string, Record<string, unknown>];
  assert.equal(path, "/api/deploy/targets/t/cards");
  assert.equal(body.expectedCommit, HEAD_COMMIT);
  // branch 를 바꾸면 읽는 주소가 바뀌어(그 주소의 읽기는 아직 없음) 다시 카드를 받지 않아요
  nodes(tree).find(n => n.type === "Field" && n.props.label === "배포 branch")!.children.flatMap(nodes).find(n => n.type === "Input")!.props.onChange({ target: { value: "release" } });
  tree = h.render({ selectedTargetId: "t" });
  assert.equal(nodes(tree).find(n => n.type === "Button" && n.props.type === "submit")?.props.disabled, true, "branch 를 바꿨는데 옛 커밋으로 카드를 받을 수 있어요");
  assert.equal(reloads, 0);
});

test("ORB-434 일반 양식에서 409 COMMIT_CHANGED: '바뀌어서 멈췄어요'와 「커밋 다시 읽기」 - 누르면 커밋을 다시 읽고 오류를 지워요", async () => {
  const headPath = "/api/deploy/targets/t/head?root=root&branch=main&remote=origin";
  let reloads = 0;
  const queries: Record<string, unknown> = {
    [headPath]: { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null, reload() { reloads++; } },
    get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(changedError()); },
  };
  const h = requestHarness(queries);
  await submitForm(h.render({ selectedTargetId: "t" }));
  const tree = h.render({ selectedTargetId: "t" });
  const alert = nodes(tree).find(n => n.props.role === "alert")!;
  assert.match(textOf(alert), /바뀌어서 멈췄어요/);
  const again = nodes(alert).find(n => n.type === "Button" && n.children.join("") === "커밋 다시 읽기")!;
  again.props.onClick();
  assert.equal(reloads, 1);
  assert.equal(nodes(h.render({ selectedTargetId: "t" })).some(n => n.props.role === "alert"), false, "다시 읽었는데 옛 오류가 남았어요");
});

// 「배포 칸으로」가 실제로 배포 칸(일반 양식)을 펴고 초점을 옮기는지 - openDeployForm 은 node 의 document 를 읽어요
const deployFormOpened = (click: () => void) => {
  const form = { tagName: "DETAILS", open: false, focused: 0, scrollIntoView() {}, querySelector: () => null, focus() { form.focused++; } };
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { getElementById: (id: string) => id === guide.DEPLOY_FORM_ID ? form : null };
  try { click(); } finally { g.document = before; }
  return form.open && form.focused === 1;
};

test("ORB-434 이어서 배포: 두 발급 호출 모두 합친 커밋을 기대 커밋으로 보내고, 409 면 이 자리를 끄고 「배포 칸으로」를 보여요", async () => {
  const listed = { error: null, data: { canApprove: true, targets: [{ id: "stage", name: "시험", enabled: true, parameters: {} }] } };
  const pushed = { error: null, data: { state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" } };
  let pushReloads = 0;
  // 1) 매개변수가 모두 고정인 대상 - ActionButton 의 issue()
  const ok = requestHarness({ ...followHeadFor("stage"), "/api/deploy/targets?projectId=p": listed, "/api/projects/p/repos/root/push": pushed,
    "POST /api/deploy/targets/stage/cards": { id: "issued", payload: { commit: "merged" } } });
  await nodes(ok.renderFollow()).find(n => n.type === "ActionButton")!.props.onAct();
  assert.equal((ok.sent[0] as [string, Record<string, unknown>])[1].expectedCommit, "merged");
  const failing = requestHarness({ ...followHeadFor("stage"), "/api/deploy/targets?projectId=p": listed,
    "/api/projects/p/repos/root/push": { ...pushed, reload() { pushReloads++; } },
    get ["POST /api/deploy/targets/stage/cards"]() { return Promise.reject(changedError()); } });
  assert.equal(nodes(failing.renderFollow()).some(n => n.props["data-testid"] === "commit-changed-next"), false);
  // 리뷰 C 낮음: 합친 커밋에 묶인 자리라 「커밋 다시 읽기」는 같은 요청을 되풀이할 뿐이었다 - 지금 커밋은 배포 칸에서 받으라고 말해요
  await assert.rejects(nodes(failing.renderFollow()).find(n => n.type === "ActionButton")!.props.onAct(), (e: Error) => e.message === deployText.FOLLOW_COMMIT_MOVED_TEXT);
  assert.equal(deployText.FOLLOW_COMMIT_MOVED_TEXT, "합친 뒤 branch 가 더 움직였어요. 배포 칸에서 지금 커밋으로 카드를 받아 주세요.");
  const after409 = nodes(failing.renderFollow());
  const stopped = after409.find(n => n.type === "ActionButton")!;
  assert.equal(stopped.props.disabled, true, "409 뒤에도 같은 합친 커밋으로 카드를 다시 받을 수 있어요");
  assert.equal(stopped.props.disabledReason, deployText.FOLLOW_COMMIT_MOVED_TEXT);
  assert.equal(after409.some(n => n.type === "Button" && n.children.join("") === "커밋 다시 읽기"), false, "막다른 「커밋 다시 읽기」가 남았어요");
  const next = after409.find(n => n.props["data-testid"] === "commit-changed-next")!;
  assert.equal(next.children.join(""), "배포 칸으로");
  assert.ok(deployFormOpened(() => next.props.onClick()), "「배포 칸으로」가 배포 칸을 펴지 않아요");
  assert.equal(pushReloads, 0);
  // 2) 고를 매개변수가 있는 대상 - RequestCard(follow)
  const followHead = { [HEAD_PATH]: { data: { commit: "merged", tree: "c".repeat(40) }, error: null, reload() {} } };
  const req = requestHarness({ ...followHead, "POST /api/deploy/targets/t/cards": { id: "card", payload: { commit: "merged" } } });
  let accepted = 0;
  await submitForm(req.render({ selectedTargetId: "t", root: "root", follow: { branch: "main", remote: "origin", commit: "merged", accept() { accepted++; } } }));
  assert.equal((req.sent[0] as [string, Record<string, unknown>])[1].expectedCommit, "merged");
  assert.equal(accepted, 1);
  // 받은 카드의 커밋을 다시 대조하는 막힘은 그대로(이슈 #434)
  const other = requestHarness({ ...followHead, "POST /api/deploy/targets/t/cards": { id: "card", payload: { commit: "other" } } });
  await submitForm(other.render({ selectedTargetId: "t", root: "root", follow: { branch: "main", remote: "origin", commit: "merged", accept() { accepted++; } } }));
  assert.match(textOf(nodes(other.render({ selectedTargetId: "t", root: "root", follow: { branch: "main", remote: "origin", commit: "merged", accept() {} } })).find(n => n.props.role === "alert")), /그 사이 branch가 바뀌었어요/);
  assert.equal(accepted, 1);
  // 고를 매개변수가 있는 이어서 배포 양식의 409 도 같은 말 + 「배포 칸으로」(다시 읽기 대신)
  const followProps = { selectedTargetId: "t", root: "root", follow: { branch: "main", remote: "origin", commit: "merged", accept() { accepted++; } } };
  const moved = requestHarness({ ...followHead, get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(changedError()); } });
  await submitForm(moved.render(followProps));
  const alert = nodes(moved.render(followProps)).find(n => n.props.role === "alert")!;
  assert.equal(nodes(alert).find(n => n.type === "p")!.children.filter(c => typeof c === "string").join(""), deployText.FOLLOW_COMMIT_MOVED_TEXT);
  assert.equal(nodes(alert).some(n => n.type === "Button" && n.children.join("") === "커밋 다시 읽기"), false);
  const toForm = nodes(alert).find(n => n.type === "Button" && n.children.join("") === "배포 칸으로")!;
  assert.ok(deployFormOpened(() => toForm.props.onClick()));
  assert.equal(accepted, 1);
});

test("ORB-434 커밋을 다시 읽지 못하면 옛 커밋이 남아 있어도 카드를 받지 않고, 그 자리의 「커밋 다시 읽기」가 다시 읽어요", async () => {
  const headPath = "/api/deploy/targets/t/head?root=root&branch=main&remote=origin";
  let reloads = 0;
  const h = requestHarness({ [headPath]: { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: new Error("배포할 커밋을 읽지 못했어요."), reload() { reloads++; } } });
  const tree = h.render({ selectedTargetId: "t" });
  assert.equal(nodes(tree).find(n => n.type === "Button" && n.props.type === "submit"), undefined, "읽기에 실패했는데 옛 커밋으로 카드를 받을 수 있어요");
  await submitForm(tree);
  assert.equal(h.sent.length, 0);
  const shown = nodes(tree).find(n => n.props["data-testid"] === "deploy-head")!;
  assert.equal(shown.props.role, "alert");
  assert.match(textOf(shown), /배포할 커밋을 읽지 못했어요/);
  assert.equal(nodes(shown).some(n => n.type === "code"), false, "읽지 못한 커밋을 배포할 커밋처럼 보여요");
  nodes(shown).find(n => n.type === "Button" && n.children.join("") === "커밋 다시 읽기")!.props.onClick();
  assert.equal(reloads, 1);
});

test("ORB-434 이어서 배포: 다시 읽은 원격 커밋이 합친 커밋과 다르면 같은 요청을 되풀이하지 않고 꺼진 까닭을 보여요", async () => {
  const listed = { error: null, data: { canApprove: true, targets: [{ id: "stage", name: "시험", enabled: true, parameters: {} }] } };
  const push = { error: null, refreshing: false, data: { state: "up-to-date", sha: "merged", localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" },
    reload() { push.data = { ...push.data, sha: "moved" }; } }; // 그 사이 누가 branch 에 더 올렸어요
  const h = requestHarness({ ...followHeadFor("stage"), "/api/deploy/targets?projectId=p": listed, "/api/projects/p/repos/root/push": push,
    get ["POST /api/deploy/targets/stage/cards"]() { return Promise.reject(changedError()); } });
  await assert.rejects(nodes(h.renderFollow()).find(n => n.type === "ActionButton")!.props.onAct());
  // 리뷰 C 낮음: 원격을 다시 읽어도(알림 등) 합친 커밋은 그대로라 이 자리에서는 카드를 받을 길이 없어요 - 다음 길은 배포 칸 하나
  push.reload();
  const tree = nodes(h.renderFollow());
  const button = tree.find(n => n.type === "ActionButton")!;
  assert.equal(button.props.disabled, true, "branch 가 움직였는데 같은 카드 요청을 다시 보낼 수 있어요");
  assert.equal(button.props.disabledReason, deployText.FOLLOW_COMMIT_MOVED_TEXT);
  assert.equal(tree.some(n => n.type === "Button" && n.children.join("") === "원격 다시 읽기"), false, "다시 읽어도 같은 막힘인 「원격 다시 읽기」를 보여요");
  assert.ok(tree.some(n => n.props["data-testid"] === "commit-changed-next"));
});

const HEAD_PATH = "/api/deploy/targets/t/head?root=root&branch=main&remote=origin";
const submitButton = (tree: unknown) => nodes(tree).find(n => n.type === "Button" && n.props.type === "submit")!;
const headLine = (tree: unknown) => nodes(tree).find(n => n.props["data-testid"] === "deploy-head")!;

test("리뷰 C 중간 1: 사람이 본 커밋은 고정이에요 - 알림으로 다시 읽은 값이 다르면 「앞 → 뒤」를 보이고 제출을 끄며, 「새 커밋으로 다시 확인」을 눌러야 새 값을 보내요", async () => {
  const B = "b".repeat(40);
  const head = { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null as Error | null, reload() {} };
  const h = requestHarness({ [HEAD_PATH]: head, "POST /api/deploy/targets/t/cards": { id: "card", payload: { commit: B } } });
  let tree = h.render({ selectedTargetId: "t" });
  assert.equal(nodes(headLine(tree)).find(n => n.type === "code")?.children.join(""), HEAD_COMMIT.slice(0, 12));
  // 그 사이 누가 배포 branch 에 올리고, 아무 알림에 head 를 다시 읽었어요
  head.data = { commit: B, tree: "d".repeat(40) };
  tree = h.render({ selectedTargetId: "t" });
  const line = headLine(tree);
  assert.match(textOf(line), /그 사이 커밋이 바뀌었어요\(/);
  assert.deepEqual(nodes(line).filter(n => n.type === "code").map(n => n.children.join("")), [HEAD_COMMIT.slice(0, 12), B.slice(0, 12)], "앞 → 뒤 두 커밋을 보여요");
  assert.equal(submitButton(tree).props.disabled, true, "바뀐 커밋을 사람이 확인하지 않았는데 제출이 켜져 있어요");
  await submitForm(tree);
  assert.equal(h.sent.length, 0, "사람이 본 적 없는 커밋으로 카드를 받았어요");
  // 사람이 새 커밋을 확인한 뒤에만 그 값을 보내요
  const adopt = nodes(line).find(n => n.type === "Button")!;
  assert.equal(adopt.children.join(""), "새 커밋으로 다시 확인");
  adopt.props.onClick();
  tree = h.render({ selectedTargetId: "t" });
  assert.equal(nodes(headLine(tree)).find(n => n.type === "code")?.children.join(""), B.slice(0, 12));
  assert.doesNotMatch(textOf(headLine(tree)), /바뀌었어요/);
  assert.equal(submitButton(tree).props.disabled, false);
  await submitForm(tree);
  assert.equal((h.sent[0] as [string, Record<string, unknown>])[1].expectedCommit, B);
});

test("리뷰 C 중간 1: 고정한 커밋이 있어도 다시 읽기가 실패하면 카드를 받지 않아요", async () => {
  const head = { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null as Error | null, reload() {} };
  const h = requestHarness({ [HEAD_PATH]: head });
  h.render({ selectedTargetId: "t" });
  head.error = new Error("배포할 커밋을 읽지 못했어요.");
  const tree = h.render({ selectedTargetId: "t" });
  assert.equal(submitButton(tree), undefined);
  await submitForm(tree);
  assert.equal(h.sent.length, 0, "읽기에 실패했는데 고정한 옛 커밋으로 카드를 받았어요");
});

test("리뷰 C 중간 1: 대상 · branch 를 바꾸면 고정을 바로 비워요 - 돌아와도 옛 커밋이 살아나지 않고 그 주소에서 새로 읽은 값을 봐요", async () => {
  const D = "d".repeat(40);
  const main = { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null, reload() {} };
  const h = requestHarness({ [HEAD_PATH]: main, "POST /api/deploy/targets/t/cards": { id: "card", payload: { commit: D } } });
  let tree = h.render({ selectedTargetId: "t" });
  const branchInput = (t: unknown) => nodes(t).find(n => n.type === "Field" && n.props.label === "배포 branch")!.children.flatMap(nodes).find(n => n.type === "Input")!;
  branchInput(tree).props.onChange({ target: { value: "release" } });
  tree = h.render({ selectedTargetId: "t" }); // release 는 아직 읽지 않았어요
  assert.match(textOf(headLine(tree)), /배포할 커밋을 확인하고 있어요/);
  main.data = { commit: D, tree: "e".repeat(40) }; // 그 사이 main 이 움직였어요
  branchInput(tree).props.onChange({ target: { value: "main" } });
  tree = h.render({ selectedTargetId: "t" });
  assert.doesNotMatch(textOf(headLine(tree)), /바뀌었어요/, "주소를 바꿨다 돌아왔는데 옛 고정이 살아났어요");
  assert.equal(nodes(headLine(tree)).find(n => n.type === "code")?.children.join(""), D.slice(0, 12));
  await submitForm(tree);
  assert.equal((h.sent[0] as [string, Record<string, unknown>])[1].expectedCommit, D);
});
test("리뷰 C2 낮음: 이어서 배포에서 409 없이 원격 커밋만 합친 커밋과 다르거나 push 를 안 했으면 발급을 끄고 그 까닭을 말해요", () => {
  const listed = { error: null, data: { canApprove: true, targets: [{ id: "stage", name: "시험", enabled: true, parameters: {} }] } };
  const scene = (state: string, sha: string, pushed: boolean) => nodes(requestHarness({ ...followHeadFor("stage"), "/api/deploy/targets?projectId=p": listed,
    "/api/projects/p/repos/root/push": { error: null, refreshing: false, data: { state, sha, localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" }, reload() {} },
  }).renderFollow({ pushed }));
  for (const [state, sha, pushed, why] of [["up-to-date", "moved", true, "원격에 있는 커밋을 다시 확인해 주세요."],
    ["ahead", "merged", false, "이 커밋을 원격으로 push한 뒤 배포 카드를 받을 수 있어요."]] as const) {
    const tree = scene(state, sha, pushed);
    const button = tree.find(n => n.type === "ActionButton")!;
    assert.equal(button.props.disabled, true, `${why} 인데 카드를 받을 수 있어요`);
    assert.equal(button.props.disabledReason, why);
    assert.ok(tree.some(n => n.type === "Button" && n.children.join("") === "원격 다시 읽기"), "409 가 아닌 막힘에는 원격 다시 읽기가 있어요");
    assert.equal(tree.some(n => n.props["data-testid"] === "commit-changed-next"), false);
  }
  // 대조: 원격에 합친 커밋이 그대로 있으면 켜져요
  assert.equal(scene("up-to-date", "merged", true).find(n => n.type === "ActionButton")!.props.disabled, false);
});

test("리뷰 C2 다음에 1: 매개변수를 고르는 이어서 배포 양식도 409 뒤에는 제출을 끄고, 그 까닭은 바로 아래 알림 글이에요", async () => {
  const followProps = { selectedTargetId: "t", root: "root", follow: { branch: "main", remote: "origin", commit: "merged", accept() {} } };
  const moved = requestHarness({ [HEAD_PATH]: { data: { commit: "merged", tree: "c".repeat(40) }, error: null, reload() {} },
    get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(changedError()); } });
  assert.equal(submitButton(moved.render(followProps)).props.disabled, false);
  await submitForm(moved.render(followProps));
  const again = moved.render(followProps);
  const stuck = submitButton(again);
  assert.equal(stuck.props.disabled, true, "409 뒤에도 같은 합친 커밋으로 다시 낼 수 있어요");
  const why = nodes(again).find(n => n.props.id !== undefined && n.props.id === stuck.props["aria-describedby"]);
  assert.equal(why?.children.filter(c => typeof c === "string").join(""), deployText.FOLLOW_COMMIT_MOVED_TEXT, "꺼진 제출의 까닭이 그 글이 아니에요");
  await submitForm(again);
  assert.equal(moved.sent.length, 1, "409 뒤 제출이 같은 요청을 다시 보내요");
  // 대조: 일반 양식의 409 는 「커밋 다시 읽기」로 풀 수 있어 이 꺼짐이 없어요(커밋 고정이 따로 막아요)
  const plain = requestHarness({ [HEAD_PATH]: { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null, reload() {} },
    get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(changedError()); } });
  await submitForm(plain.render({ selectedTargetId: "t" }));
  assert.equal(submitButton(plain.render({ selectedTargetId: "t" })).props.disabled, false);
});

test("리뷰 C2 다음에 3: 바뀜 줄이 뜬 동안 「이대로 다시 확인하고 카드 받기」도 꺼지고 까닭을 말해요", async () => {
  const head = { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null as Error | null, reload() {} };
  const h = requestHarness({ [HEAD_PATH]: head,
    get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(new ApiError(409, { code: "HOLD", message: "STALE_JOB_CONFIG" })); } });
  const props = { selectedTargetId: "t", canConfigure: true };
  await submitForm(h.render(props));
  const reconfirm = (tree: unknown) => nodes(tree).find(n => n.type === "Button" && n.children.join("") === "이대로 다시 확인하고 카드 받기")!;
  const why = (tree: unknown) => nodes(tree).find(n => n.type === "Why" && n.props.id === "request-reconfirm-why")!;
  const before = h.render(props);
  assert.equal(reconfirm(before).props.disabled, false, "커밋이 그대로인데 다시 확인이 꺼져요");
  assert.equal(why(before).props.why, null);
  head.data = { commit: "d".repeat(40), tree: "c".repeat(40) }; // 알림으로 다시 읽었더니 커밋이 바뀌었어요
  const after = h.render(props);
  assert.equal(reconfirm(after).props.disabled, true, "바뀜 줄이 떴는데 다시 확인이 켜져 있어요");
  assert.equal(why(after).props.why, "「새 커밋으로 다시 확인」을 먼저 눌러 주세요.");
  assert.equal(reconfirm(after).props["aria-describedby"], "request-reconfirm-why");
  head.error = new Error("배포할 커밋을 읽지 못했어요.");
  assert.equal(why(h.render(props)).props.why, "배포할 커밋을 아직 확인하지 못했어요.");
});

test("리뷰 C2 다음에 4: 토큰을 확인하지 못해 값을 가린 대상은 카드 받기 양식에 가린 글을 값 칸 · 선택지로 보이지 않고, 제출을 끄고 까닭을 말해요", async () => {
  const MASK = "(토큰을 확인하지 못해 가렸어요)";
  const hiddenTarget = { id: "t", name: "가린 대상", enabled: true, parametersHidden: "token-unverified",
    parameters: { ENV: { kind: "fixed", value: MASK }, ZONE: { kind: "enum", values: [MASK, MASK] } } };
  const head = { [HEAD_PATH]: { data: { commit: HEAD_COMMIT, tree: "c".repeat(40) }, error: null, reload() {} } };
  const h = requestHarness(head);
  const tree = h.render({ selectedTargetId: "t", targets: [hiddenTarget] });
  assert.equal(JSON.stringify(tree).includes(MASK), false, "가린 글이 값 칸이나 선택지로 보여요");
  const submit = submitButton(tree);
  assert.equal(submit.props.disabled, true, "가린 값으로 카드를 받을 수 있어요");
  const why = nodes(tree).find(n => n.props["data-testid"] === "deploy-params-hidden")!;
  assert.equal(why.children.join(""), "토큰을 확인하지 못해 값을 가렸어요. 잠시 뒤 다시 열어 주세요.");
  assert.equal(submit.props["aria-describedby"], why.props.id);
  await submitForm(tree);
  assert.equal(h.sent.length, 0, "가린 글을 매개변수 값으로 보내요");
  // 낡은 설정으로 멈춘 뒤 목록을 다시 읽었더니 가린 대상이면 「이대로 다시 확인하고 카드 받기」도 꺼지고 같은 까닭을 가리켜요
  const staleH = requestHarness({ ...head, get ["POST /api/deploy/targets/t/cards"]() { return Promise.reject(new ApiError(409, { code: "HOLD", message: "STALE_JOB_CONFIG" })); } });
  await submitForm(staleH.render({ selectedTargetId: "t", canConfigure: true }));
  const masked = staleH.render({ selectedTargetId: "t", canConfigure: true, targets: [hiddenTarget] });
  const reconfirm = nodes(masked).find(n => n.type === "Button" && n.children.join("") === "이대로 다시 확인하고 카드 받기")!;
  assert.equal(reconfirm.props.disabled, true, "가린 대상으로 다시 확인하고 카드를 받을 수 있어요");
  assert.equal(reconfirm.props["aria-describedby"], "request-hidden-why");
  // 대조: 가리지 않은 대상은 칸과 선택지가 그대로 나오고 제출이 켜져 있어요
  const open = requestHarness(head).render({ selectedTargetId: "t",
    targets: [{ id: "t", name: "대상", enabled: true, parameters: { ENV: { kind: "fixed", value: "prod" }, ZONE: { kind: "enum", values: ["a", "b"] } } }] });
  assert.equal(submitButton(open).props.disabled, false);
  assert.deepEqual(nodes(open).filter(n => n.type === "Field" && ["ENV", "ZONE"].includes(n.props.label)).map(n => n.props.label), ["ENV", "ZONE"]);
  assert.deepEqual(nodes(open).filter(n => n.type === "NativeSelectOption" && n.children.join("") !== "" && ["a", "b"].includes(n.children.join(""))).map(n => n.children.join("")), ["a", "b"]);
  assert.equal(nodes(open).some(n => n.props["data-testid"] === "deploy-params-hidden"), false);
});
