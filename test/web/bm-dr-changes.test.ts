import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { addPerson, attachRepo, createProject } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { commit, initRepo } from "../runner/helpers.ts";
import { call, cleanup, client, login, memApp, serve } from "./helpers.ts";
import { parseChanges } from "../../src/web/changes.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const repo = initRepo({ "old.txt": "old\n", "edit.txt": "before\n" });
  const project = createProject(app, { name: "변경" }, "test");
  attachRepo(app, { repoDir: repo.dir, projectId: project.id, actor: "test" });
  unlinkSync(join(repo.dir, "old.txt"));
  writeFileSync(join(repo.dir, "binary.bin"), Buffer.from([0, 1, 2]));
  const head = commit(repo.dir, { "edit.txt": "after\n", "new.txt": "new\n", "odd\u202ename.txt": "odd\n" });
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const root = project.repos[0]?.rootCommit ?? repo.head;
  const url = `/api/projects/${project.id}/repos/${root}/changes`;
  const query = `?base=${repo.head}&head=${head}`;
  return { app, repo, head, ws, own, url, query };
}

test("DR-3: fixed range lists added/deleted/binary/control paths and preserves worktree", async () => {
  const h = await world();
  const before = git(h.repo.dir, ["status", "--porcelain=v1", "-z"]);
  const r = await h.own.get(h.url + h.query);
  assert.equal(r.status, 200, r.text);
  const data = r.json as { files: { path: string; kind: string; binary: boolean; added: number; deleted: number }[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };
  assert.equal(data.totals.files, 5);
  assert.equal(data.files.find(f => f.path === "old.txt")?.kind, "deleted");
  assert.equal(data.files.find(f => f.path === "new.txt")?.kind, "added");
  assert.equal(data.files.find(f => f.path === "binary.bin")?.binary, true);
  assert.ok(data.files.some(f => f.path === "odd\u202ename.txt"));
  assert.equal(data.truncated, false);
  assert.equal(git(h.repo.dir, ["status", "--porcelain=v1", "-z"]), before);
});

test("DR-3: session required; immutable OIDs required; unapproved repo and missing range fail", async () => {
  const h = await world();
  assert.equal((await call(h.ws.port, h.url + h.query)).status, 401);
  for (const query of ["", "?base=main&head=HEAD", `?base=${h.repo.head}&head=-x`, `?base=${h.repo.head}&head=${"f".repeat(40)}`]) {
    assert.notEqual((await h.own.get(h.url + query)).status, 200, query);
  }
  const tree = git(h.repo.dir, ["rev-parse", `${h.head}^{tree}`]).trim();
  assert.notEqual((await h.own.get(`${h.url}?base=${h.repo.head}&head=${tree}`)).status, 200, "tree id 는 커밋 범위가 아니다");
  writeFileSync(join(h.app.home, "config.json"), JSON.stringify({ schemaVersion: 0, repos: [] }));
  assert.equal((await h.own.get(h.url + h.query)).status, 403);
});

test("DR-3: summary caps files at 200 and retains complete totals", async () => {
  const h = await world();
  const files = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`many/${i}.txt`, "line\n"]));
  const head = commit(h.repo.dir, files);
  const r = await h.own.get(`${h.url}?base=${h.head}&head=${head}`);
  assert.equal(r.status, 200, r.text);
  const data = r.json as { files: unknown[]; totals: { files: number }; truncated: boolean };
  assert.equal(data.files.length, 200);
  assert.equal(data.totals.files, 205);
  assert.equal(data.truncated, true);
  assert.ok(Buffer.byteLength(r.text) < 256 * 1024);
});

test("DR-3b: small range includes patches in one response, large range reads literal file only and masks secrets", async () => {
  const h = await world();
  const small = await h.own.get(h.url + h.query);
  assert.equal(small.status, 200, small.text);
  const data = small.json as { files: { path: string; patch?: { text: string; binary: boolean } }[] };
  assert.match(data.files.find(f => f.path === "edit.txt")?.patch?.text ?? "", /-before\n\+after/);
  assert.equal(data.files.find(f => f.path === "binary.bin")?.patch?.binary, true);
  const secret = "dr-sensitive-fixture-value-123456";
  h.app.env.ORBIT_DR_TOKEN = secret;
  const head = commit(h.repo.dir, { "-x": `${secret}\n`, "big.txt": "long\n".repeat(2200) });
  const query = `?base=${h.head}&head=${head}`;
  const before = git(h.repo.dir, ["status", "--porcelain=v1", "-z"]);
  const patch = await h.own.get(`${h.url}/patch${query}&path=-x`);
  assert.equal(patch.status, 200, patch.text);
  assert.ok(!patch.text.includes(secret));
  assert.match((patch.json as { text: string }).text, /\*\*\*/);
  const big = await h.own.get(`${h.url}/patch${query}&path=big.txt`);
  assert.equal(big.status, 200, big.text);
  assert.equal((big.json as { truncated: boolean }).truncated, true);
  assert.ok((big.json as { text: string }).text.split("\n").length <= 2000);
  for (const path of ["missing", "*.txt", ":(top)big.txt", "../edit.txt"]) assert.equal((await h.own.get(`${h.url}/patch${query}&path=${encodeURIComponent(path)}`)).status, 404, path);
  assert.equal(git(h.repo.dir, ["status", "--porcelain=v1", "-z"]), before);
});

test("DR-3b: wildcard/colon/dash paths are literal Git objects, deleted/new patches and byte cap", async () => {
  const h = await world();
  const paths = ["*.js", ":(top)x", "-x", "with\ttab"];
  // Windows 파일명 제한과 무관한 실제 Git 객체. 작업 사본에 꺼내지 않는다.
  const entries = paths.map((path, i) => {
    const blob = git(h.repo.dir, ["hash-object", "-w", "--stdin"], { input: `content-${i}\n` }).trim();
    return `100644 blob ${blob}\t${path}\0`;
  }).join("");
  const tree = git(h.repo.dir, ["mktree", "-z"], { input: entries }).trim();
  const head = git(h.repo.dir, ["commit-tree", tree, "-p", h.head, "-m", "literal"], { configs: ["user.name=Test", "user.email=test@example.invalid"] }).trim();
  const query = `?base=${h.head}&head=${head}`;
  for (const [i, path] of paths.entries()) {
    const r = await h.own.get(`${h.url}/patch${query}&path=${encodeURIComponent(path)}`);
    assert.equal(r.status, 200, r.text);
    const text = (r.json as { text: string }).text;
    assert.ok(text.includes(`+content-${i}`), path);
    for (let other = 0; other < paths.length; other++) if (other !== i) assert.ok(!text.includes(`content-${other}`), path);
  }
  const old = await h.own.get(`${h.url}/patch${query}&path=edit.txt`);
  assert.equal(old.status, 200, old.text);
  assert.match((old.json as { text: string }).text, /deleted file mode/);
  const bigHead = commit(h.repo.dir, { "huge.txt": "a".repeat(250 * 1024) });
  const big = await h.own.get(`${h.url}/patch?base=${h.head}&head=${bigHead}&path=huge.txt`);
  assert.equal(big.status, 200, big.text);
  assert.equal((big.json as { truncated: boolean }).truncated, true);
  assert.ok(Buffer.byteLength((big.json as { text: string }).text) <= 200 * 1024);
});

test("DR-3: NUL parser preserves tabs/newlines in path and rejects incomplete output", () => {
  const path = "a\tb\nc";
  const raw = `:100644 100644 aaa bbb M\0${path}\0` + `1\t2\t${path}\0`;
  assert.deepEqual(parseChanges(raw).map(f => [f.path, f.added, f.deleted]), [[path, 1, 2]]);
  assert.throws(() => parseChanges(":100644 100644 aaa bbb M\0missing\0"));
});

/** h.head 의 tree 에 항목 하나를 더한(또는 바꾼) 커밋 - 이름은 바이트 그대로(Windows 파일명과 무관한 실제 Git 객체). */
function commitEntry(dir: string, parent: string, mode: string, name: Buffer, content: string): string {
  const blob = git(dir, ["hash-object", "-w", "--stdin"], { input: content }).trim();
  const keep = execFileSync("git", ["ls-tree", "-z", parent], { cwd: dir }).toString("binary").split("\0").filter(e => e !== "" && !e.endsWith(`\t${name.toString("binary")}`));
  const input = Buffer.concat([...keep.map(e => Buffer.from(`${e}\0`, "binary")), Buffer.from(`${mode} blob ${blob}\t`), name, Buffer.from("\0")]);
  const tree = execFileSync("git", ["mktree", "-z"], { cwd: dir, input }).toString().trim();
  return git(dir, ["commit-tree", tree, "-p", parent, "-m", "entry"], { configs: ["user.name=Test", "user.email=test@example.invalid"] }).trim();
}

test("DR-5(fix1): UTF-8 이 아닌 이름의 patch 를 git 이 못 찾으면 빈 성공이 아니라 못 읽음", async () => {
  const h = await world();
  const head = commitEntry(h.repo.dir, h.head, "100644", Buffer.from([0xb0, 0xa1, 0x2e, 0x74, 0x78, 0x74]), "cp949\n");
  const query = `?base=${h.head}&head=${head}`;
  const list = await h.own.get(h.url + query);
  assert.equal(list.status, 200, list.text);
  const file = (list.json as { files: { path: string }[] }).files.find(f => f.path.endsWith(".txt"));
  assert.ok(file && file.path.includes("�"), "디코드에서 바뀐 이름이 목록에 있다");
  const patch = await h.own.get(`${h.url}/patch${query}&path=${encodeURIComponent(file.path)}`);
  assert.equal(patch.status, 503, `빈 patch 를 성공으로 돌려줬다: ${patch.text}`);
  assert.match(patch.text, /이 파일의 바뀐 줄을 읽지 못했어요/, "git 실패가 아니라 diff 머리 없음 갈래에서 거절해야 한다");
  assert.ok(!patch.text.includes(h.repo.dir), "원문 경로를 내보냈다");
});

test("DR-6(fix1): 출력 상한을 넘는 patch 는 앞부분을 잘림으로 돌려주고, 작은 변경의 전체 patch 를 못 나눠도 파일 목록은 남는다", async () => {
  const h = await world();
  // 16MiB 를 넘는 diff - 상한은 그대로다
  const huge = commitEntry(h.repo.dir, h.head, "100644", Buffer.from("huge.txt"), `${"a".repeat(99)}\n`.repeat(175_000));
  const r = await h.own.get(`${h.url}/patch?base=${h.head}&head=${huge}&path=huge.txt`);
  assert.equal(r.status, 200, r.text);
  const p = r.json as { text: string; truncated: boolean; binary: boolean };
  assert.equal(p.truncated, true);
  assert.equal(p.binary, false);
  assert.ok(p.text.startsWith("diff --git "));
  assert.ok(Buffer.byteLength(p.text) <= 200 * 1024);
  // 파일 → 심볼릭 링크(typechange)는 목록 한 줄인데 patch 는 두 묶음이다 - 나누지 못해도 목록은 잃지 않는다(patch 없이, 펼치기 길로)
  const typechange = commitEntry(h.repo.dir, h.head, "120000", Buffer.from("edit.txt"), "after\n");
  const s = await h.own.get(`${h.url}?base=${h.head}&head=${typechange}`);
  assert.equal(s.status, 200, s.text);
  const data = s.json as { files: { path: string; kind: string; patch?: unknown }[]; totals: { files: number } };
  assert.equal(data.totals.files, 1);
  assert.equal(data.files[0]?.path, "edit.txt");
  assert.equal(data.files[0]?.patch, undefined);
  const one = await h.own.get(`${h.url}/patch?base=${h.head}&head=${typechange}&path=edit.txt`);
  assert.equal(one.status, 200, one.text);
  assert.ok((one.json as { text: string }).text.startsWith("diff --git "));
});
