import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as plain from "../../ui/src/lib/plain.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === "object" && "children" in n ? [n as Node, ...nodes((n as Node).children)] : [];
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" || typeof n === "number" ? String(n) : "";
const fixture = (large = false) => ({ files: [{ path: "a\u202e.js", added: 1, deleted: large ? 100 : 1, kind: "modified", binary: false, ...(large ? {} : { patch: { text: "+safe\n-old", binary: false, truncated: false } }) }], totals: { files: 1, added: 1, deleted: large ? 100 : 1 }, truncated: false });

function screen(get: (path: string) => Promise<unknown>, extra: Record<string, unknown> = {}) {
  const slots: any[] = [], effects: (() => unknown)[] = [];
  let cursor = 0;
  const slot = (value: unknown) => { const at = cursor++; if (!(at in slots)) slots[at] = value; return at; };
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync(new URL("../../ui/src/components/repo-changes.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    navigator: { clipboard: { writeText: async (value: string) => { clipboardWrites.push(value); } } },
    jsx: (type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return {
        useRef: (value: unknown) => slots[slot({ current: value })],
        useState: (value: unknown) => { const at = slot(value); return [slots[at], (next: unknown) => slots[at] = typeof next === "function" ? next(slots[at]) : next]; },
        useEffect: (effect: () => unknown, deps: unknown[]) => { const at = slot(undefined); if (!slots[at] || deps.some((v, i) => slots[at][i] !== v)) { slots[at] = deps; effects.push(effect); } },
      };
      if (name === "@/lib/plain") return plain;
      if (name === "@/lib/api") return { get, enc: encodeURIComponent };
      return new Proxy({}, { get: (_t, key) => key === "__esModule" ? false : String(key) });
    },
  });
  const props = { base: "/api/repo", head: "b".repeat(40), from: "a".repeat(40), ...extra };
  return { render: () => { cursor = 0; return module.exports.RepoChanges(props); }, effects: () => { for (const f of effects.splice(0)) f(); }, exports: module.exports };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const clipboardWrites: string[] = [];

test("DR: small patch starts expanded and same range redraw never rereads", async () => {
  const calls: string[] = [];
  const s = screen(async path => { calls.push(path); return fixture(); });
  const first = s.render();
  assert.ok(nodes(first).some(n => n.type === "ListSkeleton"));
  assert.ok(!text(first).includes("바뀐 파일이 없어요"));
  s.effects(); await settle();
  const tree = s.render(); s.effects();
  const row = nodes(tree).find(n => n.type === "button");
  assert.equal(row?.props["aria-expanded"], true);
  assert.match(text(tree), /<U\+202E>/);
  assert.match(text(tree), /비밀이거나 비밀인지 확인하지 못한 줄은 이 화면에서만 가려요/);
  assert.match(text(tree), /터미널의 git diff와 AI 리뷰의 diff 입력에는 원래 내용이 들어갈 수 있어요/);
  for (let i = 0; i < 4; i++) { s.render(); s.effects(); }
  assert.equal(calls.length, 1);
});

test("DR: large range starts folded, manual open reads only that literal file; failure has retry", async () => {
  const calls: string[] = [];
  const s = screen(async path => { calls.push(path); if (path.includes("/patch")) throw new Error("fixture"); return fixture(true); });
  s.render(); s.effects(); await settle();
  const tree = s.render(); s.effects();
  const row = nodes(tree).find(n => n.type === "button");
  assert.equal(row?.props["aria-expanded"], false);
  assert.equal(calls.length, 1);
  row!.props.onClick(); await settle();
  const failed = s.render();
  assert.match(text(failed), /내용을 읽지 못했어요/);
  assert.ok(calls[1]?.endsWith(`path=${encodeURIComponent("a\u202e.js")}`));
  const retry = nodes(failed).find(n => n.type === "Button" && text(n) === "다시 읽기");
  assert.ok(retry); retry.props.onClick(); await settle();
  assert.equal(calls.length, 3);
});

test("DR: summary failure never becomes empty success and explicit retry rereads", async () => {
  let count = 0;
  const s = screen(async () => { if (++count === 1) throw new Error("fixture"); return fixture(); });
  s.render(); s.effects(); await settle();
  const failed = s.render();
  assert.match(text(failed), /바뀐 파일을 읽지 못했어요/);
  nodes(failed).find(n => n.type === "Button" && text(n) === "다시 읽기")!.props.onClick();
  s.render(); s.effects(); await settle();
  assert.equal(count, 2);
  assert.ok(nodes(s.render()).some(n => n.type === "button" && n.props["aria-expanded"] === true));
});

test("DR: patch box hides the file header and starts at the first hunk; header dashes are never painted as removed lines", () => {
  const { patchBodyLines } = screen(async () => fixture()).exports;
  const raw = ["diff --git a/src/cart.js b/src/cart.js", "index 1111111..2222222 100644", "--- a/src/cart.js", "+++ b/src/cart.js", "@@ -1 +1 @@", "-export const coupon = false;", "+export const coupon = true;", "--- a removed SQL comment line", "+++ an added line that starts with two plus signs"].join("\n");
  const lines = patchBodyLines(raw);
  assert.equal(lines[0], "@@ -1 +1 @@");
  assert.ok(!lines.some((l: string) => l.startsWith("diff --git") || l.startsWith("index ") || l === "--- a/src/cart.js" || l === "+++ b/src/cart.js"));
  // 내용 줄은 하나도 잃지 않는다(뺀 줄이 -- 로, 더한 줄이 ++ 로 시작해도).
  assert.deepEqual([...lines.slice(1)], ["-export const coupon = false;", "+export const coupon = true;", "--- a removed SQL comment line", "+++ an added line that starts with two plus signs"]);
  // 본문 속 'diff --git' 처럼 생긴 줄(앞에 +·-·공백이 붙는다)은 머리가 아니다 - .patch 파일을 더한 변경에서 그 뒤의 바뀐 줄을 다음 @@ 까지 숨기면 안 된다.
  const inner = ["diff --git a/fix.patch b/fix.patch", "new file mode 100644", "index 0000000..1111111", "--- /dev/null", "+++ b/fix.patch", "@@ -0,0 +1,5 @@", "+diff --git a/x b/x", "+new file mode 100755", " diff --git a/y b/y", "-diff --git a/z b/z", "+--- a/x"].join("\n");
  assert.deepEqual([...patchBodyLines(inner)], ["@@ -0,0 +1,5 @@", "+diff --git a/x b/x", "+new file mode 100755", " diff --git a/y b/y", "-diff --git a/z b/z", "+--- a/x"]);
  // 음성 대조: 앞 글자를 떼고 머리를 다시 여는 약한 사본은 이 픽스처에서 바뀐 줄을 잃는다(픽스처가 그 퇴행을 가른다)
  const weak = (text: string) => { let head = true; return text.split("\n").filter((l) => { if (l.replace(/^[ +-]/, "").startsWith("diff --git ")) head = true; else if (l.startsWith("@@")) head = false; return !head; }); };
  assert.notDeepEqual(weak(inner), [...patchBodyLines(inner)]);
  // @@ 가 없으면 그릴 줄이 없다(머리 줄을 내용처럼 보이지 않는다).
  assert.equal(patchBodyLines(["diff --git a/x b/x", "old mode 100644", "new mode 100755"].join("\n")).length, 0);
});

test("PINT-1(fix2): 파일 권한·종류가 바뀐 것은 머리와 함께 사라지지 않는다 - 실행 권한이 생긴 변경은 줄이 안 바뀌어도 보인다", async () => {
  const { patchModeNote } = screen(async () => fixture()).exports;
  assert.deepEqual({ ...patchModeNote("diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755") }, { text: "파일 권한이 바뀌었어요 - 보통 파일 → 실행 파일", code: "100644 → 100755" });
  assert.deepEqual({ ...patchModeNote("diff --git a/run.sh b/run.sh\nold mode 100755\nnew mode 100644\nindex 1..2\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-a\n+b") }, { text: "파일 권한이 바뀌었어요 - 실행 파일 → 보통 파일", code: "100755 → 100644" });
  assert.deepEqual({ ...patchModeNote("diff --git a/t b/t\nnew file mode 100755\nindex 0..1") }, { text: "새 파일의 종류 - 실행 파일", code: "100755" });
  assert.deepEqual({ ...patchModeNote("diff --git a/l b/l\nnew file mode 120000\nindex 0..1") }, { text: "새 파일의 종류 - 심볼릭 링크", code: "120000" });
  assert.deepEqual({ ...patchModeNote("diff --git a/m b/m\ndeleted file mode 160000\nindex 1..0") }, { text: "지운 파일의 종류 - submodule", code: "160000" });
  // 종류가 바뀐 파일은 git 이 '지움 + 새로 만듦' 두 덩이로 낸다 - 지운 파일이 아니라 종류 변경으로 말한다(리뷰 3차)
  assert.deepEqual({ ...patchModeNote("diff --git a/f b/f\ndeleted file mode 100644\nindex 1..0\n--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\ndiff --git a/f b/f\nnew file mode 120000\nindex 0..2\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+target") }, { text: "파일 종류가 바뀌었어요 - 보통 파일 → 심볼릭 링크", code: "100644 → 120000" });
  assert.deepEqual({ ...patchModeNote("diff --git a/f b/f\ndeleted file mode 100755\n@@ -1 +0,0 @@\n-a\ndiff --git a/f b/f\nnew file mode 120000\n@@ -0,0 +1 @@\n+t") }, { text: "파일 종류가 바뀌었어요 - 실행 파일 → 심볼릭 링크", code: "100755 → 120000" });
  // 머리는 덩이(diff --git)마다 다시 열린다 - 첫 덩이의 본문 뒤에 오는 진짜 둘째 머리를 읽는다(첫 @@ 앞만 읽는 사본은 null 을 낸다)
  assert.deepEqual({ ...patchModeNote("diff --git a/a b/a\nindex 1..2 100644\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/t b/t\nnew file mode 100755\nindex 0..1\n@@ -0,0 +1 @@\n+x") }, { text: "새 파일의 종류 - 실행 파일", code: "100755" });
  // 본문(@@ 뒤)은 읽지 않는다 - 줄 맨 앞부터 mode 줄처럼 생겨도(잘린 patch 흉내). 머리 닫기를 뺀 사본은 여기서 '실행 파일'을 낸다
  assert.equal(patchModeNote("diff --git a/n b/n\nindex 1..2 100644\n@@ -1 +1 @@\nnew file mode 100755"), null);
  // 본문 속 '+diff --git' 줄은 머리를 다시 열지 않는다 - 그 뒤에 mode 줄처럼 생긴 줄이 와도 읽지 않는다(앞 글자를 떼고 보는 사본은 '실행 파일'을 낸다)
  assert.equal(patchModeNote("diff --git a/n b/n\nindex 1..2 100644\n@@ -1 +1,2 @@\n+diff --git a/x b/x\nnew file mode 100755"), null);
  // 지움 + 새로 만듦인데 종류가 같으면(같은 mode) 말할 것이 없다
  assert.equal(patchModeNote("diff --git a/f b/f\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-a\ndiff --git a/f b/f\nnew file mode 100644\n@@ -0,0 +1 @@\n+b"), null);
  assert.deepEqual({ ...patchModeNote("diff --git a/x b/x\nold mode 100644\nnew mode 100600") }, { text: "파일 권한이 바뀌었어요 - 보통 파일 → 알 수 없는 종류", code: "100644 → 100600" });
  // 볼 것이 없는 머리(새 보통 파일·내용만 바뀜)와 본문 속 가짜 줄은 권한 변경으로 읽지 않는다
  assert.equal(patchModeNote("diff --git a/n b/n\nnew file mode 100644\nindex 0..1"), null);
  assert.equal(patchModeNote("diff --git a/n b/n\nindex 1..2 100644\n--- a/n\n+++ b/n\n@@ -1 +1,2 @@\n old mode 100644\n+new mode 100755"), null);
  assert.equal(patchModeNote("diff --git a/n b/n\nold mode 100644 extra\nnew mode 1007555"), null);
  const draw = async (patch: unknown) => {
    const s = screen(async path => path.includes("/patch") ? patch : fixture(true));
    s.render(); s.effects(); await settle();
    nodes(s.render()).find(n => n.type === "button")!.props.onClick(); await settle();
    const node = nodes(s.render()).find(n => typeof n.type === "function" && n.type.name === "Patch")!;
    return (node.type as (p: unknown) => unknown)(node.props);
  };
  // 권한만 바뀐 파일: 권한 줄 + 원값 표지, '줄은 없어요'는 그 뒤에. 속성만 바뀌었다고 뭉뚱그리지 않는다.
  const only = await draw({ text: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755", binary: false, truncated: false });
  assert.match(text(only), /파일 권한이 바뀌었어요 - 보통 파일 → 실행 파일[^]*바뀐 줄은 없어요/);
  assert.doesNotMatch(text(only), /파일 속성만 바뀌었거나/);
  assert.deepEqual(nodes(only).filter(n => n.type === "CodeHint").map(n => n.props.code), ["100644 → 100755"]);
  // 줄도 바뀐 파일: 권한 줄이 바뀐 줄 위에 한 번
  const both = await draw({ text: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\nindex 1..2\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-a\n+b", binary: false, truncated: false });
  assert.match(text(both), /파일 권한이 바뀌었어요 - 보통 파일 → 실행 파일[^]*@@ -1 \+1 @@[^]*\+b/);
  assert.equal(nodes(both).filter(n => n.type === "CodeHint").length, 1);
  // 잘린 patch 에서도 권한 줄은 남고, 잘렸다는 말이 '줄은 없어요'보다 먼저다
  const cutHead = await draw({ text: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\nindex 1..2", binary: false, truncated: true });
  assert.match(text(cutHead), /파일 권한이 바뀌었어요[^]*너무 커서 다 보이지 못했어요/);
  assert.doesNotMatch(text(cutHead), /바뀐 줄은 없어요/);
  // 권한 줄이 없는 빈 변경은 예전 말 그대로
  assert.match(text(await draw({ text: "diff --git a/e b/e\nnew file mode 100644\nindex 0000000..e69de29", binary: false, truncated: false })), /바뀐 줄이 없어요 - 파일 속성만 바뀌었거나 빈 파일이에요/);
});

test("ORB-382 LF와 CRLF가 바뀐 줄에서 CR과 탭을 실제 JSX에 표시한다", async () => {
  const s = screen(async () => {
    const data = fixture();
    data.files[0]!.patch = { text: "@@ -1 +1 @@\n-\ttext\r\n+text\n", binary: false, truncated: false };
    return data;
  });
  s.render(); s.effects(); await settle();
  const patch = nodes(s.render()).find(n => typeof n.type === "function" && n.type.name === "Patch")!;
  const out = text((patch.type as (p: unknown) => unknown)(patch.props));
  assert.match(out, /-<U\+0009>text<U\+000D>/);
  assert.match(out, /\+text/);
});

test("DR-3(fix1): '__proto__'·'constructor' 경로도 접힌 채 시작하고, 펼치면 그 파일만 읽어 내용을 그린다", async () => {
  const paths = ["__proto__", "constructor", "toString"];
  const calls: string[] = [];
  const s = screen(async path => {
    calls.push(path);
    if (path.includes("/patch")) return { text: `@@ -1 +1 @@\n+${new URLSearchParams(path.split("?")[1]).get("path")}`, binary: false, truncated: false };
    return { files: paths.map(p => ({ path: p, added: 50, deleted: 50, kind: "modified", binary: false })), totals: { files: 3, added: 150, deleted: 150 }, truncated: false };
  });
  s.render(); s.effects(); await settle();
  const tree = s.render(); s.effects();
  const rows = nodes(tree).filter(n => n.type === "button");
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.props["aria-expanded"], false, "상속값을 펼침으로 읽었다");
  assert.ok(!nodes(tree).some(n => typeof n.type === "function" && n.type.name === "Patch"), "읽지 않은 patch 를 그렸다");
  for (const row of rows) row.props.onClick();
  await settle();
  assert.deepEqual(calls.slice(1).map(c => new URLSearchParams(c.split("?")[1]).get("path")), paths, "상속값을 이미 읽은 patch 로 보고 읽지 않았다");
  const opened = s.render();
  const drawn = nodes(opened).filter(n => typeof n.type === "function" && n.type.name === "Patch");
  assert.deepEqual(drawn.map(n => n.props.path), paths);
  for (const n of drawn) assert.match(text((n.type as (p: unknown) => unknown)(n.props)), new RegExp(`\\+${n.props.path}`));
});

test("DR-4(fix1): 요약을 못 읽으면 부르는 쪽에 'failed' 를 알리고, 읽으면 합계를 준다", async () => {
  const seen: unknown[] = [];
  let count = 0;
  const s = screen(async () => { if (++count === 1) throw new Error("fixture"); return fixture(); }, { onSummary: (v: unknown) => seen.push(v) });
  s.render(); s.effects(); await settle();
  s.render(); s.effects();
  assert.deepEqual(seen, [null, "failed"], "실패를 읽는 중(null)으로 남겼다");
  nodes(s.render()).find(n => n.type === "Button" && text(n) === "다시 읽기")!.props.onClick();
  s.render(); s.effects(); await settle();
  s.render(); s.effects();
  assert.deepEqual(seen.at(-1), { files: 1, added: 1, deleted: 1 });
  // 범위가 틀려 읽지 않으면(url 없음) 그것도 못 읽음이다
  const bad: unknown[] = [];
  const b = screen(async () => fixture(), { head: "HEAD", onSummary: (v: unknown) => bad.push(v) });
  b.render(); b.effects();
  assert.deepEqual(bad, ["failed"]);
});

test("DR-6(fix1): 잘린 patch 는 '바뀐 줄이 없어요'가 아니라 너무 커서 다 보이지 못했다고 말한다", async () => {
  const draw = async (patch: unknown) => {
    const s = screen(async path => path.includes("/patch") ? patch : fixture(true));
    s.render(); s.effects(); await settle();
    nodes(s.render()).find(n => n.type === "button")!.props.onClick(); await settle();
    const node = nodes(s.render()).find(n => typeof n.type === "function" && n.type.name === "Patch")!;
    return text((node.type as (p: unknown) => unknown)(node.props));
  };
  // 첫 @@ 앞에서 잘린 patch
  const head = await draw({ text: "diff --git a/x b/x\nindex 1..2", binary: false, truncated: true });
  assert.match(head, /너무 커서 다 보이지 못했어요 - 터미널에서 git diff 로 봐요/);
  assert.doesNotMatch(head, /바뀐 줄이 없어요/);
  // 앞부분을 보인 뒤 잘림
  const body = await draw({ text: "@@ -1 +1 @@\n+kept", binary: false, truncated: true });
  assert.match(body, /\+kept/);
  assert.match(body, /너무 커서 다 보이지 못했어요/);
  // 잘리지 않았고 줄이 없는 patch 는 잘렸다고 말하지 않는다(권한만 바뀐 파일은 권한 줄 + '바뀐 줄은 없어요' - PINT-1 시험이 자세히 본다)
  const modeOnly = await draw({ text: "diff --git a/x b/x\nold mode 100644\nnew mode 100755", binary: false, truncated: false });
  assert.match(modeOnly, /바뀐 줄은 없어요/);
  assert.doesNotMatch(modeOnly, /너무 커서/);
  assert.match(await draw({ text: "diff --git a/x b/x\nindex e69de29..e69de29", binary: false, truncated: false }), /바뀐 줄이 없어요/);
});

// 델타 리뷰 CORRECT-5: 종류가 바뀐 파일은 git 이 '지움 + 새로 만듦' 두 덩이로 낸다 - 첫 @@ 뒤를 통째로 그리면 둘째 덩이의 머리(diff --git · --- · +++)가 뺀 줄·더한 줄처럼 칠해진다.
test("DR: 두 덩이 patch 의 본문 - 둘째 덩이의 머리도 빼고, 두 덩이의 바뀐 줄은 하나도 잃지 않는다", async () => {
  const { patchBodyLines } = screen(async () => fixture()).exports;
  const raw = ["diff --git a/f b/f", "deleted file mode 100644", "index 1111111..0000000", "--- a/f", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-first", "--- a removed line that starts with two dashes", "diff --git a/f b/f", "new file mode 120000", "index 0000000..2222222", "--- /dev/null", "+++ b/f", "@@ -0,0 +1 @@", "+target", "\\ No newline at end of file"].join("\n");
  assert.deepEqual([...patchBodyLines(raw)], ["@@ -1,2 +0,0 @@", "-first", "--- a removed line that starts with two dashes", "@@ -0,0 +1 @@", "+target", "\\ No newline at end of file"]);
});

test("ORB-411: 가린 줄이 있는 patch 는 그 파일 칸에서 가린 줄 수·이유·전체를 보는 길을 말하고, 없으면 말하지 않는다", async () => {
  const draw = async (patch: unknown, path?: string) => {
    const s = screen(async path => path.includes("/patch") ? patch : fixture(true));
    s.render(); s.effects(); await settle();
    nodes(s.render()).find(n => n.type === "button")!.props.onClick(); await settle();
    const node = nodes(s.render()).find(n => typeof n.type === "function" && n.type.name === "Patch")!;
    return nodes((node.type as (p: unknown) => unknown)(path === undefined ? node.props : { ...node.props, path }));
  };
  // 화면에 보이는 명령과 복사하는 명령은 늘 같다(RVQ-4)
  const shownAndCopied = async (note: ReturnType<typeof nodes>[number]) => {
    const shown = text(nodes(note).find(n => n.type === "code")!);
    const copy = nodes(note).find(n => n.type === "Button")!;
    clipboardWrites.length = 0;
    copy.props.onClick(); await settle();
    assert.deepEqual(clipboardWrites, [shown], "화면 명령과 복사한 명령이 달라요");
    return shown;
  };
  // 수는 서버가 센 masked 를 쓴다 - 값만 가린 줄('PASSWORD=[가림]')도 서버가 세어 준다(RVK-3)
  const masked = await draw({ text: "@@ -1,3 +1,3 @@\n [가림: 문맥 미확인]\n-PASSWORD=[가림]\n+PASSWORD=[가림]\n+visible", binary: false, truncated: false, masked: 3 });
  const note = masked.find(n => n.props["data-testid"] === "patch-masked");
  assert.ok(note, "가린 줄이 있으면 안내가 보여요");
  assert.match(text(note), /가린 줄 3개/);
  assert.match(text(note), /이 화면에서만 숨겼어요/);
  // 숨은 방향 글자가 든 경로는 명령에 넣지 않는다 - 전체 diff 명령만 복사하고 이유를 말한다(보안 점검 2026-11-23, RVK-6 의 뜻은 그대로: 보이는 글과 복사하는 글이 같고 숨은 글자를 붙여 넣지 않는다)
  const base = `git diff ${"a".repeat(12)}..${"b".repeat(12)}`;
  assert.ok(!text(note).includes("‮"), "숨은 방향 글자가 화면 명령에 그대로 나오면 안 돼요");
  assert.match(text(note), /경로에 특수 문자가 있어 명령에는 넣지 않았어요/);
  assert.equal(await shownAndCopied(note), base);
  // 안전한 경로는 큰따옴표로 넣고 그 파일만 보는 명령을 보이고 복사한다
  const safe = (await draw({ text: "@@ -1 +1 @@\n-[가림]\n+[가림]", binary: false, truncated: false, masked: 2 }, "config/release notes.toml")).find(n => n.props["data-testid"] === "patch-masked")!;
  assert.match(text(safe), /이 파일 전체는 터미널에서 봐요/);
  assert.equal(await shownAndCopied(safe), `${base} -- "config/release notes.toml"`);
  // 서버가 가리지 않았으면(원문에 '[가림' 글자가 있어도) 말하지 않는다(RVK-5)
  const plainPatch = await draw({ text: "@@ -1 +1 @@\n-old\n+[가림: 예시]", binary: false, truncated: false });
  assert.equal(plainPatch.some(n => n.props["data-testid"] === "patch-masked"), false);
});

test("ORB-411: 붙여 넣을 명령의 경로 - 안전한 글자만 든 경로는 큰따옴표로 넣고, 셸 특수 문자·숨은 글자가 든 경로는 넣지 않는다", () => {
  const s = screen(async () => fixture());
  assert.equal(s.exports.pathArg("src/cart.js"), "\"src/cart.js\"");
  assert.equal(s.exports.pathArg("docs/release notes-v2+1@x.md"), "\"docs/release notes-v2+1@x.md\"");
  assert.equal(s.exports.pathArg("문서/설정.md"), "\"문서/설정.md\"");
  // 어느 셸에서든 명령이 될 수 있는 글자: 따옴표(bash·PowerShell 탈출) · & | ; $ ( ) ` (cmd·PowerShell) · % ! ^ (cmd) · 숨은 방향 글자 · 줄바꿈 · 옵션처럼 보이는 앞의 -
  // 화면과 복사가 달라 보일 경로: 겹친·앞뒤 띄어쓰기(RVQ-2) · 글자로 분류되지만 보이지 않는 한글 채움 문자(RVQ-3)
  for (const bad of ["docs/it's notes.md", "a&calc.js", "a|b.js", "a;rm.js", "$(calc).js", "a`b`.js", "a(1).js", "a‮.js", "a\nb.js", "--output=x", "-draft.toml", "a\"b.js", "a%PATH%.js", "a^b.js", "a!b.js",
    "config/QA  settings.toml", " lead.js", "trail.js ", "a\tb.js", "config/QAㅤsettings.toml"]) {
    assert.equal(s.exports.pathArg(bad), null, `명령에 넣으면 안 되는 경로: ${JSON.stringify(bad)}`);
  }
});
