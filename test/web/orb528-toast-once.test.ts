// ORB-528 같은 안내 한 번 - ActionButton toastOnly(위임 보류 결과는 토스트 하나) · 못 읽음 띠의 '연결 설정' 문장 한 번(hintRepeats).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { ApiError, NETWORK_ERROR_TEXT, networkErrorOf } from "../../ui/src/lib/api.ts";
import { confirmationChanged, freezeConfirmation } from "../../ui/src/lib/confirm.ts";
import { hintRepeats, unreadableNext } from "../../ui/src/lib/observe.ts";
import { errorView } from "../../ui/src/lib/plain.ts";

const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };

/** 실제 common.tsx 의 ActionButton 을 작은 훅 대역으로 돌린다(action-button.test.ts 와 같은 길). */
function button(props: Record<string, unknown>) {
  const slots: unknown[] = [];
  let slot = 0;
  const toasts: unknown[][] = [];
  const hooks = {
    useState(initial: unknown) { const i = slot++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }]; },
    useRef(initial: unknown) { const i = slot++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect() {}, useLayoutEffect() {},
  };
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(read("components/common.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Error, Fragment: "Fragment", document: { addEventListener() {}, removeEventListener() {} },
    requestAnimationFrame() {}, setInterval() { return 0; }, clearInterval() {},
    jsx(type: unknown, p: Node["props"] | null, ...children: unknown[]) { return { type, props: p ?? {}, children }; },
    require(name: string) {
      if (name === "react") return hooks;
      if (name === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (name === "@/lib/api") return { ApiError };
      if (name === "@/lib/plain") return { errorView };
      if (name === "@/lib/confirm") return { confirmationChanged, freezeConfirmation };
      if (name === "@/lib/store") return { toast: (...a: unknown[]) => toasts.push(a), failToast: (e: unknown) => toasts.push([e instanceof Error ? e.message : String(e), "bad"]), sessionChangeStore: {}, useStore: () => null };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  let tree: Node;
  const render = () => { slot = 0; tree = module.exports.ActionButton({ children: "위임", ...props }); };
  const all = (n: unknown): Node[] => !n || typeof n !== "object" ? [] : Array.isArray(n) ? n.flatMap(all) : [n as Node, ...all((n as Node).children)];
  const text = (n: unknown): string => typeof n === "string" ? n : !n || typeof n !== "object" ? "" : Array.isArray(n) ? n.map(text).join("") : text((n as Node).children);
  render();
  return {
    toasts,
    async click() {
      all(tree).find((n) => n.type === "Button")!.props.onClick({ currentTarget: { parentElement: null } });
      await new Promise(setImmediate); render();
    },
    /** 버튼 아래 결과 줄(id …-result) - 없으면 null. */
    get result() { const p = all(tree).find((n) => n.type === "p" && String(n.props.id ?? "").endsWith("-result")); return p ? { id: p.props.id, role: p.props.role, text: text(p) } : null; },
    get describedBy() { return all(tree).find((n) => n.type === "Button")!.props["aria-describedby"]; },
  };
}

const held = { text: "위임은 보류됐어요: 예산 한도가 다 찼어요", tone: "warn" };

test("R13 toastOnly 면 성공 결과는 토스트 한 번 - 버튼 아래 결과 줄을 그리지 않는다", async () => {
  const b = button({ toastOnly: true, onAct: async () => ({ status: "held" }), ok: () => held });
  await b.click();
  assert.deepEqual(b.toasts, [[held.text, "warn"]], "토스트는 한 번");
  assert.equal(b.result, null, "결과 줄이 토스트와 같은 글을 되풀이한다");
  assert.equal(b.describedBy, undefined, "없는 결과 줄을 가리킨다");
});

test("R13 toastOnly · 글만 주는 ok 도 결과 줄 없이 성공 토스트 한 번", async () => {
  const b = button({ toastOnly: true, onAct: async () => ({}), ok: "위임했어요" });
  await b.click();
  assert.deepEqual(b.toasts, [["위임했어요", "ok"]]);
  assert.equal(b.result, null);
});

test("fix3 위임의 409 HOLD 이유를 토스트 한 번으로 알려요", async () => {
  const reason = "기본 브랜치(main)에서 커밋을 찾지 못했어요 - 저장소에 그 branch 가 없다면 프로젝트 화면에서 감시 branch 를 바꿔 주세요";
  const b = button({ toastOnly: true, onAct: async () => { throw new ApiError(409, { code: "HOLD", message: reason }); }, ok: () => held });
  await b.click();
  assert.deepEqual(b.toasts, [[reason, "bad"]]);
  assert.equal(b.result, null, "버튼 아래에서 같은 이유를 되풀이하지 않아요");
  assert.equal(b.describedBy, undefined);
});

test("R13 toastOnly 가 없는 버튼은 실패하면 버튼 곁에 이유가 남는다", async () => {
  const b = button({ onAct: async () => { throw new Error("담당을 먼저 정해 주세요"); }, ok: () => held });
  await b.click();
  assert.deepEqual(b.toasts, [["담당을 먼저 정해 주세요", "bad"]]);
  assert.equal(b.result?.role, "alert");
  assert.equal(b.result!.text, "담당을 먼저 정해 주세요");
});

const conflict = "이슈가 바뀌었어요 - 다시 읽어 주세요";
const forbidden = "위임을 보류했어요";
for (const [name, reason, error] of [
  ["409 CONFLICT", conflict, new ApiError(409, { code: "CONFLICT", message: conflict })],
  ["네트워크 오류", NETWORK_ERROR_TEXT, networkErrorOf(new TypeError("Failed to fetch"))],
  ["409 이외의 HOLD", forbidden, new ApiError(403, { code: "HOLD", message: forbidden })],
] as const) {
  test(`fix4 toastOnly 버튼의 ${name}는 버튼 곁에 오류 줄이 남아요`, async () => {
    const b = button({ toastOnly: true, onAct: async () => { throw error; }, ok: () => held });
    await b.click();
    assert.deepEqual(b.toasts, [[reason, "bad"]]);
    assert.equal(b.result?.role, "alert");
    assert.equal(b.result?.text, reason);
    assert.equal(b.describedBy, b.result?.id);
  });
}

test("R13 toastOnly 가 없는 다른 버튼은 지금처럼 결과 줄을 남긴다", async () => {
  const b = button({ onAct: async () => ({}), ok: () => held });
  await b.click();
  assert.deepEqual(b.toasts, [[held.text, "warn"]]);
  assert.equal(b.result?.role, "status");
  assert.equal(b.result?.text, held.text);
  assert.match(read("components/common.tsx"), /setResult\(toastOnly \? null : typeof m === "string" \? \{ text: m, tone: "ok" \} : m\); \/\/ GUARD:orb528-once/);
});

// #537-2(ORB-537 R12): toastOnly 면 ok 가 없어도 기본 결과 줄('요청을 마쳤어요')을 그리지 않는다 - 스킬 만들기 「멈추기」 처럼 결과를 따로 알리는 버튼.
test("R12- toastOnly · ok 없음: 성공해도 버튼 아래 기본 결과 줄 '요청을 마쳤어요' 를 그리지 않는다", async () => {
  const b = button({ toastOnly: true, onAct: async () => ({}) });
  await b.click();
  assert.equal(b.result, null, "toastOnly 버튼 아래에 기본 결과 줄이 쌓였다");
  assert.equal(b.describedBy, undefined, "없는 결과 줄을 가리킨다");
  assert.deepEqual(b.toasts, [], "ok 가 없는데 토스트를 지어냈다");
  // 두 번 눌러도 쌓이지 않는다
  await b.click();
  assert.equal(b.result, null);
  assert.match(read("components/common.tsx"), /else if \(!toastOnly\) setResult\(\{ text: "요청을 마쳤어요", tone: "info" \}\); \/\/ GUARD:orb537-toast-only/);
});

test("R12- toastOnly 가 없는 ok 없는 버튼은 지금처럼 기본 결과 줄 '요청을 마쳤어요' 를 남긴다", async () => {
  const b = button({ onAct: async () => ({}) });
  await b.click();
  assert.equal(b.result?.role, "status");
  assert.equal(b.result?.text, "요청을 마쳤어요");
  assert.equal(b.describedBy, b.result?.id);
});

test("R12- toastOnly · ok 없음 버튼도 실패 이유는 지금처럼 버튼 곁에 남는다(오류 처리 그대로)", async () => {
  const b = button({ toastOnly: true, onAct: async () => { throw new Error("멈추지 못했어요"); } });
  await b.click();
  assert.deepEqual(b.toasts, [["멈추지 못했어요", "bad"]]);
  assert.equal(b.result?.role, "alert");
  assert.equal(b.result?.text, "멈추지 못했어요");
});

const CONTAINER = "컨테이너를 찾지 못했어요. 연결 설정에서 컨테이너 이름을 고쳐 주세요.";
const SUDO = "sudo 비밀번호가 필요한 서버(NOPASSWD 만 지원)";

test("R16 hintRepeats - 이유가 이미 '연결 설정에서 … 고쳐' 를 말하면 owner 의 '연결 설정을 고쳐 주세요.' 만 뺀다(K4)", () => {
  const owner = unreadableNext("settings", true, true).hint;
  const other = unreadableNext("settings", false, true).hint;
  assert.equal(owner, "연결 설정을 고쳐 주세요.");
  assert.equal(hintRepeats(CONTAINER, owner), true, "컨테이너 이유 + owner hint");
  assert.equal(hintRepeats(SUDO, owner), false, "sudo 이유는 연결 설정을 말하지 않는다");
  assert.equal(hintRepeats(CONTAINER, other), false, "owner 가 아닌 사람의 '전체 owner 에게 …' 는 남는다");
  assert.equal(hintRepeats(CONTAINER, ""), false);
});

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");

function band(problem: string, role: string): string {
  const source = {
    id: "src-1", projectId: "p1", agentId: "agt-ops", name: "주문 서버", status: "unreadable", catchingUp: false, problem, problemNext: "settings",
    lastReadAt: null, nextReadAt: null, pendingHost: null, hostKey: { fingerprint: "SHA256:fixture" }, autoDiagnose: false,
    connection: { kind: "ssh", target: { host: "app.internal", port: 22, user: "op" }, log: { kind: "journalctl", service: "app" } },
  };
  const part = ({ children, title, description }: Record<string, unknown>) => React.createElement("div", {}, title, description, children);
  const parts = new Proxy({
    Notice: ({ children, action }: Record<string, unknown>) => React.createElement("aside", {}, children, action),
    fieldAria: (id: string) => ({ id }), StateBadge: () => null, When: () => null, Why: () => null,
  } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? part });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(read("pages/observe.tsx"), { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports, window: { location: { hash: "" } }, requestAnimationFrame() {},
    require(key: string) {
      if (key === "@/hooks/use-api") return { useNow: Date.now, useApi: (url: string | null) => ({ reload() {}, data: url === "/api/observe/sources" ? { sources: [source] } : undefined }) };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [{ id: "p1", name: "운영", archived: false }], agents: [], projectOf: () => ({ id: "p1", name: "운영" }) }) };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null }) };
      if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "me", role } }), bumpChange() {} };
      if (key === "@/lib/api") return { enc: encodeURIComponent, post: async () => { throw new Error("test request"); } };
      if (key === "@/pages/observe-template") return { CLOUD_NAMES: {}, CLOUD_CLI: {}, CliNotice: () => null, ReadOnlyCloudHelp: () => null, TemplateSourceSummary: () => null };
      if (key === "@/components/observe-metrics") return { defaultMetrics: () => ({}), MetricFields: () => null, MetricSettings: () => null, MetricSummary: () => null, useObserveSettings: (value: unknown) => ({ value, dirty: false }) };
      if (key.startsWith("@/components/")) return parts;
      if (key.startsWith("@/lib/")) return req(new URL(`../../ui/src/${key.slice(2)}.ts`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"));
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      return req(key);
    },
  });
  const html = renderToStaticMarkup(React.createElement(module.exports.ObservePage as never, {}));
  const aside = /<aside>[\s\S]*?<\/aside>/.exec(html)?.[0];
  assert.ok(aside, "못 읽음 띠가 있어야 해요");
  return aside!.replaceAll("<!-- -->", "");
}

test("R16 렌더한 띠 - 컨테이너 이유면 '연결 설정' 고침 문장이 한 번, 「연결 설정 열기」는 그대로 · sudo 이유와 owner 아닌 사람의 hint 는 남는다", () => {
  const container = band(`못 읽음 - ${CONTAINER}`, "owner");
  assert.equal((container.match(/연결 설정[을에]서? ?[^<]*고쳐 주세요/g) ?? []).length, 1, container);
  assert.doesNotMatch(container, /연결 설정을 고쳐 주세요\./);
  assert.match(container, />연결 설정 열기</);
  const sudo = band(`못 읽음 - ${SUDO}`, "owner");
  assert.match(sudo, /연결 설정을 고쳐 주세요\.[\s\S]*연결 설정 열기/);
  const viewer = band(`못 읽음 - ${CONTAINER}`, "viewer");
  assert.match(viewer, /전체 owner 에게 연결 설정 확인을 부탁하세요\./);
});
