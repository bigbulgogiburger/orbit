import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as adapter from "../../ui/src/lib/one-act-card.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";
import type { Approval } from "../../ui/src/lib/types.ts";

const src = readFileSync(new URL("../../ui/src/components/approval-decision.tsx", import.meta.url), "utf8");
const { code } = transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });

/** Run the actual approval-card choice component with test hooks and a visible DecidePanel element. */
export function approvalDecision(card: Record<string, unknown>, role = "owner", io?: adapter.DecisionIo) {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: string, props: Record<string, any> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return { useState: (value: unknown) => [value, () => {}], useEffect: () => {}, useRef: (value: unknown) => ({ current: value }) };
      if (name === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: () => ({ error: null }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/lib/store") return { useStore: () => ({ person: { role } }) };
      if (name === "@/lib/one-act-card") return {
        ...adapter, approvalAction: (args: Parameters<typeof adapter.approvalAction>[0]) => adapter.approvalAction(args, io),
      };
      return new Proxy({}, { get: (_target, key) => String(key) });
    },
  });
  return module.exports.ApprovalDecision({ card: card as Approval, refresh() {} });
}
