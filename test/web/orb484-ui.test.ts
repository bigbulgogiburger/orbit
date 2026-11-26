// #484 화면 결함 묶음(UAT48 1차 Minor) - 진짜 React 로 그려(activityRender) 글자·자리를 본다. 담당 자동 표시는 상태가 이어지는 작은 대역으로 누른다.
// 1 SM 요청 펼친 칸의 기한은 상대 시간 옆에 실제 시각도 · 2 수치 칸을 비우면 0 이 아니라 빈 칸, 저장 때 검사 · 3 CloudWatch · CLI 붙이기도 '자동으로 골랐어요'
// 4 「수치 감시 설정 저장」은 칸 줄 왼쪽에 고정 · 5 끝난 단계 표지에 '✓.' 이 없다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as empty from "../../ui/src/lib/empty.ts";
import { localStamp } from "../../ui/src/lib/format.ts";
import * as observe from "../../ui/src/lib/observe.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-11-26T12:54:49.790Z");
const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const tooltip = 'export { TooltipProvider } from "@/components/ui/tooltip";';
const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));
const runtime = requireUi("react/jsx-runtime");
const baseMocks = (extra: Record<string, unknown> = {}) => ({
  "@/hooks/use-api": { useApi: () => ({ data: undefined, error: null, reload() {} }), useNow: () => now },
  "@/lib/store": { useStore: () => null, sessionStore: {}, sessionChangeStore: {}, toast() {}, failToast() {}, bumpChange() {}, openCreate() {} },
  "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: [{ id: "p", name: "SM 프로젝트", customerId: null }], agents: [] }), MOOD_TEXT: {} },
  ...extra,
});

// ── 1 · 5: SI/SM ──
const sism = (dir?: unknown) => activityRender(now, {
  source: `${ui("pages/sism.tsx")}\nexport { RequestRow, SetupGuide };\n${tooltip}`, wrapper: "TooltipProvider",
  mocks: baseMocks(dir ? { "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: {} } } : {}),
});

test("#484-1 SM 요청 펼친 칸의 응답 · 해결 기한은 '30분 뒤' 옆에 실제 시각(몇 시 몇 분까지)도 글자로 보여요", () => {
  const respondBy = "2026-11-26T13:24:49.790Z", resolveBy = "2026-11-26T16:54:49.790Z";
  const r = { workItemId: "w", projectId: "p", title: "화면 안 열림", status: "todo", priority: "P1", kind: "incident", customerName: "고객사", respond: "ok", resolve: "ok", respondBy, resolveBy, respondedAt: null, resolvedAt: null, contractNote: null };
  const html = sism()("RequestRow", { r });
  const detail = html.slice(html.indexOf("hidden"));
  assert.match(detail, /30분 뒤/, "상대 시간은 그대로");
  assert.ok(detail.includes(`${localStamp(respondBy)}까지`), `응답 기한 실제 시각이 없다: ${localStamp(respondBy)}`);
  assert.ok(detail.includes(`${localStamp(resolveBy)}까지`), `해결 기한 실제 시각이 없다: ${localStamp(resolveBy)}`);
  // 끝난 기한(지킴)은 끝낸 시각을 '까지' 없이
  const respondedAt = "2026-11-26T12:50:00.000Z";
  const met = sism()("RequestRow", { r: { ...r, respond: "met", respondedAt } });
  assert.ok(met.includes(localStamp(respondedAt)), "응답한 시각이 없다");
  assert.ok(!met.includes(`${localStamp(respondedAt)}까지`));
});

test("#484-5 SI/SM 처음 순서의 끝난 단계 표지는 '✓ SLA 정책 추가' - 체크 뒤에 마침표가 없어요", () => {
  const read = (data: unknown) => ({ data, error: null, reload() {} });
  const html = sism({ ready: true, projects: [{ id: "p", customerId: null }], agents: [] })("SetupGuide", {
    ps: read({ policies: [{ id: "pol" }] }), cs: read({ customers: [{ id: "c" }] }),
  });
  assert.doesNotMatch(html, /✓\./, "체크 뒤에 마침표가 붙었다");
  assert.match(html, /✓ <\/span>SLA 정책 추가/);
  assert.match(html, /✓ <\/span>고객사 추가/);
  assert.match(html, /3\. <\/span>프로젝트 연결/, "남은 단계는 번호와 마침표 그대로");
});

// ── 2 · 4: 수치 감시 칸 ──
function metrics() {
  const inputs = new Map<string, (e: { target: { value: string } }) => void>();
  const saves: { onAct: () => Promise<unknown> }[] = [];
  const calls: unknown[] = [];
  const render = activityRender(now, {
    source: `export { MetricFields, MetricSettings } from "./src/components/observe-metrics.tsx";\n${tooltip}`, wrapper: "TooltipProvider",
    mocks: baseMocks({
      "@/lib/api": { enc: encodeURIComponent, async api(...args: unknown[]) { calls.push(args); return { metrics: (args[2] as { metrics: unknown }).metrics }; } },
      "react/jsx-runtime": {
        ...runtime,
        jsx(type: unknown, props: Record<string, any>, key?: string) {
          if (props.type === "number" && typeof props.id === "string") inputs.set(props.id.replace(/^.*-/, ""), props.onChange);
          if (props.children === "수치 감시 설정 저장" && typeof props.onAct === "function") saves.push({ onAct: props.onAct });
          return runtime.jsx(type, props, key);
        },
      },
    }),
  });
  return { render, inputs, saves, calls };
}
const config = { enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };
const inputValue = (html: string, key: string) => new RegExp(`<input[^>]*id="[^"]*-${key}"[^>]*>`).exec(html)?.[0].match(/value="([^"]*)"/)?.[1];

test("#484-2 수치 칸(CPU % 등)을 비우면 0 이 아니라 빈 칸으로 남고, 이어 친 85 가 '085' 가 되지 않아요", () => {
  const m = metrics();
  let value: typeof config = config;
  const onChange = (next: typeof config) => { value = next; };
  assert.equal(inputValue(m.render("MetricFields", { value, onChange }), "cpuPercent"), "90");
  m.inputs.get("cpuPercent")!({ target: { value: "" } });
  assert.ok(Number.isNaN(value.cpuPercent), `비운 칸이 ${value.cpuPercent} 이 됐다`);
  assert.equal(inputValue(m.render("MetricFields", { value, onChange }), "cpuPercent"), "", "비운 칸에 0 이 들어갔다");
  m.inputs.get("cpuPercent")!({ target: { value: "85" } });
  assert.equal(value.cpuPercent, 85);
  assert.equal(inputValue(m.render("MetricFields", { value, onChange }), "cpuPercent"), "85");
});

test("#484-2 빈 칸 · 범위 밖은 저장 때 막고 서버에 보내지 않아요. 설정 화면의 지속 분은 서버와 같이 1440 까지", async () => {
  const m = metrics();
  m.render("MetricSettings", { sourceId: "s1", config: { ...config, cpuPercent: Number.NaN }, reload() {} });
  await assert.rejects(m.saves.at(-1)!.onAct(), /CPU %에 1~100 사이 숫자를 넣어 주세요/);
  m.render("MetricSettings", { sourceId: "s1", config: { ...config, durationMinutes: 1441 }, reload() {} });
  await assert.rejects(m.saves.at(-1)!.onAct(), /지속 분에 1~1440 사이 숫자를 넣어 주세요/);
  assert.deepEqual(m.calls, [], "잘못된 값을 서버에 보냈다");
  m.render("MetricSettings", { sourceId: "s1", config: { ...config, durationMinutes: 600 }, reload() {} });
  await m.saves.at(-1)!.onAct();
  assert.deepEqual(JSON.parse(JSON.stringify(m.calls)), [["PATCH", "/api/observe/sources/s1", { metrics: { ...config, durationMinutes: 600 } }]]);
});

test("#484-4 「수치 감시 설정 저장」은 칸 줄 왼쪽 끝에 고정 - 두 열을 다 쓰는 줄의 첫 자리, 안내 글은 버튼 뒤", () => {
  const html = metrics().render("MetricSettings", { sourceId: "s1", config, reload() {} });
  const row = /<div class="([^"]*)"><button[^>]*>수치 감시 설정 저장<\/button>/.exec(html);
  assert.ok(row, "저장 버튼이 그 줄의 첫 자리가 아니다");
  const classes = row[1]!.split(" ");
  assert.ok(classes.includes("sm:col-span-2"), "위 칸(두 열)과 달리 저장 줄이 한 열에만 놓인다");
  assert.ok(!classes.includes("justify-end"), "오른쪽 정렬이면 안내 글이 생길 때 버튼이 움직인다");
  // '저장하지 않은 변경' 안내는 버튼 뒤(왼쪽에 끼면 버튼이 밀린다)
  const source = ui("components/observe-metrics.tsx");
  assert.match(source, /수치 감시 설정 저장\s*<\/ActionButton>\s*\{dirty && <p id=\{hint\}/);
});

// ── 3: CloudWatch · 클라우드 CLI 붙이기의 자동 담당 표시 ──
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
function cloudAdd(kind: "cloudwatch" | "cli-template") {
  const state: unknown[] = [];
  let index = 0;
  const module = { exports: {} as Record<string, any> };
  const parts = new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : String(key)) });
  const dir = {
    projects: [{ id: "app", name: "앱 운영" }, { id: "other", name: "다른 프로젝트" }],
    agents: [
      { id: "lead", name: "리드", projectId: "app", role: "lead", status: "active" },
      { id: "monitor", name: "모니터", projectId: "app", role: "ops", status: "active", reportsTo: "lead" },
      { id: "builder", name: "개발", projectId: "app", role: "builder", status: "active", reportsTo: "lead" },
    ],
  };
  const code = transformSync(ui("pages/observe-cloud-add.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(code, {
    module, exports: module.exports, Fragment: "Fragment", URLSearchParams,
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
    require(key: string) {
      if (key === "react") return {
        useState: (init: unknown) => { const i = index++; if (!(i in state)) state[i] = typeof init === "function" ? (init as () => unknown)() : init; return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? (v as (o: unknown) => unknown)(state[i]) : v; }]; },
        useRef: (init: unknown) => ({ current: init }),
      };
      if (key === "@/hooks/use-directory") return { useDir: () => dir };
      if (key === "@/hooks/use-api") return { useApi: () => ({ data: {}, error: null, reload() {} }) };
      if (key === "@/lib/store") return { useStore: () => null, sessionStore: {}, bumpChange() {} };
      if (key === "@/lib/observe") return observe;
      if (key === "@/lib/empty") return empty;
      if (key === "@/lib/plain") return plain;
      if (key === "./observe-template") return { CLOUD_NAMES: { aws: "AWS" } };
      return parts;
    },
  });
  const all = (node: unknown, out: Node[] = []): Node[] => {
    if (Array.isArray(node)) node.forEach((n) => all(n, out));
    else if (node && typeof node === "object" && "type" in node) { out.push(node as Node); all((node as Node).children, out); }
    return out;
  };
  const nodes = () => { index = 0; return all(module.exports.ObserveCloudAdd({ kind, step: 1 })); };
  const choice = (key: string) => nodes().find((n) => n.type === "ServerChoice" && n.props.id === `cloud-${key}`);
  return { choice };
}

for (const kind of ["cloudwatch", "cli-template"] as const) {
  test(`#484-3 ${kind} 붙이기: 담당을 저절로 골랐으면 SSH 처럼 '(자동으로 골랐어요)', 사람이 바꾸면 내려요`, () => {
    const page = cloudAdd(kind);
    page.choice("project")!.props.onChange("app");
    assert.equal(page.choice("agent")!.props.value, "monitor", "리드에 보고하는 ops 를 저절로 고른다");
    assert.equal(page.choice("agent")!.props.help, "모니터가 맡아요(자동으로 골랐어요).");
    page.choice("agent")!.props.onChange("builder");
    assert.equal(page.choice("agent")!.props.help, "새 에러 이슈는 이 에이전트가 담당해요.", "사람이 고른 담당을 자동이라고 하면 안 된다");
    // 프로젝트를 다시 고르면 다시 저절로 고른 것
    page.choice("project")!.props.onChange("app");
    assert.match(page.choice("agent")!.props.help, /자동으로 골랐어요/);
  });
}
