import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { utcWindowNote } from "../../ui/src/lib/format.ts";
import { STATE, TONE_SYMBOL } from "../../ui/src/lib/labels.ts";
import { outputMasker, secretValues } from "../../src/runner/secrets.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const noop = () => {};
const tone = ({ tone, children }: any) => h("span", { "data-tone": tone }, children);
const hint = ({ code }: any) => code ? h("code", { "data-code": true }, code) : null;
const frame = ui("components/common.tsx");
function stateBadge({ k, text, table }: any) {
  const state = table?.[k];
  return h("span", { "data-state": k, "data-tone": state?.tone }, text ?? state?.text ?? k);
}
const commonModule = { exports: {} as Record<string, any> };
runInNewContext(transformSync(`
import { Children, isValidElement } from 'react';
const cn = (...a) => a.flat(9).filter((x) => typeof x === 'string' && x !== '').join(' ');
const Tone = globalThis.tone;
const CodeHint = globalThis.hint;
const Shimmer = () => null;
const Mascot = () => null;
const Button = (props) => renderEmptyAction(props);
let renderEmptyAction;
export function setEmptyAction(render) { renderEmptyAction = render; }
${frame.slice(frame.indexOf("export function EmptyState("), frame.indexOf("/** 먼저 할 일 버튼들"))}
${frame.slice(frame.indexOf("// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362)"))}
`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
  module: commonModule, exports: commonModule.exports, require: req, tone, hint, STATE, TONE_SYMBOL,
  // ORB-510 R10: 상태 띠(StatusStrip state=…)는 공용 표지 StateBadge 로 그린다 - 잘라 온 틀에는 그 부품이 없어 페이지와 같은 대역을 준다.
  StateBadge: (props: any) => stateBadge(props),
});

/** 실제 페이지 + 실제 ListGroup/ListRow를 서버 렌더한다. 네트워크와 화면 밖 부품만 대역이다. */
// seed: useState 순번 → 처음 값(펼친 줄·고른 거르기처럼 누른 뒤의 모습을 그릴 때). 없으면 부품의 처음 값 그대로.
function page(name: string, extras = "", data: Record<string, unknown> = {}, role = "owner", seed: Record<number, unknown> = {}): Record<string, any> & { actions: any[] } {
  const actions: any[] = [];
  const emptyActions: any[] = [];
  const stateChanges: { index: number; value: unknown }[] = [];
  let stateIndex = 0;
  const sessionStore = {};
  const primitive = ({ children, id, className, disabled, onClick, value, ...props }: any) => h("button", { id, className, disabled, onClick, value, "aria-label": props["aria-label"], "aria-expanded": props["aria-expanded"], "aria-controls": props["aria-controls"] }, children);
  commonModule.exports.setEmptyAction((props: any) => { emptyActions.push({ props }); return primitive(props); });
  const common = {
    ...commonModule.exports, Tone: tone, CodeHint: hint,
    StateBadge: stateBadge,
    When: ({ iso, prefix }: any) => iso ? h("time", { dateTime: iso }, prefix, "오늘 12:00") : null,
    IdChip: ({ id }: any) => h("code", { "data-id": true }, id),
    Actor: ({ actor }: any) => h("span", null, actor),
    AgentChip: ({ id }: any) => h("span", null, `담당 ${id}`),
    Why: ({ why }: any) => why ? h("p", null, why) : null,
    Notice: ({ tone, children }: any) => h("aside", { "data-tone": tone }, children),
    PageHeader: ({ title, description, actions }: any) => h("header", null, h("h1", null, title), h("p", null, description), actions),
    Section: ({ title, children, action }: any) => h("section", null, h("h2", null, title), action, children),
    ActionButton: (props: any) => { actions.push(props); return primitive(props); },
    PowerActionButton: (props: any) => {
      const action = { ...props, children: props.enabled ? "끄기" : "켜기" };
      actions.push(action);
      return primitive(action);
    },
    FormActions: ({ children }: any) => h("div", null, children),
    NeedButtons: ({ actions }: any) => h("span", null, actions.map((action: any) => h("a", { key: action.label, href: action.href }, action.label))),
    EmptyState: (props: any) => {
      if (props.action) emptyActions.push(props.action);
      return h(commonModule.exports.EmptyState, props);
    },
    Shimmer: () => h("div", { "aria-busy": true }), PageSkeleton: () => h("div", { "aria-busy": true }),
  };
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`${ui(`pages/${name}.tsx`)}\n${extras}`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module, exports: module.exports,
    require(id: string) {
      if (id === "react") return { ...React, useState: (initial: unknown) => { const index = stateIndex++; const [value] = React.useState(index in seed ? seed[index] : initial); return [value, (next: unknown) => stateChanges.push({ index, value: next })]; } };
      if (id === "@/components/common") return common;
      if (id === "@/hooks/use-api") return { useApi: (path: string) => ({ data: data[path], error: null, loading: false, reload: noop }) };
      if (id === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (id === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [], agents: [], work: [], agentOf: noop, projectOf: noop, actor: (raw: string | null | undefined) => ({ name: raw ?? "", kind: "other" }) }) };
      if (id === "@/hooks/use-permit") return { usePermit: () => ({ why: () => role === "viewer" ? "보기만 할 수 있어요" : null, projectsFor: () => [], estop: { now: false, canLift: role === "owner" } }) };
      if (id === "@/hooks/use-route") return { go: noop, useQueryState: (_: string, initial: string) => React.useState(initial) };
      if (id === "@/lib/store") return { sessionStore, chatReturnStore: {}, useStore: (store: unknown) => store === sessionStore ? { person: { id: "person-me", role } } : null, bumpChange: noop };
      if (id === "./skill-draft") return { DraftList: () => null, DraftLauncher: () => null };
      if (id === "@/components/ui/progress") return { Progress: ({ value, ...props }: any) => h("progress", { value, max: 100, "aria-label": props["aria-label"] }) };
      if (id.startsWith("@/components/")) return new Proxy({}, { get: () => primitive });
      if (id.startsWith("@/lib/")) return req(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      return req(id);
    },
  });
  return { ...module.exports, actions, emptyActions, stateChanges };
}
const html = (component: any, props: any) => renderToStaticMarkup(h(component, props));
const run = (patch = {}) => ({ id: "run-proof", projectId: "prj-proof", workItemId: "work-proof", agentId: null, kind: "review", brain: "연결한 모델", refs: {}, status: "succeeded", outcome: "NO_FINDINGS", summary: "AI 리뷰", error: null, usage: null, costUsd: null, costStatus: "unpriced", startedAt: new Date().toISOString(), ...patch });
const policy = (patch = {}) => ({ id: "budget-proof", scope: "global", scopeId: null, scopeName: "전체", metric: "usd", window: "day", limit: 10, unlimited: false, used: 0, remaining: null, softPct: 80, hardStop: true, version: 3, state: "ok", unpriced: 0, unknownUsage: 0, unsettledRuns: 0, subscription: 0, windowEnd: new Date().toISOString(), openIncident: null, ...patch });

/** 정책 줄을 그려 [줄, 펼친 상세] 로 나눈다(상세는 hidden 으로 늘 그려진다). 글 사이 빈 주석은 지운다. */
const policyParts = (mod: any, p: Record<string, unknown>): [string, string] => {
  const out = html(mod.PolicyCard, { p, editWhy: null, reload: noop }).replaceAll("<!-- -->", "");
  const at = out.indexOf(`id="policy-${p.id}-detail"`);
  assert.ok(at > 0, "펼친 상세가 없다");
  return [out.slice(0, at), out.slice(at)];
};

test("FX 4: 설정의 긴 계정 이름 옆 역할은 잘림 없이 바로 읽을 수 있다", () => {
  const name = "좁은 목록에서 역할 확인이 필요한 계정".repeat(5);
  const { SettingsPage } = page("settings", "", {
    "/api/people": { people: [{ id: "person-me", name, role: "owner", at: new Date().toISOString() }] },
    "/api/audit?limit=80": { entries: [] },
  });
  const out = html(SettingsPage, {});
  const row = out.match(/<div data-list-row=""[\s\S]*?<\/div>/)?.[0];
  assert.ok(row);
  assert.doesNotMatch(row, /data-list-row-fit-meta/, "역할은 폭에 따라 숨기는 칸에 두지 않는다");
  assert.match(row, /<span class="[^"]*\[overflow-wrap:anywhere\][^"]*">전체 owner\(전체 설정 관리\)<\/span>/);
});

test("O3 정책 렌더: 가격·사용량·정산 모름은 0/여유/막대가 아니고 멈춤은 숨기지 않는다", () => {
  const mod = page("budget", "export { PolicyCard };");
  // 서버가 실제로 만드는 조합: 금액+가격 모름, 토큰+사용량 모름, 걸린 시간+정산 전 실행 - '한도에서 멈춤'이 켜져 있으면 새 위임을 막는다
  for (const [unknown, label] of [[{ metric: "usd", state: "unpriced", unpriced: 1 }, "가격 모름 - 막힘"], [{ metric: "tokens", state: "unknown-usage", unknownUsage: 2 }, "사용량 모름 - 막힘"], [{ metric: "wall_ms", state: "unsettled", unsettledRuns: 3 }, "사용량을 아직 못 센 실행으로 막혔어요"]] as const) {
    const [row, detail] = policyParts(mod, policy(unknown));
    assert.match(row, /확인 못 함/);
    assert.match(row, new RegExp(`data-tone="bad">${label}<`), `${label} 표지가 '막힘'·bad 가 아니다`);
    assert.doesNotMatch(row, /\$0\.0000|여유|<progress|확인 못 한 비용 있음/);
    assert.match(detail, /data-tone="bad">[^<]*새 위임이 막혀요/, "펼친 안내에 막혔다는 말이 없다");
    assert.match(detail, /풀리|풀려/, "푸는 길이 없다");
  }
  // 표에 없는 상태는 모름 - 0·여유·막대로 보이지 않는다
  const [future] = policyParts(mod, policy({ state: "future-state" }));
  assert.match(future, /확인 못 함/);
  assert.match(future, /data-tone="warn">상태 확인 못 함</);
  assert.doesNotMatch(future, /\$0\.0000|여유|<progress/);
  // '한도에서 멈춤'이 꺼진 정책은 서버가 막지 않는다 - '막힘'이라 하지 않고 '확인 못 한 비용 있음'
  const [notice, noticeDetail] = policyParts(mod, policy({ state: "unpriced", unpriced: 1, hardStop: false }));
  assert.match(notice, /data-tone="warn">확인 못 한 비용 있음/);
  assert.doesNotMatch(notice + noticeDetail, /막힘|새 위임이 막혀요/);
  const stopped = html(mod.PolicyCard, { p: policy({ unpriced: 1, state: "hard", openIncident: { id: "i", approvalId: "apr-proof", approvalStatus: "answered", keptStoppedNote: null } }), editWhy: null, reload: noop });
  assert.match(stopped.split('id="policy-budget-proof-detail"')[0]!, /한도 - 위임 멈춤/);
  // 멈춘 정책의 카드 링크 곁에 카드 상태(접수·적용) 표지(O3a-11)
  assert.match(stopped, /href="#\/approvals\/apr-proof"[^>]*>카드로 가기 <span data-state="answered"/);
  assert.match(stopped, /#\/approvals\/apr-proof/);
  assert.ok(mod.actions.some((a) => a.confirmTitle === "한도를 바꿀까요?" && a.freeze().version === 3));
  assert.ok(mod.actions.some((a) => a.confirmTitle === "이 예산 정책을 지울까요?" && a.disabled === true));
});

test("O3 실행 렌더: 12개 실제 공용 줄, 리뷰 중복 없음·승인 아님, 같은 안전 안내 한 번", () => {
  const mod = page("runs");
  const safety = "worktree는 보안 샌드박스가 아니에요";
  const out = html(mod.RunRows, { runs: Array.from({ length: 12 }, (_, i) => run({ id: `run-${i}`, refs: { brainIsolationWarning: safety } })) });
  assert.equal((out.match(/<li/g) ?? []).length, 12);
  // 실행 줄은 공용 줄의 두 줄 높이(위: 종류 + 요약, 아래: 덧붙임 칩) - 한 줄에 두면 긴 요약이 칩을 폭 0 으로 눌렀다
  assert.equal((out.match(/min-h-14/g) ?? []).length, 12);
  assert.equal((out.match(/min-h-10/g) ?? []).length, 0, "한 줄 줄과 두 줄 줄이 섞였다");
  assert.equal(out.split(safety).length - 1, 1);
  for (const row of out.match(/<li[\s\S]*?<\/li>/g) ?? []) assert.doesNotMatch(row.replace(/<[^>]*>/g, ""), /AI 리뷰.*AI 리뷰/);
  assert.doesNotMatch(out, /data-state="succeeded"/);
  // 서버(gitcards)가 남기는 모양 그대로(summary 'AI 리뷰', outcome 'NO_FINDINGS') - 표지는 STATE.NO_FINDINGS(공용 StateBadge 가 '· 지적 없음 · 승인 아님', 초록 아님)
  assert.equal((out.match(/data-state="NO_FINDINGS"/g) ?? []).length, 12);
  assert.deepEqual(STATE.NO_FINDINGS, { sym: "·", text: "지적 없음 · 승인 아님", tone: "info" });
});

test("ORB-396 warning labels distinguish runs that all have a model warning", () => {
  const { RunRows } = page("runs");
  const first = "관리자 설정을 확인하지 못했어요";
  const second = "격리 확인 결과가 오래됐어요";
  const out = html(RunRows, { runs: [
    run({ id: "run-first", refs: { brainIsolationWarning: first } }),
    run({ id: "run-second", refs: { brainIsolationWarning: second } }),
  ] });
  assert.match(out, new RegExp(`경고 1 · 모델 · ${first}`));
  assert.match(out, new RegExp(`경고 2 · 모델 · ${second}`));
  const rows = out.match(/<li[\s\S]*?<\/li>/g) ?? [];
  assert.equal(rows.length, 2);
  assert.match(rows[0]!, /격리 약함 · 모델 · 경고 1/);
  assert.doesNotMatch(rows[0]!, /경고 2/);
  assert.match(rows[1]!, /격리 약함 · 모델 · 경고 2/);
  assert.doesNotMatch(rows[1]!, /경고 1/);
  assert.equal(out.split(first).length - 1, 1);
  assert.equal(out.split(second).length - 1, 1);
});

test("O3b-1 AI 리뷰 실행 표지: 서버 outcome 으로 판정하고 어떤 끝난 리뷰도 초록 '성공'이 아니다", () => {
  const { RunRows } = page("runs");
  const badge = (patch: Record<string, unknown>) => /data-state="([^"]+)"/.exec(html(RunRows, { runs: [run(patch)] }))?.[1];
  assert.equal(badge({}), "NO_FINDINGS", "서버가 남기는 NO_FINDINGS 리뷰가 '지적 없음'이 아니다");
  assert.equal(badge({ outcome: "FINDINGS" }), "FINDINGS");
  assert.equal(badge({ outcome: "STALE" }), "STALE");
  // 옛 기록: outcome 'review' + 요약 글에 '지적 없음'
  assert.equal(badge({ outcome: "review", summary: "AI 리뷰 성공 - 지적 없음" }), "NO_FINDINGS");
  // 결과를 모르는 끝난 리뷰(옛 'review'·모르는 값)는 '알 수 없음' - 초록 '성공'이 아니다
  for (const outcome of ["review", "SOMETHING_NEW", null]) assert.equal(badge({ outcome }), "UNKNOWN", String(outcome));
  assert.notEqual(STATE.UNKNOWN!.tone, "ok");
  assert.notEqual(STATE.FINDINGS!.tone, "ok");
  // 리뷰가 아닌 실행·실패한 리뷰는 상태 그대로
  assert.equal(badge({ kind: "watch", outcome: "ok", summary: "문제없었어요" }), "succeeded");
  assert.equal(badge({ status: "failed", outcome: "FAILED", summary: "AI 리뷰 실패", error: "boom" }), "failed");
});

test("O3b-2 사전 검사 막힘: 원인 코드(admission:<코드>)에 맞는 길만, 늘 '예산 보기'로 보내는 띠 없음", () => {
  const { RunRows } = page("runs");
  const held = (code: string) => run({ kind: "delegate", status: "held", outcome: `admission:${code}`, summary: "사전 검사에서 막혔어요 - 이슈는 할 일로 남아요", error: "막힌 이유 문장" });
  const steps = (code: string, estop?: unknown) => [...html(RunRows, { runs: [held(code)], estop }).matchAll(/<a href="([^"]+)"[^>]*data-testid="run-next-step"/g)].map((m) => m[1]);
  const now = { now: true, canLift: true };
  assert.deepEqual(steps("ESTOP", now), ["#/heartbeat"]);
  assert.deepEqual(steps("ESTOP", { now: false, canLift: true }), [], "풀린 지난 모두 멈춤에 하트비트 길");
  assert.deepEqual(steps("no_isolated_executor", now), ["#/exec", "#/projects/prj-proof"]);
  assert.deepEqual(steps("BUDGET_HARD", now), ["#/budget"]);
  assert.deepEqual(steps("BUDGET_UNSET", now), ["#/budget"]);
  for (const code of ["ESTOP", "no_isolated_executor"]) assert.doesNotMatch(html(RunRows, { runs: [held(code)], estop: now }), /#\/budget|예산 보기/, code);
  // 줄 글은 서버 요약 그대로(줄여 쓴 '사전 검사에서 막힘' 대신) - 이슈가 할 일로 남는다는 말을 잃지 않는다
  assert.match(html(RunRows, { runs: [held("ESTOP")], estop: now }), /이슈는 할 일로 남아요/);
});

test("O3b-3 후보 줄: run id 칩은 그대로, 커밋 해시는 글 안의 고정폭 표지로 따로", () => {
  const { RunRows } = page("runs");
  const out = html(RunRows, { runs: [run({ id: "run-cand", kind: "delegate", outcome: "candidate", summary: "후보 b2b7fbf3eaaa · 검사 PASS · 결정 카드 v1" })] });
  assert.match(out, /<code data-id="true">run-cand<\/code>/, "후보 줄에서 run id 칩이 사라졌다");
  assert.doesNotMatch(out, /data-id="true">b2b7fbf3eaaa/, "run id 칩 자리에 커밋 해시");
  assert.match(out, /<code class="font-mono text-xs">b2b7fbf3eaaa<\/code>/);
  assert.match(out, /검사 통과\. 결정 카드에서 변경을 보고 정해 주세요\./);
});

test("O3 변경 링크: commit/base/저장소가 전부 올 때만 후보 범위, 빠지거나 잘못되면 이슈만", () => {
  const { RunRows } = page("runs");
  const refs = { repoRoot: "a".repeat(40), commit: "b".repeat(40), base: "c".repeat(40) };
  const out = html(RunRows, { runs: [run({ refs })] });
  assert.match(out, /바뀐 내용 보기/);
  assert.match(out, /head=b{40}&amp;base=c{40}/);
  for (const bad of [{ ...refs, base: null }, { ...refs, commit: "branch" }, { ...refs, repoRoot: "" }]) {
    const fallback = html(RunRows, { runs: [run({ refs: bad })] });
    assert.doesNotMatch(fallback, /바뀐 내용 보기|head=/);
    assert.match(fallback, /#\/work\/work-proof/);
  }
});

test("메모리 리뷰 결과는 승인과 구분하고 원래 본문은 펼친 뒤 확인한다", () => {
  const old = { id: "memo-old", kind: "run", projectId: "prj-proof", title: "rev-123456", body: "종류: AI 리뷰\n상태: 성공\n결과: 지적 없음\n원래 요약", ref: "d".repeat(40), workItemId: null, at: new Date().toISOString() };
  const recent = { ...old, id: "memo-new", body: "종류: AI 리뷰 · 상태: 성공 · 결과: FINDINGS\nAI 리뷰\n커밋: 1234567890abcdef" };
  const { SearchPanel } = page("memory", "export { SearchPanel };", {
    "/api/memory?projectId=prj-proof&q=": { results: [old, recent], mode: "recent", index: "ok" },
  });
  const out = html(SearchPanel, { projectId: "prj-proof" });
  assert.match(out, /검토한 변경/);
  assert.match(out, /1234567890ab/);
  assert.match(out, /data-state="NO_FINDINGS">지적 없음</);
  assert.match(out, /data-state="FINDINGS"/);
  assert.equal(out.split("승인이 아니에요").length - 1, 1);
  assert.doesNotMatch(out, /rev-|d{40}|data-tone="ok"|원래 요약|상태: 성공/);
  const open = page("memory", "export { ResultRow, completedReview };", {}, "owner", { 0: true });
  assert.match(html(open.ResultRow, { m: old, review: open.completedReview(old) }), /원래 요약/);
});

test("O3b-9 메모 칸: 쓰던 글은 부모가 들고 있어 닫았다 열어도 남고, 머리 버튼은 '메모 닫기'(aria-expanded)", () => {
  const { NotePanel } = page("memory", "export { NotePanel };");
  const out = html(NotePanel, { projectId: "prj-proof", readOnly: false, draft: { title: "쓰던 제목", body: "쓰던 내용", kind: "fact" }, onDraft: noop, onSaved: noop });
  assert.match(out, /value="쓰던 제목"/, "칸이 부모가 든 제목을 보이지 않는다");
  assert.match(out, /value="쓰던 내용"/);
  assert.match(out, /value="fact"/);
  const src = ui("pages/memory.tsx");
  const panel = src.slice(src.indexOf("function NotePanel"), src.indexOf("export function MemoryPage"));
  assert.doesNotMatch(panel, /useState/, "NotePanel 이 글을 제 상태로 들면 칸을 닫을 때 사라진다");
  const pageSrc = src.slice(src.indexOf("export function MemoryPage"));
  assert.match(pageSrc, /const \[note, setNote\] = useState<NoteDraft>\(EMPTY_NOTE\)/);
  assert.match(pageSrc, /\{noteOpen && <NotePanel [^\n]*draft=\{note\} onDraft=\{setNote\}/);
  // 머리 버튼은 메모 칸을 여닫고, 열 때는 칸으로 초점을 옮긴다(fix12 리뷰 OT2 - jumpToForm 되살림)
  assert.match(pageSrc, /aria-expanded=\{noteOpen\} onClick=\{\(\) => \{ const open = !noteOpen; setNoteOpen\(\(v\) => !v\); if \(open\) requestAnimationFrame\(\(\) => jumpToForm\("memo-new"\)\); \}\}>\s*<NotebookPen \/> \{noteOpen \? "메모 닫기" : "메모 남기기"\}/);
});

test("O3b-8 메모 도움말은 서버가 실제로 가리는 범위(토큰 모양·환경 변수 비밀 값)만 말하고, 다른 비밀은 적지 말라고 한다", () => {
  const { NotePanel } = page("memory", "export { NotePanel };");
  const out = html(NotePanel, { projectId: "prj-proof", readOnly: false, draft: { title: "", body: "", kind: "note" }, onDraft: noop, onSaved: noop });
  assert.match(out, /토큰 모양\(GitHub·GitLab·AWS 키 등\)과 Orbit 환경 변수의 비밀 값만 저장 전에 가려요\. 비밀번호 같은 다른 비밀은 적지 마세요\./);
  assert.doesNotMatch(out, /비밀 값은 저장 전에 가려요/);
  // 서버(src/memory/memory.ts maskFor = outputMasker(secretValues(env)))가 정말 그 범위인지
  const mask = outputMasker(secretValues({ ORBIT_DEPLOY_TOKEN: "env-secret-value-1234" }));
  assert.equal(mask(`ghp_${"a".repeat(30)}`), "***", "토큰 모양을 가리지 않는다");
  assert.equal(mask("값 env-secret-value-1234"), "값 ***", "환경 변수 비밀 값을 가리지 않는다");
  assert.equal(mask("비밀번호: hunter2-Plain!"), "비밀번호: hunter2-Plain!", "도움말이 '비밀번호는 안 가려요'라고 말하는 근거가 바뀌었다 - 문구를 다시 보세요");
});

test("O3 감사 렌더: 입력 순서·건수·누가/무엇/언제 유지, 영어 동작은 끝 칩", () => {
  const entries = ["memory.add", "run.end", "brain.secret.clear"].map((action, i) => ({ id: i, actor: `person-${i}`, subject: `work-${i}`, action, at: new Date().toISOString(), detail: {} }));
  const { SettingsPage } = page("settings", "", { "/api/people": { people: [] }, "/api/audit?limit=80": { entries } });
  const out = html(SettingsPage, {});
  assert.equal((out.match(/<li(?:\s|>)/g) ?? []).length, entries.length);
  assert.ok(out.indexOf("person-0") < out.indexOf("person-1"));
  for (const entry of entries) { assert.ok(out.includes(entry.actor)); assert.ok(out.includes(`>${entry.action}</code>`)); }
  assert.equal((out.match(/<time/g) ?? []).length, entries.length);
  assert.match(out, /메모리 추가/);
  assert.match(out, /모델 키 지움/);
});

test("O3 UTC 창 안내는 실제 다음 UTC 자정을 이 PC 시간대로 계산한다", () => {
  const now = new Date();
  assert.match(utcWindowNote(now.toISOString()), /UTC 기준.*이 PC 시각/);
  assert.doesNotMatch(utcWindowNote("invalid"), /오전 9시/);
});

test("O3 비상 정지 렌더: 해제는 전체 owner 만, 확인창과 본 표시 묶음을 유지한다", () => {
  const estop = { on: true, broken: true, brokenId: "broken-proof", by: null, at: new Date().toISOString(), reason: "점검", problem: "표시를 읽지 못했어요" };
  for (const role of ["owner", "approver", "viewer"]) {
    const mod = page("heartbeat", "", {}, role);
    const out = html(mod.EstopPanel, { estop, onChanged: noop });
    assert.match(out, /모두 멈춤 중/);
    const release = mod.actions.filter((a: any) => a.confirmLabel === "다시 돌리기");
    assert.equal(release.length, role === "owner" ? 1 : 0);
    if (release[0]) {
      assert.deepEqual(JSON.parse(JSON.stringify(release[0].freeze())), { at: estop.at, broken: true, brokenId: "broken-proof" });
      assert.equal(release[0].changed(release[0].freeze()), false);
      assert.equal(release[0].changed({ ...release[0].freeze(), brokenId: "other" }), true);
      assert.equal(release[0].confirmTitle, "다시 돌릴까요?");
    }
  }
});

test("O3 하트비트 보기 전용: 점검 추가 곁에 이유가 있고 즉시 확인과 함께 꺼진다", () => {
  const { HeartbeatPage, actions } = page("heartbeat", "", {
    "/api/heartbeat": { estop: { on: false, broken: false }, tick: { running: false, intervalSec: null, last: null, nextAt: null }, projects: [], wakes: [] },
    "/api/routines": { routines: [] },
  }, "viewer");
  const out = html(HeartbeatPage, {});
  assert.match(out, /「점검 추가」 - 보기만 할 수 있어요/);
  assert.ok(actions.some((a: any) => a.disabled === true && a.children.some?.((c: any) => c === " 지금 한 번 살피기")));
});

// O3b-7: 옛 고정은 '거르기가 없어도 빈 탭에 거르기 풀기'였다. 지킬 뜻('풀면 기록이 있는 탭으로 간다')은 프로젝트로 거른 경우로 옮기고,
// 거르기가 없으면 탭에 맞는 말과 스킬이 있는 탭 이름을 단 버튼을 고정한다.
test("O3 스킬 거르기 풀기: 프로젝트로 거른 빈 탭은 거르기를 풀고 기록이 있는 탭으로 간다", () => {
  const skill = { id: "skill-proof", name: "점검 절차", version: 1, status: "retired", scope: "global", projectId: null, description: "절차", size: 1, activatedAt: null, at: new Date().toISOString(), card: null };
  const mod = page("skills", "", { "/api/skills?projectId=prj-other": { skills: [], candidates: [] }, "/api/skills": { skills: [skill], candidates: [] } }, "owner", { 0: "prj-other" });
  const out = html(mod.SkillsPage, {});
  assert.match(out, /조건에 맞는 것이 없어요/);
  const clear = mod.emptyActions.find((action: any) => action.props.children === "거르기 풀기");
  assert.ok(clear, "거른 빈 탭에서 거르기를 풀 수 없다");
  clear.props.onClick();
  assert.ok(mod.stateChanges.some((change: any) => change.index === 0 && change.value === ""), "프로젝트 거르기를 풀지 않았다");
  assert.ok(mod.stateChanges.some((change: any) => change.index === 1 && change.value === "retired"), "기록이 있는 탭으로 가지 않았다");
});

test("O3b-7 거르기가 없으면 빈 탭은 탭에 맞는 말, '거르기 풀기' 없음 - 스킬이 있는 탭 이름을 단 버튼", () => {
  const skill = { id: "skill-proof", name: "점검 절차", version: 1, status: "retired", scope: "global", projectId: null, description: "절차", size: 1, activatedAt: null, at: new Date().toISOString(), card: null };
  const mod = page("skills", "", { "/api/skills": { skills: [skill], candidates: [] } });
  const out = html(mod.SkillsPage, {});
  assert.match(out, /켜진 스킬이 없어요/);
  assert.match(out, /기다리는 제안이 없어요/);
  assert.doesNotMatch(out, /조건에 맞는 것이 없어요|거르기 풀기/);
  const go = mod.emptyActions.find((action: any) => action.props.children?.join?.("") === "꺼짐 탭 보기");
  assert.ok(go, "다른 탭에 스킬이 있는데 갈 버튼이 없다");
  go.props.onClick();
  assert.ok(mod.stateChanges.some((change: any) => change.index === 1 && change.value === "retired"));
  // 스킬이 하나도 없으면 버튼 없이 '아직 스킬이 없어요'
  const none = page("skills", "", { "/api/skills": { skills: [], candidates: [] } });
  const empty = html(none.SkillsPage, {});
  assert.match(empty, /아직 스킬이 없어요/);
  assert.equal(none.emptyActions.length, 0);
});

const skillOf = (patch = {}) => ({ id: "skill-proof", name: "점검 절차", version: 2, status: "proposed", scope: "project", projectId: "prj-proof", description: "절차 설명", proposalHash: "h", baseHash: null, sourceRunId: null, revertOf: null, createdBy: "person-me", size: 1024, activatedAt: null, retiredAt: null, at: new Date().toISOString(), card: null, ...patch });

test("O3b-5·6 스킬 줄: summary 안에 버튼 없음 - 펼치기는 형제 버튼(aria-expanded), 카드 표지·만료 경고는 접힌 줄에서도", () => {
  const { SkillRow } = page("skills", "export { SkillRow };");
  const expired = html(SkillRow, { s: skillOf({ card: { id: "apr-proof", status: "expired", answer: null, answeredByName: null, expiredReason: "기준 판이 바뀌었어요", version: 1 } }), readOnly: false, onChange: noop });
  assert.doesNotMatch(expired, /<summary|<details/, "끄기·거두기 버튼이 summary 안에 있다");
  assert.match(expired, /aria-expanded="false"/);
  const controls = /aria-controls="([^"]+)"/.exec(expired)?.[1];
  assert.ok(controls, "펼치기 버튼이 상세를 가리키지 않는다");
  assert.match(expired, new RegExp(`<div id="${controls!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" hidden=""`), "접힌 상세가 숨지 않는다");
  assert.match(expired, /본문 보기/);
  assert.doesNotMatch(expired, /절차 설명/, "접힌 줄에서 본문(설명)을 그렸다");
  // 접힌 줄에서도: 카드 링크·상태 표지와 만료 경고
  assert.match(expired, /href="#\/approvals\/apr-proof"/);
  assert.match(expired, /data-state="expired"/);
  assert.match(expired, /카드가 만료됐어요 - 기준 판이 바뀌었어요\. 켜려면 다시 제안하세요\./);
  // 적용된 카드는 답과 함께(초록 승인 / 거절) - 접힌 줄에서
  const applied = html(SkillRow, { s: skillOf({ status: "active", activatedAt: new Date().toISOString(), card: { id: "apr-ok", status: "applied", answer: "approve", answeredByName: "승인자", expiredReason: null, version: 1 } }), readOnly: false, onChange: noop });
  assert.match(applied, /켰어요/);
  assert.match(applied, /<a href="#\/approvals\/apr-ok"[^>]*>승인 카드 보기/);
  assert.doesNotMatch(applied, /tabindex="0"/);
  const rejected = html(SkillRow, { s: skillOf({ status: "retired", card: { id: "apr-no", status: "applied", answer: "reject", answeredByName: "승인자", expiredReason: null, version: 1 } }), readOnly: false, onChange: noop });
  assert.match(rejected, /거절됐어요 - 다시 켜려면 새로 제안해 주세요\./);
  // 펼치면 상세가 보이고 버튼이 aria-expanded="true"
  const open = page("skills", "export { SkillRow };", {}, "owner", { 0: true });
  const shown = html(open.SkillRow, { s: skillOf(), readOnly: false, onChange: noop });
  assert.match(shown, /aria-expanded="true"/);
  assert.match(shown, /본문 닫기/);
  assert.match(shown, /절차 설명/);
});

test("O3b-4 스킬 후보 막힘 이유: 프로젝트와 같이 묶여 '무인 실행 허용 요청' 길이 남고, 어느 실행의 이유인지 보인다", () => {
  const { Candidates } = page("skills", "export { Candidates };");
  const reason = "no_isolated_executor: 격리 실행 환경이 없어요";
  const item = (id: string, projectId: string) => ({ run: run({ id, projectId, kind: "delegate", summary: "위임 요약" }), request: { status: "held", reason, skillId: null, summaryRunId: null, trigger: "auto", attempts: 1 } });
  const out = html(Candidates, { items: [item("run-a1", "prj-a"), item("run-a2", "prj-a"), item("run-b1", "prj-b")], readOnly: false, onChange: noop });
  const notices = out.match(/<div [^>]*data-skill-candidate-reason=""[\s\S]*?<\/div>/g) ?? [];
  assert.doesNotMatch(out, /<aside/);
  assert.equal(notices.length, 2, "이유를 프로젝트별로 묶지 않았다");
  assert.match(notices[0]!, /#\/projects\/prj-a/);
  assert.match(out, /run-a1[\s\S]*data-skill-candidate-reason/);
  assert.match(notices[0]!, /run-a2/);
  assert.doesNotMatch(notices[0]!, /run-b1/);
  assert.match(notices[1]!, /#\/projects\/prj-b/);
  assert.match(out, /run-b1[\s\S]*data-skill-candidate-reason/);
  assert.doesNotMatch(notices[1]!, /run-a[12]/);
  for (const n of notices) {
    assert.match(n, /이 PC 무인 실행 허용 요청/);
    assert.match(n, /#\/exec/);
    assert.doesNotMatch(n.replace(/<code data-code="true">[^<]*<\/code>/g, ""), /no_isolated_executor:/, "이유 글에 코드 접두가 남았다");
  }
});

test("O3 합계: 사용량 모름이 있으면 금액은 확인한 부분임을 표시한다", () => {
  const { SumLine } = page("budget", "export { SumLine };");
  const out = html(SumLine, { s: { runs: 1, tokens: 0, usd: 0, unpriced: 0, unknownUsage: 1, subscription: 0 } });
  assert.match(out, /확인한 비용/);
  assert.match(out, /사용량 모름 1건/);
});

test("O3a 정책 렌더: 지표와 상관없는 모름 건수(실행 횟수 정책의 도는 실행)는 한도 넘음·경고·무제한 표지와 사용량을 가리지 않는다", () => {
  const mod = page("budget", "export { PolicyCard };");
  const runs = { metric: "runs", unsettledRuns: 1 };
  const [over] = policyParts(mod, policy({ ...runs, state: "over", used: 6, limit: 5, remaining: 0, hardStop: false }));
  assert.match(over, /data-tone="warn">한도 넘음\(알림만\)</);
  assert.match(over, /6회 \/ 5회/);
  assert.match(over, /<progress/);
  assert.doesNotMatch(over, /확인 못 함|확인 못 한 비용 있음/);
  const [soft] = policyParts(mod, policy({ ...runs, state: "soft", used: 4, limit: 5, remaining: 1 }));
  assert.match(soft, /data-tone="warn">경고</);
  assert.match(soft, /4회 \/ 5회/);
  // 무제한은 모름이 아니다 - 펼치면 '남음 확인 못 함'이 아니라 '무제한 - 이번 창 사용 X'(O3a-8)
  const [unlimited, unlimitedDetail] = policyParts(mod, policy({ ...runs, unlimited: true, state: "unlimited", used: 2, limit: 0, remaining: null }));
  assert.match(unlimited, /data-state="unlimited"[^>]*>무제한</);
  assert.match(unlimited, /2회 \/ 무제한/);
  assert.match(unlimitedDetail, /무제한 - 이번 기간 사용 2회/); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  assert.doesNotMatch(unlimitedDetail, /남음 확인 못 함/);
  // 서버 상태가 모름이 아닌데 모르는 비용만 있으면 정보 표지 하나를 덧붙인다 - 서버 표지(여유)는 그대로
  const [extra] = policyParts(mod, policy({ metric: "runs", state: "ok", used: 1, limit: 5, remaining: 4, unpriced: 1 }));
  assert.match(extra, /data-tone="ok">여유</);
  assert.match(extra, /data-tone="warn"><span aria-hidden="true">\?<\/span> 확인 못 한 비용 있음/);
});

test("O3a 정책 렌더: 가격 모름·사용량 모름·정산 전 실행·구독 칩이 각각 기호와 건수로 그려지고, 줄에 범위 종류가 보인다", () => {
  const mod = page("budget", "export { PolicyCard };");
  const [, detail] = policyParts(mod, policy({ state: "unpriced", unpriced: 1, unknownUsage: 2, unsettledRuns: 3, subscription: 4 }));
  assert.match(detail, /aria-hidden="true">\?<\/span> 가격 모름 1건/);
  assert.match(detail, /aria-hidden="true">\?<\/span> 사용량 모름 2건/);
  assert.match(detail, /aria-hidden="true">◇<\/span> 사용량을 아직 못 센 실행 3건/);
  assert.match(detail, /aria-hidden="true">↻<\/span> 구독 4건/);
  for (const [scope, kind] of [["global", "전체"], ["project", "프로젝트"], ["agent", "에이전트"]] as const) {
    const [row] = policyParts(mod, policy({ scope, scopeId: scope === "global" ? null : "x-1", scopeName: "같은 이름" }));
    assert.match(row, new RegExp(`${kind} · 금액\\(USD\\) · 하루`), kind);
  }
  // 펼침은 줄 밖 버튼(aria-expanded) + 숨는 상세 - summary 안에 링크·버튼을 넣지 않는다(O3a-10)
  const out = html(mod.PolicyCard, { p: policy(), editWhy: null, reload: noop });
  assert.doesNotMatch(out, /<summary/);
  assert.match(out, /<button[^>]*aria-label="모든 프로젝트 금액\(USD\) 하루 예산 자세히"/);
  assert.match(out, /<div id="policy-budget-proof-detail" hidden=""/);
});

test("O3a 멈춘 예산 수: 서버가 새 위임을 막는 정책을 센다('한도에서 멈춤'이 꺼진 모름은 빼고)", async () => {
  const { policyBlocks } = await import("../../ui/src/lib/budget-view.ts");
  assert.equal(policyBlocks(policy({ state: "unpriced", unpriced: 1 })), true);
  assert.equal(policyBlocks(policy({ metric: "tokens", state: "unknown-usage", unknownUsage: 1 })), true);
  assert.equal(policyBlocks(policy({ metric: "wall_ms", state: "unsettled", unsettledRuns: 1 })), true);
  assert.equal(policyBlocks(policy({ state: "hard" })), true);
  assert.equal(policyBlocks(policy({ openIncident: { id: "i" } })), true);
  assert.equal(policyBlocks(policy({ state: "unpriced", unpriced: 1, hardStop: false })), false);
  for (const state of ["ok", "soft", "over", "unlimited"]) assert.equal(policyBlocks(policy({ state, unsettledRuns: 2 })), false, state);
  assert.match(readFileSync(new URL("../../ui/src/pages/budget.tsx", import.meta.url), "utf8"), /const stopped = o\.policies\.filter\(policyBlocks\)\.length;/);
});

test("O3a 예산 화면: 정책이 없으면 만들기 양식이 처음부터 열려 있고, 이름을 못 읽은 프로젝트는 '프로젝트 없음'이 아니다", () => {
  const sum = { runs: 1, tokens: 0, wallMs: 0, usd: 0, unpriced: 0, unknownUsage: 0, subscription: 0, subscriptionUsd: 0, events: 1 };
  const overview = (policies: unknown[]) => ({ now: new Date().toISOString(), month: { key: "2026-11" }, policies, incidents: [], unset: { global: false, projects: [] }, unsettledRuns: 0,
    totals: { month: sum, byBrain: [{ ...sum, key: "codex" }], byProject: [{ ...sum, key: "prj-gone", name: null }, { ...sum, key: null, name: null }, { ...sum, key: "prj-ok", name: "결제" }] } });
  const empty = page("budget", "", { "/api/budget": overview([]) });
  const out = html(empty.BudgetPage, {}).replaceAll("<!-- -->", "");
  assert.match(out, /아래에서 한도를 정하거나/);
  assert.match(out, /<h2>새 예산 정책<\/h2>/, "빈 화면이 '아래에서 한도를 정하라'는데 양식이 없다");
  assert.ok(out.indexOf("아래에서 한도를 정하거나") < out.indexOf("<h2>새 예산 정책</h2>"));
  const some = page("budget", "", { "/api/budget": overview([policy()]) });
  assert.doesNotMatch(html(some.BudgetPage, {}), /<h2>새 예산 정책<\/h2>/, "정책이 있으면 버튼을 눌러야 연다");
  // 프로젝트별 합계: key 가 있는데 이름을 못 읽으면 '이름 확인 못 함' + 줄 끝 id, key 가 없을 때만 '프로젝트 없음'(O3a-7)
  const rows: string[] = out.split("<li");
  const gone = rows.find((r) => r.includes('href="#/projects/prj-gone"'));
  assert.ok(gone, "이름을 못 읽은 프로젝트 줄이 없다");
  assert.match(gone, /이름 확인 못 함/);
  assert.match(gone, /<code data-code="true">prj-gone<\/code>/);
  assert.doesNotMatch(gone, /프로젝트 없음/);
  const none = rows.filter((r) => r.includes("프로젝트 없음"));
  assert.equal(none.length, 1);
  assert.doesNotMatch(none[0]!, /href=/, "'프로젝트 없음' 줄이 프로젝트 링크다");
  assert.match(rows.find((r) => r.includes('href="#/projects/prj-ok"')) ?? "", /결제/);
  // 머리 '정책 만들기'는 다른 화면처럼 열린 양식의 첫 칸으로(jumpToForm)
  assert.match(readFileSync(new URL("../../ui/src/pages/budget.tsx", import.meta.url), "utf8"), /setCreating\(\(v\) => !v\); requestAnimationFrame\(\(\) => jumpToForm\("new-policy"\)\);/);
});

test("O3a 정기 점검 일정: UTC 를 밝히고, 이 PC 시간대가 다르면 이 PC 시각과 넘어간 요일을 덧붙인다", () => {
  const { scheduleText } = page("heartbeat");
  assert.equal(scheduleText("0 9 * * 1", 540), "매주 월요일 09:00 UTC(이 PC 시간 월요일 18:00)");
  assert.equal(scheduleText("0 20 * * 6", 540), "매주 토요일 20:00 UTC(이 PC 시간 일요일 05:00)", "토 → 일 넘어감");
  assert.equal(scheduleText("0 3 * * 0", -480), "매주 일요일 03:00 UTC(이 PC 시간 토요일 19:00)", "일 → 토 앞으로 넘어감");
  assert.equal(scheduleText("0 3 * * 2", -480), "매주 화요일 03:00 UTC(이 PC 시간 월요일 19:00)");
  assert.equal(scheduleText("0 9 * * 1", 0), "매주 월요일 09:00 UTC", "UTC PC 에는 덧붙이지 않는다");
  assert.equal(scheduleText("30 9 * * *", 540), "매일 09:30 UTC(이 PC 시간 18:30)");
  assert.equal(scheduleText("0 9 * * 1", 330), "매주 월요일 09:00 UTC(이 PC 시간 월요일 14:30)", "30분 단위 시간대");
  assert.equal(scheduleText("*/5 * * * *", 540), "정해 둔 일정");
  assert.equal(scheduleText("0 9 * * 1"), scheduleText("0 9 * * 1", -new Date().getTimezoneOffset()), "기본은 이 PC 시간대");
  // 원래 cron 은 줄 끝 작은 표지 그대로
  assert.match(readFileSync(new URL("../../ui/src/pages/heartbeat.tsx", import.meta.url), "utf8"), /\{scheduleText\(r\.schedule\)\}[^\n]*<CodeHint code=\{r\.schedule\} title="정기 점검 일정\(UTC\)" \/>/);
});

test("O3a 하트비트 줄: 깨움의 실행 ID 는 늘 보이고, 격리 표지는 엔진 안 됨과 확인 전을 다르게 보인다", () => {
  const { WakeRow, ControlRow } = page("heartbeat", "export { WakeRow, ControlRow };");
  const wake = { id: "wk-1", agentId: null, projectId: null, source: "commit", work: "check", reason: "새 커밋", status: "done", coalesced: 0, runId: "run-77", skipReason: null, outcome: null, error: null, attempt: 1, trigger: "auto", at: new Date().toISOString() };
  const done = html(WakeRow, { w: wake });
  assert.doesNotMatch(done, /<details/, "이유가 없는 깨움인데 접힌 칸이 생겼다");
  assert.match(done, /<code data-id="true">run-77<\/code>/, "이유가 없는 깨움에서 실행 ID 가 안 보인다");
  const c = { id: "prj-1", name: "결제", repos: 1, watchBranches: ["main"], lead: null, unattended: { ok: true, isolated: true, allowLocal: false, reason: "" }, dockerEngine: true, currentRun: null, lastWakeAt: null, strikes: 0, cooldownUntil: null };
  const texts = [true, false, null].map((dockerEngine) => html(ControlRow, { c: { ...c, dockerEngine }, onChanged: noop }));
  assert.match(texts[0]!, /격리 실행 환경에서 무인 실행/);
  assert.match(texts[1]!, /docker 엔진이 안 돼요/);
  assert.match(texts[2]!, /docker 엔진 확인 전/);
  assert.equal(new Set(texts.map((t) => /data-tone="(\w+)"/.exec(t)?.[1])).size, 3, "세 경우가 같은 표지로 합쳐졌다");
  // 안내문이 가리키는 표지 이름이 실제 표지 글에 있다
  const quoted = /연결되면 '([^']+)'으로 표시돼요/.exec(page("heartbeat").ISOLATED_CHECK_TEXT)?.[1];
  assert.ok(quoted && texts[0]!.includes(quoted), "안내문이 가리키는 표지가 화면에 없다");
});

// 리뷰 3차: 모두 멈춤을 켜면 상태 띠의 「지금 한 번 살피기」가 사라졌다(기준선에는 늘 있었다 - 서버 틱은 멈춤 중에도 돌고 새 자동 실행만 시작하지 않는다).
test("O3 모두 멈춤 중에도 수동 확인은 남는다: 「지금 한 번 살피기」는 늘 하나, 「다시 돌리기」는 전체 owner 에게만", () => {
  const estop = { on: true, broken: false, brokenId: null, by: "person-me", at: new Date().toISOString(), reason: "점검", problem: null };
  for (const role of ["owner", "approver", "viewer"]) {
    const { HeartbeatPage, actions, emptyActions } = page("heartbeat", "", {
      "/api/heartbeat": { estop, tick: { running: false, intervalSec: null, last: null, nextAt: null }, projects: [], wakes: [] },
      "/api/routines": { routines: [] },
    }, role);
    const out = html(HeartbeatPage, {});
    assert.match(out, /모두 멈춤/);
    // #536-5: 맨 위 띠의 상태 표지가 이미 '모두 멈춤'을 말한다 - 'ESTOP' 원문 표지(CodeHint)를 또 붙이지 않는다
    assert.doesNotMatch(out, /ESTOP/, `${role}: 모두 멈춤 중 화면에 ESTOP 원문 표지가 있다`);
    const tick =actions.filter((a: any) => a.children?.some?.((c: any) => c === " 지금 한 번 살피기"));
    assert.equal(tick.length, 1, `${role}: 모두 멈춤 중에 수동 확인 버튼이 하나가 아니다`);
    assert.equal(tick[0].disabled, role === "viewer", `${role}: 수동 확인 버튼의 꺼짐`);
    const release = actions.filter((a: any) => a.confirmLabel === "다시 돌리기");
    assert.equal(release.length > 0, role === "owner", `${role}: 다시 돌리기`);
    // 빈 정기 점검 칸에도 만드는 길이 있다(머리 버튼과 같은 권한 이유로 꺼진다)
    const add = emptyActions.filter((a: any) => a.props?.children?.some?.((c: any) => c === " 점검 추가"));
    assert.equal(add.length, 1, `${role}: 빈 정기 점검 칸에 만드는 길이 없다`);
    assert.equal(add[0].props.disabled, role === "viewer");
    assert.equal(add[0].props["aria-describedby"], role === "viewer" ? "routine-why" : undefined);
  }
});

// fix5 화면 확인: 문제를 찾은 점검의 경고 색이 사라졌고 문제 목록이 풍선말(title)에만 있었다.
test("O3 정기 점검 줄: 찾은 문제는 경고 색 + 줄 아래 목록으로 보이고(풍선말에만 두지 않는다), 문제가 없으면 둘 다 없다", () => {
  const routine = (problems: string[]) => ({ id: "routine-proof", projectId: "prj-proof", kind: "deps", schedule: "0 0 * * 1", coalesce: true, command: null, enabled: true, lastAt: null, nextAt: null, lastResult: { outcome: problems.length > 0 ? "problems" : "ok", summary: problems.length > 0 ? "낡은 의존성 2개" : "문제 없음", problems, at: new Date().toISOString() } });
  const draw = (problems: string[]) => html(page("heartbeat", "export { RoutineRow };").RoutineRow, { r: routine(problems), onChanged: noop }).replaceAll("<!-- -->", "");
  const found = draw(["left-pad 1.0.0 → 1.3.0", "lodash 4.17.20 → 4.17.21"]);
  assert.match(found, /<span class="text-warn">낡은 의존성 2개<\/span>/, "문제를 찾은 결과가 경고 색이 아니다");
  assert.match(found, /<summary[^>]*>찾은 문제 2건 보기<\/summary>/);
  assert.match(found, /<li[^>]*>left-pad 1\.0\.0 → 1\.3\.0<\/li>/);
  assert.doesNotMatch(found, /title="left-pad/, "문제 목록이 풍선말에만 있다");
  const clean = draw([]);
  assert.doesNotMatch(clean, /text-warn|찾은 문제/);
  assert.match(clean, /문제 없음/);
});
