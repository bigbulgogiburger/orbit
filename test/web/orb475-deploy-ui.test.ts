// ORB-475 D6 - 배포 화면의 순서 배선: 대상 목록의 단계 줄 · 순서 고르기(저장소 하나 · 다른 대상 없음이면 칸 숨김, 값이 있으면 비울 수 있게 보임) ·
// 카드 받기의 저장소 고정(R6) · 단계 표지(색 + 기호 + 글자) · 막혔을 때 이유와 「<대상>에 먼저 배포」 · 이어서 배포의 저장소 거르기 · 새 HOLD 코드의 화면 글.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as deployWizard from "../../ui/src/lib/deploy-wizard.ts";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as guide from "../../ui/src/lib/deploy-guide.ts";
import * as deployRulesHelp from "../../ui/src/lib/deploy-rules-help.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as confirmText from "../../ui/src/lib/confirm.ts";
import { branchName } from "../../ui/src/lib/merge-gate.ts";
import { repoBranchOf } from "../../ui/src/lib/work-links.ts";
import { TARGET_STATE } from "../../ui/src/lib/labels.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import { fieldAria } from "../helpers/field-mock.ts";
import type { OrderView } from "../../src/deploy/types.ts";

const { afterChoices, deployErrorText, orderChainNames, orderChainText, orderNext, orderOfDetail, repoChoicesFor, showAfterField, showRepoField, ORDER_STEP } = deployText;
const read = (rel: string) => readFileSync(new URL("../../" + rel, import.meta.url), "utf8");
const T = (id: string, name: string, extra: Record<string, unknown> = {}): { id: string; name: string; enabled: boolean; parameters: {}; version: number; [key: string]: unknown } => ({ id, name, enabled: true, parameters: {}, version: 1, ...extra });
const dev = T("dev", "dev"), qa = T("qa", "qa", { after: "dev" }), prod = T("prod", "운영", { after: "qa" });
const REPOS = [{ rootCommit: "r-front", name: "화면" }, { rootCommit: "r-pay", name: "결제" }];

// ── 순수 함수 ──
test("ORB-475 D6 대상 목록의 단계 줄: dev → qa → 운영, 지운 대상 · 고리에서 멈춤, 먼저 칸이 없으면 줄 없음", () => {
  assert.equal(orderChainText(orderChainNames([dev, qa, prod], prod)!), "dev → qa → 운영");
  assert.equal(orderChainNames([dev, qa, prod], dev), null, "먼저 칸이 없으면 지금처럼 아무것도 그리지 않아요");
  assert.deepEqual(orderChainNames([prod], prod), ["지운 대상", "운영"]);
  const a = T("a", "A", { after: "b" }), b = T("b", "B", { after: "a" });
  assert.deepEqual(orderChainNames([a, b], a), ["A", "B", "A"], "고리여도 끝나요(돌아온 대상에서 멈춤)");
});

test("ORB-475 D6 먼저 배포할 대상 고르기: 자기 자신 · 꺼진 · 지우는 중 · 고리가 되는 대상은 빼요", () => {
  const off = T("off", "off", { archived: true }), gone = T("gone", "gone", { deleting: true });
  assert.deepEqual(afterChoices([dev, qa, prod, off, gone], dev).map((t) => t.id), [], "dev 를 앞에 둔 qa · 운영을 고르면 고리예요");
  assert.deepEqual(afterChoices([dev, qa, prod, off, gone], prod).map((t) => t.id), ["dev", "qa"]);
  assert.deepEqual(afterChoices([dev, qa], null).map((t) => t.id), ["dev", "qa"], "새 대상은 켜진 대상 아무거나");
});

test("ORB-475 D6 칸 숨김: 저장소 하나 · 고를 대상 없음이면 숨기고, 이미 값이 있으면 비울 수 있게 보여요(풀 수 없는 막힘 금지)", () => {
  assert.equal(showRepoField([REPOS[0]!], undefined), false);
  assert.equal(showRepoField(REPOS, undefined), true);
  assert.equal(showRepoField([REPOS[0]!], "r-pay"), true);
  assert.equal(showAfterField([], undefined), false);
  assert.equal(showAfterField([dev], undefined), true);
  assert.equal(showAfterField([], "dev"), true, "앞 대상이 꺼지고 다른 대상이 없어도 비울 수 있어요");
  assert.deepEqual(repoChoicesFor(REPOS, { repoRoot: "r-pay" }).map((r) => r.name), ["결제"], "저장소를 정한 대상은 그 저장소만(R6)");
  assert.deepEqual(repoChoicesFor(REPOS, {}).map((r) => r.name), ["화면", "결제"]);
});

const view = (o: Partial<OrderView>): OrderView => ({ chain: [], hold: null, ...o });
test("ORB-475 D6 막혔을 때 다음 길: 아직이면 「<대상>에 먼저 배포」, 위임 기록 없음 · 쓸 수 없는 대상이면 순서 설정, 기다리는 이슈면 이슈로, 모름이면 다시 확인", () => {
  const missing = view({ chain: [{ targetId: "dev", name: "dev", state: "missing" }, { targetId: "qa", name: "qa", state: "succeeded" }], hold: "AFTER_NOT_DEPLOYED", reason: "AFTER_NOT_DEPLOYED: 먼저 배포할 대상(dev)에 이 커밋이 아직 성공하지 않았어요. 그 대상에 먼저 배포해 주세요", holdTargetId: "dev" });
  const m = orderNext(missing, [dev, qa, prod], prod)!;
  assert.equal(m.text, "먼저 배포할 대상(dev)에 이 커밋이 아직 성공하지 않았어요. 그 대상에 먼저 배포해 주세요");
  assert.deepEqual(m.next, { kind: "deploy-first", targetId: "dev", label: "dev에 먼저 배포" });
  const unrecorded = orderNext(view({ chain: [{ targetId: "qa", name: "qa", state: "unknown" }], hold: "AFTER_NOT_DEPLOYED", holdTargetId: "qa" }), [dev, qa, prod], prod)!;
  assert.deepEqual(unrecorded.next, { kind: "settings", targetId: "prod", label: "운영 순서 설정 열기" }, "확인할 근거가 없으면 순서를 비우는 길");
  assert.match(unrecorded.text, /위임 커밋 기록이 없어서라면.*비워 주세요/, "코드만 와도 두 길을 다 말해요");
  const gone = orderNext(view({ chain: [{ targetId: "x", name: null, state: "unavailable" }], hold: "AFTER_TARGET_UNAVAILABLE", holdTargetId: "x" }), [prod], T("p2", "주문", { after: "x" }))!;
  assert.equal(gone.next?.kind, "settings");
  assert.deepEqual(orderNext(view({ hold: "ORDER_WAITING", holdWorkId: "wrk-1" }), [], prod)!.next, { kind: "work", workId: "wrk-1", label: "기다리는 이슈 보기" });
  assert.deepEqual(orderNext(view({ hold: "ORDER_UNKNOWN" }), [], prod)!.next, { kind: "retry", label: "다시 확인" });
  assert.equal(orderNext(view({ chain: [{ targetId: "dev", name: "dev", state: "succeeded" }] }), [], prod), null, "풀렸으면 막힘 줄이 없어요");
  assert.equal(orderOfDetail({ order: missing }), missing);
  assert.equal(orderOfDetail({ expectedCommit: "x" }), null);
  // 단계 표지는 색만으로 가르지 않아요
  for (const s of Object.values(ORDER_STEP)) { assert.ok(s.sym.length > 0); assert.match(s.word, /[가-힣]/); }
  assert.equal(new Set(Object.values(ORDER_STEP).map((s) => s.sym)).size, 5);
});

test("ORB-475 F7 순서 설정은 같은 앞 대상을 쓰는 다른 줄을 열지 않아요", () => {
  const qaA = T("qa-a", "qa-a", { after: dev.id });
  const qaB = T("qa-b", "qa-b", { after: dev.id });
  const live = T("live", "live", { after: qaB.id });
  const unavailable = view({ chain: [{ targetId: dev.id, name: dev.name, state: "unavailable" }], hold: "AFTER_TARGET_UNAVAILABLE", holdTargetId: dev.id });
  assert.deepEqual(orderNext(unavailable, [dev, qaA, qaB], qaB)?.next,
    { kind: "settings", targetId: qaB.id, label: "qa-b 순서 설정 열기" });
  const parent = { targetId: qaB.id, name: qaB.name, state: "missing" as const };
  assert.deepEqual(orderNext({ ...unavailable, chain: [...unavailable.chain, parent] }, [dev, qaA, qaB, live], live)?.next,
    { kind: "settings", targetId: qaB.id, label: "qa-b 순서 설정 열기" });
});

test("ORB-475 D6 새 HOLD 코드는 모두 화면 문장이 있고 코드 글자가 남지 않아요(낡음 확인은 코드만 와요)", () => {
  const card = read("src/deploy/card.ts");
  const codes = new Set([...card.matchAll(/(?:holdOn|step)\([^)]*?"([A-Z][A-Z_]{3,})"/g)].map((m) => m[1]!));
  assert.deepEqual([...codes].sort(), ["AFTER_NOT_DEPLOYED", "AFTER_TARGET_UNAVAILABLE", "ORDER_UNKNOWN", "ORDER_WAITING", "TARGET_REPO_MISMATCH"]);
  for (const c of codes) {
    const s = deployErrorText(c);
    assert.notEqual(s, c, c);
    assert.ok(!s.includes(c), c);
    assert.match(s, /요\.$/, c + " 해요체");
    assert.doesNotMatch(s, /—/);
  }
  // 발급 때는 서버 문장(대상 · 이슈 이름이 든)을 그대로, 코드 접두만 뗀다
  assert.equal(deployErrorText("ORDER_WAITING: 먼저 끝나야 할 이슈가 있어요: 결제 API"), "먼저 끝나야 할 이슈가 있어요: 결제 API");
  assert.equal(new ApiError(409, { code: "HOLD", message: "AFTER_NOT_DEPLOYED: 먼저 배포할 대상(qa)에 이 커밋이 아직 성공하지 않았어요." }).hint, "AFTER_NOT_DEPLOYED");
});

// ── 그리기 ──
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (v: unknown): Node[] => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : [];
const textOf = (v: unknown): string => typeof v === "string" || typeof v === "number" ? String(v) : Array.isArray(v) ? v.map(textOf).join("") : v && typeof v === "object" && "children" in v ? textOf((v as Node).children) : "";
const named = (name: string) => (n: Node) => typeof n.type === "function" && (n.type as { name: string }).name === name;

let readSequence = 0;
const nextReadOrder = () => ++readSequence;
function harness(queries: Record<string, unknown> = {}, repos: (typeof REPOS[number] & { baseBranch?: string })[] = REPOS, postError?: ApiError | ((...args: unknown[]) => Promise<unknown>), hash = "") {
  const newFrame = () => ({ states: [] as any[], refs: [] as { current: unknown }[], index: 0, refIndex: 0 });
  const root = newFrame(), children = new Map<unknown, ReturnType<typeof newFrame>>();
  let frame = root;
  const render = (current: typeof root, draw: () => unknown) => {
    const previous = frame;
    frame = current;
    frame.index = frame.refIndex = 0;
    try { return draw(); } finally { frame = previous; }
  };
  const sent: unknown[][] = [];
  const headReads: string[] = [], toasts: unknown[] = [];
  const location = { hash };
  const module = { exports: {} as Record<string, any> };
  const jsx = (type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  const names = new Proxy({}, { get: (_t, key) => key === "__esModule" ? false : String(key) });
  const react = { useId: () => "f-", useRef: (v: unknown) => { const { refs } = frame; const k = frame.refIndex++; return refs[k] ?? (refs[k] = { current: v }); }, useEffect() {}, useLayoutEffect() {},
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    useState(v: any) { const { states } = frame; const k = frame.index++; if (!(k in states)) states[k] = typeof v === "function" ? v() : v; return [states[k], (next: any) => states[k] = typeof next === "function" ? next(states[k]) : next]; } };
  const src = read("ui/src/components/deploy.tsx") + "\nexport { RequestCard, OrderEditor };";
  runInNewContext(transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, jsx, Fragment: "Fragment", URLSearchParams, Error,
    location, window: { addEventListener() {}, removeEventListener() {} }, document: { getElementById: () => null },
    require(n: string) {
      if (n === "react") return react;
      if (n === "@/components/common") return new Proxy({ Field: "Field", fieldAria } as Record<string, unknown>, { get: (t, k) => k === "__esModule" ? false : t[String(k)] ?? String(k) });
      if (n === "@/lib/store") return { useStore: () => ({ person: { id: "owner", role: "owner" } }), bumpChange() {}, sessionStore: {} };
      if (n === "@/lib/deploy-guide") return guide;
      if (n === "@/lib/deploy-wizard") return deployWizard;
      if (n === "@/lib/deploy-text") return deployText;
      if (n === "@/lib/deploy-rules-help") return deployRulesHelp;
      if (n === "@/lib/merge-gate") return { branchName };
      if (n === "@/lib/work-links") return { repoBranchOf };
      if (n === "@/lib/empty") return empty;
      if (n === "@/lib/form-why") return formWhy;
      if (n === "@/lib/concurrent") return concurrent;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/labels") return { TARGET_STATE };
      if (n === "@/lib/confirm") return confirmText;
      if (n === "@/components/connect-paste") return { useConnectPaste: () => ({ bind: () => ({}), guard: () => false, edit() {}, reset() {} }), ConnectPastePreview: "ConnectPastePreview" };
      if (n === "@/lib/paste-connect") return { hasJenkinsCredentials: () => false };
      if (n === "@/hooks/use-directory") return { useDir: () => ({ projectOf: () => ({ repos }) }) };
      if (n === "@/hooks/use-api") return { nextReadOrder, useApi: (path: string | null) => {
        if (path?.includes("/head?")) headReads.push(path);
        return (path !== null && queries[path]) || { data: undefined, error: null, reload() {} };
      } };
      if (n === "@/lib/api") return { ApiError, enc: encodeURIComponent,
        post: (...args: unknown[]) => {
          sent.push(args);
          if (typeof postError === "function") return postError(...args);
          return postError ? Promise.reject(postError) : Promise.resolve(queries[`POST ${String(args[0])}`] ?? {});
        },
        api: async (...args: unknown[]) => { sent.push(args); return {}; } };
      return names;
    },
  });
  const action = { exports: {} as Record<string, any> }, actionFrame = newFrame();
  return {
    sent, headReads, toasts,
    card(props: Record<string, unknown>) { return render(root, () => module.exports.RequestCard({ projectId: "p", defaultId: null, pendingTargets: new Set(), readingTargets: false, canConfigure: true, reload() {}, ...props })); },
    follow(props: Record<string, unknown> = {}) { return render(root, () => module.exports.FollowOnDeploy({ projectId: "p", root: "r-front", targetRef: "refs/heads/main", commit: "c".repeat(40), pushed: true, ...props })); },
    panel(nextHash?: string, settings = false) {
      if (nextHash !== undefined) location.hash = nextHash;
      return render(nextHash === undefined ? root : newFrame(), () => module.exports.DeployPanel({ projectId: "p", settings }));
    },
    action(node: Node) {
      if (!action.exports.ActionButton) runInNewContext(transformSync(read("ui/src/components/common.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
        module: action, exports: action.exports, jsx, Fragment: "Fragment", Error,
        document: { addEventListener() {} }, requestAnimationFrame() {},
        require(n: string) {
          if (n === "react") return react;
          if (n === "cn") return { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") };
          if (n === "@/lib/confirm") return confirmText;
          if (n === "@/lib/plain") return plain;
          if (n === "@/lib/store") return { useStore: () => null, failToast: (error: unknown) => toasts.push(error) };
          return names;
        },
      });
      return render(actionFrame, () => action.exports.ActionButton({ ...node.props, children: node.children }));
    },
    component(node: Node) {
      const key = node.props.key ?? node.type;
      const child = children.get(key) ?? newFrame();
      children.set(key, child);
      return render(child, () => (node.type as (p: Node["props"]) => unknown)(node.props));
    },
    editor(props: Record<string, unknown>) { return render(root, () => module.exports.OrderEditor({ projectId: "p", reload() {}, actionVariant: "default", ...props })); },
  };
}
const headPath = (target: string, root: string, branch = "main", remote = "origin") => `/api/deploy/targets/${target}/head?` + new URLSearchParams({ root, branch, remote }).toString();
const head = (order?: OrderView) => ({ data: { commit: "c".repeat(40), tree: "t".repeat(40), ...(order ? { order } : {}) }, readOrder: nextReadOrder(), error: null, reload() {} });
const submit = (tree: unknown) => nodes(tree).find((n) => n.type === "Button" && n.props.type === "submit");

const WAITING = view({ hold: "ORDER_WAITING", holdWorkId: "wrk-1" });
const UNKNOWN = view({ hold: "ORDER_UNKNOWN" });
const ORDER_OK = view({});
const AFTER_MISSING = view({ chain: [{ targetId: qa.id, name: qa.name, state: "missing" }], hold: "AFTER_NOT_DEPLOYED", holdTargetId: qa.id });

test("ORB-513 토큰 칸은 갱신 중에도 열리고 쓰기·비밀 갱신 대기에는 잠겨요", () => {
  const target = T("t", "대상", { transport: { kind: "https" }, settingsLocked: true, credentialRevision: 1 });
  const data = { targets: [target], canConfigure: true, canApprove: false };
  const q = { data, error: null, refreshing: true, reload() {} };
  const h = harness({ "/api/deploy/targets?projectId=p": q });
  const draw = () => nodes(h.panel(undefined, true));
  const group = () => draw().find(n => n.type === "fieldset" && n.props.className === "min-w-0 space-y-3")!;
  const token = nodes(group()).find(named("SecretInput"))!;
  assert.equal(group().props.disabled, false);
  assert.equal(draw().find(named("VerifyTarget"))?.props.disabled, true, "대상 확인은 새 목록을 기다려요");
  token.props.onBusyChange(true);
  assert.equal(group().props.disabled, true);
  token.props.reload();
  token.props.onBusyChange(false);
  assert.equal(group().props.disabled, true, "쓰기 응답 뒤 같은 목록으로 이전 토큰 상태를 쓰지 않아요");
  q.data = { ...data, targets: [{ ...target, credentialRevision: 1 }] };
  assert.equal(group().props.disabled, true, "새로 읽어도 비밀 변경 번호가 오를 때까지 기다려요");
  q.data = { ...data, targets: [{ ...target, credentialRevision: 2 }] };
  assert.equal(group().props.disabled, false);
});

test("ORB-475 U1 카드를 받는 중 대상 목록에서 다시 열어도 한 번만 POST하고 응답 뒤 잠금을 풀어요", async () => {
  const root = "r-front", commit = "c".repeat(40);
  const href = guide.deployFormHref("p", dev.id, { repoRoot: root, branch: "main", remote: "origin", commit });
  const verified = { ...dev, configHash: "hash", transport: { kind: "https" } };
  const queries = {
    "/api/deploy/targets?projectId=p": { data: { targets: [verified], canApprove: true }, error: null },
    [headPath(dev.id, root)]: head(),
  };
  const send = (tree: unknown) => nodes(tree).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  for (const succeeds of [true, false]) {
    let resolve!: (result: unknown) => void, reject!: (error: Error) => void;
    const waiting = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
    const h = harness(queries, REPOS, () => waiting, href);
    const panel = nodes(h.panel(undefined, true));
    const firstForm = panel.find(named("RequestCard"))!;
    const reopen = panel.find(n => n.type === "a" && n.props.href === guide.deployFormHref("p", dev.id))!;
    assert.ok(reopen, "대상 목록에 카드 받기 링크가 있어요");
    const first = send(h.component(firstForm));
    const newForm = nodes(h.panel(reopen.props.href, true)).find(named("RequestCard"))!;
    assert.notEqual(firstForm.props.key, newForm.props.key);
    const tree = h.component(newForm);
    const second = send(tree);
    try {
      assert.equal(h.sent.length, 1, "첫 응답 전 다시 연 양식에서 한 번 더 보냈어요");
      assert.equal(submit(tree)?.props.disabled, true);
      assert.match(textOf(tree), /배포 카드를 받는 중/);
    } finally {
      if (succeeds) resolve({ id: "card" }); else reject(new Error("발급 실패"));
      await Promise.all([first, second]);
    }
    const ready = h.component(newForm);
    assert.equal(submit(ready)?.props.disabled, false, "응답 뒤에는 새 양식에서 다시 받을 수 있어요");
    assert.doesNotMatch(textOf(ready), /배포 카드를 받는 중/);
  }
});

test("ORB-475 U2 앞 대상의 저장소가 다르면 그 저장소의 기본 branch와 origin으로 조회해요", async () => {
  const href = guide.deployFormHref("p", dev.id, { repoRoot: "r-pay", branch: "release", remote: "upstream", commit: "c".repeat(40) });
  const commit = "e".repeat(40);
  for (const branch of ["main", "stable"]) {
    const front = T(dev.id, dev.name, { repoRoot: "r-front" });
    const replies: Record<string, unknown> = { "/api/deploy/targets?projectId=p": { data: { targets: [front], canApprove: true }, error: null } };
    const queries = new Proxy(replies, { get(target, key) {
      if (typeof key !== "string" || !key.includes("/head?")) return Reflect.get(target, key);
      const q = new URLSearchParams(key.split("?")[1]);
      return q.get("root") === "r-front" && q.get("branch") === branch && q.get("remote") === "origin"
        ? { ...head(), data: { commit } }
        : { error: new Error("이 저장소에는 요청한 branch와 remote가 없어요."), reload() {} };
    } });
    const h = harness(queries, [{ ...REPOS[0]!, baseBranch: branch }, REPOS[1]!], undefined, href);
    const form = h.component(nodes(h.panel()).find(named("RequestCard"))!);
    assert.deepEqual(h.headReads, [headPath(dev.id, "r-front", branch, "origin")]);
    assert.match(textOf(form), /결제.*화면/);
    assert.equal(submit(form)?.props.disabled, false);
    await nodes(form).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
    assert.equal((h.sent[0]?.[1] as { expectedCommit: string }).expectedCommit, commit);
  }
});

test("ORB-475 T1 먼저 배포 링크로 저장소·branch·remote·커밋을 앞 대상 양식에 넘겨요", async () => {
  const root = "r-pay", branch = "release", remote = "upstream", commit = "c".repeat(40);
  const targetPath = "/api/deploy/targets?projectId=p";
  const targetsRead = (...targets: ReturnType<typeof T>[]) => ({ data: { targets, canApprove: true, canConfigure: true }, error: null, reload() {} });
  const queries = {
    [targetPath]: targetsRead(prod), [headPath(prod.id, root, branch, remote)]: head(AFTER_MISSING),
    [`/api/projects/p/repos/${root}/push`]: { data: { state: "up-to-date", sha: commit, localBranch: `refs/heads/${branch}`, branch: `refs/heads/${branch}`, remote }, error: null },
  };
  for (const fixed of [true, false]) {
    const source = harness(queries);
    const tree = fixed ? source.component(nodes(source.follow({ root, targetRef: `refs/heads/${branch}` })).find(named("FixedFollowCard"))!)
      : source.card({ root, targets: [prod], selectedTargetId: prod.id, follow: { branch, remote, commit, accept() {} } });
    const hold = source.component(nodes(tree).find(named("OrderHold"))!);
    const href = nodes(hold).find(n => n.props["data-testid"] === "order-first")!.props.href;
    const open = (front: ReturnType<typeof T>, repoRoot: string, current: string) => {
      const path = headPath(front.id, repoRoot, branch, remote);
      const dest = harness({ [targetPath]: targetsRead(front), [path]: { ...head(), data: { commit: current } } }, REPOS, undefined, href);
      const form = dest.component(nodes(dest.panel()).find(named("RequestCard"))!);
      assert.deepEqual(dest.headReads, [path]);
      return { dest, form };
    };
    const { dest, form } = open(T(qa.id, qa.name), root, commit);
    await nodes(form).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
    assert.equal((dest.sent[0]?.[1] as { expectedCommit: string }).expectedCommit, commit);
    const moved = open(T(qa.id, qa.name), root, "d".repeat(40));
    assert.equal(submit(moved.form)?.props.disabled, true);
    assert.ok(nodes(moved.form).some(n => n.props["data-testid"] === "deploy-head-adopt"));
    const sameRepo = open(T(qa.id, qa.name, { repoRoot: root }), root, "d".repeat(40));
    assert.ok(nodes(sameRepo.form).some(n => n.props["data-testid"] === "deploy-head-adopt"));
  }
});

test("ORB-475 T2 발급 오류가 없어도 after 대상의 head에 순서가 없으면 POST 0건이에요", async () => {
  const h = harness({ [headPath(prod.id, "r-front")]: head() });
  const form = h.card({ targets: [prod], selectedTargetId: prod.id });
  assert.notEqual(submit(form)?.props.disabled, false);
  await nodes(form).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  assert.equal(h.sent.length, 0);
  assert.match(textOf(form), /배포 순서를 확인하지 못했어요/);
});

test("ORB-475 T3 공통 버튼의 카드 발급 HOLD는 안내 한 곳에만 뜨고 새 head가 풀면 사라져요", async () => {
  const path = headPath(prod.id, "r-front");
  const warning = "qa에 이 커밋이 아직 성공하지 않았어요";
  const raw = `AFTER_NOT_DEPLOYED: ${warning}`;
  const err = new ApiError(409, { code: "HOLD", message: raw, detail: { order: { ...AFTER_MISSING, reason: raw } } });
  const queries = {
    "/api/deploy/targets?projectId=p": { data: { targets: [prod], canApprove: true, canConfigure: true }, error: null },
    "/api/projects/p/repos/r-front/push": { data: { state: "up-to-date", sha: "c".repeat(40), localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" }, error: null },
    [path]: head(ORDER_OK),
  };
  const h = harness(queries, REPOS, err);
  const draw = () => {
    const shortcut = h.component(nodes(h.follow()).find(named("FixedFollowCard"))!);
    return { button: h.action(nodes(shortcut).find(n => n.type === "ActionButton")!), hold: nodes(shortcut).find(named("OrderHold")) };
  };
  const btn = (tree: unknown) => nodes(tree).find(n => n.type === "Button")!;
  btn(draw().button).props.onClick({ currentTarget: { parentElement: null } });
  await new Promise(setImmediate);
  const blocked = draw();
  assert.match(textOf(h.component(blocked.hold!)), new RegExp(warning));
  assert.equal(btn(blocked.button).props.disabled, true);
  queries[path] = head(ORDER_OK);
  const ready = draw();
  assert.equal(btn(ready.button).props.disabled, false);
  assert.equal(ready.hold, undefined);
  assert.doesNotMatch(textOf(ready.button), new RegExp(warning));
  assert.doesNotMatch(textOf(blocked.button), new RegExp(warning));
  assert.deepEqual(h.toasts, []);
});

test("ORB-475 Q1 고정 매개변수 이어서 배포의 발급 HOLD는 앞 대상으로 안내하고 재요청을 막아요", async () => {
  const fixed = T("prod", "운영", { after: qa.id, parameters: { ENV: { kind: "fixed", value: "prod" } } });
  const order = view({ chain: [{ targetId: qa.id, name: qa.name, state: "missing" }], hold: "AFTER_NOT_DEPLOYED", holdTargetId: qa.id });
  const path = headPath(fixed.id, "r-front");
  const queries = {
    "/api/deploy/targets?projectId=p": { data: { targets: [fixed], canApprove: true, canConfigure: true }, error: null, reload() {} },
    "/api/projects/p/repos/r-front/push": { data: { state: "up-to-date", sha: "c".repeat(40), localBranch: "refs/heads/main", branch: "refs/heads/main", remote: "origin" }, error: null, reload() {} },
    [path]: head(ORDER_OK),
  };
  const h = harness(queries, REPOS, new ApiError(409, { code: "HOLD", message: "AFTER_NOT_DEPLOYED", detail: { order } }));
  const draw = () => {
    const tree = h.follow();
    const component = nodes(tree).find(named("FixedFollowCard"));
    return component ? h.component(component) : tree;
  };
  const button = () => nodes(draw()).find(n => n.type === "ActionButton")!;
  assert.equal(button().props.disabled, false);
  nodes(h.action(button())).find(n => n.type === "Button")!.props.onClick({ currentTarget: { parentElement: null } });
  await new Promise(setImmediate);
  assert.equal(button().props.disabled, true, "앞 대상이 막혔는데 받기가 켜져 있어요");
  const hold = nodes(draw()).find(named("OrderHold"))!;
  const first = nodes(h.component(hold)).find(n => n.props["data-testid"] === "order-first")!;
  assert.equal(textOf(first), "qa에 먼저 배포");
  assert.match(first.props.href, /[?&]deployTarget=qa(?:&|$)/);
  await assert.rejects(button().props.onAct());
  assert.deepEqual(h.sent.map(([url]) => url), ["/api/deploy/targets/prod/cards"]);
  queries[path] = head();
  assert.equal(button().props.disabled, true, "순서 판정이 빠진 읽기로 발급 HOLD를 풀지 않아요");
  queries[path] = head(ORDER_OK);
  assert.equal(button().props.disabled, false, "새 head에서 순서가 풀리면 다시 받을 수 있어요");
});

test("ORB-475 Q2 D6 기대는 앞 이슈가 없는 단계는 성공 표지 대신 기호와 글을 보여요", () => {
  const order = view({ chain: [{ targetId: qa.id, name: qa.name, state: "none" }] });
  const h = harness({ [headPath(prod.id, "r-front")]: head(order) });
  const tree = h.card({ targets: [prod], selectedTargetId: prod.id });
  assert.equal(submit(tree)?.props.disabled, false);
  const steps = h.component(nodes(tree).find(named("OrderSteps"))!);
  assert.match(textOf(steps), /qa 기대는 앞 이슈가 없어요/);
  assert.doesNotMatch(textOf(steps), /✓|성공/);
  assert.ok(nodes(steps).some(n => n.props["aria-hidden"] === "true" && textOf(n) === ORDER_STEP.none.sym));
});

test("ORB-475 Q3 실제 양식은 발급 응답을 기다리는 동안 받기 버튼을 꺼요", async () => {
  let finish!: (reason: Error) => void;
  const response = new Promise<never>((_, reject) => { finish = reject; });
  const h = harness({ [headPath(prod.id, "r-front")]: head(ORDER_OK) }, REPOS, () => response);
  const draw = () => h.card({ targets: [prod], selectedTargetId: prod.id });
  const event = { preventDefault() {}, currentTarget: { querySelectorAll: () => [] } };
  assert.equal(submit(draw())?.props.disabled, false);
  const first = nodes(draw()).find(n => n.type === "form")!.props.onSubmit(event);
  try {
    const busy = submit(draw())!;
    assert.equal(textOf(busy), "받는 중…");
    assert.equal(busy.props.disabled, true);
    await nodes(draw()).find(n => n.type === "form")!.props.onSubmit(event);
    assert.equal(h.sent.length, 1);
  } finally {
    finish(new Error("시험에서 발급 종료"));
    await first;
  }
  assert.equal(submit(draw())?.props.disabled, false);
});

test("ORB-475 N1 판정 표: 읽기 · 앞 순서 · 발급 HOLD · 고정 commit을 모두 확인해요", () => {
  const { issueGate } = deployText;
  const commit = "c".repeat(40);
  const fault = new Error("순서를 다시 읽지 못했어요");
  const statuses = ["ready", "reading", "error"] as const;
  const cases = [
    { name: "막힘 없음", failure: undefined, readOrder: 10, hasAfter: true, explicit: true, keepsFailure: false },
    { name: "발급 전 순서가 없음", failure: undefined, readOrder: 10, hasAfter: true, explicit: false, keepsFailure: false },
    { name: "발급 뒤 새 순서가 없음", failure: WAITING, readOrder: 11, hasAfter: true, explicit: false, keepsFailure: true },
    { name: "발급보다 먼저 시작한 읽기", failure: WAITING, readOrder: 9, hasAfter: true, explicit: true, keepsFailure: true },
    { name: "발급 뒤 순서 통과", failure: WAITING, readOrder: 11, hasAfter: true, explicit: true, keepsFailure: false },
    { name: "after 없는 발급 뒤 빈 순서", failure: WAITING, readOrder: 11, hasAfter: false, explicit: false, keepsFailure: false },
  ];
  for (const status of statuses) for (const orderHeld of [false, true]) for (const item of cases) {
    for (const expected of [undefined, commit, "d".repeat(40)]) {
      const expectedKind = status !== "ready" ? status
        : expected !== undefined && expected !== commit ? "moved"
        : orderHeld || item.keepsFailure ? "hold" : item.hasAfter && !item.explicit ? "error" : "ready";
      const data = { commit, order: orderHeld ? UNKNOWN : item.explicit ? ORDER_OK : undefined };
      const result = issueGate({
        head: { data, reading: status === "reading", error: status === "error" ? fault : null, readOrder: item.readOrder },
        expectedCommit: expected,
        hasAfter: item.hasAfter,
        failure: item.failure ? { order: item.failure, readOrder: 10 } : undefined,
      });
      const row = `${status} / ${orderHeld} / ${item.name} / ${expected}`;
      assert.equal(result.kind, expectedKind, row);
      if (result.kind === "ready") assert.equal(result.commit, commit, row);
      if (result.kind === "error") assert.equal(result.message, status === "error" ? fault.message : "배포 순서를 확인하지 못했어요.", row);
    }
  }
  const newerHold = issueGate({ head: { data: { commit, order: UNKNOWN }, readOrder: 11 }, hasAfter: true,
    failure: { order: WAITING, readOrder: 10 } });
  assert.equal(newerHold.order, UNKNOWN, "더 새 HOLD를 보여요");
  const olderHold = issueGate({ head: { data: { commit, order: UNKNOWN }, readOrder: 9 }, hasAfter: true,
    failure: { order: WAITING, readOrder: 10 } });
  assert.equal(olderHold.order, WAITING, "먼저 시작한 읽기는 발급 HOLD를 덮지 않아요");
});

test("ORB-475 N1 after 있는 양식은 순서 칸 없는 새 head로 발급 HOLD를 풀지 않아요", async () => {
  const err = new ApiError(409, { code: "HOLD", message: WAITING.hold!, detail: { order: WAITING } });
  const path = headPath(prod.id, "r-front");
  const queries = { [path]: head(ORDER_OK) };
  const h = harness(queries, REPOS, err);
  const props = { targets: [prod], selectedTargetId: prod.id };
  const form = () => nodes(h.card(props)).find(n => n.type === "form")!;
  const event = { preventDefault() {}, currentTarget: { querySelectorAll: () => [] } };
  await form().props.onSubmit(event);
  assert.equal(h.sent.length, 1);
  queries[path] = head();
  assert.equal(submit(h.card(props)), undefined);
  assert.ok(nodes(h.card(props)).find(named("OrderHold")));
  await form().props.onSubmit(event);
  assert.equal(h.sent.length, 1);
  queries[path] = head(ORDER_OK);
  assert.equal(submit(h.card(props))?.props.disabled, false);
});

test("ORB-475 N1 이어서 배포에서 head 다시 확인에 실패하면 이유와 다시 확인이 보이고 요청은 0건이에요", async () => {
  let reloads = 0;
  const path = headPath(prod.id, "r-front");
  const queries: Record<string, unknown> = { [path]: { ...head(UNKNOWN), reload() { reloads++; } } };
  const h = harness(queries);
  const props = { targets: [prod], selectedTargetId: prod.id, root: "r-front", follow: { branch: "main", remote: "origin", commit: "c".repeat(40), accept() {} } };
  nodes(h.card(props)).find(named("OrderHold"))!.props.retry();
  assert.equal(reloads, 1);
  queries[path] = { error: new Error("순서를 다시 읽지 못했어요"), reload() { reloads++; } };
  const failed = h.card(props);
  assert.equal(submit(failed), undefined);
  const alert = nodes(failed).find(n => n.props.role === "alert")!;
  assert.match(textOf(alert), /순서를 다시 읽지 못했어요/);
  nodes(alert).find(n => n.type === "Button" && /다시 확인/.test(textOf(n)))!.props.onClick();
  assert.equal(reloads, 2);
  await nodes(failed).find(n => n.type === "form")!.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  assert.equal(h.sent.length, 0);
});

test("ORB-475 N1 이어서 배포의 commit이 움직이면 재확인이 꺼지고 verify와 cards 요청은 0건이에요", async () => {
  const path = headPath(prod.id, "r-front");
  const queries = { [path]: head(ORDER_OK) };
  const h = harness(queries, REPOS, (path) => String(path).endsWith("/verify") ? Promise.resolve({})
    : Promise.reject(new ApiError(409, { code: "HOLD", message: "STALE_JOB_CONFIG" })));
  const props = { targets: [prod], selectedTargetId: prod.id, root: "r-front", follow: { branch: "main", remote: "origin", commit: "c".repeat(40), accept() {} } };
  const form = nodes(h.card(props)).find(n => n.type === "form")!;
  const element = { querySelectorAll: () => [] };
  form.props.ref.current = element;
  await form.props.onSubmit({ preventDefault() {}, currentTarget: element });
  assert.equal(h.sent.length, 1);
  const reconfirm = (tree: unknown) => nodes(tree).find(n => n.type === "Button" && textOf(n) === "이대로 다시 확인하고 카드 받기")!;
  assert.equal(reconfirm(h.card(props)).props.disabled, false);
  queries[path] = { ...head(ORDER_OK), data: { ...queries[path]!.data, commit: "d".repeat(40) } };
  const stopped = reconfirm(h.card(props));
  h.sent.length = 0;
  await stopped.props.onClick();
  assert.deepEqual(h.sent, []);
  assert.equal(stopped.props.disabled, true);
});

test("ORB-475 D6 R6 저장소를 정한 대상의 카드 받기는 그 저장소만 보이고 고정돼요 - 다른 저장소는 고를 수 없어요", () => {
  const pay = T("pay", "결제", { repoRoot: "r-pay" });
  const h = harness({ [headPath("pay", "r-pay")]: head() });
  const tree = h.card({ targets: [pay], selectedTargetId: "pay" });
  const repo = nodes(tree).find((n) => n.type === "Field" && n.props.label === "저장소")!;
  const select = nodes(repo).find((n) => n.type === "NativeSelect")!;
  assert.equal(select.props.value, "r-pay");
  assert.deepEqual(nodes(select).filter((n) => n.type === "NativeSelectOption").map((n) => n.props.value), ["r-pay"], "화면 저장소는 고를 수 없어요");
  assert.equal(repo.props.help, "이 배포 대상은 이 저장소만 받아요.");
  // 저장소를 정하지 않은 옛 대상은 지금처럼 모든 저장소(첫 저장소 기본) - 도움말도 없음
  const h2 = harness({ [headPath("free", "r-front")]: head() });
  const free = nodes(h2.card({ targets: [T("free", "자유")], selectedTargetId: "free" })).find((n) => n.type === "Field" && n.props.label === "저장소")!;
  assert.deepEqual(nodes(free).filter((n) => n.type === "NativeSelectOption").map((n) => n.props.value), ["r-front", "r-pay"]);
  assert.equal(free.props.help, undefined);
});

test("ORB-475 D6 R19 카드 받기: 단계 표지를 그리고, 막히면 받기 버튼 대신 이유 + 「dev에 먼저 배포」, 누르면 그 대상을 골라요", () => {
  const order: OrderView = { chain: [{ targetId: "dev", name: "dev", state: "missing" }, { targetId: "qa", name: "qa", state: "succeeded" }], hold: "AFTER_NOT_DEPLOYED",
    reason: "AFTER_NOT_DEPLOYED: 먼저 배포할 대상(dev)에 이 커밋이 아직 성공하지 않았어요. 그 대상에 먼저 배포해 주세요", holdTargetId: "dev" };
  const h = harness({ [headPath("prod", "r-front")]: head(order), [headPath("dev", "r-front")]: head() });
  const tree = h.card({ targets: [dev, qa, prod], selectedTargetId: "prod" });
  const steps = nodes(tree).find(named("OrderSteps"))!;
  assert.deepEqual(steps.props.order, order);
  const hold = nodes(tree).find(named("OrderHold"))!;
  assert.equal(hold.props.view.text, "먼저 배포할 대상(dev)에 이 커밋이 아직 성공하지 않았어요. 그 대상에 먼저 배포해 주세요");
  assert.deepEqual(hold.props.view.next, { kind: "deploy-first", targetId: "dev", label: "dev에 먼저 배포" });
  assert.equal(submit(tree), undefined, "막혔는데 받기 버튼이 있어요");
  hold.props.pick("dev");
  const after = h.card({ targets: [dev, qa, prod], selectedTargetId: "prod" });
  assert.equal(nodes(after).find((n) => n.type === "NativeSelect")!.props.value, "dev", "먼저 배포할 대상의 카드 받기로 바뀌어요");
  assert.ok(submit(after), "dev 는 막히지 않아 받기 버튼이 있어요");
  // 줄이 모두 성공이면 표지는 그리고 받기 버튼은 그대로
  const ok = harness({ [headPath("prod", "r-front")]: head({ chain: [{ targetId: "qa", name: "qa", state: "succeeded" }], hold: null }) });
  const okTree = ok.card({ targets: [dev, qa, prod], selectedTargetId: "prod" });
  assert.ok(nodes(okTree).find(named("OrderSteps")));
  assert.equal(nodes(okTree).find(named("OrderHold")), undefined);
  assert.ok(submit(okTree));
  // 먼저 칸이 없는 대상은 지금과 같은 양식(표지 없음)
  const plainTree = harness({ [headPath("dev", "r-front")]: head() }).card({ targets: [dev], selectedTargetId: "dev" });
  assert.equal(nodes(plainTree).find(named("OrderSteps")), undefined);
  assert.ok(submit(plainTree));
});

test("ORB-475 D6 발급이 순서로 막혀 돌아와도(낡은 head) 같은 막힘 줄이 보이고, 이어서 배포 양식이면 그 대상 카드 받기 링크예요", async () => {
  const order: OrderView = { chain: [{ targetId: "qa", name: "qa", state: "missing" }], hold: "AFTER_NOT_DEPLOYED", reason: "AFTER_NOT_DEPLOYED: 먼저 배포할 대상(qa)에 이 커밋이 아직 성공하지 않았어요. 그 대상에 먼저 배포해 주세요", holdTargetId: "qa" };
  const err = new ApiError(409, { code: "HOLD", message: order.reason!, detail: { order } });
  const h = harness({ [headPath(prod.id, "r-front")]: head(ORDER_OK) }, REPOS, err);
  const props = { targets: [prod], selectedTargetId: "prod", root: "r-front", follow: { branch: "main", remote: "origin", commit: "c".repeat(40), accept() {} } };
  const form = nodes(h.card(props)).find((n) => n.type === "form")!;
  await form.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  assert.equal(h.sent.length, 1, "한 번 보내고 서버가 순서로 막았어요");
  const tree = h.card(props);
  const hold = nodes(tree).find(named("OrderHold"))!;
  assert.ok(hold, "detail.order 로 막힘 줄을 그려요");
  assert.equal(hold.props.pick, undefined, "이어서 배포 양식에는 다른 대상이 없어 링크로 가요");
  assert.equal(nodes(tree).filter((n) => n.props?.role === "alert" && /text-destructive/.test(String(n.props.className))).length, 0, "같은 이유를 두 번 그리지 않아요");
  const first = nodes(h.component(hold)).find(n => n.props["data-testid"] === "order-first")!;
  assert.equal(first.props.href, `#/projects/p?deploy=1&deployTarget=qa&repoRoot=r-front&branch=main&remote=origin&commit=${"c".repeat(40)}`);
  const src = read("ui/src/components/deploy.tsx");
  assert.match(src, /<a data-testid="order-settings" href=\{deploySettingsHref\(projectId,n\.targetId\)\}>/);
  assert.match(src, /<a data-testid="order-work" href=\{"#\/work\/"\+enc\(n\.workId\)\}>/);
  assert.match(src, /<Why why="배포 순서는 전체 owner 가 고쳐요\. 전체 owner 에게 부탁해 주세요\."\/>/);
});

for (const change of ["새 head", "대상 변경", "다시 확인"] as const) {
  test("ORB-475 F4 발급 409 뒤 " + change + "에서 받기 버튼이 돌아와요", async () => {
    const order = view({ hold: "ORDER_UNKNOWN", reason: "ORDER_UNKNOWN: 다시 확인해 주세요" });
    const err = new ApiError(409, { code: "HOLD", message: order.reason!, detail: { order } });
    const prodPath = headPath(prod.id, "r-front");
    let reloads = 0;
    const queries = { [prodPath]: { ...head(view({})), reload() { reloads++; } }, [headPath(dev.id, "r-front")]: head() };
    const h = harness(queries, REPOS, err);
    const props = { targets: [dev, qa, prod], selectedTargetId: prod.id };
    const form = nodes(h.card(props)).find((n) => n.type === "form")!;
    await form.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
    assert.equal(h.sent.length, 1);
    const held = h.card(props);
    assert.equal(submit(held), undefined, "409을 받은 뒤 같은 head가 남아 있으면 순서 막힘을 보여요");
    if (change === "새 head") queries[prodPath] = head(view({}));
    if (change === "대상 변경") {
      const select = nodes(held).find((n) => n.type === "NativeSelect" && n.props.value === prod.id)!;
      select.props.onChange({ target: { value: dev.id } });
    }
    if (change === "다시 확인") {
      nodes(held).find(named("OrderHold"))!.props.retry();
      assert.equal(reloads, 1);
      queries[prodPath] = head(view({}));
    }
    const button = submit(h.card(props));
    assert.ok(button, change);
    assert.equal(button.props.disabled, false);
  });
}

test("ORB-475 K2 발급 409는 그 뒤에 시작한 head가 풀릴 때까지 남아요", async () => {
  const order = view({ hold: "ORDER_UNKNOWN", reason: "ORDER_UNKNOWN: 다시 확인해 주세요" });
  const err = new ApiError(409, { code: "HOLD", message: order.reason!, detail: { order } });
  const path = headPath(prod.id, "r-front");
  const queries = { [path]: head(view({})) };
  let rejectPost!: (error: ApiError) => void;
  const post = new Promise<never>((_resolve, reject) => { rejectPost = reject; });
  const h = harness(queries, REPOS, () => post);
  const props = { targets: [dev, qa, prod], selectedTargetId: prod.id };
  const form = nodes(h.card(props)).find((n) => n.type === "form")!;
  const submitting = form.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  queries[path] = head(view({}));
  assert.equal(submit(h.card(props))?.props.disabled, true, "POST 중 통과 head가 먼저 반영됐어요");

  const alreadyReading = head(view({}));
  rejectPost(err);
  await submitting;
  const assertHeld = (message: string) => {
    const tree = h.card(props);
    assert.ok(nodes(tree).find(named("OrderHold")), message);
    assert.equal(submit(tree), undefined, message);
  };
  assertHeld("POST 중 도착한 head는 뒤이어 온 409를 지우지 않아요");
  queries[path] = alreadyReading;
  assertHeld("409 전에 시작한 head는 409 후에 도착해도 지우지 않아요");
  queries[path] = { ...alreadyReading, readOrder: nextReadOrder() };
  assert.equal(submit(h.card(props))?.props.disabled, false, "409 뒤 요청한 head는 같은 내용을 줘도 막힘을 지워요");
});

for (const follow of [undefined, { branch: "main", remote: "origin", commit: "c".repeat(40), accept() {} }]) {
  test("ORB-475 L1 " + (follow ? "이어서 배포" : "일반 양식") + "의 다시 확인은 head가 풀릴 때까지 발급을 막아요", async () => {
    const postOrder = view({ hold: "ORDER_UNKNOWN", reason: "ORDER_UNKNOWN: 순서가 바뀌었어요. 다시 확인해 주세요" });
    const err = new ApiError(409, { code: "HOLD", message: postOrder.reason!, detail: { order: postOrder } });
    const path = headPath(prod.id, "r-front");
    let reloads = 0;
    const before = { ...head(view({})), reading: false, reload() { reloads++; } };
    const queries = { [path]: before };
    const h = harness(queries, REPOS, err);
    const props = { targets: [dev, qa, prod], selectedTargetId: prod.id, root: "r-front", follow };
    const form = nodes(h.card(props)).find((n) => n.type === "form")!;
    await form.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
    nodes(h.card(props)).find(named("OrderHold"))!.props.retry();
    const waiting = h.card(props);
    assert.equal(submit(waiting), undefined, "다시 확인 직후 옛 통과 값으로 발급할 수 없어요");
    assert.ok(nodes(waiting).find(named("OrderHold")));
    assert.equal(reloads, 1);

    queries[path] = { ...before, reading: true };
    assert.equal(submit(h.card(props)), undefined);
    const stillHeld = view({ chain: [{ targetId: qa.id, name: qa.name, state: "missing" }], hold: "AFTER_NOT_DEPLOYED", holdTargetId: qa.id });
    queries[path] = { ...head(stillHeld), reading: false };
    const held = h.card(props);
    assert.equal(submit(held), undefined);
    assert.equal(nodes(held).find(named("OrderHold"))!.props.view.next.targetId, qa.id, "새 막힘을 보여요");

    queries[path] = { ...head(view({})), reading: true };
    assert.equal(submit(h.card(props)), undefined, "더 새 조회가 진행 중이면 통과 값을 봐도 발급하지 않아요");
    queries[path] = { ...queries[path], reading: false };
    assert.equal(submit(h.card(props))?.props.disabled, false);
    if (follow) {
      const newer = head(view({}));
      queries[path] = { ...newer, data: { ...newer.data, commit: "d".repeat(40) }, reading: false };
      const moved = h.card(props);
      assert.equal(submit(moved)?.props.disabled, true, "이어서 배포의 고정 commit을 바꾸지 않아요");
      assert.match(textOf(nodes(moved).find(n => n.props.role === "alert")), /배포 칸으로/);
    }
  });
}

test("ORB-475 L2 발급 오류의 단계 줄과 막힘 안내가 같은 판정을 써요", async () => {
  const good = view({ chain: [{ targetId: qa.id, name: qa.name, state: "succeeded" }] });
  const denied = view({ chain: [{ targetId: qa.id, name: qa.name, state: "missing" }], hold: "AFTER_NOT_DEPLOYED", holdTargetId: qa.id });
  const err = new ApiError(409, { code: "HOLD", message: denied.hold!, detail: { order: denied } });
  const path = headPath(prod.id, "r-front");
  const queries = { [path]: head(good) };
  const h = harness(queries, REPOS, err);
  const props = { targets: [dev, qa, prod], selectedTargetId: prod.id };
  const form = nodes(h.card(props)).find((n) => n.type === "form")!;
  await form.props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } });
  const held = nodes(h.card(props));
  assert.deepEqual(held.find(named("OrderSteps"))?.props.order, denied);
  assert.match(held.find(named("OrderHold"))?.props.view.next.label, /qa에 먼저 배포/);
  queries[path] = head(good);
  const refreshed = nodes(h.card(props));
  assert.deepEqual(refreshed.find(named("OrderSteps"))?.props.order, good);
  assert.equal(refreshed.find(named("OrderHold")), undefined);
});

test("ORB-475 L3 연결을 확인하지 못한 대상은 그 대상의 연결 설정을 열어요", () => {
  const order = view({
    chain: [{ targetId: qa.id, name: qa.name, state: "unavailable", connectionUnverified: true }],
    hold: "AFTER_TARGET_UNAVAILABLE", holdTargetId: qa.id,
    reason: "AFTER_TARGET_UNAVAILABLE: 먼저 배포할 대상(qa)의 연결을 확인할 수 없어요. 그 대상의 연결 확인을 먼저 해 주세요",
  });
  assert.match(deployErrorText(order.hold!), /연결을 확인/);
  assert.deepEqual(orderNext(order, [dev, qa, prod], prod), {
    text: "먼저 배포할 대상(qa)의 연결을 확인할 수 없어요. 그 대상의 연결 확인을 먼저 해 주세요",
    next: { kind: "settings", targetId: qa.id, label: "qa 연결 확인 열기" },
  });
});

test("ORB-475 D6 순서 고르기: 저장소 하나 · 다른 대상 없음이면 칸 없음, 있으면 목록에서 고르고 순서 칸만 보내요(Jenkins 확인 유지)", async () => {
  const one = [REPOS[0]!];
  assert.equal(harness({}, one).editor({ target: dev, targets: [dev] }), null, "대상 하나 · 저장소 하나인 프로젝트는 지금과 같아요");
  const h = harness({}, one);
  const tree = h.editor({ target: prod, targets: [dev, qa, prod] });
  const fields = nodes(tree).filter((n) => n.type === "Field").map((n) => n.props.label);
  assert.deepEqual(fields, ["먼저 배포할 대상"], "저장소가 하나면 저장소 칸이 없어요");
  const select = nodes(tree).find((n) => n.type === "NativeSelect")!;
  assert.deepEqual(nodes(select).filter((n) => n.type === "NativeSelectOption").map((n) => n.props.value), ["", "dev", "qa"], "직접 타이핑 없이 목록에서만");
  select.props.onChange({ target: { value: "dev" } });
  const save = nodes(h.editor({ target: prod, targets: [dev, qa, prod] })).find((n) => n.type === "ActionButton")!;
  await save.props.onAct();
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent.at(-1))), ["PATCH", "/api/deploy/targets/prod", { version: 1, after: "dev" }]);
  // 비우기는 null(서버가 칸째 지움) · 저장소가 여럿이면 저장소 칸도
  const h2 = harness({}, REPOS);
  const t2 = h2.editor({ target: T("pay", "결제", { repoRoot: "r-pay", after: "dev" }), targets: [dev, T("pay", "결제", { repoRoot: "r-pay", after: "dev" })] });
  for (const s of nodes(t2).filter((n) => n.type === "NativeSelect")) s.props.onChange({ target: { value: "" } });
  await nodes(h2.editor({ target: T("pay", "결제", { repoRoot: "r-pay", after: "dev" }), targets: [dev, T("pay", "결제", { repoRoot: "r-pay", after: "dev" })] })).find((n) => n.type === "ActionButton")!.props.onAct();
  assert.deepEqual(JSON.parse(JSON.stringify(h2.sent.at(-1))), ["PATCH", "/api/deploy/targets/pay", { version: 1, repoRoot: null, after: null }]);
  // 앞 대상이 꺼져 고를 대상이 없어도 지금 값을 보이고 비울 수 있어요
  const stuck = harness({}, one).editor({ target: qa, targets: [T("dev", "dev", { archived: true }), qa] });
  assert.ok(stuck, "칸을 숨기면 풀 수 없는 막힘이 돼요");
  assert.match(textOf(stuck), /쓸 수 없음/);
});

test("ORB-475 D6 배선: 대상 목록 줄 · 설정의 순서 고르기 · 마법사 첫 단계 · 이어서 배포의 저장소 거르기가 이어져 있어요", () => {
  const src = read("ui/src/components/deploy.tsx");
  assert.match(src, /const chainNames=orderChainNames\(q\.data!\.targets,t\);/);
  assert.match(src, /\{chainNames&&<p data-testid="target-order">배포 순서 \{orderChainText\(chainNames\)\}<\/p>\}/);
  assert.match(src, /<OrderEditor key=\{"order:"\+t\.id\+":"\+t\.version\} projectId=\{projectId\} target=\{t\} targets=\{q\.data!\.targets\}/);
  assert.match(src, /const available=enabled\.filter\(t=>t\.repoRoot===undefined\|\|t\.repoRoot===root\);/, "이어서 배포는 이 merge 저장소를 받는 대상만");
  assert.match(src, /enabled\.length>0\?TARGETS_OTHER_REPO_WHY:TARGETS_NONE_WHY/);
  const wizard = read("ui/src/components/deploy-wizard.tsx");
  assert.match(wizard, /repos=\{project\?\.repos \?\? \[\]\} targets=\{targets\.data\.targets\}/);
  assert.match(wizard, /\{showRepo && <Field label="저장소"/);
  assert.match(wizard, /\{showAfter && <Field label="먼저 배포할 대상"/);
  assert.match(wizard, /\.\.\.\(showRepo && repoRoot \? \{ repoRoot \} : \{\}\), \.\.\.\(showAfter && after \? \{ after \} : \{\}\)/, "칸이 없으면 지금과 같은 만들기 요청");
  for (const [file, text] of [["deploy.tsx", src], ["deploy-wizard.tsx", wizard]] as const) assert.doesNotMatch(text, /—/, file);
});
