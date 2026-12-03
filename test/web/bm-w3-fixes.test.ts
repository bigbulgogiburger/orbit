// 마지막 독립 리뷰(3차)와 미리보기 화면 확인에서 고친 것의 고정(ORB-362~370).
// 화면 하나만 고친 것이 아니라 같은 뿌리(공용 규칙·공용 틀)를 고쳤는지를 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { fieldName, invalidWhy } from "../../ui/src/lib/form-why.ts";
import { waitsOn } from "../../ui/src/lib/pickup.ts";
import { runBadge } from "../../ui/src/lib/run-text.ts";
import { START_MODE } from "../../ui/src/lib/setup.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("오브 기분: 결정 하나에 그 프로젝트의 모든 에이전트가 '사람을 기다려요'가 되지 않는다 - 카드를 낸 쪽·그 후보를 만든 쪽·(낸 이가 없으면) 담당만", () => {
  const lead = { id: "a-lead", role: "lead", projectId: "p1" };
  const builder = { id: "a-build", role: "builder", projectId: "p1" };
  const reviewer = { id: "a-review", role: "reviewer", projectId: "p1" };
  // 에이전트가 낸 카드 - 낸 쪽만 기다린다(담당 자신이 낸 것이 아니면 담당도 아니다)
  const card = { by: "agent:a-build", href: "#/approvals/card-1", projectId: "p1" };
  assert.equal(waitsOn(builder, card), true, "카드를 낸 쪽이다");
  assert.equal(waitsOn(reviewer, card), false, "같은 프로젝트라는 이유만으로 기다리지 않는다");
  assert.equal(waitsOn(lead, card), false, "다른 에이전트가 낸 카드는 그쪽이 묻는 것이다");
  assert.equal(waitsOn(lead, { ...card, by: "agent:a-lead" }), true);
  // 사람·Orbit 이 낸 카드(배포 카드·예산 카드)는 어느 에이전트도 기다리지 않는다 - 홈 피드도 그 사람·Orbit 을 묻는 이로 그린다
  assert.equal(waitsOn(lead, { ...card, by: "person:p-1" }), false, "사람이 낸 카드를 담당이 기다린다고 했다");
  assert.equal(waitsOn(lead, { ...card, by: "system" }), false, "Orbit 이 낸 카드를 담당이 기다린다고 했다");
  // 저장소 merge 결정(낸 이 없음) - 그 후보를 만든 에이전트(서버가 agentId 로 싣는다)와 담당이 기다린다. 실행 목록은 보지 않는다
  const merge = { href: "#/projects/p1/repos/root?head=c&base=b", projectId: "p1", agentId: "a-review" };
  assert.equal(waitsOn(reviewer, merge), true, "자기 후보의 결정이다");
  assert.equal(waitsOn(builder, merge), false, "남의 후보의 결정이다");
  assert.equal(waitsOn(lead, merge), true, "낸 이가 없는 프로젝트 결정은 담당이 묻는 쪽이다");
  assert.equal(waitsOn(lead, { ...merge, by: null }), true);
  // 다른 프로젝트의 담당 · 프로젝트가 없는 담당은 아니다
  assert.equal(waitsOn({ id: "l2", role: "lead", projectId: "p2" }, merge), false);
  assert.equal(waitsOn({ id: "l3", role: "lead", projectId: null }, { ...merge, projectId: null }), false);
  // 규칙은 실행 목록을 받지 않는다(받으면 창 크기에 따라 답이 달라진다)
  assert.equal(waitsOn.length, 2);
});

test("오브 기분과 에이전트 상태 띠는 같은 규칙으로 말한다(머리 '사람을 기다려요' 옆에 '쉬는 중'이 나오지 않게)", () => {
  const dir = ui("hooks/use-directory.tsx");
  assert.match(dir, /\(i\.kind === "decide" \|\| i\.kind === "apply"\) && waitsOn\(a, i\)\)\) return "waiting";/);
  assert.doesNotMatch(dir, /waitsOn\(a, i, /, "목록의 기분이 다시 실행 목록 창에 기댄다");
  assert.doesNotMatch(dir, /i\.projectId === a\.projectId && \(i\.kind === "decide"/, "프로젝트 단위 규칙이 돌아왔다 - 결정 하나에 모든 에이전트가 기다리게 된다");
  const org = ui("pages/org.tsx");
  // 상태 띠도 같은 함수를 같은 인자로 부른다(식을 두 벌 두거나 다른 목록을 넣으면 머리 기분과 다시 엇갈린다)
  assert.match(org, /\(i\.kind === "decide" \|\| i\.kind === "apply"\) && waitsOn\(a, i\)\)/);
  assert.doesNotMatch(org, /i\.by === `agent:\$\{a\.id\}`/, "상태 띠가 규칙을 따로 복제했다");
  // 같은 동작은 한 이름 - 머리 버튼과 상태 띠 버튼·문장
  assert.doesNotMatch(org, /다시 켜기|다시 켜면/, "멈춘 에이전트를 되살리는 동작의 이름이 둘이다");
  assert.match(org, /"멈춰 있어요\. 다시 시작하면 일을 맡을 수 있어요\."/);
});

test("바로 시작 안내: 담당이 아닌 에이전트는 '담당의 직속일 때'라는 조건을 말한다(서버 pickupCovers)", () => {
  assert.match(START_MODE.notLead, /담당의 직속일 때/);
  assert.match(START_MODE.startHint, /담당 자신이나 담당의 직속/);
  // 서버 규칙 원문 - 담당이 가져가는 것은 담당 없는 이슈·담당 자신의 이슈·직속이 맡은 이슈뿐
  const scope = readFileSync(new URL("../../src/heartbeat/pickup-scope.ts", import.meta.url), "utf8");
  assert.match(scope, /reportsTo === lead\.id/);
});

/** 진짜 required-hint.ts 를 흉내 문서 위에 설치하고 빈 칸 하나로 제출한다. label 안에는 공용 Field 가 그리는 '필수' 표지가 있다. */
async function emptySubmitToast(source: string, labelText: string): Promise<string[]> {
  const toasts: string[] = [];
  const handlers: Record<string, ((e: unknown) => void)[]> = {};
  const document = { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] ??= []).push(h) };
  const module = { exports: {} as { installRequiredHint: () => void } };
  runInNewContext(transformSync(source, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, document, setTimeout, queueMicrotask,
    require: (name: string) => (name === "./form-why" ? { fieldName, invalidWhy } : name === "./store" ? { toast: (t: string) => toasts.push(t) } : assert.fail(name)),
  });
  module.exports.installRequiredHint();
  const attrs: Record<string, string> = {};
  const mark = { removed: false, remove() { this.removed = true; } };
  // 복제본에서 선택자에 걸린 것만 지워진다 - 표지를 고르지 않으면 '필수' 글이 이름에 남는다
  const label = { cloneNode: () => ({ querySelectorAll: (sel: string) => (sel.split(",").includes("[data-required-mark]") ? [mark] : []), get textContent() { return `${labelText}${mark.removed ? "" : "필수"}`; } }) };
  const form = { elements: [] as unknown[] };
  const control = { form, labels: [label], validity: { valid: false, valueMissing: true }, getAttribute: (n: string) => attrs[n] ?? null, setAttribute: (n: string, v: string) => void (attrs[n] = v), focus() {} };
  form.elements = [control];
  for (const h of handlers.invalid ?? []) h({ target: control, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 5));
  return toasts;
}

test("필수 표지: 공용 Field 의 '필수' 글은 빈 칸 안내의 칸 이름에 섞이지 않는다 - 진짜 required-hint 를 돌린다", async () => {
  const source = ui("lib/required-hint.ts");
  const want = invalidWhy([{ name: "호스트", empty: true }]);
  assert.ok(want && !want.includes("필수"));
  assert.deepEqual(await emptySubmitToast(source, "호스트"), [want]);
  // 약하게 만든 사본(표지를 고르지 않는 옛 선택자)은 걸린다 - "호스트필수를 채워 주세요"
  const weak = source.replace(',[data-required-mark]").forEach', '").forEach');
  assert.notEqual(weak, source);
  const [bad] = await emptySubmitToast(weak, "호스트");
  assert.match(bad ?? "", /호스트필수/);
  // 표지를 그리는 쪽(공용 Field)과 지우는 쪽이 같은 이름을 쓴다
  assert.match(ui("components/common.tsx"), /\{required && <span data-required-mark="" className="[^"]*">필수<\/span>\}/);
});

test("이슈 대화: 예시를 누르면 초점이 첫 말 칸으로 가고(버튼 묶음이 사라져도 초점을 잃지 않는다), 접힌 칸 안에서는 제목을 두 번 그리지 않는다", () => {
  const chat = ui("components/work-chat.tsx");
  assert.match(chat, /onClick=\{\(\) => \{ setText\(ex\); document\.getElementById\(firstId\)\?\.focus\(\); \}\}/);
  assert.match(chat, /<Textarea \{\.\.\.fieldAria\(firstId\)\}/, "초점을 옮길 칸의 id 가 firstId 가 아니다");
  assert.doesNotMatch(chat, /onClick=\{\(\) => \{ setText\(ex\);[^}]*(send|start|post)\(/, "예시를 누르는 것만으로 보내면 안 된다");
  assert.match(chat, /<Section title=\{titled \? "질문으로 이슈 다듬기" : undefined\} description=\{titled \? WORK_CHAT_NOTE : undefined\}>/);
  assert.match(chat, /\{!titled && <p className="[^"]*">\{WORK_CHAT_NOTE\}<\/p>\}/, "제목을 숨길 때 설명까지 사라진다");
  const work = ui("pages/work.tsx");
  assert.match(work, /<summary className="[^"]*">질문으로 이슈 다듬기<\/summary><div className="mt-3"><ExistingWorkChat titled=\{false\} /);
  // 이슈 상세의 말: 가져갈 쪽과 이슈의 담당을 섞지 않는다 · 통용어는 그대로 · 역할 원값은 표의 말로
  assert.match(work, /가져갈 에이전트: <AgentChip id=\{pickup\.by\}/);
  assert.match(work, /\["버전", <span className="tnum">v\{w\.version\}<\/span>\]/);
  assert.doesNotMatch(work, /고친 판/);
  assert.match(work, /\{a\.name\} · \{roleName\(a\.role\)\}<\/NativeSelectOption>/); // ORB-432: 같은 ROLE 표를 roleName 한 곳에서
});

test("홈: 없는 곳을 가리키지 않고, 끝난 AI 리뷰를 초록 '성공'으로 그리지 않는다", () => {
  const home = ui("pages/home.tsx");
  assert.match(home, /const where = hiddenWhere\(hidden, showNews && filter !== "run"\);/, "Run 기록 거르기에서는 알림 줄이 아래에 없다");
  assert.match(home, /const runState = runBadge\(r, line\.text\);/);
  // ORB-436 D8-2: 표지 곁에 '위임 때'(검사 결과로 그린 줄만)
  assert.match(home, /if \(item\.runState\) return <><StateBadge k=\{item\.runState\} \/>\{item\.run && checkWhen\(item\.run\) && /);
  // '지적 없음'은 승인이 아니다 - 끝난 리뷰는 리뷰 결과 표지로
  assert.equal(runBadge({ kind: "review", status: "succeeded", outcome: "NO_FINDINGS" }, ""), "NO_FINDINGS");
  assert.equal(runBadge({ kind: "review", status: "succeeded", outcome: null }, "뜻 모를 답"), "UNKNOWN", "모르는 리뷰 결과는 성공이 아니다");
  assert.equal(runBadge({ kind: "delegate", status: "succeeded", outcome: null }, ""), "succeeded");
  // 결정·막힘 줄은 왜 지금인지가 한 줄에서 잘리지 않는다
  assert.match(home, /<span className=\{wrap \? "line-clamp-2 break-words" : "block truncate"\} title=\{metaText\}>/);
});

test("하트비트: 풍선말(title)로만 있던 사실을 줄에 쓰고, 막힘·실패의 이유와 풀 길은 접지 않는다", () => {
  const h = ui("pages/heartbeat.tsx");
  // ORB-511 R17: 담당 줄의 글은 변수로 모아 줄에 쓰고, 같은 글 전체를 title 에도 남긴다(768 에서 잘려도 전문을 볼 수 있게).
  assert.ok(h.includes('const repoText = c.repos === 0 ? "저장소 없음 · 지켜볼 branch 없음"\n    : `저장소 ${c.repos}개 · ${c.watchBranches.length > 0 ? `지켜보는 branch ${c.watchBranches.join(", ")}` : "지켜볼 branch 없음"}`;'));
  assert.ok(h.includes('<span>{runText}</span><span className="min-w-0">{repoText}</span>'));
  assert.match(h, /도는 중\$\{c\.strikes > 0 \? ` · 연속 실패 \$\{c\.strikes\}` : ""\}/, "실행 중에는 연속 실패가 보이지 않는다");
  assert.match(h, /\$\{absTime\(c\.cooldownUntil!\)\}까지 쉬는 중/);
  assert.match(h, /\(w\.status === "failed" \|\| line\.state === "held" \|\| line\.steps\.length > 0\n\s*\? <div className="px-3 pb-2 text-xs">/);
  // 접는 것은 볼 일이 적은 이유(건너뜀)뿐이고, 접힌 쪽에는 풀러 가는 길(steps)이 없다 - 길이 있으면 접지 않으므로
  const folded = /: <details className="px-3 text-xs">[^\n]*<\/details>\)\}/.exec(h)?.[0] ?? "";
  assert.ok(folded.includes("이유 보기"));
  assert.doesNotMatch(folded, /line\.steps/);
});

test("배포 칸·승인 화면·목표: 줄이면서 빠진 사실과 가리킬 곳", () => {
  const deploy = ui("components/deploy.tsx");
  assert.match(deploy, /\},\[q\.data!==undefined,projectId,deployRoute,dir\.ready,linkReady,waitingForLink\]\);/, "프로젝트 목록이 늦게 읽혀 도착했고 대상도 준비되면 양식 자리를 다시 연다");
  assert.match(ui("pages/goals.tsx"), /aria-expanded=\{open\} aria-controls=\{open \? detailId : undefined\}/);
  assert.match(ui("pages/goals.tsx"), /\{open && <div id=\{detailId\}/);
  // 보이는 칸 이름(Field label)과 다른 aria-label 을 두지 않는다 - 이름이 둘이면 화면 낭독기와 눈이 다른 이름을 듣는다
  for (const [file, gone] of [["pages/skill-draft.tsx", "만들기 범위"], ["pages/skill-draft.tsx", "사람 말"], ["pages/skills.tsx", "SKILL.md"], ["pages/observe-template.tsx", "명령 템플릿 대화 입력"]] as const) {
    assert.ok(!ui(file).includes(`aria-label="${gone}"`), `${file}: aria-label="${gone}"`);
  }
  // 조사는 고른다('Slack 로' · 'v3 으로' 가 아니라)
  assert.match(ui("pages/channels.tsx"), /\$\{K\.label\}\$\{ro\(K\.label\)\} 나가요/);
  assert.match(ui("lib/observe.ts"), /`v\$\{on\.version\}\$\{ro\(`v\$\{on\.version\}`\)\} 정기적으로 읽어요\.`/);
  // 설정의 결정 권한 안내는 서버 규칙(카드마다 answerBy)과 어긋나지 않는다
  assert.doesNotMatch(ui("pages/settings.tsx"), /프로젝트 구성원\(owner·approver\)만 답할 수 있어요/);
  assert.match(ui("pages/settings.tsx"), /카드의 '답할 수 있는 사람'에 적힌 사람만 답해요/);
});

test("색 띠(Notice) 안의 글 링크는 띠의 글색 + 밑줄이다 - 브랜드색 링크는 다크 경고 띠 위에서 대비가 모자랐다", () => {
  const common = ui("components/common.tsx");
  const notice = common.slice(common.indexOf("export function Notice("), common.indexOf("// ── 목록 줄·지금 상태 줄·칸·숫자"));
  assert.match(notice, /\[&_a:not\(\[data-slot\]\)\]:text-current \[&_a:not\(\[data-slot\]\)\]:underline/);
  // 띠의 버튼 자리(action)에는 걸지 않는다 - 글 칸에만
  assert.doesNotMatch(notice, /shrink-0 self-center[^"]*\[&_a/);
});

test("실행 환경·모델·메모리: 한 줄로 줄이면서 사실을 빠뜨리지 않는다", () => {
  const exec = ui("pages/exec.tsx");
  assert.match(ui("pages/exec-add.tsx"), /hint: "모델이 클라우드 API를 쓰면 bridge를 골라 주세요\. 검사는 늘 네트워크 없이 돌아요\."/);
  // 목록 줄 안의 칸 이름은 화면 낭독기에만 - 줄마다 같은 이름이 줄 위로 삐져나오지 않는다. 이름 자체는 남는다(aria-label 도 그대로)
  assert.match(exec, /<Field label="바꿀 실행 환경" htmlFor=\{`project-location-\$\{p\.id\}`\} className="\[&>label\]:sr-only">/);
  assert.match(exec, /aria-label=\{`실행 환경 - \$\{p\.name\}`\}/);
  const dialog = ui("components/brain-dialog.tsx");
  assert.match(dialog, /help="Orbit 을 띄운 터미널의 이 변수를 이 모델에게만 넘겨요\. 값은 저장하지 않아요\."/);
  assert.match(dialog, /이 모델을 돌릴 때만 꺼내요\. 저장한 뒤에는 다시 보여 주지 않아요\./);
  assert.match(ui("pages/brains.tsx"), /"코드를 읽기만 해요"/);
  assert.match(ui("pages/memory.tsx"), /최신 판만 모델 지시에 붙어요/);
  // 실행 기록: 원문은 Map으로 한 번씩 표시한다. 역할이 다르거나 원문이 여럿일 때는 줄에 표지를 붙인다.
  const runs = ui("pages/runs.tsx");
  assert.match(runs, /const numbered = safety\.size > 1;/);
  assert.match(runs, /const marked = numbered \|\| new Set\(rowWarnings\.map[\s\S]*?\)\.size > 1;/);
  assert.match(runs, /\[\.\.\.safety\]\.map\(\(\[text, warning\]\) => <Notice key=\{text\} tone="warn">/);
  assert.match(runs, /\{marked && \[\.\.\.rowWarnings\[i\]!\]\.map\(\(\[warning, roles\]\) => \(\s*<Tone key=\{warning\} tone="warn">/);
});
