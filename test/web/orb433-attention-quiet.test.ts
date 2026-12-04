// #433 두 번째: 사이드바 · 지금 할 일의 "사람이 볼 것"(GET /api/attention)은 그 목록을 바꿀 수 있는 알림 묶음에만 다시 읽는다.
// attention 한 번 읽기는 저장소마다 카드를 계산한다 - 실행 중 다른 일(기억 · 관측 · 배포 · 창구 …)의 알림마다 읽으면 PC 와 판정 git 이 같이 느려진다.
// 지키는 것: 바꿀 수 있는 주제가 하나라도 섞이거나 모르면(못 읽은 알림 · 모르는 주제 · 묶음 없는 다시 읽기) 읽는다 - 놓치면 "사람이 볼 것" 수가 낡은 채 남는다.
// 조용한 주제 목록은 서버에서 attention 이 읽는 표를 쓰는 코드가 내는 주제와 겹치지 않아야 한다(아래 소스 대조).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hookHarness, loadStore, settle } from "./orb433-signal-harness.ts";

const ATTENTION = "/api/attention";
const WORK = "/api/work"; // 전체 신호로 읽는 다른 화면
const P = "prj-a", Q = "prj-b";
const QUIET = ["activity", "memory", "skill", "clarify", "channel", "goal", "routine", "wake", "exec", "deploy", "observe", "sism"];
/** attention 을 바꿀 수 있는 주제(서버가 내는 주제 가운데 조용하지 않은 것) + 처음 보는 주제. */
const LOUD = ["run", "work", "budget", "approval", "notification", "project", "person", "agent", "heartbeat", "card", "receipt", "review", "merge", "tracker", "brain", "observe.connection", "처음-보는-주제"];

async function world() {
  const h = hookHarness();
  const views = [h.mount(ATTENTION), h.mount(WORK)];
  const draw = () => views.map((v) => v()) as { refreshing: boolean; data?: { v?: string } }[];
  draw();
  for (const r of h.requests) r.resolve({});
  await settle();
  draw();
  /** 묶음 하나를 보내고 다시 그린 뒤, 새로 나간 요청을 풀고 기다린다. 이번에 나간 주소들을 돌려준다. */
  const signal = async (batch?: unknown) => {
    const before = h.requests.length;
    h.bump(batch);
    draw();
    const sent = h.requests.slice(before).map((r) => r.path);
    for (const r of h.requests.slice(before)) r.resolve({});
    await settle();
    draw();
    return sent;
  };
  return { h, draw, signal };
}

test("#433 조용한 주제만 든 알림 묶음에는 attention 을 다시 읽지 않는다 - 다른 화면(전체 신호)은 그대로 읽는다", async () => {
  const { h, signal } = await world();
  const batches: unknown[] = [
    ...QUIET.map((topic) => [{ topic, projectId: P }]),
    ...QUIET.map((topic) => [{ topic, projectId: null }]),
    QUIET.map((topic, i) => ({ topic, projectId: i % 2 === 0 ? P : Q })),
    [{ topic: "activity", projectId: P }, { topic: "memory", projectId: null }, { topic: "observe", projectId: Q }, { topic: "deploy", projectId: P }],
  ];
  for (const b of batches) {
    const sent = await signal(b);
    assert.deepEqual(sent, [WORK], `조용한 묶음 ${JSON.stringify(b)} 에 attention 을 다시 읽었어요`);
  }
  assert.equal(h.of(ATTENTION), 1);
  assert.equal(h.of(WORK), batches.length + 1);
});

test("#433 attention 을 바꿀 수 있는 주제가 하나라도 섞이거나 모르면 다시 읽는다", async () => {
  const { signal } = await world();
  const cases: [string, unknown][] = [
    ...LOUD.map((topic): [string, unknown] => [`${topic} 하나`, [{ topic, projectId: P }]]),
    ...LOUD.map((topic): [string, unknown] => [`조용한 알림 뒤에 섞인 ${topic}(다른 프로젝트)`, [{ topic: "activity", projectId: P }, { topic: "memory", projectId: P }, { topic, projectId: Q }]]),
    ...LOUD.map((topic): [string, unknown] => [`프로젝트 번호 없는 ${topic}`, [{ topic: "observe", projectId: null }, { topic, projectId: null }]]),
    ["못 읽은 알림이 섞인 묶음(main.tsx 가 null 로 넘김)", null],
    ["빈 묶음", []],
    ["모르는 모양의 알림", [{ topic: "memory", projectId: P }, { topic: 3, projectId: P }]],
    ["주제 없는 알림", [{ projectId: P }]],
    ["알림이 아닌 값", [null]],
    ["사람이 누른 새로 읽기 · 화면 동작 뒤(인자 없음)", undefined],
    ["버튼 처리기가 넘긴 엉뚱한 값", { type: "click" }],
  ];
  for (const [what, batch] of cases) {
    const sent = await signal(batch);
    assert.ok(sent.includes(ATTENTION), `${what}: attention 을 다시 읽지 않았어요`);
  }
});

test("#433 읽는 중에 조용한 알림이 와도 그 답을 받고, 닿는 알림이 오면 그 뒤에 시작한 답을 받는다(낡은 수가 남지 않는다)", async () => {
  const { h, draw } = await world();
  let done = h.requests.length;
  const finish = async (value: unknown) => {
    while (done < h.requests.length) { h.requests[done++]!.resolve(value); await settle(); draw(); }
  };
  const attentionReads = () => h.requests.filter((r) => r.path === ATTENTION).length;
  // 닿는 알림으로 읽기가 나간 동안 조용한 알림만 온다 - 새 읽기를 내지 않고 나가 있던 답을 받는다
  h.bump([{ topic: "run", projectId: P }]);
  draw();
  const first = attentionReads();
  h.bump([{ topic: "memory", projectId: P }]);
  draw();
  assert.equal(attentionReads(), first, "조용한 알림에 attention 을 또 읽었어요");
  await finish({ v: "실행 뒤" });
  assert.equal(draw()[0]!.data?.v, "실행 뒤", "조용한 알림 때문에 나가 있던 답을 버렸어요");
  assert.equal(draw()[0]!.refreshing, false);
  // 읽는 중에 닿는 알림(결정 카드)이 온다 - 그 전에 시작한 답은 새것이 아니다. 다시 읽어 그 뒤의 답을 받는다
  h.bump([{ topic: "observe", projectId: P }, { topic: "work", projectId: Q }]);
  draw();
  const before = attentionReads();
  h.bump([{ topic: "approval", projectId: P }]);
  draw();
  const stale = h.requests.findLast((r) => r.path === ATTENTION)!;
  assert.equal(attentionReads(), before, "읽는 중에 같은 주소를 또 보냈어요(나눠 쓰는 읽기가 아니에요)");
  stale.resolve({ v: "결정 카드 전" });
  done = h.requests.indexOf(stale) + 1;
  await settle();
  draw();
  await finish({ v: "결정 카드 뒤" });
  assert.ok(attentionReads() > before, "결정 카드 알림 뒤에 attention 을 다시 읽지 않았어요");
  assert.equal(draw()[0]!.data?.v, "결정 카드 뒤", "결정 카드 알림 전에 시작한 답을 새것으로 받았어요(낡은 수)");
});

test("#433 attention 신호는 전체 변경 번호와 같은 눈금이고 줄지 않으며, 적지 않고 오른 번호는 모름(읽음)으로 본다", () => {
  const store = loadStore();
  const scope = store.createQuietScope(store.ATTENTION_QUIET_TOPICS);
  let total = 0;
  const seen: number[] = [];
  const batches: unknown[] = [[{ topic: "memory", projectId: P }], undefined, [{ topic: "observe", projectId: P }], [{ topic: "run", projectId: Q }], null, [{ topic: "deploy", projectId: null }]];
  for (const b of batches) {
    total++; scope.note(b, total);
    const t = scope.tick(total);
    assert.ok(t <= total, "전체 번호보다 커졌어요");
    if (seen.length > 0) assert.ok(t >= seen.at(-1)!, "신호 값이 줄었어요");
    seen.push(t);
  }
  // 값 = 다시 읽게 한(또는 모르는) 마지막 묶음의 전체 번호: 2(모름) · 4(run) · 5(못 읽음)
  assert.deepEqual(seen, [0, 2, 2, 4, 5, 5]);
  assert.equal(scope.tick(total + 1), total + 1, "적지 않은 신호를 건너뛰었어요");
  scope.note([{ topic: "memory", projectId: P }], total + 2);
  assert.equal(scope.tick(total + 2), total + 1, "적지 않은 신호가 다음 조용한 묶음 뒤에 잊혔어요");
});

// ── 서버 소스 대조: attention 이 읽는 표를 쓰는 코드는 조용하지 않은 주제를 낸다 ──
const SRC = new URL("../../src/", import.meta.url);
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
/** attention(src/web/attention.ts)이 읽는 표: 알림 · 결정 카드 · run · 일감(트래커 출처 포함) · 에이전트(멈춤) · 예산 · 원장 · 프로젝트 · 저장소 · 사람 · 권한. */
const WRITE = /(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+(notifications|approvals|runs|work_items|agents|budgets?|budget_\w+|cost_events|cost_event_fixes|projects|project_repos|project_members|people|tracker_\w+)\b/g;
const topicsOf = (text: string): string[] => [...new Set([...text.matchAll(/\bemit\("([a-z][a-z0-9._-]*)"/g)].map((m) => m[1]!))];

test("#518 observe.connection 은 조용하지 않고 src/observe/store.ts 가 낸다", async () => {
  const source = readFileSync(new URL("observe/store.ts", SRC), "utf8");
  assert.ok(topicsOf(source).includes("observe.connection"));
  for (const operation of ["addSource", "removeSource"]) {
    const body = source.split(`export async function ${operation}(`)[1]?.split(/^\}/m)[0] ?? "";
    assert.ok(topicsOf(body).includes("observe.connection"), operation);
  }
  assert.equal(loadStore().ATTENTION_QUIET_TOPICS.has("observe.connection"), false);
  const { signal } = await world();
  assert.deepEqual(await signal([{ topic: "observe", projectId: P }, { topic: "observe.connection", projectId: P }]), [ATTENTION, WORK]);
});

test("#433 조용한 주제는 attention 이 읽는 표를 쓰는 서버 코드가 내는 주제와 겹치지 않고, 그 코드는 조용하지 않은 주제를 낸다", () => {
  const quiet = loadStore().ATTENTION_QUIET_TOPICS;
  assert.deepEqual([...quiet].sort(), [...QUIET].sort(), "조용한 주제 목록이 바뀌었어요 - 아래 대조와 이 시험의 목록을 같이 보세요");
  const writers = walk(fileURLToPath(SRC)).filter((f) => [...readFileSync(f, "utf8").matchAll(WRITE)].length > 0);
  assert.ok(writers.length >= 8, `attention 이 읽는 표를 쓰는 파일을 못 찾았어요(${writers.length})`);
  for (const f of writers) {
    const text = readFileSync(f, "utf8");
    const loud = topicsOf(text).filter((t) => !quiet.has(t));
    assert.ok(loud.length > 0, `${f}: attention 이 읽는 표(${[...new Set([...text.matchAll(WRITE)].map((m) => m[1]))].join(", ")})를 쓰는데 조용한 주제만 내요`);
  }
  // 표를 쓰는 모듈 자신과 저장소 카드(git · .git/orbit)를 바꾸는 웹 · merge 코드가 내는 주제는 하나도 조용하지 않다
  const owners = ["notify/notify.ts", "approvals/approvals.ts", "org/runs.ts", "org/work.ts", "org/agents.ts", "org/projects.ts", "budget/budget.ts", "budget/ledger.ts", "heartbeat/estop.ts", "tracker/tracker.ts", "web/gitcards.ts", ...readdirSync(new URL("merge/", SRC)).filter((n) => n.endsWith(".ts")).map((n) => `merge/${n}`)];
  for (const rel of owners) {
    const topics = topicsOf(readFileSync(new URL(rel, SRC), "utf8"));
    for (const t of topics) assert.ok(!quiet.has(t), `src/${rel} 가 내는 ${t} 는 attention 을 바꾸는데 조용한 주제예요`);
  }
});
