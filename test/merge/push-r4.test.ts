// 원격 push 리뷰 델타 3(ORB-199 R4) — 실제 저장소에서 돌 때와 깨끗한 임시 저장소에서 돌 때 달라지는 것(주소·객체 형식·확장)과 LFS 판정의 기준.
import assert from "node:assert/strict";
import fs, { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve, win32 } from "node:path";
import test, { after, afterEach } from "node:test";
import { mergeNow } from "../../src/merge/merge.ts";
import { isLfsPointer, isLocalPath, lfsInUseFor, pinLocalPath, previewPush, probeCleanRepo, pushNow, pushSpawns } from "../../src/merge/push.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { IDENTITY, decide, gateOf, mergeWorld, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
});

const fwd = (p: string): string => p.replace(/\\/g, "/");
const req = (w: World) => ({ projectId: w.projectId, path: w.path, person: w.owner, via: web });
const tipOf = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${"b".repeat(64)}\nsize 1048576\n`;

async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}

function repo(o: { format?: "sha1" | "sha256" } = {}): { dir: string; commit: (msg: string) => string } {
  const dir = tmp("orbit-push-r4-");
  git(dir, ["init", "-q", "-b", "main", ...(o.format ? [`--object-format=${o.format}`] : [])]);
  return { dir, commit: (msg) => { git(dir, ["add", "-A"]); git(dir, ["commit", "-q", "--allow-empty", "-m", msg], { configs: IDENTITY }); return git(dir, ["rev-parse", "HEAD"]).trim(); } };
}

test("ORB-199-R4 F1 리뷰 재현: core.attributesFile(저장소 밖 속성 파일)로 LFS 를 쓴 포인터 blob - 올릴 범위에 있으면 LFS(새 브랜치·원격 끝 위 모두), 어떤 속성 경로든 결과가 같다", async () => {
  const r = repo();
  writeFileSync(join(r.dir, "a.txt"), "a\n");
  const c0 = r.commit("c0");
  const attrs = join(tmp("orbit-push-attrs-"), "attributes");
  writeFileSync(attrs, "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  git(r.dir, ["config", "core.attributesFile", attrs.replace(/\\/g, "/")]);
  // git-lfs 가 없어도 같은 결과 — 올라가는 것은 포인터 내용의 blob 이다.
  writeFileSync(join(r.dir, "big.bin"), POINTER);
  const c1 = r.commit("c1 LFS 파일(.gitattributes 없음)");
  assert.equal(await lfsInUseFor(r.dir, c1, c0), true, "전역 속성 파일로 쓴 LFS 를 놓쳤다");
  assert.equal(await lfsInUseFor(r.dir, c1, null), true, "새 브랜치에서 놓쳤다");
  // 속성 파일이 아예 없어도(어떤 경로로 LFS 를 썼든) 같은 판정
  git(r.dir, ["config", "--unset", "core.attributesFile"]);
  assert.equal(await lfsInUseFor(r.dir, c1, c0), true);
  // 포인터가 원격에 이미 있는 옛 이력에만 있으면 허용
  git(r.dir, ["rm", "-q", "big.bin"]);
  const c2 = r.commit("c2 지움");
  writeFileSync(join(r.dir, "b.txt"), "b\n");
  const c3 = r.commit("c3");
  assert.equal(await lfsInUseFor(r.dir, c3, c2), false, "원격에 이미 있는 옛 이력의 포인터로 거절했다");
  assert.equal(await lfsInUseFor(r.dir, c3, c0), true, "범위 안(c1)의 포인터를 놓쳤다");
});

test("ORB-199-R4 F1 포인터 모양: 1024 바이트 초과·oid 줄 없음·규격 줄 없음 → 포인터 아님 · 옛 hawser 규격 줄·첫 줄이 다른 글인 것은 포인터(R5 - 넉넉하게)", async () => {
  assert.equal(isLfsPointer(Buffer.from(POINTER)), true);
  assert.equal(isLfsPointer(Buffer.from(POINTER.replace("git-lfs.github.com", "hawser.github.com"))), true);
  assert.equal(isLfsPointer(Buffer.from(POINTER + "x".repeat(1100))), false, "1024 초과");
  assert.equal(isLfsPointer(Buffer.from("version https://git-lfs.github.com/spec/v1\nsize 12\n")), false, "oid 줄 없음");
  // (R5) 첫 줄만 보지 않는다 — 어느 줄이든 규격 줄·oid 줄이 있으면 포인터(잘못 잡는 쪽이 안전, push-r5 참고).
  assert.equal(isLfsPointer(Buffer.from(`hello\n${POINTER}`)), true, "첫 줄이 다른 글이어도 규격 줄이 있으면 포인터로 본다");
  assert.equal(isLfsPointer(Buffer.from(`hello\noid sha256:${"b".repeat(64)}\nsize 1\n`)), false, "규격 줄이 어디에도 없음");
  const r = repo();
  writeFileSync(join(r.dir, "a.txt"), "a\n");
  const c0 = r.commit("c0");
  writeFileSync(join(r.dir, "big.txt"), POINTER + "x".repeat(1100));
  writeFileSync(join(r.dir, "nooid.txt"), "version https://git-lfs.github.com/spec/v1\nsize 12\n");
  const c1 = r.commit("포인터 비슷한 것");
  assert.equal(await lfsInUseFor(r.dir, c1, c0), false);
  assert.equal(await lfsInUseFor(r.dir, c1, null), false);
});

test("ORB-199-R4 F2 리뷰 재현: origin=../relative-remote.git(상대 로컬 경로) - 미리 보기 주소가 실제 저장소 기준 절대 경로이고, 그곳으로 올라간다", async () => {
  const { w, newOid } = await mergedWorld();
  const target = join(dirname(w.path), "MiXeD-remote.git");
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", target]);
  git(w.path, ["remote", "add", "origin", "../MiXeD-remote.git"]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.equal(fwd(realpathSync(v.url ?? "")), fwd(realpathSync(target)), "미리 보기 주소가 실제 원격 경로와 다르다");
  assert.ok(v.url?.endsWith("MiXeD-remote.git"), "목적지 대소문자를 접었다");
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(target), newOid);
});

test("reject: ORB212 C: 같은 실제 저장소의 별칭으로도 동시 push를 거절한다", async () => {
  const { w } = await mergedWorld();
  const remote = tmp("orbit-push-alias-remote-");
  git(remote, ["init", "--bare", "-q"]);
  git(w.path, ["remote", "add", "origin", remote]);
  const alias = join(tmp("orbit-push-alias-"), "repo");
  symlinkSync(w.path, alias, process.platform === "win32" ? "junction" : "dir");
  const v = await previewPush(w.app, req(w));
  const rs = await Promise.allSettled([pushNow(w.app, { ...req(w), viewHash: v.viewHash }), pushNow(w.app, { ...req(w), path: alias, viewHash: v.viewHash })]);
  const errors = rs.filter((r) => r.status === "rejected");
  assert.equal(errors.length, 1);
  assert.match(String((errors[0] as PromiseRejectedResult).reason), /PUSH_IN_PROGRESS/);
});

test("ORB212 C: 실제 저장 경로가 대소문자로 다르면 Windows만 같은 push 잠금이다", async (t) => {
  const { w } = await mergedWorld();
  const remote = tmp("orbit-push-case-remote-");
  git(remote, ["init", "--bare", "-q"]);
  git(w.path, ["remote", "add", "origin", remote]);
  const v = await previewPush(w.app, req(w));
  const store = storeFor(commonDir(w.path)).dir;
  const original = fs.realpathSync;
  let keys = 0;
  // 대소문자 구분 볼륨의 두 실제 저장 경로를 흉내 낸다. 파일·git 동작은 실제 fixture를 쓴다.
  const lookup = Object.assign(((path: fs.PathLike, ...opts: unknown[]) => {
    if (String(path) === store) return join(dirname(store), ++keys === 1 ? "Repo" : "repo");
    return (original as (...args: unknown[]) => string)(path, ...opts);
  }), { native: original.native }) as typeof fs.realpathSync;
  t.mock.method(fs, "realpathSync", lookup);
  syncBuiltinESMExports();
  try {
    const rs = await Promise.allSettled([pushNow(w.app, { ...req(w), viewHash: v.viewHash }), pushNow(w.app, { ...req(w), viewHash: v.viewHash })]);
    const busy = rs.filter((r) => r.status === "rejected" && /PUSH_IN_PROGRESS/.test(String(r.reason)));
    assert.equal(busy.length, process.platform === "win32" ? 1 : 0);
    assert.equal(keys, 2, "실제 저장 경로를 두 번 확인하지 않았다");
    assert.ok(rs.some((r) => r.status === "fulfilled"));
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("ORB-199-R4 F2 로컬 경로 가리기(R5 - 플랫폼을 밝힘): Windows 는 드라이브 경로·./x·../x·x 가 로컬, 양쪽 모두 scp 꼴·스킴 주소는 원격 · 상대 로컬만 절대 경로로", () => {
  for (const u of ["C:\\x\\r.git", "C:/x/r.git", "./r.git", "../r.git", "r.git", "/abs/r.git", "sub/dir:x.git"]) assert.equal(isLocalPath(u, "win32"), true, `win32 ${u}`);
  for (const platform of ["win32", "posix"] as const) {
    for (const u of ["git@host:org/r.git", "host:r.git", "ssh://h/r.git", "https://h/r.git", "file:///c/r.git"]) assert.equal(isLocalPath(u, platform), false, `${platform} ${u}`);
  }
  const top = "C:\\work\\repo";
  assert.equal(pinLocalPath("../r.git", top, "win32"), win32.resolve(top, "../r.git"));
  assert.equal(pinLocalPath("git@host:r.git", top, "win32"), "git@host:r.git");
  assert.equal(pinLocalPath("C:/x/r.git", top, "win32"), "C:/x/r.git");
  // 이 PC(기본값) 에서도 같은 규칙 — 기본값은 지금 플랫폼이다.
  const here = resolve(tmp("orbit-push-top-"));
  assert.equal(pinLocalPath("../r.git", here), resolve(here, "../r.git"));
});

test("ORB-199-R4 F3: SHA-256 저장소 - 깨끗한 임시 저장소도 sha256 으로 만들어지고 빌려 온 객체를 읽는다(SHA-1 도 그대로)", async () => {
  // 병합 게이트 전 과정(검사 영수증·AI 리뷰·결정 카드)을 SHA-256 저장소로 꾸미는 시험 틀이 없어, 임시 저장소 만들기(push·ls-remote 가 도는 자리)를 직접 본다.
  // 이 PC git 2.56 은 --object-format=sha256 을 지원한다(지원하지 않으면 init 이 실패해 여기서 멈춘다).
  for (const format of ["sha256", "sha1"] as const) {
    const r = repo({ format });
    writeFileSync(join(r.dir, "a.txt"), "a\n");
    const c = r.commit("c");
    assert.equal(c.length, format === "sha256" ? 64 : 40);
    const p = await probeCleanRepo(r.dir, c);
    assert.deepEqual(p, { format, has: true }, `${format}: 임시 저장소 형식·객체`);
  }
});

test("ORB-199-R4 F4: 모르는 extensions.* · info/grafts 가 있는 저장소 → REPO_SHAPE_UNSUPPORTED(원격을 읽지 않음)", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", join(tmp("orbit-push-remote-"), "x.git")]);
  git(w.path, ["config", "extensions.orbitUnknownExt", "true"]);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "REPO_SHAPE_UNSUPPORTED"], v.reason ?? "");
  assert.match(v.reason ?? "", /extensions\.orbitunknownext/);
  assert.equal(pushSpawns.calls.length, 0);
  git(w.path, ["config", "--unset", "extensions.orbitUnknownExt"]);
  const info = git(w.path, ["rev-parse", "--git-path", "info"]).trim().replace(/^(?![A-Za-z]:|\/)/, `${w.path}/`);
  mkdirSync(info, { recursive: true });
  // 실제 부모와 같은 graft 줄 — root commit(저장소 승인 키)은 바뀌지 않고 grafts 파일만 있다(부모를 지우는 graft 는 root 가 바뀌어 저장소 승인에서 먼저 FORBIDDEN).
  writeFileSync(join(info, "grafts"), `${w.s.head} ${w.s.base}\n`);
  const v2 = await previewPush(w.app, req(w));
  assert.deepEqual([v2.state, v2.code], ["refused", "REPO_SHAPE_UNSUPPORTED"], v2.reason ?? "");
  assert.match(v2.reason ?? "", /grafts/);
});
