import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as format from "../../ui/src/lib/format.ts";
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type VNode = { type: any; props: Record<string, any>; children: any[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
function load(file: string, mocks: Record<string, unknown> = {}, extra = "") {
  const module = { exports: {} as Record<string, any> };
  const state: any[] = []; let index = 0;
  const react = { useState(v: any) { const k = index++; if (!(k in state)) state[k] = typeof v === "function" ? v() : v; return [state[k], (x: any) => state[k] = typeof x === "function" ? x(state[k]) : x]; }, useEffect() {}, useRef: (v: unknown) => ({ current: v }), useCallback: (v: unknown) => v };
  runInNewContext(transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, URLSearchParams, Fragment: "Fragment", jsx: (type: unknown, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    require: (n: string) => n in mocks ? mocks[n] : n === "@/lib/format" ? format : n === "react" ? react : n === "cn" ? { cn: (...xs: any[]) => xs.filter(Boolean).join(" ") } : loose,
  });
  return { exports: module.exports, render(name: string, props: any) { index = 0; return module.exports[name](props); } };
}
function nodes(n: any): VNode[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (n === null || typeof n !== "object" || !("children" in n)) return [];
  if (typeof n.type === "function") return nodes(n.type({ ...n.props, children: n.children }));
  return [n, ...n.children.flatMap(nodes)];
}
function text(n: any): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text(n.children) : String(n);
}
import { inlineParts, parseMarkdown } from "../../ui/src/lib/markdown.ts";
import { templateCardBody } from "../../src/observe/template-card.ts";
const render = (text: string) => nodes(load("components/markdown.tsx", { "@/lib/markdown": { parseMarkdown, inlineParts } }).render("Markdown", { text }));
test("빈 본문은 빈 블록", () => assert.deepEqual(parseMarkdown(""), []));
// 본문 머리글은 화면 제목(h1) 아래로 한 단 내린다(ORB-263 - 한 화면에 h1 이 둘이 되지 않게). # → h2 … ###### → h6.
test("여섯 단계 머리글은 한 단 내린 요소로 - 본문에 h1 없음", () => { for (let n = 1; n <= 6; n++) { const r = render(`${"#".repeat(n)} 목표`); assert.ok(r.some(x => x.type === `h${Math.min(6, n + 1)}` && text(x) === "목표")); assert.equal(r.some(x => x.type === "h1"), false); } });
test("문단 줄바꿈을 보존", () => assert.ok(render("첫 줄\n둘째 줄").some(x => x.type === "p" && text(x) === "첫 줄\n둘째 줄")));
for (const mark of ["-", "*", "+"]) test(`목록 ${mark}는 li로`, () => assert.equal(render(`${mark} 첫째\n${mark} 둘째`).filter(x => x.type === "li").length, 2));
test("번호 목록은 시작 번호 보존", () => assert.equal(render("3. 셋\n4. 넷").find(x => x.type === "ol")?.props.start, 3));
test("두 칸 중첩은 부모 li 안 목록", () => { const r = render("- 에이전트\n  - 가\n  - 나\n- 범위"); assert.equal(r.filter(x => x.type === "ul").length, 2); assert.equal(r.filter(x => x.type === "li").length, 4); });
test("HTML은 요소가 아닌 문자", () => { const r = render("<script>alert(1)</script>"); assert.equal(r.some(x => x.type === "script"), false); assert.ok(r.some(x => x.type === "p" && text(x).includes("<script>"))); });
test("링크·이미지는 바깥 요청 없이 문자", () => { const r = render("[링크](https://example.invalid) ![그림](https://example.invalid/a)"); assert.equal(r.some(x => x.type === "a" || x.type === "img"), false); assert.ok(text(r).includes("https://example.invalid")); });
test("일감과 서식이 있는 승인 카드 본문만 Markdown으로 그리고 대화의 Prose는 유지한다", () => {
  assert.match(ui("pages/work.tsx"), /<Markdown text=\{localizeTimes\(w\.body\)\}/);
  assert.match(ui("pages/approvals.tsx"), /<CardBody a=\{a\} \/>/);
  const approval = ui("components/card-body.tsx");
  assert.match(approval, /approvalBodyView\(a\.kind, a\.body, a\.payload\)/);
  assert.match(approval, /const literal = a\.kind === "observe-action" \|\| a\.kind === "observe-template" \|\| view\.literal === true/); // 리뷰 C2: 명령 틀 카드도 글자 그대로
  assert.match(approval, /literal \? <Prose text=\{summary\} \/> : <Markdown text=\{cardTimes\(a\.kind, summary\)\} \/>/);
  assert.match(ui("components/clarify-chat.tsx"), /<Prose/);
  assert.doesNotMatch(ui("components/markdown.tsx"), /dangerouslySetInnerHTML|innerHTML|<style/);
});

// REMOVED-1·DA-3: 승인 카드 본문(권한 넓히기 카드의 '## 넓어지는 범위'·'- …'·굵게·코드)을 실제 CardBody 로 그려 서식이 기호로 남지 않는지 본다. 저장된 본문 글자는 그대로 넘긴다.
import * as cardText from "../../ui/src/lib/card-text.ts";
function cardBody(a: Record<string, unknown>) {
  const md = load("components/markdown.tsx", { "@/lib/markdown": { parseMarkdown, inlineParts } }).exports;
  const { Prose } = load("components/common.tsx").exports;
  const common = new Proxy({ Prose }, { get: (target, key) => key === "Prose" ? target.Prose : Reflect.get(loose, key) });
  const page = load("components/card-body.tsx", { "@/components/markdown": md, "@/components/common": common, "@/lib/card-text": cardText });
  const raw = page.render("CardBody", { a: { kind: "brain-permission", payload: {}, ...a } });
  return { raw, all: nodes(raw) };
}
test("RVD-3 모니터링 이유의 줄바꿈, 백틱, 머리말처럼 보이는 기호도 글자 그대로 읽혀요", () => {
  const reason = "이유(자료): `아래 시간`에만 실행해 주세요.\n---\nwindow: 01:00\n---\n\n<em>여기도 글자</em>";
  const body = `호스트: H\n서버 지문: F\n정확한 명령: C\n${reason}\n\n승인 뒤 실행해요.`;
  const { all } = cardBody({ kind: "observe-action", body });
  assert.ok(all.some((n) => n.type === "div" && n.props.className?.includes("whitespace-pre-wrap") && text(n) === `${reason}\n\n승인 뒤 실행해요.`));
  assert.equal(all.some((n) => ["details", "code", "em"].includes(n.type)), false);
  assert.equal(all.find((n) => n.type === "KV")?.props.rows.length, 3);
});
test("ORB-271 서식 카드의 본문 시각은 현지 시각이고 모니터링 자유 입력의 같은 줄은 원문이에요", () => {
  const iso = "2026-11-14T21:23:00Z";
  const line = `확인한 때: ${iso}`;
  const evidence = `발생 시각: ${iso}`;
  const card = { body: `## 확인\n${line}\n\n~~~\n${evidence}\n~~~` };
  const stored = card.body;
  const { all } = cardBody(card);
  assert.ok(all.some((n) => n.type === "p" && text(n) === `확인한 때: ${format.localStamp(iso)}`));
  assert.ok(all.some((n) => n.type === "p" && text(n).includes(evidence)));
  assert.equal(card.body, stored);
  const reason = `이유(자료): 줄바꿈과 원시 시각\n${line}`;
  const literal = cardBody({ kind: "observe-action", body: `호스트: H\n서버 지문: F\n정확한 명령: C\n${reason}` });
  assert.ok(literal.all.some((n) => n.type === "div" && n.props.className?.includes("whitespace-pre-wrap") && text(n) === reason));
  const skill = cardBody({ kind: "skill-activate", body: `${line}\n\n── SKILL.md 미리보기 ──\n${evidence}` });
  assert.ok(skill.all.some((n) => n.type === "p" && text(n) === `확인한 때: ${format.localStamp(iso)}`));
  assert.ok(skill.all.some((n) => n.type === "p" && text(n).includes(evidence)));
  const delegate = cardBody({ kind: "delegate-start", body: `이슈: 점검\n담당 에이전트: 모델\n저장소: 예시\n출처: 직접 입력\n${evidence}\n\n${line}` });
  assert.ok(delegate.all.some((n) => n.type === "p" && text(n) === `확인한 때: ${format.localStamp(iso)}`));
  assert.ok(delegate.all.some((n) => n.type === "p" && text(n).includes(evidence)));
});
test("REMOVED-1 승인 카드 본문은 Markdown 으로 - 머리글·목록·굵게·인라인 코드가 기호 그대로 보이지 않는다", () => {
  const body = "## 넓어지는 범위\n- 지금 권한: 읽기 전용\n  - 에이전트 가\n\n**바뀌지 않는 것** `merge` 는 사람이 해요";
  const { raw, all } = cardBody({ body });
  assert.equal(raw.children.flat().find((n: any) => n?.props?.text !== undefined)?.props.text, body, "저장된 본문 글자를 바꿨다");
  assert.ok(all.some((n) => n.type === "h3" && text(n) === "넓어지는 범위"));
  assert.equal(all.filter((n) => n.type === "li").length, 2);
  assert.ok(all.some((n) => n.type === "strong") && all.some((n) => n.type === "code"));
  assert.doesNotMatch(text(all.filter((n) => ["p", "li", "h3"].includes(n.type))), /##|\*\*|`/);
});
test("REMOVED-1 배포 카드는 알려진 다섯 줄만 표(해시 칩)로 떼고 나머지 본문은 Markdown", () => {
  const sha = "a".repeat(40);
  const body = `프로젝트: p\n대상: t\n연결 방식: HTTPS\n고정 커밋: ${sha}\n고정 tree: ${"b".repeat(40)}\n\n## 확인할 것\n- 머지 승인과 배포 승인은 별개예요`;
  const { all } = cardBody({ kind: "deploy", body });
  const kv = all.find((n) => n.type === "KV")!;
  assert.equal(kv.props.rows.length, 5);
  assert.ok(nodes(kv.props.rows[3][1]).some((n) => n.type === "IdChip" && n.props.id === sha));
  assert.ok(all.some((n) => n.type === "h3" && text(n) === "확인할 것"));
  assert.ok(all.some((n) => n.type === "li" && text(n) === "머지 승인과 배포 승인은 별개예요"));
});

// ── ORB-263 - 스킬 카드 미리보기: 굵게·머리말 원문을 그대로 내지 않는다 ──
test("ORB-263 굵게(**)는 strong 으로, 짝 없는 별표는 글자 그대로", () => {
  const r = render("1. **범위와 성공 조건을 정한다.** 그다음");
  assert.ok(r.some(x => x.type === "strong" && text(x) === "범위와 성공 조건을 정한다."));
  assert.equal(text(r).includes("**"), false);
  assert.deepEqual(inlineParts("a * b ** c"), [{ text: "a * b ** c", bold: false }]);
  assert.deepEqual(inlineParts("**굵게**"), [{ text: "굵게", bold: true }]);
});
test("ORB-263 머리말(--- · ---json)은 접힌 '머리말' 로 - 원문 줄이 문단에 섞이지 않는다", () => {
  for (const src of ["---\nname: my-skill\ndescription: 한 줄\n---\n1. 첫 단계", '---json\n{"name":"my-skill"}\n---\n본문']) {
    const blocks = parseMarkdown(src);
    assert.equal(blocks[0]?.kind, "frontmatter");
    const r = render(src);
    assert.ok(r.some(x => x.type === "details" && text(x).startsWith("머리말")));
    assert.equal(r.some(x => (x.type === "p" || x.type === "li") && /^---/.test(text(x))), false);
  }
  // 스킬 카드 본문처럼 앞 문단 바로 다음 줄에 와도 머리말이다.
  const card = parseMarkdown("── SKILL.md 미리보기 ──\n---\nname: uat-keep\ndescription: 리뷰 순서\n---\n# 리뷰 절차");
  assert.deepEqual(card.map(b => b.kind), ["paragraph", "frontmatter", "heading"]);
  // 서버(yamlHead)처럼 첫 줄의 빈 줄·# 주석은 건너뛰고 본다 - 주석이 머리글로 새지 않는다.
  const commented = parseMarkdown("---\n# comment\n\nname: demo\ndescription: demo\n---\n# body\n");
  assert.deepEqual(commented.map(b => b.kind), ["frontmatter", "heading"]);
  assert.equal(commented[0]?.kind === "frontmatter" && commented[0].text.includes("# comment"), true);
  assert.equal(parseMarkdown("---\n# 제목\n---").some(b => b.kind === "frontmatter"), false);
  // 머리말 모양이 아닌 --- 는 그대로(가로줄·닫힘 없음).
  assert.equal(parseMarkdown("---\n그냥 글").some(b => b.kind === "frontmatter"), false);
  assert.equal(parseMarkdown("---\nname: x").some(b => b.kind === "frontmatter"), false);
});

// ── ORB-325 11 - 스킬 카드 SKILL.md 미리보기: 인라인 코드 백틱을 원문으로 내지 않는다 ──
test("ORB-325 11 인라인 코드(`확인 필요`)는 code 요소로 - 백틱 글자가 남지 않고, 코드 안 별표는 굵게가 아니다", () => {
  const r = render("2. 모르면 `확인 필요`로 표시한다\n5. `미정` 또는 `확인 필요` 그대로");
  const codes = r.filter(x => x.type === "code").map(text);
  assert.deepEqual(codes, ["확인 필요", "미정", "확인 필요"]);
  assert.equal(text(r).includes("`"), false, "백틱이 글자로 남았다");
  assert.deepEqual(inlineParts("`a **b**`"), [{ text: "a **b**", bold: false, code: true }]);
  assert.deepEqual(inlineParts("짝 없는 ` 하나"), [{ text: "짝 없는 ` 하나", bold: false }]);
  // Codex r1: 굵게 안의 코드는 굵은 코드 - 굵게 구분자가 코드에 갈려 별표가 글자로 남지 않는다
  assert.deepEqual(inlineParts("**필수 `name` 값**"), [{ text: "필수 ", bold: true }, { text: "name", bold: true, code: true }, { text: " 값", bold: true }]);
  assert.equal(text(render("**필수 `name` 값**")).includes("*"), false);
});

// #436 · 리뷰 D5-2: 화면이 본문 글을 바꿔 보이면 서버 원문을 「카드 원문 보기」 접힘으로 같이 보인다(확인값은 원문에 묶여 있다). 줄을 표로 옮기기만 한 카드는 접힘이 없다.
test("#436 바꿔 보인 승인 카드에는 원문 접힘이 있고 원문 글자는 그대로예요", () => {
  const raw = (all: VNode[]) => all.find((n) => n.type === "details" && n.props["data-testid"] === "card-raw");
  const start = "이슈: 점검\n담당 에이전트: 모델\n저장소: shop · 기본 브랜치 main 의 커밋 0123456789ab 에서 시작\n출처: 직접 입력\n\n본문";
  const started = cardBody({ kind: "delegate-start", body: start });
  assert.deepEqual(cardText.approvalBodyView("delegate-start", start).rows[2], ["저장소", "shop · 기본 branch main의 커밋 0123456789ab에서 시작"]);
  const fold = raw(started.all);
  assert.ok(fold, "바꿔 보인 착수 카드에 원문 접힘이 없다");
  assert.equal(text(nodes(fold).find((n) => n.type === "summary")), "카드 원문 보기");
  assert.equal(text(nodes(fold).find((n) => n.type === "pre")), start);
  const time = "shop 의 2026-10 미확정 공수 2건(합계 1시간 30분)을 확정할까요?";
  const confirm = cardBody({ kind: "time-confirm", body: time });
  assert.ok(confirm.all.some((n) => text(n) === "shop의 2026-10 미확정 공수 2건(합계 1시간 30분)이 이 카드에 들어 있어요."));
  assert.equal(text(nodes(raw(confirm.all)).find((n) => n.type === "pre")), time);
  // 바꾼 글이 없는 카드(표로 옮기기만 · 그대로)는 접힘이 없다
  assert.equal(raw(cardBody({ kind: "observe-action", body: "호스트: H\n서버 지문: F\n정확한 명령: C\n이유(자료): 점검" }).all), undefined);
  assert.equal(raw(cardBody({ body: "## 넓어지는 범위\n- 읽기" }).all), undefined);
  // 리뷰 C 낮음: 줄 순서만 바뀐 명령 틀 카드 · 「적용 후」 이름만 붙은 무인 끄기 카드는 바꾼 글이 아니에요(안내 글이 사실과 맞게)
  const template = ["실행 파일: aws", "", "인자(한 줄이 인자 하나):", "1. ec2", "2. describe-instances", "", "고정 해시: abc", "",
    "정적 검사(거르기):", "- ✓ 실행 파일 · 허용된 CLI", "", "거르기 결과예요 - 연결 확인은 적용 뒤 명령 템플릿 화면의 시험 읽기에서 해요. 적용만으로 실행하거나 켜지지 않아요."].join("\n");
  assert.deepEqual(cardText.approvalBodyView("observe-template", template).rows, [["실행 파일", "aws"], ["고정 해시", "abc"]], "명령 틀 카드를 표로 옮겨요");
  assert.equal(raw(cardBody({ kind: "observe-template", body: template }).all), undefined);
  const off = "끄면 담당 에이전트는 변화 감지·알림까지만 하고, 코드 실행은 사람이 누를 때만 해요.";
  assert.deepEqual(cardText.approvalBodyView("unattended-local", off).rows, [["적용 후", off]]);
  assert.equal(raw(cardBody({ kind: "unattended-local", body: off }).all), undefined);
  // 대조: 줄 글을 바꿔 보인 무인 켜기 카드는 접힘이 있어요
  const on = ["켜면 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령을 돌리고 모델에게 일을 위임해요.",
    "검사 명령은 저장소 코드(head)를 내 권한으로 실행해요 - worktree 는 보안 샌드박스가 아니에요."].join("\n");
  assert.equal(text(nodes(raw(cardBody({ kind: "unattended-local", body: on }).all)).find((n) => n.type === "pre")), on);
  // 제목을 바꿔 보였으면 본문이 그대로여도 접힘이 있고 원문 제목이 그 안에 있어요(제목도 확인값 입력)
  const title = "shop: '점검'을 모델 에게 위임할까요?";
  const titled = raw(cardBody({ kind: "observe-action", title, body: "호스트: H\n서버 지문: F\n정확한 명령: C\n이유(자료): 점검" }).all);
  assert.ok(titled, "바꿔 보인 제목의 원문이 없어요");
  assert.equal(text(nodes(titled).find((n) => n.props?.["data-testid"] === "card-raw-title")), `제목 원문: ${title}`);
  assert.equal(raw(cardBody({ kind: "observe-action", title: "그대로인 제목", body: "호스트: H\n서버 지문: F\n정확한 명령: C\n이유(자료): 점검" }).all), undefined);
  // 판단 규칙 자체: 보이는 줄이 원문에 없거나, 원문 줄이 화면에서 빠지면 바꾼 것 - 순서만 다르거나 값에 이름만 붙인 것은 아니에요
  assert.equal(cardText.bodyRewritten("가\n나", { rows: [], rest: "가" }), true, "원문 줄이 빠졌는데 접힘이 없어요");
  assert.equal(cardText.bodyRewritten("가", { rows: [], rest: "가\n다" }), true, "원문에 없는 줄이 보이는데 접힘이 없어요");
  assert.equal(cardText.bodyRewritten("가\n나", { rows: [["이름", "나"]], rest: "가" }), false);
  assert.equal(cardText.bodyRewritten("열쇠: 값\n나", { rows: [["열쇠", "값"]], rest: "나" }), false);
});
test("리뷰 C2 중간: 명령 틀 카드는 인자의 역따옴표까지 글자 그대로 보이고, 고정 해시도 줄이지 않아요", () => {
  // 리뷰 프로브의 인자(정적 검사를 모두 지나요) - Markdown 으로 그리면 역따옴표 두 글자가 빠지고 ERROR 만 코드 꾸밈이 돼요
  const arg = "`ERROR` timeout";
  const hash = "3f".repeat(32);
  const body = templateCardBody("aws", ["logs", "filter-log-events", "--log-group-name", "/app/api", "--filter-pattern", arg], hash,
    { items: [{ rule: "program", ok: true, reason: "허용된 CLI" }] });
  const { all } = cardBody({ kind: "observe-template", body });
  const shown = all.find((n) => n.type === "div" && n.props.className?.includes("whitespace-pre-wrap"));
  assert.ok(shown, "명령 틀 카드 본문이 글자 그대로(Prose) 그려지지 않아요");
  assert.ok(text(shown).includes(`6. ${JSON.stringify(arg)}`), "승인하는 명령의 인자가 원문과 다르게 보여요");
  assert.equal(all.some((n) => n.type === "code"), false, "인자 글자가 코드 꾸밈으로 바뀌어 보여요");
  // 보이는 글이 원문 줄 그대로라 바꾼 글이 없어요 - 접힘이 있다면 그 안은 원문 전체
  const fold = all.find((n) => n.type === "details" && n.props["data-testid"] === "card-raw");
  assert.ok(fold === undefined || text(nodes(fold).find((n) => n.type === "pre")) === body);
  // 고정 해시(64자 hex)는 IdChip 으로 줄이지 않고 표 칸에 그대로 둬요
  assert.deepEqual(cardText.bodyHashParts(hash), [{ text: hash }]);
  assert.deepEqual(all.find((n) => n.type === "KV")?.props.rows.map(([key]: [string]) => key), ["실행 파일", "고정 해시"]);
});
