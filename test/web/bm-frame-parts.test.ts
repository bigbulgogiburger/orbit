// ORB-362: 새 공용 부품(목록 줄·지금 상태 줄·칸·숫자)의 약속 - 화면들이 이 모양을 믿고 쓴다.
// 실제 common.tsx 의 새 부품 구간을 그대로 렌더한다. 바깥 부품(cn·Tone·CodeHint·Shimmer)만 대역이다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { STATE, TONE_SYMBOL } from "../../ui/src/lib/labels.ts";
// #537-3: NextUp 이 쓰는 진짜 함수 - 잘라 온 구간에는 import 가 없어 sandbox 전역으로 준다(대역이 아니라 실제 함수라 시험이 약해지지 않는다).
import { startCardTitleText } from "../../ui/src/lib/card-text.ts";
import { parseHash } from "../../ui/src/lib/route.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MARK = "// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362)";
const start = source.indexOf(MARK);
assert.ok(start > 0, "새 부품 구간 표시가 없다");

const { code } = transformSync(
  `
import { Children, isValidElement } from 'react';
const cn = (...a) => a.flat(9).filter((x) => typeof x === 'string' && x !== '').join(' ');
const Tone = ({ tone, children, className }) => <span data-tone={tone} className={className}>{children}</span>;
const CodeHint = ({ code }) => (code ? <span data-code="">{code}</span> : null);
const Shimmer = ({ className }) => <div data-shimmer="" className={className} />;
const useDir = () => ({ attention: globalThis.__attention });
${source.slice(start)}
`,
  { loader: "tsx", format: "cjs", jsx: "automatic" },
);
const mod = { exports: {} as Record<string, any> };
const sandbox: Record<string, unknown> = { module: mod, exports: mod.exports, require: (name: string) => req(name), STATE, TONE_SYMBOL, startCardTitleText, parseHash };
sandbox.globalThis = sandbox;
runInNewContext(code, sandbox);
const { ListGroup, ListRow, ListSkeleton, StatusStrip, Field, fieldAria, Stat, NextUp } = mod.exports;
const h = React.createElement;
const html = (el: unknown): string => renderToStaticMarkup(el);
const count = (s: string, part: string): number => s.split(part).length - 1;

test("ORB-362 부품: 새 공용 부품이 모두 있다", () => {
  for (const [name, f] of Object.entries({ ListGroup, ListRow, ListSkeleton, StatusStrip, Field, fieldAria, Stat, NextUp })) assert.equal(typeof f, "function", name);
});

test("ORB-362 ListRow: href 가 있으면 줄 전체가 링크 하나이고, 줄 안 버튼은 링크 바깥 형제다", () => {
  const out = html(h(ListRow, { href: "#/work/1", title: "쿠폰 중복 적용 막기", meta: "shop-api", time: "3분 전", action: h("button", { type: "button" }, "열기") }));
  assert.equal(count(out, "<a "), 1);
  assert.match(out, /<a href="#\/work\/1"/);
  assert.ok(out.indexOf("</a>") < out.indexOf("<button"), "버튼이 링크 안에 들어갔다");
  assert.match(out, /쿠폰 중복 적용 막기[\s\S]*shop-api[\s\S]*3분 전/);
});

test("ORB-362 ListRow: 누를 수 없는 줄은 링크·버튼이 아니고 hover 표시도 없다", () => {
  const out = html(h(ListRow, { title: "읽기만 하는 줄" }));
  assert.equal(count(out, "<a "), 0);
  assert.equal(count(out, "<button"), 0);
  assert.doesNotMatch(out, /hover:bg-muted/);
});

test("ORB-362 ListRow: onClick 만 있으면 버튼 하나다", () => {
  const out = html(h(ListRow, { title: "펼치기", onClick: () => {} }));
  assert.equal(count(out, '<button type="button"'), 1);
  assert.match(out, /focus-visible:ring-inset/);
});

test("ORB-362 ListRow: 제목은 한 줄 말줄임 + 전체 글 title, wrapTitle 이면 자르지 않는다", () => {
  const cut = html(h(ListRow, { href: "#/x", title: h("b", null, "긴 제목"), titleText: "긴 제목 전체" }));
  assert.match(cut, /class="[^"]*truncate[^"]*" title="긴 제목 전체"/);
  const plain = html(h(ListRow, { href: "#/x", title: "글 제목" }));
  assert.match(plain, /title="글 제목"/);
  const wrap = html(h(ListRow, { href: "#/x", title: "가리면 안 되는 이슈 이름", wrapTitle: true }));
  assert.doesNotMatch(wrap, /truncate/);
  assert.doesNotMatch(wrap, /title="/);
});

test("ORB-362 ListRow: 제목을 줄바꿈하는 줄은 덧붙임이 폭 0 으로 눌리지 않는다 - 자리가 모자라면 아래 줄로, 한 줄짜리 줄은 가운데 맞춤", () => {
  const wrap = html(h(ListRow, { title: "모델이 끝났다고 했지만 바뀐 파일이 없어요", meta: "frontend-dev · 모델 fake-web", wrapTitle: true }));
  assert.match(wrap, /sm:flex-wrap/, "덧붙임이 아래 줄로 내려갈 수 없다");
  assert.match(wrap, /sm:flex-\[1_1_14rem\]/, "덧붙임의 바닥 폭이 없다");
  assert.doesNotMatch(wrap, /sm:basis-0/, "제목이 길면 덧붙임이 폭 0 이 된다");
  const one = html(h(ListRow, { title: "billing-web", meta: "web-lead" }));
  assert.match(one, /sm:items-center/);
  assert.match(one, /sm:flex-wrap/);
  assert.match(one, /\[overflow-wrap:anywhere\].*sm:flex-\[1_1_auto\][^"]*">web-lead<\/span>/);
  assert.doesNotMatch(one, /data-list-row-fit-meta/);
});

test("RVD-6 제목을 줄바꿈하는 링크와 읽음 행동이 있는 줄에도 덧붙임 전문이 남아요", () => {
  const summary = "경고의 끝에 있는 확인 시간까지 읽어요";
  for (const className of ["line-clamp-2 break-words", "block truncate"]) {
    const row = html(h(ListRow, { href: "#/work/1", title: "모니터링 경고", wrapTitle: true,
      meta: h("span", { className, title: summary }, summary), action: h("button", null, "읽음") }));
    assert.match(row, /data-list-row-text-meta=""/);
    assert.doesNotMatch(row, /data-list-row-fit-meta/);
    assert.match(row, /<\/a><div data-list-row-action=""[^>]*><button>읽음<\/button>/);
    assert.ok(row.includes(summary));
  }
});

test("ORB-362 StatusStrip: 기호와 글은 따로 감싸 표지의 간격을 받는다 - 기호는 보조 기술에서 감춘다", () => {
  const out = html(h(StatusStrip, { tone: "warn", label: "검토 중", icon: "◆" }, "바뀐 내용을 보고 정해 주세요."));
  assert.match(out, /<span aria-hidden="true">◆<\/span><span>검토 중<\/span>/);
  assert.match(html(h(StatusStrip, { tone: "info", label: "결정 대기" }, "답을 기다려요.")), /<span aria-hidden="true">◆<\/span><span>결정 대기<\/span>/);
});

test("ORB-362 ListRow: 상태 색은 앞 기호에만 - 줄 한쪽 색 막대를 쓰지 않는다", () => {
  const out = html(h(ListRow, { href: "#/x", title: "막힌 이슈", icon: h("i", null, "!"), tone: "bad" }));
  assert.match(out, /<span class="[^"]*text-bad[^"]*"><i>!<\/i><\/span>/);
  assert.doesNotMatch(out, /border-l-|border-s-/);
});

test("ORB-362 ListRow: 높이는 한 줄 40px · 두 줄 56px(아래로 줄어들지 않는다)", () => {
  assert.match(html(h(ListRow, { title: "한 줄" })), /min-h-10/);
  assert.match(html(h(ListRow, { title: "두 줄", meta: "덧붙임", twoLine: true })), /min-h-14/);
});

test("ORB-362 ListGroup: 상자 하나 안의 목록(role=list)이고 머리에 개수가 보인다", () => {
  const out = html(h(ListGroup, { title: "결정", count: 2 }, h(ListRow, { key: "a", title: "하나" }), h(ListRow, { key: "b", title: "둘" })));
  assert.match(out, /<ul role="list" aria-label="결정"/);
  assert.equal(count(out, "<li"), 2);
  assert.match(out, /결정<\/span><span class="[^"]*tnum[^"]*">2<\/span>/);
  assert.equal(count(out, "surface"), 1, "상자 안에 상자가 생겼다");
});

test("ORB-362 ListGroup: 줄이 없으면 empty 한 줄, empty 도 없으면 아무것도 그리지 않는다(읽는 중에 '없어요'를 보이지 않게)", () => {
  assert.match(html(h(ListGroup, { title: "막힘", empty: "막힌 이슈가 없어요" })), /막힌 이슈가 없어요/);
  assert.doesNotMatch(html(h(ListGroup, { title: "막힘", empty: "막힌 이슈가 없어요" })), /<ul/);
  assert.equal(html(h(ListGroup, { title: "막힘" })), "");
});

test("ORB-362 ListGroup: 접은 묶음(collapsed)은 머리만 남는다 - 통째로 사라지면 다시 펼 버튼이 없다", () => {
  const folded = html(h(ListGroup, { title: "완료", count: 3, collapsed: true, action: h("button", { "aria-expanded": false }, "펼치기") }));
  assert.match(folded, /완료/);
  assert.match(folded, />3</);
  assert.match(folded, /<button aria-expanded="false">펼치기<\/button>/);
  assert.doesNotMatch(folded, /<ul/);
  // 접혀 있어도 줄을 넘겼다면 그리지 않을 뿐 머리는 그대로다
  const withRows = html(h(ListGroup, { title: "완료", collapsed: true }, h(ListRow, { title: "숨은 줄" })));
  assert.match(withRows, /완료/);
  assert.doesNotMatch(withRows, /숨은 줄/);
});

test("ORB-362 ListSkeleton: 읽는 중 표시이고 줄 수만큼 그린다", () => {
  const out = html(h(ListSkeleton, { rows: 3 }));
  assert.match(out, /aria-busy="true"/);
  assert.equal(count(out, "data-shimmer"), 9);
  assert.doesNotMatch(out, />0<|없어요/);
});

test("ORB-362 StatusStrip: 상태 표지 → 한 문장 → 코드 표지 → 다음 할 일 순서이고 role=status 다", () => {
  const out = html(h(StatusStrip, { tone: "info", label: "결정 대기", code: "CARD_OPEN", action: h("a", { href: "#answer" }, "아래에서 정하기") }, "사람의 결정을 기다려요."));
  assert.match(out, /^<div role="status"/);
  const at = (part: string) => out.indexOf(part);
  assert.ok(at("결정 대기") > 0 && at("결정 대기") < at("사람의 결정을 기다려요.") && at("사람의 결정을 기다려요.") < at("CARD_OPEN") && at("CARD_OPEN") < at("아래에서 정하기"));
  assert.match(out, /bg-card/);
  assert.doesNotMatch(out, /bg-info-soft/, "bad·warn 이 아닌데 줄 바탕에 색을 썼다");
});

test("ORB-362 StatusStrip: bad·warn 만 옅은 바탕이고 표지는 해당 상태색으로 그린다", () => {
  const bad = html(h(StatusStrip, { tone: "bad", label: "막힘" }, "예산 한도에 걸려 멈췄어요."));
  assert.match(bad, /^<div role="status" class="[^"]*bg-bad-soft/);
  assert.match(bad, /<span data-tone="bad">/);
  assert.doesNotMatch(bad, /bg-card/);
  assert.doesNotMatch(bad, /<a |<button/, "할 일이 없는데 버튼을 그렸다");
  assert.match(html(h(StatusStrip, { tone: "warn", label: "보류" }, "확인 못 함")), /bg-warn-soft/);
});

test("ORB-362 Field: 이름이 label-for 로 칸에 묶이고 필수는 글로 적는다", () => {
  const out = html(h(Field, { label: "배포 이유", htmlFor: "deploy-reason", required: true, help: "왜 배포하는지 한 줄로 적어요" }, h("input", { id: "deploy-reason" })));
  assert.match(out, /<label for="deploy-reason"[^>]*>배포 이유<span[^>]*>필수<\/span><\/label>/);
  assert.match(out, /<p id="deploy-reason-help"[^>]*>왜 배포하는지 한 줄로 적어요<\/p>/);
  assert.ok(out.indexOf("<input") < out.indexOf("deploy-reason-help"), "도움말이 칸 위에 있다");
  assert.doesNotMatch(out, /\*/);
});

test("ORB-362 Field: 오류는 칸 아래에서 role=alert 로 읽히고 도움말 자리를 대신한다", () => {
  const out = html(h(Field, { label: "모니터링 에이전트", htmlFor: "agent", help: "로그를 읽을 에이전트", error: "모니터링 에이전트를 골라 주세요" }, h("select", { id: "agent" })));
  assert.match(out, /<p id="agent-error" role="alert"[^>]*>모니터링 에이전트를 골라 주세요<\/p>/);
  assert.doesNotMatch(out, /agent-help/);
  const none = html(h(Field, { label: "이름", htmlFor: "name", error: "" }, h("input", { id: "name" })));
  assert.doesNotMatch(none, /role="alert"/);
});

test("ORB-362 fieldAria: 지금 보이는 도움말·오류를 칸에 잇는다", () => {
  assert.deepEqual({ ...fieldAria("a") }, { id: "a" });
  assert.deepEqual({ ...fieldAria("a", { help: "도움말" }) }, { id: "a", "aria-describedby": "a-help" });
  assert.deepEqual({ ...fieldAria("a", { help: "도움말", error: "틀렸어요", required: true }) }, { id: "a", "aria-describedby": "a-error", "aria-invalid": true, "aria-required": true });
  assert.deepEqual({ ...fieldAria("a", { error: "" }) }, { id: "a" });
});

test("ORB-362 Stat: 읽는 중(undefined)·모름(null)·0 을 서로 다르게 그린다", () => {
  const loading = html(h(Stat, { label: "결정", value: undefined }));
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, />0<|>-</);
  const unknown = html(h(Stat, { label: "결정", value: null }));
  // 보이는 '-' 는 보조 기술에서 감추고 뜻은 글로 읽힌다(generic span 의 aria-label 은 읽히지 않는다)
  assert.match(unknown, /<span aria-hidden="true">-<\/span><span class="sr-only">확인하지 못했어요<\/span>/);
  assert.match(loading, /<span class="sr-only">읽는 중<\/span>/);
  assert.doesNotMatch(unknown, />0</);
  const zero = html(h(Stat, { label: "결정", value: 0, hint: "기다리는 결정이 없어요" }));
  assert.match(zero, />0<\/span>/);
  assert.match(zero, /기다리는 결정이 없어요/);
  assert.match(html(h(Stat, { label: "결정", value: 3, href: "#/approvals" })), /^<a href="#\/approvals"/);
});

test("ORB-362 Section: 기본은 테두리 없는 구역(plain)이고 boxed 일 때만 상자다", () => {
  const sec = source.slice(source.indexOf("export function Section({"), source.indexOf("/** 빈 화면"));
  assert.match(sec, /variant = "plain",/);
  assert.match(sec, /variant\?: "plain" \| "boxed";/);
  assert.match(sec, /const boxed = variant === "boxed" \|\| /);
  assert.match(sec, /cn\("min-w-0", boxed && "surface", className\)/);
  assert.match(sec, /<h2 id=\{id\} tabIndex=\{id \? -1 : undefined\} className="text-base font-semibold/);
});

test("ORB-362 Notice: 행동 버튼 하나를 오른쪽에 둘 수 있다", () => {
  const n = source.slice(source.indexOf("export function Notice("), start);
  assert.match(n, /action\?: ReactNode/);
  assert.match(n, /\{action && <div className="shrink-0 self-center">\{action\}<\/div>\}/);
});

test("ORB-362 NextUp: 사람이 답할 것 가운데 지금 화면이 아닌 첫 항목으로 가는 한 줄", () => {
  const item = (kind: string, title: string, href: string) => ({ kind, mark: "", title, why: "", projectId: null, href, at: null });
  sandbox.__attention = { items: [item("alert", "알림", "#/runs/1"), item("apply", "지금 보는 카드", "#/approvals/a1"), item("decide", "shop-api · 쿠폰 중복 적용 막기", "#/projects/p/repos/r?head=h&base=b"), item("decide", "스킬 켜기", "#/approvals/a2"), item("blocked", "막힌 이슈", "#/work/w1")] };
  const out = html(h(NextUp, { current: "#/approvals/a1" }));
  assert.match(out, /다음에 기다리는 일/);
  assert.match(out, /<a href="#\/projects\/p\/repos\/r\?head=h&amp;base=b"[^>]*>shop-api · 쿠폰 중복 적용 막기<\/a>/);
  assert.match(out, /<a href="#\/"[^>]*>외 1건 모두 보기<\/a>/);
  assert.doesNotMatch(out, /지금 보는 카드|알림|막힌 이슈/);
});

test("ORB-362 NextUp: 아직 읽지 못했거나 더 없으면 아무것도 그리지 않는다", () => {
  sandbox.__attention = undefined;
  assert.equal(html(h(NextUp, { current: "#/approvals/a1" })), "");
  sandbox.__attention = { items: [{ kind: "apply", mark: "", title: "지금 보는 카드", why: "", projectId: null, href: "#/approvals/a1", at: null }, { kind: "alert", mark: "", title: "알림", why: "", projectId: null, href: "#/runs/1", at: null }] };
  assert.equal(html(h(NextUp, { current: "#/approvals/a1" })), "");
});

// ── #536-4 · #537-3 (ORB-536 · ORB-537) ─────────────────────────────────────

test("R04- StatusStrip: 코드 표지는 문장 <p> 안 끝에 붙는다 - 따로 떨어진 칸이 아니라 좁은 폭에서 문장과 함께 줄바꿈된다", () => {
  const out = html(h(StatusStrip, { tone: "muted", label: "만료", code: "STALE_COMMIT" }, "이 카드는 끝났어요. 커밋이 바뀌었어요."));
  assert.match(out, /<p class="[^"]*">이 카드는 끝났어요\. 커밋이 바뀌었어요\.(?:<!-- -->)? (?:<!-- -->)?<span data-code="">STALE_COMMIT<\/span><\/p>/, out);
  assert.doesNotMatch(out, /<\/p><span data-code=""/, "코드 표지가 문장 밖 형제 칸으로 남았다");
  assert.equal(count(out, "data-code"), 1, "코드 표지가 두 번 그려졌다");
  // 코드가 없으면 문장 뒤에 빈 칸도 없다
  const none = html(h(StatusStrip, { tone: "ok", label: "성공" }, "끝났어요."));
  assert.match(none, /<p class="[^"]*">끝났어요\.<\/p>/);
});

test("R13- NextUp: 지금 보는 승인 카드는 주소에 쿼리 · 끝 슬래시가 붙어도 다음 일로 내지 않는다", () => {
  const item = (kind: string, title: string, href: string) => ({ kind, mark: "", title, why: "", projectId: null, href, at: null });
  sandbox.__attention = { items: [item("decide", "지금 보는 카드", "#/approvals/a1"), item("apply", "다른 카드", "#/approvals/a2")] };
  for (const current of ["#/approvals/a1?x=1", "#/approvals/a1/", "#/approvals/a1"]) {
    const out = html(h(NextUp, { current }));
    assert.doesNotMatch(out, /지금 보는 카드/, `${current} 에서 지금 카드를 첫 줄로 냈다`);
    assert.match(out, /<a href="#\/approvals\/a2"[^>]*>다른 카드<\/a>/);
    assert.doesNotMatch(out, /외 \d+건/);
  }
  // 다른 길(merge 범위)은 쿼리가 곧 대상이다 - 같은 저장소의 다른 범위는 빼지 않는다
  sandbox.__attention = { items: [item("decide", "다른 범위", "#/projects/p/repos/r?head=h2&base=b")] };
  assert.match(html(h(NextUp, { current: "#/projects/p/repos/r?head=h1&base=b" })), />다른 범위<\/a>/);
});

test("R13- NextUp: 시작 카드 제목의 '… … …' 자리표를 홈과 같은 함수(startCardTitleText)로 접는다 - 구간이 없거나 안 맞으면 원문", () => {
  const issue = "모니터링: ERROR … … … path=/api/orders";
  const title = `운영: ${issue} 시작`;
  const titleIssue = { start: title.indexOf(issue), text: issue };
  const folded = startCardTitleText(title, titleIssue);
  assert.doesNotMatch(folded, /… …/, "fixture: 접힌 제목에 자리표가 남았다");
  sandbox.__attention = { items: [{ kind: "decide", mark: "", title, why: "", projectId: null, href: "#/approvals/s1", at: null, titleIssue }] };
  const out = html(h(NextUp, { current: "#/approvals/a1" }));
  assert.ok(out.includes(`>${folded}</a>`), out);
  assert.doesNotMatch(out, /… …/, "다음에 기다리는 일 제목에 자리표가 그대로 남았다");
  // 서버가 구간을 싣지 않았으면 짐작하지 않는다(#519 R7)
  sandbox.__attention = { items: [{ kind: "decide", mark: "", title, why: "", projectId: null, href: "#/approvals/s1", at: null }] };
  assert.ok(html(h(NextUp, { current: "#/approvals/a1" })).includes(`>${startCardTitleText(title)}</a>`));
});
