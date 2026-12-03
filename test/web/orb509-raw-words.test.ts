import assert from "node:assert/strict";
import test from "node:test";
import * as runText from "../../ui/src/lib/run-text.ts";
import { home, src } from "./home-render.ts";
import { activityRender } from "../helpers/activity-render.ts";

const failedAt = "2026-12-03T01:00:00Z";
const healthy = { id: "src-1", projectId: "p", status: "ok", problem: null, pendingHost: null, lastProbeAt: "2026-12-03T01:01:00Z", lastReadAt: null };
const probe = { id: "run-probe", kind: "manual", status: "failed", refs: { observe: true, operation: "probe", sourceId: "src-1" }, outcome: "unreadable", error: "host-unconfirmed", summary: "" };

// 리뷰 d1~d3: 화면이 소스 칸(status · lastReadAt · lastProbeAt)으로 "풀렸다"를 추측하면 지문 확정 · 연결 바꾸기 뒤에 살아 있는 실패를 숨겨요.
// 서버가 연결 세대로 풀림을 판정하기 전까지 연결 확인 실패는 대기열 규칙(최근 24시간)대로 남겨요 - 범위를 줄였고 후속 이슈로 남겨요.
test("R5 범위: 연결 확인 실패는 소스 칸 추측으로 홈 대기열에서 빼지 않아요", () => {
  const item = { kind: "alert", title: "run manual", projectId: "p", href: "#/runs", at: failedAt };
  const queue = (source?: object) => home({
    dir: { attention: { items: [{ ...item, run: probe }], summary: { running: 0 } } },
    responses: { "/api/observe/sources": { sources: source ? [source] : [] } },
  }).filter(node => node.props["data-queue-kind"] === "alert");
  assert.equal(queue(healthy).length, 1);
  assert.equal(queue({ ...healthy, lastProbeAt: null, lastReadAt: healthy.lastProbeAt }).length, 1);
  assert.equal(queue().length, 1);
  assert.doesNotMatch(src("pages/home.tsx"), /recoveredConnection|\/api\/observe\/sources/);
});

test("R5 older connection failures use the SSH copy in the shared execution row", () => {
  const line = runText.runLine({ ...probe, refs: { observe: true } });
  assert.equal(line.reason, "처음 붙는 서버예요.");
  assert.equal(line.reasonCode, "host-unconfirmed");
  assert.doesNotMatch(`${line.text} ${line.reason}`, /host-unconfirmed/);
  assert.equal(runText.runLine({ ...probe, error: "unknown-cause" }).reasonCode, "unknown-cause");
});

const mem = (kind: string, title: string, body: string) => ({ id: "memo-1", projectId: "p", kind, title, body, ref: "run-1", workItemId: null, at: failedAt });
const render = activityRender(Date.parse(failedAt), {
  source: src("pages/memory.tsx") + '\nexport { ResultRow };\nexport { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
  wrapper: "TooltipProvider",
  mocks: { "@/hooks/use-directory": { useDir: () => ({}) }, "@/lib/store": { useStore: () => null }, "@/hooks/use-api": { useNow: () => Date.parse(failedAt) } },
});

test("R5 memory failure headings use the reason in plain language", () => {
  const html = render("ResultRow", { m: mem("failure", "직접 실패 원인: host-unconfirmed", "오류: host-unconfirmed"), review: null });
  assert.match(html, /직접 실패 원인: 처음 붙는 서버예요/);
  assert.doesNotMatch(html, /host-unconfirmed/);
});

test("R6 the automatic memory heading uses human-readable results and leaves hashes to the detail", () => {
  const body = `종류: 직접 · 상태: 성공 · 결과: deploy-succeeded\nJENKINS_SUCCESS_APP_PENDING\n커밋: ${"a".repeat(40)}\ntree: ${"b".repeat(40)}`;
  const html = render("ResultRow", { m: mem("run", "직접 성공", body), review: null });
  assert.match(html, /Jenkins 빌드가 성공했어요/);
  assert.match(html, /앱이 잘 떴는지는 따로 확인해 주세요/);
  assert.doesNotMatch(html, /JENKINS_SUCCESS_APP_PENDING|커밋:|tree:|a{12}|b{12}/);
  const manual = render("ResultRow", { m: mem("note", "기록에 적은 tree: test", body), review: null });
  assert.match(manual, /기록에 적은 tree: test/);
  const detail = runText.runMemoryBodyView(body, "run");
  assert.equal(detail.code, "JENKINS_SUCCESS_APP_PENDING");
  assert.deepEqual(detail.hashes, [{ label: "커밋", value: "a".repeat(40) }, { label: "변경 내용(tree)", value: "b".repeat(40) }]);
  assert.doesNotMatch(detail.text, /JENKINS_SUCCESS_APP_PENDING|커밋:|tree:/);
  const log = `이슈 내용:\nhost-unconfirmed\ntree: ${"b".repeat(40)}`;
  const failure = runText.runMemoryBodyView(`결과: 못 읽음\n오류: host-unconfirmed\n${log}`, "failure");
  assert.deepEqual(failure.hashes, []);
  assert.equal(failure.text, `결과: 못 읽음\n오류: 처음 붙는 서버예요.\n${log}`);
});
