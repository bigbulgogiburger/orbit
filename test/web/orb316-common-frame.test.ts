// ORB-316 — 공통 틀(#295·#305) 덜 맞은 자리(UAT45 Z-21·H-21·G-31·K-50·E-09·C-11·C-15·G-05·I-03·J-31). 고친 것을 되돌리면 이 단언들이 실패한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JOB_FIX_WHY, JOB_PATH_WHY, firstWhy, jobPathWhy } from "../../ui/src/lib/form-why.ts";
import { actionResultIsSentence } from "../../ui/src/lib/labels.ts";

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

test("ORB-316 1·3 배포 기록 줄: 고정폭은 id·번호에만, 한국어 낱말(대기열·빌드·미확인)은 비례 글꼴", () => {
  const d = ui("components/deploy.tsx");
  const row = d.slice(d.indexOf("<p className=\"flex flex-wrap gap-x-2"), d.indexOf("<p>{d.appVerification}</p>"));
  assert.doesNotMatch(row, /<p className="[^"]*font-mono/, "줄 전체에 고정폭을 걸었다 — '대기열'·'빌드'까지 ui-monospace");
  assert.match(row, /<span className="min-w-0 break-all font-mono">\{d\.id\}<\/span>/);
  assert.match(row, /· 대기열 \{d\.queueId==null\?"미확인":<span className="font-mono">#\{d\.queueId\}<\/span>\}/);
  assert.match(row, /· 빌드 \{d\.buildNumber==null\?"미확인":<span className="font-mono">#\{d\.buildNumber\}<\/span>\}/);
});

test("ORB-316 1 배포 대상 줄: 360 폭에서 낱말 가운데서 꺾지 않는다('SS / H 터널') — 긴 주소만 넘칠 때 아무 데서나", () => {
  const d = ui("components/deploy.tsx");
  const line = /<p className="([^"]*)">\{t\.endpoint\} · \{t\.job\} · \{TRANSPORT_TEXT/.exec(d);
  assert.ok(line, "대상 줄을 찾지 못했다");
  assert.doesNotMatch(line[1]!, /break-all/, "break-all 은 '터널'·'SSH' 가운데서도 꺾는다");
  assert.match(line[1]!, /break-keep/);
  assert.match(line[1]!, /\[overflow-wrap:anywhere\]/, "긴 주소가 칸 밖으로 넘친다");
});

test("ORB-316 3 배포 대상 칸 머리: 설명은 작은 부제, 「배포 대상 추가」는 머리 오른쪽 단추(저장소·에이전트 칸과 같은 틀)", () => {
  const d = ui("components/deploy.tsx");
  const panel = d.slice(d.indexOf("export function DeployPanel"));
  assert.match(panel, /<Section title=\{settings\?"배포 대상":"배포"\} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요\." action=\{addHead\}>/);
  assert.doesNotMatch(panel, /<p className="text-sm text-muted-foreground">사람이 적용한 카드로/, "설명이 본문 크기 문단으로 남았다");
  assert.match(panel, /const addHead=settings&&q\.data\.canConfigure\?<Button variant="ghost" size="sm" className="rounded-full" onClick=\{\(\)=>focusSection\(deployAddId\(projectId\)\)\}><Plus\/> 배포 대상 추가<\/Button>:undefined;/);
  // 머리 단추가 펼칠 양식의 id 는 그 양식(TargetEditor details)의 id 와 같다
  assert.match(d, /<details id=\{target\?undefined:deployAddId\(projectId\)\}/);
});

test("ORB-316 8 배포 대상 추가: job 안내는 칸 아래 한 번, 단추 아래 이유 줄은 FormActions 로 오른쪽", () => {
  // 순수: job 이 틀리면 단추 이유는 칸을 가리키는 짧은 말 — 같은 안내 전문이 두 번 나오지 않는다
  const job = jobPathWhy("../x");
  assert.equal(job, JOB_PATH_WHY);
  const save = firstWhy(null, job === null ? null : JOB_FIX_WHY);
  assert.equal(save, JOB_FIX_WHY);
  assert.notEqual(save, job);
  assert.match(JOB_FIX_WHY, /위 고정 job 칸/);
  const d = ui("components/deploy.tsx");
  assert.match(d, /const saveWhy=firstWhy\(missing,jobWhy===null\?null:JOB_FIX_WHY\);/);
  assert.doesNotMatch(d, /const saveWhy=firstWhy\(missing,jobWhy\);/, "칸 아래와 단추 아래에 같은 안내가 두 번");
  const box = formActionsAround(d, "연결 정보 저장</Button>");
  assert.match(box, /<Why id=\{id\+"save-why"\} why=\{saveWhy\}\/>/, "이유 줄이 단추와 같은 FormActions 안에 없다(왼쪽 끝에 붙는다)");
});

test("ORB-316 2 관측 행동 결과: 안내 문장은 비례 글꼴(진단 이유와 같게), 서버 출력 원문만 고정폭 pre", () => {
  assert.equal(actionResultIsSentence("실행했지만 실패했어요(종료 코드 4) — 서버: 권한이 모자라 보여요."), true);
  assert.equal(actionResultIsSentence("  결과 모름 — 연결이 끊겼어요"), true);
  assert.equal(actionResultIsSentence("Active: active (running)\nMain PID: 1234"), false, "서버 출력 원문은 고정폭으로 남는다");
  const o = ui("pages/observe.tsx");
  // ORB-314(실행 안 함·실패·모름은 문장)과 합침 — 성공이어도 안내 문장이면 비례(NOTE_CLASS), 성공한 서버 출력 원문만 pre
  assert.match(o, /e\.status === "succeeded" && !actionResultIsSentence\(e\.result\)\n\s*\? <pre className="whitespace-pre-wrap break-all text-xs">\{e\.result\}<\/pre>\n[^\n]*\n\s*: <p className=\{NOTE_CLASS\} data-testid="action-result-note">\{e\.result\}<\/p>\}/);
  assert.doesNotMatch(/const NOTE_CLASS = "([^"]*)"/.exec(o)![1]!, /font-mono/);
  const a = ui("pages/approvals.tsx");
  assert.match(a, /\{exec\.result && \(actionResultIsSentence\(exec\.result\) \? <p className="whitespace-pre-wrap break-words">\{exec\.result\}<\/p> : <pre/);
});

test("ORB-316 4 오브 꾸미기: 주 단추 「두뇌에게 맡기기」는 맨 오른쪽, 이유 줄은 단추 줄 아래 오른쪽 · '새 오브' 빈 칸은 지금 오브와 같은 크기의 자리", () => {
  const org = ui("pages/org.tsx");
  const box = formActionsAround(org, '"두뇌에게 맡기기"}</Button>');
  const order = ["기본으로</Button>", ">적용</Button>", '"두뇌에게 맡기기"}</Button>'].map((s) => box.indexOf(s));
  assert.ok(order.every((i) => i >= 0), "세 단추가 한 FormActions 안에 없다");
  assert.deepEqual([...order].sort((x, y) => x - y), order, "주 단추가 맨 오른쪽이 아니다");
  assert.match(box, /<Why id="orb-why" why=\{idleWhy\} \/>/, "이유 줄이 FormActions 밖(왼쪽)이다");
  assert.doesNotMatch(org, /두뇌에게 맡기면<br \/>여기에 보여요/);
  assert.match(org, /data-testid="orb-empty-slot" className="flex size-20 [^"]*rounded-full border-2 border-dashed/, "빈 자리가 지금 오브(80px)와 같은 크기가 아니다");
});

test("ORB-316 5 다른 변경 카드: 답 줄은 남은 폭이 좁으면 다음 줄로 — 50px 칸에 갇혀 '변경에|는'처럼 꺾이지 않는다", () => {
  const r = ui("pages/repo.tsx");
  const span = /<span className="([^"]*)">\{o\.answer \? `답:/.exec(r);
  assert.ok(span, "답 줄을 찾지 못했다");
  assert.doesNotMatch(span[1]!, /(^| )flex-1( |$)/, "flex-1(기준 폭 0) — 남은 좁은 칸에 갇힌다");
  assert.match(span[1]!, /flex-\[1_1_12rem\]/);
  assert.match(span[1]!, /break-keep/);
  assert.doesNotMatch(span[1]!, /break-words/);
});

test("ORB-316 6 빈 프로젝트: 에이전트 만들기 단추에도 「+」 · 저장소가 없으면 '지켜볼 가지' 줄을 그리지 않는다", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /\{plus && a\.create && <Plus \/>\}/);
  assert.match(c, /action=\{why === null \? <NeedButtons actions=\{\[action\]\} plus \/> : <Why why=\{why\} \/>\}/, "AgentEmpty 단추에 + 가 없다");
  const p = ui("pages/projects.tsx");
  assert.match(p, /\{p\.repos\.length > 0 && <WatchBranches /, "저장소 0개인데 지켜볼 가지 줄이 보인다");
});

test("ORB-316 7 프로젝트 일감 목록: 상태 표지 폭이 달라도 제목은 같은 x 에서 시작(고정 폭 칸)", () => {
  const p = ui("pages/projects.tsx");
  assert.match(p, /<span className="flex w-\[5\.5rem\] shrink-0"><StateBadge k=\{w\.status\} table=\{WORK\} \/><\/span>\n\s*<span className="min-w-0 flex-1 truncate text-sm font-medium" title=\{w\.title\}>/);
});

test("ORB-316 9 새 예산 정책: 꺼진 「만들기」 이유는 FormActions 로 단추 줄 아래 오른쪽", () => {
  const b = ui("pages/budget.tsx");
  const box = formActionsAround(b, "disabledReason={createWhy}");
  assert.match(box, /<Plus \/> 만들기/);
  assert.doesNotMatch(b, /<div className="mt-4 flex flex-wrap justify-end gap-y-1\.5">\n\s*<ActionButton/, "FormActions 아닌 div — 이유가 폼 왼쪽 끝으로 떨어진다");
});

test("ORB-316 10 실행 장소 「바꾸기」: 지금 장소와 같아 꺼지면 이유가 눈에 보이는 한 줄(단추 아래 오른쪽) — title 에만 두지 않는다", () => {
  const e = ui("pages/exec.tsx");
  assert.match(e, /export const EXEC_SAME_WHY = "지금 장소와 같아요 — 다른 장소를 고르면 바꿀 수 있어요";/);
  assert.match(e, /pick !== p\.execLocation \? "고른 장소를 찾지 못했어요 — 목록을 새로 읽어 주세요" : EXEC_SAME_WHY\}/);
  assert.doesNotMatch(e, /title=\{pick === p\.execLocation \?/, "이유가 마우스 올림(title)에만 있다");
  formActionsAround(e, "disabledReason={!locations.some(");
});
