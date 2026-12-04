// ORB-316 - 공통 틀(#295·#305) 덜 맞은 자리(UAT45 Z-21·H-21·G-31·K-50·E-09·C-11·C-15·G-05·I-03·J-31). 고친 것을 되돌리면 이 단언들이 실패한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BUDGET_DUP_WHY, DRAFT_CLOSED_WHY, JOB_FIX_WHY, JOB_PATH_WHY, draftButtonWhy, draftLockWhy, firstWhy, jobPathWhy } from "../../ui/src/lib/form-why.ts";
import { actionResultIsSentence } from "../../ui/src/lib/labels.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** FormActions 를 여는 줄부터 닫는 줄까지 - 그 안에 버튼과 이유 줄이 같이 있어야 이유가 버튼 줄 아래 오른쪽에 온다. */
const formActionsAround = (src: string, needle: string): string => {
  const at = src.indexOf(needle);
  assert.ok(at >= 0, `찾지 못함: ${needle}`);
  const open = src.lastIndexOf("<FormActions", at);
  const close = src.indexOf("</FormActions>", at);
  assert.ok(open >= 0 && close > at, `${needle} 이 FormActions 안에 없다`);
  assert.equal(src.lastIndexOf("</FormActions>", at) < open, true, `${needle} 이 FormActions 밖에 있다`);
  return src.slice(open, close);
};

test("ORB-316 1·3 배포 기록 줄: 고정폭은 id·번호에만, 한국어 낱말(대기열·빌드·미확인)은 비례 글꼴", () => {
  const d = ui("components/deploy.tsx");
  const row = d.slice(d.indexOf("<p className=\"flex flex-wrap gap-x-2"), d.indexOf("{appVerificationText(d.appVerification,d.status)"));
  assert.doesNotMatch(row, /<p className="[^"]*font-mono/, "줄 전체에 고정폭을 걸었다 - '대기열'·'빌드'까지 ui-monospace");
  // 묶음 B5: 기록 id 는 ORB-317(UAT45 재확인 12)이 본문에서 빼 풍선으로 옮겼다 - 본문에는 번호만 고정폭
  assert.match(row, /<p className="flex flex-wrap gap-x-2 text-xs" title=\{"배포 기록 "\+d\.id\}>/);
  assert.match(row, />대기열 \{d\.queueId==null\?"미확인":<span className="font-mono">#\{d\.queueId\}<\/span>\}/);
  assert.match(row, /· 빌드 \{d\.buildNumber==null\?"미확인":<span className="font-mono">#\{d\.buildNumber\}<\/span>\}/);
});

test("ORB-316 1 배포 대상 줄: 360 폭에서 낱말 가운데서 꺾지 않는다('SS / H 터널') - 긴 주소만 넘칠 때 아무 데서나", () => {
  const d = ui("components/deploy.tsx");
  const line = /<div className="([^"]*)">\s*<p>연결 \{transportText\(t\.transport,sourceNames\)\} · 로그인 정보 \{loginStatus\}<\/p>\s*<p>연결 주소 \{t\.endpoint\}<\/p>/.exec(d);
  assert.ok(line, "대상 줄을 찾지 못했다");
  assert.doesNotMatch(line[1]!, /break-all/, "break-all 은 '터널'·'SSH' 가운데서도 꺾는다");
  assert.match(line[1]!, /break-keep/);
  assert.match(line[1]!, /\[overflow-wrap:anywhere\]/, "긴 주소가 칸 밖으로 넘친다");
});

test("ORB-316 3 배포 대상 칸 머리: 설명은 작은 부제, 「배포 대상 추가」는 머리 오른쪽 버튼(저장소·에이전트 칸과 같은 템플릿)", () => {
  const d = ui("components/deploy.tsx");
  const panel = d.slice(d.indexOf("export function DeployPanel"));
  assert.doesNotMatch(panel, /<details id="deploy-panel"/, "배포 칸 전체가 접혔다(DA-1)"); assert.match(panel, /<Section id="deploy-panel" title=\{settings\?"배포 대상":"배포"\} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요\." action=\{addHead\}>/);
  assert.doesNotMatch(panel, /<p className="text-sm text-muted-foreground">사람이 적용한 카드로/, "설명이 본문 크기 문단으로 남았다");
  // ORB-510 R13: 「배포 대상 추가」는 「소스 추가」와 같은 꼴(목록 주 버튼 - 기본 채움 · 기본 크기)
  assert.match(panel, /const addHead=settings&&\(q\.data\.canConfigure\s*\? <Button asChild><a id=\{deployAddId\(projectId\)\} href=\{deployWizardHref\(projectId\)\}><Plus\/> 배포 대상 추가<\/a><\/Button>/);
  assert.match(panel, /disabled aria-describedby="deploy-add-why"[^\n]*<Why id="deploy-add-why" why=\{DEPLOY_OWNER_REASON\}/);
  assert.match(d, /<details id=\{deployTargetEditorId\(t\.id\)\}/);
  assert.match(ui("pages/projects.tsx"), /get\("deploy"\) === "add" && [^\n]+\{\s+return <DeployWizardPage/);
});

test("ORB-316 8 배포 대상 추가: job 안내는 칸 아래 한 번, 버튼 아래 이유 줄은 FormActions 로 오른쪽", () => {
  // 순수: job 이 틀리면 버튼 이유는 칸을 가리키는 짧은 말 - 같은 안내 전문이 두 번 나오지 않는다
  const job = jobPathWhy("../x");
  assert.equal(job, JOB_PATH_WHY);
  const save = firstWhy(null, job === null ? null : JOB_FIX_WHY);
  assert.equal(save, JOB_FIX_WHY);
  assert.notEqual(save, job);
  assert.match(JOB_FIX_WHY, /위 고정 job 칸/);
  const d = ui("components/deploy.tsx");
  assert.match(d, /const saveWhy=firstWhy\(missing,jobWhy===null\?null:JOB_FIX_WHY\);/);
  assert.doesNotMatch(d, /const saveWhy=firstWhy\(missing,jobWhy\);/, "칸 아래와 버튼 아래에 같은 안내가 두 번");
  const box = formActionsAround(d, '{busy?"저장 중…":"연결 정보 저장"}</Button>');
  assert.match(box, /<Why id=\{id\+"save-why"\} why=\{saveWhy\}\/>/, "이유 줄이 버튼과 같은 FormActions 안에 없다(왼쪽 끝에 붙는다)");
});

test("ORB-316 2 모니터링 행동 결과: 안내 문장은 비례 글꼴(진단 이유와 같게), 서버 출력 원문만 고정폭 pre", () => {
  assert.equal(actionResultIsSentence("실행했지만 실패했어요(종료 코드 4) - 서버: 권한이 모자라 보여요."), true);
  assert.equal(actionResultIsSentence("  결과 모름 - 연결이 끊겼어요"), true);
  assert.equal(actionResultIsSentence("Active: active (running)\nMain PID: 1234"), false, "서버 출력 원문은 고정폭으로 남는다");
  // 재확인 3: ORB-250 전 옛 기록('실행 결과 모름 - …')도 안내 문장이다
  assert.equal(actionResultIsSentence("실행 결과 모름 - 자동으로 다시 실행하지 않아요"), true, "옛 '실행 결과 모름' 글이 고정폭 pre 로 남는다");
  const o = ui("pages/observe.tsx");
  // ORB-314(실행 안 함·실패·모름은 문장)과 합침 - 성공이어도 안내 문장이면 비례(NOTE_CLASS), 성공한 서버 출력 원문만 pre
  // ORB-329 8: 문장 본문은 actionResultBody(표지가 말한 머리 떼기)를 지난다 - 비례 글꼴 NOTE_CLASS 는 그대로
  assert.match(o, /e\.status === "succeeded" && !actionResultIsSentence\(e\.result\)\n\s*\? <pre className="whitespace-pre-wrap break-all text-xs">\{e\.result\}<\/pre>\n[^\n]*\n\s*: actionResultBody\(e\.status, e\.result\) !== "" && \(\s*<p className=\{NOTE_CLASS\} data-testid="action-result-note">\s*\{actionResultBody\(e\.status, e\.result\)\}\s*<\/p>\s*\)\}/);
  assert.doesNotMatch(/const NOTE_CLASS = "([^"]*)"/.exec(o)![1]!, /font-mono/);
  const a = ui("pages/approvals.tsx");
  assert.match(a, /\{exec\.result && \(actionResultIsSentence\(exec\.result\) \? <p className="whitespace-pre-wrap break-words">\{actionResultBody\(exec\.status, exec\.result\)\}<\/p> : <pre/); // ORB-329 8: 표지가 말한 머리 떼기
});

test("ORB-316 4 오브 꾸미기: 주 버튼 「모델에게 위임」는 맨 오른쪽, 이유 줄은 버튼 줄 아래 오른쪽 · '새 오브' 빈 칸은 지금 오브와 같은 크기의 자리", () => {
  const org = ui("pages/org.tsx");
  const box = formActionsAround(org, '"모델에게 위임"}</Button>');
  const order = ["기본으로</Button>", ">적용</Button>", '"모델에게 위임"}</Button>'].map((s) => box.indexOf(s));
  assert.ok(order.every((i) => i >= 0), "세 버튼이 한 FormActions 안에 없다");
  assert.deepEqual([...order].sort((x, y) => x - y), order, "주 버튼이 맨 오른쪽이 아니다");
  assert.match(box, /<Why id="orb-why" why=\{idleWhy\} \/>/, "이유 줄이 FormActions 밖(왼쪽)이다");
  assert.doesNotMatch(org, /모델에게 위임하면<br \/>여기에 보여요/);
  assert.match(org, /data-testid="orb-empty-slot" className="flex size-20 [^"]*rounded-full border-2 border-dashed/, "빈 자리가 지금 오브(80px)와 같은 크기가 아니다");
});

test("ORB-316 5 다른 변경 카드: 답 줄은 남은 폭이 좁으면 다음 줄로 - 50px 칸에 갇혀 '변경에|는'처럼 꺾이지 않는다", () => {
  const r = ui("pages/repo.tsx");
  assert.match(r, /meta=\{<span>/, "답 설명은 목록의 덧붙임으로 내려간다");
  // 다른 변경 카드 줄 그 자체에 묶는다 - 파일의 다른 wrapTitle 로 통과하지 않게(fix12 리뷰)
  assert.match(r, /title=\{attention\?\.title \?\? "다른 변경의 결정 카드"\} wrapTitle\r?\n\s*meta=\{<span>\{o\.answer \? /, "좁은 화면에서 제목을 숨기지 않는다");
  assert.doesNotMatch(r, /<span className="flex-1[^\n]*답:/, "답을 좁은 한 칸에 가두지 않는다");
});

test("ORB-316 6 빈 프로젝트: 에이전트 만들기 버튼에도 「+」 · 저장소가 없으면 '감시 branch' 줄을 그리지 않는다", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /\{plus && a\.create && <Plus \/>\}/);
  assert.match(c, /action=\{why === null \? <NeedButtons actions=\{\[action\]\} plus \/> : <Why why=\{why\} \/>\}/, "AgentEmpty 버튼에 + 가 없다");
  const p = ui("pages/projects.tsx");
  assert.match(p, /\{p\.repos\.length > 0 && <WatchBranches /, "저장소 0개인데 감시 branch 줄이 보인다");
});

test("ORB-316 7 프로젝트 이슈 목록: 상태 표지 폭이 달라도 제목은 같은 x 에서 시작(고정 폭 칸)", () => {
  const p = ui("pages/projects.tsx");
  assert.match(p, /icon=\{<WorkIcon status=\{w\.status\} className="size-4" \/>\}/, "상태 기호는 같은 16px 폭으로 제목 앞에 온다");
  assert.match(p, /badges=\{<StateBadge k=\{w\.status\} table=\{WORK\} \/>\}/, "상태 이름과 색을 잃으면 안 된다");
});

test("ORB-316 9 새 예산 정책: 꺼진 「만들기」 이유는 FormActions 로 버튼 줄 아래 오른쪽", () => {
  const b = ui("pages/budget.tsx");
  const box = formActionsAround(b, "disabledReason={createWhy}");
  assert.match(box, /<Plus \/> 만들기/);
  assert.doesNotMatch(b, /<div className="mt-4 flex flex-wrap justify-end gap-y-1\.5">\n\s*<ActionButton/, "FormActions 아닌 div - 이유가 폼 왼쪽 끝으로 떨어진다");
});

test("ORB-316 10 실행 환경 「바꾸기」: 지금 실행 환경과 같아 꺼지면 이유가 눈에 보이는 한 줄(버튼 아래 오른쪽) - title 에만 두지 않는다", () => {
  const e = ui("pages/exec.tsx");
  assert.match(e, /export const EXEC_SAME_WHY = "지금 실행 환경과 같아요 - 다른 실행 환경을 고르면 바꿀 수 있어요";/);
  assert.match(e, /projects\.length > 0 && <p[^>]*>\{locations\.length < 2 \? "고를 다른 실행 환경이 없어요 - 먼저 실행 환경을 만들어 주세요" : EXEC_SAME_WHY\}/);
  assert.doesNotMatch(e, /title=\{pick === p\.execLocation \?/, "이유가 마우스 올림(title)에만 있다");
  // ORB-318 S124 로 viewer 이유가 앞에 붙었다 - 같은 disabledReason 이 FormActions 안에 있는지 본다
  formActionsAround(e, "disabledReason={manageWhy !== null ? (quiet ? null : manageWhy) : target === undefined");
});

test("ORB-316 재확인 4 머지 게이트 열린 필수 지적: 꺼진 「고쳤음」·「수용」의 이유를 목록 아래 오른쪽 한 줄로(지적마다 되풀이 없이)", () => {
  const g = ui("components/merge-gate.tsx");
  assert.match(g, /export const FINDING_REASON_WHY = "위 '처리 이유' 칸을 채우면 「고쳤음」·「수용」을 누를 수 있어요";/);
  assert.match(g, /const resolveWhy = firstWhy\(why, \[reason\.trim\(\) === "", FINDING_REASON_WHY\]\);/);
  const box = g.slice(g.indexOf('id="open-findings"'), g.indexOf("{!gate.refreshing && needsHuman(g)"));
  assert.match(box, /disabled=\{resolveWhy !== null\}/);
  assert.doesNotMatch(box, /disabled=\{reason\.trim\(\) === "" \|\| why !== null\}/, "이유 없이 꺼진다");
  // ORB-514 R33: viewer 는 머리 역할 안내 한 줄만 - 지적 이유 줄은 결정할 수 있는 사람에게
  assert.match(box, /<\/ul>\n\s*\{!viewer && !gate\.refreshing && <Why id="findings-why" why=\{resolveWhy\} className="text-right" \/>\}/, "이유 줄이 지적 목록 아래 오른쪽에 없다");
});

test("ORB-316 재확인 5 새 예산 정책: '같은 정책이 이미 있어요' 전문은 노란 상자에 한 번 - 버튼 아래는 위 「그 정책 고치기」를 가리키는 짧은 말", () => {
  const b = ui("pages/budget.tsx");
  assert.match(b, /\[dup !== null, BUDGET_DUP_WHY\]\);/);
  assert.equal((b.match(/같은 범위·지표·집계 기간의 정책이 이미 있어요/g) ?? []).length, 1, "같은 경고 문장이 두 번"); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  assert.doesNotMatch(BUDGET_DUP_WHY, /같은 범위·지표·(창|집계 기간)의 정책/);
  assert.match(BUDGET_DUP_WHY, /「그 정책 고치기」/);
  assert.ok(b.includes("그 정책 고치기\n"), "버튼 아래 말이 가리키는 버튼 이름이 상자에 없다");
});

test("ORB-316 재확인 6 Telegram 알림 채널 카드: 한국어 이름표('보내는 곳(토큰 포함)'·'대화방')는 비례 글꼴, 주소·id 만 고정폭", () => {
  const c = ui("pages/channels.tsx");
  assert.match(c, /<p className="text-xs text-warn">기본 Telegram 서버 대신 별도 서버로 토큰을 보내요\. <CodeHint code=\{channelHost\(ch\.config\.apiBase\)\}/);
  assert.match(c, /<p className="text-xs text-muted-foreground">대화방 <IdChip id=\{ch\.config\.chatId\}/);
  assert.match(c, /return new URL\(raw\)\.host/);
  assert.doesNotMatch(c, /title=\{ch\.config\.(?:url|apiBase)\}|>\{ch\.config\.(?:url|apiBase)\}</);

});

test("ORB-316 재확인 8 만들기 대화 닫기 확인창: '다시 열 수 없어요' - 실행 버튼은 위험 색(#251 확인창 모양)", () => {
  const s = ui("pages/skill-draft.tsx");
  const at = s.indexOf("confirmTitle={CLOSE_DRAFT.title}");
  const tag = s.slice(s.lastIndexOf("<ActionButton", at), at);
  assert.match(tag, /\sdanger\s/, "닫기 확인 버튼이 보라색 기본 버튼이다");
  // ActionButton 은 danger 면 확인창 실행 버튼을 destructive 로 그린다
  assert.match(ui("components/common.tsx"), /variant=\{danger \? "destructive" : "default"\}/);
});

test("ORB-316 재확인 9 닫힌 스킬 만들기 화면: '닫힌 대화예요'는 머리에 한 번 - 꺼진 버튼마다 되풀이하지 않는다", () => {
  assert.equal(draftLockWhy({ status: "closed", busy: null }), DRAFT_CLOSED_WHY, "닫힘 판정은 그대로(버튼은 꺼진다)");
  assert.equal(draftButtonWhy(DRAFT_CLOSED_WHY, true), null);
  assert.equal(draftButtonWhy("보낼 말을 적어 주세요", false), "보낼 말을 적어 주세요", "열린 대화의 이유 줄은 그대로");
  const s = ui("pages/skill-draft.tsx");
  assert.match(s, /\{closed && <div className="lg:col-span-2" data-testid="draft-closed"><Notice tone="muted">\{DRAFT_CLOSED_WHY\}<\/Notice><\/div>\}/);
  // 보내기·멈추기·시험 문장 저장·시험 돌리기·의견 저장·의견 반영해 고치기·제안하기 + 질문 카드
  assert.equal((s.match(/draftButtonWhy\(/g) ?? []).length, 8, "닫힘 이유를 숨기지 않은 버튼이 있다");
  for (const raw of ["disabledReason={sendWhy}", "disabledReason={saveWhy}", "disabledReason={testWhy}", "disabledReason={lockWhy}", "disabledReason={improveWhy}", "disabledReason={editWhy}", "<Why why={lockWhy} />"])
    assert.ok(!s.includes(raw), `닫힌 대화에서 같은 이유가 되풀이된다: ${raw}`);
});

test("ORB-316 persons 1(Major I-15) viewer 비상 정지 칸: 꺼진 이유 줄이 가로 칸의 셋째 칸이 되어 설명 칸을 0 폭으로 밀지 않는다 - 버튼과 이유를 폭이 묶인 한 묶음에", () => {
  const h = ui("pages/heartbeat.tsx");
  const panel = h.slice(h.indexOf('<section className="surface flex flex-col gap-4 p-5 sm:flex-row sm:items-end">'), h.indexOf("<OctagonPause /> 모두 멈춤"));
  assert.ok(panel.length > 0, "비상 정지 칸을 찾지 못했다");
  assert.match(panel, /<\/div>\n[^\n]*\n\s*<FormActions className="shrink-0 sm:max-w-64">\n\s*<ActionButton\n\s*onAct=\{\(r: string\) => post\("\/api\/heartbeat\/estop"/, "「모두 멈춤」이 칸의 바로 아래 자식 - 이유 줄(p)이 가로 칸의 셋째 칸으로 붙는다");
  assert.match(h, /<OctagonPause \/> 모두 멈춤\n\s*<\/ActionButton>\n\s*<\/FormActions>/);
  // ActionButton 은 버튼 뒤에 이유 줄(p)을 형제로 그린다 - 그래서 묶음이 필요하다(이 전제가 바뀌면 이 시험도 다시 본다)
  assert.match(ui("components/common.tsx"), /export function FormActions[^]*?\[&>p\]:basis-full/);
});

test("ORB-316 persons 3 하트비트 머리: 꺼진 「점검 추가」에 이름을 붙인 이유 한 줄 - 두 버튼은 한 줄, 이유는 그 아래 오른쪽", () => {
  const h = ui("pages/heartbeat.tsx");
  const head = h.slice(h.indexOf("        actions={\n"), h.indexOf("<EstopPanel"));
  assert.match(head, /<FormActions>\s*<Button/);
  assert.match(head, /<StatusStrip[\s\S]*<ActionButton onAct=\{\(\) => post\("\/api\/heartbeat\/tick"/);
  assert.match(head, /aria-describedby=\{addRoutineWhy \? "routine-why-head" : undefined\}/);
  assert.match(head, /<Why id="routine-why-head" why=\{addRoutineWhy !== null \? `「점검 추가」 - \$\{addRoutineWhy\}` : null\} \/>\n\s*<\/FormActions>/, "머리의 꺼진 「점검 추가」 곁에 이유가 없다");
});

test("ORB-316 persons 2(H-19) 모니터링 이슈의 꺼진 「… 카드 만들기」: 그 버튼 줄 바로 아래 이유 한 줄", () => {
  const o = ui("pages/observe.tsx");
  assert.match(o, /\{a\.name\} 카드 만들기\n\s*<\/ActionButton>\n\s*\)\)\}\n\s*<\/div>\n[^\n]*\n\s*\{d\.actions\.length > 0 && !viewer && <Why id="action-card-why" why=\{actWhy\} \/>\}/); // ORB-537-10: viewer 면 이슈 상세 위 한 줄만
});
