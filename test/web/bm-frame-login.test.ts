import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as text from "../../ui/src/lib/login-text.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/pages/login.tsx", import.meta.url), "utf8");
const module = { exports: {} as Record<string, any> };
runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
  module, exports: module.exports,
  require(n: string) {
    if (n === "@/lib/login-text") return text;
    if (n === "@/components/mascot") return { Mascot: ({ size, mood }: any) => React.createElement("svg", { width: size, height: size, "data-mood": mood }) };
    if (n.startsWith("@/")) return new Proxy({}, { get: () => ({ children }: any) => React.createElement("span", null, children) });
    return req(n);
  },
});

test("ORB-362 login: each state keeps one still 48px orb, one heading and no decoration", () => {
  for (const [name, props] of [["LoginScreen", { ended: true }], ["UsedLinkScreen", { signedIn: true }], ["OfflineScreen", { message: "데몬을 확인해 주세요" }]] as const) {
    const out = renderToStaticMarkup(React.createElement(module.exports[name], props));
    assert.equal((out.match(/<svg width="48" height="48" data-mood=/g) ?? []).length, 1, name);
    assert.equal((out.match(/<h1/g) ?? []).length, 1, name);
    assert.doesNotMatch(out, /aurora|page-in|shadow-|rounded-(?:2xl|3xl|4xl)|font-bold|font-extrabold|bg-\[#/, name);
    if (name === "LoginScreen") {
      assert.match(out, /터미널에서 로그인 링크를 받아 주세요/);
      assert.match(out, /한 번만 쓸 수 있고 10분 동안/);
      assert.match(out, /로그인이 끝났어요/);
    }
  }
});
