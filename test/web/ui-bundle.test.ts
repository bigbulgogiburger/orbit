// 웹 화면 번들 시험 - ui/(React·shadcn 소스)를 빌드한 web/ 가 CSP 와 같은 출처 규칙을 지키는지, 소스·번들이 서로 맞는지,
// 결정 카드 답·적용이 사람이 본 카드로만 가는지. ui 의존성(React) 없이 파일과 ui/src/lib 의 순수 함수만 읽는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Loader, transformSync } from "esbuild";
import {
  approvalAnswerBody,
  approvalApplyTargetOf,
  approvalApplyText,
  cardStatusOf,
  cardStatusText,
  changedSince,
  gitAnswerBody,
  gitApplyBody,
  gitApplyTargetOf,
  gitApplyText,
  isEffective,
  needIssue,
  optionsVisible,
  otherBadgeKey,
  rangeUrl,
  repoRangeOf,
  seenOf,
  versionBadgeKey,
  versionLine,
  type ApprovalLike,
  type VersionLike,
} from "../../ui/src/lib/decision.ts";
import { agentIdOfHref, inAppHref, parseHash, safeDecode } from "../../ui/src/lib/route.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const UI = join(ROOT, "ui");
const WEB = join(ROOT, "web");

function walk(dir: string, skip: (name: string, path: string) => boolean, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (skip(e.name, p)) continue;
    if (e.isDirectory()) walk(p, skip, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
const noHidden = (name: string) => name === "node_modules" || name.startsWith(".");
const relOf = (base: string, p: string) => relative(base, p).split(sep).join("/");
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** 브라우저에서 도는 ui 소스 - src 의 코드와 public 의 스크립트, 그리고 index.html. */
function runtimeSources(): { rel: string; text: string }[] {
  const files = [...walk(join(UI, "src"), noHidden), ...walk(join(UI, "public"), noHidden), join(UI, "index.html")].filter((p) => /\.(?:tsx?|jsx?|mjs|html)$/.test(p));
  return files.map((p) => ({ rel: relOf(UI, p), text: read(p) }));
}

// ── 1. index.html: 인라인 없음 · 같은 출처 · 실제 파일 ──

/** 인라인 <script>(src 없거나 본문 있음)·<style>·style= 속성·on*= 처리기를 찾는다. */
function inlineProblems(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1] ?? "";
    if (!/\bsrc\s*=/i.test(attrs)) out.push(`src 없는 <script>: ${m[0].slice(0, 60)}`);
    if ((m[2] ?? "").trim() !== "") out.push(`본문 있는 <script>: ${m[0].slice(0, 60)}`);
  }
  if (/<style\b/i.test(html)) out.push("<style> 태그");
  if (/\sstyle\s*=/i.test(html)) out.push("style= 속성");
  if (/\son[a-z]+\s*=/i.test(html)) out.push("on*= 처리기");
  return out;
}

/** src=·href= 로 부르는 자원 경로들. */
function referencedPaths(html: string): string[] {
  return [...html.matchAll(/\s(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] as string);
}

/** 같은 출처 경로인지 - / 로 시작하고 // 는 아니며 스킴이 없다. 맞으면 web/ 안의 상대 경로를 돌려준다. */
function sameOriginPath(ref: string): string | null {
  if (!ref.startsWith("/") || ref.startsWith("//") || ref.includes("\\")) return null;
  const path = ref.split(/[?#]/)[0] as string;
  if (path.split("/").some((s) => s === "..")) return null;
  return path.slice(1);
}

test("index.html: 인라인 <script>·<style>·style=·on*= 가 없다(CSP script-src·style-src 'self')", () => {
  assert.deepEqual(inlineProblems(read(join(WEB, "index.html"))), []);
});

test("index.html: 부르는 자원은 모두 같은 출처 경로(/로 시작, // 아님)이고 web/ 에 실제로 있다", () => {
  const refs = referencedPaths(read(join(WEB, "index.html")));
  assert.ok(refs.some((r) => /^\/assets\/.+\.js$/.test(r)), "번들 js 를 부른다");
  assert.ok(refs.some((r) => /^\/assets\/.+\.css$/.test(r)), "번들 css 를 부른다");
  for (const r of refs) {
    const rel = sameOriginPath(r);
    assert.ok(rel !== null, `같은 출처 경로가 아님: ${r}`);
    const file = join(WEB, rel);
    assert.ok(existsSync(file) && statSync(file).isFile(), `web/ 에 없음: ${r}`);
  }
});

test("web/assets 의 css 가 부르는 글꼴·그림도 같은 출처 경로이고 web/ 에 있다(이스케이프를 푼 사본까지)", () => {
  const css = walk(join(WEB, "assets"), () => false).filter((p) => p.endsWith(".css"));
  assert.ok(css.length > 0);
  let n = 0;
  for (const p of css) {
    for (const m of bothCss(read(p)).flatMap((t) => [...t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)])) {
      const ref = m[1] as string;
      if (ref.startsWith("data:") || ref.startsWith("#")) continue;
      const rel = sameOriginPath(ref);
      assert.ok(rel !== null, `${relOf(WEB, p)}: 같은 출처 경로가 아님: ${ref}`);
      assert.ok(existsSync(join(WEB, rel)), `${relOf(WEB, p)}: web/ 에 없음: ${ref}`);
      n++;
    }
  }
  assert.ok(n > 0, "번들 글꼴을 부른다");
});

test("reject: 인라인 스크립트·스타일·style=·on*= 를 넣은 index.html 사본", () => {
  const html = read(join(WEB, "index.html"));
  const broken = [
    html.replace("</head>", "<script>alert(1)</script></head>"),
    html.replace("</head>", "<style>body{color:red}</style></head>"),
    html.replace('<div id="root">', '<div id="root" style="color:red">'),
    html.replace('<div id="root">', '<div id="root" onclick="x()">'),
  ];
  for (const b of broken) assert.notDeepEqual(inlineProblems(b), [], b.slice(0, 80));
});

test("reject: 다른 출처·프로토콜 상대·경로 탈출 참조", () => {
  for (const r of ["https://cdn.example.com/a.js", "//cdn.example.com/a.js", "assets/a.js", "/../secret", "/a\\b.js"]) {
    assert.equal(sameOriginPath(r), null, r);
  }
  assert.equal(sameOriginPath("/assets/index-abc.js?v=1"), "assets/index-abc.js");
});

// ── 2. 빌드된 CSS 에 @import·외부 주소 없음(Vite 가 모두 합치므로 정상 빌드엔 @import 가 없다 - 있으면 바깥에서 받아 온다).
//      CSS 파서는 이스케이프(@\69mport = @import)를 풀어 읽으므로 원문과 이스케이프를 푼 사본을 둘 다 본다.

/** CSS 이스케이프를 푼다: \ + 16진 1~6자리 + 선택 공백 하나, \ + 줄바꿈(지움), \ + 그 밖의 한 글자. */
function unescapeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S]))/g, (_m, hex: string | undefined, nl: string | undefined, ch: string | undefined) => {
    if (hex !== undefined) {
      const cp = parseInt(hex, 16);
      return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(0xfffd) : String.fromCodePoint(cp);
    }
    return nl !== undefined ? "" : (ch as string);
  });
}
const bothCss = (css: string): string[] => {
  const u = unescapeCss(css);
  return u === css ? [css] : [css, u];
};

/** 스킴(https:·ftp: …)이나 // 로 시작하면 바깥 주소 - data: 만 예외. */
const isExternal = (ref: string) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref) && !/^data:/i.test(ref);

function cssProblems(css: string): string[] {
  const out: string[] = [];
  for (const t of bothCss(css)) {
    for (const m of t.matchAll(/@import\b[^;]*/gi)) out.push(m[0]);
    for (const m of t.matchAll(/\b(?:url|src)\(\s*["']?\s*([^"')\s]*)/gi)) if (isExternal(m[1] as string)) out.push(m[0]);
    for (const m of t.matchAll(/image-set\(([^)]*)\)/gi)) for (const q of (m[1] as string).matchAll(/["']\s*([^"']*)["']/g)) if (isExternal(q[1] as string)) out.push(m[0]);
  }
  return out;
}

test("web/ 의 css 에 @import·외부 url()·src()·image-set() 이 없다(이스케이프를 푼 사본까지)", () => {
  const css = walk(WEB, () => false).filter((p) => p.endsWith(".css"));
  assert.ok(css.length > 0);
  assert.deepEqual(css.flatMap((p) => cssProblems(read(p)).map((i) => `${relOf(WEB, p)}: ${i}`)), []);
});

test("reject: @import·외부 주소를 덧붙인 css 사본 - 문자열·url()·대문자·따옴표 붙임·CSS 이스케이프", () => {
  const css = read(walk(join(WEB, "assets"), () => false).find((p) => p.endsWith(".css")) as string);
  for (const bad of [
    '@import "https://example.com/remote.css";',
    "@import url(https://example.com/a.css);",
    "@IMPORT url(/assets/x.css);",
    "@import'x.css';",
    '@\\69mport "/x.css";',
    "@\\49 MPORT url(/a.css);",
    "@\\000069mport '/a.css';",
    "@im\\port '/a.css';",
    "a{background:u\\72l(https://example.com/a.png)}",
    "a{background:url( 'HTTPS://example.com/a.png' )}",
    "a{background:url(//example.com/a.png)}",
    'a{background:image-set("https://example.com/a.png" 1x)}',
    "a{background:image-set('//example.com/a.png' 1x, '/assets/b.png' 2x)}",
    'a{background:src("https://example.com/a.png")}',
  ]) {
    assert.notDeepEqual(cssProblems(`${css}\n${bad}\n`), [], bad);
  }
  // 이스케이프를 제대로 푼다 - 그리고 안전한 것은 걸리지 않는다
  assert.equal(unescapeCss("@\\69mport"), "@import");
  assert.equal(unescapeCss("@\\49 MPORT"), "@IMPORT");
  assert.equal(unescapeCss("u\\72l("), "url(");
  assert.equal(unescapeCss('"\\201C"'), `"${String.fromCodePoint(0x201c)}"`);
  for (const ok of ['a{content:"\\201C"}', "a{background:url(/assets/a.png)}", "a{mask:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>\")}", "a{background:image-set('/assets/a.png' 1x)}"]) {
    assert.deepEqual(cssProblems(ok), [], ok);
  }
});

// ── 3. ui 소스에 HTML 을 문자열로 꽂거나 문자열을 코드로 돌리는 길이 없다 - 원문과 "주석을 지운 사본" 둘 다, 대소문자 무시 ──
//      (원문만 보면 document/**/.write 를 놓치고, 지운 사본만 보면 문자열 속 /* … */ 가 코드를 지운다 - 둘의 합으로 본다.)
//      런타임에서는 CSP Trusted Types 가 문자열 HTML 대입을, unsafe-eval 없음이 eval·Function 을 한 번 더 막는다.

const FORBIDDEN: [string, RegExp][] = [
  ["innerHTML", /innerhtml/i], // dangerouslySetInnerHTML 도 여기에 걸린다
  ["outerHTML", /outerhtml/i],
  ["insertAdjacentHTML", /insertadjacenthtml/i],
  ["document.write", /document\s*\.\s*write/i],
  ['["위험한 이름"]', /\[\s*["'`]\s*(?:function|constructor|eval|innerhtml|outerhtml|insertadjacenthtml|write|writeln|cookie|srcdoc|__proto__|localstorage|sessionstorage|indexeddb)\s*["'`]\s*\]/i],
  ["eval", /\beval\b/i],
  // JS 는 대소문자를 가린다 - 소문자 function( 은 함수 식이라 이것만 대문자로 본다.
  ["Function(", /\bFunction\s*\(/],
  [".constructor(", /\.\s*constructor\s*\(/i],
  ["srcdoc", /srcdoc/i],
  ['setAttribute("on…")', /setAttribute\s*\(\s*["'`]on/i],
  ['setAttributeNS(…, "on…")', /setAttributeNS\s*\(\s*[^,]+,\s*["'`]on/i],
  ["setTimeout(문자열)", /\bset(?:Timeout|Interval)\s*\(\s*["'`]/i],
  ["javascript:", /javascript\s*:/i],
  ["<style>", /<style[\s>]/i],
  ['createElement("style")', /createElement\s*\(\s*["'`]style/i],
  ["\\u 이스케이프", /\\u[0-9a-f{]/i],
  ["\\x 이스케이프", /\\x[0-9a-f]{2}/i],
  ['계산된 이름 ["…" + …]', /\[\s*["'`][^\]\n]*["'`]\s*\+/],
  ['계산된 이름 [… + "…"]', /\[[^\]\n]*\+\s*["'`][^\]\n]*\]/],
  ["계산된 이름 [`…${}`]", /\[\s*`[^`\n]*\$\{/],
  // 조각을 이어 붙여 이름을 만드는 모양
  ['["…", …].join(', /\[\s*["'`][^\]]*\]\s*\.\s*join\s*\(/],
  ['.join("")', /\.\s*join\s*\(\s*(["'`])\1\s*\)/],
  ["문자열 .concat(", /["'`]\s*\.\s*concat\s*\(|\.\s*concat\s*\(\s*["'`]/],
  ["String.fromCharCode", /fromCharCode|fromCodePoint/i],
  ["atob(", /\batob\s*\(/i],
];

// 주석(블록·줄)을 정규식으로 지운 사본 - 빠르지만 문자열 속 // 가 그 뒤 코드까지 지울 수 있다(아래 Codex r10 반례).
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

// 진짜 JS 해석기(esbuild - tsx 가 쓰는 것)로 주석만 지운 사본 - 문자열·템플릿·정규식 리터럴·줄 끝 글자(CR·U+2028·U+2029)를 규격대로 다룬다.
// 해석하지 못한 소스는 그 자체를 문제로 본다(fail-closed). HTML 처럼 JS 가 아닌 파일은 이 사본이 없다.
const LOADERS: Readonly<Record<string, Loader>> = { ".tsx": "tsx", ".ts": "ts", ".jsx": "jsx", ".js": "js", ".mjs": "js" };
const loaderOf = (rel: string): Loader | null => LOADERS[extname(rel)] ?? null;

/** 검사할 사본들: 원문 + 정규식으로 주석 지운 사본 + 해석기로 주석 지운 사본(JS 일 때) - 셋 중 하나라도 걸리면 금지다. */
function textsOf(src: string, loader: Loader | null): { texts: string[]; parseError: boolean } {
  const texts = [src, stripComments(src)];
  if (loader === null) return { texts, parseError: false };
  try {
    texts.push(transformSync(src, { loader, legalComments: "none", jsx: "preserve", charset: "utf8" }).code);
    return { texts, parseError: false };
  } catch {
    return { texts, parseError: true };
  }
}

function forbiddenIn(src: string, loader: Loader | null = "tsx"): string[] {
  const { texts, parseError } = textsOf(src, loader);
  if (parseError) return ["JS 해석 실패", ...FORBIDDEN.filter(([, re]) => texts.some((t) => re.test(t))).map(([name]) => name)];
  return FORBIDDEN.filter(([, re]) => texts.some((t) => re.test(t))).map(([name]) => name);
}

test("ui 소스(src·public·index.html)에 금지 API·이스케이프·계산된 속성 이름이 없다", () => {
  const files = runtimeSources();
  assert.ok(files.length > 20, "ui 소스를 읽었다");
  const hits = files.flatMap((f) => forbiddenIn(f.text, loaderOf(f.rel)).map((n) => `${f.rel}: ${n}`));
  assert.deepEqual(hits, []);
});

test("reject: 금지 API·우회 표기를 하나씩 넣은 ui 소스 사본", () => {
  const base = read(join(UI, "src", "main.tsx"));
  const inject: [string, string][] = [
    ["innerHTML", "<div dangerouslySetInnerHTML={{ __html: s }} />"],
    ["innerHTML", "el.innerHTML = s;"],
    ["innerHTML", "el.InnerHtml = s;"],
    ["innerHTML", 'const a = "/*"; el.innerHTML = s; const b = "*/";'],
    ["innerHTML", "// el.innerHTML 은 쓰지 않는다"],
    ["outerHTML", "el.outerHTML = s;"],
    ["insertAdjacentHTML", 'el.insertAdjacentHTML("beforeend", s);'],
    ["document.write", "document.write(s);"],
    ['["위험한 이름"]', 'document["write"](s);'],
    ['["위험한 이름"]', 'globalThis["Function"](s)();'],
    ['["위험한 이름"]', "(() => 0)[ 'constructor' ](s)();"],
    ['["위험한 이름"]', "window[`eval`](s);"],
    ['["위험한 이름"]', 'el["innerHTML"] = s;'],
    ['["위험한 이름"]', 'document["cookie"] = "persisted=value";'],
    ['["위험한 이름"]', 'o["__proto__"] = p;'],
    ['["위험한 이름"]', 'frame["srcdoc"] = s;'],
    ['["위험한 이름"]', 'window["localStorage"].setItem("orbit-theme", "x");'],
    ["document.write", "document/*comment*/.write(s);"],
    ["document.write", "document // 줄 주석\n  .write(s);"],
    // 문자열·템플릿·정규식 속 // 가 정규식 주석 지우기를 속여 뒤 코드까지 지우는 모양(Codex r10)
    ["document.write", 'const label = "//"; document/**/.write(payload);'],
    ["document.write", "const label = '//'; document/**/.write(payload);"],
    ["document.write", "const u = `http://${host}`; document/**/.write(payload);"],
    ["document.write", "const u = `a${`//${b}`}c`; document/**/.write(payload);"],
    ["document.write", "const r = /\\/\\//; document/**/.write(payload);"],
    ["document.write", 'const a = "/*"; document/**/.write(payload); // */'],
    [".constructor(", 'const u = "http://x"; (() => 0)./**/constructor("return 1")();'],
    // 정규식 리터럴·JS 줄 끝 글자(CR·U+2028·U+2029)로 주석 지우기를 속이는 모양(Codex r11)
    ["document.write", 'if (false) /[//]/.test(""); document/**/.write("payload");'],
    ["document.write", `// 주석${String.fromCharCode(0x2028)}document/**/.write("payload");`],
    ["document.write", `// 주석${String.fromCharCode(0x2029)}document/**/.write("payload");`],
    ["document.write", '// 주석\rdocument/**/.write("payload");'],
    ['["…", …].join(', 'const k = ["inner", "HTML"].join(""); el[k] = s;'],
    ['["…", …].join(', "const k = [\n  'inner',\n  'HTML',\n].join('');"],
    ['.join("")', "const k = parts.join(''); el[k] = s;"],
    ["문자열 .concat(", 'const k = "inner".concat("HTML");'],
    ["문자열 .concat(", 'const k = a.concat("HTML");'],
    ["String.fromCharCode", "const k = String.fromCharCode(105, 110);"],
    ["String.fromCharCode", "const k = String.fromCodePoint(105);"],
    ["atob(", 'const k = atob("aW5uZXJIVE1M");'],
    ["eval", "eval(s);"],
    ["eval", "globalThis.eval(s);"],
    ["eval", "window.EVAL(s);"],
    ["Function(", 'new Function("return 1")();'],
    ["Function(", 'Function("return 1")();'],
    [".constructor(", '(() => 0).constructor("return 1")();'],
    ["srcdoc", "<iframe srcDoc={s} />"],
    ['setAttribute("on…")', 'el.setAttribute("onclick", s);'],
    ['setAttribute("on…")', "el.setAttribute('ONLOAD', s);"],
    ['setAttributeNS(…, "on…")', 'el.setAttributeNS(null, "onerror", s);'],
    ["setTimeout(문자열)", 'setTimeout("x()", 1);'],
    ["javascript:", '<a href="javascript:alert(1)">x</a>'],
    ["<style>", "<style>{css}</style>"],
    ['createElement("style")', 'document.createElement("STYLE");'],
    ["\\u 이스케이프", 'el["inner\\u0048TML"] = s;'],
    ["\\u 이스케이프", 'const t = "\\u{48}";'],
    ["\\x 이스케이프", 'const t = "\\x3cscript>";'],
    ['계산된 이름 ["…" + …]', 'el["inner" + "HTML"] = s;'],
    ['계산된 이름 ["…" + …]', "el['inn' + k] = s;"],
    ['계산된 이름 [… + "…"]', 'el[k + "HTML"] = s;'],
    ["계산된 이름 [`…${}`]", "el[`inner${k}`] = s;"],
  ];
  for (const [name, line] of inject) {
    // 반례는 올바른 JS 여야 한다 - 해석 실패로 걸린 것이 아니라 그 규칙으로 걸려야 한다.
    assert.equal(textsOf(`${base}\n${line}\n`, "tsx").parseError, false, `반례가 JS 가 아니다: ${line}`);
    assert.ok(forbiddenIn(`${base}\n${line}\n`).includes(name), `${name} ← ${line}`);
  }
  // 해석하지 못하는 소스는 통과가 아니다(fail-closed)
  assert.ok(forbiddenIn(`${base}\nconst = ;\n`).includes("JS 해석 실패"));
  // 같은 모양이지만 안전한 것은 걸리지 않는다(검사가 너무 넓어 진짜 코드를 막지 않게)
  for (const ok of [
    "el.textContent = s;",
    'el.setAttribute("data-on", "one");',
    "const f = function (x) { return x; };",
    'cn(["a", b]);',
    "const t = '한글 그대로';",
    "arr[i + 1] = 0;",
    'const t = a.holds.join(", ");',
    'const row = ["멈춤 사유", a.holds.join(", ")];',
    'const u = "http://www.w3.org/2000/svg";',
  ]) {
    assert.deepEqual(forbiddenIn(`${base}\n${ok}\n`), [], ok);
  }
});

// ── 4. 브라우저 저장소는 화면 취향 키 셋만(세션·데이터 금지) ──

const STORAGE_KEYS = new Set(["orbit-theme", "orbit-work-view", "orbit-sidebar"]);

function storageProblems(raw: string, loader: Loader | null = "tsx"): string[] {
  const out = new Set<string>();
  const { texts, parseError } = textsOf(raw, loader);
  if (parseError) out.add("JS 해석 실패");
  for (const src of texts) {
    for (const m of src.matchAll(/localStorage/gi)) {
      const rest = src.slice(m.index);
      const call = /^localStorage\s*\.\s*(?:getItem|setItem|removeItem)\s*\(\s*(["'`])([^"'`]*)\1\s*[,)]/.exec(rest);
      if (call === null) out.add(`localStorage 를 getItem·setItem·removeItem("키") 밖의 방식으로 씀: ${rest.slice(0, 50)}`);
      else if (!STORAGE_KEYS.has(call[2] as string)) out.add(`허용하지 않은 키: ${call[2]}`);
    }
    for (const [name, re] of [
      ["sessionStorage", /sessionStorage/i],
      ["indexedDB", /indexedDB/i],
      ["document.cookie", /document\s*(?:\.\s*cookie|\[\s*["'`]\s*cookie)/i],
      ["CacheStorage", /\bcaches\s*\./],
    ] as const) {
      if (re.test(src)) out.add(name);
    }
  }
  return [...out];
}

test("ui 소스의 localStorage 키는 orbit-theme·orbit-work-view·orbit-sidebar 뿐이고 다른 저장소는 쓰지 않는다", () => {
  const files = runtimeSources();
  assert.deepEqual(files.flatMap((f) => storageProblems(f.text, loaderOf(f.rel)).map((p) => `${f.rel}: ${p}`)), []);
  const used = new Set(files.flatMap((f) => [...f.text.matchAll(/localStorage\s*\.\s*\w+\(\s*["'`]([^"'`]*)/g)].map((m) => m[1])));
  assert.deepEqual([...used].sort(), [...STORAGE_KEYS].sort(), "세 키를 실제로 쓴다");
});

test("reject: 허용 밖 키·변수 키·다른 저장소를 쓰는 사본", () => {
  for (const s of [
    'localStorage.setItem("orbit-session", t);',
    "localStorage.setItem(KEY, v);",
    "localStorage.setItem(`orbit-${k}`, v);",
    'localStorage["orbit-theme"] = v;',
    "localStorage.clear();",
    'window.localStorage.getItem("csrf");',
    'sessionStorage.setItem("orbit-theme", v);',
    'document.cookie = "a=b";',
    'document["cookie"] = "persisted=value";',
    "document /* x */ .cookie = 'a=b';",
    'indexedDB.open("orbit");',
    'caches.open("orbit");',
    'if (false) /[//]/.test(""); document/**/.cookie = "persisted=value";',
  ]) {
    assert.equal(textsOf(s, "tsx").parseError, false, `반례가 JS 가 아니다: ${s}`);
    assert.notDeepEqual(storageProblems(s), [], s);
  }
  assert.deepEqual(storageProblems('localStorage.getItem("orbit-theme"); localStorage.setItem("orbit-sidebar", String(x));'), []);
});

// ── 5. 빌드 도장 - {source: ui 소스 해시, output: web/ 해시}. ui/scripts/stamp.mjs 와 같은 규칙을 여기서 따로 계산한다 ──

type Entry = { rel: string; bytes: Buffer };
const TEXT = /\.(?:html|js|mjs|css|svg|json|txt|map)$/i;

function treeHash(entries: Entry[], isText: (rel: string) => boolean): string {
  const h = createHash("sha256");
  for (const e of [...entries].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    const body = isText(e.rel) ? Buffer.from(e.bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1") : e.bytes;
    h.update(`${e.rel}\0${createHash("sha256").update(body).digest("hex")}\n`);
  }
  return h.digest("hex");
}
const entriesOf = (root: string, skip: (name: string, path: string) => boolean): Entry[] => walk(root, skip).map((p) => ({ rel: relOf(root, p), bytes: readFileSync(p) }));
// public/ 밖의 .md 문서(ui/CLAUDE.md 등)는 번들 입력이 아니라 source 에서 뺀다(#443) - stamp.mjs 의 isDoc 과 같은 규칙
const noHiddenOrDoc = (root: string) => (name: string, p: string) => noHidden(name) || (/\.md$/i.test(name) && relOf(root, p).split("/")[0] !== "public" && statSync(p).isFile());
const sourceEntries = () => [
  ...entriesOf(UI, noHiddenOrDoc(UI)),
  ...["src/core/orb-look.ts", "src/brains/address.ts", "src/brains/pricing.ts", "src/deploy/parameter-secrets.ts"].map(rel => ({ rel: "../" + rel, bytes: readFileSync(join(ROOT, rel)) })),
];
const outputEntries = () => entriesOf(WEB, (_, p) => p === join(WEB, ".build-stamp"));
const sourceHash = (e: Entry[]) => treeHash(e, () => true);
const outputHash = (e: Entry[]) => treeHash(e, (rel) => TEXT.test(rel));

function readStamp(text: string): { source: string; output: string } {
  const j = JSON.parse(text) as { source?: unknown; output?: unknown };
  assert.ok(typeof j.source === "string" && /^[0-9a-f]{64}$/.test(j.source), "source 해시");
  assert.ok(typeof j.output === "string" && /^[0-9a-f]{64}$/.test(j.output), "output 해시");
  return { source: j.source, output: j.output };
}

test("web/.build-stamp 의 source·output 이 지금 ui 소스·web/ 번들의 해시와 같다 - 다르면 'npm run build:ui' 를 다시", () => {
  const stamp = readStamp(readFileSync(join(WEB, ".build-stamp"), "utf8"));
  assert.equal(stamp.source, sourceHash(sourceEntries()), "ui 소스가 바뀌었는데 web/ 를 다시 빌드하지 않았다");
  const out = outputEntries();
  assert.ok(out.some((e) => /^assets\/index-.+\.js$/.test(e.rel)) && out.some((e) => e.rel === "index.html"), "번들 js·index.html 을 묶는다");
  assert.equal(stamp.output, outputHash(out), "web/ 번들이 빌드 결과와 다르다");
});

test("reject: 번들 js·index.html·글꼴을 바꾼 web/ 사본, 소스를 바꾼 ui/ 사본, 옛 형식 도장", () => {
  const stamp = readStamp(readFileSync(join(WEB, ".build-stamp"), "utf8"));
  const out = outputEntries();
  const swap = (pred: (e: Entry) => boolean, bytes: Buffer) => out.map((e) => (pred(e) ? { ...e, bytes } : e));
  assert.notEqual(outputHash(swap((e) => /^assets\/index-.+\.js$/.test(e.rel), Buffer.from('throw new Error("broken bundle")'))), stamp.output);
  assert.notEqual(outputHash(swap((e) => e.rel === "index.html", Buffer.from("<!doctype html>"))), stamp.output);
  assert.notEqual(outputHash(swap((e) => e.rel.endsWith(".woff2"), Buffer.from("x"))), stamp.output);
  assert.notEqual(outputHash([...out, { rel: "assets/extra.js", bytes: Buffer.from("1") }]), stamp.output);
  // CRLF 로 바뀐 텍스트는 같은 것으로 본다(git autocrlf) - 글꼴 같은 바이트 파일은 그대로 비교
  assert.equal(outputHash(out.map((e) => (TEXT.test(e.rel) ? { ...e, bytes: Buffer.from(e.bytes.toString("latin1").replace(/\n/g, "\r\n"), "latin1") } : e))), stamp.output);
  const src = sourceEntries();
  assert.notEqual(sourceHash(src.map((e) => (e.rel === "src/main.tsx" ? { ...e, bytes: Buffer.concat([e.bytes, Buffer.from("\n// x\n")]) } : e))), stamp.source);
  assert.notEqual(sourceHash(src.map((e) => (e.rel === "../src/core/orb-look.ts" ? { ...e, bytes: Buffer.concat([e.bytes, Buffer.from("\n// changed validator\n")]) } : e))), stamp.source, "공용 오브 검증기도 빌드 입력으로 묶는다");
  assert.notEqual(sourceHash(src.map((e) => (e.rel === "../src/deploy/parameter-secrets.ts" ? { ...e, bytes: Buffer.concat([e.bytes, Buffer.from("\n// changed\n")]) } : e))), stamp.source, "화면이 값으로 다시 내보내는 배포 비밀 판정도 빌드 입력이다(#443)");
  // #443: public/ 밖의 문서(.md)는 source 밖 - 거르는 규칙 자체는 아래 "#443 stamp.mjs" 시험이 임시 ui/ 로 본다
  assert.ok(src.every((e) => !/\.md$/i.test(e.rel) || e.rel.startsWith("public/")), "ui/ 의 .md 문서는 source 에 넣지 않는다");
  assert.match(read(join(UI, "src", "index.css")), /^@source not "\.\.\/\*\*\/\*\.md";$/m, "Tailwind 가 .md 문서에서 클래스를 줍지 않아야 도장에서 뺄 수 있다");
  assert.throws(() => readStamp(`${stamp.source}\n`));
  assert.throws(() => readStamp(JSON.stringify({ source: stamp.source })));
});

test("ORB212 R1: 표준 입력에서 빌드 도장을 import하면 실행하지 않는다", () => {
  const top = mkdtempSync(join(tmpdir(), "orbit-stamp-stdin-"));
  try {
    const dir = join(top, "ui", "scripts");
    mkdirSync(dir, { recursive: true });
    const script = join(dir, "stamp.mjs");
    writeFileSync(script, readFileSync(join(UI, "scripts", "stamp.mjs")));
    const r = spawnSync(process.execPath, ["--input-type=module", "-"], { cwd: top, input: `await import(${JSON.stringify(pathToFileURL(script).href)})`, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(existsSync(join(top, "web", ".build-stamp")), false);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("FX18-3 changing the shared model address validator changes the UI source stamp", () => {
  const top = mkdtempSync(join(tmpdir(), "orbit-stamp-address-"));
  try {
    const script = join(top, "ui", "scripts", "stamp.mjs");
    const address = join(top, "src", "brains", "address.ts");
    mkdirSync(join(top, "ui", "scripts"), { recursive: true });
    mkdirSync(join(top, "src", "brains"), { recursive: true });
    writeFileSync(script, readFileSync(join(UI, "scripts", "stamp.mjs")));
    const getHash = () => {
      const input = `console.log((await import(${JSON.stringify(pathToFileURL(script).href)})).sourceHash());`;
      const result = spawnSync(process.execPath, ["--input-type=module", "-"], { cwd: top, input, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^[0-9a-f]{64}\r?\n$/);
      return result.stdout;
    };
    writeFileSync(address, "export {}\n");
    const before = getHash();
    writeFileSync(address, "export const changed = true;\n");
    assert.notEqual(getHash(), before);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("#443 stamp.mjs: ui/ 안의 .md 문서를 고쳐도 source 도장은 그대로, 코드 파일을 고치면 바뀐다", () => {
  const top = mkdtempSync(join(tmpdir(), "orbit-stamp-md-"));
  try {
    const script = join(top, "ui", "scripts", "stamp.mjs");
    mkdirSync(join(top, "ui", "scripts"), { recursive: true });
    mkdirSync(join(top, "ui", "src"), { recursive: true });
    writeFileSync(script, readFileSync(join(UI, "scripts", "stamp.mjs")));
    const getHash = () => {
      const input = `console.log((await import(${JSON.stringify(pathToFileURL(script).href)})).sourceHash());`;
      const result = spawnSync(process.execPath, ["--input-type=module", "-"], { cwd: top, input, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^[0-9a-f]{64}\r?\n$/);
      return result.stdout;
    };
    const put = (rel: string, text: string) => { mkdirSync(join(top, "ui", rel, ".."), { recursive: true }); writeFileSync(join(top, "ui", rel), text); };
    put("src/main.tsx", "export {};\n");
    put("CLAUDE.md", "# a\n");
    const before = getHash();
    put("CLAUDE.md", "# b\n");
    put("src/notes.md", "x\n");
    put("README.MD", "x\n");
    assert.equal(getHash(), before, "public/ 밖의 .md 문서(대소문자 무관)는 번들 입력이 아니다");
    for (const rel of ["src/notes.mdx", "src/x.md/a.ts", "public/a.md"]) {
      const at = getHash();
      put(rel, "x\n");
      assert.notEqual(getHash(), at, `${rel} 은 여전히 도장을 바꾼다(.mdx · .md 이름 폴더 안 · web/ 로 복사되는 public/)`);
    }
    put("src/main.tsx", "export const x = 1;\n");
    assert.notEqual(getHash(), before, "코드 파일은 여전히 도장을 바꾼다");
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("reject: ui/ 에 git 이 추적하지 않는 파일(무시된 잡파일 포함)이 있으면 stamp.mjs 가 도장을 쓰지 않고 그 이름을 알린다 - 없으면 이 시험과 같은 규칙의 도장을 쓴다(#59)", () => {
  // 임시 저장소에 ui/scripts/stamp.mjs 만 복사한다 - 스크립트는 자기 위치에서 ui/·web/ 를 찾는다.
  const top = mkdtempSync(join(tmpdir(), "orbit-stamp-"));
  try {
    const put = (rel: string, text: string) => {
      mkdirSync(join(top, rel, ".."), { recursive: true });
      writeFileSync(join(top, rel), text);
    };
    put("ui/scripts/stamp.mjs", readFileSync(join(UI, "scripts", "stamp.mjs"), "utf8"));
    put("ui/src/main.tsx", "export {};\n");
    put("ui/CLAUDE.md", "# 문서\n");
    put("ui/public/a.md", "# web/ 로 복사되는 문서\n");
    put("web/index.html", "<!doctype html>\n");
    put(".gitignore", "bash.exe.stackdump\n");
    const g = (...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...a], { cwd: top, encoding: "utf8", windowsHide: true });
    assert.equal(g("init", "-q").status, 0);
    assert.equal(g("add", "-A").status, 0);
    assert.equal(g("commit", "-q", "-m", "init").status, 0);
    const stampFile = join(top, "web", ".build-stamp");
    const alias = join(top, "alias");
    symlinkSync(top, alias, process.platform === "win32" ? "junction" : "dir");
    const run = (base = alias, mode?: string) => spawnSync(process.execPath, [join(base, "ui", "scripts", "stamp.mjs"), ...(mode ? [mode] : [])], { cwd: top, encoding: "utf8", windowsHide: true });
    const imported = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(alias, "ui", "scripts", "stamp.mjs")).href)})`], { cwd: top, encoding: "utf8" });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(existsSync(stampFile), false, "import만 했는데 도장을 썼다");
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(readStamp(readFileSync(stampFile, "utf8")).source, sourceHash(entriesOf(join(top, "ui"), noHiddenOrDoc(join(top, "ui")))), "도장의 source 규칙이 시험과 다르다");
    const before = readFileSync(stampFile, "utf8");
    assert.equal(run(realpathSync(top)).status, 0);
    assert.equal(readFileSync(stampFile, "utf8"), before);
    mkdirSync(join(top, "ui", "node_modules"));
    assert.equal(run(alias, "--remember").status, 0);
    assert.equal(run(alias, "--compare").status, 0);
    assert.equal(run(alias, "--remember").status, 0);
    writeFileSync(stampFile, "changed\n");
    assert.equal(run(alias, "--compare").status, 1, "달라진 도장을 같다고 했다");
    writeFileSync(stampFile, before);
    // Git bash 충돌 기록(무시됨)과 아직 git 에 안 더한 새 파일 - 둘 다 이름을 알리고 도장을 그대로 둔다.
    put("ui/src/bash.exe.stackdump", "Stack trace:\n");
    put("ui/src/new.ts", "export const x = 1;\n");
    const dirty = run();
    assert.equal(dirty.status, 1, "추적하지 않는 파일이 있는데 도장을 썼다");
    assert.match(dirty.stderr, /ui\/src\/bash\.exe\.stackdump/);
    assert.match(dirty.stderr, /ui\/src\/new\.ts/);
    assert.equal(readFileSync(stampFile, "utf8"), before, "실패했는데 도장이 바뀌었다");
    assert.equal(g("add", "ui/src/new.ts").status, 0);
    const still = run();
    assert.equal(still.status, 1, "무시된 잡파일이 남았는데 도장을 썼다");
    assert.doesNotMatch(still.stderr, /new\.ts/, "git 에 추가한 파일까지 알렸다");
    rmSync(join(top, "ui", "src", "bash.exe.stackdump"));
    assert.equal(run().status, 0, "잡파일을 지웠는데도 도장을 쓰지 않았다");
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

// ── 6. 외부 URL 없음 ──

function externalRefs(text: string): string[] {
  return [...text.matchAll(/url\(\s*["']?(?:https?:)?\/\/[^)]*\)|\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\/[^\s"'>]*/gi)].map((m) => m[0]);
}

test("web/ 의 html·css 에 외부 URL(url(http…)·src=\"http…\"·href=\"http…\")이 없다", () => {
  const files = walk(WEB, () => false).filter((p) => /\.(?:html|css)$/.test(p));
  assert.ok(files.length >= 2);
  assert.deepEqual(files.flatMap((p) => externalRefs(read(p)).map((r) => `${relOf(WEB, p)}: ${r}`)), []);
});

test("reject: 외부 글꼴·스크립트·그림을 부르는 사본", () => {
  for (const s of [
    "@font-face{src:url(https://fonts.gstatic.com/x.woff2)}",
    "a{background:url('//cdn.example.com/a.png')}",
    '<script src="https://cdn.example.com/a.js"></script>',
    '<link href="http://fonts.googleapis.com/css">',
    "<img src=//example.com/a.png>",
  ]) {
    assert.notDeepEqual(externalRefs(s), [], s);
  }
  assert.deepEqual(externalRefs("a{background:url(/assets/a.png)} b{mask:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>\")}"), []);
});

// ── 7. 링크 해석 - 잘못 인코딩된 길·알림 링크 하나가 화면 전체를 죽이지 않는다(ui/src/lib/route.ts) ──

test("route: 잘못 인코딩된 길은 던지지 않고 '없는 화면', 바깥 링크는 null(링크 없이 카드만)", () => {
  for (const [bad, seg] of [
    ["#/agents/%", "%"],
    ["#/agents/%E0%A4%A", "%E0%A4%A"],
    ["#/work/%zz", "%zz"],
    ["#/projects/%/repos/x", "%"],
  ] as const) {
    assert.throws(() => decodeURIComponent(seg), URIError, `반례 입력이 실제로 깨져 있다: ${bad}`);
    assert.equal(parseHash(bad).name, "notFound", bad);
    assert.equal(inAppHref(bad), null, bad);
    assert.equal(agentIdOfHref(bad), null, bad);
  }
  assert.equal(safeDecode("%"), null);
  assert.equal(safeDecode("a%20b"), "a b");
  assert.deepEqual(parseHash("#/agents/agt-1%2Fx").params, { id: "agt-1/x" });
  assert.equal(parseHash("").name, "home");
  assert.equal(parseHash("#/").name, "home");
  assert.equal(parseHash("#/projects/p/repos/r?x=1").name, "repo");
  assert.equal(inAppHref("#/work/w-1"), "#/work/w-1");
  assert.equal(agentIdOfHref("#/agents/agt-mv6b"), "agt-mv6b");
  assert.equal(agentIdOfHref("#/work/agt-mv6b"), null);
  for (const odd of ["javascript:alert(1)", "https://example.com/#/work/x", "#/nope", "", null, undefined]) assert.equal(inAppHref(odd), null, String(odd));
});

test("저장소 화면 범위(?head=&base=): 커밋 id 둘 다 있어야 그 범위, 아니면 기본 변경 - 주소 글자는 커밋 id 만 실어 보낸다", () => {
  const h = "a".repeat(40);
  const b = "b".repeat(64);
  assert.deepEqual(repoRangeOf(h, b), { head: h, base: b });
  assert.equal(rangeUrl("/api/x/card", repoRangeOf(h, b)), `/api/x/card?head=${h}&base=${b}`);
  assert.equal(rangeUrl("/api/x/merge-gate?target=refs%2Fheads%2Fmain", repoRangeOf(h, b)), `/api/x/merge-gate?target=refs%2Fheads%2Fmain&head=${h}&base=${b}`);
  for (const [hh, bb] of [[h, null], [null, b], ["main", b], [h, "-x"], [`${h}&x=1`, b], ["A".repeat(40), b], [h.slice(1), b], [h, `${h}..${h}`]] as const) {
    assert.deepEqual(repoRangeOf(hh, bb), {}, `${hh} ${bb}`);
  }
  assert.equal(rangeUrl("/api/x/card", {}), "/api/x/card");
});

test("화면 소스: 저장소 화면·머지 게이트는 주소의 범위(range)로 읽고 보낸다 - 하트비트 카드(이전 머리 → 새 커밋)에 답·적용·merge 할 수 있게", () => {
  const src = (rel: string) => (runtimeSources().find((f) => f.rel === rel) as { text: string }).text;
  const missing = (text: string, calls: readonly string[]) => calls.filter((c) => !text.split("\n").some((l) => l.includes(`\${base}/${c}`) && /\brange\b/.test(l)));
  assert.deepEqual(missing(src("src/pages/repo.tsx"), ["card`", "check`", "review`", "card/issue"]), [], "범위 없이 기본 변경으로 가는 저장소 요청");
  // ORB-208: 게이트 읽기는 부모로 올렸고 같은 상태를 아래 패널과 공유한다.
  const repo = src("src/pages/repo.tsx");
  const scopedGate = (text: string) => text.split("\n").some((line) => line.includes("${base}/merge-gate") && /rangeUrl\([^\n]+, gateRange\)/.test(line));
  assert.match(repo, /const gateRange = cardView && repoRangeOf\(cardView\.head, cardView\.base\)/);
  assert.ok(scopedGate(repo), "표시 중인 카드 범위 없이 기본 변경을 판정하는 머지 게이트");
  const panel = repo.match(/<MergeGatePanel\b[^>]*\/>/)?.[0] ?? "";
  for (const prop of ["base={base}", "gate={gate}", "setTarget={setTarget}", "why={why}", "fixes={gateFixes}",
    "onPushReady={setPushReady}", "onMerged={rememberMerge}", "settling={settling}"]) {
    assert.ok(panel.includes(prop), `게이트 상태를 아래 패널과 공유하지 않아요. 빠진 값은 ${prop}`);
  }
  assert.doesNotMatch(src("src/components/merge-gate.tsx"), /useApi<MergeGate>/, "같은 게이트를 두 번 조회한다");
  const weakGate = repo.split("\n").map((l) => l.includes("${base}/merge-gate") ? l.replace(", gateRange)", ")") : l).join("\n");
  assert.equal(scopedGate(weakGate), false, "게이트 범위를 뺀 사본도 걸린다");
  assert.match(src("src/app.tsx"), /<RepoPage[^>]*range=\{repoRangeOf\(r\.query\.get\("head"\), r\.query\.get\("base"\)\)\}/, "주소의 head·base 를 저장소 화면에 넘기지 않는다");
  const flow = src("src/lib/one-act-card.ts");
  const scopedWrites = (text: string) => ["answer", "apply"].every(op =>
    new RegExp('/card/' + op + '", \\{[^}]*?(?:\\}[^}]*?)?\\.\\.\\.range,\\s*\\}\\);').test(text));
  assert.match(flow, /rangeUrl\(base \+ "\/card", range\)/);
  assert.match(flow, /rangeUrl\(base \+ "\/merge-gate\?target=" \+ enc\(merge\.targetRef\), \{ head: merge\.head [^\n]+ base: merge\.base/);
  assert.ok(scopedWrites(flow), "접수·적용에서 카드 범위를 보낸다");
  const weak = flow.replace(/, \.\.\.range/g, ",");
  assert.notEqual(weak, flow);
  assert.equal(scopedWrites(weak), false, "범위를 뺀 사본은 걸린다");
  // 범위 링크는 하트비트만이 아니라 바깥 변경(host-changes)에서도 온다 - 안내가 출처를 하트비트로 못박으면 거짓말이다(UAT18)
  assert.match(src("src/components/host-changes.tsx"), /rangeUrl\(/, "바깥 변경이 범위 링크를 만든다는 전제가 깨졌다");
  const notice = (text: string) => (text.match(/이 카드는 정해 둔 커밋 범위만 다뤄요\.[^]*?<\/details>/) ?? [""])[0]; // ORB-366: 굵은 안내 상자 → 한 줄 + 접힌 설명. 두 출처는 접힌 설명에 그대로 있어야 한다
  assert.match(notice(src("src/pages/repo.tsx")), /하트비트[^.]*바깥 변경/, "범위 안내가 두 출처(하트비트·바깥 변경)를 다 말하지 않는다");
  assert.doesNotMatch(notice("이 카드는 정해 둔 커밋 범위만 다뤄요. <details><Why why=\"하트비트가 본 커밋(이전 머리 → 새 커밋)이에요. 검사\" /></details>"), /하트비트[^.]*바깥 변경/, "옛 문구 사본은 걸린다");
});

test("reject: 보호 없는 decode 를 쓰는 화면 사본(home·use-route)", () => {
  const files = runtimeSources().filter((f) => f.rel !== "src/lib/route.ts");
  const hits = files.filter((f) => /decodeURI(?:Component)?\s*\(/.test(f.text)).map((f) => f.rel);
  assert.deepEqual(hits, [], "decodeURIComponent 는 lib/route 의 safeDecode 로만 부른다");
  const home = runtimeSources().find((f) => f.rel === "src/pages/home.tsx") as { text: string };
  assert.ok(/decodeURI(?:Component)?\s*\(/.test(`${home.text}\nconst id = decodeURIComponent(m[1]);\n`), "사본에 넣은 보호 없는 decode 는 걸린다");
});

// ── 8. 결정 카드 답·적용 - 확인창을 연 순간 본 카드로만 보낸다(ui/src/lib/decision.ts) ──

const ver = (o: Partial<VersionLike>): VersionLike => ({
  version: 1,
  state: "OPEN",
  answer: null,
  answeredBy: null,
  identityVerified: true,
  applied: false,
  fresh: true,
  staleReason: null,
  expiredReason: null,
  issuedViewHash: "H1",
  ...o,
});

test("확인창을 연 뒤 카드가 H1/v1 → H2/v2 로 바뀌면: 바뀜으로 막고, 보내는 본문은 얼린 H1/v1 이다", () => {
  const frozen = seenOf("card-A", "H1", 1);
  const now = seenOf("card-A", "H2", 2);
  assert.ok(frozen !== null && now !== null);
  assert.equal(changedSince(frozen, now), true);
  assert.equal(changedSince(frozen, seenOf("card-A", "H1", 2)), true, "버전만 바뀌어도");
  assert.equal(changedSince(frozen, seenOf("card-A", "H2", 1)), true, "해시만 바뀌어도");
  assert.equal(changedSince(frozen, seenOf("card-B", "H1", 1)), true, "카드(다른 tree)만 바뀌어도");
  assert.equal(changedSince(frozen, null), true, "지금 카드를 못 읽어도");
  assert.equal(changedSince(null, now), true, "얼린 카드가 없어도");
  assert.equal(changedSince(frozen, seenOf("card-A", "H1", 1)), false);
  assert.deepEqual(gitAnswerBody("approve", frozen), { answer: "approve", cardId: "card-A", seenViewHash: "H1", version: 1 });
  assert.deepEqual(approvalAnswerBody("reject", frozen), { answer: "reject", seenViewHash: "H1" });
  assert.equal(seenOf("", "H1", 1), null);
  assert.equal(seenOf("card-A", "", 1), null);
  assert.equal(seenOf("card-A", "H1", undefined), null);
});

test("reject: 다른 tree 의 카드 B 가 버전·답·접수자까지 같아도 - 적용 대상이 바뀜으로 막히고, 본문은 A 의 카드 id", () => {
  const answered = ver({ state: "ANSWERED", answer: "approve", answeredBy: "owner" });
  const a = gitApplyTargetOf("card-A", answered);
  const b = gitApplyTargetOf("card-B", answered);
  assert.ok(a !== null && b !== null);
  assert.equal(changedSince(a, b), true, "카드 id 를 얼리지 않으면 A·B 가 같아 보인다");
  assert.deepEqual(gitApplyBody(a), { cardId: "card-A", version: 1 });
  assert.equal(gitApplyTargetOf(undefined, answered), null, "카드 id 를 모르면 적용 대상이 없다");
  assert.equal(gitApplyTargetOf("", answered), null);
  const sa = seenOf("card-A", "H1", 1);
  assert.ok(sa !== null);
  assert.equal(changedSince(sa, seenOf("card-B", "H1", 1)), true);
  assert.equal(gitAnswerBody("approve", sa).cardId, "card-A");
});

test("화면 소스: 한 확인 창에서 얼린 해시로 답과 적용, 바뀐 카드에는 보내지 않아요", () => {
  const adapter = read(join(UI, "src/lib/one-act-card.ts"));
  const machine = read(join(UI, "src/lib/one-act.ts"));
  const panel = read(join(UI, "src/components/one-act.tsx"));
  const approval = read(join(UI, "src/components/approval-decision.tsx"));
  const repo = read(join(UI, "src/pages/repo.tsx"));
  const adapterChecks = [
    /"\/answer", \{ answer, \.\.\.seen \}/,
    /"\/apply", seen\)/,
    /"\/apply", \{ version: card\.version, \.\.\.seen \}/,
    /viewHash: seen\.seenViewHash \}\), \.\.\.range/,
    /cardId: card\.cardId, version: card\.latest, \.\.\.seen, \.\.\.range/,
    /if \(!same\(current\(\), seen\) \|\| !same\(c, seen\)/,
  ];
  const checks = (source: string, patterns: RegExp[]) => patterns.filter(pattern => !pattern.test(source));
  assert.deepEqual(checks(adapter, adapterChecks), []);
  assert.match(machine, /await write\(frozen\.v\)/);
  assert.match(machine, /confirmationChanged\(attempt\?\.frozen/);
  const dialogChecks = [/<AlertDialog open=\{asking\}/, /machine\.cardChanged\(confirmHash\);/, /machine\.confirm\(confirmHash, needsReview \? humanReview : undefined\)/];
  assert.deepEqual(checks(panel, dialogChecks), []);
  const approveConfirm = [/primary=\{\{ \.\.\.primary, confirm: followUp \}\}/];
  assert.deepEqual(checks(approval, approveConfirm), []);
  assert.match(repo, /confirm: mergeAnswer \? confirmMerge : undefined/);
  const weak = (src: string, from: string, to: string): string => {
    const out = src.replace(from, to);
    assert.notEqual(out, src, "반례 사본이 원문과 같다");
    return out;
  };
  assert.notDeepEqual(checks(weak(adapter, "viewHash: seen.seenViewHash", "viewHash: current().viewHash"), adapterChecks), []);
  assert.notDeepEqual(checks(weak(adapter, "version: card.latest, ...seen", "version: current().latest"), adapterChecks), []);
  assert.notDeepEqual(checks(weak(adapter, "{ answer, ...seen }", "{ answer, seenViewHash: a.viewHash }"), adapterChecks), []);
  assert.notDeepEqual(checks(weak(panel, "machine.cardChanged(confirmHash);", ""), dialogChecks), []);
  assert.notDeepEqual(checks(weak(approval, "primary={{ ...primary, confirm: followUp }}", "primary={primary}"), approveConfirm), []);
});

test("효력: 정책이 바뀐(fresh:false) 적용은 상태와 무관하게 '효력 없음' - 효력 있음은 APPLIED·applied·fresh 셋 다일 때만", () => {
  const stalePolicy = ver({ state: "APPLIED", answer: "approve", answeredBy: "kim", applied: true, fresh: false, staleReason: "STALE_POLICY" });
  const s = cardStatusOf(stalePolicy, "H1");
  assert.equal(s.kind, "void");
  const t = cardStatusText(s);
  assert.equal(t.title, "효력 없음");
  assert.match(t.detail, /검사 정책이 바뀌었어요/);
  assert.equal(needIssue(s), true, "다시 발급하라는 행동");
  assert.equal(isEffective(stalePolicy), false);
  assert.equal(versionBadgeKey(stalePolicy), "VOID");
  assert.match(versionLine(stalePolicy), /적용됐지만 지금은 효력 없음/);
  for (const v of [ver({ state: "ANSWERED", answer: "approve", fresh: false, staleReason: "STALE_TREE" }), ver({ state: "OPEN", fresh: false, staleReason: "STALE_UNKNOWN" }), ver({ state: "APPLIED", applied: false })]) {
    assert.equal(cardStatusOf(v, "H1").kind, "void", JSON.stringify(v));
    assert.notEqual(versionBadgeKey(v), "APPLIED");
  }
  const ok = ver({ state: "APPLIED", answer: "approve", applied: true, fresh: true });
  assert.equal(cardStatusOf(ok, "H1").kind, "effective");
  assert.equal(cardStatusText(cardStatusOf(ok, "H1")).title, "적용됨 · 효력 있음");
  assert.equal(versionBadgeKey(ok), "APPLIED");
  // 보류는 적용돼도(최신이어도) 효력이 없다 - "기록만"
  const hold = ver({ state: "APPLIED", answer: "hold", answeredBy: "kim", applied: true, fresh: true });
  assert.equal(isEffective(hold), false);
  assert.equal(cardStatusOf(hold, "H1").kind, "recorded");
  assert.doesNotMatch(JSON.stringify(cardStatusText(cardStatusOf(hold, "H1"))), /효력 있음/);
  assert.equal(versionBadgeKey(hold), "RECORDED");
  assert.doesNotMatch(versionLine(hold), /효력 있음/);
  assert.equal(needIssue(cardStatusOf(hold, "H1")), true);
  assert.match(cardStatusText(cardStatusOf(ver({ state: "APPLIED", answer: "reject", applied: true }), "H1")).detail, /'거절' \(v1\)\. 지금 변경·정책 그대로라 merge 게이트가 이 변경의 merge를 막아요\./);
  // 다른 변경(tree)의 적용은 여기서 '적용됨'으로 보이지 않는다
  assert.equal(otherBadgeKey("APPLIED"), "ELSEWHERE");
  assert.equal(cardStatusOf(ver({}), "H1").kind, "open");
  assert.equal(cardStatusOf(ver({}), "H9").kind, "view-changed");
  // 근거가 바뀌어도 열린 카드의 선택지(와 열려 있던 확인창)는 남고, 답은 막힌다
  assert.equal(optionsVisible(ver({})), true);
  assert.equal(optionsVisible(ver({ fresh: false, staleReason: "STALE_TREE" })), true);
  assert.equal(optionsVisible(ver({ state: "ANSWERED" })), false);
  assert.equal(cardStatusOf(undefined, "H1").kind, "none");
});

test("화면 소스: repo 화면은 효력·적용 표시를 스스로 정하지 않고 lib/decision 으로만 정한다", () => {
  const own = (src: string) => [/적용됨/, /"APPLIED"/, /\.state\s*===/].filter((re) => re.test(src)).map(String);
  assert.deepEqual(own(read(join(UI, "src/pages/repo.tsx"))), []);
  assert.notDeepEqual(own(`${read(join(UI, "src/pages/repo.tsx"))}\nif (latest.state === "APPLIED") x = "적용됨";\n`), []);
});

test("적용 확인창 문구: 무엇이 켜지는지와 접수한 사람 - 무인 로컬 실행 켜기·끄기·승인 아닌 답·git 카드", () => {
  const a = (o: Partial<ApprovalLike>): ApprovalLike => ({ id: "apr-1", version: 1, kind: "unattended-local", title: "shop: 무인?", status: "answered", answer: "approve", answeredByName: "김하늘", answeredAt: "t1", payload: { allow: true }, ...o });
  const on = approvalApplyText(a({}));
  assert.match(on.title, /이 PC 무인 실행을 허용할까요/); // #436: 종류 이름(이 PC 무인 실행 허용)과 같은 말
  assert.match(on.text, /김하늘 님이 '승인'/);
  assert.match(on.text, /이 PC 무인 실행이 켜져요/);
  assert.doesNotMatch(`${on.title} ${on.text} ${approvalApplyText(a({ payload: { allow: false } })).title}`, /무인 로컬 실행/);
  const off = approvalApplyText(a({ payload: { allow: false } }));
  assert.match(off.text, /꺼져요/);
  assert.doesNotMatch(off.text, /켜져요/);
  const rej = approvalApplyText(a({ answer: "reject" }));
  assert.match(rej.text, /기록만/);
  assert.doesNotMatch(rej.text, /켜져요/);
  assert.match(approvalApplyText(a({ kind: "budget", title: "예산 올리기" })).text, /'예산 올리기' 결정의 효력/); // ORB-432: 효과 → 효력
  // 적용 대상 얼리기 - 접수된 카드만, 열린 사이 답·버전이 바뀌면 바뀜
  const t1 = approvalApplyTargetOf(a({}));
  assert.ok(t1 !== null);
  assert.equal(approvalApplyTargetOf(a({ status: "open" })), null);
  assert.equal(changedSince(t1, approvalApplyTargetOf(a({ answeredAt: "t2", answeredByName: "박지민" }))), true);
  assert.equal(changedSince(t1, approvalApplyTargetOf(a({ status: "applied" }))), true);
  assert.equal(changedSince(t1, approvalApplyTargetOf(a({}))), false);
  const g = gitApplyTargetOf("card-A", ver({ state: "ANSWERED", answer: "reject", answeredBy: "kim" }));
  assert.ok(g !== null);
  assert.match(gitApplyText(g), /kim 님이 '거절'/);
  assert.match(gitApplyText(g), /적용하면 merge 게이트가 이 변경의 merge를 막아요\. 적용할 때 변경·정책이 그대로인지 다시 확인해요\./);
  assert.equal(gitApplyTargetOf("card-A", ver({ state: "ANSWERED", answer: "approve", fresh: false, staleReason: "STALE_POLICY" })), null, "낡은 답은 적용 버튼 자체가 없다");
  assert.equal(gitApplyTargetOf("card-A", ver({ state: "APPLIED", applied: true })), null);
});
