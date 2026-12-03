import assert from "node:assert/strict";
import test from "node:test";
import { parsePolicy } from "../../src/runner/policy.ts";
import { CONTRACT_CHECK_EXAMPLE, POLICY_EXAMPLE } from "../../ui/src/lib/check-help.ts";
import { ecmExisting, ecmPlan, ecmRun, externalProgressIds, PROGRESS_STATUS, repoProgress } from "../../ui/src/lib/work-progress.ts";
import type { WorkItem } from "../../ui/src/lib/types.ts";

const repos = [
  { rootCommit: "a", name: "결제" },
  { rootCommit: "b", name: "주문" },
  { rootCommit: "c", name: "화면" },
];
const issue = (id: string, status = "todo", repoRoot: string | null = "a", dependsOn: string[] = []):
  Pick<WorkItem, "id" | "title" | "status" | "repoRoot" | "dependsOn"> =>
  ({ id, title: `이슈 ${id}`, status, repoRoot, dependsOn });
const unreadDependencies: readonly unknown[] = [undefined, null, {}, "outside"];
const table = (items: ReturnType<typeof issue>[], external?: Map<string, ReturnType<typeof issue>>) => repoProgress(items, repos, { external })!;
const row = (item: ReturnType<typeof issue>) => table([item]).groups[0]!.rows[0]!;
const parent = { id: "parent", projectId: "project" };
const draft = { change: "결제 응답", providerRepo: "a", consumerRepo: "b" };
const steps = () => {
  const plan = ecmPlan(parent, draft, repos);
  assert.ok("steps" in plan);
  return plan.steps;
};

test("하위 이슈가 없으면 진행 표를 숨긴다", () => {
  assert.equal(repoProgress([], repos), null);
});

test("저장소 하나 또는 없는 프로젝트는 진행 표를 숨긴다", () => {
  assert.equal(repoProgress([issue("a")], repos.slice(0, 1)), null);
  assert.equal(repoProgress([issue("a")], []), null);
});

test("서로 다른 저장소의 ①②③과 끝남 · 진행 중 · 기다림을 앞 관계에서 계산한다", () => {
  const view = table([issue("web", "todo", "c", ["order"]), issue("order", "in_progress", "b", ["pay"]), issue("pay", "done")]);
  assert.deepEqual(view.groups.map((g) => [g.name, g.number, g.state]), [
    ["결제", "①", "done"], ["주문", "②", "active"], ["화면", "③", "waiting"],
  ]);
  assert.deepEqual(view.groups[2]!.rows[0]!.waitingOn, { id: "order", title: "이슈 order", remaining: 0 });
});

test("저장소 묶음에서는 확인 못 함이 막힘보다 우선하며 각 줄은 상태를 보존한다", () => {
  assert.equal(table([issue("active"), issue("blocked", "blocked"), issue("waiting", "todo", "a", ["active"])]).groups[0]!.state, "blocked");
  const group = table([issue("blocked", "blocked"), issue("unknown", "todo", "a", ["missing"])]).groups[0]!;
  assert.equal(group.state, "unknown");
  assert.equal(group.rows.find((r) => r.id === "blocked")!.state, "blocked");
  assert.equal(group.rows.find((r) => r.id === "unknown")!.state, "unknown");
});

test("취소된 이슈는 막힘이며, 뒤 이슈의 기다림이 풀리지 않는다", () => {
  const view = table([issue("retired", "cancelled"), issue("next", "todo", "b", ["retired"])]);
  assert.equal(view.groups[0]!.state, "blocked");
  assert.equal(view.groups[0]!.rows[0]!.workStatus, "취소됨");
  assert.equal(view.groups[1]!.state, "waiting");
});

test("막힘·취소는 앞 이슈를 못 읽거나 고리가 있어도 상태를 보존하고 확인 여부를 덧붙인다", () => {
  for (const status of ["blocked", "cancelled"]) {
    const blocked = issue("blocked", status, "b", ["prior"]);
    const view = table([blocked, issue("prior")]);
    const r = view.groups.find((g) => g.name === "주문")!.rows[0]!;
    assert.equal(r.state, "blocked");
    assert.deepEqual(r.waitingOn, { id: "prior", title: "이슈 prior", remaining: 0 });
    const unread = row(blocked);
    assert.equal(unread.state, "blocked");
    assert.equal(unread.predecessorsUnknown, true);
    assert.equal(unread.unreadId, "prior");
    const cycle = table([blocked, issue("prior", "todo", "a", ["blocked"])]).groups.find((g) => g.name === "주문")!;
    assert.equal(cycle.state, "unknown");
    assert.equal(cycle.rows[0]!.state, "blocked");
    assert.equal(cycle.rows[0]!.predecessorsUnknown, true);
  }
});

test("앞 이슈를 못 읽은 막힘 줄 하나의 묶음도 확인 못 함이다", () => {
  const group = table([issue("blocked", "blocked", "a", ["missing"])]).groups[0]!;
  assert.equal(group.state, "unknown");
  assert.equal(group.rows[0]!.state, "blocked");
  assert.equal(group.rows[0]!.predecessorsUnknown, true);
});

test("선행 목록이 배열이 아니면 진행 상태와 순서를 확인 못 함으로 본다", () => {
  for (const value of unreadDependencies) {
    const dependsOn = value as WorkItem["dependsOn"];
    const active = { ...issue("active", "in_progress"), dependsOn };
    const blocked = { ...issue("blocked", "blocked"), dependsOn };
    assert.equal(row(active).state, "unknown");
    assert.equal(row(active).number, "?");
    const group = table([blocked]).groups[0]!;
    assert.equal(group.state, "unknown");
    assert.equal(group.rows[0]!.state, "blocked");
    assert.equal(group.rows[0]!.predecessorsUnknown, true);
    assert.deepEqual(externalProgressIds([active, issue("valid", "todo", "b", ["real-external"])]), ["real-external"]);
  }
});

test("앞 이슈의 순서를 못 읽어도 확인된 직접 기다림은 유지한다", () => {
  const prior = { ...issue("prior"), dependsOn: undefined };
  const view = table([prior, issue("child", "todo", "b", [prior.id])]);
  const child = view.groups.find((group) => group.name === "주문")!.rows[0]!;
  assert.equal(child.number, "?");
  assert.equal(child.state, "waiting");
  assert.equal(child.waitingOn?.id, prior.id);
});

test("읽지 못한 앞 이슈가 하나라도 있으면 확인 못 함이며 그 이슈를 가리킨다", () => {
  const view = table([issue("a"), issue("b", "todo", "b", ["a", "missing"])]);
  const result = view.groups.find((g) => g.name === "주문")!.rows[0]!;
  assert.equal(result.state, "unknown");
  assert.equal(result.unreadId, "missing");
});

test("형제 고리와 그 뒤의 이슈는 예외 없이 확인 못 함으로 표시한다", () => {
  const view = table([issue("a", "todo", "a", ["b"]), issue("b", "todo", "b", ["a"]), issue("next", "todo", "c", ["b"])]);
  assert.equal(view.groups.length, 3);
  assert.ok(view.groups.every((g) => g.state === "unknown"));
});

test("목록 상한에 닿으면 완료된 묶음도 모두 확인 못 함으로 표시한다", () => {
  const items = Array.from({ length: 500 }, (_, i) => issue(String(i), i === 0 ? "blocked" : "done", i % 2 ? "a" : "b"));
  assert.equal(table(items.slice(1)).truncated, false);
  const view = table(items);
  assert.equal(view.truncated, true);
  assert.deepEqual(view.groups.map((g) => g.state), ["unknown", "unknown"]);
});

test("저장소 미선택과 떼어 낸 저장소가 각각 묶이고 미선택 이슈를 알려 준다", () => {
  const view = table([issue("missing", "todo", null), issue("detached", "todo", "old"), issue("older", "todo", "older")]);
  assert.equal(view.groups.length, 2);
  const missing = view.groups.find((g) => g.name === "저장소 고르지 않음")!;
  assert.equal(missing.rows[0]!.needsRepo, true);
  assert.equal(view.groups.find((g) => g.name === "붙어 있지 않은 저장소")!.rows.length, 2);
});

test("같은 층 번호를 공유하며 가장 긴 앞 관계로 센다. 21층은 (21)이다", () => {
  const items = Array.from({ length: 21 }, (_, i) => issue(String(i), "todo", "a", i === 0 ? [] : [String(i - 1)]));
  const view = table([...items.reverse(), issue("parallel", "todo", "b"), issue("last", "todo", "c", ["parallel", "19"])]);
  assert.deepEqual(view.groups.map((g) => g.number), ["①", "①", "(21)"]);
  assert.equal(view.groups[0]!.rows.at(-2)!.number, "⑳");
  assert.equal(view.groups[0]!.rows.at(-1)!.number, "(21)");
});

test("일곱 상태 모두 상태 이름과 기호를 쓰고, 낯선 상태는 확인 못 함이다", () => {
  const states = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled", "future"];
  assert.deepEqual(states.map((s) => row(issue(s, s)).state), ["active", "active", "active", "active", "blocked", "done", "blocked", "unknown"]);
  assert.deepEqual(Object.values(PROGRESS_STATUS).map(({ symbol, label }) => [symbol, label]), [
    ["✓", "끝남"], ["●", "진행 중"], ["❗", "기다림"], ["■", "막힘"], ["?", "확인 못 함"],
  ]);
});

test("형제 밖 앞 이슈는 읽은 상태로만 기다림을 정하고 형제 층은 그대로 둔다", () => {
  const child = issue("child", "todo", "a", ["elsewhere"]);
  const outside = issue("elsewhere", "done");
  const external = new Map([[outside.id, outside]]);
  assert.equal(table([child], external).groups[0]!.rows[0]!.state, "active");
  external.set(outside.id, { ...outside, status: "in_review" });
  const waiting = table([child], external).groups[0]!.rows[0]!;
  assert.equal(waiting.number, "①");
  assert.equal(waiting.state, "waiting");
  assert.deepEqual(waiting.waitingOn, { id: outside.id, title: outside.title, remaining: 0 });
  external.set(outside.id, { ...outside, status: "future" });
  assert.equal(table([child], external).groups[0]!.state, "unknown");
  external.set(outside.id, { ...outside, status: "todo", dependsOn: [child.id] });
  assert.equal(table([child], external).groups[0]!.state, "unknown", "읽은 범위에서 발견한 형제 밖 고리도 모름이다");
});

test("형제 밖 앞 이슈는 중복을 세지 않고 최대 20개까지만 읽는다", () => {
  const ids = Array.from({ length: 21 }, (_, i) => `ext-${i}`);
  const firstTwenty = ids.slice(0, 20);
  assert.deepEqual(externalProgressIds([issue("a", "todo", "a", firstTwenty), issue("b", "todo", "b", ["a", ids[0]!])]), firstTwenty);
  assert.deepEqual(externalProgressIds([issue("a"), issue("b", "todo", "b", ["a"])]), []);
  assert.equal(externalProgressIds([issue("a", "todo", "a", ids)]), null);
});

test("세 제목과 저장소를 배정하며, 저장소 한 곳이나 빈 선택이면 저장소 칸을 보내지 않는다", () => {
  assert.deepEqual(steps().map((s) => s.body), [
    { ...parentBody, title: "넓히기: 결제 응답", repoRoot: "a" },
    { ...parentBody, title: "쓰는 쪽 옮기기: 결제 응답", repoRoot: "b" },
    { ...parentBody, title: "옛 것 지우기: 결제 응답", repoRoot: "a" },
  ]);
  for (const plan of [ecmPlan(parent, draft, repos.slice(0, 1)), ecmPlan(parent, { ...draft, providerRepo: "", consumerRepo: "" }, repos)]) {
    assert.ok("steps" in plan);
    assert.ok(plan.steps.every((s) => !Object.hasOwn(s.body, "repoRoot")));
  }
  assert.deepEqual(ecmPlan(parent, { ...draft, change: "   " }, repos), { error: "바꿀 것을 적어 주세요" });
  assert.match(JSON.stringify(ecmPlan(parent, { ...draft, providerRepo: "detached" }, repos)), /저장소를 다시 골라 주세요/);
});

const parentBody = { parentId: parent.id, projectId: parent.projectId };

test("바꿀 것 190자는 세 서버 제목 상한을 지키고 191자는 보내기 전에 거절한다", () => {
  const plan = ecmPlan(parent, { ...draft, change: "가".repeat(190) }, repos);
  assert.ok("steps" in plan);
  assert.ok(plan.steps.every((s) => s.title.length <= 200));
  assert.deepEqual(ecmPlan(parent, { ...draft, change: "가".repeat(191) }, repos), { error: "바꿀 것은 190자까지 적을 수 있어요" });
  assert.match(JSON.stringify(ecmPlan(parent, { ...draft, change: "첫 줄\n둘째 줄" }, repos)), /한 줄/);
});

test("제목 검사에서 제어 문자와 방향 표지를 막고 이음 문자는 허용한다", () => {
  for (const point of [0, 0x1f, 0x7f, 0x9f, 0x00ad, 0x200b, 0x202e, 0x2064, 0x2066, 0xffa0]) {
    assert.match(JSON.stringify(ecmPlan(parent, { ...draft, change: `앞${String.fromCodePoint(point)}뒤` }, repos)), /한 줄/, point.toString(16));
  }
  for (const point of [0x200c, 0x200d]) {
    assert.ok("steps" in ecmPlan(parent, { ...draft, change: `앞${String.fromCodePoint(point)}뒤` }, repos));
  }
});

type ExistingFixture = { id: string; title: string; parentId: string; status: string; repoRoot: string | null; dependsOn: string[] };
function existingChain(planned: ReturnType<typeof steps>): ExistingFixture[] {
  return planned.map(({ step, title, repoRoot }) => ({
    id: `existing-${step}`, title, parentId: parent.id, status: "todo", repoRoot,
    dependsOn: step === 1 ? [] : [`existing-${step - 1}`],
  }));
}

test("선행 목록이 배열이 아니면 제목이나 기억한 ID로도 1단계를 이어 쓰지 않는다", () => {
  const planned = steps();
  const { dependsOn: _deps, ...withoutDependencies } = existingChain(planned)[0]!;
  for (const value of unreadDependencies) {
    const item = value === undefined ? withoutDependencies : { ...withoutDependencies, dependsOn: value as WorkItem["dependsOn"] };
    for (const remembered of [[], [{ step: 1, id: item.id, title: item.title }]]) {
      const result = ecmExisting(planned, [item], remembered);
      assert.deepEqual(result.made, []);
      assert.deepEqual(result.conflicts, [{ step: 1, id: item.id, reason: "predecessor-unknown" }]);
    }
  }
});

type ReuseCase = { label: string; patch: (item: ExistingFixture) => Partial<ExistingFixture>; reason?: string };
const reuseCases: ReuseCase[] = [
  { label: "맞음", patch: () => ({}) },
  { label: "상위 이슈 다름", patch: () => ({ parentId: "other-parent" }), reason: "parent" },
  { label: "취소됨", patch: () => ({ status: "cancelled" }), reason: "cancelled" },
  { label: "저장소 다름", patch: () => ({ repoRoot: "different-repo" }), reason: "repository" },
  { label: "먼저 비어 있음", patch: () => ({ dependsOn: [] }), reason: "predecessor" },
  { label: "먼저에 다른 이슈가 더 있음", patch: (item) => ({ dependsOn: [...item.dependsOn, "extra"] }), reason: "predecessor" },
  { label: "먼저에 기대와 다른 이슈 하나만 있음", patch: () => ({ dependsOn: ["other"] }), reason: "predecessor" },
];

for (const lookup of ["기억한 id", "제목"] as const) {
  for (const stage of [1, 2, 3]) {
    for (const { label, patch, reason } of reuseCases) {
      test(`H1 재사용 표 / ${lookup} / ${stage}단계 / ${label}`, () => {
        const planned = steps();
        const items = existingChain(planned).slice(0, stage);
        const item = items[stage - 1]!;
        const byId = lookup === "기억한 id";
        items[stage - 1] = { ...item, ...patch(item), title: byId ? "서버가 가린 제목" : item.title };
        const previous = byId ? [{ step: stage, title: item.title, id: item.id }] : [];
        const result = ecmExisting(planned, items, previous);
        // 1단계의 빈 선행 관계는 올바르고, 이 단계에 선행 이슈가 하나라도 있으면 충돌한다.
        const problem = stage === 1 && label === "먼저 비어 있음" ? undefined : reason;
        assert.deepEqual(result.made.map(({ id }) => id), items.slice(0, problem ? stage - 1 : stage).map(({ id }) => id));
        assert.deepEqual(result.conflicts, problem ? [{ step: stage, id: item.id, reason: problem }] : []);
      });
    }
  }
}

test("H1 재사용 표 / 두 저장소 값이 모두 비어 있으면 같은 것으로 본다", () => {
  const plan = ecmPlan(parent, draft, repos.slice(0, 1));
  assert.ok("steps" in plan);
  const rows = existingChain(plan.steps).map((item) => ({ ...item, repoRoot: null }));
  assert.equal(ecmExisting(plan.steps, rows).made.length, 3);
  assert.deepEqual(ecmExisting(plan.steps, rows).conflicts, []);
});

test("H1 제목 후보 둘 중 맞는 이슈 하나를 목록 순서와 관계없이 재사용한다", () => {
  const planned = steps();
  const items = existingChain(planned);
  const different = { ...items[0]!, id: "different", repoRoot: "different-repo" };
  for (const rows of [[different, ...items], [...items, different]]) {
    const result = ecmExisting(planned, rows);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.made.map(({ id }) => id), items.map(({ id }) => id));
  }
});

test("H1 제목 후보 둘 다 조건에 맞으면 어느 쪽도 재사용하지 않는다", () => {
  const planned = steps();
  const item = existingChain(planned)[0]!;
  const same = { ...item, id: "another-1" };
  const { dependsOn: _deps, ...unknown } = { ...item, id: "a-unread" };
  for (const rows of [[item, same], [same, item], [unknown, item, same]]) {
    const result = ecmExisting(planned, rows);
    assert.deepEqual(result.made, []);
    assert.deepEqual(result.conflicts, [{ step: 1, id: same.id, reason: "ambiguous" }]);
  }
});

for (const unknownFirst of [false, true]) {
  test(`H1 같은 제목에 선행 관계를 확인 못 한 후보가 있으면 멈춘다 / ${unknownFirst ? "확인 못 한 후보 먼저" : "맞는 후보 먼저"}`, () => {
    const planned = steps();
    const item = existingChain(planned)[0]!;
    const { dependsOn: _deps, ...unknown } = { ...item, id: "another-1" };
    const items = unknownFirst ? [unknown, item] : [item, unknown];
    const result = ecmExisting(planned, items);
    assert.deepEqual(result.made, []);
    assert.deepEqual(result.conflicts, [{ step: 1, id: unknown.id, reason: "ambiguous-predecessor-unknown" }]);
  });
}

test("H1 선행 관계를 몰라도 분명히 아닌 제목 후보는 이어 쓰기를 막지 않는다", () => {
  const planned = steps();
  const item = existingChain(planned)[0]!;
  const { dependsOn: _deps, ...base } = item;
  const items = [
    item,
    { ...base, id: "another-1", status: "cancelled" },
    { ...base, id: "another-2", repoRoot: "different-repo" },
    { ...base, id: "another-3", parentId: "other-parent" },
  ];
  const result = ecmExisting(planned, items);
  assert.deepEqual(result.made, [{ step: 1, title: item.title, id: item.id }]);
  assert.deepEqual(result.conflicts, []);
});

test("H1 기억한 id가 조건을 어기면 제목이 맞는 다른 이슈로 바꾸지 않는다", () => {
  const planned = steps();
  const item = existingChain(planned)[0]!;
  const remembered = { ...item, id: "remembered", title: "가린 제목", status: "cancelled" };
  const result = ecmExisting(planned, [item, remembered], [{ step: 1, title: item.title, id: remembered.id }]);
  assert.deepEqual(result.made, []);
  assert.deepEqual(result.conflicts, [{ step: 1, id: remembered.id, reason: "cancelled" }]);
});

test("3건을 순서대로 만들고, 받은 이슈 id만 즉시 앞 관계에 쓴다", async () => {
  const sent: Record<string, unknown>[] = [];
  const planned = steps();
  const result = await ecmRun(planned, async (body) => {
    sent.push(body);
    return { id: `saved-${sent.length}` };
  });
  assert.deepEqual(sent, planned.map((s, i) => i === 0 ? s.body : { ...s.body, dependsOn: [`saved-${i}`] }));
  assert.deepEqual(result.made.map((r) => r.id), ["saved-1", "saved-2", "saved-3"]);
  assert.equal(result.failed, null);
  assert.deepEqual(result.skipped, []);
});

test("가운데 실패를 그대로 전하고 멈추며, 이어 만들면 기존 id를 재사용한다", async () => {
  const sent: Record<string, unknown>[] = [];
  const planned = steps();
  const error = new Error("저장하지 못했어요");
  const partial = await ecmRun(planned, async (body) => {
    sent.push(body);
    if (sent.length === 2) throw error;
    return { id: "made-1", title: String(body.title) };
  });
  assert.equal(sent.length, 2);
  assert.deepEqual(partial.made, [{ step: 1, title: planned[0]!.title, id: "made-1" }]);
  assert.deepEqual(partial.failed, { step: 2, name: "쓰는 쪽 옮기기", error });
  assert.deepEqual(partial.skipped, [{ step: 3, name: "옛 것 지우기" }]);
  const retried = await ecmRun(planned, async (body) => {
    sent.push(body);
    return { id: `made-${sent.length - 1}` };
  }, partial.made);
  assert.deepEqual(sent.slice(2).map((b) => b.dependsOn), [["made-1"], ["made-2"]]);
  assert.equal(retried.made.length, 3);
  assert.equal(retried.failed, null);
});

test("중간 단계만 이미 있을 때 새 첫 단계에 뒷 단계 id를 보내지 않는다", async () => {
  const planned = steps();
  const sent: Record<string, unknown>[] = [];
  const existing = { step: 2, title: planned[1]!.title, id: "existing-2" };
  const run = await ecmRun(planned, async (body) => {
    sent.push(body);
    return { id: `saved-${sent.length}` };
  }, [existing]);
  assert.deepEqual(sent, [planned[0]!.body, { ...planned[2]!.body, dependsOn: [existing.id] }]);
  assert.deepEqual(run.made.map((m) => m.step), [1, 2, 3]);
});

test("id를 받지 못했으면 뒤 단계까지 보내지 않는다", async () => {
  let calls = 0;
  const result = await ecmRun(steps(), async () => { calls++; return null; });
  assert.equal(calls, 1);
  assert.deepEqual(result.made, []);
  assert.equal(result.failed?.step, 1);
  assert.equal(result.skipped.length, 2);
});

test("가린 제목을 받고도 id를 확인하지 못하면 못 만든 단계는 이름만 표시한다", async () => {
  let calls = 0;
  const result = await ecmRun(steps(), async () => { calls++; return { id: "", title: "넓히기: [가린 제목]" }; });
  assert.equal(calls, 1);
  assert.deepEqual(result.made, []);
  assert.equal(result.failed?.name, "넓히기");
  assert.deepEqual(result.skipped.map((stage) => stage.name), ["쓰는 쪽 옮기기", "옛 것 지우기"]);
});

test("계약 검사 예시를 더해도 TAP 명령은 하나이며 계약 검사는 종료 코드만 쓴다", () => {
  const policy = JSON.parse(POLICY_EXAMPLE);
  policy.commands.push(JSON.parse(CONTRACT_CHECK_EXAMPLE));
  const parsed = parsePolicy(JSON.stringify(policy));
  assert.deepEqual(parsed.commands.map((cmd) => [cmd.name, cmd.report]), [["test", "tap"], ["contract", "none"]]);
  const withSpaces = JSON.stringify(policy).replace("/absolute/path/to/trusted-oasdiff.yaml", "/trusted config/oasdiff.yaml");
  assert.ok(parsePolicy(withSpaces).commands[1]!.run.includes(' --config "/trusted config/oasdiff.yaml" '));
});
