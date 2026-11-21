import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { workTitleView } from "../../ui/src/lib/work-title.ts";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-372 merge·push 진행을 위 상태 줄에 전달하고 AI 리뷰 갱신에 옛 결과를 숨긴다", () => {
  const s = read("pages/repo.tsx");
  assert.ok(s.includes("const mergeRequest = useStore(mergeRequests).get(base)") && s.includes("onPushBusy={setPushing}"));
  assert.ok(s.includes("gate.data?.targetRef === mergeRequest.target && gate.data.gateHash === mergeRequest.gateHash"));
  assert.ok(s.includes("AI 리뷰 근거를 다시 읽고 있어요"));
  assert.ok(s.includes('isEffective(latest) && latest?.answer === "approve"'));
});

test("ORB-375 위임 단계는 서버 run의 refs.stage만 읽는다", () => {
  const s = read("pages/work.tsx");
  const stages = read("lib/run-text.ts");
  assert.ok(s.includes("delegateStage(activeRun)") && stages.includes("r.refs.stage") && s.includes("r.id === w.checkoutRunId"));
  assert.ok(stages.includes("현재 단계를 확인하지 못했어요"));
  assert.match(read("pages/org.tsx"), /running\?\.kind === "delegate" \? delegateStage\(running\)/);
});

test("ORB-379 위임 기록으로 가는 행동은 접힘을 열고 같은 자리로 이동한다", () => {
  const s = read("pages/work.tsx");
  assert.ok(s.includes('<details id="work-delegate-runs"') && read("lib/focus-section.ts").includes("el.open = true"));
  assert.ok(s.includes("onClick={openDelegateRuns}"));
});

test("ORB-373 열린 이슈가 하나면 해당 상세, 여럿이면 그 프로젝트의 소스 범위라고 표시한다", () => {
  const s = read("pages/observe.tsx");
  assert.ok(s.includes("s.issues?.open === 1 && latest"));
  assert.ok(s.includes("workListHref({ projectId: s.projectId, monitoring: true, sourceId: s.id })"));
  assert.ok(s.includes('issueHref === issuesHref ? "이 소스의 이슈 보기" : "이슈 보기"'));
});

test("ORB-386 최근 실행은 5건과 프로젝트 범위 전체 링크를 제공한다", () => {
  const s = read("pages/projects.tsx");
  assert.ok(s.includes("runs={d.runs.slice(0, 5)}") && s.includes("모두 보기"));
});

test("ORB-401 게이트 갱신 중엔 보류이고 방금 merge한 응답으로는 요청을 다시 보내지 않는다", () => {
  const s = read("components/merge-gate.tsx");
  assert.ok(s.includes('gate.refreshing ? "HOLD"') && s.includes("canSubmitMerge(g, approved, gate.refreshing, settling)"));
  assert.ok(s.includes("gate.refreshing ? null :"));
});

test("ORB-382 변경된 diff 줄은 탭과 줄 끝 CR까지 보여 준다", () => {
  const s = read("components/repo-changes.tsx");
  assert.ok(s.includes("line.startsWith(\"+\") || line.startsWith(\"-\")"));
  assert.ok(s.includes("visibleDiffText(line, false)"));
});

test("ORB-389 인증 방식은 좁은 화면에서 읽을 수 있는 이름으로 표시한다", () => {
  const s = read("pages/observe.tsx");
  assert.ok(s.includes('value="key-content">저장된 키<') && s.includes('value="password">저장된 비밀번호<'));
});

test("ORB-389 모니터링 제목의 자리 표시를 읽기 쉽게 띄우고 원래 값은 그대로 둔다", () => {
  assert.equal(workTitleView("모니터링: ERROR orderId=… status=500"), "모니터링: ERROR orderId: … status=500");
  assert.equal(workTitleView("메모 orderId=…"), "메모 orderId=…");
});
