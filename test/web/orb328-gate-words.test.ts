// ORB-328 — UAT46 머지 게이트 말 엇갈림: 합칠 것이 없는데 「병합」 이유가 '보류 이유를 풀어 주세요' · 대상 가지 움직임을 세 번 말함 ·
// '다른 변경 카드' 설명과 실제(같은 tree·다른 base) · 빈 '카드 버전' 칸. 고친 것을 되돌리면 이 단언들이 실패한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { TARGET_MOVED_TEXT, reasonText } from "../../src/merge/gate.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { runCheck } from "../../src/runner/check.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import { commit, initRepo, projectFiles, tapScript, tmp, writeAgents } from "../runner/helpers.ts";
import { type World, gateOf } from "../merge/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type N = { type: unknown; props: Record<string, unknown>; children: unknown[] };
function nodes(n: unknown): N[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (n === null || typeof n !== "object" || !("children" in n)) return [];
  const v = n as N;
  return [v, ...v.children.flatMap(nodes)];
}
function text(n: unknown): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text((n as N).children) : String(n);
}

/** 머지 게이트 칸을 React 없이 그린다(orb253 과 같은 틀) — over 로 판정 모양을 바꾼다. */
function renderGate(over: Record<string, unknown>, evCheck: Record<string, unknown> = { state: "STALE", label: "", receiptId: "r" }) {
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => String(k) });
  runInNewContext(transformSync(ui("components/merge-gate.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, p: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require(n: string) {
      if (n === "react") return { useState: (v: unknown) => [v, () => {}] };
      if (n === "@/lib/check-help") return checkHelp;
      if (n === "@/lib/form-why") return formWhy;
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
    verdict: "HOLD", reasons: ["NO_EVIDENCE"], blockers: [], explain: [{ code: "NO_EVIDENCE", text: "검사 기록 없음" }],
    notes: [], gateHash: "sha256:g", projectId: "p", targetRef: "refs/heads/main", targetOid: "t", head: "h", base: "b", headTree: "ht", resultTree: "rt", changeId: "c",
    policy: { source: "base", fingerprint: "f" }, requiredScopes: ["test"],
    evidence: { check: evCheck, ai: { state: "NONE", label: "", reviewId: null, reason: null }, openFindings: [], humanReviews: [], decision: { cardId: "card", answer: null, effective: false } },
    checkedOut: { path: "/x/main-wt", clean: true }, branches: ["refs/heads/main"], recentMerges: [],
    ...over,
  };
  const fixes = { check: { type: "CHECK-FIX", props: {}, children: [] } };
  return module.exports.MergeGatePanel({ base: "/api/x", gate: { data: g, error: null, refreshing: false, reload() {} }, setTarget() {}, fixes });
}
const byId = (tree: unknown, id: string) => nodes(tree).find((n) => n.props["data-testid"] === id);

test("ORB-328 1~4 합칠 것이 없는 변경: 꺼진 「merge」 이유는 '합칠 것이 없어요' - '보류 이유를 먼저 풀어 주세요'라고 하지 않고, 체크아웃 폴더 안내도 없다", () => {
  const nothing = renderGate({ blockers: [{ code: "ALREADY_MERGED", message: "이미 들어 있어요" }] });
  assert.ok(byId(nothing, "nothing-to-merge"), "합칠 것이 없는 게이트가 아니다(시험 전제)");
  const off = byId(nothing, "merge-off");
  assert.equal(text(off), "합칠 것이 없어요. 끝 커밋이 이미 main branch에 들어 있어요.");
  assert.ok(text(nothing).includes("끝 커밋이 이미 main branch에 들어 있어요. 검사·리뷰를 다시 하지 않아도 돼요."));
  assert.doesNotMatch(text(nothing), /head 가 이미/);
  assert.equal(text(off).includes("풀어 주세요"), false, "위 '풀지 않아도 돼요'와 반대 말");
  const merge = nodes(nothing).find((n) => n.type === "ActionButton" && text(n).includes("merge"))!;
  assert.equal(merge.props.disabled, true, "판정 조건(canMerge)은 그대로");
  const actionRow = nodes(nothing).find((n) => n.props["data-repo-action"] === "merge");
  assert.ok(actionRow);
  assert.deepEqual(nodes(actionRow).filter((n) => n.props["data-testid"] === "merge-off").map(text), [checkHelp.nothingMergeText("main")]);
  assert.equal(text(nothing).includes("다른 작업 폴더에 열려 있어요"), false, "합칠 것이 없는데 'merge 하면 그 폴더도 맞춰요'");
  // 보통 보류는 그대로 — 풀어야 할 이유가 있다
  const hold = renderGate({});
  assert.equal(text(byId(hold, "merge-off")), checkHelp.MERGE_OFF_TEXT);
  assert.ok(text(hold).includes("다른 작업 폴더에 열려 있어요"), "보통 보류에서는 체크아웃 안내가 남는다");
});

test("FIN4 RF1 열린 필수 지적의 보류 이유에서 처리할 두 답을 안내해요", () => {
  const code = "REQUIRED_FINDING_OPEN";
  const tree = renderGate({ reasons: [code], explain: [{ code, text: reasonText(code, null) }] });
  const reasons = nodes(tree).find(n => n.props["aria-label"] === "보류 이유");
  assert.match(text(reasons), /열린 필수 지적이 있어요\. ‘고쳤음’이나 ‘수용’으로 처리해 주세요\./);
  assert.doesNotMatch(text(reasons), /처리하세요/);
});

test("ORB-328 5·6 대상 branch 움직임: TARGET_MOVED 도 같은 한 문장 - 사람 검토 칸은 위 줄을 가리키기만, 「검사 실행」 대신 합치는 명령", () => {
  const facts = { aiFindings: false, cardApproved: false, anyAnswer: true, targetMoved: true };
  assert.equal(reasonText("TARGET_MOVED", facts), TARGET_MOVED_TEXT, "TARGET_MOVED 가 같은 사실을 다른 말로 한 줄 더");
  assert.notEqual(reasonText("TARGET_MOVED", { ...facts, targetMoved: false }), TARGET_MOVED_TEXT, "합친 결과를 모르면 원래 문구");
  // 사람 검토 칸 이유는 같은 사실을 다시 말하지 않는다
  assert.doesNotMatch(checkHelp.HUMAN_TARGET_MOVED, /대상 branch 가 움직/);
  assert.match(checkHelp.HUMAN_TARGET_MOVED, /위 보류 이유/);
  const tree = renderGate(
    { reasons: ["NO_EVIDENCE", "TARGET_MOVED", "NO_REVIEW"], explain: [{ code: "NO_EVIDENCE", text: TARGET_MOVED_TEXT, fix: "none" }, { code: "NO_REVIEW", text: "리뷰 없음" }] }, // 사람 검토 칸은 리뷰가 없을 때 보인다
    { state: "STALE", label: "", receiptId: "r", targetMoved: true },
  );
  const why = byId(tree, "human-needs-check")!;
  assert.equal(text(why), checkHelp.HUMAN_TARGET_MOVED);
  assert.equal(nodes(why).some((n) => n.type === "CHECK-FIX"), false, "같은 tree 를 다시 검사할 뿐인 「검사 실행」");
  const step = byId(tree, "target-moved-step")!;
  assert.match(text(step), /git merge main/);
  // 버튼이 있는 줄에는 명령 줄을 붙이지 않는다
  assert.equal(byId(renderGate({}), "target-moved-step"), undefined);
});

test("ORB-328 5·6 실제 판정: 대상 branch 가 base 뒤로 움직인 변경은 같은 원인을 한 줄로(TARGET_MOVED 포함), 판정은 HOLD 그대로", async () => {
  const { dir, head: c0 } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "f\n" }, "feature");
  git(dir, ["checkout", "-q", "main"]);
  commit(dir, { "other.txt": "o\n" }, "other");
  git(dir, ["checkout", "-q", "feat"]);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: c0, head });
  await runReview({ repoDir: dir, home, env: process.env, base: c0, head });
  const app = memApp({ home });
  addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const w = { app, projectId: project.id, path: dir } as unknown as World;
  const g = await gateOf(w, { head, base: c0 });
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("TARGET_MOVED"), g.reasons.join(","));
  assert.equal(g.evidence?.check.targetMoved, true, "시험 전제: 합친 결과가 검사한 tree 와 다르다");
  const moved = g.explain.filter((x) => /움직/.test(x.text));
  assert.equal(moved.length, 1, `대상 branch 가 움직였다는 말이 ${moved.length}번: ${JSON.stringify(g.explain)}`);
  assert.equal(moved[0]!.text, TARGET_MOVED_TEXT);
  assert.equal(moved[0]!.fix, "none");
});

test("ORB-328 7 다른 변경 카드: 설명은 실제 거르기(다른 base 도 다른 변경)와 맞고, 지금과 같은 tree 인 줄에는 왜 효력이 없는지", () => {
  const r = ui("pages/repo.tsx");
  assert.match(r, /title="결정을 기다리는 변경"/);
  assert.match(r, /지난 변경/);
  assert.match(r, /o\.tree === v\?\.tree && " · 변경 내용 같음 · 시작 커밋 다름"/);
  assert.match(r, /이 변경에는 효력 없음/);

});

test("ORB-328 8 카드 버전 빈 칸: '없어요' 한 단어가 아니라 무엇이 없는지·받는 길, 칸은 제 높이 · id 칩은 줄마다 오른쪽", () => {
  const r = ui("pages/repo.tsx");
  assert.doesNotMatch(r, /<EmptyState compact title="없어요" \/>/);
  // 결정할 것이 없는 변경에는 '아직'이라고 하지 않는다 - '아직 받지 않았어요' + '카드를 받지 않아요'가 붙어 엇갈린 말로 읽혔다(예행 측정 J4)
  assert.match(r, /title=\{noDecision !== null \? "결정 카드가 없어요" : "이 변경의 결정 카드를 아직 받지 않았어요"\}/);
  assert.match(r, /답하기에서 결정 카드를 받아 주세요/);
  assert.match(r, /onClick=\{\(\) => focusSection\("decision-card"\)\}/);
  assert.match(r, /data-testid="versions-to-card"/);
  assert.match(r, /<section id="decision-card"/);
  assert.match(r, /grid min-w-0 items-start gap-7/);
  assert.match(r, /action=\{<IdChip id=\{o\.head\} max="6rem" \/>\}/);

});
