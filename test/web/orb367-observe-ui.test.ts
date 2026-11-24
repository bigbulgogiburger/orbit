// ORB-367 모니터링 화면: 소스 추가 창(필수 칸·미리 고르기) · 소스 요약 줄(만든 이슈·다음 읽기·지금 읽기) · 읽기 결과 글 · 못 읽음의 다음 길 · 칸 이름.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import {
  defaultMonitorAgent, issuesLine, nextReadLine, probeResult, readResultText, sourceBadge, templateStage, unreadableNext,
} from "../../ui/src/lib/observe.ts";
import * as format from "../../ui/src/lib/format.ts";
import { routeAgent } from "../../src/observe/group.ts";
import { createAgent, listAgents } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { connectPasteForTest } from "../helpers/connect-paste.ts";
import { cleanup, memApp } from "./helpers.ts";

test.after(cleanup);

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const connectPaste = connectPasteForTest(req);
const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const project = { id: "p1", name: "운영 프로젝트", archived: false };
const ops = { id: "agt-ops", name: "ops-watch", role: "ops", projectId: "p1", reportsTo: "agt-lead", status: "active", holds: [] };
const base = {
  id: "src-1", projectId: "p1", agentId: "agt-ops", name: "주문 서버", status: "ok", catchingUp: false, problem: null,
  lastReadAt: new Date(Date.now() - 60_000).toISOString(), nextReadAt: new Date(Date.now() + 40_000).toISOString(),
  pendingHost: null, hostKey: { fingerprint: "SHA256:fixture" }, autoDiagnose: false,
  connection: { kind: "ssh", target: { host: "app.internal", port: 22, user: "op" }, log: { kind: "journalctl", service: "app" } },
};

const part = ({ children, title, description }: Record<string, unknown>) => React.createElement("div", {}, title, description, children);
const parts = new Proxy({
  StateBadge: ({ k, table }: { k: string; table: Record<string, { text: string }> }) => React.createElement("span", { "data-badge": k }, table[k]?.text),
  Field: ({ label, help, error, children, required }: Record<string, unknown>) => React.createElement("div", { "data-field": String(label) },
    React.createElement("label", {}, label, required ? " 필수" : ""), children,
    error ? React.createElement("p", { role: "alert" }, error) : help ? React.createElement("p", {}, help) : null),
  Notice: ({ children, action }: Record<string, unknown>) => React.createElement("aside", {}, children, action),
  ActionButton: ({ children, disabled }: Record<string, unknown>) => React.createElement("button", { disabled }, children),
  When: ({ iso }: { iso: string }) => React.createElement("time", {}, iso),
  Why: () => null,
  fieldAria: (id: string) => ({ id }),
} as Record<string, unknown>, { get: (o, key: string) => o[key] ?? part });

type RenderAction = { children: unknown; disabled?: boolean; disabledReason?: string | null; onAct: () => Promise<unknown>; after?: (result: unknown) => void };
function render(file: string, name: string, props: Record<string, unknown>, o: {
  sources?: unknown[]; agents?: unknown[]; projects?: unknown[]; role?: string; states?: unknown[];
  clock?: { useNow: () => number; When: unknown };
  onForm?: (submit: () => void) => void; onPost?: (...args: unknown[]) => unknown;
  onAction?: (action: RenderAction) => void; onReload?: () => void;
} = {}) {
  const module = { exports: {} as Record<string, unknown> };
  let at = 0;
  const extra = name === "AddSource" ? "\nexport { AddSource };" : "";
  runInNewContext(transformSync(read(file) + extra, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports, window: { location: { hash: "" } }, requestAnimationFrame() {},
    require(key: string) {
      if (key === "react") return { ...React, useState: (init: unknown) => {
        const i = at++;
        return [o.states && i in o.states ? o.states[i] : typeof init === "function" ? (init as () => unknown)() : init, (next: unknown) => {
          if (o.onForm && o.states) o.states[i] = typeof next === "function" ? next(o.states[i]) : next;
        }];
      } };
      if (key === "react/jsx-runtime" && o.onForm) {
        const runtime = req(key);
        return { ...runtime, jsxs: (type: unknown, args: { onSubmit?: (event: unknown) => void }, key?: unknown) => {
          if (type === "form" && args.onSubmit) o.onForm!(() => args.onSubmit!({ preventDefault() {} }));
          return runtime.jsxs(type, args, key);
        } };
      }
      if (key === "@/hooks/use-api") return { useNow: o.clock?.useNow ?? Date.now, useApi: (url: string | null) => ({ reload: () => o.onReload?.(), data: url === "/api/observe/sources" ? { sources: o.sources ?? [] } : undefined }) };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: o.projects ?? [project], agents: o.agents ?? [ops], projectOf: () => project }) };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null }) };
      if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "owner", role: o.role ?? "owner" } }), bumpChange() {} };
      if (key === "@/lib/api") return { enc: encodeURIComponent, post: async (...args: unknown[]) => {
        if (!o.onPost) throw new Error("test request");
        return o.onPost(...args);
      } };
      if (key === "@/pages/observe-template") return { CLOUD_NAMES: {}, CLOUD_CLI: {}, CliNotice: () => null, ReadOnlyCloudHelp: () => null, TemplateSourceSummary: () => null };
      if (key === "@/components/connect-paste") return connectPaste;
      if (key === "@/components/observe-metrics") return { defaultMetrics: () => ({}), MetricFields: () => null, MetricSettings: () => null, MetricSummary: () => null };
      if (key === "@/components/common" && (o.clock || o.onAction)) {
        return new Proxy(parts, { get: (p, k) => {
          if (k === "When" && o.clock) return o.clock.When;
          if (k === "ActionButton" && o.onAction) return (action: RenderAction) => {
            o.onAction!(action);
            return React.createElement(Reflect.get(p, k), action);
          };
          return Reflect.get(p, k);
        } });
      }
      if (key.startsWith("@/components/")) return parts;
      if (key.startsWith("@/lib/")) return req(new URL(`../../ui/src/${key.slice(2)}.ts`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"));
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      return req(key);
    },
  });
  return renderToStaticMarkup(React.createElement(module.exports[name] as never, props));
}

test("ORB-367 소스 요약 줄: 상태·이름·대상·마지막 읽기·다음 읽기·만든 이슈 수와 이슈 보기·가장 최근 이슈 제목 링크·지금 읽기", () => {
  const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, issues: { open: 2, latest: { id: "work-9", title: "모니터링: ERROR pay …" } } }] });
  assert.match(html, /data-badge="ok"/);
  assert.match(html, /주문 서버/);
  assert.match(html, /ssh app\.internal/);
  assert.match(html, /마지막으로 읽은 때/);
  assert.match(html, /1분 안에 다시 읽어요/);
  assert.match(html, /만든 이슈: 열린 2건/);
  assert.match(html, /href="#\/work\?project=p1&amp;monitoring=1&amp;sourceId=src-1"[^>]*>이 소스의 이슈 보기</);
  assert.match(html, /href="#\/work\/work-9" title="모니터링: ERROR pay …"/);
  // 지금 읽기는 접힘(설정과 시험) 밖 - 요약 줄에 바로 있다
  const fold = html.indexOf("설정과 시험");
  assert.ok(html.indexOf("지금 읽기") > 0 && html.indexOf("지금 읽기") < fold, "지금 읽기가 접힘 안에 들어갔다");
  // 맨 위 규칙 띠는 없다 - 접힘 안의 설명으로
  assert.ok(html.indexOf("SSH 는 지문을 확인한 서버만 읽어요") > html.indexOf("무엇을 읽고 무엇을 남기나요?"));
});

test("ORB-384 같은 소스 응답에서 시계 틱만으로 다음 읽기와 마지막 읽기 글이 바뀐다", () => {
  let now = Date.now();
  const date = class extends Date { static override now() { return now; } };
  const timers: { tick: () => void; period: number }[] = [];
  const effects: (() => () => void)[] = [];
  let redraws = 0;
  const hooks = {
    useState: (initial: unknown) => [initial, () => { redraws++; }],
    useEffect: (effect: () => () => void) => { effects.push(effect); },
  };
  const load = (file: string, mocks: Record<string, unknown>) => {
    const module = { exports: {} as Record<string, any> };
    runInNewContext(transformSync(read(file), { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
      module, exports: module.exports, Date: date,
      setInterval: (tick: () => void, period: number) => { timers.push({ tick, period }); },
      require: (name: string) => mocks[name] ?? (name === "react/jsx-runtime" ? req(name) : parts),
    });
    return module.exports;
  };
  const { useNow } = load("hooks/use-api.ts", { react: hooks, "@/lib/store": {}, "@/lib/api": {} });
  const wrapper = ({ children }: { children: unknown }) => children;
  const { When } = load("components/common.tsx", {
    react: React, "@/hooks/use-api": { useNow }, "@/lib/format": format,
    "@/components/ui/tooltip": { Tooltip: wrapper, TooltipTrigger: wrapper, TooltipContent: () => null },
    cn: { cn: () => "" },
  });
  const sources = [Object.freeze({
    ...base, lastReadAt: new Date(now - 25_000).toISOString(), nextReadAt: new Date(now + 35_000).toISOString(),
  })];
  const draw = () => render("pages/observe.tsx", "ObservePage", {}, { sources, clock: { useNow, When } });
  const first = draw();
  assert.match(first, /1분 안에 다시 읽어요/);
  assert.match(first, /마지막으로 읽은 때 <time[^>]*>방금<\/time>/);
  const unmount = effects.splice(0).map((mount) => mount());
  try {
    assert.equal(timers.length, 1);
    assert.equal(timers[0]?.period, 30_000);
    now += 30_000;
    timers[0]?.tick();
    assert.equal(redraws, 2, "소스 카드와 상대 시각이 각각 다시 그리기를 요청해야 한다");
    const after = draw();
    assert.match(after, /곧 다시 읽어요/);
    assert.match(after, /마지막으로 읽은 때 <time[^>]*>1분 전<\/time>/);
    assert.doesNotMatch(after, /1분 안에 다시 읽어요|>방금<\/time>/);
  } finally {
    for (const off of unmount) off();
  }
});

test("FX15a-4 새 AWS 소스와 읽은 AWS 소스에도 가린 이름의 이유와 다음 행동을 보여 줘요", () => {
  const problem = "프로필 이름이 비밀처럼 보여 숨겼어요. 올바른 프로필 이름으로 소스를 다시 만들어 주세요";
  const source = { ...base, hostKey: null, problem,
    connection: { kind: "cloudwatch", group: "/app", auth: { kind: "profile", name: "" } } };
  for (const status of ["new", "ok", "unreadable"]) {
    const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...source, status }] });
    assert.ok(html.includes(`<aside>${problem}`), status);
    assert.equal(html.split(problem).length - 1, 1);
    const read = html.indexOf("지금 읽기");
    assert.ok(read > 0 && read < html.indexOf("설정과 시험"));
  }
});

test("ORB-367 만든 이슈 수를 모르면(null·옛 서버) 숫자를 쓰지 않고, 0 이면 없다고만 한다", () => {
  assert.equal(issuesLine(null), "열린 이슈 확인 못 함");
  assert.equal(issuesLine(undefined), null);
  assert.equal(issuesLine({ open: 0, latest: null }), "열린 이슈 없음");
  const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, issues: null }] });
  assert.doesNotMatch(html, /만든 이슈|열린 이슈 없음/);
  assert.match(html, /열린 이슈 확인 못 함/);
});

test("ORB-373 소스의 열린 이슈가 정확히 한 건이면 목록 없이 바로 연다", () => {
  const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, issues: { open: 1, latest: { id: "work-9", title: "모니터링: ERROR" } } }] });
  assert.match(html, /href="#\/work\/work-9"[^>]*>이슈 보기</);
  assert.doesNotMatch(html, /프로젝트 이슈 보기|href="#\/work\?project=p1&amp;monitoring=1"/);
});

test("ORB-367 지금 읽기 결과 글 세 가지 - 서버가 수를 줬을 때만, 못 읽음·옛 서버는 수를 말하지 않는다", () => {
  const went: string[] = [];
  const go = (h: string) => { went.push(h); };
  const made = readResultText({ status: "ok", problem: null, readResult: { created: 2, updated: 0, more: false } }, "#/work?monitoring=1", go);
  // 만든 수는 에러 이슈와 수치 초과 이슈를 함께 센다(서버 madeIds) - '에러 N종'이라 종류를 단정하지 않는다(review2 O1-4).
  assert.equal(made.text, "이슈 2건을 만들었어요");
  assert.doesNotMatch(made.text, /에러/);
  made.action!.run();
  assert.deepEqual(went, ["#/work?monitoring=1"]);
  assert.equal(made.action!.label, "이슈 보기");
  assert.equal(readResultText({ status: "ok", problem: null, readResult: { created: 0, updated: 3, more: false } }, "#", go).text, "이미 있는 이슈 3건에 횟수를 더했어요");
  assert.equal(readResultText({ status: "ok", problem: null, readResult: { created: 1, updated: 1, more: false } }, "#", go).text, "이슈 1건을 만들고, 이미 있는 이슈 1건에 횟수를 더했어요");
  const none = readResultText({ status: "ok", problem: null, readResult: { created: 0, updated: 0, more: false } }, "#", go);
  assert.equal(none.text, "새 에러가 없어요");
  assert.equal(none.action, undefined);
  assert.match(readResultText({ status: "ok", problem: null, readResult: { created: 0, updated: 0, more: true } }, "#", go).text, /밀린 로그를 이어서 읽어요/, "남은 범위가 있으면 '없음'이라 단정하지 않는다");
  // 못 읽음·수 없음(옛 서버)·읽는 중은 수를 말하지 않는다
  assert.doesNotMatch(readResultText({ status: "unreadable", problem: "못 읽음 - 시간 상한" }, "#", go).text, /새 에러가 없어요|0/);
  assert.doesNotMatch(readResultText({ status: "ok", problem: null }, "#", go).text, /새 에러가 없어요/);
  assert.doesNotMatch(readResultText({ status: "ok", problem: null, reading: true, readResult: { created: 0, updated: 0, more: false } }, "#", go).text, /새 에러가 없어요/);
  // 화면이 이 함수로 결과를 말한다
  assert.match(read("pages/observe.tsx"), /: readResultText\(r, issuesHref, \(href\) => \{ window\.location\.hash = href; \}\)\}/);
});

test("ORB-373 지금 읽기로 바뀐 한 건은 실행 응답에 있는 이슈로 간다", () => {
  const went: string[] = [];
  const go = (href: string) => { went.push(href); };
  const scoped = "#/work?project=p1&monitoring=1&sourceId=s1";
  for (const [created, updated] of [[1, 0], [0, 1]] as const) {
    readResultText({ status: "ok", problem: null, readResult: { created, updated, more: false, issueIds: ["work-real"] } }, scoped, go).action?.run();
  }
  readResultText({ status: "ok", problem: null, readResult: { created: 2, updated: 0, more: false, issueIds: ["work-a", "work-b"] } }, scoped, go).action?.run();
  assert.deepEqual(went, ["#/work/work-real", "#/work/work-real", scoped]);
});

test("ORB-367 못 읽음 띠: 이유 + 다음 길 - 다시 하면 풀리는 실패는 다시 읽기, 고쳐야 하는 실패는 그 설정으로", () => {
  assert.deepEqual(unreadableNext("retry", true, true), { hint: "다음 정기 읽기 때 다시 시도해요.", retry: true, open: null });
  assert.equal(unreadableNext("settings", true, true).open, "settings");
  assert.equal(unreadableNext("settings", true, true).retry, false);
  assert.equal(unreadableNext("secrets", true, true).open, "secrets");
  assert.equal(unreadableNext("secrets", false, true).open, null, "전체 owner 가 아니면 고칠 칸을 열지 않는다");
  assert.match(unreadableNext("secrets", false, true).hint, /전체 owner 에게/);
  assert.equal(unreadableNext("connection", true, true).retry, true);
  assert.equal(unreadableNext(null, true, true).retry, true, "모르는 실패(옛 행)는 글 그대로 + 다시 읽기");
  // 연결 설정 칸은 SSH 소스에만 있다 - SSH 가 아닌 소스의 connection·settings 는 모름과 같게(review2 O1-1).
  for (const next of ["connection", "settings", "host-changed"] as const) for (const owner of [true, false]) {
    assert.deepEqual(unreadableNext(next, owner, false), { hint: "", retry: true, open: null }, `SSH 가 아닌 소스 ${next}(owner ${owner})`);
  }
  assert.equal(unreadableNext("secrets", true, false).open, "secrets", "인증 칸은 모든 소스에 있다");
  const retry = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, status: "unreadable", problem: "이 PC 의 임시 폴더를 준비하지 못했어요(바쁠 때 가끔 그래요)", problemNext: "retry" }] });
  assert.match(retry, /data-badge="unreadable"/);
  assert.match(retry, /<aside>이 PC 의 임시 폴더를 준비하지 못했어요\(바쁠 때 가끔 그래요\)(?:<!-- -->)? (?:<!-- -->)?다음 정기 읽기 때 다시 시도해요\./);
  assert.match(retry, /<aside>[\s\S]*지금 다시 읽기[\s\S]*<\/aside>/);
  assert.doesNotMatch(retry, /다시 읽어요<\/span>/, "못 읽음인데 '다음 읽기'를 같이 보였다(상태와 안내가 엇갈림)");
  assert.equal((retry.match(/<aside>/g) ?? []).length, 1, "띠는 하나");
  const fix = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, status: "unreadable", problem: "못 읽음 - sudo 비밀번호가 필요한 서버(NOPASSWD 만 지원)", problemNext: "settings" }] });
  assert.match(fix, /연결 설정을 고쳐 주세요\.[\s\S]*연결 설정 열기/);
  assert.doesNotMatch(fix, /<aside>[\s\S]*지금 다시 읽기[\s\S]*<\/aside>/);
  // CloudWatch 처럼 SSH 가 아닌 소스는 연결 설정 칸이 없다 - 옛 행처럼 settings·connection 이 붙어 와도 열 곳 없는 단추·SSH 용 글을 보이지 않고 다시 읽기만(review2 O1-1).
  const cloud = { ...base, connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/app", pattern: "", auth: { kind: "default" } } };
  for (const problemNext of ["settings", "connection"]) {
    const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...cloud, status: "unreadable", problem: "못 읽음 - 연결·권한·명령·출력 상한을 확인하세요 (종료 코드 254)", problemNext }] });
    assert.match(html, /data-badge="unreadable"/);
    assert.match(html, /<aside>연결·권한·명령·출력 상한을 확인하세요 \(종료 코드 254\)/, `${problemNext}: 이유 글 그대로`);
    assert.match(html, /<aside>[\s\S]*지금 다시 읽기[\s\S]*<\/aside>/, `${problemNext}: 띠에 다시 읽는 길이 남는다`);
    assert.doesNotMatch(html, /연결 설정 열기|연결 설정을 고쳐|서버 주소·사용자·인증|연결 설정 확인을 부탁/, `${problemNext}: SSH 용 길·글`);
  }
});

test("OB1b fingerprint recovery offers a scan only to the owner and reuses the pending-host confirmation", async () => {
  const ownerHint = "받은 지문은 대조용으로만 들어와요. 확인하기 전에는 확인된 지문이 바뀌지 않아요."; // #427 글 다듬기(이유 글을 되풀이하지 않음)
  const viewerHint = "전체 owner 에게 서버 지문 확인을 부탁하세요.";
  assert.deepEqual(unreadableNext("host-changed", true, true), { hint: ownerHint, retry: false, open: null, scanHost: true });
  assert.deepEqual(unreadableNext("host-changed", false, true), { hint: viewerHint, retry: false, open: null });
  const changed = { ...base, status: "unreadable", problem: "못 읽음 - 서버 지문이 확인한 값과 달라요.", problemNext: "host-changed" };
  const afterScan = { ...changed, pendingHost: { fingerprint: "SHA256:replacement" } };
  const actions: RenderAction[] = [];
  const posts: unknown[][] = [];
  let reloads = 0;
  const owner = render("pages/observe.tsx", "ObservePage", {}, {
    sources: [changed], onAction: action => actions.push(action),
    onPost: (...args) => { posts.push(args); return afterScan; }, onReload: () => { reloads++; },
  });
  assert.ok(owner.includes(ownerHint));
  assert.match(owner, /<aside>[\s\S]*<button>지문 다시 받기<\/button>[\s\S]*<\/aside>/);
  assert.doesNotMatch(owner, /지금 다시 읽기|받은 지문:/);
  assert.equal(posts.length, 0, "render must not scan");
  const scan = actions.find(action => action.children === "지문 다시 받기");
  assert.ok(scan);
  scan.after?.(await scan.onAct());
  assert.deepEqual(posts, [["/api/observe/sources/src-1/scan-host"]]);
  assert.equal(reloads, 1);

  for (const role of ["viewer", "approver"]) {
    const other = render("pages/observe.tsx", "ObservePage", {}, { sources: [changed], role });
    assert.ok(other.includes(viewerHint));
    assert.doesNotMatch(other, /지문 다시 받기|지금 다시 읽기/);
  }
  const pending = render("pages/observe.tsx", "ObservePage", {}, { sources: [afterScan] });
  assert.match(pending, /받은 지문:[\s\S]*SHA256:replacement[\s\S]*<button>맞아요, 읽기<\/button>/);
  assert.doesNotMatch(pending, /지문 다시 받기|지금 다시 읽기/);
  const unchanged = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...changed, pendingHost: changed.hostKey }] });
  assert.match(unchanged, /받은 지문이 확인된 지문과 같아요/);
  assert.doesNotMatch(unchanged, /맞아요, 읽기/);
});

test("OB1d RVX MINOR disables the summary read while the SSH fingerprint needs rechecking", () => {
  const changed = { ...base, status: "unreadable", problem: "못 읽음 - 서버 지문이 확인한 값과 달라요.", problemNext: "host-changed" };
  for (const [source, disabled] of [
    [changed, true],
    [{ ...changed, pendingHost: { fingerprint: "SHA256:replacement" } }, true],
    [{ ...changed, pendingHost: changed.hostKey }, false],
    [{ ...changed, problemNext: "connection" }, false],
    [{ ...base, pendingHost: undefined }, false],
    [base, false],
  ] as const) {
    const actions: RenderAction[] = [];
    const html = render("pages/observe.tsx", "ObservePage", {}, { sources: [source], onAction: a => actions.push(a) });
    const read = actions.find(a => a.children === "지금 읽기");
    assert.ok(read);
    assert.equal(read.disabled, disabled);
    assert.equal(read.disabledReason, disabled ? "서버 지문을 먼저 다시 확인해야 해요" : null);
    assert.ok(html.indexOf("지금 읽기") < html.indexOf("설정과 시험"));
  }
});

test("ORB-367 자동 진단 조건은 띠가 아니라 요약 아래 한 줄 - 꺼진 소스에는 경고를 보이지 않는다", () => {
  const off = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, autoDiagnose: false, diagnosisReady: { ok: false, reason: "격리 실행 환경이 없어요" } }] });
  assert.equal((off.match(/<aside>/g) ?? []).length, 0);
  assert.doesNotMatch(off, /격리 실행 환경이 없어요/);
  const on = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, autoDiagnose: true, diagnosisReady: { ok: false, reason: "격리 실행 환경이 없어요" } }] });
  assert.equal((on.match(/<aside>/g) ?? []).length, 0);
  assert.match(on, /지금은 못 돌아요: 격리 실행 환경이 없어요[\s\S]*href="#\/projects\/p1"/);
});

test("ORB-367 다음 읽기 한 줄: 서버 시각이 있고 읽을 수 있을 때만 - 못 읽음·멈춤·쉬는 중·모름은 쓰지 않는다", () => {
  const now = Date.parse("2026-11-19T00:00:00Z");
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "2026-11-19T00:00:40Z" }, now), "1분 안에 다시 읽어요");
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "2026-11-19T00:00:03Z" }, now), "곧 다시 읽어요");
  assert.equal(nextReadLine({ status: "new", nextReadAt: "2026-11-19T00:05:00Z" }, now), "약 5분 뒤 다시 읽어요");
  assert.equal(nextReadLine({ status: "unreadable", nextReadAt: "2026-11-19T00:00:40Z" }, now), null);
  assert.equal(nextReadLine({ status: "stopped", nextReadAt: "2026-11-19T00:00:40Z" }, now), null);
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "2026-11-19T00:00:40Z", readPaused: true }, now), null);
  assert.equal(nextReadLine({ status: "ok", nextReadAt: null }, now), null);
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "엉망" }, now), null);
  assert.equal(sourceBadge({ status: "ok", lastReadAt: "x" }, true), "reading");
  assert.equal(sourceBadge({ status: "ok", lastReadAt: "x", readPaused: true }), "paused");
  assert.equal(sourceBadge({ status: "unreadable", lastReadAt: "x", readPaused: true }), "unreadable", "막힌 것을 쉬는 중으로 가리지 않는다");
  assert.equal(sourceBadge({ status: "stopped", lastReadAt: "x", readPaused: true }), "stopped", "멈춤(모두 멈춤으로 읽기가 막힘)을 쉬는 중으로 가리지 않는다(review2 O1-3)");
});

test("ORB-367 소스 추가: 필수 칸은 '필수' 표시 · 빈 칸 오류는 그 칸 아래 · 프로젝트 전 담당 칸은 꺼지고 이유", () => {
  // useState 차례: open, step, f, metrics, error, fieldError, busy
  const empty = { kind: "ssh", name: "", projectId: "", agentId: "", auto: "off", log: "journalctl", mode: "host", sudo: "off" };
  const html = render("pages/observe.tsx", "AddSource", { done() {}, vault: { ok: true }, onNotice() {} }, {
    projects: [project, { id: "p2", name: "둘째" }], states: [true, 1, empty, {}, "", { name: "소스 이름을 넣어 주세요", agentId: "모니터링 에이전트를 골라 주세요" }],
  });
  assert.match(html, /data-field="소스 이름"><label>소스 이름(?:<!-- -->)? 필수<\/label><div><\/div><p role="alert">소스 이름을 넣어 주세요<\/p>/);
  assert.match(html, /data-field="모니터링 에이전트"><label>모니터링 에이전트(?:<!-- -->)? 필수<\/label>[\s\S]*?<p role="alert">모니터링 에이전트를 골라 주세요<\/p>/);
  assert.match(html, /<li aria-current="step"[^>]*>1(?:<!-- -->)?\/3 (?:<!-- -->)?종류<\/li>/);
  assert.doesNotMatch(html, /비밀 값은 시크릿 저장소에만 보내요/, "부제의 비밀 안내는 3단계 칸 도움말로 옮겼다");
  // 오류가 없으면 프로젝트를 먼저 고르라는 도움말
  const before = render("pages/observe.tsx", "AddSource", { done() {}, vault: { ok: true }, onNotice() {} }, {
    projects: [project, { id: "p2", name: "둘째" }], states: [true, 1, empty, {}, "", {}],
  });
  assert.match(before, /data-field="모니터링 에이전트">[\s\S]*?<p>프로젝트를 먼저 골라 주세요<\/p>/);
  const src = read("pages/observe.tsx");
  assert.match(src, /noValidate/, "브라우저 풍선이 칸 아래 오류보다 먼저 가로채지 않게");
  assert.match(src, /if \(Object\.keys\(empty\)\.length > 0\) return showErrors\(empty\);/);
  assert.match(src, /document\.getElementById\(fid\(first\)\)\?\.focus\(\)/, "첫 빈 칸으로 초점");
  // 지문 칸: 한 줄 전체·여러 줄·고정폭
  assert.match(src, /rows=\{2\}[^>]*className="min-h-0 w-full font-mono/);
});

test("ORB-412 SSH wizard returns to the user field and makes no write for duplicate credentials", () => {
  const password = "fixture-password-as-user";
  const states = [true, 3, { kind: "ssh", projectId: project.id, agentId: ops.id, name: "fixture",
    mode: "host", host: "example.invalid", port: "22", user: password, auth: "password", password,
    log: "journalctl", target: "app", fingerprint: "" }, {}, "", {}, false];
  let submit!: () => void;
  let posts = 0;
  const draw = () => render("pages/observe.tsx", "AddSource", { done() {}, vault: { ok: true }, onNotice() {} },
    { states, onForm: fn => { submit = fn; }, onPost: () => { posts++; } });
  draw();
  submit();
  const html = draw();
  assert.equal(posts, 0);
  assert.equal(states[1], 2);
  assert.equal((states[2] as { user: string }).user, "");
  assert.match(html, /data-field="사용자 이름">[\s\S]*?<p role="alert">사용자 이름과 SSH 비밀번호가 같아요/);
  assert.ok(!html.includes(password));
});

test("ORB-367 담당 미리 고르기: 후보가 하나면 그것, 여럿이면 서버 routeAgent 와 같은 규칙, 못 고르면 비움", () => {
  const app = memApp();
  addPerson(app, { name: "주인" }, "test");
  const p = createProject(app, { name: "규칙" }, "test");
  const lead = createAgent(app, { name: "lead-a", role: "lead", projectId: p.id }, "test");
  createAgent(app, { name: "builder-a", role: "builder", projectId: p.id, reportsTo: lead.id }, "test");
  createAgent(app, { name: "ops-b", role: "ops", projectId: p.id, reportsTo: lead.id }, "test");
  createAgent(app, { name: "ops-a", role: "ops", projectId: p.id, reportsTo: lead.id }, "test");
  const agents = listAgents(app, { projectId: p.id });
  const server = routeAgent(app, p.id).id;
  assert.ok(server);
  assert.equal(defaultMonitorAgent(agents, p.id), server, "화면이 미리 고른 담당 = 서버가 소스 담당 없이 고를 담당");
  assert.equal(defaultMonitorAgent(agents, "other"), "");
  assert.equal(defaultMonitorAgent([{ ...ops, role: "builder", reportsTo: null }], "p1"), "agt-ops", "후보가 하나면 규칙과 상관없이 그것");
  assert.equal(defaultMonitorAgent([{ ...ops, reportsTo: null }, { ...ops, id: "agt-2", reportsTo: null }], "p1"), "", "리드가 없으면 짐작하지 않는다");
  assert.equal(defaultMonitorAgent([ops, { ...ops, id: "agt-2" }, { id: "agt-lead", name: "lead", role: "lead", projectId: "p1", reportsTo: null, status: "paused", holds: [] }], "p1"), "", "멈춘 리드면 비움");
  const src = read("pages/observe.tsx");
  assert.match(src, /change\("agentId", defaultMonitorAgent\(dir\.agents, e\.target\.value\)\);/);
});

test("ORB-367 명령 템플릿 화면의 지금 상태 줄 - 그 판·그 해시의 6단계가 모두 ✓ 일 때만 통과로 말한다", () => {
  const steps = (ok: boolean) => Array.from({ length: 6 }, () => ({ ok }));
  const t = { id: "t1", version: 2, hash: "h", status: "applied", approvalId: null, card: null };
  assert.equal(templateStage([]).label, "템플릿 없음");
  assert.equal(templateStage([{ ...t, status: "proposed", test: null }]).label, "카드 적용 대기");
  assert.equal(templateStage([{ ...t, test: null }]).label, "시험 읽기 대기");
  assert.equal(templateStage([{ ...t, test: { templateId: "t1", hash: "h", ok: true, steps: steps(true) } }]).label, "켜기 대기");
  assert.equal(templateStage([{ ...t, test: { templateId: "t1", hash: "다른", ok: true, steps: steps(true) } }]).label, "시험 읽기 대기", "다른 해시의 통과를 통과로 말하지 않는다");
  assert.equal(templateStage([{ ...t, test: { templateId: "t1", hash: "h", ok: false, steps: steps(false) } }]).label, "시험 읽기 실패");
  assert.equal(templateStage([{ ...t, status: "enabled", test: null }]).tone, "ok");
  const src = read("pages/observe-template.tsx");
  assert.match(src, /<StatusStrip tone=\{stage\.tone\} label=\{stage\.label\}>\{stage\.text\}<\/StatusStrip>/);
  assert.match(src, /<PageHeader title="명령 템플릿" \/>\s*<StatusStrip tone="warn" label="확인 못 함"[\s\S]{0,300}모니터링으로 돌아가기/);
  assert.match(src, />\s*명령 템플릿 소스를 찾지 못했어요\./);
});

test("ORB-367 네 파일의 입력·고르기 칸은 모두 이름이 있다(label-for·fieldAria·aria-label·label 로 감싼 체크 상자)", () => {
  for (const file of ["pages/observe.tsx", "pages/observe-template.tsx", "components/observe-secrets.tsx"]) {
    const src = read(file);
    for (const m of src.matchAll(/<(Input|Textarea|NativeSelect|select|input)\b([^>]*)/g)) {
      const tag = m[2]!;
      if (m[1] === "input") {
        const before = src.slice(Math.max(0, m.index! - 200), m.index!);
        assert.ok(/<label[^>]*>\s*$/.test(before) || /aria-label=/.test(tag), `${file}: 이름 없는 체크 상자 ${tag.slice(0, 60)}`);
        continue;
      }
      assert.ok(/\bid=|fieldAria\(|aria-label=/.test(tag), `${file}: 이름 없는 ${m[1]} ${tag.slice(0, 80)}`);
    }
  }
  // 금지 클래스(디자인 기준)는 네 파일에 없다
  for (const file of ["pages/observe.tsx", "pages/observe-template.tsx", "components/observe-secrets.tsx", "lib/observe.ts"]) {
    assert.doesNotMatch(read(file), /text-\[(9|10|10\.5|11|11\.5)px\]|rounded-(2xl|3xl|4xl|\[2[0-9]px\])|text-brand|bg-brand|\baurora\b|\blift\b|shadow-(soft|lift)|shadow-\[var|page-in|backdrop-blur|font-(bold|extrabold|black)|radial-gradient|linear-gradient/, file);
  }
});

// #427 실서버 · 실제 브라우저로 걸으며 나온 글 다듬기 - 막힘은 그대로, 글만.
test("ORB-427 fingerprint change copy: no repeated guidance, saved and received side by side, non-owners told who confirms", () => {
  const problem = "못 읽음 - 서버 지문이 확인한 값과 달라요. 서버를 다시 설치했거나 열쇠를 바꿨는지 서버 관리자에게 확인하세요. 맞으면 지문을 다시 받아 대조해 주세요.";
  const hint = unreadableNext("host-changed", true, true).hint;
  // 다음 행동 글은 이유 글이 말한 것을 되풀이하지 않는다 - 받은 지문이 어떻게 다뤄지는지만 더한다.
  assert.doesNotMatch(hint, /서버 관리자|다시 받아 대조/);
  assert.match(hint, /대조용으로만[\s\S]*확인하기 전에는 확인된 지문이 바뀌지 않아요/);
  const changed = { ...base, status: "unreadable", problem, problemNext: "host-changed" };
  const owner = render("pages/observe.tsx", "ObservePage", {}, { sources: [changed] });
  assert.equal(owner.split("서버 관리자에게").length - 1, 1, "서버 관리자 안내는 한 번만");

  // 확인된 지문이 있으면 확인된 지문과 받은 지문을 나란히 보여 준다.
  const pending = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...changed, pendingHost: { fingerprint: "SHA256:replacement" } }] });
  assert.match(pending, /서버가 보낸 지문이 확인된 지문과 달라요\. 서버 관리자가 알려준 새 지문과 대조한 뒤 확인하세요\./);
  assert.match(pending, /확인된 지문: [\s\S]*SHA256:fixture[\s\S]*받은 지문: [\s\S]*SHA256:replacement[\s\S]*<button>맞아요, 읽기<\/button>/);
  assert.doesNotMatch(pending, /확인은 전체 owner 가 해요/);
  // 처음 등록(저장 지문 없음)은 받은 지문만.
  const first = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, status: "new", hostKey: null, pendingHost: { fingerprint: "SHA256:first" } }] });
  assert.match(first, /받은 지문:[\s\S]*SHA256:first/);
  assert.doesNotMatch(first, /확인된 지문: |확인된 지문과 달라요/);
  // 확인할 수 없는 사람에게는 누가 확인하는지.
  for (const role of ["viewer", "approver"]) {
    const other = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...changed, pendingHost: { fingerprint: "SHA256:replacement" } }], role });
    assert.match(other, /확인은 전체 owner 가 해요/);
    assert.doesNotMatch(other, /맞아요, 읽기|대조한 뒤 확인하세요/);
    assert.match(other, /서버가 보낸 지문이 확인된 지문과 달라요\./);
    const firstOther = render("pages/observe.tsx", "ObservePage", {}, { sources: [{ ...base, status: "new", hostKey: null, pendingHost: { fingerprint: "SHA256:first" } }], role });
    assert.doesNotMatch(firstOther, /대조한 뒤 확인하세요/);
  }
  // 지금 읽기 이유: 확인할 수 없는 approver 에게는 누가 확인하는지(viewer 는 권한 이유가 먼저).
  for (const [role, why] of [["owner", "서버 지문을 먼저 다시 확인해야 해요"], ["approver", "전체 owner 가 서버 지문을 다시 확인해야 해요"]] as const) {
    const actions: RenderAction[] = [];
    render("pages/observe.tsx", "ObservePage", {}, { sources: [changed], role, onAction: a => actions.push(a) });
    assert.equal(actions.find(a => a.children === "지금 읽기")?.disabledReason, why, role);
  }
  // 결과 줄은 띠의 글을 되풀이하지 않는다 - 지문 바뀜일 때만, 다른 못 읽음은 그대로.
  assert.equal(probeResult({ status: "unreadable", problem, problemNext: "host-changed" }).text, "못 읽음 - 서버 지문이 확인한 값과 달라요. 아래 안내를 봐 주세요");
  assert.equal(probeResult({ status: "unreadable", problem: "못 읽음 - 서버가 이 인증을 받지 않았어요.", problemNext: "connection" }).text, "연결을 확인하지 못했어요 - 못 읽음 - 서버가 이 인증을 받지 않았어요.");
});
