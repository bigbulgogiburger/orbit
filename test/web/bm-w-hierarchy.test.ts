import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as format from "../../ui/src/lib/format.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as pickup from "../../ui/src/lib/pickup.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import { fieldParts } from "../helpers/field-parts.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
const names = new Proxy({}, { get: (_t, k) => k === "__esModule" ? false : String(k) });
const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const nodes = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === "object" && "children" in n ? [n as Node, ...nodes((n as Node).children)] : [];
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" || typeof n === "number" ? String(n) : "";
// ORB-510 R10: 상태 띠는 손글 label 대신 공용 표(state · table)로도 그린다 - 띠에 보이는 상태 글과 색은 그 표의 것이다.
const shown = (strip: Node): { text: string; tone: string } => "state" in strip.props
  ? { text: strip.props.table[strip.props.state].text, tone: strip.props.table[strip.props.state].tone }
  : { text: strip.props.label, tone: strip.props.tone };
function screen(file: string, extra: Record<string, unknown> = {}) {
  const slots: any[] = [];
  let cursor = 0;
  const load = (path: string) => {
    const mod = { exports: {} as Record<string, any> };
    runInNewContext(transformSync(read(path), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
      module: mod, exports: mod.exports, jsx, Fragment: "Fragment", require: resolve,
    });
    return mod.exports;
  };
  function resolve(n: string) {
      if (n in extra) return extra[n];
      if (n === "@/pages/home") return load("pages/home.tsx");
      if (n === "react") return { useState: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === "function" ? v() : v; return [slots[i], (next: unknown) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; }, useEffect() {}, useRef: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; }, useId: () => "field" };
      if (n === "@/components/common") return fieldParts;
      if (n === "@/lib/clarify") return clarify;
      if (n === "@/lib/labels") return labels;
      if (n === "@/lib/format") return format;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/route") return route;
      if (n === "@/lib/run-text") return runText;
      if (n === "@/lib/feed-motion") return feedMotion;
      if (n === "@/lib/decision") return decision;
      if (n === "@/lib/pickup") return pickup;
      if (n === "@/lib/work-title") return workTitle;
      if (n === "@/lib/card-text") return cardText; // ORB-509 R9: 홈 피드 카드 제목(decisionRows)이 startCardTitleView 를 거친다
      if (n === "@/lib/setup") return setup;
      if (n === "@/lib/brains") return brains;
      if (n === "@/lib/confirm") return confirm;
      if (n === "@/hooks/use-mobile") return { useIsNarrow: () => true };
      if (n === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      if (n === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null, estop: {} }) };
      if (n === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (n === "@/hooks/use-directory") return { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ agentOf: () => ({ name: "담당" }), projectOf: () => null, leadOf: () => null, attention: { items: [] }, moodOf: () => "idle", work: [], agents: [], ready: true }) };
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      return names;
  }
  const exports = load(file);
  return (name: string, props: Record<string, unknown>) => { cursor = 0; return exports[name](props) as Node; };
}
const work = { id: "w", title: "막힌 일", projectId: "p", projectName: "프로젝트", status: "blocked", priority: "P1", version: 2, kind: "task", source: "local", createdBy: "system", assigneeAgentId: "agent", body: "본문", goalId: null, blockedBy: { kind: "run", runId: "run" } };
const runs = { runs: [{ id: "run", status: "failed", outcome: "brain:failed", refs: {}, error: null }], startCards: [], queue: [] };
function workScreen(w = work, v: unknown = runs, error: unknown = null, allowed = true) {
  return screen("pages/work.tsx", {
    "@/hooks/use-api": { useApi: (path: string) => ({ data: path.endsWith("/runs") ? v : w, error: path.endsWith("/runs") ? error : null, reload() {} }) },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => allowed ? null : "결정 권한이 없어요" }) },
  })("WorkItemPage", { id: "w" });
}
test("W1 머리 다음 상태 줄에 막힌 이유와 직접 되돌리기가 있고 본문·기록·Grilling·배포가 남는다", () => {
  const all = nodes(workScreen());
  const strip = all.find((n) => n.type === "StatusStrip")!;
  assert.ok(strip, "상태 줄이 없다");
  assert.match(text(strip), /모델이 일을 마치지 못했어요.*할 일.*다시 위임/);
  assert.doesNotMatch(text(strip), /failed/);
  assert.equal(strip.props.code, null, "원인 코드를 보이는 표지로 되풀이하지 않아요");
  const reason = nodes(strip).find(n => n.type === "span" && n.props.title === "failed");
  assert.ok(reason, "문의할 원인 코드는 이유의 풍선말에 남아요");
  assert.match(text(reason), /모델이 일을 마치지 못했어요/);
  assert.ok(nodes(strip.props.action).some((n) => n.type === "ActionButton" && !n.props.disabled));
  assert.ok(all.indexOf(strip) < all.findIndex((n) => n.type === "Section" && n.props.title === "내용"));
  assert.ok(all.some((n) => n.type === "ExistingWorkChat"));
  assert.ok(all.some((n) => n.type === "DeployPanel"));
  assert.equal(all.filter((n) => n.type === "details").some((n) => nodes(n).some((c) => c.type === "DeployPanel")), false);
  assert.ok(all.some((n) => n.type === "details" && nodes(n).some((c) => c.type === "ExistingWorkChat")));
  const denied = nodes(workScreen(work, runs, null, false)).find((n) => n.type === "StatusStrip")!;
  assert.ok(nodes(denied.props.action).some((n) => n.type === "ActionButton" && n.props.disabled));
});
test("W1 모르는 상태·실행 읽기 실패·읽기 전은 확인 못 함이고 후보는 정확한 범위로 바로 간다", () => {
  for (const tree of [workScreen({ ...work, status: "future" }), workScreen(work, undefined, new Error("실패")), workScreen(work, null)]) {
    const strip = nodes(tree).find((n) => n.type === "StatusStrip")!;
    assert.equal(strip.props.label, "확인 못 함");
    assert.equal(strip.props.tone, "warn");
  }
  const v = { ...runs, runs: [{ ...runs.runs[0], status: "succeeded", outcome: "candidate", refs: { commit: "b".repeat(40), base: "a".repeat(40), repoRoot: "root", cardIds: ["card"] } }] };
  const strip = nodes(workScreen({ ...work, status: "in_review" }, v)).find((n) => n.type === "StatusStrip")!;
  const a = nodes(strip.props.action).find((n) => n.type === "a")!;
  assert.equal(a.props.href, `#/projects/p/repos/root?head=${"b".repeat(40)}&base=${"a".repeat(40)}`);
  assert.equal(text(a), "바뀐 내용 보고 정하기");
});
test("W3 blocked의 상태 이름은 기호·색을 유지한 막힘이다", () => {
  assert.deepEqual(labels.WORK.blocked, { sym: "■", text: "막힘", tone: "bad" });
});
test("W2 이슈 목록은 제목·출처·시각을 가진 링크 줄이며 줄 안에 중첩 링크가 없다", () => {
  const row = screen("pages/work.tsx")("Row", { w: work, projectName: "프로젝트" });
  assert.equal(row.type, "ListRow");
  assert.equal(row.props.href, "#/work/w");
  assert.equal(row.props.titleText, work.title);
  assert.equal(nodes(row.props.meta).some((n) => n.type === "AgentChip" || n.type === "a"), false);
  const src = read("pages/work.tsx");
  assert.match(src, /<ListGroup/);
  assert.match(src, /이슈를 만들고, 에이전트에게 위임하고, 진행을 봐요/);
});
const project = { id: "p", name: "프로젝트", mode: "sm", repos: [], watchBranches: ["main"], execLocation: "local", allowUnattendedLocal: false };
test("W4 프로젝트는 결정·이슈·배포·최근 실행 뒤에 설정을 두며 모르는 결정을 0건으로 말하지 않는다", () => {
  for (const attention of [undefined, { items: [{ projectId: "p", kind: "decide", title: "바뀐 내용", why: "검토해 주세요", href: "#/projects/p/repos/r?head=b&base=a" }] }]) {
    const tree = screen("pages/projects.tsx", {
      "@/hooks/use-directory": { useDir: () => ({ attention, moodOf: () => "idle", agentOf: () => undefined, projectOf: () => project, leadOf: () => undefined }) },
      "@/hooks/use-permit": { usePermit: () => ({ person: { id: "owner", role: "owner" }, why: () => null, estop: {} }) },
      "@/hooks/use-api": { useApi: (path: string | null) => ({ data: path === null ? undefined : path.startsWith("/api/deploy") ? { targets: [] } : { project, agents: [], work: [work], runs: [], approvals: [], members: [] }, error: null, reload() {} }) },
    })("ProjectPage", { id: "p" });
    const all = nodes(tree);
    const ix = (title: string) => all.findIndex((n) => n.type === "Section" && n.props.title === title);
    assert.ok(ix("이슈") > all.findIndex((n) => n.type === "ListGroup" && n.props.title === "기다리는 결정"));
    assert.ok(ix("설정") > ix("최근 실행"));
    assert.ok(all.findIndex((n) => n.type === "DeployPanel") > ix("이슈"));
    assert.ok(all.findIndex((n) => n.type === "DeployPanel") < ix("설정"));
    assert.ok(all.some((n) => n.type === "StatusStrip"));
    // 공용 목록을 아직 못 받았으면(오류도 없음) 읽는 중이다 - 0건·없어요로 말하지 않는다. 못 읽었으면 확인 못 함이다
    if (!attention) {
      const strip = all.find((n) => n.type === "StatusStrip")!;
      assert.equal(strip.props.label, "읽는 중");
      assert.equal(strip.props.action, undefined);
      assert.doesNotMatch(text(strip), /없어요|0건/);
      const failed = nodes(screen("pages/projects.tsx", {
        "@/hooks/use-directory": { useDir: () => ({ attention, attentionError: new Error("못 읽음"), moodOf: () => "idle", agentOf: () => undefined }) },
        "@/hooks/use-api": { useApi: (path: string | null) => ({ data: path === null ? undefined : { project, agents: [], work: [work], runs: [], approvals: [], members: [] }, error: null, reload() {} }) },
      })("ProjectPage", { id: "p" })).find((n) => n.type === "StatusStrip")!;
      assert.equal(failed.props.label, "확인 못 함");
      assert.doesNotMatch(text(failed), /없어요|0건/);
    }
    else {
      const group = all.find((n) => n.type === "ListGroup" && n.props.title === "기다리는 결정")!;
      const shared = nodes(group.children).find((n) => typeof n.type === "function");
      assert.ok(typeof shared?.type === "function");
      const row = nodes(shared.type(shared.props)).find(n => n.props.className === "d-row");
      assert.match(text(row), /바뀐 내용/);
      assert.ok(nodes(row?.children).some(n => n.type === "a" && n.props.href === attention.items[0]!.href));
    }
  }
});
test("W5 프로젝트 목록은 줄 하나에 저장소·담당·열린 이슈와 볼 일을 표시한다", () => {
  const tree = screen("pages/projects.tsx", {
    "@/hooks/use-directory": { useDir: () => ({ ready: true, agents: [], work: [], leadOf: () => null, attention: { items: [{ projectId: "p" }] } }) },
    "@/hooks/use-permit": { usePermit: () => ({ canCreate: () => true, whyCreate: () => null }) },
    "@/hooks/use-api": { useApi: () => ({ data: { projects: [project] }, error: null }) },
  })("ProjectsPage", {});
  const row = nodes(tree).find((n) => n.type === "ListRow")!;
  assert.ok(row);
  assert.equal(row.props.href, "#/projects/p");
  assert.match(text(row.props.badges), /볼 일 1/);
  assert.match(text(row.props.meta), /저장소.*에이전트.*열린 이슈/);
});
test("W6 막 만든 에이전트는 대화와 실행이 설정·접힌 꾸미기보다 먼저 나오고 다음 할 일을 말한다", () => {
  const a = { id: "agent", name: "새 에이전트", role: "developer", projectId: "p", status: "active", holds: [], autoPickup: false, autoStart: false, brain: "model", heartbeatSec: 60 };
  const tree = screen("pages/org.tsx", {
    // ORB-514 R34: 대화로 위임하라는 안내는 결정 권한과 대화 허용(canChat)을 확인한 뒤에만 - 여기는 둘 다 있는 owner
    "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p?.startsWith("/api/clarify") ? { sessions: [], canChat: true } : { agent: a, runs: [], canManageLook: true }, error: null, reload() {} }) },
  })("AgentPage", { id: "agent" });
  const all = nodes(tree);
  const titles = all.filter((n) => n.type === "Section").map((n) => n.props.title);
  assert.ok(titles.indexOf("대화") < titles.indexOf("설정"));
  assert.ok(titles.indexOf("최근 실행") < titles.indexOf("설정"));
  assert.match(text(all.find((n) => n.type === "StatusStrip")), /아직 실행 기록이 없어요.*대화.*위임/);
  assert.ok(all.some((n) => n.type === "details" && nodes(n).some((c) => typeof c.type === "function" && c.type.name === "OrbLookEditor") && !n.props.open));
  assert.equal(titles.filter((t) => t === "설정").length, 1);
});
test("W7 조직도는 작은 접이식 궤도와 촘촘한 조직 줄을 남긴다", () => {
  const tree = screen("pages/org.tsx", {
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: () => null }) },
    "@/hooks/use-api": { useApi: (path: string) => ({ data: path === "/api/org" ? { roots: [{ id: "agent", name: "담당", role: "lead", reports: [] }] } : { brains: [] }, error: null }) },
  })("OrgPage", { presetProject: "" });
  const all = nodes(tree);
  const hero = all.find((n) => n.type === "OrbitHero")!;
  assert.ok(hero);
  assert.ok(hero.props.size <= 200);
  assert.ok(all.some((n) => n.type === "details" && !n.props.open && nodes(n).includes(hero)));
  assert.match(read("pages/org.tsx"), /<ListRow/);
});
test("W8 대화의 답·첫 말·양식 칸에 Field 이름과 전송 중 안내가 있다", () => {
  const chat = read("components/clarify-chat.tsx");
  const workChat = read("components/work-chat.tsx");
  const form = read("components/spec-form.tsx");
  assert.match(chat, /<Field label="답"/);
  assert.match(workChat, /<Field label="첫 말"/);
  assert.match(form, /<Field[\s\S]*label=\{f.label\}/);
  assert.match(workChat, /대화 시작하는 중/);
  assert.match(chat, /\{waiting && \([\s\S]*?\{stage\.text\}/);
  assert.match(read("lib/clarify.ts"), /대화의 현재 단계를 확인하지 못했어요/);
  assert.match(workChat, /바뀐 내용 보기/);
  for (const f of [chat, workChat, form]) assert.doesNotMatch(f, /rounded-(?:2xl|3xl|4xl)/);
});
test("후보의 정확한 저장소·head·base가 있어야 변경 링크를 만들고 모르면 길을 지어내지 않는다", () => {
  const r = { projectId: "p", refs: { repoRoot: "r", commit: "b".repeat(40), base: "a".repeat(40) } };
  assert.equal(pickup.candidateRunHref(r), `#/projects/p/repos/r?head=${r.refs.commit}&base=${r.refs.base}`);
  for (const bad of [{ ...r, projectId: null }, { ...r, refs: {} }, { ...r, refs: { ...r.refs, base: "" } }, { ...r, refs: { ...r.refs, repoRoot: "" } }]) assert.equal(pickup.candidateRunHref(bad), null);
});

test("W1 위임할 에이전트를 바꾸면 머리와 본문 버튼이 같은 선택을 쓰고 이슈 이동에는 남기지 않는다", () => {
  let current = { ...work, status: "todo" };
  const render = screen("pages/work.tsx", { "@/hooks/use-api": { useApi: (p: string) => ({ data: p.endsWith("/runs") ? { runs: [], startCards: [], queue: [] } : current, error: null, reload() {} }) } });
  const first = nodes(render("WorkItemPage", { id: "w" }));
  const box = first.find((n) => typeof n.type === "function" && n.type.name === "DelegateBox")!;
  box.props.onPickAgent("다른 에이전트");
  const second = nodes(render("WorkItemPage", { id: "w" }));
  assert.equal(second.find((n) => typeof n.type === "function" && n.type.name === "DelegateBox")?.props.pickedAgent, "다른 에이전트");
  const strip = second.find((n) => n.type === "StatusStrip")!;
  assert.equal(strip.props.action.props.pickedAgent, "다른 에이전트");
  current = { ...current, id: "다른 이슈" };
  const moved = nodes(render("WorkItemPage", { id: current.id }));
  assert.equal(moved.find((n) => n.type === "StatusStrip")?.props.action.props.pickedAgent, "");
});
test("에이전트 상태 띠: 결정 목록을 읽는 동안은 중립 띠 '읽는 중'이고(노란 '확인 못 함'이 잠깐 뜨지 않는다), 읽기에 실패했을 때만 '확인 못 함'이다", () => {
  const a = { id: "agent", name: "담당", role: "builder", projectId: "p", status: "active", holds: [] as string[], brain: "model" };
  const NOT_READ = Symbol("공용 목록을 아직 못 읽음");
  // 결정 목록은 디렉터리의 것만 본다 - 이 화면이 /api/attention 을 따로 다시 읽으면(한 번에 몇 초) 그동안 띠가 '읽는 중'이었다
  const draw = (dirList: unknown = { items: [] }, agent = a, attentionError: unknown = null, attentionStale = false) => {
    const asked: (string | null)[] = [];
    const render = screen("pages/org.tsx", {
      "@/hooks/use-api": { useApi: (p: string | null) => { asked.push(p); return { data: { agent, runs: [], canManageLook: true }, error: null, reload() {} }; } },
      "@/hooks/use-directory": { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ agentOf: () => ({ name: "담당" }), projectOf: () => null, leadOf: () => null, attention: dirList === NOT_READ ? undefined : dirList, attentionError, attentionStale, moodOf: () => "idle", work: [], agents: [], ready: true }) },
    });
    const strip = nodes(render("AgentPage", { id: "agent" })).find((n) => n.type === "StatusStrip")!;
    assert.equal(asked.includes("/api/attention"), false, "에이전트 상세가 결정 목록을 따로 다시 읽는다");
    return strip;
  };
  // 읽는 중: 공용 목록에 자료도 오류도 아직 없다 - 평온(쉬는 중)도 경고(확인 못 함)도 아니다
  const reading = draw(NOT_READ);
  assert.equal(reading.props.label, "읽는 중");
  assert.equal(reading.props.tone, "muted");
  assert.equal(reading.props.action, undefined);
  assert.doesNotMatch(text(reading), /쉬는 중|실행 기록이 없어요|확인하지 못했어요/);
  // 다 읽혔다: 평온한 말을 할 수 있다 - 화면을 다시 열어도 기다리지 않는다
  assert.equal(shown(draw()).text, "쉬는 중");
  // 읽기에 실패했다(받은 것 없이 실패했든, 보던 목록은 있는데 가장 최근 읽기가 실패했든): 확인 못 함 - 읽는 중이나 평온으로 숨기지 않는다
  for (const strip of [draw(NOT_READ, a, new Error("실패")), draw({ items: [] }, a, null, true)]) {
    assert.equal(strip.props.label, "확인 못 함");
    assert.equal(strip.props.tone, "warn");
    assert.doesNotMatch(text(strip), /쉬는 중|실행 기록이 없어요/);
  }
  // 멈춤 사유가 있으면 읽는 중이어도 그 말이 먼저다(결정 목록과 무관한 사실)
  const held = draw(NOT_READ, { ...a, holds: ["budget:hard-stop"] });
  // 기대 말을 못 박는다 - '확인 못 함'도 tone 이 warn 이라, 아닌 말과 색만 보면 그쪽으로 새도 통과했다(델타 리뷰 TESTS-3)
  // ORB-510 R10: 멈춤 사유가 걸린 에이전트는 공용 표의 '◇ 보류'(warn)
  assert.equal(shown(held).text, "보류");
  assert.equal(shown(held).tone, "warn");
  assert.doesNotMatch(text(held), /확인하지 못했어요|읽는 중/);
});
test("W4·W6 이전 Directory 값이 남아 있어도 결정 재읽기 실패를 평온한 상태로 표시하지 않는다", () => {
  const a = { id: "agent", name: "담당", role: "builder", projectId: "p", status: "active", holds: [], brain: "model" };
  for (const [file, name] of [["pages/projects.tsx", "ProjectPage"], ["pages/org.tsx", "AgentPage"]]) {
    // 보던 목록(빈 목록)은 남아 있고 가장 최근 읽기가 실패했다 - 디렉터리가 attentionStale 로 알린다(화면은 따로 다시 읽지 않는다)
    const draw = (attentionStale: boolean) => {
      const asked: (string | null)[] = [];
      const render = screen(file!, {
        "@/hooks/use-api": { useApi: (p: string | null) => { asked.push(p); return { data: p === null ? undefined : p.startsWith("/api/deploy") ? { targets: [], canApprove: false } : { project, agent: a, agents: [], work: [], runs: [], approvals: [], members: [] }, error: null, reload() {} }; } },
        "@/hooks/use-directory": { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ agentOf: () => ({ name: "담당" }), projectOf: () => null, leadOf: () => null, attention: { items: [] }, attentionError: null, attentionStale, moodOf: () => "idle", work: [], agents: [], ready: true }) },
      });
      const strip = nodes(render(name!, { id: "p" })).find((n) => n.type === "StatusStrip")!;
      assert.equal(asked.includes("/api/attention"), false, file + ": 상세 화면이 결정 목록을 따로 다시 읽는다");
      return strip;
    };
    const strip = draw(true);
    assert.equal(strip.props.label, "확인 못 함");
    assert.equal(strip.props.tone, "warn");
    assert.doesNotMatch(text(strip), /쉬는 중|기다리는 결정이 없/);
    // 음성 대조: 같은 목록인데 재읽기가 실패하지 않았으면 '확인 못 함'이 아니다(늘 경고를 내서 통과하는 것이 아니다)
    assert.notEqual(draw(false).props.label, "확인 못 함", file!);
  }
});
test("W4 배포 입구는 공개 도우미를 한 번 부르고 권한·대상이 모르면 꺼진다", () => {
  let opened = 0;
  for (const canApprove of [true, false, undefined]) {
    const render = screen("pages/projects.tsx", {
      "@/components/deploy": { DeployPanel: "DeployPanel", openDeployForm: () => opened++ },
      "@/hooks/use-permit": { usePermit: () => ({ person: { id: "owner", role: "owner" }, why: () => null, estop: {} }) },
      "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p === null ? undefined : p.startsWith("/api/deploy") ? { targets: [{ id: "target", enabled: true }], canApprove } : { project, agents: [], work: [], runs: [], approvals: [], members: [] }, error: null, reload() {} }) },
    });
    const header = nodes(render("ProjectPage", { id: "p" })).find((n) => n.type === "PageHeader")!;
    const button = nodes(header.props.actions).find((n) => n.type === "Button" && text(n) === "배포")!;
    assert.equal(button.props.disabled, canApprove !== true);
    if (!button.props.disabled) button.props.onClick();
  }
  assert.equal(opened, 1);
});
test("F5 마 머리 「배포」가 대상을 못 읽어 꺼지면 다음 할 일을, 다시 읽는 중이면 읽는 중이라고 말해요", () => {
  const draw = (deploy: Record<string, unknown>) => {
    const render = screen("pages/projects.tsx", {
      "@/components/deploy": { DeployPanel: "DeployPanel", openDeployForm() {} },
      "@/hooks/use-permit": { usePermit: () => ({ person: { id: "owner", role: "owner" }, why: () => null, estop: {} }) },
      "@/hooks/use-api": { useApi: (p: string | null) => p !== null && p.startsWith("/api/deploy")
        ? { data: { targets: [{ id: "target", enabled: true }], canApprove: true }, error: null, reload() {}, ...deploy }
        : { data: p === null ? undefined : { project, agents: [], work: [], runs: [], approvals: [], members: [] }, error: null, reload() {} } },
    });
    const actions = nodes(nodes(render("ProjectPage", { id: "p" })).find((n) => n.type === "PageHeader")!.props.actions);
    return { disabled: actions.find((n) => n.type === "Button" && text(n) === "배포")!.props.disabled, why: actions.find((n) => n.type === "Why")?.props.why };
  };
  const failure = new Error("배포 대상 응답이 늦어요.");
  // #436 · 걷기 8 의 5: 한 번 읽은 목록이 있는 뒤의 실패는 '아직'이 아니라 '다시 읽지 못했어요'
  assert.deepEqual(draw({ error: failure }), { disabled: true, why: "배포 대상을 다시 읽지 못했어요. 아래 배포 대상 칸에서 다시 읽어 주세요." });
  assert.deepEqual(draw({ error: failure, refreshing: true }), { disabled: true, why: "배포 대상을 다시 읽고 있어요." });
  assert.deepEqual(draw({}), { disabled: false, why: null }, "읽은 목록이면 켜져요");
});
test("#436 걷기 8 의 5 · 6 · 8: 목록을 한 번도 못 읽고 끊겨도 꺼진 「배포」와 까닭이 보이고, 다시 읽는 동안에는 열 수 있되 읽는 중이라고 곁에서 말해요", () => {
  const draw = (deploy: Record<string, unknown>) => {
    const render = screen("pages/projects.tsx", {
      "@/components/deploy": { DeployPanel: "DeployPanel", openDeployForm() {} },
      "@/hooks/use-permit": { usePermit: () => ({ person: { id: "owner", role: "owner" }, why: () => null, estop: {} }) },
      "@/hooks/use-api": { useApi: (p: string | null) => p !== null && p.startsWith("/api/deploy")
        ? { data: undefined, error: null, reload() {}, ...deploy }
        : { data: p === null ? undefined : { project, agents: [], work: [], runs: [], approvals: [], members: [] }, error: null, reload() {} } },
    });
    const actions = nodes(nodes(render("ProjectPage", { id: "p" })).find((n) => n.type === "PageHeader")!.props.actions);
    const button = actions.find((n) => n.type === "Button" && text(n) === "배포");
    return { shown: button !== undefined, disabled: button?.props.disabled, why: actions.find((n) => n.type === "Why")?.props.why ?? null };
  };
  const failure = new Error("배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요.");
  // 첫 읽기에서 끊김 - 전에는 버튼도 까닭도 없었어요
  assert.deepEqual(draw({ error: failure }), { shown: true, disabled: true, why: "배포 대상을 읽지 못했어요. 아래 배포 대상 칸에서 다시 읽어 주세요." });
  assert.deepEqual(draw({ error: failure, reading: true, reloading: true }), { shown: true, disabled: true, why: "배포 대상을 다시 읽고 있어요." });
  // 처음 읽는 중에는 아직 그리지 않아요(대상이 없는 프로젝트에서 깜빡이지 않게)
  assert.equal(draw({}).shown, false);
  // 다시 읽는 중: 켜져 있되 곁에 읽는 중
  const listed = { targets: [{ id: "target", enabled: true }], canApprove: true };
  assert.deepEqual(draw({ data: listed, refreshing: true, reading: true }), { shown: true, disabled: false, why: "배포 대상을 다시 읽고 있어요. 끝나야 카드를 받을 수 있어요." });
  assert.deepEqual(draw({ data: listed }), { shown: true, disabled: false, why: null });
});
test("W8 첫 말은 같은 순간 두 번 제출해도 한 번 보내고 실패 뒤 다시 보낼 수 있다", async () => {
  const requests: { reject: (e: Error) => void }[] = [];
  const props = { agentId: "agent", list: { data: { sessions: [], canChat: true }, error: null, reload() {} } };
  const render = screen("components/work-chat.tsx", {
    "@/lib/store": { useStore: () => null, toast() {}, clearChatReturn() {} },
    "@/lib/api": { enc: encodeURIComponent, post: () => new Promise((_resolve, reject) => requests.push({ reject })) },
  });
  let tree = render("AgentWorkChat", props);
  nodes(tree).find((n) => n.type === "Textarea")!.props.onChange({ target: { value: "오류를 고쳐 주세요" } });
  tree = render("AgentWorkChat", props);
  const submit = nodes(tree).find((n) => n.type === "form")!.props.onSubmit;
  submit({ preventDefault() {} }); submit({ preventDefault() {} });
  assert.equal(requests.length, 1);
  assert.match(text(render("AgentWorkChat", props)), /대화 시작하는 중/);
  requests[0]!.reject(new Error("다시 시도해 주세요"));
  await new Promise(setImmediate);
  tree = render("AgentWorkChat", props);
  const retry = nodes(tree).find((n) => n.type === "form")!.props.onSubmit;
  retry({ preventDefault() {} });
  assert.equal(requests.length, 2);
  requests[1]!.reject(new Error("검증 끝"));
  await new Promise(setImmediate);
});
test("W6 카드에 작성자 표시가 없어도 서버가 실어 준 후보 주인(agentId)이면 결정을 기다린다고 말한다 - 실행 목록에 그 후보가 없어도", () => {
  const href = `#/projects/p/repos/r?head=${"b".repeat(40)}&base=${"a".repeat(40)}`;
  const a = { id: "agent", name: "구현", role: "builder", projectId: "p", status: "active", holds: [], brain: "model" };
  const draw = (items: unknown[]) => {
    const tree = screen("pages/org.tsx", {
      "@/hooks/use-directory": { MOOD_TEXT: { waiting: "사람을 기다려요", idle: "쉬는 중" }, useDir: () => ({ attention: { items }, moodOf: () => "idle", projectOf: () => null, work: [] }) },
      // 실행 목록은 비어 있다 - 후보를 만든 실행이 목록 창 밖으로 밀려도 답이 같아야 한다
      "@/hooks/use-api": { useApi: () => ({ data: { agent: a, runs: [], canManageLook: false }, error: null, reload() {} }) },
    })("AgentPage", { id: "agent" });
    return nodes(tree).find((n) => n.type === "StatusStrip")!;
  };
  const strip = draw([{ kind: "decide", href, projectId: "p", agentId: "agent" }]);
  // ORB-510 R10: 사람의 결정을 기다리면 공용 표의 '◆ 결정 대기'
  assert.equal(shown(strip).text, "결정 대기");
  assert.match(text(strip), /결정이나 적용을 기다려요/);
  assert.equal(nodes(strip.props.action).find((n) => n.type === "a")?.props.href, href);
  // 남의 후보의 결정이면 기다린다고 하지 않는다
  assert.notEqual(shown(draw([{ kind: "decide", href, projectId: "p", agentId: "someone-else" }])).text, "결정 대기");
});
