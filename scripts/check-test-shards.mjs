// 시험 조각 검사 — package.json 의 test:s1..test:sN 패턴을 풀어 (가) 합집합 = test/**/*.test.ts 전체 (나) 조각끼리 겹침 0 을 확인한다.
// 하나라도 어긋나면 exit 1 — 게이트의 첫 조각이 이걸 먼저 돌려, 새 폴더의 시험이 어느 조각에도 안 들어가 조용히 빠지는 길을 막는다.
// 시험을 돌리지 않는다(파일 목록 비교만). 사용: node scripts/check-test-shards.mjs [package.json 경로] [test/ 가 있는 폴더]
import { readFileSync, globSync } from "node:fs";
import { dirname, resolve } from "node:path";

const pkgPath = resolve(process.argv[2] ?? "package.json");
const root = resolve(process.argv[3] ?? dirname(pkgPath)); // 둘째 인자: test/ 가 있는 폴더(기본 = package.json 옆)
const scripts = JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {};
const norm = (f) => f.replaceAll("\\", "/");
const all = new Set(globSync("test/**/*.test.ts", { cwd: root }).map(norm));
const shards = Object.keys(scripts).filter((k) => /^test:s\d+$/.test(k)).sort((a, b) => +a.slice(6) - +b.slice(6));
if (shards.length === 0) { console.error("test:sN 조각이 하나도 없다"); process.exit(1); }

const owner = new Map(); // 파일 → 조각
const dup = [];
for (const name of shards) {
  const pats = [...scripts[name].matchAll(/"(test\/[^"]+)"/g)].map((m) => m[1]);
  if (pats.length === 0) { console.error(`${name}: 따옴표로 감싼 test/ 패턴이 없다`); process.exit(1); }
  const files = new Set(pats.flatMap((p) => globSync(p, { cwd: root }).map(norm)));
  for (const f of files) { if (owner.has(f)) dup.push(`${f} (${owner.get(f)} + ${name})`); else owner.set(f, name); }
  console.log(`${name}: ${files.size} files  ${pats.join(" ")}`);
}
const missing = [...all].filter((f) => !owner.has(f)).sort();
const extra = [...owner.keys()].filter((f) => !all.has(f)).sort();
console.log(`all=${all.size} union=${owner.size} overlap=${dup.length} missing=${missing.length} outside=${extra.length}`);
for (const f of missing) console.error(`  빠짐: ${f}`);
for (const f of dup) console.error(`  겹침: ${f}`);
for (const f of extra) console.error(`  범위 밖: ${f}`);
if (missing.length || dup.length || extra.length) process.exit(1);
console.log("TEST_SHARDS_OK");
