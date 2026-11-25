// ORB-196 R2 - POST /api/brains 의 createOnly: 같은 이름이 있으면 서버가 409 로 거절하고 기존 두뇌를 한 글자도 바꾸지 않는다.
// 막혀야 하는 것: 화면이 이름 중복을 확인(GET)한 뒤 만들기(POST) 전에 다른 창이 같은 이름을 만든 경우, 첫 세팅의 "이걸로 연결"이
// 기존 읽기 전용 두뇌를 고치기 권한(workspace-write)으로 덮어쓰는 것. 막는 것은 서버다(화면 미리 읽기는 안내용).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { all, one, openDb, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { parseProfile } from "../../src/brains/registry.ts";
import { newBrainKeyRef, saveBrainWithSecrets, setBrainKey } from "../../src/brains/secrets.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanupDirs } from "../brains/helpers.ts";
import { FAKE_KEY, productionApp, recordingVault } from "../brains/orb195-helpers.ts";
import { connectBody } from "../../ui/src/lib/setup.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
after(cleanupDirs);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  return { app, o: client(ws, await login(app, ws, owner.id)) };
}

const READ_ONLY = { name: "claude", kind: "claude-code", label: "읽기만", model: "claude-test-model", permission: "read-only", timeoutSec: 120, auth: { mode: "cli-login" } };
// 첫 세팅 카드가 실제로 보내는 본문 그대로(화면의 순수 함수).
const plan = connectBody("claude-code", [], { brains: [] });
if (!("body" in plan)) throw new Error("첫 세팅 본문을 만들지 못했다");
const FIRST_SETUP = plan.body;
// 시험 앱에는 미리 넣은 두뇌들이 있다 - 이 시험이 다루는 이름(claude)의 행만 본다.
const rowsOf = (app: ReturnType<typeof memApp>) => all<Record<string, unknown>>(app.db, "SELECT * FROM brains WHERE name = 'claude'");
const auditOf = (app: ReturnType<typeof memApp>) => all<Record<string, unknown>>(app.db, "SELECT * FROM audit WHERE action LIKE 'brain.%' AND subject = 'claude' ORDER BY id");

test("ORB-196-R2: 같은 이름의 읽기 전용 모델이 있으면 createOnly 만들기는 409 - DB 행의 모든 칸·감사가 그대로", async () => {
  const { app, o } = await world();
  assert.equal((await o.post("/api/brains", READ_ONLY)).status, 200);
  const rows = rowsOf(app);
  const audits = auditOf(app);
  const r = await o.post("/api/brains", FIRST_SETUP);
  assert.equal(r.status, 409, r.text);
  assert.match(r.text, /이미 같은 이름의 모델이 있어요/);
  assert.deepEqual(rowsOf(app), rows, "createOnly 가 기존 모델 행을 바꿨다(권한·모델·제한 시간·키 ref·시각)");
  assert.deepEqual(auditOf(app), audits, "거절된 만들기가 고침으로 감사에 남았다");
  const listed = ((await o.get("/api/brains")).json as { brains: { name: string; permission: string; model: string | null }[] }).brains.find((b) => b.name === "claude");
  assert.deepEqual([listed?.permission, listed?.model], ["read-only", "claude-test-model"]);
});

test("ORB-196-R2: 같은 이름이 없으면 createOnly 로 만들어진다 - 저장 본문에 createOnly 가 남지 않는다", async () => {
  const { app, o } = await world();
  const r = await o.post("/api/brains", FIRST_SETUP);
  assert.equal(r.status, 200, r.text);
  const rows = rowsOf(app);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.key_ref, null);
  const stored = JSON.parse(String(rows[0]!.profile)) as Record<string, unknown>;
  assert.equal(stored.permission, "workspace-write");
  assert.equal("createOnly" in stored, false, "createOnly 가 프로필에 저장됐다");
  assert.equal(auditOf(app).filter((a) => a.action === "brain.save").length, 1);
});

test("ORB-196-R2: createOnly 가 없거나 false 면 지금처럼 같은 이름 = 고치기(#195 계약)", async () => {
  const { app, o } = await world();
  assert.equal((await o.post("/api/brains", READ_ONLY)).status, 200);
  const { createOnly: _c, ...edit } = FIRST_SETUP;
  assert.equal((await o.post("/api/brains", edit)).status, 200);
  assert.equal(JSON.parse(String(rowsOf(app)[0]!.profile)).permission, "workspace-write", "createOnly 없는 POST 가 고치기로 동작하지 않았다");
  assert.equal((await o.post("/api/brains", { ...READ_ONLY, createOnly: false })).status, 200);
  assert.equal(JSON.parse(String(rowsOf(app)[0]!.profile)).permission, "read-only", "createOnly:false 가 고치기로 동작하지 않았다");
});

test("ORB-196-R2: createOnly 에 불리언이 아닌 값은 400 - 아무것도 만들지 않는다", async () => {
  const { app, o } = await world();
  for (const v of ["yes", 1, null, "true"]) {
    const r = await o.post("/api/brains", { ...FIRST_SETUP, createOnly: v });
    assert.equal(r.status, 400, `${JSON.stringify(v)}: ${r.text}`);
  }
  assert.equal(rowsOf(app).length, 0);
});

// ── R3: createOnly 는 금고를 건드리지 않는다 ──
// 리뷰 재현: 사전 검사 뒤에 다른 프로세스(다른 DB 연결)가 같은 이름의 vault-key 두뇌와 키를 저장한 상태. 그 상태에서 createOnly 가
// 기존 길(before 조회 → 키 목적지가 다르면 eraseKey)을 지나면 남의 키를 지우고, 그 뒤 409 를 던져도 키는 돌아오지 않는다.
// 같은 디스크 DB 를 여는 두 앱(a = 이 데몬, b = 다른 프로세스 흉내)과 호출을 기록하는 금고로 본다.
function twoProcesses() {
  const vault = recordingVault();
  const a = productionApp({ disk: true, vault });
  const b = makeApp({ home: a.home, db: openDb(a.home), env: a.env, vault });
  const row = () => one<{ profile: string; key_ref: string | null; updated_at: string }>(a.db, "SELECT profile, key_ref, updated_at FROM brains WHERE name = 'claude'");
  return { a, b, vault, row, close: () => { b.db.close(); a.db.close(); } };
}
const OTHER_VAULT_KEY = { name: "claude", kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "anthropic", baseUrl: "https://x.example.invalid" } };
const { createOnly: _drop, ...FIRST_PROFILE } = FIRST_SETUP as Record<string, unknown>;

test("ORB-196-R3: 다른 연결이 같은 이름 vault-key 모델과 키를 먼저 저장했으면 createOnly 는 409 - 시크릿 저장소 호출 0번, 그 키·행의 key ref 그대로", async () => {
  const w = twoProcesses();
  try {
    await saveBrainWithSecrets(w.b, OTHER_VAULT_KEY, "other");
    await setBrainKey(w.b, "claude", FAKE_KEY, "other");
    const before = w.row();
    assert.ok(before?.key_ref, "다른 프로세스의 키 ref 가 있어야 한다");
    const ref = before.key_ref;
    const calls = w.vault.calls.length;
    await assert.rejects(saveBrainWithSecrets(w.a, FIRST_PROFILE, "test", { createOnly: true }), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT");
    assert.deepEqual(w.vault.calls.slice(calls), [], "createOnly 가 시크릿 저장소를 불렀다(읽기·쓰기·삭제 모두 0번이어야 한다)");
    assert.deepEqual(w.row(), before, "createOnly 가 다른 프로세스의 모델 행(key ref·시각 포함)을 바꿨다");
    assert.ok(w.vault.items.has(ref), "다른 프로세스의 키가 시크릿 저장소에서 지워졌다");
    assert.equal(await w.vault.get(ref), FAKE_KEY);
  } finally { w.close(); }
});

test("ORB-196-R3: createOnly 성공 길도 시크릿 저장소 호출 0번 - 키 없는 행(key_ref NULL)으로만 만든다(키는 따로 PUT …/key)", async () => {
  const w = twoProcesses();
  try {
    const calls = w.vault.calls.length;
    const made = await saveBrainWithSecrets(w.a, FIRST_PROFILE, "test", { createOnly: true });
    assert.equal(made.name, "claude");
    assert.deepEqual(w.vault.calls.slice(calls), [], "createOnly 만들기가 시크릿 저장소를 불렀다");
    assert.equal(w.row()?.key_ref, null);
    const vaultKey = await saveBrainWithSecrets(w.a, { ...OTHER_VAULT_KEY, name: "keyed" }, "test", { createOnly: true });
    assert.equal(vaultKey.name, "keyed");
    assert.deepEqual(w.vault.calls.slice(calls), [], "vault-key 방식 createOnly 도 시크릿 저장소를 부르지 않는다");
    assert.equal(one<{ key_ref: string | null }>(w.a.db, "SELECT key_ref FROM brains WHERE name = 'keyed'")?.key_ref, null, "vault-key 모델도 키 없는 행으로 만들어진다");
  } finally { w.close(); }
});

// ── R4: 원자적 만들기 "전에" 그 이름을 읽는 길이 생기면 실패하는 회귀 시험 ──
// a 의 DB 를 시험 안에서만 얇게 감싼다: 트랜잭션 밖에서 brains 표를 읽는 문장이 **다 읽은 직후**(첫 한 번) 다른 연결 b 가 같은 이름의
// vault-key 행을 동기적으로 넣는다(키는 미리 금고에 넣어 둔다 - 금고 쓰기는 비동기라 행만 그 순간에). 다른 프로세스가 사전 검사와 기존 행 조회 사이에
// 끼어든 상태를 그대로 만든다. R2 흐름(사전 검사 → before → eraseKey)이면 before 가 그 행을 보고 그 키를 지운다.
// 지금 코드는 createOnly 에서 트랜잭션 밖 brains 읽기가 없다 → 끼어들기가 일어나지 않고 그대로 만들어지며 금고 호출은 0번이다.
function interposeAfterFirstOutsideRead(db: ReturnType<typeof openDb>, onRead: () => void) {
  let inTx = false;
  let fired = false;
  let armed = false;
  const reads: string[] = [];
  const target = db as unknown as { exec: (sql: string) => unknown; prepare: (sql: string) => Record<string, unknown> };
  const exec = target.exec.bind(db);
  const prepare = target.prepare.bind(db);
  target.exec = (sql: string) => {
    const out = exec(sql);
    if (/^\s*BEGIN\b/i.test(sql)) inTx = true;
    else if (/^\s*(COMMIT|ROLLBACK)\b/i.test(sql)) inTx = false;
    return out;
  };
  target.prepare = (sql: string) => {
    const stmt = prepare(sql);
    if (!armed || inTx || !/\bFROM\s+brains\b/i.test(sql)) return stmt;
    reads.push(sql);
    const after = <T>(v: T): T => { if (!fired) { fired = true; onRead(); } return v; };
    return new Proxy(stmt, { get(s, k) {
      const v = Reflect.get(s, k, s);
      if (k === "get" || k === "all" || k === "iterate") return (...args: unknown[]) => after((v as (...a: unknown[]) => unknown).apply(s, args));
      return typeof v === "function" ? v.bind(s) : v;
    } });
  };
  return { arm: () => { armed = true; }, fired: () => fired, reads, restore: () => { target.exec = exec; target.prepare = prepare; } };
}

test("ORB-196-R4: 원자적 만들기 전에 다른 연결이 같은 이름 vault-key 행을 넣는 틈 - createOnly 는 그 틈을 만들지 않고, 남의 키를 지우지 않는다", async () => {
  const w = twoProcesses();
  const ref = newBrainKeyRef("claude");
  await w.vault.set(ref, FAKE_KEY);
  const stored = JSON.stringify((({ builtin: _b, ...p }) => p)(parseProfile(OTHER_VAULT_KEY)));
  const at = new Date().toISOString();
  const spy = interposeAfterFirstOutsideRead(w.a.db, () => {
    run(w.b.db, "INSERT INTO brains (name, profile, created_at, updated_at, key_ref) VALUES ('claude', ?, ?, ?, ?)", stored, at, at, ref);
  });
  try {
    const calls = w.vault.calls.length;
    spy.arm();
    const result = await saveBrainWithSecrets(w.a, FIRST_PROFILE, "test", { createOnly: true }).then((p) => p, (e: unknown) => e);
    spy.restore();
    const vaultCalls = w.vault.calls.slice(calls);
    assert.deepEqual(vaultCalls.filter((c) => c.op === "delete"), [], `createOnly 가 다른 연결의 키를 지웠다 - 트랜잭션 밖 읽기: ${JSON.stringify(spy.reads)}`);
    assert.equal(await w.vault.get(ref), FAKE_KEY, "다른 연결의 키가 시크릿 저장소에서 사라졌다");
    if (spy.fired()) {
      // 끼어들기가 일어났다면(트랜잭션 밖에서 그 이름을 읽었다면) 적어도 b 의 행·키는 그대로여야 하고 결과는 409 여야 한다.
      assert.ok(result instanceof OrbitError && result.code === "CONFLICT", `끼어든 뒤 결과가 409 가 아니다: ${String(result)}`);
      assert.deepEqual(w.row(), { profile: stored, key_ref: ref, updated_at: at }, "b 가 넣은 행이 바뀌었다");
    }
    assert.equal(spy.fired(), false, `createOnly 가 원자적 만들기 전에 트랜잭션 밖에서 brains 를 읽었다: ${JSON.stringify(spy.reads)}`);
    assert.ok(!(result instanceof Error), `끼어들기 없이 만들기가 실패했다: ${String(result)}`);
    assert.deepEqual(vaultCalls, [], "createOnly 만들기가 시크릿 저장소를 불렀다");
    assert.equal(w.row()?.key_ref, null, "createOnly 가 만든 행에 키 ref 가 있다");
  } finally { spy.restore(); w.close(); }
});
