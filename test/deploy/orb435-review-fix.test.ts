// #435 리뷰 고침(레인 A) - 금고 · 배포 목록의 지적 넷.
//  1: 항목마다 도구를 띄우는 OS(macOS · Linux)에서도 끊긴 요청은 항목 사이에서 멈추고, 목록은 main 처럼 UNAVAILABLE 로 끝난다.
//  2: 쓰기 길(토큰 넣기 · 지우기 · 대상 고치기)은 main 처럼 하나씩 읽어 한 칸이라도 못 읽으면 HOLD + 금고 30초 닫힘. reparse point 도 main 처럼 닫힘.
//  3: 금고의 줄 약속이 읽은 결과(토큰)를 다음 호출까지 붙잡지 않는다.
//  4: 토큰을 읽지 못한 대상은 규칙 값을 모두 가리고 그 까닭을 붙인다. 가린 자리는 고칠 때 옛 값으로 돌아간다(FX17-1 왕복).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { one, run as dbRun } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { parameters as cardParameters } from "../../src/deploy/card.ts";
import { secretRef, targetSecretSnapshots } from "../../src/deploy/credentials.ts";
import { PARAMETER_UNVERIFIED } from "../../src/deploy/parameter-secrets.ts";
import type { Target } from "../../src/deploy/types.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createVault, DPAPI_SCRIPT, type VaultRun } from "../../src/vault/index.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
after(cleanupAll);

const hex = (ref: string) => createHash("sha256").update(ref).digest("hex");
const b64 = (v: string) => Buffer.from(v).toString("base64");
const refsOf = (n: number) => Array.from({ length: n }, (_, i) => [`deploy/dpt-${i}/token`, `deploy/dpt-${i}/username`]).flat();

/** 항목마다 도구를 띄우는 금고(macOS keychain · Linux secret-service)의 가짜 도구 - 항목을 읽을 때마다 onItem 을 부른다. */
function perItemVault(platform: "darwin" | "linux", onItem: () => void) {
  let items = 0;
  const run: VaultRun = async (_file, args) => {
    const statusCall = args[0] === "show-keychain-info" || args.some((a) => a.startsWith("orbit-test-status-"));
    if (statusCall) return platform === "darwin" ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: "" };
    items++;
    onItem();
    return { code: 0, stdout: b64("fake-only-value"), stderr: "" };
  };
  const vault = createVault({ home: tmp("orbit-435r-item-"), platform, env: {}, find: () => "/fake/tool", run });
  return { vault, items: () => items };
}

for (const platform of ["darwin", "linux"] as const) {
  test(`리뷰1 ${platform}: getMany 는 항목 사이마다 멈춤을 봐요 - 멈춘 뒤 도구를 띄우지 않고 남은 칸은 확인 불가`, async () => {
    let gone = false;
    const w = perItemVault(platform, () => { gone = true; }); // 첫 항목을 읽는 사이에 끊김
    const got = await w.vault.getMany!(refsOf(4), () => gone);
    assert.equal(w.items(), 1, `끊긴 뒤 도구를 더 띄웠어요: ${w.items()}`);
    assert.deepEqual(got, ["fake-only-value", ...Array(7).fill(undefined)]);
  });

  test(`리뷰1 ${platform}: 끊긴 목록 읽기는 남은 대상을 읽지 않고 main 처럼 UNAVAILABLE 로 끝나요 - 확인 불가 목록을 돌려주지 않아요`, async () => {
    let gone = false;
    const w = perItemVault(platform, () => { gone = true; });
    const app = memApp({ vault: w.vault });
    const stop = () => { if (gone) throw new OrbitError("UNAVAILABLE", "요청이 끊겨 배포 대상 읽기를 멈췄어요"); };
    await assert.rejects(targetSecretSnapshots(app, ["dpt-a", "dpt-b", "dpt-c", "dpt-d"], stop), /요청이 끊겨/);
    assert.equal(w.items(), 1, `끊긴 뒤 도구를 더 띄웠어요: ${w.items()}`);
  });
}

/** 가짜 PowerShell(DPAPI) - 이름 hash 로 값을 두고, broken 에 든 항목은 get 이 실패(1) · getMany 가 error 줄. */
function fakeWindows() {
  const store = new Map<string, string>();
  const broken = new Set<string>();
  const ops: string[] = [];
  const clock = { t: 1_000_000 };
  let onGetMany = () => {};
  const run: VaultRun = async (_file, _args, _env, stdin) => {
    const q = JSON.parse(stdin) as { op: string; key?: string; value?: string; names?: string[] };
    ops.push(q.op);
    if (q.op === "status") return { code: 0, stdout: "", stderr: "" };
    if (q.op === "set") { store.set(q.key!, q.value!); return { code: 0, stdout: "", stderr: "" }; }
    if (q.op === "delete") { store.delete(q.key!); return { code: 0, stdout: "", stderr: "" }; }
    if (q.op === "get") {
      if (broken.has(q.key!)) return { code: 1, stdout: "", stderr: "" };
      const v = store.get(q.key!);
      return v === undefined ? { code: 3, stdout: "", stderr: "" } : { code: 0, stdout: b64(v), stderr: "" };
    }
    if (q.op === "getMany") {
      onGetMany();
      return { code: 0, stderr: "", stdout: (q.names ?? []).map((n, i) => broken.has(n) ? `${i} error\n`
        : store.has(n) ? `${i} ok ${b64(store.get(n)!)}\n` : `${i} missing\n`).join("") };
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  const vault = createVault({ home: tmp("orbit-435r-win-"), platform: "win32", env: {}, find: () => "fake-powershell", run, now: () => clock.t });
  return { vault, store, broken, ops, clock, setOnGetMany: (f: () => void) => { onGetMany = f; } };
}

test("리뷰1 Windows: 한 번 읽는 사이에 끊기면 읽은 뒤 UNAVAILABLE 로 끝나요(잘린 목록 없음) - PowerShell 은 그 한 번뿐", async () => {
  const w = fakeWindows();
  let gone = false;
  w.setOnGetMany(() => { gone = true; });
  const app = memApp({ vault: w.vault });
  const stop = () => { if (gone) throw new OrbitError("UNAVAILABLE", "요청이 끊겨 배포 대상 읽기를 멈췄어요"); };
  await assert.rejects(targetSecretSnapshots(app, ["dpt-a", "dpt-b"], stop), /요청이 끊겨/);
  assert.equal(w.ops.filter((op) => op === "getMany").length, 1);
});

async function deployWorld() {
  const w = fakeWindows();
  const app = memApp({ vault: w.vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const created = await api.post("/api/deploy/targets", { name: "fixture", projectId: project.id, endpoint: "https://jenkins.example.invalid",
    job: "release", transport: { kind: "https" }, parameters: { CHANNEL: { kind: "fixed", value: "stable" }, CHOICE: { kind: "enum", values: ["blue", "green"] } } });
  assert.equal(created.status, 200, created.text);
  const target = created.json as Target;
  const path = `/api/deploy/targets/${target.id}`;
  const tokenKey = hex(secretRef(target.id, "token"));
  const stored = () => one<{ data: string }>(app.db, "SELECT data FROM deploy_targets WHERE id = ?", target.id)!.data;
  const version = () => (JSON.parse(stored()) as Target).version;
  const list = async () => {
    const r = await api.get(`/api/deploy/targets?projectId=${project.id}`);
    assert.equal(r.status, 200, r.text);
    return { text: r.text, target: (r.json as { targets: (Target & { secrets: unknown; parametersHidden?: string })[] }).targets[0]! };
  };
  const reopen = () => { w.clock.t += 31_000; };
  return { ...w, app, api, target, path, tokenKey, stored, version, list, reopen };
}

test("리뷰2 Windows 에서 토큰 칸만 못 읽는 대상에는 새 토큰 · 사용자 이름 · 지우기 · 규칙 고치기가 모두 HOLD, 금고는 main 처럼 30초 닫혀요", async () => {
  const w = await deployWorld();
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "username", value: "fixture-user" })).status, 200);
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "token", value: "fixture-token-old" })).status, 200);
  w.broken.add(w.tokenKey);
  const before = w.stored();

  const token = await w.api.put(`${w.path}/secret`, { field: "token", value: "fixture-token-new" });
  assert.equal(token.status, 409, `읽지 못한 토큰 칸을 없음처럼 다뤄 새 토큰이 들어갔어요: ${token.text}`);
  assert.match(token.text, /OS 자격 증명 저장소/);
  assert.equal(w.store.get(w.tokenKey), "fixture-token-old");
  assert.deepEqual((await w.vault.status()).ok, false, "토큰 칸을 못 읽으면 main 처럼 금고를 잠깐 닫아요");
  w.reopen();

  const username = await w.api.put(`${w.path}/secret`, { field: "username", value: "other-user" });
  assert.equal(username.status, 409, username.text);
  w.reopen();
  const cleared = await w.api.del(`${w.path}/secret?field=username`);
  assert.equal(cleared.status, 409, cleared.text);
  w.reopen();
  const patched = await w.api.patch(w.path, { version: w.version(), parameters: { CHANNEL: { kind: "fixed", value: "canary" }, CHOICE: { kind: "enum", values: ["blue", "green"] } } });
  assert.equal(patched.status, 409, patched.text);
  assert.equal(w.stored(), before);
  assert.equal(w.store.get(hex(secretRef(w.target.id, "username"))), "fixture-user");
  w.reopen();

  // 목록(읽기만)은 칸 단위 - 그 칸만 확인 불가이고 금고를 닫지 않아요. 토큰을 모르니 규칙 값은 가려요(리뷰 4).
  const listed = await w.list();
  assert.deepEqual(listed.target.secrets, { token: null, username: true });
  assert.equal(listed.target.parametersHidden, "token-unverified");
  assert.deepEqual((await w.vault.status()).ok, true, "목록의 칸 하나 실패로 금고를 닫지 않아요");
});

test("리뷰2 reparse point: 여러 항목 읽기도 get 처럼 통째 실패로 금고를 닫아요(스크립트)", () => {
  const block = DPAPI_SCRIPT.slice(DPAPI_SCRIPT.indexOf("if ($q.op -eq 'getMany')"), DPAPI_SCRIPT.indexOf("[Console]::Out.Write($out.ToString())"));
  assert.match(block, /\$box\.link = \$true; throw 'link'/);
  assert.match(block, /\} catch \{ \$line = 'error' \}\s*if \(\$box\.link\) \{ throw 'link' \}/, "링크 항목을 그 칸의 error 로 삼키지 않아요");
});

test("리뷰2 reparse point(실제 DPAPI): 항목 파일이 링크면 모든 칸이 확인 불가이고 금고가 닫혀요", { skip: process.platform !== "win32" }, async (t) => {
  const home = tmp("orbit-435r-link-");
  const real: VaultRun = (file, args, env, stdin, cwd, maxBuffer) => new Promise((done) => {
    const p = execFile(file, args, { cwd, env, windowsHide: true, timeout: 30_000, maxBuffer: maxBuffer ?? 256 * 1024, encoding: "utf8" }, (error, stdout, stderr) =>
      done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr }));
    p.stdin?.end(stdin);
  });
  const vault = createVault({ home, run: real });
  await vault.set("orbit-test/435r/a", "fake-only-a");
  await vault.set("orbit-test/435r/b", "fake-only-b");
  const dir = join(home, "vault");
  const entry = join(dir, hex("orbit-test/435r/b") + ".bin");
  const decoy = join(dir, "decoy.bin");
  writeFileSync(decoy, Buffer.from("decoy"));
  rmSync(entry);
  try { symlinkSync(decoy, entry, "file"); } catch (e) {
    t.skip(`이 PC 는 파일 링크를 만들 수 없어요(${(e as NodeJS.ErrnoException).code}) - 스크립트 시험이 대신 지켜요`);
    return;
  }
  assert.deepEqual(await vault.getMany!(["orbit-test/435r/a", "orbit-test/435r/b"]), [undefined, undefined]);
  assert.equal((await vault.status()).ok, false);
});

test("리뷰3 금고의 줄 약속은 읽은 결과를 붙잡지 않아요 - getMany · get 둘 다", async () => {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  const made: WeakRef<object>[] = [];
  const run: VaultRun = async (_file, _args, _env, stdin) => {
    const q = JSON.parse(stdin) as { op: string; names?: string[] };
    const result = q.op === "getMany" ? { code: 0, stdout: (q.names ?? []).map((_n, i) => `${i} ok ${b64("fake-only-token-" + i)}\n`).join(""), stderr: "" }
      : q.op === "get" ? { code: 0, stdout: b64("fake-only-token"), stderr: "" } : { code: 0, stdout: "", stderr: "" };
    made.push(new WeakRef(result));
    return result;
  };
  const vault = createVault({ home: tmp("orbit-435r-gc-"), platform: "win32", env: {}, find: () => "fake-powershell", run });
  const collected = async () => {
    for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); gc(); }
    return made.at(-1)!.deref() === undefined;
  };
  assert.equal((await vault.getMany!(refsOf(3))).length, 6);
  assert.equal(made.length, 2, "자기 시험 + 여러 항목 읽기 한 번");
  assert.equal(await collected(), true, "여러 항목 읽기의 출력(모든 토큰)이 다음 금고 호출까지 메모리에 남아요");
  assert.equal(await vault.get("deploy/dpt-0/token"), "fake-only-token");
  assert.equal(await collected(), true, "하나 읽기의 출력이 다음 금고 호출까지 메모리에 남아요");
});

test("리뷰4 토큰을 못 읽은 대상은 규칙 값을 모두 가리고 까닭을 붙여요 - 토큰과 같은 옛 꼴 값도 새지 않아요", async () => {
  const w = await deployWorld();
  const legacy = "d4".repeat(16); // 토큰 꼴 검사(11 로 시작하는 v2)로는 못 잡는 옛 토큰
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "username", value: "fixture-user" })).status, 200);
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "token", value: legacy })).status, 200);
  dbRun(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({
    CHANNEL: { kind: "fixed", value: "stable" }, CHOICE: { kind: "enum", values: ["blue", legacy] },
  }), w.target.id);
  const known = await w.list();
  assert.equal(known.target.parametersHidden, undefined);
  assert.deepEqual(known.target.parameters, { CHANNEL: { kind: "fixed", value: "stable" }, CHOICE: { kind: "enum", values: ["blue", "***"] } });

  w.broken.add(w.tokenKey);
  const hidden = await w.list();
  assert.ok(!hidden.text.includes(legacy), "토큰을 못 읽은 대상에서 토큰과 같은 값이 그대로 나갔어요");
  assert.ok(!hidden.text.includes("stable") && !hidden.text.includes("blue"));
  assert.equal(hidden.target.parametersHidden, "token-unverified");
  assert.deepEqual(hidden.target.parameters, {
    CHANNEL: { kind: "fixed", value: PARAMETER_UNVERIFIED }, CHOICE: { kind: "enum", values: [PARAMETER_UNVERIFIED, PARAMETER_UNVERIFIED] },
  });
});

test("리뷰4 가린 자리는 금고가 돌아온 뒤 고쳐도 옛 값 그대로(FX17-1 왕복) - 옛 값이 없는 자리 · 줄 수가 다른 선택값은 거절", async () => {
  const w = await deployWorld();
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "username", value: "fixture-user" })).status, 200);
  assert.equal((await w.api.put(`${w.path}/secret`, { field: "token", value: "fixture-token" })).status, 200);
  w.broken.add(w.tokenKey);
  const shown = (await w.list()).target;
  w.broken.delete(w.tokenKey);
  const before = w.stored();
  const orphan = await w.api.patch(w.path, { version: w.version(), parameters: { ...shown.parameters, NEW: { kind: "fixed", value: PARAMETER_UNVERIFIED } } });
  assert.equal(orphan.status, 400, orphan.text);
  assert.match(orphan.text, /가린 값은 그 자리에 그대로/);
  const longer = await w.api.patch(w.path, { version: w.version(), parameters: { ...shown.parameters, CHOICE: { kind: "enum", values: [PARAMETER_UNVERIFIED, PARAMETER_UNVERIFIED, "teal"] } } });
  assert.equal(longer.status, 400, longer.text);
  assert.equal(w.stored(), before);
  const saved = await w.api.patch(w.path, { version: w.version(), parameters: { ...shown.parameters, CHOICE: { kind: "enum", values: [PARAMETER_UNVERIFIED, "teal"] } } });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual((JSON.parse(w.stored()) as Target).parameters, { CHANNEL: { kind: "fixed", value: "stable" }, CHOICE: { kind: "enum", values: ["blue", "teal"] } });
  assert.equal((saved.json as { parametersHidden?: string }).parametersHidden, undefined, "토큰을 다시 읽으면 가리지 않아요");
});

test("리뷰4 가린 글을 그대로 카드 받기에 보내면 서버가 거절해요 - 고정값은 FIXED_PARAMETER_CHANGED, 선택값은 BAD_INPUT", () => {
  const target = { parameters: { CHANNEL: { kind: "fixed", value: "stable" }, CHOICE: { kind: "enum", values: ["blue", "green"] } } } as unknown as Target;
  assert.throws(() => cardParameters(target, { CHANNEL: PARAMETER_UNVERIFIED, CHOICE: "blue" }), /FIXED_PARAMETER_CHANGED/);
  assert.throws(() => cardParameters(target, { CHOICE: PARAMETER_UNVERIFIED }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  assert.deepEqual(cardParameters(target, { CHOICE: "green" }), { CHANNEL: "stable", CHOICE: "green" });
});
