import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { utcWindowNote } from "../../ui/src/lib/format.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const noop = () => {};
const tone = ({ tone, children }: any) => h("span", { "data-tone": tone }, children);
const hint = ({ code }: any) => code ? h("code", { "data-code": true }, code) : null;
const frame = ui("components/common.tsx");
const commonModule = { exports: {} as Record<string, any> };
runInNewContext(transformSync(`
import { Children, isValidElement } from 'react';
const cn = (...a) => a.flat(9).filter((x) => typeof x === 'string' && x !== '').join(' ');
const Tone = globalThis.tone;
const CodeHint = globalThis.hint;
const Shimmer = () => null;
${frame.slice(frame.indexOf("// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362)"))}
`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
  module: commonModule, exports: commonModule.exports, require: req, tone, hint,
});

/** 실제 페이지 + 실제 ListGroup/ListRow를 서버 렌더한다. 네트워크와 화면 밖 부품만 대역이다. */
function page(name: string, extras = "", data: Record<string, unknown> = {}, role = "owner"): Record<string, any> & { actions: any[] } {
  const actions: any[] = [];
  const emptyActions: any[] = [];
  const stateChanges: { index: number; value: unknown }[] = [];
  let stateIndex = 0;
  const sessionStore = {};
  const primitive = ({ children, id, className, disabled, onClick, ...props }: any) => h("button", { id, className, disabled, onClick, "aria-label": props["aria-label"] }, children);
  const common = {
    ...commonModule.exports, Tone: tone, CodeHint: hint,
    StateBadge: ({ k, text, table }: any) => {
      const state = table?.[k];
      return h("span", { "data-state": k, "data-tone": state?.tone }, text ?? state?.text ?? k);
    },
    When: ({ iso, prefix }: any) => iso ? h("time", { dateTime: iso }, prefix, "오늘 12:00") : null,
    IdChip: ({ id }: any) => h("code", { "data-id": true }, id),
    Actor: ({ actor }: any) => h("span", null, actor),
    AgentChip: ({ id }: any) => h("span", null, `담당 ${id}`),
    Why: ({ why }: any) => why ? h("p", null, why) : null,
    Notice: ({ tone, children }: any) => h("aside", { "data-tone": tone }, children),
    PageHeader: ({ title, description, actions }: any) => h("header", null, h("h1", null, title), h("p", null, description), actions),
    Section: ({ title, children, action }: any) => h("section", null, h("h2", null, title), action, children),
    ActionButton: (props: any) => { actions.push(props); return primitive(props); },
    FormActions: ({ children }: any) => h("div", null, children),
    NeedButtons: ({ actions }: any) => h("span", null, actions.map((action: any) => h("a", { key: action.label, href: action.href }, action.label))),
    EmptyState: ({ title, hint, action }: any) => { if (action) emptyActions.push(action); return h("div", null, title, hint, action); },
    Shimmer: () => h("div", { "aria-busy": true }), PageSkeleton: () => h("div", { "aria-busy": true }),
  };
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`${ui(`pages/${name}.tsx`)}\n${extras}`, { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module, exports: module.exports,
    require(id: string) {
      if (id === "react") return { ...React, useState: (initial: unknown) => { const [value] = React.useState(initial); const index = stateIndex++; return [value, (next: unknown) => stateChanges.push({ index, value: next })]; } };
      if (id === "@/components/common") return common;
      if (id === "@/hooks/use-api") return { useApi: (path: string) => ({ data: data[path], error: null, loading: false, reload: noop }) };
      if (id === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [], agents: [], work: [], agentOf: noop, projectOf: noop }) };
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
const run = (patch = {}) => ({ id: "run-proof", projectId: "prj-proof", workItemId: "work-proof", agentId: null, kind: "review", brain: "연결한 모델", refs: {}, status: "succeeded", outcome: "review", summary: "AI 리뷰 성공 - 지적 없음", error: null, usage: null, costUsd: null, costStatus: "unpriced", startedAt: new Date().toISOString(), ...patch });
const policy = (patch = {}) => ({ id: "budget-proof", scope: "global", scopeId: null, scopeName: "전체", metric: "usd", window: "day", limit: 10, unlimited: false, used: 0, remaining: null, softPct: 80, hardStop: true, version: 3, state: "ok", unpriced: 0, unknownUsage: 0, unsettledRuns: 0, subscription: 0, windowEnd: new Date().toISOString(), openIncident: null, ...patch });

test("O3 정책 렌더: 가격·사용량·정산 모름은 0/여유/막대가 아니고 멈춤은 숨기지 않는다", () => {
  const mod = page("budget", "export { PolicyCard };");
  for (const unknown of [{ unpriced: 1 }, { unknownUsage: 2 }, { unsettledRuns: 3 }, { state: "future-state" }]) {
    const out = html(mod.PolicyCard, { p: policy(unknown), editWhy: null, reload: noop });
    const row = out.split("</summary>")[0]!;
    assert.match(row, /확인 못 함/);
    assert.match(row, /확인 못 한 비용 있음/);
    assert.doesNotMatch(row, /\$0\.0000|여유|<progress/);
  }
  const stopped = html(mod.PolicyCard, { p: policy({ unpriced: 1, state: "hard", openIncident: { id: "i", approvalId: "apr-proof", keptStoppedNote: null } }), editWhy: null, reload: noop });
  assert.match(stopped.split("</summary>")[0]!, /한도 - 위임 멈춤/);
  assert.match(stopped, /#\/approvals\/apr-proof/);
  assert.ok(mod.actions.some((a) => a.confirmTitle === "한도를 바꿀까요?" && a.freeze().version === 3));
  assert.ok(mod.actions.some((a) => a.confirmTitle === "이 예산 정책을 지울까요?" && a.disabled === true));
});

test("O3 실행 렌더: 12개 실제 공용 줄, 리뷰 중복 없음·승인 아님, 같은 안전 안내 한 번", () => {
  const mod = page("runs");
  const safety = "worktree는 보안 샌드박스가 아니에요";
  const out = html(mod.RunRows, { runs: Array.from({ length: 12 }, (_, i) => run({ id: `run-${i}`, refs: { brainIsolationWarning: safety } })) });
  assert.equal((out.match(/<li/g) ?? []).length, 12);
  assert.equal((out.match(/min-h-10/g) ?? []).length, 12);
  assert.equal(out.split(safety).length - 1, 1);
  for (const row of out.match(/<li[\s\S]*?<\/li>/g) ?? []) assert.doesNotMatch(row.replace(/<[^>]*>/g, ""), /AI 리뷰.*AI 리뷰/);
  assert.doesNotMatch(out, /data-state="succeeded"/);
  assert.match(out, /지적 없음 · 승인 아님/);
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

test("O3 메모리 렌더: 자동 실행은 한 줄·중립 표지, 본문 원본은 접힌 뒤에만", () => {
  const { ResultRow } = page("memory", "export { ResultRow };");
  const out = html(ResultRow, { m: { id: "memo-proof", kind: "run", projectId: "prj-proof", title: "rev-123456", body: "종류: AI 리뷰\n상태: 성공\n결과: 지적 없음", ref: "d".repeat(40), workItemId: null, at: new Date().toISOString() } });
  assert.match(out, /AI 리뷰 · 성공 · 지적 없음/);
  assert.match(out, /승인이 아니에요/);
  assert.doesNotMatch(out, /rev-|d{40}|data-tone="ok"/);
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

test("O3 비상 정지 렌더: 해제는 전체 관리자만, 확인창과 본 표시 묶음을 유지한다", () => {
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

test("O3 스킬 거르기 풀기: 꺼진 스킬만 있으면 빈 켜짐 탭을 다시 고르지 않는다", () => {
  const skill = { id: "skill-proof", name: "점검 절차", version: 1, status: "retired", scope: "global", projectId: null, description: "절차", size: 1, activatedAt: null, at: new Date().toISOString(), card: null };
  const mod = page("skills", "", { "/api/skills": { skills: [skill], candidates: [] } });
  html(mod.SkillsPage, {});
  const clear = mod.emptyActions.find((action: any) => action.props.children === "거르기 풀기");
  assert.ok(clear, "빈 탭에서 거르기를 풀 수 없다");
  clear.props.onClick();
  assert.ok(mod.stateChanges.some((change: any) => change.index === 1 && change.value === "retired"));
});

test("O3 합계: 사용량 모름이 있으면 금액은 확인한 부분임을 표시한다", () => {
  const { SumLine } = page("budget", "export { SumLine };");
  const out = html(SumLine, { s: { runs: 1, tokens: 0, usd: 0, unpriced: 0, unknownUsage: 1, subscription: 0 } });
  assert.match(out, /확인한 비용/);
  assert.match(out, /사용량 모름 1건/);
});
