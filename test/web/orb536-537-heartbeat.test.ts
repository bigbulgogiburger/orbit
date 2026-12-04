// ORB-536 · ORB-537 하트비트 화면 - R3(#536-3) 위임 결과 candidate 깨움 줄 · R5(#536-5) 맨 위 띠의 ESTOP 원문 표지 · R19(#537-9) 지난 시작 카드 깨움.
// 실제 화면 소스(heartbeat.tsx · lib/pickup.ts · 공용 common.tsx)를 esbuild + node:vm 으로 그리고, 네트워크 · 디렉터리만 대역이다.
import assert from "node:assert/strict";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { src } from "./home-render.ts";
import { APPROVALS_LIST_DEFAULT_LIMIT } from "../../src/approvals/approvals.ts";
import { APPROVALS_LIST_LIMIT, PROPOSED_CLOSED_TEXT, PROPOSED_UNKNOWN_TEXT, proposedWake, startCardNow, wakeLine } from "../../ui/src/lib/pickup.ts";
import { SHARED_STATUS, STATE, type StateMeta } from "../../ui/src/lib/labels.ts";

const now = Date.parse("2026-12-05T00:00:00Z");
const project = {
  id: "p", name: "프로젝트", lead: { id: "a", name: "테스트 담당" }, repos: 0, watchBranches: [] as string[],
  currentRun: null, strikes: 0, cooldownUntil: null, lastWakeAt: null, dockerEngine: true,
  unattended: { ok: true, isolated: true, allowLocal: false, reason: "" },
};
const wake = { id: "w", work: "pickup", source: "timer", trigger: "auto", status: "done", outcome: "proposed", error: null, reason: "이슈 가져오기: 위임할 일", coalesced: 0, at: new Date(now).toISOString(), projectId: "p", agentId: "a", runId: null as string | null, skipReason: null, attempt: 1, target: { workItemId: "wi1", workVersion: 3, pickupVersion: 3 } as Record<string, unknown> };
const estopOff = { on: false, broken: false, at: null, by: null, reason: null, problem: null };
let overview: Record<string, unknown> = { estop: estopOff, tick: { running: false, intervalSec: null, nextAt: null, last: null }, projects: [project], wakes: [] };
const card = (patch: Record<string, unknown> = {}) => ({ id: "apr-1", kind: "delegate-start", subjectKey: "wi1", status: "open", payload: { agentId: "a", workItemId: "wi1", workVersion: 3 }, ...patch });
// 디렉터리 대역 - 시험마다 열린·답한 카드 목록과 그 목록을 읽었는지(countReady.approvals)를 바꾼다
let dir: Record<string, unknown> = {};
const setDir = (approvals: unknown[], ready: boolean) => {
  dir = { ready: true, projects: [project], projectOf: () => project, agentOf: () => project.lead, moodOf: () => "idle", approvals, countReady: { attention: true, approvals: ready, work: true, agents: true } };
};
setDir([], true);
const render = activityRender(now, {
  source: src("pages/heartbeat.tsx") + '\nexport { WakeRow };\nexport { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
  wrapper: "TooltipProvider",
  mocks: {
    "@/hooks/use-api": { useApi: (p: string) => ({ data: p === "/api/heartbeat" ? overview : { routines: [] }, reload() {} }), useNow: () => now },
    "@/hooks/use-activity": { useActivity: () => ({ connected: true, runs: [] }) },
    "@/hooks/use-directory": { useDir: () => dir },
    "@/hooks/use-permit": { usePermit: () => ({ projectsFor: () => [project], why: () => null }) },
    "@/lib/store": { useStore: () => ({ person: { id: "person-me", role: "owner" } }) },
  },
});

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const badge = ({ sym, text }: StateMeta) => new RegExp(`${esc(sym)}</span>.*?${esc(text)}`);

// 되돌릴 한 곳: ui/src/lib/pickup.ts 의 PICKUP 표 `candidate: "변경이 준비됐어요",` 줄을 지운다 → '다른 결과' 로 돌아가 빨개진다.
test("R03- #536-3 위임 결과 candidate 깨움 줄은 '변경이 준비됐어요'(이슈 화면과 같은 말)이고 '다른 결과'가 없다 - 원값은 줄 끝 코드 표지 하나", () => {
  const line = wakeLine({ status: "done", work: "pickup", outcome: "candidate", error: null, projectId: "p", target: { workItemId: "wi1", workVersion: 3 } });
  assert.equal(line.text, "변경이 준비됐어요");
  assert.equal(line.code, "candidate", "원값은 코드 표지로만 남는다");
  assert.equal(line.state, "done");
  assert.doesNotMatch(line.text ?? "", /다른 결과|candidate/);
  // 이슈 화면의 같은 결과 글과 글자까지 같다(같은 상태는 화면마다 같은 이름)
  assert.match(src("pages/work.tsx"), /candidate: "변경이 준비됐어요",/);
  const html = render("WakeRow", { w: { ...wake, outcome: "candidate", runId: "run-delegated" } });
  assert.match(html, /변경이 준비됐어요/);
  assert.doesNotMatch(html, /다른 결과/);
  assert.equal((html.match(/>candidate</g) ?? []).length, 1, "원값 candidate 는 줄 끝 코드 표지 한 번만");
  assert.match(html, new RegExp(`<span[^>]*class="[^"]*font-mono[^"]*">candidate</span>`));
  assert.match(html, badge(STATE.succeeded!));
});

// 되돌릴 한 곳: ui/src/pages/heartbeat.tsx 맨 위 StatusStrip 의 `table={TICK_STATE}` 뒤에 `code={o.estop.on ? "ESTOP" : null}` 를 다시 단다 → 띠에 ESTOP 표지가 생겨 빨개진다.
test("R05- #536-5 하트비트 맨 위 상태 띠에 'ESTOP' 원문 표지가 없다 - 상태 표지가 이미 '모두 멈춤'을 말한다(#327 규칙)", () => {
  overview = { ...overview, estop: { on: true, broken: false, brokenId: null, at: new Date(now).toISOString(), by: null, reason: null, problem: null } }; // by 를 비워 Actor(dir.actor)를 그리지 않는다 - 띠 표지와 무관
  try {
    const html = render("HeartbeatPage", {});
    assert.match(html, /모두 멈춤/, "상태 표지가 모두 멈춤을 말하지 않는다");
    assert.match(html, /다음 확인: 멈춤 중/);
    assert.doesNotMatch(html, /ESTOP/, "모두 멈춤 중 화면에 ESTOP 원문이 보인다");
    assert.doesNotMatch(html, /title="원인 코드 - 문의할 때 알려 주세요"[^>]*>ESTOP</);
  } finally {
    overview = { ...overview, estop: estopOff };
  }
  assert.doesNotMatch(src("pages/heartbeat.tsx"), /code=\{o\.estop\.on \? "ESTOP" : null\}/);
});

// 되돌릴 한 곳(순수): ui/src/lib/pickup.ts startCardNow 의 마지막 `return "closed";` 를 `return "open";` 으로 → (c)(d)(g) 가 빨개진다.
test("R19- #537-9 startCardNow: 같은 이슈 · 같은 판의 시작 카드가 열림 · 답함 목록에 있을 때만 대기, 없으면 닫힘, 목록을 못 읽었거나 대조할 수 없으면 모름", () => {
  const t = { workItemId: "wi1", workVersion: 3 };
  assert.equal(startCardNow(t, [card()], true), "open", "(a) 열린 카드");
  assert.equal(startCardNow(t, [card({ status: "answered" })], true), "answered", "(b) 답한 카드");
  assert.equal(startCardNow(t, [card({ payload: { workVersion: 4 } })], true), "closed", "(c) 새 판의 열린 카드가 옛 깨움을 되살리지 않는다");
  assert.equal(startCardNow(t, [], true), "closed", "(d) 완전한 목록에 없음 = 닫힘");
  assert.equal(startCardNow(t, [card()], false), "unknown", "(e) 목록을 못 읽었거나 낡았으면 모름");
  assert.equal(startCardNow(t, [], false), "unknown", "(e') 빈 목록이어도 읽기 전이면 모름");
  assert.equal(startCardNow({ workItemId: "wi1" }, [card()], true), "unknown", "(f) 깨움에 판이 없으면 대조할 수 없다");
  assert.equal(startCardNow(null, [card()], true), "unknown", "(f') 깨움에 이슈가 없으면 대조할 수 없다");
  assert.equal(startCardNow(t, [card({ kind: "unattended-local" }), card({ subjectKey: "wi2" })], true), "closed", "(g) 다른 종류 · 다른 이슈 카드는 이 깨움의 카드가 아니다");
  // 답한 카드는 판이 달라도 새 발급이 그 카드를 그대로 돌려준다(src/approvals/approvals.ts issueApproval) - 평온을 단정하지 않는다
  assert.equal(startCardNow(t, [card({ status: "answered", payload: { workVersion: 2 } })], true), "unknown", "(h) 같은 이슈 다른 판의 답한 카드");
  const base = wakeLine({ status: "done", work: "pickup", outcome: "proposed", error: null, projectId: "p", target: t });
  assert.equal(proposedWake(base, "open").state, "proposed");
  assert.equal(proposedWake(base, "open").text, "시작 카드를 냈어요 - 결정을 기다려요");
  assert.equal(proposedWake(base, "answered").state, "proposed");
  assert.deepEqual(proposedWake(base, "closed"), { ...base, state: "proposedClosed", text: PROPOSED_CLOSED_TEXT, link: { text: "이슈 보기", href: "#/work/wi1" } });
  assert.equal(PROPOSED_CLOSED_TEXT, "시작 카드를 냈어요 - 지금은 결정을 기다리지 않아요");
  const unknown = proposedWake(base, "unknown");
  assert.equal(unknown.state, "proposedUnknown");
  assert.equal(unknown.text, PROPOSED_UNKNOWN_TEXT);
  assert.doesNotMatch(unknown.text ?? "", /결정을 기다려요|기다리지 않아요/, "모름은 대기도 평온도 말하지 않는다");
});

// 되돌릴 한 곳(렌더): ui/src/pages/heartbeat.tsx WakeRow 의 `line = proposedWake(line, startCardNow(w.target, dir.approvals, dir.countReady.approvals))` 를 `line.state = "proposed"` 로 → 닫힌 카드 깨움이 '◆ 결정 대기'로 돌아와 빨개진다.
test("R19- #537-9 하트비트 「최근 깨움」 시작 카드 줄: 열린 카드면 ◆ 결정 대기, 목록에 없으면 조용한 표지 + '지금은 결정을 기다리지 않아요' + 「이슈 보기」, 못 읽었으면 중립", () => {
  try {
    setDir([card()], true);
    const open = render("WakeRow", { w: wake });
    assert.match(open, badge(SHARED_STATUS.open));
    assert.match(open, /시작 카드를 냈어요 - 결정을 기다려요/);
    assert.match(open, />시작 카드 보기</);

    setDir([card({ status: "answered" })], true);
    assert.match(render("WakeRow", { w: wake }), badge(SHARED_STATUS.open), "답한 카드도 목록에 있으면 결정 대기(D19)");

    // 카드가 만료 · 적용 · 거절돼 열린 · 답한 목록에서 빠졌다(같은 이슈의 새 판 카드만 남음)
    setDir([card({ id: "apr-2", payload: { workVersion: 4 } })], true);
    const closed = render("WakeRow", { w: wake });
    assert.doesNotMatch(closed, /결정 대기/, "닫힌 카드인데 결정 대기로 보인다");
    assert.doesNotMatch(closed, /결정을 기다려요/);
    assert.match(closed, /시작 카드를 냈어요 - 지금은 결정을 기다리지 않아요/);
    assert.match(closed, />이슈 보기</);
    assert.match(closed, /href="#\/work\/wi1"/);
    assert.doesNotMatch(closed, />시작 카드 보기</);
    // 조용한 표지 - 하트비트 소스에는 `sym: "-"` 를 두지 않는다(bm-w7-fixes), 확인 전(○)과도 다른 기호
    assert.match(closed, badge({ sym: "⊣", text: "지난 일", tone: "muted" }), "조용한 표지가 없다");    assert.doesNotMatch(closed, badge(STATE.succeeded!), "지난 카드를 성공으로 보인다");
    assert.doesNotMatch(closed, />proposed</, "원값 proposed 표지가 생겼다");

    // 목록을 아직 못 읽었다 - 대기도 평온도 말하지 않는다
    setDir([], false);
    const unknown = render("WakeRow", { w: wake });
    assert.doesNotMatch(unknown, /결정 대기|결정을 기다려요/);
    assert.doesNotMatch(unknown, /기다리지 않아요/);
    assert.doesNotMatch(unknown, badge(STATE.succeeded!));
    assert.doesNotMatch(unknown, /지난 일/);
    assert.match(unknown, /시작 카드를 냈어요/);
    assert.match(unknown, /○<\/span>.*?확인 전/);
  } finally {
    setDir([], true);
  }
});

test("R19- 목록이 서버 상한(최신 200건)만큼 차 있으면 못 찾은 시작 카드는 잘려 나간 것일 수 있어 모름 - 덜 차 있으면 닫힘", () => {
  const t = { workItemId: "wi1", workVersion: 3 };
  const others = (n: number) => Array.from({ length: n }, (_, i) => card({ subjectKey: `other-${i}` }));
  assert.equal(APPROVALS_LIST_LIMIT, APPROVALS_LIST_DEFAULT_LIMIT, "화면 상한이 서버 listApprovals 의 기본 상한과 다르다");
  assert.equal(startCardNow(t, others(199), true), "closed", "상한 아래에서 없으면 닫힘");
  assert.equal(startCardNow(t, others(200), true), "unknown", "잘렸을 수 있는 목록에서 못 찾은 카드를 닫힘으로 단정한다");
  assert.equal(startCardNow(t, [...others(200), card()], true), "open", "목록에 있으면 상한과 상관없이 그 상태");
});
