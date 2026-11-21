// ORB-295 — 화면끼리 모양이 다르던 곳(UAT44 Z-23·S55·J-36·K-50·Z-22·S17·S18·S19·H-21·S01·S28·Z-15·S46).
// 순수 판정(confirm·work-title·run-text)은 직접 부르고, 화면 연결은 소스 글자로 본다(ui/CLAUDE.md — ui 안에는 시험이 없다).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { observeSourceDeleteConfirm, retireConfirm, secretDeleteConfirm } from "../../ui/src/lib/confirm.ts";
import { runLine } from "../../ui/src/lib/run-text.ts";
import { workTitleView } from "../../ui/src/lib/work-title.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-295 Z-23·S55 소스 지우기 확인창은 다른 되돌릴 수 없는 일과 같은 모양 - '…을 지울까요?' + 사라지는 것 + 빨강 행동 이름 단추", () => {
  const c = observeSourceDeleteConfirm("운영 서버");
  assert.equal(c.title, "운영 서버 소스를 지울까요?");
  assert.equal(c.label, "소스 지우기");
  assert.match(c.body, /시크릿 저장소에 넣어 둔 이 소스의 인증/); assert.match(c.body, /되돌릴 수 없어요/); assert.match(c.body, /모니터링 이슈·진단 기록은 남아요/);
  // 다른 확인창과 같은 꼴: 제목은 '…까요?', 단추는 '계속'이 아닌 행동 이름
  for (const t of [c.title, secretDeleteConfirm("토큰").title, retireConfirm("리드").title]) assert.match(t, /까요\?$/);
  const obs = ui("pages/observe.tsx");
  const btn = obs.slice(obs.indexOf("confirmTitle={observeSourceDeleteConfirm(s.name).title}") - 120, obs.indexOf("소스 지우기\n"));
  assert.match(btn, /<ActionButton variant="ghost" className="text-bad hover:text-bad" danger/);
  assert.match(btn, /confirm=\{observeSourceDeleteConfirm\(s\.name\)\.body\}/);
  assert.match(btn, /confirmLabel=\{observeSourceDeleteConfirm\(s\.name\)\.label\}/);
  assert.doesNotMatch(obs, /소스 제거|confirm="소스 연결과 시크릿 저장소 인증을 지워요/, "옛 '확인해 주세요·계속' 확인창이 남았다");
  // 2026-11 디자인 기준(ORB-367): 조작 부품에 알약(rounded-full)을 붙이지 않는다 - 아이콘을 가진 「소스 추가」라는 뜻은 그대로
  assert.match(obs, /<Button onClick=\{\(\) => \{ onNotice\(""\); close\(true\); \}\}><Plus \/> 소스 추가<\/Button>/, "「소스 추가」만 아이콘이 없다");
});

test("ORB-295 J-36·S17 머리: 주 단추 크기는 PageHeader 한 곳에서 32px, 제목과 단추를 나란히 두는 것은 넓은 화면부터", () => {
  const c = ui("components/common.tsx");
  const head = c.slice(c.indexOf("export function PageHeader"), c.indexOf("export function Section"));
  // ORB-325 1: 같은 묶음에 폭 상한·이유 줄 자리가 더해졌다 — 단추 32px 맞춤은 그대로
  assert.match(head, /\{actions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 lg:max-w-\[min\(36rem,60%\)\] \*:data-\[slot=button\]:h-8 \*:data-\[slot=button\]:gap-1 [^"]*">\{actions\}<\/div>\}/);
  // 머리는 아래 여백을 갖지 않는다 - 머리와 본문 사이는 화면 틀의 구역 간격 하나(겹치면 48px 로 벌어졌다)
  assert.match(head, /<header className="relative flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">/);
  assert.doesNotMatch(head, /sm:flex-row/, "768 에서 거르기 상자가 부제를 누른다");
  assert.match(ui("components/ui/button.tsx"), /data-slot="button"/, "머리 크기 맞춤이 기대는 표지가 없다");
});

test("ORB-295 J-36 상태 칩: 같은 '격리 아님'은 같은 색, 트래커 있음·없음·확인 불가는 기호+글자", () => {
  const exec = ui("pages/exec.tsx");
  const iso = exec.slice(exec.indexOf("function Isolation"), exec.indexOf("/** 헬스 체크 실패 원문"));
  assert.match(iso, /<Tone tone="warn">/);
  assert.doesNotMatch(iso, /kind === "ssh" \? "warn" : "muted"/, "local 회색·ssh 주황");
  const tr = ui("pages/trackers.tsx");
  assert.match(tr, /<span aria-hidden="true">\?<\/span> 확인 불가<\/Tone>/);
  assert.match(tr, /<span aria-hidden="true">\{present \? "✓" : "!"\}<\/span> \{present \? "있음" : "없음"\}/);
  assert.match(tr, /<span aria-hidden="true">\{t\.tokenPresent \? "✓" : "!"\}<\/span> \{t\.tokenPresent \? "환경변수 있음" : "환경변수 비어 있음"\}/);
});

test("ORB-295 K-50 칸 안 주 단추는 오른쪽 아래 한 규칙(FormActions) - 이유 줄은 단추 줄 아래 오른쪽", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /export function FormActions[\s\S]{0,400}"flex flex-wrap items-center justify-end gap-2 \[&>p\]:order-last \[&>p\]:basis-full \[&>p\]:text-right"/, "이유 줄이 단추 사이에 끼면 단추 줄이 갈라진다(order-last)");
  const memo = ui("pages/memory.tsx");
  const note = memo.slice(memo.indexOf("function NotePanel"));
  assert.match(note, /<FormActions>\s*<ActionButton[\s\S]*?<NotebookPen \/> 남기기\s*<\/ActionButton>\s*<\/FormActions>/);
  const sd = ui("pages/skill-draft.tsx");
  assert.match(sd, /<FormActions><ActionButton size="sm" variant=\{targetSkillId \? "outline" : "default"\} className="rounded-md" disabled=\{startWhy !== null\}/, "새 스킬 만들기");
  assert.match(sd, /<FormActions>\s*<ActionButton size="sm" variant="outline" className="rounded-md" disabled=\{!d\.busy\}[\s\S]*?멈추기<\/ActionButton>\s*<ActionButton size="sm" variant=\{stage === 0 \? "default" : "outline"\} className="rounded-md" disabled=\{sendWhy !== null\}[\s\S]*?보내기<\/ActionButton>\s*<\/FormActions>/, "보내기가 맨 오른쪽 주 단추");
  assert.match(sd, /<FormActions><ActionButton variant=\{stage === 3 \? "default" : "outline"\} className="rounded-md" disabled=\{editWhy !== null\}[\s\S]*?제안하기<\/ActionButton><\/FormActions>/);
  assert.doesNotMatch(sd, /className="ml-2" disabled=\{!d\.busy\}/);
  // ORB-316 K-50: 오브 칸도 FormActions. 테두리형 「모델에게 위임」이 맨 오른쪽, 이유 줄은 단추 줄 아래 오른쪽
  assert.match(ui("pages/org.tsx"), /<FormActions><Button variant="outline" disabled=\{busy\} onClick=\{\(\) => void act\("reset"\)\}>기본으로<\/Button><Button variant="secondary"[^\n]*?>적용<\/Button><Button variant="outline" disabled=\{busy \|\| !prompt\.trim\(\)[^\n]*?"모델에게 위임"\}<\/Button>\n\s*<Why id="orb-why" why=\{idleWhy\} \/><\/FormActions>/, "오브 칸 「모델에게 위임」");
  // 스킬 만들기 대화가 비었을 때 빈 상태
  assert.match(sd, /\{detail\.chat\.length === 0 && <EmptyState compact title="아직 대화가 없어요"/);
});

test("ORB-295 S18 workTitleView: 모니터링 이슈는 경로를 맨 앞으로 - 앞부분이 같은 제목끼리 구별된다, 다른 이슈·경로 없음은 그대로", () => {
  const a = workTitleView("모니터링: ERROR request failed method=GET path=/api/orders status=500");
  const b = workTitleView("모니터링: ERROR request failed method=GET path=/api/users status=500");
  assert.equal(a, "모니터링 /api/orders · ERROR request failed method=GET path=/api/orders status=500");
  assert.notEqual(a.slice(0, 20), b.slice(0, 20), "좁은 화면에서 보이는 앞부분이 같다");
  assert.equal(workTitleView("모니터링: ERROR - GET /health 503"), "모니터링 /health · ERROR - GET /health 503");
  assert.equal(workTitleView('모니터링: warn url="/v1/pay" timeout'), "모니터링 /v1/pay · warn url=\"/v1/pay\" timeout");
  assert.equal(workTitleView("모니터링: 디스크가 가득 찼어요"), "모니터링: 디스크가 가득 찼어요");
  assert.equal(workTitleView("로그인 화면 /login 고치기"), "로그인 화면 /login 고치기", "모니터링이 아닌 이슈는 건드리지 않는다");
  const work = ui("pages/work.tsx");
  assert.match(work, /title=\{w\.title\}>\{workTitleView\(w\.title\)\}<\/span>/, "원문 제목은 툴팁에 그대로");
});

test("ORB-295 Z-15 위임 후보 줄: 검사 결과는 한국어, 해시는 고정폭 - 모르는 상태·실패 줄은 바꾸지 않는다", () => {
  const ok = runLine({ kind: "delegate", status: "succeeded", outcome: "candidate", summary: "후보 b2b7fbf3eaaa · 검사 PASS · 결정 카드 v1", error: null });
  assert.deepEqual(ok, { text: "후보 b2b7fbf3eaaa · 검사 통과 · 결정 카드 v1", code: null, reason: null, reasonCode: null, hash: "b2b7fbf3eaaa" });
  assert.equal(runLine({ kind: "delegate", status: "succeeded", outcome: "candidate", summary: "후보 b2b7fbf3eaaa · 검사 FAILED · 리뷰 있음 · 결정 카드 v2", error: null }).text, "후보 b2b7fbf3eaaa · 검사 실패 · 리뷰 있음 · 결정 카드 v2");
  assert.equal(runLine({ kind: "delegate", status: "succeeded", outcome: "candidate", summary: "후보 b2b7fbf3eaaa · 검사 WEIRD_X · 결정 카드 v1", error: null }).text, "후보 b2b7fbf3eaaa · 검사 WEIRD_X · 결정 카드 v1", "모르는 상태를 추측해 바꿨다");
  assert.equal(runLine({ kind: "delegate", status: "failed", outcome: "x", summary: "후보 b2b7fbf3eaaa · 검사 PASS", error: "boom" }).hash, undefined, "실패 줄을 후보 줄로 바꿨다");
  const runs = ui("pages/runs.tsx");
  // O3b-3: run id 칩은 모든 줄에 그대로(다른 화면의 run id 와 대조), 해시는 글 안의 고정폭 표지로 따로 - Z-15 본래 모양
  assert.match(runs, /<IdChip id=\{r\.id\}/);
  assert.doesNotMatch(runs, /<IdChip id=\{line\.hash/, "run id 칩 자리에 커밋 해시");
  assert.match(runs, /line\.hash \? summary\.split\(line\.hash\)\.flatMap\(\(part, i\) => \(i === 0 \? \[part\] : \[<code key=\{i\} className="font-mono text-xs">\{line\.hash\}<\/code>, part\]\)\) : summary/);
});

test("ORB-295 S19·H-21·S01·S28 안내 문장은 비례 글꼴, 다크에서 흰 스크롤 띠 없음", () => {
  const obs = ui("pages/observe.tsx");
  assert.match(obs, /<p className="whitespace-pre-wrap break-words text-sm">\s*\{note\.reason\}\s*<\/p>/, "진단 안내 문장이 pre(고정폭)");
  assert.doesNotMatch(obs, /\{e\.result \?\? "아직 실행 중이에요"\}/, "안내 문장을 pre 안에 그린다");
  assert.match(ui("components/brain-dialog.tsx"), /placeholder="비워 두면 그 도구의 기본 모델"[^\n]*className="font-mono text-\[13px\] placeholder:font-sans"/);
  const css = ui("index.css");
  assert.match(css, /html\.dark \{\s*color-scheme: dark;\s*\}/);
  assert.match(css, /\.dark \* \{\s*scrollbar-color: color-mix\(in oklab, var\(--muted-foreground\), transparent 60%\) transparent;\s*\}/);
  assert.match(ui("lib/store.ts"), /document\.documentElement\.classList\.toggle\("dark", dark\)/, "다크 표지가 html 에 붙지 않으면 위 규칙이 안 듣는다");
});

test("ORB-295 S46 시험 문장 저장 뒤 '시험' 탭에 머문다 - 탭은 대화마다 메모리, 저장하면 시험 탭으로", () => {
  const sd = ui("pages/skill-draft.tsx");
  assert.match(sd, /const draftTab = new Map<string, string>\(\);/);
  assert.match(sd, /const \[tab, setTabState\] = useState\(\(\) => draftTab\.get\(d\.id\) \?\? "draft"\);/);
  assert.match(sd, /<Tabs value=\{tab\} onValueChange=\{setTab\}( activationMode="manual")?>/); // ORB-317: 초점만으로는 탭이 안 바뀌게
  assert.doesNotMatch(sd, /<Tabs defaultValue="draft">/);
  assert.match(sd, /onSave=\{\(evals\) => \{ setTab\("tests"\); return post\(`\/api\/skills\/drafts\/\$\{enc\(d\.id\)\}\/evals`, \{ evals \}\); \}\}/);
});
