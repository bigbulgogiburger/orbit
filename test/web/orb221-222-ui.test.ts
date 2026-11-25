// ORB-221·222 화면 - 배포 대상 추가 창의 Jenkins 준비 안내·artifact 설명, 저장 뒤 창 닫고 비우기, 끄기·꺼진 대상 접기, 확인 결과 체크리스트.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_CHECK_UNSET, ARTIFACT_DETAILS, ARTIFACT_HINT, JENKINSFILE_EXAMPLE, JENKINS_NEEDS, PIPELINE_FIRST_RUN, TOKEN_HOW, checkLines } from "../../ui/src/lib/deploy-guide.ts";
import { PARAM_RULES_EXAMPLE, PARAM_RULES_HELP } from "../../ui/src/lib/deploy-rules-help.ts";
import { parseSpec } from "../../src/deploy/store.ts";
import { parameters } from "../../src/deploy/card.ts";

const src = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const wizard = readFileSync(new URL("../../ui/src/components/deploy-wizard.tsx", import.meta.url), "utf8");

test("S5 fix1 keeps the project target read alive across the wizard, list and target settings", () => {
  const app = readFileSync(new URL("../../ui/src/app.tsx", import.meta.url), "utf8");
  const project = readFileSync(new URL("../../ui/src/pages/projects.tsx", import.meta.url), "utf8");
  assert.match(app, /const viewKey = [^\n]*route\.name === "project"[^\n]*\? route\.path/);
  assert.match(project, /const deployReadable = permit\.person\?\.role === "owner" \|\| q\.data\?\.members\.some\(member => member\.personId === permit\.person\?\.id\);/);
  assert.match(project, /useApi<DeployTargetList>\(deployReadable \? `\/api\/deploy\/targets\?projectId=\$\{enc\(id\)\}` : null\)/);
  assert.match(project, /<DeployWizardPage[^>]*targets=\{targets\}/);
  assert.match(project, /\{deployReadable && <DeployPanel[^>]*targetRead=\{targets\}/);
  assert.match(wizard, /readable === false \? <Notice tone="warn">\{DEPLOY_OWNER_REASON\}<\/Notice>/);
});

test("S5 fix1 explains which account matches the token and keeps the long artifact instructions folded", () => {
  assert.match(wizard, /토큰을 만든 계정의 사용자 이름과 짝이에요\./);
  assert.match(wizard, /<summary[^>]*>보낼 값을 JSON 으로 직접 쓰기<\/summary>/);
  assert.match(wizard, /<Field label="앱 확인 파일"[^>]*help=\{ARTIFACT_HINT\}[\s\S]*?<\/Field>\s*<ArtifactHelp\s*\/>/);
  assert.match(src, /<summary[^>]*>더 알아보기<\/summary>/);
  assert.equal(ARTIFACT_HINT.split(". ").length, 1);
});

test("S5 fix1 disabled wizard action uses the theme text token at full opacity and describes its reason", () => {
  const layout = readFileSync(new URL("../../ui/src/components/connect-wizard.tsx", import.meta.url), "utf8");
  assert.match(layout, /className="ml-auto disabled:text-muted-foreground disabled:opacity-100"/);
  assert.match(layout, /aria-describedby=\{nextHint \? reasonId : undefined\}/);
  assert.match(layout, /<p id=\{reasonId\}[^>]*>\{nextHint\}<\/p>/);
});

test("ORB-222 새 대상 저장 성공 뒤에만 끝 화면으로 가고 새 마법사 링크는 빈 양식을 연다", () => {
  assert.match(wizard, /const final = await post<JenkinsVerification>[^\n]+expectedConfigHash[^\n]+;\s*if \(!active\.current\) return;\s*setCompleted\(final\);\s*setDraft\(final\);\s*bumpChange\(\);\s*go\(4\);\s*\} catch/);
  assert.match(wizard, /step === 4 && completed && <ConnectWizard/);
  assert.match(src, /href=\{deployWizardHref\(projectId\)\}><Plus\/> 배포 대상 추가/);
  assert.match(wizard, /const \[name, setName\] = useState\(initialTarget\?\.name \?\? ""\);/);
  assert.match(wizard, /token\.current\.value = "";[\s\S]*?const \{ version \}:/);
});

test("ORB-222 대상마다 '끄기'(전체 owner·잠금이면 못 누름), 꺼진 대상은 기본 목록에서 빠지고 '꺼진 대상' 접힘에 '다시 켜기'", () => {
  assert.match(src, /q\.data\.targets\.filter\(t=>!t\.archived\)\.map\(\(t,index\)=>/);
  assert.match(src, /disabled=\{t\.settingsLocked\|\|!!q\.error\|\|rereading!==null\}[^>]*confirmLabel="끄기" onAct=\{\(\)=>api\("PATCH","\/api\/deploy\/targets\/"\+enc\(t\.id\),\{version:t\.version,archived:true\}\)\}/);
  assert.match(src, /<summary className="cursor-pointer text-sm font-medium">꺼진 대상 \{q\.data\.targets\.filter\(t=>t\.archived\)\.length\}개<\/summary>/);
  assert.match(src, /\{version:t\.version,archived:false\}\)\} after=\{reload\}>다시 켜기</);
  // 끄기 버튼은 설정 권한(canConfigure) 블록 안에만 있다.
  const block = src.slice(src.indexOf("q.data!.canConfigure&&<details id={deployTargetEditorId(t.id)}"), src.indexOf("꺼진 대상 {"));
  assert.match(block, /archived:true/);
  // 배포 카드 받기는 켜지고 확인된 대상만.
  assert.match(src, /const usable=targets\.filter\(t=>t\.enabled&&!t\.archived&&!t\.deleting\);/);
});

test("ORB-221 새 배포 대상 마법사 로그인 단계에만 Jenkins 준비 안내 - 필요한 것·토큰·Freestyle·Pipeline 예시(복사)·첫 빌드 함정", () => {
  assert.match(wizard, /step === 2 && <ConnectWizard[\s\S]+?<JenkinsGuide \/>/);
  assert.doesNotMatch(src, /<JenkinsGuide\s*\/>/);
  assert.match(src, /navigator\.clipboard\?\.writeText\(JENKINSFILE_EXAMPLE\)/);
  const needs = JENKINS_NEEDS.join("\n");
  for (const must of ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT", "ExtendedRead", "Job/Build", "{\"commit\":\"<40자>\"}"]) assert.ok(needs.includes(must), must);
  assert.match(needs, /Jenkins가 사용한 커밋을 알려 주면 Orbit에서 배포 요청과 대조해요\./);
  assert.match(TOKEN_HOW, /API Token/);
  assert.match(PIPELINE_FIRST_RUN, /첫 빌드/);
  for (const must of ["string(name: 'ORBIT_DEPLOYMENT_ID'", "string(name: 'ORBIT_COMMIT'", "params.ORBIT_COMMIT", "archiveArtifacts"]) assert.ok(JENKINSFILE_EXAMPLE.includes(must), must);
});

test("ORB-221 앱 확인 파일 칸은 용도를 설명하고, 펼치면 비울 때의 결과와 예시 JSON을 보여요", () => {
  assert.match(src, /<Field label="앱 확인 파일" htmlFor=\{id\+"artifact"\} help=\{ARTIFACT_HINT\}/);
  assert.match(src, /fieldAria\(id\+"artifact",\{help:true\}\)/);
  assert.match(wizard, /<Field label="앱 확인 파일"[^>]*help=\{ARTIFACT_HINT\}/);
  assert.match(ARTIFACT_HINT, /배포한 커밋으로 앱이 도는지/);
  assert.match(src, /<\/Field>\s*<ArtifactHelp\/>/);
  assert.match(src, /ARTIFACT_DETAILS\.map\(line=><p key=\{line\}>\{line\}<\/p>\)/);
  assert.ok(ARTIFACT_DETAILS.some(line => line.includes("비우면 빌드가 성공했는지만 확인")));
  assert.ok(ARTIFACT_DETAILS.some(line => line.includes("{\"commit\":\"<40자>\"}")));
});

test("FIN4 Jenkins setup shows the shared rule help and a valid, scrollable JSON example", () => {
  assert.deepEqual(PARAM_RULES_HELP, [
    "값마다 규칙을 하나 정해요. fixed 는 값 고정, enum 은 고르기, string 은 글(최대 길이), integer 는 수(최소 · 최대)예요.",
    "ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT은 자동으로 붙어요.",
  ]);
  const rules = {
    REGION: { kind: "fixed", value: "ap-northeast-2" }, COLOR: { kind: "enum", values: ["blue", "green"] },
    NOTE: { kind: "string", max: 80 }, COUNT: { kind: "integer", min: 1, max: 5 },
  };
  assert.equal(PARAM_RULES_EXAMPLE, JSON.stringify(rules));
  const saved = parseSpec({ name: "target", projectId: "project", endpoint: "https://ci.example", transport: { kind: "https" }, job: "release", parameters: JSON.parse(PARAM_RULES_EXAMPLE) });
  assert.deepEqual(saved.parameters, rules);
  assert.deepEqual(parameters(saved as Parameters<typeof parameters>[0], { COLOR: "blue", NOTE: "release", COUNT: "5" }),
    { REGION: "ap-northeast-2", COLOR: "blue", NOTE: "release", COUNT: "5" });
  assert.match(wizard, /help=\{PARAM_RULES_HELP\.map\(/);
  assert.match(wizard, /<pre className="[^"]*overflow-x-auto[^"]*font-mono[^"]*">\{PARAM_RULES_EXAMPLE\}<\/pre>/);
});

test("FIN4 Jenkins setup points to the token field above and names repository credentials", () => {
  assert.match(wizard, /credentialField\("token", "API 토큰"[\s\S]*?<JenkinsGuide \/>/);
  assert.match(TOKEN_HOW, /위 「API 토큰」 칸에 넣어 주세요\./);
  // 리뷰 C 낮음: 「토큰은 시크릿 저장소에만」은 로그인 단계 설명 한 곳에 남았어요 - 지운 단언 대신 그 자리를 못 박아요
  assert.match(wizard, /\{step === 2 && <ConnectWizard steps=\{STEPS\} step=\{2\} title="Jenkins 에 로그인할 정보를 넣어 주세요" description="토큰은 시크릿 저장소에만 두고, 화면에는 저장 상태를 보여요\."/);
  // #436: 토큰 만드는 길은 로그인 단계의 안내 띠 한 곳에서만 - 준비 안내 접힘(JenkinsGuide)에서 또 말하지 않는다
  assert.equal((wizard.match(/\{TOKEN_HOW\}/g) ?? []).length, 1);
  assert.doesNotMatch(src, /TOKEN_HOW|Add new Token/);
  assert.doesNotMatch(wizard.replace("{TOKEN_HOW}", ""), /Add new Token/);
  const [repository] = checkLines([{ id: "repository-access", status: "unknown", required: false }]);
  assert.match(repository?.fix ?? "", /저장소 자격 증명\(Credentials\)/);
});

test("FIN4 Jenkins guide can shrink inside the wizard while its Pipeline code scrolls", () => {
  assert.match(src, /<details className="[^"]*\bmin-w-0\b[^"]*"><summary[^>]*>Jenkins 준비하기/);
  assert.match(src, /<pre className="[^"]*\boverflow-auto\b[^"]*">\{JENKINSFILE_EXAMPLE\}<\/pre>/);
});

test("FIN4 the checklist gives skipped app checks their own label and muted badge", () => {
  const [off, unknown] = checkLines([{ id: "artifact", status: "off", required: false }, { id: "artifact", status: "unknown", required: false }]);
  assert.equal(APP_CHECK_UNSET, "앱 확인 안 함(선택)");
  // #436: 표지가 '안 씀'을 말하니 이름은 칸 이름만 - 「○ 안 씀 · 앱 확인 안 함(선택)」처럼 같은 말을 두 번 하지 않는다
  assert.deepEqual(off, { id: "artifact", label: "앱 확인 파일(선택)", state: "안 씀", tone: "muted", fix: null, required: false });
  assert.doesNotMatch(off!.label, /안 함|안 씀/);
  assert.match(unknown!.state, /^여기서 못 봄/);
  assert.ok(unknown!.fix);
  assert.match(src, /\{c\.label\}\{c\.required\|\|c\.tone==="muted"\?"":" \(추천\)"\}/);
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
  assert.match(fn, /disabled=\{t\.settingsLocked\|\|readFailed\|\|rereading!==null\} confirm=\{TARGET_DELETE_CONFIRM\} confirmLabel="완전히 지우기" onAct=\{\(\)=>del\("\/api\/deploy\/targets\/"\+enc\(t\.id\)\+"\?version="\+t\.version\)\}/);
  // 켜진 대상 목록(설정 권한 블록 안)과 꺼진 대상 접힘 둘 다에 있다.
  const block = src.slice(src.indexOf("q.data!.canConfigure&&<details id={deployTargetEditorId(t.id)}"), src.indexOf("꺼진 대상 {"));
  assert.match(block, /<DeleteTarget t=\{t\} reload=\{reload\} readFailed=\{!!q\.error\} rereading=\{rereading\}\/>/);
  assert.match(src, /다시 켜기<\/ActionButton>\}\{q\.data!\.canConfigure&&<DeleteTarget t=\{t\} reload=\{reload\} readFailed=\{!!q\.error\} rereading=\{rereading\}\/>\}/);
  for (const must of ["사용자 이름·토큰도 함께 지워져요", "되돌릴 수 없어요", "배포 카드나 배포 기록이 없는 대상만"]) assert.ok(TARGET_DELETE_CONFIRM.includes(must), must);
  assert.match(TARGET_KEEP_NOTE, /이력 보존/);
  assert.match(deployErrorText("TARGET_USED"), /끄기만/);
  // 금고 정리가 중간에 실패한 "지우는 중" 대상은 그 사실과 다시 누르라는 안내를 보인다.
  assert.match(fn, /\{t\.deleting&&<span[^>]*>\{TARGET_DELETING_NOTE\}<\/span>\}/);
  assert.match(TARGET_DELETING_NOTE, /다시 눌러/);
  assert.match(deployErrorText("TARGET_DELETING"), /다시 눌러/);
});
