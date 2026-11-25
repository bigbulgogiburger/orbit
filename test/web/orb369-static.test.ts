// ORB-369 P3 - 정적 파일: 이름에 내용 해시가 든 파일은 오래 두고(immutable), 그 밖은 ETag 로 304, html 은 늘 새로(no-store),
// 글자 파일은 gzip 을 받는다고 한 요청에만 눌러 보낸다(풀면 원래 바이트). 경로 확인·보안 머리글은 그대로.
// 파일 이름은 web/ 을 읽어 찾는다(메인이 web/ 을 다시 빌드해도 그대로 돈다). 내용을 바꿔 보는 시험은 임시 폴더를 정적 뿌리로 쓴다
// (startWeb 의 webDir) - 진짜 web/ 에는 쓰지 않는다. 빌드 도장 시험(ui-bundle)이 같은 때 web/ 을 훑기 때문이다.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { gunzipSync } from "node:zlib";
import { WEB_DIR, type WebServer, startWeb } from "../../src/web/server.ts";
import { assertSecHeaders, cleanup, memApp, serve } from "./helpers.ts";

after(cleanup);

/** 임시 정적 뿌리로 띄운 서버 - 내용을 바꿔 보는 시험이 진짜 web/ 을 건드리지 않게 한다. */
const tmpServers: WebServer[] = [];
const tmpDirs: string[] = [];
const TMP_INDEX = "<!doctype html><title>t</title>";
async function serveTmp(): Promise<{ port: number; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "orbit-static-"));
  tmpDirs.push(dir);
  writeFileSync(join(dir, "index.html"), TMP_INDEX);
  const w = await startWeb(memApp(), { port: 0, webDir: dir });
  tmpServers.push(w);
  return { port: w.port, dir };
}
after(async () => {
  for (const w of tmpServers.splice(0)) await w.close();
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Raw = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
function raw(port: number, path: string, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((ok, bad) => {
    const r = http.request({ host: "127.0.0.1", port, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", bad);
    r.end();
  });
}

const assets = readdirSync(join(WEB_DIR, "assets"));
const bigJs = assets.filter((f) => f.endsWith(".js")).sort((a, b) => statSync(join(WEB_DIR, "assets", b)).size - statSync(join(WEB_DIR, "assets", a)).size)[0];
const font = assets.find((f) => f.endsWith(".woff2"));
/** 해시 없는 web/ 바로 아래 파일(icon.svg·theme-init.js 등) */
const plain = readdirSync(WEB_DIR).filter((f) => f !== "index.html" && !f.startsWith(".") && statSync(join(WEB_DIR, f)).isFile());

test("ORB-369 정적: 이름에 해시가 든 assets 파일은 immutable 로 오래 둔다", async () => {
  assert.ok(bigJs !== undefined && font !== undefined, `web/assets 가 비었다: ${assets.join(",")}`);
  const ws = await serve(memApp());
  for (const f of [bigJs, font]) {
    const r = await raw(ws.port, `/assets/${f}`);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers["cache-control"], "public, max-age=31536000, immutable", f);
    assert.deepEqual(assertSecHeaders({ status: r.status, headers: r.headers, text: "", json: undefined }, f), []);
  }
});

test("ORB-369 정적: 해시 없는 파일은 no-cache + ETag, If-None-Match 가 맞으면 본문 없는 304, 다르면 200", async () => {
  assert.ok(plain.length > 0);
  const ws = await serve(memApp());
  for (const f of plain) {
    const first = await raw(ws.port, `/${f}`);
    assert.equal(first.status, 200, f);
    assert.equal(first.headers["cache-control"], "no-cache", f);
    const etag = first.headers.etag;
    assert.ok(typeof etag === "string" && etag.length > 0, `${f} 에 ETag 가 없다`);
    const second = await raw(ws.port, `/${f}`, { "If-None-Match": etag });
    assert.equal(second.status, 304, f);
    assert.equal(second.body.length, 0, `${f} 304 에 본문이 있다`);
    assert.equal(second.headers.etag, etag);
    assert.equal(second.headers["content-security-policy"], first.headers["content-security-policy"], "304 에 보안 머리글이 빠졌다");
    const other = await raw(ws.port, `/${f}`, { "If-None-Match": 'W/"0-0"' });
    assert.equal(other.status, 200, `${f}: 다른 ETag 에 304`);
    assert.deepEqual(other.body, readFileSync(join(WEB_DIR, f)));
  }
});

test("ORB-369 정적: ETag 는 내용으로 정한다 - npm pack 처럼 크기·수정 시각이 같아도 내용이 다르면 ETag 가 다르다", async () => {
  const ws = await serveTmp();
  const names = [`zz-orbit-etag-a-${process.pid}.js`, `zz-orbit-etag-b-${process.pid}.js`];
  const fixed = new Date("1985-10-26T08:15:00Z");
  try {
    names.forEach((n, i) => { writeFileSync(join(ws.dir, n), i === 0 ? "var a=1;\n" : "var b=2;\n"); utimesSync(join(ws.dir, n), fixed, fixed); });
    const [a, b] = [await raw(ws.port, `/${names[0]}`), await raw(ws.port, `/${names[1]}`)];
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.notEqual(a.headers.etag, b.headers.etag, "크기·시각만으로 ETag 를 만들었다");
  } finally {
    for (const n of names) rmSync(join(ws.dir, n), { force: true });
  }
});

test("ORB-369 정적: index.html(그리고 SPA 길·해시처럼 생긴 확장자 없는 길)은 no-store, ETag 없음", async () => {
  const ws = await serve(memApp());
  for (const p of ["/", "/index.html", "/projects/x", "/assets/x-ABCDEFGH"]) {
    const r = await raw(ws.port, p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers["cache-control"], "no-store", p);
    assert.equal(r.headers.etag, undefined, p);
    const again = await raw(ws.port, p, { "If-None-Match": "*" });
    assert.equal(again.status, 200, `${p}: html 이 304 로 갔다`);
  }
});

test("ORB-369 정적: gzip 은 Accept-Encoding 에 있을 때만, 풀면 원래 바이트 - 두 번째도 같은 바이트, 글꼴은 누르지 않는다", async () => {
  const ws = await serve(memApp());
  const path = `/assets/${bigJs}`;
  const file = readFileSync(join(WEB_DIR, "assets", bigJs as string));
  assert.ok(file.length > 1024);
  const none = await raw(ws.port, path);
  assert.equal(none.headers["content-encoding"], undefined, "gzip 을 말하지 않았는데 눌렀다");
  assert.deepEqual(none.body, file);
  assert.equal(none.headers.vary, "Accept-Encoding");
  const z1 = await raw(ws.port, path, { "Accept-Encoding": "gzip, deflate, br" });
  assert.equal(z1.headers["content-encoding"], "gzip");
  assert.equal(z1.headers.vary, "Accept-Encoding");
  assert.equal(Number(z1.headers["content-length"]), z1.body.length);
  assert.ok(z1.body.length < file.length, "눌렀는데 작아지지 않았다");
  assert.deepEqual(gunzipSync(z1.body), file, "풀었더니 원래 바이트가 아니다");
  const z2 = await raw(ws.port, path, { "Accept-Encoding": "gzip" });
  assert.deepEqual(z2.body, z1.body);
  const refused = await raw(ws.port, path, { "Accept-Encoding": "gzip;q=0, br" });
  assert.equal(refused.headers["content-encoding"], undefined, "q=0 으로 거절한 gzip 을 보냈다");
  const f = await raw(ws.port, `/assets/${font}`, { "Accept-Encoding": "gzip" });
  assert.equal(f.headers["content-encoding"], undefined, "이미 눌린 글꼴을 다시 눌렀다");
  assert.deepEqual(f.body, readFileSync(join(WEB_DIR, "assets", font as string)));
});

test("ORB-369 정적: web/ 밖 경로·숨김 파일은 그대로 404(캐시 머리글 없음)", async () => {
  const ws = await serve(memApp());
  for (const p of ["/%2e%2e/package.json", "/..%2fpackage.json", "/.env", "/assets/none-ABCDEFGH.js"]) {
    const r = await raw(ws.port, p, { "Accept-Encoding": "gzip" });
    assert.equal(r.status, 404, p);
    assert.equal(r.headers["cache-control"], undefined, p);
    assert.doesNotMatch(r.body.toString("utf8"), /devDependencies/);
  }
});

test("ORB-369 정적: 해시 없는 파일은 이름·크기·수정 시각이 그대로여도 바뀐 내용을 내준다 - ETag·압축본을 묵혀 두지 않는다", async () => {
  // 돌고 있는 데몬 아래에서 꾸러미만 갈아 끼운 경우(npm pack 은 수정 시각을 모두 같은 값으로 넣는다)
  const ws = await serveTmp();
  const name = `zz-orbit-swap-${process.pid}.js`;
  const fixed = new Date("1985-10-26T08:15:00Z");
  const pad = " ".repeat(2048); // gzip 을 타게 1KB 를 넘긴다
  const put = (text: string): void => { writeFileSync(join(ws.dir, name), text + pad); utimesSync(join(ws.dir, name), fixed, fixed); };
  try {
    put("var a=1;");
    const one = await raw(ws.port, `/${name}`, { "Accept-Encoding": "gzip" });
    assert.equal(one.headers["content-encoding"], "gzip");
    assert.ok(gunzipSync(one.body).toString().startsWith("var a=1;"));
    put("var b=2;");
    assert.equal(statSync(join(ws.dir, name)).size, 8 + pad.length, "시험 전제: 크기가 같다");
    const two = await raw(ws.port, `/${name}`, { "Accept-Encoding": "gzip" });
    assert.ok(gunzipSync(two.body).toString().startsWith("var b=2;"), "옛 압축본을 내줬다");
    assert.notEqual(two.headers.etag, one.headers.etag, "옛 ETag 를 내줬다");
    const cond = await raw(ws.port, `/${name}`, { "If-None-Match": String(one.headers.etag) });
    assert.equal(cond.status, 200, "내용이 바뀌었는데 옛 ETag 에 304");
  } finally {
    rmSync(join(ws.dir, name), { force: true });
  }
});

test("ORB-369 정적: 시험용 정적 뿌리(webDir)는 그 폴더만 내주고 같은 경로 확인을 거친다 - 진짜 web/ 의 파일은 없다", async () => {
  const ws = await serveTmp();
  writeFileSync(join(ws.dir, "only-here.js"), "var here=1;");
  writeFileSync(join(ws.dir, ".hidden.js"), "var no=1;");
  const here = await raw(ws.port, "/only-here.js");
  assert.equal(here.status, 200);
  assert.equal(here.headers["cache-control"], "no-cache");
  assert.equal((await raw(ws.port, `/assets/${bigJs}`)).status, 404, "임시 뿌리가 진짜 web/ 의 파일을 내줬다");
  assert.equal((await raw(ws.port, "/.hidden.js")).status, 404, "숨김 파일을 내줬다");
  assert.equal((await raw(ws.port, "/%2e%2e/package.json")).status, 404, "뿌리 밖 파일을 내줬다");
  const spa = await raw(ws.port, "/projects/x");
  assert.equal(spa.status, 200);
  assert.equal(spa.body.toString(), TMP_INDEX, "SPA 길이 임시 뿌리의 index.html 이 아니다");
  assert.equal(spa.headers["cache-control"], "no-store");
});
