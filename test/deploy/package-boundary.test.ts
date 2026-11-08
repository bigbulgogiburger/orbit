import assert from "node:assert/strict";
import {existsSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test,{after} from "node:test";
import {doctorReport} from "../../src/cli/doctor.ts";
import {world,TOKEN} from "./helpers.ts";
import {cleanup} from "../web/helpers.ts";
after(cleanup);
test("default suite excludes the source-mutating deployment probe",()=>{
 assert.equal(existsSync(new URL("./mutations.test.ts",import.meta.url)),false); // GUARD:deploy-r1-probe-discovery
 assert.equal(existsSync(new URL("./mutations.probe.ts",import.meta.url)),true);
 const script=JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8")).scripts.test as string;
 assert.ok(script.includes("test/**/*.test.ts"));
 assert.doesNotMatch(script,/mutations\.probe|\*\.probe\.ts|test\/\*\*\/\*\.ts/);
});
test("doctor Jenkins egress has transport and refs/presence, no token and no connection probe",async()=>{
 const w=await world();try{const gets=w.state.gets,posts=w.state.posts;
 const r=await doctorReport(w.app,w.app.home,w.app.env),raw=JSON.stringify(r);
 assert.ok(r.egress.some(e=>e.what.includes("Jenkins")&&e.to===new URL(w.target.endpoint).origin));
 assert.match(raw,/deploy\/dpt-/);assert.match(raw,/token ref/);assert.equal(raw.includes(TOKEN),false);
 assert.equal(w.state.gets,gets);assert.equal(w.state.posts,posts);
 }finally{await w.close();}
});
test("new production module has no test-only hook/server/barrier and no feature-module direct imports",()=>{
 const dir=fileURLToPath(new URL("../../src/deploy/",import.meta.url));
 const files=readdirSync(dir).filter(n=>n.endsWith(".ts"));
 assert.ok(files.length>=8);
 for(const f of files){const s=readFileSync(join(dir,f),"utf8");assert.doesNotMatch(s,/\b(?:injectTool|testMode|skipTls|beforeTest|faultApi|barrier)\b/,f);assert.doesNotMatch(s,/from ["']\.\.\/(?:observe|budget|heartbeat|brains)\//,f);}
 const pkg=JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8")) as {files:string[];dependencies?:unknown};
 assert.ok(!pkg.files.includes("test/"));assert.deepEqual(pkg.dependencies??{},{});assert.ok(pkg.files.includes("dist/"));
});
