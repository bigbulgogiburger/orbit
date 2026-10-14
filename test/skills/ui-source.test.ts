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
