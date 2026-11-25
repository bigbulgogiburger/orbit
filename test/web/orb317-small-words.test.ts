// ORB-317 — 작은 말 결함: 조사(도우미), 같은 말 두 번, 상황과 안 맞는 안내, 다음 길. 고친 것을 되돌리면 여기 단언이 빨개진다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { all } from "../../src/core/db.ts";
import { execute } from "../../src/deploy/operations.ts";
import { httpUrl } from "../../src/gateway/store.ts";
import { effectText, receiptConfirmText, endedCardView } from "../../ui/src/lib/card-text.ts";
import { appliedLineText, approvalApplyText, type ApprovalLike } from "../../ui/src/lib/decision.ts";
import { actionSaveBlocked } from "../../ui/src/lib/observe-add.ts";
import { NO_POLICY_STEPS } from "../../ui/src/lib/check-help.ts";
import { SKILL_AGAIN, errorNext, isStaleConflict } from "../../ui/src/lib/concurrent.ts";
import { appVerificationText, transportText } from "../../ui/src/lib/deploy-text.ts";
import { deployTargetsEmpty } from "../../ui/src/lib/empty.ts";
import { gateChangedText, type MergeGate } from "../../ui/src/lib/merge-gate.ts";
import { josa } from "../../ui/src/lib/plain.ts";
import { deployReasonLine, runLine } from "../../ui/src/lib/run-text.ts";
import { world } from "../deploy/helpers.ts";
import { renderPanel } from "../helpers/merge-gate-render.ts";
import { cleanup } from "./helpers.ts";
import { att, chips, chipValue, home, queueLinks, textOf, type Node } from "./home-render.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const times = (s: string, re: RegExp): number => (s.match(new RegExp(re.source, "g")) ?? []).length;

test("ORB-317 1·2 승인 접수 확인창: '다시 확인'을 한 번만 말하고, 보류는 '적용해야 생겨요'를 붙이지 않는다", () => {
  const approve = receiptConfirmText("approve", "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다.");
  assert.equal(times(approve, /다시 확인/), 1, approve);
  assert.match(approve, /^접수만으로는 효력이 없어요 - '적용'을 눌러야 생겨요\. 적용하면 조건을 다시 확인한 뒤 바로 반영해요\.$/); // ORB-432: 입력(옛 서버 글)은 그대로, 화면 글만 새 글
  const skill = receiptConfirmText("approve", "적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다.");
  assert.equal(times(skill, /다시 확인/), 1, skill);
  // 효과 글이 다시 확인을 말하지 않으면 공통 안내가 말한다
  assert.equal(times(receiptConfirmText("approve", "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다."), /다시 확인/), 1);
  const hold = receiptConfirmText("hold", "보류로만 기록합니다. 스킬은 켜지지 않습니다.");
  assert.equal(hold, "보류로만 기록해요. 스킬은 켜지지 않아요.");
  const panel = read("ui/src/components/approval-decision.tsx");
  assert.match(panel, /selectedEffect \? effectText\(selectedEffect\) : "조건이 그대로면 답을 적용해요"/);
  assert.match(panel, /defer = .*choice\("hold", "보류", true\)/);
  assert.match(panel, /reject = .*choice\("reject", "거절", true\)/);
  assert.match(read("ui/src/components/one-act.tsx"), /press\(item, index === 0 \? "defer" : "reject", e\.currentTarget\)/);
});

test("ORB-317 3 merge 확인창은 멈춤과 바뀐 대상 branch의 이유를 함께 보여 준다", async () => {
  const targetRef = "refs/heads/main";
  const gate: MergeGate = {
    verdict: "HOLD", reasons: ["TARGET_MOVED"],
    explain: [{ code: "TARGET_MOVED", text: "대상 branch 가 이 변경의 base 에서 움직였어요 - 대상 branch 를 먼저 이 변경에 합치고 다시 검사하세요" }],
    targetRef, branches: [targetRef], targetOid: "a".repeat(40), head: "b".repeat(40), base: "c".repeat(40),
    headTree: "d".repeat(40), resultTree: "e".repeat(40), gateHash: "new-gate", projectId: "p", changeId: "change",
    blockers: [], notes: [], policy: null, requiredScopes: [], evidence: null, checkedOut: null, recentMerges: [],
  };
  const moved = gateChangedText(gate);
  assert.equal(moved, "merge 판정이 바뀌었어요 - 그 사이 대상 branch 가 움직였어요. 닫고 바뀐 판정을 확인해 주세요.");
  assert.doesNotMatch(moved, /카드/);
  assert.match(gateChangedText({ verdict: "HOLD", reasons: ["NO_REVIEW"], explain: [{ code: "NO_REVIEW", text: "AI 리뷰가 없어요." }] }), /- AI 리뷰가 없어요\. 닫고/);
  const { tree } = renderPanel(gate, [], async () => assert.fail("바뀐 판정으로 merge를 요청했다"));
  const find = (item: unknown): Node | undefined => {
    if (Array.isArray(item)) return item.map(find).find(Boolean);
    if (!item || typeof item !== "object" || !("children" in item)) return undefined;
    const node = item as Node;
    return node.type === "ActionButton" && node.props.confirmLabel === "merge" ? node : find(node.children);
  };
  const action = find(tree)!;
  const seen = { ...action.props.freeze(), gateHash: "seen-gate" };
  assert.equal(action.props.changed(seen), true);
  assert.equal(textOf(action.props.staleNote), `카드가 바뀌어서 멈췄어요. ${moved}`);
  await assert.rejects(action.props.onAct(seen), /대상 branch 가 움직였어요/);
  assert.doesNotMatch(read("ui/src/components/common.tsx"), /닫고 새 내용을 확인하세요/);
});

test("ORB-317 4·5·6 조사는 도우미로 - 정책 안내 'policy.json을', 스킬 요약 'v2를', 트래커 떼기 '…-app을'", () => {
  assert.match(NO_POLICY_STEPS[0]!, /\.orbit\/policy\.json을 만들고/);
  assert.equal(`v2${josa("v2", "을", "를")}`, "v2를");
  assert.match(read("src/skills/summary.ts"), /v\$\{p\.skill\.version\}\$\{josa\(`v\$\{p\.skill\.version\}`, "을", "를"\)\} 제안했어요/);
  assert.equal(`bigbulgogiburger/orbit-e2e-app${josa("bigbulgogiburger/orbit-e2e-app", "을", "를")}`, "bigbulgogiburger/orbit-e2e-app을");
  assert.match(read("ui/src/pages/trackers.tsx"), /confirm=\{`\$\{t\.display\}\$\{josa\(t\.display, "을", "를"\)\} 이 프로젝트에서 떼어요/);
});

test("ORB-317 7 배포가 실행 중으로 바뀌면 이유도 '빌드 중'(서버 BUILD_RUNNING) - 대기열 이유가 남은 옛 기록도 상태 기준으로 말한다", async () => {
  const w = await world();
  try {
    const a = await w.card();
    w.answer(a);
    w.state.buildingPolls = 1;
    const d = await execute(w.app, a.id, w.owner.id, { version: a.version, seenViewHash: a.viewHash }, () => {}, w.transport);
    assert.equal(d.status, "succeeded");
    const states = all<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'deploy.state' AND subject = ?", d.id).map((r) => JSON.parse(r.detail) as { status: string; reason: string });
    const running = states.filter((s) => s.status === "running");
    assert.ok(running.length > 0, `실행 중 단계가 기록되지 않았다: ${JSON.stringify(states)}`);
    for (const s of running) assert.equal(s.reason, "BUILD_RUNNING", "실행 중인데 대기열 이유가 남았다");
  } finally { await w.close(); }
  assert.equal(deployReasonLine({ status: "running", reason: "QUEUE_WAITING" }).text, "Jenkins 가 빌드를 돌리고 있어요.");
  assert.equal(deployReasonLine({ status: "queued", reason: "QUEUE_WAITING" }).text, "Jenkins 대기열에서 빌드 시작을 기다려요.");
});

test("ORB-317 8 배포 대상 칸: 꺼진 대상만 있으면 '아직 없어요'가 아니라 꺼진 대상을 다시 켜라고", () => {
  const off = deployTargetsEmpty(3, true);
  assert.equal(off.title, "켜진 배포 대상이 없어요");
  assert.match(off.hint, /'꺼진 대상 3개'에서 다시 켜고/);
  assert.equal(deployTargetsEmpty(0, true).title, "아직 배포 대상이 없어요");
  assert.match(read("ui/src/components/deploy.tsx"), /<EmptyState compact \{\.\.\.deployTargetsEmpty\(q\.data\.targets\.filter\(t=>t\.archived\)\.length,q\.data\.canConfigure\)\}\/>/);
});

test("ORB-317 9·10 홈 요약 칩은 탭과 같은 피드에서 세고, 실행 기록 머리 실패 수는 범위를 말한다", () => {
  const items = [
    att("decide", "#/approvals/open", "결정"), att("apply", "#/approvals/answered", "적용"),
    att("blocked", "#/work/blocked", "막힌 이슈"), att("gap", "#/projects/needs-check", "빈틈"),
    att("alert", "#/runs", "별도 경보"),
    { ...att("blocked", "#/agents/a1", "알림과 겹친 막힘"), notificationId: "n1" },
  ];
  const dir = { attention: { items, counts: { decide: 80, apply: 80, blocked: 80, gap: 80, alert: 80 }, summary: { running: 0 } } };
  const notes = [{ id: "n1", kind: "system", severity: "urgent", ref: "#/agents/a1", title: "소식", body: "", at: new Date().toISOString(), readAt: null }];
  const allChips = chips(home({ dir, notes }));
  for (const [feed, label, expected] of [["decide", "결정", items.slice(0, 2)], ["alert", "막힘·확인 필요", items.slice(2, 5)]] as const) {
    const page = home({ dir, notes, feed });
    const rows = queueLinks(page);
    assert.deepEqual(rows.map((n) => n.props.href), expected.map((item) => item.href));
    const selected = chips(page).find((n) => n.props["data-feed"] === feed);
    assert.ok(selected);
    assert.equal(selected.props["aria-pressed"], true);
    assert.equal(selected.props.href, "#/");
    assert.equal(chipValue(selected), rows.length);
    const group = page.find((n) => n.type === "ListGroup" && n.props.title === label);
    assert.equal(group?.props.count, rows.length);
    const chip = allChips.find((n) => n.props.href === `#/?feed=${feed}`);
    assert.ok(chip);
    assert.equal(chip.props["aria-pressed"], false);
    assert.equal(chipValue(chip), rows.length);
  }
  assert.match(read("ui/src/pages/runs.tsx"), /✕ 실패 \{failed\} · 보이는 \{runs\.length\}건 중/);
});

test("ORB-317 11 적용 직전 확인에 걸려 만료된 카드: 「새로 읽기」가 아니라 그 종류의 다음 길 - 스킬은 스킬 화면에서 다시 제안", () => {
  const err = (kind: string) => Object.assign(new Error("적용 직전 확인에 걸려 카드를 만료했어요(효력 없음): 기준으로 삼은 판의 파일이 바뀌었어요"), { status: 409, code: "CONFLICT", raw: "적용 직전 확인에 걸려 카드를 만료했어요(효력 없음): 기준으로 삼은 판의 파일이 바뀌었어요", detail: { expired: true, kind } });
  assert.equal(isStaleConflict(err("skill-activate")), false);
  assert.deepEqual(errorNext(err("skill-activate")), { kind: "go", label: "스킬 화면에서 다시 제안", href: "#/skills" });
  assert.equal(errorNext(err("unattended-local")), null, "다시 읽어도 만료 그대로인데 「새로 읽기」를 붙였다");
  // 같은 글이라도 진짜 버전 충돌(만료 표시 없음)은 그대로 「새로 읽기」
  assert.deepEqual(errorNext(Object.assign(new Error("그 사이 바뀌었어요"), { status: 409, code: "CONFLICT", raw: "그 사이 바뀌었어요" })), { kind: "reload" });
  const ended = endedCardView({ status: "expired", kind: "skill-activate", expiredReason: "기준으로 삼은 판의 파일이 바뀌었어요", projectId: null, payload: {} });
  assert.deepEqual(ended?.next, { text: SKILL_AGAIN.label, href: SKILL_AGAIN.href }, "카드 만료 줄과 알림의 길이 다르다");
  assert.match(read("src/approvals/approvals.ts"), /적용 직전 확인에 걸려 카드를 만료했어요\(효력 없음\): \$\{out\.stale\}`, \{ expired: true, kind: out\.a\.kind \}\)/);
});

test("ORB-317 12 스킬 만들기 탭: 초점만으로는 탭을 바꾸지 않는다(저장 뒤 초점 되돌리기가 '초안' 탭에 닿아도 '시험'에 머문다)", () => {
  assert.match(read("ui/src/pages/skill-draft.tsx"), /<Tabs value=\{tab\} onValueChange=\{setTab\} activationMode="manual">/);
});

test("ORB-317 13 옛 배포 기록의 개발 문구 '실측 대기'는 떼고 상태 글만", () => {
  assert.equal(appVerificationText("앱 자료의 커밋 일치 · 실측 대기"), "앱 자료의 커밋 일치");
  assert.equal(appVerificationText("앱 검증 대기 · 실측 대기"), "앱 검증 대기");
  assert.equal(appVerificationText("앱 자료 미확인"), "앱 자료 미확인");
  assert.match(read("ui/src/lib/deploy-text.ts"), /const app = appVerificationText\(d\.appVerification, d\.status\)/); assert.match(read("ui/src/components/deploy.tsx"), /const view=deploymentView\(d\)/);
});

// ── UAT45 재확인(이슈 댓글)에서 더 나온 같은 원인 항목 ──

test("ORB-317 재확인 3·4 조사·띄어쓰기 - 토큰 환경변수 '…TOKEN이', webhook '주소에'", () => {
  assert.throws(() => httpUrl("http://user:abc@127.0.0.1:9/uat-hook", "webhook 주소"), /^Error: webhook 주소에 사용자·비밀번호를 넣지 않아요/);
  assert.match(read("src/tracker/tracker.ts"), /토큰 환경변수 \$\{t\.tokenEnv\}\$\{josa\(t\.tokenEnv, "이", "가"\)\} 비어 있어요/);
});

test("ORB-317 재확인 5·9 적용 카드: 결과 줄에 같은 답 이름을 두 번 쓰지 않고, 적용 확인창 제목은 고른 답 이름", () => {
  const opts = [{ answer: "approve", label: "켜기" }, { answer: "reject", label: "거절" }, { answer: "hold", label: "보류" }];
  assert.equal(appliedLineText({ answer: "reject", options: opts, applyResult: null }, true), "", "'적용됨 · 거절' 옆에 '거절'을 또 붙였다");
  assert.equal(appliedLineText({ answer: "approve", options: [{ answer: "approve", label: "승인" }], applyResult: "배포를 요청했어요" }, true), "배포를 요청했어요");
  // ORB-326 8: 표지가 이미 '✓ 적용됨 · 켜기' 라 결과 줄에 '켜기'를 또 쓰지 않는다
  assert.equal(appliedLineText({ answer: "approve", options: opts, applyResult: "스킬 x v1을 켰어요" }, true), "스킬 x v1을 켰어요");
  assert.equal(appliedLineText({ answer: "approve", options: opts, applyResult: "스킬 x v1을 켰어요" }, false), "");
  const card = (answer: string) => ({ id: "apr-1", version: 1, kind: "skill-activate", title: "스킬 켜기: x v1", answer, answeredByName: "pyeondohun", options: opts, payload: {} }) as unknown as ApprovalLike;
  assert.equal(approvalApplyText(card("approve")).title, "'켜기'를 적용할까요?"); // ORB-314 와 같은 꼴(조사 고르기)
  assert.equal(approvalApplyText(card("hold")).title, "'보류'를 적용할까요?");
  // 묶음 B5 전량 게이트: 답이 아직 없는 카드도 화면이 글을 미리 만든다 — 이름이 없으면 터지지 않고 예전 제목
  assert.equal(approvalApplyText({ ...card("approve"), answer: null, options: [] } as never).title, "이 답을 적용할까요?");
  assert.match(read("ui/src/pages/approvals.tsx"), /appliedLineText\(a, ran === null\)/);
});

test("ORB-317 재확인 6 모니터링 실패 줄: '서버를 읽지 못했어요 - 못 읽음 - …'처럼 같은 말을 두 번 하지 않는다", () => {
  const l = runLine({ kind: "manual", status: "failed", outcome: "unreadable", error: "못 읽음 - AWS 프로필을 찾지 못했어요" });
  assert.equal(l.text, "서버를 읽지 못했어요");
  assert.equal(l.reason, "AWS 프로필을 찾지 못했어요");
});

test("ORB-317 재확인 7·10·11 확인창 제목·다음 길 - 배포 대상 끄기는 질문 제목, 고객사 같은 이름은 할 일, 액션 템플릿 이름은 틀린 칸과 쓸 글자", () => {
  assert.match(read("ui/src/components/deploy.tsx"), /confirmTitle=\{`배포 대상 \$\{t\.name\}\$\{josa\(t\.name,"을","를"\)\} 끌까요\?`\} confirm=\{targetOffConfirm\(t\.openCards\?\?0\)\}/);
  // ORB-329 17: 목록은 양식 위에 있다 — 배치(아래·위)를 말하지 않고 '고객사 목록에서'
  assert.match(read("src/sism/customers.ts"), /같은 이름의 고객사가 있어요: \$\{name\} - 다른 이름을 쓰거나, 고객사 목록에서 그 고객사를 고쳐 주세요/);
  assert.match(actionSaveBlocked("UAT45-e2e6-템플릿", "uat45-e2e6-svc") ?? "", /액션 템플릿 이름은 영문·숫자로 시작하고 영문·숫자와 _ \. @ : - 만/);
  assert.match(actionSaveBlocked("restart-svc", "서비스") ?? "", /대상 서비스·컨테이너 이름은/);
  assert.equal(actionSaveBlocked("restart-svc", "uat45-svc"), null);
  // Codex d2: 사전 검사가 앞뒤 공백을 봐주면 보내는 값도 같은 꼴이어야 서버(공백 그대로 검사)가 거절하지 않는다
  assert.equal(actionSaveBlocked(" restart-svc ", " uat45-svc "), null);
  assert.match(read("ui/src/pages/observe.tsx"), /\{ name: name\.trim\(\), kind, target: target\.trim\(\) \}/);
  assert.match(read("src/observe/store.ts"), /const name = word\(input\.name, undefined, "액션 템플릿 이름"\);/);
});

test("ORB-317 재확인 12 AI 지적 「전체 보기」는 그린 뒤 실제로 잘렸을 때만", () => {
  const c = read("ui/src/components/common.tsx");
  assert.match(c, /setClipped\(el\.scrollHeight > el\.clientHeight \+ 1\)/);
  assert.match(c, /const long = text\.length > LONG_TEXT_AT && \(open \|\| clipped\);/);
});

test("ORB-315 재확인(이 branch 에서) - 스킬 켜기 효과 글에 '제안 바이트' 없음 · 실패한 빌드 줄에 '앱 검증 대기' 없음 · SSH 터널은 소스 이름까지 · 배포 기록 id 는 본문에 없음", () => {
  assert.doesNotMatch(effectText("적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다."), /바이트/);
  assert.equal(appVerificationText("앱 검증 대기 · 실측 대기", "failed"), "");
  assert.equal(appVerificationText("앱 자료의 커밋 일치", "succeeded"), "앱 자료의 커밋 일치");
  assert.equal(transportText({ kind: "ssh-tunnel", sourceId: "src-1" }, new Map([["src-1", "e2e-server"]])), "SSH 터널 · 소스 e2e-server");
  assert.equal(transportText({ kind: "ssh-tunnel", sourceId: "gone" }, new Map()), "붙인 서버를 거쳐서 (SSH 터널)", "모르는 소스 이름을 지어냈다");
  const deploy = read("ui/src/components/deploy.tsx");
  assert.match(deploy, /\{transportText\(t\.transport,sourceNames\)\}/);
  assert.doesNotMatch(deploy, /<span className="min-w-0 break-all">\{d\.id\}<\/span>/);
});

test("ORB-317 댓글(Z-08): 대화 진행 줄은 '질문 2/20 · 모델 턴 3/40' - 가운뎃점 앞에도 글자 공백(여백만으로는 글이 붙어 읽힌다)", () => {
  const src = read("ui/src/components/clarify-chat.tsx");
  assert.match(src, /\{turnsText\(session\) !== null && <span className="font-normal">\{` · \$\{turnsText\(session\)\}`\}<\/span>\}/);
  assert.doesNotMatch(src, /ml-2 font-normal">· \{turnsText/);
});
