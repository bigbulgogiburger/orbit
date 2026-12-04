// 예행 측정(p1)과 3차 뒤 델타 리뷰에서 고친 것의 고정(ORB-362~370) - 통과를 막던 것과 그 뿌리.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { ROLE } from "../../ui/src/lib/labels.ts";
import { templateStage } from "../../ui/src/lib/observe.ts";
import { ROLE_DOES, ROLE_USE } from "../../ui/src/lib/setup.ts";

const SRC = new URL("../../ui/src/", import.meta.url);
const ui = (p: string): string => readFileSync(new URL(p, SRC), "utf8").replaceAll("\r\n", "\n");

test("역할 선택지: 고르기 전에도 뜻이 보인다 - 이름 + 쓰임 한마디, 역할마다 다르고 영어 원값은 섞이지 않는다", () => {
  assert.deepEqual(Object.keys(ROLE_USE), Object.keys(ROLE), "역할마다 쓰임 한마디가 있어야 한다(빠지면 그 선택지만 이름뿐이다)");
  for (const [k, use] of Object.entries(ROLE_USE)) {
    const label = `${ROLE[k]} - ${use}`;
    assert.ok(use.length >= 4, `${k}: 뜻이 없다 - ${label}`);
    assert.doesNotMatch(label, new RegExp(k), `${k}: 영어 원값`);
    assert.doesNotMatch(label, /—/);
    // 좁은 화면(360)의 고르기 상자에 들어가게 짧게
    assert.ok(label.length <= 20, `${k}: 너무 길다(${label.length}자) - ${label}`);
    assert.ok(ROLE_DOES[k], `${k}: 고른 뒤 설명이 없다`);
  }
  assert.equal(new Set(Object.values(ROLE_USE)).size, Object.keys(ROLE).length);
  // 담당은 이슈를 나눠 주지 않는다(직속이 맡은 이슈를 그 에이전트가 하게 할 뿐) - 선택지 글도 지어내지 않는다
  assert.doesNotMatch(ROLE_USE.lead!, /나눠|나누/);
  // 이름은 labels 의 ROLE 한 곳에서, 쓰임만 뒤에 붙인다
  assert.match(ui("components/create-dialogs.tsx"), /options: Object\.entries\(ROLE\)\.map\(\(\[k, name\]\): \[string, string\] => \[k, ROLE_USE\[k\] \? `\$\{name\} - \$\{ROLE_USE\[k\]\}` : name\]\), value: role, pick: \(v\) => <RoleHelp role=\{v\} \/>/);
});

test("배포 칸: 읽는 중에도 칸 제목과 읽는 중이라는 말이 먼저 보인다 - 읽을 수 없는 사람에게는 칸이 없다", () => {
  const d = ui("components/deploy.tsx");
  assert.match(d, /if\(!q\.data\)return readable!==false\?<Section id="deploy-panel" title=\{settings\?"배포 대상":"배포"\}[^]*?\{q\.error&&!q\.reloading\?<ErrorState error=\{q\.error\} onRetry=\{q\.reload\}\/>:<p role="status"[^>]*>\{q\.slow\?TARGETS_SLOW:"배포 대상을 읽는 중이에요…"\}<\/p>\}\s*<\/Section>:null;/);
  assert.doesNotMatch(d, /if\(!q\.data\)return null;/, "읽는 동안 배포 칸이 통째로 없다");
  // 읽기 실패는 여전히 그 말이 먼저다(읽는 중으로 숨기지 않는다)
  const firstReadError = d.indexOf("if(q.error instanceof ApiError&&[401,403,404].includes(q.error.status))");
  assert.ok(firstReadError >= 0 && firstReadError < d.indexOf("if(!q.data)return readable!==false?"));
});

test("결정 화면: merge 를 방금 끝냈으면 판정을 다시 읽기 전에도 맨 위 띠가 옛 [merge 하기]를 보이지 않는다 - 표시만, 서버가 성공으로 답한 것만", () => {
  const r = ui("pages/repo.tsx");
  const g = ui("components/merge-gate.tsx");
  // 성공한 merge 요청의 after 에서만 알린다(거절은 guard 가 던져 after 에 오지 않는다)
  assert.match(g, /after=\{\(r\) => \{\n\s*setLast\(r\);\n\s*onMerged\?\.\(r\);\n\s*refresh\(\);\n\s*\}\}/);
  assert.equal((g.match(/onMerged\?\.\(/g) ?? []).length, 1, "merge 가 아닌 곳에서 끝났다고 알린다");
  assert.match(r, /onMerged=\{rememberMerge\} settling=\{settling\}/);
  assert.match(r, /if \(gate\.data\?\.gateHash === r\.gateHash && gate\.data\.targetRef === r\.targetRef\) setMergedNow\(\{ before: gate\.data, until: Date\.now\(\) \+ MERGED_NOW_MS \}\)/);
  assert.match(r, /const matchedGate = gateForCard\(gateRead\.data, cardView\);\s+const gate = \{\s+\.\.\.gateRead,\s+data: matchedGate,/);
  assert.match(r, /const settling = !!v && merged === null && gate\.error === null && mergedNow !== null &&\s+keepMergedNow\(mergedNow, gate\.data, Date\.now\(\)\)/);
  assert.match(r, /: settling \? null\s+: mergeReady && !ownsDecision \?/, "끝난 merge 의 버튼이 띠에 남는다");
  assert.match(r, /: settling \? "merge 했어요\. 화면을 새로 읽고 있어요\." : merged \?/);
  assert.match(r, /: settling \? "merge 됨" : gate\.error \? "확인 못 함" : merged \? "merge 됨"/);
  assert.match(r, /const approved = isEffective\(latest\) && latest\?\.answer === "approve"/);
  assert.match(ui("lib/merge-gate.ts"), /return !refreshing && !settling && g\?\.evidence\?\.decision\?\.effective === true && canMerge\(g\)/);
});

test("결정 화면: 위임 후보의 범위면 그 이슈 이름을 머리에 보인다(서버가 카드와 함께 준다) · 범위 안내는 위임 변경도 말한다", () => {
  const r = ui("pages/repo.tsx");
  assert.match(r, /const asked = c\.work \?\? null;/);
  // ORB-524: 이슈 제목은 화면에서만 자리표를 접어 보인다(collapseWorkTitle) - 링크 · 자리는 그대로
  assert.match(r, /description=\{v \? <>\{asked && <><a href=[^>]*>\{collapseWorkTitle\(asked\.title\)\}<\/a> · <\/>\}\{changeTotals === "failed" \? "파일 확인 못 함"/);
  assert.match(r, /<Why why="[^"]*두 커밋은 카드를 연 곳에서 정해져요\. 위임 변경, 하트비트가 본 새 커밋, 트래커의 바깥 변경\(PR·MR\) 중 하나예요\./);
});

test("실행 기록·하트비트·설정·첫 세팅: 같은 상태는 같은 이름으로, 줄이면서 사실을 빼지 않는다", () => {
  // 격리가 약한 실행의 줄 표지는 머리 띠·모델 화면과 같은 말('격리 약함') - '격리 아님'은 실행 장소 판정에 쓰는 다른 말이다
  const runs = ui("pages/runs.tsx");
  assert.match(runs, /<Tone key=\{warning\} tone="warn"><span aria-hidden="true">▲<\/span> 격리 약함 · \{roles\.join\("·"\)\}/);
  assert.doesNotMatch(runs, /격리 아님/);
  // 쉬는 시각은 도는 중이어도 줄에 쓴다(풍선말에만 두지 않는다)
  const h = ui("pages/heartbeat.tsx");
  assert.match(h, /const coolText = cooling \? `\$\{absTime\(c\.cooldownUntil!\)\}까지 쉬는 중` : "";/);
  assert.match(h, /도는 중\$\{c\.strikes > 0 \? ` · 연속 실패 \$\{c\.strikes\}` : ""\}\$\{cooling \? ` · \$\{coolText\}` : ""\}`/);
  // ORB-511 R17: 줄 글은 runText 로 모아 줄(<span>{runText}</span>)과 전체 글 title 에 같이 쓴다
  assert.match(h, /: cooling \? coolText : "실행 중인 일 없음";\n[\s\S]*<span>\{runText\}<\/span>/);
  assert.doesNotMatch(h, /title=\{c\.cooldownUntil/, "쉬는 시각이 풍선말에만 있다");
  // 결정 권한 안내: 프로젝트의 owner·approver 가 답한다는 사실을 '보통'으로 흐리지 않는다
  const s = ui("pages/settings.tsx");
  assert.match(s, /프로젝트의 결정은 그 프로젝트의 owner·approver 도 답할 수 있어요\. 승인 카드는 카드의 '답할 수 있는 사람'에 적힌 사람만 답해요\./);
  // 첫 세팅: 한도 칸의 단위(번)가 칸 곁에 있다 · 확인 일부 못 함의 이유는 결과를 정한 마지막 확인에서 · 다음에 누를 것을 말한다
  const f = ui("components/first-setup.tsx");
  assert.match(f, /\{\.\.\.fieldAria\("setup-budget-limit", \{ help: true, error: budgetLimitInvalid\(limit\), required: true \}\)\} \/><span className="text-sm text-muted-foreground">회<\/span><\/span>/);
  assert.match(f, /\[\.\.\.\(p\?\.checks \?\? \[\]\)\]\.reverse\(\)\.find\(\(c\) => c\.level === "warn"\)\?\.message/);
  assert.match(f, /\{why\}\{probeUnchecked\(p\) && " - 다음 칸으로 가도 돼요\. 다시 보려면 잠시 뒤 「연결 확인」을 눌러 주세요\."\}/);
  assert.match(f, /p\?\.status === "pass" \? "연결을 확인했어요"/, "연결 확인의 끝 알림이 무슨 요청인지 말하지 않는다");
});

// 보이는 칸 이름과 낭독 이름이 갈리지 않게 - 글자 몇 개가 없는지가 아니라 규칙 자체를 전체 소스에서 본다(델타 리뷰 TESTS-4).
/** JSX 여는 태그 하나(이름부터 그 태그를 닫는 '>' 까지)를 중괄호 깊이를 세며 자른다 - 화살표 함수의 '=>' 나 비교의 '>' 에서 멈추지 않는다. */
function jsxOpenTags(src: string, names: readonly string[]): { at: number; tag: string }[] {
  const out: { at: number; tag: string }[] = [];
  const re = new RegExp("<(?:" + names.join("|") + ")(?![\\w.])", "g");
  for (let m = re.exec(src); m !== null; m = re.exec(src)) {
    let depth = 0, quote = "", i = m.index;
    for (; i < src.length; i++) {
      const ch = src[i]!;
      if (quote !== "") { if (ch === quote) quote = ""; continue; }
      if (depth === 0 && ch === '"') { quote = ch; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    out.push({ at: m.index, tag: src.slice(m.index, i + 1) });
  }
  return out;
}
function labelClashes(src: string): { clashes: { label: string; aria: string }[]; fields: number; dynamic: number } {
  const clashes: { label: string; aria: string }[] = [];
  let fields = 0, dynamic = 0;
  for (const { at, tag } of jsxOpenTags(src, ["Field"])) {
    const end = src.indexOf("</Field>", at);
    if (end < 0) continue;
    fields++;
    const label = /\slabel=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(tag);
    const body = src.slice(at, end);
    // 식으로 준 이름은 글자로 비교할 수 없다 - 그런 칸에는 aria-label 을 또 주지 않는다(보이는 이름이 곧 낭독 이름)
    if (!label) {
      dynamic++;
      const any = /aria-label=(?:"[^"]*"|\{[^}]*\})/.exec(body);
      if (any) clashes.push({ label: "(식으로 준 이름)", aria: any[0] });
      continue;
    }
    const aria = /aria-label=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(body);
    if (!aria) {
      // 식으로 준 낭독 이름(aria-label={변수})은 글자로 비교할 수 없다 - 건너뛰지 않고 올린다(식으로 준 칸 이름과 같은 규칙)
      const expr = /aria-label=\{[^}]*\}/.exec(body);
      if (expr) clashes.push({ label: label[1] ?? label[2]!, aria: expr[0] });
      continue;
    }
    const l = label[1] ?? label[2]!, a = aria[1] ?? aria[2]!;
    // 줄마다 가르거나 단위를 붙인 이름은 보이는 이름을 그대로 품으면 된다(음성 조작으로 보이는 이름을 불러도 닿는다)
    if (!a.includes(l)) clashes.push({ label: l, aria: a });
  }
  return { clashes, fields, dynamic };
}
// 의도한 예외 - 이유와 함께. 줄마다 하나씩 있는 고르기 상자라 칸 이름은 눈에서 숨기고(sr-only) 낭독 이름에 그 줄의 프로젝트 이름을 넣는다.
const CLASH_OK: Readonly<Record<string, readonly string[]>> = { "pages/exec.tsx": ["바꿀 실행 환경"] };
test("칸 이름: 보이는 칸 이름(Field label)을 품지 않는 aria-label 을 또 주지 않는다 - 전체 화면 소스", () => {
  assert.deepEqual(labelClashes('<Field label="가" htmlFor="x"><Input aria-label="나" /></Field>').clashes, [{ label: "가", aria: "나" }], "약하게 만든 사본이 걸리지 않는다");
  assert.deepEqual(labelClashes('<Field key="k" htmlFor="x" label="가"><Input aria-label="나" /></Field>').clashes, [{ label: "가", aria: "나" }], "label 이 첫 속성이 아닌 칸을 건너뛴다");
  assert.deepEqual(labelClashes('<Field label="가" htmlFor="x"><Input aria-label="가(%)" /></Field><Field label="다" htmlFor="y"><Input /></Field>').clashes, []);
  assert.deepEqual(labelClashes('<Field label={name} htmlFor="x" help={a > b ? <b>가</b> : null}><Input aria-label="나" /></Field>'), { clashes: [{ label: "(식으로 준 이름)", aria: 'aria-label="나"' }], fields: 1, dynamic: 1 }, "식으로 이름을 준 칸의 aria-label 을 건너뛴다");
  assert.deepEqual(labelClashes('<Field label={name} htmlFor="x"><Input {...fieldAria("x")} /></Field>'), { clashes: [], fields: 1, dynamic: 1 });
  assert.deepEqual(labelClashes('<Field label="가" htmlFor="x"><Input aria-label={n} /></Field>').clashes, [{ label: "가", aria: "aria-label={n}" }], "글자로 준 칸 이름 아래의 식 aria-label 을 건너뛴다");
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(".tsx"));
  assert.ok(files.length > 40, "화면 소스를 찾지 못했다");
  let fields = 0, dynamic = 0;
  for (const f of files) {
    const r = labelClashes(ui(f));
    fields += r.fields;
    dynamic += r.dynamic;
    const bad = r.clashes.filter((c) => !(CLASH_OK[f] ?? []).includes(c.label));
    assert.deepEqual(bad, [], `${f}: 보이는 칸 이름과 다른 aria-label`);
  }
  assert.ok(fields > 60, `Field 를 ${fields}개만 봤다`);
  // 식으로 이름을 준 칸도 실제로 읽었다(위 고리에서 그 안의 aria-label 을 봤다) - 하나도 못 읽으면 훑기가 고장 난 것
  assert.ok(dynamic >= 5, `식으로 이름을 준 Field 를 ${dynamic}개만 봤다`);
  // 예외 목록은 실제로 있는 자리만 가리킨다(지워진 예외가 남아 새 위반을 가리지 않게)
  for (const [f, labels] of Object.entries(CLASH_OK)) for (const l of labels) assert.ok(labelClashes(ui(f)).clashes.some((c) => c.label === l), `${f}: 예외 '${l}' 가 더는 없다`);
});

test("모니터링 템플릿 단계: 켜진 템플릿의 문장을 값으로 본다 - 조사는 버전 숫자에 맞춰 고른다(델타 리뷰 TESTS-5)", () => {
  const t = (version: number) => ({ id: `t${version}`, version, status: "enabled", hash: "h", test: null }) as unknown as Parameters<typeof templateStage>[0][number];
  assert.deepEqual({ ...templateStage([t(3)]) }, { tone: "ok", label: "정기 읽기 켜짐", text: "v3으로 정기적으로 읽어요." });
  assert.equal(templateStage([t(2)]).text, "v2로 정기적으로 읽어요.");
  assert.equal(templateStage([t(1)]).text, "v1로 정기적으로 읽어요.");
  assert.equal(templateStage([]).label, "템플릿 없음");
});

// 마감 검토(사진)에서 본 공용 틀의 뿌리: 기호만 혼자 한 줄에 남던 것 · 긴 제목이 덧붙임을 폭 0 으로 누르던 것 · 상자 안 상자 · 겹친 머리 여백.
const tsxFiles = (): string[] => (readdirSync(SRC, { recursive: true }) as string[]).map((p) => p.replaceAll("\\", "/")).filter((p) => p.endsWith(".tsx"));

test("목록 줄 틀: 앞 기호와 글은 한 묶음이고 한 줄 줄은 제목이 먼저 - 칩이 여럿인 실행 줄은 두 줄 줄", () => {
  const c = ui("components/common.tsx");
  const row = c.slice(c.indexOf("export function ListRow"));
  // 묶음(기호 + 글)이 줄의 한 조각이고 12rem 을 못 얻으면 묶음째 내려간다
  assert.match(row, /<span className="flex min-w-0 flex-\[1_1_12rem\] items-start gap-x-2\.5">\n\s*\{icon !== undefined && \(/);
  assert.equal(row.split('<span className="flex min-w-0 flex-[1_1_12rem]').length - 1, 1, "기호와 글이 따로 줄을 나눠 가진다");
  assert.doesNotMatch(row, /sm:min-w-\[min\(/, "덧붙임 바닥 폭은 좁은 칸(홈 피드)에서 제목을 더 자른다 - 한 줄 줄은 제목이 먼저");
  assert.match(ui("pages/runs.tsx"), /<ListRow twoLine wrapTitle=\{wrap\} title=/);
  assert.match(ui("pages/budget.tsx"), /<ListRow key=\{i\.id\} wrapTitle twoLine\n/);
});

test("상자 안 목록은 bare, 머리는 아래 여백 없음 - 상자 안 상자와 겹친 여백을 틀에서 막는다", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /<div className=\{cn\(bare \? "min-w-0" : "surface min-w-0 overflow-hidden", className\)\}>/);
  assert.match(ui("pages/goals.tsx"), /<ListGroup bare className="border-t border-border" aria-label=/, "목표 안 이슈 목록이 상자 안 상자");
  const head = c.slice(c.indexOf("export function PageHeader"), c.indexOf("export function Section"));
  assert.doesNotMatch(head, /<header className="[^"]*\bp[by]-\d/, "머리 아래 여백이 화면 틀의 구역 간격과 겹친다");
  // 머리를 쓰는 화면의 바깥 틀은 구역 간격을 갖는다(머리가 여백을 갖지 않으니 틀이 없으면 본문과 붙는다)
  const SPACED = /className="(?:min-w-0 )?space-y-[67](?: min-w-0)?"/;
  // 그 자리 바로 앞에서 열린 태그(머리를 감싼 틀) - 머리는 틀의 첫 자식이다
  const wrapper = (s: string, at: number): string => s.slice(s.lastIndexOf("<", at - 1), at);
  let headers = 0;
  for (const f of tsxFiles().filter((x) => x.startsWith("pages/"))) {
    const s = ui(f);
    for (let j = s.indexOf("<PageHeader"); j >= 0; j = s.indexOf("<PageHeader", j + 1)) {
      headers++;
      if (f === "pages/home.tsx") {
        // 머리와 거르기 칩이 한 묶음이고, 그 묶음과 활동 띠 사이에 구역 간격을 둔다.
        const inner = wrapper(s, j);
        assert.equal(inner.trim(), '<div className="space-y-4">');
        assert.match(wrapper(s, j - inner.length), /^<div className="home-page space-y-6 sm:space-y-7">\s*$/);
        assert.match(s.slice(j), /^<PageHeader\b[^]*?aria-label="홈 거르기"[^]*?<\/div>\s*<\/div>\s*\{showBand && !changed && <LiveBand/);
        continue;
      }
      if (f === "pages/org.tsx" && wrapper(s, j).trim() === "</StatusStrip>}") {
        // 에이전트 상태 재읽기 실패 띠도 머리와 같은 바깥 틀의 간격을 쓴다.
        assert.match(s.slice(0, j), /<div className="space-y-7">\s*\{q\.error && <StatusStrip\b[^\n]*<\/StatusStrip>\}\s*$/);
        continue;
      }
      const held = /const (\w+) = (?:\([^()]*\) => |\()?\s*$/.exec(s.slice(Math.max(0, j - 64), j));
      if (held === null) { assert.match(wrapper(s, j), SPACED, `${f}: 머리를 감싼 틀에 구역 간격이 없다`); continue; }
      // 변수에 담아 여러 갈래에서 쓰는 머리 - 쓰는 자리마다 그 바로 앞의 틀을 본다
      const uses = [...s.matchAll(new RegExp(`\\{${held[1]}(?:\\([^()]*\\))?\\}`, "g"))];
      for (const use of uses) assert.match(wrapper(s, use.index), SPACED, `${f}: ${use[0]} 를 감싼 틀에 구역 간격이 없다`);
      assert.ok(uses.length > 0, `${f}: 머리 변수 ${held[1]} 를 쓰는 곳이 없다`);
    }
  }
  assert.ok(headers >= 20, `머리를 다 못 읽었다: ${headers}`);
  // 음성 대조: 같은 파일의 다른 곳에 space-y 가 있어도 머리를 감싼 틀에 없으면 걸린다
  assert.doesNotMatch(wrapper('<div className="space-y-7"><p/></div><div className="min-w-0"><PageHeader', '<div className="space-y-7"><p/></div><div className="min-w-0">'.length), SPACED);
});

test("조작 부품 모양: 버튼은 알약 모양 없음, 찾기 창 초점 고리는 하나", () => {
  let seen = 0;
  for (const f of tsxFiles()) {
    const s = ui(f);
    for (const { tag } of jsxOpenTags(s, ["Button", "ActionButton"])) {
      seen++;
      assert.doesNotMatch(tag, /rounded-full|rounded-4xl/, `${f}: 알약 모양 버튼 ${tag.slice(0, 80)}`);
    }
  }
  assert.ok(seen > 100, `버튼을 다 못 읽었다: ${seen}`);
  // 음성 대조: 화살표 함수 뒤에 온 className 도 본다(옛 훑기는 '=>' 의 '>' 에서 태그가 끝난 줄 알았다)
  assert.match(jsxOpenTags('<ActionButton onAct={() => go()} className="rounded-full">x</ActionButton>', ["ActionButton"])[0]!.tag, /rounded-full/);
  const cmd = ui("components/ui/command.tsx");
  assert.match(cmd, /has-\[\[data-slot=command-input\]:focus-visible\]:ring-2/);
  assert.doesNotMatch(cmd.slice(cmd.indexOf('data-slot="command-input"')).split("{...props}")[0]!, /focus-visible:ring-2/, "입력 안쪽에도 고리 - 테두리가 두 겹");
});

test("사람 아바타: 작은 원(28px 아래)은 첫 글자만, 한 줄로 고정 - 20px 원에서 두 글자가 세로로 쪼개지지 않는다", () => {
  const m = ui("components/mascot.tsx");
  assert.match(m, /const text = size < 28 \? Array\.from\(full\)\[0\] \?\? "" : full;/);
  const avatar = m.slice(m.indexOf("export function PersonAvatar"));
  assert.match(avatar, /leading-none[^"]*whitespace-nowrap/);
});

test("스킬·목표·예산·실행 환경: 상태 표지는 기호 + 글 + 색, 같은 사실은 한 번만, 목록은 같은 모양", () => {
  const s = ui("pages/skills.tsx");
  assert.match(s, /badges=\{rq && <Tone tone=\{rq\.tone\}><span aria-hidden="true">\{rq\.sym\}<\/span> \{rq\.label\}<\/Tone>\}/);
  for (const k of ["queued", "running", "done", "held", "failed"]) assert.match(s, new RegExp(`${k}: \\{ sym: "[^"]+", label: `), `${k}: 기호 없는 상태 표지`);
  // 실패 이유와 관련 실행은 첫 후보 행 아래에 간격을 두고 표시한다.
  assert.match(s, /reasonGroup\?\.runIds\[0\] === run\.id && <div className="space-y-1 px-3 pb-3 text-xs" data-skill-candidate-reason="">/);
  assert.match(s, /<ReasonLine reason=\{reasonGroup\.reason\} projectId=\{reasonGroup\.projectId\} \/>[\s\S]*?reasonGroup\.runIds\.slice\(1\)\.map/);
  assert.match(s, /shrink-0 items-center gap-1 text-xs whitespace-nowrap text-primary underline/, "카드 링크가 글자마다 줄바꿈된다");
  const g = ui("pages/goals.tsx");
  assert.match(g, /icon=\{<WorkIcon status=\{w\.status\} \/>\} title=\{collapseWorkTitle\(w\.title\)\} badges=\{Object\.hasOwn\(WORK, w\.status\) \? <StateBadge k=\{w\.status\} table=\{WORK\} \/>/, "목표의 이슈 줄이 이슈 목록과 다른 모양");
  assert.equal(g.split("이슈 {g.done}/{g.total}").length - 1, 1, "같은 숫자 줄이 머리와 본문에 두 번");
  assert.match(g, /목표 끝내기/);
  const b = ui("pages/budget.tsx");
  assert.match(b, /<ListRow title=\{p\.scope === "global" \? "모든 프로젝트" : p\.scopeName\} wrapTitle/, "360 폭에서 쓴 양 \/ 한도가 말줄임으로 잘린다");
  const e = ui("pages/exec.tsx");
  assert.match(e, /<ul className="surface divide-y divide-border overflow-hidden"><ToolCard tool="docker"/);
  assert.doesNotMatch(e.slice(e.indexOf("function ToolCard"), e.indexOf("function ToolCard") + 400), /bg-muted/, "상태색 글이 회색 바탕 위");
});

test("에이전트 상세: 실행 줄의 비용 글은 낱말을 겹치지 않고, 설정 양식은 양식 폭 안에 있다", () => {
  const o = ui("pages/org.tsx");
  // '비용' 이름 뒤에 값 '비용 없음'이 붙어 '비용 비용 없음'이 됐다
  assert.match(o, /r\.costStatus === "none" \? COST_STATUS\.none : `비용 \$\{COST_STATUS\[r\.costStatus\] \?\? "확인 못 함"\}`/);
  assert.doesNotMatch(o, /· 비용 \{r\.costUsd != null \? usd\(r\.costUsd\) : COST_STATUS/);
  assert.match(o, /<Section title="설정" variant="boxed">\s*<div className="grid grid-cols-1 [^"]*\blg:grid-cols-2">\s*<ReportsToEditor\b/, "보고 대상 양식은 넓은 화면에서 설정의 첫 칸에 있어야 한다");
  assert.match(o, /<div className="grid min-w-0 gap-2">\n\s*<label htmlFor="agent-reports-to"/, "보고 대상 양식은 그 칸 폭 안에 있어야 한다");
  // ORB-526: 모델 · AI 리뷰 모델은 위쪽 설정과 같은 두 칸 격자(lg 부터) - 448px 상한(max-w-md)으로 반쪽만 쓰지 않는다
  assert.match(o, /pt-3" data-testid="agent-brain-editor"[\s\S]{0,900}?<div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2">\s*<div className="min-w-0 space-y-1\.5">\s*<Field label="모델" htmlFor="agent-brain">/, "모델 칸이 두 칸 격자의 첫 칸이 아니다");
  assert.doesNotMatch(o, /\[&_select\]:max-w-md/, "모델 고르기 상자에 폭 상한이 남았다");
});

test("고르기 상자는 공용 꺾쇠 부품 하나(NativeSelect) - 맨 <select> 는 0곳, 화면마다 바탕·높이·테두리를 따로 적지 않는다", () => {
  // ORB-525: 예전 규칙(맨 select 는 SELECT_CLASS 한 모양)보다 강하다 - 맨 select 자체가 부품 안쪽에만 있다
  assert.doesNotMatch(ui("components/common.tsx"), /\bSELECT_CLASS\b/);
  const n = ui("components/ui/native-select.tsx");
  assert.match(n, /<select\s+data-slot="native-select"[\s\S]*?className="h-8 w-full min-w-0 appearance-none rounded-md border border-input bg-card [^"]*focus-visible:ring-2 focus-visible:ring-ring[^"]*"/);
  let seen = 0;
  for (const f of tsxFiles()) {
    const s = ui(f);
    const bare = [...s.matchAll(/<select[\s>]/g)].length; // 줄바꿈 꼴 · 주석 속 태그 꼴까지
    if (f === "components/ui/native-select.tsx") { assert.equal(bare, 1); continue; }
    assert.equal(bare, 0, `${f}: 맨 select 가 남았다 - NativeSelect 를 써 주세요`);
    assert.doesNotMatch(s, /\bSELECT_CLASS\b/, `${f}: 지운 SELECT_CLASS 를 쓴다`);
    seen += [...s.matchAll(/<NativeSelect\b/g)].length;
  }
  assert.ok(seen >= 15, `고르기 상자를 다 못 읽었다: ${seen}`);
});
