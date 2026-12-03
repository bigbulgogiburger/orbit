// 화면 소스 시험(ORB-30) - 스킬 끄기 버튼은 확인창을 연 순간의 상태를 얼려 보내고 바뀌면 막는다,
// 인계 문서는 글 칸에 불러온 판의 id 를 baseId 로 보낸다(그 사이 생긴 새 판을 조용히 덮지 않게). 반례는 그 장치를 뺀 사본.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CLOSE_DRAFT, answeredLabel, busyNote, chatTag, chatText, draftLabel, keepMessage, turnToast } from "../../ui/src/lib/skill-draft.ts";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const retireChanged = /changed: \(f: Pick<Skill, "status">\) => f\.status !== s\.status,/;

/** 확인창·얼린 상태·바뀜 막기·얼린 상태 전송을 공유 속성에서 검사한다. */
function retireGuarded(src: string): boolean {
  const start = src.indexOf("const retire = {");
  const end = src.indexOf("\n  };", start);
  if (start < 0 || end < 0) return false;
  const block = src.slice(start, end);
  return /<PowerActionButton \{\.\.\.retire\} enabled/.test(src)
    && /confirm:/.test(block)
    && /freeze: \(\) => \(\{ id: s\.id, status: s\.status \}\)/.test(block)
    && retireChanged.test(block)
    && /post\(`\/api\/skills\/\$\{enc\(f\.id\)\}\/retire`, \{ status: f\.status \}\)/.test(block);
}

/** 인계 문서 저장은 불러온 판(base)의 id 를 baseId 로 얼려 보낸다. */
function handoffUsesBase(src: string): boolean {
  return /baseId: base\?\.path === path \? base\.id : latestId/.test(src) && /baseId: f\.baseId/.test(src) && /dirty \|\| base\.id === latestId/.test(src);
}

test("스킬 끄기는 본 상태를 얼려 보내고 바뀌면 막는다 · 인계 문서는 불러온 판의 id 로 겹쳐 쓰기를 막는다", () => {
  assert.ok(retireGuarded(read("ui/src/pages/skills.tsx")), "skills.tsx 끄기 버튼에 얼리기·바뀜 막기가 없다");
  assert.ok(handoffUsesBase(read("ui/src/pages/memory.tsx")), "memory.tsx 인계 문서가 불러온 판 id 를 보내지 않는다");
});

test("reject: 바뀜 막기를 뺀 사본·id 만 얼린 사본·지금 최신 id 를 보내는 사본", () => {
  const skills = read("ui/src/pages/skills.tsx");
  assert.equal(retireGuarded(skills.replace(retireChanged, "")), false);
  assert.equal(retireGuarded(skills.replace("freeze: () => ({ id: s.id, status: s.status })", "freeze: () => s.id")), false);
  assert.equal(retireGuarded(skills.replace("{ status: f.status }", "{}")), false);
  assert.equal(retireGuarded(skills.replace("<PowerActionButton {...retire} enabled", "<PowerActionButton enabled")), false);
  const memory = read("ui/src/pages/memory.tsx");
  assert.equal(handoffUsesBase(memory.replace("baseId: base?.path === path ? base.id : latestId", "baseId: latestId")), false);
  assert.equal(handoffUsesBase(memory.replace("dirty || base.id === latestId", "base.id === latestId")), false);
});

function bundlePreview(src: string): boolean {
  return /aria-label="스킬 파일 나무"/.test(src) && /q\.data\.files\.map/.test(src) && /setSelected\(f\.path\)/.test(src)
    && /files\.find\(\(f\) => f\.path === selected\)/.test(src) && /file\?\.content/.test(src)
    && /f\.role === "code" && <Tone tone="warn"/.test(src) && /실행 코드 - Orbit 은 실행하지 않아요/.test(src);
}

test("스킬 상세는 파일 나무·선택 미리보기·scripts 경고 배지를 갖고 새 입력은 YAML 한 장이다", () => {
  const src = read("ui/src/pages/skills.tsx");
  assert.ok(bundlePreview(src));
  assert.ok(src.includes("const TEMPLATE = '---\\nname: my-skill\\ndescription:"));
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|\beval\(|new Function\(/);
});

test("reject: 파일 선택·미리보기·코드 경고를 뺀 화면 사본", () => {
  const src = read("ui/src/pages/skills.tsx");
  for (const piece of ['aria-label="스킬 파일 나무"', 'setSelected(f.path)', 'file?.content', 'f.role === "code" && <Tone tone="warn"', '실행 코드 - Orbit 은 실행하지 않아요']) assert.equal(bundlePreview(src.replace(piece, "")), false, piece);
});

function draftUi(src: string): boolean {
  return ['aria-label="질문 카드"', 'latestQuestion.options.map', '직접 입력', 'value="draft"', 'value="tests"', 'value="grades"', '나란히 결과', '사례 ${e.id} 의견', '의견 반영해 고치기', '제안하기', '채점 통과는 승인이 아니에요', 'lg:grid-cols-2', '/stop', '반복 고르기'].every((s) => src.includes(s));
}
test("만들기 화면은 질문 선택·초안/시험/평가·나란히 결과·의견·제안·중단을 연결하고 기존 실시간 훅을 사용", () => {
  const src = read("ui/src/pages/skill-draft.tsx");
  assert.ok(draftUi(src)); assert.ok(src.includes('useApi<Detail>')); assert.ok(src.includes('/api/skills/drafts'));
  const skills = read("ui/src/pages/skills.tsx");
  assert.ok(skills.includes('value="drafts">만드는 중')); assert.ok(skills.includes('DraftLauncher targetSkillId={s.id}'));
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|\beval\(|new Function\(|https:\/\/fonts/);
});
test("reject: 질문·평가·의견·비교·제안 연결을 제거한 화면 사본", () => {
  const src = read("ui/src/pages/skill-draft.tsx");
  for (const s of ['aria-label="질문 카드"', 'latestQuestion.options.map', 'value="grades"', '나란히 결과', '의견 반영해 고치기', '제안하기', '/stop']) assert.equal(draftUi(src.replaceAll(s, "")), false, s);
});

test("reject: ORB133-fix1 잘림 경고와 채점 제외·별도 건수를 화면에서 숨긴 사본", () => {
  const src = read("ui/src/pages/skill-draft.tsx");
  const visible = (s: string) => ['cell.outputTruncated && <Notice', '잘림 -', '채점에서 제외', '잘림 {s.truncated}칸'].every((piece) => s.includes(piece));
  assert.ok(visible(src));
  for (const piece of ['cell.outputTruncated && <Notice', '잘림 -', '채점에서 제외', '잘림 {s.truncated}칸']) assert.equal(visible(src.replaceAll(piece, "")), false, piece);
});

// ── ORB-263 - 거절을 적용한 제안은 '거절됨'·꺼짐 탭, 카드 표지는 답과 함께 ──
import { SKILL_STATE, cardBadge, rejectedSkill, skillStateOf, skillTabOf } from "../../ui/src/lib/skills.ts";
test("ORB-263 거절 적용 → '✕ 거절됨'·꺼짐 탭(옛 '제안' 줄도) · 카드 표지는 '거절했어요'(초록 아님) · 거두기 없음", () => {
  const card = (answer: string | null, status = "applied") => ({ status, answer });
  const now = { status: "retired" as const, activatedAt: null, card: card("reject") };
  const legacy = { status: "proposed" as const, activatedAt: null, card: card("reject") };
  for (const s of [now, legacy]) { assert.equal(skillStateOf(s), "rejected"); assert.equal(skillTabOf(s), "retired"); }
  assert.equal(rejectedSkill({ status: "proposed", activatedAt: null, card: card("reject", "answered") }), false, "접수만 된 거절은 아직 제안");
  assert.equal(skillStateOf({ status: "retired", activatedAt: "2026-11-15T00:00:00Z", card: card("approve") }), "retired", "켜졌다가 끈 판은 꺼짐");
  assert.equal(skillTabOf({ status: "proposed", activatedAt: null, card: null }), "proposed");
  assert.deepEqual(cardBadge(card("reject")), { sym: "⊖", text: "거절했어요", tone: "warn" });
  assert.equal(SKILL_STATE.rejected.sym, cardBadge(card("reject"))!.sym, "한 줄의 거절 기호는 하나(리뷰 d1)");
  assert.deepEqual(cardBadge(card("approve")), { sym: "✓", text: "적용됨 · 승인", tone: "ok" });
  assert.equal(cardBadge(card(null, "open")), null);
  const page = read("ui/src/pages/skills.tsx");
  // 거절 줄 안내도 같은 거절 기호 - 실패 기호(✕)를 직접 그리지 않는다(리뷰 d2)
  assert.match(page, /<Notice tone="warn" icon=\{<span aria-hidden="true">\{SKILL_STATE\.rejected\.sym\}<\/span>\}>\{REJECTED_NOTE\}<\/Notice>/);
  assert.doesNotMatch(page, /aria-hidden="true">✕</);
  assert.match(page, /const by = \(st: SkillStatus\) => q\.data\?\.skills\.filter\(\(s\) => skillTabOf\(s\) === st\)/);
  assert.match(page, /\{state === "rejected" && \(/); assert.match(page, /\{REJECTED_NOTE\}/);
  assert.match(page, /s\.status !== "retired" && state !== "rejected" && \(/, "거절된 옛 제안에 거두기 버튼");
  assert.match(page, /\{badge \? <Tone tone=\{badge\.tone\}/);
});
// ── ORB-264 - 만들기 대화: 멈춤 표지·보낸 글 남기기·답한 질문 기록·목록 이름·닫기 확인창 ──
test("ORB-264 멈춘 턴은 '멈춤'(옛 줄 포함), 모양 거절만 '답 거절'", () => {
  assert.equal(chatTag({ role: "assistant", text: "멈췄어요", stopped: true }), " · 멈춤");
  assert.equal(chatTag({ role: "assistant", text: "사람 또는 데몬이 중단했다", rejected: true }), " · 멈춤");
  assert.equal(chatText({ role: "assistant", text: "사람 또는 데몬이 중단했다", rejected: true }), "멈췄어요");
  assert.equal(chatTag({ role: "assistant", text: "모델 답 모양이 맞지 않아 받지 않았어요", rejected: true }), " · 답 거절");
  assert.equal(chatTag({ role: "assistant", text: "답" }), "");
});
test("ORB-264 보내기 알림 - 멈춤은 경고가 아니고 보낸 글을 남긴다", () => {
  assert.deepEqual(turnToast({ status: "cancelled", reason: "멈췄어요" }), { text: "멈췄어요 - 보낸 글은 입력 칸에 남겨 뒀어요", tone: "info" });
  assert.equal(turnToast({ status: "done" }), "답을 받았어요");
  assert.deepEqual(turnToast({ status: "failed", reason: "모델 답 모양이 맞지 않아 받지 않았어요 - 한 번 더 눌러 주세요" }), { text: "모델 답 모양이 맞지 않아 받지 않았어요 - 한 번 더 눌러 주세요", tone: "warn" });
  assert.equal(keepMessage({ status: "cancelled" }), true);
  for (const status of ["done", "failed", "held"]) assert.equal(keepMessage({ status }), false, status);
});
test("ORB-264 답한 질문은 다음 사람 말이 고른 답 · 목록 이름 · 닫기 문구", () => {
  const chat = [{ role: "human", text: "스킬" }, { role: "assistant", text: "먼저 정해요" }, { role: "human", text: "웹 서비스·API" }];
  assert.equal(answeredLabel(chat, 1), "웹 서비스·API");
  assert.equal(answeredLabel(chat, 2), null);
  assert.equal(draftLabel({ title: "weekly-report" }), "weekly-report");
  for (const title of [null, undefined, "  "]) assert.equal(draftLabel({ title }), "아직 말하지 않은 대화");
  assert.match(CLOSE_DRAFT.body, /다시 열 수 없어요/);
  assert.match(CLOSE_DRAFT.body, /기록은 남아요/);
  assert.equal(busyNote(null), null);
  assert.match(busyNote("build")!, /^대화 중이라 닫을 수 없어요 - 끝나거나 멈춘 뒤/);
  assert.match(busyNote("test")!, /^시험 중이라/);
});
test("ORB-264 만들기 화면 소스 - 판정을 쓰고, 닫기는 확인창, 질문 기록·실행 기록 링크, 위 막대 이름", () => {
  const src = read("ui/src/pages/skill-draft.tsx");
  for (const piece of ["{chatTag(m)}", "{chatText(m)}", 'aria-label="답한 질문"', "AI 가 물어요: {m.question.text}", "answeredLabel(detail.chat, i)", "if (!keepMessage(r)) setMessage(\"\")", "const outcome = turnToast;", "title={draftLabel(d)}", "confirmTitle={CLOSE_DRAFT.title} confirm={CLOSE_DRAFT.body}", "meta={d.busy ? busyNote(d.busy)", "실행 기록 보기", "if (keepMessage(r)) setMessage(o.label)"]) assert.ok(src.includes(piece), piece);
  assert.doesNotMatch(src, /\{d\.id\} · 이어서 열기/);
  assert.doesNotMatch(src, /m\.rejected \? " · 답 거절"/);
  assert.match(read("ui/src/app.tsx"), /skillDraft: "스킬 만들기"/);
});
