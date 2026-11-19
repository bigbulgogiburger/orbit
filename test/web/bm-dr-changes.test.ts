import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { addPerson, attachRepo, createProject } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { commit, initRepo } from "../runner/helpers.ts";
import { call, cleanup, client, login, memApp, serve } from "./helpers.ts";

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
