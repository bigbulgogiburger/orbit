import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as plain from "../../ui/src/lib/plain.ts";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const { STATE, TONE_CLASS, WORK } = labels;
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;
const cn = (...values: unknown[]) => values.filter(Boolean).join(" ");
const common = ui("components/common.tsx");
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  return source.slice(from, source.indexOf(end, from + start.length));
};

function load(source: string, globals: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const { code } = transformSync(source, { loader: "tsx", jsx: "automatic", format: "cjs" });
  runInNewContext(code, { module, exports: module.exports, require: req, cn, ...globals });
  return module.exports;
}

const { ListRow, StatusStrip, StateBadge, CodeHint } = load(
  'import { isValidElement } from "react";\n' +
  between(common, "export function Tone(", "/**\n * 원래 코드") + "\n" +
  between(common, "export function CodeHint(", "/**\n * 머리 오른쪽 주 버튼") + "\n" +
  between(common, "export function ListRow(", "/** 목록 자리 표시") + "\n" +
  between(common, "export function StatusStrip(", "/**\n * 양식 칸 하나"),
  { ...labels, WorkIcon: () => h("svg", { "aria-hidden": true }) },
);

test("X19 X1 StatusStrip은 같은 키의 StateBadge를 쓰고 모든 기존 톤에 기호를 붙인다", () => {
  for (const [state, table] of [["OPEN", STATE], ["ANSWERED", STATE], ["in_review", WORK]] as const) {
    const badge = renderToStaticMarkup(h(StateBadge, { k: state, table }));
    const strip = renderToStaticMarkup(h(StatusStrip, { state, table }, "지금 상태를 확인해요."));
    assert.ok(strip.includes(badge), state);
  }
  for (const tone of Object.keys(TONE_CLASS)) {
    const strip = renderToStaticMarkup(h(StatusStrip, { tone, label: "지금 상태" }, "자세한 내용이에요."));
    assert.match(strip, /<span aria-hidden="true">[^<]+<\/span><span>지금 상태<\/span>/, tone);
  }
});

test("fix20 StatusStrip은 표에 없는 상태 키와 함께 온 성공 표시를 믿지 않는다(RV11)", () => {
  const strip = renderToStaticMarkup(h(StatusStrip, { state: "new-state", tone: "ok", label: "통과" }, "자세한 내용이에요."));
  assert.doesNotMatch(strip, /통과|✓/);
  assert.match(strip, /<span>확인 못 함<\/span>/);
  assert.match(strip, /bg-warn-soft/);
});

test("fix20 켜기/끄기 버튼은 받은 속성(확인·얼림·변경 감지)을 빠짐없이 ActionButton 에 넘긴다(RV11)", () => {
  const seen: Record<string, unknown>[] = [];
  const { PowerActionButton } = load(between(common, "export function PowerActionButton", "/**"), {
    ActionButton: (props: Record<string, unknown>) => { seen.push(props); return null; }, Power: () => null,
  });
  const changed = () => "바뀌었어요";
  const freeze = () => ({ id: "s", status: "active" });
  const confirm = { title: "끌까요?" };
  const onAct = () => Promise.resolve();
  renderToStaticMarkup(h(PowerActionButton, { enabled: true, changed, freeze, confirm, onAct, disabled: false }));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.changed, changed);
  assert.equal(seen[0]!.freeze, freeze);
  assert.equal(seen[0]!.confirm, confirm);
  assert.equal(seen[0]!.onAct, onAct);
  assert.equal(seen[0]!.variant, "outline");
  assert.equal(seen[0]!.size, "sm");
});

test("fix20 행동 칸은 최소 폭이고 시각 없는 줄도 같은 목록의 시각 칸 자리를 둔다", () => {
  const css = ui("index.css");
  // 최소 폭이되 줄 폭을 넘지 않는다(RV11b - 360px 실행 환경)
  assert.match(css, /\[data-list-row-action\] \{\s*min-width: min\(var\(--list-row-action-width, 7rem\), 100%\);\s*\}/);
  assert.doesNotMatch(css, /\[data-list-row-action\] \{\s*width:/);
  assert.match(css, /\[data-list-rows\]:has\(\[data-list-row-time\]:not\(:empty\)\) \[data-list-row-time\]:empty \{\s*display: inline-block;\s*min-width: 4\.5rem;/);
  const withTime = renderToStaticMarkup(h(ListRow, { title: "가", badges: "표지", time: "방금" }));
  const noTime = renderToStaticMarkup(h(ListRow, { title: "나", badges: "표지" }));
  // 시각 칸과 빈 칸은 같은 rem 폭이다(ch 는 글자 크기를 따라 달라진다 - RV11b)
  assert.match(withTime, /<span data-list-row-time="" class="[^"]*min-w-\[4\.5rem\][^"]*">방금<\/span>/);
  assert.doesNotMatch(css, /data-list-row-time[^}]*\dch/);
  assert.match(noTime, /<span data-list-row-time="" aria-hidden="true"><\/span>/);
});

test("X19 X2 행동이 비어도 같은 칸을 두고 여러 줄의 오른쪽 묶음은 첫 줄에 맞춘다", () => {
  const row = { title: "긴 제목", meta: "덧붙임", badges: "검토 중", time: "방금", wrapTitle: true };
  const plainRow = renderToStaticMarkup(h(ListRow, row));
  const actionRow = renderToStaticMarkup(h(ListRow, { ...row, action: h("button", null, "열기") }));
  const slot = /<div data-list-row-action="" class="([^"]+)"/;
  assert.ok(slot.test(plainRow));
  assert.equal(slot.exec(plainRow)?.[1], slot.exec(actionRow)?.[1]);
  assert.match(actionRow, /data-list-row="" class="[^"]*items-start/);
  assert.match(plainRow, /sm:flex-wrap sm:items-baseline/);
  assert.match(plainRow, /sm:flex-\[1_1_14rem\]/);
  const css = ui("index.css");
  assert.match(css, /\[data-list-rows\]:has\(.*\[data-list-row-action\]:not\(:empty\)/);
  const heartbeat = ui("pages/heartbeat.tsx");
  assert.match(heartbeat, /wakeDisabledReason[\s\S]*저장소가 없어[\s\S]*disabled[\s\S]*wakeDisabledReason/);
});

test("X19 X3 알림 채널·스킬·정기 점검이 outline Power 버튼을 공유한다", () => {
  for (const page of ["channels", "skills", "heartbeat"]) {
    assert.match(ui(`pages/${page}.tsx`), /<PowerActionButton\b/);
  }
  const toggle = between(common, "export function PowerActionButton", "/**");
  assert.match(toggle, /<ActionButton[^>]*variant="outline"[^>]*size="sm"/);
  assert.match(toggle, /<Power\b/);
  assert.doesNotMatch(toggle, /destructive|\bdanger\b/);
  const skills = ui("pages/skills.tsx");
  assert.match(skills, /<ActionButton \{\.\.\.retire\} size="sm" variant="outline">거두기/);
  const revert = between(skills, '{s.status === "retired" && s.activatedAt !== null && (', "<Undo2");
  assert.match(revert, /variant="outline"/);
});

test("X19 X4 스킬 사유·행동 링크·원값은 떨어져 보이고 계산식은 덧붙임으로 간다", () => {
  const source = ui("pages/skills.tsx");
  const { ReasonLine } = load(between(source, "function ReasonLine(", "function Candidates(") + "\nexport { ReasonLine };", { ...plain, CodeHint, Fragment: React.Fragment });
  const reason = "BUDGET_SPARE: 실행 횟수 한도 직전이라 자동 일을 건너뛰었어요(shop-api 실행 횟수 하루(UTC): 사용 6 + 도는 0 / 6) - 남은 자리는 사람이 시작하는 위임에 남겨 둬요";
  const budget = renderToStaticMarkup(h(ReasonLine, { reason, projectId: "shop-api" }));
  assert.doesNotMatch(budget.replace(/<[^>]*>/g, ""), /둬요예산|예산 보기BUDGET_SPARE/);
  assert.match(budget, /gap-x-2/);
  assert.match(budget, /남겨 둬요<\/span> <a[^>]+href="#\/budget"[^>]*>예산 보기<\/a> <span[^>]*>BUDGET_SPARE<\/span>/);
  assert.match(budget, /BUDGET_SPARE<\/span><\/span><span[^>]*>shop-api 실행 횟수 하루\(UTC\): 사용 6 \+ 도는 0 \/ 6/);
  // 모델이 보고한 이유 글은 화면이 고쳐 쓰지 않는다 - 시험용 모델의 글은 원본(src/brains/fake.ts)이 해요체다(메인 통합)
  assert.match(readFileSync(new URL("../../src/brains/fake.ts", import.meta.url), "utf8"), /emptyRun\("failed", "시험용 모델이 실패를 보고했어요"\)/);
  assert.doesNotMatch(ui("lib/plain.ts"), /보고했다/);
  const failed = renderToStaticMarkup(h(ReasonLine, { reason: "모델 결과가 완료가 아니에요(failed): 시험용 모델이 실패를 보고했어요" }));
  assert.match(failed, /모델이 요약을 끝내지 못했어요\. 시험용 모델이 실패를 보고했어요/);
  assert.match(failed, /title="[^"]*"[^>]*>failed<\/span>/);
  assert.doesNotMatch(failed, /\(failed\)|보고했다/);
  assert.match(source, /<ListRow[^\n]*className="[^"]*list-row-stack-sm[^"]*"[^\n]*title=\{s\.name\}/);
});

test("X19 X5 상세 화면 구역 행동과 실행 환경의 엔진 바꾸기는 보조 버튼이다", () => {
  assert.match(ui("pages/repo.tsx"), /<DeployPanel[^>]*actionVariant="outline"/);
  assert.match(ui("pages/approvals.tsx"), /<ActionButton variant="outline" className="mt-4"/);
  assert.match(ui("pages/exec.tsx"), /<ActionButton\s+size="sm"\s+variant="outline"\s+className="rounded-md"/);
  assert.match(ui("index.css"), /\.secondary-actions \[data-slot="button"\]\[data-variant="default"\]/);
});
