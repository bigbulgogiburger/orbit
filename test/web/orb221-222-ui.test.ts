// ORB-221·222 화면 — 배포 대상 추가 창의 Jenkins 준비 안내·artifact 설명, 저장 뒤 창 닫고 비우기, 끄기·꺼진 대상 접기, 확인 결과 체크리스트.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ARTIFACT_HINT, JENKINSFILE_EXAMPLE, JENKINS_NEEDS, PIPELINE_FIRST_RUN, TOKEN_HOW } from "../../ui/src/lib/deploy-guide.ts";

const src = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const wizard = readFileSync(new URL("../../ui/src/components/deploy-wizard.tsx", import.meta.url), "utf8");

test("ORB-222 새 대상 저장 성공 뒤에만 끝 화면으로 가고 새 마법사 링크는 빈 양식을 연다", () => {
  assert.match(wizard, /const final = await post<JenkinsVerification>[^\n]+expectedConfigHash[^\n]+;\s*if \(!active\.current\) return;\s*setCompleted\(final\);\s*setDraft\(final\);\s*bumpChange\(\);\s*go\(4\);\s*\} catch/);
  assert.match(wizard, /step === 4 && completed && <ConnectWizard/);
  assert.match(src, /href=\{deployWizardHref\(projectId\)\}><Plus\/> 배포 대상 추가/);
  assert.match(wizard, /const \[name, setName\] = useState\(initialTarget\?\.name \?\? ""\);/);
  assert.match(wizard, /token\.current\.value = "";[\s\S]*?const \{ version \}:/);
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
  assert.match(src, /const usable=targets\.filter\(t=>t\.enabled&&!t\.archived&&!t\.deleting\);/);
});

test("ORB-221 새 배포 대상 마법사 로그인 단계에만 Jenkins 준비 안내 - 필요한 것·토큰·Freestyle·Pipeline 예시(복사)·첫 빌드 함정", () => {
  assert.match(wizard, /step === 2 && <ConnectWizard[\s\S]+?<JenkinsGuide \/>/);
  assert.doesNotMatch(src, /<JenkinsGuide\s*\/>/);
  assert.match(src, /navigator\.clipboard\?\.writeText\(JENKINSFILE_EXAMPLE\)/);
  const needs = JENKINS_NEEDS.join("\n");
  for (const must of ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT", "lastBuiltRevision", "ExtendedRead", "Job/Build", "{\"commit\":\"<40자>\"}"]) assert.ok(needs.includes(must), must);
  assert.match(TOKEN_HOW, /API Token/);
  assert.match(PIPELINE_FIRST_RUN, /첫 빌드/);
  for (const must of ["string(name: 'ORBIT_DEPLOYMENT_ID'", "string(name: 'ORBIT_COMMIT'", "params.ORBIT_COMMIT", "archiveArtifacts"]) assert.ok(JENKINSFILE_EXAMPLE.includes(must), must);
});

test("ORB-221 artifact 칸 옆에 무엇을 확인하는지·비우면 무엇을 모르게 되는지·예시 JSON", () => {
  assert.match(src, /<Field label="앱 검증 artifact 경로" htmlFor=\{id\+"artifact"\} help=\{ARTIFACT_HINT\}/);
  assert.match(src, /fieldAria\(id\+"artifact",\{help:true\}\)/);
  assert.match(wizard, /<Field label="앱 확인 파일"[^>]*help=\{ARTIFACT_HINT\}/);
  assert.match(ARTIFACT_HINT, /비우면/);
  assert.match(ARTIFACT_HINT, /앱 검증 미설정/);
  assert.ok(ARTIFACT_HINT.includes("{\"commit\":\"<40자>\"}"));
});

test("ORB-221 대상 확인 버튼은 성공·실패 모두 조건 목록을 체크리스트로 그린다", () => {
  // ORB-273: 실패 뒤 목록도 다시 읽는다(대상 줄의 '마지막 확인 실패')
  assert.match(src, /catch\(e\)\{setChecks\(checksOf\(e\)\);reload\(\);throw e;\}/, "실패해도 오류는 그대로 보이고(다시 던짐) 체크리스트를 남긴다");
  assert.match(src, /after=\{r=>\{setChecks\(checksOf\(r\)\);reload\(\);\}\}/);
  assert.match(src, /\{checks&&<CheckList checks=\{checks\}\/>\}/);
});

test("ORB-222 한 번도 쓰이지 않은 대상만 '완전히 지우기'(확인 창, 판 번호 함께) - 쓰인 대상은 왜 못 지우는지 보인다", async () => {
  const { TARGET_DELETE_CONFIRM, TARGET_DELETING_NOTE, TARGET_KEEP_NOTE } = await import("../../ui/src/lib/deploy-guide.ts");
  const { deployErrorText } = await import("../../ui/src/lib/deploy-text.ts");
  const fn = src.slice(src.indexOf("function DeleteTarget("), src.indexOf("function VerifyTarget("));
  assert.match(fn, /if\(t\.used\)return <span[^>]*>\{TARGET_KEEP_NOTE\}<\/span>;/, "쓰인 대상에 지우기 버튼을 보인다");
  assert.match(fn, /disabled=\{t\.settingsLocked\} confirm=\{TARGET_DELETE_CONFIRM\} confirmLabel="완전히 지우기" onAct=\{\(\)=>del\("\/api\/deploy\/targets\/"\+enc\(t\.id\)\+"\?version="\+t\.version\)\}/);
  // 켜진 대상 목록(설정 권한 블록 안)과 꺼진 대상 접힘 둘 다에 있다.
  const block = src.slice(src.indexOf("q.data!.canConfigure&&<>"), src.indexOf("꺼진 대상 {"));
  assert.match(block, /<DeleteTarget t=\{t\} reload=\{reload\}\/>/);
  assert.match(src, /다시 켜기<\/ActionButton>\}\{q\.data!\.canConfigure&&<DeleteTarget t=\{t\} reload=\{reload\}\/>\}/);
  for (const must of ["사용자 이름·토큰도 함께 지워져요", "되돌릴 수 없어요", "배포 카드나 배포 기록이 없는 대상만"]) assert.ok(TARGET_DELETE_CONFIRM.includes(must), must);
  assert.match(TARGET_KEEP_NOTE, /이력 보존/);
  assert.match(deployErrorText("TARGET_USED"), /끄기만/);
  // 금고 정리가 중간에 실패한 "지우는 중" 대상은 그 사실과 다시 누르라는 안내를 보인다.
  assert.match(fn, /\{t\.deleting&&<span[^>]*>\{TARGET_DELETING_NOTE\}<\/span>\}/);
  assert.match(TARGET_DELETING_NOTE, /다시 눌러/);
  assert.match(deployErrorText("TARGET_DELETING"), /다시 눌러/);
});
