// ORB-536 · ORB-537 cards 레인 - 메모리 위임 실행 줄 제목의 빈 꼬리표(R07), 공용 상태 띠의 코드 표지 자리(R04 소스),
// 승인 카드 「다음에 기다리는 일」에 지금 카드를 명시(R13 소스). 렌더 쪽 R04 · R13 은 bm-frame-parts, R12 는 orb528-toast-once 에 있다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** 실제 memory.tsx 의 ResultRow 를 그린다 - 제목은 ListRow 대역이 data-title 로 그대로 내보낸다. lib 은 진짜, 화면 밖 부품만 대역. */
function memoryRow() {
  const nothing = new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : () => null) });
  const common = new Proxy({ ListRow: ({ title }: { title: string }) => h("b", { "data-title": "" }, title) } as Record<string, unknown>, {
    get: (t, key) => (key === "__esModule" ? false : t[String(key)] ?? (() => null)),
  });
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`${ui("pages/memory.tsx")}\nexport { ResultRow };`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module, exports: module.exports, TextEncoder,
    require(id: string) {
      if (id === "react" || id === "react/jsx-runtime") return req(id);
      if (id === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (id === "@/components/common") return common;
      if (id === "@/hooks/use-directory") return { useDir: () => ({ work: [], projectOf: () => undefined }) };
      if (id === "@/lib/store") return { sessionStore: {}, useStore: () => null, bumpChange() {} };
      if (id === "@/lib/api") return { api() {}, post() {}, enc: encodeURIComponent };
      if (id.startsWith("@/lib/")) return req(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      return nothing;
    },
  });
  return (body: string): string => {
    const m = { id: "mem-1", projectId: "prj-1", kind: "run", title: "위임 성공", body, ref: "run-1", workItemId: null, at: new Date().toISOString() };
    const out = renderToStaticMarkup(h(module.exports.ResultRow, { m, review: null }));
    const title = /<b data-title="">([^<]*)<\/b>/.exec(out)?.[1];
    assert.ok(title !== undefined, out);
    return title;
  };
}

test("R07- 메모리 위임 실행 줄 제목에 빈 꼬리표 '리뷰:' 가 남지 않는다 - 검사 기록 · 카드 꼬리표는 남는다", () => {
  const title = memoryRow();
  const one = title("종류: 위임 · 상태: 성공 · 결과: 후보\n변경 후보를 만들었어요\n검사 기록: rcpt-abc\n리뷰: rev-def\n카드: card-ghi");
  assert.doesNotMatch(one, /리뷰:/, one);
  assert.match(one, /검사 기록: rcpt-abc/);
  assert.match(one, /카드: card-ghi/);
  assert.doesNotMatch(one, /· ·|·\s*$/, `빈 줄이 빈 칸 ' · ' 로 남았다: ${one}`);
  // 리뷰 id 가 여럿이면 쉼표만 남는 줄도 통째로 뺀다
  const many = title("종류: 위임 · 상태: 성공\n검사 기록: rcpt-a\n리뷰: rev-b, rev-c\n카드: card-d");
  assert.doesNotMatch(many, /리뷰:|, ,/, many);
  assert.match(many, /카드: card-d/);
  // 리뷰 줄이 마지막이어도 끝에 빈 ' · ' 가 남지 않는다
  const last = title("종류: 위임 · 상태: 성공\n검사 기록: rcpt-a\n리뷰: rev-b");
  assert.doesNotMatch(last, /리뷰:|·\s*$/, last);
  assert.match(last, /검사 기록: rcpt-a$/);
});

test("R04- StatusStrip 소스: 코드 표지가 문장 <p> 안에 있고 </p> 뒤 형제 칸 CodeHint 가 없다", () => {
  const s = ui("components/common.tsx");
  const strip = s.slice(s.indexOf("export function StatusStrip("), s.indexOf("/**\n * 양식 칸 하나"));
  assert.match(strip, /<p className="min-w-0 flex-\[1_1_16rem\] text-sm text-pretty">\{children\}\{code \? <>\{" "\}<CodeHint code=\{code\} \/><\/> : null\}<\/p>/);
  assert.doesNotMatch(strip, /<\/p>\s*<CodeHint/, "코드 표지가 문장 밖 형제 칸으로 돌아갔다");
});

test("R13- 승인 카드 화면은 「다음에 기다리는 일」에 지금 카드를 주소 쿼리와 상관없이 명시한다 · NextUp 제목은 startCardTitleText 를 지난다", () => {
  assert.match(ui("pages/approvals.tsx"), /a\.status === "applied" && <NextUp current=\{`#\/approvals\/\$\{enc\(a\.id\)\}`\} \/>/);
  const s = ui("components/common.tsx");
  const next = s.slice(s.indexOf("export function NextUp("));
  assert.match(next, /\{startCardTitleText\(next\.title, next\.titleIssue\)\}/);
  assert.doesNotMatch(next, /\{next\.title\}/, "제목을 날것으로 그린다");
  assert.match(next, /to\.params\.id === at\.params\.id/);
});
