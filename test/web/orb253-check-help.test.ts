// ORB-253 - 검사가 막히거나 실패했을 때 다음 길: 실패한 테스트 이름·로그, 정책 없음 안내, 검사 전 '검토함' 꺼짐, 이유별 풀 길.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { CHECK_FAILED_TEXT } from "../../src/merge/gate.ts";
import { MAX_FAILURES, MAX_LOG_BYTES, failedTestsOf, readCheckLog, tailOf } from "../../src/runner/check-log.ts";
import { commonDir } from "../../src/runner/git.ts";
import { loadReceipts, saveLog, storeFor } from "../../src/runner/store.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { checkLogOf } from "../../src/web/gitcards.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** node:test 가 내는 모양의 TAP - 하위 테스트(들여쓰기)·TODO·SKIP·같은 이름 되풀이를 섞었다. */
const TAP = [
  "TAP version 13",
  "# Subtest: 결제",
  "    ok 1 - 금액 추가",
  "    not ok 2 - 환불은 음수가 아니다",
  "      ---",
  "      error: 'expected 0'",
  "      ...",
  "    not ok 3 - 아직 안 만든 기능 # TODO 다음 판",
  "    1..3",
  "not ok 1 - 결제",
  "ok 2 - 로그인",
  "not ok 3 - 건너뛴 시험 # SKIP 윈도우 전용",
  "not ok 4 - 환불은 음수가 아니다",
  "not ok 5",
  "1..5",
  "# pass 2",
  "# fail 3",
].join("\n");

test("ORB-253 실패한 테스트 이름: TAP 의 not ok 줄(하위 포함)에서 나온 순서대로, TODO·SKIP 는 빼고 같은 이름은 한 번", () => {
  assert.deepEqual(failedTestsOf(TAP), { names: ["환불은 음수가 아니다", "결제", "(이름 없는 테스트)"], total: 3 });
  // 상한을 넘으면 앞에서 MAX_FAILURES 개만, 전체 수는 따로
  const many = Array.from({ length: MAX_FAILURES + 3 }, (_, i) => `not ok ${i + 1} - 시험 ${i + 1}`).join("\n");
  const r = failedTestsOf(many);
  assert.equal(r.names.length, MAX_FAILURES);
  assert.equal(r.total, MAX_FAILURES + 3);
  assert.equal(checkHelp.failuresHead(r.names.length, r.total), `실패한 테스트 ${MAX_FAILURES + 3}개 중 ${MAX_FAILURES}개`);
  assert.equal(checkHelp.failuresHead(0, 0), "실패한 테스트 이름을 찾지 못했어요 - 아래 로그를 확인해 주세요");
  assert.deepEqual(failedTestsOf("ok 1 - 통과\n1..1"), { names: [], total: 0 });
  // 하이픈·번호가 없는 TAP 실패 줄도(Codex r2) - 'not okay' 같은 다른 글은 아니다
  assert.deepEqual(failedTestsOf("not ok 1 refund\nnot ok - 번호 없음\nnot ok\nnot okay 2 - 아님\nnot ok 3 todo # todo 나중"), { names: ["refund", "번호 없음", "(이름 없는 테스트)"], total: 3 });
});

test("ORB-253 실패한 검사 기록의 로그·실패 이름을 읽는다 - 이 저장소의 검사 기록만, 모르는 id·다른 저장소는 없다고", async () => {
  const s = await cardScenario({ check: "fail" });
  const store = storeFor(commonDir(s.dir));
  const receipt = loadReceipts(store).receipts.at(-1)!;
  assert.equal(String(receipt.result), "failed", "시험 전제: 실패한 검사 기록");
  saveLog(store, receipt.id, TAP); // 고정 TAP 자료로 바꿔 둔다(검사가 쓴 로그와 같은 자리)
  const app = memApp({ home: s.home });
  addPerson(app, { name: "주인" }, "t");
  addRepo(app, { repoDir: s.dir, actor: "t" });
  const log = await checkLogOf(app, s.dir, receipt.id);
  assert.deepEqual(log.failures, ["환불은 음수가 아니다", "결제", "(이름 없는 테스트)"]);
  assert.equal(log.result, "failed");
  assert.match(log.log, /not ok 2 - 환불은 음수가 아니다/);
  assert.equal(log.truncated, false);
  await assert.rejects(checkLogOf(app, s.dir, "rcpt-없음"), (e: Error) => /이 저장소의 검사 기록이 아니에요/.test(e.message));
  assert.equal(await readCheckLog(store, "0".repeat(40), receipt.id), null, "다른 저장소의 검사 기록을 읽었다");
  assert.equal(await readCheckLog(store, receipt.subject.repo.rootCommit, "../config"), null, "경로 글자를 id 로 받았다");
  // 큰 로그(Codex r1): 앞쪽 실패 이름도 찾고, 돌려주는 로그는 끝 64KB 바이트 안 · 잘렸다고 알린다
  saveLog(store, receipt.id, `not ok 1 - 맨 앞의 실패\n${"ok 9 - 통과한 줄 채우기\n".repeat(80_000)}not ok 2 - 맨 끝의 실패\n`);
  const big = (await readCheckLog(store, receipt.subject.repo.rootCommit, receipt.id))!;
  assert.deepEqual(big.failures, ["맨 앞의 실패", "맨 끝의 실패"]);
  assert.equal(big.truncated, true);
  assert.ok(Buffer.byteLength(big.log) <= MAX_LOG_BYTES, `로그가 ${Buffer.byteLength(big.log)} 바이트 - 상한을 넘었다`);
  assert.match(big.log, /not ok 2 - 맨 끝의 실패\n$/);
  // 서버 길: 카드와 같은 저장소 길 아래
  assert.match(readFileSync(new URL("../../src/web/api/core.ts", import.meta.url), "utf8"), /route\("GET", "\/api\/projects\/:id\/repos\/:root\/checks\/:receipt"/);
});

test("ORB-253 로그 꼬리는 바이트로 자르고 UTF-8 글자 경계에서 시작한다(Codex r1) - 작은 로그는 그대로", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orb253-tail-"));
  const file = join(dir, "log.txt");
  writeFileSync(file, "가".repeat(65_536)); // 196,608 바이트
  const t = await tailOf(file);
  assert.equal(t.truncated, true);
  assert.ok(Buffer.byteLength(t.text) <= MAX_LOG_BYTES, `${Buffer.byteLength(t.text)} 바이트`);
  assert.ok(/^가+$/.test(t.text), "글자 중간에서 잘려 깨진 글자가 생겼다");
  writeFileSync(file, "짧은 로그\n");
  assert.deepEqual(await tailOf(file), { text: "짧은 로그\n", truncated: false });
});

test("ORB-253 게이트 이유: 최신 검사가 실패면 NO_EVIDENCE 를 '검사를 실행하세요' 가 아니라 '고친 뒤 다시 검사' 로 - 판정·코드는 그대로", () => {
  assert.match(CHECK_FAILED_TEXT, /검사가 실패했어요 - 실패한 테스트를 고친 뒤 다시 검사해 주세요/);
  const gate = readFileSync(new URL("../../src/merge/gate.ts", import.meta.url), "utf8");
  assert.match(gate, /r === "NO_EVIDENCE" && checkFailed \? CHECK_FAILED_TEXT : reasonText\(r, facts\)/);
  assert.equal((gate.match(/explainOf\([^)]*chk\.state === "FAILED"\)/g) ?? []).length, 2, "두 곳(처음·근거 바뀜) 모두 실패 문구를 써야 한다");
});

test("ORB-253 정책 없음: 원문 코드 대신 어디에 무엇을 두는지 + 예시 - 알림·저장소 화면·홈 소식", () => {
  assert.equal(checkHelp.isNoPolicy("NO_POLICY"), true);
  assert.equal(checkHelp.isNoPolicy(undefined, "NO_POLICY: 정책이 없다: base 커밋에 .orbit/policy.json 가 없고"), true);
  assert.equal(checkHelp.isNoPolicy("BAD_POLICY", "BAD_POLICY: 틀림"), false);
  const t = checkHelp.checkFailText("NO_POLICY: 정책이 없다: base 커밋에 .orbit/policy.json 가 없고 고정한 정책도 없다");
  assert.doesNotMatch(t, /NO_POLICY/);
  assert.match(t, /검사 규칙\(\.orbit\/policy\.json\)이 없어요/);
  assert.equal(checkHelp.checkFailText("SETUP_FAILED: x"), "검사 못 함: SETUP_FAILED: x", "다른 이유는 그대로");
  // 예시는 실제 정책 모양(파서가 받는 것)
  const ex = JSON.parse(checkHelp.POLICY_EXAMPLE) as { schemaVersion: number; commands: { report: string }[] };
  assert.equal(ex.schemaVersion, 0);
  assert.equal(ex.commands[0]?.report, "tap");
  assert.ok(checkHelp.NO_POLICY_STEPS.some((s) => s.includes(".orbit/policy.json")) && checkHelp.NO_POLICY_STEPS.some((s) => /커밋/.test(s)) && checkHelp.NO_POLICY_STEPS.some((s) => /검사 실행/.test(s)));
  // 화면 연결: 검사 실행 알림 · 정책 없음이면 안내 · 카드를 못 읽은 이유가 정책 없음이면 안내
  const repo = ui("pages/repo.tsx");
  assert.match(repo, /\{ text: checkFailText\(r\.message\), tone: "warn" \}/);
  assert.match(repo, /setNoPolicy\(r\.outcome !== "receipt" && isNoPolicy\(r\.code, r\.message\)\);/);
  assert.match(repo, /isNoPolicy\(c\.code, c\.reason\) \? <NoPolicyHelp \/> : <p/);
  assert.match(repo, /\{noPolicy && <NoPolicyHelp \/>\}/);
  assert.match(repo, /isNoPolicy\(c\.code, c\.reason\) \? <NoPolicyHelp \/> : <p[^>]*>\{c\.reason \?\?/, "정책 없음인데 원문 글을 같이 보인다");
});

/** check-help.tsx 를 그린다 - useApi 는 시험이 준 자료. */
function renderHelp(name: "NoPolicyHelp" | "CheckFailures", props: Record<string, unknown>, data?: unknown) {
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => String(k) });
  runInNewContext(transformSync(ui("components/check-help.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, p: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require(n: string) {
      if (n === "react") return { useState: (v: unknown) => [v, () => {}] };
      if (n === "@/lib/check-help") return checkHelp;
      if (n === "@/lib/api") return { enc: encodeURIComponent };
      if (n === "@/hooks/use-api") return { useApi: () => ({ data, error: null, reload() {} }) };
      return names;
    },
  });
  return module.exports[name](props);
}
type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : []);
const text = (v: unknown): string => (Array.isArray(v) ? v.map(text).join("") : v && typeof v === "object" && "children" in v ? text((v as Node).children) : typeof v === "string" || typeof v === "number" ? String(v) : "");

test("ORB-253 화면: 실패한 검사 칸에 실패 테스트 이름(TAP 고정 자료)과 로그 보기가 보인다", () => {
  const f = failedTestsOf(TAP);
  const tree = renderHelp("CheckFailures", { base: "/api/projects/p/repos/r", receiptId: "rcpt-1" }, { receiptId: "rcpt-1", result: "FAILED", failures: f.names, failureTotal: f.total, log: TAP, truncated: false });
  const all = text(tree);
  assert.match(all, /실패한 테스트 3개/);
  for (const n of ["환불은 음수가 아니다", "결제", "(이름 없는 테스트)"]) assert.ok(all.includes(n), `실패 이름 ${n} 이 안 보인다`);
  assert.ok(nodes(tree).some((n) => n.type === "details" && /로그 보기/.test(text(n))), "로그로 가는 길이 없다");
  // 게이트 칸 연결: 최신 검사가 실패이고 영수증이 있을 때만
  assert.match(ui("components/merge-gate.tsx"), /\{ev && ev\.check\.state === "FAILED" && ev\.check\.receiptId !== null && <CheckFailures base=\{base\} receiptId=\{ev\.check\.receiptId\} \/>\}/);
});

test("ORB-253 화면: 정책 없음 안내 - 할 일 순서·예시·복사 버튼", () => {
  const tree = renderHelp("NoPolicyHelp", {});
  const all = text(tree);
  assert.ok(all.includes(checkHelp.NO_POLICY_TITLE));
  for (const s of checkHelp.NO_POLICY_STEPS) assert.ok(all.includes(s), `단계가 안 보인다: ${s}`);
  assert.ok(nodes(tree).some((n) => n.type === "pre" && text(n) === checkHelp.POLICY_EXAMPLE), "예시가 없다");
  assert.ok(nodes(tree).some((n) => n.type === "Button" && text(n) === "복사"), "복사 버튼이 없다");
});

/** 진짜 merge-gate.tsx 를 그린다 - 화면 규칙(lib)은 진짜, 컴포넌트는 이름만. */
function renderGate(check: { state: string; label: string; receiptId: string | null }, verdict: "PASS" | "HOLD" = "HOLD") {
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => String(k) });
  runInNewContext(transformSync(ui("components/merge-gate.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, p: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require(n: string) {
      if (n === "react") return { useState: (v: unknown) => [v, () => {}] };
      if (n === "@/lib/check-help") return checkHelp;
      if (n === "@/lib/form-why") return formWhy; // ORB-316: 지적 처리 이유 줄
      if (n === "@/lib/merge-gate") return mergeGate;
      if (n === "@/lib/decision") return decision;
      if (n === "@/lib/labels") return { STATE: {} };
      if (n === "@/lib/format") return { short: (v: string) => v };
      if (n === "@/lib/api") return { enc: encodeURIComponent, get: async () => ({}), post: async () => ({}) };
      if (n === "@/lib/store") return { bumpChange() {}, sessionStore: {}, useStore: () => ({ person: { id: "o", role: "owner" } }) };
      if (n === "@/hooks/use-api") return { useApi: () => ({ data: undefined, error: null, reload() {} }) };
      return names;
    },
  });
  const g = {
    verdict, reasons: ["NO_REVIEW", "NO_EVIDENCE"], blockers: [], explain: [{ code: "NO_EVIDENCE", text: "검사 기록 없음" }, { code: "NO_REVIEW", text: "리뷰 없음" }, { code: "MYSTERY", text: "모르는 이유" }],
    notes: [], gateHash: "sha256:g", projectId: "p", targetRef: "refs/heads/main", targetOid: "t", head: "h", base: "b", headTree: "ht", resultTree: "rt", changeId: "c",
    policy: { source: "base", fingerprint: "f" }, requiredScopes: ["test"],
    evidence: { check, ai: { state: "NONE", label: "", reviewId: null, reason: null }, openFindings: [], humanReviews: [], decision: { cardId: "card", answer: verdict === "PASS" ? "approve" : null, effective: verdict === "PASS" } },
    checkedOut: null, branches: ["refs/heads/main"], recentMerges: [],
  };
  const fixes = { check: { type: "CHECK-FIX", props: {}, children: [] }, review: { type: "REVIEW-FIX", props: {}, children: [] } };
  return module.exports.MergeGatePanel({ base: "/api/x", gate: { data: g, error: null, refreshing: false, reload() {} }, setTarget() {}, fixes });
}

test("ORB-253 화면: 검사 기록이 없거나 오래됐으면 '검토함으로 기록' 은 꺼지고 이유와 「검사 실행」 이 보인다 - 거절 기록은 그대로", () => {
  for (const check of [{ state: "NOT_RUN", label: "", receiptId: null }, { state: "STALE", label: "", receiptId: "rcpt-old" }]) {
    const tree = renderGate(check);
    const approve = nodes(tree).find((n) => n.type === "ActionButton" && text(n) === "검토함으로 기록")!;
    assert.equal(approve.props.disabled, true, `${check.state}: 검사 전인데 '검토함' 이 켜져 있다`);
    assert.equal(approve.props.title, checkHelp.HUMAN_NEEDS_CHECK);
    const reject = nodes(tree).find((n) => n.type === "ActionButton" && text(n) === "거절로 기록")!;
    assert.equal(reject.props.disabled, false, "거절 기록까지 껐다(서버는 검사 기록 없이도 받는다)");
    const why = nodes(tree).find((n) => n.props["data-testid"] === "human-needs-check")!;
    assert.ok(text(why).includes(checkHelp.HUMAN_NEEDS_CHECK));
    assert.ok(nodes(why).some((n) => n.type === "CHECK-FIX"), "이유 옆에 「검사 실행」 이 없다");
  }
  const ok = renderGate({ state: "PASS", label: "", receiptId: "rcpt-1" });
  assert.equal(nodes(ok).find((n) => n.type === "ActionButton" && text(n) === "검토함으로 기록")!.props.disabled, false, "최신 검사 기록이 있는데 껐다");
  assert.equal(nodes(ok).some((n) => n.props["data-testid"] === "human-needs-check"), false);
  // 가리키는 영수증이 있으면(실패·명령 못 돈 NOT_RUN 도) 서버가 받는다 - 화면도 막지 않는다(Codex r2)
  assert.equal(checkHelp.humanApproveWhy({ state: "FAILED", receiptId: "r" }), null);
  assert.equal(checkHelp.humanApproveWhy({ state: "NOT_RUN", receiptId: "r" }), null);
  assert.equal(checkHelp.humanApproveWhy(null), checkHelp.HUMAN_NEEDS_CHECK);
});

test("ORB-253 화면: 게이트 보류 이유 줄마다 푸는 길 버튼 - 아는 이유만, merge 가 꺼졌으면 그 이유를 글로", () => {
  const tree = renderGate({ state: "NOT_RUN", label: "", receiptId: null });
  const rows = nodes(tree).find((n) => n.props["aria-label"] === "보류 이유")!;
  const items = nodes(rows).filter((n) => n.type === "li");
  assert.equal(items.length, 3);
  assert.ok(nodes(items[0]).some((n) => n.type === "CHECK-FIX"), "NO_EVIDENCE 줄에 「검사 실행」 이 없다");
  assert.ok(nodes(items[1]).some((n) => n.type === "REVIEW-FIX"), "NO_REVIEW 줄에 「AI 리뷰」 가 없다");
  assert.equal(nodes(items[2]).some((n) => n.type === "CHECK-FIX" || n.type === "REVIEW-FIX"), false, "모르는 이유에 길을 지어냈다");
  const off = nodes(tree).find((n) => n.props["data-testid"] === "merge-off");
  assert.equal(text(off), checkHelp.MERGE_OFF_TEXT, "merge 가 꺼진 이유가 글로 안 보인다");
  assert.equal(nodes(renderGate({ state: "PASS", label: "", receiptId: "r" }, "PASS")).some((n) => n.props["data-testid"] === "merge-off"), false, "통과인데 꺼짐 이유를 보였다");
  // 풀 길 표
  assert.equal(checkHelp.fixOf("NO_EVIDENCE"), "check");
  assert.equal(checkHelp.fixOf("NO_APPLIED_APPROVAL"), "card");
  assert.equal(checkHelp.fixOf("SOMETHING_NEW"), null);
  // 저장소 화면이 실제 버튼을 넘긴다
  const repo = ui("pages/repo.tsx");
  assert.match(repo, /<MergeGatePanel base=\{base\} gate=\{gate\} setTarget=\{setTarget\} why=\{why\}[^>]*? fixes=\{gateFixes\} onPushReady=\{setPushReady\} onMerged=\{rememberMerge\}[^>]*\/>/);
  assert.match(repo, /check: checkButton\(true, false, gateFixBlock\),\n\s+review: reviewButton\(true, false, gateFixBlock\),\n\s+card: jump\("decision-card", FIX_LABEL\.card\),\n\s+findings: jump\("open-findings", FIX_LABEL\.findings\),/);
  assert.match(ui("components/merge-gate.tsx"), /<div id="open-findings" /, "지적 칸에 옮겨 갈 자리가 없다");
  assert.match(repo, /<section id="decision-card" /);
});

test("ORB-253 카드 미확인 항목의 터미널 안내는 화면 버튼 기준으로 - 다른 미확인 항목 글은 그대로", () => {
  // ORB-290 S36: 해요체 + 문장 속 코드는 떼어 작은 표지(code)로 - 터미널 안내는 「검사 실행」 버튼으로.
  assert.equal(checkHelp.gapText("검사 영수증이 오래됐다(STALE_TREE) — 'orbit check run' 을 다시 해야 한다"), "검사 기록이 오래됐어요 - 새 커밋이 와서 변경 내용(tree)이 바뀌었어요 - 「검사 실행」을 눌러 주세요(터미널에서는 orbit check run)");
  assert.equal(checkHelp.gapView("검사 영수증이 오래됐다(STALE_TREE) — 'orbit check run' 을 다시 해야 한다").code, "STALE_TREE");
  assert.equal(checkHelp.gapView("AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다").text,
    "AI 리뷰가 없어요. merge 게이트에는 AI 리뷰나 사람 검토 기록이 필요해요.");
  assert.deepEqual(checkHelp.gapView("검사는 통과했지만 보류 이유가 있다: NO_REVIEW"), {
    text: "검사는 통과했지만 보류 이유가 있어요. 아래 merge 게이트에서 이유를 확인해 주세요.", code: "NO_REVIEW",
  });
  assert.equal(checkHelp.gapText("검사 영수증이 없다 — 'orbit check run' 이 필요하다"), "검사 기록이 없어요 - 「검사 실행」을 눌러 주세요(터미널에서는 orbit check run)");
  assert.equal(checkHelp.gapText("AI 리뷰가 오래됐다"), "AI 리뷰가 오래됐다", "모르는 글은 그대로");
  assert.match(ui("pages/repo.tsx"), /title=\{gapText\(g\)\}/);
});

test("ORB-432 빈틈 '신원이 확인되지 않았어요' 는 화면에서만 - 로 - 서버 글(viewHash 입력)과 보내는 확인값은 그대로", () => {
  const SERVER = "사람 검토 기록의 신원이 확인되지 않았어요 — 리뷰로 쓸 수 없어요";
  assert.ok(readFileSync(new URL("../../src/runner/card.ts", import.meta.url), "utf8").includes(`gaps.push("${SERVER}")`), "카드 view 에 드는 서버 빈틈 글이 바뀌었다");
  assert.deepEqual(checkHelp.gapView(SERVER), { text: "사람 검토 기록의 신원이 확인되지 않았어요 - 리뷰로 쓸 수 없어요", code: null });
  const seen = { cardId: "card-000000000432", viewHash: "sha256:seen", version: 2 };
  assert.deepEqual(decision.gitAnswerBody("hold", seen), { answer: "hold", cardId: "card-000000000432", seenViewHash: "sha256:seen", version: 2 }, "보내는 확인값은 본 화면 해시 그대로");
});
