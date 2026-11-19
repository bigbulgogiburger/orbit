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
  for (const page of ["trackers", "channels", "exec"]) {
    const text = source(`pages/${page}.tsx`);
    assert.match(text, /adding &&/);
    assert.match(text, /variant="boxed"/);
    assert.doesNotMatch(text, /grid-cols-\[minmax\(0,1fr\)_(?:340|360)px\]/);
  }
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
function screen(file: string, component: string, props: Record<string, any>, role = "owner", queries: Record<string, any> = {}) {
  const state: any[] = [];
  let index = 0;
  const module = { exports: {} as Record<string, any> };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  const code = source(file) + `\nexport { ${component} as Tested };`;
  const calls: unknown[][] = [];
  runInNewContext(transformSync(code, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", URL, Date,
    requestAnimationFrame: (fn: () => void) => fn(),
    document: { getElementById: () => null },
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(key: string) {
      if (key === "react") return {
        useState: (init: any) => { const i = index++; if (!(i in state)) state[i] = typeof init === "function" ? init() : init; return [state[i], (v: any) => { state[i] = typeof v === "function" ? v(state[i]) : v; }]; },
        useRef: (init: any) => ({ current: init }), useId: () => "fixture",
      };
      if (key === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (key === "@/lib/api") return { enc: encodeURIComponent, post: async (...args: unknown[]) => { calls.push(args); return {}; }, api: async (...args: unknown[]) => { calls.push(args); return {}; } };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => role === "owner" ? null : "관리 권한이 필요해요" }) };
      if (key === "@/hooks/use-api") return { useApi: (path: string) => ({ data: queries[path], reload() {} }) };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ agents: [], projects: [], projectOf: () => undefined }) };
      if (key === "@/lib/store") return { useStore: () => ({ person: { role } }), bumpChange() {} };
      const libs: Record<string, unknown> = { brains, labels, confirm, "exec-doctor": doctor, format, plain };
      if (key.startsWith("@/lib/") && libs[key.slice(6)]) return libs[key.slice(6)];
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
  return { render, nodes: () => all(render()), calls };
}
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" ? n : "";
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
  const toggles = s.nodes().filter((n) => n.type === "ActionButton" && n.props.title === "team 알림 켜기");
  assert.equal(toggles.length, 1);
  assert.match(text(toggles[0]), /꺼짐/);
  assert.match(text(s.nodes().find((n) => n.type === "ListRow")!.props.badges), /막힘/);
  await toggles[0]!.props.onAct();
  assert.deepEqual(JSON.parse(JSON.stringify(s.calls[0])), ["PATCH", "/api/channels/fixture", { enabled: true }]);
  const viewer = screen("pages/channels.tsx", "ChannelCard", { ch, owner: false, people: [], onChange() {} }, "viewer");
  assert.equal(viewer.nodes().find((n) => n.type === "ActionButton" && n.props.title === "team 알림 켜기")!.props.disabled, true);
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
    assert.match(text(row.props.action), /헬스 체크/);
  }
});

test("O2 request summary keeps exactly one deadline and first response directly available", () => {
  const r = { workItemId: "w", projectId: "p", title: "요청", status: "todo", priority: "P1", kind: "incident", customerName: "고객", respond: "ok", resolve: "breach", respondBy: "2026-12-02T00:00:00Z", resolveBy: "2026-12-01T00:00:00Z", respondedAt: null, resolvedAt: null };
  const s = screen("pages/sism.tsx", "RequestRow", { r, full: true });
  const row = s.nodes().find((n) => n.type === "ListRow")!;
  assert.match(text(row.props.badges), /해결/);
  assert.doesNotMatch(text(row.props.badges), /응답/);
  assert.equal((row.props.action as Node).type, "ActionButton");
  assert.match(text(row.props.action), /응답함/);
  assert.equal(s.nodes().filter((n) => typeof n.type === "function" && (n.type as Function).name === "SlaBadge").length, 2);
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
  await failedRow.props.action.props.onAct();
  assert.match(String(failure.calls[0]?.[0]), /\/tracker\/probe$/);
});
