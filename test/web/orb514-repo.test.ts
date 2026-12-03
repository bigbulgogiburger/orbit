import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { activityRender } from "../helpers/activity-render.ts";
import * as api from "../../ui/src/lib/api.ts";
import * as actions from "../../ui/src/lib/one-act-card.ts";
import * as oneAct from "../../ui/src/lib/one-act.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";

const read = (path: string) => readFileSync(new URL("../../ui/src/" + path, import.meta.url), "utf8");
type Node = { type: string; props: Record<string, any>; children: unknown[] };
const walk = (node: unknown): Node[] => Array.isArray(node) ? node.flatMap(walk)
  : node && typeof node === "object" && "children" in node ? [node as Node, ...walk(node.children)] : [];

test("연결 실패 후 접수되지 않았음을 확인했을 때만 연결 안내를 써요", async () => {
  const card = { id: "a", cardId: "card", version: 1, viewHash: "view", kind: "skill-activate",
    status: "open", answer: null, options: [{ answer: "approve" }], canAnswer: true, canApply: true };
  for (const scenario of [
    { error: new Error(api.NETWORK_ERROR_TEXT), reached: "none", message: "연결이 끊겨 기록되지 않았어요. 다시 연결되면 한 번 더 눌러 주세요." },
    { error: new api.ApiError(503), reached: "none", message: "기록되지 않았어요. 카드를 확인하고 다시 눌러 주세요." },
    { error: new Error(api.NETWORK_ERROR_TEXT), reached: "unreadable", message: "어디까지 됐는지 확인하지 못했어요." },
  ]) {
    const calls: string[] = [];
    const render = (path: string, component: string) => {
      const slots: unknown[] = [];
      let index = 0;
      const module = { exports: {} as Record<string, (props: object) => Node> };
      const code = transformSync(read(path), { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
      runInNewContext(code, {
        module, exports: module.exports, Fragment: "Fragment", Error,
        jsx: (type: string, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
        require(name: string) {
          if (name === "react") {
            function useState(value: unknown) {
              const slot = index++;
              if (!(slot in slots)) slots[slot] = typeof value === "function" ? value() : value;
              return [slots[slot], (next: unknown) => { slots[slot] = typeof next === "function" ? next(slots[slot]) : next; }];
            }
            return { useState, useRef: (current: unknown) => useState({ current })[0], useId: () => "id", useEffect() {}, useLayoutEffect() {} };
          }
          if (name === "cn") return { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") };
          if (name === "@/lib/one-act") return oneAct;
          if (name === "@/lib/one-act-card") return actions;
          if (name === "@/lib/decision") return decision;
          if (name === "@/lib/permissions") return permissions;
          if (name === "@/lib/store") return { sessionStore: "session", useStore: (key: string) => key === "session" ? { person: { role: "owner" } } : null };
          if (name === "@/hooks/use-api") return { useApi: () => ({}), useNow: () => Date.now() };
          if (name === "@/lib/api") return { ...api, post: async (path: string) => { calls.push(path); throw scenario.error; },
            get: async () => { calls.push("read"); if (scenario.reached === "unreadable") throw scenario.error; return card; } };
          return new Proxy({}, { get: (_, key) => String(key) });
        },
      });
      return (props: object) => { index = 0; return module.exports[component]!(props); };
    };
    const approval = render("components/approval-decision.tsx", "ApprovalDecision");
    const panel = walk(approval({ card, refresh() {} })).find(n => n.type === "DecidePanel")!;
    const one = render("components/one-act.tsx", "OneAct");
    const initial = one(panel.props);
    const button = walk(initial).find(n => n.type === "Button" && n.children.includes("켜기"))!;
    button.props.onClick({ currentTarget: {}, preventDefault() {} });
    await new Promise(setImmediate);
    const output = walk(one(panel.props));
    assert.ok(output.some(n => n.type === "p" && n.children.includes(scenario.message)), scenario.message);
    assert.equal(output.some(n => n.type === "p" && n.children.some(x => typeof x === "string" && x.includes("연결이 끊겨 기록되지"))), scenario.message.startsWith("연결이 끊겨"));
    assert.deepEqual(calls, ["/api/approvals/a/answer", "read"]);
  }
});

test("viewer에게 push를 권하지 않고 결정 권한이 있는 사람에게는 안내를 남겨요", () => {
  const gate = { verdict: "HOLD", gateHash: "gate", targetRef: "refs/heads/main", projectId: "p", reasons: [],
    branches: ["refs/heads/main"], recentMerges: [], evidence: null, notes: [],
    blockers: [{ code: "ALREADY_MERGED" }], explain: [{ code: "ALREADY_MERGED", text: "이미 합쳤어요." }],
    mergedRecord: { targetRef: "refs/heads/main", newOid: "abc", at: "2026-12-03" } };
  const draw = (role: string, why: string | null) => activityRender(Date.now(), {
    source: "export { MergeGatePanel } from './src/components/merge-gate.tsx'; export { TooltipProvider } from './src/components/ui/tooltip.tsx';",
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": { useApi: () => ({ data: { members: [] } }), useNow: () => Date.now() },
      "@/hooks/use-directory": { useDir: () => ({}) },
      "@/lib/store": { useStore: (key: string) => key === "session" ? { person: { role } } : null, sessionStore: "session" },
    },
  })("MergeGatePanel", { base: "/repo", gate: { data: gate, error: null, refreshing: false }, why });
  const viewer = draw("viewer", permissions.WHY_VIEWER_ACTION);
  assert.match(viewer, /aria-label="원격 push"/);
  assert.doesNotMatch(viewer, /push 칸으로|눌러 미리 보기를 읽어 주세요|결정 권한이 있는 사람만 올릴 수 있어요|보기만 할 수 있어요/);
  assert.match(draw("owner", null), /push 칸으로|눌러 미리 보기를 읽어 주세요/);
  assert.match(draw("approver", permissions.WHY_DECIDE), /결정 권한이 있는 사람만 올릴 수 있어요/);
  const repo = read("pages/repo.tsx");
  assert.equal(repo.match(/<Why why=\{WHY_VIEWER\}/g)?.length, 1);
});
