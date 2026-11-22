import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { pinPath } from "../../src/runner/policy.ts";
import { attentionAsync, type ReadCard } from "../../src/web/attention.ts";
import { type CardState, answerGitCard, applyGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { commit, initRepo, policyText } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);

test("ORB-371: stable attention reads share a card calculation and changed evidence invalidates it", async () => {
  let clockReads = 0;
  const app = memApp({ now: () => { clockReads++; return new Date(); } });
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const viewer = addPerson(app, { name: "열람", role: "viewer" }, "test");
  const { dir } = initRepo({ ".orbit/policy.json": policyText(), "plain.txt": "base\n" });
  const project = addRepo(app, { repoDir: dir, name: "기다리는 카드", actor: "test" });
  const root = project.repos[0]!.rootCommit;
  git(dir, ["switch", "-c", "topic"]);
  commit(dir, { "plain.txt": "first change\n" });
  let calculations = 0;
  let state: CardState = { available: false };
  const read: ReadCard = async (path, head, base) => {
    // cardState samples app.now when it calculates freshness and expiration.
    const before = clockReads;
    state = await cardState(app, path, head, base, undefined, true);
    calculations += clockReads - before;
    return state;
  };
  const attention = () => attentionAsync(app, owner, read);
  const first = await attention();
  assert.ok(state.available);
  assert.equal(calculations, 1);
  assert.deepEqual(await attention(), first);
  assert.equal(calculations, 1, "two unchanged requests require only one card calculation");

  const actor = `person:${owner.id}`;
  const issued = await issueGitCard(app, dir, actor, {});
  assert.equal((await attention()).counts.decide, 1, "a card issued since the warm read must appear");
  assert.equal(calculations, 2);
  assert.equal((await attentionAsync(app, viewer, read)).counts.decide, 0);
  assert.equal(calculations, 2, "composition checks the new person's permissions around the shared state");
  await answerGitCard(app, project.id, dir, owner, { cardId: issued.cardId, version: issued.version, answer: "hold", seenViewHash: state.viewHash });
  assert.equal((await attention()).counts.apply, 1);
  assert.equal(state.versions?.at(-1)?.applied, false);
  assert.equal(calculations, 3);
  await applyGitCard(app, project.id, dir, actor, { cardId: issued.cardId, version: issued.version });
  assert.equal((await attention()).counts.apply, 0);
  assert.equal(state.versions?.at(-1)?.applied, true);
  assert.equal(calculations, 4);

  const head = commit(dir, { "plain.txt": "second change\n" });
  await attention();
  assert.equal(state.head, head);
  assert.equal(calculations, 5);
  const pin = pinPath(app.home, root);
  mkdirSync(dirname(pin), { recursive: true });
  writeFileSync(pin, policyText({ minRun: 2 }));
  await attention();
  assert.equal(state.view?.policy.source, "user-pinned");
  assert.equal(calculations, 6);

  mkdirSync(join(commonDir(dir), "orbit", "receipts", "opaque-directory"), { recursive: true });
  assert.deepEqual(await attention(), await attention());
  assert.equal(calculations, 8, "an unverified fingerprint must recompute on every request");
  writeFileSync(pin, "invalid policy");
  assert.equal((await attention()).counts.gap, 1);
  assert.equal(state.available, false);
  assert.equal(state.code, "BAD_POLICY");
});
