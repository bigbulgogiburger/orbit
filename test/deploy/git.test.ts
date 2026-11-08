import assert from "node:assert/strict";
import test,{after} from "node:test";
import {execute} from "../../src/deploy/operations.ts";
import {git} from "../../src/runner/git.ts";
import {world} from "./helpers.ts";
import {cleanup} from "../web/helpers.ts";
after(cleanup);
test("remote tracking ref removed after consumption still blocks the actual POST",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);
  w.state.beforePost=()=>{git(w.repo.dir,["update-ref","-d","refs/remotes/origin/"+w.branch]);};
  const d=await execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport);
  assert.equal(w.state.posts,0);assert.equal(d.status,"held");assert.equal(d.reason,"COMMIT_NOT_ON_REMOTE");
 }finally{await w.close();}
});
