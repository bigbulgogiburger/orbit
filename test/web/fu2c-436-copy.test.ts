// #436 화면 글 - 남긴 낮은 지적을 고친 것을 지킨다(레인 fu2-c). 저장된 글(서버 제목 · 본문)은 그대로 두고 화면에서만 바꿔 보이는지도 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { authChip } from "../../ui/src/lib/brains.ts";
import { timeConfirmCount, timeConfirmText } from "../../ui/src/lib/card-text.ts";
import { APP_CHECK_SKIPPED, ARTIFACT_DETAILS, FREESTYLE_STEPS, JENKINS_NEEDS, JENKINSFILE_EXAMPLE, checkLines } from "../../ui/src/lib/deploy-guide.ts";
import { approvalApplyText, type ApprovalLike } from "../../ui/src/lib/decision.ts";
import { BRAIN_KIND, cardTitleText, noticeText } from "../../ui/src/lib/labels.ts";
import { gateChangedText, gateReasonText, type MergeGate } from "../../ui/src/lib/merge-gate.ts";
import { repoAction } from "../../ui/src/lib/one-act-card.ts";
import type { CardState } from "../../ui/src/lib/types.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import type { Brain } from "../../ui/src/lib/types.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("#436-1 merge 쪽 'head' 는 속성 줄과 같은 '끝 커밋'으로 - 완료 요약의 서버 글과 확인 창", () => {
  assert.equal(gateReasonText({ code: "ALREADY_MERGED", text: "head 가 이미 대상 branch 에 들어 있어요 - 합칠 것이 없어요", fix: null } as never),
    "끝 커밋이 이미 대상 branch에 들어 있어요. 합칠 것이 없어요.");
  const g = ui("components/merge-gate.tsx");
  assert.match(g, /confirm=\{`끝 커밋\(\$\{short\(g\.head, 10\)\}\)을 \$\{branch\} 에 합쳐요/);
  assert.doesNotMatch(g, /confirm=\{`head /);
});

// 리뷰 C 낮음: 가 1 의 고침이 완료 요약 한 길에만 닿았다 - 확인 창의 낡음 글과 한 번 누름의 보류 글도 같은 표를 지나요
test("#436-1 확인 창의 「판정이 바뀌었어요」와 한 번 누름의 보류 글도 서버 'head' 글을 「끝 커밋」으로 바꿔 보여요", async () => {
  const server = { code: "ALREADY_MERGED", text: "head 가 이미 대상 branch 에 들어 있어요 - 합칠 것이 없어요", fix: null };
  assert.equal(gateChangedText({ verdict: "HOLD", reasons: ["ALREADY_MERGED"], explain: [server] } as never),
    "merge 판정이 바뀌었어요 - 끝 커밋이 이미 대상 branch에 들어 있어요. 합칠 것이 없어요. 닫고 바뀐 판정을 확인해 주세요.");
  // Orbit 밖에서 합쳐 병합 기록이 없는 판정 - mergedStateOf 거름을 지나 보류 글로 가요
  const view = { head: "head", base: "base", tree: "tree" } as NonNullable<CardState["view"]>;
  const card = { available: true, cardId: "card", latest: 1, viewHash: "seen", view, versions: [] } as unknown as CardState;
  const gate = { head: "head", base: "base", headTree: "tree", targetOid: "base", gateHash: "g", targetRef: "refs/heads/main", verdict: "HOLD",
    reasons: ["ALREADY_MERGED"], evidence: null, blockers: [{ code: "ALREADY_MERGED", message: "이미 합친 변경이에요" }], mergedRecord: null,
    checkedOut: null, explain: [server], notes: [], projectId: "project", resultTree: null, changeId: "change", policy: null, requiredScopes: [],
    branches: ["refs/heads/main"], recentMerges: [] } as unknown as MergeGate;
  const io = { get: async <T>(path: string) => (path.includes("/merge-gate") ? gate : card) as T, post: async () => assert.fail("보류인데 썼어요") };
  const action = repoAction({ base: "/repo", card, range: {}, answer: "approve", current: () => card, merge: gate }, io);
  assert.equal(typeof action.execute, "function");
  const execute = action.execute as (view: { seenViewHash: string }) => Promise<unknown>;
  assert.deepEqual(await execute({ seenViewHash: "seen" }), { status: "hold", feedback: { text: "끝 커밋이 이미 대상 branch에 들어 있어요. 합칠 것이 없어요." } });
});

// 리뷰 C 낮음(가 12 남은 곳): 착수 카드 제목 「모델 에게」와 Jenkins 준비 접힘의 「${ORBIT_COMMIT} 을」이 본문 · 옆 줄과 띄어쓰기가 달랐어요
test("#436-12 착수 카드 제목과 Jenkins 준비 접힘은 영어 이름 뒤 조사를 붙여 써요 - 저장 제목은 그대로", () => {
  assert.equal(cardTitleText("shop: '점검'을 모델 에게 위임할까요?"), "shop: '점검'을 모델에게 위임할까요?");
  assert.equal(cardTitleText("shop: '점검'을 codex reviewer 에게 위임할까요?"), "shop: '점검'을 codex reviewer에게 위임할까요?");
  assert.equal(cardTitleText("shop: '점검'을 모델에게 위임할까요?"), "shop: '점검'을 모델에게 위임할까요?");
  assert.equal(noticeText({ kind: "approval.new", title: "결정 카드: shop: '점검'을 모델 에게 위임할까요?", body: "" }).title, "승인 카드: shop: '점검'을 모델에게 위임할까요?");
  for (const line of [...JENKINS_NEEDS, ...FREESTYLE_STEPS]) {
    assert.doesNotMatch(line, /[A-Za-z_}')] (?:을|를|와|과|에서|으로|의|이|가|은|는)(?=[\s.,(]|$)/, line);
  }
  assert.ok(FREESTYLE_STEPS.some(line => line.includes("${ORBIT_COMMIT}을 적어요")));
});

test("#436-2 push 가 끝났으면(PushBox 가 알린 커밋이 이 merge 커밋) push 안내를 같이 보이지 않아요", () => {
  const g = ui("components/merge-gate.tsx");
  // ORB-514 R33: 결정 권한이 없는 사람(why 있음)에게는 꺼진 push 버튼을 누르라는 안내를 하지 않아요
  assert.match(g, /\{why === null && \(merged \|\| last\) && pushed !== \(merged\?\.newOid \?\? last\?\.newOid\) && <p className="text-sm">다음: push 미리 보기를 읽고/);
});

test("#436-3 원격 이름 뒤 조사는 ro() 로 - 「git fetch origin로」가 아니라 「origin으로」", () => {
  const g = ui("components/merge-gate.tsx");
  assert.match(g, /<code>git fetch \{p\.remote\}<\/code>\{ro\(p\.remote\)\} 원격 정보를 갱신한 뒤/);
  assert.doesNotMatch(g, /<\/code>로 /);
});

test("#436-4 · 11 승인 카드 제목: 무인 끄기 제목은 종류 이름과 같은 말로, 공수 제목은 틀릴 수 있는 건수를 빼고 - 저장된 제목은 그대로", () => {
  assert.equal(cardTitleText("shop: 무인 로컬 실행을 끌까요?"), "shop: 이 PC 무인 실행 허용을 끌까요?");
  assert.equal(noticeText({ kind: "approval.new", title: "결정 카드: shop: 무인 로컬 실행을 끌까요?", body: "" }).title, "승인 카드: shop: 이 PC 무인 실행 허용을 끌까요?");
  assert.equal(cardTitleText("shop: 2026-10 공수 2건(1시간 30분)을 확정할까요?"), "shop: 2026-10 공수를 확정할까요?");
  // 모르는 제목 · 켜기 제목은 그대로
  for (const same of ["shop: 이 PC 에서 무인 검사·위임을 허용할까요?", "예산 올리기", "shop: 2026-10 공수 메모"]) assert.equal(cardTitleText(same), same);
  // 승인 카드 제목을 보이는 자리는 모두 같은 표를 지난다(시작 카드는 cardTitleView · startCardTitleText 가 마지막에 cardTitleText 를 지난다, #519)
  for (const [file, re] of [
    ["pages/approvals.tsx", /title=\{cardTitleView\(a\)\}/g],
    ["pages/projects.tsx", /title=\{cardTitleView\(a\)\}/g],
    ["pages/sism.tsx", /\{cardTitleText\(a\.title\)\}/g],
    ["components/command-palette.tsx", /\{cardTitleView\(a\)\}/g],
  ] as const) assert.ok((ui(file).match(re) ?? []).length >= 1, file);
  assert.equal((ui("pages/approvals.tsx").match(/title=\{cardTitleView\(a\)\}/g) ?? []).length, 3);
  assert.doesNotMatch(ui("pages/approvals.tsx"), /title=\{a\.title\}/);
  assert.match(ui("pages/home.tsx"), /if \(!i\.run\) return startCardTitleText\(i\.title, i\.titleIssue\);/);
  const card = (o: Partial<ApprovalLike>): ApprovalLike => ({ id: "a", version: 1, kind: "unattended-local", title: "t", status: "answered", answer: "approve", answeredByName: "김하늘", answeredAt: "t1", payload: { allow: false }, ...o });
  assert.equal(approvalApplyText(card({})).title, "이 PC 무인 실행 허용을 끌까요?");
});

test("#436-11 공수 확인 창은 실제로 확정되는 수를 말하고, 모르면 수를 말하지 않아요", () => {
  const payload = { entries: [{ personId: "p-me", minutes: 30 }, { personId: "p-kim", minutes: 60 }] };
  assert.deepEqual(timeConfirmCount(payload, "p-me"), { total: 2, own: 1, count: 1, minutes: 60 });
  assert.equal(timeConfirmText(payload, "p-me"), "답한 사람의 기록 1건은 빼고 1건(1시간)을 확정해요. ");
  assert.equal(timeConfirmText(payload, "p-lee"), "이 카드의 기록 2건(1시간 30분)을 확정해요. ");
  assert.equal(timeConfirmText({ entries: [{ personId: "p-me", minutes: 30 }] }, "p-me"), "이 카드의 기록은 모두 답한 사람의 것이라 확정되는 기록이 없어요. ");
  // 리뷰 C 낮음: 열린 카드는 누르는 사람이 곧 답하는 사람이라 「내 기록」. 남이 답한 카드를 적용할 때만 「답한 사람의 기록」
  assert.equal(timeConfirmText(payload, "p-me", "p-me"), "내 기록 1건은 빼고 1건(1시간)을 확정해요. ");
  assert.equal(timeConfirmText(payload, "p-me", "p-lee"), "답한 사람의 기록 1건은 빼고 1건(1시간)을 확정해요. ");
  assert.equal(timeConfirmText({ entries: [{ personId: "p-me", minutes: 30 }] }, "p-me", "p-me"), "이 카드의 기록은 모두 내 기록이라 확정되는 기록이 없어요. ");
  assert.equal(timeConfirmText(payload, null, null), "", "누가 답하는지 모르면 「내 기록」으로 치지 않아요");
  for (const [p, who] of [[payload, null], [payload, undefined], [{}, "p-me"], [{ entries: [{ personId: 1, minutes: 30 }] }, "p-me"], [{ entries: [{ personId: "p", minutes: -1 }] }, "x"]] as const) {
    assert.equal(timeConfirmText(p as Record<string, unknown>, who), "");
  }
  // 이미 답한 카드는 답한 사람, 열린 카드는 지금 누르는 사람 기준 - 서버 apply 와 같은 규칙
  assert.match(ui("components/approval-decision.tsx"), /timeConfirmText\(card\.payload, card\.status === "answered" \? card\.answeredBy : session\?\.person\.id, session\?\.person\.id\)/);
});

test("#436-6 · 7 · 8 배포 안내: 안 씀을 두 번 말하지 않고, 같은 칸은 한 이름, 토큰 길은 한 번", () => {
  const [off] = checkLines([{ id: "artifact", status: "off", required: false }]);
  assert.equal(`${off!.state} · ${off!.label}`, "안 씀 · 앱 확인 파일(선택)");
  const wizard = ui("components/deploy-wizard.tsx");
  assert.match(wizard, /\{ label: "앱 확인", state: completed\.artifact \? "wait" : "off", detail: completed\.artifact \?\? APP_CHECK_SKIPPED \}/);
  assert.doesNotMatch(APP_CHECK_SKIPPED, /앱 확인/);
  // 같은 칸은 3단계 이름 「앱 확인 파일」로 부른다 - 안내에 칸 이름 대신 영어 낱말(artifact)을 쓰지 않는다
  const [failed] = checkLines([{ id: "artifact", status: "unknown", required: false }]);
  assert.doesNotMatch(ARTIFACT_DETAILS[0]!, /artifact/);
  // 리뷰 C 중간 4: 같은 2단계 접힘의 Pipeline 예시 주석도 같은 이름이에요(복사해 쓰는 글)
  for (const line of [FREESTYLE_STEPS.at(-1)!, failed!.label, failed!.fix ?? "", JENKINSFILE_EXAMPLE]) {
    assert.match(line, /앱 확인 파일/, line);
    assert.doesNotMatch(line, /`artifact`|artifact 칸/, line);
  }
  assert.match(wizard, /<Field label="보낼 매개변수 규칙\(JSON\)" htmlFor=\{id \+ "rules"\}/);
  assert.match(ui("components/deploy.tsx"), /label="보낼 매개변수 규칙\(JSON\)"|보낼 매개변수 규칙\(JSON\)/);
  assert.doesNotMatch(wizard, /매개변수 규칙 \(JSON\)/);
});

test("#436-9 홈: 상태 한마디뿐인 줄 글은 제목 · 앞머리와 겹쳐 쓰지 않아요(「실패했어요」 두 번)", () => {
  assert.equal(runText.statusOnlyText("실패했어요"), true);
  assert.equal(runText.statusOnlyText("실패했어요."), true);
  assert.equal(runText.statusOnlyText("서버를 읽지 못했어요"), false);
  const h = ui("pages/home.tsx");
  assert.match(h, /body: statusOnlyText\(line\.text\) \? \(line\.reason \?\? ""\) : appendRunReason\(line\.text, line\.reason\),/);
  const mod = homeParts();
  const failed = { kind: "alert", mark: "!", projectId: null, href: "#/runs", at: null, title: "run", why: "",
    run: { kind: "delegate", status: "failed", outcome: null, summary: "", error: null, brain: null, refs: {} } };
  const body = mod.attentionBody(failed);
  assert.equal((body.match(/실패/g) ?? []).length, 1, body);
  // 이유가 있는 줄은 그대로 '실패: …'
  assert.equal(mod.attentionBody({ ...failed, run: { ...failed.run, kind: "manual", outcome: "unreadable", error: "SSH 연결이 끊겼어요", refs: { observe: true, operation: "read" } } }),
    "실패: 서버를 읽지 못했어요. SSH 연결이 끊겼어요");
});

test("#436-18 홈의 '서버를 읽지 못했어요'에는 모니터링으로 가는 바로 할 일이 붙어요 - 어느 서버인지 모르면 짓지 않아요", () => {
  const parts = homeParts();
  // vm 안에서 만든 배열이라 JSON 으로 옮겨 비교한다
  const withObserveStep = (...a: unknown[]) => JSON.parse(JSON.stringify(parts.withObserveStep(...a)));
  const run = (o: Record<string, unknown> = {}) => ({ kind: "manual", status: "failed", outcome: "unreadable", summary: "", error: null, brain: null, refs: { observe: true, sourceId: "src-1", operation: "read" }, ...o });
  assert.deepEqual(withObserveStep([], run(), "#/agents/a"), [{ text: "모니터링에서 서버 확인하기", href: "#/observe" }]);
  assert.deepEqual(withObserveStep([{ text: "예산 보기", href: "#/budget" }], run({ status: "held" }), null).map((s: { href: string }) => s.href), ["#/budget", "#/observe"]);
  assert.deepEqual(withObserveStep([], run({ refs: { observe: true, operation: "diagnosis" } }), null), []);
  assert.deepEqual(withObserveStep([], run({ status: "succeeded" }), null), []);
  assert.deepEqual(withObserveStep([], run(), "#/observe"), []);
  assert.deepEqual(withObserveStep([{ text: "서버 보기", href: "#/observe" }], run(), null), [{ text: "서버 보기", href: "#/observe" }]);
  assert.match(ui("pages/home.tsx"), /steps: withObserveStep\(stepsOf\(code, i\.projectId, href, estop\), i\.run, href\),/);
});

test("#436-12 띄어쓰기를 한 가지로 - 준비 안내 제목의 'job에 · job이면'", () => {
  const d = ui("components/deploy.tsx");
  for (const t of ["job에 필요한 것", "Freestyle job이면", "Pipeline job이면 - 스크립트 예시"]) assert.ok(d.includes(`<p className="font-medium">${t}</p>`), t);
  assert.doesNotMatch(d, /job 에 필요한|job 이면/);
});

test("#436-13 시험용 모델은 서버와 같은 이름이고, 로그인 표지는 '환경변수' 대신 '로그인 필요 없음'", () => {
  assert.equal(BRAIN_KIND.fake, "시험용 모델");
  const fake = { name: "fake", kind: "fake", label: "시험용 모델(실제 모델 아님)", model: null, cli: null, envAllow: [], auth: { mode: "env" } } as unknown as Brain;
  assert.equal(authChip(fake).text, "로그인 필요 없음");
  // 진짜 모델의 환경변수 방식은 그대로
  assert.notEqual(authChip({ ...fake, kind: "orbit", name: "api" } as Brain).text, "로그인 필요 없음");
  assert.notEqual(authChip({ ...fake, envAllow: ["FAKE_KEY"] } as unknown as Brain).text, "로그인 필요 없음");
});

test("#436-14 실행 환경이 이 PC 이면 원값(local)을 또 쓰지 않아요", () => {
  const p = ui("pages/projects.tsx");
  assert.match(p, /\{p\.execLocation === "local" \? "이 PC" : <>등록한 환경<CodeHint code=\{p\.execLocation\} title="실행 환경 이름" \/><\/>\}/);
});

test("#436-15 성공한 실행 줄의 결과 코드(JENKINS_SUCCESS_APP_PENDING)는 문장 옆 · 메타 줄이 아니라 접힌 「문의할 때 알려 줄 코드」 안에", () => {
  const r = ui("pages/runs.tsx");
  assert.match(r, /const quietCode = r\.status === "succeeded" && !line\.reason;/);
  assert.match(r, /\{!line\.reason && !quietCode && <CodeHint code=\{inquiryCode\} \/>\}/);
  // 리뷰 C 낮음: 같은 작은 글로 메타 줄에 옮겼을 뿐이었다 - open 없는 접힘(가 16 의 지원 코드와 같은 꼴) 안에만 있어요
  const meta = r.slice(r.indexOf("meta={<span"), r.indexOf("className={live ? \"run-live-row\""));
  assert.ok(meta.length > 0 && !/quietCode|CodeHint/.test(meta), "결과 코드가 아직 메타 줄에 있어요");
  const fold = /\{quietCode && inquiryCode && <details className="text-xs text-muted-foreground" data-testid="run-code">\n\s*<summary className="min-h-6 w-fit cursor-pointer">문의할 때 알려 줄 코드<\/summary>\n\s*<p className="mt-1"><CodeHint code=\{inquiryCode\} title="결과 코드 - 문의할 때 알려 주세요" \/><\/p>\n\s*<\/details>\}/.exec(r);
  assert.ok(fold, "결과 코드를 접힌 자리에 두지 않았어요");
  assert.doesNotMatch(fold[0], /\bopen\b/);
});

/** home.tsx 의 경보 줄 함수만 떼어 실제로 부른다(orb255 Z-24 와 같은 방법). */
function homeParts() {
  const h = ui("pages/home.tsx");
  const start = h.indexOf("/** 경보 카드 제목");
  const end = h.indexOf("function buildFeed(");
  const code = transformSync(`${h.slice(start, end)}\nmodule.exports = { attentionTitle, attentionBody, withObserveStep };`, { loader: "tsx", format: "cjs" }).code;
  const mod = { exports: {} as { attentionTitle: (i: unknown) => string; attentionBody: (i: unknown) => string; withObserveStep: (...a: unknown[]) => unknown } };
  runInNewContext(code, { module: mod, runKindLabel: runText.runKindLabel, runLine: runText.runLine, appendRunReason: runText.appendRunReason, hideCodes: runText.hideCodes,
    statusOnlyText: runText.statusOnlyText, cardTitleText, noticeText, storedReasonText: runText.storedReasonText, staleTextKnown: () => null });
  return mod.exports;
}
