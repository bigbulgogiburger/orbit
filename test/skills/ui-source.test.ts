// 화면 소스 시험(ORB-30) — 스킬 끄기 버튼은 확인창을 연 순간의 상태를 얼려 보내고 바뀌면 막는다,
// 인계 문서는 글 칸에 불러온 판의 id 를 baseId 로 보낸다(그 사이 생긴 새 판을 조용히 덮지 않게). 반례는 그 장치를 뺀 사본.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** 끄기(retire) ActionButton 덩어리 — 확인창·얼린 상태·바뀜 막기·얼린 상태를 보냄이 다 있어야 한다. */
function retireGuarded(src: string): boolean {
  const i = src.indexOf("/retire`");
  if (i < 0) return false;
  const start = src.lastIndexOf("<ActionButton", i);
  const end = src.indexOf("</ActionButton>", i);
  if (start < 0 || end < 0) return false;
  const block = src.slice(start, end);
  return /confirm=/.test(block) && /freeze=\{\(\) => \(\{ id: s\.id, status: s\.status \}\)\}/.test(block) && /changed=\{\(f\) => f\.status !== s\.status\}/.test(block) && /\{ status: f\.status \}/.test(block);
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
  assert.equal(retireGuarded(skills.replace(/\s*changed=\{\(f\) => f\.status !== s\.status\}/, "")), false);
  assert.equal(retireGuarded(skills.replace("freeze={() => ({ id: s.id, status: s.status })}", "freeze={() => s.id}")), false);
  assert.equal(retireGuarded(skills.replace("{ status: f.status }", "{}")), false);
  const memory = read("ui/src/pages/memory.tsx");
  assert.equal(handoffUsesBase(memory.replace("baseId: base?.path === path ? base.id : latestId", "baseId: latestId")), false);
  assert.equal(handoffUsesBase(memory.replace("dirty || base.id === latestId", "base.id === latestId")), false);
});

function bundlePreview(src: string): boolean {
  return /aria-label="스킬 파일 나무"/.test(src) && /q\.data\.files\.map/.test(src) && /setSelected\(f\.path\)/.test(src)
    && /files\.find\(\(f\) => f\.path === selected\)/.test(src) && /file\?\.content/.test(src)
    && /f\.path\.startsWith\("scripts\/"\) && <Tone tone="warn"/.test(src) && /실행 코드 — Orbit 은 실행하지 않습니다/.test(src);
}

test("스킬 상세는 파일 나무·선택 미리보기·scripts 경고 배지를 갖고 새 입력은 YAML 한 장이다", () => {
  const src = read("ui/src/pages/skills.tsx");
  assert.ok(bundlePreview(src));
  assert.ok(src.includes("const TEMPLATE = '---\\nname: my-skill\\ndescription:"));
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|\beval\(|new Function\(/);
});

test("reject: 파일 선택·미리보기·코드 경고를 뺀 화면 사본", () => {
  const src = read("ui/src/pages/skills.tsx");
  for (const piece of ['aria-label="스킬 파일 나무"', 'setSelected(f.path)', 'file?.content', 'f.path.startsWith("scripts/") && <Tone tone="warn"', '실행 코드 — Orbit 은 실행하지 않습니다']) assert.equal(bundlePreview(src.replace(piece, "")), false, piece);
});

function draftUi(src: string): boolean {
  return ['aria-label="질문 카드"', 'latestQuestion.options.map', '직접 입력', 'value="draft"', 'value="tests"', 'value="grades"', '나란히 결과', '사례 ${e.id} 의견', '의견 반영해 고치기', '제안하기', '채점 통과는 승인이 아닙니다', 'lg:grid-cols-2', '/stop', '반복 고르기'].every((s) => src.includes(s));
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
  const visible = (s: string) => ['cell.outputTruncated && <Notice', '잘림 —', '채점에서 제외', '잘림 {s.truncated}칸'].every((piece) => s.includes(piece));
  assert.ok(visible(src));
  for (const piece of ['cell.outputTruncated && <Notice', '잘림 —', '채점에서 제외', '잘림 {s.truncated}칸']) assert.equal(visible(src.replaceAll(piece, "")), false, piece);
});
