import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { activityRender } from "../helpers/activity-render.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as decision from "../../ui/src/lib/decision.ts";

const commit = "a".repeat(40);
const preview: mergeGate.PushPreview = {
  ok: true, state: "ready", remote: "upstream", url: "https://example.test", branch: "refs/heads/release", sha: commit,
  localBranch: "refs/heads/main", remoteOid: null, viewHash: "preview", code: null, reason: null,
};
const result: mergeGate.PushResult = {
  state: "pushed", remote: "upstream", url: preview.url!, branch: preview.branch!, sha: commit, viewHash: "result",
};
type Node = { type: string; props: Record<string, any>; children: unknown[] };
const walk = (node: unknown): Node[] => Array.isArray(node) ? node.flatMap(walk)
  : node && typeof node === "object" && "children" in node ? [node as Node, ...walk(node.children)] : [];
const textOf = (node: unknown): string => Array.isArray(node) ? node.map(textOf).join("")
  : node && typeof node === "object" && "children" in node ? textOf(node.children) : typeof node === "string" ? node : "";

test("push 응답의 branch와 커밋을 남기고 다음 조회에서 새 원격 상태를 확인해요", async () => {
  const source = readFileSync(new URL("../../ui/src/components/merge-gate.tsx", import.meta.url), "utf8");
  const module = { exports: {} as { PushBox: (props: object) => Node } };
  const states: unknown[] = [];
  let index = 0;
  const sent: unknown[] = [];
  const observed: unknown[] = [];
  let reply: (value: unknown) => void = () => assert.fail("읽기 전 응답");
  runInNewContext(transformSync(source + "\nexport { PushBox };", { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: string, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") {
        function useState(value: unknown) {
          const slot = index++;
          if (!(slot in states)) states[slot] = value;
          return [states[slot], (next: unknown) => { states[slot] = next; }];
        }
        return { useState, useRef: (current: unknown) => useState({ current })[0], useEffect() {} };
      }
      if (name === "@/lib/merge-gate") return mergeGate;
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/plain") return { ro: () => "?", josa: () => "?" };
      if (name === "@/lib/format") return { short: (s: string, n: number) => s.slice(0, n) };
      if (name === "@/lib/store") return { useStore: () => ({ person: { role: "owner" } }) };
      if (name === "@/hooks/use-api") return { useApi: () => ({}) };
      if (name === "@/lib/api") return { get: () => new Promise(resolve => { reply = resolve; }), post: async (_: string, body: unknown) => { sent.push(body); return result; } };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const draw = () => { index = 0; return module.exports.PushBox({ base: "/repo", projectId: "p", mergeSha: commit, onPushed: (sha: unknown) => observed.push(sha) }); };
  const button = (tree: Node, label: RegExp) => walk(tree).find(n => n.type === "ActionButton" && label.test(textOf(n)))!;
  assert.doesNotMatch(textOf(draw()), /올렸어요/);
  const first = button(draw(), /원격으로 push/).props.onAct();
  assert.match(button(draw(), /원격으로 push/).props.disabledReason ?? "", /원격.*branch.*확인/);
  assert.equal(button(draw(), /원격으로 push/).props.disabled, true);
  assert.equal(sent.length, 0);
  reply(preview);
  await first;
  const push = button(draw(), /^ push$/);
  assert.ok(push);
  assert.equal(push.props.disabled, false);
  push.props.after(await push.props.onAct(push.props.freeze()));
  assert.deepEqual(sent, [{ viewHash: "preview" }]);
  assert.equal(observed.at(-1), commit);
  assert.match(textOf(draw()), /올렸어요 · 원격 release = aaaaaaa/);
  assert.match(textOf(draw()), /다음: 배포 카드를 받아 주세요/);
  const next = button(draw(), /원격으로 push/).props.onAct();
  const reading = draw();
  assert.equal(button(reading, /원격으로 push/).props.disabledReason, "push할 원격과 branch를 확인하고 있어요.");
  assert.equal(button(reading, /원격으로 push/).props.disabled, true);
  assert.doesNotMatch(JSON.stringify(reading), /upstream|release|올렸어요/);
  assert.equal(observed.at(-1), null);
  reply({ ...preview, state: "up-to-date", remote: "new-remote", branch: "refs/heads/main" });
  await next;
  assert.doesNotMatch(textOf(draw()), /올렸어요/);
  assert.match(textOf(draw()), /new-remote/);
  assert.match(textOf(draw()), /이미 올라가 있어요/);
  assert.equal(sent.length, 1);
});

test("배포 확인 창은 카드의 커밋과 job, 한 번 요청과 응답 조회를 보여요", () => {
  const draw = activityRender(Date.now(), {
    components: ["approval-decision"],
    mocks: {
      "@/components/one-act": { DecidePanel: ({ primary }: { primary: { confirm?: { body: string } } }) => primary.confirm?.body ?? null },
      "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
      "@/hooks/use-api": { useNow: () => Date.now(), useApi: () => ({}) },
    },
  });
  const card = { id: "a", version: 1, status: "open", answer: null, kind: "deploy", title: "대상: Jenkins 배포 요청",
    body: "프로젝트: p\n대상: 대상 - https://jenkins.example.test · job release/deploy\n고정 커밋: " + commit,
    payload: { commit }, options: [{ answer: "approve" }], canAnswer: true, canApply: true };
  const html = draw("ApprovalDecision", { card, refresh() {} });
  assert.match(html, /카드에 고정된 커밋 aaaaaaa.*job release\/deploy.*한 번/);
  assert.match(html, /다시 보내지 않고 조회/);
  assert.doesNotMatch(html, /https:\/\/jenkins|a{8}/);
  assert.doesNotMatch(draw("ApprovalDecision", { card: { ...card, kind: "skill-activate" }, refresh() {} }), /job|커밋/);
  assert.doesNotMatch(draw("ApprovalDecision", { card: { ...card, payload: {}, body: "" }, refresh() {} }), /job release|aaaaaaa/);
});

test("목록 다시 읽기만으로 토큰 칸을 잠그지 않고, 목록을 못 읽으면 잠가요", () => {
  const draw = activityRender(Date.now(), {
    components: ["deploy"],
    mocks: {
      "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
      "@/hooks/use-api": { useApi: () => ({}) },
      "@/hooks/use-directory": { useDir: () => ({ projectOf: () => ({ repos: [] }) }) },
    },
  });
  const data = { targets: [{ id: "t", name: "대상", job: "job", endpoint: "https://jenkins.example.test",
    secrets: {}, transport: { kind: "https" }, enabled: true, settingsLocked: true, credentialRevision: 1 }], canApprove: false, canConfigure: true };
  const render = (error: Error | null) => draw("DeployPanel", { projectId: "p", settings: true, targetRead: { data, refreshing: true, error, reload() {} } });
  const tokenGroup = (html: string) => html.match(/<fieldset[^>]*class="min-w-0 space-y-3"[^>]*>/)?.[0] ?? "";
  const refreshing = render(null);
  assert.match(refreshing, /Jenkins API 토큰|Jenkins 사용자 이름/);
  assert.notEqual(tokenGroup(refreshing), "");
  assert.doesNotMatch(tokenGroup(refreshing), /disabled/);
  assert.match(tokenGroup(render(new Error("읽기 실패"))), /disabled/);
});
