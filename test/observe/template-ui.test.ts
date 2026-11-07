import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { parseHash } from "../../ui/src/lib/route.ts";

const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = requireUi("react");
const { renderToStaticMarkup } = requireUi("react-dom/server");
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const source = read("ui/src/pages/observe-template.tsx");
const { code } = transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" });
const module = { exports: {} as Record<string, unknown> };
const responses: Record<string, unknown> = {};
const calls: { path: string; body: unknown }[] = [];
let role = "owner";
let actions: { text: unknown; disabled: boolean; onAct: (value?: unknown) => Promise<unknown>; freeze?: () => unknown }[] = [];
// 실제 화면 조건을 렌더링한다. 디자인 부품만 단순 HTML 로 바꾼다.
const element = (tag: string) => ({ children, ...props }: Record<string, unknown>) => {
  const { variant: _variant, size: _size, tone: _tone, title, description, ...rest } = props;
  if (tag === "textarea") return React.createElement(tag, rest);
  return React.createElement(tag, rest, title, description, children);
};
const parts = {
  Notice: element("aside"), Section: element("section"), Tone: element("span"), PageHeader: element("header"),
  PageSkeleton: () => React.createElement("p", {}, "불러오는 중"),
  EmptyState: ({ title, hint }: { title: string; hint: string }) => React.createElement("p", {}, title, hint),
  ErrorState: ({ error }: { error: Error }) => React.createElement("p", { role: "alert" }, error.message),
  ActionButton: ({ children, disabled, onAct, freeze }: { children: unknown; disabled: boolean; onAct: (value?: unknown) => Promise<unknown>; freeze?: () => unknown }) => {
    actions.push({ text: children, disabled, onAct, freeze });
    return React.createElement("button", { disabled }, children);
  },
};
runInNewContext(code, {
  module, exports: module.exports,
  require: (name: string) => {
    if (name === "@/components/common") return parts;
    if (name === "@/components/ui/native-select") return { NativeSelect: element("select"), NativeSelectOption: element("option") };
    if (name === "@/components/ui/textarea") return { Textarea: element("textarea") };
    if (name === "@/hooks/use-api") return { useApi: (path: string) => ({ data: responses[path], loading: !responses[path], error: null, reload: () => {} }) };
    if (name === "@/hooks/use-route") return { go: () => {} };
    if (name === "@/lib/api") return { enc: encodeURIComponent, post: async (path: string, body: unknown) => { calls.push({ path, body }); return {}; } };
    if (name === "@/lib/store") return { sessionStore: {}, bumpChange: () => {}, useStore: () => ({ person: { role } }) };
    return requireUi(name);
  },
});
const render = (name: string, props = {}) => {
  actions = [];
  return renderToStaticMarkup(React.createElement(module.exports[name], props));
};
const report = () => ({ templateId: "tpl-1", hash: "same-hash", at: "2026-10-28T06:30:00Z", ok: true,
  steps: ["cli", "credentials", "response", "parse", "errors", "sample"].map((step) => ({ step, ok: true as boolean | "skipped", reason: `server reason ${step}`, ...(step === "sample" ? { detail: "MASKED_SAMPLE" } : {}) })) });
const template = () => ({ id: "tpl-1", sourceId: "source-1", version: 1, hash: "same-hash", status: "applied", approvalId: "card-1",
  spec: { cli: "aws", program: { exe: "aws.exe", prefix: [] }, args: ["logs", "filter-log-events", "--start-time", { slot: "start" }], slots: {}, parse: { mode: "json" }, env: [] },
  test: report(), card: { status: "applied", answer: "approve", identityVerified: true, channel: "web", payload: { check: { ok: true, items: [{ rule: "read-only", ok: true, reason: "server static reason" }] } } } });
const panel = (t: ReturnType<typeof template>, isOwner = true) => render("TemplateVersionPanel", { template: t, isOwner, canTest: true, refresh: () => {} });
const action = (text: string) => {
  const found = actions.find((a) => a.text === text);
  assert.ok(found, `missing action ${text}`);
  return found;
};

test("클라우드별 읽기 전용 역할과 Azure·GCP 의 이 PC 로그인 제약을 안내한다", () => {
  const html = render("ReadOnlyCloudHelp");
  for (const role of ["Log Analytics Reader", "roles/logging.viewer", "CloudWatchLogsReadOnlyAccess", "읽기 서브 계정"]) assert.ok(html.includes(role), role);
  assert.match(html, /Azure·GCP 는 이 PC 에서/);
  assert.match(html, /az login/);
  assert.match(html, /gcloud auth login/);
  assert.match(html, /Orbit 은 클라우드 설정을 바꾸지 않아요/);
});

test("Windows 는 격리 Python 진입점을 안내하고 외부 글꼴·HTML 실행 경로가 없다", () => {
  const html = render("ReadOnlyCloudHelp");
  assert.match(html, /python\.exe -I -m azure\.cli/);
  assert.match(html, /gcloud\.py/);
  assert.match(html, /az\.cmd·gcloud\.cmd 를 실행하지 않아요/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|\beval\(|new Function\(|https:\/\/fonts/);
});

test("기존 관측 주소의 쿼리로 새 화면과 대화를 다시 열고 원천 목록으로 돌아간다", () => {
  const route = parseHash("#/observe?source=source-1&draft=draft-1");
  assert.equal(route.name, "observe");
  assert.equal(route.query.get("source"), "source-1");
  assert.equal(route.query.get("draft"), "draft-1");
  assert.match(read("ui/src/App.tsx"), /ObserveTemplatePage sourceId=\{r\.query\.get\("source"\)!\} draftId=\{r\.query\.get\("draft"\)\}/);
});

test("6단계는 서버 순서·상태·이유·가린 샘플을 그대로 렌더링하고 HTML 글은 실행하지 않는다", () => {
  const r = report();
  r.steps[1]!.ok = false;
  r.steps[1]!.reason = "CLI 로그인 만료 — az login 다시";
  for (const s of r.steps.slice(2)) { s.ok = "skipped"; s.reason = "앞 단계 ② 실패"; }
  r.steps[5]!.detail = '<script>alert("sample")</script>';
  r.ok = false;
  const html = render("TemplateTestResults", { report: r });
  assert.deepEqual([...html.matchAll(/data-step="([^"]+)"/g)].map((m) => m[1]), r.steps.map((s) => s.step));
  assert.equal((html.match(/✓ 통과/g) ?? []).length, 1);
  assert.equal((html.match(/✕ 실패/g) ?? []).length, 1);
  assert.equal((html.match(/skipped · 건너뜀/g) ?? []).length, 4);
  assert.match(html, /CLI 로그인 만료 — az login 다시/);
  assert.equal((html.match(/앞 단계 ② 실패/g) ?? []).length, 4);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("같은 해시·적용된 사람 카드·6단계 전부 통과일 때만 켜기 버튼이 활성화된다", () => {
  panel(template());
  assert.equal(action("켜기").disabled, false);
  const cases: [string, (t: ReturnType<typeof template>) => void][] = [
    ["전체 실패", (t) => { t.test.ok = false; }],
    ["한 단계 실패", (t) => { t.test.steps[2]!.ok = false; }],
    ["한 단계 건너뜀", (t) => { t.test.steps[2]!.ok = "skipped"; }],
    ["6단계 미달", (t) => { t.test.steps.pop(); }],
    ["다른 해시", (t) => { t.test.hash = "other-hash"; }],
    ["다른 틀", (t) => { t.test.templateId = "other-template"; }],
    ["카드 답 접수뿐", (t) => { t.card.status = "answered"; }],
    ["거절 카드", (t) => { t.card.answer = "reject"; }],
    ["신원 미확인", (t) => { t.card.identityVerified = false; }],
    ["메신저", (t) => { t.card.channel = "messenger"; }],
    ["은퇴 버전", (t) => { t.status = "retired"; }],
  ];
  for (const [name, mutate] of cases) {
    const t = template(); mutate(t); panel(t);
    assert.equal(action("켜기").disabled, true, name);
  }
  panel(template(), false);
  assert.equal(action("켜기").disabled, true, "owner 아님");
  const noTest = { ...template(), test: null };
  render("TemplateVersionPanel", { template: noTest, isOwner: true, canTest: true, refresh: () => {} });
  assert.equal(action("켜기").disabled, true, "시험 없음");
});

test("카드 전문·정적 검사와 적용 뒤 결과는 같은 버전 화면에 있고 미적용 카드는 시험을 막는다", async () => {
  const t = template();
  const html = panel(t);
  for (const text of ["aws.exe", "filter-log-events", "⟨start⟩", "same-hash", "server static reason", "MASKED_SAMPLE", "카드 적용 뒤 확인"]) assert.ok(html.includes(text), text);
  assert.match(html, /#\/approvals\/card-1/);
  const read = action("시험 읽기");
  assert.equal(read.disabled, false);
  await read.onAct();
  assert.equal(calls.at(-1)?.path, "/api/observe/templates/tpl-1/test");
  t.card.status = "answered";
  panel(t);
  assert.equal(action("시험 읽기").disabled, true);
});

test("켜기·끄기는 실제 버전 API를 부르고 켜지기 전에는 끄기가 비활성화된다", async () => {
  const t = template(); panel(t);
  assert.equal(action("끄기").disabled, true);
  const enable = action("켜기"); await enable.onAct(enable.freeze!());
  assert.equal(calls.at(-1)?.path, "/api/observe/templates/tpl-1/enable");
  t.status = "enabled"; panel(t);
  assert.equal(action("끄기").disabled, false);
  assert.equal(action("켜기").disabled, true);
  await action("끄기").onAct();
  assert.equal(calls.at(-1)?.path, "/api/observe/templates/tpl-1/disable");
});

test("실제 대화 응답의 질문을 눈에 띄게 그리고 제안·카드 API 연결과 읽기 권한을 유지한다", async () => {
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 원천", connection: { kind: "cli-template", cloud: "aws" } }] };
  responses["/api/observe/sources/source-1/templates"] = { templates: [template()] };
  responses["/api/brains"] = { brains: [{ name: "claude-review", kind: "claude-code", label: "Claude" }, { name: "codex", kind: "codex", label: "Codex" }] };
  responses["/api/observe/template-drafts/draft-1"] = { id: "draft-1", sourceId: "source-1", brain: "claude-review", status: "open", busy: null, proposal: template().spec, check: { ok: true, items: [] }, approvalId: null, chat: [{ role: "assistant", text: "로그 그룹은 무엇인가요?", question: true }] };
  const html = render("ObserveTemplatePage", { sourceId: "source-1", draftId: "draft-1" });
  assert.match(html, /aria-label="AI 질문"/);
  assert.match(html, /로그 그룹은 무엇인가요/);
  assert.equal(action("카드 발급").disabled, false);
  assert.equal(action("새 만들기 대화").disabled, false);
  assert.match(html, /value="codex" disabled=""/);
  await action("카드 발급").onAct();
  assert.equal(calls.at(-1)?.path, "/api/observe/template-drafts/draft-1/propose");
  await action("새 만들기 대화").onAct();
  assert.equal(calls.at(-1)?.path, "/api/observe/sources/source-1/template-drafts");
  assert.equal((calls.at(-1)?.body as { brain: string }).brain, "claude-review");
  role = "viewer";
  render("ObserveTemplatePage", { sourceId: "source-1", draftId: "draft-1" });
  for (const text of ["카드 발급", "새 만들기 대화", "시험 읽기", "켜기", "끄기"]) assert.equal(action(text).disabled, true, text);
  role = "owner";
});

test("fix1 malformed proposal renders a failed check and disables card issuance", () => {
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 원천", connection: { kind: "cli-template", cloud: "aws" } }] };
  responses["/api/observe/sources/source-1/templates"] = { templates: [] };
  responses["/api/brains"] = { brains: [] };
  role = "owner";
  for (const edit of [{ program: {} }, { program: { exe: "aws.exe", prefix: null } }, { args: [null] }]) {
    responses["/api/observe/template-drafts/draft-1"] = { id: "draft-1", sourceId: "source-1", brain: "claude-review", status: "open", busy: null, proposal: { ...template().spec, ...edit }, check: { ok: true, items: [] }, approvalId: null, chat: [] };
    const html = render("ObserveTemplatePage", { sourceId: "source-1", draftId: "draft-1" });
    assert.match(html, /✕.*검사 실패/); assert.equal(action("카드 발급").disabled, true);
  }
});
