// ORB-329 - 같은 말 두세 번·빈 상태·끝 알림·이유 자리·배포 기록 10줄(22곳). 고친 것을 되돌리면 여기 단언이 빨개진다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { unreadableBody } from "../../src/observe/index.ts";
import { PROBE_NOT_YET, envRejectText } from "../../ui/src/lib/brains.ts";
import { channelNameTaken, deliveryDetail, deliveryTitle } from "../../ui/src/lib/channel-text.ts";
import { DEPLOY_PAGE, deployMoreText } from "../../ui/src/lib/deploy-text.ts";
import { deployTargetsEmpty, onlyClosedWork, pickupAheadText, projectsEmptyHint } from "../../ui/src/lib/empty.ts";
import { WHY_CREATE_SCOPED } from "../../ui/src/lib/permissions.ts";
import { actionResultBody, actionRunToast } from "../../ui/src/lib/labels.ts";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const count = (s: string, needle: string): number => s.split(needle).length - 1;

test("ORB-329 1·2 배포 대상 칸: 「배포 대상 추가」 입구는 칸 머리 하나, 빈 상태 '아직 배포 대상이 없어요'는 한 번", () => {
  const d = read("ui/src/components/deploy.tsx");
  // 머리에는 owner용 링크와 그 외 역할의 꺼진 버튼 중 하나만 보여요.
  assert.match(d, /const addHead=settings&&\(q\.data\.canConfigure\s*\? [^\n]*href=\{deployWizardHref\(projectId\)\}[^\n]*배포 대상 추가[^\n]*\n\s*: [^\n]*disabled[^\n]*배포 대상 추가/);
  assert.doesNotMatch(d, /<summary[^>]*>배포 대상 추가<\/summary>/, "옛 접힘 줄 '▶ 배포 대상 추가'가 남았다");
  assert.equal(count(d, "href={deployWizardHref(projectId)}"), 1);
  // 이 칸에서 켜진 대상이 없으면 카드 받기 칸(같은 '아직 배포 대상이 없어요' + 세 번째 입구)을 그리지 않는다
  assert.match(d, /q\.data\.canApprove&&!\(settings&&!q\.data\.targets\.some\(t=>!t\.archived\)&&\(dir\.projectOf\(projectId\)\?\.repos\.length\?\?0\)>0\)&&<RequestCard/);
  // 빈 상태 안내는 실제 입구(칸 머리)를 가리킨다 - '아래'에 있던 접힘 줄은 없다
  assert.doesNotMatch(deployTargetsEmpty(0, true).hint, /아래 「배포 대상 추가」/);
  assert.match(deployTargetsEmpty(0, true).hint, /칸 머리의 「배포 대상 추가」/);
});

test("ORB-329 3·4·5 은퇴한 에이전트: 은퇴 문장은 머리 띠 한 번, 알림은 한 일, 실행 칸은 그 칸 상태, 스위치 줄은 '위임으로 시작' 안내 없이", () => {
  const org = read("ui/src/pages/org.tsx");
  const note = /export const RETIRED_NOTE = "([^"]+)"/.exec(org)![1]!;
  const runsEmpty = /export const RETIRED_RUNS_EMPTY = "([^"]+)"/.exec(org)![1]!;
  assert.notEqual(runsEmpty, note);
  assert.equal(runsEmpty, "실행 기록이 없어요.");
  assert.match(org, /ok=\{retiredToast\(a\.name\)/);
  assert.doesNotMatch(org, /ok=\{RETIRED_NOTE/, "알림이 띠와 같은 문장");
  assert.equal(count(org, "? RETIRED_NOTE"), 1, "은퇴 문장을 화면에 두 번 그린다");
  assert.match(org, /const pickupHint = retired \? "은퇴해서 이 설정은 작동하지 않아요" : "담당 에이전트만 쓸 수 있는 설정이에요";/);
});

test("ORB-329 6 명령 템플릿 시험 읽기: 단계 이유가 이미 말한 로그인·CLI 없음 문장을 상자에서 또 쓰지 않는다", () => {
  const t = read("ui/src/pages/observe-template.tsx");
  assert.match(t, /\{!said && <p>\{cli\.message\}<\/p>\}/);
  assert.match(t, /said=\{step\.code === "login" \|\| step\.code === "cli-missing"/);
});

test("ORB-329 7 모니터링 못 읽음 알림: 제목이 '…: 못 읽음'이라 본문은 '못 읽음 - '로 시작하지 않는다", () => {
  assert.equal(unreadableBody("못 읽음 - 넣은 SSH 실행 파일 경로를 찾지 못했어요"), "넣은 SSH 실행 파일 경로를 찾지 못했어요");
  assert.equal(unreadableBody("AWS 프로필을 찾지 못했어요"), "AWS 프로필을 찾지 못했어요");
  assert.match(read("src/observe/index.ts"), /title: `\$\{s\.name\}: 못 읽음`, body: unreadableBody\(message\)/);
});

test("ORB-329 8 모니터링 행동 결과: 표지 '✕ 실행했지만 실패' 옆 본문이 같은 말로 시작하지 않는다(종료 코드는 남김)", () => {
  assert.equal(actionResultBody("failed", "실행했지만 실패했어요(종료 코드 4) - 서버: denied - 모니터링 사용자 권한이 모자라 보여요"), "종료 코드 4 - 서버: denied - 모니터링 사용자 권한이 모자라 보여요");
  assert.equal(actionResultBody("unknown", "결과 모름 - 연결이 끊겼어요"), "연결이 끊겼어요");
  assert.equal(actionResultBody("succeeded", "ok"), "ok");
  assert.equal(actionResultBody("failed", "이미 한 번 실행했어요"), "이미 한 번 실행했어요", "모르는 머리는 그대로");
  // 표지 없는 알림은 그대로 문장 전체
  assert.match(actionRunToast({ status: "failed", result: "실행했지만 실패했어요(종료 코드 4)" }).text, /^실행했지만 실패했어요/);
  assert.match(read("ui/src/pages/observe.tsx"), /\{actionResultBody\(e\.status, e\.result\)\}\s*<\/p>/);
  assert.match(read("ui/src/pages/approvals.tsx"), /\{actionResultBody\(exec\.status, exec\.result\)\}<\/p>/);
});

test("ORB-329 9 알림 채널 시험 발송: '모름 · 다시 안 보냄' 옆에 '(다시 보내지 않아요)'를 또 붙이지 않는다", () => {
  assert.equal(deliveryDetail("ambiguous", "연결이 끊겼어요 - 상대가 받았는지 몰라요(다시 보내지 않아요)"), "연결이 끊겼어요 - 상대가 받았는지 몰라요");
  assert.equal(deliveryDetail("failed", "거절됐어요(다시 보내지 않아요)"), "거절됐어요(다시 보내지 않아요)", "다른 상태는 그대로");
  const c = read("ui/src/pages/channels.tsx");
  assert.match(c, /`시험 발송: \$\{DELIVERY\[r\.status\]\?\.text \?\? r\.status\} - \$\{deliveryDetail\(r\.status, r\.detail\)\}`/);
  assert.doesNotMatch(c, />\{(?:ch\.testDetail|test\.detail|r\.detail)\}</, "배송 기록·카드 줄이 원문 그대로");
});

test("ORB-432 배송 '보내는 중' 글은 화면(본문 · 풍선)에서만 - 로 - DB 에 저장 · 비교하는 서버 글은 그대로", () => {
  const SAVED = "보내는 중 — 결과를 아직 몰라요(다시 보내지 않아요)";
  assert.ok(read("src/gateway/deliver.ts").includes(`const IN_FLIGHT = "${SAVED}";`), "저장 · 비교하는 서버 글(IN_FLIGHT)이 바뀌었다");
  assert.equal(deliveryDetail("ambiguous", SAVED), "보내는 중 - 결과를 아직 몰라요");
  assert.equal(deliveryTitle(SAVED), "보내는 중 - 결과를 아직 몰라요(다시 보내지 않아요)");
  assert.equal(deliveryTitle("연결이 끊겼어요 - 상대가 받았는지 몰라요"), "연결이 끊겼어요 - 상대가 받았는지 몰라요", "다른 글은 그대로");
  assert.doesNotMatch(read("ui/src/pages/channels.tsx"), /title=\{(?:ch\.testDetail|test\.detail|r\.detail)\}/, "풍선에 저장된 원문(긴 줄표)이 그대로");
});

test("ORB-329 10·11·13 스킬 만들기: 모델 0 이면 빈 고르기 칸·두 번째 이유 없이, 모델 이름표는 '이름 · 종류 · 로그인 · 모델' 한 꼴", () => {
  const s = read("ui/src/pages/skill-draft.tsx");
  assert.match(s, /\{!noBrain && <Field label="만들기 모델"[^\n]*<NativeSelect[^\n]*aria-label="만들기 모델"/);
  assert.match(s, /disabledReason=\{noBrain && !readOnly \? null : startWhy/);
  assert.doesNotMatch(s, /\{b\.label\} · \{b\.name\}/, "'codex · codex' 이름표가 남았다");
  assert.equal(count(s, "{brainPickText(b)}"), 2);
});

test("ORB-329 12 에이전트 양식: 모델 안내가 말한 이유를 두 번 그리지 않는다(버튼은 그대로 꺼짐)", () => {
  const f = read("ui/src/components/spec-form.tsx");
  assert.match(f, /const whyLine = why !== null && why !== whyShownAbove \? why : null;/);
  assert.match(f, /disabled=\{busy \|\| why !== null\}/, "이유를 숨기며 버튼까지 켰다");
  assert.match(f, /const reason = whyLine !== null && <p[^>]+>\{whyLine\}<\/p>/);
  const dialog = read("ui/src/components/create-dialogs.tsx");
  assert.match(dialog, /whyShownAbove=\{noBrain \? AGENT_NEED_BRAIN : null\}/);
  assert.match(dialog, /whyBeforeSubmit=\{kind === "agent"\}[\s\S]*footer=\{noBrain \? \([\s\S]*\{AGENT_NEED_BRAIN\}[\s\S]*href="#\/brains"/);
});

test("ORB-329 14 이슈 목록: 끝·취소만 남은 거르기 결과에도 빈 상태 안내와 「이슈 만들기」", () => {
  assert.equal(onlyClosedWork([{ status: "cancelled" }], ""), true);
  assert.equal(onlyClosedWork([{ status: "done" }, { status: "cancelled" }], ""), true);
  assert.equal(onlyClosedWork([{ status: "cancelled" }, { status: "todo" }], ""), false);
  assert.equal(onlyClosedWork([], ""), false, "0건은 원래 빈 상태가 맡는다");
  assert.equal(onlyClosedWork([{ status: "cancelled" }], "cancelled"), false, "상태로 거른 결과는 그대로");
  assert.match(read("ui/src/pages/work.tsx"), /\{onlyClosedWork\(items, status\) && \(\s*<div className="surface">\s*<EmptyState compact title=\{ONLY_CLOSED_WORK\.title\}[^\n]*이슈 만들기/);
});

test("ORB-329 15·16 알림 채널: 지우면 끝 알림, 같은 이름 거절은 이름 칸 아래 빨간 한 줄", () => {
  const c = read("ui/src/pages/channels.tsx");
  assert.match(c, /ok=\{`알림 채널을 지웠어요: \$\{ch\.name\}`/);
  assert.match(c, /fieldError=\{channelNameTaken\}/);
  assert.deepEqual(channelNameTaken(new Error("같은 이름의 알림 채널이 있어요: UAT46-텔레2")), { field: "name", text: "같은 이름의 알림 채널이 이미 있어요 - 다른 이름을 써 주세요." });
  assert.equal(channelNameTaken(new Error("주소가 이상해요")), null, "다른 거절까지 칸에 붙였다");
  const f = read("ui/src/components/spec-form.tsx");
  assert.match(f, /const fe = fieldError\?\.\(err\) \?\? null;[^\n]*\n\s*if \(fe !== null\) setFieldErr\(fe\);\n\s*else failToast\(err\);/);
  assert.match(f, /<Field[^\n]*error=\{fieldErr\?\.field === f\.name \? fieldErr\.text : undefined\}/);
  assert.equal((f.match(/fieldAria\(id, \{ help: f\.hint, error: fieldErr\?\.field === f\.name, required: f\.required \}\)/g) ?? []).length, 3, "오류와 도움말이 입력 종류마다 연결돼야 한다");
});

test("ORB-329 17 고객사 같은 이름: 실제 배치와 엇갈리는 '아래 목록에서'를 쓰지 않는다", () => {
  const s = read("src/sism/customers.ts");
  assert.doesNotMatch(s, /아래 목록에서/);
  assert.match(s, /고객사 목록에서 그 고객사를 고쳐 주세요/);
});

test("ORB-329 18·19 배포 기록: 10줄 뒤에 'N건 중 M건 - 더 보기'", () => {
  assert.equal(DEPLOY_PAGE, 10);
  assert.equal(deployMoreText(13, 10), "13건 중 10건 보여요 - 3건 더 보기");
  assert.equal(deployMoreText(25, 10), "25건 중 10건 보여요 - 10건 더 보기");
  assert.equal(deployMoreText(10, 10), null);
  assert.equal(deployMoreText(3, 10), null);
  const d = read("ui/src/components/deploy.tsx");
  assert.doesNotMatch(d, /deployments\.slice\(0,10\)/, "10줄 고정이 남았다");
  assert.match(d, /deployments\.slice\(0,shownRows\)/);
  assert.match(d, /onClick=\{\(\)=>setShownRows\(n=>n\+DEPLOY_PAGE\)\}/);
});

test("ORB-329 20 연결 확인 안 한 모델: 홈 첫 세팅과 모델 화면이 같은 말", () => {
  assert.equal(PROBE_NOT_YET, "연결 확인 전");
  assert.match(read("ui/src/pages/brains.tsx"), /savedState \? <Tone tone=\{savedState\.tone\}>[^]*?: <Tone tone="muted">\{PROBE_NOT_YET\}<\/Tone>/);
  assert.match(read("ui/src/components/first-setup.tsx"), /<Tone tone="muted">\{PROBE_NOT_YET\}<\/Tone>/);
  assert.doesNotMatch(read("ui/src/pages/brains.tsx"), />아직 안 함</);
});

test("ORB-329 21 환경변수 모델 거절: 변수 이름 칸 아래에, 예시는 그 종류의 키 이름", () => {
  const t = envRejectText("GITHUB_TOKEN: 호스트·Orbit·클라우드·메신저 인증 값은 모델·검사 프로그램에 넘기지 않아요 - 모델 제공자 키 이름(예: ANTHROPIC_API_KEY·OPENAI_API_KEY)을 적어 주세요", "GITHUB_TOKEN", "CODEX_API_KEY");
  assert.equal(t, "호스트·Orbit·클라우드·메신저 인증 값은 모델·검사 프로그램에 넘기지 않아요 - 모델 제공자 키 이름(예: CODEX_API_KEY)을 적어 주세요");
  assert.equal(envRejectText("MY_SECRET: 비밀 모양 이름은 모델 제공자 키(예: ANTHROPIC_API_KEY)만 넘길 수 있어요", "MY_SECRET", "CODEX_API_KEY"), "비밀 모양 이름은 모델 제공자 키(예: CODEX_API_KEY)만 넘길 수 있어요");
  assert.equal(envRejectText("이미 있는 이름이에요", "X", null), null, "변수 이름과 상관없는 거절까지 칸에 붙였다");
  const d = read("ui/src/components/brain-dialog.tsx");
  assert.match(d, /const onEnv = mode === "env" \? envRejectText\(text, envName, keyEnv\) : null;/);
  assert.match(d, /fieldAria\(`\$\{uid\}-env`, \{ help: true, error: envProblem \}\)/);
});

test("ORB-329 22 옛 탭의 만들기 창: 뼈대만 끝없이 남지 않고 '새로 고침해야 보여요'", () => {
  const common = read("ui/src/components/common.tsx");
  assert.match(common, /export function StaleOrLoading\(\{ children \}: \{ children: ReactNode \}\) \{\n\s*const changed = useStore\(sessionChangeStore\) !== null;/);
  assert.match(common, /if \(changed\) return <p role="status"[^\n]*새로 고침해야 보여요<\/b> - \{STALE_TAB_HINT\}<\/p>;/);
  assert.match(read("ui/src/components/create-dialogs.tsx"), /<StaleOrLoading>\s*<div className="space-y-3 py-2" aria-busy="true">/);
  assert.match(read("ui/src/components/agent-builder.tsx"), /<StaleOrLoading><div className="shimmer h-24 rounded-lg" aria-busy="true" \/><\/StaleOrLoading>/);
});

// ── 이슈 댓글(UAT46 사람별·여정·마지막 레인) 덧붙임 3건 ──

test("ORB-329 덧붙임 1 approver 의 빈 프로젝트 화면: 권한 안내는 한 번, 켜진 버튼 옆이 아니라 빈 상태 글에, 할 수 있는 일만 안내", () => {
  const hint = projectsEmptyHint(false, true, WHY_CREATE_SCOPED);
  assert.match(hint, /^저장소 없는 빈 프로젝트는 만들 수 있어요\. /);
  assert.equal(count(hint, WHY_CREATE_SCOPED), 1);
  assert.doesNotMatch(hint, /git 저장소를 붙이면 프로젝트가 생기고/, "할 수 없는 일(저장소 붙이기)을 안내한다");
  assert.match(projectsEmptyHint(true, true, null), /이 PC 의 git 저장소를 붙이면/);
  const p = read("ui/src/pages/projects.tsx");
  assert.match(p, /\{projects\.length > 0 && <Why why=\{createWhy\} \/>\}/, "프로젝트가 없는데 머리에도 이유를 쓴다");
  assert.match(p, /hint=\{projectsEmptyHint\(canRepo, canProject, createWhy\)\}/);
  assert.equal(count(p, "<Why why={createWhy}"), 1, "빈 상태 버튼 줄에도 같은 이유가 붙어 있다");
});

test("ORB-329 덧붙임 2 하트비트 '격리 실행 환경 · docker 엔진 확인 전' 줄에 헬스 체크하러 가는 길", () => {
  const h = read("ui/src/pages/heartbeat.tsx");
  assert.match(h, /o\.projects\.some\(\(c\) => c\.unattended\.isolated && c\.dockerEngine !== true\)/);
  assert.match(h, /session\?\.person\.role === "owner" \? <>\{ISOLATED_CHECK_TEXT\} <a href="#\/exec"[^>]*>실행 환경 보기<\/a><\/> : ISOLATED_CHECK_ASK/);
  assert.match(h, /export const ISOLATED_CHECK_ASK = "[^"]*전체 owner에게 연결 확인을 부탁해 주세요\."/); // ORB-432: 높임 대상이 흐린 '그분께' 대신 누구인지(기준서 문장 모양)
  assert.match(h, /export const ISOLATED_CHECK_TEXT = "실행 환경에서 docker 엔진 연결을 확인해 주세요/);
});

test("ORB-329 덧붙임 3 담당 칸 '앞 이슈 … 다음 차례': 앞에 여럿이면 몇 개인지", () => {
  assert.equal(pickupAheadText(undefined), "다음 차례예요(한 번에 하나씩 · 담당은 그대로)");
  assert.equal(pickupAheadText(1), "다음 차례예요(한 번에 하나씩 · 담당은 그대로)");
  assert.equal(pickupAheadText(8), "부터 앞에 할 일 8개를 먼저 가져가요 - 그다음 차례예요(한 번에 하나씩 · 담당은 그대로)");
  assert.match(read("ui/src/pages/work.tsx"), /\{pickupAheadText\(pickup\.after\.ahead\)\}/);
});
