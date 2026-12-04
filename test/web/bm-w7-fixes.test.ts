// w7 고침의 고정(ORB-362~370) - 델타 리뷰(fix5 → fix6d)와 예행 2회차(p2)에서 나온 것.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { settingsFrame } from "../helpers/settings-frame.ts";
import { deploymentView } from "../../ui/src/lib/deploy-text.ts";
import { ACTION_RUN, OTHER_ACTOR, otherActorName, SHARED_STATUS, STATE, TARGET_STATE, WORK } from "../../ui/src/lib/labels.ts";
import { type MergeGate, MERGED_NOW_MS, keepMergedNow } from "../../ui/src/lib/merge-gate.ts";
import { waitsOn, wakeLine, wakeTitle, wakeWho } from "../../ui/src/lib/pickup.ts";
import { hideCodes } from "../../ui/src/lib/run-text.ts";
import { probeUnchecked } from "../../ui/src/lib/setup.ts";

const SRC = new URL("../../ui/src/", import.meta.url);
const ui = (p: string): string => readFileSync(new URL(p, SRC), "utf8").replaceAll("\r\n", "\n");

test("방금 끝낸 merge 기억은 같은 읽기 응답에만 쓰고 새 응답 또는 기한 만료에 버린다", () => {
  const before = { gateHash: "h1" } as MergeGate;
  const m = { before, until: 1_000 + MERGED_NOW_MS };
  assert.equal(keepMergedNow(m, before, 1_000), true, "새 판정을 읽는 잠깐은 메운다");
  assert.equal(keepMergedNow(m, undefined, 1_000), false, "다른 대상의 최초 읽기에는 이전 결과를 붙들지 않는다");
  assert.equal(keepMergedNow(m, { ...before, gateHash: "h2" }, 1_000), false, "다른 판정에 기억을 붙들었다");
  assert.equal(keepMergedNow(m, { ...before }, 1_000), false, "같은 해시의 새 응답에 기억을 붙들었다");
  assert.equal(keepMergedNow(m, before, m.until), false, "기한이 지났는데 기억을 붙들었다");
  assert.ok(MERGED_NOW_MS > 0 && MERGED_NOW_MS <= 30_000, "기억을 너무 오래 붙든다");
  const r = ui("pages/repo.tsx");
  assert.match(r, /if \(!keepMergedNow\(mergedNow, gate\.data, Date\.now\(\)\)\) \{ setMergedNow\(null\); return; \}/);
  assert.match(r, /setTimeout\(\(\) => setMergedNow\(null\), Math\.max\(0, mergedNow\.until - Date\.now\(\)\)\)/);
  assert.match(r, /until: Date\.now\(\) \+ MERGED_NOW_MS \}\)/);
  assert.equal(r.split("setMergedNow(").length - 1, 4, "기존 merge와 결정 판 성공 때만 기억하고 효과 안에서만 지운다");
  assert.match(r, /const matchedGate = gateForCard\(gateRead\.data, cardView\);\s+const gate = \{\s+\.\.\.gateRead,\s+data: matchedGate,/);
  assert.match(r, /const settling = !!v && merged === null && gate\.error === null && mergedNow !== null &&\s+keepMergedNow\(mergedNow, gate\.data, Date\.now\(\)\)/);
});

test("누가 사람을 기다리나: 홈 피드와 같은 규칙 - 사람·Orbit·에이전트가 낸 것이 아니면 담당이 기다린다", () => {
  const lead = { id: "a1", role: "lead", projectId: "p1" };
  const dev = { id: "a2", role: "builder", projectId: "p1" };
  const row = (by?: string | null, agentId?: string | null) => ({ by, agentId, projectId: "p1" });
  assert.equal(waitsOn(lead, row()), true, "낸 이 없는 저장소 merge 결정");
  assert.equal(waitsOn(lead, row("")), true);
  assert.equal(waitsOn(lead, row("heartbeat")), true, "하트비트가 낸 막힘 카드 - 홈 피드는 담당이 묻는 것으로 그린다");
  assert.equal(waitsOn(lead, row("cli:orbit")), true, "터미널이 낸 카드");
  assert.equal(waitsOn(lead, row("person:u1")), false, "사람이 낸 카드는 그 사람이 묻는 것");
  assert.equal(waitsOn(lead, row("system")), false, "Orbit 이 낸 카드");
  assert.equal(waitsOn(lead, row("agent:a2")), false, "다른 에이전트가 낸 카드");
  assert.equal(waitsOn(dev, row("agent:a2")), true, "자기가 낸 카드");
  assert.equal(waitsOn(dev, row(null, "a2")), true, "자기 후보의 결정");
  assert.equal(waitsOn(dev, row("heartbeat")), false, "담당이 아니면 그 프로젝트의 결정을 기다리지 않는다");
  assert.equal(waitsOn(lead, { by: "heartbeat", projectId: "p2" }), false, "다른 프로젝트");
  // 홈 피드의 '묻는 이'도 같은 갈래 - 사람·Orbit·에이전트가 아니면 담당으로 떨어진다
  const h = ui("pages/home.tsx");
  const author = h.slice(h.indexOf("function authorFor"), h.indexOf("/** 경보 카드 제목"));
  assert.match(author, /if \(who\?\.kind === "person" && who\.id\) return/);
  assert.match(author, /if \(who\?\.kind === "system"\) return \{ kind: "system" \};/);
  assert.match(author, /const lead = dir\.leadOf\(projectId\);\n  return lead \? \{ kind: "agent", agent: lead \} : \{ kind: "system" \};/);
});

test("연결 확인: 다시 확인하라는 말은 '확인을 못 한' 주의에만 - 자동 확인이 도는 동안에는 눌러 달라고 하지 않는다", () => {
  const c = (code: string, level: "info" | "warn" | "error") => ({ code, level, message: code });
  assert.equal(probeUnchecked({ status: "warn", checks: [c("NETWORK", "warn"), c("CLI_LOGIN", "warn")] }), true);
  assert.equal(probeUnchecked({ status: "warn", checks: [c("NETWORK", "info"), c("API_KEY", "warn")] }), true);
  assert.equal(probeUnchecked({ status: "warn", checks: [c("API_KEY", "info"), c("PLAIN_HTTP", "warn")] }), false, "평문 http 허용은 설정이라 다시 눌러도 같다");
  assert.equal(probeUnchecked({ status: "warn", checks: [c("FAKE", "warn")] }), false);
  assert.equal(probeUnchecked({ status: "pass", checks: [c("NETWORK", "warn")] }), false, "통과한 결과에 다시 확인하라고 한다");
  assert.equal(probeUnchecked({ status: "fail", checks: [c("CLI_LOGIN", "error")] }), false);
  assert.equal(probeUnchecked(undefined), false);
  const f = ui("components/first-setup.tsx");
  assert.match(f, /\{why\}\{probeUnchecked\(p\) && " - 다음 칸으로 가도 돼요\. 다시 보려면 잠시 뒤 「연결 확인」을 눌러 주세요\."\}/);
  assert.doesNotMatch(f, /st === "warn" && " - 「연결 확인」/, "주의 결과면 이유와 상관없이 다시 확인하라고 한다");
  // 「이걸로 연결」이 모델을 만들고 자동으로 연결 확인까지 하는 동안: 목록은 이미 새 모델을 보이지만 '연결 확인 전'·버튼·'눌러 주세요'를 보이지 않는다(예행 측정 J1 - 그 말에 한 번 더 눌렀다)
  assert.match(f, /const \[connecting, setConnecting\] = useState<DetectedBrain\["kind"\] \| null>\(null\);/);
  assert.match(f, /const connect = \(kind: DetectedBrain\["kind"\]\) => \{ setConnecting\(kind\); return connectNow\(kind\)\.finally\(\(\) => setConnecting\(null\)\); \};/);
  // 지금 연결하는 그 종류의 줄만 - 한 번도 확인하지 않은 다른 종류의 모델 줄까지 '연결 확인 중'으로 바뀌고 그 줄의 버튼이 사라졌다(델타 리뷰 fix7c)
  assert.match(f, /const auto = connecting === b\.kind && st === undefined;/);
  assert.match(f, /\{auto \? <Tone tone="info"><span role="status">연결 확인 중…<\/span><\/Tone> : st === undefined \? /);
  assert.match(f, /\{owner && !auto && \(/);
  assert.match(f, /\{existing\.length > 0 && \(connecting === d\.kind \? <span[^>]*>연결을 확인하는 중이에요…<\/span> : /);
  // 단위는 예산 화면과 같은 '회'
  assert.match(f, /<span className="text-sm text-muted-foreground">회<\/span><\/span>/);
});

test("배포 진행: 원인 코드는 막힘·실패·모름에만, 앱 확인을 건너뛴 빌드는 끝을 표시한다", () => {
  const view = (status: string, appVerification = "앱 검증 대기", reason = "") => deploymentView({ status, reason, appVerification } as never);
  // 요청 준비(reserved)도 도는 중이다 - 준비 중인 배포에 ATTEMPT_RESERVED 코드를 붙이지 않는다
  for (const s of ["reserved", "queued", "running"]) assert.equal(view(s, "앱 검증 대기", s === "reserved" ? "ATTEMPT_RESERVED" : "").calm, true, s);
  assert.equal(view("succeeded", "앱 검증 미설정").calm, true);
  assert.equal(view("succeeded", "앱 자료의 커밋 일치").calm, true);
  assert.equal(view("succeeded", "앱 검증 대기").calm, true);
  // 서버가 실제로 내는 값(src/deploy/jenkins.ts: 커밋이 다르면 '앱 자료 미확인')
  assert.equal(view("succeeded", "앱 자료 미확인").calm, false, "앱을 확인하지 못한 성공에는 코드가 남아야 한다");
  for (const s of ["failed", "aborted", "held"]) assert.equal(view(s, "앱 검증 대기", "JENKINS_FAILURE").calm, false, s);
  assert.equal(view("unknown", "원격 배포 결과 미확인", "OWNER_ACKNOWLEDGED_UNKNOWN").calm, false, "결과를 모르는 배포에는 코드가 남아야 한다");
  const skipped = view("succeeded", "앱 검증 미설정");
  assert.match(skipped.text ?? "", /확인하지 않았어요\. 더 기다릴 것은 없어요\.$/);
  assert.equal(skipped.steps[5]!.state, "done", "앱 확인이 미설정이면 배포는 끝난 상태다");
  assert.equal(skipped.steps[5]!.label, "끝 · 앱 확인 안 함");
  assert.equal(skipped.steps[4]!.state, "skipped");
  assert.notEqual(skipped.tone, "ok");
  const d = ui("components/deploy.tsx");
  assert.match(d, /<StatusStrip[^]*?code=\{view\.calm\?undefined:why\.code\}/);
});

test("배포 칸: 구성원인지 읽는 중에도 칸 제목이 먼저 - 구성원이 아니라고 확인된 사람에게만 칸이 없고(읽기 실패는 '확인 못 함'), 배포 API 는 읽을 수 있을 때만 부른다", () => {
  const d = ui("components/deploy.tsx");
  assert.match(d, /function useDeployReadable\(projectId:string\|null\|undefined\):boolean\|undefined\|Error \{/);
  // 구성원 목록 읽기에 실패하면 '구성원 아님'(false)이 아니라 그 오류를 돌려준다 - 구성원에게 '구성원만 볼 수 있어요'라고 말하거나 칸을 통째로 지우지 않게(델타 리뷰 fix7c)
  assert.match(d, / if\(owner\)return true;\n if\(detail\.data\)return detail\.data\.members\.some\(m=>m\.personId===session\?\.person\.id\);\n if\(!projectId\)return false;\n return detail\.error\?\?undefined;/);
  assert.match(d, / if\(readable instanceof Error\)return <Section id="deploy-panel" title=\{settings\?"배포 대상":"배포"\}[^\n]*<ErrorState error=\{readable\} onRetry=\{\(\)=>bumpChange\(\)\}\/><\/Section>;\n/);
  assert.ok(d.indexOf(" if(readable instanceof Error)return <Section") < d.indexOf(" if(!q.data)return readable!==false?"), "읽기 실패가 '읽는 중' 갈래로 먼저 샌다");
  assert.match(d, /if\(!q\.data\)return readable!==false\?<Section id="deploy-panel" title=\{settings\?"배포 대상":"배포"\}[^]*?\{q\.error&&!q\.reloading\?<ErrorState error=\{q\.error\} onRetry=\{q\.reload\}\/>:<p role="status"[^>]*>\{q\.slow\?TARGETS_SLOW:"배포 대상을 읽는 중이에요…"\}<\/p>\}\s*<\/Section>:null;/);
  // 모르는 동안(undefined)에는 배포 API 를 부르지 않는다 - 구성원이 아닌 사람의 화면이 403 을 내지 않게
  assert.match(d, /const localTargets=useApi<DeployTargetList>\(!targetRead&&readable===true\?"\/api\/deploy\/targets\?projectId="\+enc\(projectId\):null\);/);
  assert.equal(d.match(/useApi<[^\n]+>\(readable===true/g)?.length, 3, "기록·소스·카드의 기록은 모두 '읽을 수 있음'일 때만");
  for (const component of ["DeployResultBadge", "DeployApproval"]) {
    const at = d.indexOf(`export function ${component}`);
    assert.ok(at >= 0 && d.slice(at).split("\n")[1]?.trim() === "const {readable,q}=useApprovalDeployments(a.projectId);");
  }
  assert.doesNotMatch(d, /\(readable\?"\/api|\(readable&&/);
  assert.match(d, /:readable===undefined\?<p className="text-xs text-muted-foreground">배포 기록을 읽는 중이에요…<\/p>\n  :readable instanceof Error\?<ErrorState error=\{readable\} onRetry=\{\(\)=>bumpChange\(\)\}\/>\n  :!readable\?/);
});

test("변경 화면 머리: 이슈 이름은 서버가 카드와 함께 준 것(c.work) - 홈의 결정 줄에 기대지 않고, 프로젝트·저장소 이름을 되풀이하지 않는다", () => {
  const r = ui("pages/repo.tsx");
  assert.match(r, /const asked = c\.work \?\? null;/);
  assert.doesNotMatch(r, /const asked = [^\n]*dir\.attention/, "카드를 적용해 홈의 줄이 사라지면 이름도 사라진다");
  // 글 속 링크는 색만으로 가르지 않는다(밑줄)
  assert.match(r, /\{asked && <><a href=\{.#\/work\/\$\{enc\(asked\.id\)\}.\} className="[^"]*\bunderline underline-offset-2">\{collapseWorkTitle\(asked\.title\)\}<\/a> · <\/>\}/);
  assert.match(ui("lib/types.ts"), /work\?: \{ id: string; title: string \} \| null;/);
  // push 결과도 맨 위 띠가 말한다(결과가 아래 push 칸에만 있었다) - 서버가 준 merge 커밋과 같은 커밋일 때만
  // 이미 원격에 올라가 있던 커밋에도 같은 띠가 뜬다(push 미리 보기 up-to-date) - 누가 올렸는지 단정하지 않는 말
  assert.match(r, /pushedNow !== null && pushedNow === merged\.newOid \? "원격 branch에 커밋이 올라가 있어요\."/);
  assert.match(ui("components/merge-gate.tsx"), /onPushed=\{\(sha\) => \{ setPushed\(sha\); onPushed\?\.\(sha\); \}\}/);
});

test("목표·예산·출처별 근거: 줄이면서 사실을 빼지 않는다", () => {
  const g = ui("pages/goals.tsx");
  assert.doesNotMatch(g, /숫자를 누르면/, "없어진 숫자 링크를 가리킨다");
  assert.match(g, /이슈를 읽지 못했어요 - 위의 「이슈 목록 보기」로 이슈 목록에서 볼 수 있어요\./);
  assert.match(g, /<ListRow twoLine title=\{g\.title\}/, "긴 목표 제목이 진척 숫자를 폭 0 으로 누른다");
  // 모르는 상태를 다른 상태로 그리지 않는다(fail-closed)
  assert.match(g, /badges=\{Object\.hasOwn\(WORK, w\.status\) \? <StateBadge k=\{w\.status\} table=\{WORK\} \/> : <StateBadge k="unknown" text="확인 못 함" \/>\}/);
  const b = ui("pages/budget.tsx");
  // 좁은 화면에서 버튼 안의 카드 상태 표지를 숨기는 대신 같은 표지를 줄의 표지 자리에 둔다(둘 가운데 하나는 늘 보인다)
  assert.match(b, /\{p\.openIncident\?\.approvalId && !keptNote && p\.openIncident\.approvalStatus && <StateBadge k=\{p\.openIncident\.approvalStatus\} className="sm:hidden" \/>\}/);
  assert.match(b, /\{p\.openIncident\?\.approvalId && !keptNote && <Button[^\n]*\{p\.openIncident\.approvalStatus && <StateBadge k=\{p\.openIncident\.approvalStatus\} className="hidden min-h-6 sm:inline-flex" \/>\}/);
  // 풀린 사건은 지금 멈춘 것처럼 그리지 않는다
  // 열린 멈춤(hard)은 막힘이라 원인 코드 표지가 붙는다(경고·풀린 사건에는 붙이지 않는다)
  assert.match(b, /badges=\{i\.resolvedAt \? <Tone tone="muted"><span aria-hidden="true">✓<\/span> 풀림<\/Tone> : <><StateBadge k=\{i\.level\} table=\{INCIDENT_STATE\} \/>\{i\.level === "hard" && <CodeHint code="BUDGET_HARD" \/>\}<\/>\}/);
  // 풀린 줄의 시각은 풀린 때다 - 연 때를 '풀림' 옆에 두면 그때 풀린 것처럼 읽힌다
  assert.match(b, /time=\{<When iso=\{i\.resolvedAt \?\? i\.openedAt\} \/>\}/);
  assert.match(b, /i\.resolvedAt \? .\$\{INCIDENT_STATE\[i\.level\]\?\.text \?\? "멈춤"\} → \$\{RESOLUTION\[i\.resolution \?\? ""\] \?\? "풀림"\}. : "열림"/);
  // 출처별 근거: 가운데 칸(상태 표지)이 폭 0 으로 눌려 글이 한 글자씩 쪼개지지 않게 바닥 폭
  assert.match(ui("components/provenance.tsx"), /<div className="min-w-40 flex-1 space-y-1\.5">\{children\}<\/div>/);
});

test("상세 화면 틀: 프로젝트·에이전트 상세는 머리 아래 첫 단만 본문 + 오른쪽 곁칸(속성) - 줄이 긴 목록(최근 실행)과 설정은 그 아래 전폭", () => {
  const GRID = '<div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_280px]">';
  for (const [f, label, recent] of [["pages/org.tsx", "에이전트 속성", "{chat !== null && recentRuns}"], ["pages/projects.tsx", "프로젝트 속성", '<Section title="최근 실행"']] as const) {
    const s = ui(f);
    assert.equal(s.split(GRID).length - 1, 1, f + ": 곁칸 틀이 없다");
    const grid = s.indexOf(GRID);
    const aside = s.indexOf('<aside className="min-w-0 lg:sticky lg:top-4" aria-label="' + label + '">');
    const asideEnd = s.indexOf("</aside>", aside);
    const runs = s.indexOf(recent, grid);
    const settings = s.indexOf('<Section title="설정" variant="boxed">');
    assert.match(s.slice(aside), /^<aside[^>]*>\n\s*<Section title="속성">\n\s*<KV/, f + ": 곁칸의 속성 표");
    // 틀은 곁칸 바로 뒤에서 닫힌다(첫 단만) - 곁칸 옆에 실행 목록을 두면 1280px 에서 본문이 652px 로 줄어 실행 줄이 서너 줄로 접혔다
    assert.match(s.slice(asideEnd), /^<\/aside>\n\s*<\/div>\n/, f + ": 곁칸 뒤에서 틀이 닫히지 않는다");
    assert.ok(grid >= 0 && grid < aside && aside < asideEnd && asideEnd < runs && runs < settings, f + ": 순서가 '첫 단(본문 + 속성) → 최근 실행 → 설정'이 아니다");
  }
  const o = ui("pages/org.tsx");
  // 에이전트: 첫 단에는 대화. 대화가 없는 에이전트(은퇴·프로젝트 없음)는 최근 실행이 그 자리에 선다(첫 단이 비지 않게) - 같은 목록을 두 번 그리지 않는다
  assert.match(o, /const chat = a\.projectId && a\.status !== "retired" \? \(\n\s*<Section title="대화"[^]*?\n\s*<\/Section>\n\s*\) : null;\n/, "대화가 없을 때 null 이 아니면 최근 실행이 두 번 그려지거나 한 번도 안 그려진다");
  assert.match(o, /\n\s*\{chat !== null && recentRuns\}\n/);
  assert.match(o, /<div className="min-w-0 space-y-7">\n\s*\{chat \?\? recentRuns\}\n\s*<\/div>/);
  assert.equal(o.split("recentRuns}").length - 1, 2, "최근 실행을 그리는 자리는 둘(첫 단 또는 그 아래) 가운데 하나만 참이다");
  const settingsAt = o.indexOf('<Section title="설정" variant="boxed">');
  const settings = o.slice(settingsAt, o.indexOf("오브 꾸미기</summary>", settingsAt));
  assert.ok(settings.length > 0, "설정 상자를 찾지 못했다");
  assert.doesNotMatch(settings, /\["에이전트 id"|\["깨우는 간격"|\["보고 대상"/, "읽기 전용 속성이 설정 상자에 남았다");
  assert.match(settings, /<ReportsToEditor /);
  const p = ui("pages/projects.tsx");
  assert.doesNotMatch(p, /<p className="flex flex-wrap gap-2 text-xs">프로젝트 id/, "속성이 설정 상자 끝의 맨 글로 남았다");
  // 프로젝트: 첫 단은 기다리는 결정·이슈·배포 대상까지
  const deploy = p.indexOf('<DeployPanel projectId={p.id} settings actionVariant="outline" targetRead={targets} />');
  assert.ok(p.indexOf(GRID) < deploy && deploy < p.indexOf('aria-label="프로젝트 속성"'), "배포 대상이 첫 단 밖에 있다");
  // 상자 안 상자: 배포 카드 받기의 '먼저 할 일' 띠를 테두리 상자로 한 번 더 감싸지 않는다
  assert.match(ui("components/deploy.tsx"), /return need\?<div id=\{DEPLOY_FORM_ID\} tabIndex=\{-1\} className="min-w-0 space-y-2"><h3 className="text-sm font-medium">배포 카드 받기<\/h3><NeedBox need=\{need\}\/><\/div>/);
});

test("조용한 상태 표지의 기호: 꺼짐·은퇴·아직 안 함·확인 전·실행과 이슈 취소는 ○, SLA 표기는 내보내기와 동일 · 이슈 상태 표에서는 두 상태가 같은 기호를 쓰지 않는다", () => {
  // 비어 있음 = ○ - 문장처럼 긴 표지에 '-' 를 쓰면 빠진 글자나 목록 점처럼 보인다
  for (const [name, s] of [["미실행", STATE.NOT_RUN], ["은퇴", STATE.retired], ["실행 안 함", ACTION_RUN["not-run"]], ["꺼짐", TARGET_STATE.archived]] as const) assert.equal(s!.sym, "○", name);
  assert.match(ui("lib/skills.ts"), /retired: \{ label: "꺼짐", sym: "○", tone: "muted" \}/);
  // ORB-510 R10: 하트비트의 '무인 실행 꺼짐'은 공용 표의 꺼짐(○ · muted)을 그대로 쓴다
  assert.match(ui("pages/heartbeat.tsx"), /return \{ \.\.\.SHARED_STATUS\.disabled, text: "무인 실행 꺼짐 · 변경은 알림만" \};/);
  assert.deepEqual([SHARED_STATUS.disabled.sym, SHARED_STATUS.disabled.tone], ["○", "muted"]);
  assert.match(ui("pages/exec.tsx"), /<Tone tone="muted"><span aria-hidden="true">○<\/span> 확인 전<\/Tone>/);
  assert.match(ui("pages/exec.tsx"), /<Tone tone="muted"><span aria-hidden="true">○<\/span> 아직 연결 확인 전<\/Tone>/);
  assert.match(ui("pages/trackers.tsx"), /<Tone tone="muted"><span aria-hidden="true">○<\/span> 확인 전<\/Tone>/);
  for (const f of ["pages/exec.tsx", "pages/trackers.tsx", "pages/heartbeat.tsx"]) assert.doesNotMatch(ui(f), /<Tone tone="muted">- |sym: "-"/, f);
  // 실행·이슈 취소는 ORB-390의 ○. SLA는 서버 보고서와 함께 바꿀 때까지 두 표가 동일해야 한다.
  assert.equal(STATE.cancelled!.sym, "○");
  assert.equal(WORK.cancelled!.sym, "○");
  assert.match(ui("pages/brains.tsx"), /aria-hidden="true">○<\/span> 읽기 전용 확인 안 함/);
  const sla = ui("pages/sism.tsx");
  assert.match(sla, /\n  none: \{ sym: "-", text: "기한 없음", tone: "muted" \},/);
  assert.match(sla, /\n  closed: \{ sym: "-", text: "취소", tone: "muted" \},/);
  // 이슈 표: 상태마다 기호가 다르다 - 백로그 ◌ 와 취소가 같은 모양이면 색·글자를 못 읽는 자리에서 둘을 가를 수 없다(SLA 표는 서버 보고서와 글자까지 같아야 해서 orb187-server 가 따로 본다)
  const syms = Object.values(WORK).map((s) => s.sym);
  assert.equal(new Set(syms).size, syms.length, "이슈 상태 표에 같은 기호가 둘 있다: " + syms.join(" "));
});

test("낸 이 이름표: 서버 안의 부품(모니터링·하트비트)은 사람 말로, 모르는 값은 그대로 - 디렉터리가 이름 규칙을 공유한다", () => {
  assert.deepEqual({ ...OTHER_ACTOR }, { observe: "모니터링", heartbeat: "하트비트" });
  // 이름 규칙은 순수 함수 하나 - 터미널·Orbit·서버 부품·모르는 값
  for (const [raw, name] of [["cli:mina", "터미널 · mina"], ["cli", "터미널"], ["system", "Orbit"], ["", "Orbit"], ["observe", "모니터링"], ["heartbeat", "하트비트"], ["zzz", "zzz"]] as const) assert.equal(otherActorName(raw), name, raw);
  // 디렉터리도 이름을 따로 짓지 않는다(세 갈래 모두 같은 함수)
  const dirSrc = ui("hooks/use-directory.tsx");
  assert.equal(dirSrc.split("name: otherActorName(a), kind: ").length - 1, 3, "디렉터리가 터미널·Orbit·부품 이름을 따로 짓는다");
  assert.doesNotMatch(dirSrc, /name: ["`]터미널|name: "Orbit"/);
});

test("접힌 사이드바(아이콘만): 안 보이는 묶음 이름표가 윗 묶음 마지막 항목의 누름을 가로채지 않는다", () => {
  // 이름표는 접히면 -mt-8 · opacity-0 으로 윗 항목 위에 겹친다 - pointer-events 를 끄지 않으면 768px 에서 '승인 카드'·'모니터링'·'스킬' 아이콘의 가운데·아래가 눌리지 않았다(기준선에도 있던 결함)
  const s = ui("components/ui/sidebar.tsx");
  const at = s.indexOf('data-sidebar="group-label"');
  assert.ok(at > 0);
  assert.match(s.slice(at, at + 900), /group-data-\[collapsible=icon\]:pointer-events-none group-data-\[collapsible=icon\]:-mt-8 group-data-\[collapsible=icon\]:opacity-0/);
  // 같은 꼴(-mt-8 로 윗 항목에 겹치는 안 보이는 것)이 다른 자리에 pointer-events 없이 생기지 않는다
  for (const m of s.matchAll(/"[^"]*group-data-\[collapsible=icon\]:-mt-8[^"]*"/g)) assert.match(m[0], /group-data-\[collapsible=icon\]:pointer-events-none/, m[0].slice(0, 80));
});

test("위치 줄의 구분 기호는 흐리게 깎지 않는다(대비 4.5 이상) · 스킬 이름은 좁은 화면에서 잘리지 않고 줄바꿈한다", () => {
  const c = ui("components/common.tsx");
  const nav = c.slice(c.indexOf('<nav aria-label="위치"'), c.indexOf("</nav>", c.indexOf('<nav aria-label="위치"')));
  assert.ok(nav.length > 0);
  assert.match(nav, /<span aria-hidden="true" className="text-subtle-foreground">\n\s*\/\n\s*<\/span>/);
  assert.doesNotMatch(nav, /opacity-/);
  assert.match(ui("pages/skills.tsx"), /<ListRow className="list-row-stack-sm" icon=\{<Eye className="size-4" \/>\} title=\{s\.name\} wrapTitle meta=/);
});

test("만들기 창: 열리면 첫 입력 칸에 초점 - 자료를 읽은 뒤 양식이 그려지는 창(이슈·목표)도 '닫기' 버튼에 초점이 남지 않는다", () => {
  const f = ui("components/spec-form.tsx");
  // 첫 칸 = 접힌 고급 칸과 체크 상자를 뺀 맨 앞 칸. 켜지 않은 양식(설정 화면들)은 초점을 건드리지 않는다
  assert.match(f, /\n  focusFirst = false,\n/);
  assert.match(f, /const firstField = focusFirst \? fields\.find\(\(f\) => !f\.advanced && f\.type !== "checkbox"\)\?\.name : undefined;/);
  assert.equal(f.split("autoFocus={f.name === firstField}").length - 1, 3, "선택·긴 글·한 줄 입력 세 가지 모두");
  // 에이전트 창은 탭이 먼저다 - 화살표로 탭을 옮기는 사람의 초점을 양식이 뺏지 않는다
  const d = ui("components/create-dialogs.tsx");
  assert.match(d, /<SpecForm\n(?:\s+[^\n]*\n)*?\s+focusFirst=\{kind !== "agent"\}\n/);
  // 설정 화면의 양식들은 켜지 않는다(화면을 열자마자 양식으로 초점이 튀지 않게)
  for (const p of ["pages/channels.tsx", "pages/exec.tsx", "pages/sism.tsx", "pages/trackers.tsx"]) assert.doesNotMatch(ui(p), /focusFirst/, p);
});

test("하트비트 최근 깨움 줄: 덧붙임이 좁은 칸에 눌리지 않게 제목 줄바꿈 줄(wrapTitle)을 쓴다 - 768px 에서 에이전트 이름이 'web-' 로 잘렸다", () => {
  type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
  const nodes = (v: unknown): Node[] => {
    if (Array.isArray(v)) return v.flatMap(nodes);
    if (!v || typeof v !== "object" || !("children" in v)) return [];
    if (typeof (v as Node).type === "function") {
      const { type, props, children } = v as Node;
      return nodes((type as (props: unknown) => unknown)({ ...props, children }));
    }
    return [v as Node, ...nodes(v.children)];
  };
  const module = { exports: {} as { WakeRow: (props: unknown) => Node } };
  const src = ui("pages/heartbeat.tsx") + "\nexport { WakeRow };";
  const { code } = transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });
  const mocks: Record<string, unknown> = {
    "@/components/common": new Proxy(settingsFrame, { get: (parts, key) => parts[String(key)] ?? String(key) }),
    "@/hooks/use-directory": { useDir: () => ({ projectOf: () => ({ name: "프로젝트" }) }) },
    "@/lib/pickup": { wakeLine, wakeTitle, wakeWho }, "@/lib/run-text": { hideCodes },
  };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  runInNewContext(code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
    require: (name: string) => mocks[name] ?? parts,
  });
  const rendered = nodes(module.exports.WakeRow({ w: {
    work: "pickup", source: "timer", reason: "오래 기다린 이슈를 진행해요", status: "done",
    outcome: "started", error: null, projectId: "p", agentId: "web-agent", coalesced: 2,
  } }));
  const rowText = rendered.find(n => Object.hasOwn(n.props, "data-list-row-text"));
  assert.ok(rowText);
  assert.match(String(rowText.props.className), /\bsm:flex-wrap\b/);
  const [title, meta] = nodes(rowText.children).filter(n => n.type === "span");
  assert.ok(title && meta);
  assert.equal(title.children[0], "이슈 가져오기 · 오래 기다린 이슈를 진행해요"); // ORB-510 R11: 집기 → 가져오기
  assert.match(String(title.props.className), /\[overflow-wrap:anywhere\]/);
  assert.doesNotMatch(String(title.props.className), /\btruncate\b/);
  // 640px 이상에서도 덧붙임에 14rem을 먼저 배정해서 자리가 모자라면 다음 줄로 보낸다.
  assert.ok(String(meta.props.className).split(/\s+/).includes("sm:flex-[1_1_14rem]"));
  assert.doesNotMatch(String(meta.props.className), /\btruncate\b/);
  assert.ok(nodes(meta).some(n => n.type === "AgentChip" && n.props.id === "web-agent"));
});

test("상세 화면(에이전트·프로젝트)은 결정 목록을 따로 다시 읽지 않는다 - 디렉터리의 것을 쓰고, 낡은 목록(가장 최근 읽기 실패)은 디렉터리가 알린다", () => {
  // /api/attention 은 저장소마다 git 을 여러 번 불러 한 번에 몇 초가 걸린다 - 화면을 열 때마다 다시 읽고 기다리면 상태 띠가 그동안 '읽는 중'이었다(기준선 0.1~0.4초 → 4~7초)
  for (const f of ["pages/org.tsx", "pages/projects.tsx"]) {
    const s = ui(f);
    assert.doesNotMatch(s, /useApi<[^>]*>\([^\n]*"\/api\/attention"/, f + ": 결정 목록을 화면에서 따로 읽는다");
    assert.match(s, /const attentionFailed = dir\.attentionError != null \|\| dir\.attentionStale === true;/, f);
    assert.match(s, /dir\.reloadAttention\?\.\(\)/, f + ": 「다시 읽기」가 디렉터리의 목록을 다시 읽지 않는다");
  }
  const d = ui("hooks/use-directory.tsx");
  assert.match(d, /\n      attentionError: att === undefined \? attention\.error : null,\n      attentionStale: att !== undefined && attention\.error != null,\n/);
  // 디렉터리의 뼈대 목록(사람·에이전트·프로젝트)을 못 읽은 것도 읽는 중과 가른다
  assert.match(d, /\n      readyError: \(people\.data === undefined \? people\.error : null\) \?\? \(agents\.data === undefined \? agents\.error : null\) \?\? \(projects\.data === undefined \? projects\.error : null\),\n/);
  assert.match(d, /people\.error, agents\.error, projects\.error, people\.reload, agents\.reload, projects\.reload, myRoles, attention\.data, attention\.error,/, "오류가 바뀌어도 디렉터리 값이 다시 계산되지 않는다");
});

test("모니터링: '모니터링 에이전트가 멈추면' 안내는 서버 규칙 그대로 - 이미 만든 이슈는 옮기지 않고, 받을 에이전트가 없으면 비워 둔다", () => {
  const ssh = ui("pages/observe-wizard.tsx");
  const cloud = ui("pages/observe-cloud-add.tsx");
  assert.match(ssh, /const agentField = \(\) => <>\s*\{select\("agentId"[\s\S]*?\{!!f\.projectId && <ObserveAgentHelp \/>\}/);
  assert.match(ssh, /aria-label="읽을 로그 설정"[\s\S]*?\{agentField\(\)\}/);
  assert.match(cloud, /\{!!f\.project && <>\s*\{choice\("agent"[^\n]*\n\s*<ObserveAgentHelp \/>/);
  const o = ui("components/observe-agent-help.tsx");
  assert.match(o, /<summary className="cursor-pointer">모니터링 에이전트가 멈추면 새 이슈는 누구에게 가나요\?<\/summary>/);
  assert.match(o, /모니터링 에이전트가 일할 수 없으면 프로젝트 담당 바로 아래에서 새 담당을 찾아요\./);
  assert.match(o, /<li>일할 수 있는 운영 에이전트를 먼저 골라요\.<\/li>\s*<li>없으면 일할 수 있는 구현 에이전트를 골라요\./);
  assert.match(o, /프로젝트 담당이 일할 수 없거나 맡을 에이전트가 없으면 담당을 비워 둬요\. 이슈에서 직접 골라 주세요\./);
  assert.match(o, /이미 만든 이슈의 담당은 그대로예요\./);
  assert.match(o, /보고 대상은 <a href="#\/org" className="underline">조직의 에이전트 설정<\/a>에서 바꿀 수 있어요\./);
  for (const page of [ui("pages/observe.tsx"), ssh, cloud, o]) {
    assert.doesNotMatch(page, /이슈를 맡은 에이전트가 멈추면/, "열린 이슈가 다른 에이전트에게 넘어간다고 말한다(서버는 옮기지 않는다)");
  }
  // 글이 기대는 서버 규칙(src/observe/group.ts routeAgent): 소스의 에이전트가 일할 수 있으면 그 에이전트, 아니면 활성 담당의 직속 ops → builder, 없으면 담당 없음
  const g = readFileSync(new URL("../../src/observe/group.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(g, /const assigned = listAgents\(app, \{ projectId \}\)\.find\(a => a\.id === sourceAgentId && canWork\(a\)\);/);
  assert.match(g, /if \(!lead \|\| !canWork\(lead\)\) return \{ id: null,/);
  assert.match(g, /filter\(\(a\) => canWork\(a\) && a\.reportsTo === lead\.id && \(a\.role === "ops" \|\| a\.role === "builder"\)\);/);
  assert.match(g, /candidates\.sort\(\(a, b\) => Number\(a\.role !== "ops"\) - Number\(b\.role !== "ops"\)/);
});

test("원격 추적 이름 도움말·운영 역할 풀이: 실제보다 크게 말하지 않고, 같은 창의 설명과 같은 말을 쓴다", () => {
  const d = ui("components/deploy.tsx");
  // 서버는 원격을 직접 보지 않는다 - 이 PC 가 마지막으로 받아 온 원격 branch 사본(refs/remotes/…)을 본다(src/deploy/card.ts)
  assert.match(d, /help="git 원격 이름이에요\. 배포할 커밋이 이 PC 가 마지막으로 받아 온\(fetch\) 그 원격의 branch 에 들어 있는지 확인해요\. 보통은 기본값 그대로 두면 돼요\."/);
  assert.doesNotMatch(d, /이 원격에 올라가 있는지 확인해요/);
  assert.match(readFileSync(new URL("../../src/deploy/card.ts", import.meta.url), "utf8"), /refs\/remotes\//);
  assert.match(ui("lib/setup.ts"), /\n  ops: "모니터링 에러 이슈 받기",\n/);
});
