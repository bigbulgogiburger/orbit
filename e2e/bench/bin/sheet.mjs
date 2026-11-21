#!/usr/bin/env node
// 6조합 사진을 화면마다 두 장의 모음 사진으로 — node bin/sheet.mjs <shots 폴더> [이름 일부]
//   <이름>.sheetA.png : 1280 다크 + 768 라이트 + 768 다크 (넓은 화면·태블릿)
//   <이름>.sheetB.png : 360 라이트 + 360 다크, 긴 화면은 두 단으로 이어서 (폰)
// 1280 라이트는 원본을 그대로 본다. 드라이버(web.mjs)의 'sheets' 세션으로 그린다.
import { pathToFileURL } from "node:url";
import { BIN, ROOT } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";

const dir = (process.argv[2] ?? "").replace(/\\/g, "/").replace(/\/$/, "");
const only = process.argv[3];
if (!dir || !existsSync(dir)) { console.error("사용법: sheet.mjs <shots 폴더> [이름 일부]"); process.exit(2); }
const bases = readdirSync(dir).filter((f) => f.endsWith("-1280-light.png")).map((f) => f.replace(/-1280-light\.png$/, "")).filter((b) => !only || b.includes(only));
const RUN = `${ROOT}/runs/_sheets`;
mkdirSync(RUN, { recursive: true });
const web = (...a) => {
  const r = spawnSync(process.execPath, [`${BIN}/web.mjs`, "sheets", ...a], { encoding: "utf8", timeout: 120000, windowsHide: true, env: { ...process.env, BENCH_RUN: RUN } });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || "").slice(0, 300));
  return r.stdout;
};
const url = (p) => pathToFileURL(p).href;
const page = (title, tiles, w) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0;background:#888;font:12px system-ui;width:${w}px}h1{font-size:13px;margin:0;padding:4px 8px;background:#222;color:#fff}
.row{display:flex;gap:6px;padding:6px;align-items:flex-start}.t{background:#fff;overflow:hidden;position:relative}
.t span{position:absolute;left:0;top:0;background:#000;color:#fff;padding:1px 5px;font-size:11px;z-index:2;opacity:.8}.t img{display:block}</style>
<h1>${title}</h1><div class="row">${tiles}</div>`;
const tile = (label, src, width, maxH, offsetY = 0) => `<div class="t" style="width:${width}px;max-height:${maxH}px"><span>${label}</span><img src="${url(src)}" style="width:${width}px;margin-top:-${offsetY}px"></div>`;

web("start", "1600", "900");
let n = 0;
for (const b of bases) {
  const f = (k) => `${dir}/${b}-${k}.png`;
  const a = page(`${b} · A`, tile("1280 dark", f("1280-dark"), 640, 1500) + tile("768 light", f("768-light"), 460, 1500) + tile("768 dark", f("768-dark"), 460, 1500), 1590);
  const bb = page(`${b} · B`, tile("360 light", f("360-light"), 360, 1500) + tile("360 light (이어서)", f("360-light"), 360, 1500, 1500) + tile("360 dark", f("360-dark"), 360, 1500) + tile("360 dark (이어서)", f("360-dark"), 360, 1500, 1500), 1480);
  for (const [k, html, w] of [["sheetA", a, 1590], ["sheetB", bb, 1480]]) {
    const hp = `${RUN}/${b}.${k}.html`;
    writeFileSync(hp, html);
    web("viewport", String(w), "900");
    web("goto", url(hp));
    web("eval", "Promise.all([...document.images].map((i) => i.complete ? 1 : new Promise((r) => { i.onload = r; i.onerror = r; })))");
    web("eval", `(async () => 1)()`);
    // shot 은 <BENCH_RUN>/sheets/shots/ 아래에 찍힌다 — 끝나고 원래 폴더 옆으로 옮긴다
    web("shot", `${b}.${k}`, "--full");
  }
  n++;
}
web("stop");
// 옮기기
import("node:fs").then(({ renameSync, readdirSync: rd }) => {
  const from = `${RUN}/sheets/shots`;
  for (const f of rd(from)) { if (f.includes(".sheet")) renameSync(`${from}/${f}`, `${dir}/${f}`); }
  console.log(`모음 사진 ${n}화면 × 2 → ${dir}`);
});
