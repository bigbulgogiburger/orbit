// ORB-435 - 금고 여러 항목 읽기(getMany). Windows 는 PowerShell 한 번에 여러 항목을 푼다.
// 가짜 도구로 호출 수 · 넘기는 것(이름 hash 만) · 일부 실패 · 출력 어긋남을 재고, Windows 에서는 실제 DPAPI 로 한 번 더 잰다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { createVault, VAULT_MAX_BYTES, type VaultRun } from "../../src/vault/index.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
after(cleanupAll);

const hex = (ref: string) => createHash("sha256").update(ref).digest("hex");
type Call = { args: string[]; stdin: string; maxBuffer?: number; q: { op: string; names?: string[]; key?: string } };

/** 가짜 PowerShell - 받은 stdin JSON 으로 답한다. answer 가 getMany 의 출력을 정한다(기본: 저장된 값은 ok, 없으면 missing). */
function fakeWindows(store: Map<string, string>, answer?: (names: string[]) => { code: number; stdout: string }) {
  const calls: Call[] = [];
  const run: VaultRun = async (_file, args, _env, stdin, _cwd, maxBuffer) => {
    const q = JSON.parse(stdin) as Call["q"];
    calls.push({ args, stdin, maxBuffer, q });
    if (q.op === "status") return { code: 0, stdout: "", stderr: "" };
    if (q.op === "getMany") {
      const names = q.names ?? [];
      const r = answer?.(names) ?? { code: 0, stdout: names.map((n, i) => {
        const v = store.get(n);
        return v === undefined ? `${i} missing\n` : `${i} ok ${Buffer.from(v).toString("base64")}\n`;
      }).join("") };
      return { ...r, stderr: "" };
    }
    if (q.op === "get") {
      const v = store.get(q.key!);
      return v === undefined ? { code: 3, stdout: "", stderr: "" } : { code: 0, stdout: Buffer.from(v).toString("base64"), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const vault = createVault({ home: tmp("orbit-435-vault-"), platform: "win32", env: {}, find: () => "fake-powershell", run });
  return { vault, calls };
}

const refsOf = (n: number) => Array.from({ length: n }, (_, i) => [`deploy/dpt-${i}/token`, `deploy/dpt-${i}/username`]).flat();

test("ORB-435 getMany 는 항목 수와 무관하게 PowerShell 한 번 - 처음 한 번만 자기 시험(status)이 더 붙어요", async () => {
  const store = new Map<string, string>([[hex("deploy/dpt-0/token"), "fake-token-0-한글"], [hex("deploy/dpt-0/username"), "bench"], [hex("deploy/dpt-3/token"), "fake-token-3"]]);
  const { vault, calls } = fakeWindows(store);
  const two = await vault.getMany!(refsOf(1));
  assert.deepEqual(two, ["fake-token-0-한글", "bench"]);
  assert.deepEqual(calls.map((c) => c.q.op), ["status", "getMany"], "처음(차가울 때)은 자기 시험 + 한 번");
  for (const n of [2, 4, 8]) {
    const before = calls.length;
    const got = await vault.getMany!(refsOf(n));
    assert.equal(calls.length - before, 1, `대상 ${n}개(항목 ${2 * n}개)도 PowerShell 한 번`);
    assert.equal(got.length, 2 * n);
    assert.equal(got[0], "fake-token-0-한글");
    assert.equal(got[2], null, "없는 항목은 null(없음)");
  }
  assert.equal((await vault.getMany!(refsOf(4)))[6], "fake-token-3");
  assert.deepEqual(await vault.getMany!([]), [], "빈 목록은 자식을 띄우지 않아요");
  assert.equal(calls.filter((c) => c.q.op === "getMany").length, 5);
});

test("ORB-435 getMany 는 ref 이름 · 값을 명령줄에 넣지 않고, stdin 에도 이름의 sha256 만 넘겨요", async () => {
  const value = 'fake-secret-"quote"-0123456789';
  const store = new Map([[hex("deploy/dpt-0/token"), value]]);
  const { vault, calls } = fakeWindows(store);
  assert.deepEqual(await vault.getMany!(["deploy/dpt-0/token", "deploy/dpt-0/username"]), [value, null]);
  const call = calls.find((c) => c.q.op === "getMany")!;
  assert.deepEqual(call.q.names, [hex("deploy/dpt-0/token"), hex("deploy/dpt-0/username")]);
  assert.equal(call.stdin.includes("deploy/dpt-0"), false, "ref 이름이 자식에게 가지 않아요");
  for (const c of calls) {
    assert.equal(c.args.join("\0").includes("deploy/dpt-0"), false);
    assert.equal(c.args.join("\0").includes(value), false);
    assert.ok(c.args.includes("-EncodedCommand"));
  }
});

test("ORB-435 이름에 따옴표 · 줄바꿈 · 대문자가 있으면 자식을 띄우기 전에 BAD_INPUT, 금고는 닫히지 않아요", async () => {
  const { vault, calls } = fakeWindows(new Map());
  for (const bad of ['deploy/a"b/token', "deploy/a\nb/token", "deploy/a'b/token", "Deploy/a/token", "deploy/a;b/token", "../x"]) {
    await assert.rejects(vault.getMany!(["deploy/ok/token", bad]), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  }
  assert.equal(calls.length, 0, "자식 0");
  assert.deepEqual(await vault.status(), { ok: true, backend: "dpapi" });
  assert.deepEqual(await vault.getMany!(["deploy/ok/token"]), [null]);
});

test("ORB-435 한 항목만 못 읽으면 그 항목만 확인 불가(undefined) - 없음으로 바꾸지 않고 나머지는 읽은 대로, 금고도 닫지 않아요", async () => {
  const store = new Map([[hex("deploy/a/token"), "fake-a"], [hex("deploy/b/token"), "fake-b"]]);
  const { vault, calls } = fakeWindows(store, (names) => ({ code: 0, stdout: names.map((n, i) =>
    n === hex("deploy/a/token") ? `${i} error\n` : store.has(n) ? `${i} ok ${Buffer.from(store.get(n)!).toString("base64")}\n` : `${i} missing\n`).join("") }));
  const got = await vault.getMany!(["deploy/a/token", "deploy/a/username", "deploy/b/token"]);
  assert.deepEqual(got, [undefined, null, "fake-b"]);
  assert.equal(got.length, 3);
  assert.ok(0 in got && got[0] === undefined, "읽지 못함(undefined)은 없음(null)과 달라요");
  const before = calls.length;
  assert.deepEqual(await vault.getMany!(["deploy/b/token"]), ["fake-b"]);
  assert.equal(calls.length - before, 1, "닫히지 않아 다음 읽기도 자식을 띄워요");
});

for (const [name, out] of [
  ["종료 코드 1", { code: 1, stdout: "0 ok ZmFrZQ==\n1 missing\n" }],
  ["줄이 하나 모자람", { code: 0, stdout: "0 ok ZmFrZQ==\n" }],
  ["줄이 하나 더 많음", { code: 0, stdout: "0 ok ZmFrZQ==\n1 missing\n2 missing\n" }],
  ["순번이 바뀜", { code: 0, stdout: "1 missing\n0 ok ZmFrZQ==\n" }],
  ["base64 가 아님", { code: 0, stdout: "0 ok not-base64!\n1 missing\n" }],
  ["모르는 낱말", { code: 0, stdout: "0 ok ZmFrZQ==\n1 maybe\n" }],
  ["앞에 다른 글", { code: 0, stdout: "warning\n0 ok ZmFrZQ==\n1 missing\n" }],
] as const) {
  test(`ORB-435 출력이 약속과 다르면(${name}) 모두 확인 불가로 돌려주고 금고를 잠깐 닫아요`, async () => {
    const { vault, calls } = fakeWindows(new Map(), () => out);
    assert.deepEqual(await vault.getMany!(["deploy/a/token", "deploy/a/username"]), [undefined, undefined]);
    const before = calls.length;
    await assert.rejects(vault.get("deploy/a/token"));
    assert.equal(calls.length, before, "닫힌 동안 자식 0");
    assert.equal((await vault.status()).ok, false);
  });
}

test("ORB-435 값이 비었거나 NUL 이 든 항목은 그 항목만 확인 불가", async () => {
  const { vault } = fakeWindows(new Map(), () => ({ code: 0, stdout: `0 ok \n1 ok ${Buffer.from("a\0b").toString("base64")}\n2 ok ${Buffer.from("fake-ok").toString("base64")}\n` }));
  assert.deepEqual(await vault.getMany!(["deploy/a/token", "deploy/b/token", "deploy/c/token"]), [undefined, undefined, "fake-ok"]);
});

test("ORB-435 여러 항목 읽기는 받을 출력 한도를 항목 수만큼 늘려요(값 하나가 64KB 까지)", async () => {
  const { vault, calls } = fakeWindows(new Map());
  await vault.getMany!(refsOf(4));
  const many = calls.find((c) => c.q.op === "getMany")!;
  assert.ok((many.maxBuffer ?? 0) >= 8 * Math.ceil(VAULT_MAX_BYTES / 3) * 4, `한도 ${many.maxBuffer}`);
  assert.equal(calls.find((c) => c.q.op === "status")!.maxBuffer, undefined, "다른 작업의 한도는 그대로");
});

test("ORB-435 macOS · Linux 금고는 지금처럼 항목마다 한 번 읽고, 못 읽은 항목만 확인 불가", async () => {
  let calls = 0;
  const run: VaultRun = async (_file, args) => {
    calls++;
    if (args[0] === "show-keychain-info") return { code: 0, stdout: "", stderr: "" };
    const ref = args[args.indexOf("-a") + 1];
    if (ref === "deploy/a/token") return { code: 0, stdout: Buffer.from("fake-a").toString("base64"), stderr: "" };
    if (ref === "deploy/c/token") return { code: 1, stdout: "", stderr: "fake-tool-error" };
    return { code: 44, stdout: "", stderr: "" };
  };
  const vault = createVault({ home: tmp("orbit-435-mac-"), platform: "darwin", env: {}, find: () => "/fake/security", run });
  assert.deepEqual(await vault.getMany!(["deploy/a/token", "deploy/a/username"]), ["fake-a", null]);
  assert.equal(calls, 3, "자기 시험 + 항목 둘");
  const got = await vault.getMany!(["deploy/a/token", "deploy/c/token"]);
  assert.equal(got[0], "fake-a");
  assert.equal(got[1], undefined, "도구가 실패한 항목은 확인 불가(없음 아님)");
});

test("ORB-435 Windows 실제 DPAPI: PowerShell 한 번에 여러 항목 - 값 · 없음 · 깨진 항목을 나눠요", { skip: process.platform !== "win32" }, async () => {
  const home = tmp("orbit-435-dpapi-");
  const spawns: string[] = [];
  const real: VaultRun = (file, args, env, stdin, cwd, maxBuffer) => new Promise((done) => {
    spawns.push((JSON.parse(stdin) as { op: string }).op);
    const p = execFile(file, args, { cwd, env, windowsHide: true, timeout: 30_000, maxBuffer: maxBuffer ?? 256 * 1024, encoding: "utf8" }, (error, stdout, stderr) =>
      done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr }));
    p.stdin?.end(stdin);
  });
  const vault = createVault({ home, run: real });
  const a = "fake-only-435-값\n" + "line-0123456789\n".repeat(40), b = 'fake-only-"435"-b';
  await vault.set("orbit-test/435/a", a);
  await vault.set("orbit-test/435/b", b);
  await vault.set("orbit-test/435/broken", "fake-only-broken");
  spawns.length = 0;
  assert.deepEqual(await vault.getMany!(["orbit-test/435/a", "orbit-test/435/missing", "orbit-test/435/b"]), [a, null, b]);
  assert.deepEqual(spawns, ["getMany"], "세 항목을 PowerShell 한 번에");
  // 한 항목의 암호문을 깨면 그 항목만 확인 불가
  const dir = join(home, "vault");
  writeFileSync(join(dir, hex("orbit-test/435/broken") + ".bin"), Buffer.from("not-a-dpapi-blob"));
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".bin")).length, 3);
  const got = await vault.getMany!(["orbit-test/435/a", "orbit-test/435/broken", "orbit-test/435/b"]);
  assert.equal(got.length, 3);
  assert.equal(got[0], a);
  assert.equal(got[1], undefined, "깨진 항목은 확인 불가(없음 아님)");
  assert.equal(got[2], b);
  assert.deepEqual(await vault.status(), { ok: true, backend: "dpapi" }, "한 항목 실패로 금고를 닫지 않아요");
});
