// ORB-325 — UAT46 화면 틀: 보기 전용·결정 계정 하트비트 머리 무너짐(Major) 외 좁은 폭 넘침·잘림·이유 줄 자리. 고친 것을 되돌리면 이 단언들이 실패한다.
// 11번(SKILL.md 미리보기 인라인 코드)은 그리기 시험이 있는 orb208-prose.test.ts 에.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runHeadWraps } from "../../ui/src/lib/run-text.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** FormActions 를 여는 줄부터 닫는 줄까지 — 그 안에 단추와 이유 줄이 같이 있어야 이유가 단추 줄 아래 오른쪽에 온다. */
const formActionsAround = (src: string, needle: string): string => {
  const at = src.indexOf(needle);
  assert.ok(at >= 0, `찾지 못함: ${needle}`);
  const open = src.lastIndexOf("<FormActions", at);
  const close = src.indexOf("</FormActions>", at);
  assert.ok(open >= 0 && close > at, `${needle} 이 FormActions 안에 없다`);
  assert.equal(src.lastIndexOf("</FormActions>", at) < open, true, `${needle} 이 FormActions 밖에 있다`);
  return src.slice(open, close);
};
const pageHeader = (): string => {
  const c = ui("components/common.tsx");
  return c.slice(c.indexOf("export function PageHeader"), c.indexOf("export function Section"));
};

test("ORB-325 1(Major) 머리 단추 묶음은 폭 상한 안에서 접힌다 - 꺼진 이유 줄 길이만큼 넓어져 제목·부제를 5px 로 누르지 않는다", () => {
  const head = pageHeader();
  const actions = /\{actions && <div className="([^"]*)">\{actions\}<\/div>\}/.exec(head);
  assert.ok(actions, "머리 단추 묶음을 찾지 못했다");
  // 폭 상한이 없으면 shrink-0 묶음이 이유 줄(p)의 한 줄 길이만큼 넓어진다 — viewer 하트비트에서 제목이 '하/트/비/트'
  assert.match(actions[1]!, /(^| )lg:max-w-\[min\(36rem,60%\)\]( |$)/, "단추 묶음에 폭 상한이 없다");
  // 제목 칸은 남은 폭을 다 쓴다(묶음이 상한까지 넓어도 제목은 45% 이상)
  assert.match(head, /<div className="flex min-w-0 items-start gap-4 lg:flex-1">\n\s*\{icon\}/, "제목 칸이 남은 폭을 차지하지 않는다");
});

test("ORB-325 1·10 머리 바로 아래 이유 줄(p)은 단추들 아래 오른쪽 한 줄 - 이슈 화면 「새 이슈」 이유가 부제를 세 줄로 누르지 않는다", () => {
  const head = pageHeader();
  const actions = /\{actions && <div className="([^"]*)">\{actions\}<\/div>\}/.exec(head)!;
  for (const cls of ["[&>p]:order-last", "[&>p]:basis-full", "[&>p]:text-right", "justify-end"]) assert.ok(actions[1]!.split(" ").includes(cls), `머리 묶음에 ${cls} 가 없다`);
  // 일감 화면: 이유 줄이 머리 단추 묶음의 바로 아래 자식(위 규칙이 닿는 자리)
  const w = ui("pages/work.tsx");
  assert.match(w, /<Plus \/> 새 이슈\n\s*<\/Button>\n[^\n]*\n\s*<Why id="work-new-why" why=\{dir\.projects\.length === 0 \? WORK_NEED_PROJECT\.why : null\} \/>\n\s*<\/>/);
  // 일감 부제의 가운뎃점 덩어리는 한 줄 — 둘째 줄이 '·끝내요.'로 시작하지 않게(묶음 때 실제 1280 화면에서 확인, break-keep 은 '·' 앞 꺾기를 못 막음)
  assert.match(ui("pages/work.tsx"), /description="이슈를 만들고, 에이전트에게 맡기고, 진행을 봐요\."/);
  // 하트비트: 머리 단추와 이유는 FormActions 한 묶음(ORB-316 persons 3) — 그 묶음이 폭 상한 안에 든다
  formActionsAround(ui("pages/heartbeat.tsx"), "<CalendarClock /> 점검 추가");
});

test("ORB-325 2 홈 요약 숫자: 좁은 폭(세 칸 격자)에서도 칸 테두리 안에 - 이름은 짧게, 칸은 글 길이만큼 넓어지지 않는다", () => {
  // ORB-363: 요약 칩(SummaryPill)이 숫자(Stat) 셋으로 바뀌었다. 뜻은 같다 - 좁은 폭에서 이름·덧붙임이 칸 밖으로 넘치지 않는다.
  const h = ui("pages/home.tsx");
  const stat = h.slice(h.indexOf("function StatFilter"), h.indexOf("/** 모니터링이 만든 이슈"));
  assert.match(stat, /<div onClickCapture=\{go\} className=\{cn\("min-w-0 rounded-lg sm:w-44"/, "칸(격자 칸)이 글 길이만큼 넓어진다");
  assert.match(h, /<div className="-mt-3 grid grid-cols-3 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="기다리는 일 요약">/);
  assert.doesNotMatch(h, /label=\{`[^`]*\$\{/, "숫자 이름에 수를 이어 붙인 긴 글('막힘·미확인 항목 15 · 알림 55')이 남았다");
  // 덧붙임(hint)은 Stat 이 한 줄 말줄임 + title 로 그린다(공용 부품)
  assert.match(ui("components/common.tsx"), /<span className="min-w-0 truncate text-xs text-subtle-foreground" title=\{typeof hint === "string" \? hint : undefined\}>\{hint\}<\/span>/);
});

test("ORB-325 3 실행 기록 보류·실패 줄: 이유 문장은 말줄임으로 자르지 않고 접어서 다 보인다(곁의 코드 표지에 밀려 9px 가 되지 않게)", () => {
  assert.equal(runHeadWraps({ status: "held" }), true);
  assert.equal(runHeadWraps({ status: "failed" }), true);
  assert.equal(runHeadWraps({ status: "cancelled" }), true);
  assert.equal(runHeadWraps({ status: "succeeded" }), false, "성공 줄의 긴 요약은 한 줄 말줄임 그대로");
  assert.equal(runHeadWraps({ status: "running" }), false);
  const r = ui("pages/runs.tsx");
  assert.match(r, /const wrap = runHeadWraps\(r\);/);
  assert.match(r, /<span className=\{wrap \? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0\.5" : "flex min-w-0 items-center gap-2"\}>/);
  assert.match(r, /<span className=\{wrap \? "min-w-0 flex-\[1_1_12rem\] break-keep text-sm text-muted-foreground \[overflow-wrap:anywhere\]" : "truncate text-sm text-muted-foreground"\} title=\{wrap \? undefined : text\}>/);
  assert.doesNotMatch(r, /<span className="truncate text-sm text-muted-foreground" title=\{(?:line\.)?text\}>/, "모든 줄을 말줄임 - 보류 이유가 '예' 한 글자로");
});

test("ORB-325 4·5 예산 사건 줄: 이름·지표를 말줄임으로 자르지 않는다('uat-budg…'·'전체 · 실…') - 좁으면 다음 줄로", () => {
  const b = ui("pages/budget.tsx");
  const row = b.slice(b.indexOf('<ListGroup aria-label="예산 멈춤 기록"'), b.indexOf('<Section title="이번 달 합계"'));
  assert.match(row, /<ListRow key=\{i\.id\} wrapTitle/);
  assert.match(row, /title=\{`\$\{i\.scopeName\}\$\{i\.metric \? ` · \$\{METRIC\[i\.metric\]\}` : ""\}`\}/);
  assert.doesNotMatch(row, /truncate/, "사건 이름 칸이 다시 말줄임");
});

test("ORB-325 6 SI/SM 공수 탭: 꺼진 「확정 카드 받기」 이유는 단추 아래 오른쪽(FormActions) - 왼쪽 거르기 칸 아래가 아니다", () => {
  const s = ui("pages/sism.tsx");
  const box = formActionsAround(s, "<Receipt /> 확정 카드 받기");
  assert.match(box, /^<FormActions className="ml-auto">\n\s*<ActionButton\n\s*size="sm"\n\s*className="rounded-md"\n\s*disabled=\{confirmWhy !== null\}\n\s*disabledReason=\{confirmWhy\}/);
});

test("ORB-325 7 에이전트 만들기 '설명해서 만들기' 탭: 꺼진 「대화 시작」 이유는 단추 아래 오른쪽(양식 탭과 같은 FormActions)", () => {
  const a = ui("components/agent-builder.tsx");
  const box = formActionsAround(a, "대화 시작\n");
  assert.match(box, /disabledReason=\{text\.trim\(\) === "" \? "어떤 에이전트가 필요한지 적으면 시작할 수 있어요" : "대화할 모델을 골라 주세요"\}/);
  assert.doesNotMatch(a, /<div className="flex flex-wrap items-center justify-end gap-2">\n\s*<ActionButton className="rounded-full px-5"/, "이유 줄이 text-align start 로 창 왼쪽 끝에");
});

test("ORB-325 8 실행 환경 '새 장소' 양식: 340px 곁 칸에서 한 열 - 이미지·docker context 예시 글이 잘리지 않는다", () => {
  const e = ui("pages/exec.tsx");
  const add = e.slice(e.indexOf("function AddLocation"), e.indexOf("export function ExecPage"));
  assert.doesNotMatch(e, /lg:grid-cols-\[minmax\(0,1fr\)_340px\]/, "만들기 양식은 목록 아래 전체 폭이어야 한다");
  assert.match(e, /adding && <Section variant="boxed" title="새 장소" id="new-location"/);
  assert.equal((add.match(/<SpecForm\n/g) ?? []).length, 2);
  assert.doesNotMatch(add, /columns=\{2\}/, "곁 칸에서 두 열 - 칸이 140px 로 좁아 예시가 잘린다");
});

test("ORB-325 8·9 고정폭 입력칸의 한국어 자리표시 글은 비례 글꼴 - 고정폭은 값(id·번호·주소)에만", () => {
  assert.match(ui("components/spec-form.tsx"), /className=\{cn\(f\.mono && "font-mono text-\[13px\] placeholder:font-sans"\)\}/);
  const hc = ui("components/host-changes.tsx");
  assert.match(hc, /placeholder=\{kind === "github" \? "번호\(#7\) 또는 PR 주소" : "번호\(!3\) 또는 MR 주소"\} className="h-8 font-mono text-xs placeholder:font-sans" \/>/);
});

test("ORB-325 댓글 1 하트비트 머리(1440 viewer·approver): 이유 줄 두 개가 묶음을 넓혀 부제를 230px 기둥으로 접지 않는다 - 머리 템플릿의 폭 상한이 하트비트 머리에 닿는다", () => {
  const h = ui("pages/heartbeat.tsx");
  // 하트비트는 머리 단추·이유를 PageHeader actions 로 넘긴다(따로 만든 머리가 아니다) — 그래서 위 1번 폭 상한이 그대로 듣는다
  const head = h.slice(h.indexOf("<PageHeader\n        title=\"하트비트\""), h.indexOf("<EstopPanel"));
  assert.ok(head.length > 0, "하트비트 머리가 PageHeader 가 아니다");
  assert.match(head, /actions=\{\n[^\n]*\n\s*<FormActions>/);
  assert.match(pageHeader(), /lg:max-w-\[min\(36rem,60%\)\]/);
});

test("ORB-325 댓글 2 모델 화면 머리 「모델 추가」 꺼진 이유: 본문 왼쪽 끝이 아니라 머리 단추 아래 오른쪽(이유 줄 자리), 단추가 그 줄을 가리킨다", () => {
  const b = ui("pages/brains.tsx");
  assert.doesNotMatch(b, /\{!owner && <p className="text-xs text-muted-foreground">\{OWNER_ONLY_REASON\}<\/p>\}/, "이유가 머리 밖 본문 왼쪽 끝에");
  assert.match(b, /onClick=\{\(\) => openCreate\("brain"\)\} aria-describedby=\{owner \? undefined : "brain-add-why"\}>\n\s*<Plus \/> 모델 추가\n\s*<\/Button>\n\s*<Why id="brain-add-why" why=\{owner \? null : OWNER_ONLY_REASON\} \/>\n\s*<\/>\n\s*\}\n\s*\/>/);
});
