import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("ORB-498 predecessor and current steps let their badges wrap within the form", () => {
  const source = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
  const orderSteps = /^function OrderSteps\b[\s\S]*?^}/m.exec(source)?.[0];
  assert.ok(orderSteps, "OrderSteps must exist");

  const stepToneClasses = /const stepToneClass="([^"]+)"/.exec(orderSteps)?.[1]?.split(/\s+/) ?? [];
  for (const token of ["h-auto", "min-h-5", "shrink", "whitespace-normal", "[overflow-wrap:anywhere]"]) {
    assert.ok(stepToneClasses.includes(token), `OrderSteps Tone must include ${token}`);
  }

  const cells = [...orderSteps.matchAll(/<li\b[^>]*className="([^"]*)"[^>]*><Tone\b([^>]*)>/g)];
  for (const [label, tone] of [["predecessor", "tone={m.tone}"], ["current", 'tone="muted"']] as const) {
    const cell = cells.find((match) => match[2]?.includes(tone));
    const classes = cell?.[1]?.split(/\s+/) ?? [];
    assert.ok(classes.includes("min-w-0") && classes.includes("max-w-full"), `${label} step must fit within the form`);
    assert.ok(cell?.[2]?.includes("className={stepToneClass}"), `${label} Tone must use the wrapping classes`);
  }
});

test("ORB-498 shared Tone keeps its original badge classes", () => {
  const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
  const tone = /^export function Tone\b[\s\S]*?^}/m.exec(source)?.[0];
  assert.equal(
    /className=\{cn\("([^"]+)", TONE_CLASS\[tone\], className\)\}/.exec(tone ?? "")?.[1],
    "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap",
  );
});
