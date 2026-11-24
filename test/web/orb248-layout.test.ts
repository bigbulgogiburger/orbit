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

test("ORB-248 모니터링 추가 실패는 머리 단추 자리가 아니라 마법사 본문에", () => {
  const o = ui("pages/observe.tsx");
  const page = o.slice(o.indexOf("export function ObservePage"));
  const header = page.slice(page.indexOf("<PageHeader"), page.indexOf("{!!q.data.skipped"));
  assert.match(header, /href="#\/observe\/new\?step=1"/);
  assert.doesNotMatch(header, /<Notice\b|role="alert"/);
  const wizard = ui("pages/observe-wizard.tsx");
  assert.match(wizard, /<ConnectWizard[\s\S]*\{notice && <p role="alert"/);
  assert.match(wizard, /row\.reason === "host-changed" \? <div[\s\S]*<Notice tone="warn"/);
  assert.match(ui("pages/observe-cloud-add.tsx"), /<ConnectWizard[\s\S]*\{errors\.form && <p role="alert"/);
});

test("ORB-248 탭 줄: 홈과 실행 환경은 좁은 폭에서 줄을 바꾼다", () => {
  const c = ui("components/common.tsx");
  const wrap = /export const WRAP_TABS =\s*"([^"]+)"/.exec(c)?.[1] ?? "";
  for (const cls of ["group-data-horizontal/tabs:h-auto", "flex-wrap", "max-w-full", "[&>[data-slot=tabs-trigger]]:flex-none"]) assert.ok(wrap.split(" ").includes(cls), cls);
  assert.equal(wrap.includes("overflow-x-auto"), false);
  const home = ui("pages/home.tsx");
  assert.match(home, /<TabsList className=\{WRAP_TABS\}>/);
  assert.doesNotMatch(home, /flex-nowrap justify-start overflow-x-auto/);
  const exec = ui("pages/exec-add.tsx");
  assert.match(exec, /<div className="flex flex-wrap gap-2">\s*<Button asChild[^\n]*>docker · 격리[\s\S]*?ssh · 원격 모델/);
  assert.doesNotMatch(exec, /flex-nowrap justify-start overflow-x-auto/);
  const sism = ui("pages/sism.tsx");
  const nav = sism.slice(sism.indexOf('<nav aria-label="SI/SM 화면"'), sism.indexOf("</nav>"));
  assert.match(nav, /flex max-w-full overflow-x-auto/);
  assert.match(nav, /shrink-0 items-center gap-2 whitespace-nowrap/);
  assert.doesNotMatch(nav, /flex-wrap/);
});

test("ORB-248 커밋 칩: 이름표와 값이 한 덩어리(Labeled, 줄바꿈 안 됨) - 변경 화면 카드 머리·머지 게이트", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /export function Labeled\([\s\S]{0,200}whitespace-nowrap/);
  // 긴 가지 이름표('feature/…/validation 끝')는 줄지도 못하면 카드 밖으로 넘친다(Codex r1) — 이름표는 말줄임
  const labeled = c.slice(c.indexOf("export function Labeled("), c.indexOf("export const WRAP_TABS"));
  assert.match(labeled, /<span className="min-w-0 truncate" title=\{typeof label === "string" \? label : undefined\}>\{label\}<\/span>/);
  assert.equal(/shrink-0">\{label\}/.test(labeled), false);
  const r = ui("pages/repo.tsx");
  for (const [label, ref] of [["시작 커밋", "base"], ["끝 커밋", "head"], ["변경 내용 식별자", "tree"]] as const) {
    assert.ok(r.includes(`["${label}", <IdChip id={v.${ref}} />]`), label);
  }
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
