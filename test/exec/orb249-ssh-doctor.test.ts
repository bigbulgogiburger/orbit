// ORB-249 감사(J-32) — ssh 실행 장소 검진이 '원격에 닿지 못했다 — ssh: Could not resolve hostname …'(반말+영어 원문)만 보이던 것:
// 요약은 해요체 한국어 + 무엇을 확인할지(다음 길), ssh 원문은 detail(화면의 접힌 '자세히')로. 도구 표 'ssh ✓ 사용 가능'과 원격 실패가 헷갈리지 않게 표지 글을 나눈다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { createLocation, doctorLocation } from "../../src/exec/index.ts";
import { sshProblem } from "../../src/exec/doctor.ts";
import { previewSshLocation } from "../../src/exec/ssh-preview.ts";
import { createHash } from "node:crypto";
import { makeApp } from "../helpers/app.ts";
import { git } from "../../src/runner/git.ts";
import { cleanupAll, commit, initRepo, tmp } from "../runner/helpers.ts";
import { fakeBin } from "./helpers.ts";
import { toolVerdict } from "../../ui/src/lib/exec-doctor.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => { for (const d of dbs) d.close(); });
after(cleanupAll);

const ENGLISH = /[A-Za-z]{4,}/;
const plain = (s: string): string => s.replace(/~\/\.ssh\/config|ssh/g, "");

test("ORB-249 sshProblem: ssh 원문마다 해요체 한 줄 + 다음 길 - 영어 원문은 요약에 없다", () => {
  const cases: [string, RegExp][] = [
    ["ssh: Could not resolve hostname build.example.invalid: nodename nor servname provided, or not known", /호스트 이름을 찾지 못했어요 - .*호스트 이름.*확인해 주세요/],
    ["ssh: Could not resolve hostname x: Name or service not known", /호스트 이름을 찾지 못했어요/],
    ["dev@build: Permission denied (publickey).", /접속을 거절했어요 - .*키가 원격 계정에 등록돼 있는지/],
    ["ssh: connect to host b port 22: Connection refused", /ssh 포트에 닿지 못했어요 - .*포트·방화벽/],
    ["ssh: connect to host b port 22: Operation timed out", /ssh 포트에 닿지 못했어요/],
    ["Host key verification failed.", /지문을 확인하지 못했어요 - .*터미널에서 한 번 ssh 로 접속/],
    ["kex_exchange_identification: read: Connection reset by peer", /원격 연결을 확인하지 못했어요 - '자세히'에서/],
    ["", /원격 연결을 확인하지 못했어요 - 서버 설정을 확인한 뒤 다시 시험해 주세요/],
  ];
  for (const [stderr, want] of cases) {
    const s = sshProblem(stderr);
    assert.match(s, want, stderr);
    assert.match(s, /요 - /, `해요체 + 다음 길이 아니다: ${s}`);
    assert.doesNotMatch(s, /했다|못했다|없다/, `반말: ${s}`);
    assert.doesNotMatch(plain(s), ENGLISH, `요약에 영어 원문: ${s}`);
  }
});

test("ORB-249 doctorLocation(ssh): 닿지 못함·원격 저장소 없음 - reason 은 한국어 다음 길, ssh 원문은 detail 에만", async () => {
  const bin = fakeBin(["ssh"]);
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-orb249-ssh-home-"), db, env: bin.env({ ...process.env }) });
  bootstrap(app);
  const remoteTop = tmp("orbit-orb249-remote-");
  const { dir } = initRepo({ "a.txt": "a\n" });
  git(remoteTop, ["clone", "-q", dir, join(remoteTop, "repo")]);
  bin.set({ ssh: { map: [["/srv/r", remoteTop]] } });
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", remoteRoot: "/srv/r/repo" } }, "test");
  createLocation(app, { kind: "ssh", name: "nowhere", config: { host: "build.example.invalid", remoteRoot: "/srv/r/missing" } }, "test");
  const ok = await doctorLocation(app, "far", "test");
  assert.equal(ok.ok, true, ok.reason ?? "");
  assert.equal(ok.detail ?? null, null);
  assert.ok(ok.warnings.includes("격리 아님 - 모델만 원격에서 돌고 검사는 이 PC 에서 돌아요"), JSON.stringify(ok.warnings));

  const missing = await doctorLocation(app, "nowhere", "test");
  assert.equal(missing.ok, false);
  assert.equal(missing.unreachable, undefined);
  assert.match(missing.reason ?? "", /원격 저장소\(\/srv\/r\/missing\)를 찾지 못했어요 - .*원격 경로가 맞는지/);
  assert.ok((missing.detail ?? "").length > 0, "원격 저장소가 없는데 원문(자세히)이 없다");

  bin.set({ ssh: { fail: true } });
  const down = await doctorLocation(app, "far", "test");
  assert.equal(down.ok, false);
  assert.equal(down.unreachable, true);
  assert.match(down.reason ?? "", /ssh 포트에 닿지 못했어요 - /);
  assert.doesNotMatch(down.reason ?? "", /Connection refused/, "요약에 ssh 원문이 그대로 있다");
  assert.match(down.detail ?? "", /Connection refused/, "ssh 원문이 '자세히'에 없다");

  const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
  createLocation(app, { kind: "ssh", name: "pinned", config: { host: "build.example.invalid", remoteRoot: "/srv/r/repo" } },
    "test", { key: "ssh-ed25519 " + key, fingerprint });
  for (const [failure, expected] of [
    ["Host key verification failed.", /확인한 서버와 달라요/],
    ["dev@build: Permission denied (publickey).", /접속을 거절했어요/],
    ["ssh exited unexpectedly", /연결을 확인하지 못했어요/],
  ] as const) {
    bin.set({ ssh: { failure } });
    const result = await doctorLocation(app, "pinned", "test");
    assert.equal(result.ok, false);
    assert.equal(result.unreachable, undefined);
    assert.match(result.reason ?? "", expected);
  }
});

test("ORB-249 화면: 도구 설치와 실행 환경 연결은 별도 표지로 보이고 헬스 체크 실패 이유를 표시한다", () => {
  const src = readFileSync(new URL("../../ui/src/pages/exec.tsx", import.meta.url), "utf8");
  assert.match(src, /<b className="text-sm">\{tool\} 프로그램<\/b>/);
  // 도구 표지 글은 toolVerdict 한 곳(ORB-297 S60 — 기본 엔진 꺼짐을 따로)
  assert.match(src, /<StateBadge k=\{d\.ok \? "pass" : "fail"\} text=\{toolVerdict\(d\)\} \/>/);
  assert.equal(toolVerdict({ ok: true, reason: null }), "이 PC 에 있음");
  assert.equal(toolVerdict({ ok: false, reason: "설치 안 됨 - PATH 에서 ssh 실행 파일을 찾지 못했어요" }), "쓸 수 없음");
  assert.match(src, /<StateBadge k=\{doc\.ok \? "pass" : "fail"\} text=\{locationVerdict\(doc\)\} \/>/);
  assert.match(src, /<Stethoscope \/> 연결 확인<\/ActionButton>/);
  assert.match(src, /\{doc\.reason && <p role="status"[^>]*>\{doctorReasonText\(doc\.reason\)\}<\/p>\}/);
  assert.match(src, /\{doc && !doc\.ok && <DoctorDetail text=\{doc\.detail\} \/>\}/, "실행 환경 헬스 체크 원문(자세히)이 화면에 없다");
});

test("S4 SSH preview looks up the local HEAD object in the remote repository without comparing checkout branches", async () => {
  const bin = fakeBin(["ssh"]);
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-s4-preview-"), db, env: bin.env() });
  const { dir, head: original } = initRepo({ "a.txt": "a\n" });
  const present = commit(dir, { "a.txt": "present\n" });
  const remote = tmp("orbit-s4-repository-");
  const remoteRepo = join(remote, "app");
  git(remote, ["clone", "-q", "--no-hardlinks", dir, remoteRepo]);
  git(remoteRepo, ["checkout", "--detach", original]);
  assert.notEqual(git(remoteRepo, ["rev-parse", "HEAD"]).trim(), present);
  bin.set({ ssh: { map: [["/srv/s4", remote]] } });
  const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const pin = { key: "ssh-ed25519 " + key, fingerprint: "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64url").replace(/-/g, "+").replace(/_/g, "/") };
  const config = { host: "build.example.invalid", user: "dev", port: 22, remoteRoot: "/srv/s4/app" };
  const result = await previewSshLocation(app, config, pin, dir);
  assert.deepEqual({ ...result, ms: null }, { connected: true, git: true, hasCommit: true, commitShort: present.slice(0, 7), ms: null });
  assert.ok(Number.isFinite(result.ms) && result.ms >= 0);
  const absent = commit(dir, { "a.txt": "absent\n" });
  const missing = await previewSshLocation(app, config, pin, dir);
  assert.deepEqual({ ...missing, ms: null }, { connected: true, git: true, hasCommit: false, commitShort: null, ms: null });
  const unknown = await previewSshLocation(app, config, pin);
  assert.deepEqual({ ...unknown, ms: null }, { connected: true, git: true, hasCommit: null, commitShort: null, ms: null });
  const calls = bin.calls();
  assert.equal(calls.length, 5, "one repository check per preview and one object lookup per local commit");
  assert.ok(calls.every(call => call.tool === "ssh" && call.argv.includes("StrictHostKeyChecking=yes")));
  assert.deepEqual(calls.filter(call => call.argv.includes("cat-file")).map(call => call.argv.slice(-3)),
    [["cat-file", "-t", present], ["cat-file", "-t", absent]]);
  await assert.rejects(previewSshLocation(app, config, { ...pin, key: pin.key + "\nextra" }, dir), /열쇠를 읽지 못했어요/);
  assert.equal(bin.calls().length, 5);
  bin.set({ ssh: { map: [["/srv/s4", remote]], failOn: "cat-file" } });
  const interrupted = await previewSshLocation(app, config, pin, dir);
  assert.equal(interrupted.connected, false, "a lost connection must not be treated as a missing object");
  assert.equal(interrupted.hasCommit, null);
  assert.equal(interrupted.commitShort, null);
});
