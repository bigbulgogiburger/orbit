import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../../ui/src/index.css", import.meta.url), "utf8");
const light = { background: "#f8f8fa", foreground: "#17171c", card: "#ffffff", "card-foreground": "#17171c", popover: "#ffffff", "popover-foreground": "#17171c", primary: "#5b3fd6", "primary-foreground": "#ffffff", secondary: "#f1f1f4", "secondary-foreground": "#17171c", muted: "#f1f1f4", "muted-foreground": "#5c5c6b", "subtle-foreground": "#6b6b79", accent: "#eeeafd", "accent-foreground": "#3b2a9c", destructive: "#b81335", border: "#e3e3ea", input: "#8e8e9b", ring: "#5b3fd6", sidebar: "#f1f1f5", "sidebar-foreground": "#2a2a33", "sidebar-primary": "#5b3fd6", "sidebar-primary-foreground": "#ffffff", "sidebar-accent": "#e6e3f7", "sidebar-accent-foreground": "#2f2180", "sidebar-border": "#e3e3ea", "sidebar-ring": "#5b3fd6", ok: "#08755a", "ok-soft": "#e6f5ec", warn: "#945600", "warn-soft": "#fcf1d6", bad: "#b81335", "bad-soft": "#fdeceb", info: "#1266ad", "info-soft": "#e7f0fc" };
const dark = { background: "#111114", foreground: "#ededf0", card: "#18181d", "card-foreground": "#ededf0", popover: "#1c1c22", "popover-foreground": "#ededf0", primary: "#8f7cff", "primary-foreground": "#14121f", secondary: "#1f1f26", "secondary-foreground": "#ededf0", muted: "#1f1f26", "muted-foreground": "#a6a6b4", "subtle-foreground": "#9494a3", accent: "#26214a", "accent-foreground": "#d9d2ff", destructive: "#ff7a93", border: "#2b2b35", input: "#777789", ring: "#8f7cff", sidebar: "#0c0c0f", "sidebar-foreground": "#dcdce3", "sidebar-primary": "#8f7cff", "sidebar-primary-foreground": "#14121f", "sidebar-accent": "#221d45", "sidebar-accent-foreground": "#e4deff", "sidebar-border": "#24242c", "sidebar-ring": "#8f7cff", ok: "#5fd39a", "ok-soft": "#12301f", warn: "#f0c15c", "warn-soft": "#362a0c", bad: "#ff9a92", "bad-soft": "#3a1614", info: "#8dbcff", "info-soft": "#13273f" };
const activityTokens = {
  ":root": { band: "#fbfbfd", "track-done": "#5c5c6b", "track-next": "#8e8e9b", "track-line": "#d6d6df" },
  ".dark": { band: "#141418", "track-done": "#a6a6b4", "track-next": "#777789", "track-line": "#34343f" },
};
const luminance = (hex: string) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return c[0]! * 0.2126 + c[1]! * 0.7152 + c[2]! * 0.0722;
};
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

for (const [selector, expected] of [[":root", light], [".dark", dark]] as const) {
  const block = css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;
  const token = (name: string) => {
    const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i").exec(block)?.[1];
    assert.ok(value, `${selector} ${name}`);
    return value;
  };
  test(`ORB-362 tokens ${selector}: specified palette`, () => {
    for (const [name, value] of Object.entries(expected)) assert.equal(token(name), value, name);
  });
  test(`ORB-429 tokens ${selector}: activity colors, easing and contrast`, () => {
    for (const [name, value] of Object.entries(activityTokens[selector])) assert.equal(token(name), value, name);
    for (const [name, value] of [["live", "var(--info)"], ["live-soft", "var(--info-soft)"], ["ease-out", "cubic-bezier(0.16, 1, 0.3, 1)"]] as const) {
      assert.ok(block.includes(`--${name}: ${value};`), name);
    }
    for (const fg of ["track-done", "track-next"]) assert.ok(contrast(token(fg), token("band")) >= 3, fg);
    for (const fg of ["foreground", "subtle-foreground", "warn", "bad", "ok"]) {
      assert.ok(contrast(token(fg), token("band")) >= 4.5, fg);
    }
  });
  test(`ORB-362 tokens ${selector}: text 4.5:1 and controls 3:1`, () => {
    const pairs = [["foreground", "background"], ["card-foreground", "card"], ["popover-foreground", "popover"], ["primary-foreground", "primary"], ["secondary-foreground", "secondary"], ["accent-foreground", "accent"], ["sidebar-foreground", "sidebar"], ["sidebar-accent-foreground", "sidebar-accent"], ["sidebar-primary-foreground", "sidebar-primary"]];
    for (const fg of ["muted-foreground", "subtle-foreground"]) for (const bg of ["card", "background", "muted", "sidebar", "popover"]) pairs.push([fg, bg]);
    for (const state of ["ok", "warn", "bad", "info"]) for (const bg of ["card", `${state}-soft`]) pairs.push([state, bg]);
    for (const [fg, bg] of pairs) assert.ok(contrast(token(fg!), token(bg!)) >= 4.5, `${fg}/${bg}`);
    for (const bg of ["card", "background"]) assert.ok(contrast(token("input"), token(bg)) >= 3, `input/${bg}`);
  });
}

test("ORB-362 tokens: typography, radii and quiet compatibility utilities", () => {
  assert.match(css, /--text-sm: 0\.875rem;/);
  assert.match(css, /--text-sm--line-height: 1\.45;/);
  assert.match(css, /--radius: 0\.5rem;/);
  for (const [name, px] of [["sm", 4], ["md", 6], ["lg", 8], ["xl", 10]]) assert.match(css, new RegExp(`--radius-${name}: ${px}px;`));
  assert.doesNotMatch(css, /--(?:surface-ring|shadow-soft|shadow-lift|grad-brand|aurora-\w+)/);
  const surface = /@utility surface \{([^}]+)\}/.exec(css)?.[1] ?? "";
  assert.match(surface, /border: 1px solid var\(--border\)/);
  assert.match(surface, /border-radius: 8px/);
  assert.doesNotMatch(surface, /box-shadow/);
  assert.match(css, /--shadow-pop:/);
  assert.match(css, /background: color-mix\(in oklab, var\(--primary\) 22%, transparent\)/);
});
