// ORB-196 첫 세팅 판정 — ui/src/lib/setup.ts 의 순수 함수를 직접 부른다. 못 읽은 것은 "됨"이 아니다(fail-closed).
import assert from "node:assert/strict";
import test from "node:test";
import * as setup from "../../ui/src/lib/setup.ts";
import type { BrainProbe } from "../../ui/src/lib/types.ts";

const brain = (name: string, over: Record<string, unknown> = {}) => ({ name, kind: "claude-code", label: name, model: null, permission: "workspace-write", timeoutSec: 900, ...over });
const probe = (status: BrainProbe["status"]): BrainProbe => ({ status, checks: [], version: null, at: "" });
/** 이 카드에서 돌린 연결 확인 — 그때 그 두뇌의 인증 지문과 같이. */
const seen = (b: ReturnType<typeof brain>, status: BrainProbe["status"]): setup.SeenProbe => ({ probe: probe(status), auth: setup.authPrint(b as never) });
const project = (repos: number, archived = false) => ({ id: `p${repos}`, archived, repos: Array.from({ length: repos }, () => ({}) as never) });

test("ORB-196-show: 목록을 다 읽었고 에이전트가 하나도 없을 때만 뜬다 — 은퇴한 에이전트도 있음으로 친다", () => {
  assert.equal(setup.showFirstSetup({ ready: true, agents: [] }), true);
  assert.equal(setup.showFirstSetup({ ready: true, agents: [{ status: "active" }] }), false);
  assert.equal(setup.showFirstSetup({ ready: true, agents: [{ status: "retired" }] }), false, "은퇴만 남았다고 다시 뜨면 안 된다");
  assert.equal(setup.showFirstSetup({ ready: false, agents: [] }), false, "목록을 못 읽었으면 띄우지 않는다");
});

test("ORB-196-brain: 두뇌 단계 — 0개는 할 일, 확인 전은 확인 필요, pass·warn 은 됨, 모두 fail 이면 할 일, 오류·모양 깨짐은 확인 필요", () => {
  assert.equal(setup.brainStep(undefined, false, {}).state, "unknown", "아직 읽는 중");
  assert.equal(setup.brainStep({ brains: [] }, true, {}).state, "unknown", "읽기 오류");
  assert.equal(setup.brainStep({ nope: 1 }, false, {}).state, "unknown", "모양 깨짐을 '두뇌 없음'으로 단정하지 않는다");
  assert.equal(setup.brainStep({ brains: [] }, false, {}).state, "todo");
  assert.equal(setup.brainStep({ brains: [brain("old", { unsupported: true })] }, false, {}).state, "todo", "지원 종료 두뇌는 고를 수 없다");
  const [a, b] = [brain("a"), brain("b")];
  const two = { brains: [a, b] };
  assert.equal(setup.brainStep(two, false, {}).state, "unknown", "연결 확인을 안 돌렸으면 됨이 아니다");
  assert.equal(setup.brainStep(two, false, { a: seen(a, "fail") }).state, "unknown", "하나만 fail, 하나는 아직 모름");
  assert.equal(setup.brainStep(two, false, { a: seen(a, "fail"), b: seen(b, "fail") }).state, "todo");
  assert.equal(setup.brainStep(two, false, { a: seen(a, "fail"), b: seen(b, "warn") }).state, "done");
  assert.equal(setup.brainStep(two, false, { b: seen(b, "pass") }).state, "done");
});

test("ORB-196-budget: 예산 단계 — 전체 정책 있으면 됨, 미설정이면 할 일, 못 읽거나 모양이 다르면 확인 필요", () => {
  assert.equal(setup.budgetStep({ unset: { global: false, projects: [] } }, false, 0), "done");
  assert.equal(setup.budgetStep({ unset: { global: true, projects: [] } }, false, 0), "todo", "프로젝트가 없으면 덮인 것이 아니다");
  assert.equal(setup.budgetStep({ unset: { global: true, projects: [{ id: "p" }] } }, false, 1), "todo");
  assert.equal(setup.budgetStep({ unset: { global: true, projects: [] } }, false, 2), "done", "모든 프로젝트가 프로젝트 정책으로 덮였다");
  assert.equal(setup.budgetStep({ unset: { global: false, projects: [] } }, true, 0), "unknown", "읽기 오류는 됨이 아니다");
  assert.equal(setup.budgetStep(undefined, false, 0), "unknown");
  assert.equal(setup.budgetStep({ unset: { global: "no" } }, false, 0), "unknown");
  assert.equal(setup.budgetStep({}, false, 0), "unknown");
});

test("ORB-196-repo: 저장소 단계·첫 프로젝트·에이전트 버튼 조건", () => {
  assert.equal(setup.repoStep([]), "todo");
  assert.equal(setup.repoStep([project(0)]), "todo");
  assert.equal(setup.repoStep([project(1, true)]), "todo", "보관한 프로젝트는 세지 않는다");
  assert.equal(setup.repoStep([project(0), project(1)]), "done");
  assert.equal(setup.firstProjectId([project(0), project(1)]), "p1", "저장소가 붙은 프로젝트를 먼저");
  assert.equal(setup.firstProjectId([project(0)]), "p0");
  assert.equal(setup.firstProjectId([]), null);
  assert.equal(setup.canMakeAgent({ brains: [] }), false);
  assert.equal(setup.canMakeAgent(undefined), false);
  assert.equal(setup.canMakeAgent({ brains: [brain("a")] }), true, "연결 확인 전이어도 고를 두뇌가 있으면 만들 수 있다");
});

test("ORB-196-budget-body: 30 은 칸에 채울 뿐 — 본문은 전체·실행 횟수·하루, 무제한은 명시, 이상한 값은 보내지 않는다", () => {
  assert.equal(setup.BUDGET_DEFAULT_LIMIT, "30");
  assert.deepEqual(setup.budgetBody("30", false), { scope: "global", metric: "runs", window: "day", limit: "30" });
  assert.deepEqual(setup.budgetBody(" 7 ", false), { scope: "global", metric: "runs", window: "day", limit: "7" });
  assert.deepEqual(setup.budgetBody("0", false), { scope: "global", metric: "runs", window: "day", limit: "0" });
  assert.deepEqual(setup.budgetBody("", true), { scope: "global", metric: "runs", window: "day", unlimited: true });
  for (const bad of ["", " ", "-1", "1.5", "abc", "1e3", "9999999999"]) assert.equal(setup.budgetBody(bad, false), null, bad);
});

test("ORB-196-unset: 예산 미설정 막힘 판정 — run outcome 과 맡기기 응답 hold 둘 다", () => {
  assert.equal(setup.isBudgetUnset("admission:BUDGET_UNSET"), true);
  assert.equal(setup.isBudgetUnset("BUDGET_UNSET: 예산 미설정 — 한도를 정하거나 무제한을 명시하세요"), true);
  for (const v of ["admission:BUDGET_HARD", "admission:ESTOP", "BUDGET_UNSETTLED: x", "", null, undefined]) assert.equal(setup.isBudgetUnset(v), false, String(v));
});

test("ORB-196-detect: 감지 응답 읽기·표시 — 모양이 깨지면 null, 찾음·로그인 상태로 나눈다, 연결 본문은 이 PC 로그인·고치기 권한·키 없음", () => {
  assert.equal(setup.readDetected(null), null);
  assert.equal(setup.readDetected({ brains: [{ kind: "hermes", found: true }] }), null);
  assert.equal(setup.readDetected({ brains: [{ kind: "codex", found: "yes" }] }), null);
  const list = setup.readDetected({ brains: [
    { kind: "claude-code", found: true, login: { status: "logged-in", authMethod: "claude.ai" } },
    { kind: "codex", found: true, login: { status: "weird", authMethod: 3 } },
  ] });
  assert.ok(list);
  assert.deepEqual(list.map(setup.detectView), ["ready", "unknown"]);
  assert.equal(setup.detectView({ kind: "codex", found: true, login: { status: "logged-out", authMethod: null } }), "login");
  assert.equal(setup.detectView({ kind: "codex", found: false, login: null }), "missing");
  const body = setup.firstBrainBody("claude-code", ["claude"]);
  assert.equal(body.kind, "claude-code");
  assert.equal(body.permission, "workspace-write");
  assert.deepEqual(body.auth, { mode: "cli-login" });
  assert.deepEqual(body.envAllow, []);
  assert.equal(body.name, "claude-2", "있는 이름을 피한다(같은 이름 POST 는 고치기)");
  assert.ok(!JSON.stringify(body).toLowerCase().includes("key\":"), "키 값 칸이 없다");
});

test("ORB-196-R1: 연결 확인 뒤 인증 설정이 바뀌면 옛 pass 로 '됨'이 아니다 — 지문이 같을 때만 됨", () => {
  const before = brain("k", { auth: { mode: "vault-key" }, keyPresent: true });
  const pass = { k: seen(before, "pass") };
  assert.equal(setup.brainStep({ brains: [before] }, false, pass).state, "done", "지문이 같으면 됨");
  const keyGone = brain("k", { auth: { mode: "vault-key" }, keyPresent: false });
  assert.equal(setup.brainStep({ brains: [keyGone] }, false, pass).state, "unknown", "키를 지웠는데 옛 pass 로 됨");
  assert.equal(setup.probeFor(keyGone as never, pass), undefined);
  const modeChanged = brain("k", { auth: { mode: "env", env: "ANTHROPIC_API_KEY" }, keyPresent: true });
  assert.equal(setup.brainStep({ brains: [modeChanged] }, false, pass).state, "unknown", "로그인 방식이 바뀌었는데 옛 pass 로 됨");
  const envChanged = brain("k", { auth: { mode: "vault-key" }, keyPresent: true, envAllow: ["EXTRA"] });
  assert.equal(setup.brainStep({ brains: [envChanged] }, false, pass).state, "unknown", "넘기는 환경 이름이 바뀌었는데 옛 pass 로 됨");
});

test("ORB-196-R2: 지문은 두뇌 객체 전체 — options.keyEnv 만 바뀌어도·모델만 바뀌어도 '됨'이 아니고, 아무것도 안 바뀌면 됨", () => {
  const before = brain("k", { auth: { mode: "vault-key" }, keyPresent: true, options: { keyEnv: "ANTHROPIC_API_KEY", api: "anthropic" } });
  const pass = { k: seen(before, "pass") };
  assert.equal(setup.brainStep({ brains: [before] }, false, pass).state, "done", "아무것도 안 바뀌면 됨");
  const sameReordered = { options: { api: "anthropic", keyEnv: "ANTHROPIC_API_KEY" }, keyPresent: true, auth: { mode: "vault-key" }, timeoutSec: 900, permission: "workspace-write", model: null, label: "k", kind: "claude-code", name: "k" };
  assert.equal(setup.brainStep({ brains: [sameReordered] }, false, pass).state, "done", "키 순서만 다른 같은 객체는 같은 지문");
  const keyEnv = brain("k", { auth: { mode: "vault-key" }, keyPresent: true, options: { keyEnv: "OTHER_KEY", api: "anthropic" } });
  assert.equal(setup.brainStep({ brains: [keyEnv] }, false, pass).state, "unknown", "options.keyEnv 가 바뀌었는데 옛 pass 로 됨");
  const model = brain("k", { auth: { mode: "vault-key" }, keyPresent: true, options: { keyEnv: "ANTHROPIC_API_KEY", api: "anthropic" }, model: "other-model" });
  assert.equal(setup.brainStep({ brains: [model] }, false, pass).state, "unknown", "모델이 바뀌었는데 옛 pass 로 됨");
});

test("ORB-196-R1: 목록 이름은 성공적으로 읽었을 때만 — 읽는 중·오류·모양 이상은 null, 누르는 순간 같은 이름이면 만들지 않는다", () => {
  assert.equal(setup.brainNames(undefined, false), null);
  assert.equal(setup.brainNames({ brains: [] }, true), null);
  assert.equal(setup.brainNames({ nope: 1 }, false), null);
  assert.deepEqual(setup.brainNames({ brains: [brain("a")] }, false), ["a"]);
  assert.deepEqual(setup.connectBody("claude-code", null, { brains: [] }), { error: setup.LIST_UNREAD });
  assert.deepEqual(setup.connectBody("claude-code", [], null), { error: setup.LIST_UNREAD });
  assert.deepEqual(setup.connectBody("claude-code", [], { brains: [brain("claude")] }), { error: setup.NAME_TAKEN });
  const ok = setup.connectBody("claude-code", [], { brains: [] });
  assert.ok("body" in ok && ok.body.name === "claude");
  assert.equal("body" in ok && ok.body.createOnly, true, "R2: 만들기만 요청");
});
