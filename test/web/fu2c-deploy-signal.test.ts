// #436 나(리뷰 7 의 D7-3): 배포 대상 목록은 그 목록을 바꿀 수 있는 알림 묶음에만 다시 읽는다. 모르면 읽는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
// store.ts 는 화면 설정(확장자 없는 import)이라 루트 타입 검사가 읽지 않게 require 로 싣는다(bm-fix13-u1 과 같다)
const { bumpChange, changeStore, deployChange, DEPLOY_QUIET_TOPICS, createQuietScope } = createRequire(import.meta.url)("../../ui/src/lib/store.ts") as {
  bumpChange: (batch?: unknown) => void; changeStore: { get: () => number }; deployChange: { get: () => number };
  DEPLOY_QUIET_TOPICS: ReadonlySet<string>;
  createQuietScope: () => { note: (batch: unknown, at: number) => void; tick: (total: number) => number };
};

const note = (topic: string, projectId: string | null = "p") => ({ topic, projectId });

test("#436 D7-3 조용한 주제만 든 묶음은 배포 대상 신호를 올리지 않고, 하나라도 다른 주제 · 모르는 모양이면 전체 번호까지 올려요", () => {
  const scope = createQuietScope();
  let total = 0;
  // store.ts 의 bumpChange 와 같은 차례: 전체 번호를 at 으로 올리기 바로 전에 묶음을 적는다
  const bump = (batch?: unknown) => { const at = total + 1; scope.note(batch, at); total = at; return scope.tick(total); };
  assert.equal(bump([note("run"), note("activity"), note("work")]), 0, "실행 진행 묶음에 배포 대상을 다시 읽어요");
  for (const topic of ["deploy", "approval", "observe", "project", "person", "처음 보는 주제"]) {
    assert.equal(bump([note("run"), note(topic)]), total, `${topic} 이 든 묶음에 다시 읽지 않아요`);
  }
  for (const unknown of [undefined, null, "run", [], [{ projectId: "p" }], [note("run"), 7]]) {
    assert.equal(bump(unknown), total, `모르는 묶음(${JSON.stringify(unknown)})에 다시 읽지 않아요`);
  }
  // 전체 번호와 같은 눈금이고 줄지 않는다 - 같은 주소를 나눠 읽는 쪽이 이 값으로 순서를 비교한다(#433 B-NOTES)
  let last = scope.tick(total);
  for (const batch of [[note("run")], [note("deploy")], undefined, [note("budget")]]) {
    const next = bump(batch);
    assert.ok(next >= last && next <= total);
    last = next;
  }
  assert.equal(last, total - 1, "조용한 묶음 뒤에는 앞 묶음의 번호에 머물러요");
  // 묶음 기록 없이 오른 전체 번호는 모름 - 그 번호에 다시 읽는다
  total += 1;
  assert.equal(scope.tick(total), total, "적지 않고 오른 번호에 다시 읽지 않아요");
  const unnoted = total;
  assert.equal(bump([note("run")]), unnoted, "적지 않은 번호가 다음 조용한 묶음에 사라져요");
});

test("#436 D7-3 조용한 주제 표는 배포 대상 응답의 칸을 바꾸는 주제를 하나도 빼지 않아요", () => {
  for (const topic of ["deploy", "approval", "observe", "project", "person", "exec"]) assert.equal(DEPLOY_QUIET_TOPICS.has(topic), false, topic);
  // 서버가 내는 주제는 모두 이 표에 있거나, 배포 대상을 다시 읽는 쪽으로 남는다(모르는 주제는 읽는다)
  const server = ["work", "sism", "tracker", "observe", "budget", "clarify", "skill", "deploy", "channel", "brain", "approval", "project", "agent", "exec",
    "review", "wake", "run", "card", "routine", "receipt", "notification", "merge", "heartbeat", "goal", "person", "memory", "activity"];
  const read = server.filter(t => !DEPLOY_QUIET_TOPICS.has(t)).sort();
  assert.deepEqual(read, ["approval", "deploy", "exec", "observe", "person", "project"]);
});

test("#436 D7-3 화면의 실제 신호: bumpChange 의 묶음이 조용하면 전체 신호만 오르고 배포 대상 신호는 그대로, 묶음이 없으면(사람 · 화면 동작) 둘 다 올라요", () => {
  const now = () => ({ all: changeStore.get(), deploy: deployChange.get() });
  const before = now();
  bumpChange([note("run"), note("activity")]);
  assert.deepEqual(now(), { all: before.all + 1, deploy: before.deploy });
  bumpChange([note("deploy")]);
  assert.deepEqual(now(), { all: before.all + 2, deploy: before.all + 2 });
  bumpChange([note("run")]);
  assert.deepEqual(now(), { all: before.all + 3, deploy: before.all + 2 });
  bumpChange();
  assert.deepEqual(now(), { all: before.all + 4, deploy: before.all + 4 });
  // 배포 대상 주소는 이 신호로 읽는다
  const src = readFileSync(new URL("../../ui/src/hooks/use-api.ts", import.meta.url), "utf8");
  assert.match(src, /const sharedPath = path !== null && isDeployTargets\(path\) \? path : null;/);
  // 서버 알림 묶음을 그대로 넘긴다(#433 과 같은 장치) - 묶음이 없으면 모름
  const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /if \(all\) bumpChange\(batch\);/);
  assert.match(main, /if \(note === null\) notes = null;/);
  assert.match(src, /function useSharedApi<T>\(path: string \| null\): ApiResult<T> \{\s*const signal = deployChange;/);
});

test("#436 나: 배포 마법사의 읽는 중 글도 늦으면 '평소보다 오래 걸려요'를 말하고, 누른 다시 읽기 동안은 옛 오류 대신 읽는 중이에요", () => {
  const w = readFileSync(new URL("../../ui/src/components/deploy-wizard.tsx", import.meta.url), "utf8");
  assert.match(w, /\{targets\.slow \? "배포 대상을 읽고 있어요\. 평소보다 오래 걸려요\." : "배포 대상을 읽고 있어요\."\}/);
  assert.match(w, /: targets\.error && !targets\.reloading && \(!targets\.data/);
});
