import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { ORB_ACCESSORIES, ORB_EYES, ORB_PATTERNS } from "../../src/core/orb-look.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/components/mascot.tsx", import.meta.url), "utf8");
function loadMascot(contents = source) {
  const result = buildSync({ stdin: { contents, loader: "tsx", resolveDir: fileURLToPath(new URL("../../ui/src/components/", import.meta.url)) }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external", jsx: "automatic", tsconfig: fileURLToPath(new URL("../../ui/tsconfig.json", import.meta.url)) });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(result.outputFiles![0]!.text, { module, exports: module.exports, require: req });
  return module.exports.Mascot;
}
const Mascot = loadMascot();
const render = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(Mascot, { seed: "fake-orb", ...props }));
const look = { v: 1, base: "#ffc3a3", deep: "#ff8a66", accent: "#8f72ff", accessory: "crown", eyes: "heart", pattern: "stars" };

test("오브 기본 그림: 기존 HEAD의 6branch mood·20개 id·시스템과 SVG 출력이 동일", () => {
  const hash = createHash("sha256");
  for (const mood of ["idle", "working", "waiting", "error", "sleeping", "retired"]) for (let i = 0; i < 20; i++) for (const system of [false, true]) {
    hash.update(render({ seed: `fake-agent-${i}`, mood, system, label: "시험 오브" }));
  }
  // 90314ef5f26a260767c052de31b11ea9065d72ed의 원본을 독립 렌더링해 고정한 해시.
  assert.equal(hash.digest("hex"), "a93697ff79f749c8eb87828d4ebc71d82b8aafc03d7f3755db905eefa574b758");
});

test("오브 화면 재검증: null·손상된 서버 모양은 정확히 id 기본 그림으로", () => {
  const baseline = render({});
  assert.equal(render({ look: null }), baseline);
  for (const invalid of [{ ...look, base: "url(fake)" }, { ...look, extra: "<script>" }, [], 1, "svg"]) assert.equal(render({ look: invalid }), baseline);
});

test("오브 새 부품·눈·무늬: 고정 SVG만, 외부 URL·HTML 없음", () => {
  const variants = [
    ...ORB_ACCESSORIES.map(accessory => ({ ...look, accessory })),
    ...ORB_EYES.map(eyes => ({ ...look, eyes })),
    ...ORB_PATTERNS.map(pattern => ({ ...look, pattern })),
  ];
  assert.equal(new Set(ORB_ACCESSORIES.map(accessory => render({ look: { ...look, accessory } }))).size, ORB_ACCESSORIES.length);
  assert.equal(new Set(ORB_EYES.map(eyes => render({ look: { ...look, eyes } }))).size, ORB_EYES.length);
  assert.equal(new Set(ORB_PATTERNS.map(pattern => render({ look: { ...look, pattern } }))).size, ORB_PATTERNS.length);
  for (const value of variants) {
    const svg = render({ look: value });
    assert.match(svg, /viewBox="0 0 64 64"/);
    assert.match(svg, /stop-color="#ffc3a3"/);
    assert.doesNotMatch(svg, /<script|<foreignObject|href=|style=|url\((?!#)/i);
  }
});

test("오브 mood: 잠·은퇴는 꾸민 눈보다 우선, 일·기다림·오류 표정과 reduced motion 유지", () => {
  for (const mood of ["sleeping", "retired"]) {
    assert.equal(render({ mood, look }), render({ mood, look: { ...look, eyes: "dot" } }));
  }
  assert.match(render({ mood: "working", look }), /m-orbit/);
  assert.match(render({ mood: "waiting", look }), /m-glow/);
  assert.match(render({ mood: "error", look }), /m-sweat/);
  const css = readFileSync(new URL("../../ui/src/index.css", import.meta.url), "utf8");
  assert.match(css, /prefers-reduced-motion/);
});
