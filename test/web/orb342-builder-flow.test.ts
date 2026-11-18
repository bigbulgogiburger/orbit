import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
const source = (file: string) => readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
function load(file: string, mocks: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = []; let index = 0;
  const react = { useEffect(f: () => void) { f(); }, useState(v: unknown) { const i = index++; if (!(i in state)) state[i] = v; return [state[i], (next: unknown) => { state[i] = next; }]; } };
  runInNewContext(transformSync(source(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    jsx: (type: unknown, props: Node["props"], ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => name === "react" ? react : mocks[name] ?? loose,
  });
  return { exports: module.exports, render(name: string, props: unknown) { index = 0; return module.exports[name](props); } };
}
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("children" in value)) return [];
  const n = value as Node; return [n, ...n.children.flatMap(nodes)];
}
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" ? n : "";

test("ORB-342: drafted conversation has one clear fill action, a preview, and no duplicate direct-form button", () => {
  const s = { id: "clr-1", purpose: "agent", projectId: null, agentId: null, brain: "b", status: "drafted", asked: 1, maxAsk: 20, busy: null, chat: [], missing: [], slotLabels: {}, draft: { name: "monitor", title: null, role: "ops", instructions: "Check logs", missing: [], notes: "Check before saving" } };
  let taken: unknown;
  const h = load("components/agent-builder.tsx", {
    "@/lib/clarify": clarify, "@/lib/brains": brains, "@/lib/confirm": confirm,
    "@/hooks/use-directory": { useDir: () => ({ projects: [] }) },
    "@/hooks/use-permit": { usePermit: () => ({ projectsFor: () => [], estop: {} }) },
    "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p?.startsWith("/api/clarify/") ? s : { brains: [] }, error: null }) },
    "@/lib/api": { enc: encodeURIComponent },
    "@/lib/store": { useStore: () => ({ person: { role: "owner" } }), createDirtyStore: { set() {} } },
  });
  const props = { projectId: "", resumeClarifyId: s.id, onDraft: (v: unknown) => { taken = v; }, onFormInstead() {} };
  h.render("AgentBuilder", props);
  const tree = nodes(h.render("AgentBuilder", props));
  const fill = tree.filter(n => n.type === "Button" && /이 초안으로 양식 채우기/.test(text(n)));
  assert.equal(fill.length, 1);
  assert.match(text(tree), /「이 초안으로 양식 채우기」/);
  assert.ok(tree.some(n => n.type === "Prose" && n.props.text === "monitor"));
  assert.equal(tree.filter(n => n.type === "Button" && /양식으로 직접/.test(text(n))).length, 0);
  fill[0]!.props.onClick(); assert.equal(taken, s);
});

test("ORB-342: role options preserve every conversation value and display it next to its name", () => {
  const h = load("components/create-dialogs.tsx", { "@/lib/labels": labels, "@/lib/brains": brains });
  const fields = h.exports.agentFields({}, { projects: [], agents: [], brains: [], reviewProfiles: [], reviewProfilesError: false });
  const options = fields.find((f: { name: string }) => f.name === "role").options;
  assert.deepEqual(Array.from(options, (v: string[]) => v[0]), Object.keys(labels.ROLE));
  for (const [value, label] of options) assert.ok(label.includes(value), `${value}: ${label}`);
});
