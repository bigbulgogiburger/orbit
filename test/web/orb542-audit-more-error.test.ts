// ORB-542 후보 4 - 감사 기록 화면에서 종류를 바꾼 뒤 이전 종류의 「더 보기」 요청이 실패하면, 그 오류가 지금 종류에 남아
// 이어 읽기를 멈추고 엉뚱한 오류 줄을 보였다. 오류는 그 요청의 주소와 함께 담고, 지금 종류의 주소와 같을 때만 보이고 멈춘다.
// 실제 settings.tsx 를 그린다(useState 순번 0 종류 · 1 펼친 줄 수 · 2 이어 읽은 줄 · 3 읽는 중 · 4 이어 읽기 오류 · 5 접두 목록).
// 되돌리면 빨개지는 곳: settings.tsx 이어 읽기 .catch 의 path 담기 · moreErrorFor 의 path 비교.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;

type Drawn = { html: string; gets: string[]; sets: Map<number, unknown[]>; refs: { current: unknown }[]; pick: (v: string) => void };
function drawSettings(data: Record<string, unknown>, seed: Record<number, unknown>, fail: boolean, page?: unknown): Drawn {
  const gets: string[] = [];
  const refs: { current: unknown }[] = [];
  let pick: (v: string) => void = () => assert.fail("종류 고르기가 그려지지 않았다");
  const sets = new Map<number, unknown[]>();
  let index = 0;
  const node = (tag: string) => (p: any) => h(tag, { "data-title": typeof p.title === "string" ? p.title : undefined }, typeof p.title === "string" ? null : p.title ?? null, p.description ?? null, p.actions ?? null, p.action ?? null, p.children ?? null);
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : node("div")) });
  const common = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : k === "ListRow" ? node("li") : k === "ListGroup" ? node("ul") : k === "Section" ? node("section") : node("div")) });
  const react = {
    ...React,
    useState: (initial: unknown) => {
      const i = index++;
      const value = i in seed ? seed[i] : typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [value, (v: unknown) => { sets.set(i, [...(sets.get(i) ?? []), v]); }];
    },
    useEffect: (f: () => unknown) => { f(); },
    useRef: (v: unknown) => {
      const r = { current: v };
      refs.push(r);
      return r;
    },
  };
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("pages/settings.tsx"), { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module: mod, exports: mod.exports, window: { scrollY: 0, scrollTo() {} }, requestAnimationFrame: () => 0,
    require(id: string) {
      if (id === "react") return react;
      if (id === "@/components/common") return common;
      if (id === "@/components/ui/button") return { Button: ({ children, disabled }: any) => h("button", { disabled }, children) };
      if (id === "@/components/ui/native-select") return { NativeSelect: ({ children, value, onChange }: any) => { pick = (v: string) => onChange({ target: { value: v } }); return h("select", { value, onChange() {} }, children); }, NativeSelectOption: ({ children, value }: any) => h("option", { value }, children) };
      if (id === "@/hooks/use-api") return { useApi: (path: string) => ({ data: data[path], error: null, loading: false, reload() {} }) };
      if (id === "@/hooks/use-directory") return { useDir: () => ({ work: [], agentOf: () => undefined, projectOf: () => undefined, actor: (raw: string) => ({ name: raw, kind: "other" }) }) };
      if (id === "@/lib/store") return { sessionStore: {}, openCreate() {}, useStore: () => ({ person: { id: "me", role: "owner" } }) };
      if (id === "@/lib/api") return { enc: encodeURIComponent, get: (p: string) => { gets.push(p); return fail ? Promise.reject(new Error("감사 서버 끊김")) : page !== undefined ? Promise.resolve(page) : new Promise(() => {}); } };
      if (id.startsWith("@/lib/")) return req(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      if (id.startsWith("@/") || id === "lucide-react") return loose;
      return req(id);
    },
  });
  const html = renderToStaticMarkup(h(mod.exports.SettingsPage));
  return { html, gets, sets, refs, pick };
}

const rows = (ids: number[], action: string) => ids.map((id) => ({ id, at: "2026-12-04T00:00:00.000Z", actor: "person:p", action, subject: `work-${id}`, detail: {} }));
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from - i);
const ALL = "/api/audit?limit=80";
const WORK = "/api/audit?limit=80&prefix=work";
const pages = {
  "/api/people": { people: [] },
  [ALL]: { entries: rows(range(500, 80), "run.end"), next: 421, prefixes: ["run", "work"] },
  [WORK]: { entries: rows(range(400, 80), "work.create"), next: 321, prefixes: ["run", "work"] },
};

test("ORB-542 후보 4: 이어 읽기가 실패하면 그 요청의 종류 주소와 함께 오류를 담는다", async () => {
  // 모든 종류 · 펼친 줄 100(읽은 80보다 많음) → before=421 로 이어 읽기 → 실패
  const d = drawSettings(pages, { 0: "", 1: 100 }, true);
  assert.deepEqual(d.gets, [`${ALL}&before=421`]);
  await new Promise((r) => setTimeout(r, 0));
  const err = d.sets.get(4)?.at(-1) as { path?: unknown; message?: unknown } | undefined;
  assert.equal(typeof err, "object", `오류를 종류 주소 없이 글로만 담았다: ${JSON.stringify(err)}`);
  assert.equal(err?.path, ALL, "오류에 그 요청의 종류 주소가 없다");
  assert.ok(typeof err?.message === "string" && err.message !== "", "오류 글이 없다");
});

test("ORB-542 후보 4: 이전 종류의 이어 읽기 오류는 지금 종류에 보이지 않고 이어 읽기도 멈추지 않는다", () => {
  // 모든 종류에서 난 오류가 남은 채 work 종류로 바꿨다
  const d = drawSettings(pages, { 0: "work", 1: 100, 4: { path: ALL, message: "감사 서버 끊김" } }, false);
  assert.doesNotMatch(d.html, /감사 서버 끊김/, "이전 종류의 오류가 지금 종류에 보인다");
  assert.deepEqual(d.gets, [`${WORK}&before=321`], "이전 종류의 오류 때문에 지금 종류의 이어 읽기가 멈췄다");
});

test("ORB-542 후보 4 반대 사례: 지금 종류의 이어 읽기 오류는 보이고, 그 종류의 이어 읽기는 멈춘다(다시 하려면 「더 보기」)", () => {
  const d = drawSettings(pages, { 0: "work", 1: 100, 4: { path: WORK, message: "감사 서버 끊김" } }, false);
  assert.match(d.html, /role="alert"[^>]*>감사 서버 끊김</, "지금 종류의 오류가 보이지 않는다");
  assert.deepEqual(d.gets, [], "오류가 난 종류를 저절로 다시 읽었다");
});

test("ORB-542 후보 4 (Codex d1): 이전 종류의 이어 읽기가 끝나지 않았어도 지금 종류의 이어 읽기는 막히지 않는다", () => {
  // 모든 종류의 「더 보기」 요청이 아직 도는 채 work 종류로 바꿨다
  const d = drawSettings(pages, { 0: "work", 1: 100, 3: ALL }, false);
  assert.deepEqual(d.gets, [`${WORK}&before=321`], "이전 종류의 읽는 중 때문에 지금 종류의 이어 읽기가 멈췄다");
  assert.doesNotMatch(d.html, /읽는 중이에요/, "지금 종류가 읽는 중으로 보인다");
});

test("ORB-542 후보 4 (Codex d2): 종류를 바꾼 뒤 늦게 온 이전 종류의 이어 읽기 응답은 지금 종류의 이어 읽은 줄을 덮지 않는다", async () => {
  const late = { entries: rows(range(420, 80), "run.end"), next: 341, prefixes: ["run", "work"] };
  const d = drawSettings(pages, { 0: "", 1: 100 }, false, late);
  assert.deepEqual(d.gets, [`${ALL}&before=421`]);
  // 응답이 오기 전에 work 종류로 바꿨다(그 화면의 종류 주소 ref)
  const pathRef = d.refs.find((r) => r.current === ALL);
  assert.ok(pathRef !== undefined, "종류 주소를 담는 ref 가 없다");
  pathRef.current = WORK;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(d.sets.get(2), undefined, "이전 종류의 늦은 응답으로 이어 읽은 줄을 바꿨다");
});

test("ORB-542 후보 4 (Codex d2) 반대 사례: 종류가 그대로면 이어 읽기 응답을 담는다", async () => {
  const late = { entries: rows(range(420, 80), "run.end"), next: 341, prefixes: ["run", "work"] };
  const d = drawSettings(pages, { 0: "", 1: 100 }, false, late);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((d.sets.get(2)?.at(-1) as { path?: unknown } | undefined)?.path, ALL, "지금 종류의 응답을 담지 않았다");
});

test("ORB-542 후보 4 (Codex d3): 같은 종류로 돌아와 새로 보낸 이어 읽기가 있으면 앞 요청의 늦은 응답 · 오류는 담지 않는다", async () => {
  const late = { entries: rows(range(420, 80), "run.end"), next: 341, prefixes: ["run", "work"] };
  for (const fail of [false, true]) {
    const d = drawSettings(pages, { 0: "", 1: 100 }, fail, late);
    // 전체 → 작업 → 전체로 돌아와 새 요청을 보냈다(요청 순번이 앞으로 갔다)
    const seq = d.refs.find((r) => typeof r.current === "number");
    assert.ok(seq !== undefined, "이어 읽기 요청 순번 ref 가 없다");
    seq.current = (seq.current as number) + 1;
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(d.sets.get(2), undefined, "앞 요청의 늦은 응답으로 이어 읽은 줄을 바꿨다");
    assert.equal(d.sets.get(4), undefined, "앞 요청의 늦은 오류로 지금 오류를 덮었다");
    assert.deepEqual(d.sets.get(3), [ALL], "앞 요청이 끝나며 지금 요청의 읽는 중을 풀었다(같은 쪽을 다시 읽는다)");
  }
});

test("ORB-542 후보 4 (Codex d4): 종류를 고르면 도는 이어 읽기는 지난 것 - 같은 종류로 돌아와도 그 요청의 읽는 중 · 늦은 오류가 남지 않는다", async () => {
  for (const fail of [false, true]) {
    const late = { entries: rows(range(420, 80), "run.end"), next: 341, prefixes: ["run", "work"] };
    const d = drawSettings(pages, { 0: "", 1: 100 }, fail, late);
    assert.deepEqual(d.gets, [`${ALL}&before=421`]);
    d.pick("work");
    assert.equal(d.sets.get(3)?.at(-1), null, "종류를 골라도 앞 종류의 읽는 중이 남았다");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(d.sets.get(4)?.filter((e) => e !== null).length ?? 0, 0, "종류를 고른 뒤 앞 요청의 늦은 오류를 담았다");
    assert.equal(d.sets.get(3)?.at(-1), null);
  }
});
