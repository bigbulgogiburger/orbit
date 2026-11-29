import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("ORB-488 StatusStrip actions wrap within the available width", () => {
  const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
  const statusStrip = source.match(/^export function StatusStrip\([\s\S]*?^\}$/m)?.[0];
  const classes = statusStrip?.match(/\{action !== undefined && <div className="([^"]+)">\{action\}<\/div>\}/)?.[1]?.split(" ") ?? [];
  assert.ok(classes.includes("flex-wrap") && classes.includes("max-w-full"),
    "StatusStrip action wrapper must have flex-wrap and max-w-full");
});
