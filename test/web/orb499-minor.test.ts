import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cardBodyView } from "../../ui/src/lib/card-text.ts";
import { ORDER_STEP } from "../../ui/src/lib/deploy-text.ts";
import { PROGRESS_STATUS, repoProgress } from "../../ui/src/lib/work-progress.ts";
import { activityRender } from "../helpers/activity-render.ts";

const source = (path: string) => readFileSync(new URL("../../ui/src/" + path, import.meta.url), "utf8");

test("ORB-499 R1 배포 대상 줄에 바로 앞 대상 이름을 표시해요", () => {
  const deploy = source("components/deploy.tsx");
  assert.match(deploy, /\{chainNames&&<p data-testid="target-before">먼저: \{chainNames\.at\(-2\)\}<\/p>\}/);
  assert.match(deploy, /\{chainNames&&<p data-testid="target-order">배포 순서/);
});

test("ORB-499 R2 진행 표의 기다림 이름과 확인 못 함 색을 맞춰요", () => {
  const render = activityRender(0, { source: `${source("pages/work.tsx")}\nexport { ProgressTable };` });
  const repos = [{ rootCommit: "a", name: "결제" }, { rootCommit: "b", name: "주문" }];
  const first = { id: "first", title: "결제 이슈", status: "todo", repoRoot: "a", dependsOn: [] };
  const second = { ...first, id: "second", title: "주문 이슈", status: "cancelled" };
  const done = { ...first, id: "done", status: "done" };
  const draw = (dependsOn: string[]) => render("ProgressTable", {
    table: repoProgress([first, second, done, { ...first, id: "next", title: "후속 이슈", repoRoot: "b", dependsOn }], repos),
    onReload() {},
  });
  assert.match(draw([done.id, first.id]), /<a href="#\/work\/first"[^>]*>먼저: 결제 이슈<\/a>/);
  assert.match(draw([done.id, first.id, second.id]), /<a href="#\/work\/first"[^>]*>먼저: 결제 이슈 외 1개<\/a>/);
  assert.equal(PROGRESS_STATUS.unknown.tone, ORDER_STEP.unknown.tone);
  assert.equal(PROGRESS_STATUS.unknown.label, ORDER_STEP.unknown.word);
});

test("ORB-499 R3 하위 이슈의 권한 이유 하나를 두 버튼이 가리켜요", () => {
  const work = source("pages/work.tsx");
  assert.match(work, /disabled=\{why !== null \|\| empty\} disabledReason=\{why === null && empty \? "제목을 적어 주세요" : null\}/);
  // ORB-537-10: viewer 이유는 이슈 상세 위 한 줄(WORK_VIEWER_WHY_ID)을, 그 밖의 이유는 지금처럼 ecm-why 한 줄을 두 버튼이 가리킨다
  assert.match(work, /aria-describedby=\{why === null \? undefined : why === WHY_VIEWER \? WORK_VIEWER_WHY_ID : "ecm-why"\}[\s\S]*?하위 이슈 더하기/);
  assert.match(work, /aria-describedby=\{why \? \(viewer \? WORK_VIEWER_WHY_ID : "ecm-why"\) : undefined\}[\s\S]*?3단계로 나누기/);
  assert.equal(work.match(/<Why id="ecm-why"/g)?.length, 1);

  const why = "보기만 할 수 있는 계정이에요.";
  const render = activityRender(0, {
    source: `${work}\nexport { SubIssues };`,
    mocks: {
      "@/hooks/use-directory": { useDir: () => ({ projectOf: () => ({ repos: [] }) }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => why }) },
      "@/hooks/use-api": { useApi: () => ({ data: { items: [] }, reload() {} }) },
      "@/lib/store": { useStore: () => null },
    },
  });
  const html = render("SubIssues", { w: { id: "parent", projectId: "p" } });
  const visible = html.replace(/<[^>]*>/g, "");
  assert.equal(visible.split(why).length - 1, 1, "화면에 그린 권한 이유는 한 문장이어야 해요");
});

test("ORB-499 R4 진행 표 링크와 서비스 링크와 배포 설정에 24px 조작 영역을 줘요", () => {
  const work = source("pages/work.tsx");
  assert.match(work, /const PROGRESS_LINK = "[^"]*\bmin-h-6\b[^"]*\bmin-w-6\b/);
  assert.match(work, /<a href=\{href\} className=\{PROGRESS_LINK\}>\{row\.number\} \{collapseWorkTitle\(row\.title\)\}/);
  assert.match(work, /row\.waitingOn\.id\)[^\n]*className=\{PROGRESS_LINK\}/);
  assert.match(source("pages/projects.tsx"), /<a href=\{deploySettingsHref\(projectId, r\.deployTargetId\)\} className="[^"]*\bmin-h-6\b[^"]*\bmin-w-6\b/);
  assert.match(source("components/deploy.tsx"), /<summary className="[^"]*\bmin-h-6\b[^"]*\bmin-w-6\b[^"]*">설정<\/summary>/);
});

test("ORB-499 R5 merge 게이트에서 결정 카드로 가는 버튼에 본문색을 써요", () => {
  const repo = source("pages/repo.tsx");
  assert.match(repo, /const jump = [\s\S]*?<button[^>]+className="[^"]*\btext-foreground\b[^"]*\bunderline\b/);
  assert.match(repo, /card: jump\("decision-card", FIX_LABEL\.card\)/);
});

test("ORB-499 R6 배포 카드의 선택 순서 줄도 표로 읽고 자유 입력을 보존해요", () => {
  const pin = "고정 커밋: 123\n고정 tree: 456";
  const reason = "이유\n먼저 배포할 대상: 자유 입력";
  const evidence = "자료\n고정 tree: 자유 입력";
  const rest = "\n\n보낼 파라미터 전문(비밀 없음):\n\n이유(자료): " + reason + "\n증거와 미확인 항목(미검증 자료): " + evidence + "\n\n기타";
  const oldHeader = "프로젝트: P\n대상: 운영\n연결 방식: HTTPS\n";
  const ordered = "프로젝트: P\n대상: 운영\n먼저 배포할 대상: QA (같은 커밋이 그 대상에 성공해야 해요)\n연결 방식: HTTPS\n";
  const body = ordered + pin + rest;
  const view = cardBodyView(body, { reason, evidence });
  assert.deepEqual(view.rows, [
    ["프로젝트", "P"], ["대상", "운영"], ["먼저 배포할 대상", "QA (같은 커밋이 그 대상에 성공해야 해요)"],
    ["연결 방식", "HTTPS"], ["고정 커밋", "123"], ["고정한 변경 내용", "456"],
  ]);
  assert.equal(view.literal, true);
  assert.ok(view.rest.includes("배포 이유: " + reason));
  assert.ok(view.rest.includes("추가 자료(확인하지 않았어요): " + evidence));
  assert.equal(cardBodyView(oldHeader + pin + rest, { reason, evidence }).rows.length, 5);
  const unrecognized = body.replace("연결 방식: HTTPS", "새 필드: HTTPS");
  assert.deepEqual(cardBodyView(unrecognized, { reason, evidence }), { rows: [], rest: unrecognized });
});

test("ORB-499 R7 프로젝트 배포 기록에 목록에서 찾은 대상 이름만 보여요", () => {
  const row = { id: "d1", projectId: "p", targetId: "qa", status: "failed", reason: "JENKINS_FAILURE" };
  const render = activityRender(0, {
    components: ["deploy", "ui/tooltip"],
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-directory": { useDir: () => ({}) },
      "@/hooks/use-api": { useApi: (path: string | null) => ({ data: path === "/api/deploy/deployments?projectId=p" ? { deployments: [row] } : undefined, reload() {} }) },
      "@/lib/store": { useStore: () => null },
    },
  });
  const draw = (targets: { id: string; name: string }[]) => render("DeployPanel", {
    projectId: "p",
    targetRead: { data: { targets, canApprove: false, canConfigure: false }, reload() {} },
  });
  const beforeTargetsUpdate = draw([{ id: "other", name: "개발" }]);
  assert.match(beforeTargetsUpdate, /title="배포 기록 d1"/);
  assert.doesNotMatch(beforeTargetsUpdate, /지운 대상|배포 대상/);
  assert.match(draw([{ id: "qa", name: "품질 검증" }]), />배포 대상 품질 검증<\/p>/);
  assert.match(draw([{ id: "qa", name: "통합 검증" }]), />배포 대상 통합 검증<\/p>/);
});

test("ORB-499 R8 저장소가 하나면 고르지 않은 하위 이슈 줄에도 그 이름을 써요", () => {
  const work = source("pages/work.tsx");
  assert.match(work, /meta=\{repoNameOf\(repos, c\.repoRoot\) \?\? \(c\.repoRoot \? "붙어 있지 않은 저장소" : repos\.length === 1 \? repos\[0\]!\.name : "저장소 고르지 않음"\)\}/);
});

test("ORB-499 R9 공수 메모에 줄바꿈과 읽을 공간을 줘요", () => {
  const sism = source("pages/sism.tsx");
  assert.match(sism, /e\.note && <span className="min-w-0 grow basis-48 [^"]*\[overflow-wrap:anywhere\]" title=\{e\.note\}>\{e\.note\}/);
});
