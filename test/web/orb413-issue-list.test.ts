import assert from "node:assert/strict";
import { after, test } from "node:test";
import { run, tx } from "../../src/core/db.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { type WorkItem, createWork } from "../../src/org/work.ts";
import { consumeLoginToken, mintLoginToken } from "../../src/web/auth.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("FX14b ORB-413 list responses query login hashes once and refresh them for the next request", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "Owner" }, "test");
  const project = createProject(app, { name: "Project" }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const listPath = `/api/work?projectId=${project.id}`;
  tx(app.db, () => {
    for (let i = 0; i < 500; i++) createWork(app, { projectId: project.id, title: `Issue ${i}`, body: "ordinary body" }, "test");
  });
  const prepare = app.db.prepare;
  const queries = { table: 0, hashes: 0 };
  app.db.prepare = function (sql) {
    if (sql.includes("sqlite_master") && sql.includes("'web_tokens'")) queries.table++;
    if (sql.includes("SELECT token_hash FROM web_tokens")) queries.hashes++;
    return prepare.call(this, sql);
  };
  const read = async (path: string, key: "items" | "work") => {
    queries.table = queries.hashes = 0;
    const response = await api.get(path);
    assert.equal(response.status, 200);
    return (response.json as Record<typeof key, WorkItem[]>)[key];
  };
  try {
    assert.equal((await read(listPath, "items")).length, 500);
    assert.deepEqual(queries, { table: 0, hashes: 0 });

    const first = mintLoginToken(app, owner.id);
    const stillActive = mintLoginToken(app, owner.id);
    const ordinary = "a".repeat(32);
    const setText = (title: string, body: string) => run(app.db, "UPDATE work_items SET title = ?, body = ? WHERE project_id = ?", title, body, project.id);
    setText(`Issue ${first}`, `Details ${stillActive} ${ordinary}`);
    const list = await read(listPath, "items");
    assert.equal(list.length, 500);
    assert.ok(list.every((item) => item.title === "Issue ***" && item.body === `Details *** ${ordinary}`));
    const listQueries = { ...queries };

    // Minting prunes used hashes. Consume after minting so the used hash is still present.
    const issuedLater = mintLoginToken(app, owner.id);
    assert.equal(consumeLoginToken(app, first), owner.id);
    setText(`Issue ${issuedLater}`, `Details ${first} ${stillActive} ${ordinary} /login?t=${first}`);
    const expectedBody = `Details ${first} *** ${ordinary} /login?t=***`;
    const refreshedList = await read(listPath, "items");
    assert.equal(refreshedList.length, 500);
    assert.ok(refreshedList.every((item) => item.title === "Issue ***"), "the same work list did not mask the newly issued token");
    assert.ok(refreshedList.every((item) => item.body === expectedBody), "the same work list should preserve the used bare token and mask the explicit link");
    const refreshQueries = { ...queries };
    const detail = await read(`/api/projects/${project.id}`, "work");
    assert.equal(detail.length, 200);
    assert.ok(detail.every((item) => item.title === "Issue ***" && item.body === expectedBody));
    const once = { table: 1, hashes: 1 };
    assert.deepEqual({ list: listQueries, refreshedList: refreshQueries, project: queries }, { list: once, refreshedList: once, project: once });
  } finally {
    app.db.prepare = prepare;
  }
});
