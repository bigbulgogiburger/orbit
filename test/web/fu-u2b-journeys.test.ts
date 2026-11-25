import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { workTitleView } from "../../ui/src/lib/work-title.ts";
import { type MergeGate } from "../../ui/src/lib/merge-gate.ts";
import { renderPanel } from "../helpers/merge-gate-render.ts";
import { type Node } from "./home-render.ts";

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

test("ORB-401 갱신 중엔 마지막 판정을 보이고 첫 읽기·실패·merge 직후엔 요청을 막는다", async () => {
  const head = "a".repeat(40), base = "b".repeat(40), targetRef = "refs/heads/main";
  const pass: MergeGate = {
    verdict: "PASS", reasons: [], blockers: [], explain: [], notes: [], gateHash: "loaded-gate",
    projectId: "p", targetRef, targetOid: base, head, base, headTree: head, resultTree: head, changeId: "change",
    policy: null, requiredScopes: [], checkedOut: null, branches: [targetRef], recentMerges: [],
    evidence: {
      decision: { cardId: "card", answer: "approve", effective: true },
      check: { state: "PASS", label: "통과", receiptId: "check" },
      ai: { state: "NO_FINDINGS", label: "지적 없음", reviewId: "review", reason: null }, openFindings: [], humanReviews: [],
    },
  };
  const writes: unknown[] = [];
  const post = async (_path: string, body: unknown) => {
    writes.push(body);
    return { targetRef, head, base, oldOid: base, newOid: "c".repeat(40), gateHash: pass.gateHash };
  };
  const flatten = (value: unknown): Node[] => Array.isArray(value) ? value.flatMap(flatten)
    : value && typeof value === "object" && "children" in value ? [value as Node, ...flatten((value as Node).children)] : [];
  const view = (gate: MergeGate | undefined, opts: Parameters<typeof renderPanel>[4] = {}) =>
    flatten(renderPanel(gate, [], post, true, opts).tree);
  const badge = (nodes: Node[]) => nodes.find(n => n.type === "StateBadge")?.props.k;
  const merge = (nodes: Node[]) => nodes.find(n => n.type === "ActionButton" && n.props.confirmLabel === "merge");
  const refreshing = view(pass);
  assert.equal(badge(refreshing), "PASS");
  assert.ok(refreshing.some(n => n.props["data-testid"] === "gate-refreshing" && n.children.includes("다시 확인 중…")));
  const enabled = merge(refreshing)!;
  assert.equal(enabled.props.disabled, false);
  const held = view({ ...pass, verdict: "HOLD", reasons: ["NO_EVIDENCE"] });
  assert.equal(badge(held), "HOLD");
  assert.equal(merge(held)?.props.disabled, true);
  for (const unreadable of [view(undefined), view(pass, { error: new Error("read failed") })]) {
    assert.equal(badge(unreadable), "HOLD");
    assert.equal(merge(unreadable), undefined);
  }
  const frozen = enabled.props.freeze();
  await enabled.props.onAct(frozen);
  const settled = view(pass, { settling: true });
  assert.equal(badge(settled), "succeeded");
  const blocked = merge(settled)!;
  assert.equal(blocked.props.disabled, true);
  await assert.rejects(blocked.props.onAct(frozen));
  assert.deepEqual(writes, [{ head, base, target: targetRef, seenGateHash: pass.gateHash }]);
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
