import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deploymentView } from "../../ui/src/lib/deploy-text.ts";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

// 화면(DeploymentStatus → DeployProgress)이 실제로 쓰는 deploymentView 를 검사한다(옛 deploymentProgress 는 아무도 안 써 지웠다).
test("ORB-355 배포 단계는 실제 대기열·빌드 상태만 따른다 - 화면의 deploymentView", () => {
  assert.match(read("components/deploy.tsx"), /const view=deploymentView\(d\);/);
  const view = (status: string, appVerification = "앱 검증 대기", reason = "") => deploymentView({ status, reason, appVerification } as any);
  // reserved: 서버에 터널 진행 이벤트가 없다 - 연결 단계를 지어내지 않는다
  const reserved = view("reserved");
  assert.equal(reserved.current, null); assert.equal(reserved.moving, false);
  assert.ok(reserved.steps.every((s) => s.state === "pending"), "reserved 를 어느 단계로 추측했다");
  assert.equal(view("queued").current, 2); assert.equal(view("queued").steps[2]!.label, "Jenkins 대기열");
  assert.equal(view("running").current, 3); assert.equal(view("running").steps[3]!.label, "빌드");
  // unknown: 성공으로도 실패로도 단정하지 않는다(끝난 단계·실패 단계 없음, 성공·실패 색 아님)
  const unknown = view("unknown", "앱 검증 대기", "POST_OUTCOME_UNKNOWN");
  assert.equal(unknown.current, null); assert.equal(unknown.moving, false);
  assert.ok(unknown.steps.every((s) => s.state === "pending"));
  assert.ok(unknown.tone !== "ok" && unknown.tone !== "bad"); assert.doesNotMatch(unknown.label, /성공|실패/); assert.match(unknown.label, /모름/);
  const unverified = view("succeeded", "앱 검증 미설정");
  assert.equal(unverified.current, 5); assert.equal(unverified.steps[4]!.state, "skipped");
  assert.equal(unverified.steps[5]!.state, "done"); assert.notEqual(unverified.tone, "ok");
  const verified = view("succeeded", "앱 자료의 커밋 일치");
  assert.equal(verified.current, 5); assert.equal(verified.steps[5]!.state, "done"); assert.equal(verified.tone, "ok");
  for (const status of ["failed", "aborted", "held"]) assert.equal(view(status).moving, false);
});

test("ORB-355 오브 단계는 번들 CSS로만 움직이고 reduced-motion이면 멈춘다", () => {
  const component = read("components/action-progress.tsx"), css = read("index.css");
  assert.match(component, /Mascot/); assert.match(component, /aria-current/);
  assert.doesNotMatch(component, /style=|https?:|percent|setInterval/);
  assert.match(css, /@keyframes orb-progress/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*\.orb-progress[\s\S]*animation: none/);
});

test("ORB-355 비밀 저장·다시 읽기는 대상 확인과 배포 카드 받기를 함께 막는다", () => {
  const source = read("components/deploy.tsx");
  assert.match(source, /onBusyChange/); assert.match(source, /waitingForTargets/);
  assert.match(source, /VerifyTarget[^\n]*disabled=/);
  assert.match(source, /RequestCard[^\n]*pendingTargets=/);
  assert.match(source, /저장 중…/); assert.match(source, /받는 중…/); assert.match(source, /저장했어요/);
  assert.match(source, /if\(pending\.current/);
});

test("ORB-355 merge 직후 push 자리와 미리 읽기·실행에 대기 상태가 있다", () => {
  const source = read("components/merge-gate.tsx");
  // ORB-513 R27: 미리 보기를 읽는 동안 무엇을 기다리는지(원격 · branch)를 push 버튼이 꺼진 이유 한 줄로
  assert.match(source, /loading &&/); assert.match(source, /: loading \? previewWait :/);
  // 다시 읽는 동안 지난 응답의 원격을 지금 대상처럼 보이지 않게, 읽는 동안은 늘 같은 안내(ORB-513 리뷰)
  assert.match(source, /const previewWait = "push할 원격과 branch를 확인하고 있어요\.";/);
  assert.match(source, /busyLabel="merge 중…"/); assert.match(source, /busyLabel="push 중…"/);
  assert.match(source, /disabled=\{loading \|\| pushing/);
  assert.match(source, /return get<PushPreview>/);
});

test("ORB-358 결정 적용 뒤 merge, merge 뒤 push, push 뒤 배포를 사람이 고른다", () => {
  const repo = read("pages/repo.tsx"), merge = read("components/merge-gate.tsx");
  assert.match(repo, /merge 하기/); assert.match(repo, /isEffective/);
  assert.match(merge, /1 결정/); assert.match(merge, /2 merge/); assert.match(merge, /3 push/); assert.match(merge, /4 배포/);
  assert.match(merge, /다음: push/); assert.match(merge, /다음: 배포/);
  // merge·push 뒤 「배포 칸으로」는 카드 받는 양식 접힘까지 편다(누름 수가 늘지 않게)
  assert.match(repo, /activateGate\("merge"\)/); assert.match(merge, /onClick=\{\(\)=>openDeployForm\(\)\}>배포 칸으로</);
});

test("ORB-358 명령 팔레트의 프로젝트별 배포 항목은 실제 배포 칸으로 이어진다", () => {
  const source = read("components/command-palette.tsx");
  assert.match(source, /heading="배포"/); assert.match(source, /배포 deployment/);
  assert.match(source, /deploy=1/);
  const deploy = read("components/deploy.tsx");
  assert.match(deploy, /id="deploy-panel"/);
  assert.match(deploy, /const routeQuery=new URLSearchParams\(deployRoute\.split\("\?"\)\[1\]\);\s+const deploySpot=routeQuery\.get\("deploy"\);/);
  assert.match(deploy, /if\(deploySpot==="1"\)openDeployForm\(\);/);
});
