#!/usr/bin/env node
// 긴 화면을 접힌 면(fold)별로 잘라 본다 - node bin/folds.mjs <shots 폴더> [이름 일부] [--folds N] [--combo 1280-light]
//   <이름>.fold1.png : 맨 위 1280×900(처음 보이는 면) · fold2 : 그다음 900 …  (원본 그대로의 크기, 줄이지 않는다)
// 전체 사진은 Read 가 줄여서 보여 주므로, 글씨를 읽어야 하는 감사는 이 조각으로 한다. 드라이버의 'folds' 세션으로 그린다.
import { pathToFileURL } from "node:url";
import { BIN, ROOT } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const dir = (argv[0] ?? "").split(String.fromCharCode(92)).join("/").replace(/[/]$/, "");
const only = argv[1] && !argv[1].startsWith("--") ? argv[1] : null;
const N = Number(opt("--folds", "2"));
const combo = opt("--combo", "1280-light");
const W = Number(combo.split("-")[0]);
const H = 900;
if (!dir || !existsSync(dir)) { console.error("사용법: folds.mjs <shots 폴더> [이름 일부] [--folds N] [--combo 1280-light]"); process.exit(2); }
const suffix = "-" + combo + ".png";
const bases = readdirSync(dir).filter((f) => f.endsWith(suffix)).map((f) => f.slice(0, -suffix.length)).filter((b) => !only || only.split(",").some((o) => b.includes(o)));
const RUN = `${ROOT}/runs/_folds`;
mkdirSync(RUN, { recursive: true });
const web = (...a) => {
  const r = spawnSync(process.execPath, [`${BIN}/web.mjs`, "folds", ...a], { encoding: "utf8", timeout: 120000, windowsHide: true, env: { ...process.env, BENCH_RUN: RUN } });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || "").slice(0, 300));
  return r.stdout.trim();
};
const url = (p) => pathToFileURL(p).href;
web("start", String(W), String(H));
web("viewport", String(W), String(H));
let made = 0;
for (const b of bases) {
  const src = dir + "/" + b + suffix;
  for (let k = 0; k < N; k++) {
    const html = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><style>html,body{margin:0;background:#888;overflow:hidden}div{width:" + W + "px;height:" + H + "px;overflow:hidden}img{display:block;width:" + W + "px;margin-top:-" + k * H + "px}</style><div><img src='" + url(src) + "'></div>";
    const hp = RUN + "/" + b + ".fold" + (k + 1) + ".html";
    writeFileSync(hp, html);
    web("goto", url(hp));
    const dim = web("eval", "(async () => { const i = document.images[0]; if (!i.complete) await new Promise((r) => { i.onload = r; i.onerror = r; }); return i.naturalHeight; })()");
    const natural = Number(dim) || 0;
    if (k > 0 && natural <= k * H + 60) break; // 더 볼 것이 없다
    web("shot", b + "." + combo + ".fold" + (k + 1));
    made++;
  }
}
web("stop");
const from = RUN + "/folds/shots";
for (const f of readdirSync(from)) if (f.includes(".fold")) renameSync(from + "/" + f, dir + "/" + f);
console.log("접힌 면 " + made + "장(" + bases.length + "화면) → " + dir);
