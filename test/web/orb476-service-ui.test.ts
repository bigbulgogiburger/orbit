// #476 화면(D9 · R12 · R13 · R14 · R20 · R21) - 프로젝트 화면 서비스 표(빈 상태 예시 · 배포 대상 링크 · 문제 줄) · 저장소 담당 고르기 ·
// 모니터링 소스의 서비스(저장소) 표시와 고르기 · 연결 마법사의 서비스 칸(첫 읽기 전에 저장). 순수 함수는 직접, 화면은 esbuild + node:vm 으로 그린다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import {
  SERVICE_EXAMPLE, SERVICE_NONE, listText, serviceLabel, serviceOptions, servicesEmpty, shortCommit, showServicePicker, type ServiceRow,
} from "../../ui/src/lib/observe-service.ts";
import { parseServiceFile } from "../../src/org/service-map.ts";
import { bannedHits } from "../helpers/voice.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const PAY = "a".repeat(40);
const ORDER = "b".repeat(40);
const FRONT = "c".repeat(40);
const repos = [{ rootCommit: PAY, name: "pay" }, { rootCommit: ORDER, name: "order" }];
const row = (root: string, repoName: string, extra: Partial<ServiceRow> = {}): ServiceRow =>
  ({ root, repoName, branch: "main", commit: "1234567890abcdef1234567890abcdef12345678", service: null, problem: null, ...extra });
const rows: ServiceRow[] = [
  row(PAY, "pay", { service: { name: "결제", provides: ["pay-api"], consumes: ["user-api"], deployTarget: "결제 운영" }, deployTargetId: "dpt-pay" }),
  row(ORDER, "order", { service: { name: "주문", provides: [], consumes: ["pay-api"], deployTarget: "주문 운영" } }),
  row(FRONT, "front", { problem: "서비스 지도 파일이 JSON 이 아니에요. 파일 모양을 확인해 주세요" }),
];

test("D9 순수 함수: 고르기 글 「<서비스> (<저장소>)」 · 「정하지 않음」 맨 앞 · 빠진 저장소 표시 · 저장소 하나면 칸 숨김", () => {
  assert.equal(serviceLabel(repos[0]!, rows), "결제 (pay)");
  assert.equal(serviceLabel(repos[0]!, null), "pay");
  assert.equal(serviceLabel({ rootCommit: FRONT, name: "front" }, rows), "front");
  assert.deepEqual(serviceOptions(repos, rows), [["", SERVICE_NONE], [PAY, "결제 (pay)"], [ORDER, "주문 (order)"]]);
  assert.deepEqual(serviceOptions(repos, rows, "d".repeat(40)).at(-1), ["d".repeat(40), "프로젝트에서 빠진 저장소"]);
  assert.equal(serviceOptions(repos, rows, PAY).length, 3, "있는 저장소를 두 번 넣었다");
  assert.deepEqual([showServicePicker(1), showServicePicker(1, PAY), showServicePicker(2), showServicePicker(0)], [false, true, true, false]);
  assert.equal(servicesEmpty([row(PAY, "pay"), row(ORDER, "order")]), true);
  assert.equal(servicesEmpty(rows), false);
  assert.equal(servicesEmpty([row(PAY, "pay", { problem: "x" })]), false, "문제 줄만 있는 표를 빈 표로 봤다");
  assert.deepEqual([shortCommit(null), shortCommit(rows[0]!.commit), listText([]), listText(["a", "b"])], ["-", "1234567", "-", "a, b"]);
});

test("D9 R20 빈 표의 예시 파일은 서버가 그대로 읽는 모양이다(복사해 넣으면 바로 보임)", () => {
  const parsed = parseServiceFile(SERVICE_EXAMPLE);
  assert.deepEqual(Object.keys(parsed), ["name", "provides", "consumes", "deployTarget"]);
});

// ── 그리기 하네스 ──
type Calls = { api: unknown[][]; reads: (string | null)[] };
const part = ({ children, title, description, label }: Record<string, unknown>) => React.createElement("div", {}, title, description, label, children);
const parts = new Proxy({
  Field: ({ label, help, children }: Record<string, unknown>) => React.createElement("div", { "data-field": String(label) }, React.createElement("label", {}, label), children, help ? React.createElement("p", {}, help) : null),
  ActionButton: ({ children, disabled, disabledReason }: Record<string, unknown>) => React.createElement("button", { disabled, "data-why": disabledReason ?? "" }, children),
  StatusStrip: ({ label, children, action }: Record<string, unknown>) => React.createElement("aside", { "data-strip": String(label) }, children, action),
  ListSkeleton: () => React.createElement("p", {}, "skeleton"),
  AgentChip: ({ id }: { id: string }) => React.createElement("span", { "data-agent": id }, id),
  fieldAria: (id: string) => ({ id }),
  ServerChoice: ({ id, label, options, value, help }: { id: string; label: string; options: [string, string][]; value: string; help?: string }) =>
    React.createElement("div", { "data-field": label }, React.createElement("select", { id, value, onChange() {} }, options.map(([v, t]) => React.createElement("option", { key: v, value: v }, t))), help ? React.createElement("p", {}, help) : null),
  ServerInput: ({ label }: { label: string }) => React.createElement("div", { "data-field": label }),
} as Record<string, unknown>, { get: (o, key: string) => o[key] ?? part });

type Dir = { projects: unknown[]; agents: unknown[] };
function load(file: string, data: Record<string, unknown>, calls: Calls, error: unknown = null, dir: Dir = { projects: [], agents: [] }) {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(read(file), { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports, window: { location: { hash: "" } }, requestAnimationFrame() {}, navigator: {},
    require(key: string) {
      if (key === "@/hooks/use-api") return { useNow: Date.now, useApi: (url: string | null) => { calls.reads.push(url); return { reload: () => {}, data: url === null ? undefined : data[url], error: url === null ? null : error }; } };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ ready: true, ...dir, agentOf: () => undefined, projectOf: () => undefined }) };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null, canCreate: () => true, whyCreate: () => null }) };
      if (key === "@/hooks/use-route") return { go: () => {} };
      if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "owner", role: "owner" } }), bumpChange() {}, openCreate() {} };
      if (key === "@/lib/api") return { enc: encodeURIComponent, api: (...args: unknown[]) => { calls.api.push(args); return Promise.resolve({}); }, post: () => Promise.resolve({}), del: () => Promise.resolve({}) };
      if (key.startsWith("@/components/ui/native-select")) return { NativeSelect: (p: Record<string, unknown>) => React.createElement("select", p), NativeSelectOption: (p: Record<string, unknown>) => React.createElement("option", p) };
      if (key.startsWith("@/components/ui/button")) return { Button: ({ children, asChild }: Record<string, unknown>) => asChild ? children : React.createElement("button", {}, children) };
      if (key.startsWith("@/components/") || key.startsWith("@/pages/") || key.startsWith("./")) return parts;
      if (key === "@/lib/deploy-guide") return { deploySettingsHref: (p: string, t: string) => `#/projects/${p}?deploy=target&deployTarget=${t}`, openDeployForm() {} };
      if (key.startsWith("@/lib/")) return req(new URL(`../../ui/src/${key.slice(2)}.ts`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"));
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      return req(key);
    },
  });
  return module.exports;
}
const draw = (file: string, name: string, props: Record<string, unknown>, data: Record<string, unknown>, error: unknown = null, dir?: Dir) => {
  const calls: Calls = { api: [], reads: [] };
  const html = renderToStaticMarkup(React.createElement(load(file, data, calls, error, dir)[name] as never, props));
  return { html, calls };
};
const SERVICES = "/api/projects/p1/services";

test("D9 R12 R20 프로젝트 화면 서비스 표: 서비스 이름 · 저장소 · 제공 · 사용 · 배포 대상 링크(이어진 것만) · 읽은 commit 7자 · 문제 줄(표지와 글)", () => {
  const { html, calls } = draw("pages/projects.tsx", "ServicesSection", { projectId: "p1" }, { [SERVICES]: { services: rows } });
  assert.deepEqual(calls.reads, [SERVICES]);
  assert.match(html, /data-testid="services-table"/);
  for (const text of ["결제", "저장소 pay", "pay-api", "user-api", "주문", "저장소 order", "1234567"]) assert.ok(html.includes(text), text);
  assert.match(html, /<a href="#\/projects\/p1\?deploy=target&amp;deployTarget=dpt-pay"[^>]*>결제 운영<\/a>/, "이어진 배포 대상으로 가는 링크가 없다");
  assert.ok(html.includes("주문 운영") && !/deployTarget=[^"]*">주문 운영/.test(html), "이어지지 않은 대상은 글자 그대로여야 한다");
  assert.match(html, /▲ <\/span>서비스 지도 파일이 JSON 이 아니에요/, "문제 줄에 색 말고 표지가 없다");
  assert.doesNotMatch(html, /services-empty/);
});

test("D9 R20 서비스 표가 비면 예시 파일 · 복사 버튼 · 넣는 법, 읽기에 실패하면 빈 표가 아니라 확인 못 함", () => {
  const empty = draw("pages/projects.tsx", "ServicesSection", { projectId: "p1" }, { [SERVICES]: { services: [row(PAY, "pay"), row(ORDER, "order")] } }).html;
  assert.match(empty, /data-testid="services-empty"/);
  assert.ok(empty.includes(".orbit/service.json"));
  assert.ok(empty.includes("이 파일을 저장소의 기본 branch 에 넣으면 여기에 보여요."));
  assert.ok(empty.includes("&quot;provides&quot;: [&quot;pay-api&quot;]"), "예시 파일이 없다");
  assert.match(empty, /<button>복사<\/button>/);
  const failed = draw("pages/projects.tsx", "ServicesSection", { projectId: "p1" }, {}, new Error("x")).html;
  assert.match(failed, /data-strip="확인 못 함"/);
  assert.doesNotMatch(failed, /services-empty/, "읽기 실패를 빈 표로 그렸다");
  const reading = draw("pages/projects.tsx", "ServicesSection", { projectId: "p1" }, {}).html;
  assert.match(reading, /skeleton/);
});

test("D9 R14 저장소 담당 고르기: 「정하지 않음」 기본 · 같은 프로젝트의 은퇴하지 않은 에이전트 · PATCH repos 에 agentId(비우면 null) · 관리 권한이 없으면 보기만", () => {
  const agents = [{ id: "agt-a", name: "payer", status: "active" }, { id: "agt-r", name: "old", status: "retired" }];
  const p = { id: "p1", repos: [] };
  const r = { rootCommit: PAY, name: "pay", path: "/x", addedAt: "" };
  const unset = draw("pages/projects.tsx", "RepoAgent", { p, r, agents, canManage: true, reload() {} }, {}).html;
  assert.match(unset, /담당 에이전트 <span[^>]*>정하지 않음<\/span>/);
  assert.match(unset, /<option value="" selected="">정하지 않음<\/option><option value="agt-a">payer<\/option><\/select>/, "은퇴한 에이전트를 목록에 넣었거나 기본이 비어 있지 않다");
  const set = draw("pages/projects.tsx", "RepoAgent", { p, r: { ...r, agentId: "agt-a" }, agents, canManage: false, reload() {} }, {}).html;
  assert.match(set, /data-agent="agt-a"/);
  assert.doesNotMatch(set, /<select/, "관리 권한이 없는데 고르기를 그렸다");
  const src = read("pages/projects.tsx");
  assert.match(src, /api\("PATCH", `\/api\/projects\/\$\{enc\(p\.id\)\}\/repos\/\$\{enc\(r\.rootCommit\)\}`, \{ agentId: chosen \|\| null \}\)/);
  assert.match(src, /<RepoAgent key=\{`agent-\$\{\(r as RepoWithAgent\)\.agentId \?\? ""\}`\} p=\{p\} r=\{r\} agents=\{d\.agents\} canManage=\{d\.canManageMembers === true\}/);
  assert.match(src, /\{p\.repos\.length > 0 && <ServicesSection projectId=\{p\.id\} \/>\}/, "프로젝트 화면에 서비스 표를 그리지 않는다");
});

const source = { id: "obs-1", projectId: "p1", agentId: "agt-a", name: "결제 서버", status: "ok", problem: null, lastReadAt: null, pendingHost: null, hostKey: null, connection: { kind: "cloudwatch" } };

test("D9 R21 모니터링 소스 서비스 고르기: 펼쳤을 때만 읽고, 종류와 상관없이 고르기 · 저장 버튼(PUT …/service), 저장소 하나면 칸 대신 한 줄", () => {
  const closed = draw("pages/observe.tsx", "SourceService", { s: source, open: false, reload() {} }, { [SERVICES]: { services: rows } });
  assert.deepEqual([closed.html, closed.calls.reads], ["", [null]], "펼치지 않았는데 서비스 지도를 읽었다");
  const open = draw("pages/observe.tsx", "SourceService", { s: { ...source, repoRoot: ORDER }, open: true, reload() {} }, { [SERVICES]: { services: rows } }).html;
  assert.match(open, /data-field="서비스\(저장소\)"/);
  assert.match(open, /<option value="">정하지 않음<\/option><option value="a{40}">결제 \(pay\)<\/option><option value="b{40}" selected="">주문 \(order\)<\/option><option value="c{40}">front<\/option>/);
  assert.match(open, /<button disabled="" data-why="지금 서비스와 같아요">서비스 저장<\/button>/);
  const single = draw("pages/observe.tsx", "SourceService", { s: source, open: true, reload() {} }, { [SERVICES]: { services: [rows[0]] } }).html;
  assert.doesNotMatch(single, /<select/);
  assert.match(single, /저장소가 하나라 이 소스의 사고는 그 저장소 일로 봐요/);
  const keep = draw("pages/observe.tsx", "SourceService", { s: { ...source, repoRoot: PAY }, open: true, reload() {} }, { [SERVICES]: { services: [rows[0]] } }).html;
  assert.match(keep, /<select/, "저장소가 하나라도 이미 고른 값은 비울 수 있어야 한다");
  const src = read("pages/observe.tsx");
  assert.match(src, /api\("PUT", `\/api\/observe\/sources\/\$\{enc\(s\.id\)\}\/service`, \{ repoRoot: chosen \|\| null \}\)/);
  assert.match(src, /\{isOwner && <SourceService key=\{s\.repoRoot \?\? ""\} s=\{s\} open=\{more\} reload=\{reload\} \/>\}/, "종류와 상관없이(ssh 만이 아니라) 그려야 한다");
});

test("D9 R13 소스 목록 줄에 서비스 저장소가 보이고, 빠진 저장소면 표지와 다음 할 일", () => {
  const src = read("pages/observe.tsx");
  assert.match(src, /\{s\.repoRoot && \(\n\s+<p className=\{LINE\} data-testid="source-service">\n\s+서비스 저장소 \{s\.repoName \?\? <>\n\s+<span aria-hidden="true" className="text-warn">▲ <\/span>\n\s+프로젝트에서 빠진 저장소예요\. 설정에서 다시 골라 주세요\n\s+<\/>\}/);
});

test("D9 R13 연결 마법사: 3단계에 서비스 칸(저장소 둘 이상일 때) · 프로젝트를 바꾸면 비움 · 첫 읽기(PATCH setup) 전에 PUT …/service", () => {
  const src = read("pages/observe-wizard.tsx");
  assert.match(src, /useApi<ServiceList>\(step === 3 && f\.projectId \? `\/api\/projects\/\$\{enc\(f\.projectId\)\}\/services` : null/);
  assert.match(src, /\{serviceShown && select\("service", "서비스\(저장소\)", serviceOptions\(serviceRepos, serviceRows, f\.service\)/);
  assert.match(src, /update\(\{ projectId: value, agentId \}\);\n\s+update\(\{ service: "" \}\)/);
  assert.match(src, /regex: "", service: source\?\.repoRoot \?\? "",/, "이어서 붙이기에서 고른 서비스를 잃는다");
  const put = src.indexOf('sourcePath(id) + "/service"');
  const setup = src.indexOf("setup: { name: f.name!.trim()");
  assert.ok(put > 0 && setup > put, "서비스를 첫 읽기 뒤에 저장한다 - 첫 사고 이슈에 저장소가 붙지 않는다");
});

test("D9 R13 클라우드 소스 만들기(CloudWatch · 명령 템플릿)에도 서비스 칸 - 저장소 둘 이상일 때만, 기본 「정하지 않음」, 만들 때 repoRoot 를 같이 보낸다", () => {
  const dir: Dir = { projects: [{ id: "p1", name: "운영", archived: false }], agents: [{ id: "agt-ops", name: "ops-watch", role: "ops", projectId: "p1", status: "active", holds: [] }] };
  for (const kind of ["cloudwatch", "cli-template"]) {
    const many = draw("pages/observe-cloud-add.tsx", "ObserveCloudAdd", { kind, step: 1 }, { "/api/observe/sources": {}, [SERVICES]: { services: rows } }, null, dir);
    assert.ok(many.calls.reads.includes(SERVICES), `${kind}: 서비스 목록을 읽지 않았다`);
    assert.match(many.html, /data-field="서비스\(저장소\)"><select id="cloud-service"[^>]*><option value="" selected="">정하지 않음<\/option><option value="a{40}">결제 \(pay\)<\/option><option value="b{40}">주문 \(order\)<\/option><option value="c{40}">front<\/option><\/select><p>새 사고 이슈에 이 저장소가 붙어요\. 사고 이슈는 이 저장소의 담당에게 먼저 가요\./, kind);
    const single = draw("pages/observe-cloud-add.tsx", "ObserveCloudAdd", { kind, step: 1 }, { "/api/observe/sources": {}, [SERVICES]: { services: [rows[0]] } }, null, dir).html;
    assert.doesNotMatch(single, /서비스\(저장소\)/, `${kind}: 저장소가 하나인데 칸을 보였다`);
  }
  const login = draw("pages/observe-cloud-add.tsx", "ObserveCloudAdd", { kind: "cloudwatch", step: 2 }, { "/api/observe/sources": {}, [SERVICES]: { services: rows } }, null, dir).calls.reads;
  assert.ok(!login.includes(SERVICES), "로그인 단계에서 서비스 목록을 또 읽었다");
  const src = read("pages/observe-cloud-add.tsx");
  assert.match(src, /errorPattern: f\.regex, autoDiagnose: f\.auto === "on",\n\s+\.\.\.\(f\.service \? \{ repoRoot: f\.service \} : \{\}\),/, "만들 때 고른 서비스를 보내지 않는다");
  assert.match(src, /\{ agent: defaultMonitorAgent\(dir\.agents, value\), service: "" \}/, "프로젝트를 바꿔도 서비스를 비우지 않는다");
});

test("D9 배정 순서 도움말(저장소 담당 먼저)을 세 화면이 같은 글로 쓴다", () => {
  for (const f of ["pages/observe.tsx", "pages/observe-wizard.tsx", "pages/observe-cloud-add.tsx"]) assert.ok((read(f).match(/SERVICE_ROUTE_HELP/g)?.length ?? 0) >= 2, `${f}: 도움말 상수를 가져와 쓰지 않는다`);
  assert.match(read("pages/projects.tsx"), /help=\{REPO_AGENT_HELP\}/);
  for (const f of ["pages/observe.tsx", "pages/observe-wizard.tsx", "pages/projects.tsx", "lib/observe-service.ts"]) assert.doesNotMatch(read(f), /일할 수 없(으면|을 때) (그 저장소의 담당|이 에이전트)/, `${f}: 옛 순서 도움말이 남았다`);
});

test("D9 새 화면 글에 금지 낱말 · 긴 줄표가 없다", () => {
  for (const f of ["lib/observe-service.ts", "pages/projects.tsx", "pages/observe.tsx", "pages/observe-wizard.tsx", "pages/observe-cloud-add.tsx"]) {
    assert.deepEqual(bannedHits(`ui/src/${f}`, read(f)), [], f);
  }
  // 긴 줄표는 새 파일 전체를 본다(고친 세 화면은 허용 목록을 가진 orb432-long-dash 가 본다 - observe.tsx 에는 옛 글 비교용 [—-] 가 있다)
  assert.doesNotMatch(read("lib/observe-service.ts"), /—/);
});
