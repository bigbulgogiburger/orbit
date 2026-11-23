import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brainsLib from "../../ui/src/lib/brains.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as formatLib from "../../ui/src/lib/format.ts";
import * as observeLib from "../../ui/src/lib/observe.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";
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
const toasts: { text: string; tone: string }[] = [];
const copied: string[] = [];
let clipboardFails = false;
let buttons: { label: unknown; onClick: () => Promise<void> }[] = [];
let actions: { text: unknown; disabled: boolean; onAct: (value?: unknown) => Promise<unknown>; freeze?: () => unknown }[] = [];
// 실제 화면 조건을 렌더링한다. 디자인 부품만 단순 HTML 로 바꾼다.
const element = (tag: string) => ({ children, ...props }: Record<string, unknown>) => {
  const { variant: _variant, size: _size, tone: _tone, title, description, ...rest } = props;
  if (tag === "textarea") return React.createElement(tag, rest);
  return React.createElement(tag, rest, title, description, children);
};
const Button = ({ children, onClick, ...rest }: Record<string, unknown>) => {
  buttons.push({ label: rest["aria-label"], onClick: onClick as () => Promise<void> });
  return React.createElement("button", rest, children);
};
const parts = {
  Notice: element("aside"), Section: element("section"), Tone: element("span"), PageHeader: element("header"),
  // ORB-367 공용 칸·지금 상태 줄 — 이름은 label, 상태 줄은 div 로 단순하게
  Field: ({ label, children }: { label: unknown; children: unknown }) => React.createElement("label", {}, label, children),
  StatusStrip: ({ label, children }: { label: unknown; children: unknown }) => React.createElement("div", { role: "status" }, label, children),
  PageSkeleton: () => React.createElement("p", {}, "불러오는 중"),
  EmptyState: ({ title, hint }: { title: string; hint: string }) => React.createElement("p", {}, title, hint),
  ErrorState: ({ error }: { error: Error }) => React.createElement("p", { role: "alert" }, error.message),
  ActionButton: ({ children, disabled, disabledReason, onAct, freeze }: { children: unknown; disabled: boolean; disabledReason?: string | null; onAct: (value?: unknown) => Promise<unknown>; freeze?: () => unknown }) => {
    actions.push({ text: children, disabled, onAct, freeze });
    return React.createElement(React.Fragment, {}, React.createElement("button", { disabled }, children),
      disabled && disabledReason && React.createElement("p", {}, disabledReason));
  },
};
runInNewContext(code, {
  module, exports: module.exports,
  require: (name: string) => {
    if (name === "@/components/common") return parts;
    if (name === "@/lib/brains") return brainsLib;
    if (name === "@/lib/form-why") return formWhy; // ORB-265 꺼진 단추 이유
    if (name === "@/lib/format") return formatLib; // ORB-315 시험 시각 한 꼴
    if (name === "@/lib/permissions") return permissions;
    if (name === "@/lib/observe") return observeLib; // ORB-327 정적 검사 규칙 이름
    if (name === "@/components/ui/native-select") return { NativeSelect: element("select"), NativeSelectOption: element("option") };
    if (name === "@/components/ui/button") return { Button };
    if (name === "@/components/ui/textarea") return { Textarea: element("textarea") };
    if (name === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: (path: string) => ({ data: responses[path], loading: !responses[path], error: null, reload: () => {} }) };
    if (name === "@/hooks/use-route") return { go: () => {} };
    if (name === "@/lib/api") return { enc: encodeURIComponent, post: async (path: string, body: unknown) => { calls.push({ path, body }); return {}; } };
    if (name === "@/lib/store") return { sessionStore: {}, bumpChange: () => {}, useStore: () => ({ person: { role } }), toast: (text: string, tone: string) => { toasts.push({ text, tone }); } };
    return requireUi(name);
  },
  navigator: { clipboard: { writeText: async (text: string) => { if (clipboardFails) throw new Error("denied"); copied.push(text); } } },
});
const render = (name: string, props = {}) => {
  actions = [];
  buttons = [];
  return renderToStaticMarkup(React.createElement(module.exports[name], props));
};
const report = () => ({ templateId: "tpl-1", hash: "same-hash", at: "2026-10-28T06:30:00Z", ok: true,
  steps: ["cli", "credentials", "response", "parse", "errors", "sample"].map((step) => ({ step, ok: true as boolean | "skipped", reason: `server reason ${step}`, ...(step === "sample" ? { detail: "MASKED_SAMPLE" } : {}) })) });
const template = () => ({ id: "tpl-1", sourceId: "source-1", version: 1, hash: "same-hash", status: "applied", approvalId: "card-1",
  spec: { cli: "aws", program: { exe: "aws.exe", prefix: [] }, args: ["logs", "filter-log-events", "--start-time", { slot: "start" }], slots: {}, parse: { mode: "json" }, env: [] },
  test: report(), card: { status: "applied", answer: "approve", identityVerified: true, channel: "web", payload: { check: { ok: true, items: [{ rule: "read-only", ok: true, reason: "server static reason" }] } } } });
const guides = {
  aws: { installUrl: "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html", loginCommand: "aws login", ssoLoginCommand: "aws sso login" },
  az: { installUrl: "https://learn.microsoft.com/cli/azure/install-azure-cli", loginCommand: "az login" },
  gcloud: { installUrl: "https://cloud.google.com/sdk/docs/install", loginCommand: "gcloud auth login" },
};
const cliStatus = (over: Record<string, unknown> = {}) => ({ cli: "aws", state: "missing", path: null, installUrl: guides.aws.installUrl, loginCommand: "aws login --profile dev", loginNeeded: false, message: "aws CLI 를 이 PC 에서 찾지 못했어요", ...over });
const panel = (t: ReturnType<typeof template>, isOwner = true) => render("TemplateVersionPanel", { template: t, blockedByNewerCard: false, isOwner, canTest: true, refresh: () => {} });

test("ORB-352 template page renders healthy sources and warns when invalid sources were skipped", () => {
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "정상 소스", connection: { kind: "cli-template", cloud: "aws" } }], skipped: 1 };
  responses["/api/observe/sources/source-1/templates"] = { templates: [] };
  const html = render("ObserveTemplatePage", { sourceId: "source-1" });
  assert.match(html, /정상 소스/);
  assert.match(html, /설정을 읽지 못한 소스/);
});

test("ORB-352 template page also explains skipped sources when the selected source is absent", () => {
  responses["/api/observe/sources"] = { sources: [], skipped: 1 };
  responses["/api/observe/sources/missing/templates"] = { templates: [] };
  const html = render("ObserveTemplatePage", { sourceId: "missing" });
  assert.match(html, /명령 템플릿 소스를 찾지 못했어요/);
  assert.match(html, /설정을 읽지 못한 소스/);
});

test("fix14-T 닫힌 판 칸은 머리 띠와 같은 상태를 표시하고 새 판을 안내한다", () => {
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 소스", connection: { kind: "cli-template", cloud: "aws" } }] };
  const t = template();
  for (const status of ["applied", "expired", "superseded", "open", "answered"]) {
    responses["/api/observe/sources/source-1/templates"] = { templates: [{ ...t, status: "proposed", test: null, card: { ...t.card, status, answer: "reject" } }] };
    const html = render("ObserveTemplatePage", { sourceId: t.sourceId });
    const version = html.match(/<section>명령 템플릿 v1[\s\S]*?<\/section>/)?.[0];
    assert.ok(version, status);
    assert.match(version, /<button disabled="">시험 읽기<\/button>/, status);
    assert.match(version, /#\/approvals\/card-1/, status);
    if (status === "open" || status === "answered") {
      assert.match(html, /role="status">카드 적용 대기/, status);
      assert.match(version, /명령 템플릿 v1(?:<!-- -->)?카드 적용 대기/, status);
      assert.match(version, /카드에 답하고 적용한 뒤/, status);
    } else {
      assert.match(html, /role="status">카드 닫힘/, status);
      assert.match(version, /명령 템플릿 v1(?:<!-- -->)?카드 닫힘/, status);
      assert.match(version, /새 판을 제안해요/, status);
      assert.doesNotMatch(version, /카드 적용 대기|답하고 적용|카드를 승인·적용/, status);
    }
  }
});

test("fix14-T 더 높은 판에 고정 카드가 있으면 낮은 판의 켜기를 남기고 끈 이유를 표시한다", () => {
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 소스", connection: { kind: "cli-template", cloud: "aws" } }] };
  const t = template();
  const newer = { ...t, id: "tpl-2", version: 2, approvalId: "card-2", status: "proposed", test: null, card: { ...t.card, status: "expired" } };
  for (const next of [newer, { ...newer, approvalId: null, card: null }]) {
    responses["/api/observe/sources/source-1/templates"] = { templates: [next, t] };
    const html = render("ObserveTemplatePage", { sourceId: t.sourceId });
    const older = html.match(/<section>명령 템플릿 v1[\s\S]*?<\/section>/)?.[0];
    assert.ok(older);
    if (next.approvalId) {
      assert.match(older, /<button disabled="">켜기<\/button><p>더 새 (?:고정 )?카드가 있어요<\/p>/);
      // 서버는 낮은 판의 시험 읽기도 같은 신선도 검사로 거절한다 - 단추도 끄고 같은 까닭(RV7)
      assert.match(older, /<button disabled="">시험 읽기<\/button><p>더 새 (?:고정 )?카드가 있어요<\/p>/);
      assert.match(older, /시험 읽기 통과/);
      assert.doesNotMatch(older, /켜기를 눌러야/);
    } else {
      assert.match(older, /<button>켜기<\/button>/);
      assert.match(older, /<button>시험 읽기<\/button>/);
      assert.doesNotMatch(older, /더 새 (?:고정 )?카드가 있어요/);
    }
  }
  // 아직 시험하지 않은 낮은 판: 꺼진 시험 읽기를 누르라고 하지 않는다(RV8)
  // 더 새 판의 카드가 아직 열려 있으면 그 판으로, 닫혔으면(위 newer 는 만료) 새 판 제안으로 안내한다(RV9)
  const v1Of = (newest: unknown) => {
    responses["/api/observe/sources/source-1/templates"] = { templates: [newest, { ...t, test: null }] };
    const html = render("ObserveTemplatePage", { sourceId: t.sourceId }).match(/<section>명령 템플릿 v1[\s\S]*?<\/section>/)?.[0];
    assert.ok(html);
    assert.match(html, /더 새 판의 고정 카드가 있어 이 판은 시험할 수 없어요/);
    assert.doesNotMatch(html, /「시험 읽기」를 누르세요|돌아와 시험 읽기를 누르세요/);
    return html;
  };
  const toOpen = v1Of({ ...newer, card: { ...t.card, status: "open", answer: null } });
  assert.match(toOpen, /더 새 판의 고정 카드가 있어요\. 그 판에서 이어 가요\./);
  const toClosed = v1Of(newer);
  assert.match(toClosed, /더 새 판의 카드도 닫혔어요\. 새 만들기 대화에서 새 판을 제안해요\./);
  assert.doesNotMatch(toClosed, /그 판에서 이어 가요/);
  // 세 판: v2 는 적용됐지만 v3(거절 적용으로 닫힘)에 막혔다 - v1 도 막힌 v2 로 보내지 않고 새 판을 제안한다(RV10)
  const v2 = { ...t, id: "tpl-2", version: 2, approvalId: "card-2", test: null };
  const v3 = { ...t, id: "tpl-3", version: 3, approvalId: "card-3", status: "proposed", test: null, card: { ...t.card, status: "applied", answer: "reject" } };
  responses["/api/observe/sources/source-1/templates"] = { templates: [v3, v2, { ...t, test: null }] };
  const three = render("ObserveTemplatePage", { sourceId: t.sourceId });
  const v1Three = three.match(/<section>명령 템플릿 v1[\s\S]*?<\/section>/)?.[0];
  assert.ok(v1Three);
  assert.match(v1Three, /더 새 판의 카드도 닫혔어요\. 새 만들기 대화에서 새 판을 제안해요\./);
  assert.doesNotMatch(v1Three, /그 판에서 이어 가요/);
  // v3 카드가 아직 열려 있으면 v1 은 이어 갈 곳이 있다(v3)
  responses["/api/observe/sources/source-1/templates"] = { templates: [{ ...v3, card: { ...t.card, status: "open", answer: null } }, v2, { ...t, test: null }] };
  const openTop = render("ObserveTemplatePage", { sourceId: t.sourceId }).match(/<section>명령 템플릿 v1[\s\S]*?<\/section>/)?.[0];
  assert.ok(openTop);
  assert.match(openTop, /더 새 판의 고정 카드가 있어요\. 그 판에서 이어 가요\./);
});

const action = (text: string) => {
  const found = actions.find((a) => a.text === text);
  assert.ok(found, `missing action ${text}`);
  return found;
};

test("클라우드별 읽기 전용 역할과 Azure·GCP 의 이 PC 로그인 제약을 안내한다", () => {
  const html = render("ReadOnlyCloudHelp", { guides });
  for (const role of ["Log Analytics Reader", "roles/logging.viewer", "CloudWatchLogsReadOnlyAccess", "읽기 서브 계정"]) assert.ok(html.includes(role), role);
  assert.match(html, /Azure·GCP 는 이 PC 에서/);
  assert.match(html, /az login/);
  assert.match(html, /gcloud auth login/);
  assert.match(html, /Orbit 은 클라우드 설정을 바꾸지 않아요/);
});

test("Windows 는 격리 Python 진입점을 안내하고 외부 글꼴·HTML 실행 경로가 없다", () => {
  const html = render("ReadOnlyCloudHelp", { platform: "win32" });
  assert.match(html, /python\.exe -I -m azure\.cli/);
  assert.match(html, /gcloud\.py/);
  assert.match(html, /az\.cmd·gcloud\.cmd 를 실행하지 않아요/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|\beval\(|new Function\(|https:\/\/fonts/);
});

test("ORB-315 H-18: 맥·리눅스 데몬(또는 운영체제를 모름)에는 Windows 진입점 안내를 보이지 않는다", () => {
  for (const platform of ["darwin", "linux", undefined]) {
    const html = render("ReadOnlyCloudHelp", { platform });
    assert.doesNotMatch(html, /Windows|python\.exe|gcloud\.py|az\.cmd/, `platform=${String(platform)} 에 Windows 안내가 보인다`);
    assert.match(html, /읽기 전용 역할·로그인 안내/);
  }
});

test("기존 모니터링 주소의 쿼리로 새 화면과 대화를 다시 열고 소스 목록으로 돌아간다", () => {
  const route = parseHash("#/observe?source=source-1&draft=draft-1");
  assert.equal(route.name, "observe");
  assert.equal(route.query.get("source"), "source-1");
  assert.equal(route.query.get("draft"), "draft-1");
  assert.match(read("ui/src/App.tsx"), /ObserveTemplatePage sourceId=\{r\.query\.get\("source"\)!\} draftId=\{r\.query\.get\("draft"\)\}/);
});

test("6단계는 서버 순서·상태·이유·가린 샘플을 그대로 렌더링하고 HTML 글은 실행하지 않는다", () => {
  const r = report();
  r.steps[1]!.ok = false;
  r.steps[1]!.reason = "CLI 로그인 만료 - az login 다시";
  for (const s of r.steps.slice(2)) { s.ok = "skipped"; s.reason = "앞 단계 ② 실패"; }
  r.steps[5]!.detail = '<script>alert("sample")</script>';
  r.ok = false;
  const html = render("TemplateTestResults", { report: r });
  assert.deepEqual([...html.matchAll(/data-step="([^"]+)"/g)].map((m) => m[1]), r.steps.map((s) => s.step));
  assert.equal((html.match(/✓ 통과/g) ?? []).length, 1);
  assert.equal((html.match(/✕ 실패/g) ?? []).length, 1);
  assert.equal((html.match(/↷ 건너뜀/g) ?? []).length, 4);
  assert.doesNotMatch(html, /skipped/, "건너뜀 표지에 영어 원값이 붙었다(ORB-315)");
  assert.match(html, /CLI 로그인 만료 - az login 다시/);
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
    ["다른 템플릿", (t) => { t.test.templateId = "other-template"; }],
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
  render("TemplateVersionPanel", { template: noTest, blockedByNewerCard: false, isOwner: true, canTest: true, refresh: () => {} });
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
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 소스", connection: { kind: "cli-template", cloud: "aws" } }] };
  responses["/api/observe/sources/source-1/templates"] = { templates: [template()] };
  responses["/api/brains"] = { brains: [{ name: "claude-review", kind: "claude-code", label: "Claude" }, { name: "codex", kind: "codex", label: "Codex" }] };
  responses["/api/observe/template-drafts/draft-1"] = { id: "draft-1", sourceId: "source-1", brain: "claude-review", status: "open", busy: null, proposal: template().spec, check: { ok: true, items: [] }, approvalId: null, chat: [{ role: "assistant", text: "로그 그룹은 무엇인가요?", question: true }] };
  const html = render("ObserveTemplatePage", { sourceId: "source-1", draftId: "draft-1" });
  assert.match(html, /aria-label="AI 질문"/);
  assert.match(html, /로그 그룹은 무엇인가요/);
  assert.equal(action("카드 발급").disabled, false);
  assert.equal(action("새 만들기 대화").disabled, false);
  assert.match(html, /value="codex"/);
  assert.doesNotMatch(html, /value="codex" disabled=""/, "ORB-234: Codex 도 템플릿 제안 모델로 고를 수 있다");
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
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 소스", connection: { kind: "cli-template", cloud: "aws" } }] };
  responses["/api/observe/sources/source-1/templates"] = { templates: [] };
  responses["/api/brains"] = { brains: [] };
  role = "owner";
  for (const edit of [{ program: {} }, { program: { exe: "aws.exe", prefix: null } }, { args: [null] }]) {
    responses["/api/observe/template-drafts/draft-1"] = { id: "draft-1", sourceId: "source-1", brain: "claude-review", status: "open", busy: null, proposal: { ...template().spec, ...edit }, check: { ok: true, items: [] }, approvalId: null, chat: [] };
    const html = render("ObserveTemplatePage", { sourceId: "source-1", draftId: "draft-1" });
    assert.match(html, /✕.*검사 실패/); assert.equal(action("카드 발급").disabled, true);
  }
});

test("CliNotice: 없음이면 https 설치 링크·로그인 명령·복사 버튼을 보인다", async () => {
  const html = render("CliNotice", { cli: cliStatus() });
  assert.match(html, /aws CLI 를 이 PC 에서 찾지 못했어요/);
  assert.match(html, /<a href="https:\/\/docs\.aws\.amazon\.com\/cli\/latest\/userguide\/getting-started-install\.html" target="_blank" rel="noreferrer noopener"/);
  assert.match(html, /<code[^>]*>aws login --profile dev<\/code>/);
  assert.match(html, /설치 뒤 로그인/);
  assert.equal(buttons.length, 1);
  await buttons[0]!.onClick();
  assert.equal(copied.at(-1), "aws login --profile dev");
  assert.deepEqual(toasts.at(-1), { text: "복사했어요", tone: "ok" });
  clipboardFails = true;
  await buttons[0]!.onClick();
  clipboardFails = false;
  assert.deepEqual(toasts.at(-1), { text: "복사하지 못했어요", tone: "bad" });
});

test("CliNotice: https 가 아닌 설치 주소는 링크로 만들지 않는다", () => {
  const html = render("CliNotice", { cli: cliStatus({ installUrl: "http://evil.example/x" }) });
  assert.doesNotMatch(html, /<a /);
  assert.match(html, /http:\/\/evil\.example\/x/);
});

test("CliNotice: 로그인 필요면 로그인 명령만, 찾았고 문제 없으면 아무것도 안 그린다", () => {
  const login = render("CliNotice", { cli: cliStatus({ state: "found", path: "C:\\aws.exe", loginNeeded: true, message: "마지막 읽기가 로그인 실패" }) });
  assert.match(login, /마지막 읽기가 로그인 실패/);
  assert.match(login, /<code[^>]*>aws login --profile dev<\/code>/);
  assert.match(login, /다시 로그인/);
  assert.doesNotMatch(login, /<a /);
  assert.equal(buttons.length, 1);
  for (const cli of [cliStatus({ state: "found", loginNeeded: false }), null, undefined]) {
    assert.equal(render("CliNotice", { cli }), "");
  }
});

test("FX14a-5 shows the profile login command when AWS CLI is installed", () => {
  const cli = cliStatus({ state: "found", path: "C:\\aws.exe", loginNeeded: false,
    profileMissing: true, loginCommand: "aws login --profile prod-readonly" });
  const html = render("CliNotice", { cli, said: true });
  assert.match(html, /aws login --profile prod-readonly/);
  assert.doesNotMatch(html, /공식 설치 문서/);
});

test("CliNotice: 알 수 없음은 info 문구만, 키 방식 자격 실패(명령 없음)는 복사 버튼이 없다", () => {
  const unknown = render("CliNotice", { cli: cliStatus({ state: "unknown", message: "템플릿의 python 진입점을 정하면 확인해요" }) });
  assert.match(unknown, /템플릿의 python 진입점을 정하면 확인해요/);
  assert.doesNotMatch(unknown, /<a |<code/);
  assert.equal(buttons.length, 0);
  // Server shape for a rejected vault key: found, no login needed, no command (Codex r1 — must still be visible).
  // An env-key rejection comes with the source's login command (default mode) — the key notice still hides it (Codex delta9).
  const envKeys = render("CliNotice", { cli: cliStatus({ state: "found", loginNeeded: false, keysRejected: true, loginCommand: "aws login", message: "환경변수 키를 확인하세요" }) });
  assert.match(envKeys, /data-cli-notice="keys"/); assert.doesNotMatch(envKeys, /aws login|<code/);
  const keys = render("CliNotice", { cli: cliStatus({ state: "found", loginNeeded: false, keysRejected: true, loginCommand: null, message: "시크릿 저장소 키를 확인하세요" }) });
  assert.match(keys, /시크릿 저장소 키를 확인하세요/); assert.match(keys, /data-cli-notice="keys"/); assert.doesNotMatch(keys, /<code/);
  assert.equal(buttons.length, 0);
});

test("ReadOnlyCloudHelp 는 guides 값으로 로그인 명령을 보이고 guides 가 없으면 명령을 지어내지 않는다", () => {
  const custom = { ...guides, az: { ...guides.az, loginCommand: "az login --from-api" }, gcloud: { ...guides.gcloud, loginCommand: "gcloud auth login --from-api" } };
  const html = render("ReadOnlyCloudHelp", { guides: custom });
  assert.match(html, /<code>az login --from-api<\/code>/);
  assert.match(html, /<code>gcloud auth login --from-api<\/code>/);
  const bare = render("ReadOnlyCloudHelp");
  assert.doesNotMatch(bare, /az login|gcloud auth login|aws login/);
  assert.doesNotMatch(source, /az login|gcloud auth login|aws login/);
  assert.doesNotMatch(read("ui/src/pages/observe.tsx"), /az login|gcloud auth login|aws login/);
});

test("시험 결과: cli-missing 단계 아래에 설치 링크·로그인 명령, login 단계 아래에 로그인 명령만 보인다", () => {
  const r = report();
  r.ok = false;
  r.steps[0] = { ...r.steps[0]!, ok: false, reason: "CLI 실행 파일 또는 python 진입 파일을 못 찾았어요", code: "cli-missing" } as never;
  for (const s of r.steps.slice(1)) { s.ok = "skipped"; s.reason = "앞 단계 ① 실패"; }
  const missing = render("TemplateTestResults", { report: r, guides, cli: "az" });
  assert.match(missing, /https:\/\/learn\.microsoft\.com\/cli\/azure\/install-azure-cli/);
  assert.match(missing, /<code[^>]*>az login<\/code>/);
  assert.equal(buttons.length, 1);
  assert.ok(missing.indexOf("CLI 실행 파일") < missing.indexOf("install-azure-cli"));
  assert.ok(missing.indexOf("install-azure-cli") < missing.indexOf('data-step="credentials"'));
  const l = report();
  l.ok = false;
  l.steps[1] = { ...l.steps[1]!, ok: false, reason: "CLI 로그인이 없거나 만료됐어요", code: "login" } as never;
  const login = render("TemplateTestResults", { report: l, guides, cli: "gcloud" });
  assert.match(login, /<code[^>]*>gcloud auth login<\/code>/);
  assert.doesNotMatch(login, /cloud\.google\.com/);
  assert.equal(buttons.length, 1);
  assert.doesNotMatch(render("TemplateTestResults", { report: report(), guides, cli: "aws" }), /data-cli-notice/);
  const keys = report();
  keys.steps[1] = { ...keys.steps[1]!, ok: false, reason: "시크릿 저장소에 필요한 인증이 없어요" } as never;
  assert.doesNotMatch(render("TemplateTestResults", { report: keys, guides, cli: "aws" }), /data-cli-notice/);
  assert.doesNotMatch(render("TemplateTestResults", { report: r, cli: "az" }), /data-cli-notice/);
  // A rejected vault key (code keys) shows key guidance without any login command (Codex r1).
  const rejected = report(); rejected.ok = false;
  rejected.steps[1] = { ...rejected.steps[1]!, ok: false, reason: "시크릿 저장소의 클라우드 키가 거절됐거나 만료됐어요", code: "keys" } as never;
  const html = render("TemplateTestResults", { report: rejected, guides, cli: "aws" });
  assert.match(html, /data-cli-notice="keys"/); assert.match(html, /시크릿 저장소 키를 확인/);
  assert.doesNotMatch(html, /<code[^>]*>aws login/); assert.equal(buttons.length, 0);
  // A keys source has no login command (server sends null) — a missing CLI still shows the install link only (Codex delta).
  const keyMissing = render("TemplateTestResults", { report: r, guides, cli: "az", sourceLogin: null });
  assert.match(keyMissing, /install-azure-cli/); assert.doesNotMatch(keyMissing, /<code[^>]*>az login/); assert.equal(buttons.length, 0);
});

test("템플릿 화면은 템플릿 API 의 cliGuides 를 버전 패널의 시험 결과까지 전달한다", () => {
  const t = template();
  t.test.ok = false;
  Object.assign(t.test.steps[1]!, { ok: false, code: "login" });
  const direct = render("TemplateVersionPanel", { template: t, blockedByNewerCard: false, isOwner: true, canTest: true, refresh: () => {}, guides });
  assert.match(direct, /<code[^>]*>aws login<\/code>/);
  responses["/api/observe/sources"] = { sources: [{ id: "source-1", name: "시험 소스", connection: { kind: "cli-template", cloud: "aws" } }] };
  responses["/api/observe/sources/source-1/templates"] = { templates: [t], cliGuides: guides };
  responses["/api/brains"] = { brains: [] };
  const page = render("ObserveTemplatePage", { sourceId: "source-1" });
  assert.match(page, /<code[^>]*>aws login<\/code>/);
  assert.match(page, /<code>az login<\/code>/);
});
test("CliNotice: 모름이어도 로그인 필요면 로그인 명령을 숨기지 않는다(Codex 델타)", () => {
  const html = render("CliNotice", { cli: cliStatus({ cli: "az", state: "unknown", path: null, loginCommand: "az login", loginNeeded: true, message: "마지막 읽기·시험이 로그인 실패예요" }) });
  assert.match(html, /data-cli-notice="login"/); assert.match(html, /<code[^>]*>az login<\/code>/);
});
test("시험 결과: SSO 만료(sso) 단계는 SSO 로그인 명령(API 값)만 보이고 일반 로그인 명령은 안 보인다 (Codex 델타10)", () => {
  const r = report(); r.ok = false;
  r.steps[1] = { ...r.steps[1]!, ok: false, reason: "AWS SSO 세션이 만료됐어요", code: "sso" } as never;
  const html = render("TemplateTestResults", { report: r, guides, cli: "aws" });
  assert.match(html, /data-cli-notice="login"/); assert.match(html, /<code[^>]*>aws sso login<\/code>/);
  assert.doesNotMatch(html, /<code[^>]*>aws login<\/code>/);
  // A keys source (server gives null) gets no command at all.
  assert.doesNotMatch(render("TemplateTestResults", { report: r, guides, cli: "aws", sourceLogin: null }), /<code/);
});
