// ORB-289 — 낡은·만료된 승인 카드가 답할 수 있게 보이던 것(E-22) · 만료 이유 영어 원값(G-27 deadline · G-34 TARGET_UNAVAILABLE) ·
// 끝난 카드의 '기한: N분 뒤'(G-34·S54) · '결과는 위에' 인데 아래(S54) · 거절 적용도 초록 '✓ 적용됨'(S15) · '승인 요청' 이름(E-24).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { type Approval, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { workerOf } from "../../src/core/hooks.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { DELEGATE_START } from "../../src/delegate/index.ts";
import { getWork, updateWork } from "../../src/org/work.ts";
import { endedCardView } from "../../ui/src/lib/card-text.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import { cleanup, stubAdmissions, world } from "../delegate/helpers.ts";

stubAdmissions();
after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ENGLISH = /\b(?:deadline|view-changed|TARGET_UNAVAILABLE|CARD_EXPIRED|SETTINGS_CHANGED|VIEW_CHANGED)\b/;

test("ORB-289 E-22 — a start card whose work item changed is stale the moment it is read: no '결정 대기', no answer accepted, reason in Korean", async () => {
  const w = world();
  await workerOf("delegate")!(w.app, { agentId: w.agent.id, workItemId: w.work.id, reason: "시험 집기" });
  const card = listApprovals(w.app, { kind: DELEGATE_START }).find((a) => a.subjectKey === w.work.id && a.status === "open") as Approval;
  assert.ok(card, "착수 카드가 없다");
  // 일감을 「백로그로」→「할 일로」 — 판(version)만 오르고 상태는 다시 할 일.
  const v = getWork(w.app, w.work.id).version;
  updateWork(w.app, w.work.id, v, { status: "backlog" }, "test");
  updateWork(w.app, w.work.id, v + 1, { status: "todo" }, "test");
  const seen = getApproval(w.app, card.id); // 화면이 카드를 여는 GET 과 같은 함수
  assert.equal(seen.status, "expired", "열었는데 아직 결정 대기다");
  assert.match(String(seen.expiredReason), /일감이 바뀌었어요/);
  assert.throws(
    () => receiveApproval(w.app, { id: card.id, answer: "hold", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true }),
    (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT",
    "낡은 카드에 보류 답이 접수됐다",
  );
  // 화면 글: 서버 이유 그대로(한국어) + 일감으로 가는 길.
  const view = endedCardView(seen);
  assert.equal(view?.text, "카드를 낸 뒤 일감이 바뀌었어요");
  assert.deepEqual(view?.next, { text: "일감 보기", href: `#/work/${encodeURIComponent(w.work.id)}` });
});

test("ORB-289 G-27·G-34 — expired/superseded reasons read as Korean sentences with a way forward; raw values only as the small code", () => {
  const deploy = { kind: "deploy", status: "expired", projectId: "p/1", payload: {} };
  const deadline = endedCardView({ ...deploy, expiredReason: "deadline" });
  assert.equal(deadline?.text, "기한(20분)이 지나 만료됐어요 — 배포 카드를 새로 받아 주세요.");
  assert.deepEqual(deadline?.next, { text: "배포 카드 새로 받기", href: "#/projects/p%2F1" });
  assert.equal(deadline?.code, "deadline");
  const off = endedCardView({ ...deploy, expiredReason: "TARGET_UNAVAILABLE" });
  assert.match(off?.text ?? "", /배포 대상이 꺼져 있거나/);
  assert.match(off?.text ?? "", /배포 카드를 새로 받아 주세요\.$/);
  assert.equal(off?.code, "TARGET_UNAVAILABLE");
  assert.equal(endedCardView({ ...deploy, expiredReason: "CARD_EXPIRED" })?.text, "기한(20분)이 지나 만료됐어요 — 배포 카드를 새로 받아 주세요.");
  assert.match(endedCardView({ ...deploy, expiredReason: "ZZZ_NEW_CODE" })?.text ?? "", /^조건이 바뀌어 만료됐어요/);
  // 대체된 카드: 새 판이 있으면 그리로.
  const sup = endedCardView({ kind: "budget-raise", status: "superseded", expiredReason: "view-changed", projectId: null }, { id: "apr-2" });
  assert.equal(sup?.title, "대체됨");
  assert.deepEqual(sup?.next, { text: "새 판 보기", href: "#/approvals/apr-2" });
  assert.equal(endedCardView({ kind: "budget-raise", status: "superseded", expiredReason: "view-changed", projectId: null })?.next, null);
  assert.equal(endedCardView({ kind: "unattended-local", status: "expired", expiredReason: "deadline", projectId: null })?.text, "답할 기한이 지나 만료됐어요 — 다시 정하려면 새 카드를 받아 주세요.");
  for (const status of ["open", "answered", "applied"]) assert.equal(endedCardView({ ...deploy, status, expiredReason: null }), null, status);
  for (const r of ["deadline", "view-changed", "TARGET_UNAVAILABLE", "CARD_EXPIRED", "SETTINGS_CHANGED", "VIEW_CHANGED"])
    for (const kind of ["deploy", "delegate-start", "observe-action", "skill-activate"])
      for (const status of ["expired", "superseded"]) assert.doesNotMatch(endedCardView({ kind, status, expiredReason: r, projectId: "p", payload: { workItemId: "w" } })?.text ?? "", ENGLISH, `${kind} ${status} ${r}`);
});

test("ORB-289 approvals page — 기한 only while waiting, result/status above the body, ended notice with next link and code hint, applied chip by answer", () => {
  const src = ui("pages/approvals.tsx");
  assert.match(src, /\{\(a\.status === "open" \|\| a\.status === "answered"\) && a\.expiresAt && \(/, "끝난 카드에도 기한이 보인다");
  assert.equal((src.match(/기한: <When/g) ?? []).length, 1);
  const status = src.indexOf("{endedView !== null && (");
  const body = src.indexOf("<Markdown text={localizeTimes(a.body)}");
  const applied = src.indexOf('{a.status === "applied" && (\n              <p className="flex');
  const observe = src.indexOf('{a.kind === "observe-action" && <ObserveRun');
  assert.ok(status > 0 && applied > 0 && observe > 0 && body > 0);
  assert.ok(status < body && applied < body && observe < body, "'적용한 결과는 위에 있어요' 인데 결과가 본문 아래다");
  assert.match(src, /<a href=\{endedView\.next\.href\} className="font-medium underline">/);
  assert.match(src, /x\.cardId === a\.cardId && x\.version > a\.version/);
  // 적용 표지: 답과 함께 — 거절 적용은 승인 적용과 다른 모양(스킬 카드와 같은 cardBadge).
  assert.match(src, /const b = cardBadge\(a\);/);
  assert.equal((src.match(/<CardState a=\{a\} \/>/g) ?? []).length, 3, "목록·머리·적용 줄");
  const approve = cardBadge({ status: "applied", answer: "approve" });
  const reject = cardBadge({ status: "applied", answer: "reject" });
  assert.equal(approve?.text, "적용됨 · 승인");
  assert.equal(reject?.text, "적용됨 · 거절");
  assert.notEqual(approve?.tone, reject?.tone);
  assert.notEqual(approve?.sym, reject?.sym);
  // 같은 착수 카드를 대화 칸도 '착수 카드'로.
  assert.match(ui("components/work-chat.tsx"), /착수 카드가 결정을 기다려요 —/);
  assert.doesNotMatch(ui("components/work-chat.tsx"), /승인 요청이 기다려요/);
});
