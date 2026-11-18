import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deploymentProgress } from "../../ui/src/lib/deploy-progress.ts";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-355 배포 단계는 실제 대기열·빌드 상태만 따른다", () => {
  assert.equal(deploymentProgress({ status: "reserved", appVerification: "pending" }).current, null);
  assert.equal(deploymentProgress({ status: "queued", appVerification: "pending" }).current, "queue");
  assert.equal(deploymentProgress({ status: "running", appVerification: "pending" }).current, "build");
  const unknown = deploymentProgress({ status: "unknown", appVerification: "pending" });
  assert.equal(unknown.current, null); assert.match(unknown.note, /모름/);
  const unverified = deploymentProgress({ status: "succeeded", appVerification: "not_configured" });
  assert.equal(unverified.current, "app"); assert.match(unverified.note, /확인/);
  assert.equal(deploymentProgress({ status: "succeeded", appVerification: "앱 자료의 커밋 일치" }).current, "done");
  for (const status of ["failed", "aborted", "held"] as const) assert.equal(deploymentProgress({ status, appVerification: "pending" }).moving, false);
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
  assert.match(source, /loading &&/); assert.match(source, /push 미리 보기를 읽는 중/);
  assert.match(source, /busyLabel="merge 중…"/); assert.match(source, /busyLabel="push 중…"/);
  assert.match(source, /disabled=\{loading \|\| pushing/);
  assert.match(source, /return get<PushPreview>/);
});

test("ORB-358 결정 적용 뒤 merge, merge 뒤 push, push 뒤 배포를 사람이 고른다", () => {
  const repo = read("pages/repo.tsx"), merge = read("components/merge-gate.tsx");
  assert.match(repo, /다음: merge/); assert.match(repo, /isEffective/);
  assert.match(merge, /1 결정/); assert.match(merge, /2 merge/); assert.match(merge, /3 push/); assert.match(merge, /4 배포/);
  assert.match(merge, /다음: push/); assert.match(merge, /다음: 배포/);
  assert.match(repo, /focusSection\("merge-gate"\)/); assert.match(merge, /focusSection\("deploy-panel"\)/);
});

test("ORB-358 명령 팔레트의 프로젝트별 배포 항목은 실제 배포 칸으로 이어진다", () => {
  const source = read("components/command-palette.tsx");
  assert.match(source, /heading="배포"/); assert.match(source, /배포 deployment/);
  assert.match(source, /deploy=1/);
  assert.match(read("components/deploy.tsx"), /id="deploy-panel"/);
  assert.match(read("components/deploy.tsx"), /get\("deploy"\)===\"1\"/);
});
