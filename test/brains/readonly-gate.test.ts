// 읽기 전용 증명(G14)과 실행 길(ORB-48) - "증명됨이 아닌 두뇌 칸 프로필은 리뷰·자동 검사에 쓰지 않는다"를 구조로 지킨다.
// 리뷰는 두뇌 칸이 아니라 저장소를 주지 않는 리뷰 에이전트(runner/agents.ts)로, 자동 검사는 두뇌 없이 돈다 - 그래서 검사·리뷰 코드(src/runner)가
// 두뇌 칸(brains/registry.ts 의 getBrain·runBrain)에 닿으면 안 된다. 닿게 바꾸려면 그 길에서 readOnlyVerified 로 먼저 걸러야 한다(readonly-probe.ts).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const REGISTRY = resolve(SRC, "brains", "registry.ts");

/** 실행 때 남는 import(타입만 가져오는 import type·export type 은 빠진다)의 상대 경로 대상. */
function runtimeImports(file: string, text = readFileSync(file, "utf8")): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/gms)) {
    if (m[2] !== undefined) continue;
    const what = m[3] ?? "";
    // import { type A, type B } 처럼 모두 타입이면 실행 때 남지 않는다
    const names = /^\{([^}]*)\}$/.exec(what.trim());
    if (names !== null && (names[1] ?? "").split(",").every((n) => n.trim() === "" || n.trim().startsWith("type "))) continue;
    const spec = m[4] ?? "";
    if (spec.startsWith(".")) out.push(resolve(dirname(file), spec));
  }
  for (const m of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) if ((m[1] ?? "").startsWith(".")) out.push(resolve(dirname(file), m[1] ?? ""));
  // 동적 import("…") 도 실행 때 닿는 길이다.
  for (const m of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) if ((m[1] ?? "").startsWith(".")) out.push(resolve(dirname(file), m[1] ?? ""));
  return out;
}

function reaches(entry: string, target: string): string[] | null {
  const seen = new Set<string>();
  const walk = (f: string, path: string[]): string[] | null => {
    if (f === target) return path;
    if (seen.has(f)) return null;
    seen.add(f);
    for (const n of runtimeImports(f)) {
      const hit = walk(n, [...path, n]);
      if (hit !== null) return hit;
    }
    return null;
  };
  return walk(entry, [entry]);
}

test("검사·리뷰 코드(src/runner)는 실행 때 모델 칸(brains/registry.ts)에 닿지 않는다 - 증명 안 된 모델 칸 프로필이 리뷰·자동 검사에 쓰일 길이 없다", () => {
  const runner = join(SRC, "runner");
  const files = readdirSync(runner).filter((f) => f.endsWith(".ts"));
  assert.ok(files.includes("review.ts") && files.includes("check.ts"), "시험 전제: 검사·리뷰 파일이 있다");
  const bad = files.flatMap((f) => {
    const p = reaches(join(runner, f), REGISTRY);
    return p === null ? [] : [p.map((x) => x.slice(SRC.length)).join(" → ")];
  });
  assert.deepEqual(bad, []);
  // 글자로 만든 경로의 동적 import 는 따라갈 수 없다 - 두뇌 칸 파일 이름이 나오기만 해도 막는다.
  const named = files.filter((f) => /registry(\.ts)?["'`]/.test(readFileSync(join(runner, f), "utf8")));
  assert.deepEqual(named, [], "src/runner 에 모델 칸(registry) 경로가 글자로 나온다");
});

test("reject: 판정기가 실행 때 남는 import 를 따라간다 - 타입만 가져오면 닿지 않은 것으로, 값을 가져오면 닿은 것으로 본다", () => {
  // codex.ts 는 registry.ts 를 타입으로만 가져온다(import type) - 실행 때는 닿지 않는다.
  assert.equal(reaches(join(SRC, "brains", "codex.ts"), REGISTRY), null);
  // skills/summary.ts 는 getBrain 을 값으로 가져온다 - 닿는다(판정기가 진짜 import 를 본다는 대조).
  assert.notEqual(reaches(join(SRC, "skills", "summary.ts"), REGISTRY), null);
  // 동적 import("…") 도 닿는 길로 본다.
  assert.deepEqual(runtimeImports(join(SRC, "runner", "x.ts"), 'export const f = async () => (await import("../brains/registry.ts")).getBrain;'), [REGISTRY]);
});
