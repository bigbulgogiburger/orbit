import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import * as confirmLib from "../../ui/src/lib/confirm.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brainsLib from "../../ui/src/lib/brains.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import type { Agent } from "../../src/org/agents.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");

// Same esbuild + actual JSX rendering pattern as template-ui.test.ts.
// Data hooks and shared visual components are fixtures; the page conditions remain real.
function screen(file: string, name: string, props: Record<string, unknown>, data: Record<string, unknown> = {}, states: unknown[] = []) {
  const raw = readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
  const extras = file === "pages/observe.tsx" ? "\nexport { AddSource };" : file === "components/create-dialogs.tsx" ? "\nexport { CreateBody };" : "";
  const module = { exports: {} as Record<string, any> };
  let stateIndex = 0;
  const part = ({ children, title, description }: any) => React.createElement("div", {}, title, description, children);
  const parts = new Proxy({
    KV: ({ rows }: any) => React.createElement("dl", {}, rows.map(([key, value]: any) => React.createElement("div", { key }, React.createElement("dt", {}, key), React.createElement("dd", {}, value)))),
  } as Record<string, unknown>, { get: (o, key: string) => o[key] ?? part });
  const dir = { ready: true, projects: [], agents: [], moodOf: () => "idle", projectOf: () => null };
  const noOp = () => {};
  runInNewContext(transformSync(raw + extras, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports,
    require(key: string) {
      if (key === "react") return { ...React, useState: (init: any) => {
        const index = stateIndex++;
        return [index in states ? states[index] : typeof init === "function" ? init() : init, noOp];
      } };
      if (key === "@/components/common" || key.startsWith("@/components/ui/")) return parts;
      if (key === "@/components/spec-form") return { SpecForm: ({ fields }: any) => React.createElement("form", {}, fields.map((f: any) => React.createElement("label", { key: f.name }, f.label))) };
      if (key === "@/components/mascot") return { Mascot: () => null, paletteOf: () => ({ deep: "blue" }) };
      if (key === "@/hooks/use-directory") return { useDir: () => dir, MOOD_TEXT: { idle: "대기" } };
      if (key === "@/hooks/use-api") return { useApi: (path: string) => ({ data: data[path] ?? (path === "/api/brains" ? { brains: [] } : undefined), reload: noOp }) };
      if (key === "@/lib/store") return { useStore: () => ({ person: { role: "owner" } }), sessionStore: {}, bumpChange: noOp };
      if (key === "@/lib/permissions") return permissions;
      if (key === "@/hooks/use-permit") return permitMock({ useStore: () => ({ person: { role: "owner" } }) }, { useDir: () => dir });
      if (key === "@/lib/api") return { enc: encodeURIComponent };
      if (key === "@/lib/brains") return brainsLib;
      if (key === "@/lib/confirm") return confirmLib; // 확인창 문구는 순수 함수 — 진짜를 쓴다(ORB-251)
      if (key === "@/lib/labels") return { ROLE: {}, MODE: {}, WORK_KIND: {}, BRAIN_KIND: {} };
      if (key === "cn") return { cn: () => "" };
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (key === "@/pages/observe-template") return { CLOUD_CLI: {}, CLOUD_NAMES: {} };
      if (key === "@/components/observe-metrics") return new Proxy({ // 수치 감시 칸(ORB-346)은 대역, 기본값은 진짜와 같은 모양
        defaultMetrics: () => ({ enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 }),
      } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? part });
      if (key.startsWith("@/")) return parts;
      if (key.endsWith("orb-look.ts")) return { parseOrbLook: () => null };
      return req(key);
    },
  });
  return renderToStaticMarkup(React.createElement(module.exports[name], props));
}

const notice = /진단하면 가린 로그 일부가 모델\(Claude Code·Codex 등\)을 거쳐 그 모델 제공자에게 가요/;

test("ORB-152 manual diagnosis shows provider disclosure next to actual diagnostic action", () => {
  const html = screen("pages/observe.tsx", "ObservationNote", { workId: "work" }, {
    "/api/observe/work/work": { incident: { count: 1, routeReason: "담당", firstAt: "처음", lastAt: "마지막", snippet: "가린 로그" },
      sources: [{ id: "source", name: "소스" }], diagnoses: [], actions: [], executions: [] },
  });
  assert.match(html, notice);
  assert.match(html, /소스<!-- --> 진단|소스 진단/);
});

test("ORB-152 auto diagnosis choice shows provider disclosure in the source form", () => {
  const html = screen("pages/observe.tsx", "AddSource", { done() {}, vault: { ok: true } }, {}, [true, 3]);
  assert.match(html, /담당 에이전트의 진단 시작/);
  assert.match(html, /새 에러를 보면 자동 진단/);
  assert.match(html, notice);
});

test("ORB-160 source form step 3 keeps a space between the vault and fingerprint sentences", () => {
  const html = screen("pages/observe.tsx", "AddSource", { done() {}, vault: { ok: true } }, {}, [true, 3]);
  assert.match(html, /저장은 막혀요\.(?:<!-- -->)? 지문은 서버 관리자와 대조한 뒤 확인하세요\./);
  assert.doesNotMatch(html, /막혀요\.(?:<!-- -->)?지문은/);
});

test("ORB-153 create labels both automatic options as project lead only", () => {
  const html = screen("components/create-dialogs.tsx", "CreateBody", { kind: "agent", preset: {} });
  assert.match(html, /프로젝트 리드만: 이슈 자동 배정 \(시작 전 승인 요청\)/);
  assert.match(html, /프로젝트 리드만: 승인 없이 바로 시작 \(실행 조건·예산은 그대로\)/);
});

function agentScreen(role: string, enabled: boolean, reviewBrainKnown: boolean | null = null, reviewBrain: string | null = null) {
  return screen("pages/org.tsx", "AgentPage", { id: "agent" }, { "/api/agents/agent": {
    agent: { id: "agent", name: "담당", role, brain: "fake", reviewBrain, autoPickup: enabled, autoStart: enabled, holds: [], status: "active" },
    runs: [], canManageLook: false, reviewBrainKnown,
  } });
}

test("ORB-153 detail preserves switches and explains ineffective non-lead pickup and start", () => {
  for (const role of ["builder", "qa", "reviewer", "ops"]) for (const enabled of [true, false]) {
    const html = agentScreen(role, enabled).replaceAll("&#x27;", "'");
    assert.equal((html.match(/담당 에이전트만 쓸 수 있는 설정이에요/g) ?? []).length, 2, role);
    assert.equal((html.match(/새 이슈를 스스로 가져오지 않아요/g) ?? []).length, 1, role);
    assert.equal((html.match(/가져온 이슈를 바로 시작하지 않아요/g) ?? []).length, 1, role);
    assert.match(html, enabled ? /켬/ : /끔/);
  }
  for (const enabled of [true, false]) {
    const html = agentScreen("lead", enabled);
    assert.doesNotMatch(html, /담당 에이전트만 쓸 수 있는 설정이에요/);
    assert.match(html, enabled ? /켬\(착수 카드 없이\)/ : /끔\(착수는 카드로\)/);
  }
});

test("ORB-154 missing profile from actual detail API renders warning and keeps stored name", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "화면 확인" }, "test");
  writeFileSync(join(app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { custom: { cli: "reviewer" } } }));
  const ws = await serve(app);
  const connected = client(ws, await login(app, ws, owner.id));
  const created = await connected.post("/api/agents", { name: "custom-agent", role: "builder", projectId: project.id, reviewBrain: "custom" });
  assert.equal(created.status, 200, created.text);
  const a = created.json as Agent;
  const read = async () => {
    const response = await connected.get(`/api/agents/${a.id}`);
    assert.equal(response.status, 200, response.text);
    return screen("pages/org.tsx", "AgentPage", { id: a.id }, { [`/api/agents/${a.id}`]: response.json });
  };
  assert.doesNotMatch(await read(), /찾지 못함/);
  writeFileSync(join(app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { another: { cli: "reviewer" } } }));
  const html = await read();
  assert.match(html, /리뷰 custom/);
  assert.match(html, /\(찾지 못함\)/);
  assert.doesNotMatch(agentScreen("builder", true, null, null), /찾지 못함/);
});
