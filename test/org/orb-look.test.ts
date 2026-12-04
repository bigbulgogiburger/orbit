import assert from "node:assert/strict";
import test from "node:test";
import { ORB_ACCESSORIES, ORB_EYES, ORB_PATTERNS, parseOrbLook } from "../../src/core/orb-look.ts";
import { makeApp } from "../../src/core/app.ts";
import { all, one, openDb } from "../../src/core/db.ts";
import { ensureOrg } from "../../src/org/schema.ts";

const good = { v: 1, base: "#ffc3a3", deep: "#ff8a66", accent: "#8f72ff", accessory: "crown", eyes: "dot", pattern: "none" };
test("오브 검증: 모든 허용 부품·눈·무늬, 6자리 색 소문자화", () => {
  assert.deepEqual(parseOrbLook(good), good);
  assert.deepEqual(parseOrbLook({ ...good, base: "#ABCDEF" }), { ...good, base: "#abcdef" });
  for (const accessory of ORB_ACCESSORIES) for (const eyes of ORB_EYES) for (const pattern of ORB_PATTERNS) {
    const look = { ...good, accessory, eyes, pattern };
    assert.deepEqual(parseOrbLook(look), look);
  }
});
for (const [name, value] of [
  ["모르는 키", { ...good, extra: "x" }],
  ["SVG", { ...good, svg: "</svg><script>" }],
  ...["red", "#fff", "url(fake)", "</svg><script>", "#abcdeg", " #abcdef", "#abcdef ", "x".repeat(10000)].map(c => [`색 ${c.slice(0, 24)}`, { ...good, base: c }]),
  ["부품 범위", { ...good, accessory: "robot" }], ["눈 범위", { ...good, eyes: "round" }], ["무늬 범위", { ...good, pattern: "dots" }],
  ["긴 부품", { ...good, accessory: "crown".repeat(2000) }],
  ["배열", [good]], ["숫자", 1], ["null", null], ["문자열", JSON.stringify(good)],
  ["색 배열", { ...good, base: ["#abcdef"] }], ["색 숫자", { ...good, accent: 123456 }],
  ["버전 글", { ...good, v: "1" }], ["버전 범위", { ...good, v: 2 }],
] as const) test(`오브 검증 거절: ${name}`, () => assert.equal(parseOrbLook(value), null));

test("오브 검증 거절: 필수 키가 하나라도 빠지면 기본값으로 고치지 않는다", () => {
  for (const key of Object.keys(good)) {
    const missing: Record<string, unknown> = { ...good };
    delete missing[key];
    assert.equal(parseOrbLook(missing), null, key);
  }
});

test("오브 옛 DB 올리기: 기존 행은 보존하고 look NULL 열을 한 번만 더한다", () => {
  const db = openDb(":memory:");
  try {
    // work_items·project_repos 는 뒤 단계(4단계 #469)가 열을 더할 자리 - 1·2단계 DB 에는 늘 있다
    db.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE work_items (id TEXT PRIMARY KEY); CREATE TABLE project_repos (root_commit TEXT PRIMARY KEY); INSERT INTO agents VALUES ('fake-agent', '기존 가짜 오브'); INSERT INTO schema_steps VALUES ('org', 1, 'fake-time'), ('org', 2, 'fake-time')");
    const app = makeApp({ home: "unused-orb-look-fixture", db, env: {} });
    ensureOrg(app);
    ensureOrg(app);
    assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT * FROM agents") }, { id: "fake-agent", name: "기존 가짜 오브", look: null });
    assert.equal(all<{ name: string }>(db, "PRAGMA table_info(agents)").filter(c => c.name === "look").length, 1);
    assert.equal(all(db, "SELECT * FROM schema_steps WHERE module = 'org'").length, 6); // 5단계 #476 project_repos.agent_id · 6단계 #529 work_items.recount_rev
  } finally { db.close(); }
});
