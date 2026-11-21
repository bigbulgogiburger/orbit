// ORB-248 — 화면 배치: 긴 글이 칸·카드 밖으로 넘치지 않고, 머리 단추 자리에 경고가 끼지 않고, 좁은 폭에서 칩·탭이 엇갈리지 않는다.
// 화면 시험은 React 를 띄우지 않고 소스 글자를 읽는다(ui/CLAUDE.md). 긴 AI 지적은 서버가 원문 상한까지 보내는지 진짜 카드·게이트로 잰다.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { readContext } from "../../src/runner/context.ts";
import { assessCard } from "../../src/runner/card.ts";
import { MAX_FINDING_TEXT } from "../../src/runner/review-parse.ts";
import { runReview } from "../../src/runner/review.ts";
import { cardScenario, cleanupAll, tmp, writeAgents } from "../runner/helpers.ts";
import { gateOf, mergeWorld } from "../merge/helpers.ts";
import { cleanup } from "./helpers.ts";

after(cleanupAll);
after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** 띄어쓰기 없는 긴 글(주소 등) — UAT43 에서 308자로 배포 카드가 2729px 까지 늘어났다. */
const LONG_WORD = `https://example.invalid/${"a".repeat(300)}`;
/** 240자를 훌쩍 넘는 AI 지적(낱말 사이 띄어쓰기 있음). 끝 표식이 잘리지 않고 오는지 본다. */
const LONG_FINDING = `${"이 함수는 입력을 검사하지 않고 그대로 씁니다. ".repeat(30)}끝표식`;

test("ORB-248 긴 글 넘침: textarea 가 가장 긴 낱말만큼 넓어지지 않는다(min-w-0 · overflow-wrap:anywhere)", () => {
  const t = ui("components/ui/textarea.tsx");
  assert.match(t, /field-sizing-content/, "field-sizing-content 를 뺐다면 이 시험의 전제를 다시 보라");
  assert.match(t, /\bmin-w-0\b/);
  assert.match(t, /\[overflow-wrap:anywhere\]/);
  // 배포 카드 받기의 이유·증거 칸이 그 Textarea 를 쓴다(직접 <textarea> 로 바꾸면 위 고침이 빠진다)
  const d = ui("components/deploy.tsx");
  assert.match(d, /<Field label="배포 이유" htmlFor=\{id\+"reason"\}[^]*?<Textarea /);
  assert.equal(/<textarea\b/.test(d), false);
  assert.ok(LONG_WORD.length > 300);
});

test("ORB-248 모니터링 머리: 소스 추가의 경고는 머리 단추 자리(actions)가 아니라 머리 아래 본문에", () => {
  const o = ui("pages/observe.tsx");
  const add = o.slice(o.indexOf("function AddSource("), o.indexOf("export function ObservePage"));
  assert.ok(add.length > 0);
  // 창(Dialog) 안의 안내는 괜찮다 — 창 밖(머리 단추 자리)에 그리는 것만 막는다
  const outside = add.slice(add.lastIndexOf("return (\n    <>"), add.indexOf("<Dialog open"));
  assert.ok(outside.includes("소스 추가</Button>"), "창 밖 부분을 찾지 못했다");
  assert.equal(/<Notice\b/.test(outside), false, "AddSource 가 창 밖 Notice 를 직접 그린다 - PageHeader actions 안에서 제목을 세로로 쪼갠다");
  for (const what of ["인증 저장 실패", "서버 지문은 저장하지 않았어요", "서버 지문을 받지 못했어요"]) {
    assert.match(add, new RegExp(`onNotice\\(\`소스는 만들었어요\\. ${what}`), what);
  }
  const page = o.slice(o.indexOf("export function ObservePage"));
  const header = page.slice(page.indexOf("<PageHeader"), page.indexOf("/>", page.indexOf("onNotice={setAddNotice}")) + 2);
  assert.match(header, /onNotice=\{setAddNotice\}/);
  assert.equal(/Notice tone/.test(header), false);
  assert.match(page, /onNotice=\{setAddNotice\} \/> : undefined\}\n\s*\/>\n\s*\{addNotice && <Notice tone="warn">\{addNotice\}<\/Notice>\}/);
});

test("ORB-248 탭 줄: 홈·SI/SM·실행 환경은 막대 안에서 줄을 바꾼다(높이 고정 h-9 를 풀고 탭은 줄지 않음)", () => {
  const c = ui("components/common.tsx");
  const wrap = /export const WRAP_TABS =\s*"([^"]+)"/.exec(c)?.[1] ?? "";
  for (const cls of ["group-data-horizontal/tabs:h-auto", "flex-wrap", "max-w-full", "[&>[data-slot=tabs-trigger]]:flex-none"]) assert.ok(wrap.split(" ").includes(cls), cls);
  assert.equal(wrap.includes("overflow-x-auto"), false);
  for (const p of ["pages/home.tsx", "pages/exec.tsx"]) {
    const s = ui(p);
    assert.match(s, /<TabsList className=\{WRAP_TABS\}>/, p);
    assert.equal(/flex-nowrap justify-start overflow-x-auto/.test(s), false, p);
  }
  const sism = ui("pages/sism.tsx");
  const nav = sism.slice(sism.indexOf('<nav aria-label="SI/SM 화면"'), sism.indexOf("</nav>"));
  assert.match(nav, /flex max-w-full flex-wrap/);
  assert.match(nav, /shrink-0 items-center gap-2 whitespace-nowrap/);
  assert.equal(/overflow-x-auto/.test(nav), false);
});

test("ORB-248 커밋 칩: 이름표와 값이 한 덩어리(Labeled, 줄바꿈 안 됨) - 변경 화면 카드 머리·머지 게이트", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /export function Labeled\([\s\S]{0,200}whitespace-nowrap/);
  // 긴 가지 이름표('feature/…/validation 끝')는 줄지도 못하면 카드 밖으로 넘친다(Codex r1) — 이름표는 말줄임
  const labeled = c.slice(c.indexOf("export function Labeled("), c.indexOf("export const WRAP_TABS"));
  assert.match(labeled, /<span className="min-w-0 truncate" title=\{typeof label === "string" \? label : undefined\}>\{label\}<\/span>/);
  assert.equal(/shrink-0">\{label\}/.test(labeled), false);
  const r = ui("pages/repo.tsx");
  for (const l of ["base", "head", "tree"]) assert.ok(r.includes(`["${l}", <IdChip id={v.${l}} />]`), l);
  assert.match(r, /<KV rows=/);
  assert.match(r, /<IdChip id=\{v\.policy\.fingerprint\}/);
  assert.doesNotMatch(r, /<span>head<\/span>\s*<IdChip/);
  const g = ui("components/merge-gate.tsx");
  for (const [l, v] of [["← head", "head"], ["base", "base"]] as const) assert.match(g, new RegExp(`<Labeled label="${l}" className="ml-1"><IdChip id=\\{g\\.${v}\\}`), l);
  assert.match(g, /<Labeled label=\{`\$\{branch\} 끝`\}><IdChip id=\{g\.targetOid\}/);
  assert.match(g, /<Labeled label="합친 tree" className="ml-1">\{g\.resultTree \?/);
});

test("ORB-248 배포 줄: queue·build 는 글자 중간에서 끊기지 않는다(덩어리마다 줄바꿈 금지, 긴 id 만 아무 데서나)", () => {
  const d = ui("components/deploy.tsx");
  // ORB-296 G-31: 'queue 3 · build 3' → '대기열 #3 · 빌드 #3'
  // ORB-316: 번호만 고정폭 span — 덩어리 줄바꿈 금지(whitespace-nowrap)는 그대로
  assert.match(d, /<span className="whitespace-nowrap">· 빌드 \{d\.buildNumber==null\?"미확인":<span className="font-mono">#\{d\.buildNumber\}<\/span>\}<\/span>/);
  // ORB-317: 배포 기록 id 는 본문에서 빼고(풍선) 대기열이 줄 맨 앞 — 앞 '· ' 없이도 덩어리째 줄바꿈 금지
  assert.match(d, /<span className="whitespace-nowrap">대기열 \{d\.queueId==null\?"미확인":<span className="font-mono">#\{d\.queueId\}<\/span>\}<\/span>/);
  assert.equal(/<p className="break-all font-mono text-xs">\{d\.id\} · queue/.test(d), false);
});

test("ORB-248 폴더 찾기: 깊은 경로는 앞을 줄이고 끝(지금 폴더 이름)을 보인다", () => {
  const f = ui("components/folder-picker.tsx");
  assert.match(f, /<code dir="rtl" className="[^"]*\btruncate\b[^"]*\btext-left\b[^"]*" title=\{list\.path\}><bdi dir="ltr">\{list\.path\}<\/bdi><\/code>/);
});

test("ORB-248 에이전트 만들기: 모델 칸은 한 줄 전체 · '양식으로 직접'은 창 위 탭 하나(모델 있는 양식에는 없음)", () => {
  const b = ui("components/agent-builder.tsx");
  const form = b.slice(b.indexOf('data-testid="agent-builder"'));
  assert.ok(form.length > 0);
  assert.equal(/\{FORM_INSTEAD\}/.test(form), false, "탭과 글 단추로 두 번 보인다");
  assert.equal(/sm:grid-cols-2/.test(form.slice(0, form.indexOf("builder-text"))), false, "모델 칸이 반 칸이라 글이 잘린다");
  assert.match(ui("components/create-dialogs.tsx"), /m === "describe" \? "설명해서 만들기" : "양식으로 직접"/);
});

test("ORB-248 긴 AI 지적: 세 줄 말줄임 + 「전체 보기」(카드 AI 지적 보기·게이트 열린 필수 지적)", () => {
  const c = ui("components/common.tsx");
  const long = c.slice(c.indexOf("export function LongText"), c.indexOf("export function Labeled"));
  assert.match(long, /line-clamp-3/);
  assert.match(long, /"전체 보기"/);
  assert.match(long, /aria-expanded=\{open\}/);
  assert.match(long, /\[overflow-wrap:anywhere\]/);
  assert.match(ui("pages/repo.tsx"), /<LongText text=\{f\.text\}/);
  assert.match(ui("components/merge-gate.tsx"), /<LongText text=\{f\.text\}/);
});

test("ORB-248 서버: 카드의 AI 지적 글은 240자에서 자르지 않고 원문 상한까지 보낸다", async () => {
  const s = await cardScenario({ check: "pass", review: "none" });
  const answers = join(tmp("orbit-ans-"), "answers.json");
  writeFileSync(answers, JSON.stringify([{ required: true, text: LONG_FINDING }]));
  writeAgents(s.home, "file", { arg: answers });
  const r = await runReview({ repoDir: s.dir, home: s.home, env: { ...process.env }, base: s.base, head: s.head });
  assert.ok(r.kind === "review" && r.review.status === "succeeded");
  const read = await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head });
  assert.ok(read.ok);
  if (!read.ok) return;
  const a = await assessCard(read.ctx, s.home);
  assert.ok(a.ok);
  if (!a.ok) return;
  const text = a.view.ai.findings[0]?.text ?? "";
  assert.ok(LONG_FINDING.length > 240 && LONG_FINDING.length <= MAX_FINDING_TEXT);
  assert.equal(text, LONG_FINDING.trim());
  assert.match(text, /끝표식$/);
});

test("ORB-248 서버: 머지 게이트의 열린 필수 지적 글도 원문 상한까지", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const answers = join(tmp("orbit-ans-"), "answers.json");
  writeFileSync(answers, JSON.stringify([{ required: true, text: LONG_FINDING }]));
  writeAgents(w.s.home, "file", { arg: answers });
  const r = await runReview({ repoDir: w.s.dir, home: w.s.home, env: { ...process.env }, base: w.s.base, head: w.s.head });
  assert.ok(r.kind === "review" && r.review.status === "succeeded");
  const g = await gateOf(w);
  const f = g.evidence?.openFindings[0];
  assert.ok(f !== undefined, JSON.stringify(g.explain));
  assert.equal(f.text, LONG_FINDING.trim());
});

test("ORB-248 감사 S028·S123: 360px 이슈 줄은 제목이 먼저(두 줄까지) · 출처 칩은 넓은 폭에서만 · Telegram 허용 목록 자리글은 칸 안에 들어간다", () => {
  const w = ui("pages/work.tsx");
  const row = w.slice(w.indexOf("export function Row"), w.indexOf("export function WorkPage"));
  assert.match(row, /title=\{<span className="line-clamp-2 whitespace-normal \[overflow-wrap:anywhere\] sm:truncate sm:whitespace-nowrap" title=\{w\.title\}>/, "좁은 폭에서는 두 줄, 넓은 폭에서는 말줄임으로 보이고 전체 제목을 확인할 수 있어야 한다");
  assert.match(row, /titleText=\{w\.title\}/, "전체 제목이 보조 이름에서 빠졌다");
  assert.match(row, /<SourceChip w=\{w\} className="hidden max-w-40 truncate text-xs sm:inline-flex" \/>/, "좁은 폭에서 출처 칩이 제목 자리를 먹는다");
  const c = ui("pages/channels.tsx");
  const at = c.indexOf("<Input {...fieldAria(`allow-user-${ch.id}`)} value={uid}");
  const input = at < 0 ? "" : c.slice(at, c.indexOf("/>", at));
  assert.match(input, /placeholder="사용자 id\(숫자\)"/);
  // 줄인 자리글의 뜻(메신저·숫자)은 이제 보이는 칸 이름이 말한다 - 칸에 다른 글의 aria-label 을 또 주지 않는다(보이는 이름과 낭독 이름이 갈렸다)
  assert.match(c, /<Field label="메신저 사용자 번호" htmlFor=\{`allow-user-\$\{ch\.id\}`\}><Input \{\.\.\.fieldAria\(`allow-user-\$\{ch\.id\}`\)\} value=\{uid\}/, "줄인 자리글의 뜻(메신저·숫자)이 칸 이름에서 빠졌다");
  assert.doesNotMatch(input, /aria-label=/, "보이는 칸 이름과 다른 aria-label");
  assert.match(input, /\bmax-w-44\b/);
  assert.match(input, /\bw-full\b/);
});
