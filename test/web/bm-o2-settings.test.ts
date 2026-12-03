import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brains from "../../ui/src/lib/brains.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as doctor from "../../ui/src/lib/exec-doctor.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import { focusSection } from "../../ui/src/lib/focus-section.ts";

const source = (name: string) => readFileSync(new URL(`../../ui/src/${name}`, import.meta.url), "utf8");
const pages = ["sism", "trackers", "channels", "exec", "brains"];
for (const page of pages) {
  test(`O2 ${page}: short task subtitle, shared list, no legacy decoration`, () => {
    const text = source(`pages/${page}.tsx`);
    const header = text.slice(text.indexOf("<PageHeader"));
    const subtitle = /description="([^"]+)"/.exec(header)?.[1];
    assert.ok(subtitle && subtitle.length <= 80);
    assert.equal((subtitle.match(/[.!?](?:\s|$)/g) ?? []).length, 1);
    assert.match(text, /<ListGroup/);
    assert.match(text, /<ListRow/);
    assert.doesNotMatch(text, /text-\[(?:9|10|10\.5|11|11\.5)px\]|rounded-(?:2xl|3xl|4xl)|text-brand|bg-brand|\baurora\b|\blift\b|shadow-(?:soft|lift)|shadow-\[var|page-in|backdrop-blur|font-(?:bold|extrabold|black)|(?:radial|linear)-gradient|from-\[#/);
  });
}
test("O2 creation forms are opened from one header action", () => {
  const legacyColumns = /grid-cols-\[minmax\(0,1fr\)_(?:340|360)px\]/;
  for (const page of ["trackers", "channels"]) {
    const text = source(`pages/${page}.tsx`);
    assert.match(text, /adding &&/);
    assert.match(text, /variant="boxed"/);
    assert.doesNotMatch(text, legacyColumns);
  }
  const exec = source("pages/exec.tsx");
  const header = exec.slice(exec.indexOf("<PageHeader"), exec.indexOf("<details", exec.indexOf("<PageHeader")));
  assert.match(header, /actions=\{\s*owner \? <Button asChild[^>]*>\s*<a href="#\/exec\/new"><Plus \/> 실행 환경 만들기<\/a>\s*<\/Button> : undefined\s*\}/);
  assert.equal([...exec.matchAll(/href="#\/exec\/new"/g)].length, 1);
  assert.doesNotMatch(exec, /adding &&|<SpecForm/);
  assert.doesNotMatch(exec, legacyColumns);
  assert.match(source("app.tsx"), /case "execAdd": return <ExecAddPage query=\{r\.query\} \/>/);
  const wizard = source("pages/exec-add.tsx");
  assert.match(wizard, /<ConnectWizard[\s\S]*?<SpecForm/);
  assert.match(wizard, /\{ssh \? <SshLocation query=\{query\} \/> : <DockerLocation \/>\}/);
  assert.doesNotMatch(wizard, legacyColumns);
});
test("O2 model form uses named fields and advanced settings", () => {
  const text = source("components/brain-dialog.tsx");
  assert.match(text, /<Field/);
  assert.match(text, /fieldAria/);
  assert.match(text, />고급 설정<\/summary>/);
  assert.match(text, /type="password"/);
  assert.match(text, /setKeyDraft\(""\)/);
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
/** extra.document: 화면 코드가 보는 document 대역 · extra.common: 공용 부품 가운데 진짜(또는 대역)로 바꿀 것(나머지는 이름 글자). */
function screen(file: string, component: string, props: Record<string, any>, role = "owner", queries: Record<string, any> = {}, extra: { document?: { getElementById(id: string): unknown }; common?: Record<string, unknown>; query?: Record<string, string> } = {}) {
  const state: any[] = [];
  const effects: (() => void)[] = [];
  const effectDeps: (readonly unknown[])[] = [];
  let index = 0;
  const module = { exports: {} as Record<string, any> };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  const common = new Proxy({}, { get: (_, key) => extra.common?.[String(key)] ?? String(key) });
  const code = source(file) + `\nexport { ${component} as Tested };`;
  const calls: unknown[][] = [];
  runInNewContext(transformSync(code, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", URL, Date,
    requestAnimationFrame: (fn: () => void) => fn(),
    document: extra.document ?? { getElementById: () => null },
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(key: string) {
      if (key === "react") return {
        useState: (init: any) => { const i = index++; if (!(i in state)) state[i] = typeof init === "function" ? init() : init; return [state[i], (v: any) => { state[i] = typeof v === "function" ? v(state[i]) : v; }]; },
        useEffect: (effect: () => void, deps: unknown[]) => {
          const i = index++;
          if (deps.some((value, j) => value !== effectDeps[i]?.[j]) || !effectDeps[i]) effects.push(effect);
          effectDeps[i] = deps;
        },
        useRef: (init: any) => ({ current: init }), useId: () => "fixture",
      };
      if (key === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (key === "@/lib/api") return { enc: encodeURIComponent, post: async (...args: unknown[]) => { calls.push(args); return {}; }, api: async (...args: unknown[]) => { calls.push(args); return {}; } };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => role === "owner" ? null : "관리 권한이 필요해요" }) };
      if (key === "@/hooks/use-api") return { useApi: (path: string) => ({ data: queries[path], reload() {} }) };
      if (key === "@/hooks/use-route") return { useQueryState: (key: string, initial: string) => [extra.query?.[key] ?? initial, (value: string) => { if (extra.query) extra.query[key] = value; }] };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ agents: [], projects: [], projectOf: () => undefined }) };
      if (key === "@/lib/store") return { useStore: () => ({ person: { role } }), bumpChange() {} };
      const libs: Record<string, unknown> = { brains, labels, confirm, "exec-doctor": doctor, format, plain };
      if (key.startsWith("@/lib/") && libs[key.slice(6)]) return libs[key.slice(6)];
      if (key === "@/components/common") return common;
      if (key === "@/lib/focus-section") return { focusSection: (id: string) => focusSection(id, extra.document) };
      return parts;
    },
  });
  const render = () => { index = 0; return module.exports.Tested(props) as Node; };
  const all = (node: unknown, out: Node[] = []): Node[] => {
    if (Array.isArray(node)) node.forEach((n) => all(n, out));
    else if (node && typeof node === "object" && "type" in node) {
      const n = node as Node; out.push(n); all(n.children, out);
      for (const key of ["action", "actions", "badges", "meta", "title"]) all(n.props[key], out);
    }
    return out;
  };
  return { render, nodes: () => all(render()), calls, commit: () => effects.splice(0).forEach((effect) => effect()) };
}
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" ? n : "";
// ORB-510 R10: 줄 표지는 공용 표(StateBadge · StatusIcon)로 그린다 - 대역은 이름 글자라, 받은 표의 기호 · 글을 실제 부품처럼 읽는다(Tone 이 기호와 글을 띄운다).
const badgeText = (n: unknown): string => {
  if (Array.isArray(n)) return n.map(badgeText).join("");
  if (n && typeof n === "object" && "type" in n) {
    const node = n as Node;
    if (node.type === "StateBadge") { const s = node.props.table[node.props.k]; return s ? `${s.sym} ${node.props.text ?? s.text}` : String(node.props.k); }
    if (node.type === "StatusIcon") return labels.SHARED_STATUS[node.props.status as labels.SharedStatus].sym;
    return badgeText(node.children);
  }
  return typeof n === "string" ? n : "";
};
const brain = { name: "fixture-model", kind: "codex", label: "", permission: "workspace-write", timeoutSec: 60, auth: { mode: "cli-login" }, model: null };

test("O2 model row keeps probe direct and does not invent a successful result", async () => {
  const s = screen("pages/brains.tsx", "BrainCard", { b: brain, owner: true, probeWhy: null, onChange() {} });
  const row = s.nodes().find((n) => n.type === "ListRow")!;
  assert.match(text(row.props.badges), /확인/);
  assert.doesNotMatch(text(row.props.badges), /연결됨/);
  const probe = row.props.action as Node;
  assert.equal(probe.props.disabled, false);
  await probe.props.onAct();
  assert.match(String(s.calls[0]?.[0]), /\/fixture-model\/probe$/);
  assert.equal(s.nodes().find((n) => n.props.hidden !== undefined)?.props.hidden, true);
  row.props.onClick();
  assert.equal(s.nodes().find((n) => n.props.hidden !== undefined)?.props.hidden, false);
});

test("O2 channel has one direct switch and never renders a secret endpoint", async () => {
  const ch = { id: "fixture", name: "team", kind: "webhook", config: { url: "https://example.invalid/fixture-secret?key=secret", dailyCap: 20 }, secretEnv: "ORBIT_HOOK", secretPresent: false, plainHttp: "blocked", enabled: false, today: { nonUrgentSent: 0, cap: 20, queued: 0, urgentSent: 0 }, last: null };
  const s = screen("pages/channels.tsx", "ChannelCard", { ch, owner: true, people: [], onChange() {} });
  assert.doesNotMatch(text(s.render()), /fixture-secret|key=secret/);
  const nativeAttributes = s.nodes().filter((n) => typeof n.type === "string" && /^[a-z]/.test(n.type)).map((n) => [n.props.href, n.props.title, n.props.value]);
  assert.doesNotMatch(JSON.stringify(nativeAttributes), /fixture-secret|key=secret/);
  const toggles = s.nodes().filter((n) => n.type === "PowerActionButton" && n.props.title === "team 알림 켜기");
  assert.equal(toggles.length, 1);
  const toggle = screen("components/common.tsx", "PowerActionButton", toggles[0]!.props).render();
  assert.equal(toggle.props.variant, "outline");
  assert.equal(toggle.props.size, "sm");
  // 버튼 글은 할 일(켜기), 접근성 이름에 채널 이름 - 지금 상태(꺼짐)는 옆 표지로(O2-5·A11Y-2)
  assert.equal(text(toggle).replace(/\s+/g, " ").trim(), "team 알림 켜기");
  assert.doesNotMatch(text(toggle), /켜짐|꺼짐/);
  const badges = badgeText(s.nodes().find((n) => n.type === "ListRow")!.props.badges);
  assert.match(badges, /막힘/);
  assert.match(badges, /○ 꺼짐/);
  // 비밀 환경변수가 없으면 펼치지 않아도 줄에 실패 표지(O2-4)
  assert.match(badges, /✕ 비밀 값 없음/);
  await toggle.props.onAct();
  assert.deepEqual(JSON.parse(JSON.stringify(s.calls[0])), ["PATCH", "/api/channels/fixture", { enabled: true }]);
  const viewer = screen("pages/channels.tsx", "ChannelCard", { ch, owner: false, people: [], onChange() {} }, "viewer");
  const viewerToggle = viewer.nodes().find((n) => n.type === "PowerActionButton" && n.props.title === "team 알림 켜기");
  assert.ok(viewerToggle);
  assert.equal(screen("components/common.tsx", "PowerActionButton", viewerToggle.props).render().props.disabled, true);
});

test("O2 location row distinguishes unchecked, failed and nonisolated", () => {
  const l = { id: "remote", name: "remote", kind: "ssh", isolated: false, config: { host: "example.invalid" }, usedBy: [], builtin: false };
  for (const lastDoctor of [null, { location: "remote", kind: "ssh", ok: false, reason: "접속 거부" }]) {
    const s = screen("pages/exec.tsx", "LocationRow", { l: { ...l, lastDoctor }, owner: true, onChange() {} });
    const row = s.nodes().find((n) => n.type === "ListRow")!;
    const badges = row.props.badges as Node;
    assert.match(JSON.stringify(badges), /"isolated":false/);
    if (lastDoctor === null) assert.match(text(badges), /확인 전/);
    else assert.match(JSON.stringify(badges), /"k":"fail"/);
    assert.match(text(row.props.action), /연결 확인/);
  }
});

test("O2 request summary keeps exactly one deadline and first response directly available", () => {
  const r = { workItemId: "w", projectId: "p", title: "요청", status: "todo", priority: "P1", kind: "incident", customerName: "고객", respond: "ok", resolve: "breach", respondBy: "2026-12-02T00:00:00Z", resolveBy: "2026-12-01T00:00:00Z", respondedAt: null, resolvedAt: null };
  const s = screen("pages/sism.tsx", "RequestRow", { r, full: true });
  const row = s.nodes().find((n) => n.type === "ListRow")!;
  assert.match(text(row.props.badges), /해결/);
  assert.doesNotMatch(text(row.props.badges), /응답/);
  // 줄 끝에는 펼치기 버튼 하나. 첫 응답은 펼치기 없이 기록할 수 있다.
  assert.equal(row.props.action.type, "Button");
  assert.equal(row.props.action.props["aria-expanded"], false);
  const respond = s.nodes().filter((n) => n.type === "ActionButton" && text(n) === "응답함");
  assert.equal(respond.length, 1);
  assert.equal(respond[0]!.props.confirmTitle, "첫 응답을 기록할까요?");
  assert.match(respond[0]!.props["aria-label"], /요청.*첫 응답/);
  const detail = s.nodes().find((n) => n.props.id === row.props.action.props["aria-controls"])!;
  assert.equal(detail.props.hidden, true);
  assert.notEqual(respond[0], row.props.action);
  assert.equal(s.nodes().filter((n) => typeof n.type === "function" && (n.type as Function).name === "SlaBadge").length, 2);
});

test("O2 request row: no controls inside <summary>, separate expand button with aria-expanded, warnings stay on the row", () => {
  const r = { workItemId: "w 1", projectId: "p", title: "주문 화면 오류", status: "todo", priority: "P1", kind: "incident", customerName: "고객", respond: "ok", resolve: "ok", respondBy: "2026-12-02T00:00:00Z", resolveBy: "2026-12-03T00:00:00Z", respondedAt: null, resolvedAt: null, contractNote: "계약 종료 뒤 접수" };
  const s = screen("pages/sism.tsx", "RequestRow", { r, full: true });
  assert.equal(s.nodes().some((n) => n.type === "details" || n.type === "summary"), false, "summary(펼치기 버튼) 안에 링크·버튼을 겹쳐 넣었다");
  const row = s.nodes().find((n) => n.type === "ListRow")!;
  assert.equal(row.props.href, "#/work/w%201", "줄 전체가 이슈로 가는 링크 하나다");
  assert.equal(typeof row.props.title, "string", "제목 안에 또 링크를 넣었다");
  const toggle = s.nodes().find((n) => n.type === "Button" && n.props["aria-expanded"] !== undefined)!;
  assert.equal(toggle.props["aria-expanded"], false);
  assert.match(toggle.props["aria-label"], /주문 화면 오류/);
  const detail = s.nodes().find((n) => n.props.id !== undefined && n.props.hidden !== undefined)!;
  assert.equal(toggle.props["aria-controls"], detail.props.id);
  assert.equal(detail.props.hidden, true);
  toggle.props.onClick();
  assert.equal(s.nodes().find((n) => n.props.id === detail.props.id)!.props.hidden, false);
  assert.equal(s.nodes().find((n) => n.type === "Button" && n.props["aria-expanded"] !== undefined)!.props["aria-expanded"], true);
  // 계약 기간 밖 경고는 펼치지 않아도 줄에 표지로, 표지는 셋까지
  const badges = row.props.badges as Node;
  assert.match(text(badges), /계약 기간 밖/);
  assert.ok(badges.children.filter(Boolean).length <= 3, "줄 표지가 셋을 넘는다");
  // SLA 가 없는 요청은 '기한 없음' 대신 'SLA 없음' 표지(이유는 title)로 줄에 남는다
  const none = screen("pages/sism.tsx", "RequestRow", { r: { ...r, respond: "none", resolve: "none", respondBy: null, resolveBy: null, customerName: null, contractNote: null }, full: true });
  const noneBadges = none.nodes().find((n) => n.type === "ListRow")!.props.badges as Node;
  assert.match(text(noneBadges), /SLA 없음/);
  assert.ok(noneBadges.children.filter(Boolean).length <= 3);
  // 보고서 미리보기(읽기만)에는 「응답함」이 없고 펼치기만 있다
  const preview = screen("pages/sism.tsx", "RequestRow", { r });
  assert.equal(preview.nodes().some((n) => n.type === "ActionButton"), false);
  assert.ok(preview.nodes().some((n) => n.type === "Button" && n.props["aria-expanded"] === false));
});

test("O2 request row shows an already missed deadline before one that still has room (O2-10)", () => {
  const r = { workItemId: "w", projectId: "p", title: "요청", status: "in_progress", priority: "P2", kind: "incident", customerName: "고객", respond: "missed", resolve: "ok", respondBy: "2026-11-01T00:00:00Z", resolveBy: "2026-12-03T00:00:00Z", respondedAt: "2026-11-02T00:00:00Z", resolvedAt: null, contractNote: null };
  const s = screen("pages/sism.tsx", "RequestRow", { r, full: true });
  const badges = text(s.nodes().find((n) => n.type === "ListRow")!.props.badges);
  assert.match(badges, /✕ 응답 늦음/);
  assert.doesNotMatch(badges, /여유/);
});

test("O2 tracker imports directly and failed GitLab connections retry directly", async () => {
  const t = { id: "tracker", projectId: "p", display: "team/repo", kind: "gitlab", auth: "none", tokenEnv: null, config: {}, counts: { open: 3, closed: 0 }, lastProbe: null, lastResult: null, lastJiraProbe: null, lastGithubProbe: null, lastAttemptAt: null, intervalMin: 10 };
  const ready = screen("pages/trackers.tsx", "TrackerRow", { t, projectName: "project", onChange() {} });
  const row = ready.nodes().find((n) => n.type === "ListRow")!;
  assert.match(text(row.props.badges), /확인 전/);
  assert.match(text(row.props.action), /지금 가져오기/);
  await row.props.action.props.onAct();
  assert.match(String(ready.calls[0]?.[0]), /\/tracker\/sync$/);
  const failure = screen("pages/trackers.tsx", "TrackerRow", { t: { ...t, lastProbe: { project: { state: "unavailable", reason: "GitLab 에 연결하지 못했어요" }, caps: {}, notes: [] } }, projectName: "project", onChange() {} });
  const failedRow = failure.nodes().find((n) => n.type === "ListRow")!;
  assert.match(text(failedRow.props.badges), /연결 실패/);
  assert.match(text(failedRow.props.action), /기능 확인/);
  assert.match(text(failure.render()), /GitLab 에 연결하지 못했어요/);
  const failedActions = walk(failedRow.props.action).filter((n) => n.type === "ActionButton");
  assert.match(text(failedActions[0]), /기능 확인/, "연결 실패 줄의 첫 버튼이 확인 다시가 아니다");
  await failedActions[0]!.props.onAct();
  assert.match(String(failure.calls[0]?.[0]), /\/tracker\/probe$/);
});

// ── 리뷰 고침 fix1-FD: 실패를 줄에 · 초점 이동 · 켜기/끄기 이름 · 통용어 ──
const walk = (node: unknown, out: Node[] = []): Node[] => {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out));
  else if (node && typeof node === "object" && "type" in node) {
    const n = node as Node; out.push(n); walk(n.children, out);
    for (const key of ["action", "actions", "badges", "meta", "title"]) walk(n.props[key], out);
  }
  return out;
};
const fnName = (n: Node): string => (typeof n.type === "function" ? (n.type as Function).name : "");

/** 실제 common.tsx 의 Section·jumpToForm 을 꺼내 아주 작은 DOM 대역 위에서 돌린다(id 가 어디에 붙는지는 진짜 Section 이 정한다). */
type El = { tag: string; props: Record<string, any>; parent: El | null; kids: El[]; focused: boolean; scrolled: boolean; closest(tag: string): El | null; querySelector(sel: string): El | null; focus(): void; scrollIntoView(): void };
const h = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
function commonParts(document: unknown): { Section: Function; jumpToForm: (id: string) => void } {
  const src = source("components/common.tsx").replace(/\r\n/g, "\n");
  const pick = (re: RegExp): string => { const m = re.exec(src); assert.ok(m, `common.tsx 에서 ${re} 를 찾지 못했다`); return m[0]; };
  const code = `${pick(/export function jumpToForm\(id: string\): void \{[\s\S]*?\n\}\n/)}\n${pick(/export function Section\(\{[\s\S]*?\n\}\n/)}`;
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(code, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module: mod, exports: mod.exports, Fragment: "Fragment", document, jsx: h, cn: (...v: unknown[]) => v.filter(Boolean).join(" "),
  });
  return mod.exports as { Section: Function; jumpToForm: (id: string) => void };
}
function mount(node: unknown, parent: El | null, out: El[]): void {
  if (Array.isArray(node)) return void node.forEach((n) => mount(n, parent, out));
  if (!node || typeof node !== "object" || !("type" in node)) return;
  const n = node as Node;
  if (typeof n.type === "function") return mount((n.type as Function)({ ...n.props, children: n.children.length <= 1 ? n.children[0] : n.children }), parent, out);
  if (n.type === "Fragment") return mount(n.children, parent, out);
  const el: El = {
    tag: String(n.type), props: n.props, parent, kids: [], focused: false, scrolled: false,
    closest(tag) { let e: El | null = el; while (e && e.tag !== tag) e = e.parent; return e; },
    querySelector(sel) {
      const tags = ["input", "select", "textarea"].filter((t) => sel.includes(t));
      const find = (e: El): El | null => { for (const k of e.kids) { if (tags.includes(k.tag) && k.props.type !== "hidden" && !k.props.disabled) return k; const d = find(k); if (d) return d; } return null; };
      return find(el);
    },
    focus() { for (const e of out) e.focused = false; el.focused = true; },
    scrollIntoView() { el.scrolled = true; },
  };
  parent?.kids.push(el);
  out.push(el);
  mount(n.children, el, out);
}

test("O2-1 SI/SM header buttons move focus to the first field of the form they open (real Section id on h2 + real jumpToForm)", () => {
  const els: El[] = [];
  const document = { getElementById: (id: string) => els.find((e) => e.props.id === id) ?? null };
  const { Section, jumpToForm } = commonParts(document);
  const asked: string[] = [];
  for (const tab of ["requests", "customers", "sla", "time"]) {
    const id = `sism-add-${tab}`;
    assert.match(source("pages/sism.tsx"), new RegExp(`<Section variant="boxed" id="${id}"`), `${tab}: 양식 칸 id 가 다르다`);
    els.length = 0;
    mount(h(Section, { variant: "boxed", id, title: "새 양식" }, h("input", { type: "hidden", name: "v" }), h("input", { name: "title" })), null, els);
    assert.equal(document.getElementById(id)?.tag, "h2", "Section 은 id 를 제목 h2 에 붙인다");
    assert.equal(document.getElementById(id)?.querySelector("input, select, textarea"), null, "h2 안에서 칸을 찾으면 늘 비어 있다(옛 코드의 길)");
    const s = screen("pages/sism.tsx", "SismPage", { tab }, "owner", { "/api/sla-policies": { policies: [{ id: "policy" }] }, "/api/customers": { customers: [] } }, { document, common: { jumpToForm: (x: string) => { asked.push(x); jumpToForm(x); } } });
    const header = s.nodes().find((n) => n.type === "PageHeader")!;
    walk(header.props.actions).find((n) => n.type === "Button")!.props.onClick();
    s.render();
    s.commit();
    assert.equal(asked.at(-1), id, `${tab}: 머리 버튼이 열린 양식으로 가지 않는다`);
    const input = els.find((e) => e.tag === "input" && e.props.name === "title")!;
    assert.equal(input.focused, true, `${tab}: 머리 버튼이 연 양식의 첫 칸으로 초점이 가지 않는다`);
  }
});

test("ORB-463: 고객사 머리에서 정책이 필요함을 알리고 SLA 양식의 첫 칸으로 이동한다", () => {
  const els: El[] = [];
  const document = { getElementById: (id: string) => els.find((el) => el.props.id === id) ?? null };
  const { Section, jumpToForm } = commonParts(document);
  const data: Record<string, unknown> = { "/api/customers": { customers: [] } };
  const customer = screen("pages/sism.tsx", "SismPage", { tab: "customers" }, "owner", data, { document, common: { jumpToForm } });
  const actions = () => customer.nodes().find((n) => n.type === "PageHeader")!.props.actions as Node;
  walk(actions()).find((n) => n.type === "Button" && text(n).includes("고객사 추가"))!.props.onClick();
  assert.doesNotMatch(text(actions()), /먼저 SLA 정책/);
  customer.commit();

  data["/api/sla-policies"] = { policies: [] };
  const header = actions();
  assert.match(text(header), /먼저 SLA 정책을 추가해 주세요/);
  const slaLink = walk(header).find((n) => n.type === "a" && text(n) === "SLA 정책 추가")!;
  assert.ok(slaLink);
  mount(slaLink, null, els);
  customer.commit();
  assert.equal(document.getElementById(slaLink.props.id)?.focused, true);
  assert.equal(document.getElementById(slaLink.props.id)?.scrolled, true);
  assert.equal(customer.nodes().find((n) => fnName(n) === "CustomersTab")?.props.adding, false);

  const query = Object.fromEntries(new URLSearchParams(String(slaLink.props.href).split("?")[1]));
  assert.equal(query.tab, "sla");
  const sla = screen("pages/sism.tsx", "SismPage", { tab: query.tab }, "owner", data, { query, document, common: { Section, jumpToForm } });
  const tab = sla.nodes().find((n) => fnName(n) === "SlaTab")!;
  assert.equal(tab.props.adding, true);
  const form = walk((tab.type as Function)(tab.props)).find((n) => n.type === Section && n.props.id === "sism-add-sla")!;
  const fields = walk(form).find((n) => n.type === "SpecForm")!.props.fields;
  mount(h(Section, form.props, ...fields.map((field: { name: string }) => h("input", { name: field.name }))), null, els);
  sla.commit();
  assert.equal(els.find((el) => el.tag === "input" && el.props.name === "name")?.focused, true);
  assert.equal(document.getElementById("sism-add-sla")?.closest("section")?.scrolled, true);
  tab.props.onDone();
  assert.equal(sla.nodes().find((n) => fnName(n) === "SlaTab")?.props.adding, false);
  const viewer = screen("pages/sism.tsx", "SismPage", { tab: "sla" }, "viewer", data, { query: { add: "1" } });
  assert.equal(viewer.nodes().find((n) => fnName(n) === "SlaTab")?.props.adding, false);
});

test("O2-2·O2-6·REMOVED-4 tracker row: a failed import shows on the row without a connection check, import stays reachable after a failed check, closed count and project issues link", async () => {
  const base = { id: "tracker", projectId: "p 1", display: "team/repo", kind: "github", auth: "gh", tokenEnv: null, config: {}, counts: { open: 3, closed: 5 }, lastProbe: null, lastResult: null, lastJiraProbe: null, lastGithubProbe: null, lastAttemptAt: null, intervalMin: 10 };
  const result = (status: string) => ({ trackerId: "tracker", status, at: "2026-11-19T00:00:00Z", created: 0, updated: 0, closed: 0, reopened: 0, unchanged: 0, skipped: 0, truncated: false, message: "gh 로그인이 필요해요" });
  for (const status of ["failed", "unavailable", "ok"]) {
    const s = screen("pages/trackers.tsx", "TrackerRow", { t: { ...base, lastResult: result(status) }, projectName: "shop", onChange() {} });
    const row = s.nodes().find((n) => n.type === "ListRow")!;
    assert.doesNotMatch(text(row.props.badges), /확인 전/, `${status}: 가져오기 결과가 '확인 전'으로 덮였다`);
    const badge = walk(row.props.badges).find((n) => fnName(n) === "ResultBadge");
    assert.equal(badge?.props.r.status, status);
  }
  const s = screen("pages/trackers.tsx", "TrackerRow", { t: base, projectName: "shop", onChange() {} });
  assert.match(String(s.nodes().find((n) => n.type === "ListRow")!.props.meta), /열림 3 · 닫힘 5/);
  assert.ok(s.nodes().some((n) => n.type === "a" && n.props.href === "#/work?project=p%201" && /shop/.test(text(n))), "그 프로젝트의 이슈 목록 링크가 없다");
  // 연결 확인이 실패로 남아 있어도 「지금 가져오기」는 펼치지 않아도 줄 끝에 있다(리뷰 3차 - 펼친 칸 안에만 있었다)
  const failed = screen("pages/trackers.tsx", "TrackerRow", { t: { ...base, lastGithubProbe: { at: "2026-11-19T00:00:00Z", ok: false, cause: "auth", message: "gh 로그인이 필요해요", readOnly: true } }, projectName: "shop", onChange() {} });
  assert.match(text(failed.nodes().find((n) => n.type === "ListRow")!.props.action), /연결 확인/);
  const sync = walk(failed.nodes().find((n) => n.type === "ListRow")!.props.action).filter((n) => n.type === "ActionButton" && /지금 가져오기/.test(text(n)));
  assert.equal(failed.nodes().filter((n) => n.type === "ActionButton" && /지금 가져오기/.test(text(n))).length, 1, "같은 버튼이 줄 끝과 펼친 칸 두 곳에 있다"); // nodes() 는 줄 끝(action)까지 훑는다
  assert.equal(sync.length, 1, "연결 실패가 남아 있으면 「지금 가져오기」가 줄 끝에 없다(펼쳐야 보인다)");
  await sync[0]!.props.onAct();
  assert.match(String(failed.calls[0]?.[0]), /\/tracker\/sync$/);
});

test("O2-7 tracker check toast: GitLab success is ok, unknown is warn, unavailable is bad", () => {
  const t = { id: "tracker", projectId: "p", display: "team/repo", kind: "gitlab", auth: "none", tokenEnv: null, config: {}, counts: { open: 0, closed: 0 }, lastProbe: null, lastResult: null, lastJiraProbe: null, lastGithubProbe: null, lastAttemptAt: null, intervalMin: 10 };
  const s = screen("pages/trackers.tsx", "TrackerRow", { t, projectName: "p", onChange() {} });
  const probe = s.nodes().find((n) => n.type === "ActionButton" && /기능 확인/.test(text(n)))!;
  const gl = (state: string) => probe.props.ok({ at: "", apiVersion: "v4", serverVersion: null, gitRangeOnly: null, project: { state, reason: "이유" }, caps: {}, write: "unknown", notes: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(gl("available"))), { text: "기능 정보를 읽었어요", tone: "ok" });
  assert.equal(gl("unknown").tone, "warn");
  assert.equal(gl("unavailable").tone, "bad");
  assert.equal(probe.props.ok({ at: "", ok: true, cause: "ok", message: "확인했어요", readOnly: true }), "확인했어요");
  assert.equal(probe.props.ok({ at: "", ok: false, cause: "auth", message: "안 돼요", readOnly: true }).tone, "bad");
});

test("O2-3 model row puts read-only failure, unproven and stale results on the row ahead of the connection badge", () => {
  assert.equal(brains.readOnlyOnRow(undefined), false);
  assert.equal(brains.readOnlyOnRow(null), true);
  const ro = (verdict: string, current = true) => ({ verdict, reasons: [], at: "2026-11-19T00:00:00Z", current }) as Parameters<typeof brains.readOnlyOnRow>[0];
  assert.equal(brains.readOnlyOnRow(ro("failed")), true);
  assert.equal(brains.readOnlyOnRow(ro("unproven")), true);
  assert.equal(brains.readOnlyOnRow(ro("proved", false)), true);
  assert.equal(brains.readOnlyOnRow(ro("proved")), false);
  const readOnly = { ...brain, permission: "read-only", lastProbe: { status: "pass", at: "2026-11-19T00:00:00Z" } };
  const failed = screen("pages/brains.tsx", "BrainCard", { b: readOnly, ro: ro("failed"), owner: true, probeWhy: null, onChange() {} });
  const badges = failed.nodes().find((n) => n.type === "ListRow")!.props.badges as Node;
  const first = badges.children.find(Boolean) as Node;
  assert.equal(fnName(first), "ReadOnlyBadge", "읽기 전용 실패가 줄 표지 맨 앞에 없다");
  assert.equal(first.props.s.verdict, "failed");
  assert.ok(badges.children.filter(Boolean).length <= 3);
  const proved = screen("pages/brains.tsx", "BrainCard", { b: readOnly, ro: ro("proved"), owner: true, probeWhy: null, onChange() {} });
  assert.equal(walk(proved.nodes().find((n) => n.type === "ListRow")!.props.badges).some((n) => fnName(n) === "ReadOnlyBadge"), false);
});

test("O2-4 channel row shows one failure badge for missing secret, button polling error, failed or unknown delivery", () => {
  const ok = { id: "c", name: "ops", kind: "telegram", config: { chatId: "-1", dailyCap: 20 }, secretEnv: "ORBIT_TG", secretPresent: true, plainHttp: "https", enabled: true, allowList: [], polledAt: null, pollError: null, testAt: null, testStatus: null, testDetail: null, today: { nonUrgentSent: 0, cap: 20, queued: 0, urgentSent: 0 }, last: { status: "sent", detail: "", at: "2026-11-19T00:00:00Z" } };
  const badgesOf = (ch: Record<string, unknown>) => screen("pages/channels.tsx", "ChannelCard", { ch: { ...ok, ...ch }, owner: true, people: [], onChange() {} }).nodes().find((n) => n.type === "ListRow")!.props.badges as Node;
  assert.equal(badgeText(badgesOf({})).trim(), "● 켜짐", "정상 채널에 문제 표지가 붙었다");
  assert.match(badgeText(badgesOf({ secretPresent: false })), /✕ 비밀 값 없음/);
  assert.match(badgeText(badgesOf({ pollError: "getUpdates 401" })), /✕ 버튼 받기 오류/); // ORB-432: 단추 → 버튼
  assert.match(badgeText(badgesOf({ last: { status: "failed", detail: "", at: "" } })), /✕ 마지막 배송 실패/);
  const unknown = badgesOf({ last: { status: "ambiguous", detail: "", at: "" } });
  assert.match(badgeText(unknown), /마지막 배송 모름/);
  assert.equal((unknown.children.find((n) => n && (n as Node).type === "Tone") as Node).props.tone, "warn");
  assert.match(badgeText(badgesOf({ last: null, testAt: "2026-11-19T00:00:00Z", testStatus: "refused" })), /시험 발송 거부됨/);
  const worst = badgesOf({ secretPresent: false, plainHttp: "blocked", enabled: false });
  assert.equal(worst.children.filter(Boolean).length, 3, "줄 표지는 셋까지");
  assert.match(badgeText(worst), /✕ 비밀 값 없음.*막힘.*꺼짐/);
});

test("TESTS-7 the add-channel header button exists only for a full owner", () => {
  // ORB-510 R14: 채널이 없으면 「알림 채널 추가」는 빈 상태 안에 하나, 채널이 있으면 머리에 - 어느 쪽이든 전체 owner 에게만.
  const queries = { "/api/channels": { channels: [{ id: "c", name: "ops" }] }, "/api/people": { people: [] } };
  const empty = { "/api/channels": { channels: [] }, "/api/people": { people: [] } };
  const owner = screen("pages/channels.tsx", "ChannelsPage", {}, "owner", queries).nodes().find((n) => n.type === "PageHeader")!;
  assert.equal((owner.props.actions as Node).type, "Button");
  assert.match(text(owner.props.actions), /알림 채널 추가/);
  const ownerEmpty = screen("pages/channels.tsx", "ChannelsPage", {}, "owner", empty).nodes();
  assert.equal(ownerEmpty.find((n) => n.type === "PageHeader")!.props.actions, undefined, "빈 목록인데 머리와 빈 상태에 추가 버튼이 둘이다");
  assert.match(text(ownerEmpty.find((n) => n.type === "EmptyState")!.props.action), /알림 채널 추가/);
  for (const role of ["viewer", "approver"]) {
    const other = screen("pages/channels.tsx", "ChannelsPage", {}, role, queries).nodes().find((n) => n.type === "PageHeader")!;
    assert.equal(other.props.actions, undefined, `${role} 에게 알림 채널 추가 버튼이 보인다`);
    const otherEmpty = screen("pages/channels.tsx", "ChannelsPage", {}, role, empty).nodes().find((n) => n.type === "EmptyState")!;
    assert.equal(otherEmpty.props.action, false, `${role} 에게 빈 상태의 알림 채널 추가 버튼이 보인다`);
  }
});

test("REMOVED-5 location doctor failure: reason and the fix button show without expanding, also for a stored failure", () => {
  const l = { id: "box", name: "box", kind: "docker", isolated: true, config: { image: "node:22" }, usedBy: [], builtin: false, lastDoctor: { location: "box", kind: "docker", ok: false, reason: "기본 엔진에 닿지 못했어요", suggestContext: "desktop-linux", detail: "Cannot connect" } };
  const s = screen("pages/exec.tsx", "LocationRow", { l, owner: true, onChange() {} });
  const tree = s.render();
  const hidden = walk(tree).find((n) => n.props.hidden !== undefined)!;
  assert.equal(hidden.props.hidden, true);
  assert.match(text(tree), /기본 엔진에 닿지 못했어요/);
  assert.doesNotMatch(text(hidden), /기본 엔진에 닿지 못했어요/, "실패 이유가 접힌 칸에만 있다");
  assert.ok(walk(tree).some((n) => fnName(n) === "SuggestContext"));
  assert.equal(walk(hidden).some((n) => fnName(n) === "SuggestContext"), false, "고치는 길이 접힌 칸에만 있다");
  const viewer = screen("pages/exec.tsx", "LocationRow", { l, owner: false, onChange() {} });
  assert.equal(walk(viewer.render()).some((n) => fnName(n) === "SuggestContext"), false, "엔진 바꾸기는 전체 owner 에게만");
});

test("RF2 doctor badge reports reachability only for connection failures", () => {
  const badge = (kind: string, reason: string, unreachable?: true) => {
    const l = { id: "exec", name: "exec", kind, config: {}, usedBy: [], lastDoctor: { kind, ok: false, reason, unreachable } };
    const row = screen("pages/exec.tsx", "LocationRow", { l, owner: true, onChange() {} }).nodes().find(n => n.type === "ListRow")!;
    return walk(row.props.badges).find(n => n.type === "StateBadge")?.props.text ?? "";
  };
  for (const [kind, reason] of [
    ["ssh", "원격 저장소를 찾지 못했어요"], ["ssh", "확인한 서버와 달라요"], ["ssh", "설치 안 됨"],
    ["ssh", "로그인 정보를 받지 않았어요"], ["docker", "설치 안 됨"], ["docker", "원격 엔진은 쓸 수 없어요"],
  ] as const) {
    const text = badge(kind, reason);
    assert.doesNotMatch(text, /닿지 못/, reason);
    assert.equal(text, "확인에 실패했어요", reason);
  }
  assert.match(badge("ssh", "포트를 확인해 주세요", true), /원격에 닿지 못/);
  assert.match(badge("docker", "엔진이 꺼져 있어요", true), /엔진에 닿지 못/);
});

test("RF2 a row with an unreadable server key shows its warning and owner delete control", () => {
  const l = { id: "broken", name: "broken", kind: "ssh", config: {}, usedBy: [], hostKeyUnreadable: true,
    lastDoctor: { kind: "ssh", ok: true, reason: null } };
  const ui = screen("pages/exec.tsx", "LocationRow", { l, owner: true, onChange() {} });
  const row = ui.nodes().find(n => n.type === "ListRow")!;
  const badges = walk(row.props.badges).filter(n => n.type === "StateBadge");
  assert.ok(badges.some(n => n.props.text === "서버 열쇠를 읽지 못했어요"));
  assert.ok(!badges.some(n => n.props.k === "pass"));
  row.props.onClick();
  const expanded = ui.nodes().find(n => n.props.hidden === false)!;
  assert.ok(walk(expanded).some(n => n.type === "ActionButton" && text(n).includes("지우기")));
});

test("TEXT-5 execution environment keeps developer terms docker·ssh·bridge·docker context", () => {
  const e = source("pages/exec.tsx");
  const wizard = source("pages/exec-add.tsx");
  assert.match(e, /const KIND_TEXT: Record<Kind, string> = \{ local: "이 PC", docker: "컨테이너\(docker\)", ssh: "원격\(ssh\)" \};/);
  assert.match(wizard, /<a href="#\/exec\/new\?kind=docker"[^>]*>docker · 격리<\/a>/);
  assert.match(wizard, /<a href="#\/exec\/new\?kind=ssh"[^>]*>ssh · 원격 모델<\/a>/);
  assert.match(wizard, /\["bridge", "bridge - 모델이 바깥에 나감"\]/);
  assert.match(wizard, /\{ name: "context", label: "docker context", placeholder: "비우면 default\(이 PC\)"/);
  for (const page of [e, wizard]) assert.doesNotMatch(page, /컨테이너 엔진|"허용 - 모델/);
});

test("O2-8 model form: a timeout error inside the folded advanced settings opens the fold and focuses the field", async () => {
  const kind = { kind: "codex", label: "Codex", blurb: "", authModes: ["cli-login"], keyEnv: null, models: [] };
  const fold = { open: false };
  const focused: string[] = [];
  const document = { getElementById: (id: string) => ({ closest: (tag: string) => (tag === "details" && id === "fixture-timeout" ? fold : null), focus: () => focused.push(id) }) };
  const s = screen("components/brain-dialog.tsx", "BrainFormBody", { catalog: { kinds: [kind], vault: { ok: true, reason: "" } }, brains: [], stored: null, initialKind: kind, owner: true }, "owner", {}, { document, common: { fieldAria: (id: string) => ({ id }) } });
  const advanced = () => s.nodes().find((n) => n.type === "details" && walk(n).some((x) => x.type === "summary" && text(x) === "고급 설정"))!;
  assert.equal(advanced().props.open, false, "고급 설정은 처음에 접혀 있다");
  s.nodes().find((n) => n.props.id === "fixture-timeout")!.props.onChange({ target: { value: "0" } });
  await s.nodes().find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
  assert.equal(fold.open, true, "오류 칸이 든 접힘을 열지 않았다");
  assert.deepEqual(focused, ["fixture-timeout"]);
  assert.equal(advanced().props.open, true, "다시 그려도 접힘이 열린 채가 아니다");
  assert.ok(s.nodes().some((n) => n.type === "Field" && n.props.htmlFor === "fixture-timeout" && /제한 시간/.test(String(n.props.error))));
});
