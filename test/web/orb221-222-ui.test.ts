// ORB-221·222 화면 — 배포 대상 추가 창의 Jenkins 준비 안내·artifact 설명, 저장 뒤 창 닫고 비우기, 끄기·꺼진 대상 접기, 확인 결과 체크리스트.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ARTIFACT_HINT, JENKINSFILE_EXAMPLE, JENKINS_NEEDS, PIPELINE_FIRST_RUN, TOKEN_HOW } from "../../ui/src/lib/deploy-guide.ts";

const src = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");

test("ORB-222 새 대상 저장에 성공하면 창을 닫고 값을 비운다 — 새 편집기를 열쇠(key)로 다시 만든다", () => {
  assert.match(src, /onSaved\?\.\(\);reload\(\);/, "저장 성공 뒤 onSaved 를 부르지 않는다");
  assert.match(src, /<TargetEditor key=\{"new:"\+fresh\} projectId=\{projectId\} reload=\{reload\} onSaved=\{\(\)=>setFresh\(n=>n\+1\)\}\/>/);
  // 저장 실패(CONFLICT 등)면 onSaved 를 부르지 않는다 — 같은 try 안, api 다음 줄이다.
  const i = src.indexOf("onSaved?.();reload();");
  assert.ok(src.lastIndexOf("try{", i) > src.lastIndexOf("catch(e)", i), "onSaved 가 try 밖에 있다");
});

test("ORB-222 대상마다 '끄기'(전체 owner·잠금이면 못 누름), 꺼진 대상은 기본 목록에서 빠지고 '꺼진 대상' 접힘에 '다시 켜기'", () => {
  assert.match(src, /q\.data\.targets\.filter\(t=>!t\.archived\)\.map\(t=>/);
  assert.match(src, /disabled=\{t\.settingsLocked\}[^>]*confirmLabel="끄기" onAct=\{\(\)=>api\("PATCH","\/api\/deploy\/targets\/"\+enc\(t\.id\),\{version:t\.version,archived:true\}\)\}/);
  assert.match(src, /<summary className="cursor-pointer text-sm font-medium">꺼진 대상 \{q\.data\.targets\.filter\(t=>t\.archived\)\.length\}개<\/summary>/);
  assert.match(src, /\{version:t\.version,archived:false\}\)\} after=\{reload\}>다시 켜기</);
  // 끄기 버튼은 설정 권한(canConfigure) 블록 안에만 있다.
  const block = src.slice(src.indexOf("q.data!.canConfigure&&<>"), src.indexOf("꺼진 대상 {"));
  assert.match(block, /archived:true/);
  // 배포 카드 받기는 켜지고 확인된 대상만.
  assert.match(src, /const usable=targets\.filter\(t=>t\.enabled&&!t\.archived\)/);
});

test("ORB-221 배포 대상 추가 창에만 Jenkins 준비 안내 — 필요한 것·토큰·Freestyle·Pipeline 예시(복사)·첫 빌드 함정", () => {
  assert.match(src, /\{!target&&<JenkinsGuide\/>\}/);
  assert.match(src, /navigator\.clipboard\?\.writeText\(JENKINSFILE_EXAMPLE\)/);
  const needs = JENKINS_NEEDS.join("\n");
  for (const must of ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT", "lastBuiltRevision", "ExtendedRead", "Job/Build", "{\"commit\":\"<40자>\"}"]) assert.ok(needs.includes(must), must);
  assert.match(TOKEN_HOW, /API Token/);
  assert.match(PIPELINE_FIRST_RUN, /첫 빌드/);
  for (const must of ["string(name: 'ORBIT_DEPLOYMENT_ID'", "string(name: 'ORBIT_COMMIT'", "params.ORBIT_COMMIT", "archiveArtifacts"]) assert.ok(JENKINSFILE_EXAMPLE.includes(must), must);
});

test("ORB-221 artifact 칸 옆에 무엇을 확인하는지·비우면 무엇을 모르게 되는지·예시 JSON", () => {
  assert.match(src, /aria-describedby=\{id\+"artifact-hint"\}/);
  assert.match(src, /<p id=\{id\+"artifact-hint"\} className="text-xs text-muted-foreground">\{ARTIFACT_HINT\}<\/p>/);
  assert.match(ARTIFACT_HINT, /비우면/);
  assert.match(ARTIFACT_HINT, /앱 검증 미설정/);
  assert.ok(ARTIFACT_HINT.includes("{\"commit\":\"<40자>\"}"));
});

test("ORB-221 대상 확인 버튼은 성공·실패 모두 조건 목록을 체크리스트로 그린다", () => {
  assert.match(src, /catch\(e\)\{setChecks\(checksOf\(e\)\);throw e;\}/, "실패해도 오류는 그대로 보이고(다시 던짐) 체크리스트를 남긴다");
  assert.match(src, /after=\{r=>\{setChecks\(checksOf\(r\)\);reload\(\);\}\}/);
  assert.match(src, /\{checks&&<CheckList checks=\{checks\}\/>\}/);
});
