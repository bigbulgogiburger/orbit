// 빌드 도장 — ui 소스 해시(source)와 빌드 결과 web/ 해시(output)를 web/.build-stamp 에 JSON 으로 적는다(점 파일이라 서버가 내주지 않는다).
// test/web/ui-bundle.test.ts 가 같은 규칙으로 둘 다 다시 계산해 비교한다 — 소스를 고치고 빌드를 잊거나, 번들을 손으로 바꾸면 실패한다.
// source: ui/ 아래 모든 파일(node_modules·점으로 시작하는 이름 제외) · 경로는 / 로 · 경로 순서대로 · 내용의 CRLF 는 LF 로.
// output: web/ 아래 모든 파일(.build-stamp 만 제외) · 경로는 / 로 · 경로 순서대로 · 텍스트 확장자만 CRLF 를 LF 로, 나머지(woff2…)는 바이트 그대로.
// 파일마다 `${경로}\0${sha256(내용)}\n` 을 이어 붙여 다시 sha256.
//   node scripts/stamp.mjs            도장을 새로 적는다(빌드 끝에)
//   node scripts/stamp.mjs --remember 지금 도장을 node_modules 에 적어 둔다(verify 첫 단계)
//   node scripts/stamp.mjs --compare  다시 빌드한 도장이 적어 둔 것과 같은지 본다(verify 끝 단계, 다르면 종료 코드 1)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("..", import.meta.url));
const WEB = fileURLToPath(new URL("../../web/", import.meta.url));
const STAMP = join(WEB, ".build-stamp");
const BEFORE = join(UI, "node_modules", ".orbit-stamp-before");
const TEXT = /\.(?:html|js|mjs|css|svg|json|txt|map)$/i;

function walk(dir, skip, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (skip(e.name, p)) continue;
    if (e.isDirectory()) walk(p, skip, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function treeHash(root, files, isText) {
  const list = files.map((p) => ({ p, rel: relative(root, p).split(sep).join("/") })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = createHash("sha256");
  for (const f of list) {
    let body = readFileSync(f.p);
    if (isText(f.rel)) body = Buffer.from(body.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
    h.update(`${f.rel}\0${createHash("sha256").update(body).digest("hex")}\n`);
  }
  return h.digest("hex");
}

export function sourceHash() {
  return treeHash(UI, walk(UI, (name) => name === "node_modules" || name.startsWith(".")), () => true);
}

export function outputHash() {
  return treeHash(WEB, walk(WEB, (_, p) => p === STAMP), (rel) => TEXT.test(rel));
}

const stampText = () => `${JSON.stringify({ source: sourceHash(), output: outputHash() })}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mode = process.argv[2];
  if (mode === "--remember") {
    writeFileSync(BEFORE, existsSync(STAMP) ? readFileSync(STAMP, "utf8") : "");
  } else if (mode === "--compare") {
    const before = existsSync(BEFORE) ? readFileSync(BEFORE, "utf8").trim() : "";
    const after = readFileSync(STAMP, "utf8").trim();
    rmSync(BEFORE, { force: true });
    if (before !== after) {
      process.stderr.write(`다시 빌드한 결과가 커밋된 web/ 와 다르다\n  전: ${before || "(없음)"}\n  후: ${after}\n`);
      process.exit(1);
    }
    process.stdout.write(`같다 — ${after}\n`);
  } else {
    const s = stampText();
    writeFileSync(STAMP, s);
    process.stdout.write(`web/.build-stamp ${s}`);
  }
}
