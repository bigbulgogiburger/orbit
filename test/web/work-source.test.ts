import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// UAT34-UI-1: 트래커에서 들여온 일감은 목록 줄에서도 출처·원본 번호가 보여야 한다(상세에만 있으면 안 됨).
type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
function load() {
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx(type: unknown, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/lib/labels") return { PRIORITY: {}, WORK: {}, WORK_BOARD: [], WORK_KIND: {}, WORK_NEXT: {} };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ agentOf: () => undefined }) };
      if (name === "react") return { useState: () => [undefined, () => {}] };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: () => {} };
      if (name === "@/lib/work-title") return workTitle; // ORB-295 — 진짜 모듈
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  return module.exports;
}
function text(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "object") return node.children.map(text).join("");
  return String(node);
}
const work = (source: string, externalRef: string | null) => ({ id: "w-1", title: "제목", priority: "P2", status: "todo", kind: "task", source, externalRef, assigneeAgentId: null, updatedAt: "2026-10-19T00:00:00Z", projectId: "p-1" });

test("목록 출처 칩: GitHub·GitLab·Jira 는 이름과 원본 번호를 짧게, 전체 참조는 title 로", () => {
  const { SourceChip } = load();
  for (const [source, ref, shown] of [
    ["github", "github:o/n#3", "GitHub #3"],
    ["gitlab", "gitlab:git.example.com/g/p#12", "GitLab #12"],
    ["jira", "jira:example.atlassian.net/EXAMPLE#EXAMPLE-1", "Jira #EXAMPLE-1"],
  ] as const) {
    const chip = SourceChip({ w: work(source, ref) });
    assert.equal(chip.type, "Tone");
    assert.equal(text(chip), shown);
    assert.equal(chip.props.title, ref);
  }
  assert.equal(text(SourceChip({ w: work("gitlab", null) })), "GitLab", "번호가 없으면 이름만");
  assert.equal(SourceChip({ w: work("local", null) }), null, "직접 만든 이슈에는 출처 칩이 없다");
});

test("목록 줄(Row)은 출처 칩을 그린다 - 들여온 이슈를 목록에서 알아볼 수 있다", () => {
  const { Row, SourceChip } = load();
  const w = work("github", "github:o/n#3");
  const row = Row({ w, projectName: "알파" });
  assert.equal(row.type, "ListRow");
  const badges = row.props.badges.children.find((c: Node | null) => c?.type === "span" && c.props.className === "contents");
  assert.ok(badges, "목록 줄에 우선순위와 출처를 담는 칸이 없다");
  const chip = badges.children.find((c: Node | null) => c?.type === SourceChip);
  assert.ok(chip, "목록 줄에 출처 칩이 없다");
  assert.equal(chip.props.w, w);
});
