// ORB-272 - 첫 세팅·만들기 창의 엇갈림: 「API 키로 연결」은 키 방식으로, 연결 확인은 새로 고침 뒤에도 '됨'(서버 보관, 설정이 바뀌면 다시 '확인 필요'),
// 이미 붙은 저장소를 다시 붙이면 새로 붙인 것과 다른 알림.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { type Db, one, openDb, run } from "../../src/core/db.ts";
import { getBrain, lastProbeOf, nextBrainTimestamp, probeGen, probeTicket, recordProbe } from "../../src/brains/registry.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { addPerson } from "../../src/org/projects.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import type { Brain } from "../../ui/src/lib/types.ts";
import { initRepo, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

const dbs: Db[] = [];
after(async () => {
  await cleanup();
  for (const d of dbs.splice(0)) try { d.close(); } catch { /* 닫힘 */ }
});
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Json = Record<string, any>;

async function world(now?: () => Date) {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-272-home-"), db, now, env: { ...process.env, ORBIT_DEV: "1" } });
  bootstrap(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  return { app, o: client(ws, await login(app, ws, owner.id)) };
}
const listed = async (o: Awaited<ReturnType<typeof world>>["o"], name: string) => ((await o.get("/api/brains")).json as Json).brains.find((b: Json) => b.name === name) as Brain;

test("ORB-272 S040: 「API 키로 연결」로 연 모델 창은 키 방식 - 시크릿 저장소가 되면 시크릿 저장소 키, 안 되면 환경변수 이름, 고칠 때는 저장된 방식 그대로", () => {
  const claude: brains.BrainKindOption = { kind: "claude-code", label: "Claude Code", blurb: "", authModes: ["cli-login", "vault-key", "env"], keyEnv: null as never, models: [] };
  const ok = { ok: true, reason: null } as never, no = { ok: false, reason: "시크릿 저장소 없음" } as never;
  assert.equal(brains.initialAuthMode(null, claude, ok), "cli-login", "시험 전제: 그냥 열면 구독(로그인) 방식");
  assert.equal(brains.initialAuthMode(null, claude, ok, "api-key"), "vault-key");
  assert.equal(brains.initialAuthMode(null, claude, no, "api-key"), "env", "시크릿 저장소가 안 되면 키를 환경변수 이름으로");
  assert.equal(brains.initialAuthMode("cli-login", claude, ok, "api-key"), "cli-login", "고칠 때 저장된 방식을 몰래 바꿨다");
  // 첫 세팅 버튼 → 만들기 창 → 두뇌 창까지 그 뜻이 이어진다
  assert.match(ui("components/first-setup.tsx"), /onClick=\{\(\) => openCreate\("brain", \{ preferAuth: "api-key" \}\)\}>\s*API 키로 연결/);
  assert.match(ui("components/create-dialogs.tsx"), /<BrainForm [^>]*preferAuth=\{intent\.preset\?\.preferAuth === "api-key" \? "api-key" : undefined\}/);
  assert.match(ui("components/brain-dialog.tsx"), /initialAuthMode\(storedMode, initialKind, vault, preferAuth\)/);
  // 종류를 바꿔도(Claude Code → Codex) 키 방식 그대로 - 처음 그릴 때만 따르고 종류를 바꾸면 구독으로 되돌아가면 안 된다
  const codex: brains.BrainKindOption = { ...claude, kind: "codex", label: "Codex" };
  assert.equal(brains.initialAuthMode(null, codex, ok, "api-key"), "vault-key");
  const dialog = ui("components/brain-dialog.tsx");
  const pick = dialog.slice(dialog.indexOf("const pickKind = "), dialog.indexOf("const pickKind = ") + 300);
  assert.match(pick, /setMode\(initialAuthMode\(null, k, vault, preferAuth\)\)/, "종류를 바꾸면 「API 키로 연결」의 뜻을 잃는다");
});

test("ORB-272 S042: 연결 확인 결과를 서버가 지문과 함께 두어 새로 고침 뒤에도 첫 세팅 ① 이 '됨' - 설정이 바뀌면 다시 '확인 필요'", async () => {
  const { o } = await world();
  assert.equal((await o.post("/api/brains", { name: "first", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } })).status, 200);
  const before = await listed(o, "first");
  assert.equal(before.lastProbe, null, "확인하지 않았는데 결과가 있다");
  assert.equal(setup.brainStep({ brains: [before] }, false, {}).state, "unknown");
  const probe = await o.post("/api/brains/first/probe");
  assert.equal(probe.status, 200, probe.text);
  // 새로 고침 = 이 카드의 결과(probes) 없이 목록만 다시 읽음
  const after1 = await listed(o, "first");
  assert.equal(after1.lastProbe?.status, (probe.json as Json).status);
  assert.equal(after1.lastProbe?.at, (probe.json as Json).at);
  assert.equal(setup.brainStep({ brains: [after1] }, false, {}).state, (probe.json as Json).status === "fail" ? "todo" : "done", "새로 고침 뒤 방금 끝낸 단계가 다시 '확인 필요'");
  // 카드에서 돌린 결과의 지문은 서버가 붙인 lastProbe 와 상관없다(넣으면 확인할 때마다 스스로 무효)
  assert.equal(setup.authPrint(after1), setup.authPrint(before));
  // 설정이 바뀌면(같은 이름으로 고치기) 옛 결과는 쓰지 않는다
  assert.equal((await o.post("/api/brains", { name: "first", kind: "fake", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } })).status, 200);
  const changed = await listed(o, "first");
  assert.equal(changed.lastProbe, null, "설정이 바뀌었는데 옛 연결 확인을 그대로 보였다");
  assert.equal(setup.brainStep({ brains: [changed] }, false, {}).state, "unknown");
  // 지우고 같은 이름·같은 설정으로 다시 만들어도 옛 결과가 따라오지 않는다
  assert.equal((await o.post("/api/brains/first/probe")).status, 200);
  assert.notEqual((await listed(o, "first")).lastProbe, null, "시험 전제: 다시 확인한 결과가 있다");
  assert.equal((await o.del("/api/brains/first")).status, 200);
  assert.equal((await o.post("/api/brains", { name: "first", kind: "fake", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } })).status, 200);
  assert.equal((await listed(o, "first")).lastProbe, null, "지운 모델의 연결 확인이 새 모델에 따라왔다");
  // 모양이 이상한 lastProbe 는 모름
  assert.equal(setup.statusFor({ ...changed, lastProbe: { status: "great", at: "x" } } as never, {}), undefined);
  assert.equal(setup.statusFor({ ...changed, lastProbe: "pass" } as never, {}), undefined);
  // 첫 세팅 줄도 같은 판정(statusFor)으로 그린다
  assert.match(ui("components/first-setup.tsx"), /const st = statusFor\(b, probes\);/);
});

test("ORB-272 S059·S104: 이미 붙은 저장소를 '새 프로젝트로' 다시 붙이면 서버가 reattached 를 알리고, 알림은 파랑 '이미 … 데려왔어요'", async () => {
  const { o } = await world();
  const { dir } = initRepo({ "a.txt": "a\n" });
  const first = await o.post("/api/repos", { path: dir, projectId: "" });
  assert.equal(first.status, 200, first.text);
  assert.equal((first.json as Json).reattached, false);
  const again = await o.post("/api/repos", { path: dir, projectId: "" });
  assert.equal(again.status, 200, again.text);
  assert.equal((again.json as Json).reattached, true, "다시 붙였는데 새로 붙인 것처럼 알렸다");
  assert.equal((again.json as Json).id, (first.json as Json).id, "새 프로젝트가 생겼다");
  // 이미 붙은 그 프로젝트를 골라 다시 붙여도 reattached
  assert.equal(((await o.post("/api/repos", { path: dir, projectId: (first.json as Json).id })).json as Json).reattached, true);
  // 프로젝트 모양은 그대로(목록·상세와 같은 칸) - reattached 만 더한다
  assert.equal(((await o.get(`/api/projects/${(first.json as Json).id}`)).json as Json).project.reattached, undefined);
  const t1 = setup.attachToast(first.json as never), t2 = setup.attachToast(again.json as never);
  assert.equal(t1.tone, "ok");
  assert.match(t1.text, /^붙였어요: /);
  assert.equal(t2.tone, "info");
  assert.match(t2.text, /^이미 .+ 프로젝트에 붙어 있어 그리로 데려왔어요 - 새 프로젝트는 만들지 않았어요$/);
  assert.notEqual(t1.text, t2.text);
});

test("ORB-272 S042: 키만 바꿔도, 확인하는 도중 지우고 같은 설정으로 다시 만들어도 옛 결과를 '됨'으로 쓰지 않는다", async () => {
  const fixed = new Date(); // 시계를 멈춰 지우고 다시 만든 줄의 시각이 앞 줄과 같게 - 줄 세대만으로는 못 가리는 경우
  const { app, o } = await world(() => fixed);
  const body = { name: "gen", kind: "fake", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } };
  assert.equal((await o.post("/api/brains", body)).status, 200);
  const profile = getBrain(app, "gen");
  const pass = { status: "pass", at: new Date().toISOString(), keyPresent: true } as never;
  // 키 바꾸기 = 프로필·키 유무는 그대로, 키 참조와 고친 시각만 바뀐다(setBrainKey 와 같은 줄 갱신)
  assert.equal(recordProbe(app, profile, pass, probeTicket(app, "gen")), true);
  const genBefore = (await listed(o, "gen")).probeGen;
  assert.notEqual(lastProbeOf(app, profile, true), null, "시험 전제: 방금 확인한 결과가 보인다");
  run(app.db, "UPDATE brains SET key_ref = ?, updated_at = ? WHERE name = ?", "orbit/brain/gen/second", nextBrainTimestamp(app, one<{ updated_at: string }>(app.db, "SELECT updated_at FROM brains WHERE name = ?", "gen")!.updated_at), "gen");
  assert.equal(lastProbeOf(app, profile, true), null, "새 키를 확인하지 않았는데 옛 키의 '됨'을 보였다");
  // 화면도: 키만 바꿔도 목록의 세대 지문이 달라져, 이 카드에서 돌린 옛 결과(probes)를 버린다
  const rotated = await listed(o, "gen");
  assert.equal(typeof rotated.probeGen, "string");
  assert.notEqual(rotated.probeGen, genBefore, "키를 바꿨는데 세대 지문이 같다");
  const seen = { gen: { probe: { status: "pass", checks: [], version: null, at: "x" }, auth: setup.authPrint({ ...rotated, probeGen: genBefore }) } } as never;
  assert.equal(setup.statusFor({ ...rotated, probeGen: genBefore }, seen), "pass", "시험 전제: 같은 세대면 이 카드의 결과를 쓴다");
  assert.equal(setup.statusFor(rotated, seen), undefined, "키를 바꿨는데 이 카드의 옛 '연결됨'을 그대로 보였다");
  // 확인 시작 → (도중에) 지우고 같은 설정으로 다시 만듦 → 늦게 끝난 확인은 남기지 않는다(시계가 멈춰 두 줄의 세대가 똑같은 경우까지)
  const race = { ...body, name: "race" };
  assert.equal((await o.post("/api/brains", race)).status, 200);
  const raceProfile = getBrain(app, "race");
  const started = probeTicket(app, "race"), genBeforeDelete = probeGen(app, "race");
  assert.equal((await o.del("/api/brains/race")).status, 200);
  assert.equal((await o.post("/api/brains", race)).status, 200);
  assert.equal(probeGen(app, "race"), genBeforeDelete, "시험 전제: 시계가 멈춰 다시 만든 줄의 세대가 앞 줄과 같다");
  assert.equal(recordProbe(app, raceProfile, pass, started), false, "지우기 전에 시작한 확인을 새 모델에 남겼다");
  assert.equal((await listed(o, "race")).lastProbe, null);
  // 확인 API 도 시작할 때의 세대를 넘긴다
  assert.match(readFileSync(new URL("../../src/web/api/core.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n"), /const ticket = probeTicket\(app, profile\.name\);[^\n]*\n\s*const p = await probeBrain\(app, profile, true\);\n\s*recordProbe\(app, profile, p, ticket\);/);
});

test("ORB-272 목록에 붙은 연결 확인 칸(lastProbe·probeGen)은 고쳐 저장할 때 다시 보내지 않는다 - 확인한 모델도 그대로 고칠 수 있다", async () => {
  const { o } = await world();
  assert.equal((await o.post("/api/brains", { name: "edit", kind: "fake", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } })).status, 200);
  assert.equal((await o.post("/api/brains/edit/probe")).status, 200);
  const b = await listed(o, "edit");
  assert.notEqual(b.lastProbe, null, "시험 전제: 확인 결과가 붙어 있다");
  const body = brains.storedProfile(b);
  assert.equal("lastProbe" in body || "probeGen" in body, false, "표시 전용 칸을 서버로 돌려보냈다");
  const saved = await o.post("/api/brains", { ...body, timeoutSec: 20 });
  assert.equal(saved.status, 200, saved.text);
});

test("ORB-272 S042: 연결 확인은 이 데몬이 켜져 있는 동안만 '됨' - 데몬을 다시 켜면(환경변수·로그인이 달라졌을 수 있어) 다시 '확인 필요'", async () => {
  const { app, o } = await world();
  assert.equal((await o.post("/api/brains", { name: "boot", kind: "fake", permission: "read-only", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } })).status, 200);
  assert.equal((await o.post("/api/brains/boot/probe")).status, 200);
  const profile = getBrain(app, "boot");
  assert.notEqual(lastProbeOf(app, profile, null), null, "시험 전제: 같은 데몬에서는 결과가 보인다");
  const restarted = makeApp({ home: app.home, db: app.db, env: { ...process.env, ORBIT_DEV: "1" } });
  assert.equal(lastProbeOf(restarted, getBrain(restarted, "boot"), null), null, "데몬을 다시 켰는데 옛 연결 확인을 '됨'으로 보였다");
});
