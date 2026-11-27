// ORB-233 화면 - 카드 받기 폼은 기본 대상을 미리 고르고, 기본이 없고 켜진 대상이 여럿이면 비워 두고 제출할 때 POST 없이 칸 오류로 막는다. 설정 목록엔 기본 표시와 "기본으로"·"기본 해제".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_PICK_HINT, pickTarget } from "../../ui/src/lib/deploy-guide.ts";
import { deployErrorText } from "../../ui/src/lib/deploy-text.ts";

const src = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const a = { id: "a" }, b = { id: "b" };

test("ORB-233 대상 고르기: 기본이 있으면 그것, 하나뿐이면 그것, 여럿이고 기본이 없으면 비움(첫 번째를 고르지 않음)", () => {
  assert.equal(pickTarget([a, b], null, "b"), b, "기본 대상이 미리 골라지지 않는다");
  assert.equal(pickTarget([a], null, null), a);
  assert.equal(pickTarget([a, b], null, null), undefined, "기본이 없는데 첫 번째를 말없이 골랐다");
  assert.equal(pickTarget([a, b], null, "gone"), undefined, "쓸 수 없는 기본(꺼짐·확인 필요)을 골랐다");
  assert.equal(pickTarget([a, b], "a", "b"), a, "사람이 고른 것이 기본보다 앞선다");
  assert.equal(pickTarget([a, b], "", "b"), undefined, "사람이 '대상 선택'(빈 값)으로 되돌리면 비어야 한다");
  assert.equal(pickTarget([], null, "b"), undefined);
});

test("ORB-233 폼: 대상이 비면 제출할 때 POST 없이 칸 오류와 안내, 기본은 목록에 (기본) 표시", () => {
  const fn = src.slice(src.indexOf("function RequestCard("), src.indexOf("export function DeploymentStatus("));
  assert.match(fn, /useState<string\|null>\(selectedTargetId\?\?null\)/, "처음 고른 값이 null(안 건드림)이 아니다");
  // ORB-256: 고르던(미리 골라진) 대상이 꺼졌으면 다른 대상으로 말없이 바꾸지 않는다 - 그 밖에는 그대로 pickTarget
  assert.match(fn, /const target=lost!==null\?undefined:pickTarget\(usable,selected,defaultId\);/);
  // ORB-434: 발급 가능한 커밋이 없으면 같은 자리에서 멈춘다 - 빈 칸 확인과 초점은 그 앞에서 그대로
  assert.match(fn, /const invalid=validateDeployForm\(e.currentTarget\);setFields\(invalid\);if\(invalid\.size\|\|!target\|\|issueCommit===undefined\)return;/);
  assert.match(fn, /help=\{!target&&usable\.length>1\?DEFAULT_PICK_HINT:undefined\}/);
  assert.match(fn, /\{t\.name\}\{t\.id===defaultId\?" \(기본\)":""\}/);
  // 묶음 C1: ORB-232 의 '이대로 다시 확인'에 쓰는 canConfigure·reload 도 함께 넘긴다 - 기본 대상(defaultId)은 그대로
  assert.match(src, /<RequestCard pendingTargets=\{pendingTargets\} readingTargets=\{readingTargets\} targetReadError=\{!!q\.error\} selectedTargetId=\{selectedTargetId\} projectId=\{projectId\} targets=\{q\.data\.targets\} defaultId=\{q\.data\.defaultTargetId\} root=\{root\} canConfigure=\{q\.data\.canConfigure\} here=\{settings\} reload=\{reload\} actionVariant=\{actionVariant\} initialContext=\{initialContext\} key=\{contextKey\}\/>/);
  assert.match(DEFAULT_PICK_HINT, /기본으로/);
});

test("ORB-233 설정 목록: 기본 표시, 켜지고 확인된 대상에만 '기본으로', 기본이면 '기본 해제' - 설정 권한 블록 안", () => {
  assert.match(src, /const isDefault=t\.id===q\.data!\.defaultTargetId;/);
  assert.match(src, /\{isDefault&&<Tone tone="ok">기본<\/Tone>\}/);
  const fn = src.slice(src.indexOf("function DefaultButton("), src.indexOf("/** 완전히 지우기"));
  assert.match(fn, /if\(isDefault\)return <ActionButton[^>]*onAct=\{\(\)=>api\("PUT","\/api\/deploy\/default",\{projectId,targetId:null\}\)\}[^>]*>기본 해제</);
  assert.match(fn, /if\(!\(t\.enabled&&t\.configHash&&!t\.archived&&!t\.deleting\)\)return null;/);
  assert.match(fn, /api\("PUT","\/api\/deploy\/default",\{projectId,targetId:t\.id\}\)\} after=\{reload\}>기본으로</);
  const block = src.slice(src.indexOf("q.data!.canConfigure&&<details id={deployTargetEditorId(t.id)}"), src.indexOf("꺼진 대상 {"));
  assert.match(block, /<DefaultButton t=\{t\} projectId=\{projectId\} isDefault=\{isDefault\} reload=\{reload\} why=\{q\.error\?TARGETS_FAILED_WHY:rereading\}\/>/); // 리뷰 C: 다시 읽는 중 · 읽기 실패면 꺼짐
  assert.match(deployErrorText("TARGET_NOT_READY"), /대상 확인/);
});
