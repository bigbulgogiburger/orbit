// 실제 실행 목록·위임 기록 JSX를 실행하여 사람이 읽는 역할별 경고를 검사한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarifyLib from "../../ui/src/lib/clarify.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as setupLib from "../../ui/src/lib/setup.ts";

type Node = { type: string; props: Record<string, unknown>; children: unknown[] };

function warningText(page: "runs" | "work", refs: Record<string, unknown>) {
  const raw = readFileSync(new URL(`../../ui/src/pages/${page}.tsx`, import.meta.url), "utf8");
  // 비공개 줄 부품은 시험 사본에서만 내보낸다. 제품의 공개 API는 바꾸지 않는다.
  const source = page === "work" ? `${raw}\nexport { DelegateRunRow };\n` : raw;
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx(type: string, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/lib/format") return { usd: String, num: String };
      if (name === "@/lib/labels") return { COST_STATUS: {}, RUN_KIND: {} };
      // 화면이 부르는 순수 판정 함수는 진짜 모듈로 준다 — 가짜(글자)로 주면 함수 호출에서 깨진다.
      if (name === "@/lib/run-text") return runText; // ORB-255 부터 실행 줄 글·종류 이름을 여기서 고른다 — 진짜 모듈
      if (name === "@/lib/clarify") return clarifyLib;
      if (name === "@/lib/setup") return setupLib;
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const run = { id: "run-test", kind: "delegate", status: "succeeded", outcome: "done", startedAt: "2026-10-18T00:00:00Z", costUsd: 0, refs };
  const tree = page === "runs" ? module.exports.RunRows({ runs: [run] }) : module.exports.DelegateRunRow({ r: run, w: { projectId: "p" }, reload() {} });
  const text = (node: unknown): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "object") return (node as Node).children.map(text).join("");
    return String(node);
  };
  const warnings: string[] = [];
  function visit(node: any) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === "Tone" && node.props.tone === "warn") warnings.push(text(node));
    if (page === "runs" && node.type === "Notice" && node.props.tone === "warn") warnings.push(text(node.children[0]));
    node.children?.forEach(visit);
    if (node.type === "ListRow") [node.props.title, node.props.meta, node.props.badges, node.props.time, node.props.action].forEach(visit);
  }
  visit(tree);
  return warnings;
}

const warning = "격리 약함(관리자 설정 없는 codex Windows 샌드박스)";
const cases: { name: string; refs: Record<string, unknown>; expected: string[] }[] = [
  { name: "두 경고가 같아도 두 역할 표시", refs: { brainIsolationWarning: warning, reviewIsolationWarning: warning }, expected: [`모델 · ${warning}`, `리뷰 · ${warning}`] },
  { name: "모델만", refs: { brainIsolationWarning: warning }, expected: [`모델 · ${warning}`] },
  { name: "리뷰만", refs: { reviewIsolationWarning: warning }, expected: [`리뷰 · ${warning}`] },
  { name: "경고 없음", refs: {}, expected: [] },
  { name: "서로 다른 경고도 각각 보존", refs: { brainIsolationWarning: "모델 경고", reviewIsolationWarning: "리뷰 경고" }, expected: ["모델 · 모델 경고", "리뷰 · 리뷰 경고"] },
];

for (const page of ["runs", "work"] as const) for (const c of cases) {
  test(`ORB97 ${page}: ${c.name}`, () => {
    let expected = c.expected;
    if (page === "runs" && c.expected.length === 2) {
      expected = c.refs.brainIsolationWarning === c.refs.reviewIsolationWarning
        ? [`모델·리뷰 · ${c.refs.brainIsolationWarning}`]
        : ["경고 1 · 모델 · 모델 경고", "경고 2 · 리뷰 · 리뷰 경고", "▲ 격리 약함 · 모델 · 경고 1", "▲ 격리 약함 · 리뷰 · 경고 2"];
    }
    assert.deepEqual(warningText(page, c.refs), expected);
  });
}
